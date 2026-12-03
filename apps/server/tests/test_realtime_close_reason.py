"""서버가 스스로 1013 으로 닫는 길은 까닭 (close_reason) 과 로그 한 줄을 남긴다 (8830 12/04 04:53 조사).

그 밤 끊김 10 건은 close_reason 이 비어 어느 길인지 가를 수 없었다. event loop 지연도 잰다.
"""
import asyncio
import logging

from apps.server.fh_server.realtime import Peer
from .test_realtime import rt  # noqa: F401  (fixture)
from .test_realtime_review import Sink, run


def test_full_send_queue_closes_1013_with_reason(client, rt, caplog):
    async def check():
        peer = Peer(Sink(), queue=asyncio.Queue(1))
        assert rt.put(peer, {'t': 'state'}) is True
        assert rt.put(peer, {'t': 'state'}) is False
        await asyncio.sleep(.05)
        return peer
    peer = run(client, check)
    assert peer.socket.closed == [1013]
    assert peer.close_reason == 'send_queue_full'
    assert any('closed 1013 (send_queue_full)' in r.getMessage() for r in caplog.records)


class StuckSink(Sink):
    async def send_json(self, body):
        raise asyncio.TimeoutError()


def test_reply_send_timeout_closes_1013_with_reason(client, rt, caplog):
    async def check():
        peer = Peer(StuckSink())
        peer.urgent.put_nowait({'t': 'reply', 'id': 'x', 'ok': True})
        await asyncio.wait_for(rt.replies(peer), 2)
        return peer
    peer = run(client, check)
    assert peer.socket.closed == [1013]
    assert peer.close_reason in ('reply_send_timeout', 'reply_send_failed')
    assert any('closed 1013 (reply_send_' in r.getMessage() for r in caplog.records)


def test_loop_lag_watch_logs_a_blocked_loop(client, rt, caplog):
    caplog.set_level(logging.WARNING)
    async def check():
        task = asyncio.create_task(rt.loop_lag_watch(tick=.02, warn=.05, every=.1))
        await asyncio.sleep(.03)
        import time
        time.sleep(.2)  # block the loop the way a busy PC did
        await asyncio.sleep(.2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    run(client, check)
    lines = [r.getMessage() for r in caplog.records if 'Event loop lag' in r.getMessage()]
    assert lines and 'late ticks' in lines[0]
