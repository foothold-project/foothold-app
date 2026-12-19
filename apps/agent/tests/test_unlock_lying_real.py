"""mai 12/01 19:18: 실기 Go2 X (START 실행기 길, feedback._start_consume) 도 엎드린 채 「조종 시작」 으로 풀린다.

풀려도 속도 0 (엎드림 = 걸을 수 없음 → Core 가 0). STOP 확인 응답이 정말 없으면 (피드백 끊김) 지금처럼 거절.
가짜 SDK: LowState 사전과 실행기 상태만 꾸민다. 로봇 · 네트워크 0.
"""
from types import SimpleNamespace

import pytest

from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.link.session import Session
from foothold_agent.safety.core import Z, STATE_STALE


class Clock:
    t = 100.

    def __call__(self):
        return self.t


class FakeSink:
    """SDK 출력 쪽 흉내: 잠금 세대 · 잠김 · 정지 확인 응답."""
    def __init__(self, phase):
        self.runner = SimpleNamespace(status=lambda: {'phase': self.phase})
        self.phase, self.generation, self.latched = phase, 1, True

    def feedback_context(self):
        return self.generation, self.latched

    def confirm_stopped(self, **_):
        return True


def rig(phase):
    clock = Clock()
    fb = Feedback('SERIAL', now=clock)
    sink = FakeSink(phase)
    fb.sink = sink
    s = Session(now=clock)
    s.connect()
    s.receive(dict(t='lease', lease_id='L', holder_type='USER'))
    tick = [0]

    def low(still=True, generation=None):  # 신선한 LowState 한 장: 기본은 멈춰 있고 몸이 기울지 않음
        tick[0] += 1
        fb._low = dict(tick=tick[0], received=clock.t, generation=sink.generation if generation is None else generation,
                       attitude={'roll': 0., 'pitch': 0., 'yaw': 0.}, gyro=(0., 0., 0.) if still else (.3, 0., 0.),
                       dq=(0.,) * 12, still=still)
        fb._start_consume(s)
    return clock, fb, sink, s, low


@pytest.mark.parametrize('phase', ['damping', 'policy'], ids=['lying', 'standing'])
def test_real_stop_then_start_unlocks_with_zero_speed(phase):
    clock, fb, sink, s, low = rig(phase)
    s.receive(dict(t='stop'))
    low()
    assert s.core.latch and s.core.st['stop_requested'] is True  # 엎드려도 정지 확인
    s.receive(dict(t='unlock', lease_id='L', stop_gen=s.core.stop_gen))
    assert s._state()['unlock_refused'] is None
    sink.latched = False  # 출력 쪽이 풀기를 받음
    clock.t += .05
    low()
    assert not s.core.latch
    s.core.intent, s.core.intent_t, s.core.need_neutral = (0.5, 0., 0.), clock.t, False
    if phase == 'damping':
        assert s.core.applied() == Z  # 풀려도 0 · 일어서기 전에는 움직이지 않음


def test_real_lying_feedback_lost_still_refuses():
    clock, fb, sink, s, low = rig('damping')
    s.receive(dict(t='stop'))
    low()
    fb._low = None  # LowState 끊김: 확인 응답이 정말 없음 · 서버 링크는 살아 있음
    for _ in range(int(STATE_STALE * 10) + 5):
        clock.t += .1
        s.receive(dict(t='ping'))
        fb._start_consume(s)
    s.receive(dict(t='unlock', lease_id='L', stop_gen=s.core.stop_gen))
    refusal = s._state()['unlock_refused']
    assert refusal is not None and refusal['reason'] == 'STATE_STALE'
    assert s.core.latch


# 일어서는 중 (standup) 경우는 뺐다: Jetson 줄 feedback (12/03 20:36 실기 「조종 시작」 STOP_CONFIRM_FAILED) 부터 정지 확인은
# 자세 · 상태값을 보지 않고 앱 움직임 0 · 몸 정지 (0.3 s 유지) · 리모컨 손 안 씀 · 같은 세대만 본다.
@pytest.mark.parametrize('phase,still,generation', [
    ('damping', False, None),  # 몸이 움직임
    ('damping', True, 2),      # 다른 세대의 LowState
], ids=['moving', 'other-generation'])
def test_real_stop_not_confirmed_unless_settled_still_same_generation(phase, still, generation):
    """정지 확인 조건 셋 (settled · still · generation) 하나라도 빠지면 확인되지 않고 풀리지 않는다."""
    clock, fb, sink, s, low = rig(phase)
    s.receive(dict(t='stop'))
    low(still=still, generation=generation)
    assert s.core.latch and s.core.st['stop_requested'] is False
    s.receive(dict(t='unlock', lease_id='L', stop_gen=s.core.stop_gen))
    assert s._state()['unlock_refused']['reason'] in ('STOP_UNCONFIRMED', 'STILL_MOVING')
    assert s.core.latch and s.core.resume_pending is None
