"""로봇 마이크 음성 (A24 · 11/29): POST /api/v1/agent/voice. 에이전트 토큰 관문 · A6 과 같은 낱말 · 서버는 로봇에 보내지 않음."""
from contextlib import contextmanager
import os
from pathlib import Path

import pytest
from apps.contracts import models as C
from apps.server.fh_server import voice as V
from .test_realtime import agent, app_token, rt  # noqa: F401
from .test_voice import Fake as _Fake


class Fake(_Fake):
    async def __call__(self, audio, prompt=None):
        self.prompt = prompt
        return await super().__call__(audio)


def post(client, headers, body=b'RIFF0000WAVE', kind='audio/wav'):
    return client.post('/api/v1/agent/voice', headers={**headers, 'content-type': kind}, content=body)


def bearer(seeded, which='mine'):
    return {'authorization': 'Bearer fake-test-' + str(seeded['robots'][which])}


def test_agent_token_gets_the_same_words_and_nothing_is_sent(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded):
        before = rt.arbiter.robot(rid).stop_ref
        for text, command in (('앞으로 가', 'forward'), ('멈춰', 'stop'), ('안녕하세요', None), ('복귀', 'return')):
            rt.voice = Fake(text)
            response = post(client, bearer(seeded))
            assert response.status_code == 200, response.text
            body = C.VoiceResult.model_validate(response.json())
            assert (body.transcript, body.command, body.stop_delivered) == (text, command, None)
            assert (body.drive is not None) == (command in V.DRIVES)
        # 정지 낱말이어도 서버는 STOP 을 걸지 않는다 (로봇 안 Hub 가 이미 건다).
        assert rt.arbiter.robot(rid).stop_ref == before


def test_gates(client, seeded, rt):
    rt.voice = fake = Fake('정지')
    assert post(client, {}).status_code == 401
    assert post(client, {'authorization': 'Bearer wrong'}).status_code == 403
    assert post(client, app_token(client)).status_code == 403  # 사람 토큰은 이 길을 못 쓴다
    assert post(client, bearer(seeded), kind='text/plain').json()['error']['code'] == 'VOICE_AUDIO_INVALID'
    assert post(client, bearer(seeded), body=b'').json()['error']['code'] == 'VOICE_AUDIO_INVALID'
    assert post(client, bearer(seeded), body=b'x' * (V.MAX_BYTES + 1)).status_code == 413
    assert fake.calls == []
    for error, code in ((V.Unavailable(), 'VOICE_UNAVAILABLE'), (BlockingIOError(), 'VOICE_BUSY'),
                        (ValueError(), 'VOICE_AUDIO_INVALID')):
        rt.voice = Fake(error)
        assert post(client, bearer(seeded)).json()['error']['code'] == code


# ---------------------------------------------------------------- 앱 마이크 깨우기 (팀장 18:15)

def wake(client, rid, headers, body=b'RIFF0000WAVE'):
    return client.post(f'/api/v1/robots/{rid}/voice/wake', headers={**headers, 'content-type': 'audio/wav'}, content=body)


def test_wake_word_gate_on_the_app_path(client, seeded, rt, monkeypatch):
    from .test_realtime import receive, reply, screen, send
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드')
    headers = app_token(client)
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, headers) as ws:
        before = rt.arbiter.robot(str(rid)).stop_ref
        for text in ('앞으로 가', '안녕하세요', '헤이 구글 앞으로', '헤이 복귀해', '그만큼 좋아요'):
            rt.voice = Fake(text)
            assert wake(client, rid, headers).json() == {'woke': False, 'result': None}  # 깨우기 말 없음: 글도 안 돌려주고 정지도 없음
        assert rt.arbiter.robot(str(rid)).stop_ref == before
        # 정지 말은 이름 없이도 (정지 우선 · mai 11/29 20:19)
        rt.voice = Fake('멈춰')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == 'stop' and body.result.stop_delivered is True
        receive(ag, 'stop')
        rt.voice = Fake('헤이 풋홀드')
        assert wake(client, rid, headers).json() == {'woke': True, 'result': None}
        rt.voice = Fake('헤이 풋홀드 앞으로')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == 'forward' and body.result.drive.axes == [0.5, 0.0, 0.0]
        assert reply(ws, send(ws, 'ping'))['ok']  # 전진은 화면이 A6 길로 보낸다: 서버는 아무것도 안 보냄
        rt.voice = Fake('헤이 풋홀드 악수해')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.woke and body.result.command == body.result.action == 'Hello'
        rt.voice = Fake('헤이 풋홀드, 멈춰!')
        body = C.VoiceWake.model_validate(wake(client, rid, headers).json())
        assert body.result.command == 'stop' and body.result.stop_delivered is True
        receive(ag, 'stop')


def test_wake_gates(client, seeded, rt, monkeypatch):
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '풋홀드')
    rid = seeded['robots']['mine']
    rt.voice = fake = Fake('헤이 풋홀드 멈춰')
    assert wake(client, rid, {}).status_code == 401
    assert wake(client, rid, bearer(seeded)).status_code in (401, 403)  # 에이전트 토큰은 사람 길을 못 쓴다
    login = client.post('/api/v1/auth/login', json={'username': 'one', 'password': 'fake-test-password', 'client': 'web'})
    assert wake(client, rid, {}).status_code == 403  # 웹은 CSRF 필요
    assert fake.calls == []
    assert wake(client, rid, {'x-fh-csrf': login.json()['csrf_token']}).json()['woke'] is True


