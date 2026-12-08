"""걷기 모드 요청 하나 (계약 apps/contracts AgentGait · GaitResult · GaitState, PR #525).

길 (멈춰 있을 때만, 실기 0 회):
  순정 (FACTORY, START 표시 파일 없음)
    classic -> 순정 SDK ClassicWalk(True), sport -> ClassicWalk(False). 기존 동작 일감 (actions.py) 을 그대로 써서
    정지 · 서 있음 · 조종권 · STOP 취소 관문이 같다. SDK 접수가 끝 (SUCCEEDED · OK), 실제 걸음 바뀜 확인 아님.
    start -> 실행기 키 START+UP (StartPolicy, A7 11/29 팀장 17:41 「앱으로 바꿔도 리모컨과 같은 결과」).
      실행기는 Jetson 이 켜질 때 이미 순정으로 떠 있고, 앱 키를 그 주기 리모컨 키에 더한다: 리모컨 위+Start 와
      같은 runner start() 길과 관문 (LowState 신선도 · 기울기). 이쪽 관문: 조종권 · 정지 잠금 없음 · 앱 STOP 없음 ·
      서 있음 · 실측 정지 (순정 동작과 같음). 실행기는 앱 STOP 중이면 IGNORED stopped, 리모컨 쓰는 중이면 remote.
      보냄 RUNNING · RUNNER_SENT -> 실행기 STARTED 면 RUNNING · RUNNER_STARTED (이 요청의 회신) -> START 표시 파일이 있고 실행기 상태
      (0.2 초 안) 가 policy 면 SUCCEEDED · OK (표시 파일만으로는 아님: 서기 전에 생긴다).
      20 초 안에 안 붙으면 GAIT_TIMEOUT. 실행기 앱 입력 (FH_START_MOVE_PORT) 이 없으면 GAIT_UNSUPPORTED.
    ame2 -> 같은 관문으로 실행기 START+DOWN (FH_AME2_ENABLED=1).
      AME-2 다리 (FH_AME2_BRIDGE_SERVICE, ame2_bridge_service.py · 팀장 12/08 20:29) 가 설정돼 있으면 먼저 다리를 켠다:
      RUNNING · BRIDGE_STARTING -> 켜진 것을 보면 키 (RUNNER_SENT). 실행기가 자세 · 지도 낡음 (no_map_source · pose_stale ·
      map_stale · depth_stale) 으로 거절하면 BRIDGE_WAIT_S 안에서 RETRY_S 마다 다시 보낸다 (다리 첫 격자 기다림, 12/07 21:01
      「START 에서 AME-2 안 바뀜」). 다리 켜기 실패 · 마감은 REJECTED · GAIT_NOT_READY (몸은 그대로, 키는 안 나갔거나 거절됨).
      다리는 실행기가 순정으로 돌려주거나 start 정책을 말한 채 3 초가 지나면 끈다.
      리모컨 아래+Start (팀장 12/01 「어떤 모드든 리모컨 · 앱 · 음성 모두」): 다리가 꺼져 있으면 실행기는 그 누름을 안전하게
      거절한다 (몸 그대로). 에이전트가 누름을 보면 같은 길로 다리를 켜고, 준비되면 자기가 START+DOWN 키를 보낸다
      (요청 번호 remote-ame2-<n>, 조종권 관문 없음 · 리모컨을 쥔 사람의 요청. 실행기 'remote' 거절도 마감 안에서 다시).
  START / AME-2 (LOWLEVEL, 실행기가 쥠)
    classic -> 실행기 키 START+RIGHT (ClassicWalk), sport -> START+LEFT (FreeWalk). 실행기가 멈춘 뒤 1 초를 다시
      확인하고 앉아 순정으로 넘긴다. 보냄 RUNNING · RUNNER_SENT -> 실행기 STARTED 면 RUNNING · RUNNER_STARTED ->
      표시 파일이 사라지고 순정 SportModeState 로 확인되면 SUCCEEDED · OK (mai 11/30 23:45, 표시 파일만으로는 아님:
      실행기는 앉힌 채 순정으로 돌려줄 때 지운다). classic 은 error_code 2010 이고 서 있음, sport 는 error_code 100 이고
      서 있음 (2010 이 아닌 것만으로는 아님, reviewer). 20 초 안에 확인이 안 되면 GAIT_TIMEOUT.
    start / ame2 -> 같은 정책이면 즉시 OK. 다른 정책으로 바꿀 때는 같은 실행기 키를 보내고 신선한 정책 이름으로 확인한다.

걸음 칩 (state().gait, 서버로는 metrics.gait_mode): Go2 X 1.1.15 SportModeState 의 mode · gait_type 은 늘 0 이고
하위 모드를 가르는 값은 error_code 하나 (11/30 trace 조사). 2010 = 순정 Classic (리모컨 START+RIGHT · 실행기 넘김 직후
100 -> 2010, LEFT · RIGHT 로 100 복귀), 100 = 순정 Sports (Agile).
규칙 (팀장 12/01 00:30, 짐작 없음 · 12/03 15:00 「앉기 코드 정확히」):
  순정: 2010 'classic' · 100 'sport'. 칩 (state) 은 아래 자세 · 동작 코드 (POSE_CODES) 동안 마지막으로 본 2010 · 100 의 모드를 그대로
  (앉거나 엎드려도 순정의 걸음 설정은 그대로, 다시 서면 그 값이 다시 나온다). 본 적이 없으면 None. 그 밖의 값 · 끊김 (신선한 표본 없음) 도
  기억한 모드 (팀장 12/08 14:26 「앉기 직전 모드를 기억하고 있던 건 화면에 안 나오지?」, 전에는 모름), 표에 없는 값은 바뀔 때 한 번
  GO2_GAIT_UNKNOWN error_code=<n>. 순정 일어서기는 앞 모드를 그대로 잇는다 (팀장 12/03 18:06: Classic 엎드림 →
  L2+A = Classic). 기억은 파일 (memory_path) 에도 남겨 에이전트 재시작 · 재부팅 뒤에도 쓴다. 끊김 동안에도 칩은 기억한 모드 (12/08).
  저수준 (START 표시 파일) 동안 칩은 정책 이름이고 기억 (파일 포함) 은 지우지 않는다
  (팀장 12/04 00:09 「엎드렸는데 이전 모드 기록한다 하지 않았냐」: 12/03 22:44 Sports 에서 엎드리는 길 100 -> 2009 -> 1002 -> 2006 -> 1001 의
  2009 가 표에 없어 파일을 지웠다, owner-0124/mode-mem-0021). 기억은 다음 2010 · 100 이 고친다 (실행기가 돌려줄 때도 고른 모드로 서며 온다).
  mode() (스캔 Classic 확인 · 알림 말) 는 기억을 쓰지 않는다.
  전원을 켜 스스로 일어서면 실제 100 이 와서 바로 고쳐진다 (그 전 엎드린 동안은 파일 값). 앉았다 R1+B = Sports 는 실측 대기.
  자세 · 동작 코드 표 (Go2 X 1.1.15 · Jetson r6 기록 GO2_POSTURE, 12/03 14:05 ~ 15:22. Unitree 공식 정의는 못 찾음: 문서 사이트는
  스크립트로만 그려져 내려받지 못했고 순정 앱 2.0.0 묶음에도 표가 없음. 이름은 기록 장면에서 붙인 것):
    1001 엎드려 힘 뺌 (높이 0.07, 리모컨 엎드리기 끝 · 일어서기 시작)   1002 서서 잠금 (0.07 → 0.32, 일어서기 · 엎드리기 첫 단계)
    1004 엎드리는 중 (0.31)   1006 동작 시작 · 끝 (0.33 · 0.23, 앉기 앞뒤 · Sport 동작)   1007 앉음 (0.23)
    1008 동작 하나 (앞 동작, 0.22)   1013 동작 뒤 다시 서는 중 (0.22 ~ 0.31, 다음은 100)
    2004 앱 정지 뒤 엎드림 (0.07)   2006 Classic 쪽 엎드리는 중 (0.34, 1002 와 1001 사이)
  1009 · 1016 · 1091 · 2005 · 2013 은 앞 부팅 기록에 있었지만 장면을 확인 못 해 모르는 값으로 둔다.
  저수준: 실행기 상태 응답의 policy 칸 그대로 ('start' · 'ame2'). 칸이 없거나 모르는 이름이면 None (start 로 채우지 않음).
  끊김 · 신선한 상태 없음 (SportModeState · 실행기 상태 0.2 초): None.
"""
import logging
import os

