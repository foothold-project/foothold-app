"""조종 입력 묶음 한도 (K-06 r3 측정 11/29 21:11 · 21:12): deadman 3 번 가운데 2 번이 CMD_RATE_LIMIT 직후 약 100 ms
안에 났다. 망 지터로 몰려 온 20 Hz 입력을 묶음 3 이 연달아 떨궜다. 평균 25/s 는 그대로, 묶음만 10.
0 입력은 늘 통과한다."""
import pytest

from apps.server.fh_server.leases import LeaseError
from .test_leases import held, rig  # noqa: F401


def drive(a, owner, c, gaps, axes=(1, 0, 0)):
    lease, rejected = a.robot('r').holder.lease_id, 0
    seq = a.robot('r').holder.seq + 1
    for gap in gaps:
        c.step(gap)
        try:
            a.cmd('r', owner, lease, seq, list(axes))
        except LeaseError as error:
            assert error.code == 'CMD_RATE_LIMIT'
            rejected += 1
        seq += 1
    return rejected


@pytest.mark.parametrize('bunch', [4, 5, 6])
def test_jittered_20hz_never_drops_moving_input(rig, bunch):
    c, a, owner, _ = held(rig)
    # 20 Hz 평균 그대로, 그러나 bunch 개가 10 ms 안에 몰려 온다 (앞은 그만큼 늦게).
    period = [bunch * .05 - .01] + [.01 / (bunch - 1)] * (bunch - 1)
    assert drive(a, owner, c, [.05] * 10 + period * 20 + [.05] * 10) == 0


def test_sustained_40_per_second_is_still_limited(rig):
    c, a, owner, _ = held(rig)
    assert drive(a, owner, c, [.025] * 44) > 0  # 40/s 를 1.1 초


def test_zero_input_passes_even_when_the_budget_is_gone(rig):
    c, a, owner, _ = held(rig)
    assert drive(a, owner, c, [0] * 30) > 0
    lease = a.robot('r').holder.lease_id
    a.cmd('r', owner, lease, a.robot('r').holder.seq + 1, [0, 0, 0])
