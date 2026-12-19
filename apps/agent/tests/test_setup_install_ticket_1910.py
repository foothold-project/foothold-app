"""팀장 12/04 19:10 「설치 = 등록」: 설치 스크립트가 남긴 1 회용 등록 표가 있으면 QR 기다림 없이 바로 claim 하고
「로봇이 풋홀드에 등록되었습니다」. 표가 없거나 거절되면 지금처럼 QR 을 기다린다. 가짜 카메라 · 가짜 서버만."""
import asyncio
import io
from urllib.error import HTTPError

from foothold_agent.setup.pairing import Pairing, take_install_ticket
from foothold_agent.setup.storage import load
from foothold_agent.setup.view import Status
from test_setup_pairing import PID, SERIAL, TOKEN, setup_dependencies, setup_qr_post
from test_setup_wait_qr import Voice, camera, jpeg, wait_args

TICKET = 'T' * 32
SERVER = 'https://app.example.invalid'


def ticket_args(path):
    args = wait_args(path)
    args.server = SERVER
    return args


def ticket_post(calls, refuse=False):
    base = setup_qr_post(calls)

    def post(endpoint, body, token=None):
        if endpoint.endswith('/install/claim'):
            calls.append((endpoint, body))
            if refuse:
                raise HTTPError(SERVER + endpoint, 404, 'gone', {}, io.BytesIO(b''))
            return dict(pairing_id=PID, poll_secret='p' * 43, expires_at=__import__('time').time() + 300)
        return base(endpoint, body, token)
    return post


def test_take_install_ticket_reads_once_and_checks_shape(tmp_path):
    path = tmp_path / 'enroll-ticket'
    assert take_install_ticket(path) is None
    path.write_text(TICKET + '\n')
    assert take_install_ticket(path) == TICKET and not path.exists()
    path.write_text('short')
    assert take_install_ticket(path) is None and not path.exists()


def test_ticket_registers_without_qr_and_says_registered(tmp_path):
    subscriptions, reads = camera(lambda n: None)
    voice = Voice()

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        path.parent.mkdir(mode=0o700, parents=True)
        (path.parent / 'enroll-ticket').write_text(TICKET)
        calls, used = [], []

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                            runtime=runtime, announce_setup=voice)
        assert used == [TOKEN] and load(path).agent_token == TOKEN
        assert [c[0] for c in calls] == ['/api/v1/pairing/install/claim', f'/api/v1/pairing/{PID}/poll']
        assert calls[0][1] == {'ticket': TICKET, 'robot_serial': SERIAL}
        assert not (path.parent / 'enroll-ticket').exists()  # 한 번 쓰면 지움
    from foothold_agent.setup import __main__ as setup
    asyncio.run(scenario())
    assert reads == [] and voice.cues == ['registered']  # 카메라 안 봄 · QR 말 없음


def test_refused_ticket_falls_back_to_qr(tmp_path, monkeypatch):
    from foothold_agent.setup import __main__ as setup
    from test_setup_wifi_qr import CODE, Fake, qr, qr_png

    monkeypatch.setattr(setup, 'QR_PROMPT_S', .3)
    good = jpeg(qr_png(tmp_path / 'setup.png', qr()))
    subscriptions, reads = camera(lambda n: good)
    voice = Voice()

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        path.parent.mkdir(mode=0o700, parents=True)
        (path.parent / 'enroll-ticket').write_text(TICKET)
        calls, used, fake = [], [], Fake()

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls, refuse=True)),
                            runtime=runtime, announce_setup=voice, wifi_runner=fake.run,
                            online_for=lambda server: fake.online)
        assert used == [TOKEN]
        assert [c[0] for c in calls][0] == '/api/v1/pairing/install/claim'
        assert [c[0] for c in calls][-2:] == ['/api/v1/pairing/offer/claim', f'/api/v1/pairing/{PID}/poll']
        assert calls[-2][1] == dict(code=CODE, robot_serial=SERIAL)
    asyncio.run(scenario())
    assert reads and voice.cues[-1] == 'registered'


