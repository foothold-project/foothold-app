"""Mounted-computer identity and failure lifetime using fake inputs only."""
import asyncio
from dataclasses import replace
import threading
from types import SimpleNamespace as NS
from urllib.request import urlopen

import pytest

from foothold_agent.setup import __main__ as setup
from foothold_agent.setup.identity import confirm_zero_identity, mounted_binding, computer_identity, IdentityUnavailable
from foothold_agent.setup.storage import load, save, mac_serial
from foothold_agent.setup.runtime import Inputs
from foothold_agent.setup.view import Status, make_server
from foothold_agent.link.client import ReconnectForbidden
from test_setup_pairing import NIC_VALUE, credentials
from test_setup_zero_identity import MAC, until
from test_go2_feedback import low

COMPUTER = 'a'*64


@pytest.mark.parametrize('onboard,injected', [(True, False), (False, False), (True, True)])
def test_connect_uses_onboard_discovery_for_initial_and_runtime_checks(tmp_path, monkeypatch, onboard, injected):
    from foothold_agent.setup import discovery
    from test_setup_pairing import RepairSubscriptions
    nic = replace(NIC_VALUE, addresses=(('192.168.123.18', 24),))
    (tmp_path/'robot0/device').mkdir(parents=True)
    row = dict(ifname=nic.name, ifindex=nic.index, address=nic.mac, operstate='UP', link_type='ether',
               addr_info=[dict(family='inet', local='192.168.123.18', prefixlen=24)])
    queries = []
    def query(*args):
        queries.append(args)
        return [row] if args[0] == 'address' else []
    # Keep connect's real default candidates function; replace only its metadata inputs.
    monkeypatch.setitem(discovery.candidates.__kwdefaults__, 'query_fn', query)
    monkeypatch.setitem(discovery.candidates.__kwdefaults__, 'sysfs', tmp_path)
    config = tmp_path/'private/agent.json'
    save(credentials(), config)
    args = NS(config=config, server=None, nic=None, wheel_dir='fake', onboard=onboard)
    found, calls = [nic], []
    async def runtime(creds, selected, *args, check_nic, **kwargs):
        calls.append('runtime')
        assert selected == nic and check_nic() is True
        row['operstate'] = 'DOWN'
        found.clear()
        assert check_nic() is False
    async def scenario():
        kwargs = dict(discover=lambda:found) if injected else {}
        await setup.connect(args, Status(onboard=onboard), asyncio.Event(), **kwargs,
            subscriptions_factory=RepairSubscriptions, runtime=runtime,
            preflight=lambda _:dict(installation_ready=True, issues=[]),
            depth_factory=lambda **_:NS(start=lambda:None, close=lambda:None, bind=lambda _:None))
    if onboard:
        asyncio.run(scenario())
        assert calls == ['runtime']
        assert len(queries) == (0 if injected else 6)
    else:
        with pytest.raises(PermissionError, match='one dedicated wired robot NIC required'):
            asyncio.run(scenario())
        assert not calls and len(queries) == 2


def saved():
    binding = mounted_binding(NIC_VALUE, MAC, computer=lambda:COMPUTER)
    return replace(credentials(), robot_serial=mac_serial(MAC), robot_mac=MAC,
                   identity_source='mac', mounted_binding=binding)


@pytest.mark.parametrize('change', ['none', 'new', 'nic-name', 'nic-mac', 'computer', 'missing'])
def test_onboard_accepts_same_body_without_human_confirmation(change):
    async def scenario():
        inputs = Inputs(); inputs.lowstate(low(1, sn=(0, 0)))
        nic, creds, computer = NIC_VALUE, saved(), lambda:COMPUTER
        if change == 'new': creds = None
        if change == 'nic-name': nic = replace(nic, name='other0')
        if change == 'nic-mac': nic = replace(nic, mac='02:00:00:00:00:22')
        if change == 'computer': computer = lambda:'b'*64
        if change == 'missing': creds = replace(creds, mounted_binding=None)
        status = Status(onboard=True)
        def no_confirmation(*_): pytest.fail('onboard must never request human confirmation')
        status.request_identity = no_confirmation
        identity = await asyncio.wait_for(confirm_zero_identity(inputs, nic, status, asyncio.Event(), creds,
            query=lambda _:(MAC, []), onboard=True, computer=computer), 1)
        assert identity is inputs.mac_identity and identity.valid()
        assert identity.binding == mounted_binding(nic, MAC, computer=computer)
        assert not status.snapshot().get('identity_confirmation')
    asyncio.run(scenario())


