"""Codex 12/04 8 차: rtt.echo 의 나이는 그 echo 를 부른 서버 ping 을 만든 시각부터 잰다.
서버에 닿기 전 520 ms 늦은 답은 큐 대기가 39.5 ms 여도 묵은 echo 로 버린다 (큐 나이만으로는 모른다)."""
import asyncio
from types import SimpleNamespace

import pytest

from apps.server.fh_server.realtime import ECHO_KEEP_S, Realtime


def relay_at(clock):
    return SimpleNamespace(clock=lambda: clock[0])


def queued_echo(clock, pre_server_s, queue_s, probe=7):
    """서버가 ping 을 만든 뒤 pre_server_s 늦게 답이 닿고 (그 안의 probe 를 바로 echo), 큐에서 queue_s 기다린 뒤 STOP 이 온다."""
    relay = relay_at(clock)
    peer = SimpleNamespace(closing=False, actor=None, delivery_epochs={}, queue=asyncio.Queue(8),
                           urgent=asyncio.Queue(8), sending_at=None, ping_challenges={'tok': clock[0]})
    clock[0] += pre_server_s
    # 실제 받는 길 (realtime ping 갈래) 과 같은 순서: 짝 ping 시각을 읽고, echo 를 넣는다
    sent = peer.ping_challenges.get('tok')
    peer.ping_challenges.pop('tok')
    peer.echo_origin = {probe: sent}
    assert Realtime.put(relay, peer, {'t': 'rtt.echo', 'probe': probe})
    clock[0] += queue_s
    return relay, peer, peer.queue.get_nowait()


@pytest.mark.parametrize('pre_server_s, queue_s, kept', [
    (0.0, .0394, True),      # 8 차 표 1 행: 별도 주입 없음 · 40 ms 대기 → 보존
    (0.0, .0589, True),      # 60 ms 대기도 ping 부터 150 ms 안이면 보존
    (.52, .0395, False),     # 8 차 반려 조건: 진입 전 520 ms + 큐 39.5 ms → 버림 (9dcbb13e6 은 보존해 9.660 s)
    (.52, .059, False),
    (.222, 0.0, False),      # 7 차 조건 (222 ms 지연)
])
def test_echo_age_counts_from_the_server_ping(pre_server_s, queue_s, kept):
    clock = [100.0]
    relay, peer, item = queued_echo(clock, pre_server_s, queue_s)
    assert Realtime.fresh_echo(relay, peer, item) is kept


def test_echo_without_a_matching_ping_uses_its_queue_time():
    clock = [5.0]
    relay = relay_at(clock)
    peer = SimpleNamespace(closing=False, actor=None, delivery_epochs={}, queue=asyncio.Queue(8),
                           urgent=asyncio.Queue(8), sending_at=None)
    assert Realtime.put(relay, peer, {'t': 'rtt.echo', 'probe': 1})
    clock[0] += ECHO_KEEP_S / 2
    assert Realtime.fresh_echo(relay, peer, peer.queue.get_nowait())
