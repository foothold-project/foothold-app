"""Server USER-lease teleop on a simulation Hub (11/29): the screen's cmd reaches the SAME Hub cmd a phone sends.

Measured 11/29 03:16 on the 8830 stack: a MuJoCo body run by simmgr (Observer + Hub path) got the
server cmd frames on its socket, yet applied stayed [0, 0, 0] (Observer dropped every server cmd).
Fake sink only. No robot, simulator child or network.
"""
from uuid import uuid4

import pytest

from test_phone import Harness
from foothold_agent.executor.scenario_run import ServerRelay
from foothold_agent.phone.observer import Observer
from foothold_agent.safety.core import Z


def uid():
    return str(uuid4())


def rig(simulation=True):
    h = Harness(simulation=simulation)
    h.observer = Observer(h.hub)
    h.observer.connect()
    h.state(True)   # the sim confirms its boot STOP; a simulation Hub releases it without a person
    h.state(False)
    h.user, h.lease, h.seq = uid(), uid(), 0
    return h


def close(h):
    h.observer._messages.close()
    h.hub.close()
    h.verifier.close()


@pytest.fixture
def h():
    fixture = rig()
    yield fixture
    close(fixture)


def server_lease(h, lease=None):
    h.observer.receive({'t': 'lease', 'lease_id': lease or h.lease, 'holder_type': 'USER'})


def server_cmd(h, axes, *, lease=None, user=..., seq=...):
    if seq is ...:
        h.seq += 1
        seq = h.seq
    frame = {'t': 'cmd', 'lease_id': lease or h.lease, 'seq': seq, 'axes': axes if not isinstance(axes, (list, tuple)) else list(axes),
             't_server': '2026-11-29T03:16:00Z'}
    if user is not ...:
        frame['user_id'] = user
    else:
        frame['user_id'] = h.user
    h.observer.receive(frame)
    h.state(False)
    return list(h.hub.session.core.out)


def test_server_user_lease_drives_simulation_hub(h):
    assert not h.hub.session.core.latch and h.hub.owner is None
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)  # fresh neutral first, as every screen sends
    assert isinstance(h.hub.owner, ServerRelay)
    assert h.hub.peers[h.hub.owner].user == h.user
    # 조종 길 통일 (11/29 검토): the screen sends SI (teleop stick_velocity), the real agent takes SI,
    # so the simulation Hub takes the same value unchanged, never scaled again.
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]
    assert server_cmd(h, [1.5, 0, 0]) == [1.5, 0, 0]       # W at full (SIM_CEILING max_vx)
    assert server_cmd(h, [0, .4, 0]) == [0, .4, 0]
    assert server_cmd(h, [0, -.5, 0]) == [0, -.5, 0]       # side at full
    assert server_cmd(h, [0, 0, 1.2]) == [0, 0, 1.2]       # turn at full
    assert server_cmd(h, [-1.5, 0, -1.2]) == [-1.5, 0, -1.2]
    assert server_cmd(h, Z) == list(Z)


def test_values_past_the_simulation_limits_are_clipped_not_scaled(h):
    server_lease(h)
    server_cmd(h, Z)
    assert server_cmd(h, [0, .9, 0]) == [0, .5, 0]
    assert server_cmd(h, [1.5, 0, 2.5]) == [1.5, 0, 1.2]


def test_fresh_neutral_gate_still_holds(h):
    server_lease(h)
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # no neutral seen since the take
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]


def test_server_stop_latches_and_relay_input_cannot_move(h):
    server_lease(h)
    server_cmd(h, Z)
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]
    h.observer.receive({'t': 'stop', 'stop_ref': 1, 'by_user_id': h.user, 'cause': 'user_stop'})
    h.state(True)
    assert h.hub.session.core.latch
    for _ in range(3):
        assert server_cmd(h, Z) == list(Z)
        assert server_cmd(h, [.5, 0, 0]) == list(Z)
    assert h.hub.session.core.latch  # only the server unlock path clears it


