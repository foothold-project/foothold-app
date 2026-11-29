#!/usr/bin/env python3
"""S4 sim history: mutate disposable copies only; each mutation must make its named test fail
(pytest exit 1, never a collection error). No DB other than the tests' private PostgreSQL."""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RUNS, H, REC, TOOL, RT = ('apps/server/fh_server/runs.py', 'apps/server/fh_server/sim_history.py',
                          'apps/server/fh_server/records.py', 'apps/server/tools/sim_history.py',
                          'apps/server/fh_server/realtime.py')
T, M = 'apps/server/tests/test_sim_history.py', 'apps/server/tests/test_sim_history_measure.py'
MUTATIONS = [
    ('agent may store history keys', RUNS, 'if history or k not in HISTORY_KEYS', 'if True', T + '::test_agent_cannot_forge_history_provenance_or_logs'),
    ('history_at may be in the future', RUNS, 'history_at.tzinfo is None or history_at > received', 'history_at.tzinfo is None', T + '::test_history_at_cannot_be_in_the_future'),
    ('history rings the bell', RUNS, 'if msg.code in AGENT_CODES and not history:', 'if msg.code in AGENT_CODES:', T + '::test_completed_run_is_backdated_through_the_report_path'),
    ('history time not used', RUNS, '        received = history_at\n', '', T + '::test_completed_run_is_backdated_through_the_report_path'),
    ('real robot accepted', H, "    with factory() as db:\n        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == robot_id))\n        if robot is None or robot.simulation is not True or (robot.archived_at and not robot.history_only):\n            raise HistoryRefused('history requires an active or history-only simulation robot')\n        user",
     "    with factory() as db:\n        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == robot_id))\n        user", T + '::test_guards_real_robot_future_rerun_and_busy'),
    ('future end accepted', H, 'start_at + timedelta(seconds=end_t) > now()', 'start_at > now()', T + '::test_guards_real_robot_future_rerun_and_busy'),
    ('busy robot overwritten', H, [("\n            return dict(status='BUSY', run_id=str(run_id))", '\n            pass'),
                                   ("\n                return dict(status='BUSY', run_id=str(run_id))", '\n                pass')],
     None, T + '::test_guards_real_robot_future_rerun_and_busy'),
    ('fall reported as WARN', H, "severity = 'ERROR' if code == 'ROBOT_FALLEN' else 'WARN'", "severity = 'WARN'", T + '::test_alerts_and_fall_carry_codes_severity_and_joint_logs'),
    ('joint log digest unchecked', REC, "            if hashlib.sha256(body).hexdigest() != log.get('sha256'):\n                raise OSError('sha256 mismatch')\n", '', T + '::test_joint_log_endpoint_serves_only_verified_history_logs'),
    ('joint log path escapes sim-history', REC, "            if not path.is_relative_to(root / HISTORY_DIR / str(robot_id)):  # this robot's logs only\n                raise OSError('outside sim history')\n", '', T + '::test_joint_log_endpoint_serves_only_verified_history_logs'),
    ('joint log of another robot', REC, "path.is_relative_to(root / HISTORY_DIR / str(robot_id)):  # this robot's logs only",
     "path.is_relative_to(root / HISTORY_DIR):  # this robot's logs only", T + '::test_joint_log_endpoint_serves_only_verified_history_logs'),
    ('joint log without provenance', REC, "or not isinstance(row.data.get('sim_history'), dict)", 'or False', T + '::test_joint_log_needs_history_provenance_and_a_history_run'),
    ('joint log on a run the writer did not create', REC, ' or run.device_id != HISTORY_DEVICE', '', T + '::test_joint_log_needs_history_provenance_and_a_history_run'),
    ('legacy agent event keeps history keys', RT, 'if k not in HISTORY_KEYS}  # S4', 'if True}  # S4', T + '::test_legacy_agent_event_cannot_store_history_keys'),
    ('deviation without 5 s hold', TOOL, "state['sim_t'] - off_since > DEVIATION_HOLD_S", 'True', M),
    ('battery low repeated', TOOL, 'if not low_sent and state', 'if state', M + '::test_battery_low_once_at_the_crossing'),
    ('fall not detected', TOOL, "            if state['fallen']:", '            if False:', M),
    ('rejected report kept', H, '                    raise _Rejected(', '                    _Rejected(', T + '::test_rejected_report_keeps_nothing_so_the_live_robot_is_not_blocked'),
    ('failed finish leg loses waypoints', H, "end.get('done', end['step'])", "end['step']", T + '::test_failed_finish_leg_keeps_every_recorded_waypoint'),
    ('return leg not driven', TOOL, "if finish.get('mode') == 'RETURN_TO_START':", 'if False:', M + '::test_finish_leg_is_the_executor_destination'),
    ('done count not kept', TOOL, 'end = dict(body[\'end\'], done=len(arrivals))', "end = dict(body['end'])", M + '::test_return_leg_is_measured_and_its_failure_keeps_the_waypoints'),
    ('map bytes unchecked', TOOL, '!= image_sha256:', '!= image_sha256 and False:', M + '::test_map_bytes_must_match_the_proof'),
    ('spawn not in cache key', TOOL, 'CONTROL_HZ, spawn, CACHE_FORMAT', 'CONTROL_HZ, CACHE_FORMAT', M + '::test_cache_key_follows_the_spawn'),
    ('empty write exits 0', TOOL, "    if not dry_run and not (counts.get('WRITTEN') or counts.get('EXISTS')):\n        return 2", "    if not dry_run and not (counts.get('WRITTEN') or counts.get('EXISTS')):\n        return 0", M + '::test_write_run_without_history_fails'),
    ('fallback starts collide', TOOL, '((9 + 2 * i) % 24, 0)', '((9, 15)[i % 2], 0)', M + '::test_fallback_assignments_get_distinct_kept_starts'),
    ('thinned scenarios dropped silently', TOOL, 'if sid not in have', 'if False', M + '::test_fallback_assignments_get_distinct_kept_starts'),
    ('history lock blocks key-share', H, 'with_for_update(key_share=True))', 'with_for_update())', T + '::test_history_write_never_blocks_a_concurrent_event_of_the_robot'),
    ('report lock blocks key-share', RUNS, 'Robot.id == UUID(rid)).with_for_update(key_share=True))', 'Robot.id == UUID(rid)).with_for_update())', T + '::test_history_write_never_blocks_a_concurrent_event_of_the_robot'),
    ('rejected attempt publishes staged logs', H, '                    raise _Rejected(', '                    publish()\n                    raise _Rejected(', T + '::test_rolled_back_write_removes_only_its_staged_joint_logs'),
    ('calendar fills today', H, 'for back in range(days, 0, -1):', 'for back in range(days - 1, -1, -1):', T + '::test_calendar_repeats_slot_times_on_past_days_only'),
]