from .actions import settled

LOG_BRIDGE = logging.getLogger(__name__)

GAITS = ('classic', 'sport', 'start', 'ame2')
RUNNER_KEY = ('START+RIGHT', 'ClassicWalk')
RUNNER_KEYS = {'classic': RUNNER_KEY, 'sport': ('START+LEFT', 'FreeWalk')}   # runner_cpp/src/app_input.cpp
CLASSIC_STATE = 2010   # 순정 Classic 중 SportModeState.error_code (Go2 X 1.1.15 실측, 11/30 trace 조사)
SPORT_STATE = 100      # 순정 Sports (Agile) 중 error_code (GO2-SERVER-DRIVE.md Motion Services V2, 팀장 12/01 00:30)
FACTORY_GAITS = {CLASSIC_STATE: 'classic', SPORT_STATE: 'sport'}
# 일어섬 알림 말 (팀장 12/03 17:50 「L2+A · 앱 일어서기에 풋홀드 준비됐습니다」) 이 보는 자세 쪽. 순정 error_code 는 Go2 X 1.1.15
# r6 기록 표 (owner-0124/LAG-1203.md 2 절 · VOICE-MODE-1745.md 1 절, 17:41:09 리모컨 L2+A 일어섬 1001 -> 1002 height 0.07 -> 0.33).
# 엎드림 · 앉음 쪽 -> 서 있음 쪽 바뀜이 일어섬. 그 사이 단계 (1004 · 1006 · 1008 · 2006) 와 모르는 값은 None (앞 쪽을 그대로 둠).
STAND_DOWN_CODES = frozenset((1001, 2004, 1007))       # 엎드려 힘 뺌 · 앱 정지 뒤 엎드림 · 앉음
STAND_UP_CODES = frozenset((1002, 1013, 100, 2010))    # 서서 잠금 (L2+A 일어섬 첫 값) · 앉음에서 다시 섬 · Sports · Classic
# 실행기 phase: damping = 저수준 엎드려 힘 뺌 -> acquiring -> standing_up = 다시 서기 (리모컨 L2+A · 앱 다시 서기,
# runner.cpp tick 의 damping 분기). acquiring 은 쥐기 시도일 뿐 (거절되면 damping 으로 돌아감, Codex 18:27) 이라 사이 단계 (None).
# returning · recovering = 실행기가 순정으로 넘기는 중 (넘긴 뒤 순정이 다시 세우는 것은 일어섬 말이 아님).
STAND_PHASES = {'damping': 'down', 'standing_up': 'up', 'policy': 'up',
                'returning': 'handover', 'recovering': 'handover'}
