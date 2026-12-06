"""Codex 7 차 12/06 (VERIFY-HOUSEWALK7 막음 3): 시뮬 상태가 늦게 처리되거나 (부하) 시계가 되감기면 출력기 hold (자식에게 STOP 줄
→ stop_requested → Core robot_stop 잠금) 가 아니라 움직임 0 (pause) 만.
Codex 8 차 12/06: 측정값이 깨진 줄 · 같은 시각에 policy_running=false 인 줄도 시뮬에서는 STOP 을 걸지 않는다
(팀장 규칙: 에이전트 · 서버가 스스로 거는 STOP 없음). 프레임은 버리고 기록만."""
import asyncio

from foothold_agent.mujoco_bridge.node import SimInputs


class Sink:
    def __init__(self):
        self.calls = []

    def hold(self):
        self.calls.append('hold')

    def pause(self, reason):
        self.calls.append(('pause', reason))

    def feedback_generation(self):
        return 0


def make():
    loop = asyncio.new_event_loop()
    sink = Sink()
    clock = [100.0]
    inputs = SimInputs(loop, sink, lambda *a, **k: None, now=lambda: clock[0])
    return loop, sink, clock, inputs


def test_late_state_pauses_without_stop_line():
    loop, sink, clock, inputs = make()
    try:
        inputs.reject('invalid_or_stale')
        inputs.reject('time_rewind')
        assert sink.calls == [('pause', 'sim_invalid_or_stale'), ('pause', 'sim_time_rewind')]
        assert 'hold' not in sink.calls
    finally:
        loop.close()


def test_broken_line_pauses_without_stop_line():
    loop, sink, clock, inputs = make()
    try:
        inputs.state('{not json')
        inputs.reject('invalid_measurement')
        assert sink.calls == [('pause', 'sim_invalid_json'), ('pause', 'sim_invalid_measurement')]
    finally:
        loop.close()


def test_string_cmd_axis_is_dropped_without_stop_line():
    loop, sink, clock, inputs = make()
    try:
        inputs.state({'sim_t': 1.0, 'episode': 1, 'policy_running': True, 'stop_requested': False,
                      'cmd_applied': ['invalid', 0, 0]})
        assert 'hold' not in sink.calls
    finally:
        loop.close()


def test_same_stamp_policy_off_pauses_without_stop_line():
    loop, sink, clock, inputs = make()
    try:
        inputs.unsafe_same_stamp()
        assert sink.calls == [('pause', 'sim_same_stamp_unsafe')]
    finally:
        loop.close()
