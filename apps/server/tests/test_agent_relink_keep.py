"""LINK-CHAIN 서버 단위 (mai 12/01 19:11): 에이전트가 다시 붙을 때 끊기기 직전 조종권을 쥔 사람 (같은 사용자 ·
같은 기기 세션) 이 그대로 살아 있으면 현장 승인과 조종권을 유지한다. 다시 붙는 순간 속도 0 (stop, 잠금 없는
연결 쪽 원인) 뒤 같은 lease 를 다시 알리고, 그 사람의 다음 입력부터 이어 간다.
조종권이 비었거나 · 쥔 사람이 바뀌었거나 · 그 세션이 끝났으면 지금처럼 승인을 비우고 다시 승인받는다.
사람 STOP 잠금과 빼앗김 잠금은 다시 붙어도 그대로다.
"""
from contextlib import ExitStack
from dataclasses import replace

import pytest

from .test_pairing import P, trial  # noqa: F401  (fixture)
from .test_server_drive import trial as approved_trial  # noqa: F401  (fixture)
from .test_realtime import app_token, hello, receive, reply, screen, send, take

HEADERS = lambda rid: {'authorization': 'Bearer fake-test-' + rid}


def rehello(**kw):
    return {**hello(), **kw}


def spy_resets(realtime, monkeypatch):
    calls = []
    original = realtime.reset_agent_field_approval
    async def spy(*args, **kw):
        if not kw.get('keep'):   # keep=True 는 토큰 재검사만 (승인을 비우지 않음)
            calls.append(args[0])
        return await original(*args, **kw)
    monkeypatch.setattr(realtime, 'reset_agent_field_approval', spy)
    return calls


def driving(trial, seeded, ws, exit_stack):
    rid = str(seeded['robots']['mine'])
    old = exit_stack.enter_context(trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)))
    old.send_json(hello())
    receive(old, 'stop')
    receive(old, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
    lease = take(ws, old, rid)
    return rid, lease


def first_frames(agent, count=3):
    """다시 붙은 에이전트가 받는 앞 프레임 (ping 제외)."""
    frames = []
    while len(frames) < count:
        body = receive(agent)
        if body.get('t') != 'ping':
            frames.append(body)
    return frames


def test_same_person_keeps_lease_and_field_approval(trial, seeded, monkeypatch):
    realtime = trial.app.state.realtime
    resets = spy_resets(realtime, monkeypatch)
    with ExitStack() as old_connection, screen(trial, app_token(trial)) as ws:
        rid, lease = driving(trial, seeded, ws, old_connection)
        resets.clear()
        old_connection.close()
        with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
            new.send_json(rehello(latched=False, lease_id=lease))
            assert receive(new, 'lease')['lease_id'] == lease
            record = realtime.arbiter.robot(rid)
            assert record.holder is not None and record.holder.lease_id == lease
            assert resets == []                             # 승인 비우기 없음
            assert realtime.field_approvals.get(rid) is not None
            # 그 사람의 다음 입력부터 이어 간다
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=50, axes=[0, 0, 0]))['ok']
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=51, axes=[1.5, 0, 0]))['ok']
            assert receive(new, 'cmd', predicate=lambda m: m['seq'] == 51)['axes'] == [1.5, 0, 0]


def test_reconnect_sends_zero_stop_without_latch_before_lease(trial, seeded):
    realtime = trial.app.state.realtime
    with ExitStack() as old_connection, screen(trial, app_token(trial)) as ws:
        rid, lease = driving(trial, seeded, ws, old_connection)
        old_connection.close()
        with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
            new.send_json(rehello(latched=False, lease_id=lease))
            frames = first_frames(new, 2)
            # 속도 0: 연결 쪽 원인 STOP (사람 STOP 아님 · 잠금 원인 아님) 이 lease 보다 먼저
            assert frames[0]['t'] == 'stop' and frames[0]['cause'] == 'agent_connected'
            assert frames[0]['by_user_id'] is None
            assert frames[1]['t'] == 'lease' and frames[1]['lease_id'] == lease
            assert not any(f['t'] == 'cmd' for f in frames)


