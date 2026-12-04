"""현실 사건 모의 sim.event (fh_server/sim_events.py): MuJoCo 다리가 자식 줄 · 서버 연결 끊김으로 옮긴다."""
import asyncio
import json
from types import SimpleNamespace

from test_mujoco_bridge import lines, make, started
from foothold_agent.link.client import Client
from foothold_agent.mujoco_bridge.__main__ import charge_receiver, event_handler
from foothold_agent.mujoco_bridge.node import sim_event

EID = '0f6b1c52-7d3e-4a2b-9c84-3e5a1d7f9b20'


def frame(kind, **values):
    return dict(t='sim.event', event_id=EID, kind=kind, **{'soc_pct': None, 'temp_c': None, 'seconds': None, **values})


def test_sim_event_reads_the_value_of_its_kind_only():
    assert sim_event(json.dumps(frame('BATTERY_DRAIN', soc_pct=15))) == {'kind': 'BATTERY_DRAIN', 'value': 15.0}
    assert sim_event(frame('OVERHEAT', temp_c=63)) == {'kind': 'OVERHEAT', 'value': 63.0}
    assert sim_event(frame('LINK_DROP', seconds=12)) == {'kind': 'LINK_DROP', 'value': 12.0}
    assert sim_event(frame('FALL')) == {'kind': 'FALL', 'value': None}
    assert sim_event(frame('PATH_BLOCKED', seconds=45)) == {'kind': 'PATH_BLOCKED', 'value': 45.0}
    assert sim_event(frame('PATH_BLOCKED')) is None and sim_event(frame('MISSION_FAIL')) is None  # 몸에 오지 않는 변수
    for bad in (frame('LINK_DROP'), frame('OVERHEAT', temp_c=900), frame('EXPLODE'), {'t': 'sim.charge'}, 'x', b'\xff'):
        assert sim_event(bad) is None


def test_events_reach_the_child_and_link_drop_goes_to_the_client(tmp_path):
    async def run():
        bridge, log = make(tmp_path, 'normal')
        dropped = []
        client = SimpleNamespace(drop_link=dropped.append)
        try:
            await started(bridge, [])
            passed = []
            receive = charge_receiver(passed.append, bridge.charge, event_handler(bridge, client))
            receive(json.dumps(frame('BATTERY_DRAIN', soc_pct=15)))
            receive(frame('FALL'))
            receive(frame('LINK_DROP', seconds=9))
            receive({'t': 'ping'})
            await asyncio.sleep(.2)
        finally:
            bridge.close()
        sent = [m for m in lines(log)[1:] if m['t'] == 'event']
        assert sent == [{'t': 'event', 'kind': 'BATTERY_DRAIN', 'value': 15.0}, {'t': 'event', 'kind': 'FALL', 'value': None}]
        assert dropped == [9.0] and len(passed) == 4  # 세션은 그대로 받는다
    asyncio.run(run())


def test_drop_link_closes_the_reader_and_holds_the_reconnect():
    class Socket:
        async def recv(self):
            return '{"t":"ping"}'

    now = [100.0]
    session = SimpleNamespace(now=lambda: now[0], link_lost=False, reconnect_required=False,
                              receive=lambda f: None)
    client = Client.__new__(Client)
    client.session, client.storage_blocked = session, False
    client._emit = lambda effects: client.drop_link(12)  # 받은 프레임이 끊김 사건
    asyncio.run(asyncio.wait_for(client._reader(Socket()), 2))  # 돌아온다 = 이 연결을 닫는다
    assert client.drop_until == 112.0