A24 = Path(os.environ.get('FH_VOICE_A24_AUDIO', '/home/jay/data/foothold-app-final/voice-a24/audio'))


@pytest.mark.parametrize('name, woke, command', [
    ('wake', True, None), ('wake_oneshot_forward', True, 'forward'),
    ('no_wake_forward', False, None), ('no_wake_chat', False, None), ('other_name', False, None),
])
def test_real_stt_wake_on_recordings(name, woke, command):
    """녹음 한 토막 (앱이 끊어 보낼 크기) 을 서버 받아쓰기 그대로 → 이름 판정 → 명령."""
    from apps.agent.foothold_agent.voice.wake import match
    path = A24 / f'{name}.wav'
    if not path.exists():
        pytest.skip(f'녹음 파일 없음: {path}')
    t = V.Transcriber()
    try:
        t._load()
    except V.Unavailable as exc:
        pytest.skip(f'로컬 STT 없음: {exc}')
    text = t._run(path.read_bytes(), prompt='헤이 풋홀드. ' + V.PROMPT)
    hit = match(text, ['풋홀드'])
    assert (hit is not None) == woke, text
    if woke:
        assert V.parse(hit[1]) == command if len(hit[1]) >= 2 else command is None, text


# ---------------------------------------------------------------- 실기 설치 길 몸 명령 → 조종권 쥔 화면 하나 (11/30 app-lx 12:13)

def command(client, headers, body):
    return client.post('/api/v1/agent/voice/command', headers=headers, json=body)


FORWARD = {'command': 'forward', 'transcript': '앞으로 가'}


def spy_notices(rt, monkeypatch):
    sent = []
    original = rt.put

    def put(peer, body):
        if isinstance(body, dict) and isinstance(body.get('_notice'), dict) and body['_notice'].get('t') == 'voice_command':
            sent.append((peer, body))
        return original(peer, body)
    monkeypatch.setattr(rt, 'put', put)
    return sent


def test_body_command_without_a_lease_holder_is_refused_no_lease(client, seeded, rt, monkeypatch):
    from .test_realtime import screen
    sent = spy_notices(rt, monkeypatch)
    with agent(client, seeded), screen(client, app_token(client)):
        # 이동 · 자세는 서버 음성 주인 길 (12/04). 동작 (기지개 등) 은 쥔 화면이 없으면 no_lease 그대로
        response = command(client, bearer(seeded), {'command': 'Stretch', 'transcript': '기지개'})
        assert response.status_code == 200, response.text
        assert C.AgentVoiceCommandResult.model_validate(response.json()) == C.AgentVoiceCommandResult(
            delivered=False, reason='no_lease')
    assert sent == []  # 조종권 없는 화면에는 아무것도 가지 않음


def test_body_command_goes_only_to_the_lease_holder_screen(client, seeded, rt, monkeypatch):
    from .test_realtime import receive, screen, take
    sent = spy_notices(rt, monkeypatch)
    rid = seeded['robots']['mine']
    headers = app_token(client)
    with agent(client, seeded) as ag, screen(client, headers) as holder, screen(client, headers) as other:
        lease = take(holder, ag, rid)
        # 풀린 로봇: 자세 명령도 지금 길 (쥔 화면). 잠긴 로봇의 자세 명령은 음성 주인 길 (아래 음성 우선 시험)
        from .test_realtime import state
        import time
        unlocked = state(3, stop_ref=rt.arbiter.robot(str(rid)).stop_ref)
        unlocked['latched'] = False
        ag.send_json(unlocked)
        for _ in range(40):
            if rt.agents[str(rid)].state.get('latched') is False:
                break
            time.sleep(0.05)
        before = rt.arbiter.robot(str(rid)).stop_ref
        # 이동 (앞으로 가 등) 은 12/04 01:59 부터, 자세 (앉아 · 엎드려 · 일어나) 는 12/04 LIST 06 부터 서버 음성 주인이
        # 실행 (아래 음성 우선 시험). 동작 (기지개 등) 만 쥔 화면으로
        for said, action in (('기지개', 'Stretch'), ('악수', 'Hello'), ('하트', 'Heart'), ('인사', 'Greet')):
            rt.voice = Fake(said)
            spoken = C.VoiceResult.model_validate(post(client, bearer(seeded)).json())
            assert (spoken.command, spoken.action) == (action, action)
            assert command(client, bearer(seeded), {'command': action, 'transcript': said}).json()['delivered']
            assert C.VoiceResult.model_validate(receive(holder, 'voice_command')['result']) == spoken
        # 화면 하나에만 (같은 사람의 다른 화면 연결에도 안 감) · 서버는 로봇에 보내지 않음 (STOP 도 없음)
        holder_peer = rt.screens[rt.arbiter.robots[str(rid)].holder.actor.connection]
        assert len(sent) == 4 and all(peer is holder_peer and body['_lease'] == lease for peer, body in sent)
        assert len(rt.screens) == 2  # 다른 화면 연결은 열려 있으나 받지 않음
        assert rt.arbiter.robot(str(rid)).stop_ref == before