# 앉음 · 엎드림 · 동작 코드: 그동안 칩은 마지막 순정 모드 그대로 (머리 「걸음 칩」 표, 12/03 r6 기록)
POSE_CODES = frozenset({1001, 1002, 1004, 1006, 1007, 1008, 1013, 2004, 2006})
DEADLINE_S = 20.   # 실행기 넘김 (앉기 2 초 · 모드 선택 · 다시 서기 · 걸음 선택) 상한
# 동작 일감 코드 -> 계약 GaitRejectCode. 나머지 SDK 실패는 GAIT_SDK_ERROR.
ACTION_CODES = {
    'SDK_ACCEPTED': 'OK', 'BODY_CONFIRMED': 'OK', 'MOVING': 'GAIT_MOVING', 'STALE_STATE': 'GAIT_MOVING',
    'STANDING_REQUIRED': 'GAIT_NOT_STANDING', 'BUSY': 'GAIT_BUSY', 'DUPLICATE': 'GAIT_BUSY', 'START_ACTIVE': 'GAIT_BUSY',
    'NOT_AUTHORIZED': 'GAIT_LEASE_LOST', 'AUTHORITY_LOST': 'GAIT_LEASE_LOST', 'TIMEOUT': 'GAIT_TIMEOUT',
    'STOPPED': 'GAIT_CANCELLED', 'UNSUPPORTED': 'GAIT_UNSUPPORTED',
}
START_KEY = ('START+UP', 'StartPolicy')
POLICY_KEYS = {'start': START_KEY, 'ame2': ('START+DOWN', 'Ame2Policy')}
RUNNER_REASONS = {'stopped': 'GAIT_LATCHED', 'not_stopped': 'GAIT_MOVING', 'remote': 'GAIT_BUSY', 'busy': 'GAIT_BUSY', 'phase': 'GAIT_NOT_STANDING',
                  # AME-2 refusals (runner.cpp ame2_unready): no model, no pose / map source, stale pose or map
                  'not_loaded': 'GAIT_NOT_READY', 'no_map_source': 'GAIT_NOT_READY', 'pose_stale': 'GAIT_NOT_READY',
                  'map_stale': 'GAIT_NOT_READY', 'depth_stale': 'GAIT_NOT_READY'}
BRIDGE_WARMING = frozenset({'no_map_source', 'pose_stale', 'map_stale', 'depth_stale'})   # 다리가 막 켜져 첫 자세 · 격자 전
BRIDGE_WAIT_S = 15.   # 다리 켜기 + 첫 자세 · 격자까지 기다리는 한도 (넘으면 거절, 몸은 그대로)
RETRY_S = .5          # 실행기가 낡음으로 거절한 뒤 다시 보내는 간격
BRIDGE_NOT_READY_TEXT = 'AME-2 지형 입력이 준비되지 않아 전환하지 않았습니다. 지금 모드를 유지합니다.'


MEMORY_FILE = os.path.join(os.path.expanduser('~'), '.local', 'state', 'foothold', 'last-factory-gait')


def memory_path():
    """마지막 순정 모드 파일 (재부팅에도 남는 자리, /tmp 아님). FH_GAIT_MEMORY_FILE 로 바꿀 수 있다 (시험)."""
    return os.environ.get('FH_GAIT_MEMORY_FILE') or MEMORY_FILE


MEMORY_MAX_AGE_S = 12 * 3600   # 이보다 오래된 값은 믿지 않는다 (쓰기 · 지우기가 끝내 실패해 남은 옛 값 거르기)
MEMORY_REFRESH_S = 600         # 같은 모드가 이어지면 이만큼마다 시각을 새로 적는다
MEMORY_RETRY_S = 1.            # 디스크가 메모리와 다르면 이 간격으로 다시 쓴다 (권한 복구 뒤 따라잡기)
MEMORY_TRIES = 3


