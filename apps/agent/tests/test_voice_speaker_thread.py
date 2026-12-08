"""소리는 따로 실 (팀장 12/03 12:45 「음성 때문에 동작이 늦어질 이유가 없다」 · Codex 12:39 반려 1 · 3).
본체 스피커 (Hub.play) 가 소리 길이만큼 막아도 정지 · 명령 실행 · 마이크는 기다리지 않는다."""
import asyncio
import threading
import time
from types import SimpleNamespace

from foothold_agent.voice import runner, sound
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
    # 거절이면 거절 까닭 하나만 (12/07 16:53 실기 「네 알겠습니다. 잠금 중입니다」 · 알아들음 말은 결과를 안 뒤 성공일 때만)
    wait_for(lambda: io.played == ['no_lease'])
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
    # 팀장 12/03 21:19: 잠긴 채 조종권만 받으면 말 없음 · 「풀고 조종 시작」 으로 풀린 뒤에 조종 시작
    assert step(latch=True, cause='user_stop') == ['cue-stop']
    assert step(lease=True) == []
    assert step(latch=False) == ['unlatched', 'control-start']
    assert step(lease=False) == ['control-end']
    # 팀장 12/06 19:39 「엎드려 있는데 조종을 종료하겠습니다」: 다른 사람 · 화면이 이어 받은 넘김은 조종이 끝난 것이 아님 (말 없음)
    for handoff in ('lease_transfer', 'same_user_handover', 'admin_takeover'):
        assert step(lease=True, lease_end=None) == ['control-start']
        assert step(lease=False, lease_end=handoff) == [], handoff
    assert step(lease=True, lease_end=None) == ['control-start']
    assert step(lease=False, lease_end='screen_hidden') == ['control-end']   # 화면을 떠나 놓은 것은 그대로 끝
    actor.state['lease_end'] = None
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
    # 팀장 12/03 19:55: 충전 시작 (알림 뒤 가장 낮은 값보다 2 % 오름) 뒤 다시 내려가면 다시. 충전 중에는 말 없음
    assert step(battery=12.0) == [] and step(battery=9.5) == ['battery-critical']
    assert step(battery=9.0) == []                                          # 한 번만
    assert step(battery=30.0) == [] and step(battery=19.0) == ['battery-low']  # 문턱 + 5 % 위로 올라간 뒤 다시
    r.close()


def test_action_hold_is_not_an_unlock(tmp_path):
    """12/06 19:50 실기: 동작 하나마다 동작 앞 정지 묶음 (action_requested) 이 잠갔다 풀려 「정지 잠금을 해제했습니다」 ·
    「조종을 시작하겠습니다」 가 한 번씩 (7 분에 12 번). 그 묶음의 풀림은 말하지 않는다. 사람 STOP 의 풀림은 지금처럼."""
    r, io, actor = rig(tmp_path, ['control-start', 'control-end', 'unlatched', 'cue-stop'])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(lease=True, server=True, battery=80.0, latch=True, cause='startup')

    def step(**change):
        actor.state.update(change)
        r.cue_at.clear()
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        return out
    assert step() == []
    assert step(latch=False) == ['unlatched', 'control-start']
    for cause in ('action_requested', 'posture_requested', 'action_requested'):
        assert step(latch=True, cause=cause) == []
        assert step(latch=False) == []
    assert step(latch=True, cause='user_stop') == ['cue-stop']
    assert step(latch=False) == ['unlatched', 'control-start']
    r.close()


def real_rig(tmp_path, names):
    r, io, actor = rig(tmp_path, names)
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(lease=True, server=True, battery=80.0, run_status=None, run_step=None, run_ending=None, scan=None)
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())

    def step(clear=True, **change):
        actor.state.update(change)
        if clear:
            r.cue_at.clear()  # CUE_GAP_S 묶음은 보지 않음
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        return out
    return r, io, actor, step


