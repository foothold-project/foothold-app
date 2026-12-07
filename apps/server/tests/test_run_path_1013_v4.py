"""Codex VERIFY-1013 4 차 탐침 두 개 · 5 차 탐침 하나 (fifth/.../_verify_v5_spool_late.py)를 그대로 옮긴 시험 (/home/jay/data/foothold/verify-1013-fix3/fourth/post-commit.py ·
spool-race.py). 도움 함수는 Codex pose_lifecycle.py 의 것을 그대로 둔다.
1. 끝 보고가 DB 에 커밋된 뒤 ACK 전에 받은 점은 끝난 실행 자취에 붙지 않는다.
2. 앞 복원 쓰기가 늦게 끝나도, 그 사이 끌 때 저장한 spool 대체 파일을 지우지 않는다.
3. 종료 뒤 받은 점이 spool 로 넘어가 다음 기동에 복원돼도 끝난 실행에 넣지 않는다.
4. Codex 6 차 sixth/probe-spool-compat.py: 받은 시각이 없는 예전 3 칸 spool 점은 시각으로만 붙는다. 끝 시각 안의 점은
   끝 표지 앞에 남고, 끝난 뒤 점은 끝난 실행에 들어가지 않는다 (탐침의 mixed 기대값만 이 규칙으로 바꿈).
5. Codex 배포 검증 probe_mixed_spool.py: 같은 끝난 실행의 앞 점 (예전 3 칸 · 꼬리표 없음) 과 뒤 점 (꼬리표) 이 함께
   복원돼도 앞 점이 버려지지 않고 시각 순서로 끝 표지 앞에 남는다."""
from datetime import datetime, timedelta, timezone
import json
import threading
import time
from uuid import UUID

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, text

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


def test_late_pose_stays_out_of_ended_run_after_spool_replay(seeded, tmp_path, monkeypatch):
    maps_fixture = maps.__wrapped__(seeded, tmp_path)
    meta = next(maps_fixture)
    s = scenario.__wrapped__(meta, seeded)
    rt = s['client'].app.state.realtime
    rid = str(seeded['robots']['mine'])
    run_id = s['started']['run_id']
    committed = threading.Event()
    release = threading.Event()
    record = runs.record

    def pending_receipt(factory, org, robot, message, *args, **kwargs):
        receipt = record(factory, org, robot, message, *args, **kwargs)
        raw = message if isinstance(message, dict) else message.model_dump(mode='json')
        if raw.get('t') == 'run.update' and raw.get('status') == 'FAILED':
            assert receipt['t'] == 'run.recorded'
            committed.set()
            assert release.wait(12)
        return receipt

    engine = create_engine(seeded['urls']['migrate'])
    monkeypatch.setattr(runs, 'record', pending_receipt)
    try:
        with agent(s['client'], seeded) as ws:
            ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
            until(lambda: rt.runs.get(rid, {}).get('run_id') == run_id)
            ws.send_json(update(s, seq=2).model_dump(mode='json', exclude_unset=True))
            until(lambda: rt.runs.get(rid, {}).get('status') == 'MOVING')
            ws.send_json(wire_state(s, 0.))
            until(lambda: xs(s) == [0.])
            time.sleep(1.10)
            ws.send_json(update(s, seq=3, status='FAILED', fail_code='ACTION_FAILED')
                         .model_dump(mode='json', exclude_unset=True))
            assert committed.wait(3)
            with s['factory']() as db:
                run = db.get(Run, UUID(run_id))
                assert run.status == 'FAILED'
                ended_at = run.ended_at
            with engine.begin() as db:
                db.execute(text('SELECT id FROM runs WHERE id=:run FOR UPDATE'), {'run': run_id})
                assert rt.runs[rid]['status'] == 'MOVING'
                ws.send_json(wire_state(s, 99.))
                until(lambda: rt.agents[rid].record_pose.get('x') == 99.)
                until(lambda: rid in rt.pose_paths)
                queued = list(rt.pose_paths[rid].points)
                assert len(queued) == 1
                _, pose, at, tag, got = queued[0]
                assert pose['x'] == 99. and tag == run_id and got > ended_at
                s['client'].portal.call(rt.settle_pose)
                payload = json.loads(rt.pose_spool().read_text())[rid]
                print('POST_COMMIT_SPOOLED', 'received', got.isoformat(), 'ended', ended_at.isoformat(),
                      'spool', [(sample[0]['x'], *sample[1:]) for sample in payload])
                assert [p.get('x') for p in path(s)] == [0., None]
            release.set()
            receive(ws, 'run.recorded', predicate=lambda f: f['report_seq'] == 3, timeout=8)
    finally:
        release.set()
        maps_fixture.close()
        engine.dispose()
    reboot = create_app(Settings(seeded['urls']['app'], seeded['org'], files_root=str(meta[2])))
    with TestClient(reboot, base_url='https://testserver'):
        until(lambda: not reboot.state.realtime.pose_paths)
    reboot.state.engine.dispose()
    observed = [p.get('x') for p in path(s)]
    print('POST_COMMIT_REPLAYED', observed)
    assert observed == [0., None], 'spool replay inserted a pose received after the terminal commit'