def test_voice_command_gates_and_stop_status_are_not_forwarded(client, seeded, rt):
    assert command(client, {}, FORWARD).status_code == 401
    assert command(client, {'authorization': 'Bearer wrong'}, FORWARD).status_code == 403
    assert command(client, app_token(client), FORWARD).status_code == 403  # 사람 토큰은 이 길을 못 씀
    for bad in ({'command': 'stop', 'transcript': '멈춰'}, {'command': 'status', 'transcript': '상태'},
                {'command': 'forward'}, {'command': 'forward', 'transcript': 'x', 'axes': [9, 0, 0]},
                {'command': 'fly', 'transcript': 'x'},
                *({'command': name, 'transcript': name} for name in ('Dance1', 'Dance2', 'FrontJump', 'FreeJump'))):
        response = command(client, bearer(seeded), bad)
        assert response.status_code == 400 and response.json()['error']['code'] == 'VOICE_COMMAND_INVALID', bad
    big = client.post('/api/v1/agent/voice/command', headers={**bearer(seeded), 'content-type': 'application/json'},
                      content=b'{"command":"forward","transcript":"' + b'x' * 5000 + b'"}')
    assert big.status_code in (400, 413)


def test_voice_command_event_text_is_what_then_heard():
    """화면 규칙 「무엇 · 까닭」: 서버 틀은 로봇 이름 뒤에 에이전트 reason 을 그대로 잇는다 (음성: 없음)."""
    from apps.server.fh_server import event_messages as M
    params = {'time': '14:02', 'robot': 'Go2 X', 'reason': '음성으로 전진함 · 들은 말 앞으로 가'}
    assert M.render_ko('VOICE_COMMAND', params) == '14:02 Go2 X 음성으로 전진함 · 들은 말 앞으로 가'


# ---------------------------------------------------------------- 음성 우선 (팀장 12/04 01:20 · 01:22, 범위 (B))

def _post_in_thread(client, seeded, body):
    import threading
    box = {}
    thread = threading.Thread(target=lambda: box.update(r=command(client, bearer(seeded), body)))
    thread.start()
    return thread, box


def _pump(ag, frame, kind, predicate=lambda x: True, total=6.0):
    """살아 있는 에이전트처럼 상태를 0.3 s 마다 다시 보내며 kind 틀을 기다린다 (3 s 조용하면 서버가 끊음)."""
    import json, time
    from .test_realtime import receive
    end = time.monotonic() + total
    while time.monotonic() < end:
        ag.send_json(frame)
        try:
            async def wait():
                import asyncio
                async with asyncio.timeout(.3):
                    while True:
                        packet = await ag._send_rx.receive()
                        ag._raise_on_close(packet)
                        body = json.loads(packet['text'])
                        if body.get('t') == kind and predicate(body):
                            return body
            return ag.portal.call(wait)
        except TimeoutError:
            continue
    raise AssertionError(f'no {kind}')


def _state(gen, stop_ref, latched=True, **extra):
    from .test_realtime import state
    frame = state(gen, stop_ref=stop_ref)
    frame['latched'] = latched
    frame.update(extra)
    return frame


def _confirm_handover(ag, gen, latched=True):
    stop = _pump(ag, _state(gen, 0, latched), 'stop')   # stop_ref 0: 아직 넘김을 확인하지 않음
    return _pump(ag, _state(gen, stop['stop_ref'], latched), 'lease', lambda x: x.get('lease_id') is not None)['lease_id']


def _unlock_and_stand(ag, lease, gen):
    unlock = _pump(ag, _state(gen, gen - 1), 'unlock')
    assert unlock['lease_id'] == lease
    posture = _pump(ag, _state(gen, gen - 1, False), 'posture')
    assert posture['lease_id'] == lease and posture['action'] == 'stand_up'
    done = {'request_id': posture['request_id'], 'action': 'stand_up', 'status': 'SUCCEEDED', 'code': 'OK', 'sdk_code': None}
    return _state(gen, gen - 1, False, posture_result=done)


STAND = {'command': 'stand', 'transcript': '일어나'}


def test_system_latch_stand_voice_takes_lease_unlocks_stands_and_releases(client, seeded, rt):
    from .test_realtime import receive, state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2))   # 시스템 잠금 (BOOT 등 · 사람 STOP 아님)
        thread, box = _post_in_thread(client, seeded, STAND)
        lease = _confirm_handover(ag, 3)
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'
        done = _unlock_and_stand(ag, lease, 4)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        # 자세가 끝나면 원래 주인 (없음) 에게: 비움
        assert _pump(ag, done, 'lease')['lease_id'] is None
        assert rt.arbiter.robot(rid).holder is None


def test_human_stop_or_remote_blocks_voice_and_changes_nothing(client, seeded, rt):
    from .test_realtime import state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2, latch_cause='user_stop'))
        import time
        for _ in range(40):
            if rt.agents[rid].state.get('latch_cause') == 'user_stop':
                break
            time.sleep(0.05)
        before = rt.arbiter.robot(rid).stop_ref
        assert command(client, bearer(seeded), STAND).json() == {'delivered': False, 'reason': 'latched'}
        assert command(client, bearer(seeded), FORWARD).json() == {'delivered': False, 'reason': 'latched'}
        frame = state(3)
        frame['latched'], frame['remote_held'] = False, True
        ag.send_json(frame)
        for _ in range(40):
            if rt.agents[rid].state.get('remote_held') is True:
                break
            time.sleep(0.05)
        assert command(client, bearer(seeded), STAND).json() == {'delivered': False, 'reason': 'remote_active'}
        r = rt.arbiter.robot(rid)
        assert r.holder is None and r.transfer is None and r.stop_ref == before