def test_ticket_from_install_script_place_when_config_is_elsewhere(tmp_path, monkeypatch):
    """묶음 launch.py 는 --config ~/foothold-robot/private/agent.json, 설치 스크립트는 ~/.config/foothold/enroll-ticket."""
    from foothold_agent.setup import __main__ as setup
    home = tmp_path / 'home'
    monkeypatch.setattr(setup.Path, 'home', classmethod(lambda cls: home))
    (home / '.config' / 'foothold').mkdir(mode=0o700, parents=True)
    (home / '.config' / 'foothold' / 'enroll-ticket').write_text(TICKET)
    subscriptions, reads = camera(lambda n: None)

    async def scenario():
        path = tmp_path / 'robot' / 'private' / 'agent.json'
        path.parent.mkdir(mode=0o700, parents=True)
        calls = []

        async def runtime(value, *args, **kwargs):
            pass
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                            runtime=runtime, announce_setup=Voice())
        assert calls[0] == ('/api/v1/pairing/install/claim', {'ticket': TICKET, 'robot_serial': SERIAL})
        assert load(path).agent_token == TOKEN
    asyncio.run(scenario())
    assert reads == [] and not (home / '.config' / 'foothold' / 'enroll-ticket').exists()


def test_ticket_written_while_waiting_for_qr_is_claimed(tmp_path, monkeypatch):
    """현민 실기 19:35: 에이전트가 먼저 떠서 QR 을 기다리는 중에 설치 스크립트가 표를 쓴다 → 몇 초 안에 읽어 claim."""
    from foothold_agent.setup import __main__ as setup
    monkeypatch.setattr(setup, 'QR_PROMPT_S', .2)
    monkeypatch.setattr(setup, 'TICKET_CHECK_S', 0)
    monkeypatch.setattr(setup, 'CODE_AFTER_S', 3600)
    real = setup.wait_for_setup_qr
    monkeypatch.setattr(setup, 'wait_for_setup_qr', lambda *a, **k: real(*a, **{**k, 'chunk': .05}))
    path = tmp_path / 'private' / 'agent.json'
    path.parent.mkdir(mode=0o700, parents=True)

    def frames(n):
        if n == 5:
            (path.parent / 'enroll-ticket').write_text(TICKET)
        return None
    subscriptions, reads = camera(frames)
    voice = Voice()

    async def scenario():
        calls, used = [], []

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                            runtime=runtime, announce_setup=voice)
        assert used == [TOKEN] and load(path).agent_token == TOKEN
        assert [c[0] for c in calls] == ['/api/v1/pairing/install/claim', f'/api/v1/pairing/{PID}/poll']
    asyncio.run(scenario())
    assert len(reads) >= 5 and voice.cues[0] == 'qr-show' and voice.cues[-1] == 'registered'
    assert not (path.parent / 'enroll-ticket').exists()


def saved_old(path):
    from foothold_agent.setup.storage import save
    from test_setup_pairing import credentials
    old = credentials('wss://app.example.invalid/api/v1/agent/ws').__class__(
        '00000000-0000-4000-8000-0000000000aa', SERIAL, 'old-token-' + 'x' * 33,
        'wss://app.example.invalid/api/v1/agent/ws')
    save(old, path)
    return old


def test_reinstall_keeps_saved_registration_and_deletes_ticket(tmp_path):
    """팀장 · 현민 12/04 20:10: 이미 등록된 기체에 「설치 명령 복사」 로 다시 깔아도 저장된 등록으로 먼저 붙는다
    (표로 새로 등록하면 MAC 대체 serial 로 새 로봇이 하나 더 생김). 표는 읽고 지운다."""
    from foothold_agent.setup import __main__ as setup
    subscriptions, reads = camera(lambda n: None)

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        old = saved_old(path)
        (path.parent / 'enroll-ticket').write_text(TICKET)
        calls, used = [], []

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                            runtime=runtime, announce_setup=Voice())
        assert calls == [] and used == [old.agent_token] and load(path) == old
        assert not (path.parent / 'enroll-ticket').exists()
    asyncio.run(scenario())
    assert reads == []


