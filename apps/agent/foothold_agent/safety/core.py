"""Safety Core ported from sim/v2_link.py; see PORTING.md.

No ROS, web, network, or process integration is imported here.
The caller must serialize access and publish the result of applied().
Default quantization and all safety gates retain the original behavior.
Phone Hubs select a velocity projection for physical or simulated motion.
"""

import math
import logging
import sys
import time
from collections import deque
from .lock_log import LockLog, STOP_CAUSES

SCHEMA = 'v2_live/state/1'
DEAD = 0.3            # 입력 끊김 → 0 (s)
STATE_STALE = 1.0     # 시뮬 상태가 이만큼 안 오면 «끊김»
RESUME_TIMEOUT = 3.0  # STOP 해제 요청 뒤 시뮬 확인을 기다리는 시간
STILL_QUIET_S = 1.0   # 실기 잠금 중 측정 정지가 이만큼 이어지면 정지 재발행을 멈춤 (LINK-CHAIN L5 · mai 03:57)
RESET_TIMEOUT = 35.0  # 리셋 응답 대기(계약: 첫 새 state 뒤 응답, 30 s 이내)
Z = (0.0, 0.0, 0.0)
# Full-stick remote turns measured ±2.47 rad/s (peak one-second mean).
MAX_TURN_RATE = 2.5


# 시뮬 기동 풀기가 살아 있는 잠금 원인 (lock_log 이름): 기동과 Hub 의 첫 연결뿐.
BOOT_LOCK_CAUSES = frozenset({'startup', 'connection_changed'})
# 사람이 건 STOP (앱 · 폰 · 음성 「멈춰」). 팀장 12/04 02:42 · 12/06 04:29: 사람 STOP 과 리모컨만 잠금으로 남는다. 나머지 원인의
# 잠금은 안에서만 잠그고 (출력 STOP 으로 바로 0 · 입력 폐기), 원인이 풀려 조종권이 확인되면 Session 이 사람 손 없이 같은 풀기
# 관문으로 스스로 푼다 (_auto_unlock_frame). 서버 · 화면에는 잠금으로 알리지 않는다 (_reported_latch).
HUMAN_STOP_CAUSES = frozenset({'user_stop'})
# 사람 입력 없는 조종권 회수 · 피드백 끊김: 몸에 StopMove 를 내지 않고 앱 속도만 0 (팀장 12/06 17:44 · Codex 3 차 막음 4)
QUIET_STOP_CAUSES = frozenset({'agent_connected', 'field_approval_revoked', 'screen_auth_revoked', 'feedback_lost'})
# 같은 조종권자 재연결 (mai 11/30 23:57 · 팀장 23:29 규칙): 끊김 · 재연결 · 승인 다시 받기 자체가 거는 잠금 원인.
# 끊긴 뒤 이 밖의 잠금 (앱 STOP · SDK 멈춤 · 출력 고장 · 신원 바뀜 ...) 이 하나라도 끼면 이어 가지 않는다.
# feedback_lost 는 넣지 않는다 (검토 C1): 넘어짐 · 기울기 · 상태 끊김 같은 실제 상태 이상이 재연결로 풀리지 않게.
# agent_connected · agent_disconnected · agent_silent: 서버가 연결이 바뀌거나 끊겨 보낸 원인 (사람 STOP 아님, mai 12/01 01:36).
# robot_stop: 끊김으로 출력이 조용히 선 (sink.automatic_stop_allowed · _hold) 정지 실측의 메아리 (12/01 02:05). 이어 가기를
# 기다리는 동안만 뜻이 있다 (reconnect_watch). SDK 멈춤 · 출력 고장은 세션의 output stalled 로 따로 끝낸다.
RECONNECT_LOCK_CAUSES = frozenset({'link_lost', 'connection_changed', 'transport_closed', 'shutdown',
                                   'approval_replaced', 'agent_connected', 'agent_disconnected', 'agent_silent',
                                   'robot_stop'})


# 앱 자세 · 동작 단추 요청이 건 안쪽 멈춤 (사람 STOP 아님)
BUTTON_STOP_CAUSES = frozenset({'posture_requested', 'action_requested'})

class _SafetyLog:
    """Diagnostic only: fixed labels, eight lines/key/second, no input values.

    stderr is captured in agent.log by the agent unit. Logging failures must
    never prevent a safety transition. stop_gen is unavailable in the ROS sink;
    its local generation is explicitly named separately.
    """

    def __init__(self, now):
        self.now = now
        self.windows = {}

    def emit(self, event, reason, source, *, stop_gen='unavailable', sink_generation='unavailable'):
        try:
            now = self.now()
            key = (event, reason, source)
            start, count, suppressed = self.windows.get(key, (now, 0, 0))
            if now - start >= 1:
                start, count = now, 0
            if count >= 8:
                self.windows[key] = (start, count, suppressed + 1)
                return
            self.windows[key] = (start, count + 1, 0)
            logging.getLogger('foothold_agent.safety').warning(
                'SAFETY event=%s reason=%s source=%s stop_gen=%s sink_generation=%s monotonic_s=%.6f suppressed=%s',
                event, reason, source, stop_gen, sink_generation, now, suppressed)
        except Exception:
            pass


