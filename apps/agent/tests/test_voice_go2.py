"""A25 Go2 본체 마이크 · 스피커 길: 가짜 WebRTC (unitree_webrtc_connect 자리를 바꿔 끼움) 로 세 경우와 키 도구.

- 키 파일 없음 (· 권한 넓음 · 꼴 틀림): 붙어 보지도 않고 앱 소리로 (사건 VOICE_SOURCE no_key).
- 순정 앱 연결 중 (RobotBusyError): 앱 소리로 (busy), 순정 앱이 닫히면 다시 붙어 본체 소리로.
- 정상: 본체 소리 48 kHz → 16 kHz 로 깨우기 흐름 · 대답은 본체 스피커 통로 (48 kHz stereo) 로 · 닫으면 통로 끄고 끊음.
실기 연결은 미확인 (팀장 옆, STATUS-A25.md).
"""
import asyncio
import os
import sys
import threading
import types
import time

import numpy as np
import pytest

from test_voice_wake import FORWARD, Clock, LoopThread, NAMES, actor, fake_relay, h, quiet, scripted_local, tone  # noqa: F401
from foothold_agent.voice import go2_key, go2_webrtc
from foothold_agent.voice.go2_webrtc import Go2Audio, Go2Voice, classify, to16k
from foothold_agent.voice.runner import Runner
from foothold_agent.voice.wake import Flow
from foothold_agent.voice import sound

KEY = '0123456789abcdef' * 2  # 시험용 가짜 키


class RobotBusyError(RuntimeError):
    pass


class Frame:
    """aiortc AudioFrame 흉내: 48 kHz s16 stereo packed (1 x 표본*2)."""

    def __init__(self, mono16k):
        a = np.repeat(np.frombuffer(mono16k, dtype=np.int16), 3)
        self.data = np.stack([a, a], axis=1).reshape(1, -1)
        self.sample_rate = 48000
        self.layout = types.SimpleNamespace(channels=[0, 1])

    def to_ndarray(self):
        return self.data


class FakeRobot:
    """로봇 한 대. mode: 'busy' (순정 앱 붙음) · 'ok'. frames: 붙으면 보낼 16 kHz 소리. drop_after: 그만큼 보내고 끊김."""

    def __init__(self, mode='ok', frames=b'', drop_after=None):
        self.mode, self.frames, self.drop_after = mode, frames, drop_after
        self.offers, self.keys, self.switch, self.sent, self.disconnects = 0, [], [], [], 0
        self.sent_any = threading.Event()

    def modules(self):
        robot = self

        class Conn:
            def __init__(self, method, ip=None, aes_128_key=None):
                robot.keys.append(aes_128_key)
                self.isConnected = False
                self.callbacks = []
                self.pc = types.SimpleNamespace(addTrack=lambda track: None)
                self.audio = types.SimpleNamespace(add_track_callback=self.callbacks.append,
                                                   switchAudioChannel=self._switch)

            def _switch(self, on):
                robot.switch.append(on)
                if on:
                    asyncio.get_event_loop().create_task(self._stream())

            async def _stream(self):
                pcm = robot.frames
                for n, i in enumerate(range(0, len(pcm), 3200)):
                    if robot.drop_after is not None and n >= robot.drop_after:
                        self.isConnected = False
                        return
                    for cb in self.callbacks:
                        await cb(Frame(pcm[i:i + 3200]))
                    await asyncio.sleep(0)
                if robot.drop_after is not None:
                    self.isConnected = False

            async def connect(self):
                robot.offers += 1
                if robot.mode == 'busy':
                    raise RobotBusyError()
                self.isConnected = True

            async def disconnect(self):
                robot.disconnects += 1
                self.isConnected = False

        class Track:
            def enqueue_pcm(self, pcm):
                robot.sent.append(len(pcm))
                robot.sent_any.set()
                fut = asyncio.get_event_loop().create_future()
                fut.set_result(None)
                return fut

        driver = types.ModuleType('unitree_webrtc_connect.webrtc_driver')
        driver.UnitreeWebRTCConnection = Conn
        driver.WebRTCConnectionMethod = types.SimpleNamespace(LocalSTA='LocalSTA')
        audio = types.ModuleType('unitree_webrtc_connect.webrtc_audio')
        audio.QueuedAudioTrack = Track
        return {'unitree_webrtc_connect': types.ModuleType('unitree_webrtc_connect'),
                'unitree_webrtc_connect.webrtc_driver': driver, 'unitree_webrtc_connect.webrtc_audio': audio}


@pytest.fixture(autouse=True)
def inline_replies(monkeypatch):
    # 가짜 시계가 실제보다 빨리 가므로 대답은 그 자리에서 낸다 (스레드 대답은 test_voice_wake 의 따로 시험).
    monkeypatch.setattr(Runner, 'threaded_replies', False)


@pytest.fixture
def robot(monkeypatch):
    r = FakeRobot()
    for name, module in r.modules().items():
        monkeypatch.setitem(sys.modules, name, module)
    return r


@pytest.fixture
def key(tmp_path):
    path = tmp_path / 'private' / 'go2_aes.key'
    go2_key.write_key(str(path), KEY)
    return str(path)


def collect(voice, n):
    """chunks() 에서 n 조각을 받거나 끝날 때까지 (다른 스레드)."""
    got = []

    def run():
        for chunk in voice.chunks():
            got.append(chunk)
            if len(got) >= n:
                break
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return got, t


# ---------------------------------------------------------------- 키 파일 없음

@pytest.mark.parametrize('setup', ['missing', 'too_open', 'bad_format'])
def test_no_key_file_falls_back_to_app_sound_without_connecting(robot, tmp_path, setup):
    path = tmp_path / 'go2_aes.key'
    if setup == 'too_open':
        path.write_text(KEY + '\n')
        os.chmod(path, 0o644)
    elif setup == 'bad_format':
        path.write_text('not-a-key\n')
        os.chmod(path, 0o600)
    reports = []
    voice = Go2Voice('192.168.123.161', key_file=str(path), report=lambda *a: reports.append(a), retry_s={'no_key': 0.01})
    got, t = collect(voice, 1)
    deadline = threading.Event()
    deadline.wait(0.2)
    voice.close()
    t.join(2)
    assert reports == [('app', 'no_key')]  # 한 번만 알림 (다시 봐도 같으면 조용히)
    assert robot.offers == 0 and got == []
    voice.play(b'\0\0' * 100)  # 본체에 안 붙었으면 소리는 버림 (앱이 말함)
    assert robot.sent == []


