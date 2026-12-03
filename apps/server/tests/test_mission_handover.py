"""임무 넘기기 (팀장 21:32 승인 · mai 21:38): 조종 끝내기의 셋째 고름.

조종권을 쥔 사람이 POST /robots/{A}/mission/handover {to_robot_id: B, lease_id} 를 보내면, 서버가 B 에 같은 시나리오
판을 A 의 남은 첫 지점부터 시작하고 (예약 실행과 같은 RUN 조종권 길 · run.start start_from), B 의 시작이 확인되면 A 에
run.control return (충전 자리로) 을 보낸다. 끝나면 두 로봇 화면에 사건 (RUN_HANDOVER · RUN_HANDOVER_RECEIVED) 이 간다.
받는 로봇: 대기 중 · 배터리 30 % 초과 · 같은 층 · 지도 판. 가짜 에이전트 소켓만 쓴다 (로봇 · Jetson 없음).
"""
from contextlib import ExitStack
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import scheduler as S
from apps.server.fh_server.models import Assignment, Event, Robot, Run
from .test_realtime import app_token, hello, receive, reply, screen, send
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import FakeAgent, T0, add_slot, agent_ws, demo, slot_row  # noqa: F401

URL = '/api/v1/robots/{}/mission/handover'


class Agent(FakeAgent):
    """FakeAgent + a pose and a battery, and a run that answers return (충전 자리로 · 남은 지점 건너뜀)."""
    def __init__(self, ws, *, soc=80.0, floor=None, run_total=3, **kw):
        super().__init__(ws, **kw)
        self.soc, self.floor, self.run_total = soc, floor, run_total

    def state(self):
        floor_id, map_version_id = self.floor or (None, None)
        body = dict(t='state', pose={'floor_id': floor_id, 'map_version_id': map_version_id,
                                     'x': 1.0, 'y': 2.0, 'yaw': 0.0, 'confidence': 1.0},
                    speed=None, battery={'soc': self.soc}, latched=self.latched, stop_gen=self.gen,
                    stop_ref=self.stop_ref, applied=[0, 0, 0], mode='FREE', reported_run=self.run)
        if self.run_result is not None:
            body['run_result'] = self.run_result
        self.ws.send_json(body)

    def pump(self):
        before = len(self.seen)
        super().pump()
        for f in self.seen[before:]:
            if f.get('t') == 'run.control' and f.get('op') == 'return' and self.run:
                self.run_result = dict(request_id=f['request_id'], op='return', run_id=f['run_id'],
                                       status='SUCCEEDED', code='OK')
                self.run = {**self.run, 'status': 'MOVING', 'progress': {'done': self.run['progress']['total'],
                                                                         'total': self.run['progress']['total']}}
            if f.get('t') == 'run.start' and self.run and self.run['run_id'] == f['run_id']:
                total = self.run_total
                start = f.get('start_from') or 0
                self.run = {**self.run, 'step': start, 'progress': {'done': start, 'total': total}}
        if len(self.seen) > before:
            self.state()


@pytest.fixture
def pair(demo, seeded):
    """A (mine) runs a 3-point scenario from a schedule slot; B (theirs, one's demo robot) waits idle."""
    client, sched, clock = demo
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(Robot, seeded['robots']['theirs'])
        row.simulation, row.owner_user_id = True, seeded['users']['one']
        db.commit()
    engine.dispose()
    client.app.state.scheduler = sched  # the endpoint queues on the app's scheduler; the test ticks this one
    good = synthetic_assignment(seeded)
    slot_id = add_slot(seeded, good)
    clock[0] = T0 + timedelta(minutes=3)
    return client, sched, clock, good, slot_id


def store_run(seeded, good, run_id, robot='mine'):
    """A's run row, as run.started would have written it (the fake agent writes no run reports)."""
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        version = db.scalar(select(Assignment.scenario_version_id).where(Assignment.id == UUID(good['assignment_id'])))
        db.add(Run(id=UUID(run_id), org_id=seeded['org'], robot_id=seeded['robots'][robot], simulation=True,
                   assignment_id=UUID(good['assignment_id']), scenario_version_id=version,
                   floor_id=UUID(good['floor_id']), map_version_id=UUID(good['map_version_id']),
                   started_by=seeded['users']['one'], device_id=uuid4(), surface='pc', screen_id=uuid4(),
                   agent_instance_id=uuid4(), status='MOVING', step=1, progress={'done': 1, 'total': 3}, plan={}))
        db.commit()
    engine.dispose()


