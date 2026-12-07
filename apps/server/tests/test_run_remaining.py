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


def test_pose_write_failure_keeps_the_points_and_the_link(scenario, monkeypatch):  # noqa: F811
    """8830 12/07: 자취 점 쓰기가 2 초 기한을 넘으면 로그 없이 1013 으로 닫았다 (send_failed 1,479). 그 뒤 고침은 점을
    버려 자취가 끊겨 보였다 (VERIFY-1013 잠금 15/16). 이제 쓰기가 실패해도 점은 버퍼에 남고 링크 · 보고는 그대로."""
    import asyncio
    from datetime import datetime, timezone
    s = scenario
    rid = str(s['seeded']['robots']['mine'])
    calls = []

    def slow(*args, **kw):
        calls.append(args)
        raise asyncio.TimeoutError()
    monkeypatch.setattr(R, 'sample_paths', slow)
    realtime = s['client'].app.state.realtime
    with agent(s['client'], s['seeded']) as ws:
        peer = realtime.agents[rid]

        async def two():
            for _ in range(2):
                realtime.queue_pose(rid, peer, dict(at(1.0, 2.0), soc=50.0), datetime.now(timezone.utc))
            with pytest.raises(asyncio.TimeoutError):
                await realtime.flush_pose(rid)
        s['client'].portal.call(two)
        assert len(calls) == 1 and len(realtime.pose_paths[rid].points) == 2   # 버리지 않음 · 다음에 다시
        assert realtime.agents[rid] is peer and not peer.closing and peer.close_reason is None
        assert peer.run_reports.qsize() == 0   # 자취 점은 보고 큐를 쓰지 않는다
        ws.send_json(event(s).model_dump(mode='json', exclude_unset=True))
        assert receive(ws, 'run.recorded')['report_seq'] == 1


def test_pose_points_wait_out_a_locked_run_row_without_a_gap(scenario):  # noqa: F811
    """실행 행이 잠겨 있으면 자취 쓰기는 기다리지 않고 (SKIP LOCKED) 점을 남긴다. 풀리면 1 초 간격 그대로 다 붙는다."""
    import asyncio
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import text
    from .test_runs import save, stored
    s = scenario
    save(s, event(s))
    rid = str(s['seeded']['robots']['mine'])
    before = len(stored(s)[0].path_actual)
    ns = SimpleNamespace(pose_paths={}, pose_task=SimpleNamespace(done=lambda: False), pose_factory=s['factory'],
                         settings=SimpleNamespace(org_id=s['seeded']['org']), clock=time.monotonic)
    t0 = datetime.now(timezone.utc) + timedelta(seconds=1)
    pose = dict(floor_id=s['started']['floor_id'], map_version_id=s['started']['map_version_id'], yaw=0.)
    for k, offset in enumerate((0, 1, 2, 2.5)):
        Realtime.queue_pose(ns, rid, None, dict(pose, x=float(k), y=0.), t0 + timedelta(seconds=offset))

    async def flush():
        return await Realtime.flush_pose(ns, rid)
    with s['factory'].begin() as db:
        db.execute(text('SELECT id FROM runs WHERE id = :id FOR UPDATE'), {'id': s['started']['run_id']})
        started = time.monotonic()
        assert asyncio.run(flush()) == 'locked'
        assert time.monotonic() - started < .9   # 잠금 기한 (1 초) 을 기다리지 않음
    assert len(ns.pose_paths[rid].points) == 4 and len(stored(s)[0].path_actual) == before
    assert asyncio.run(flush()) is None
    path = stored(s)[0].path_actual[before:]
    assert [p['x'] for p in path] == [0., 1., 2.] and rid not in ns.pose_paths


def test_end_marker_appends_after_a_concurrent_path_point(scenario):  # noqa: F811
    """끝 보고가 읽은 뒤 커밋된 자취 점을 끝 표지가 덮지 않는다 (VERIFY-1013 2 절 lost update)."""
    from datetime import datetime, timedelta, timezone
    from apps.server.fh_server.models import Run
    from .test_runs import save, stored
    s = scenario
    save(s, event(s))
    rid = str(s['seeded']['robots']['mine'])
    before = len(stored(s)[0].path_actual)
    pose = dict(floor_id=s['started']['floor_id'], map_version_id=s['started']['map_version_id'], x=1., y=2., yaw=0.)
    with s['factory'].begin() as db:
        run = db.get(Run, UUID(s['started']['run_id']))
        assert len(run.path_actual) == before   # 끝 보고가 먼저 읽음
        R.sample_path(s['factory'], s['seeded']['org'], rid, pose, datetime.now(timezone.utc) + timedelta(seconds=1))
        run.path_actual = R.append_path([{'soc': 70., 'end': True}])
        db.flush()
    path = stored(s)[0].path_actual[before:]
    assert [p.get('x') for p in path] == [1., None] and path[-1]['end'] is True