def test_key_file_appears_later_then_go2_sound(robot, tmp_path):
    path = str(tmp_path / 'go2_aes.key')
    robot.frames = tone(0.5)
    reports = []
    voice = Go2Voice('ip', key_file=path, report=lambda *a: reports.append(a), retry_s={'no_key': 0.02})
    got, t = collect(voice, 3)
    threading.Event().wait(0.1)
    go2_key.write_key(path, KEY)  # 팀장이 가이드대로 키를 둠
    t.join(3)
    voice.close()
    assert reports == [('app', 'no_key'), ('go2', None)] and len(got) == 3


# ---------------------------------------------------------------- 순정 앱 연결 중

def test_official_app_connected_falls_back_then_recovers(robot, key):
    robot.mode = 'busy'
    robot.frames = tone(0.5)
    reports = []
    voice = Go2Voice('ip', key_file=key, report=lambda *a: reports.append(a), retry_s={'busy': 0.02})
    got, t = collect(voice, 2)
    threading.Event().wait(0.3)
    assert reports == [('app', 'busy')] and robot.offers >= 2 and got == []  # 다시 붙어 보지만 알림은 한 번
    assert robot.disconnects >= 1  # 거절된 반쪽 연결은 닫음
    voice.play(b'\0\0' * 100)
    assert robot.sent == []
    robot.mode = 'ok'  # 팀장이 순정 앱을 닫음
    t.join(3)
    voice.close()
    assert reports == [('app', 'busy'), ('go2', None)] and len(got) == 2


def test_connection_lost_reports_and_reconnects(robot, key):
    robot.frames = tone(1.0)
    robot.drop_after = 2
    reports = []
    voice = Go2Voice('ip', key_file=key, report=lambda *a: reports.append(a), retry_s={'lost': 0.01})
    got, t = collect(voice, 5)
    t.join(3)
    voice.close()
    assert reports[:3] == [('go2', None), ('app', 'lost'), ('go2', None)] and len(got) == 5


def test_classify_library_errors():
    names = {'RobotBusyError': 'busy', 'AesKeyRejectedError': 'key_rejected', 'AesKeyRequiredError': 'key_rejected',
             'LocalSignalingPortError': 'unreachable', 'NoSdpAnswerError': 'unreachable', 'Weird': 'error'}
    for name, code in names.items():
        assert classify(type(name, (RuntimeError,), {})()) == code
    assert classify(asyncio.TimeoutError()) == 'unreachable'
    assert classify(ValueError('aes_128_key is not valid hex')) == 'key_rejected'


# ---------------------------------------------------------------- 정상: 본체 마이크 → 깨움 → 본체 스피커 대답

def test_to16k_downmixes_48k_stereo():
    pcm = tone(0.1)
    out = np.frombuffer(to16k(Frame(pcm)), dtype=np.int16)
    assert len(out) == 1600 and np.array_equal(out, np.frombuffer(pcm, dtype=np.int16))


def test_go2_mic_wakes_and_answers_on_go2_speaker(robot, key, h):
    robot.frames = quiet(1) + tone(0.7) + quiet(0.8) + tone(0.6) + quiet(1)
    reports = []
    voice = Go2Voice('192.168.123.161', key_file=key, report=lambda *a: reports.append(a))
    clock = Clock()
    flow = Flow(scripted_local(['헤이 풋홀드']), NAMES, now=clock)
    relay = fake_relay([FORWARD])
    real_chunks = voice.chunks

    def chunks():  # 들은 만큼 시계가 가고, 녹음이 끝나면 멈춘다
        n = 0
        for chunk in real_chunks():
            clock.t += len(chunk) / 32000
            n += len(chunk)
            yield chunk
            if n >= len(robot.frames):
                if box['r'].worker is not None:  # 명령 스레드의 대답까지 본체로 나간 뒤 끝냄
                    box['r'].worker.join(10)
                return
    voice.chunks = chunks
    box = {}
    with LoopThread() as loop:
        r = box['r'] = Runner(voice, flow, relay, actor(h), loop, now=clock)
        r.run()  # 끝나면 io.close()
    assert robot.keys == [KEY]  # 파일의 키가 연결에 그대로 (값은 출력하지 않음)
    assert reports[0] == ('go2', None)
    assert [k for k, _ in r.log] == ['wake', 'command'] and r.log[-1][1] == 'done'
    assert len(relay.sent) == 1
    # 대답 둘 (깨움 · 한 일) 이 본체 스피커 통로로: 16 kHz mono → 48 kHz stereo 는 6 배
    wake_pcm = sound.Replies().pcm('wake')
    assert len(robot.sent) == 2 and robot.sent[0] == len(wake_pcm) * 6
    assert robot.switch[0] is True and robot.switch[-1] is False and robot.disconnects == 1


def test_go2audio_reports_busy_as_code(robot, key):
    robot.mode = 'busy'
    audio = Go2Audio('ip', key_file=key, connect_timeout_s=1)
    with pytest.raises(go2_webrtc.Go2AudioError) as error:
        list(audio.chunks())
    assert error.value.code == 'busy' and KEY not in str(error.value)


# ---------------------------------------------------------------- 앱에 보이는 줄 (사건)

def test_source_event_for_app(h):
    a = actor(h)
    a.source('app', 'busy')
    a.source('go2', None)
    events = [e['data'] for e in h.events if e.get('code') == 'VOICE_SOURCE']
    assert events[0]['source'] == 'app' and events[0]['why'] == 'busy'
    assert events[0]['reason'].startswith('순정 앱 연결 중이라 본체 소리를 못 씀') and '앱 마이크' in events[0]['reason']
    assert events[1]['source'] == 'go2' and '본체' in events[1]['reason']


def test_server_sentence_for_voice_source():
    pytest.importorskip('fh_server')
    from fh_server.event_messages import AGENT_CODES, TEMPLATES
    assert 'VOICE_SOURCE' in AGENT_CODES
    assert TEMPLATES['VOICE_SOURCE'].format(robot='Go2 X', reason='키 파일이 없어 본체 소리를 못 씀') == \
        'Go2 X 음성: 키 파일이 없어 본체 소리를 못 씀'


# ---------------------------------------------------------------- 대답 소리 파일 (TTS 로 미리 만든 말)