def test_lease_release_stands_the_robot(h):
    server_lease(h)
    server_cmd(h, Z)
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]
    h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'})
    h.state(False)
    assert h.hub.owner is None and list(h.hub.session.core.out) == list(Z)
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # the old lease drives nothing


@pytest.mark.parametrize('case', ['stale_lease', 'no_server_lease', 'no_user', 'bad_user', 'run_lease'])
def test_unproven_server_cmd_is_ignored(h, case):
    if case == 'run_lease':
        h.observer.receive({'t': 'lease', 'lease_id': h.lease, 'holder_type': 'RUN:' + uid()})
    elif case != 'no_server_lease':
        server_lease(h)
    kwargs = dict(stale_lease=dict(lease=uid()), no_user=dict(user=None), bad_user=dict(user='x')).get(case, {})
    for axes in (Z, [.5, 0, 0], [.5, 0, 0]):
        assert server_cmd(h, axes, **kwargs) == list(Z)
    assert h.hub.owner is None


def test_phone_controller_wins(h):
    peer, _, _ = h.connect()
    assert h.take(peer)['ok']
    server_lease(h)
    for axes in (Z, [.5, 0, 0]):
        assert server_cmd(h, axes) == list(Z)
    assert h.hub.owner is peer


def test_physical_hub_never_takes_server_cmd():
    h = rig(simulation=False)
    try:
        server_lease(h)
        for axes in (Z, [.5, 0, 0], [.5, 0, 0]):
            assert server_cmd(h, axes) == list(Z)
        assert h.hub.owner is None
    finally:
        close(h)


def driving(h):
    server_lease(h)
    server_cmd(h, Z)
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]


@pytest.mark.parametrize('seq', ['same', 'older'])
def test_duplicate_or_older_server_seq_is_rejected_and_voids_input(h, seq):
    """05 §10.3 rule 10: a rejected seq never drives; it zeroes and needs a fresh neutral."""
    driving(h)
    old = h.seq if seq == 'same' else h.seq - 1
    assert server_cmd(h, [1, 0, 0], seq=old) == list(Z)
    assert server_cmd(h, [1, 0, 0]) == list(Z)  # still needs a fresh neutral
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [1, 0, 0]) == [1, 0, 0]


def test_old_neutral_cannot_open_the_fresh_neutral_gate(h):
    server_lease(h)
    h.seq = 10
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # seq 11, no neutral yet
    assert server_cmd(h, Z, seq=5) == list(Z)    # an old neutral
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # seq 12: the old neutral did not count


@pytest.mark.parametrize('seq', [-1, 2**53, 1.5, '3', None])
def test_out_of_range_seq_voids_input(h, seq):
    driving(h)
    assert server_cmd(h, [1, 0, 0], seq=seq) == list(Z)
    assert server_cmd(h, [1, 0, 0]) == list(Z)


@pytest.mark.parametrize('axes', [[1, 0], [1, 0, 0, 0], ['1', 0, 0], [float('nan'), 0, 0], None, 'x', [True, 0, 0],
                                  [10**400, 0, 0], [0, -10**400, 0]])
def test_malformed_axes_zero_the_relay_at_once(h, axes):
    driving(h)
    assert server_cmd(h, axes) == list(Z)  # not only after the 0.3 s deadman
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # and a fresh neutral is needed again
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]


def test_malformed_axes_do_not_touch_a_phone_controller(h):
    peer, _, _ = h.connect()
    assert h.take(peer)['ok']
    h.unlock(peer)
    h.cmd(peer, 0)
    assert h.cmd(peer, .6)['applied'] == [.6, 0, 0]
    server_lease(h)
    server_cmd(h, [1, 0])
    assert list(h.hub.session.core.out) == [.6, 0, 0] and h.hub.owner is peer


