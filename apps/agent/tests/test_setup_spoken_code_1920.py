"""팀장 12/04 19:13: QR 을 못 읽으면 로봇이 6 자리 등록 번호를 음성으로 천천히 두 번, 일정 간격으로 되풀이하고
사람이 폰에 넣어 확인하면 등록된다. 가짜 시계 · 가짜 서버 · 가짜 스피커만."""
import asyncio
import threading
import time

import pytest

from foothold_agent.setup import __main__ as setup
from foothold_agent.setup.pairing import Pairing
from foothold_agent.setup.storage import load
from foothold_agent.setup.view import Status
from test_setup_install_ticket_1910 import SERVER, ticket_args
from test_setup_pairing import PID, RID, SERIAL, TOKEN, setup_dependencies
from test_setup_wait_qr import Voice, camera

CODE = '381407'


def code_post(calls, *, waits=2):
    polls = []

    def post(endpoint, body, token=None):
        calls.append(endpoint)
        if endpoint.endswith('/pairing/start'):
            return dict(pairing_id=PID, code=CODE, poll_secret='p' * 43, expires_at=time.time() + 300)
        if endpoint.endswith('/poll'):
            polls.append(1)
            if len(polls) <= waits:
                return dict(state='waiting')
            return dict(state='paired', robot_id=RID, agent_token=TOKEN,
                        agent_ws_url='wss://app.example.invalid/api/v1/agent/ws')
        return {}
    return post


class Spoken:
    def __init__(self):
        self.codes = []

    def __call__(self, env, code):
        self.codes.append(code)
        thread = threading.Thread(target=lambda: None)
        thread.start()
        return thread


def test_spoken_code_waits_then_speaks_twice_and_repeats(monkeypatch):
    monkeypatch.setattr(setup.time, 'sleep', lambda s: None)
    now = [0.0]
    calls, spoken = [], Spoken()
    code = setup.SpokenCode(lambda server: Pairing(server, post=code_post(calls, waits=99)), SERVER, SERIAL, spoken,
                            clock=lambda: now[0], after=30, every=30)
    code()
    assert calls == [] and spoken.codes == []  # 30 초 전에는 아무것도
    now[0] = 31
    code()
    code.voice.join(2)
    assert calls == ['/api/v1/pairing/start', f'/api/v1/pairing/{PID}/poll'] and spoken.codes == [CODE, CODE]
    now[0] = 40
    code()
    assert spoken.codes == [CODE, CODE]  # 간격 전에는 다시 말하지 않음
    now[0] = 62
    code()
    code.voice.join(2)
    assert spoken.codes == [CODE] * 4 and calls.count('/api/v1/pairing/start') == 1  # 같은 번호를 되풀이


def test_spoken_code_paired_raises(monkeypatch):
    monkeypatch.setattr(setup.time, 'sleep', lambda s: None)
    code = setup.SpokenCode(lambda server: Pairing(server, post=code_post([], waits=0)), SERVER, SERIAL, Spoken(),
                            clock=lambda: 100.0, after=0)
    with pytest.raises(setup.CodePaired) as paired:
        code()
    assert paired.value.credentials.agent_token == TOKEN


def test_spoken_code_server_refusal_backs_off():
    def refuse(endpoint, body, token=None):
        raise OSError('down')
    now = [31.0]
    code = setup.SpokenCode(lambda server: Pairing(server, post=refuse), SERVER, SERIAL, Spoken(),
                            clock=lambda: now[0], after=30)
    code()
    assert code.pairing is None and code.since == 31.0  # 한 차례 쉬고 다시 (서버 시도 제한을 태우지 않음)


def test_wait_qr_registers_by_spoken_code_when_no_qr(tmp_path, monkeypatch):
    monkeypatch.setattr(setup, 'QR_PROMPT_S', .2)
    monkeypatch.setattr(setup, 'CODE_AFTER_S', 0)
    monkeypatch.setattr(setup.time, 'sleep', lambda s: None)
    subscriptions, reads = camera(lambda n: None)
    voice, spoken = Voice(), Spoken()

    async def scenario():
        path = tmp_path / 'private' / 'agent.json'
        calls, used = [], []

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        real = setup.wait_for_setup_qr
        monkeypatch.setattr(setup, 'wait_for_setup_qr', lambda *a, **k: real(*a, **{**k, 'chunk': .05}))
        await setup.connect(ticket_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=code_post(calls)),
                            runtime=runtime, announce_setup=voice, announce_code=spoken)
        assert used == [TOKEN] and load(path).agent_token == TOKEN
        assert calls[0] == '/api/v1/pairing/start' and calls.count('/api/v1/pairing/start') == 1
    asyncio.run(scenario())
    assert spoken.codes[:2] == [CODE, CODE] and voice.cues[-1] == 'registered' and voice.cues[0] == 'qr-show'


def test_spoken_digits_are_slow():
    """12/04 19:5x 실기: 폰 입력 5 번이 모두 틀림 → 숫자 사이를 천천히 (팀장 「천천히」)."""
    from foothold_agent.voice import runner
    assert runner.DIGIT_GAP_S >= 0.7 and runner.PAIR_GAP_S >= 0.7