def test_replies_prefer_specific_then_general_then_chime(tmp_path):
    with open(tmp_path / 'done.wav', 'wb') as f:
        f.write(sound.to_wav(tone(0.2)))
    with open(tmp_path / 'done-forward.wav', 'wb') as f:
        f.write(sound.to_wav(tone(0.3)))
    r = sound.Replies(str(tmp_path))
    assert len(r.pcm('done-forward', 'done')) == len(tone(0.3))
    assert len(r.pcm('done-back', 'done')) == len(tone(0.2))
    assert r.pcm('held', 'refused') == sound.tones(*sound.CHIMES['refused'])
    assert r.pcm('../done', 'done') == r.pcm('done')  # 폴더 밖 이름은 무시


# ---------------------------------------------------------------- 키 도구 (값을 출력하지 않음)

class FakeCloud:
    class UnitreeCloudError(Exception):
        pass

    def __init__(self, devices):
        self.devices = devices

    def module(self):
        cloud = self

        class UnitreeCloud:
            def __init__(self, **kwargs):
                assert kwargs['device_type'] == 'Go2'

            def login_email(self, email, password):
                assert password == 'pw'

            def list_devices(self):
                return cloud.devices
        return types.SimpleNamespace(UnitreeCloud=UnitreeCloud, UnitreeCloudError=FakeCloud.UnitreeCloudError)


def device(sn, key):
    return types.SimpleNamespace(sn=sn, alias='우리 Go2', series='Go2', model='EDU', online=True, key=key,
                                 raw={'sn': sn, 'key': key, 'gcm_key': '', 'packageVersion': '1.1.15', 'iccid': 'SECRETISH'})


def test_key_tool_list_and_save_never_print_key(monkeypatch, tmp_path, capsys):
    cloud = FakeCloud([device('B42D0000TEST0001', KEY)])
    monkeypatch.setattr(go2_key, 'load_cloud', cloud.module)
    monkeypatch.setattr(go2_key.getpass, 'getpass', lambda prompt: 'pw')
    assert go2_key.main(['list', '--email', 'a@b.c', '--fields']) == 0
    listed = capsys.readouterr().out
    assert 'gcm_key(빔) · iccid(값) · key(값) · packageVersion(값) · sn(값)' in listed and 'packageVersion 1.1.15' in listed
    assert 'SECRETISH' not in listed and 'B42D0000TEST0001' in listed and '키 있음' in listed
    assert KEY not in listed
    out = tmp_path / 'private' / 'go2_aes.key'
    assert go2_key.main(['save', '--email', 'a@b.c', '--sn', 'B42D0000TEST0001', '--out', str(out)]) == 0
    assert go2_key.main(['check', str(out)]) == 0
    printed = capsys.readouterr()
    assert KEY not in printed.out + printed.err
    assert '저장함' in printed.out
    assert oct(os.stat(out).st_mode & 0o777) == '0o600' and out.read_text().strip() == KEY
    assert go2_key.main(['save', '--email', 'a@b.c', '--sn', 'NOPE', '--out', str(out)]) == 1


def test_key_tool_env_line_save_check_never_print(monkeypatch, tmp_path, capsys):
    env = tmp_path / 'foothold.env'
    env.write_text('A=1\nGO2_SN=B42D0000TEST0001\n')
    os.chmod(env, 0o600)
    cloud = FakeCloud([device('B42D0000TEST0001', KEY)])
    monkeypatch.setattr(go2_key, 'load_cloud', cloud.module)
    monkeypatch.setattr(go2_key.getpass, 'getpass', lambda prompt: 'pw')
    assert go2_key.main(['save', '--email', 'a@b.c', '--sn', 'B42D0000TEST0001', '--env', str(env)]) == 0
    assert go2_key.main(['check', '--env', str(env)]) == 0
    printed = capsys.readouterr()
    assert KEY not in printed.out + printed.err and '있음 (길이 32)' in printed.out
    lines = env.read_text().splitlines()
    assert lines[:2] == ['A=1', 'GO2_SN=B42D0000TEST0001'] and lines[2] == 'GO2_WEBRTC_AES_KEY=' + KEY
    assert oct(os.stat(env).st_mode & 0o777) == '0o600'
    assert [p.name for p in tmp_path.iterdir() if '.bak-' in p.name]  # 고치기 전 백업
    go2_key.env_set(str(env), 'f' * 32)  # 같은 줄을 바꿈 (둘이 되지 않음)
    assert env.read_text().count('GO2_WEBRTC_AES_KEY=') == 1


class FakeSsh:
    """ssh 흉내: 원격 파일 하나 (값 + 줄바꿈)."""

    def __init__(self, remote=None):
        self.remote, self.commands = remote, []

    def __call__(self, argv, input=None, capture_output=True, timeout=30):
        import hashlib
        command = argv[-1]
        self.commands.append(command)
        assert KEY not in command  # 키는 명령 줄에 안 씀
        out, code = b'', 0
        if 'cat >' in command:
            self.remote = input
        elif command.startswith('test '):
            out, code = (self.remote, 0) if self.remote else (b'', 1)
        elif command.startswith('sha256sum'):
            out = (hashlib.sha256(self.remote).hexdigest() + '  -\n').encode() if self.remote else b''
        return types.SimpleNamespace(returncode=code, stdout=out, stderr=b'')


def test_key_sync_env_to_jetson_and_back(tmp_path):
    env = tmp_path / 'foothold.env'
    env.write_text(f'GO2_WEBRTC_AES_KEY={KEY}\n')
    fake = FakeSsh()
    code, said = go2_key.sync(str(env), 'nvidia@jetson', run=fake)
    assert code == 0 and '같음' in said and fake.remote == (KEY + '\n').encode() and KEY not in said
    env2 = tmp_path / 'other.env'
    env2.write_text('X=1\n')
    code, said = go2_key.sync(str(env2), 'nvidia@jetson', run=fake)
    assert code == 0 and 'Jetson → foothold.env' in said and go2_key.env_get(str(env2)) == KEY
    upper = FakeSsh((KEY.upper() + '\n').encode())  # Jetson 파일이 대문자여도 같음으로 (Codex 재검토)
    code, said = go2_key.sync(str(tmp_path / 'up.env'), 'h', run=upper)
    assert code == 0 and '같음' in said and go2_key.env_get(str(tmp_path / 'up.env')) == KEY
    code, said = go2_key.sync(str(tmp_path / 'none.env'), 'h', run=FakeSsh())
    assert code == 1 and '양쪽 다 키 없음' in said


def test_key_check_needs_a_target():
    with pytest.raises(SystemExit) as error:
        go2_key.main(['check'])
    assert error.value.code == 2