def test_app_holder_latched_voice_wins_notifies_and_gives_back(client, seeded, rt):
    from .test_realtime import receive, screen, take
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as holder:
        first = take(holder, ag, rid)
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, STAND)
        lease = _confirm_handover(ag, 4)
        assert receive(holder, 'lease', predicate=lambda x: x.get('cause') == 'voice_takeover', timeout=1)
        done = _unlock_and_stand(ag, lease, 5)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        done['stop_ref'] = 0
        stop = _pump(ag, done, 'stop')
        back = _pump(ag, _state(5, stop['stop_ref'], False), 'lease', lambda x: x.get('lease_id') is not None)['lease_id']   # 끝나면 같은 사람에게 돌려줌 (평소 넘김)
        assert back not in (first, lease) and rt.arbiter.robot(rid).holder.actor == person


def test_system_latch_forward_voice_drives_then_gives_back(client, seeded, rt):
    # 팀장 12/04 01:59: 「앞으로 가」 도 시스템 잠금이면 풀고 첫 0 뒤 허용표 값 (1.5 m/s · 1.5 s) 으로 cmd, 끝나면 비움
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, FORWARD)
        lease = _confirm_handover(ag, 3)
        unlock = _pump(ag, _state(4, 3), 'unlock')
        assert unlock['lease_id'] == lease
        moving = _state(4, 3, False)
        first = _pump(ag, moving, 'cmd')
        assert first['lease_id'] == lease and first['axes'] == [0, 0, 0]   # 첫 0 (에이전트 need_neutral)
        cmd = _pump(ag, moving, 'cmd', lambda x: any(x['axes']))
        assert cmd['lease_id'] == lease and cmd['axes'] == [1.5, 0.0, 0.0] and cmd['seq'] > first['seq']
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        _pump(ag, moving, 'cmd', lambda x: x['axes'] == [0, 0, 0], total=5)
        assert _pump(ag, moving, 'lease')['lease_id'] is None and rt.arbiter.robot(rid).holder is None


def test_voice_stop_while_driving_sends_no_more_motion(client, seeded, rt):
    # 이동 중 음성 「정지」 (에이전트가 로봇 안에서 잠금) · 사용자 STOP: 다음 틀부터 움직임 cmd 없음
    import time
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        _pump(ag, _state(4, 3, False), 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        stopped = _state(5, 3, True, latch_cause='user_stop')   # 음성 정지 = 에이전트 잠금 (cause user_stop)
        ag.send_json(stopped)
        time.sleep(0.3)
        seen = []
        end = time.monotonic() + 1.0
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, stopped, 'cmd', total=0.3))
            except AssertionError:
                pass
        assert not any(any(c['axes']) for c in seen), seen


# 에이전트 서버 조종 허용표 (foothold_agent/go2_direct/sink.py SERVER_ALLOWED, MAX_TURN_RATE 2.5) 의 사본.
AGENT_ALLOWED = ({(0., 0., 0.), (1.5, 0., 0.), (-1.5, 0., 0.), (0., 1., 0.), (0., -1., 0.)}
                 | {(vx, 0., wz) for vx in (0., 1.5) for wz in (-2.5, -.5, .5, 2.5)})


def test_voice_drives_stay_inside_the_agent_table():
    # Codex 12/04 2 차 반려 1: 0.5 · 0.3 · 0.8 은 첫 틀에서 command_outside_table 로 잠김
    from apps.server.fh_server import agent_voice as A
    assert set(A.DRIVES) == set(V.DRIVES)
    for command, (axes, seconds) in A.DRIVES.items():
        assert tuple(float(x) for x in axes) in AGENT_ALLOWED and any(axes) and 1 <= seconds <= 7, command


def test_user_stop_cuts_voice_drive_even_if_agent_latch_report_is_late(client, seeded, rt):
    # Codex 12/04 2 차 반려 2: 앱 STOP 뒤 에이전트 잠금 보고가 늦어도 (여기서는 계속 latched False) 0 아닌 틀 없음
    import time
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_around', 'transcript': '뒤로 돌아'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        moving = _state(4, 3, False)
        _pump(ag, moving, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        assert reply(ws, send(ws, 'stop', rid))['ok']
        _pump(ag, moving, 'stop', lambda x: x.get('cause') == 'user_stop', total=2)
        seen, end = [], time.monotonic() + 1.0
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, moving, 'cmd', total=0.3))
            except AssertionError:
                pass
        assert not any(any(c['axes']) for c in seen), seen
        assert not rt.__dict__.get('voice_stops', {}).get(rid)


@pytest.mark.parametrize('times', [2, 3])
def test_voice_drives_in_a_row_on_an_unlatched_go2(client, seeded, rt, times):
    # 팀장 12/04 02:37: 「앞으로 가」 다음 「돌아」 처럼 연달아 말해도 refused 없음. 잠기지 않은 go2 는 넘김 STOP 의
    # stop_ref 를 돌려주지 않는다 (stop_ref 0 · 출력 0 만 보고): 음성 넘김은 출력 0 보고로 받는다.
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    words = [FORWARD, {'command': 'turn_left', 'transcript': '왼쪽으로 돌아'}, {'command': 'back', 'transcript': '뒤로 가'}]
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        for body in words[:times]:
            thread, box = _post_in_thread(client, seeded, body)
            lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None)['lease_id']
            axes = __import__('apps.server.fh_server.agent_voice', fromlist=['DRIVES']).DRIVES[body['command']][0]
            cmd = _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
            assert cmd['lease_id'] == lease and cmd['axes'] == axes
            thread.join(10)
            assert box['r'].json() == {'delivered': True, 'reason': 'voice'}, body
            assert _pump(ag, idle, 'lease', total=10)['lease_id'] is None
        assert rt.arbiter.robot(rid).holder is None


