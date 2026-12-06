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
