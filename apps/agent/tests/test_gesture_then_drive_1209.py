"""12/09 00:52 팀장 재현: 조종 시작 → 인사 → 에이전트가 스스로 잠금 · 화면은 「조종 중」 인데 조종이 안 먹음.
팀장 규칙 (12/04): STOP 은 앱 STOP · 음성 STOP 둘뿐. 순정 몸짓 (하트 · 인사 · 기지개) 뒤 안쪽 잠금 (action_requested) 은
서 있는 균형 흔들림 (관절 0.14 rad/s · 자이로 한 표본 0.12 튐) 에서도 사람 손 없이 풀리고 다음 조종 입력이 먹는다.
몸을 세운 몸짓 중 기울기는 건강한 피드백 (feedback_lost 아님). 합성 표본 · 가짜 SDK 만."""
import pytest

from test_go2_feedback import STAND_Q, low, sport
from test_stock_classic_final9c import Replay


class Sway(Replay):
    """서 있는 순정 자세의 실기 흔들림: 관절 dq · 자이로 x 가 표본마다 부호를 바꿔 튐. pitch: 몸짓 중 몸 세움."""
    gyro, pitch = .12, 0.

    def go(self, seconds=.05):
        for _ in range(round(seconds/.05)):
            for _ in range(25):   # lowstate 500 Hz 에 가깝게 (창 평균 · 0.3 s 유지가 실기처럼)
                self.tick_id += 1
                self.clock.value += .002
                sign = 1 if self.tick_id % 2 else -1
                self.session.feedback.lowstate(low(self.tick_id, dq=self.dq, q=STAND_Q,
                                                   gyro=(self.gyro*sign, 0., 0.), rpy=(0., self.pitch, 0.)))
                self.session.feedback.sportmodestate(sport(self.tick_id, mode=self.mode, error_code=self.code,
                                                           body_height=self.height, velocity=(1e-8, 1e-8, 0.)))
            self.session.feedback.consume(self.client)
            self.frame('ping')
            self.sink.drain()
            self.sink.check_watchdog()


@pytest.mark.parametrize('action', ['Heart', 'Hello', 'Stretch'])
def test_gesture_internal_lock_releases_and_next_drive_input_moves(action):
    r = Sway()
    r.session.feedback.accept_error_codes = frozenset({100})   # 실기 설정처럼 Sports 100 을 걷기 허가 값으로
    assert r.act(action, 'gesture') == ('SUCCEEDED', 'SDK_ACCEPTED')
    assert r.session.core.latch and r.session.core.latch_cause == 'action_requested'
    r.pitch, r.dq = 1.2, .8   # 몸짓 중 다리를 크게 움직여 몸을 세움 (69°): 넘어짐 · 피드백 끊김이 아니다
    r.go(.5)
    assert r.session.feedback.healthy()
    assert r.session.core.st['fallen'] is False
    r.pitch, r.dq = 0., .14
    r.code = 1013; r.go(.6)
    r.code = 100; r.go(2.0)
    assert not r.session.core.latch, (r.session.core.latch_cause, r.session._state()['stop_confirm'])
    assert not r.session._state()['latched']
    r.frame('cmd', lease_id='fake-lease', seq=1, axes=[0., 0., 0.])
    r.frame('cmd', lease_id='fake-lease', seq=2, axes=[1.5, 0., 0.])
    assert r.session.core.intent == (1.5, 0., 0.)
    sent = next(c[2] for c in r.calls if c[0] == action)
    assert [c for c in r.calls if c[0] == 'StopMove' and c[2] > sent] == [], r.calls   # 몸짓 뒤 스스로 거는 STOP 없음