def events(seeded, code):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        rows = [(e.robot_id, e.user_id, e.data, e.message) for e in db.scalars(select(Event).where(Event.code == code))]
    engine.dispose()
    return rows


def tick(client, sched, *agents, n=1):
    for _ in range(n):
        for a in agents:
            a.pump()
        client.portal.call(sched.tick)
        for a in agents:
            a.pump()


class Scene:
    """A walks (step 1 of 3 done), B idle on the same map; one holds A's USER lease (A PAUSED)."""
    def __init__(self, client, sched, seeded, good, slot_id, a, b, sc):
        self.client, self.sched, self.seeded, self.good, self.a, self.b, self.sc = client, sched, seeded, good, a, b, sc
        self.rt = client.app.state.realtime
        self.A, self.B = str(seeded['robots']['mine']), str(seeded['robots']['theirs'])
        self.agents = (a,) if b is None else (a, b)
        for _ in range(40):
            tick(client, sched, *self.agents)
            if slot_row(seeded, slot_id)['state'] == 'STARTED':
                break
        assert slot_row(seeded, slot_id)['state'] == 'STARTED'
        self.run_id = str(S.run_id_for(slot_id))
        a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
        store_run(seeded, good, self.run_id)
        assert reply(sc, send(sc, 'lease.take', self.A))['ok']
        for _ in range(20):
            a.pump()
            holder = self.rt.arbiter.robot(self.A).holder
            if holder is not None and holder.holder_type == 'USER':
                break
        self.lease = self.rt.arbiter.robot(self.A).holder.lease_id
        assert a.run['status'] == 'PAUSED'
        if b is not None:
            b.pump()

    def post(self, headers, **body):
        payload = {'to_robot_id': self.B, 'lease_id': self.lease, **body}
        return self.client.post(URL.format(self.A), json=payload, headers=headers)


def scene(pair, seeded):
    client, sched, clock, good, slot_id = pair
    floor = (good['floor_id'], good['map_version_id'])
    return client, sched, good, slot_id, floor, None


def test_handover_starts_the_rest_on_b_then_sends_a_home(pair, seeded):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            assert reply(sc, send(sc, 'sub', robots=[s.A, s.B], streams=['state']))['ok']
            got = s.post(headers)
            assert got.status_code == 202, got.json()
            body = got.json()
            assert (body['from_robot_id'], body['to_robot_id'], body['from_run_id']) == (s.A, s.B, s.run_id)
            assert (body['scenario_id'], body['scenario_version']) == (good['scenario_id'], 1)
            assert body['start_idx'] == 1 and body['points'] == 2 and body['scenario_name'] == 'synthetic'
            assert body['to_run_id'] != s.run_id
            # Nothing goes to A until B's start is confirmed.
            assert not [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'return']
            for _ in range(30):
                tick(client, sched, a, b)
                if any(f.get('t') == 'run.control' and f.get('op') == 'return' for f in a.seen):
                    break
            [start] = [f for f in b.seen if f.get('t') == 'run.start']
            assert start['run_id'] == body['to_run_id'] and start['start_from'] == 1
            assert (start['scenario_id'], start['scenario_version']) == (good['scenario_id'], 1)
            assert start['floor_id'] == good['floor_id'] and start['map_version_id'] == good['map_version_id']
            assert start['user_id'] == str(seeded['users']['one'])
            holder = s.rt.arbiter.robot(s.B).holder
            assert holder.holder_type == 'RUN' and holder.actor is None and start['lease_id'] == holder.lease_id
            [home] = [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'return']
            assert home['run_id'] == s.run_id and home['lease_id'] == s.lease
            # A's person still holds A; the screen hears the event, then lets go like after a plain return.
            assert s.rt.arbiter.robot(s.A).holder.holder_type == 'USER'
            frame = receive(sc, 'event', predicate=lambda m: m.get('code') == 'RUN_HANDOVER', timeout=4)
            assert frame['robot_id'] == s.A
            assert frame['data']['to_robot_id'] == s.B and frame['data']['to_run_id'] == body['to_run_id']
            assert frame['data']['points'] == 2 and frame['data']['return_code'] is None
            received = receive(sc, 'event', predicate=lambda m: m.get('code') == 'RUN_HANDOVER_RECEIVED', timeout=4)
            assert received['robot_id'] == s.B and received['data']['from_robot_id'] == s.A
            assert reply(sc, send(sc, 'lease.release', s.A))['ok']
            a.pump()
            assert s.rt.arbiter.robot(s.A).holder.holder_type == 'RUN'  # the return leg keeps walking (RUN_HANDBACK)
    [(robot, user, data, message)] = events(seeded, 'RUN_HANDOVER')
    assert robot == seeded['robots']['mine'] and user == seeded['users']['one']
    assert message.endswith("one님이 mine 'synthetic' 남은 지점 2곳을 다른 로봇에 넘겼습니다.")
    [(robot, _, _, message)] = events(seeded, 'RUN_HANDOVER_RECEIVED')
    assert robot == seeded['robots']['theirs'] and message.endswith("theirs가 'synthetic' 남은 지점 2곳을 넘겨받아 시작했습니다.")