@pytest.mark.parametrize('lease', ['', '   ', 'not-a-uuid', 7])
def test_malformed_user_lease_never_drives(h, lease):
    h.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    for axes in (Z, [.5, 0, 0], [.5, 0, 0]):
        assert server_cmd(h, axes, lease=lease or None) == list(Z)
    assert h.hub.owner is None and h.observer.server_lease is None


def test_malformed_lease_while_driving_takes_the_lease_loss_path(h):
    driving(h)
    h.observer.receive({'t': 'lease', 'lease_id': '', 'holder_type': 'USER', 'cause': 'lease_transfer'})
    h.state(False)  # the sim reports no STOP of its own: any latch here is the agent's
    assert h.hub.owner is None and list(h.hub.session.core.out) == list(Z)
    assert h.hub.session.core.latch  # a malformed lease is the lease-loss path, even with a handover cause


def test_cmd_ack_reports_the_server_seq(h):
    driving(h)
    h.observer.last_report = float('-inf')
    acks = [m for m in h.observer.tick().messages if m.get('t') == 'cmd.ack']
    assert acks == [{'t': 'cmd.ack', 'seq': h.seq, 'applied': [.5, 0, 0], 'reason': None}]
    h.observer.last_report = float('-inf')
    assert not [m for m in h.observer.tick().messages if m.get('t') == 'cmd.ack']  # once per new command


from test_scenario_run import r  # noqa: E402,F401  (fixture reuse)
from test_run_relay import cloud, free_phone, send_run, server_control, wait_moving  # noqa: E402,F401


def test_server_cmd_heartbeats_never_touch_a_running_run(cloud):
    """05 §10.3 rule 3: while the run owns motion, server cmd is ignored (zero heartbeats too)."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert send_run(r, 'run.start')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING'
    core = r.hub.session.core
    before = (core.intent, core.intent_t, core.need_neutral, r.hub.session.last_seq)
    for seq in range(1, 6):
        r.clock.t += .01  # an overwrite would stamp a new intent time
        r.observer.receive({'t': 'cmd', 'lease_id': r.lease, 'seq': seq, 'axes': [0, 0, 0], 'user_id': r.user})
    assert (core.intent, core.intent_t, core.need_neutral, r.hub.session.last_seq) == before
    assert r.runs.snapshot()['status'] == 'MOVING'


# ---- 서버 → Hub 범위 (11/29 Codex 2 차): teleop 정본 식으로 낸 화면 SI → 화면 계약 → 서버 검사 · 전달 → 이 Hub.
# 브라우저가 /api/v1/ws 로 실제 보내는 cmd 프레임은 이 시험 범위 밖이다 (미확인, 재기동 뒤 브라우저로 잰다).

def screen_to_agent(axes, lease, user):
    """Screen cmd through the server's own check and delivery, as the 8830 server does for a sim agent."""
    from types import SimpleNamespace
    from pydantic import TypeAdapter
    from apps.contracts import models as C
    from apps.server.fh_server import realtime as R
    from apps.server.fh_server.leases import Actor, Arbiter, Holder
    msg = TypeAdapter(C.ScreenMessage).validate_python(
        {'t': 'cmd', 'id': 'k1', 'robot': str(uuid4()), 'lease_id': lease, 'seq': 1, 'axes': list(axes)})
    assert R.screen_cmd_axes_ok(msg.axes, simulation=True)  # the server's own sim check
    realtime = R.Realtime.__new__(R.Realtime)
    realtime.settings = SimpleNamespace(org_id=uuid4())
    realtime.clock = lambda: 0
    realtime.arbiter = Arbiter(realtime.clock)
    realtime.owner_uncertain, realtime.field_approved, realtime.robot_changes = False, lambda rid: True, set()
    realtime.effect_depth, realtime.finish_effects = 0, lambda: None
    realtime.screens, realtime.agents, realtime.note_audit = {}, {}, lambda rid, body: None
    rid, actor = str(uuid4()), Actor(user, str(uuid4()), str(uuid4()), display_name='one')
    peer = R.Peer(socket=None, simulation=True)
    realtime.agents[rid] = peer
    realtime.arbiter.robot(rid).holder = Holder(actor, lease, 0, 0)
    realtime.apply(realtime.arbiter.cmd(rid, actor, lease, 1, msg.axes))
    body, = [f for f in peer.queue._queue if f.get('t') == 'cmd']
    return body


