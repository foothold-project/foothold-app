"""MuJoCo robot walking mode (A7, 11/29): same AgentGait in, GaitState · GaitResult · control out as the
real agent (go2_direct DriveSession). Fake telemetry only, no Node, server or robot."""
from uuid import uuid4

from apps.contracts.models import AgentState
from foothold_agent.link.session import Session
from foothold_agent.mujoco_bridge.gait import SWITCH_S, SimGait
from test_mujoco_posture import Clock, cloud, telemetry


def frame(gait='start', lease=None, rid='g-1'):
    return {'t': 'gait', 'request_id': rid, 'gait': gait, 'lease_id': lease}


def test_codes_follow_the_real_agent_and_switch_after_one_second():
    clock = Clock()
    g = SimGait(now=clock)
    standing = telemetry('STANDING', clock.t)
    assert g.state() == {'gait': 'classic', 'available': ['classic', 'sport', 'start']} and g.control == 'FACTORY'
    cases = [(dict(authorized=True, moving=False, latched=True, telemetry=standing), 'GAIT_LATCHED'),
             (dict(authorized=False, moving=False, latched=False, telemetry=standing), 'GAIT_LEASE_LOST'),
             (dict(authorized=True, moving=True, latched=False, telemetry=standing), 'GAIT_MOVING'),
             (dict(authorized=True, moving=False, latched=False, telemetry=telemetry('STANDING', clock.t, still=False)), 'GAIT_MOVING'),
             (dict(authorized=True, moving=False, latched=False, telemetry=telemetry('TRANSITIONING', clock.t)), 'GAIT_NOT_STANDING'),
             (dict(authorized=True, moving=False, latched=False, telemetry={}), 'GAIT_NOT_STANDING'),
             (dict(authorized=True, moving=False, latched=False, telemetry=standing, busy=True), 'GAIT_BUSY')]
    for kw, code in cases:
        assert not g.request(frame(), **kw) and g.result['code'] == code, code
    assert not g.request(frame('ame2'), authorized=True, moving=False, latched=False, telemetry=standing)
    assert g.result['code'] == 'GAIT_NOT_READY'
    assert not g.request(frame('classic'), authorized=True, moving=False, latched=False, telemetry=standing)
    assert (g.result['status'], g.result['code']) == ('SUCCEEDED', 'OK')  # already classic
    assert g.request(frame(), authorized=True, moving=False, latched=False, telemetry=standing)
    assert (g.result['status'], g.control, g.state()['gait']) == ('RUNNING', 'FACTORY', 'classic')
    assert not g.request(frame('sport', rid='g-2'), authorized=True, moving=False, latched=False, telemetry=standing)
    assert g.result['code'] == 'GAIT_BUSY'
    clock.t += SWITCH_S
    assert g.refresh() == dict(request_id='g-1', gait='start', status='SUCCEEDED', code='OK', sdk_code=None)
    assert (g.control, g.state()['gait']) == ('LOWLEVEL', 'start')
    # a lying, still body may leave START (the sim takes no StandDown key to re-stand)
    assert g.request(frame('classic', rid='g-3'), authorized=True, moving=False, latched=False,
                     telemetry=telemetry('LYING', clock.t))
    g.cancel()
    assert (g.result['status'], g.result['code'], g.control) == ('FAILED', 'GAIT_CANCELLED', 'LOWLEVEL')


def test_session_path_reports_control_holds_zero_without_latch_and_stop_cancels():
    clock = Clock()
    s = Session(now=clock)
    s.gait_handler = SimGait(now=clock)
    s.connect()
    lease = str(uuid4())
    s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    s.update_telemetry(telemetry('STANDING', clock.t))
    state = s._state()
    assert state['control'] == 'FACTORY' and state['gait']['gait'] == 'classic' and state['gait_result'] is None
    s.core.latch = False  # an unlocked robot (the server refuses gait while latched)
    s.receive(frame(lease=str(uuid4())))
    assert s._state()['gait_result']['code'] == 'GAIT_LEASE_LOST'
    gen = s.core.stop_gen
    s.receive(frame(lease=lease, rid='g-2'))
    state = s._state()
    # Codex A7 P2: no persistent latch, input held at zero while the switch runs
    assert state['gait_result']['status'] == 'RUNNING' and not s.core.latch and s.core.stop_gen == gen
    s.receive({'t': 'cmd', 'lease_id': lease, 'seq': 1, 'axes': [0, 0, 0]})   # fresh neutral
    s.receive({'t': 'cmd', 'lease_id': lease, 'seq': 2, 'axes': [.5, 0, 0]})
    assert s.core.intent == (0., 0., 0.)   # held at zero by the running switch, not by need_neutral
    clock.t += SWITCH_S
    state = s._state()
    assert (state['gait_result']['code'], state['control'], state['gait']['gait']) == ('OK', 'LOWLEVEL', 'start')
    assert not s.core.latch  # a finished switch needs no unlock
    AgentState.model_validate({**state, 'stop_ref': 0, 'mode': 'IDLE'})  # contract shape
    s.update_telemetry(telemetry('STANDING', clock.t))
    s.receive(frame('sport', lease=lease, rid='g-3'))
    s.receive({'t': 'stop', 'stop_ref': 1})
    state = s._state()
    assert (state['gait_result']['code'], state['control']) == ('GAIT_CANCELLED', 'LOWLEVEL')