@pytest.mark.parametrize('failure', ['different-body', 'serial-source', 'computer-unavailable', 'nic-unavailable'])
def test_onboard_refuses_without_human_confirmation_when_binding_is_unsafe(failure, caplog):
    async def scenario():
        inputs = Inputs(); inputs.lowstate(low(1, sn=(0, 0)))
        nic, mac, creds, computer = NIC_VALUE, MAC, saved(), lambda:COMPUTER
        if failure == 'different-body': mac = '02:00:00:00:00:33'
        if failure == 'serial-source': creds = credentials()
        if failure == 'computer-unavailable':
            def computer(): raise OSError('synthetic missing identity')
        if failure == 'nic-unavailable': nic = replace(nic, mac='00:00:00:00:00:00')
        status = Status(onboard=True)
        def no_confirmation(*_): pytest.fail('onboard must never request human confirmation')
        status.request_identity = no_confirmation
        with pytest.raises(IdentityUnavailable) as error:
            await confirm_zero_identity(inputs, nic, status, asyncio.Event(), creds,
                query=lambda _:(mac, []), onboard=True, computer=computer)
        if failure in ('different-body', 'serial-source'):
            assert str(error.value) == '저장된 로봇과 다른 로봇입니다. 이 로봇으로 바꾸려면 등록을 다시 하세요'
        assert inputs.mac_identity is None and not status.snapshot().get('identity_confirmation')
        assert MAC not in str(error.value) and mac not in str(error.value)
    asyncio.run(scenario())
    assert MAC not in caplog.text and '192.168.' not in caplog.text


def test_laptop_requires_confirmation_on_every_launch_even_with_matching_binding():
    async def scenario():
        for _ in range(2):
            inputs = Inputs(); inputs.lowstate(low(1, sn=(0, 0)))
            status, stop = Status(), asyncio.Event()
            def pulse():
                inputs.lowstate(low(1, sn=(0, 0)))
                handles.append(asyncio.get_running_loop().call_later(.01, pulse))
            handles = []; pulse()
            task = asyncio.create_task(confirm_zero_identity(inputs, NIC_VALUE, status, stop, saved(),
                query=lambda _:(MAC, []), onboard=False, computer=lambda:COMPUTER))
            try:
                await until(lambda:status.snapshot().get('identity_confirmation'))
                assert inputs.mac_identity is None and not task.done()
                shown = status.snapshot()['identity_confirmation']
                status.confirm_identity(shown['request'], True)
                identity = await asyncio.wait_for(task, 1)
                assert identity is inputs.mac_identity and identity.binding is None
            finally:
                stop.set()
                for handle in handles: handle.cancel()
                if not task.done(): task.cancel()
                await asyncio.gather(task, return_exceptions=True)
    asyncio.run(scenario())


def test_binding_is_private_backward_compatible_and_never_projected(tmp_path):
    path = tmp_path/'private/agent.json'
    value = saved(); save(value, path)
    assert load(path) == value and path.stat().st_mode & 0o777 == 0o600
    save(credentials(), path)
    assert load(path).mounted_binding is None
    assert 'mounted_binding' not in path.read_text()
    with pytest.raises(ValueError): replace(value, mounted_binding={**value.mounted_binding, 'computer':'raw-machine-id'})
    status = Status(onboard=True)
    assert COMPUTER not in str(status.snapshot())
    source = tmp_path/'machine-id'; source.write_text('1'*32+'\n')
    assert len(computer_identity(source)) == 64
    source.write_text('0'*32)
    with pytest.raises(PermissionError): computer_identity(source)


@pytest.mark.parametrize('error,code', [(RuntimeError('private-fake-token'), 'connection_failed'),
    (IdentityUnavailable('synthetic identity error'), 'identity_unavailable'),
    (ReconnectForbidden(4403), 'reconnect_forbidden')])