def test_mission_situations_follow_the_run_status(tmp_path):
    """팀장 12/03 19:55: 임무 시작 · 다음 임무 · 중단 (멈춤) · 재개 · 복귀 · 완료를 실행 상태로 가른다. 같은 말은 한 번."""
    r, io, actor, step = real_rig(tmp_path, ['cue-mission', 'mission-next', 'mission-resume', 'mission-stopped',
                                             'mission-done', 'return-start', 'cue-stop'])
    assert step(run=True, run_status='MOVING', run_step=0, run_ending=False) == ['cue-mission']
    assert step(run_step=1) == ['mission-next']
    assert step() == []                                                      # 되풀이 없음
    assert step(run=False, run_status='PAUSED') == ['mission-stopped']        # 잠김 없는 멈춤은 「완료」 가 아님
    assert step(run=True, run_status='MOVING') == ['mission-resume']
    assert step(run_step=2) == ['mission-next']
    assert step(run_ending=True) == ['return-start']                         # 마지막 뒤 끝 자리로
    assert step(run=False, run_status='COMPLETED') == ['mission-done']
    r.close()


def test_return_from_pause_says_only_return(tmp_path):
    r, io, actor, step = real_rig(tmp_path, ['cue-mission', 'mission-resume', 'mission-stopped', 'return-start'])
    assert step(run=True, run_status='MOVING', run_step=0, run_ending=False) == ['cue-mission']
    assert step(run=False, run_status='PAUSED') == ['mission-stopped']
    assert step(run=True, run_status='MOVING', run_ending=True) == ['return-start']
    assert step(run=False, run_status='CANCELED', run_ending=True) == ['mission-stopped']
    r.close()


def test_scan_start_and_done_replace_the_classic_gait_cue(tmp_path):
    """팀장 12/03 19:55: Classic 강제 전환 · 2010 확인 뒤 지도 길이 start 를 받으면 「클래식 모드, 준비 완료했습니다. 지도 스캔을
    시작하세요.」 하나 (그 Classic 걸음 말은 따로 내지 않음), 저장 요청 때 「지도 스캔을 완료했습니다. …」."""
    r, io, actor, step = real_rig(tmp_path, ['scan-start', 'scan-go', 'scan-done', 'gait-classic', 'gait-sport'])
    actor.state.update(gait='sport')
    r.gait_mode = 'sport'
    assert step(scan='wait') == []                                           # Classic 확인 전에는 말 없음
    assert step(scan='on', gait='classic') == ['scan-start']
    time.sleep(runner.GAIT_SETTLE_S + 0.05)
    assert step(clear=False) == []                                           # gait-classic 되풀이 없음
    assert step(scan='saving') == ['scan-done']
    assert step(scan=None) == []
    r.close()


def test_scan_save_with_gait_restore_says_policy_then_post(tmp_path):
    """팀장 12/05 22:00: 저장하며 스캔 전 모드로 되돌리면 「완료 · 기존 보행 정책으로 변경」 다음 「후처리 …」 를 잇는다.
    되돌리기가 빨리 끝나 지금 조각에서 scan_back 이 지워졌어도 스캔 중에 본 값으로 고른다."""
    # 두 소리를 한 번에 이어 냄 (rig 는 이은 길이로 가린다: 앞 두 이름의 합은 하나뿐)
    r, io, actor, step = real_rig(tmp_path, ['scan-done-policy', 'scan-post', 'scan-start', 'scan-done', 'gait-restore'])
    assert step(scan='on', scan_back=True) == ['scan-start']
    assert step(scan='saving', scan_back=False) == ['scan-done-policy+scan-post']
    assert step(scan=None) == []
    r.close()


