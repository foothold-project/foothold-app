"""같은 조종권 재연결 (mai 12/01 01:36 · app-design 01:35): 로봇 연결이 끊긴 시간과 관계없이 사람 조종권은 둔다.

로봇 (에이전트) 연결이 끊기거나 조용해져 닫혀도 조종권을 뺏지 않는다 (링크 잠금 없음). 그동안 화면의 조종 입력은
ROBOT_OFFLINE 으로 거절되지만 조종권 heartbeat 는 살아 있다 (CONTROL_GAP_S 는 화면 끊김에만). 다시 붙으면 서버는
0 · 서기 stop (agent_connected) 뒤 같은 lease 를 다시 알리고, 화면의 cmd 가 「조종 시작」 없이 같은 lease 로 닿는다.
화면에는 잠금 (latched=true) 이 한 번도 가지 않는다. 다른 화면이 그 사이 가져가면 지금처럼 새 lease 다.
"""
import asyncio

import pytest

from .test_realtime import app_token, hello, receive, receive_open, reply, rt, screen, send, take  # noqa: F401
from .test_realtime_review import run


class AgentLink:
    """에이전트 소켓을 손으로 열고 닫는다 (같은 로봇 · 같은 토큰)."""
    def __init__(self, client, seeded):
        self.client, self.rid = client, seeded['robots']['mine']

    def open(self):
        self.cm = self.client.websocket_connect('wss://testserver/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(self.rid)})
        self.ws = self.cm.__enter__()
        self.ws.send_json({**hello(), 'latched': False})
        self.opened = True
        return self.ws

    def close(self):
        if getattr(self, 'opened', False):
            self.opened = False
            self.cm.__exit__(None, None, None)


def screen_frames(ws, rid, seconds, rt, client):
    """seconds 동안 화면에 온 프레임을 모은다 (시험 시계는 실제 시간)."""
    async def wait():
        await asyncio.sleep(seconds)
    run(client, wait)
    seen = []
    while True:
        try:
            seen.append(receive(ws, None, timeout=.05))
        except BaseException:
            return seen


def latched_true(frames):
    return [f for f in frames if f.get('latched') is True or (f.get('state') or {}).get('latched') is True]


@pytest.fixture
def link(client, seeded):
    value = AgentLink(client, seeded)
    yield value
    value.close()


@pytest.mark.parametrize('gap', [.3, 6.])
def test_agent_drop_keeps_holder_and_same_lease_comes_back(client, seeded, rt, gap, link):
    rid = str(seeded['robots']['mine'])
    ag = link.open()
    receive(ag, 'lease'); receive(ag, 'stop')
    with screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        link.close()   # 로봇 연결 끊김
        async def offline():
            for _ in range(200):
                await asyncio.sleep(.01)
                if rid not in rt.agents:
                    return
        run(client, offline)
        assert rt.arbiter.robot(rid).holder is not None and rt.arbiter.robot(rid).holder.lease_id == lease
        # 끊긴 동안 화면은 계속 조종 입력을 보낸다: 거절되지만 조종권은 남는다 (CONTROL_GAP_S 5 초를 넘겨도)
        seq, waited = 0, 0.
        while waited < gap:
            result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=seq, axes=[0, 0, 0]))
            assert not result['ok'] and result['error']['code'] == 'ROBOT_OFFLINE', result
            seq += 1
            async def pause():
                await asyncio.sleep(.2)
            run(client, pause)
            waited += .2
        assert rt.arbiter.robot(rid).holder is not None and rt.arbiter.robot(rid).holder.lease_id == lease
        ag = link.open()   # 다시 붙음
        stop = receive_open(ag, 'stop')
        assert stop['cause'] == 'agent_connected'
        again = receive_open(ag, 'lease')
        assert again['lease_id'] == lease and again['holder_type'] == 'USER'   # 같은 lease
        ag.send_json({'t': 'state', 'pose': {'floor_id': None, 'x': None, 'y': None, 'yaw': None, 'confidence': None},
                      'speed': None, 'battery': {'soc': None}, 'latched': False, 'stop_gen': 3,
                      'stop_ref': 0, 'applied': [0, 0, 0], 'mode': 'USER'})
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=seq, axes=[0, 0, 0]))['ok']
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=seq+1, axes=[1, 0, 0]))['ok']
        cmd = receive_open(ag, 'cmd', predicate=lambda x: x.get('seq') == seq+1)
        assert cmd['lease_id'] == lease
        frames = screen_frames(ws, rid, .2, rt, client)
        assert latched_true(frames) == []   # 화면에 잠금이 한 번도 가지 않음
        link.close()


def test_agent_drop_without_screen_input_releases_after_gap(client, seeded, rt, link):
    # 화면도 조용하면 이 바닥의 heartbeat 만료 (arbiter.tick, 15 초) 뒤 지금처럼 조종권이 풀린다 (잠금 아님 · 넘김처럼).
    # 15 초를 실제로 기다리지 않고 마지막 heartbeat 를 15 초 앞으로 옮긴다 (기준값 그대로).
    rid = str(seeded['robots']['mine'])
    ag = link.open()
    receive(ag, 'lease'); receive(ag, 'stop')
    with screen(client, app_token(client)) as ws:
        take(ws, ag, rid)
        link.close()
        async def offline():
            for _ in range(200):
                await asyncio.sleep(.01)
                if rid not in rt.agents:
                    return
        run(client, offline)
        holder = rt.arbiter.robot(rid).holder
        assert holder is not None   # 끊긴 직후에는 둔다
        holder.heartbeat = rt.clock() - 15
        async def gap():
            for _ in range(300):
                await asyncio.sleep(.01)
                if rt.arbiter.robot(rid).holder is None:
                    return
        run(client, gap)
        assert rt.arbiter.robot(rid).holder is None
