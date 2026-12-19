"""Safety state-machine tests use specification literals, never implementation constants."""
import itertools

import pytest

from apps.server.fh_server.leases import Actor, Arbiter, LeaseError


class Clock:
    def __init__(self):
        self.at = 0.0
        self.wall = 1_000_000

    def __call__(self):
        return self.at

    def step(self, seconds):
        self.at += seconds


@pytest.fixture
def rig():
    clock = Clock()
    ids = itertools.count()
    arbiter = Arbiter(clock, lambda: str(next(ids)))
    return clock, arbiter, Actor('a', 'sa', 'ca'), Actor('b', 'sb', 'cb')


def held(rig):
    c, a, owner, other = rig
    a.take('r', owner)
    a.state('r', True, [0, 0, 0], 1, stop_ref=1)
    assert a.robot('r').holder.actor == owner
    return rig


def test_take_and_transfer_require_fresh_stop_ack_order(rig):
    c, a, owner, other = held(rig)
    a.request('r', other)
    req = a.robot('r').request
    effects = a.respond('r', owner, req.id, True)
    agent = [e.body for e in effects if e.target == 'agent']
    assert agent == [{'t': 'lease', 'lease_id': None, 'holder_type': None},
                     {'t': 'stop', 'by_user_id': other.user, 'stop_ref': 2}]
    assert a.robot('r').holder is None
    # A transfer is a normal handover (11/28 19:24): an unlatched zero confirm also grants
    # (test_lease_handover_hold.py). Motion or an old reference never does.
    for state in [(True, [0.1, 0, 0], 2), (False, [0.1, 0, 0], 2), (True, [0, 0, 0], 1)]:
        assert a.state('r', *state, stop_ref=state[-1]) == []
        assert a.robot('r').holder is None
    effects = a.state('r', True, [0, 0, 0], 2, stop_ref=2)
    assert a.robot('r').holder.actor == other
    assert any(e.body.get('result') == 'ACCEPTED' for e in effects)
    assert any(e.target == 'agent' and e.body.get('lease_id') is not None for e in effects)


@pytest.mark.parametrize('late', [False, True])
def test_transfer_timeout_free_and_late_ack_cannot_grant(rig, late):
    c, a, owner, other = held(rig)
    a.state('r', False, [0, 0, 0], 1, stop_ref=1)   # 잠기지 않은 채 움직임: 옛 취소 그대로
    a.request('r', other)
    a.respond('r', owner, a.robot('r').request.id, True)
    c.step(2)
    if late:
        assert a.state('r', False, [0, 0, 0], 2, stop_ref=2) == []
    effects = a.tick()
    assert a.robot('r').holder is None
    assert a.robot('r').transfer is None
    assert any(e.body.get('error') == 'STOP_CONFIRM_FAILED' for e in effects)
    assert a.state('r', True, [0, 0, 0], 3, stop_ref=3) == []


@pytest.mark.parametrize('request_path', [False, True])
def test_latched_moving_robot_still_hands_lease_locked(rig, request_path):
    """팀장 12/03 22:43 「사용자가 조종권을 가져가면 무조건 가져가게」: 잠긴 로봇이 움직여 정지 확인 (stop_ref) 이
    2 초 안에 안 와도 조종권은 넘어간다. 잠금은 그대로 (서버는 풀기를 만들지 않음) · 풀기는 따로 unlock 으로만."""
    c, a, owner, other = rig
    a.state('r', True, [0, 0, 0], 1)   # 사람이 STOP 해 잠김 · 몸은 아직 움직여 stop_ref 0
    if request_path:
        held(rig)
        a.request('r', other)
        effects = a.respond('r', owner, a.robot('r').request.id, True)
    else:
        effects = a.take('r', other)
    assert not any(e.body.get('t') == 'unlock' for e in effects)
    c.step(1.999)
    assert a.state('r', True, [0, 0, 0], 1, stop_ref=0) == []   # 움직임 중: 확인 없음
    assert a.tick() == [] and a.robot('r').holder is None
    c.step(.001)
    effects = a.tick()
    h = a.robot('r').holder
    assert h is not None and h.actor == other and a.robot('r').transfer is None
    assert a.robot('r').latched is True
    agent = [e.body for e in effects if e.target == 'agent']
    assert agent == [{'t': 'lease', 'lease_id': h.lease_id, 'holder_type': 'USER'}]   # unlock · 움직임 없음
    assert not any(e.body.get('error') == 'STOP_CONFIRM_FAILED' for e in effects)
    if request_path:
        assert any(e.body.get('result') == 'ACCEPTED' for e in effects)
    # 멈춘 뒤 풀기는 그 사람의 unlock 한 번 (지금 세대)
    assert [e.body for e in a.unlock('r', other, h.lease_id, 1)] == [{'t': 'unlock', 'lease_id': h.lease_id, 'stop_gen': 1}]


