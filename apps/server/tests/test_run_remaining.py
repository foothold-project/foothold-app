"""run.remaining_m: 서버가 화면 run 상태에 남은 경로 거리 (m) 를 싣는다.
에이전트 · 서버에 계획 경로 점이 없어, 지금 위치 → 다음 경유점 → … → 끝 경유점 꺾은선 길이다."""
import time
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server.realtime import Peer, Realtime
from apps.server.fh_server.robots import presented_location
from apps.server.fh_server.runs import remaining_m, run_route
from .test_leases import Clock
from apps.server.fh_server import runs as R
from .test_realtime import agent, hello, receive, rt  # noqa: F401  (fixture)
from .test_maps import maps  # noqa: F401  (fixture)
from .test_runs import event, scenario, update  # noqa: F401  (fixture)

RUN, FLOOR, MAP = str(uuid4()), str(uuid4()), str(uuid4())
# 경유점 (3,4) → (3,0) → (6,4)
ROUTE = dict(run_id=RUN, floor_id=FLOOR, map_version_id=MAP, points=[(3.0, 4.0), (3.0, 0.0), (6.0, 4.0)])


def run(status='MOVING', done=1, total=3):
    return dict(run_id=RUN, status=status, step=done, progress=dict(done=done, total=total),
                wait_reason=None, fail_code=None)


def at(x=0.0, y=0.0, **kw):
    return dict(floor_id=FLOOR, map_version_id=MAP, x=x, y=y, yaw=0.0, confidence=None, **kw)


def test_yard_pose_uses_field_ids_without_changing_the_run_frame():
    grid = at(3.0, 4.0)
    field_floor, field_map = str(uuid4()), str(uuid4())
    latest = SimpleNamespace(yard_projection={'sim': ((FLOOR, MAP), (field_floor, field_map))})
    pipeline = SimpleNamespace(latest=latest, stamp=10.0)
    runtime = SimpleNamespace(agent_pipeline=pipeline, clock=lambda: 10.1)
    assert presented_location(runtime, 'sim', grid) == dict(
        grid, floor_id=field_floor, map_version_id=field_map, floor_context=None)
    assert grid == at(3.0, 4.0)
    assert presented_location(runtime, 'physical', grid) is grid
    pipeline.stamp = 9.0
    assert presented_location(runtime, 'sim', grid) is grid


def test_polyline_from_position_through_remaining_waypoints():
    # 손 계산: (0,0)→(3,0) = 3, (3,0)→(6,4) = 5 → 8
    assert remaining_m(run(done=1), at(0, 0), ROUTE) == 8.0
    # 첫 경유점부터: (0,0)→(3,4) = 5, →(3,0) = 4, →(6,4) = 5 → 14
    assert remaining_m(run(done=0), at(0, 0), ROUTE) == 14.0
    # 마지막 경유점만 남음: (6,0)→(6,4) = 4
    assert remaining_m(run(done=2), at(6, 0), ROUTE) == 4.0


@pytest.mark.parametrize('where', [
    None,
    at(x=None),
    at(y=None),
    dict(at(), map_version_id=str(uuid4())),   # 다른 지도판 좌표는 이 경로와 잴 수 없다
    dict(at(), floor_id=str(uuid4())),
])
def test_unknown_position_is_null(where):
    assert remaining_m(run(), where, ROUTE) is None


def test_unknown_route_is_null():
    assert remaining_m(run(), at(), None) is None
    assert remaining_m(run(), at(), dict(ROUTE, run_id=str(uuid4()))) is None   # 다른 run 의 경로
    assert remaining_m(run(total=4), at(), ROUTE) is None   # 진행 total 과 경로 점 수가 어긋남


def test_completed_is_zero_even_without_position():
    assert remaining_m(run('COMPLETED', done=3), None, ROUTE) == 0.0
    assert remaining_m(run('COMPLETED', done=3), at(), None) == 0.0


@pytest.mark.parametrize('status', ['FAILED', 'CANCELED'])
def test_stopped_short_is_null(status):
    assert remaining_m(run(status), at(), ROUTE) is None


def test_contract_field_optional_and_non_negative():
    snap = C.RunSnapshot.model_validate(run())
    assert snap.remaining_m is None
    assert C.RunSnapshot.model_validate(dict(run(), remaining_m=8.0)).remaining_m == 8.0
    with pytest.raises(Exception):
        C.RunSnapshot.model_validate(dict(run(), remaining_m=-1))


@pytest.fixture
def runtime():
    rid = str(UUID(int=1))
    peer = Peer(None, auth_checked=0, simulation=True)
    realtime = SimpleNamespace(agents={rid: peer}, clock=Clock(), arbiter=SimpleNamespace(robots={}))
    return realtime, rid, peer