def test_handover_creates_b_assignment_only_when_missing(pair, seeded):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            assert s.post(headers).status_code == 202
            for _ in range(30):
                tick(client, sched, a, b)
            [start] = [f for f in b.seen if f.get('t') == 'run.start']
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        rows = db.scalars(select(Assignment).where(Assignment.robot_id == seeded['robots']['theirs'])).all()
    engine.dispose()
    assert [(str(r.id), r.status) for r in rows] == [(start['assignment_id'], 'ACTIVE')]


def test_b_start_refused_leaves_a_paused_with_its_person(pair, seeded):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor, result='NAV_UNAVAILABLE')
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            assert reply(sc, send(sc, 'sub', robots=[s.A], streams=['state']))['ok']
            assert s.post(headers).status_code == 202
            for _ in range(30):
                tick(client, sched, a, b)
                if events(seeded, 'RUN_HANDOVER_FAILED'):
                    break
            frame = receive(sc, 'event', predicate=lambda m: m.get('code') == 'RUN_HANDOVER_FAILED', timeout=4)
            assert frame['data']['reason'] == 'NAV_UNAVAILABLE' and frame['data']['to_robot_id'] == s.B
            assert not [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'return']
            assert a.run['status'] == 'PAUSED'
            holder = s.rt.arbiter.robot(s.A).holder
            assert holder.holder_type == 'USER' and holder.lease_id == s.lease
            assert s.rt.arbiter.robot(s.B).holder is None  # B's RUN lease goes back
    assert events(seeded, 'RUN_HANDOVER') == []


