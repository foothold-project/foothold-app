"""판정 12/04 09:00 선택지 a: 총괄 회수의 성공 응답은 에이전트가 회수 STOP (stop_ref) 을 받았다는 stop_seen 뒤에 간다.
상한 (RECALL_ACK_S) 이 지나면 그대로 성공을 보내고, 옛 에이전트 · 시뮬 · 에이전트 없음은 바로 답한다."""
import asyncio
from types import SimpleNamespace as NS

from apps.server.fh_server import realtime
from apps.server.fh_server.realtime import Realtime


def harness(agent):
    sent = []
    rt = NS(agents={} if agent is None else {'r1': agent},
            arbiter=NS(robot=lambda rid: NS(stop_ref=7)),
            put=lambda peer, frame: sent.append((frame, asyncio.get_running_loop().time())))
    return rt, NS(run_tasks=set()), NS(id='m1'), sent


def test_reply_waits_for_stop_seen_then_answers():
    async def run():
        agent = NS(state={'latched': False, 'stop_seen': 6}, simulation=False)
        rt, peer, msg, sent = harness(agent)
        start = asyncio.get_running_loop().time()
        assert Realtime.reply_after_recall_ack(rt, peer, 'r1', msg) is True
        await asyncio.sleep(.05)
        assert sent == []                       # 확인 전에는 회수 성공을 보내지 않는다
        agent.state['stop_seen'] = 7
        await asyncio.gather(*peer.run_tasks)
        assert sent[0][0]['ok'] is True and sent[0][0]['id'] == 'm1'
        assert sent[0][1] - start < realtime.RECALL_ACK_S
    asyncio.run(run())


def test_reply_after_bound_without_ack():
    async def run():
        rt, peer, msg, sent = harness(NS(state={'latched': False, 'stop_seen': 6}, simulation=False))
        start = asyncio.get_running_loop().time()
        assert Realtime.reply_after_recall_ack(rt, peer, 'r1', msg) is True
        await asyncio.gather(*peer.run_tasks)
        assert sent[0][0]['ok'] is True
        assert sent[0][1] - start >= realtime.RECALL_ACK_S - .01
    asyncio.run(run())


def test_legacy_simulation_or_missing_agent_answer_inline():
    async def run():
        for agent in (None, NS(state={'latched': False}, simulation=False),
                      NS(state={'latched': False, 'stop_seen': 0}, simulation=True)):
            rt, peer, msg, sent = harness(agent)
            assert Realtime.reply_after_recall_ack(rt, peer, 'r1', msg) is False
            assert not peer.run_tasks and sent == []
    asyncio.run(run())