def test_key_check_env_rejects_readable_file(tmp_path, capsys):
    env = tmp_path / 'foothold.env'
    env.write_text(f'GO2_WEBRTC_AES_KEY={KEY}\n')
    os.chmod(env, 0o644)
    assert go2_key.main(['check', '--env', str(env)]) == 1
    assert '600' in capsys.readouterr().out


def test_key_sync_pull_without_trailing_newline(tmp_path):
    fake = FakeSsh(KEY.encode())  # 끝 줄바꿈 없는 Jetson 파일
    code, said = go2_key.sync(str(tmp_path / 'a.env'), 'h', run=fake)
    assert code == 0 and '같음' in said


def test_key_env_duplicate_lines_refused(tmp_path):
    env = tmp_path / 'foothold.env'
    env.write_text(f'GO2_WEBRTC_AES_KEY={KEY}\nGO2_WEBRTC_AES_KEY={"e" * 32}\n')
    os.chmod(env, 0o600)
    fake = FakeSsh()
    code, said = go2_key.sync(str(env), 'h', run=fake)
    assert code == 1 and '둘 이상' in said and fake.commands == []  # Jetson 은 건드리지 않음
    assert go2_key.main(['check', '--env', str(env)]) == 1


def test_key_sync_pull_leaves_env_alone_when_remote_changes(tmp_path):
    class Changing(FakeSsh):
        def __call__(self, argv, **kw):
            out = super().__call__(argv, **kw)
            if argv[-1].startswith('test '):
                self.remote = ('e' * 32 + '\n').encode()  # 읽은 직후 바뀜
            return out
    env = tmp_path / 'a.env'
    env.write_text('X=1\n')
    code, said = go2_key.sync(str(env), 'h', run=Changing((KEY + '\n').encode()))
    assert code == 1 and env.read_text() == 'X=1\n'


@pytest.mark.parametrize('line', [f'export GO2_WEBRTC_AES_KEY={KEY}', f'  GO2_WEBRTC_AES_KEY={KEY}', f'GO2_WEBRTC_AES_KEY = {KEY}'])
def test_key_env_shell_style_line_refused(tmp_path, line):
    # Codex 4 차 P2: export · 들여쓴 줄을 「없음」 으로 보고 Jetson 키를 끌어와 두 번째 줄을 더하면 안 된다.
    env = tmp_path / 'foothold.env'
    env.write_text('X=1\n' + line + '\n')
    os.chmod(env, 0o600)
    fake = FakeSsh((('e' * 32) + '\n').encode())
    code, said = go2_key.sync(str(env), 'h', run=fake)
    assert code == 1 and 'export' in said and KEY not in said and fake.commands == []
    assert env.read_text() == 'X=1\n' + line + '\n'
    with pytest.raises(go2_key.DuplicateKey):
        go2_key.env_set(str(env), 'e' * 32)


def test_key_env_not_written_inside_a_repo_unless_ignored(tmp_path):
    # Codex 4 차 P2: 저장소 안의 무시되지 않은 파일 (other.env) 에는 키를 쓰지 않는다. 저장소 밖 · .gitignore 에 걸린 파일은 쓴다.
    import subprocess
    repo = tmp_path / 'repo'
    repo.mkdir()
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    (repo / '.gitignore').write_text('foothold.env\n')
    with pytest.raises(go2_key.RepoPath):
        go2_key.env_set(str(repo / 'other.env'), KEY)
    assert not (repo / 'other.env').exists()
    code, said = go2_key.sync(str(repo / 'other.env'), 'h', run=FakeSsh((KEY + '\n').encode()))
    assert code == 1 and 'git' in said and not (repo / 'other.env').exists()
    # Codex 16 차 P3: 바꿔 넣기 전 임시 파일 (foothold.env.tmp-*) 도 무시돼야 쓴다. 거절하면 아무것도 남기지 않는다.
    with pytest.raises(go2_key.RepoPath):
        go2_key.env_set(str(repo / 'foothold.env'), KEY)
    assert sorted(p.name for p in repo.iterdir()) == ['.git', '.gitignore']
    (repo / '.gitignore').write_text('foothold.env\nfoothold.env.tmp-*\n')
    go2_key.env_set(str(repo / 'foothold.env'), KEY)  # 처음 쓰기: 백업 없음
    assert go2_key.env_get(str(repo / 'foothold.env')) == KEY
    # Codex 5 차 P2: 두 번째 쓰기는 옛 키를 .bak-HHMM 에 남기므로, 백업이 무시되지 않으면 쓰지 않는다.
    with pytest.raises(go2_key.RepoPath):
        go2_key.env_set(str(repo / 'foothold.env'), 'e' * 32)
    assert go2_key.env_get(str(repo / 'foothold.env')) == KEY and not list(repo.glob('*.bak-*'))
    (repo / '.gitignore').write_text('foothold.env\nfoothold.env.*\n')
    go2_key.env_set(str(repo / 'foothold.env'), 'e' * 32)
    assert go2_key.env_get(str(repo / 'foothold.env')) == 'e' * 32


def test_private_write_leaves_no_temp_file_on_failure(tmp_path, monkeypatch):
    # Codex 6 차 P2: 키가 든 임시 파일이 실패 뒤 남지 않는다 (O_EXCL · 600).
    target = tmp_path / 'foothold.env'
    monkeypatch.setattr(go2_key.os, 'fsync', lambda fd: (_ for _ in ()).throw(OSError('disk')))
    with pytest.raises(OSError):
        go2_key.write_text(str(target), 'GO2_WEBRTC_AES_KEY=' + KEY + '\n')
    assert list(tmp_path.iterdir()) == []


def test_key_env_behind_a_symlinked_folder_is_still_checked(tmp_path):
    # Codex 10 차 P2: 저장소 안 폴더를 이어 붙인 (symlink) 길로 불러도 저장소 안으로 보고 쓰지 않는다.
    import subprocess
    repo = tmp_path / 'repo'
    (repo / 'conf').mkdir(parents=True)
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    link = tmp_path / 'outside'
    link.symlink_to(repo / 'conf')
    with pytest.raises(go2_key.RepoPath):
        go2_key.env_set(str(link / 'foothold.env'), KEY)
    assert not (repo / 'conf' / 'foothold.env').exists()


def test_key_env_symlink_file_is_refused(tmp_path):
    # Codex 11 차 P2: 바꿔 넣기는 symlink 자리를 보통 파일로 덮으므로, 이어 붙인 파일에는 쓰지 않는다.
    target = tmp_path / 'real.env'
    target.write_text('')
    link = tmp_path / 'foothold.env'
    link.symlink_to(target)
    with pytest.raises(go2_key.RepoPath):
        go2_key.env_set(str(link), KEY)
    assert link.is_symlink() and target.read_text() == ''


