"""Run the installation Session, real goal follower and Go2 sink against fake devices."""
from concurrent.futures import Future
import math
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest

from foothold_agent.executor.run_outbox import RunOutbox
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.goal import occupancy_from_raster
from foothold_agent.go2_direct.server import ServerSink
from foothold_agent.go2_direct.sink import Go2Sink
from foothold_agent.link.client import Client, Settings
from foothold_agent.safety.core import Z
from foothold_agent.setup.mission import RealMission
from foothold_agent.setup.runtime import GatedSession
from test_go2_direct import Clock, FakeSport
from test_go2_feedback import low, sport
from test_go2_remote_priority import packet


class FakeRunner:
    def __init__(self, policy):
        self.policy, self.velocities, self.stops = policy, [], []

    def poll(self):
        pass

    def status(self):
        return dict(phase='policy', policy=self.policy, stopped=False, remote=False)

    def velocity(self, velocity):
        self.velocities.append(velocity)

    def stop(self, on, stop_id):
        self.stops.append(on)

    def take_acks(self):
        return []

    def close(self):
        pass


class Locator:
    def __init__(self, request, clock):
        self.request, self.clock = request, clock
        self.x = self.y = self.yaw = 0.
        self.digest = 'f' * 64
        self.image = SimpleNamespace(width=100, height=100, resolution=.1,
            origin_x=-5., origin_y=-5., origin_yaw=0., pixels=[bytes([254])*100]*100)
        self.occupancy = occupancy_from_raster(self.image)

    def raster(self):
        return (self.request['map_version_id'], self.digest), self.image

    def grid(self, map_version_id):
        return self.occupancy if map_version_id == self.request['map_version_id'] else None

    def received_at(self):
        return self.clock()

    def map_pose(self):
        return dict(x=self.x, y=self.y, yaw=self.yaw, confidence=.9,
            **{key: self.request[key] for key in ('floor_id', 'map_version_id')})


class CheckedSource:
    def __init__(self, locator, *, hold_plan=False, wait=False):
        self.locator, self.future = locator, Future()
        self.hold_plan, self.wait = hold_plan, wait

    def fetch(self, request):
        real_auth = {k: request[k] for k in ('run_id', 'assignment_id', 'user_id', 'screen_id', 'lease_id')}
        image = self.locator.image
        floor_map = {k: request[k] for k in ('floor_id', 'map_version_id')}
        points = [dict(x=x, y=0., yaw=0., waypoint_ref=f'p{i}', mission_id=str(uuid4()),
                    mission_version=1, mission_name=f'Point {i}', mission_steps=[], required_capabilities=[],
                    **floor_map) for i, x in enumerate((1., 2., 0.))]
        if self.wait:
            points[1].update(mission_steps=[dict(action='WAIT', params={'seconds': 1})],
                             required_capabilities=['wait'])
        self.data = dict(id=request['scenario_id'], number=1, waypoints=points, finish={'mode': 'STAY'},
            run_contract='scenario/2', execution_capability_revision=self.support.advertised['revision'],
            real_authorization=dict(real_auth, battery_min_pct=30, max_vx=1.5, max_wz=.5), map_proofs=[
                dict(floor_map, image_sha256=self.locator.digest, source_pgm_sha256=None,
                    origin=[image.origin_x, image.origin_y, image.origin_yaw], resolution=image.resolution,
                    width=image.width, height=image.height, source='HUMAN', world_id=None, ros_floor_id=None)])
        if not self.hold_plan:
            self.future.set_result(self.data)
        return self.future


