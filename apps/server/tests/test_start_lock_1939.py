"""Go2 X 12/06 19:31 · 19:37 · 19:44 실기: PC load 100 넘음에서 쥔 화면 권한이 0.5 초를 넘겨 「조종 시작」 풀기가 POLICY_STALE 로
버려졌다 (에이전트 session_unlock_received 없음). 풀기 · 단추는 2 초 (BUTTON_STATE_MAX_S), 손 조종 cmd 는 0.5 초 그대로."""
import asyncio
import time
from threading import Event

from .test_realtime import agent, app_token, receive_open, reply, screen, send, take
from .test_realtime_review import run
from .test_server_drive import trial  # noqa: F401 (fixture)


def test_unlock_passes_a_screen_policy_0_6_s_old_but_cmd_does_not(trial, seeded, monkeypatch):
    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    delay = Event()
    original_load = relay.load_policy_batch

    def slow_load(lane):
        if delay.is_set():
            time.sleep(1.0)
        return original_load(lane)

    monkeypatch.setattr(relay, 'load_policy_batch', slow_load)
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial, 'admin')) as ws:
            lease = take(ws, ag, rid)   # 받은 상태는 정지 잠김 (latched=True, stop_gen 3)

            async def wait_for_stale():
                delay.set()
                screen_peer, = relay.screens.values()
                async with asyncio.timeout(2):
                    while relay.clock() - screen_peer.policy.checked < .6:
                        await asyncio.sleep(.008)
                return relay.clock() - screen_peer.policy.checked

            age = run(trial, wait_for_stale)
            assert .6 <= age < 2., age
            stale = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1.5, 0, 0]))
            assert not stale['ok'] and stale['error']['code'] == 'POLICY_STALE', stale
            unlocked = reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))
            assert unlocked['ok'], unlocked   # 예전: POLICY_STALE 「조종 권한을 확인할 수 없어 요청을 거절했습니다」
            frame = receive_open(ag, 'unlock')
            assert frame['lease_id'] == lease and frame['stop_gen'] == 3
            delay.clear()


def test_gait_reaches_agent_with_agent_auth_0_8_s_old_and_a_late_drop_is_recorded(trial, seeded, monkeypatch):
    """실기 12/06 20:23 (8830 final9): 엎드린 채 Sports · START 가 서버 GO2_GAIT 만 남고 에이전트에 안 감. 보내기 고리가
    에이전트 인증 (auth_checked, 부하에서 DB 배치가 늦음) 0.5 초 넘음이면 단추를 기록 없이 버렸다. 단추는 2 초, 버리면 기록."""
    from apps.server.fh_server.leases import Effect
    rid = str(seeded['robots']['mine'])
    rt = trial.app.state.realtime
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial, 'admin')) as ws:
            lease = take(ws, ag, rid)
            queued = []
            original = rt.queue_audit
            monkeypatch.setattr(rt, 'queue_audit', lambda effect: (queued.append(effect), original(effect))[1])

            async def push(age):
                peer = rt.agents[rid]
                while not peer.queue.empty():
                    peer.queue.get_nowait()
                peer.auth_checked = rt.clock() - age
                rt.apply([Effect('agent', rid, {'t': 'gait', 'request_id': f'g{age}', 'lease_id': lease, 'gait': 'sport'})])
                return [peer.queue.get_nowait() for _ in range(peer.queue.qsize())]

            sent = run(trial, lambda: push(.8))
            assert any(item.get('t') == 'gait' and item['gait'] == 'sport' for item in sent), sent   # 예전: 버림 (0.5 초)
            dropped = run(trial, lambda: push(2.5))
            assert not any(item.get('t') == 'gait' for item in dropped)
            drops = [e.body['data'] for e in queued if e.body.get('op') == 'CMD_DROPPED']
            assert drops and drops[-1]['kind'] == 'gait' and drops[-1]['reason'] in ('BLOCKED', 'AUTH_STALE')   # 예전: 기록 없음


def test_button_dropped_at_final_send_is_recorded(trial, seeded, monkeypatch):
    """final9c · Codex START2 막음 3: 큐에 넣은 뒤 최종 송신 (send_body) 에서 손 리모컨 잡힘 등으로 버린 단추도
    CMD_DROPPED (kind) 기록을 남긴다 (예전: gait 0 건 · 기록 0 건)."""
    rid = str(seeded['robots']['mine'])
    rt = trial.app.state.realtime
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial, 'admin')) as ws:
            lease = take(ws, ag, rid)
            queued = []
            original = rt.queue_audit
            monkeypatch.setattr(rt, 'queue_audit', lambda effect: (queued.append(effect), original(effect))[1])
            peer = rt.agents[rid]
            held = dict(peer.state)
            monkeypatch.setattr(peer, 'state', {**held, 'remote_held': True})
            body = {'t': 'gait', 'request_id': 'g-final', 'lease_id': lease, 'gait': 'sport'}
            assert run(trial, lambda: rt.send_body(peer, body)) is False
            drops = [e.body['data'] for e in queued if e.body.get('op') == 'CMD_DROPPED']
            assert drops and drops[-1]['kind'] == 'gait' and drops[-1]['request_id'] == 'g-final', drops
