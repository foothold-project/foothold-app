"""B2.3 현장 Wi-Fi 이름: Jetson 에서 읽기 (nmcli → iwgetid · 모르면 None) · hello 와 알린 서버의 상태 metrics.ssid 로."""
import subprocess
from types import SimpleNamespace

from apps.contracts.models import AgentHello, AgentState
from foothold_agent.link import wifi
from foothold_agent.link.metrics import FEATURE, SSID
from foothold_agent.link.session import Session
from foothold_agent.link.wifi import read_ssid   # conftest 가 모듈 이름을 「모름」 으로 바꾸기 전의 진짜 함수
from foothold_agent.mujoco_bridge.__main__ import identity

from test_agent_live_metrics import Clock, ping, states


def fake(outputs):
    """argv[0] → (returncode, stdout) 또는 예외. 없는 도구는 which 가 None."""
    calls = []

    def run(argv, **kw):
        calls.append(argv[0])
        got = outputs[argv[0]]
        if isinstance(got, BaseException):
            raise got
        assert kw['timeout'] == wifi.TIMEOUT_S and kw['check'] is False
        return SimpleNamespace(returncode=got[0], stdout=got[1])
    return run, (lambda name: '/usr/bin/' + name if name in outputs else None), calls


def test_nmcli_active_line_with_escapes_wins():
    run, which, calls = fake({'nmcli': (0, 'no:OTHER\nyes:FACTORY\\:5G \\\\ A\n'), 'iwgetid': (0, 'NOPE\n')})
    assert read_ssid(run, which) == 'FACTORY:5G \\ A'
    assert calls == ['nmcli']


def test_falls_back_to_iwgetid_then_none():
    run, which, calls = fake({'nmcli': (0, 'no:OTHER\n'), 'iwgetid': (0, '현장망\n')})
    assert read_ssid(run, which) == '현장망'
    run, which, _ = fake({'nmcli': subprocess.TimeoutExpired('nmcli', 2), 'iwgetid': (255, '')})
    assert read_ssid(run, which) is None   # 시간 넘김 · 붙은 망 없음 (iwgetid 255)
    run, which, calls = fake({})
    assert read_ssid(run, which) is None and calls == []   # 도구 없음 (유선 전용 기체)


def test_bad_names_are_unknown():
    assert [wifi.valid(x) for x in ('', 'x' * 33, '한' * 11, 'a\tb', None, 'Go2-현장')] == [None, None, None, None, None, 'Go2-현장']


def test_reader_never_raises_and_keeps_last_read():
    values = iter(['A', RuntimeError('boom')])

    def read():
        v = next(values)
        if isinstance(v, BaseException):
            raise v
        return v
    reader = wifi.SsidReader(read)
    assert reader() is None   # 읽기 전에는 모름 (막지 않음)
    assert reader.refresh() == 'A' and reader() == 'A'
    assert reader.refresh() is None and reader() is None   # 실패하면 모름 (옛 값을 지금 값처럼 두지 않음)


def test_hello_carries_ssid_and_state_only_to_advertised_server():
    clock = Clock()
    session = Session(clock, identity=identity(clock))
    now = ['FACTORY-5G']
    session.wifi = lambda: now[0]
    hello = session.connect().messages[0]
    assert hello['t'] == 'hello' and hello['ssid'] == 'FACTORY-5G'
    assert AgentHello.model_validate(hello).ssid == 'FACTORY-5G'
    session.receive(ping(features=[FEATURE]))   # metrics 만 아는 서버 (ssid 모름): 싣지 않는다
    clock.t += .2
    assert 'ssid' not in states(session._finish((), state=True))[0]['metrics']
    session.receive(ping(features=[FEATURE, SSID]))
    now[0] = 'FACTORY-2G'   # Wi-Fi 바꾸기 뒤
    clock.t += .2
    new = states(session._finish((), state=True))[0]
    assert new['metrics']['ssid'] == 'FACTORY-2G'
    assert AgentState.model_validate({**new, 'mode': new.get('mode') or 'FREE'}).metrics.ssid == 'FACTORY-2G'
    now[0] = None   # 망을 잃음: 모름 (지어내지 않음)
    clock.t += .2
    assert states(session._finish((), state=True))[0]['metrics']['ssid'] is None
    reconnect = session.connect()   # 새 연결은 다시 알릴 때까지 싣지 않음
    assert 'ssid' not in reconnect.messages[0]
    clock.t += .2
    assert all('ssid' not in (m.get('metrics') or {}) for m in states(session._finish((), state=True)))


def test_no_reader_or_failing_reader_sends_nothing():
    clock = Clock()
    session = Session(clock, identity=identity(clock))
    assert 'ssid' not in session.connect().messages[0]   # 시뮬 · 시험: 읽기 없음
    session.wifi = lambda: (_ for _ in ()).throw(OSError('nmcli gone'))
    hello = session.connect().messages[0]
    assert 'ssid' not in hello and hello['t'] == 'hello'
