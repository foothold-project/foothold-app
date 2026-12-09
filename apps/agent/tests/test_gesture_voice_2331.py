"""12/09 23:31 실기 (b466e2bdc): 악수 두 번 동작은 됐고 뒤집힘 없음. 그러나
1) 앞 안내 (control-start) 가 아직 나오는 중이라 act-shake 가 3104 · 한 번만 보내기가 말을 버림
2) 1006 앞 GO2_STOP_RESUMED 「움직임 — 정지 명령 다시 보냄」 두 번
3) 「풋홀드 준비됐습니다」 두 번 (3104 로 답하고 소리는 난 뒤 그 자리 재시도)
4) 악수 직후 서버 링크 끊김 (LINK_TIMEOUT 3 s): 소리 RPC 가 링크를 붙잡는지
가짜 SDK · 가짜 시계만.
"""
import threading
import time

from foothold_agent.link.session import LINK_TIMEOUT
from foothold_agent.voice import runner
from foothold_agent.voice.go2_dds import Hub
from foothold_agent.voice.runner import Ahead
from test_go2_posture import rig
from test_go2_actions import send
from test_voice_go2_dds import FakeClient, FlakyClient, pcm_of


def test_gesture_speech_retries_3104_only_before_the_action():
    clock = [0.]
    ahead = Ahead(lambda: clock[0])
    client, slept = FlakyClient(1), []
    Hub(client, sleep=slept.append).play(pcm_of(.5), retry=ahead.may_retry)   # 앞 안내가 아직 나옴: 3104 뒤 다시
    assert slept[0] == .5 and [a for a, _ in client.sent].count(4001) == 2
    ahead.sent = True                                                          # 동작을 보냄: 더 다시 내지 않음
    client = FlakyClient(1)
    try:
        Hub(client, sleep=lambda s: None).play(pcm_of(.5), retry=ahead.may_retry)
    except ConnectionError:
        pass
    assert [a for a, _ in client.sent] == [4001]
    late = Ahead(lambda: clock[0])
    clock[0] = runner.SAY_RETRY_S
    assert not late.may_retry()                                                # 3 초 지나면 말 없이 동작


def test_speaker_passes_retry_function_to_the_body_speaker():
    got = []
    sp = runner.Speaker(lambda pcm: got.append('play'), lambda w, ok: None,
                        play_once=lambda pcm, retry=False: got.append(retry))
    flag = lambda: True   # noqa: E731
    sp.put(b'act', False, None, urgent=True, once=flag)
    for _ in range(200):
        if not sp.busy():
            break
        time.sleep(.01)
    assert got == [flag]


def test_gesture_waiting_for_speech_does_not_resend_stop_while_body_moves():
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, error_code=100)
    sent = []
    normal.Hello = lambda *a: sent.append('Hello') or 0
    ahead = Ahead(lambda: clock.value)
    sink.actions.say_first = lambda act, rid: ahead
    send(frame, 'Hello')
    for i in range(50):   # 말을 기다리는 2.5 초 동안 몸이 흔들림 (움직임 표본)
        clock.value += .05
        measured(0, error_code=100, velocity=(.2 if i % 2 else 0., 0., 0.))
        frame('ping')
        sink.drain()
        sink.check_watchdog()
    assert sent == []
    stops = [c for c in normal.calls + emergency.calls if c[0] == 'StopMove']
    assert len(stops) <= 2   # 동작 앞 정지 한 번 (길마다) · 「움직임 — 다시 보냄」 없음


def test_ready_sound_is_a_kept_notice():
    """23:49 실기: 「풋홀드 준비됐습니다」 가 3104 로 버려짐. 버리지 않는 안내 길 (합침 · 줄 뒤로) 로 낸다."""
    puts = []

    class Sp:
        def put(self, pcm, worker, done, urgent=False, keep=False, start=None, once=False, notice=None):
            puts.append((once, notice))

    class Replies:
        folder = None

        def pcm(self, *names, chime=True):
            return b'x'
    r = runner.Runner.__new__(runner.Runner)
    r.speaker, r.replies, r.now = Sp(), Replies(), (lambda: 0.)
    r.cue_at, r.cue_log, r.missing, r.flow = {}, [], set(), None
    r._cue('stand', urgent=True)
    r._cue('act-sit', ('act-sit',), '앉아', urgent=True)
    r._cue('act-shake', ('act-shake',), '악수', urgent=True)
    assert puts == [(False, 'stand'), (False, 'act-sit'), (True, None)]


def test_command_reply_is_not_cut_by_a_following_stand_notice():
    """23:49 실기: 「네, 알겠습니다」 가 일어섬 안내에 「네 알겠」 에서 잘림. 대답을 끝까지 낸 뒤 다음 안내."""
    gate, cuts, played = threading.Event(), [], []

    def play(pcm):
        played.append(pcm)
        if pcm == b'reply':
            gate.wait(2)
    sp = runner.Speaker(play, lambda w, ok: None, interrupt=lambda: cuts.append(1),
                        play_once=lambda pcm, retry=False: played.append(pcm))
    sp.put(b'reply', True, None)
    for _ in range(200):
        if played:
            break
        time.sleep(.01)
    sp.put(b'stand', False, None, urgent=True, notice='stand')
    assert cuts == []
    gate.set()
    for _ in range(200):
        if not sp.busy():
            break
        time.sleep(.01)
    assert played == [b'reply', b'stand']
    sp.put(b'long', True, None)   # 사람 STOP 은 지금처럼 끊는다
    sp.put(b'stop', False, None, urgent=True, keep=True)


def test_body_speaker_rpc_hanging_5s_does_not_stall_the_server_link():
    """소리 RPC 는 스피커 실에서 돈다: 3104 RPC 가 5 s 걸려도 세션 (링크 하트비트 · 잠금) 은 그대로 돈다."""
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    release = threading.Event()

    class Slow(FakeClient):
        def _Call(self, api, parameter):
            release.wait(5)   # SetTimeout 5 s 동안 답 없음
            return 3104, ''
    hub = Hub(Slow(), sleep=lambda s: None)
    sp = runner.Speaker(hub.play, lambda w, ok: None, play_once=lambda pcm, retry=False: hub.play(pcm, retry=retry))
    sp.put(pcm_of(.3), False, None, once=True)
    time.sleep(.05)
    started = time.monotonic()
    for _ in range(int((LINK_TIMEOUT + 2) / .1)):
        clock.value += .1
        frame('ping')
        measured(0, error_code=100)
        sink.drain()
    assert time.monotonic() - started < 1.   # 링크 쪽은 소리 RPC 를 기다리지 않음
    assert not session.link_lost
    release.set()