@pytest.mark.parametrize('keys', [{'forward'}, {'back'}, {'left'}, {'right'}, {'turn_left'}, {'turn_right'},
                                  {'forward', 'left', 'turn_right'}, {'back', 'right', 'turn_left'}])
def test_server_to_hub_keeps_the_teleop_si_of_a_key(h, keys):
    from apps.contracts.teleop import DEFAULT_DEADZONE, key_stick, stick_velocity, teleop_caps
    caps = teleop_caps({}, simulation=True)  # no organization row: the ceiling (SIM_CEILING)
    screen = list(stick_velocity(key_stick(keys, caps, caps['max_vx']), caps, DEFAULT_DEADZONE))
    assert any(screen)
    server_lease(h)
    server_cmd(h, Z)
    body = screen_to_agent(screen, h.lease, h.user)
    body['seq'] = h.seq = h.seq + 1
    h.observer.receive(body)
    h.state(False)
    assert list(h.hub.session.core.out) == screen


def test_pending_ack_is_dropped_when_the_lease_ends(h):
    driving(h)
    h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'})
    h.observer.last_report = float('-inf')
    assert not [m for m in h.observer.tick().messages if m.get('t') == 'cmd.ack']


def test_pending_ack_is_dropped_on_disconnect(h):
    driving(h)
    h.observer.disconnect()
    h.observer.connect()
    h.observer.last_report = float('-inf')
    assert not [m for m in h.observer.tick().messages if m.get('t') == 'cmd.ack']


def test_same_lease_reconfirmed_after_reconnect_keeps_the_seq(h):
    """05 §10.3 rule 10: seq counts from the start only when the lease changes; a reconnect keeps it."""
    driving(h)
    last = h.seq
    h.observer.disconnect()
    h.observer.connect()
    server_lease(h)  # the server reconfirms the same lease UUID
    assert server_cmd(h, Z, seq=last) == list(Z)            # already seen: rejected
    assert server_cmd(h, [.5, 0, 0], seq=last + 1) == list(Z)  # the replayed neutral did not count
    assert server_cmd(h, Z, seq=last + 2) == list(Z)
    assert server_cmd(h, [.5, 0, 0], seq=last + 3) == [.5, 0, 0]


def test_a_new_lease_counts_seq_from_the_start(h):
    driving(h)
    # The server's handover: lease null (cause lease_take), then the new grant.
    h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_take'})
    h.lease = uid()
    server_lease(h)
    assert server_cmd(h, Z, seq=0) == list(Z)
    assert server_cmd(h, [.5, 0, 0], seq=1) == [.5, 0, 0]


def test_small_forward_below_vx_min_moving_passes_unchanged(h):
    """SIMULATION_LIMITS vx_min_moving 0.2 is a display hint: a light push (0.1 m/s) reaches the body as is;
    whether the policy walks at that speed is the policy's limit (팀장 11/28 23:08), not the app's."""
    driving(h)
    assert server_cmd(h, [.1, 0, 0]) == [.1, 0, 0]


VOICE = 'b3346b00-d070-5bcc-9973-d1e3700825b0'