def test_scan_cancel_with_gait_restore_says_only_the_restore_line(tmp_path):
    """취소 · 실패 끝 말은 지금처럼 없음. 스캔 전 모드로 되돌릴 때만 「기존 보행 정책으로 변경하겠습니다.」 하나 (Classic 이던 로봇은 말 없음)."""
    r, io, actor, step = real_rig(tmp_path, ['scan-start', 'scan-done', 'scan-done-policy', 'scan-post', 'gait-restore'])
    assert step(scan='on', scan_back=True) == ['scan-start']
    assert step(scan=None, scan_back=False) == ['gait-restore']
    assert step(scan='on', scan_back=False) == ['scan-start']
    assert step(scan=None) == []
    r.close()


def test_scan_start_failure_says_reason_then_restore(tmp_path):
    """Codex 12/06 17:0x 막음 2: 스캔 시작 실패는 까닭 한 문장 뒤 (되돌릴 모드가 있으면) 되돌림 말을 이어서. 되돌릴 것이 없으면 까닭만."""
    r, io, actor, step = real_rig(tmp_path, ['scan-start', 'scan-fail-move', 'scan-fail-data', 'gait-restore'])
    assert step(scan='prep', scan_back=True) == []
    assert step(scan=None, scan_back=True, scan_fail='move') == ['scan-fail-move+gait-restore']
    assert step(scan='prep', scan_back=False, scan_fail=None) == []
    assert step(scan=None, scan_back=False, scan_fail='data') == ['scan-fail-data']
    # 걸음 바꾸기 중 (wait) 거절된 스캔은 되돌리지 않는다 (팀장 12/08 19:06): 되돌림 말 없음
    assert step(scan='wait', scan_back=True, scan_fail=None) == []
    assert step(scan=None, scan_back=False, scan_fail=None) == []
    r.close()


def test_scan_cancelled_before_start_says_no_restore_line(tmp_path):
    """Codex 12/08 19:25 막음 1: 시작 전 (wait · prep) 취소는 되돌리지 않는다. 되돌림 말 「기존 보행 정책으로 변경」 없음."""
    r, io, actor, step = real_rig(tmp_path, ['scan-start', 'gait-restore'])
    for phase in ('wait', 'prep'):
        assert step(scan=phase, scan_back=True, scan_fail=None) == []
        assert step(scan=None, scan_back=False, scan_fail=None) == []
    r.close()


def test_map_registered_says_once_per_server_notice(tmp_path):
    """팀장 12/05 22:04: 서버가 후처리 끝 (저장 성공) 을 알리면 「지도 보정을 마치고 앱에 등록했습니다.」 한 번."""
    r, io, actor, step = real_rig(tmp_path, ['map-registered'])
    assert step(map_registered=0) == []
    assert step(map_registered=1) == ['map-registered']
    assert step() == []
    assert step(map_registered=2) == ['map-registered']
    r.close()


def test_scan_start_after_a_classic_cue_says_only_the_scan_part(tmp_path):
    r, io, actor, step = real_rig(tmp_path, ['scan-start', 'scan-go', 'gait-classic'])
    r.cue_at['gait-classic'] = r.now()
    assert step(clear=False, scan='on') == ['scan-go']
    r.close()


def test_scan_start_cue_waits_for_the_first_cells_not_the_start_frame(tmp_path):
    """팀장 12/05 18:11 · 12/06 05:59: 「지도 스캔을 시작하세요」 는 위치 맞추기 (Point-LIO 다시 켜기 · 멈춤 확인) 가 끝나
    첫 칸이 쌓인 때 ('prep' → 'on'). 준비 중에 이미 Classic 말을 했으면 준비가 8 초를 넘어도 시작 말만 (되풀이 없음)."""
    r, io, actor, step = real_rig(tmp_path, ['scan-start', 'scan-go', 'gait-classic'])
    assert step(scan='wait') == []
    assert step(scan='prep') == []                                           # 위치 맞추는 중: 아직 「시작하세요」 없음
    r.scan_prep_at, r.cue_at['gait-classic'] = r.now() - 30, r.now() - 20    # 준비 중 Classic 말 · 20 초 전
    assert step(clear=False, scan='on') == ['scan-go']
    assert step(scan=None) == []
    assert step(scan='prep') == []                                           # 이미 Classic 이던 로봇: Classic 말 없음
    assert step(scan='on') == ['scan-start']
    r.close()