def test_plain_session_without_handler_still_refuses():
    s = Session()
    s.connect()
    lease = str(uuid4())
    s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    s.receive(frame(lease=lease))
    state = s._state()
    assert state['gait_result']['code'] == 'GAIT_UNSUPPORTED' and 'control' not in state


def test_hub_path_takes_the_server_user_lease_and_switches():
    h, o, _ = cloud()
    h.hub.session.gait_handler = SimGait(now=h.clock)
    lease = str(uuid4())
    o.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    h.hub.session.update_telemetry(telemetry('STANDING', h.clock()))
    h.hub.session.core.latch = False
    o.receive(frame(lease=str(uuid4())))
    assert o._state()['gait_result']['code'] == 'GAIT_LEASE_LOST'
    o.receive(frame(lease=lease, rid='g-2'))
    state = o._state()
    assert state['gait_result']['status'] == 'RUNNING' and state['latched'] is False and state['control'] == 'FACTORY'
    h.clock.t += SWITCH_S
    state = o._state()
    assert (state['gait_result']['code'], state['control'], state['gait']['gait']) == ('OK', 'LOWLEVEL', 'start')
    o.receive({'t': 'lease', 'lease_id': str(uuid4()), 'holder_type': 'USER'})
    assert o._state()['control'] == 'LOWLEVEL'  # a lease change never changes the mode by itself


def test_link_loss_cancels_a_running_switch_and_keeps_the_old_mode():
    # Codex A7 P2: disconnect / transport_closed, then reconnect after the deadline: never SUCCEEDED
    for close in (lambda s: s.disconnect(), lambda s: s.transport_closed(1006, retry=True)):
        clock = Clock()
        s = Session(now=clock)
        s.gait_handler = SimGait(now=clock)
        s.connect()
        lease = str(uuid4())
        s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
        s.update_telemetry(telemetry('STANDING', clock.t))
        s.core.latch = False
        s.receive(frame(lease=lease))
        assert s.gait_handler.busy
        close(s)
        clock.t += SWITCH_S
        s.connect()
        state = s._state()
        assert (state['gait_result']['code'], state['control']) == ('GAIT_CANCELLED', 'FACTORY')


def moving_session():
    """A Session that drove forward (test_link_session Harness), stopped, and runs SimGait on its clock."""
    from test_link_session import Harness, N
    h = Harness()
    h.cmd(N)
    assert h.s.tick().motion[-1].velocity == (0, 0, 0)
    h.s.gait_handler = SimGait(now=lambda: h.t)
    h.s.update_telemetry(telemetry('STANDING', h.t))
    return h


def test_held_stick_through_the_switch_never_moves_after_it():
    # Codex A7 P2 #1 (90ab940f): before, a held stick became Z inside the switch and cleared need_neutral
    from test_link_session import F, N
    h = moving_session()
    h.s.receive(frame(lease=h.s.lease_id))
    assert h.s.gait_handler.busy
    h.cmd(N)   # even a neutral inside the switch is dropped: the release must come after it
    h.cmd(F)
    assert h.s.tick().motion[-1].velocity == (0, 0, 0) and h.s.core.need_neutral
    h.t += SWITCH_S
    h.state()
    h.cmd(F)   # the switch ended, the stick is still held
    assert h.s._state()['gait_result']['code'] == 'OK' and h.s._state()['control'] == 'LOWLEVEL'
    assert h.s.tick().motion[-1].velocity == (0, 0, 0) and h.s.core.need_neutral
    h.cmd(N)
    h.cmd(F)
    assert h.s.tick().motion[-1].velocity == (0.6, 0, 0)  # released once after the switch: moves


