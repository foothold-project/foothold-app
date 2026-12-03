"""Codex 12/04 7 차: 안전 전환 때 다시 넣는 rtt.echo 는 갓 든 것만 (묵은 echo 는 큰 왕복 표본으로 남는다)."""
from types import SimpleNamespace

from apps.server.fh_server.realtime import ECHO_KEEP_S, Realtime


def peer(**stamps):
    return SimpleNamespace(echo_at={int(k[1:]): v for k, v in stamps.items()}, sending_at=None)


def test_fresh_echo_keeps_only_recent_and_counts_inflight_stall():
    clock = [10.0]
    relay = SimpleNamespace(clock=lambda: clock[0])
    p = peer(p1=10.0 - ECHO_KEEP_S / 2, p2=10.0 - ECHO_KEEP_S * 2)
    assert Realtime.fresh_echo(relay, p, {'t': 'rtt.echo', 'probe': 1})
    assert not Realtime.fresh_echo(relay, p, {'t': 'rtt.echo', 'probe': 2})
    assert not Realtime.fresh_echo(relay, p, {'t': 'rtt.echo', 'probe': 3})   # 시각을 모르는 echo
    p.sending_at = 10.0 - ECHO_KEEP_S   # 지금 송신 중인 프레임이 막혀 있으면 갓 든 echo 도 늦게 닿는다
    assert not Realtime.fresh_echo(relay, p, {'t': 'rtt.echo', 'probe': 1})