class FakeGo2:
    def __init__(self, monkeypatch, tmp_path, mode, *, battery=75, hold_plan=False, wait=False):
        from foothold_agent.policy import trace
        flag = tmp_path / 'start-active'
        monkeypatch.setattr(trace, 'START_FLAG', flag)
        monkeypatch.delenv('FH_START_MOVE_PORT', raising=False)
        self.clock, self.normal, self.emergency = Clock(), FakeSport(), FakeSport()
        self.sink = Go2Sink(self.normal, self.emergency, now=self.clock, offline_test_mode=True, phone_watchdog=True)
        self.runner = FakeRunner(mode) if mode in ('start', 'ame2') else None
        self.sink.runner = self.runner
        if self.runner:
            flag.touch()
        self.feedback = Feedback('1234-5678', now=self.clock)
        self.feedback.sink = self.sink
        self.gate = SimpleNamespace(allowed=lambda: True, inputs=None, epoch=1)
        self.session = GatedSession(self.feedback, self.gate, now=self.clock)
        self.gate.active = ServerSink(self.sink, self.session)
        self.journal = RunOutbox(':memory:')
        self.request = {key: str(uuid4()) for key in ('run_id', 'lease_id', 'assignment_id', 'scenario_id',
                        'floor_id', 'map_version_id', 'user_id', 'screen_id')}
        self.request.update(request_id='start', scenario_version=1)
        self.locator = Locator(self.request, self.clock)
        self.source = CheckedSource(self.locator, hold_plan=hold_plan, wait=wait)
        self.mission = self.session.mission = RealMission(self.session, str(uuid4()), self.source, self.journal,
                                                          locator=self.locator)
        self.client = Client(self.session, self.gate.active, Settings('ws://127.0.0.1/ws', 'fake-token'))
        self.received, self.outputs = [], []
        self.ack, self.seen = True, set()
        self.battery, self.mode, self.sample, self.remote = battery, mode, 0, False
        self.emit(self.session.connect())
        self.sink.check_watchdog()
        self.sink.drain()
        self.measured()
        self.frame('lease', lease_id=self.request['lease_id'], holder_type='USER')
        self.frame('unlock', lease_id=self.request['lease_id'], stop_gen=self.session.core.stop_gen)
        self.measured()
        self.stick(Z)
        self.sink.drain()
        assert not self.session.core.latch and self.mission.stationary()

    def measured(self):
        self.sample += 1
        sample = low(self.sample)
        sample.bms_state.soc = self.battery
        if self.remote:
            sample.wireless_remote = packet(lx=.5)
        self.feedback.lowstate(sample)
        self.feedback.sportmodestate(sport(self.sample, mode=3 if self.mode == 'sports' else 0))
        assert self.feedback.consume(self.client)

    def emit(self, effects):
        self.client._emit(effects)
        self.outputs.extend(effects.motion)
        self.received.extend(effects.messages)

    def frame(self, name, **fields):
        self.emit(self.session.receive(dict(t=name, **fields)))

    def stick(self, axes):
        self.frame('cmd', lease_id=self.request['lease_id'], seq=self.session.last_seq+1, axes=list(axes))

    def reply_to_reports(self):
        for report in self.received:
            key = report.get('agent_instance_id'), report.get('report_seq')
            if None not in key and key not in self.seen:
                self.seen.add(key)
                self.frame('run.recorded', agent_instance_id=key[0], report_seq=key[1])

    def step(self):
        self.clock.value += .02
        self.measured()
        self.stick(Z)
        self.emit(self.mission.tick())
        self.sink.drain()
        if self.ack:
            self.reply_to_reports()
        vx, vy, wz = self.session.core.out
        self.locator.x += (math.cos(self.locator.yaw)*vx - math.sin(self.locator.yaw)*vy)*.02
        self.locator.y += (math.sin(self.locator.yaw)*vx + math.cos(self.locator.yaw)*vy)*.02
        self.locator.yaw += wz*.02
        return self.session.core.out

    def until(self, condition, *, steps=3000):
        for i in range(steps):
            self.step()
            if condition():
                return
            if i % 10 == 0:
                time.sleep(.001)  # let the planner and durable FIFO commit
        pytest.fail(str(self.mission.runs.snapshot()))

    def close(self):
        self.journal.close()
        if self.mission.nav.goal.planner is not None:
            self.mission.nav.goal.planner.shutdown(cancel_futures=True)
        self.sink.close()