def read_memory(path, now=None):
    """'v1 <classic|sport> <unix 초>' 만 믿는다. 없음 · 읽기 실패 · 다른 꼴 · MEMORY_MAX_AGE_S 넘음 · 앞날 시각은 None (모름)."""
    import time
    try:
        with open(path, encoding='ascii') as f:
            parts = f.read(64).split()
        stamp = float(parts[2]) if len(parts) == 3 else None
    except (OSError, ValueError):
        return None
    now = time.time() if now is None else now
    if stamp is None or parts[0] != 'v1' or parts[1] not in ('classic', 'sport') or not -60 <= now - stamp <= MEMORY_MAX_AGE_S:
        return None
    return parts[1]


def write_memory(path, gait, now=None):
    """디스크를 gait 로 맞춘다 (None 이면 지움). MEMORY_TRIES 번까지 하고, 지우기가 막히면 빈 값을 덮어써 본다.
    반쯤 쓴 파일이 남지 않게 옆 파일에 쓰고 바꿔 단다. 맞췄으면 참. 끝내 실패하면 거짓 (부르는 쪽이 나중에 다시)."""
    import logging, time
    now = time.time() if now is None else now
    error = None
    for _ in range(MEMORY_TRIES):
        try:
            if gait is None:
                try:
                    os.remove(path)
                except FileNotFoundError:
                    pass
                except OSError:
                    with open(path, 'w', encoding='ascii') as f:   # 폴더가 막혀 지우지 못하면 믿을 수 없는 값으로 덮는다
                        f.write('none\n')
                return True
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = path + '.tmp'
            with open(tmp, 'w', encoding='ascii') as f:
                f.write(f'v1 {gait} {now:.0f}\n')
            os.replace(tmp, path)
            return True
        except OSError as e:
            error = e
    logging.getLogger(__name__).warning('GO2_GAIT_MEMORY write failed: %s', type(error).__name__)
    return False


def valid(request_id, gait):
    return isinstance(request_id, str) and 1 <= len(request_id) <= 128 and gait in GAITS