def test_new_stop_generation_or_fall_during_the_switch_cancels_it():
    # Codex A7 P2 #2 (90ab940f): episode change (robot locks itself) and a fall end the switch, mode stays
    for event in (lambda h: h.state(episode=1), lambda h: h.state(fallen=True),
                  lambda h: h.s.core.stop('output stalled')):
        h = moving_session()
        h.s.receive(frame(lease=h.s.lease_id))
        assert h.s.gait_handler.busy
        event(h)
        h.t += SWITCH_S
        state = h.s._state()
        assert (state['gait_result']['status'], state['gait_result']['code']) == ('FAILED', 'GAIT_CANCELLED')
        assert (state['control'], state['gait']['gait']) == ('FACTORY', 'classic')


def test_stale_posture_sample_is_not_standing():
    # Codex A7 P2 #5 (90ab940f): a cached STANDING sample older than STATE_STALE never passes
    from foothold_agent.safety.core import STATE_STALE
    clock = Clock()
    g = SimGait(now=clock)
    gate = dict(authorized=True, moving=False, latched=False)
    assert not g.request(frame(), telemetry=telemetry('STANDING', clock.t - STATE_STALE - .01), **gate)
    assert (g.result['code'], g.busy) == ('GAIT_NOT_STANDING', False)
    assert not g.request(frame(), telemetry=telemetry('STANDING', clock.t + 5), **gate)  # from the future
    assert g.result['code'] == 'GAIT_NOT_STANDING'
    assert g.request(frame(), telemetry=telemetry('STANDING', clock.t - STATE_STALE + .01), **gate)


def test_initial_gait_follows_the_start_policy_folder():
    # 11/29 mai 20:08: START 정책 폴더로 띄운 시뮬은 처음부터 start · LOWLEVEL. 아니면 지금처럼 classic · FACTORY.
    from foothold_agent.mujoco_bridge.gait import initial_gait
    start = initial_gait({'FH_SIM_POLICY_DIR': '/data/foothold-policy/start-F-Gamp3s2-m250-app'})
    assert start == 'start' and SimGait(initial=start).control == 'LOWLEVEL'
    assert SimGait(initial=start).state()['gait'] == 'start'
    assert initial_gait({'FH_SIM_POLICY_DIR': '/data/foothold-policy/start-F-Gamp3s2-m250-app/'}) == 'start'
    assert initial_gait({}) == 'classic' and initial_gait({'FH_SIM_SRC': '/x/start-m15500'}) == 'classic'
    assert initial_gait({'FH_SIM_POLICY_DIR': '/data/policies'}) == 'classic'
    assert SimGait(initial=initial_gait({})).control == 'FACTORY'


def test_start_initial_sim_still_takes_run_start():
    # 11/29 mai 20:29: start · LOWLEVEL 로 시작한 시뮬도 임무 시작은 지금처럼 (run.start 는 control 을 보지 않는다).
    clock = Clock()
    s = Session(now=clock)
    s.gait_handler = SimGait(now=clock, initial='start')
    s.connect()
    s.receive({'t': 'lease', 'lease_id': str(uuid4()), 'holder_type': 'RUN:run-1'})
    s.update_telemetry(telemetry('STANDING', clock.t))
    assert s._state()['control'] == 'LOWLEVEL'
    s.receive({'t': 'run.start', 'run_id': 'run-1', 'plan': {'segments': []}, 'missions': {},
               'policy': {'link_loss_wait_s': 30}})
    assert s.run is not None and s.run['run_id'] == 'run-1'


# ---- AME-2 (팀장 11/30 16:10): 실기와 같은 규칙. 모델 파일이 없거나 꼴이 다르면 GAIT_NOT_READY, 있으면 고를 수 있다 ----

def _ame2_gait(clock, path, sha256=None, on_mode=None):
    from foothold_agent.policy.ame2 import SIM_IO, Ame2Model
    return SimGait(now=clock, ame2=Ame2Model(path, io=SIM_IO, sha256=sha256), on_mode=on_mode)


def test_ame2_without_model_is_model_pending(tmp_path):
    clock = Clock()
    g = _ame2_gait(clock, tmp_path / 'ame2-student.onnx')
    assert g.state() == {'gait': 'classic', 'available': ['classic', 'sport', 'start']}
    assert not g.request(frame('ame2'), authorized=True, moving=False, latched=False, telemetry=telemetry('STANDING', clock.t))
    assert (g.result['status'], g.result['code']) == ('REJECTED', 'GAIT_NOT_READY')
    assert '모델 준비 중' in g.ame2.reason()