@pytest.mark.parametrize('case,status,code', [
    ('self', 422, 'HANDOVER_SELF'),
    ('unknown', 404, 'NOT_FOUND'),
    ('not_owner', 403, 'HANDOVER_FORBIDDEN'),
    ('other_lease', 409, 'HANDOVER_NOT_CONTROLLER'),
    ('other_user', 409, 'HANDOVER_NOT_CONTROLLER'),
    ('no_points_left', 409, 'HANDOVER_NO_MISSION'),
    ('offline', 409, 'HANDOVER_TARGET_OFFLINE'),
    ('busy', 409, 'HANDOVER_TARGET_BUSY'),
    ('latched', 409, 'HANDOVER_TARGET_BUSY'),
    ('battery_30', 409, 'HANDOVER_TARGET_BATTERY'),
    ('battery_unknown', 409, 'HANDOVER_TARGET_BATTERY'),
    ('other_map', 409, 'HANDOVER_TARGET_MAP'),
    ('no_pose', 409, 'HANDOVER_TARGET_MAP'),
])
def test_refusals_send_nothing_to_either_robot(pair, seeded, case, status, code):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    if case == 'not_owner':
        engine = create_engine(seeded['urls']['migrate'])
        with DBSession(engine) as db:
            db.get(Robot, seeded['robots']['theirs']).owner_user_id = seeded['users']['two']
            db.commit()
        engine.dispose()
    b_floor = (good['floor_id'], str(uuid4())) if case == 'other_map' else None if case == 'no_pose' else floor
    soc = 30.0 if case == 'battery_30' else None if case == 'battery_unknown' else 80.0
    with ExitStack() as stack:
        wa = stack.enter_context(agent_ws(client, seeded))
        wa.send_json(hello())
        a, b = Agent(wa, floor=floor), None
        if case != 'offline':
            wb = stack.enter_context(agent_ws(client, seeded, robot='theirs'))
            wb.send_json(hello())
            b = Agent(wb, floor=b_floor, soc=soc, latched=case == 'latched')
        agents = (a,) if b is None else (a, b)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            if case == 'busy':
                b.run = dict(run_id=str(uuid4()), status='MOVING', step=0, progress={'done': 0, 'total': 1},
                             wait_reason=None, fail_code=None)
            if case == 'no_points_left':
                a.run = {**a.run, 'step': 3, 'progress': {'done': 3, 'total': 3}}
            for agent in agents:
                agent.pump()
            before_a, before_b = len(a.seen), len(b.seen) if b is not None else 0
            body = {}
            if case == 'self':
                body['to_robot_id'] = s.A
            if case == 'unknown':
                body['to_robot_id'] = str(uuid4())
            if case == 'other_lease':
                body['lease_id'] = str(uuid4())
            who = app_token(client, 'admin') if case == 'other_user' else headers
            got = s.post(who, **body)
            assert (got.status_code, got.json()['error']['code']) == (status, code), got.json()
            if case == 'battery_30':
                assert got.json()['error']['detail']['battery_pct'] == 30.0
            if case in ('busy', 'latched'):
                assert got.json()['error']['detail']['reason'] == ('RUN_ACTIVE' if case == 'busy' else 'STOP_LATCHED')
            tick(client, sched, *agents, n=3)
            assert [f.get('t') for f in a.seen[before_a:] if f.get('t') in ('run.control', 'run.start', 'stop')] == []
            if b is not None:
                assert [f.get('t') for f in b.seen[before_b:] if f.get('t') in ('run.start', 'stop', 'lease')] == []
            holder = s.rt.arbiter.robot(s.A).holder
            assert holder.holder_type == 'USER' and holder.lease_id == s.lease


def test_contract_start_from_is_optional_and_bounded():
    from pydantic import ValidationError
    from apps.contracts import models as C
    base = dict(request_id='r', user_id=uuid4(), lease_id=uuid4(), run_id=uuid4(), screen_id=uuid4(),
                scenario_id=uuid4(), scenario_version=1, floor_id=uuid4(), map_version_id=uuid4(), assignment_id=uuid4())
    assert 'start_from' not in C.AgentRunStart(**base).model_dump(mode='json')
    assert C.AgentRunStart(**base, start_from=2).model_dump(mode='json')['start_from'] == 2
    for bad in (-1, 201, True, '1'):
        with pytest.raises(ValidationError):
            C.AgentRunStart(**base, start_from=bad)
    assert 'HANDOVER' in C.RunWaypointSkipped.model_fields['reason'].annotation.__args__


