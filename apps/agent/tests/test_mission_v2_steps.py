"""임무 설계 3 차 (12/02) 노드: GAIT_SWITCH · GAS_MEASURE (상위 · 가상 값) 단계와 계약 검사."""
from uuid import uuid4

import pytest

from apps.contracts import models as C
from foothold_agent.executor import gas_virtual
from foothold_agent.executor.scenario import validate_steps
from foothold_agent.executor.steps import ExecutionSupport, StepRunner
from test_phone import Clock


class FakeGait:
    def __init__(self, outcome='SUCCEEDED', code='OK', available=('classic', 'sport', 'start', 'ame2')):
        self.outcome, self.code, self.avail = outcome, code, list(available)
        self.requests, self.cancels, self.ticks = [], 0, 0

    def available(self):
        return self.avail

    def request(self, gait):
        self.requests.append(gait)
        return f'r{len(self.requests)}'

    def result(self, request_id):
        self.ticks += 1
        if self.ticks < 3:   # a switch runs ~1 s before it reports
            return dict(request_id=request_id, status='RUNNING', code='STARTED')
        return dict(request_id=request_id, gait=self.requests[-1], status=self.outcome, code=self.code)

    def cancel(self):
        self.cancels += 1


def runner(steps, gait=None, alerts=None):
    clock = Clock()
    support = ExecutionSupport(now=clock, gait=gait, gas_virtual=True)
    caps = support.hello()
    r = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=3, steps=steps, now=clock,
                   gas_alert=(lambda idx, data: alerts.append((idx, data))) if alerts is not None else None)
    return clock, support, caps, r


def drive(clock, r, seconds, dt=.5):
    for _ in range(int(seconds / dt)):
        r.tick()
        if r.done:
            return
        clock.t += dt


def test_hello_advertises_gait_and_virtual_gas():
    _, _, caps, _ = runner([], gait=FakeGait(available=('classic', 'start')))
    state = {a['key']: a['state'] for a in caps['actions']}
    assert state['gait.start'] == 'SUPPORTED' and state['gait.ame2'] == 'UNAVAILABLE' and state['gas.virtual'] == 'SUPPORTED'
    C.ExecutionCapabilities.model_validate(caps)


def test_gait_switch_succeeds_and_reports_new_gait():
    gait = FakeGait()
    clock, _, _, r = runner([dict(action='GAIT_SWITCH', params=dict(gait='ame2'))], gait=gait)
    drive(clock, r, 10)
    assert r.state == 'DONE' and gait.requests == ['ame2']
    assert r.results[0]['gait'] == 'ame2' and r.results[0]['status'] == 'SUCCEEDED'
    C.RunStepResult.model_validate(r.results[0])


def test_gait_switch_rejected_fails_step():
    clock, _, _, r = runner([dict(action='GAIT_SWITCH', params=dict(gait='ame2'))],
                            gait=FakeGait(outcome='REJECTED', code='GAIT_NOT_READY'))
    drive(clock, r, 10)
    assert r.state == 'FAILED' and 'GAIT_NOT_READY' in r.results[0]['failure_reason']
    C.RunStepResult.model_validate(r.results[0])


class SettlingGait(FakeGait):
    """지점에 막 선 몸: 처음 두 번은 GAIT_MOVING 으로 거절, 그다음은 받음."""
    def __init__(self, refusals=2, **kw):
        super().__init__(**kw)
        self.refusals = refusals

    def result(self, request_id):
        if len(self.requests) <= self.refusals:
            return dict(request_id=request_id, status='REJECTED', code='GAIT_MOVING')
        return super().result(request_id)


def test_gait_switch_waits_for_settled_body_then_succeeds():
    gait = SettlingGait()
    clock, _, _, r = runner([dict(action='GAIT_SWITCH', params=dict(gait='ame2'))], gait=gait)
    drive(clock, r, 15, dt=.25)
    assert r.state == 'DONE' and gait.requests == ['ame2'] * 3 and r.results[0]['gait'] == 'ame2'