def _log_source(depth=1):
    """Code location only; never inspect frame locals or format message data."""
    frame = sys._getframe(depth)
    return '%s.%s:%s' % (frame.f_globals.get('__name__', 'unknown'), frame.f_code.co_name, frame.f_lineno)


def finite(v):
    return type(v) in (int, float) and math.isfinite(v)    # bool·문자·None·NaN·Inf 는 아님


def valid_axes(m):
    """브라우저 입력 {fx, fy, fw}: 정확히 세 유한 숫자, -1..1. 아니면 None(→ 0). 임의 클램프 없음."""
    v = [m.get(k) for k in ('fx', 'fy', 'fw')]
    return tuple(float(x) for x in v) if all(finite(x) and -1 <= x <= 1 for x in v) else None


GATE = {'episode': int, 'stop_requested': bool, 'reset_in_progress': bool, 'policy_running': bool}
NUM = ('sim_t', 'x', 'y', 'z', 'yaw', 'vx', 'vy', 'wz', 'tilt_deg', 'rtf', 'cmd_age_s', 'ttl_s')
BOOL = ('fallen', 'body_still', 'resume_wait', 'ttl_expired', 'cmd_tested', 'fallback_active', 'online_ready', 'safe_fallback_verified')
STR = ('source', 'terrain_input', 'camera', 'plugin_mode')


def clean_state(d):
    """시뮬 state JSON → 정리본. 관문값(GATE)이 형식에 안 맞으면 None(받지 않은 것으로). 표시값은 형식이 틀리면 None(=미확인)."""
    if not isinstance(d, dict) or d.get('schema') != SCHEMA:
        return None
    if any(type(d.get(k)) is not t for k, t in GATE.items()):      # type() 비교 — bool 이 int 로 통과하지 않게
        return None
    out = {k: d[k] for k in GATE}
    out.update({k: float(d[k]) if finite(d.get(k)) else None for k in NUM})
    out.update({k: d[k] if type(d.get(k)) is bool else None for k in BOOL})
    out.update({k: d[k] if isinstance(d.get(k), str) else None for k in STR})
    ca = d.get('cmd_applied')
    out['cmd_applied'] = [float(x) for x in ca] if isinstance(ca, list) and len(ca) == 3 and all(map(finite, ca)) else None
    return out


# 로봇별 속도 상한의 위 끝 (계약 RobotSpeedCap = teleop.SIM_CEILING max_vx).
SPEED_CAP_MAX = 1.5


def speed_cap(value):
    """서버 t='limits' 의 max_speed_mps → (받음, 값). None = 상한 없음. 형식 · 범위 밖이면 받지 않는다."""
    if value is None:
        return True, None
    # 정수는 정수끼리 비교한다: 아주 큰 JSON 정수는 float 와 비교 · 변환할 때 OverflowError (Codex b6f0d537 P3).
    if type(value) is int:
        return (True, float(value)) if 0 < value <= int(SPEED_CAP_MAX) else (False, None)
    if type(value) is float and math.isfinite(value) and 0 < value <= SPEED_CAP_MAX:
        return True, value
    return False, None


def cap_planar(velocity, cap):
    """로봇별 속도 상한 (S19 · D22): 몸통 평면 속도 |(vx, vy)| 만 cap 으로 줄인다. 방향 그대로라 후진 · 옆 · 대각선이
    막히지 않고, 돌기 wz 는 그대로. cap 이 None 이면 그대로."""
    vx, vy, wz = velocity
    planar = math.hypot(vx, vy)
    if cap is None or planar <= cap:
        return velocity
    k = cap / planar
    return (vx * k, vy * k, wz)


def quantize(fx, fy, fw):
    """막대 입력(-1..1: 앞+, 왼쪽+, 왼회전+) → (명령, 이유). 시험한 값만 통과."""
    if abs(fx) < 0.2 and abs(fy) < 0.2 and abs(fw) < 0.2:
        return Z, ''
    if fx <= -0.2:
        return Z, '후진 미검증 — 보내지 않음'
    if abs(fy) >= 0.5:
        return Z, '옆걸음 미검증 — 보내지 않음'
    if fx < 0.5:
        if abs(fw) >= 0.5 and fx < 0.2:
            return Z, '제자리 회전 미검증 — 앞으로 밀면서 돌리세요'
        return Z, '저속 미검증 — 앞으로 끝까지 밀면 0.6 m/s'
    wz = 0.5 if fw >= 0.5 else -0.5 if fw <= -0.5 else 0.0
    return (0.6, 0.0, wz), ''