def test_old_server_follow_turn_on_simulation_after_agent_follow_does_not_move(h):
    # 따라와 9 차 막음 1: 6 차 서버의 시뮬 따라가기 회전 (음성 주인 · 표시 없음) 이 MuJoCo Hub 에서 −0.50 rad/s 였다
    from foothold_agent.voice.actor import follow_aware

    replies = []
    forward = follow_aware(h.hub.session, lambda command, transcript, **_: replies.append(command) or {'delivered': True})
    forward('follow', '따라와')
    h.user = VOICE
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)
    assert all(server_cmd(h, [0, 0, -.5]) == list(Z) for _ in range(5))
    # 현재 표식이 없는 시뮬 판의 voice='follow' 회전도 받지 않는다
    h.observer.receive({'t': 'cmd', 'lease_id': h.lease, 'seq': h.seq + 1, 'axes': [0, 0, -.5], 'user_id': VOICE,
                        'voice': 'follow', 't_server': '2026-11-29T03:16:00Z'})
    h.seq += 1
    h.state(False)
    assert list(h.hub.session.core.out) == list(Z)
    # 다음 말 「돌아」 (옛 서버, 표시 없음) 는 그대로 돈다
    forward('turn_left', '돌아')
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [0, 0, .5]) == [0, 0, .5]
    assert replies == ['follow', 'turn_left']


def test_old_server_voice_drive_and_screen_teleop_on_simulation_still_move(h):
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [0, 0, -.5], user=VOICE) == [0, 0, -.5]    # 「따라와」 를 보내지 않은 음성 이동
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]


def test_undelivered_follow_closes_the_window(h):
    from foothold_agent.voice.actor import follow_aware

    follow_aware(h.hub.session, lambda *a, **k: {'delivered': False, 'reason': 'not_seen'})('follow', '따라와')
    assert h.hub.session.voice_follow is None


def test_app_lease_after_voice_follow_on_simulation_moves(h):
    # 따라와 10 차 막음 2: 음성 조종권을 반납하고 새 사람이 조종권을 받으면 [0.5, 0, 0] 이 0 이었다
    # (Observer 가 다시 만든 Hub cmd 를 폰 Hub 세션이 따라가기 창의 새 조종권으로 보고 버림)
    from foothold_agent.voice.actor import follow_aware

    forward = follow_aware(h.hub.session, lambda *a, **k: {'delivered': True})
    forward('follow', '따라와')
    person = h.user
    h.user = VOICE
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [0, 0, -.5]) == list(Z)                    # 옛 따라가기 회전은 여전히 막음
    h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'})
    h.state(False)
    h.user, h.lease = person, uid()
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]
    # 같은 창이 열린 채로도 음성 주인의 표시 없는 회전은 Observer 가 막는다
    assert server_cmd(h, [0, 0, -.5], user=VOICE) == list(Z)


def test_old_follow_turn_on_simulation_while_next_command_awaits_refusal(h):
    # 따라와 11 차 막음 1: 응답 대기 중 음성 주인 회전 틀이 MuJoCo 에서 −0.50 rad/s 까지 나왔다
    from foothold_agent.voice.actor import follow_aware

    outs = []

    def server(command, transcript, **_):
        if command == 'follow':
            return {'delivered': True}
        outs.append(server_cmd(h, Z))
        outs.extend(server_cmd(h, [0, 0, -.5]) for _ in range(7))
        return {'delivered': False, 'reason': 'refused'}

    forward = follow_aware(h.hub.session, server)
    forward('follow', '따라와')
    h.user = VOICE
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)
    forward('turn_left', '돌아')
    assert all(o == list(Z) for o in outs)
    assert server_cmd(h, [0, 0, -.5]) == list(Z)


def test_accepted_turn_on_simulation_moves_right_after_the_reply(h):
    from foothold_agent.voice.actor import follow_aware

    outs = []

    def server(command, transcript, **_):
        if command != 'follow':
            outs.append(server_cmd(h, Z))
            outs.append(server_cmd(h, [0, 0, .5]))
        return {'delivered': True}

    forward = follow_aware(h.hub.session, server)
    forward('follow', '따라와')
    h.user = VOICE
    server_lease(h)
    forward('turn_left', '돌아')
    assert outs == [list(Z), list(Z)]
    assert server_cmd(h, [0, 0, .5]) == [0, 0, .5]