def test_git_check_that_cannot_answer_refuses_the_write(tmp_path):
    # Codex 14 차 P2: git 이 답을 못 하면 (시간 넘김 · 소유자 거절) 키를 쓰지 않는다. 저장소 아님만 안전.
    import subprocess
    from types import SimpleNamespace

    def timeout(*a, **k):
        raise subprocess.TimeoutExpired('git', 10)
    assert go2_key.git_exposed(str(tmp_path / 'f.env'), run=timeout)
    dubious = lambda *a, **k: SimpleNamespace(returncode=128, stderr=b'fatal: detected dubious ownership in repository')
    assert go2_key.git_exposed(str(tmp_path / 'f.env'), run=dubious)
    plain = lambda *a, **k: SimpleNamespace(returncode=128, stderr=b'fatal: not a git repository (or any parent)')
    assert not go2_key.git_exposed(str(tmp_path / 'f.env'), run=plain)
    assert not go2_key.git_exposed(str(tmp_path / 'f.env'))  # 진짜 git: tmp 는 저장소 아님


def test_each_env_update_keeps_its_own_backup(tmp_path, monkeypatch):
    # Codex 15 차 P2: 같은 초에 두 번 고쳐도 백업을 건너뛰지 않는다.
    monkeypatch.setattr(go2_key.time, 'strftime', lambda fmt: '20261129-233000')
    env = tmp_path / 'foothold.env'
    env.write_text('A=1\n')
    go2_key.env_set(str(env), KEY)
    go2_key.env_set(str(env), 'e' * 32)
    backups = sorted(p.name for p in tmp_path.iterdir() if '.bak-' in p.name)
    assert backups == ['foothold.env.bak-20261129-233000', 'foothold.env.bak-20261129-233000-2']


def test_webrtc_chunks_carry_capture_marks(robot, key):
    # Codex 16 차 P1: go2webrtc 도 소리를 받은 순간의 세대 · 시각을 붙인다 (큐에 밀린 옛 말이 새 세대로 움직이지 않게).
    robot.frames = tone(0.5)
    gen = ['before']
    voice = Go2Voice('ip', key_file=key)
    voice.mark_fn = lambda: gen[0]
    seen = []
    for chunk in voice.chunks():
        seen.append((voice.last_marks, voice.last_at))
        gen[0] = 'after'  # 받은 뒤 세대가 바뀌어도 이미 받은 조각의 표시는 그대로
        if len(seen) >= 2:
            break
    voice.close()
    assert seen[0][0] == {'before'} and seen[0][1] is not None


def test_key_save_inside_a_repo_works_when_star_key_is_ignored(tmp_path):
    # Codex 18 차 P2: 「*.key」 로 무시된 키 파일은 임시 파일 이름도 .key 로 끝나 무시되므로 저장된다.
    import subprocess
    repo = tmp_path / 'repo'
    repo.mkdir()
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    (repo / '.gitignore').write_text('*.key\n')
    go2_key.write_key(str(repo / 'go2_aes.key'), KEY)
    assert (repo / 'go2_aes.key').read_text().strip() == KEY
    assert sorted(p.name for p in repo.iterdir()) == ['.git', '.gitignore', 'go2_aes.key']


def test_missing_git_inside_a_checkout_refuses_the_write(tmp_path, monkeypatch):
    # Codex 19 차 P2: git 이 없어도 위에 .git 이 있으면 모르는 것이므로 쓰지 않는다. .git 이 없으면 쓴다.
    def no_git(*a, **k):
        raise FileNotFoundError('git')
    (tmp_path / 'repo' / '.git').mkdir(parents=True)
    (tmp_path / 'repo' / 'conf').mkdir()
    assert go2_key.git_exposed(str(tmp_path / 'repo' / 'conf' / 'foothold.env'), run=no_git)
    (tmp_path / 'plain').mkdir()
    real = go2_key.os.path.lexists  # 이 기계는 /tmp/.git 이 있음: tmp_path 밖은 안 본다
    monkeypatch.setattr(go2_key.os.path, 'lexists', lambda p: str(p).startswith(str(tmp_path)) and real(p))
    assert not go2_key.git_exposed(str(tmp_path / 'plain' / 'foothold.env'), run=no_git)


def test_sync_to_jetson_refuses_a_remote_repo_path(tmp_path):
    # Codex 20 차 P2: Jetson 쪽 키 경로가 git 저장소 안이고 무시되지 않으면 (종료 3) 쓰지 않았다고 알린다.
    env = tmp_path / 'foothold.env'
    go2_key.env_set(str(env), KEY)

    class Refuse(FakeSsh):
        def __call__(self, argv, input=None, capture_output=True, timeout=30):
            from types import SimpleNamespace
            if 'check-ignore' in argv[-1]:
                self.commands.append(argv[-1])
                return SimpleNamespace(returncode=3, stdout=b'', stderr=b'')
            return super().__call__(argv, input, capture_output, timeout)
    fake = Refuse()
    code, said = go2_key.sync(str(env), 'h', run=fake)
    assert code == 1 and 'git' in said and fake.remote is None
    assert 'check-ignore -q' in fake.commands[0] and '.tmp-XXXXXX' in fake.commands[0]


def test_webrtc_full_queue_keeps_the_newest_audio_and_marks_the_gap():
    # Codex 21 차 P1: 큐가 차면 옛 조각을 버리고 새것 (멈춰) 을 넣는다. 꺼낼 때 순번이 빠졌으면 b'' 를 먼저.
    import queue as _q
    audio = Go2Audio.__new__(Go2Audio)
    audio.inbox, audio.error = _q.Queue(maxsize=2), None
    audio.ready = threading.Event()
    audio.ready.set()
    audio.connect_timeout_s, audio.last_marks, audio.last_at = 1, None, None
    for seq in (1, 2, 3):  # 3 을 넣을 때 1 을 버림 (on_frame 과 같은 꼴)
        item = (seq, 'g', 0.0, bytes([seq]) * 4)
        try:
            audio.inbox.put_nowait(item)
        except _q.Full:
            audio.inbox.get_nowait()
            audio.inbox.put_nowait(item)
    audio.inbox.maxsize = 10
    audio.inbox.put_nowait((5, 'g', 0.0, b'\5' * 4))  # 4 가 빠짐
    audio.inbox.put_nowait(None)
    assert list(audio.chunks()) == [b'\2' * 4, b'\3' * 4, b'', b'\5' * 4]