def main():
    python = sys.executable
    survived = []
    for name, path, old, new, test in MUTATIONS:
        edits = old if isinstance(old, list) else [(old, new)]
        with tempfile.TemporaryDirectory(prefix='fh-s4-mut-') as folder:
            copy = Path(folder)
            for part in ('apps/server', 'apps/contracts', 'apps/agent', 'apps/simmgr'):
                shutil.copytree(ROOT / part, copy / part, ignore=shutil.ignore_patterns('.venv', 'node_modules', '__pycache__'))
            target = copy / path
            text = target.read_text()
            for o, n in edits:
                if text.count(o) != 1:
                    raise SystemExit(f'{name}: pattern found {text.count(o)} times')
                text = text.replace(o, n)
            target.write_text(text)
            env = {'PYTHONPATH': f'{copy}/apps/agent:{copy}', 'PATH': '/usr/bin:/bin'}
            result = subprocess.run([python, '-m', 'pytest', '-q', '-x', '-p', 'no:cacheprovider', test],
                                    cwd=copy, env=env, capture_output=True, text=True)
            verdict = 'killed' if result.returncode == 1 else 'SURVIVED' if result.returncode == 0 else f'ERROR {result.returncode}'
            print(f'{verdict:9} {name}', flush=True)
            if verdict != 'killed':
                survived.append((name, result.stdout[-400:]))
    print(f'{len(MUTATIONS) - len(survived)}/{len(MUTATIONS)} killed')
    for name, tail in survived:
        print('---', name, '\n', tail)
    return 1 if survived else 0


if __name__ == '__main__':
    sys.exit(main())