def test_a_mission_being_handed_over_is_not_handed_to_another_robot_too(pair, seeded):
    """Two robots never take the same remaining points: while B starts, a second handover from A is refused."""
    from apps.server.fh_server.security import digest
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        third = Robot(org_id=seeded['org'], name='third', model='unitree_go2', owner_user_id=seeded['users']['one'],
                      agent_token_hash=b'', simulation=True)
        db.add(third)
        db.flush()
        third.agent_token_hash = digest('fake-test-' + str(third.id))
        db.commit()
        third_id = str(third.id)
    engine.dispose()
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb, \
            client.websocket_connect('wss://testserver/api/v1/agent/ws',
                                     headers={'authorization': 'Bearer fake-test-' + third_id}) as wc:
        for ws in (wa, wb, wc):
            ws.send_json(hello())
        a, b, c = Agent(wa, floor=floor), Agent(wb, floor=floor), Agent(wc, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            c.pump()
            before = len(c.seen)
            assert s.post(headers).status_code == 202
            c.pump()
            got = s.post(headers, to_robot_id=third_id)
            assert (got.status_code, got.json()['error']['code']) == (409, 'HANDOVER_NO_MISSION')
            assert got.json()['error']['detail']['reason'] == 'HANDOVER_PENDING'
            tick(client, sched, a, b, c, n=3)
            assert not [f for f in c.seen[before:] if f.get('t') in ('run.start', 'stop', 'lease')]


def status(client, headers, robot, handover_id):
    return client.get(URL.format(robot) + '/' + str(handover_id), headers=headers)


def test_status_goes_pending_then_done_with_the_handover_values(pair, seeded):
    """GET .../mission/handover/{id} (app-design 21:59): the web asks again when no event came."""
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            body = s.post(headers).json()
            got = status(client, headers, s.A, body['handover_id'])
            assert got.status_code == 200, got.json()
            assert got.json() == {**body, 'state': 'PENDING', 'return_code': None, 'reason': None}
            for _ in range(30):
                tick(client, sched, a, b)
                if status(client, headers, s.A, body['handover_id']).json()['state'] != 'PENDING':
                    break
            got = status(client, headers, s.A, body['handover_id']).json()
            assert got == {**body, 'state': 'DONE', 'return_code': None, 'reason': None}
            assert any(f.get('t') == 'run.control' and f.get('op') == 'return' for f in a.seen)


def test_status_failed_names_the_reason_and_unknown_or_foreign_ids_are_refused(pair, seeded):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor, result='NAV_UNAVAILABLE')
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            body = s.post(headers).json()
            for _ in range(30):
                tick(client, sched, a, b)
                if status(client, headers, s.A, body['handover_id']).json()['state'] != 'PENDING':
                    break
            got = status(client, headers, s.A, body['handover_id']).json()
            assert (got['state'], got['reason'], got['return_code']) == ('FAILED', 'NAV_UNAVAILABLE', None)
            # Unknown id (also: a restarted server) and the id under the other robot's path: 404 HANDOVER_UNKNOWN.
            for robot, ident in ((s.A, uuid4()), (s.B, body['handover_id'])):
                got = status(client, headers, robot, ident)
                assert (got.status_code, got.json()['error']['code']) == (404, 'HANDOVER_UNKNOWN')
            # Same rights as the POST: someone who does not own both robots.
            engine = create_engine(seeded['urls']['migrate'])
            with DBSession(engine) as db:
                db.get(Robot, seeded['robots']['theirs']).owner_user_id = seeded['users']['two']
                db.commit()
            engine.dispose()
            got = status(client, headers, s.A, body['handover_id'])
            assert (got.status_code, got.json()['error']['code']) == (403, 'HANDOVER_FORBIDDEN')
            got = status(client, app_token(client, 'two'), s.A, body['handover_id'])
            assert (got.status_code, got.json()['error']['code']) == (403, 'HANDOVER_FORBIDDEN')


def test_finished_status_is_kept_ten_minutes(pair, seeded):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor, result='NAV_UNAVAILABLE')
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            body = s.post(headers).json()
            for _ in range(30):
                tick(client, sched, a, b)
                if status(client, headers, s.A, body['handover_id']).json()['state'] != 'PENDING':
                    break
            record = sched.handover_records[UUID(body['handover_id'])]
            record['ended_at'] -= 599
            assert status(client, headers, s.A, body['handover_id']).status_code == 200
            record['ended_at'] -= 2
            got = status(client, headers, s.A, body['handover_id'])
            assert (got.status_code, got.json()['error']['code']) == (404, 'HANDOVER_UNKNOWN')