def send_terminal(s, ws):
    ws.send_json(update(s, seq=3, status='FAILED', fail_code='ACTION_FAILED')
                 .model_dump(mode='json', exclude_unset=True))
    assert receive(ws, 'run.recorded', timeout=8)['report_seq'] == 3


@pytest.mark.parametrize("format_and_result", ["legacy", "mixed"])
def test_spool_startup_compatibility(seeded, tmp_path, format_and_result):
    fixture = maps.__wrapped__(seeded, tmp_path)
    metadata = next(fixture)
    state = scenario.__wrapped__(metadata, seeded)
    try:
        moving(state)
        with agent(state["client"], seeded) as websocket:
            websocket.send_json(wire_state(state, 0.0))
            until(lambda: xs(state) == [0.0])
            time.sleep(1.1)
            before_end = datetime.now(timezone.utc)
            send_terminal(state, websocket)
            assert xs(state) == [0.0, None]
    finally:
        fixture.close()

    settings = Settings(seeded["urls"]["app"], seeded["org"], files_root=str(metadata[2]))
    app = create_app(settings)
    spool = app.state.realtime.pose_spool()
    rid, run_id = str(seeded["robots"]["mine"]), state["started"]["run_id"]
    now = datetime.now(timezone.utc)
    legacy = [wire_state(state, 7.0)["pose"], (before_end if format_and_result == "legacy" else now + timedelta(seconds=2)).isoformat(), run_id]
    current = [wire_state(state, 99.0)["pose"], (now + timedelta(seconds=4)).isoformat(), run_id, now.isoformat()]
    samples = {"legacy": [legacy], "mixed": [legacy, current]}[format_and_result]
    spool.parent.mkdir(parents=True, exist_ok=True)
    spool.write_text(json.dumps({rid: samples}))
    expected = {"legacy": [0.0, 7.0, None], "mixed": [0.0, None]}[format_and_result]
    try:
        with TestClient(app, base_url="https://testserver"):
            until(lambda: not spool.exists() and xs(state) == expected)
            print(format_and_result, "SLOTS", [len(point) for point in samples],
                  "REPLAY", xs(state), "SPOOL_REMOVED", not spool.exists())
    finally:
        app.state.engine.dispose()


@pytest.mark.parametrize("first_format", ["all_tagged_control", "legacy_3_fields", "current_no_tag"])
def test_replaying_valid_early_and_late_points(seeded, tmp_path, first_format):
    fixture = maps.__wrapped__(seeded, tmp_path)
    metadata = next(fixture)
    state = scenario.__wrapped__(metadata, seeded)
    try:
        moving(state)
        with agent(state["client"], seeded) as websocket:
            websocket.send_json(wire_state(state, 0.0))
            until(lambda: xs(state) == [0.0])
            time.sleep(1.1)
            early = datetime.now(timezone.utc)
            time.sleep(1.1)
            late = datetime.now(timezone.utc)
            send_terminal(state, websocket)
            assert xs(state) == [0.0, None]
            with state["factory"]() as db:
                run = db.get(Run, UUID(state["started"]["run_id"]))
                assert run.started_at < early < late < run.ended_at
    finally:
        fixture.close()

    settings = Settings(seeded["urls"]["app"], seeded["org"], files_root=str(metadata[2]))
    reboot = create_app(settings)
    spool = reboot.state.realtime.pose_spool()
    rid = str(seeded["robots"]["mine"])
    run_id = state["started"]["run_id"]
    first = [wire_state(state, 7.0)["pose"], early.isoformat(), run_id]
    if first_format != "legacy_3_fields":
        first += [early.isoformat()]
    if first_format == "current_no_tag":
        first[2] = None
    second = [wire_state(state, 8.0)["pose"], late.isoformat(), run_id, late.isoformat()]
    spool.parent.mkdir(parents=True, exist_ok=True)
    spool.write_text(json.dumps({rid: [first, second]}))
    try:
        with TestClient(reboot, base_url="https://testserver"):
            until(lambda: not spool.exists() and not reboot.state.realtime.pose_paths)
            assert xs(state) == [0.0, 7.0, 8.0, None]
    finally:
        reboot.state.engine.dispose()