def test_ticket_used_only_when_server_rejects_saved_registration(tmp_path):
    from foothold_agent.link.client import ReconnectForbidden
    from foothold_agent.setup import __main__ as setup
    subscriptions, reads = camera(lambda n: None)

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        old = saved_old(path)
        (path.parent / 'enroll-ticket').write_text(TICKET)
        calls, used = [], []

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
            if value.agent_token == old.agent_token:
                raise ReconnectForbidden(4401)   # 서버에서 지워진 등록
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                            runtime=runtime, announce_setup=Voice())
        assert used == [old.agent_token, TOKEN] and load(path).agent_token == TOKEN
        assert [c[0] for c in calls] == ['/api/v1/pairing/install/claim', f'/api/v1/pairing/{PID}/poll']
        assert calls[0][1] == {'ticket': TICKET, 'robot_serial': SERIAL}
        assert not (path.parent / 'enroll-ticket').exists()
    asyncio.run(scenario())
    assert reads == []


def test_rejected_saved_registration_without_ticket_stays_rejected(tmp_path):
    import pytest
    from foothold_agent.link.client import ReconnectForbidden
    from foothold_agent.setup import __main__ as setup
    subscriptions, _ = camera(lambda n: None)

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        saved_old(path)
        calls = []

        async def runtime(value, *args, **kwargs):
            raise ReconnectForbidden(4403)
        with pytest.raises(ReconnectForbidden):
            await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                                **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                                pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                                runtime=runtime, announce_setup=Voice())
        assert calls == []
    asyncio.run(scenario())


def test_pairing_http_sends_foothold_user_agent():
    """현민 실기 19:41: Cloudflare 가 Python-urllib UA 를 1010 · 403 으로 막는다 → FootholdAgent/<판>."""
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            seen.append(self.headers.get('User-Agent'))
            body = json.dumps({'state': 'waiting'}).encode()
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass
    server = HTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.handle_request, daemon=True).start()
    try:
        Pairing(f'http://127.0.0.1:{server.server_port}')._http('/x', {})
    finally:
        server.server_close()
    assert seen == ['FootholdAgent/0.2.0']


def test_onboard_rejected_saved_registration_waits_for_qr(tmp_path, monkeypatch):
    """register-1205 D: 로봇 컴퓨터 (--onboard --wait-qr) 는 서버가 저장 등록을 거절해도 (지운 로봇) 멈추지 않고
    등록 QR 을 기다려 새로 등록한다 (전에는 「담당자에게 새 등록을 요청하세요」 로 멈춰 앱 실기 추가가 끝나지 않음)."""
    from foothold_agent.link.client import ReconnectForbidden
    from foothold_agent.setup import __main__ as setup
    from test_setup_wifi_qr import CODE, Fake, qr, qr_png

    monkeypatch.setattr(setup, 'QR_PROMPT_S', .3)
    good = jpeg(qr_png(tmp_path / 'setup.png', qr()))
    subscriptions, reads = camera(lambda n: good)

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        old = saved_old(path)
        calls, used, fake = [], [], Fake()

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
            if value.agent_token == old.agent_token:
                raise ReconnectForbidden(4401)
        args = ticket_args(path)
        args.onboard = True
        await setup.connect(args, Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=ticket_post(calls)),
                            runtime=runtime, announce_setup=Voice(), wifi_runner=fake.run,
                            online_for=lambda server: fake.online)
        assert used == [old.agent_token, TOKEN] and load(path).agent_token == TOKEN
        assert [c[0] for c in calls][-2:] == ['/api/v1/pairing/offer/claim', f'/api/v1/pairing/{PID}/poll']
        assert calls[-2][1] == dict(code=CODE, robot_serial=SERIAL)
    asyncio.run(scenario())
    assert reads
