"""소리는 따로 실 (팀장 12/03 12:45 「음성 때문에 동작이 늦어질 이유가 없다」 · Codex 12:39 반려 1 · 3).
본체 스피커 (Hub.play) 가 소리 길이만큼 막아도 정지 · 명령 실행 · 마이크는 기다리지 않는다."""
import asyncio
import threading
import time
from types import SimpleNamespace

from foothold_agent.voice import sound
from foothold_agent.voice.runner import ACT, Runner
from foothold_agent.voice.wake import Flow

WAIT = 5.0


def tone(seconds):
    return b'\1\0' * int(16000 * seconds)


class BlockingIO:
    """play 가 풀어 줄 때까지 막는 본체 스피커 (Hub.play 의 소리 길이 + 여유 대기 흉내)."""

    def __init__(self, sizes):
        self.sizes, self.played, self.gate = sizes, [], threading.Event()
        self.started = threading.Event()
        self.fail = 0

    def play(self, pcm):
        self.started.set()
        assert self.gate.wait(WAIT)
        if self.fail:
            self.fail -= 1
            raise ConnectionError('audiohub upload 3104')
        self.played.append(self.sizes.get(len(pcm), len(pcm)))


class Actor:
    def __init__(self):
        self.state = dict(ready=True, policy=False, latch=False, cause=None, run=False)
        self.stops, self.executed = [], []

    def cues(self):
        return dict(self.state)

    def mark(self):
        return (1,)

    async def execute(self, msg, **_):
        self.executed.append(msg['command'])
        if msg['command'] == 'stop':
            self.stops.append(time.monotonic())
            return 'stopped'
        return msg.get('outcome', 'sent')


def rig(tmp_path, names, *, heard='풋홀드 멈춰', relay=None, **kw):
    sizes = {}
    for i, name in enumerate(names):  # 길이로 어느 파일인지 가린다
        pcm = tone(0.2 + i * 0.01)
        (tmp_path / f'{name}.wav').write_bytes(sound.to_wav(pcm))
        sizes[len(pcm)] = name
    for i, a in enumerate(names):  # 이은 소리 (못 함 + 까닭 · 하품 + 멘트)
        for j, b in enumerate(names):
            sizes.setdefault(len(tone(0.2 + i * 0.01)) + len(tone(0.2 + j * 0.01)), f'{a}+{b}')
    io, actor = BlockingIO(sizes), Actor()
    flow = Flow(lambda _: heard, ['풋홀드'], now=time.monotonic)
    r = Runner(io, flow, relay or (lambda wav: {'command': None}), actor, None, replies=sound.Replies(str(tmp_path)),
               speaker_thread=True, **kw)
    r._on_loop = asyncio.run
    r.segmenter = SimpleNamespace(speaking=False, feed=lambda chunk: [chunk] if chunk == b'\0\0' else [])
    return r, io, actor


def wait_for(cond):
    end = time.monotonic() + WAIT
    while not cond():
        assert time.monotonic() < end
        time.sleep(0.01)


def test_voice_stop_is_not_held_behind_a_refusal_announcement(tmp_path):
    """Codex 12:39 반려 1: 앉기 거절 말 (act-no + why-held) 을 내는 동안 들어온 「풋홀드 멈춰」 는 그 소리를 기다리지 않는다."""
    r, io, actor = rig(tmp_path, ['act-no', 'why-held', 'stopped'])
    r.ready_said, r.periodic_at = True, r.now()
    r.feed(sound.CUE_TICK)
    actor.state['action_result'] = ('req-1', 'Sit', 'REJECTED', 'NOT_AUTHORIZED')
    r.feed(sound.CUE_TICK)
    assert io.started.wait(WAIT)                    # 거절 말이 스피커에 들어가 막혀 있음
    r.feed(b'\0\0')                                 # 그 사이 정지 말
    assert len(actor.stops) == 1                    # 소리가 끝나기 전에 정지가 나감
    assert io.played == []
    io.gate.set()
    wait_for(lambda: io.played == ['act-no+why-held', 'stopped'])
    r.close()


def test_stop_drops_sounds_queued_before_it(tmp_path):
    r, io, actor = rig(tmp_path, ['act-sit', 'act-shake', 'stopped', 'ready'])
    r.ready_said, r.periodic_at = True, r.now()
    r.feed(sound.CUE_TICK)
    actor.state['action_result'] = ('req-1', 'Hello', 'RUNNING', 'SDK_ACCEPTED')
    r.feed(sound.CUE_TICK)
    assert io.started.wait(WAIT)
    actor.state['posture_result'] = ('req-2', 'Sit', 'RUNNING', 'STARTED')
    r.act_seen['posture_result'] = None
    r.feed(sound.CUE_TICK)                          # 앉기 말이 줄에 섬 (악수 말이 나는 중)
    r.feed(b'\0\0')                                 # 정지
    io.gate.set()
    wait_for(lambda: not r._speaking())
    assert io.played == ['act-shake', 'stopped']    # 정지 전에 줄 선 앉기 말은 정지 뒤에 나오지 않음
    r.close()


def test_user_stop_during_boot_greeting_wait_is_spoken(tmp_path):
    """Codex 12:39 반려 3: 켜짐 인사를 기다리는 (부팅 30 s) 동안 앱 STOP 잠김도 알린다."""
    t = [0.0]
    r, io, actor = rig(tmp_path, ['ready', 'cue-stop'], now=lambda: t[0], ready_delay_s=30.0)
    io.gate.set()
    r.feed(sound.CUE_TICK)
    t[0] = 25.0
    actor.state.update(latch=True, cause='user_stop')
    r.feed(sound.CUE_TICK)
    assert r.cue_log == ['stop'] and not r.ready_said
    for t[0] in (30.0, 31.0):
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
    assert r.cue_log == ['stop', 'ready'] and r.ready_said
    assert io.played == ['cue-stop', 'ready']
    r.close()


