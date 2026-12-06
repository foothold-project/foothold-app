"""스스로 거는 STOP 잠금 없애기 (12/06 08:10 지시 · Codex VERIFY-FINAL7 3 · CTLMATRIX4).

팀장 규칙: STOP 잠금은 앱 STOP 과 음성 STOP 둘뿐 (12/04). 시작 · 연결 바뀜 · 출력 멈춤 · 3102 (송신 실패) 는 속도 0 과
입력 버림 (손 뗌 한 번) 만 하고 잠그지 않는다 (12/01). 풀기 (「조종 시작」) 없이 손 뗌 한 번 뒤 다시 움직인다.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from test_control_matrix_0547 import Bench, LEASE
from test_go2_start_input import runner  # noqa: F401  (fixture)


@pytest.fixture
def bench(request, tmp_path, monkeypatch, runner):
    return Bench(request.param, tmp_path, monkeypatch, runner)


def no_latch(b):
    assert not b.session.core.latch and not b.sink.latched
    assert not b.reported_latched()
    assert not b.session.auto_unlock_blocked() and b.sink.error is None


@pytest.mark.parametrize('bench', ['classic', 'sport', 'start', 'ame2'], indirect=True)
def test_startup_and_connect_are_unlatched_and_drive_without_unlock(bench):
    no_latch(bench)
    hello, = [m for m in bench.sent if m['t'] == 'hello']
    assert hello['latched'] is False and bench.session.core.stop_gen == 0
    bench.take(unlock=False)           # 「조종 시작」 (unlock) 없이 조종권만
    first, vx = bench.drive()
    assert first is not None and vx > 0
    no_latch(bench)
    # 다시 연결 (연결 바뀜) 도 잠그지 않는다: 0 으로 서고, 손 뗌 한 번 뒤 움직임
    bench.client._emit(bench.session.connect())
    assert bench.session.core.out == ZERO and bench.session.core.need_neutral
    bench.take(unlock=False)
    for _ in range(5):                  # 웹 펌프는 손 뗀 뒤 0 을 이어 보냄 (새 연결은 첫 측정 전 입력을 버림)
        bench.step((0., 0., 0.))
    first, vx = bench.drive()
    assert first is not None and vx > 0
    no_latch(bench)


@pytest.mark.parametrize('bench', ['classic', 'sport'], indirect=True)
def test_move_3102_halts_without_latch_then_neutral_drives(bench):
    bench.take(unlock=False)
    bench.drive()
    failures = 0
    original = bench.normal.Move

    def move(*velocity):
        nonlocal failures
        if velocity != ZERO and failures < 1:
            failures += 1
            bench.normal.calls.append(('Move', velocity))
            return 3102
        return original(*velocity)
    bench.normal.Move = move
    bench.clear()
    for _ in range(10):                 # 누른 채: 3102 뒤로는 손 뗌 전까지 몸에 0 아닌 Move 가 다시 가지 않음
        bench.step((1.5, 0., 0.))
    assert failures == 1
    assert len([a for m, a in bench.normal.calls if m == 'Move' and a != ZERO]) == 1
    no_latch(bench)
    first, vx = bench.drive()           # 손 뗌 한 번 → 다시 앞으로 (풀기 없음)
    assert first is not None and vx > 0
    no_latch(bench)


@pytest.mark.parametrize('bench', ['classic', 'sport', 'start', 'ame2'], indirect=True)
def test_output_stall_halts_without_latch(bench):
    bench.take(unlock=False)
    bench.drive()
    bench.now.value += 1.0              # 출력 · tick 이 1 s 밀림 (SDK 쪽 멈춤)
    bench.step((1.5, 0., 0.))
    assert bench.session.core.out == ZERO
    no_latch(bench)
    first, vx = bench.drive()
    assert first is not None and vx > 0
    no_latch(bench)


@pytest.mark.parametrize('bench', ['classic'], indirect=True)
def test_app_stop_still_latches_and_only_drive_start_releases(bench):
    bench.take(unlock=False)
    bench.drive()
    bench.frame('stop', stop_ref=7, cause='user_stop', lease_id=LEASE)
    for _ in range(10):
        bench.step((0., 0., 0.))
    assert bench.session.core.latch and bench.session.core.human_latch and bench.sink.latched
    assert bench.reported_latched()