def test_alsa_eof_does_not_block_on_a_full_queue(monkeypatch):
    # Codex 23 차 P3: 큐가 가득 찬 채 arecord 가 끝나도 읽는 스레드가 끝 표시를 넣고 끝난다 (막히지 않음).
    import io as _io
    import queue as _q
    from foothold_agent.voice import sound as S

    class Out(_io.RawIOBase):
        def __init__(self):
            self.n = 0

        def read(self, size=-1):
            self.n += 1
            return b'\0' * size if self.n <= 5 else b''

    class Proc:
        stdout = Out()
    alsa = S.Alsa()
    alsa.proc = Proc()
    q = _q.Queue(maxsize=2)
    t = threading.Thread(target=alsa._read, args=(q,), daemon=True)
    t.start()
    t.join(2)
    assert not t.is_alive() and q.get_nowait() is not None and q.get_nowait() is None


def test_sync_to_jetson_ignored_key_in_a_checkout_is_written(tmp_path):
    # Codex 24 차 P2: Jetson 쪽이 「*.key」 로 무시되는 checkout 이면 임시 파일도 .key 로 끝나 검사를 지나야 한다.
    import shutil
    import subprocess
    if not shutil.which('git'):
        pytest.skip('git 없음')
    repo = tmp_path / 'repo'
    repo.mkdir()
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    (repo / '.gitignore').write_text('*.key\n')
    env = tmp_path / 'foothold.env'
    go2_key.env_set(str(env), KEY)

    def local_ssh(argv, input=None, capture_output=True, timeout=30):
        return subprocess.run(['bash', '-c', argv[-1]], input=input, capture_output=True, timeout=timeout)
    remote = repo / 'keys' / 'go2.key'
    code, said = go2_key.sync(str(env), 'h', remote=str(remote), run=local_ssh)
    assert code == 0, said
    assert remote.read_text().strip() == KEY.lower()
    assert sorted(p.name for p in remote.parent.iterdir()) == ['go2.key']  # 임시 파일 안 남음


