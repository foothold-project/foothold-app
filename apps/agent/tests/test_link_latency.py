"""The existing server socket echoes an opaque challenge without granting motion."""
from foothold_agent.link.session import Session
from test_go2_direct import Clock


def test_ping_echo_is_immediate_and_cannot_acknowledge_stop_or_unlock():
    session = Session(now=Clock())
    session.connect()
    generation = session.core.stop_gen
    effects = session.receive(dict(t='ping', ping_id='fake-roundtrip-token'))
    assert {'t': 'ping', 'ping_id': 'fake-roundtrip-token'} in effects.messages
    assert not session.core.latch and session.core.stop_gen == generation   # 12/06 08:10 연결은 잠그지 않음: ping 도 잠금 · 세대를 바꾸지 않음
    assert session.stop_ref == 0 and session.core.st is None
    assert all(command.velocity == (0, 0, 0) for command in effects.motion)


def test_legacy_invalid_or_disconnected_ping_does_not_echo():
    session = Session(now=Clock())
    assert not session.receive(dict(t='ping', ping_id='fake')).messages
    session.connect()
    for value in (None, 12, '', 'x'*65):
        assert not any(m['t'] == 'ping' for m in session.receive(dict(t='ping', ping_id=value)).messages)


def test_simulation_observer_echoes_ping_like_the_agent_session():
    """시뮬 · 데모 (Observer + Hub): 서버 ping 을 돌려주지 않아 latency_ms · rtt_ms 가 늘 null 이었다 (11/30 02:18 K-06 · K-02)."""
    from foothold_agent.link.metrics import FEATURE
    from foothold_agent.phone.observer import Observer
    from test_phone import Harness
    h = Harness(simulation=True)
    observer = Observer(h.hub)
    try:
        assert not any(m['t'] == 'ping' for m in observer.receive(dict(t='ping', ping_id='early')).messages)
        observer.connect()
        before = observer.last_ping
        h.clock.t += 1
        effects = observer.receive(dict(t='ping', ping_id='sim-roundtrip', features=[FEATURE]))
        assert [m for m in effects.messages if m['t'] == 'ping'] == [{'t': 'ping', 'ping_id': 'sim-roundtrip'}]
        assert observer.last_ping == h.clock() and observer.last_ping != before
        assert observer.server_metrics is True
        for value in (None, 12, '', 'x'*65):
            assert not any(m['t'] == 'ping' for m in observer.receive(dict(t='ping', ping_id=value)).messages)
        assert any(m['t'] == 'ping' for m in observer.receive(dict(t='ping', ping_id='x'*64)).messages)
    finally:
        observer._messages.close()
        h.hub.close()
        h.verifier.close()
