"""12/06 Codex 검수 (VERIFY-CTLMATRIX-CODEX.md 막음 1): 순정 Move 가 계속 3104 면 잠그지 않되 운전자 화면에 보인다.

한 번 3104 는 지금처럼 넘어가고 (까닭 줄 없음), 1 초 넘게 이어지면 sink.output_failing() 과
조종 막힘 까닭 줄 (go2-drive-input) 이 선다. Move 가 다시 받히면 둘 다 내려간다. 잠금 · 입력 막음은 없다.
"""
import pytest

from apps.contracts.models import RobotResponseHealth

from foothold_agent.go2_direct.server import DRIVE_INPUT_KEY, MOVE_FAILING_LABEL
from foothold_agent.go2_direct.sink import ZERO
from test_control_matrix_0547 import bench, drives  # noqa: F401  (fixture)
from test_go2_start_input import runner  # noqa: F401  (fixture)


def note(b):
    state = b.session._state()
    rows = [row for row in state.get('devices_changed') or [] if row['key'] == DRIVE_INPUT_KEY]
    health = dict(state['response_health'], output_failing=b.sink.output_failing())
    RobotResponseHealth.model_validate(state['response_health'])   # 계약 칸은 그대로
    return health, rows[0]['label'] if rows else None


def failing_move(b, fails):
    def move(*velocity):
        b.normal.calls.append(('Move', velocity))
        if velocity != ZERO and fails[0] > 0:
            fails[0] -= 1
            return 3104
        return 0
    b.normal.Move = move


@pytest.mark.parametrize('bench', ['classic', 'sport'], indirect=True)
def test_one_3104_passes_quietly(bench):
    drives(bench)
    failing_move(bench, [1])
    bench.step((1.5, 0., 0.))
    health, label = note(bench)
    assert health['timeout_count'] >= 1 and not health['output_failing'] and label is None
    bench.step((1.5, 0., 0.))
    assert not bench.sink.latched and bench.sink.error is None


@pytest.mark.parametrize('bench', ['classic', 'sport'], indirect=True)
def test_persistent_3104_shows_without_latch_and_clears(bench):
    drives(bench)
    fails = [10**6]
    failing_move(bench, fails)
    for _ in range(10):            # 0.5 s: 아직 표시 없음
        bench.step((1.5, 0., 0.))
    assert not note(bench)[0]['output_failing']
    for _ in range(600):           # 30 s 내내 3104
        bench.step((1.5, 0., 0.))
    health, label = note(bench)
    assert health['output_failing'] and health['slow'] and label == MOVE_FAILING_LABEL
    assert not bench.sink.latched and bench.sink.error is None and not bench.session._state().get('latched')
    fails[0] = 0                   # sport 가 다시 받음
    bench.step((1.5, 0., 0.))
    health, label = note(bench)
    assert not health['output_failing'] and label is None
    assert not bench.locked()