def test_user_stop_still_blocks_voice_handover_on_unlatched_report(client, seeded, rt):
    # 사람 STOP 은 여전히 음성이 못 넘겨받는다 (잠금 보고 전이어도 서버 r.user_stop 으로 거절)
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(_state(4, 0, False))
        assert reply(ws, send(ws, 'stop', rid))['ok']
        assert command(client, bearer(seeded), FORWARD).json() == {'delivered': False, 'reason': 'latched'}
        assert rt.arbiter.robot(rid).holder is None


def test_screen_take_after_voice_drive_on_an_unlatched_go2(client, seeded, rt):
    # 팀장 12/04 03:09 「조종 시작해도 바로 연결 해제」: 음성 이동 뒤 (잠기지 않음 · 주인 없음) 화면 조종 시작.
    # 잠기지 않은 go2 는 넘김 STOP 의 stop_ref 를 돌려주지 않는다 (stop_ref 0 · 출력 0 만): 그래도 화면이 받는다.
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, FORWARD)
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']))
        thread.join(10)
        assert _pump(ag, idle, 'lease', total=10)['lease_id'] is None
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        assert receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == lease)['lease_id'] == lease
        assert rt.arbiter.robot(rid).holder.actor.connection != 'voice:' + rid


def test_voice_gives_the_lease_back_to_the_screen_on_an_unlatched_go2(client, seeded, rt):
    # 화면이 쥔 잠기지 않은 go2 에 음성 「앞으로 가」: 음성이 가져가 움직이고 끝나면 같은 화면에 돌려준다
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        first = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, FORWARD)
        voice_lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') not in (None, first), total=4)['lease_id']
        _pump(ag, idle, 'cmd', lambda x: any(x['axes']) and x['lease_id'] == voice_lease)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        back = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') not in (None, first, voice_lease), total=10)['lease_id']
        assert receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == back, timeout=3)['lease_id'] == back
        assert rt.arbiter.robot(rid).holder.actor == person


# ---------------------------------------------------------------- 앉아 ≠ 엎드려 (팀장 12/04 21:46 · LIST 06)

def _voice_posture(ag, rid, rt, client, seeded, body, idle, kind):
    """잠기지 않은 go2: 음성 주인이 받아 kind 틀 (action · posture) 하나를 보내고, 끝 보고 뒤 돌려준다."""
    thread, box = _post_in_thread(client, seeded, body)
    lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None)['lease_id']
    frame = _pump(ag, idle, kind)
    assert frame['lease_id'] == lease
    thread.join(10)
    assert box['r'].json() == {'delivered': True, 'reason': 'voice'}, body
    key = 'action_result' if kind == 'action' else 'posture_result'
    done = dict(idle, **{key: {'request_id': frame['request_id'], 'action': frame['action'], 'status': 'SUCCEEDED',
                               'code': 'OK', 'sdk_code': None, **({'mode': None, 'enabled': None} if kind == 'action' else {})}})
    assert _pump(ag, done, 'lease', lambda x: x.get('lease_id') is None, total=5)['lease_id'] is None
    assert rt.arbiter.robot(rid).holder is None
    return frame


def test_voice_sit_is_the_sit_action_and_lie_down_is_stand_down(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        sit = _voice_posture(ag, rid, rt, client, seeded, {'command': 'sit', 'transcript': '앉아'}, idle, 'action')
        assert sit['action'] == 'Sit'   # 화면 「앉기」 단추 (R1+B) 와 같은 길 · 엎드리기 (stand_down) 아님
        # 앉은 뒤 「일어나」 는 RiseSit (실기 순정 앉음은 측정 자세 UNKNOWN: 에이전트가 SUCCEEDED 로 알린 마지막 Sit 으로)
        seated = dict(idle, action_result={'request_id': sit['request_id'], 'action': 'Sit', 'status': 'SUCCEEDED',
                                           'code': 'OK', 'sdk_code': None, 'mode': None, 'enabled': None})
        rise = _voice_posture(ag, rid, rt, client, seeded, {'command': 'stand', 'transcript': '일어나'}, seated, 'action')
        assert rise['action'] == 'RiseSit'
        lie = _voice_posture(ag, rid, rt, client, seeded, {'command': 'lie_down', 'transcript': '엎드려'}, idle, 'posture')
        assert lie['action'] == 'stand_down'
        up = _voice_posture(ag, rid, rt, client, seeded, {'command': 'stand', 'transcript': '일어나'}, idle, 'posture')
        assert up['action'] == 'stand_up'


def test_voice_sit_borrows_the_screen_lease_and_gives_it_back(client, seeded, rt):
    # 화면이 쥔 잠기지 않은 go2 에 「앉아」: 쥔 화면에 posture stand_down 을 넘기지 않고 음성 주인이 Sit 뒤 같은 화면에 돌려준다
    from .test_realtime import receive, reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        first = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') is not None, total=3)['lease_id']
        person = rt.arbiter.robot(rid).holder.actor
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        voice_lease = _pump(ag, idle, 'lease', lambda x: x.get('lease_id') not in (None, first), total=4)['lease_id']
        sit = _pump(ag, idle, 'action', lambda x: x['lease_id'] == voice_lease)
        assert sit['action'] == 'Sit'
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        done = dict(idle, action_result={'request_id': sit['request_id'], 'action': 'Sit', 'status': 'SUCCEEDED',
                                         'code': 'OK', 'sdk_code': None, 'mode': None, 'enabled': None})
        back = _pump(ag, done, 'lease', lambda x: x.get('lease_id') not in (None, first, voice_lease), total=10)['lease_id']
        assert receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == back, timeout=3)['lease_id'] == back
        assert rt.arbiter.robot(rid).holder.actor == person