def test_stop_during_latched_transfer_still_cancels(rig):
    # STOP 우선: 넘기는 중 STOP 은 옛 그대로 넘김을 끝낸다. 2 초가 지나도 조종권은 생기지 않는다.
    c, a, owner, other = rig
    a.state('r', True, [0, 0, 0], 1)
    a.take('r', other)
    effects = a.stop('r', owner)
    assert any(e.body.get('result') == 'CANCELED' for e in effects)
    c.step(2)
    assert a.tick() == [] and a.robot('r').holder is None


def test_timeout_at_thirty_seconds_and_thirty_second_cooldown(rig):
    # 11/29 D11: 30 초 안 답이 없으면 거절 (이전 10 초).
    c, a, owner, other = held(rig)
    a.request('r', other)
    c.step(29.999)
    c.wall -= 86_400  # NTP wall-clock correction cannot move a safety deadline.
    a.robot('r').holder.heartbeat = c.at  # the holder keeps driving (15 s heartbeat) while asked
    assert a.tick() == []
    c.step(.001)
    effects = a.tick()
    assert any(e.body.get('result') == 'TIMEOUT' for e in effects)
    assert a.robot('r').holder.actor == owner
    a.robot('r').holder.heartbeat = c.at  # keep the existing holder alive
    c.step(29.999)
    c.wall += 172_800
    with pytest.raises(LeaseError) as error:
        a.request('r', other)
    assert (error.value.status, error.value.code) == (429, 'LEASE_REQUEST_COOLDOWN')
    c.at = 60
    a.request('r', other)
    assert a.robot('r').request is not None


def test_decline_cooldown_starts_when_decided(rig):
    c, a, owner, other = held(rig)
    a.request('r', other)
    c.step(3)
    effects = a.respond('r', owner, a.robot('r').request.id, False)
    assert any(e.body.get('result') == 'DECLINED' for e in effects)
    c.step(29.999)
    with pytest.raises(LeaseError, match='30초'):
        a.request('r', other)
    c.at = 33
    a.request('r', other)


@pytest.mark.parametrize('accepted', [False, True])
def test_cancel_counts_as_request_and_cooldown_follows_user(rig, accepted):
    c, a, owner, other = held(rig)
    effects = a.request('r', other)
    if accepted:
        a.respond('r', owner, a.robot('r').request.id, True)
    c.step(3)
    effects += a.cancel('r', other)
    if accepted:
        a.take('r', owner)
        a.state('r', True, [0, 0, 0], 3, stop_ref=a.robot('r').stop_ref)
    # Reconnects and other devices cannot turn cancel into a dialog flood.
    for n in range(20):
        actor = Actor(other.user, f'session-{n}', f'connection-{n}')
        with pytest.raises(LeaseError) as error:
            effects += a.request('r', actor)
        assert (error.value.code, error.value.status) == ('LEASE_REQUEST_COOLDOWN', 429)
    # One dialog for the holder; the ORG_ADMIN copy ('admins', 11/28) is the same single request.
    assert sum(e.body.get('t') == 'lease.requested' and e.target != 'admins' for e in effects) == 1
    c.at = 32.999
    with pytest.raises(LeaseError, match='30초'):
        a.request('r', other)
    c.at = 33
    a.request('r', other)
    assert a.robot('r').holder.actor == owner


@pytest.mark.parametrize('cancel_first', [False, True])
def test_cancel_and_expiry_emit_one_terminal_result_per_recipient(rig, cancel_first):
    c, a, owner, other = held(rig)
    a.request('r', other)
    if cancel_first:
        c.at = 29.999
        effects = a.cancel('r', other)
        c.at = 30
        a.robot('r').holder.heartbeat = c.at  # the holder keeps driving (15 s heartbeat)
        effects += a.tick()
    else:
        c.at = 30
        a.robot('r').holder.heartbeat = c.at
        effects = a.tick()
        with pytest.raises(LeaseError) as error:
            a.cancel('r', other)
        assert error.value.code == 'LEASE_REQUEST_STALE'
    expected = 'CANCELED' if cancel_first else 'TIMEOUT'
    assert sorted((e.target, e.body['result']) for e in effects if e.body.get('t') == 'lease.result') == [
        (owner.connection, expected), (other.connection, expected)]
    assert a.robot('r').holder.actor == owner and a.robot('r').request is None