def test_gait_switch_still_moving_at_deadline_fails():
    gait = SettlingGait(refusals=10_000)
    clock, _, _, r = runner([dict(action='GAIT_SWITCH', params=dict(gait='ame2'))], gait=gait)
    drive(clock, r, 60, dt=.5)
    assert r.state == 'FAILED' and 'GAIT_MOVING' in r.results[0]['failure_reason'] and len(gait.requests) > 10


def test_gait_without_handler_is_unsupported():
    clock, _, caps, r = runner([dict(action='GAIT_SWITCH', params=dict(gait='start'))])
    assert not any(a['key'].startswith('gait.') for a in caps['actions'])
    assert [a['key'] for a in ExecutionSupport(now=clock).hello()['actions']] == ['wait', 'photo.rgb']   # 실기 길: 가스도 광고 안 함
    drive(clock, r, 2)
    assert r.results[0]['failure_code'] == 'UNSUPPORTED'


def seed_for(level, spot='wastewater', rate=1.0):
    """찾은 run id 로 바라는 판정이 나오는 노드 (생성기는 씨앗으로 정해짐)."""
    for i in range(400):
        run = f'00000000-0000-4000-8000-{i:012d}'
        src = gas_virtual.GasSource(f'{run}:3:0', spot, rate)
        window = [src.sample(s) for s in range(60)]
        if gas_virtual.judge(window)[0] == level:
            return run
    raise AssertionError(level)


def gas_runner(run, spot='wastewater', rate=1.0):
    alerts = []
    clock = Clock()
    support = ExecutionSupport(now=clock, gas_virtual=True)
    support.hello()
    r = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=run, waypoint=3, now=clock,
                   steps=[dict(action='GAS_MEASURE', params=dict(spot=spot, seconds=60, alert_rate=rate))],
                   gas_alert=lambda idx, data: alerts.append((idx, data)))
    return clock, r, alerts


def test_gas_normal_one_hz_window_and_bands():
    clock, r, alerts = gas_runner(str(uuid4()), spot='loading', rate=0.0)
    drive(clock, r, 59, dt=1)
    assert not r.done                      # 60 s stop, judged only on a full window
    drive(clock, r, 5, dt=1)
    res = r.results[0]
    assert res['status'] == 'SUCCEEDED' and alerts == []
    gas = C.GasReading.model_validate(res['gas'])
    assert gas.level == 'NORMAL' and gas.window_s == 60 and not gas.remeasured
    for ch in gas.channels:
        lo, hi = gas_virtual.BANDS['loading'][ch.gas]
        assert gas.sample_s == 3 and len(ch.samples) == 20 and lo <= ch.lo and ch.hi <= hi


def test_gas_warn_remeasures_then_alerts():
    clock, r, alerts = gas_runner(seed_for('WARN'))
    drive(clock, r, 400, dt=1)
    res = r.results[0]
    gas = res['gas']
    assert gas['first_level'] == 'WARN' and gas['remeasured'] is True
    assert gas['sample_s'] == 6 and len(gas['channels'][0]['samples']) == 20          # 다시 재기 = 두 배 창 (120 초 · 6 초 묶음)
    assert alerts[0][1]['remeasure'] is True and alerts[0][1]['level'] == 'WARN'
    for _, data in alerts:
        C.RunGasAlert.model_validate(dict(run_id=r.run, waypoint_idx=3, step_idx=0, **data))
    C.RunStepResult.model_validate(res)


def test_gas_danger_fails_step_with_reading():
    clock, r, alerts = gas_runner(seed_for('DANGER'))
    drive(clock, r, 120, dt=1)
    res = r.results[0]
    assert r.state == 'FAILED' and res['failure_code'] == 'ACTION_FAILED' and res['gas']['level'] == 'DANGER'
    assert alerts[-1][1]['level'] == 'DANGER'
    C.RunStepResult.model_validate(res)