def test_voice_sit_refused_is_not_remembered_as_sitting(client, seeded, rt):
    # Codex 22:37 06: Sit 을 에이전트가 거절하면 다음 「일어나」 는 RiseSit 이 아니라 stand_up
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        sit = _pump(ag, idle, 'action')
        thread.join(10)
        refused = dict(idle, action_result={'request_id': sit['request_id'], 'action': 'Sit', 'status': 'REJECTED',
                                            'code': 'MOVING', 'sdk_code': None, 'mode': None, 'enabled': None})
        assert _pump(ag, refused, 'lease', lambda x: x.get('lease_id') is None, total=5)['lease_id'] is None
        up = _voice_posture(ag, rid, rt, client, seeded, {'command': 'stand', 'transcript': '일어나'}, refused, 'posture')
        assert up['action'] == 'stand_up'


def test_app_stop_after_voice_takeover_sends_no_posture(client, seeded, rt, monkeypatch):
    # Codex 22:37 06 (MEMORY 11/30 23:15 앱 STOP 이 이김): 음성이 조종권을 받은 직후 앱 STOP · 에이전트는 아직 latched False
    import json, time
    from apps.server.fh_server import agent_voice as A
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    original = A.take_voice

    async def take_then_stop(realtime, r, peer, previous):
        lease = await original(realtime, r, peer, previous)
        realtime.apply(realtime.arbiter.stop(r, A.voice_actor(r)))   # 그 사이 서버가 사람 STOP 을 받음
        realtime.arbiter.robot(r).user_stop = False   # 늦게 온 latched False 보고가 지운 것처럼
        return lease
    monkeypatch.setattr(A, 'take_voice', take_then_stop)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        try:   # 넘김에 답하며 (lease 받기) action 프레임이 나오는지 본다
            frame = _pump(ag, idle, 'action', total=3)
        except AssertionError:
            frame = None
        thread.join(10)
        assert box['r'].json() == {'delivered': False, 'reason': 'latched'}
        assert frame is None


def test_app_stop_then_overlapping_voice_request_sends_no_sit(client, seeded, rt, monkeypatch):
    # Codex 22:59 재검증 06: 음성 lease 승인 직후 앱 STOP · 늦게 온 latched False 가 user_stop 을 지움 · 그 사이 두 번째
    # 음성 요청이 같은 음성 lease 위로 겹쳐 옴. 두 번째가 STOP 기준 세대를 덮어쓰면 Sit 이 다시 나갔다.
    from types import SimpleNamespace
    from apps.server.fh_server import agent_voice as A
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    original, box = A.take_voice, {}

    async def take_then_stop(realtime, r, peer, previous):
        lease = await original(realtime, r, peer, previous)
        if 'second' not in box:
            box['second'] = None
            realtime.apply(realtime.arbiter.stop(r, A.voice_actor(r)))
            realtime.arbiter.robot(r).user_stop = False
            box['second'] = await A.posture(realtime, r, peer, SimpleNamespace(command='sit', transcript='앉아'), previous)
        return lease
    monkeypatch.setattr(A, 'take_voice', take_then_stop)
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        thread, out = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        try:
            frame = _pump(ag, idle, 'action', total=3)
        except AssertionError:
            frame = None
        thread.join(10)
        assert frame is None
        assert box['second'].delivered is False and box['second'].reason == 'latched'
        assert out['r'].json() == {'delivered': False, 'reason': 'latched'}