def test_headless_failure_returns_after_cleanup_without_waiting(monkeypatch, capsys, error, code):
    closed = []
    async def fail(*_):
        try: raise error
        finally: closed.append('stop-lock-sockets')
    monkeypatch.setattr(setup, 'connect', fail)
    monkeypatch.setattr(setup, 'install_stop_handlers', lambda _:lambda:closed.append('restore'))
    async def scenario():
        assert await asyncio.wait_for(setup.serve(NS(no_browser=True, headless=True, onboard=True), Status(onboard=True)), .5) is False
    asyncio.run(scenario())
    assert closed == ['stop-lock-sockets', 'restore']
    output = capsys.readouterr().err
    assert code in output and 'private-fake-token' not in output and 'Ctrl+C' not in output and '노트북' not in output


@pytest.mark.parametrize('no_browser', [False, True])
def test_gui_failure_keeps_status_alive_until_stop(monkeypatch, no_browser):
    async def fail(*_): raise RuntimeError('fake')
    monkeypatch.setattr(setup, 'connect', fail)
    monkeypatch.setattr(setup, 'install_stop_handlers', lambda _:lambda:None)
    async def scenario():
        stop = asyncio.Event()
        task = asyncio.create_task(setup.serve(NS(no_browser=no_browser), Status(), stop=stop))
        await asyncio.sleep(.03)
        assert not task.done()
        stop.set(); assert await task is False
    asyncio.run(scenario())


def test_headless_main_exit_code_closes_status_listener(monkeypatch):
    closed = []
    async def fail(*_): raise RuntimeError('fake')
    monkeypatch.setattr(setup, 'connect', fail)
    monkeypatch.setattr(setup, 'install_stop_handlers', lambda _:lambda:None)
    monkeypatch.setattr(setup, 'make_server', lambda *_:NS(server_port=9570, serve_forever=lambda:None,
        shutdown=lambda:closed.append('shutdown'), server_close=lambda:closed.append('close')))
    assert setup.main(['--headless', '--onboard', '--config', '/fake/private/agent.json']) == 2
    assert closed == ['shutdown', 'close']


def test_onboard_page_has_robot_computer_wording_and_hidden_controls():
    status = Status(onboard=True); server = make_server(status, 0)
    worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
    try:
        page = urlopen(f'http://127.0.0.1:{server.server_port}', timeout=2).read().decode()
        assert '로봇 컴퓨터 화면의 코드' in page and '노트북' not in page
        assert '<p hidden><label><input id="autostart"' in page
        assert '<details hidden><summary>직접 설정하는 법' in page
    finally:
        server.shutdown(); server.server_close(); worker.join()