def test_gas_interrupt_restarts_window_with_same_values():
    run = seed_for('NORMAL', rate=0.0)
    clock, r, _ = gas_runner(run, rate=0.0)
    drive(clock, r, 20, dt=1)
    r.interrupt(); r.resume()
    drive(clock, r, 70, dt=1)
    first = r.results[0]['gas']['channels'][0]['samples']
    clock2, r2, _ = gas_runner(run, rate=0.0)
    drive(clock2, r2, 70, dt=1)
    assert first == r2.results[0]['gas']['channels'][0]['samples']


def test_contract_params_capabilities_and_result_rules():
    steps = [C.MissionStep(action='GAIT_SWITCH', params={'gait': 'ame2'}),
             C.MissionStep(action='GAS_MEASURE', params={'spot': 'underground'}),
             C.MissionStep(action='GAIT_SWITCH', params={'gait': 'start'})]
    assert steps[1].params == {'spot': 'underground', 'seconds': 60, 'alert_rate': 0.009}
    assert C.mission_capabilities(steps) == ['gait.ame2', 'gait.start', 'gas.virtual']
    with pytest.raises(ValueError):
        C.MissionStep(action='GAIT_SWITCH', params={'gait': 'walk'})
    with pytest.raises(ValueError):
        C.MissionStep(action='GAS_MEASURE', params={'seconds': 10})
    with pytest.raises(ValueError):   # a success needs the new gait
        C.RunStepResult.model_validate(dict(step_idx=0, action='GAIT_SWITCH', source=None, status='SUCCEEDED',
                                            failure_code=None, failure_reason=None, photo=None))
    with pytest.raises(ValueError):   # a gas reading only on GAS_MEASURE
        C.RunStepResult.model_validate(dict(step_idx=0, action='WAIT', source=None, status='SUCCEEDED',
                                            failure_code=None, failure_reason=None, photo=None,
                                            gas=gas_virtual.reading('normal', 60, 'NORMAL', 'NORMAL', None,
                                                                    {k: 0 for k in gas_virtual.BANDS['normal']},
                                                                    [{k: 0. for k in gas_virtual.BANDS['normal']}], False)))


def test_plan_validation_accepts_new_nodes_only_when_supported():
    """에이전트 계획 검사 (scenario.validate_steps): 서버가 준 단계 · 필요 기능을 그대로 받는다. 지원 안 하면 거절."""
    steps = [dict(action='GAIT_SWITCH', params={'gait': 'ame2'}),
             dict(action='GAS_MEASURE', params={'spot': 'wastewater', 'seconds': 60, 'alert_rate': 1}),
             dict(action='GAIT_SWITCH', params={'gait': 'start'})]
    point = dict(mission_steps=steps, required_capabilities=['gait.ame2', 'gas.virtual', 'gait.start'])
    out, required = validate_steps(point, gait=True, gas=True)
    assert out[1]['params'] == {'spot': 'wastewater', 'seconds': 60, 'alert_rate': 1.0} and required == point['required_capabilities']
    for kwargs in (dict(gait=True), dict(gas=True), {}):
        with pytest.raises(ValueError):
            validate_steps(point, **kwargs)
    bad = dict(mission_steps=[dict(action='GAS_MEASURE', params={'spot': 'roof'})], required_capabilities=['gas.virtual'])
    with pytest.raises(ValueError):
        validate_steps(bad, gait=True, gas=True)


def test_gas_record_fits_one_agent_frame():
    """격리 주행 12/02: 다시 잰 가스 기록이 실행기 링크 한 프레임 (4096 B) 을 넘어 링크가 끊겼다. 가장 긴 창 (300 초 · 다시 재면 600) 도 안에 든다."""
    import json
    for seconds in (60, 300):
        clock, r, _ = gas_runner(seed_for('WARN'))
        r.steps[0]['params']['seconds'] = seconds
        drive(clock, r, seconds * 4, dt=1)
        frame = json.dumps(dict(t='event', code='RUN_WAYPOINT_RECORDED', data=dict(results=dict(steps=r.results))))
        assert len(frame.encode()) < 2048, len(frame.encode())
        C.RunStepResult.model_validate(r.results[0])