def test_scan_cues_are_silent_off_the_real_install_path(tmp_path):
    r, io, actor = rig(tmp_path, ['scan-start', 'scan-done'])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    r.feed(sound.CUE_TICK)
    actor.state.update(scan='on')
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    assert io.played == []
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


class HubClient:
    """audiohub 손님 흉내: 올리기 (UPLOAD) 마지막 블록을 받은 시각을 소리마다 적는다 (Codex 14:33 재현과 같은 자리)."""

    def __init__(self):
        self.uploads = []

    def _Call(self, api, param):
        import json
        p = json.loads(param)
        if p.get('current_block_index') == p.get('total_block_number') and 'block_content' in p:
            self.uploads.append((time.monotonic(), p['total_block_number']))
        return 0, None


def hub_rig(tmp_path, names, **kw):
    from foothold_agent.voice.go2_dds import Hub
    r, _, actor = rig(tmp_path, names, **kw)
    client = HubClient()
    hub = Hub(client, margin_s=0.0)
    io = SimpleNamespace(play=hub.play, interrupt=hub.interrupt)
    r.io = io
    r.speaker = type(r.speaker)(io.play, r._played, io.interrupt)
    return r, client, actor


def test_action_cue_starts_with_the_action_not_after_the_previous_sound(tmp_path):
    """Codex 14:33 반려 1: 앞 소리 (앱 STOP 「정지하였습니다」 2.2 s) 가 나는 중에 악수가 시작되면 동작 말이 약 2.2 s 뒤에
    올라갔다 (2,241 ms + WAV 앞 247 ms = 2,488 ms). 이제 동작 말은 줄 앞으로 가고 앞 소리의 끝 기다림을 끊는다.
    단 사람 STOP 말은 끊지 않는다 (Codex 18:27 STOP 우선순위 · test_voice_go2_dds 의 keep 시험): 앞 소리는 STOP 이 아닌 알림 말로."""
    r, client, actor = hub_rig(tmp_path, ['act-shake', 'ready'])
    (tmp_path / 'ready.wav').write_bytes(sound.to_wav(tone(2.2)))
    r.ready_said, r.periodic_at = True, r.now()
    r.feed(sound.CUE_TICK)
    r._cue('ready')                                      # 앞 소리 2.2 s 가 나는 중
    wait_for(lambda: len(client.uploads) == 1)
    time.sleep(0.1)
    actor.state['action_result'] = ('req-1', 'Hello', 'RUNNING', 'SDK_ACCEPTED')
    t_action = time.monotonic()                          # 동작이 시작된 것을 본 순간
    r.feed(sound.CUE_TICK)
    wait_for(lambda: len(client.uploads) == 2)
    gap_ms = (client.uploads[1][0] - t_action) * 1000
    print(f'action → act-shake upload {gap_ms:.1f} ms (before: 2,241 ms)')
    assert gap_ms < 150
    r.close()


def test_action_cue_is_not_held_behind_a_voice_ack(tmp_path):
    """음성 앉기: 「알아들었습니다」 를 올린 직후 동작이 시작되면 앉기 말이 ACK 뒤로 밀리지 않는다 (Codex 2,315 ms)."""
    r, client, actor = hub_rig(tmp_path, ['act-sit', 'ack'])
    (tmp_path / 'ack.wav').write_bytes(sound.to_wav(tone(1.5)))
    r.ready_said, r.periodic_at = True, r.now()
    r.feed(sound.CUE_TICK)
    r.say('ack')
    wait_for(lambda: len(client.uploads) == 1)
    time.sleep(0.05)
    actor.state['posture_result'] = ('req-2', 'Sit', 'RUNNING', 'STARTED')
    t_action = time.monotonic()
    r.feed(sound.CUE_TICK)
    wait_for(lambda: len(client.uploads) == 2)
    assert (client.uploads[1][0] - t_action) * 1000 < 150
    r.close()