def test_ame2_with_wrong_shaped_model_is_not_ready(tmp_path):
    from test_policy_ame2 import AME2_INPUTS, AME2_OUTPUTS, FLOAT, START_INPUTS, START_OUTPUTS, fake_onnx
    clock = Clock()
    cases = {'start': (START_INPUTS, START_OUTPUTS),   # 실기 START 꼴은 시뮬 AME-2 자식이 돌릴 수 없다
             'prop48': ([('prop', FLOAT, (1, 48))] + AME2_INPUTS[1:], AME2_OUTPUTS),
             'map': (AME2_INPUTS[:1] + [('mapping', FLOAT, (1, 32, 16))], AME2_OUTPUTS),
             'action16': (AME2_INPUTS, [('action', FLOAT, (1, 16))] + AME2_OUTPUTS[1:])}
    for name, (inputs, outputs) in cases.items():
        g = _ame2_gait(clock, fake_onnx(tmp_path / f'{name}.onnx', inputs=inputs, outputs=outputs))
        assert 'ame2' not in g.state()['available'], name
        assert not g.request(frame('ame2'), authorized=True, moving=False, latched=False, telemetry=telemetry('STANDING', clock.t))
        assert g.result['code'] == 'GAIT_NOT_READY', name


def test_ame2_with_model_switches_and_tells_the_child(tmp_path):
    from test_policy_ame2 import AME2_INPUTS, AME2_OUTPUTS, fake_onnx
    clock = Clock()
    path = tmp_path / 'ame2-student.onnx'
    told = []
    g = _ame2_gait(clock, path, on_mode=told.append)
    assert 'ame2' not in g.state()['available']
    fake_onnx(path, inputs=AME2_INPUTS, outputs=AME2_OUTPUTS)   # 모델이 들어오면 파일만 두면 된다 (다시 띄우지 않음)
    assert g.state() == {'gait': 'classic', 'available': ['classic', 'sport', 'start', 'ame2']}
    assert g.request(frame('ame2'), authorized=True, moving=False, latched=False, telemetry=telemetry('STANDING', clock.t))
    assert (g.result['status'], g.result['code']) == ('RUNNING', 'STARTED')
    assert told == []   # 바꾸기가 끝나기 전에는 자식 정책 그대로
    clock.t += SWITCH_S
    assert g.refresh() == dict(request_id='g-1', gait='ame2', status='SUCCEEDED', code='OK', sdk_code=None)
    assert (g.control, g.state()['gait']) == ('LOWLEVEL', 'ame2')
    assert told == ['ame2']   # 자식 (apps/simagent) 이 AME-2 정책으로 걷는다
    assert g.request(frame('classic', rid='g-2'), authorized=True, moving=False, latched=False,
                     telemetry=telemetry('STANDING', clock.t))
    clock.t += SWITCH_S
    g.refresh()
    assert told == ['ame2', 'start']   # ame2 밖의 모드는 자식의 START 정책


def test_cancelled_ame2_switch_does_not_tell_the_child(tmp_path):
    from test_policy_ame2 import AME2_INPUTS, AME2_OUTPUTS, fake_onnx
    clock = Clock()
    told = []
    g = _ame2_gait(clock, fake_onnx(tmp_path / 'm.onnx', inputs=AME2_INPUTS, outputs=AME2_OUTPUTS), on_mode=told.append)
    assert g.request(frame('ame2'), authorized=True, moving=False, latched=False, telemetry=telemetry('STANDING', clock.t))
    g.cancel()
    clock.t += SWITCH_S
    g.refresh()
    assert told == [] and g.state()['gait'] == 'classic'


def test_sim_ame2_pins_the_m30001_file(tmp_path, monkeypatch):
    import hashlib
    from foothold_agent.policy import ame2
    from test_policy_ame2 import AME2_INPUTS, AME2_OUTPUTS, fake_onnx
    path = fake_onnx(tmp_path / 'm.onnx', inputs=AME2_INPUTS, outputs=AME2_OUTPUTS)
    monkeypatch.setenv('FH_AME2_MODEL', str(path))
    g = SimGait()
    assert (g.ame2.io, g.ame2.sha256) == (ame2.SIM_IO, ame2.M30001_SHA256)
    assert 'ame2' not in g.state()['available']   # 꼴은 맞아도 ame2-m30001 파일이 아니면 준비 안 됨
    assert g.ame2.status()[0] == 'MISMATCH'
    monkeypatch.setattr(ame2, 'M30001_SHA256', hashlib.sha256(path.read_bytes()).hexdigest())
    assert 'ame2' in SimGait().state()['available']