def test_greeting_refused_by_speaker_is_retried(tmp_path):
    t = [0.0]
    r, io, actor = rig(tmp_path, ['ready'], now=lambda: t[0])
    io.fail = 1
    io.gate.set()
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking() and not r.ready_inflight)
    assert not r.ready_said and io.played == []
    t[0] = 1.0
    r.feed(sound.CUE_TICK)                          # READY_RETRY_S 안: 아직
    assert r.cue_log == ['ready']
    t[0] = 4.0
    r.feed(sound.CUE_TICK)
    wait_for(lambda: r.ready_said)
    assert io.played == ['ready']
    r.close()


def test_command_starts_without_waiting_for_the_acknowledgement(tmp_path):
    """팀장 12/03 12:45: 「알아들었습니다, 앞으로 가겠습니다」 는 받은 순간, 동작은 그 소리를 기다리지 않고 바로."""
    r, io, actor = rig(tmp_path, ['ack-forward', 'ack', 'sent', 'no_lease'],
                       relay=lambda wav: {'command': 'forward', 'transcript': '앞으로 가'})
    assert r.handle(b'\0\0') == 'sent'
    assert actor.executed == ['forward']            # 알아들음 소리가 아직 막혀 있는데 실행됨
    io.gate.set()
    wait_for(lambda: not r._speaking())
    assert io.played == ['ack-forward']             # 화면으로 보냄은 알아들음이 대신 (겹쳐 말하지 않음)
    r.close()


def test_posture_command_says_only_understood_and_refusal_follows(tmp_path):
    r, io, actor = rig(tmp_path, ['ack', 'no_lease'],
                       relay=lambda wav: {'command': 'sit', 'transcript': '앉아', 'outcome': 'no_lease'})
    io.gate.set()
    assert r.handle(b'\0\0') == 'no_lease'
    wait_for(lambda: io.played == ['ack', 'no_lease'])  # 「알아들었습니다.」 뒤 까닭 (앉기 말은 동작이 시작될 때 따로)
    r.close()


def test_stretch_says_yawn_then_the_line(tmp_path):
    """팀장 12/03 12:42 기지개 멘트 「잠시 몸을 풀고 다시 준비하겠습니다.」: 하품 (있으면) 뒤에 잇는다."""
    assert ACT['stretch'].endswith('잠시 몸을 풀고 다시 준비하겠습니다.')
    for names, want in ((['act-stretch', 'act-stretch-say'], 'act-stretch+act-stretch-say'),
                        (['act-stretch-say'], 'act-stretch-say')):
        sub = tmp_path / str(len(names))
        sub.mkdir()
        r, io, actor = rig(sub, names)
        io.gate.set()
        r.ready_said, r.periodic_at = True, r.now()
        r.feed(sound.CUE_TICK)
        actor.state['action_result'] = ('req-1', 'Stretch', 'RUNNING', 'SDK_ACCEPTED')
        r.feed(sound.CUE_TICK)
        wait_for(lambda: io.played == [want])
        r.close()


def test_state_cues_on_the_real_install_path(tmp_path):
    """팀장 12/03 13:30: 조종 시작 · 종료 · 정지 잠금 해제 · 임무 끝 · 중단 · 서버 끊김 · 다시 붙음 · 배터리 (실기 SessionActor 칸)."""
    names = ['control-start', 'control-end', 'unlatched', 'mission-done', 'mission-stopped', 'server-lost', 'server-ok',
             'battery-low', 'battery-critical', 'cue-mission', 'cue-stop']
    r, io, actor = rig(tmp_path, names)
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(lease=False, server=True, battery=80.0, latch=True, cause='startup')

    def step(**change):
        actor.state.update(change)
        r.cue_at.clear()  # CUE_GAP_S 묶음은 이 시험에서 보지 않음
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        return out
    assert step() == []
    assert step(lease=True, latch=False) == ['unlatched', 'control-start']   # 조종 시작: 같은 조각의 둘 다
    assert step(lease=False) == ['control-end']
    assert step(run=True) == ['cue-mission']
    assert step(run=False) == ['mission-done']
    assert step(run=True) == ['cue-mission']
    assert step(run=False, latch=True, cause='user_stop') == ['cue-stop', 'mission-stopped']
    assert step(server=False) == ['server-lost']
    assert step(server=True) == ['server-ok']
    assert step(server=False) == ['server-lost'] and step(server=True) == ['server-ok']
    assert step(battery=19.0) == ['battery-low']
    assert step(battery=18.0) == []                                        # 한 번만
    assert step(battery=9.0) == ['battery-critical']
    assert step(battery=12.0) == [] and step(battery=9.5) == []
    assert step(battery=30.0) == [] and step(battery=19.0) == ['battery-low']  # 문턱 + 5 % 위로 올라간 뒤 다시
    r.close()


def test_state_cues_are_silent_without_the_real_install_fields(tmp_path):
    r, io, actor = rig(tmp_path, ['unlatched', 'mission-done', 'control-start'])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(latch=True, cause='startup', run=True)
    r.feed(sound.CUE_TICK)
    actor.state.update(latch=False, run=False)
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    assert io.played == []
    r.close()