def test_app_stop_then_stale_unlatched_report_then_new_voice_lease_sends_no_sit(client, seeded, rt):
    # Codex 23:34 재검증 (2): 앱 STOP 뒤 STOP 전 세대의 latched False 가 다시 와도 사람 STOP 은 남는다 (MEMORY 11/30 23:15).
    # 지워지면 새 음성 lease 가 잡혀 Sit 이 나갔다.
    import time
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    stale = _state(4, 0, False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(stale)
        assert reply(ws, send(ws, 'stop', rid))['ok']
        _pump(ag, stale, 'stop', lambda x: x.get('cause') == 'user_stop', total=2)
        for _ in range(5):   # STOP 을 받기 전에 보낸 옛 보고가 늦게 들어옴
            ag.send_json(stale)
            time.sleep(0.05)
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        try:
            frame = _pump(ag, stale, 'action', total=3)
        except AssertionError:
            frame = None
        thread.join(10)
        assert frame is None
        assert box['r'].json() == {'delivered': False, 'reason': 'latched'}
        assert rt.arbiter.robot(rid).user_stop is True
        # 사람이 「조종 시작」 으로 풀지 않았으면 새 세대의 풀린 보고로도 지워지지 않는다 (풀림은 test_leases)
        for _ in range(5):
            ag.send_json(_state(5, 0, False))
            time.sleep(0.05)
        assert rt.arbiter.robot(rid).user_stop is True


def test_overlapping_voice_request_gives_lease_back_to_the_screen(client, seeded, rt):
    # Codex 23:34 재검증 (3): 첫 Sit 이 도는 동안 두 번째 Sit 이 오고 에이전트가 BUSY 로 거절하면, 두 번째가 음성을
    # 돌려줄 대상으로 기억해 lease 를 비웠다. 음성은 명령 동안만 빌리고 원래 화면에 돌려준다 (팀장 12/04).
    import time
    from .test_realtime import receive, screen, take
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as holder:
        take(holder, ag, rid)
        person = rt.arbiter.robot(rid).holder.actor
        ag.send_json(idle)
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        first = _pump(ag, idle, 'action')
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert rt.arbiter.robot(rid).holder.actor != person
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        second = _pump(ag, idle, 'action', lambda x: x['request_id'] != first['request_id'])
        thread.join(10)
        busy = dict(idle, action_result={'request_id': second['request_id'], 'action': 'Sit', 'status': 'REJECTED',
                                         'code': 'BUSY', 'sdk_code': None, 'mode': None, 'enabled': None})
        # Codex 23:56 재검증 (2): 두 번째만 거절. 첫 Sit 이 도는 동안 lease 를 비우지 않는다 (비우면 에이전트가 첫 동작을
        # LEASE_CHANGED 로 끊는다)
        running = dict(busy, action_result=dict(busy['action_result'], request_id=first['request_id'], status='RUNNING', code='OK'))
        for _ in range(6):   # 에이전트가 두 번째를 BUSY 로 알림 (서버가 그 끝을 읽게)
            ag.send_json(busy)
            time.sleep(0.1)
        try:
            early = _pump(ag, running, 'lease', total=1.5)
        except AssertionError:
            early = None
        assert early is None
        assert rt.arbiter.robot(rid).holder.actor != person
        done = dict(running, action_result=dict(running['action_result'], status='SUCCEEDED'))
        back = _pump(ag, done, 'lease', lambda x: x.get('lease_id') is not None, total=5)   # 첫 Sit 이 끝나면 화면에 돌려줌
        assert back['lease_id'] is not None
        assert rt.arbiter.robot(rid).holder.actor == person


def test_app_stop_survives_unlatched_reconnect_hello_and_voice_sends_no_sit(client, seeded, rt):
    # Codex 23:56 재검증 (1): 앱 STOP 뒤 에이전트가 다시 붙으며 latched False hello (세대 1) 와 같은 세대의 풀린 보고를
    # 보내면 화면 unlock 없이 user_stop 이 지워져 새 음성 lease 가 Sit 을 보냈다. 사람 STOP 은 사람만 푼다.
    import time
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    idle = _state(4, 0, False)
    with screen(client, app_token(client)) as ws:
        with agent(client, seeded) as ag:
            ag.send_json(idle)
            assert reply(ws, send(ws, 'stop', rid))['ok']
            _pump(ag, idle, 'stop', lambda x: x.get('cause') == 'user_stop', total=2)
        assert rt.arbiter.robot(rid).user_stop is True
        unlatched = _state(1, 0, False)
        with agent(client, seeded, latched=False, stop_gen=1) as ag:
            for _ in range(5):
                ag.send_json(unlatched)
                time.sleep(0.05)
            thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
            try:
                frame = _pump(ag, unlatched, 'action', total=3)
            except AssertionError:
                frame = None
            thread.join(10)
            assert frame is None
            assert box['r'].json() == {'delivered': False, 'reason': 'latched'}
            assert rt.arbiter.robot(rid).user_stop is True



@pytest.mark.parametrize('remote_gen', [4, 5, 9])
def test_remote_hold_never_releases_app_stop(client, seeded, rt, remote_gen):
    # 팀장 11/30 23:15 「손에 쥔 리모컨은 앱 잠금 중에도 이긴다」 는 리모컨이 몸을 움직인다는 뜻이지 앱 STOP 을 푼다는 뜻이
    # 아니다 (mai 00:47). Codex 00:21 · 00:42 재검증: 리모컨 쥠 뒤 옛 세대 (4) · 같은 세대 (5) · 서버가 모르는 새 세대 (9,
    # STOP 확인 전) 의 비잠금 보고로 앱 STOP 이 지워져 음성 Sit 이 나갔다. 어떤 세대 보고로도 리모컨 쥠 · 놓음은 풀지 않는다.
    import time
    from .test_realtime import reply, screen, send
    rid = str(seeded['robots']['mine'])
    old = _state(4, 0, False)
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(old)
        assert reply(ws, send(ws, 'stop', rid))['ok']
        _pump(ag, old, 'stop', lambda x: x.get('cause') == 'user_stop', total=2)
        unlatched = _state(remote_gen, 0, False)
        for frame in (dict(unlatched, remote_held=True), dict(unlatched, remote_held=False), unlatched):
            for _ in range(4):   # 리모컨 쥠 · 놓음 · 그 뒤 비잠금 보고
                ag.send_json(frame)
                time.sleep(0.05)
        assert rt.arbiter.robot(rid).user_stop is True
        thread, box = _post_in_thread(client, seeded, {'command': 'sit', 'transcript': '앉아'})
        try:
            frame = _pump(ag, unlatched, 'action', total=3)
        except AssertionError:
            frame = None
        thread.join(10)
        assert frame is None and box['r'].json() == {'delivered': False, 'reason': 'latched'}
        assert rt.arbiter.robot(rid).user_stop is True


# Jetson 줄 (ae049a2c2) 에서 합침: 로봇 마이크 서버 받아쓰기의 깨움 이름 (Codex 7 · 8 차 P2)
def test_agent_voice_parses_after_the_wake_name(client, seeded, rt, monkeypatch):
    # Codex 7 차 P2: 이름 (별명) 에 명령 낱말이 있어도 이름을 뺀 뒤 명령을 고른다. 받아쓰기에 이름을 알려 준다.
    monkeypatch.setenv('FH_VOICE_WAKE_NAMES', '전진이')
    with agent(client, seeded):
        for text, command in (('헤이 전진이', None), ('헤이 전진이 멈춰', 'stop'), ('헤이 전진이 뒤로 가', 'back')):
            rt.voice = fake = Fake(text)
            body = C.VoiceResult.model_validate(post(client, bearer(seeded)).json())
            assert (body.transcript, body.command) == (text, command)
            assert '헤이 전진이.' in fake.prompt


def test_agent_voice_uses_the_robot_side_wake_names(client, seeded, rt):
    # Codex 8 차 P2: 로봇이 깨움에 쓰는 이름 (X-FH-Voice-Names) 으로 이름을 빼고 명령을 고른다.
    from urllib.parse import quote
    with agent(client, seeded):
        rt.voice = fake = Fake('헤이 전진이 뒤로 가')
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav', 'x-fh-voice-names': quote('전진이')})
        body = C.VoiceResult.model_validate(response.json())
        assert body.command == 'back' and '헤이 전진이.' in fake.prompt


# ---------------------------------------------------------------- 실기 설치 길 몸 명령 → 조종권 쥔 화면 하나 (11/30 app-lx 12:13)




# ---------------------------------------------------------------- 로봇 마이크 깨움 듣기 켜고 끄기 (팀장 12/07 13:07)

def real_robot(client, rid):
    from sqlalchemy.orm import Session as DBSession
    from apps.server.fh_server.models import Robot
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()


@contextmanager
def real_agent(client, rid):
    """실기 에이전트 연결 (agent() 도우미는 lease · ping 을 기다리며 앞 프레임을 버려서 따로)."""
    from .test_realtime import hello
    with client.websocket_connect('wss://testserver/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        yield ag


def test_robot_wake_is_off_by_default_sent_on_hello_and_set_only_for_a_connected_real_agent(client, seeded, rt):
    from .test_realtime import receive
    rid = seeded['robots']['mine']
    real_robot(client, rid)
    headers, url = app_token(client), f'/api/v1/robots/{rid}/voice/robot-wake'
    assert client.get(url).status_code == 401
    assert client.get(url, headers=headers).json() == {'enabled': False, 'available': False}
    assert client.put(url, headers=headers, json={'enabled': True}).json()['error']['code'] == 'ROBOT_WAKE_UNAVAILABLE'
    with real_agent(client, rid) as ag:
        assert receive(ag, 'voice.wake') == {'t': 'voice.wake', 'enabled': False}  # 기본 꺼짐을 붙을 때 내려 준다
        assert client.get(url, headers=headers).json() == {'enabled': False, 'available': True}
        assert client.put(url, headers=headers, json={'enabled': 'yes'}).status_code == 400
        assert client.put(url, headers=headers, json={'enabled': True}).json() == {'enabled': True, 'available': True}
        assert receive(ag, 'voice.wake') == {'t': 'voice.wake', 'enabled': True}
    assert client.get(url, headers=headers).json() == {'enabled': True, 'available': False}
    with real_agent(client, rid) as ag:
        assert receive(ag, 'voice.wake')['enabled'] is True  # 다시 붙어도 지금 값 (서버 메모리)
        assert client.put(url, headers=headers, json={'enabled': False}).json()['enabled'] is False
        assert receive(ag, 'voice.wake')['enabled'] is False


def test_robot_wake_is_gray_for_a_simulation_agent(client, seeded, rt):
    rid = seeded['robots']['mine']  # 시험 로봇은 시뮬: 로봇 마이크 없음 (화면은 회색)
    headers, url = app_token(client), f'/api/v1/robots/{rid}/voice/robot-wake'
    with agent(client, seeded):
        assert client.get(url, headers=headers).json() == {'enabled': False, 'available': False}
        assert client.put(url, headers=headers, json={'enabled': True}).status_code == 409
        assert rt.robot_wake == {}


def test_robot_wake_web_session_reads_without_csrf_and_writes_with_it(client, seeded, rt):
    # Codex 12/07 f53d 막음 1: 웹 공통 API 는 GET 에 X-FH-CSRF 를 붙이지 않는다. 조회는 CSRF 없이, 켬 · 끔은 CSRF 로.
    from .test_realtime import receive
    rid = seeded['robots']['mine']
    real_robot(client, rid)
    url = f'/api/v1/robots/{rid}/voice/robot-wake'
    login = client.post('/api/v1/auth/login', json={'username': 'one', 'password': 'fake-test-password', 'client': 'web'})
    csrf = {'x-fh-csrf': login.json()['csrf_token']}
    with real_agent(client, rid) as ag:
        assert receive(ag, 'voice.wake')['enabled'] is False
        assert client.get(url).json() == {'enabled': False, 'available': True}
        assert client.put(url, json={'enabled': True}).status_code == 403  # 바꾸기는 CSRF 필요
        assert rt.robot_wake.get(str(rid)) is None
        assert client.put(url, headers=csrf, json={'enabled': True}).json() == {'enabled': True, 'available': True}
        assert receive(ag, 'voice.wake')['enabled'] is True
        assert client.get(url).json() == {'enabled': True, 'available': True}
        assert client.put(url, headers=csrf, json={'enabled': False}).json()['enabled'] is False
        assert receive(ag, 'voice.wake')['enabled'] is False
        assert client.get(url).json() == {'enabled': False, 'available': True}
    client.post('/api/v1/auth/logout', headers=csrf)
    client.cookies.clear()
    assert client.get(url).status_code == 401