def test_b_run_lease_goes_back_when_the_handed_run_ends(pair, seeded):
    """reviewer 22:22 H10 · H17: after a handover B's RUN lease follows its run (handoffs[b]) and B is no longer a
    scheduled run; when B's run ends the lease goes back, so a person can take B again."""
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            got = s.post(headers)
            assert got.status_code == 202, got.json()
            to_run = got.json()['to_run_id']
            for _ in range(30):
                tick(client, sched, a, b)
                if any(f.get('t') == 'run.control' and f.get('op') == 'return' for f in a.seen):
                    break
            holder = s.rt.arbiter.robot(s.B).holder
            assert holder.holder_type == 'RUN' and holder.actor is None
            assert s.rt.__dict__.get('handoffs', {}).get(s.B) == (to_run, holder.lease_id)  # H10
            assert s.B not in s.rt.scheduled_runs  # H17
            b.run = {**b.run, 'status': 'COMPLETED'}
            for _ in range(10):
                b.state()
                tick(client, sched, a, b)
                if s.rt.arbiter.robot(s.B).holder is None:
                    break
            assert s.rt.arbiter.robot(s.B).holder is None
            assert s.B not in s.rt.__dict__.get('handoffs', {})


def real_spare(monkeypatch):
    """B stands for the real Go2 X spare at the decision point only: a fake agent cannot pass the real pose ·
    field approval path, and the real start machine is the schedule's own (tested there)."""
    from apps.server.fh_server import handover as H
    monkeypatch.setattr(H, 'needs_start', lambda robot: True)


def test_needs_start_only_for_real_robots():
    from types import SimpleNamespace
    from apps.server.fh_server.handover import needs_start
    assert needs_start(SimpleNamespace(simulation=False)) is True
    assert needs_start(SimpleNamespace(simulation=True)) is False

def test_real_spare_waits_for_a_person_start_then_starts(pair, seeded, monkeypatch):
    """MS51 (팀장 12/02 04:43): 실기 예비 로봇은 넘겨받아도 사람이 「시작」 을 눌러야 움직인다. 시뮬은 위 시험처럼 바로."""
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            real_spare(monkeypatch)
            got = s.post(headers)
            assert got.status_code == 202, got.json()
            body = got.json()
            assert body['wait_start'] is True
            tick(client, sched, a, b, n=10)
            assert not [f for f in b.seen if f.get('t') == 'run.start']  # B does not move on its own
            assert not [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'return']
            assert status(client, headers, s.A, body['handover_id']).json()['state'] == 'WAITING_START'
            assert s.post(headers).json()['error']['detail']['reason'] == 'HANDOVER_PENDING'  # one handover per mission
            start = URL.format(s.A) + '/' + body['handover_id'] + '/start'
            wrong = client.post(start, json={'lease_id': str(uuid4())}, headers=headers)
            assert (wrong.status_code, wrong.json()['error']['code']) == (409, 'HANDOVER_NOT_CONTROLLER')
            got = client.post(start, json={'lease_id': s.lease}, headers=headers)
            assert got.status_code == 202, got.json()
            again = client.post(start, json={'lease_id': s.lease}, headers=headers)
            assert (again.status_code, again.json()['error']['code']) == (409, 'HANDOVER_NOT_WAITING')
            assert status(client, headers, s.A, body['handover_id']).json()['state'] in ('PENDING', 'DONE')
            for _ in range(30):
                tick(client, sched, a, b)
                if any(f.get('t') == 'run.start' for f in b.seen):
                    break
            [run_start] = [f for f in b.seen if f.get('t') == 'run.start']
            assert run_start['run_id'] == body['to_run_id'] and run_start['start_from'] == 1


def test_real_spare_start_not_pressed_times_out(pair, seeded, monkeypatch):
    client, sched, good, slot_id, floor, _ = scene(pair, seeded)
    headers = app_token(client)
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, robot='theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Agent(wa, floor=floor), Agent(wb, floor=floor)
        with screen(client, headers) as sc:
            s = Scene(client, sched, seeded, good, slot_id, a, b, sc)
            real_spare(monkeypatch)
            body = s.post(headers).json()
            row = sched.handover_records[UUID(body['handover_id'])]
            row['waiting_since'] -= 601
            got = status(client, headers, s.A, body['handover_id']).json()
            assert (got['state'], got['reason']) == ('FAILED', 'START_TIMEOUT')
            assert not [f for f in b.seen if f.get('t') == 'run.start']
            assert s.rt.arbiter.robot(s.A).holder.holder_type == 'USER'