@pytest.mark.parametrize('cancel_first', [False, True])
def test_cancel_and_confirmation_emit_one_terminal_result_per_recipient(rig, cancel_first):
    _, a, owner, other = held(rig)
    a.request('r', other)
    a.respond('r', owner, a.robot('r').request.id, True)
    ref = a.robot('r').stop_ref
    if cancel_first:
        effects = a.cancel('r', other)
        effects += a.state('r', True, [0, 0, 0], 2, stop_ref=ref)
        assert a.robot('r').holder is None
    else:
        effects = a.state('r', True, [0, 0, 0], 2, stop_ref=ref)
        with pytest.raises(LeaseError) as error:
            a.cancel('r', other)
        assert error.value.code == 'LEASE_REQUEST_STALE'
        assert a.robot('r').holder.actor == other
    expected = 'CANCELED' if cancel_first else 'ACCEPTED'
    assert sorted((e.target, e.body['result']) for e in effects if e.body.get('t') == 'lease.result') == [
        (owner.connection, expected), (other.connection, expected)]
    assert a.robot('r').transfer is None


def test_heartbeat_expires_at_fifteen_only_valid_cmd_refreshes(rig):
    c, a, owner, other = held(rig)
    lease = a.robot('r').holder.lease_id
    c.step(14.999)
    a.cmd('r', owner, lease, 0, [0, 0, 0])
    c.step(14.999)
    assert a.tick() == []
    with pytest.raises(LeaseError):
        a.cmd('r', other, lease, 1, [1, 0, 0])
    c.wall -= 1_000_000
    c.step(.001)
    effects = a.tick()
    assert a.robot('r').holder is None
    assert [e.body['t'] for e in effects[:2]] == ['lease', 'stop']
    assert any(e.body.get('op') == 'EXPIRE' for e in effects)


@pytest.mark.parametrize('op', ['release', 'hidden'])
def test_release_hidden_immediate_null_before_stop(rig, op):
    c, a, owner, _ = held(rig)
    effects = getattr(a, op)('r', owner)
    assert a.robot('r').holder is None
    assert effects[0].body == {'t': 'lease', 'lease_id': None, 'holder_type': None}
    assert effects[1].body['t'] == 'stop'


def test_connection_and_device_bound_single_lease(rig):
    c, a, owner, other = held(rig)
    lease = a.robot('r').holder.lease_id
    for actor in (other, Actor('a', 'sa', 'new-tab'), Actor('a', 'new-device', 'ca')):
        with pytest.raises(LeaseError):
            a.cmd('r', actor, lease, 1, [0, 0, 0])
        with pytest.raises(LeaseError):
            a.take('r', actor)
    assert a.robot('r').holder.actor == owner


def test_cmd_lease_sequence_and_fifty_ms_boundaries(rig):
    c, a, owner, _ = held(rig)
    lease = a.robot('r').holder.lease_id
    with pytest.raises(LeaseError) as error:
        a.cmd('r', owner, 'old', 0, [1, 0, 0])
    assert error.value.code == 'LEASE_MISMATCH'
    a.cmd('r', owner, lease, 0, [0, 0, 0])
    c.step(.05)
    with pytest.raises(LeaseError) as error:
        a.cmd('r', owner, lease, 0, [1, 0, 0])
    assert error.value.code == 'CMD_SEQ'
    a.cmd('r', owner, lease, 1, [1, 0, 0])
    # Jitter and a burst of ten (CMD_BURST, K-06 r3 11/29) are valid. Sustained same-time motion is not.
    for seq in range(2, 11):
        a.cmd('r', owner, lease, seq, [1, 0, 0])
    with pytest.raises(LeaseError) as error:
        a.cmd('r', owner, lease, 11, [1, 0, 0])
    assert error.value.code == 'CMD_RATE_LIMIT'
    a.cmd('r', owner, lease, 11, [0, 0, 0])  # releasing input is never rate-limited


def test_unlock_cas_and_stop_invalidates_pending_transfer(rig):
    c, a, owner, other = held(rig)
    lease = a.robot('r').holder.lease_id
    with pytest.raises(LeaseError) as error:
        a.unlock('r', owner, lease, 0)
    assert error.value.code == 'STOP_GEN_MISMATCH'
    assert a.unlock('r', owner, lease, 1)[0].body['t'] == 'unlock'
    a.request('r', other)
    a.respond('r', owner, a.robot('r').request.id, True)
    effects = a.stop('r', owner)
    assert effects[0].body['t'] == 'stop'
    assert a.state('r', True, [0, 0, 0], 2, stop_ref=2) == []
    assert a.robot('r').holder is None