def quantize_phone(fx, fy, fw):
    """Physical phone: forward in 0.1 m/s steps, with proportional steering.

    Core's default projection stays at the original 0.6 m/s for legacy links.
    Only the physical phone Hub explicitly selects this projection.
    """
    if abs(fw) > 1:
        return Z, 'UNSUPPORTED_VELOCITY'
    velocity, reason = quantize(fx, fy, fw)
    if fx < 0.2 or abs(fy) >= 0.5:
        return velocity, reason.replace('앞으로 끝까지 밀면 0.6 m/s', '미는 만큼 0.3~1.5 m/s')
    # 0.3 + (fx - 0.2) * (1.5 - 0.3) / (1 - 0.2) == 1.5 * fx.
    # Integer tenths keep forward motion in the sink's approved steps.
    vx = min(15, math.floor(fx * 15)) / 10
    # Keep the original forward threshold for steering.
    return (vx, 0.0, fw * MAX_TURN_RATE if fx >= .5 else 0.0), ''


class Core:
    """조종권·래치·재개·리셋·시뮬 관문. ROS·웹과 무관해 --selftest 로 시험한다. 호출자가 lock 을 잡는다.
    비영 명령 조건: 신선한 형식 맞는 state · policy_running · 리셋 중 아님 · 조종권 · 래치 없음 · 재개/리셋 대기 없음
                    · 마지막 «무효화» 뒤 새 손 뗌(0) · 0.3 s 안의 입력."""

    def __init__(self, now=time.monotonic, *, velocity_projection=quantize):
        self.now = now
        self._safety_log = _SafetyLog(now)
        self.lock_log = LockLog(now)
        self.velocity_projection = velocity_projection
        self.speed_cap = None       # 로봇별 속도 상한 m/s (서버 t='limits'). applied() 의 |(vx, vy)| 를 자른다. None = 그대로
        self.controller = None      # 조종권을 가진 연결 id
        self.control_gen = 0        # 조종권 세대: 쥠 · 넘김 · 잃음마다 +1 (음성이 받아쓰는 동안 바뀌었는지 보려고, 관문에는 안 씀)
        self.latch = False          # 앱 STOP 래치
        self.human_latch = False    # 지금 잠금에 사람 STOP 이 끼었다 (자동 풀기 없음, 「조종 시작」 으로만)
        self.quiet_stop_gen = None  # QUIET_STOP_CAUSES 가 올린 마지막 정지 세대
        self.human_stop_gen = None  # 사람 STOP (앱 · 음성 user_stop) 이 올린 마지막 정지 세대 (리모컨 양보가 새 사람 STOP 만 가르게)
        self.latch_cause = None     # 풀린 상태에서 처음 잠근 까닭 (lock_log 원인 이름). 사람 STOP 과 시뮬 스스로 정지를 가른다 (#640)
        # 시뮬 기동 풀기 (팀장 11/28 20:45): 시뮬 Hub 만 켠다. 기동 잠금 (startup · 첫 연결) 말고 다른 잠금이
        # 한 번이라도 걸리면 꺼지고, 풀기가 확인돼도 꺼진다. 사람 STOP · 넘어짐 · 고장 · 리셋은 그대로 잠근다.
        self.boot_release = False
        self.boot_unlock_at = None  # 시뮬 기동 STOP 풀기 (boot_resume) 를 보낸 때. 시뮬이 stop_requested=false 를 보내면 끝
        # 출력기가 스스로 낸 STOP (halt_sequence) 은 다리 STOP 확인이 오기 전까지 늦게 온 주행 상태 (stop_requested=false) 로
        # 풀기 창을 닫지 않는다 (12/06 Codex NOLATCH4 1). STOP 확인을 보면 지우고, 끝내 안 오면 이 시각에 닫는다.
        self.halt_release_until = None
        self.stale_resume = False   # 시뮬 Hub 만 True: 상태 끊김은 0 만, 입력 유지 (_gap_only)
        self.reconnect_watch = None   # None: 안 봄 · True: 끊긴 뒤 RECONNECT_LOCK_CAUSES 잠금만 있었음 · False: 다른 잠금이 낌
        self.stop_gen = 0           # 잠금 세대(N1 10-15): 잠그는 모든 일(STOP — 이미 잠겼어도·조종권 해제·리셋·episode 변경·시뮬 STOP·시뮬 바쁨)마다 +1.
                                    # «조종 시작» 확인 때 본 값과 resume 의 stop_gen 이 다르면 거부 — 확인 뒤 끼어든 STOP 을 풀지 않는다(CAS)
        self.need_neutral = True    # 손 뗌(0) 한 번을 받아야 움직임
        self.intent = Z; self.intent_t = -1e9
        self.reason = ''; self.out = Z   # out = 마지막으로 발행한 명령
        self.events = deque(maxlen=30)
        self.sink = None            # 사건 영구 기록(파일) — 실패해도 조종은 계속
        self.st = None; self.state_t = None; self.state_seq = 0; self.episode = None
        # 실기 (Go2 DriveSession 이 켬): 순정 걸음 (Classic 2010 등) 에서는 stop_requested 가 서지 않아 잠긴 동안
        # want_stop_pub 이 늘 참이었다 (12/01 03:51 StopMove 3104 고리). 측정 정지 (body_still) 1 s 로 재발행을 멈춘다.
        self.physical = False
        self._still_since = None; self._still_gen = None; self._quiet_logged = False
        self.resume_pending = None  # (요청 시각, 그때 state_seq) — 시뮬이 stop_requested=false 를 보낼 때까지 0
        self.resume_refused = None  # Diagnostic code only; never used by motion gates.
        self.reset_pending = None   # 요청 시각
        self.ep_change_t = None     # 마지막 episode 변경 시각
        self.sim_was_ok = False; self.bad_input = False; self.bad_state = False
        self.sim_busy = ''          # Gazebo 끄기·지도 체험 시작 처리 중(이유 글): take·resume·reset 거부, cmd 폐기(서버 정본). 끝나도 잠금은 그대로(자동 복원 없음)

    def ev(self, level, text):
        e = {'t': time.strftime('%H:%M:%S'), 'st': level, 'text': text}
        self.events.appendleft(e)
        print(f"[ev] {e['t']} {level} {text}", flush=True)   # 10-14: 요청·거부·결과를 로그 파일에도 1줄씩(화면 링 6개만으론 거부 원물이 사라짐)
        if self.sink:
            try:
                self.sink(e)
            except Exception:
                pass

    def _lock(self, cause="lock_transition", source="agent"):
        """잠금 + 재개 취소 + 입력 폐기 + 잠금 세대 +1(이미 잠겼어도)"""
        # 사람 STOP 은 이미 걸린 안쪽 잠금 (켜질 때 등) 위에서도 원인 이름을 사람 STOP 으로 바꾼다. 서버가 이 이름으로
        # 사람 STOP 과 시스템 잠금을 가른다 (agent_voice.human_stop · Codex 12/06 05:51 음성 STOP 불일치).
        if not self.latch or (cause in HUMAN_STOP_CAUSES and self.latch_cause not in HUMAN_STOP_CAUSES):
            self.latch_cause = cause
        self.latch = True; self.resume_pending = None; self._void(); self.stop_gen += 1
        if cause in QUIET_STOP_CAUSES:
            self.quiet_stop_gen = self.stop_gen
        if cause in HUMAN_STOP_CAUSES:
            self.human_latch = True
            self.human_stop_gen = self.stop_gen
        elif cause == 'unknown' and source == 'server' and self.human_latch:
            self.human_stop_gen = self.stop_gen   # 원인 없는 옛 서버 STOP 도 사람 STOP 으로 (session.receive 와 같은 뜻)
        if cause not in BOOT_LOCK_CAUSES:
            self.boot_release = False; self.halt_release_until = None
        if self.reconnect_watch and cause not in RECONNECT_LOCK_CAUSES:
            self.reconnect_watch = False
        self.lock_log.emit('stop', cause, source)
        self.lock_log.emit('lock', cause, source)
        self._safety_log.emit('lock', 'lock_transition', _log_source(2), stop_gen=self.stop_gen)

    def _void(self):
        """지금까지의 입력을 버린다. 다음 비영은 이 뒤에 새로 받은 손 뗌(0) 다음에만."""
        # 실기: 앱 자세 · 동작 단추가 건 안쪽 멈춤 (posture · action requested) 뒤에는 손 뗌을 요구하지 않는다
        # (팀장 12/09 01:54 「Classic 에서 일어서기 → 바로 방향키」 · 01:53 「다음 입력이 오면 바로 따른다」).
        self.intent = Z; self.intent_t = -1e9
        self.need_neutral = not (self.physical and self.latch_cause in BUTTON_STOP_CAUSES and not self.human_latch)

    def _resume_block(self):
        # 실기 (physical): 걸을 수 없는 자세 (엎드림 · 리모컨 상태값 1002 · 2006) 도 정지가 확인되면 풀기를 막지 않는다
        # (팀장 11/30 23:15 · 12/03 20:45 「조종 시작」 으로 풀기). 풀린 뒤 움직임은 sim_block 이 그대로 policy_running 을 본다.
        block = self.sim_block()
        return '' if self.physical and block == '정책 미실행' else block

    def sim_block(self):
        if self.sim_busy:
            return self.sim_busy
        if self.st is None:
            return '시뮬 상태 미수신'
        if self.now() - self.state_t > STATE_STALE:
            return '시뮬 상태 끊김'
        if self.st['reset_in_progress']:
            return '시뮬 리셋 중'
        if not self.st['policy_running']:
            return '정책 미실행'
        return ''

    def _gap_only(self, block):
        """시뮬 끊김은 잠금도 입력 버림도 아니다 (팀장 12/01 00:09 · 12/04): 끊긴 동안 0, 돌아오면 하던 입력 그대로.
        stale_resume 은 시뮬 Hub 만 켠다. 실기는 끊기면 지금처럼 입력을 버린다."""
        # 실기 순정의 「정책 미실행」 (걷지 못하는 자세 표본이 잠깐 섞임) 도 입력을 버리지 않는다: 그 동안 0, 걸을 수 있으면
        # 누르던 방향키 그대로 (팀장 12/09 01:04 「방향키 멈칫」 · policy_not_running)
        return (self.stale_resume and block == '시뮬 상태 끊김') or (self.physical and block == '정책 미실행')

    def _unlock_block(self):
        """풀기 관문: sim_block 에서 «정책 미실행» 만 뺀다. 엎드림 · 빈 배터리는 움직임만 막고 (applied 가 0 으로 버림)
        잠금 풀기는 막지 않는다. STOP 은 「조종 시작」 으로 풀린다 (팀장 12/01 · K-03 0 % 엎드림에서 영영 잠김)."""
        why = self.sim_block()
        return '' if why == '정책 미실행' else why

    def on_state(self, raw):
        d = clean_state(raw)
        if d is None:
            if not self.bad_state:
                self.ev('warn', '시뮬 상태 형식 오류 — 무시(받지 않은 것으로)')
            self.bad_state = True; return False
        self.bad_state = False
        prev = self.st; self.st = d; self.state_t = self.now(); self.state_seq += 1
        if self.physical:
            still = self.latch and d['body_still'] is True
            if not still or self._still_gen != self.stop_gen:   # 움직임 · 새 잠금 세대는 처음부터
                self._still_since = self.state_t if still else None
                self._still_gen = self.stop_gen
                self._quiet_logged = False
        if d['fallen'] and not (prev or {}).get('fallen'):
            self.ev('bad', '넘어짐 (시뮬 판정)')
        if self.episode is not None and d['episode'] != self.episode:
            self.ep_change_t = self.now()               # 사진: 바뀐 직후 도착한 프레임은 옛 episode 렌더일 수 있음
            self._lock('episode_changed')
            self.ev('warn', f'새 에피소드 {d["episode"]} · STOP 유지')
        self.episode = d['episode']
        if self.resume_pending and self.state_seq > self.resume_pending[1] and not d['stop_requested']:
            self.resume_pending = None; self.latch = False; self._void(); self.boot_release = False
            self.human_latch = False
            self._safety_log.emit('resume', 'sim_confirmed', _log_source(), stop_gen=self.stop_gen)
            self.ev('ok', 'STOP 해제 확인(시뮬) · 새 입력 전까지 0')
        elif self.boot_release and not self.latch:
            # 시뮬 기동 STOP (다리 출력이 켜질 때 낸 STOP) 은 잠금이 아니다 (12/06 08:10 · 팀장 12/01 · 12/04): 앱은 잠그지 않고
            # Hub 가 boot_resume 으로 다리를 풀며, 시뮬이 STOP 을 내려놓으면 (stop_requested=false) 기동 풀기가 끝난다.
            # 첫 상태부터 STOP 이 없었어도 끝난다: 그 뒤 시뮬 STOP (리셋 뒤 등) 은 예전처럼 robot_stop 으로 본다.
            if d['stop_requested']:
                self.halt_release_until = None
            elif self.halt_release_until is not None and self.now() < self.halt_release_until:
                pass   # 출력기 STOP 이 다리에 닿기 전에 만든 묵은 상태: 잠그지도 창을 닫지도 않는다 (속도 0 유지)
            else:
                self.halt_release_until = None
                if self.boot_unlock_at is not None:
                    self._safety_log.emit('resume', 'sim_boot_confirmed', _log_source(), stop_gen=self.stop_gen)
                self.boot_release = False; self.boot_unlock_at = None
        elif d['stop_requested'] and not self.latch:      # 시뮬이 STOP 상태(리셋 뒤 등)면 앱도 잠근다
            self._lock('robot_stop'); self.ev('warn', '시뮬이 STOP 상태 · STOP 해제가 필요합니다')
            self._safety_log.emit('relock', 'sim_stop_requested', _log_source(), stop_gen=self.stop_gen)
        return True

    def take(self, cid, who='이 기기'):
        if self.sim_busy:
            self.ev('warn', f'조종권 거부 · {self.sim_busy} ({who})'); return False
        if self.controller not in (None, cid):
            return False
        if self.controller != cid:
            self.controller = cid; self.control_gen += 1; self._void(); self.ev('ok', f'조종권 얻음 · {who}')
        return True

    def drop(self, cid, why, *, cause=None, source="agent"):
        """조종권을 잃으면(반납·끊김·숨김·로그아웃) 0 + STOP 잠금 — 다음 조종자는 «STOP 해제»부터(정지 뒤 재움직임 원인 미확인이라 보수적으로)"""
        if self.controller == cid:
            cause = cause if cause is not None else (STOP_CAUSES.get(why, "lease_changed") if isinstance(why, str) else "lease_changed")
            self.controller = None; self.control_gen += 1; self._lock(cause, source)
            self.lock_log.emit("release", cause, source)
            self.ev('warn', f'조종권 해제 · {why} → 명령 0 · STOP 잠금')

    def release(self, cid, why, *, cause, source="agent"):
        """정상 넘김 (팀장 11/28 19:24): 조종권만 놓는다. 0 · 입력 폐기 · 다음 비영은 새 손 뗌 뒤. 잠그지 않고,
        이미 있던 잠금 (STOP · 넘어짐 · 고장 · 끊김) 은 그대로 둔다."""
        if self.controller == cid:
            self.controller = None; self.control_gen += 1; self._void()
            self.lock_log.emit("release", cause, source)
            self.ev('ok', f'조종권 넘김 · {why} → 명령 0 · 잠금 없음')

    def cmd(self, cid, axes):
        """axes = valid_axes() 결과. None(형식 오류)이면 그 요청은 0 + 무효화."""
        if cid != self.controller:
            return
        if axes is None:
            if not self.bad_input:
                self.ev('warn', '형식 오류 입력 → 명령 0')
            self.lock_log.emit('stop', 'input_invalid')
            self.bad_input = True; self._void(); return
        self.bad_input = False
        block = self.sim_block()
        if self.latch or self.reset_pending or self.resume_pending or (block and not self._gap_only(block)):
            self._void(); return                 # 잠금·대기·끊김 중 입력은 버린다 — 풀린 뒤 새 손 뗌부터
        self.intent = axes; self.intent_t = self.now()
        self.lock_log.healthy(self.intent_t)
        if self.velocity_projection(*axes) == (Z, ''):
            self.need_neutral = False

    def stop(self, who, *, cause=None, source="agent"):
        if not self.latch:
            self.ev('bad', f'STOP 요청 · 명령 0 잠금 ({who})')
        elif self.resume_pending:
            self.ev('bad', f'STOP ({who}) · 재개 요청 취소')
        if who == "server STOP" and cause is None:
            cause, source = "unknown", "server"
        cause = cause if cause is not None else (STOP_CAUSES.get(who, "other_stop") if isinstance(who, str) else "other_stop")
        self._lock(cause, source)   # 이미 잠겼어도 세대 +1 — 확인창 동안 누른 남의 STOP 을 resume 이 풀지 못하게
        # Fixed labels only: who can contain a caller-supplied reason or identity.
        reason = who if isinstance(who, str) and who in {'startup', 'connection/reconnection', 'link grace expired',
            'output stalled', 'wire generation exhausted', 'protocol mismatch',
            'history storage blocked', 'history storage unavailable', 'outgoing queue full',
            'server authorization rejected', 'client shutdown', 'invalid lease', 'server STOP'} else 'other_stop'
        self._safety_log.emit('stop', reason, _log_source(2), stop_gen=self.stop_gen)

    def forget_input(self):
        """받아 둔 조종 입력만 버린다 (잠금 · 손 뗌 요구 · 조종권 그대로). 몸 피드백 공백 전 · 공백 중 입력이 복구 뒤 저절로
        다시 나가지 않게 (setup.runtime._feedback_step · Codex 12/08 20:17 막음 1). 다음 움직임은 새로 받은 입력부터."""
        self.intent = Z; self.intent_t = -1e9

    def halt(self, who, *, cause=None):
        """사람 STOP 이 아닌 시작 · 연결 바뀜 · 출력 멈춤: 속도 0 을 내고 입력을 버린다 (다음 움직임은 손 뗌 한 번 뒤).
        잠그지 않는다 (latch · stop_gen 그대로). 팀장 12/01 · 12/04: STOP 은 음성 STOP 과 앱 STOP 둘뿐, 서버 · 에이전트가
        스스로 거는 잠금은 없다 (12/06 08:01 Codex VERIFY-FINAL7 3 번). 이미 걸린 잠금 (사람 STOP 등) 은 그대로 둔다."""
        cause = cause or (STOP_CAUSES.get(who, 'other_stop') if isinstance(who, str) else 'other_stop')
        self._void(); self.out = Z; self.resume_pending = None if not self.latch else self.resume_pending
        self.lock_log.emit('stop', cause, 'agent')
        reason = who if who in {'startup', 'connection/reconnection', 'output stalled'} else 'other_stop'
        self._safety_log.emit('stop', reason, _log_source(2), stop_gen=self.stop_gen)

    def resume(self, cid, gen=None):
        """조종권 · 앱 래치 · 시뮬이 STOP 을 확인한 상태에서만. 성공해도 시뮬 해제 확인 전까지 0.
        gen(«조종 시작» 확인 때 본 stop_gen)이 오면 지금 세대와 같을 때만 — 다르면 거부(재시도 0, 사람 재확인). None = 옛 클라이언트(따로 누르는 «STOP 해제», 그 순간의 사람 행동)"""
        why = ('조종권 없음' if cid != self.controller else '잠금 아님' if not self.latch
               else '잠금 세대 다름 · 확인 뒤 새 STOP·잠금(조종 시작을 다시 누르세요)' if gen is not None and gen != self.stop_gen
               else '리셋 처리 중' if self.reset_pending else '재개 확인 대기 중' if self.resume_pending
               else self._unlock_block() or ('' if self.st['stop_requested'] else '시뮬 STOP 확인 전 — 잠시 뒤'))
        if why:
            diagnostic_reason = {
                '조종권 없음': 'no_controller', '잠금 아님': 'not_latched',
                '잠금 세대 다름 · 확인 뒤 새 STOP·잠금(조종 시작을 다시 누르세요)': 'generation_mismatch',
                '리셋 처리 중': 'reset_pending', '재개 확인 대기 중': 'resume_pending',
                '시뮬 STOP 확인 전 — 잠시 뒤': 'sim_stop_unconfirmed',
                '시뮬 상태 미수신': 'sim_unseen', '시뮬 상태 끊김': 'sim_stale',
                '시뮬 리셋 중': 'sim_resetting', '정책 미실행': 'policy_not_running',
            }.get(why, 'sim_busy')
            self.resume_refused = diagnostic_reason
            self._safety_log.emit('resume_rejected', diagnostic_reason, _log_source(), stop_gen=self.stop_gen)
            self.ev('warn', f'STOP 해제 거부 · {why}'); return False
        self.resume_refused = None
        self.resume_pending = (self.now(), self.state_seq); self._void()
        self._safety_log.emit('resume', 'requested', _log_source(), stop_gen=self.stop_gen)
        self.ev('ok', 'STOP 해제 요청 · 시뮬 확인 대기(0 유지)')
        return True

    def boot_resume(self):
        """시뮬 다리의 기동 STOP 을 사람 없이 푼다 (팀장 11/28 20:45 · 12/06 08:10). 앱 (Core) 은 켜질 때 잠그지 않으므로
        잠금 없이 다리 출력만 푼다: 시뮬이 STOP 을 확인했고 (stop_requested) 상태가 신선하고 리셋 · 정책 문제 없을 때 한 번
        (확인이 RESUME_TIMEOUT 안에 안 오면 다시). 움직임은 그 뒤에도 조종권 · 손 뗌 관문 그대로.
        엎드려 정책이 멈춘 몸 (정책 미실행) 도 푼다 (_unlock_block): 과열로 엎드린 채 다시 뜬 시뮬은 기동 STOP 이 풀리지
        않으면 식어도 스스로 서지 않아 (child.mjs 는 STOP 동안 엎드려 기다림) 걷기 칸이 영영 열리지 않았다 (Codex
        VERIFY-AME2-C9 · K-18 · K-10). 정책이 멈춘 동안 명령은 applied 가 그대로 0 으로 막는다.
        옛 길 (잠긴 Core 의 기동 잠금) 은 아래 그대로 둔다."""
        if (self.boot_release and not self.latch and not self.resume_pending and not self.reset_pending
                and not self._unlock_block() and self.st['stop_requested']
                and (self.boot_unlock_at is None or self.now() - self.boot_unlock_at > RESUME_TIMEOUT)):
            self.boot_unlock_at = self.now()
            self._safety_log.emit('resume', 'sim_boot_release', _log_source(), stop_gen=self.stop_gen)
            self.ev('ok', '시뮬 기동 STOP 풀기 (앱 잠금 없음)')
            return True
        if (not self.boot_release or not self.latch or self.controller is not None or self.resume_pending
                or self.reset_pending or self.sim_block() or not self.st['stop_requested']):
            return False
        self.resume_pending = (self.now(), self.state_seq); self._void()
        self._safety_log.emit('resume', 'sim_boot_release', _log_source(), stop_gen=self.stop_gen)
        self.ev('ok', '시뮬 기동 잠금 풀기 요청 · 시뮬 확인 대기(0 유지)')
        return True

    def reset_begin(self, cid, ready):
        why = self.sim_busy or ('조종권 없음' if cid != self.controller else '리셋 처리 중' if self.reset_pending else '' if ready else '리셋 서비스 미연결')
        if why:
            self.ev('warn', f'시뮬 리셋 거부 · {why}'); return False
        self.reset_pending = self.now(); self._lock('reset_requested')
        self.ev('warn', '시뮬 리셋 요청 · STOP 잠금')
        return True

    def reset_done(self, ok, msg):
        if self.reset_pending is None:
            return                                   # 시간 초과로 이미 닫힘
        self.reset_pending = None; self._lock('reset_finished')
        self.ev('ok' if ok else 'bad', f'리셋 {"응답" if ok else "실패"}: {msg} · STOP 유지')

    def busy_sim(self, why):
        """지도 체험 시작 접수: 조종권 해제(누구든) · 0 · STOP 잠금 · 입력 폐기, 끝날 때까지 take·resume·reset·비영 거부(sim_busy). 끝나도 잠금 유지"""
        if self.controller:
            self.drop(self.controller, why)
        self._lock('sim_busy'); self.sim_busy = why

    def want_stop_pub(self):
        """앱이 잠겼는데 시뮬이 아직 STOP 이 아니면 STOP 을 다시 보낸다(재개 대기 중은 제외)."""
        if not self.latch or self.resume_pending or (self.st and self.st['stop_requested']):
            return False
        if (self.physical and self._still_since is not None and self._still_gen == self.stop_gen
                and self.now() - self._still_since >= STILL_QUIET_S):
            if not self._quiet_logged:
                self._quiet_logged = True
                logging.getLogger('foothold_agent.safety').warning(
                    'GO2_STOP_QUIET 실기 측정 정지 %.1f s · 정지 재발행 멈춤 stop_gen=%d', STILL_QUIET_S, self.stop_gen)
            return False   # 잠금은 그대로. 다시 움직이면 (body_still 거짓) 재발행
        return True

    def applied(self):
        """지금 보낼 명령. 20 Hz 로 부른다."""
        now = self.now()
        if self.reset_pending is not None and now - self.reset_pending > RESET_TIMEOUT:
            self.reset_pending = None; self.ev('bad', f'리셋 응답 없음 {RESET_TIMEOUT:.0f} s · STOP 유지')
        if self.resume_pending and now - self.resume_pending[0] > RESUME_TIMEOUT:
            self.resume_pending = None; self.ev('warn', 'STOP 해제 확인 없음 · 잠금 유지(다시 누르세요)')
            self._safety_log.emit('resume', 'confirmation_timeout', _log_source(), stop_gen=self.stop_gen)
        block = self.sim_block()
        if block:
            if self.sim_was_ok:
                self.lock_log.emit('stop', {'시뮬 상태 미수신': 'sim_unseen', '시뮬 상태 끊김': 'sim_stale',
                    '시뮬 리셋 중': 'sim_resetting', '정책 미실행': 'policy_not_running'}.get(block, 'sim_busy'))
                self.ev('warn', f'{block} → 명령 0 · 입력 버림')
            if self.resume_pending and self._unlock_block():  # 엎드림 (정책 미실행) 은 풀기를 취소하지 않는다
                self.resume_pending = None; self.ev('warn', '재개 요청 취소 · 시뮬 상태 이상')
                self._safety_log.emit('resume', 'sim_block_cancelled', _log_source(), stop_gen=self.stop_gen)
            self.sim_was_ok = False; self.reason = block
            if not self._gap_only(block):
                self._void()
            return Z
        self.sim_was_ok = True
        if self.controller is None:
            self.reason = '조종권 없음'; return Z
        if self.reset_pending:
            self.reason = '시뮬 리셋 처리 중'; return Z
        if self.resume_pending:
            self.reason = 'STOP 해제 확인 대기'; return Z
        if self.latch:
            self.reason = 'STOP 요청 · 명령 잠금'; return Z
        if now - self.intent_t > DEAD:
            if self.intent != Z:
                self.lock_log.emit('stop', 'input_deadman')
                self.ev('warn', '입력 끊김 0.3 s → 명령 0')
                # 입력 끊김으로 스스로 섰으면 잠금 없이 0, 다시 움직임은 중립 (0) 입력 한 번 뒤 (12/06 Codex NOLATCH4 2 ·
                # 3102 유무와 상관없이 같은 규칙). 12/05 task_984d 의 「누른 채 다시 오는 입력은 바로 움직임」 을 대신한다.
                # 12/09: 실기에서는 손 뗌을 요구하지 않는다 (방향키 공백 뒤 누른 채 다음 입력이 곧 움직임 · 팀장 01:04)
                self.need_neutral = not self.physical
            self.intent = Z; self.intent_t = -1e9; self.reason = ''; return Z
        c, why = self.velocity_projection(*self.intent)
        if self.need_neutral and c != Z:
            self.reason = '손을 한 번 뗀 뒤 다시 누르세요'; return Z
        self.reason = why
        return cap_planar(c, self.speed_cap)
