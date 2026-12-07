"""Codex VERIFY-1013 4 차 탐침 두 개를 그대로 옮긴 시험 (/home/jay/data/foothold/verify-1013-fix3/fourth/post-commit.py ·
spool-race.py). 도움 함수는 Codex pose_lifecycle.py 의 것을 그대로 둔다.
1. 끝 보고가 DB 에 커밋된 뒤 ACK 전에 받은 점은 끝난 실행 자취에 붙지 않는다.
2. 앞 복원 쓰기가 늦게 끝나도, 그 사이 끌 때 저장한 spool 대체 파일을 지우지 않는다."""
from datetime import datetime, timedelta
import json
import threading
import time
from uuid import UUID

from fastapi.testclient import TestClient

from apps.server.fh_server import runs
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Run
from .test_maps import maps  # noqa: F401 · fixture
from .test_realtime import agent, receive, state
from .test_runs import event, save, scenario, update  # noqa: F401 · fixture


def until(condition, timeout=6):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if condition():
            return
        time.sleep(.01)
    raise AssertionError('condition timeout')


def path(s):
    with s['factory']() as db:
        return db.get(Run, UUID(s['started']['run_id'])).path_actual


def xs(s):
    return [v.get('x') for v in path(s)]


def wire_state(s, x):
    pos = dict(floor_id=s['started']['floor_id'], map_version_id=s['started']['map_version_id'],
               x=x, y=0., yaw=0., confidence=1.)
    return {**state(), 'pose': pos, 'battery': {'soc': 70.}}


def moving(s):
    assert save(s, event(s))['t'] == 'run.recorded'
    assert save(s, update(s))['t'] == 'run.recorded'


def test_pose_after_terminal_commit_before_writer_receives_receipt(scenario, monkeypatch):
    s = scenario
    realtime = s['client'].app.state.realtime
    robot = str(s['seeded']['robots']['mine'])
    committed = threading.Event()
    release = threading.Event()
    record = runs.record

    def delayed_result(factory, org, rid, message, *args, **kwargs):
        receipt = record(factory, org, rid, message, *args, **kwargs)
        raw = message if isinstance(message, dict) else message.model_dump(mode='json')
        if raw.get('t') == 'run.update' and raw.get('status') == 'FAILED':
            assert receipt['t'] == 'run.recorded'
            committed.set()
            assert release.wait(5), 'test did not release the DB result gate'
        return receipt

    monkeypatch.setattr(runs, 'record', delayed_result)
    with agent(s['client'], s['seeded']) as ws:
        ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
        until(lambda: realtime.runs.get(robot, {}).get('run_id') == s['started']['run_id'])
        ws.send_json(update(s, seq=2).model_dump(mode='json', exclude_unset=True))
        until(lambda: realtime.runs.get(robot, {}).get('status') == 'MOVING')
        ws.send_json(wire_state(s, 0.))
        until(lambda: xs(s) == [0.])
        time.sleep(1.10)
        try:
            ws.send_json(update(s, seq=3, status='FAILED', fail_code='ACTION_FAILED')
                         .model_dump(mode='json', exclude_unset=True))
            assert committed.wait(3), 'terminal report did not commit'
            with s['factory']() as db:
                row = db.get(Run, UUID(s['started']['run_id']))
                assert row.status == 'FAILED'
                ended_at = row.ended_at
            assert realtime.runs[robot]['status'] == 'MOVING'
            ws.send_json(wire_state(s, 99.))
            until(lambda: realtime.agents[robot].record_pose.get('x') == 99.)
            if hasattr(realtime, 'pose_paths'):
                until(lambda: robot in realtime.pose_paths or 99. in xs(s))
        finally:
            release.set()
        receive(ws, 'run.recorded', predicate=lambda f: f['report_seq'] == 3, timeout=8)
        until(lambda: realtime.runs.get(robot, {}).get('status') == 'FAILED')
        if hasattr(realtime, 'pose_paths'):
            until(lambda: robot not in realtime.pose_paths)
        else:
            until(lambda: realtime.agents[robot].run_reports.empty())
        captured = path(s)
        print('POST_COMMIT_POSE', 'ended_at', ended_at.isoformat(), 'path', captured)
        assert [p.get('x') for p in captured] == [0., None], 'post-terminal pose added to completed run'


def test_inflight_restore_must_not_delete_replacement_spool(seeded, tmp_path, monkeypatch):
    maps_fixture = maps.__wrapped__(seeded, tmp_path)
    m = next(maps_fixture)
    s = scenario.__wrapped__(m, seeded)
    moving(s)
    rid = str(seeded['robots']['mine'])
    spool = s['client'].app.state.realtime.pose_spool()
    with agent(s['client'], seeded) as ws:
        ws.send_json(wire_state(s, 0.))
        until(lambda: xs(s) == [0.])
    start = datetime.fromisoformat(path(s)[0]['at'])
    maps_fixture.close()

    spool.parent.mkdir(parents=True, exist_ok=True)
    spool.write_text(json.dumps({
        rid: [[wire_state(s, 1.)['pose'], (start + timedelta(seconds=1.05)).isoformat(),
               s['started']['run_id']]]
    }))
    entered = threading.Event()
    release = threading.Event()
    sample = runs.sample_paths

    def delayed_write(factory, org, robot, items, **kwargs):
        if robot == rid and [item[0]['x'] for item in items] == [1.] and not release.is_set():
            entered.set()
            assert release.wait(12), 'test did not release the restoring write'
        return sample(factory, org, robot, items, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(runs, 'sample_paths', delayed_write)
        app = create_app(Settings(seeded['urls']['app'], seeded['org'], files_root=str(m[2])))
        with TestClient(app, base_url='https://testserver') as client:
            rt = app.state.realtime
            try:
                assert entered.wait(5), 'pose writer did not take the restored sample'
                time.sleep(2.1)
                with agent(client, seeded) as ws:
                    ws.send_json(wire_state(s, 2.))
                    until(lambda: len(rt.pose_paths[rid].points) == 2)
                assert xs(s) == [0.]
                client.portal.call(rt.settle_pose)
                replacement = json.loads(spool.read_text())[rid]
                assert [item[0]['x'] for item in replacement][-2:] == [1., 2.]
                print('REPLACEMENT_WRITTEN', [item[0]['x'] for item in replacement], 'DB', xs(s))
            finally:
                release.set()
            until(lambda: xs(s) == [0., 1.])
            client.portal.call(wait_for_callbacks)
            print('AFTER_FIRST_BATCH', 'spool exists', spool.exists(), 'DB', xs(s))
        app.state.engine.dispose()

    reboot = create_app(Settings(seeded['urls']['app'], seeded['org'], files_root=str(m[2])))
    with TestClient(reboot, base_url='https://testserver'):
        until(lambda: not reboot.state.realtime.pose_paths)
    reboot.state.engine.dispose()
    print('AFTER_NEXT_BOOT', xs(s))
    assert xs(s) == [0., 1., 2.], 'late callback removed a newer spool containing an unwritten sample'


async def wait_for_callbacks():
    import asyncio
    await asyncio.sleep(.25)
