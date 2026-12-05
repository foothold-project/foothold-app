"""12/05 팀장 16:10 「설치하면 자동 시작 · 켜짐 인사 · 서버 등록까지」: 설치된 launch 가 만드는 환경 그대로 setup 을 띄워
켜짐 인사 1 번과 서버 hello 를 본다. 가짜 SDK (가짜 LowState · Sport) · 가짜 본체 스피커 · 가짜 서버 연결.

받아쓰기 모델: FH_TEST_WHISPER_MODEL 이 가리키는 폴더 (묶음 lock 과 같은 faster-whisper-small) 가 있고 faster_whisper 가
깔려 있으면 진짜 모델을 올린다 (깨끗한 venv 예행). 없으면 모델 없는 길 (알림 말만) 로 같은 것을 본다."""
import json
import os
from pathlib import Path
import sys
import threading
import time

import pytest

from foothold_agent.setup import runtime as setup_runtime
from foothold_agent.voice import runner as voice_runner, sound
from test_voice_setup import run_setup

INSTALLER = Path(__file__).resolve().parents[1]/'installer'
sys.path.insert(0, str(INSTALLER))
import install_jetson_bundle as installer  # noqa: E402

REPLIES = Path(__file__).resolve().parents[1]/'voice-replies'


def launch_env(tmp_path, monkeypatch, model):
    """설치된 ~/foothold-robot/launch.py 를 그대로 실행해 (execv 만 가로챔) 그 환경 · 인자를 받는다."""
    root = tmp_path/'foothold-robot'
    (root/'bundle/apps/agent').mkdir(parents=True)
    (root/'bundle/apps/agent/voice-replies').symlink_to(REPLIES)
    if model:
        (root/'bundle/models').mkdir()
        (root/'bundle/models/faster-whisper-small').symlink_to(model)
    (root/'connection.json').write_text(json.dumps(dict(server='https://example.invalid', nic='enP8p1s0', port=9539)))
    for key in [k for k in os.environ if k.startswith(('FOOTHOLD_VOICE_', 'FOOTHOLD_SETUP_VOICE', 'FH_RECORD'))] + [
            'FOOTHOLD_VOICE_NAME', 'FOOTHOLD_SETUP_VOICE', 'XDG_CACHE_HOME', 'FH_MAPPING_CACHE_DIR', 'FH_RECORD',
            'FH_GO2_MEDIA_WS']:
        monkeypatch.setenv(key, 'x')   # 기록해 두어 시험 뒤 되돌림
        monkeypatch.delenv(key)
    calls = []
    monkeypatch.setattr(os, 'execv', lambda exe, argv: calls.append(argv))
    exec(compile(installer.LAUNCHER, str(root/'launch.py'), 'exec'), {'__file__': str(root/'launch.py')})
    argv, = calls
    return root, argv


def real_model():
    folder = os.environ.get('FH_TEST_WHISPER_MODEL')
    if not folder or not (Path(folder)/'model.bin').is_file():
        return None
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        return None
    return Path(folder)


@pytest.mark.parametrize('with_model', [False, True], ids=['no-model', 'bundled-model'])
def test_installed_launch_boots_says_ready_once_and_sends_hello(tmp_path, monkeypatch, with_model):
    model = real_model() if with_model else None
    if with_model and model is None:
        pytest.skip('FH_TEST_WHISPER_MODEL + faster_whisper 없음 (깨끗한 venv 예행에서만)')
    root, argv = launch_env(tmp_path, monkeypatch, model)
    assert argv[argv.index('-m')+1] == 'foothold_agent.setup' and '--onboard' in argv and '--headless' in argv
    assert os.environ['FOOTHOLD_VOICE_NAME'] == '풋홀드' and os.environ['FOOTHOLD_SETUP_VOICE'] == '1'
    assert os.environ['FOOTHOLD_VOICE_WAKE_MODEL'] == str(root/'bundle/models/faster-whisper-small')
    monkeypatch.setenv('FOOTHOLD_VOICE_IO', 'spool')       # 본체 마이크 · 스피커 대신 가짜 (아래 make_io)
    monkeypatch.setenv('FOOTHOLD_VOICE_CPUS', '')          # 시험 PC 의 코어 묶기 · nice 는 하지 않음
    monkeypatch.setenv('FOOTHOLD_VOICE_NICE', '')
    monkeypatch.setenv('FOOTHOLD_VOICE_STT_CPUS', '')
    monkeypatch.setattr(voice_runner, 'READY_BOOT_DELAY_S', 0.0)
    loaded = []
    real_local = voice_runner.Local

    def local(*a, **k):
        loaded.append(real_local(*a, **k))   # 모델 폴더 확인 (model.bin 없으면 FileNotFoundError → 알림 말만)
        return loaded[-1]
    monkeypatch.setattr(voice_runner, 'Local', local)
    replies = sound.Replies(REPLIES)
    names = {len(replies.pcm('ready', chime=False)): 'ready'}
    played, closed = [], threading.Event()

    class Speaker:
        def chunks(self):
            while not closed.is_set():
                time.sleep(.05)
                yield sound.CUE_TICK

        def play(self, pcm):
            played.append(names.get(len(pcm), 'other'))

        def close(self):
            closed.set()
    monkeypatch.setattr(voice_runner, 'make_io', lambda env, report: Speaker())
    hellos = []
    real_connect = setup_runtime.GatedSession.connect

    def connect(self):
        effects = real_connect(self)
        hellos.append(effects.messages[0])
        return effects
    monkeypatch.setattr(setup_runtime.GatedSession, 'connect', connect)
    runners = []
    def check():
        end = time.monotonic() + 5
        while played != ['ready']:
            assert time.monotonic() < end, played
            time.sleep(.02)
    real_attach = voice_runner.attach

    def attach_real(*a, **k):
        runners.append(real_attach(*a, **k))
        return runners[-1]
    run_setup(monkeypatch, attach_real, check=check)
    hello, = hellos
    assert hello['t'] == 'hello' and hello['proto'] == 'fh-agent/2'
    assert hello.get('voice_reply_routing') is True        # 음성이 붙은 설치 길: 앱 대답 경로를 서버에 알림
    runner, = runners
    assert played == ['ready']                              # 켜짐 인사 1 번
    if model is None:
        assert runner.flow.local is voice_runner._deaf      # 모델이 없으면 알림 말만
    else:
        assert loaded and runner.flow.local is loaded[0]
        text = loaded[0](bytes(2 * 16000))                  # 묶음 모델을 실제로 올려 1 초 무음을 받아씀
        assert isinstance(text, str) and loaded[0].model is not None