def test_alsa_play_serializes_and_reports_failure(monkeypatch):
    # Codex 24 차 P2: 대답 스레드와 명령 스레드가 함께 내도 aplay 는 하나씩 · 실패 (장치 바쁨) 는 알린다.
    from types import SimpleNamespace
    from foothold_agent.voice import sound as S
    active, peak = [0], [0]

    def fake_run(argv, **kw):
        active[0] += 1
        peak[0] = max(peak[0], active[0])
        time.sleep(0.05)
        active[0] -= 1
        return SimpleNamespace(returncode=fake_run.code)
    fake_run.code = 0
    monkeypatch.setattr(S.subprocess, 'run', fake_run)
    alsa = S.Alsa()
    threads = [threading.Thread(target=alsa.play, args=(b'\0' * 320,)) for _ in range(3)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert peak[0] == 1
    fake_run.code = 1
    with pytest.raises(OSError):
        alsa.play(b'\0' * 320)


def test_sync_to_jetson_relative_remote_path_checks_the_real_paths(tmp_path):
    # Codex 25 차 P2: 상대 경로 (repo/keys/go2.key) 도 실제 받는 파일 · 임시 파일을 검사한다 (git -C 가 다시 풀지 않게).
    import shutil
    import subprocess
    if not shutil.which('git'):
        pytest.skip('git 없음')
    repo = tmp_path / 'repo'
    (repo / 'keys').mkdir(parents=True)
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    (repo / '.gitignore').write_text('keys/*.key\n')  # keys 아래만 무시: keys 에서 다시 풀면 keys/keys/... 로 틀림
    env = tmp_path / 'foothold.env'
    go2_key.env_set(str(env), KEY)

    def local_ssh(argv, input=None, capture_output=True, timeout=30):
        return subprocess.run(['bash', '-c', argv[-1]], input=input, capture_output=True, timeout=timeout, cwd=tmp_path)
    code, said = go2_key.sync(str(env), 'h', remote='repo/keys/go2.key', run=local_ssh)
    assert code == 0, said
    assert (repo / 'keys' / 'go2.key').read_text().strip() == KEY.lower()
    (repo / '.gitignore').write_text('')  # 무시 안 됨: 거절
    (repo / 'keys' / 'go2.key').unlink()
    code, said = go2_key.sync(str(env), 'h', remote='repo/keys/go2.key', run=local_ssh)
    assert code == 1 and 'git' in said and not (repo / 'keys' / 'go2.key').exists()


def test_go2voice_marks_a_gap_between_connections(robot, key):
    # Codex 27 차 P1: WebRTC 가 다시 붙으면 앞 연결의 반쯤 들은 말을 잇지 않게 b'' 를 낸다.
    robot.frames = tone(1.0)
    robot.drop_after = 2
    voice = Go2Voice('ip', key_file=key, retry_s={'lost': 0.01})
    got, t = collect(voice, 6)
    t.join(3)
    voice.close()
    assert b'' in got[2:]


def test_sync_to_jetson_refuses_a_directory_destination(tmp_path):
    # Codex 27 차 P2: --remote 가 폴더면 그 안에 키를 두지 않고 거절한다.
    import subprocess
    env = tmp_path / 'foothold.env'
    go2_key.env_set(str(env), KEY)
    (tmp_path / 'd').mkdir()

    def local_ssh(argv, input=None, capture_output=True, timeout=30):
        return subprocess.run(['bash', '-c', argv[-1]], input=input, capture_output=True, timeout=timeout, cwd=tmp_path)
    code, said = go2_key.sync(str(env), 'h', remote=str(tmp_path / 'd'), run=local_ssh)
    assert code == 1 and list((tmp_path / 'd').iterdir()) == []


def test_go2voice_marks_the_gap_when_the_connection_drops(robot, key):
    # Codex 31 차 P1: 연결이 끊긴 그 자리에서 바로 b'' (다음 연결을 기다리지 않음).
    robot.frames = tone(1.0)
    robot.drop_after = 2
    voice = Go2Voice('ip', key_file=key, retry_s={'lost': 30.0})
    got, t = collect(voice, 3)
    t.join(2)
    voice.close()
    assert b'' in got


def test_dds_close_waits_for_the_megaphone_exit():
    # Codex 31 차 P2: 대답을 내는 중에 닫으면 EXIT 를 보낼 때까지 (기한 안에서) 기다린다.
    from foothold_agent.voice.go2_dds import Go2Dds
    dds = Go2Dds.__new__(Go2Dds)
    dds.closed, dds.sub = threading.Event(), None
    dds.hub = types.SimpleNamespace(lock=threading.Lock())
    dds.hub.lock.acquire()
    threading.Timer(0.2, dds.hub.lock.release).start()
    t0 = time.monotonic()
    dds.close()
    assert time.monotonic() - t0 >= 0.15


def test_runner_hears_webrtc_loss_before_teardown(h):
    # Codex 32 차 P1: WebRTC 가 끊김을 알면 (정리 · 큐를 기다리지 않고) 바로 받아쓰는 중인 움직임을 버린다.
    from test_voice_wake import make_runner
    from foothold_agent.voice.runner import Runner
    relay = fake_relay([])
    io, clock, flow, a = make_runner(h, scripted_local([]), relay)
    io.loss_fn = None
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        before = r.mic_gap
        io.loss_fn()
    assert r.mic_gap == before + 1


def test_dds_short_dropout_splits_the_utterance():
    # Codex 32 차 P2: 3 s 보다 짧아도 조각 사이가 비면 (1.46 s) 앞뒤를 한 말로 잇지 않는다.
    from foothold_agent.voice.go2_dds import Go2Dds
    clock = [0.0]
    dds = Go2Dds(open_dds=lambda nic: (None, lambda cb: object()), decoder=lambda: types.SimpleNamespace(decode=lambda p: b'\1\0' * 320),
                 now=lambda: clock[0])
    dds.hub = None
    for i in range(10):
        clock[0] = i * 0.02 + (1.46 if i >= 5 else 0.0)
        dds._on_packet(b'x')
    dds.closed_after = None
    got = []
    for chunk in dds.chunks():
        got.append(chunk)
        if len(got) >= 2 or dds.q.empty():
            break
    assert b'' in got


def test_git_check_ignores_inherited_git_dir(tmp_path, monkeypatch):
    # Codex 32 차 P2: 남은 GIT_DIR 이 있어도 실제 checkout 을 본다 (「저장소 아님」 으로 지나치지 않음).
    import shutil
    import subprocess
    if not shutil.which('git'):
        pytest.skip('git 없음')
    repo = tmp_path / 'repo'
    repo.mkdir()
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    monkeypatch.setenv('GIT_DIR', str(tmp_path / 'nowhere'))
    assert go2_key.git_exposed(str(repo / 'foothold.env')) is True


def test_dds_refuses_playback_after_close():
    # Codex 32 차 P2: 닫은 뒤에는 새 대답이 megaphone 에 들어가지 않는다.
    from foothold_agent.voice.go2_dds import Hub
    calls = []
    hub = Hub(types.SimpleNamespace(_Call=lambda api, p: (calls.append(api), (0, ''))[1]), sleep=lambda s: None)
    hub.close()
    with pytest.raises(ConnectionError):
        hub.play(b'\0\0' * 10)
    assert calls == []


def test_fuzzy_greeting_does_not_eat_a_leading_stop():
    # Codex 33 차 P1: 문턱 0.5 · 별명 「해이」 에서 「정지해요, 앞으로 가」 는 정지 (흐린 인사로 정지 말을 먹지 않음).
    from foothold_agent.voice.wake import match, stop_in_follow_up
    assert match('정지해요, 앞으로 가', ['해이'], 0.5) is None
    assert stop_in_follow_up('정지해요, 앞으로 가', ['해이'], 0.5)


def test_dds_watchdog_reports_silence_while_the_consumer_is_busy():
    # Codex 33 차 P1: 꺼내는 쪽이 받아쓰기로 막혀 있어도 조각이 끊기면 loss_fn 을 부른다.
    from foothold_agent.voice.go2_dds import Go2Dds
    lost = threading.Event()
    dds = Go2Dds(open_dds=lambda nic: (None, lambda cb: object()), decoder=lambda: types.SimpleNamespace(decode=lambda p: b'\1\0' * 320),
                 silence_s=0.2)
    dds.loss_fn = lost.set
    dds._on_packet(b'x')
    try:
        assert lost.wait(2)
    finally:
        dds.close(timeout=0.1)


def test_dds_close_cancels_a_long_reply():
    # Codex 33 차 P2: 긴 대답을 내는 중에 닫으면 기다림을 끊고 EXIT 를 보낸다.
    from foothold_agent.voice.go2_dds import EXIT, Hub
    calls = []
    hub = Hub(types.SimpleNamespace(_Call=lambda api, p: (calls.append(api), (0, ''))[1]))
    t = threading.Thread(target=lambda: hub.play(b'\0\0' * 16000 * 30))  # 30 s
    t.start()
    time.sleep(0.2)
    t0 = time.monotonic()
    hub.close(timeout=3)
    t.join(3)
    assert time.monotonic() - t0 < 2 and calls[-1] == EXIT


def test_separate_stop_sentence_is_not_eaten_by_an_alias():
    # Codex 34 차 P1: 별명 「정지봇」 + 「정지. 봇 앞으로 가」 는 정지 (문장 경계를 지킴).
    from foothold_agent.voice.wake import stop_said
    assert stop_said('정지. 봇 앞으로 가', ['정지봇'])
    assert not stop_said('정지봇 앞으로 가', ['정지봇'])


def test_dds_packet_gap_notifies_at_arrival():
    # Codex 34 차 P1: 조각 사이가 GAP_S 넘게 비면 받는 순간 loss_fn (꺼내는 쪽을 기다리지 않음).
    from foothold_agent.voice.go2_dds import GAP_S, Go2Dds
    clock = [0.0]
    lost = []
    dds = Go2Dds(open_dds=lambda nic: (None, lambda cb: object()), decoder=lambda: types.SimpleNamespace(decode=lambda p: b'\1\0' * 320),
                 now=lambda: clock[0], silence_s=100)
    dds.loss_fn = lambda: lost.append(1)
    dds._on_packet(b'x')
    clock[0] = GAP_S + 0.5
    dds._on_packet(b'x')
    dds.close(timeout=0.1)
    assert lost == [1]


def test_alsa_eof_notifies_loss():
    # Codex 34 차 P1: arecord 가 끝나면 읽는 스레드가 바로 loss_fn 을 부른다.
    import io as _io
    import queue as _q
    from foothold_agent.voice import sound as S
    alsa = S.Alsa()
    lost = []
    alsa.loss_fn = lambda: lost.append(1)
    alsa.proc = types.SimpleNamespace(stdout=_io.BytesIO(b''))
    alsa._read(_q.Queue(maxsize=4))
    assert lost == [1]


def test_default_go2_falls_back_to_webrtc_when_dds_is_missing(monkeypatch):
    # Codex 34 차 P2: 설정 없이 쓰던 WebRTC 설치: DDS 를 못 쓰면 WebRTC 로.
    from foothold_agent.voice import go2_dds, go2_webrtc, runner as R
    monkeypatch.setattr(go2_dds, 'sdk_open', lambda nic: (_ for _ in ()).throw(ImportError('unitree_sdk2py')))
    monkeypatch.setattr(go2_webrtc, 'Go2Voice', lambda ip, key_file=None, report=None: 'webrtc')
    io_ = R.make_io({})
    io_.prepare()
    assert io_.inner == 'webrtc'


def test_dds_undecodable_packets_count_as_silence():
    # Codex 35 차 P1: 조각은 오는데 풀리지 않으면 (빈 소리) 감시가 끊김으로 본다.
    from foothold_agent.voice.go2_dds import Go2Dds
    lost = threading.Event()
    dds = Go2Dds(open_dds=lambda nic: (None, lambda cb: object()), decoder=lambda: types.SimpleNamespace(decode=lambda p: b''),
                 silence_s=0.2)
    dds.loss_fn = lost.set
    stop = threading.Event()
    def feed():
        while not stop.is_set():
            dds._on_packet(b'x')
            time.sleep(0.02)
    feeder = threading.Thread(target=feed)
    feeder.start()
    try:
        assert lost.wait(1.0)  # 조각이 계속 오는 동안에
    finally:
        stop.set()
        feeder.join()
        dds.close(timeout=0.1)


def test_implicit_go2_without_mic_audio_falls_back_to_webrtc(monkeypatch):
    # Codex 35 차 P2: 설정 없는 설치: DDS 구독은 되었는데 소리가 안 오면 WebRTC 로.
    from foothold_agent.voice import go2_dds, go2_webrtc, runner as R
    monkeypatch.setattr(go2_dds, 'sdk_open', lambda nic: (types.SimpleNamespace(_Call=None, SetTimeout=None), lambda cb: object()))
    monkeypatch.setattr(go2_dds, 'Opus', lambda: types.SimpleNamespace(decode=lambda p: b''))
    monkeypatch.setattr(go2_webrtc, 'Go2Voice', lambda ip, key_file=None, report=None: 'webrtc')
    for env in ({}, {'FOOTHOLD_VOICE_IO': 'go2'}):  # 예전 go2 를 적어 둔 설치도 물러남 (Codex 36 차 P2)
        io_ = R.make_io({**env, 'FOOTHOLD_VOICE_DDS_PROBE_S': '0.2'})  # 고르기는 prepare (음성 스레드) 에서 (Codex 36 차 P2)
        io_.prepare()
        assert io_.inner == 'webrtc'


def test_dds_watchdog_invalidates_after_the_short_gap():
    # Codex 36 차 P1: 조각이 GAP_S 넘게 없으면 (다음 조각을 기다리지 않고) 감시가 바로 알린다.
    from foothold_agent.voice.go2_dds import Go2Dds
    lost = threading.Event()
    dds = Go2Dds(open_dds=lambda nic: (None, lambda cb: object()), decoder=lambda: types.SimpleNamespace(decode=lambda p: b'\1\0' * 320))
    dds.loss_fn = lost.set
    dds._on_packet(b'x')
    try:
        assert lost.wait(1.0)  # silence_s (3 s) 전에
    finally:
        dds.close(timeout=0.1)


def test_audio_from_before_mic_loss_is_stop_only(h):
    # Codex 37 차 P1: 끊김을 알린 뒤 꺼낸 옛 소리 (끊김 전에 받은 것) 는 정지만 본다.
    from test_voice_wake import make_runner
    from foothold_agent.voice.runner import Runner
    relay = fake_relay([FORWARD])
    io, clock, flow, a = make_runner(h, scripted_local(['헤이 풋홀드 앞으로 가']), relay)
    io.mark_fn = None
    with LoopThread() as loop:
        r = Runner(io, flow, relay, a, loop, now=clock)
        old = io.mark_fn()  # 끊김 전에 받은 조각의 세대
        r._mic_lost()
        io.last_marks = frozenset({old})
        for part in (quiet(1), tone(0.6), quiet(0.6)):
            for i in range(0, len(part), 3200):
                clock.t += 0.1
                r.feed(part[i:i + 3200])
        if r.worker is not None:
            r.worker.join(2)
    assert relay.sent == []


def test_bad_probe_timeout_does_not_leak_dds(monkeypatch):
    # Codex 37 차 P2: FOOTHOLD_VOICE_DDS_PROBE_S 가 틀리면 DDS 를 열기 전에 기본 (3 s) 으로.
    from foothold_agent.voice import runner as R
    assert R.probe_seconds({'FOOTHOLD_VOICE_DDS_PROBE_S': ''}) == 3.0
    assert R.probe_seconds({'FOOTHOLD_VOICE_DDS_PROBE_S': 'x'}) == 3.0
    assert R.probe_seconds({'FOOTHOLD_VOICE_DDS_PROBE_S': '0.5'}) == 0.5


def test_webrtc_gap_seen_when_frames_resume():
    # Codex 38 차 P1: 감시가 보기 전에 소리가 다시 와도 (580 ms 사이) 알리고 순번을 건너뛴다.
    audio = Go2Audio.__new__(Go2Audio)
    lost = []
    audio.loss_fn, audio.seq, audio.stall_told = lambda: lost.append(1), 5, False
    audio.frame_at = time.monotonic() - 0.58
    audio._stalled() if time.monotonic() - audio.frame_at > go2_webrtc.STALL_S and not audio.stall_told else None
    assert lost == [1] and audio.seq == 6


def test_alsa_stall_notifies_loss_without_eof():
    # Codex 40 차 P2: arecord 가 살아 있는데 소리를 안 내면 (읽기가 막힘) 감시가 loss_fn 을 부른다.
    from foothold_agent.voice import sound as S
    alsa = S.Alsa()
    lost = threading.Event()
    alsa.loss_fn = lost.set
    alsa.read_at = time.monotonic() - 1.0
    stop = threading.Event()
    threading.Thread(target=alsa._watch, args=(stop,), daemon=True).start()
    try:
        assert lost.wait(1.0)
    finally:
        stop.set()