@pytest.fixture
def make_go2(tmp_path, monkeypatch):
    bodies = []
    def make(mode='classic', **options):
        robot = FakeGo2(monkeypatch, tmp_path, mode, **options)
        bodies.append(robot)
        return robot
    yield make
    for robot in bodies:
        robot.close()


@pytest.mark.parametrize('mode', ['classic', 'sports', 'start', 'ame2'])
def test_three_waypoints_out_and_back_and_manual_after_arrival(make_go2, mode):
    go = make_go2(mode)
    lease, generation = go.session.lease_id, go.session.core.stop_gen
    go.ack = False
    go.frame('run.start', **go.request)
    go.until(lambda: any(m.get('code') == 'RUN_STARTED' for m in go.received), steps=100)
    assert not go.mission.nav.goal.active and all(m.velocity == Z for m in go.outputs)
    go.ack = True
    go.reply_to_reports()
    go.until(lambda: go.mission.runs.snapshot()['progress']['done'] >= 1)
    assert go.session.core.out[0] > 0  # the first empty waypoint passes straight through
    go.until(lambda: go.mission.runs.snapshot()['status'] == 'COMPLETED')
    snapshot = go.mission.runs.snapshot()
    assert snapshot['progress'] == {'done': 3, 'total': 3}
    go.until(lambda: len([m for m in go.received if m.get('code') == 'RUN_WAYPOINT_RECORDED']) == 3)
    arrived = [m['data'] for m in go.received if m.get('code') == 'RUN_WAYPOINT_ARRIVED']
    assert [m['idx'] for m in arrived] == [0, 1, 2]
    assert all(abs(m['pose']['x']-x) <= .3 for m, x in zip(arrived, (1., 2., 0.)))
    assert go.session.core.out == Z and not go.session.core.latch
    assert (go.session.lease_id, go.session.holder_type, go.session.core.stop_gen) == (lease, 'USER', generation)
    assert go.session.run_result['status'] == 'SUCCEEDED'
    if go.runner:
        assert any(v[0] > 0 for v in go.runner.velocities)
        assert not any(method == 'Move' and any(v) for method, v in go.normal.calls)
    else:
        assert any(method == 'Move' and v[0] > 0 for method, v in go.normal.calls)
        assert all(v == Z for method, v in go.emergency.calls if method == 'Move')
    go.stick((0., 0., .5))
    assert go.session.core.out == (0., 0., .5)


@pytest.mark.parametrize('kind', ['stop', 'voice', 'remote', 'takeover', 'hand'])
def test_mid_run_interventions_cancel_motion_or_yield_to_steering(make_go2, kind):
    go = make_go2()
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.core.out[0] > 0)
    start = len(go.outputs)
    if kind == 'stop':
        go.frame('stop', stop_ref=91, cause='user_stop')
    elif kind == 'voice':
        go.emit(go.session.voice_stop())
    elif kind == 'remote':
        go.remote = True
        go.step()
    elif kind == 'takeover':
        go.frame('lease', lease_id=None, holder_type=None, cause='owner_takeover')
    else:
        go.stick((0., 0., .5))
    assert not go.mission.nav.goal.active
    if kind == 'hand':
        assert go.session.core.out == (0., 0., .5) and not go.session.core.latch
        return
    assert go.session.core.out == Z and all(m.velocity == Z for m in go.outputs[start:])
    if kind in ('stop', 'voice', 'takeover'):
        assert go.session.core.latch
        go.sink.check_watchdog()
        assert go.sink.pending == Z
    else:
        assert not go.session.core.latch and go.session.remote_held