class Gait:
    def __init__(self, sink):
        self.sink = sink
        self.ame2_enabled = os.environ.get('FH_AME2_ENABLED') == '1'
        from .ame2_bridge_service import BridgeService
        # AME-2 다리를 이 요청이 켜고 끈다 (설정이 없으면 None: 다리는 밖에서 켜 둔다고 보는 옛 길)
        self.bridge = BridgeService.configured(os.environ, now=sink.now) if self.ame2_enabled else None
        self.result = None
        self.pending = None   # dict(request_id, gait, route='factory' | 'runner', deadline)
        self._unknown_code = None   # 마지막으로 기록한 모르는 error_code (바뀔 때만 다시 기록)
        self._ame2_presses = 0      # 본 리모컨 아래+Start 누름 수 (remote.RemoteActivity.ame2_presses)
        # 마지막으로 본 순정 모드 (2010 · 100). 자세 · 동작 코드 동안 칩이 지킨다. 재시작 · 재부팅에도 이어 쓰게 파일에 (팀장 12/03 18:06)
        self._memory_path = memory_path()
        self._last_factory = read_memory(self._memory_path)
        self._disk_ok, self._disk_at, self._disk_try = True, 0., float('-inf')   # 디스크가 메모리와 같음 · 마지막으로 맞춘 · 시도한 벽시계

    def _report(self, request_id, gait, status, code, sdk_code=None, message=None):
        self.result = dict(request_id=request_id, gait=gait, status=status, code=code, sdk_code=sdk_code)
        if code == 'GAIT_NOT_READY':   # 계약 GaitResult.message: 이 코드에만 문구, 다른 코드는 칸 없음 (= null)
            from ..policy.ame2 import NOT_READY_TEXT
            self.result['message'] = message or NOT_READY_TEXT

    def request(self, request_id, gait, lease, *, moving, latched, scan=False, rise=True):
        """한 요청. 참이면 순정 동작 일감이 잡혔다 (부르는 쪽이 Core 를 정지로 묶는다, 동작 요청과 같음).
        정지 잠김이면 어느 길이든 아무것도 시작하지 않는다 (SF-02: 넘김 키는 몸을 다시 세운다).
        scan: 스캔 시작이 내는 순정 Classic 바꾸기 (팀장 12/04 17:54 「스캔 시작 누르면 바로 모드 전환」). 순정 길에서는
        연결 · 자세 · 동작이 건 출력 잠금 (s.latched) 으로 막지 않고, 엎드림 · 앉음이면 먼저 일어선다 (chain.py).
        앱 STOP (사람 STOP · 실행기 잠김, s._operator_stop) 과 부르는 쪽이 넘긴 latched 는 그대로 막는다.
        rise=False (스캔 끝 되돌리기): 엎드림 · 앉음이면 일어서지 않고 GAIT_NOT_STANDING 으로 거절한다. 자세는 이 잠금 안,
        순정 일감을 잡기 바로 전에 본다 (팀장 원칙: 사람이 시키지 않으면 일으키지 않음 · Codex 12/08 20:19 표본 끼어듦)."""
        from .sink import start_active
        s = self.sink
        with s._lock:
            if self.pending is not None:
                self.refresh()
            lowlevel = start_active()
            running = self.policy if lowlevel else None
            output_latch = s.latched and not (scan and not lowlevel and not s._operator_stop)
            code = ('GAIT_LATCHED' if latched or output_latch else
                    'GAIT_NOT_READY' if gait == 'ame2' and running != 'ame2'
                    and (not self.ame2_enabled or s.runner is None) else
                    'GAIT_LEASE_LOST' if not s.posture_authorized(lease) else
                    'GAIT_BUSY' if self.pending is not None or s.chain.active else   # 이어 하기 도중 (검토 C2)
                    'GAIT_MOVING' if moving else None)
            if code is None and gait in POLICY_KEYS:
                if gait == running:
                    self._report(request_id, gait, 'SUCCEEDED', 'OK')
                    return False
                if s.runner is None or (lowlevel and not self.ame2_enabled):
                    code = 'GAIT_BUSY' if lowlevel and s.runner is not None and running is None else 'GAIT_UNSUPPORTED'
                elif s._operator_stop:
                    code = 'GAIT_LATCHED'
                elif s.actions.busy or s._posture is not None or (lowlevel and running is None):
                    code = 'GAIT_BUSY'
                else:
                    code = self._still_standing() if not lowlevel else None  # runner checks low-level stillness
                if code is None and gait == 'ame2' and self.bridge is not None:
                    return self._bridge_request(request_id)
                if code is None:
                    return self._send_runner(request_id, gait, POLICY_KEYS[gait], 'start_key')
            elif code is None:
                if not lowlevel:
                    # 순정 걸음 설정은 서 있을 때만 바뀐다. 엎드림 · 앉음이면 거절하지 않고 먼저 일어선 뒤 바꾼다 (스캔 길과 같은
                    # 이어 하기 · 팀장 12/01 · 12/06 19:33 「모드 때문에 안 됨 금지 · 에이전트가 알아서」). 12/08 13:45 실기: 엎드린 채
                    # Classic 이 GAIT_NOT_STANDING 으로만 끝나 앱은 계속 Sports (demo-fix-1405).
                    steps = self._scan_prepare()
                    if steps is not None and not rise:
                        self._report(request_id, gait, 'REJECTED', 'GAIT_NOT_STANDING')
                        return False
                    if steps is not None:
                        # 엎드림 · 앉음: 일어서기 (RiseSit) 뒤 ClassicWalk. 마지막 단계가 이 요청 번호라 결과는 같은 칸
                        queued = s._chain_request('action', request_id, 'ClassicWalk', lease, steps,
                                                  params={'enabled': gait == 'classic'}, hold=False)
                    else:
                        queued = s.actions.request(request_id, 'ClassicWalk', {'enabled': gait == 'classic'}, lease, False,
                                                   hold=not scan)   # 스캔 바꾸기 · 되돌리기는 잠금 · StopMove 없이
                    self.pending = dict(request_id=request_id, gait=gait, route='factory', deadline=None)
                    self.refresh()
                    return queued
                if s.runner is None:
                    code = 'GAIT_UNSUPPORTED'
                elif s.actions.busy or s._posture is not None:
                    code = 'GAIT_BUSY'
                else:
                    return self._send_runner(request_id, gait, RUNNER_KEYS[gait], 'runner')
            self._report(request_id, gait, 'REJECTED', code)
            return False

    def _scan_prepare(self):
        """순정 걸음 바꾸기의 앞 단계 (chain 단계 목록) 또는 None (서 있음: 바로). 스캔 · 앱 단추 둘 다."""
        from .chain import SITTING
        sample = self.sink._posture_sample()
        if sample.get('state') == 'LYING':
            return [('posture', 'stand_up'), ('action', 'ClassicWalk')]
        if sample.get('state') in SITTING or sample.get('mode') == 10:
            return [('action', 'RiseSit'), ('action', 'ClassicWalk')]
        return None

    def _still_standing(self):
        """순정 동작 일감 (Actions.reason) 과 같은 실측 관문: 명령 · 경사 속도 0, 몸 정지, 서 있음."""
        s = self.sink
        sample = s._posture_sample()
        return ('GAIT_MOVING' if sample.get('sequence', -1) < 0 or s.pending != (0., 0., 0.)
                or s._ramp_velocity != (0., 0., 0.) or not settled(sample) else
                'GAIT_NOT_STANDING' if sample['state'] != 'STANDING' else None)

    def _send_runner(self, request_id, gait, key, route):
        s = self.sink
        try:
            s.runner.key(*key, request_id)
        except OSError:
            self._report(request_id, gait, 'FAILED', 'GAIT_SDK_ERROR')
            return False
        self.pending = dict(request_id=request_id, gait=gait, route=route, deadline=s.now()+DEADLINE_S)
        self._own(self.pending, 'RUNNING', 'RUNNER_SENT')
        if route == 'start_key':
            s._wait_operator_neutral = True
        return False

    def _bridge_request(self, request_id):
        """AME-2 요청: 다리를 켜 달라고 하고, 켜져 있으면 바로 키 (낡음 거절이면 다시), 아니면 BRIDGE_STARTING 으로 기다린다."""
        s = self.sink
        state = self.bridge.want()
        if state == 'active':
            self._send_runner(request_id, 'ame2', POLICY_KEYS['ame2'], 'start_key')
            if self.pending is not None:
                self.pending['bridge_deadline'] = s.now() + BRIDGE_WAIT_S
            return False
        now = s.now()
        self.pending = dict(request_id=request_id, gait='ame2', route='start_key', bridge_deadline=now + BRIDGE_WAIT_S,
                            deadline=now + BRIDGE_WAIT_S + DEADLINE_S, next_try=now)
        self._own(self.pending, 'RUNNING', 'BRIDGE_STARTING')
        s._wait_operator_neutral = True
        return False

    def _bridge_try(self, p):
        """refresh 마다: 다리가 켜졌으면 (RETRY_S 간격) 관문을 다시 보고 키를 보낸다. 실패 · 마감이면 거절 (몸은 그대로)."""
        from .sink import start_active
        s = self.sink
        state = self.bridge.state
        if state == 'failed' or s.now() >= p['bridge_deadline']:
            self.pending = None
            LOG_BRIDGE.warning('AME2_BRIDGE not_ready state=%s', state)
            self._report(p['request_id'], 'ame2', 'REJECTED', 'GAIT_NOT_READY', message=BRIDGE_NOT_READY_TEXT)
            return
        if state != 'active' or s.now() < p['next_try']:
            return
        lowlevel = start_active()
        code = ('GAIT_BUSY' if s.actions.busy or s._posture is not None or s.chain.active or (lowlevel and self.policy is None) else
                None if lowlevel else self._still_standing())
        if code is None and lowlevel and self.policy == 'ame2':
            self.pending = None
            self._report(p['request_id'], 'ame2', 'SUCCEEDED', 'OK')
            return
        if code is not None:
            self.pending = None
            self._report(p['request_id'], 'ame2', 'REJECTED', code)
            return
        try:
            s.runner.key(*POLICY_KEYS['ame2'], p['request_id'])
        except OSError:
            self.pending = None
            self._report(p['request_id'], 'ame2', 'FAILED', 'GAIT_SDK_ERROR')
            return
        p['deadline'] = s.now() + DEADLINE_S
        self._own(p, 'RUNNING', 'RUNNER_SENT')

    def _remote_ame2(self):
        """리모컨 아래+Start 를 새로 봤고 다리가 아직 안 켜졌으면 앱 요청과 같은 길 (_bridge_request) 로 넘긴다.
        다른 요청 · 앱 STOP · 이미 AME-2 이면 아무것도 안 한다 (다리가 켜져 있으면 실행기가 리모컨 키를 바로 받는다)."""
        from .sink import start_active
        s = self.sink
        remote = getattr(s, 'remote', None)
        presses = getattr(remote, 'ame2_presses', 0)
        if presses == self._ame2_presses:
            return
        self._ame2_presses = presses
        if (self.bridge.state == 'active' or self.pending is not None or s.runner is None or s._operator_stop
                or (start_active() and self.policy == 'ame2')):
            return
        self._bridge_request(f'remote-ame2-{presses}')
        if self.pending is not None:
            self.pending['remote'] = True

    def _bridge_tick(self):
        """다리 켜 둠 · 끔 (refresh 마다). AME-2 로 가는 중 · AME-2 중이면 켜 둠, 순정 · start 정책이면 끔 (OFF_GRACE_S 뒤).
        정책 밖 (앉기 · 서기 · 넘김 중) · 실행기 응답 없음은 모름이라 그대로 둔다."""
        from .sink import start_active
        b, p = self.bridge, self.pending
        if b is not None:
            self._remote_ame2()
            p = self.pending
        if b is None or (p is not None and p['gait'] == 'ame2' and p['route'] == 'start_key'):
            return
        if not start_active():
            b.unused()
            return
        running = self.policy
        if running == 'ame2':
            b.want()
        elif running == 'start':
            b.unused()

    def runner_pending(self):
        return self.pending is not None and self.pending['route'] == 'runner'

    def start_key_pending(self):
        p = self.pending   # 한 번만 읽는다: 다른 스레드가 사이에 지울 수 있다
        return p is not None and p['route'] == 'start_key'

    def start_key_target(self):
        """넘기는 중인 걸음 이름 (화면 글용, 조정 15:51: AME-2 로 갈 때도 「START 로」 가 나왔음). 넘기는 중이 아니면 None."""
        p = self.pending
        return ('AME-2' if p['gait'] == 'ame2' else 'START') if p is not None and p['route'] == 'start_key' else None

    def cancel(self):
        """실행기 넘김을 끊었다 (앱 STOP · 조종권 회수). 실행기 쪽은 정지 묶음이 다시 서기를 지운다."""
        p = self.pending
        if p is not None and p['route'] in ('runner', 'start_key'):
            self.pending = None
            self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_CANCELLED')

    def _own(self, p, status, code):
        # 결과 칸은 하나라 다른 요청의 거절이 덮을 수 있다: 이 요청의 진행은 pending 에 따로 둔다 (Codex pr550 M7).
        p['code'] = code
        self._report(p['request_id'], p['gait'], status, code)

    def runner_ack(self, ack):
        p = self.pending
        if p is None or p['route'] not in ('runner', 'start_key') or ack.get('request_id') != p['request_id']:
            return
        if p.get('code') != 'RUNNER_SENT':
            return
        if ack['result'] == 'STARTED':
            self._own(p, 'RUNNING', 'RUNNER_STARTED')
        elif (p.get('bridge_deadline') is not None and self.sink.now() < p['bridge_deadline']
              and (ack.get('reason') in BRIDGE_WARMING or p.get('remote') and ack.get('reason') == 'remote')):
            # 다리가 막 켜져 실행기가 아직 자세 · 격자를 못 받음: 거절로 끝내지 않고 다시 보낸다 (_bridge_try)
            p['next_try'] = self.sink.now() + RETRY_S
            self._own(p, 'RUNNING', 'BRIDGE_STARTING')
        else:
            self.pending = None
            # 같은 묶음의 새 STOP 에 버린 키 (Codex r9 P3): 풀기도 같은 묶음이면 stopped:false. 이미 풀렸으니
            # 「잠금 풀기 필요」 (GAIT_LATCHED) 가 아니라 정지가 먼저라 취소된 것으로 알린다.
            code = ('GAIT_CANCELLED' if ack.get('reason') == 'stopped' and ack.get('stopped') is False else
                    RUNNER_REASONS.get(ack.get('reason'), 'GAIT_NOT_STANDING'))
            self._report(p['request_id'], p['gait'], 'REJECTED', code)

    def refresh(self):
        """동작 일감 결과 · 실행기 넘김 끝을 걷기 결과로 옮긴다 (상태 보고마다)."""
        from .sink import start_active
        self._bridge_tick()
        p = self.pending
        if p is None:
            return self.result
        if p['route'] == 'factory':
            r = self.sink.actions.result
            if r is not None and r['request_id'] == p['request_id']:
                if r['status'] == 'RUNNING':
                    self._report(p['request_id'], p['gait'], 'RUNNING', 'STARTED')
                else:
                    code = ACTION_CODES.get(r['code'], 'GAIT_SDK_ERROR')
                    status = 'SUCCEEDED' if code == 'OK' else r['status']
                    self._report(p['request_id'], p['gait'], status, code, r.get('sdk_code'))
                    self.pending = None
            elif not self.sink.actions.busy:
                # 일감 결과를 다른 요청이 덮었고 일감도 끝났다: 결과를 모르니 끝난 척하지 않는다.
                self.pending = None
                self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_CANCELLED')
        elif p['route'] == 'start_key':
            # Codex A7 P2 #4 (90ab940f): the START marker appears when the runner takes low-level control,
            # before it stands and enters policy. Success is a fresh runner status (0.2 s) in policy, the
            # same test as the already-in-START path; an interrupted stand-up runs into GAIT_TIMEOUT.
            # Codex r3 P2: 이 요청의 STARTED 회신도 있어야 한다. 앱 키가 떨어지고 리모컨이 START 를 붙인 경우를
            # 이 요청의 성공으로 적지 않는다 (그러면 마감까지 기다려 GAIT_TIMEOUT).
            if self.sink._operator_stop:
                self.cancel()
            elif p.get('code') == 'BRIDGE_STARTING':
                self._bridge_try(p)
            elif p.get('code') == 'RUNNER_STARTED' and start_active() and self.policy == p['gait']:
                self.pending = None
                self._report(p['request_id'], p['gait'], 'SUCCEEDED', 'OK')
            elif self.sink.now() >= p['deadline']:
                self.pending = None
                self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_TIMEOUT')
        elif self.sink._operator_stop:
            self.cancel()
        elif not start_active() and p.get('code') == 'RUNNER_STARTED' and self._confirmed(p['gait']):
            self.pending = None
            self._report(p['request_id'], p['gait'], 'SUCCEEDED', 'OK')
        elif self.sink.now() >= p['deadline']:
            self.pending = None
            self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_TIMEOUT')
        return self.result

    def _confirmed(self, gait):
        """실행기가 순정으로 돌려준 뒤 SportModeState 로 본 넘김 끝 (feedback 의 신선한 표본만, 없으면 아님)."""
        sample = self.sink._posture_sample()
        state = sample.get('motion_state')
        return FACTORY_GAITS.get(state) == gait and sample.get('state') == 'STANDING'

    @property
    def policy(self):
        """실행기가 말한 정책 이름 'start' · 'ame2'. 정책 밖 · 칸 없음 · 신선한 상태 없음이면 None (모름)."""
        s = self.sink
        status = s.runner.status() if s.runner is not None else None
        if status is None or status['phase'] != 'policy':
            return None
        return status.get('policy')

    @property
    def stand_up_key(self):
        return ('START+UP', 'StandUp') if self.ame2_enabled else START_KEY

    def mode(self):
        """지금 받은 걸음 모드만: 저수준은 실행기 정책 이름, 순정은 신선한 표본의 2010 · 100 (기억 없음). 그 밖은 None.
        스캔 시작 전 Classic 확인 같은 판정과 본체 알림 말 (voice.actor.gait_cues) 이 읽는다. 자세 코드 동안 칩만 마지막 모드를
        지키는 것 (state) 과 나눈다: 기억한 Classic 으로 「지금 Classic」 을 통과시키지 않게 (Codex 12/03 스캔 재현).
        실행기 상태 · SportModeState 표본은 각자 잠금 · 신선도 검사를 거친다."""
        from .sink import start_active
        if start_active():
            return self.policy
        state = self.sink._posture_sample().get('motion_state')
        return FACTORY_GAITS.get(state) if type(state) is int else None

    def stand_side(self):
        """일어섬 알림 말 (voice.runner._stand_track) 이 보는 자세 쪽: 'down' · 'up' · 'handover' · None (사이 단계 · 모름).
        mode() 와 같은 표본 (START 중 실행기 상태 0.2 초 · 순정 SportModeState error_code) 을 읽기만 한다.
        순정 '위' 코드는 실측 자세가 선 것 (STANDING · 서서 잠금) 일 때만: 1002 는 높이 0.07 m 엎드림 · 넘어져 기운 표본에도 온다 (Codex 18:27)."""
        from .sink import start_active
        s = self.sink
        if start_active():
            status = s.runner.status() if s.runner is not None else None
            return None if status is None else STAND_PHASES.get(status['phase'])
        sample = s._posture_sample()
        state = sample.get('motion_state')
        if type(state) is not int:
            return None
        if state in STAND_DOWN_CODES:
            return 'down'
        return 'up' if state in STAND_UP_CODES and s._standing(sample) else None

    def _factory(self, state):
        """칩 (state) 전용 순정 error_code -> 칩. 2010 · 100 은 그대로 (기억), 자세 · 동작 코드는 기억한 모드.
        표에 없는 값도 기억한 모드이고 기억은 둔다 (12/04 2009 가 엎드리는 길에서 기억을 지운 일, 머리 「걸음 칩」).
        표본 없음 (끊김) 도 기억한 모드 (팀장 12/08): 순정의 걸음 설정은 끊긴 동안에도 그대로이고, 에이전트 재시작도 같은 구간이다
        (팀장 12/03 18:06 「엎드린 채 에이전트가 켜져도 앞서 Classic 이었다면 L2+A 뒤 Classic」).
        기억은 상태 보고마다 칩을 만들 때 한다: 그 사이만 잠깐 지난 100 · 2010 은 못 볼 수 있다."""
        if type(state) is not int:
            return self._last_factory   # 팀장 12/08 14:26: 앉음 · 엎드림에서 표본이 끊겨도 앞 모드를 보인다 (모름 아님)
        gait = FACTORY_GAITS.get(state)
        if gait is not None:
            self._remember(gait)
            return gait
        self._remember(self._last_factory)   # 자세 코드 동안에도 앞 쓰기 실패를 다시 · 시각 갱신 (Codex 12/03)
        return self._last_factory   # 표에 없는 값도 기억한 모드 (기록 GO2_GAIT_UNKNOWN 은 그대로), 본 적 없으면 None

    def _remember(self, gait):
        """메모리 값을 바꾸고 디스크를 따라 맞춘다. 디스크가 다르면 (앞 쓰기 실패) MEMORY_RETRY_S 마다 다시,
        같은 모드가 이어지면 MEMORY_REFRESH_S 마다 시각을 새로 (낡은 값 거르기와 짝)."""
        import time
        wall = time.time()
        changed = gait != self._last_factory
        self._last_factory = gait
        due = (changed or not self._disk_ok) and wall - self._disk_try >= (0 if changed else MEMORY_RETRY_S)
        refresh = gait is not None and self._disk_ok and wall - self._disk_at >= MEMORY_REFRESH_S
        if due or refresh:
            self._disk_try = wall
            self._disk_ok = write_memory(self._memory_path, gait, wall)
            if self._disk_ok:
                self._disk_at = wall

    def state(self):
        """지금 모드 · 고를 수 있는 모드. 칩 규칙은 이 파일 머리 「걸음 칩」."""
        from .sink import start_active
        s = self.sink
        if not start_active():
            state = s._posture_sample().get('motion_state')   # 신선한 SportModeState 의 error_code, 없으면 None
            gait = self._factory(state)
            self._note_unknown(state if type(state) is int and state not in FACTORY_GAITS and state not in POSE_CODES else None)
            available = ['classic', 'sport']
            if s.runner is not None:
                available += ['start', 'ame2'] if self.ame2_enabled else ['start']
            return dict(gait=gait, available=available)
        self._note_unknown(None)   # 저수준: 칩은 정책 이름, 순정 기억은 그대로 둔다 (돌려받으면 새 2010 · 100 이 고침)
        running = self.policy
        available = []
        if s.runner is not None:
            available = ['classic', 'sport', running or 'start']
            if self.ame2_enabled and running is not None:
                available.append('ame2' if running == 'start' else 'start')
        return dict(gait=running, available=available)

    def _note_unknown(self, code):
        """모르는 순정 error_code 를 값이 바뀔 때 한 번 기록한다 (상태 보고마다 불려도 같은 값은 다시 안 남김)."""
        if code is not None and code != self._unknown_code:
            import logging
            logging.getLogger(__name__).warning('GO2_GAIT_UNKNOWN error_code=%d', code)
        self._unknown_code = code