def test_restart_has_no_lease_or_cooldown(rig):
    c, a, owner, other = held(rig)
    a.request('r', other)
    a.respond('r', owner, a.robot('r').request.id, False)
    restarted = Arbiter(c)
    assert restarted.robot('r').holder is None
    assert restarted.robot('r').cooldown == {}
    restarted.take('r', other)


def test_only_current_holder_may_respond(rig):
    c, a, owner, requester = held(rig)
    a.request('r', requester)
    with pytest.raises(LeaseError):
        a.respond('r', requester, a.robot('r').request.id, True)
    assert a.robot('r').holder.actor == owner


def test_take_cannot_steal_transfer(rig):
    c, a, owner, requester = held(rig)
    a.request('r', requester)
    a.respond('r', owner, a.robot('r').request.id, True)
    with pytest.raises(LeaseError):
        a.take('r', owner)
    assert a.robot('r').transfer.actor == requester


def test_request_blocked_during_transfer_even_with_stale_holder_copy(rig):
    c, a, owner, requester = held(rig)
    old_holder = a.robot('r').holder
    a.release('r', owner)
    a.take('r', requester)
    # Defensive gate: a stale holder copy must not override transfer exclusion.
    a.robot('r').holder = old_holder
    with pytest.raises(LeaseError):
        a.request('r', requester)
    assert a.robot('r').request is None


def test_only_one_pending_request(rig):
    c, a, owner, requester = held(rig)
    a.request('r', requester)
    first = a.robot('r').request
    with pytest.raises(LeaseError):
        a.request('r', Actor('third', 'third-session', 'third-connection'))
    assert a.robot('r').request is first


def test_transferee_hidden_cancels_unfinished_transfer(rig):
    c, a, owner, requester = held(rig)
    a.request('r', requester)
    a.respond('r', owner, a.robot('r').request.id, True)
    try:
        effects = a.hidden('r', requester)
    except LeaseError as error:
        pytest.fail(f'Pending transferee hidden must succeed: {error.code}')
    assert effects[0].body['lease_id'] is None
    assert a.robot('r').transfer is None
    assert a.state('r', True, [0, 0, 0], 99, stop_ref=99) == []


def test_pending_stop_generation_cannot_confirm_later_transfer(rig):
    c, a, owner, requester = held(rig)
    a.stop('r', owner)  # generation 2, not yet reported by agent
    a.request('r', requester)
    a.respond('r', owner, a.robot('r').request.id, True)  # must see generation 3
    assert a.state('r', True, [0, 0, 0], 2, stop_ref=2) == []
    assert a.robot('r').holder is None
    a.state('r', True, [0, 0, 0], 3, stop_ref=3)
    assert a.robot('r').holder.actor == requester


def test_stop_cancels_initial_take_with_result(rig):
    c, a, owner, _ = rig
    a.take('r', owner)
    effects = a.stop('r', owner)
    assert any(e.target == owner.connection and e.body.get('result') == 'CANCELED' for e in effects)
    assert a.robot('r').transfer is None


def test_twenty_hz_with_processing_jitter_has_no_false_rejections(rig):
    c, a, owner, _ = held(rig)
    lease = a.robot('r').holder.lease_id
    for seq in range(100):
        c.at = seq * .05 + (0.018 if seq % 2 == 0 else 0)
        try:
            assert a.cmd('r', owner, lease, seq, [1, 0, 0])
        except LeaseError as error:
            pytest.fail(f'20 Hz input rejected at seq {seq}: {error.code}')


def test_zero_command_remains_valid_after_motion_budget_is_spent(rig):
    _, arbiter, owner, _ = held(rig)
    lease = arbiter.robot('r').holder.lease_id
    for seq in range(3):
        arbiter.cmd('r', owner, lease, seq, [1, 0, 0])
    try:
        effects = arbiter.cmd('r', owner, lease, 3, [0, 0, 0])
    except LeaseError as error:
        pytest.fail(f'Neutral input must remain valid: {error.code}')
    assert effects[0].body['axes'] == [0, 0, 0]