def test_low_battery_is_rejected_before_run_started_or_motion(make_go2):
    go = make_go2(battery=12)
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.run_result is not None, steps=100)
    assert go.session.run_result['code'] == 'RUN_BATTERY_LOW'
    assert not any(m.get('code') == 'RUN_STARTED' for m in go.received)
    assert all(m.velocity == Z for m in go.outputs) and not go.session.core.latch


def test_waypoint_with_work_stands_before_wait_and_then_finishes(make_go2):
    go = make_go2(wait=True)
    go.frame('run.start', **go.request)
    go.until(lambda: go.mission.runs.execution is not None and go.mission.runs.current['step'] == 1)
    assert go.session.core.out == Z and not go.mission.nav.goal.active
    go.until(lambda: go.mission.runs.snapshot()['status'] == 'COMPLETED')
    recorded = [m['data'] for m in go.received if m.get('code') == 'RUN_WAYPOINT_RECORDED']
    assert recorded[1]['results']['steps'][0]['action'] == 'WAIT'


def test_stop_discards_a_late_authorized_plan(make_go2):
    go = make_go2(hold_plan=True)
    go.frame('run.start', **go.request)
    go.frame('stop', stop_ref=91, cause='user_stop')
    go.source.future.set_result(go.source.data)
    for _ in range(10):
        go.step()
    assert go.session.run_result['code'] == 'RUN_STOPPED'
    assert not any(m.get('code') == 'RUN_STARTED' for m in go.received)
    assert all(m.velocity == Z for m in go.outputs)


@pytest.mark.parametrize('changed,code', [('scope', 'PLAN_UNAVAILABLE'), ('raster', 'MAP_VERSION_MISMATCH')])
def test_refuses_mismatched_server_authorization_or_local_map(make_go2, changed, code):
    go = make_go2(hold_plan=True)
    go.frame('run.start', **go.request)
    if changed == 'scope':
        go.source.data['real_authorization']['assignment_id'] = str(uuid4())
    else:
        go.locator.digest = 'a' * 64
    go.source.future.set_result(go.source.data)
    go.until(lambda: go.session.run_result is not None, steps=100)
    assert go.session.run_result['code'] == code
    assert not any(m.get('code') == 'RUN_STARTED' for m in go.received)
    assert all(m.velocity == Z for m in go.outputs)


def test_can_start_from_fresh_measured_stop_without_a_mounted_joystick(make_go2):
    go = make_go2()
    for _ in range(20):
        go.clock.value += .02
        go.measured()
        go.frame('ping')
        go.sink.drain()
    assert go.session.core.need_neutral
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.core.out[0] > 0)


def test_resume_cannot_bypass_the_start_record_ack(make_go2):
    go = make_go2()
    go.ack = False
    go.frame('run.start', **go.request)
    go.until(lambda: any(m.get('code') == 'RUN_STARTED' for m in go.received), steps=100)
    fields = {k: go.request[k] for k in ('run_id', 'lease_id', 'screen_id', 'user_id')}
    go.frame('run.control', request_id='pause', op='pause', **fields)
    go.frame('run.control', request_id='resume', op='resume', **fields)
    assert go.session.run_result['status'] == 'REJECTED'
    assert all(m.velocity == Z for m in go.outputs)


@pytest.mark.parametrize('mode', ['classic', 'sports', 'start', 'ame2'])
def test_goal_applies_organization_caps_and_stops_on_policy_tightening(make_go2, mode):
    go = make_go2(mode, hold_plan=True)
    go.locator.yaw = .6
    go.frame('run.start', **go.request)
    go.source.data['real_authorization'].update(max_vx=.2, max_wz=.15)
    go.source.future.set_result(go.source.data)
    go.until(lambda: go.session.core.out[0] > 0)
    for _ in range(50):
        vx, vy, wz = go.step()
        assert 0 <= vx <= .2 and vy == 0 and abs(wz) <= .15
    assert any(m.velocity[0] == .2 for m in go.outputs)
    assert any(abs(m.velocity[2]) == .15 for m in go.outputs)
    go.frame('stop', cause='drive_settings_changed', stop_ref=1)
    assert go.session.core.out == Z and go.session.core.latch
    assert go.mission.runs.snapshot()['status'] == 'CANCELED'
    go.frame('unlock', lease_id=go.request['lease_id'], stop_gen=go.session.core.stop_gen)
    go.frame('run.control', op='resume', **{k: go.request[k] for k in
        ('request_id', 'run_id', 'lease_id', 'user_id', 'screen_id')})
    assert go.session.run_result['status'] == 'REJECTED'
    assert go.session.core.out == Z