def test_screen_state_carries_remaining_m(runtime):
    realtime, rid, peer = runtime
    peer.state_received_at = realtime.clock()
    peer.state.update(reported_run=run(done=1), location=dict(at(0, 0), updated_at='2026-11-30T00:00:00Z'))
    peer.route = ROUTE
    frame = Realtime.screen_state(realtime, rid)
    assert frame['run']['remaining_m'] == 8.0
    peer.state['location'] = None
    assert Realtime.screen_state(realtime, rid)['run']['remaining_m'] is None
    peer.state['reported_run'] = run('COMPLETED', done=3)
    assert Realtime.screen_state(realtime, rid)['run']['remaining_m'] == 0.0
    # 에이전트가 보낸 값은 쓰지 않는다 (서버가 잰 값만)
    peer.state.update(reported_run=dict(run(), remaining_m=1.0), location=None)
    assert Realtime.screen_state(realtime, rid)['run']['remaining_m'] is None


def test_route_from_stored_plan_and_loaded_on_run_report(scenario):  # noqa: F811
    s = scenario
    rid = str(s['seeded']['robots']['mine'])
    with agent(s['client'], s['seeded']) as ws:
        ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
        assert receive(ws, 'run.recorded')['report_seq'] == 1
        route = run_route(s['factory'], s['seeded']['org'], rid, s['started']['run_id'])
        assert route == dict(run_id=s['started']['run_id'], floor_id=s['started']['floor_id'],
            map_version_id=s['started']['map_version_id'],
            points=[(w['x'], w['y']) for w in s['body']['waypoints']])
        peer = s['client'].app.state.realtime.agents[rid]
        deadline = time.monotonic() + 2   # 영수증 뒤에 경로를 읽는다
        while getattr(peer, 'route', None) is None and time.monotonic() < deadline:
            time.sleep(.02)
        assert peer.route == route
    # 다시 붙은 에이전트가 hello 로 같은 run 을 알리면 새 연결에도 경로를 싣는다 (보고를 기다리지 않음)
    with agent(s['client'], s['seeded'], run=dict(run_id=s['started']['run_id'], status='MOVING', step=0,
            progress=dict(done=0, total=2), wait_reason=None, fail_code=None)):
        again = s['client'].app.state.realtime.agents[rid]
        assert again is not peer
        deadline = time.monotonic() + 2   # hello 의 경로 읽기는 따로 작업으로 돈다
        while again.route is None and time.monotonic() < deadline:
            time.sleep(.02)
        assert again.route == route
    assert run_route(s['factory'], s['seeded']['org'], rid, str(uuid4())) is None


def started_run(s):
    return dict(run_id=s['started']['run_id'], status='MOVING', step=0,
                progress=dict(done=0, total=2), wait_reason=None, fail_code=None)