def test_driving_only_within_two_seconds_of_a_moving_command(rig):
    # 관제 배지 「조종 중」 (팀장 11/29 01:19): 조종권만 쥐고 입력이 없으면 조종 중이 아니다.
    c, a, owner, other = rig
    assert a.driving('r') is False  # 조종권 없음
    held(rig)
    lease = a.robot('r').holder.lease_id
    assert a.driving('r') is False  # 조종권만 쥠, 명령 0 번
    for seq in range(40):  # 조종권 유지용 0 입력만 계속 와도 조종 중이 아니다
        c.step(.5)
        a.cmd('r', owner, lease, seq, [0, 0, 0])
        assert a.driving('r') is False
    c.step(.5)
    a.cmd('r', owner, lease, 40, [0, .3, 0])
    assert a.driving('r') is True
    c.step(1.99)
    assert a.driving('r') is True  # 막대를 놓은 뒤 2 초 안은 조종 중
    a.cmd('r', owner, lease, 41, [0, 0, 0])
    assert a.driving('r') is True
    c.step(.01)
    assert a.driving('r') is False  # 2 초가 지나면 내림
    with pytest.raises(LeaseError):  # 남의 거절된 명령은 세지 않는다
        a.cmd('r', other, lease, 42, [1, 0, 0])
    assert a.driving('r') is False
    a.release('r', owner)
    assert a.driving('r') is False


def test_user_stop_is_released_only_by_a_person_unlock(rig):
    # MEMORY 11/30 23:15 · Codex 23:56 재검증 (1): 사람 STOP 은 풀린 보고 (옛 세대 · 새 세대 · 재연결) 로는 지워지지 않고
    # 사람의 「조종 시작」 unlock 뒤의 풀린 보고만 지운다.
    c, a, owner, other = held(rig)
    a.stop('r', owner)
    assert a.robot('r').user_stop
    for gen in (1, 2, 5):
        a.state('r', False, [0, 0, 0], gen, stop_ref=0)
        assert a.robot('r').user_stop
    a.state('r', True, [0, 0, 0], 6, stop_ref=0)
    a.unlock('r', owner, a.robot('r').holder.lease_id, 6)
    assert a.robot('r').user_stop   # unlock 을 보냈을 뿐 아직 풀린 보고 없음
    a.state('r', False, [0, 0, 0], 6, stop_ref=0)
    assert not a.robot('r').user_stop


def test_refused_unlock_then_stale_unlatched_report_keeps_user_stop(rig):
    # Codex 00:21 재검증 (1): 화면 unlock 을 에이전트가 STOP_UNCONFIRMED 로 거절 (잠금 그대로) 한 뒤 STOP 전 세대의 풀린
    # 보고가 오면 사람 STOP 이 지워졌다. 받아들여진 unlock 세대 이상의 풀림만 지운다.
    c, a, owner, other = held(rig)
    a.state('r', False, [0, 0, 0], 4, stop_ref=0)   # STOP 전: 풀린 채 세대 4
    a.stop('r', owner)
    a.state('r', True, [0, 0, 0], 5, stop_ref=0)    # STOP 으로 세대 5 잠금
    a.unlock('r', owner, a.robot('r').holder.lease_id, 5)   # 화면 「조종 시작」 (에이전트는 거절)
    a.state('r', False, [0, 0, 0], 4, stop_ref=0)   # STOP 전에 보낸 옛 보고가 늦게 옴
    assert a.robot('r').user_stop
    a.state('r', False, [0, 0, 0], 5, stop_ref=0)   # 받아들여진 unlock 뒤 새로 생긴 풀림
    assert not a.robot('r').user_stop


def test_same_generation_unlock_before_stop_ack_does_not_release(rig):
    # Codex 01:04 재검증: 앱 STOP 을 보낸 뒤 에이전트 잠금 보고 (새 세대) 전에 화면이 같은 세대 8 로 unlock 하면 서버가
    # 받아 두고 STOP 전 세대 8 의 비잠금 보고로 STOP 을 지웠다. 에이전트는 같은 세대 unlock 을 거절하므로 STOP 의 세대보다
    # 큰 unlock 만 해제 근거다.
    c, a, owner, other = held(rig)
    a.state('r', False, [0, 0, 0], 8, stop_ref=0)
    a.stop('r', owner)
    a.unlock('r', owner, a.robot('r').holder.lease_id, 8)   # 화면 요청은 받되 해제 근거는 아님
    a.state('r', False, [0, 0, 0], 8, stop_ref=0)           # STOP 전 세대 8 의 옛 비잠금 보고
    assert a.robot('r').user_stop
    a.state('r', True, [0, 0, 0], 9, stop_ref=0)            # 에이전트가 STOP 으로 세대 9 잠금
    a.unlock('r', owner, a.robot('r').holder.lease_id, 9)   # 「조종 시작」 · 에이전트 승인
    a.state('r', False, [0, 0, 0], 9, stop_ref=0)
    assert not a.robot('r').user_stop