@pytest.mark.parametrize('caps', [dict(max_vx=1.6), dict(max_vx=0), dict(max_vx=-.1), dict(max_wz=.6),
                                  dict(max_wz=-.1), dict(max_vx='1'), dict(max_wz=None)])
def test_refuses_organization_caps_out_of_range(make_go2, caps):
    # 검토 F1: 서버가 준 max_vx · max_wz 는 신뢰 경계다. vx 0 초과 ~ 1.5 · wz 0 ~ 0.5 밖이면 계획을 받지 않는다
    go = make_go2(hold_plan=True)
    go.frame('run.start', **go.request)
    go.source.data['real_authorization'].update(caps)
    go.source.future.set_result(go.source.data)
    go.until(lambda: go.session.run_result is not None, steps=100)
    assert go.session.run_result['code'] == 'PLAN_UNAVAILABLE'
    assert not any(m.get('code') == 'RUN_STARTED' for m in go.received)
    assert all(m.velocity == Z for m in go.outputs)


def test_organization_caps_clip_to_lower_drive_setting(make_go2):
    # 검토 F1: 조직 한도 (1.5 · 0.5) 가 조종 설정 sink 한도보다 크면 임무 한도는 sink 쪽으로 잘린다
    from foothold_agent.go2_direct.sink import Limits
    go = make_go2(hold_plan=True)
    go.frame('run.start', **go.request)
    go.source.future.set_result(go.source.data)
    go.until(lambda: go.mission.runs.current is not None and go.mission.runs.current.get('plan') is not None)
    sink = go.session.posture_sink
    sink.limits = Limits(vx=(0., .3), wz=(-.2, .25))
    nav_limits = go.mission.nav.limits()   # RealGoal 이 매 걸음 읽는 한도
    assert nav_limits.vx == (0., .3) and nav_limits.wz == (-.2, .25)


@pytest.mark.parametrize('cause', ['agent_policy_stale', 'screen_policy_stale', 'access_revoked'])
def test_automatic_stop_holds_the_mission_and_continues_without_a_person(make_go2, cause):
    # Codex 9차 반려 2 · 팀장 12/04 02:42: 사람 STOP 이 아닌 자동 정지는 임무를 끊지 않는다. 0 으로 섰다가 원인이 풀리면
    # 같은 목표로 이어 간다 (화면의 resume 없이). 사람 STOP 은 위 test_mid_run_interventions 처럼 끊는다.
    go = make_go2()
    go.frame('run.start', **go.request)
    go.until(lambda: go.session.core.out[0] > 0)
    run_id = go.mission.runs.snapshot()['run_id']
    go.frame('stop', stop_ref=91, cause=cause)
    assert go.session.core.out == Z
    statuses = set()
    for _ in range(10):
        go.step()
        statuses.add(go.mission.runs.snapshot()['status'])
        assert go.session.core.out == Z or not go.session.core.latch
    go.until(lambda: go.session.core.out[0] > 0, steps=300)   # 사람 손 없이 다시 움직인다
    snap = go.mission.runs.snapshot()
    assert snap['run_id'] == run_id and snap['status'] == 'MOVING', (snap, statuses)
    assert not go.session._reported_latch() and go.mission.nav.goal.active
    go.until(lambda: go.mission.runs.snapshot()['status'] == 'COMPLETED')