def test_slow_route_read_does_not_hold_stop_and_lease_frames(client, seeded, rt, monkeypatch):
    """hello 길의 경로 읽기는 writer 를 막지 않는다: 2 초 걸리는 읽기 동안에도 lease · stop 이 바로 나간다."""
    calls = []

    def slow(*args):
        calls.append(args)
        time.sleep(2)
        return None
    monkeypatch.setattr(R, 'run_route', slow)
    rid = seeded['robots']['mine']
    with client.websocket_connect('wss://testserver/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ws:
        began = time.monotonic()
        frame = hello()
        frame['run'] = dict(run_id=str(uuid4()), status='MOVING', step=0,
                            progress=dict(done=0, total=1), wait_reason=None, fail_code=None)
        ws.send_json(frame)
        assert receive(ws, 'lease', timeout=1)['lease_id'] is None
        receive(ws, 'stop', timeout=1)
        assert time.monotonic() - began < 1.5
    assert calls  # 경로 읽기 자체는 일어났다


def test_route_read_failure_keeps_run_reports_and_connection(scenario, monkeypatch):  # noqa: F811
    s = scenario
    rid = str(s['seeded']['robots']['mine'])

    def broken(*args):
        raise RuntimeError('route storage down')
    monkeypatch.setattr(R, 'run_route', broken)
    realtime = s['client'].app.state.realtime
    with agent(s['client'], s['seeded']) as ws:
        peer = realtime.agents[rid]
        ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
        assert receive(ws, 'run.recorded')['report_seq'] == 1
        ws.send_json(update(s).model_dump(mode='json', exclude_unset=True))
        # 다음 보고도 받고, 거부 (RETRY) 없이 같은 연결이 산다
        got = receive(ws, predicate=lambda m: m.get('t') in ('run.recorded', 'run.report_rejected'))
        assert got == dict(t='run.recorded', agent_instance_id=s['instance'], report_seq=2)
        assert realtime.agents[rid] is peer and not peer.closing
        assert peer.route is None
    assert [r.status for r in stored_runs(s)] == ['MOVING']


def stored_runs(s):
    from sqlalchemy import select
    from apps.server.fh_server.models import Run
    with s['factory']() as db:
        return list(db.scalars(select(Run)))


def test_route_read_once_per_run_not_per_report(scenario, monkeypatch):  # noqa: F811
    s = scenario
    rid = str(s['seeded']['robots']['mine'])
    calls = []
    real = R.run_route

    def counted(*args):
        calls.append(args)
        return real(*args)
    monkeypatch.setattr(R, 'run_route', counted)
    with agent(s['client'], s['seeded']) as ws:
        ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
        assert receive(ws, 'run.recorded')['report_seq'] == 1
        for seq, status in ((2, 'MOVING'), (3, 'AT_WAYPOINT'), (4, 'MOVING')):
            ws.send_json(update(s, seq=seq, status=status).model_dump(mode='json', exclude_unset=True))
            assert receive(ws, 'run.recorded')['report_seq'] == seq
        deadline = time.monotonic() + 2
        while s['client'].app.state.realtime.agents[rid].route is None and time.monotonic() < deadline:
            time.sleep(.02)
        assert s['client'].app.state.realtime.agents[rid].route is not None
    assert len(calls) == 1


def test_route_never_written_to_closed_or_replaced_peer():
    import asyncio
    rid = str(UUID(int=1))

    async def read(function, *args):
        return ROUTE
    for case in ('closing', 'replaced'):
        peer = Peer(None, auth_checked=0, simulation=True)
        realtime = SimpleNamespace(agents={rid: peer}, read=read, run_factory=None,
                                   settings=SimpleNamespace(org_id=None))
        if case == 'closing':
            peer.closing = True
        else:
            realtime.agents[rid] = Peer(None, auth_checked=0, simulation=True)
        asyncio.run(Realtime.load_route(realtime, rid, peer, RUN))
        assert peer.route is None and realtime.agents[rid].route is None
    peer = Peer(None, auth_checked=0, simulation=True)
    realtime = SimpleNamespace(agents={rid: peer}, read=read, run_factory=None, settings=SimpleNamespace(org_id=None))
    asyncio.run(Realtime.load_route(realtime, rid, peer, RUN))
    assert peer.route == ROUTE   # 같은 시험 틀에서 열린 peer 에는 쓴다


def test_pose_sample_storage_timeout_keeps_the_link(scenario, monkeypatch):  # noqa: F811
    """8830 12/07: 자취 점 DB 쓰기가 2 초 기한을 넘으면 run_report_writer 가 로그 없이 1013 으로 닫았다
    (뒤따른 보내기 실패가 send_failed 로 이름 붙음). 점 하나만 버리고 링크와 다음 보고는 그대로여야 한다."""
    import asyncio
    s = scenario
    rid = str(s['seeded']['robots']['mine'])
    calls = []

    def slow(*args):
        calls.append(args)
        raise asyncio.TimeoutError()   # Realtime.read 의 2 초 기한 초과와 같은 예외
    monkeypatch.setattr(R, 'sample_path', slow)
    realtime = s['client'].app.state.realtime
    with agent(s['client'], s['seeded']) as ws:
        peer = realtime.agents[rid]

        async def drop_two():
            from datetime import datetime, timezone
            for _ in range(2):
                peer.run_reports.put_nowait(('pose', dict(at(1.0, 2.0), soc=50.0), datetime.now(timezone.utc)))
            await asyncio.wait_for(peer.run_reports.join(), 2)
        s['client'].portal.call(drop_two)
        assert len(calls) == 2
        assert realtime.agents[rid] is peer and not peer.closing and peer.close_reason is None
        assert peer.pose_drops == 2
        ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
        assert receive(ws, 'run.recorded')['report_seq'] == 1


def test_pose_sample_skips_while_the_timed_out_write_still_runs(scenario, monkeypatch):  # noqa: F811
    """기한을 넘긴 자취 점 쓰기가 스레드에서 아직 돌면 다음 점은 쓰지 않고 건너뛴다 (쓰기가 쌓이지 않음)."""
    import asyncio
    import threading
    from apps.server.fh_server import realtime as RT
    s = scenario
    rid = str(s['seeded']['robots']['mine'])
    release, calls = threading.Event(), []

    def stuck(*args):
        calls.append(args)
        release.wait(5)
    monkeypatch.setattr(R, 'sample_path', stuck)
    monkeypatch.setattr(RT, 'DB_READ_TIMEOUT', .2)
    realtime = s['client'].app.state.realtime
    try:
        with agent(s['client'], s['seeded']) as ws:
            peer = realtime.agents[rid]

            async def three():
                from datetime import datetime, timezone
                for _ in range(3):
                    peer.run_reports.put_nowait(('pose', at(1.0, 2.0), datetime.now(timezone.utc)))
                await asyncio.wait_for(peer.run_reports.join(), 2)
            s['client'].portal.call(three)
            assert len(calls) == 1 and peer.pose_drops == 3   # 기한 넘김 1 + 건너뜀 2
            assert realtime.agents[rid] is peer and not peer.closing
            release.set()
            ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
            assert receive(ws, 'run.recorded')['report_seq'] == 1
    finally:
        release.set()