@pytest.mark.parametrize('change', ['other_user', 'other_lease'])
def test_other_person_must_approve_again(trial, seeded, monkeypatch, change):
    realtime = trial.app.state.realtime
    resets = spy_resets(realtime, monkeypatch)
    with ExitStack() as old_connection, screen(trial, app_token(trial)) as ws:
        rid, lease = driving(trial, seeded, ws, old_connection)
        old_connection.close()
        def other_holder():   # 끊긴 동안 쥔 사람이 바뀜 (다른 사용자)
            h = realtime.arbiter.robot(rid).holder
            if change == 'other_user':
                h.actor = replace(h.actor, user='00000000-0000-0000-0000-00000000beef', connection='other-conn')
            else:   # 같은 화면이라도 새로 받은 조종권 (다른 lease) 은 끊기기 직전의 그것이 아니다
                h.lease_id = 'fake-other-lease'
        trial.portal.call(lambda: _sync(other_holder))
        resets.clear()
        with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
            new.send_json(rehello(latched=False, lease_id=lease))
            assert receive(new, 'lease')['lease_id'] is None
            assert resets == [rid]
            assert realtime.arbiter.robot(rid).holder is None


@pytest.mark.parametrize('end', ['release', 'screen_closed'])
def test_lease_null_or_session_end_must_approve_again(trial, seeded, monkeypatch, end):
    realtime = trial.app.state.realtime
    resets = spy_resets(realtime, monkeypatch)
    with ExitStack() as old_connection, ExitStack() as screens:
        ws = screens.enter_context(screen(trial, app_token(trial)))
        rid, lease = driving(trial, seeded, ws, old_connection)
        old_connection.close()
        if end == 'release':
            result = reply(ws, send(ws, 'lease.release', rid))
            assert result['ok'], result
        else:
            screens.close()
        resets.clear()
        with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
            new.send_json(rehello(latched=False, lease_id=lease))
            assert receive(new, 'lease')['lease_id'] is None
            assert resets == [rid]
            assert realtime.arbiter.robot(rid).holder is None


def test_person_stop_latch_stays_after_reconnect(trial, seeded):
    realtime = trial.app.state.realtime
    with ExitStack() as old_connection, screen(trial, app_token(trial)) as ws:
        rid, lease = driving(trial, seeded, ws, old_connection)
        assert reply(ws, send(ws, 'stop', rid))['ok']
        old_connection.close()
        with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
            new.send_json(rehello(latched=True, lease_id=lease, stop_gen=5))
            frames = first_frames(new, 2)
            record = realtime.arbiter.robot(rid)
            assert record.latched                                # 잠금 그대로 (서버는 풀지 않음)
            assert not any(f['t'] == 'unlock' for f in frames)


def _sync(fn):
    async def run():
        fn()
    return run()



def test_same_person_after_15s_heartbeat_expiry_must_approve_again(trial, seeded, monkeypatch):
    # mai 12/01 19:58: 15 초 넘게 끊기면 lease 가 만료되고 같은 사람도 다시 승인 (거절된 입력으로 heartbeat 를 살리지 않음)
    realtime = trial.app.state.realtime
    resets = spy_resets(realtime, monkeypatch)
    with ExitStack() as old_connection, screen(trial, app_token(trial)) as ws:
        rid, lease = driving(trial, seeded, ws, old_connection)
        old_connection.close()
        before = realtime.arbiter.robot(rid).holder.heartbeat
        # 끊긴 동안의 입력은 ROBOT_OFFLINE 으로 막히고 heartbeat 를 새로 하지 않는다 (keep_holder_alive 없음)
        assert not reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=60, axes=[0, 0, 0]))['ok']
        assert realtime.arbiter.robot(rid).holder.heartbeat == before
        def expire():
            h = realtime.arbiter.robot(rid).holder
            assert h is not None and h.lease_id == lease
            h.heartbeat = realtime.clock() - 15.01   # 마지막 heartbeat 뒤 15 초
            realtime.apply(realtime.arbiter.tick())
        trial.portal.call(lambda: _sync(expire))
        resets.clear()
        with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
            new.send_json(rehello(latched=False, lease_id=lease))
            assert receive(new, 'lease')['lease_id'] is None
            assert resets == [rid]
            assert realtime.arbiter.robot(rid).holder is None