@pytest.mark.parametrize('previous', ['new', 'matching', 'missing', 'computer', 'different', 'serial-source'])
def test_onboard_connect_binds_same_body_and_never_repairs_a_different_body(tmp_path, monkeypatch, capsys, previous):
    from foothold_agent.setup import identity as identity_module
    nic = replace(NIC_VALUE, addresses=(('192.168.123.18', 24),))
    monkeypatch.setattr('foothold_agent.go2_direct.identity.neighbors', lambda _: [
        dict(dst='192.168.123.161', dev=NIC_VALUE.name, lladdr=MAC, state=['STALE'])])
    monkeypatch.setattr(identity_module, 'computer_identity', lambda:COMPUTER)
    calls = []
    class Subscriptions:
        def __init__(self, inputs, nic): self.inputs = inputs
        def start(self):
            def pulse():
                self.inputs.lowstate(low(1, sn=(0, 0)))
                self.handle = asyncio.get_running_loop().call_later(.01, pulse)
            pulse()
        def close(self): self.handle.cancel(); calls.append('subscriptions-closed')
    class Pairing:
        code = '123456'
        import time
        expires_at = time.time()+590
        def __init__(self, server): calls.append('pairing')
        def start(self, serial):
            assert serial == mac_serial(MAC)
            calls.append('pairing-started')
        def poll(self, serial):
            assert serial == mac_serial(MAC)
            calls.append('pairing-polled')
            return replace(credentials(), robot_serial=serial)
        def clear(self): calls.append('pairing-cleared')
    registered = []
    async def runtime(creds, nic, inputs, *args, **kwargs):
        registered.append(kwargs.get('registered'))
        assert creds.robot_mac == MAC and creds.robot_serial == mac_serial(MAC)
        assert creds.mounted_binding == saved().mounted_binding
        assert load(config) == creds  # binding is persisted before server/runtime
        assert inputs.identity() == mac_serial(MAC)
        calls.append('runtime')
    config = tmp_path/'private/agent.json'
    if previous != 'new':
        creds = saved()
        if previous == 'missing': creds = replace(creds, mounted_binding=None)
        if previous == 'computer': creds = replace(creds, mounted_binding={**creds.mounted_binding, 'computer':'b'*64})
        if previous == 'different':
            other = '02:00:00:00:00:33'
            creds = replace(creds, robot_mac=other, robot_serial=mac_serial(other), mounted_binding=None)
        if previous == 'serial-source': creds = credentials()
        save(creds, config)
    original = config.read_bytes() if config.exists() else None
    args = NS(config=config, server='http://127.0.0.1', nic=None,
              wheel_dir='fake', repair=previous in ('different', 'serial-source'), onboard=True, no_browser=True, headless=True)
    async def scenario():
        async def connect(status, run=runtime):
            return await setup.connect(args, status, asyncio.Event(), discover=lambda:[nic],
                subscriptions_factory=Subscriptions, preflight=lambda _:dict(installation_ready=True, issues=[]),
                pairing_factory=Pairing, runtime=run, announce_code=lambda env, code: calls.append(('announce', code)),
                depth_factory=lambda **_:NS(start=lambda:None, close=lambda:calls.append('depth-closed'), bind=lambda _:None))
        def status_without_confirmation():
            status = Status(onboard=True)
            def no_confirmation(*_): pytest.fail('onboard must never request human confirmation')
            status.request_identity = no_confirmation
            return status
        status = status_without_confirmation()
        if previous in ('different', 'serial-source'):
            # Even --repair cannot silently attach a different body or token.
            real_connect = setup.connect
            async def delegated(*_):
                monkeypatch.setattr(setup, 'connect', real_connect)
                return await connect(status)
            monkeypatch.setattr(setup, 'connect', delegated)
            monkeypatch.setattr(setup, 'install_stop_handlers', lambda _:lambda:None)
            assert await asyncio.wait_for(setup.serve(args, status), 2) is False
            assert status.snapshot()['mode'] == '저장된 로봇과 다른 로봇입니다. 이 로봇으로 바꾸려면 등록을 다시 하세요'
            assert calls == ['depth-closed', 'subscriptions-closed']
            assert config.read_bytes() == original
            assert not status.snapshot().get('identity_confirmation')
            return
        await asyncio.wait_for(connect(status), 2)
        assert load(args.config).mounted_binding == saved().mounted_binding
        pairings = int(previous == 'new')
        assert calls.count('pairing') == calls.count('pairing-started') == calls.count('pairing-polled') == pairings
        # New process inputs and status, same saved evidence: no operator click.
        status = status_without_confirmation()
        await asyncio.wait_for(connect(status), 2)
        assert not status.snapshot().get('identity_confirmation')
        assert calls.count('pairing') == pairings and calls.count('runtime') == 2
        # 12/01: 등록 알림은 막 페어링을 마친 실행에서만 · 코드 읽기는 코드를 받은 실행에서 한 번
        assert registered == [previous == 'new', False]
        assert calls.count(('announce', '123456')) == pairings
        # The existing connect finally closes read-only and media resources even
        # when activation/runtime fails; serve then returns in headless mode.
        async def fail(*args, **kwargs): raise RuntimeError('fake activation failure')
        real_connect = setup.connect
        async def delegated(*_):
            monkeypatch.setattr(setup, 'connect', real_connect)
            return await connect(status_without_confirmation(), fail)
        monkeypatch.setattr(setup, 'connect', delegated)
        monkeypatch.setattr(setup, 'install_stop_handlers', lambda _:lambda:None)
        assert await asyncio.wait_for(setup.serve(args, Status(onboard=True)), 2) is False
        assert calls.count('subscriptions-closed') == calls.count('depth-closed') == 3
    asyncio.run(scenario())
    assert MAC not in capsys.readouterr().err