def test_operator_stop_on_an_existing_boot_latch_is_spoken(tmp_path):
    """Codex 14:33 반려 2: 부팅 잠금 (원인 startup) 이 이미 있는 채 앱 STOP 이 오면 원인이 startup 으로 남아 알림이 빠졌다.
    같은 조각에 켜짐 인사가 나와도 · 명령 처리 중에도 · 등록 알림을 기다리는 중에도 알린다."""
    for case in ('boot', 'same_chunk_as_ready', 'command_busy', 'registered_pending'):
        t = [0.0]
        names = ['ready', 'cue-stop', 'registered']
        r, io, actor = rig(tmp_path, names, now=lambda: t[0], ready_delay_s=0.0 if case == 'same_chunk_as_ready' else 30.0)
        io.gate.set()
        actor.state.update(latch=True, cause='startup', operator_stop=False)
        if case == 'registered_pending':
            r.registered()
            actor.state['ready'] = False
        if case == 'same_chunk_as_ready':
            actor.state['ready'] = False                    # 로봇 상태가 신선해지는 조각에 STOP 도 같이 보임
            r.feed(sound.CUE_TICK)
            actor.state['ready'] = True
        else:
            r.feed(sound.CUE_TICK)
        if case == 'command_busy':
            r.busy_until = t[0] + 100
        t[0] = 25.0
        actor.state['operator_stop'] = True                # 사람 STOP: 잠금은 그대로 (원인 startup), 정지 세대만 오름
        r.feed(sound.CUE_TICK)
        assert 'stop' in r.cue_log, case
        if case == 'same_chunk_as_ready':
            assert r.cue_log == ['stop', 'ready']
        wait_for(lambda: not r._speaking())
        r.close()


def test_boot_stop_cue_is_retried_after_speaker_refusal_and_heard_before_first_observation(tmp_path):
    """Codex 15:28 반려 1: 부팅 잠금 중 앱 STOP 말을 audiohub 가 처음 한 번 거절 (3104) 하면 그 뒤 ready 만 났다.
    첫 음성 상태 관측 전에 STOP 이 들어온 경우에도 STOP 말이 없었다. 둘 다 잠긴 동안 STOP 말을 실제로 낸다."""
    for case in ('refused_once', 'before_first_observation'):
        t = [0.0]
        r, io, actor = rig(tmp_path, ['ready', 'cue-stop'], now=lambda: t[0], ready_delay_s=30.0)
        io.gate.set()
        actor.state.update(latch=True, cause='startup', operator_stop=False)
        if case == 'refused_once':
            io.fail = 1
            r.feed(sound.CUE_TICK)
        t[0] = 25.0
        actor.state['operator_stop'] = True
        for t[0] in (25.0, 40.0, 55.0, 70.0):
            r.feed(sound.CUE_TICK)
            wait_for(lambda: not r._speaking())
        assert 'cue-stop' in io.played, (case, io.played)
        r.close()


def test_stop_cue_is_not_retried_after_unlatch(tmp_path):
    t = [0.0]
    r, io, actor = rig(tmp_path, ['ready', 'cue-stop'], now=lambda: t[0], ready_delay_s=0.0)
    io.gate.set()
    actor.state.update(latch=False, cause=None, operator_stop=False)
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    io.fail = 1
    actor.state.update(latch=True, cause='user_stop', operator_stop=True)
    t[0] = 20.0
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    actor.state.update(latch=False, cause=None, operator_stop=False)
    for t[0] in (25.0, 40.0):
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
    assert 'cue-stop' not in io.played
    r.close()
