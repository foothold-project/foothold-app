"""Explicit server trial: one existing fh-agent/2 Client, Core and Go2Sink."""
import asyncio
from datetime import datetime, timezone
import time
import logging

from foothold_agent.link.client import Client
from foothold_agent.link.session import Session, MotionCommand, Effects, LINK_TIMEOUT, LOCAL_RECONNECT, NO_LATCH_CAUSES
from foothold_agent.safety.core import DEAD, Z, _log_source, QUIET_STOP_CAUSES
from foothold_agent.phone.tickets import json_object
from . import sdk
from .feedback import RESTING_STATES, Feedback
from .reporting import devices, project
from .sink import Go2Sink, default_action_log_path, goal_velocity, server_velocity
from .identity import expected_serial, verify, ResumeGate
from .gait import FACTORY_GAITS


def axes(value, *, local=False):
    try:
        return server_velocity(value)
    except ValueError:
        return None


# 스캔 시작이 내는 Classic 바꾸기의 조종권 자리 (mai 12/01 03:06: 스캔 시작은 사람이 누른 것이라 조종권과 무관).
# JSON 으로 만들 수 없는 객체라 화면 · 서버 프레임의 lease_id 가 이 값과 같을 수 없다.
SCAN_START = object()
# Classic 이 정지 잠금으로 거절되면 스캔을 시작하지 않는다 (mai 12/01 03:19). 지도 길이 이 까닭으로 세션을 닫게 보고한다.
SCAN_LATCHED = ('SCAN_LATCHED', '정지 잠금 · 조종 시작으로 풀기')
# 잠금이 아닌 거절 · 실패도 스캔을 시작하지 않는다 (mai 12/01 03:26). reason 은 까닭이 아니라 할 일.
SCAN_GAIT_FAILED = 'SCAN_GAIT_FAILED'
# 바꾸기가 SUCCEEDED 된 뒤 신선한 표본에서 Classic (2010) 을 기다리는 상한. 넘으면 SCAN_GAIT_FAILED (다시 누르기).
SCAN_CONFIRM_S = 3.
# 바꾸기 요청이 접수 (SUCCEEDED · REJECTED · FAILED) 되지 않은 채 머무는 상한. 몸 표본이 끊기면 pending 이 끝나지 않아
# start 를 영영 붙잡았다 (조선대 12/04 16:17). 넘으면 SCAN_GAIT_FAILED (다시 누르기) 로 닫는다.
# START 실행기 넘김 (route 'runner') 은 이 값 대신 그 요청의 마감 (gait.DEADLINE_S 20 초) 을 따른다 (팀장 12/08 19:06).
SCAN_PENDING_S = 8.
# 엎드림 · 앉음에서 스캔 시작: 일어서기 단계 (chain.STEP_S) 만큼 더 기다린다.
SCAN_PREP_S = 20.
# 스캔이 끝나면 (저장 · 취소 · 실패) 스캔 전 걸음 모드로 되돌린다 (팀장 12/05 19:46 「당연히 해야지」). 멈춤 · 바쁨으로
# 거절되면 RESTORE_RETRY_S 마다 다시 묻고, SCAN_RESTORE_S 가 지나면 그만둔다 (리모컨 · 화면 모드 칩으로 바꿀 수 있음).
SCAN_RESTORE_S = 30.
RESTORE_RETRY_S = .5
SCAN_TODO = {'GAIT_NOT_STANDING': '일어선 뒤 다시 누르기', 'GAIT_LEASE_LOST': '리모컨에서 손 떼고 다시 누르기',
             'GAIT_MOVING': '멈춘 뒤 다시 누르기'}   # 시간 초과 · SDK 오류 · 그 밖은 '다시 누르기'


def project_velocity(vx, vy, wz):
    return server_velocity((vx, vy, wz)), ''


# 손 리모컨 조종 중 표시: 막대 · 키를 놓은 뒤 이만큼 지나면 거둔다 (팀장 12/03 18:19)
from .remote import REMOTE_SHOW_S  # noqa: E402 (옛 가져오기 자리 유지)
REMOTE_CONTROL_KEY = 'go2-remote-control'
REMOTE_CONTROL_LABEL = '리모컨으로 조종 중'
DRIVE_INPUT_KEY = 'go2-drive-input'   # link/session.py 조종 막힘 까닭 줄 · 웹 driveinput.tsx
MOVE_FAILING_LABEL = '로봇이 이동 명령에 계속 답하지 않습니다 (응답 시간 초과) · 로봇 상태와 랜선을 확인하세요'


class DriveSession(Session):
    def __init__(self, feedback, *, identity_gate=None, **kwargs):
        self.feedback = feedback
        self.remote_held = None
        self.follow_capture = None
        self.follow_capture_blocked_lease = None
        self.identity_gate = identity_gate
        self.posture_sink = None
        self.posture_gate = lambda: True
        self.run_result = None
        self._stop_confirm_logged = None
        self.goal = None  # 찍은 목표점 (go2_direct.goal.RealGoal), run() 이 꽂는다
        self.goal_intent = False  # Core 의 지금 입력이 목표점 칸 것이면 참 (투영 · sink 검사가 상자 한도)
        # 기다리는 스캔 start: dict(frame, request_id, deadline, queued). Classic 이 신선한 표본으로 확인되면 지도 길로
        self.scan_start = None
        self.scan_restore = None   # dict(gait, sid, until, sent, tries, next_at): 스캔 전 모드로 되돌릴 일
        self.scan_restore_kept = False   # 마지막 되돌리기를 하지 않고 그만둠 (엎드림 · 앉음 · STOP · 리모컨 · 실패)
        self.map_registered = 0    # 받은 map.registered 수 (음성 runner 가 늘어남을 본다)
        super().__init__(identity={'robot_model': 'unitree_go2', 'drive_features': ['measure_vy']},
                         axes_validator=axes, velocity_projection=self._project, **kwargs)
        self.core.boot_release = False   # 출력기 (Go2Sink) 는 잠그지 않고 뜬다: 다리 기동 STOP 풀기 없음
        self.core.physical = True   # 실기: 측정 정지 1 s 로 정지 재발행을 멈춘다 (safety/core.py want_stop_pub · L5)

    def _firmware(self):
        """실기 hello 펌웨어 판: 이 기체 LowState version (연결 때 이미 받은 것) · 없으면 에이전트 판."""
        firmware = getattr(self.feedback, 'firmware', None)
        return firmware if isinstance(firmware, str) and firmware else super()._firmware()

    def _project(self, vx, vy, wz):
        if self.goal_intent:
            return goal_velocity((vx, vy, wz)), ''
        return project_velocity(vx, vy, wz)

    def _goal_input(self, axes):
        """목표점 칸 입력 (상자 안인 값만, goal_tick 이 먼저 거른다)."""
        self._command_input(goal_velocity(axes), goal=True)

    def _goal_release(self):
        """목표가 바깥에서 끝났을 때 (화면 취소 · 조종권 바뀜): 남은 목표 입력을 바로 0 으로 (잠그지 않음)."""
        if self.goal_intent and self.lease_confirmed and self.holder_type == 'USER':
            self._command_input((0., 0., 0.))  # 0 은 두 표에 다 있다. 손 조종 표로 넣어 목표 칸을 푼다 (goal_intent False)

    def disconnect(self):
        # Socket close is an immediate local STOP, independent of link grace.
        if self.goal is not None:
            self.goal.fail('LINK_LOST')  # mai 01:59: 그 목표를 끝냄 (상태는 다시 이어진 뒤 화면으로)
        self.note_link_loss()
        # 소켓 끊김은 연결 바뀜이다: 같은 조종권자 후보가 아니어도 잠그지 않고 서기만 (12/06 08:10 · 팀장 12/01 · 12/04 ·
        # Codex VERIFY-FINAL7 3). 조종권 · 승인은 다시 받아야 하고 움직임은 새 손 뗌 뒤. 출력은 조종권 하강의 Move(0) 만.
        if not self.link_hold():
            self.core.halt('connection/reconnection')
        return self._link_hold_drop(super().disconnect)

    def _link_hold_drop(self, drop):
        """LINK-CHAIN L3: 같은 조종권자 후보의 소켓 끊김은 Core 를 잠그지 않고 서기만 (sink 는 Move(0) 만)."""
        if self.posture_handler is not None:
            self.posture_handler.cancel('DISCONNECTED')
        self.core._void()
        self.core.out = Z
        self.lease_confirmed = False
        return drop()

    def connect(self):
        self.follow_capture = None
        self.follow_capture_blocked_lease = None
        self.core.st = None  # no old measurement can acknowledge this STOP epoch
        effects = super().connect()
        if self.remote_held is not None:
            # Hello must carry the hold before the server admits any app take.
            effects.messages[0]['remote_held'] = self.remote_held
        return effects

    def _finish(self, actions=(), *, state=False):
        # 리모컨을 쥔 중 (remote_held, integ P0): sink._remote_active 와 같은 RemoteActivity 관측. hello · state 로 서버에 알린다.
        remote = getattr(self.feedback, 'remote', None)
        active = remote.snapshot()[0] if remote is not None else None
        if active is not None and active != self.remote_held:
            if active:
                self.follow_capture = None
                self.follow_capture_blocked_lease = self.lease_id
            if active or self.remote_held is True:
                self._event('REMOTE_CONTROL_CHANGED', held=active)
            self.remote_held = active
            state = True
        # Stale samples preserve the last observation. Only measured neutral
        # after the existing hold interval can release an observed takeover.
        if self.scan_start is not None and self.posture_sink is not None:
            self.posture_sink.gait_result   # 걷기 결과를 지금 값으로 (순정 일감 · 실행기 넘김 끝)
            self._settle_scan_start()
        if self.scan_restore is not None and self.posture_sink is not None:
            state = self._settle_scan_restore() or state
        effects = super()._finish(actions, state=state)
        if self.goal is not None and self.goal.outgoing and self.connected:
            from foothold_agent.link.metrics import goal_nav
            effects, self.goal.outgoing = Effects(effects.motion, effects.messages + goal_nav(self.goal.outgoing, getattr(self, 'server_goal_nav', False))), []
        return effects

    def scanning(self):
        """지도 길이 스캔 중 (start 뒤 save · cancel 전) 이거나 Classic 을 기다리는 start 가 있다."""
        onboard = getattr(getattr(self, 'mapping', None), 'onboard', None)
        return self.scan_start is not None or bool(onboard is not None and onboard.scanning())

    def _scan_classic_seen(self, after=None):
        """지금 받은 표본 (0.2 초 안) 이 순정 Classic (2010) 이고 이미 잡힌 다른 걷기 요청이 없다. after: 이 SportModeState
        순번보다 뒤에 받은 표본만 (SDK 접수 · 실행기 인계 뒤, Codex 12/03 반려 1 · 2차 1). 칩의 「마지막 모드 기억」 은 쓰지 않는다."""
        from .sink import start_active
        if self.posture_sink.gait.pending is not None or start_active():
            return False
        # 걸음 값과 순번을 한 표본에서 함께 읽는다 (두 번 읽으면 인계 전 2010 에 인계 뒤 순번이 붙는다, Codex 3차 1).
        # 그 표본이 지금도 마지막으로 받은 SportModeState 여야 한다 (읽는 사이 새 표본이 오면 다음 판정에서 그것을 본다).
        sample = self.posture_sink._posture_sample()
        state, sequence = sample.get('motion_state'), sample.get('sequence', -1)
        return (type(state) is int and FACTORY_GAITS.get(state) == 'classic'
                and (after is None or sequence > after) and sequence == self.feedback.latest_sport_sequence())

    def _settle_scan_start(self):
        """기다리는 start 를 끝낼 수 있으면 끝낸다. 지도 길 start 는 Classic 을 실제로 본 뒤에만 (Codex 12/03 반려 1 · 2).
        바꾸기 거절 · 실패 · 덮임 · 접수 뒤 STOP 이면 녹화 없이 세션을 닫게 하고, 접수 뒤 SCAN_CONFIRM_S 안에 Classic 이
        안 보여도 닫게 한다. 인정하는 표본은 요청 뒤 · 실행기가 순정으로 돌려준 뒤에 받은 것만 (held['after'] 순번 뒤)."""
        from .sink import start_active
        held = self.scan_start
        if held is None:
            return
        low = start_active()
        if low or held['low']:
            # 실행기가 쥔 동안 · 돌려받은 것을 처음 본 순간까지 받은 표본은 인정하지 않는다 (인계 전 2010, Codex 2차 1)
            held['after'], held['low'] = self.feedback.latest_sport_sequence(), low
        gait = self.posture_sink.gait
        # pending 은 한 번만 읽는다: 출력 스레드가 실행기 응답으로 읽는 사이 지우면 두 번째 읽기가 None (Codex 12/08 19:25 TypeError).
        # 지워진 결과는 다음 틱에 아래 result 갈래가 본다.
        p = gait.pending
        if p is not None:
            if p['request_id'] == held['request_id'] and p['route'] == 'runner':
                # START 실행기 넘김은 그 요청의 마감 (gait.DEADLINE_S) 을 따른다 (팀장 12/08 19:06 「스캔 한 번에」): 8 초에 끊으면
                # 넘김이 끝나 Classic 이 된 몸에서 스캔만 실패했다. 넘김이 끝나면 아래 Classic 확인으로, 마감이면 gait 가
                # GAIT_TIMEOUT 으로 끝내 사실대로 거절한다. 여기 상한은 refresh 가 불리지 않을 때의 마지막 받침.
                late = self.now() >= p['deadline'] + SCAN_CONFIRM_S
            else:
                late = self.now() - held['held_at'] >= SCAN_PENDING_S + (SCAN_PREP_S if held.get('prep') else 0.)
            if late:
                self._refuse_scan_start((SCAN_GAIT_FAILED, '다시 누르기'))
            return
        result = gait.result
        ours = result is not None and result['request_id'] == held['request_id']
        if ours and result['code'] == 'GAIT_LATCHED':
            self._refuse_scan_start(SCAN_LATCHED)
        elif not ours or result['status'] in ('REJECTED', 'FAILED'):
            code = result['code'] if ours else None
            self._refuse_scan_start((SCAN_GAIT_FAILED, SCAN_TODO.get(code, '다시 누르기')))
        elif self.operator_stop:
            self._refuse_scan_start(SCAN_LATCHED)   # 접수 뒤 확인을 기다리는 중 STOP (Codex 2차 2)
        else:
            if held['deadline'] is None:
                held['deadline'] = self.now() + SCAN_CONFIRM_S   # SDK 접수 · 실행기 인계 (SUCCEEDED) 부터 잰다
            if self.now() >= held['deadline']:
                self._refuse_scan_start((SCAN_GAIT_FAILED, '다시 누르기'))   # 기한을 확인보다 먼저 본다 (2차 3)
            elif self._scan_classic_seen(after=held['after']):
                held, self.scan_start = self.scan_start, None
                self.mapping.command(held['frame'])
                for queued in held['queued']:
                    self.mapping.command(queued)

    def _settle_scan_restore(self):
        """스캔이 끝났으면 (scanning() 거짓) 스캔 전 모드로 바꾸기를 낸다. 참이면 걷기 결과 칸이 바뀌었다.
        사람 STOP 잠김이면 몸 명령을 내지 않고 그만둔다 (STOP 규칙 그대로). 이미 그 모드면 아무것도 하지 않는다."""
        r = self.scan_restore
        if self.scanning():
            return False
        gait, now = self.posture_sink.gait, self.now()
        if r['until'] is None:
            r['until'] = now + SCAN_RESTORE_S
        result = gait.result
        ours = r['sent'] is not None and result is not None and result.get('request_id') == r['sent']
        if gait.pending is not None or (ours and result['status'] == 'RUNNING'):
            return False
        retry = ours and result['status'] == 'REJECTED' and result['code'] in ('GAIT_BUSY', 'GAIT_MOVING')
        done = (ours and not retry) or gait.mode() == r['gait']
        # 스캔 중 사람이 엎드리게 · 앉게 한 몸은 되돌리지 않는다 (팀장 12/08 19:28 「끝내기 누르니 자동으로 일어서네?」):
        # 서 있지 않은 몸에 걷기 바꾸기를 내면 바꾸기 앞 일어서기 (stand_up) 가 붙어 사람이 누르지 않은 자세가 바뀐다.
        # 첫 발송 전과 거절 (GAIT_BUSY · GAIT_MOVING) 뒤 다시 보낼 때마다 본다 (Codex 12/08 19:46: 첫 거절 뒤 엎드린 몸에 StandUp).
        # 접수된 요청 뒤의 일어서는 중 표본으로는 그만두지 않는다. 앉음은 걷기 준비 (gait · chain) 처럼 mode 10 도 본다
        # (Codex 19:46: mode 10 앉음은 자세 분류 UNKNOWN 이라 state 만 보면 RiseSit 이 나갔다)
        lying = (r['sent'] is None or retry) and self._scan_body_resting()
        if done or lying or now >= r['until'] or (self.core.latch and self.operator_stop):
            self.scan_restore = None
            # 되돌리지 않고 끝냄: 음성이 「기존 보행 정책으로 변경하겠습니다」 를 고르지 않게 (actor.scan_keep)
            self.scan_restore_kept = not (done and (not ours or result['status'] == 'SUCCEEDED'))
            why = (f"{result['status']}:{result['code']}" if ours and not retry else 'already' if done
                   else 'not_standing' if lying
                   else 'latched' if self.core.latch and self.operator_stop else 'gave_up')
            logging.getLogger(__name__).info('GO2_SCAN_GAIT_RESTORE gait=%s result=%s', r['gait'], why)
            return False
        if now < r['next_at']:
            return False
        r['tries'] += 1
        r['sent'], r['next_at'] = f"scan-restore:{r['sid']}:{r['tries']}"[:128], now + RESTORE_RETRY_S
        moving = self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)
        if gait.request(r['sent'], r['gait'], SCAN_START, moving=moving, latched=self.core.latch and self.operator_stop,
                        scan=True, rise=False):   # 스캔 시작 바꾸기와 같은 관문: 사람 STOP 만 막는다. 일어서기는 붙이지 않음
            self.core.halt('gait requested')   # 잠금 · 정지 세대 · StopMove 없이 (아래 스캔 시작과 같음)
        return True

    def _scan_body_resting(self):
        """엎드림 · 앉음 (state SITTING · LYING 또는 mode 10). 걷기 준비 (sink._lying_or_sitting) 와 같은 판정."""
        sample = self.posture_sink._posture_sample()
        return sample.get('state') in RESTING_STATES or sample.get('mode') == 10

    def scan_restore_skipped(self):
        """이 스캔 끝에 스캔 전 모드로 되돌리지 않는다 (음성 복귀 예고를 고르지 않음). 이미 그만둔 되돌리기, 또는 아직 보내지
        않은 되돌리기를 지금 그만둘 몸 (엎드림 · 앉음 · 사람 STOP 잠김 · 리모컨 조종 중). 되돌릴 일이 없으면 거짓."""
        r = self.scan_restore
        if r is None:
            return bool(getattr(self, 'scan_restore_kept', False))
        if self.posture_sink is None:
            return False
        if (self.core.latch and self.operator_stop) or self.remote_held is True:
            return True
        if r['sent'] is None:
            return self._scan_body_resting()
        # 보낸 뒤: 몸이 받은 요청 (진행 중 · 성공) 만 되돌림으로 본다. 거절 뒤 다시 보낼 때까지는 되돌림이 아니다
        # (Codex 12/08 20:19: 첫 GAIT_MOVING 거절 직후 읽은 음성이 복귀를 예고)
        gait = self.posture_sink.gait
        pending, result = gait.pending, gait.result
        if pending is not None and pending.get('request_id') == r['sent']:
            return False
        return not (result is not None and result.get('request_id') == r['sent']
                    and result.get('status') in ('RUNNING', 'SUCCEEDED'))

    def _refuse_scan_start(self, refuse):
        """기다리던 start 를 녹화 · Point-LIO 없이 닫게 넘긴다. 뒤에 쌓인 pause · resume · save 는 버린다 (세션이 FAILED).
        시작하지 못한 스캔은 스캔 전 모드로 되돌리지 않는다 (팀장 12/08 19:06): 되돌리기 키 (START+UP) 가 넘김 직후 몸을 다시
        START 로 보내 두 번째 누름까지 GAIT_BUSY 로 막았다. 앞 스캔이 남긴 되돌리기만 그대로 둔다."""
        held, self.scan_start = self.scan_start, None
        if held is not None:
            self.scan_restore = held.get('restore_prev')
            self.mapping.command(held['frame'], refuse=refuse)

    def _scan_frame(self, frame):
        """slam 프레임. start 에 gait='classic' 이 있으면 (새 서버) Classic 바꾸기를 먼저 내고, 신선한 표본으로 Classic 을
        본 뒤에 지도 길에 넘긴다. 바꾸기는 조종권 대신 SCAN_START 로 묻고, 정지 잠김 · 움직임 · 서 있음 관문은 화면 바꾸기와 같다.
        정지 잠금 거절 (GAIT_LATCHED) 이면 SCAN_LATCHED, 그 밖의 거절 · 실패 · 마감이면 SCAN_GAIT_FAILED (할 일 한 줄) 로
        스캔을 시작하지 않는다 (녹화 · Point-LIO 없음, 서버가 세션을 닫음). 이미 Classic 이고 다른 요청이 없으면 바로 넘긴다.
        기다리는 동안 온 pause · resume · save 는 start 뒤로 미루고 (start 를 앞당기지 않음), cancel 은 start 를 버리고 넘긴다."""
        held = self.scan_start
        if held is not None:
            if frame.get('op') in ('pause', 'resume', 'save') and frame.get('session_id') == held['frame'].get('session_id'):
                held['queued'].append(frame)
                return Effects((), self.tick().messages)
            if frame.get('op') == 'cancel' and frame.get('session_id') == held['frame'].get('session_id'):
                self.scan_start = None   # 지도 길은 이 start 를 받은 적이 없다: 녹화 없이 취소만
                # 시작 전 취소도 시작하지 못한 스캔: 스캔 전 모드로 되돌리지 않는다 (거절과 같음 · Codex 12/08 19:25 막음 1).
                # 넘김이 뒤늦게 끝나 Classic 이 돼도 START 복귀 키 · 「기존 보행 정책으로 변경」 말이 나가지 않는다.
                self.scan_restore = held.get('restore_prev')
                self.mapping.command(frame)
                return Effects((), self.tick().messages)
            self._refuse_scan_start((SCAN_GAIT_FAILED, '다시 누르기'))   # 다른 세션 프레임: 앞 start 는 닫는다
        restore_prev = self.scan_restore   # 이 start 가 거절되면 이것으로 돌린다 (_refuse_scan_start)
        if frame.get('op') == 'start' and frame.get('gait') == 'classic' and self.posture_sink is not None:
            # 스캔 전 모드를 적어 둔다 (끝나면 되돌림). 되돌리기 전에 다시 시작하면 처음 모드를 그대로 쓴다.
            prev = self.scan_restore['gait'] if self.scan_restore is not None else self.posture_sink.gait.mode()
            self.scan_restore_kept = False
            from .gait import GAITS
            self.scan_restore = (dict(gait=prev, sid=str(frame.get('session_id'))[:60], until=None, sent=None, tries=0,
                                      next_at=float('-inf')) if prev in GAITS and prev != 'classic' else None)
        if (frame.get('op') == 'start' and frame.get('gait') == 'classic' and self.posture_sink is not None
                and not self._scan_classic_seen()):   # 이미 Classic (신선한 표본 · 다른 요청 없음) 이면 몸 명령 없이 바로 녹화
            request_id = 'scan:' + str(frame.get('command_id') or frame.get('session_id'))[:120]
            self.scan_start = dict(frame={key: value for key, value in frame.items() if key != 'gait'},
                                   request_id=request_id, deadline=None, queued=[],
                                   after=self.feedback.latest_sport_sequence(), low=False,
                                   held_at=self.now(), restore_prev=restore_prev)   # 요청 뒤 받은 표본만
            moving = self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)
            # 스캔 시작은 사람이 누른 것이라 연결 · 자세 · 이전 바꾸기가 건 잠금 (조종 시작 전) 으로 막지 않는다
            # (팀장 12/04 17:54 · 17:13 실기 GAIT_LATCHED). 앱 STOP (사람 STOP) 잠금만 그대로 막는다 (SF-02).
            if self.posture_sink.gait.request(request_id, 'classic', SCAN_START, moving=moving,
                                              latched=self.core.latch and self.operator_stop, scan=True):
                self.scan_start['prep'] = self.posture_sink.chain.active
                # 팀장 규칙: 에이전트가 스스로 거는 STOP · 잠금은 없다 (STOP 은 앱 · 음성 사람 STOP 뿐, 손 리모컨이 늘 이김).
                # core.stop 은 정지 세대를 올려 StopMove 와 잠금을 낸다 (Codex 12/06 17:46 막음 3). 속도 0 · 입력 버림만 하고,
                # 바꾸는 동안의 Move 는 sink 가 순정 동작 일감 (actions.busy · chain.active) 동안 0 으로 묶는다.
                self.core.halt('gait requested')
            self._settle_scan_start()
            return self._finish(state=True)
        self.mapping.command(frame)
        return Effects((), self.tick().messages)

    def auto_unlock_blocked(self):
        # 사람 STOP (출력 쪽 _human_stop) · 출력 고장 · 실행기 다시 잠김만 자동으로 풀지 않는다. 켜질 때 · 끊김 · 실행기 잠김 · 넘김 끊김은
        # 연결 · 조종권이 돌아오면 같은 풀기 관문으로 스스로 푼다 (팀장 12/06 04:29 「정지 잠금이 조종을 막지 않게」).
        # START 저수준 중에도 같다: 풀기는 실행기 풀기 창 (_runner_release_until) 을 여는 길이다.
        # 실행기가 다시 켜져 잠긴 채이거나 풀기 확인이 끝내 안 온 잠금 (_runner_relatched, Codex pr550 H4 · M6) 도 사람 손으로
        # 푼다: 화면에 RUNNER_RELATCHED 까닭과 잠금으로 보인다 (_reported_latch). 숨은 잠금으로 남기지 않는다.
        sink = self.posture_sink
        return bool(sink is not None and (getattr(sink, '_human_stop', False) or getattr(sink, 'error', None) is not None
                                          or getattr(sink, '_runner_relatched', False)))

    @property
    def remote_control(self):
        """손 리모컨이 몸을 조종 중 (막대 · 키 활동, 놓은 뒤 REMOTE_SHOW_S 까지). 앱 조종권 · 잠금 · 관문과 상관없이."""
        remote = getattr(self.feedback, 'remote', None)
        return remote is not None and remote.hand_recent(REMOTE_SHOW_S)

    def goal_tick(self):
        """서버 루프 (.02 s) 마다: 찍은 목표의 축을 서버 손 조종과 같은 관문 (movement_gate · Core) 으로 넣는다."""
        if self.goal is not None and self.goal.active and self.remote_held:
            # 리모컨이 잡으면 Core 입력이 지워져 (movement_gate) 아래 입력 끊김 갈래보다 먼저 REMOTE 로 끝낸다
            self.goal.cancel('REMOTE')
            self._goal_release()
            return self._finish()
        if self.goal is not None and self.goal.active and (
                not self.connected
                # 서버 침묵 3 초. link_lost 는 Session._advance 가 같은 조건으로만 세우고 frame 이 오면 지우므로 따로 보지 않는다
                or (self.last_server is not None and self.now() - self.last_server >= LINK_TIMEOUT)
                or (self.goal_intent and not self.core.latch and self.now() - self.core.intent_t > DEAD)):
            # mai 01:59 (C2): 서버 연결이나 목표 입력 (Core deadman) 이 끊기면 그 목표를 끝내고 선다.
            # 잠그지 않고 조종권 그대로, 다시 이어져도 스스로 가지 않는다 (남은 점도 모두 지움, 사람이 새로 찍음)
            self.goal.fail('LINK_LOST')
            self._goal_release()
            return self._finish()
        axes = self.goal.spin() if self.goal is not None else None
        limits = self.goal.limits() if self.goal is not None and self.goal.limits is not None else None
        if axes is not None:
            try:
                goal_velocity(axes, limits)
            except ValueError:
                # mai 01:36: 상자 밖 · NaN 은 잠금이 아니다. 그 목표만 버리고 0 으로 선다 (Core · sink 에 닿지 않음, 조종권 그대로)
                self.goal.fail('BAD_GOAL_OUTPUT')
                axes = (0., 0., 0.)
        if axes is not None and self.lease_confirmed and self.holder_type == 'USER':
            neutral = axes == (0., 0., 0.) and not self.core.latch and not self.core.sim_block()
            if self.movement_gate is None or not self.movement_gate(neutral=neutral):
                self._goal_input(axes)
        return self._finish()

    def shutdown(self):
        if self.goal is not None:
            self.goal.cancel('LEASE_LOST')  # 끝난 상태는 버리지 않는다: 다시 이어지면 _finish 가 화면으로 보낸다
        if self.posture_sink is not None:
            self.posture_sink.cancel_posture('DISCONNECTED')
        self.lease_confirmed = False
        return super().shutdown()

    def posture_authorized(self, lease):
        return (self.connected and not self.link_lost and not self.reconnect_required
                and self.last_server is not None and 0 <= self.now()-self.last_server < LINK_TIMEOUT
                and (lease is SCAN_START or self.lease_confirmed and self.holder_type == 'USER'
                     and self.lease_id == lease) and self.posture_gate())

    def feedback_lost(self, *, cause='feedback_lost'):
        # Keep the transport reporting the lock; recovery still needs a fresh
        # physical stop, explicit unlock and new neutral on the retained lease.
        self.core.st = None
        if self.posture_sink is not None:
            self.posture_sink.quiet_release(True)   # 피드백 끊김은 사람 STOP 이 아니다: StopMove 없음 (Codex 12/06 4 차 막음 2)
        self.core.stop('local feedback unavailable', cause=cause)
        return self._finish((MotionCommand('stop'),), state=True)

    def transport_closed(self, close_code, *, retry):
        if retry:
            self.note_link_loss()
            # 다시 이을 닫힘은 연결 바뀜: 같은 조종권자 후보가 아니어도 잠그지 않고 서기만 (12/06 08:10)
            if not self.link_hold():
                self.core.halt('connection/reconnection')
            return self._link_hold_drop(lambda: super(DriveSession, self).transport_closed(close_code, retry=retry))
        self.core.stop('server transport closed')
        self.lease_confirmed = False
        effects = super().transport_closed(close_code, retry=retry)
        return Effects((MotionCommand('stop'),) + effects.motion, effects.messages)

    def follow_capture_scope(self):
        if (self.connected and not self.link_lost and not self.reconnect_required and self.lease_confirmed
                and self.holder_type == 'USER' and self.lease_id != self.follow_capture_blocked_lease
                and not self.core.latch and not self.remote_held):
            return self.lease_id, self.core.stop_gen
        return None

    def follow_camera_stamp(self):
        capture = self.follow_capture
        if capture is not None and capture[:2] == self.follow_capture_scope():
            return capture[2:]
        return None

    def follow_rgb_fence(self):
        stamp = self.follow_camera_stamp()
        return stamp[0] if stamp is not None else None

    def _button_neutral(self, frame):
        """앱 동작 · 자세 단추 = 조종권자가 막대를 놓은 채 누른 것: 리모컨을 쓴 뒤 기다리던 「손 뗌 한 번」 으로 친다.
        Go2 X 12/06 15:26: 리모컨 뒤 영점 cmd 가 서버에서 POLICY_STALE 로 버려져 엎드린 채 일어서기가 「움직이는 중」 으로 세 번 거절.
        조종권 · 앱 입력 0 · 잠금 아님일 때만. 리모컨이 쓰이는 중이면 movement_reason 이 먼저 거절해 그대로 리모컨이 이긴다."""
        if (self.movement_gate is not None and self.lease_confirmed and self.holder_type == 'USER'
                and frame.get('lease_id') == self.lease_id and self.core.intent == (0., 0., 0.)
                and self.core.out == (0., 0., 0.)):
            # 시뮬 정책 관문 (sim_block) 은 보지 않는다: 순정 단추에는 상관없고, 실기 rig 에서 손 뗌을 영영 막았다 (12/06 17:4x)
            if not self.core.latch:
                self.movement_gate(neutral=True)
            elif not (self.operator_stop or self.core.human_latch) and self.posture_sink is not None:
                # 안쪽 잠금 (동작 요청 · 리모컨 STOPPED 뒤) 만 남은 멈춘 몸: sink 가 몸 정지 · 리모컨을 보고 손 뗌을 받는다
                self.posture_sink.button_neutral()

    def receive(self, raw):
        try:
            frame = json_object(raw) if isinstance(raw, (str, bytes)) else raw
        except (ValueError, TypeError, UnicodeError, RecursionError):
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'slam' and getattr(self, 'mapping', None) is not None:
            return self._scan_frame(frame)
        if isinstance(frame, dict) and frame.get('t') == 'map.registered':
            # 서버 후처리가 끝나 이 로봇이 스캔한 지도가 앱에 등록됨 (팀장 12/05 22:04): 몸 명령 없음, 음성 알림 칸만 센다
            self.map_registered += 1
            return self.tick()
        if isinstance(frame, dict):
            if frame.get('t') == 'follow.capture':
                from foothold_agent.phone.tickets import uuid
                scope = self.follow_capture_scope()
                if scope is not None and frame.get('lease_id') == scope[0]:
                    try:
                        fence = uuid(frame.get('fence'))
                    except (ValueError, TypeError, AttributeError):
                        return self.tick()
                    self.follow_capture = (*scope, fence, self.now())
                return self.tick()
            if self.posture_sink is not None and (
                    (frame.get('t') == 'stop' and frame.get('cause') in NO_LATCH_CAUSES | QUIET_STOP_CAUSES)
                    or (frame.get('t') == 'lease' and frame.get('lease_id') is None and self.lease_id is not None
                        and frame.get('cause') != 'user_stop')):
                # 사람 입력 없는 회수 · 조종권 하강: 출력 워커가 이 프레임 뒤에 돌기 전에 조용한 정지로 (Codex 12/06 4 차 막음 2)
                self.posture_sink.quiet_release(True)
            if frame.get('t') == 'action' and self.posture_sink is not None:
                super().receive({'t': 'ping'})
                from .actions import EXECUTION_MAX_S
                moves = isinstance(frame.get('action'), str) and (frame['action'] in EXECUTION_MAX_S
                                                                  or frame['action'] in ('StopMove', 'StandDown', 'StandUp'))
                if moves:   # 읽기 · 말 동작 (CheckMode 등) 은 손 뗌 대기를 풀지 않는다 (Codex 12/06 16:39)
                    self._button_neutral(frame)
                trial_blocked = self.posture_sink.movement_trial_blocked(frame.get('action'))
                request_id = frame.get('request_id')
                if (moves and frame['action'] != 'StopMove' and isinstance(request_id, str)
                        and 1 <= len(request_id) <= 128 and self.posture_sink.body_unsettled()):
                    # 몸이 아직 움직이면 멈춘 뒤에만. START 실행기 길은 actions.request 가 moving 을 보지 않아 여기서 거절한다
                    self.posture_sink.actions.report(request_id, frame['action'], 'REJECTED', 'MOVING')
                    self.posture_sink._results_out()   # GO2_ACTION_RESULT 를 다음 출력 틱 전에 (잠금 밖)
                    return self._finish(state=True)
                if self.posture_sink.actions.request(frame.get('request_id'), frame.get('action'),
                        frame.get('params', {}), frame.get('lease_id'), frame.get('confirmed', False),
                        moving=trial_blocked or self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)):
                    self.core.stop('action requested')
                    self.posture_sink.actions.core_hold(self.core.stop_gen)
                self.posture_sink._results_out()
                return self._finish(state=True)
            if frame.get('t') == 'posture' and self.posture_sink is not None:
                super().receive({'t': 'ping'})
                action, request_id = frame.get('action'), frame.get('request_id')
                if action not in ('stand_up', 'stand_down') or not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
                    return self.tick()
                self._button_neutral(frame)
                code = self.posture_sink.posture_blocked(action)
                if code is None and (self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)):
                    code = 'MOVING'
                if code is not None:
                    self.posture_sink.posture_result = dict(request_id=request_id, action=action,
                        status='REJECTED', code=code, sdk_code=None)
                elif self.posture_sink.request_posture(request_id, action, frame.get('lease_id')):
                    self.core.stop('posture requested')
                    # 이어 하는 자세 (chain.py) 는 이 정지의 되풀이에 끊기지 않는다 (동작 일감과 같음, 보통 자세에는 영향 없음)
                    self.posture_sink.actions.core_hold(self.core.stop_gen)
                return self._finish(state=True)
            if frame.get('t') in ('run.start', 'run.control'):
                # No scenario executor on this trial path: say so, never move.
                request_id = frame.get('request_id')
                if isinstance(request_id, str) and 1 <= len(request_id) <= 128 and isinstance(frame.get('run_id'), str):
                    op = 'start' if frame['t'] == 'run.start' else frame.get('op')
                    self.run_result = dict(request_id=request_id, op=op if op in ('pause', 'resume', 'abort') else 'start',
                                           run_id=frame['run_id'], status='REJECTED', code='RUN_UNSUPPORTED')
            if frame.get('t') == 'gait' and self.posture_sink is not None and self.scanning():
                # 스캔 중 걸음 바꾸기는 무시한다 (서버도 막는다, 겹친 방어). 결과 칸도 건드리지 않는다.
                super().receive({'t': 'ping'})
                logging.getLogger(__name__).warning('GO2_GAIT_IGNORED scanning request_id=%s', str(frame.get('request_id'))[:128])
                return self.tick()
            if frame.get('t') == 'gait' and self.posture_sink is not None:
                super().receive({'t': 'ping'})
                from .gait import valid
                request_id, gait = frame.get('request_id'), frame.get('gait')
                if not valid(request_id, gait):
                    return self.tick()
                moving = self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)
                if self.posture_sink.gait.request(request_id, gait, frame.get('lease_id'), moving=moving,
                                                  latched=self.core.latch):
                    self.core.stop('gait requested')
                    self.posture_sink.actions.core_hold(self.core.stop_gen)
                return self._finish(state=True)
            if frame.get('t') == 'unlock' and LOCAL_RECONNECT in frame:
                frame = {key: value for key, value in frame.items() if key != LOCAL_RECONNECT}
            if frame.get('t') == 'unlock' and self.posture_sink is not None and self.posture_sink.posture_busy:
                return self.tick()
            if frame.get('t') == 'unlock' and self.identity_gate is not None:
                self.identity_gate.request(frame, self)
                return self.tick()
            if frame.get('t') == 'goal' and self.goal is not None:
                super().receive({'t': 'ping'})
                self.goal.request(frame)
                return self._finish(state=True)
            if frame.get('t') == 'goal.cancel' and self.goal is not None:
                if frame.get('last') is True and frame.get('reason') == 'CANCELLED':
                    self.goal.drop_last(frame.get('goal_id'))  # 화면 Delete: 마지막 점만
                elif frame.get('reason') in ('HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED', 'PERSON_LOST'):
                    self.goal.cancel(frame['reason'], frame.get('goal_id'))
                if frame.get('reason') in ('HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED', 'PERSON_LOST') and not self.goal.active:
                    self._goal_release()
                return self.tick()
            if frame.get('t') == 'cmd' and self.goal is not None and self.goal.active:
                if axes(frame.get('axes')) == (0., 0., 0.):
                    return self.tick()  # 목표가 움직이는 동안 화면의 0 (손 뗌 · 심장 박동) 은 목표 입력을 덮지 않는다
                self.goal.cancel('HAND')  # 막대 · 키: 목표만 끊고 잠그지 않는다, 이 입력이 바로 이어진다
            if frame.get('t') == 'cmd' and axes(frame.get('axes')) is None:
                self.core.st = None
                self.core.stop('outside server-drive command table')
                return self._finish((MotionCommand('stop'),), state=True)
            if frame.get('t') == 'stop':
                if self.goal is not None:
                    self.goal.cancel('STOP')
                if self.posture_sink is not None:
                    self.posture_sink.cancel_posture()
                self.core.st = None
            if frame.get('t') == 'lease' and frame.get('lease_id') != self.lease_id and self.goal is not None:
                self.goal.cancel('LEASE_LOST')
            if frame.get('t') == 'lease' and frame.get('lease_id') != self.lease_id and self.posture_sink is not None:
                self.posture_sink.cancel_posture('LEASE_CHANGED')
            if frame.get('t') == 'lease' and frame.get('holder_type') not in (None, 'USER'):
                return self.shutdown()
            if frame.get('t') not in ('lease', 'cmd', 'stop', 'unlock', 'ping'):
                return self.tick()
        return super().receive(frame)

    def _command_input(self, axes, goal=False):
        self.goal_intent = goal  # 손 조종 · 다른 입력은 손 조종 표, 목표점 칸만 상자 한도
        if self.posture_sink is not None and any(axes):
            # 몸이 멈추기를 기다리는 동작 일감보다 사람 이동 입력이 이긴다 (아래 0 투영 전에 · Codex VERIFY-SIT 막음 1)
            self.posture_sink.actions.human_input()
        # Posture can project a deflection to zero only after the input gate
        # has checked the original, authorized joystick sample for neutral.
        if self.posture_sink is not None and (
                not self.feedback.posture_snapshot()['walkable'] or self.posture_sink.posture_busy):
            axes = (0., 0., 0.)
        super()._command_input(axes)

    def unlock_verified(self, frame):
        if frame.get(LOCAL_RECONNECT) is True:
            # 같은 조종권자 재연결의 내부 풀기: 서버 프레임이 아니라 연결 생존 시계를 새로 하지 않는다
            if self.posture_sink is not None and self.posture_sink.posture_busy:
                return self.tick()
            self._advance()
            return self._finish(self._unlock(frame, local=True), state=True)
        return super().receive(frame)

    def _unlock(self, frame, *, local=False):
        # 풀기는 Core 의 마지막 stop_requested 만이 아니라 지금 정지 확인 (움직임 아님 · 0.3 s 유지) 도 본다.
        # 움직임 표본 뒤 새 SportModeState 전에 온 풀기가 이전 값으로 수락되던 경쟁 (Codex 21:44 반려).
        if (self.core.latch and self.lease_confirmed and frame.get('lease_id') == self.lease_id
                and not self.feedback.stop_confirmed_now()):
            self.core._safety_log.emit('resume_rejected', 'stop_confirm_not_current', _log_source(),
                                       stop_gen=self.core.stop_gen)
            if not local:
                self.unlock_refused = dict(reason='STOP_UNCONFIRMED', at=datetime.now(timezone.utc).isoformat(),
                                           axes=[])
            return ()
        return super()._unlock(frame, local=local)

    def _submit_reconnect_unlock(self, frame):
        if self.posture_sink is not None and self.posture_sink.posture_busy:
            return ()
        if self.identity_gate is not None:
            self.identity_gate.request(frame, self)   # 서버 unlock 과 같은 신원 (NIC · MAC · serial) 재검사
            return ()
        return super()._submit_reconnect_unlock(frame)

    def start_rest(self):
        """START 중 신선한 LowState 가 정지인가. 피드백 대역 (시험 SimpleNamespace) 에 START 판정이 없으면 아니다."""
        start = getattr(self.feedback, '_start_mode', None)
        moving = getattr(self.feedback, 'low_moving', None)
        return bool(start and moving and start() and moving() is False)

    def _state(self):
        result = {**super()._state(), **project(self.feedback.telemetry(), self.now())}
        if result.get('speed') is None and self.start_rest():
            # START 중에는 순정 SportModeState (몸 속도) 가 오지 않는다 (Go2 X 12/06 19:27 ~ sport 0). 신선한 LowState 의 자이로 ·
            # 관절 속도가 정지면 몸 속도 0 으로 보고한다 (움직임 · 낡음 · 없음은 지금처럼 null). 웹 정지 확인 (restLatched) 이
            # speed null 에 걸려 「정지 확인 중 · 속도 확인 못 함」 에 멈추고 「조종 시작」 풀기를 보내지 않던 것.
            result['speed'] = 0.0
        if self.remote_held is not None:
            result['remote_held'] = self.remote_held
        posture = self.feedback.posture_snapshot()
        result['posture'] = {key: posture[key] for key in ('state', 'mode')}
        if self.posture_sink is not None:
            result['response_health'] = self.posture_sink.response_health()
        result['posture_result'] = None if self.posture_sink is None else self.posture_sink.posture_result
        result['action_result'] = None if self.posture_sink is None else self.posture_sink.actions.result
        result['run_result'] = self.run_result
        if self.remote_control:
            # 관문이 닫혀 movement_gate 가 없을 때 (링크 끊김 뒤 등) 에도 보이게 따로 줄 하나 (웹 조종 상태 자리)
            rows = [row for row in result.get('devices_changed') or [] if row.get('key') != REMOTE_CONTROL_KEY]
            result['devices_changed'] = rows[:15] + [dict(key=REMOTE_CONTROL_KEY, kind='OTHER',
                                                          label=REMOTE_CONTROL_LABEL, state='OK')]
        if self.posture_sink is not None and self.posture_sink.output_failing():
            # 12/06 Codex 검수: 순정 Move 가 1 초 넘게 잇달아 3104 면 잠그지 않되 운전자 화면 (조종 막힘 까닭 줄) 에 올린다.
            # 이미 까닭 줄 (STOP · 리모컨 · 손 뗌) 이 있으면 그 줄이 먼저다. 입력은 막지 않는다 (movement_gate 아님).
            rows = list(result.get('devices_changed') or [])
            if not any(row.get('key') == DRIVE_INPUT_KEY for row in rows):
                result['devices_changed'] = rows + [dict(key=DRIVE_INPUT_KEY, kind='OTHER',
                                                              label=MOVE_FAILING_LABEL, state='OK')]
        if self.posture_sink is not None:
            from .sink import start_active
            result['control'] = 'LOWLEVEL' if start_active() else 'FACTORY'
            # 결과를 먼저 (refresh): 이번 보고에서 끝난 전환이 지금 모드 (ame2 · start) 에도 같은 보고로 보이게
            result['gait_result'] = self.posture_sink.gait_result
            result['gait'] = self.posture_sink.gait.state()
        # 정지 확인 (stop_requested: 앱 움직임 0 · 몸 정지 · 리모컨 손 안 씀, 자세 · 상태값 무관) 이 서면 서버 stop_ref 를
        # 그대로 돌려준다 (12/03 20:36 「조종 시작」 STOP_CONFIRM_FAILED: 리모컨으로 세운 1002 · 2006 에서 확인이 늘 거짓).
        # 확인 전에는 0 이고 까닭 (remote_active · body_moving · app_motion · awaiting_sample · no_sample) 을 stop_confirm 에.
        # 확인 전에 돌려주면 서버 넘김 직후 오는 unlock 을 Core 가 「STOP 확인 전」 으로 거절한다 (loopback 시험).
        confirm = dict(getattr(self.feedback, 'stop_confirm', None) or dict(confirmed=False, reason='no_sample', remote=False))
        # 확인은 Core 가 받은 마지막 stop_requested (지금 잠금 세대) 와 신선한 표본. 지난 표본 · 새 STOP 전 계산은 아니다.
        if confirm['confirmed'] and not (self.core.st and self.core.st.get('stop_requested') is True):
            confirm.update(confirmed=False, reason='awaiting_sample')
        if confirm['confirmed'] and not self.feedback.confirm_fresh():
            confirm.update(confirmed=False, reason='sample_old')
        if self.posture_sink is not None:
            confirm['remote'] = self.posture_sink.stop_confirm_block() == 'remote_active'
        if confirm['remote']:
            confirm.update(confirmed=False, reason='remote_active')
        if not confirm['confirmed']:
            result['stop_ref'] = 0
        confirm['server_stop_ref'] = self.stop_ref
        confirm['stop_ref'] = result.get('stop_ref', 0)
        result['stop_confirm'] = confirm
        key = (confirm['confirmed'], confirm['reason'], confirm.get('posture'), confirm.get('motion_state'),
               confirm['stop_ref'], confirm['server_stop_ref'])
        if result.get('latched') and key != self._stop_confirm_logged:
            logging.getLogger(__name__).warning('GO2_STOP_CONFIRM %s', ' '.join(
                f'{name}={confirm.get(name)}' for name in
                ('confirmed', 'reason', 'posture', 'motion_state', 'still', 'moving_axis', 'remote', 'vx', 'vy', 'wz',
                 'server_stop_ref', 'stop_ref')))
        self._stop_confirm_logged = key if result.get('latched') else None
        return result


class ServerSink:
    def __init__(self, sink, session):
        self.sink, self.session = sink, session
        sink.select_source('server')
        session.movement_gate = sink.movement_reason
        session.automatic_stop_gate = self.automatic_stop_gate
        sink.automatic_stop_allowed(session)
        if session.operator_stop:
            sink.apply(MotionCommand('stop'), source='server', operator_stop=True)
        session.posture_sink = sink
        sink.posture_feedback = session.feedback.posture_snapshot
        sink.posture_authorized = self.posture_authorized

    def automatic_stop_gate(self):
        allowed = self.sink.automatic_stop_allowed(self.session)
        if self.sink.take_session_latch():
            # A handover that cancelled an app START latched the sink (Codex r5 decision). Latch the session
            # too, so the next holder sees Unlock and that unlock is accepted (Codex r6 P2 · F-COM-01).
            # 팀장 12/06 04:29: 사람 STOP 이 아니므로 사람 STOP (operator_stop) 으로 올리지 않는다. 안쪽 잠금으로 두고
            # 다음 조종권자가 확인되면 같은 풀기 관문으로 스스로 풀린다 (Session._auto_unlock_frame).
            self.session.core.stop('gait cancelled')
            allowed = True
        return allowed

    def posture_authorized(self, lease):
        # The action worker rechecks this after SDK method lookup and on every
        # poll. A queued trial cannot outlive a handset takeover.
        job = self.sink.actions.job or self.sink.actions.executing
        return (self.session.posture_authorized(lease)
                and not (job and self.sink.movement_trial_blocked(job['action'])))

    def apply(self, command):
        # Tick/telemetry output cannot refresh the original operator input clock.
        self.sink.apply(command, source='server', input_received_at=self.session.core.intent_t,
                        operator_stop=self.session.operator_stop, goal=self.session.goal_intent)

    def output_safety(self):
        return self.sink.output_safety()


async def run(config, env, *, stop=None, startup_timeout=5., channel_factory=None,
              connect_factory=None, client_factory=Client, media_factory=None, identity_check=None):
    stop = stop or asyncio.Event()
    codes = getattr(config.approval, 'accept_error_codes', frozenset())
    feedback = Feedback(expected_serial(config.approval), accept_error_codes=codes)
    if codes:
        labels = ', '.join('100(Agile)' if code == 100 else str(code) for code in sorted(codes))
        logging.getLogger(__name__).warning('서버 시험 운동 상태 허용: %s', labels)
    gate = None
    identity_check = identity_check or verify
    channel = sink = client = None
    media_task = None
    mapping_task = None
    tasks = []
    deadline = time.monotonic()+max(0, config.approval.expires_at-time.time())
    try:
        channel = (channel_factory or sdk.open_channel)(env)
        channel.subscribe(feedback)
        until = min(time.monotonic()+startup_timeout, deadline)
        while feedback.sample() is None:
            if feedback.fault:
                raise PermissionError('robot identity conflict')
            if stop.is_set():
                return
            if time.monotonic() >= until:
                raise TimeoutError('fresh matching telemetry required')
            await asyncio.sleep(.02)
        if getattr(config.approval, 'serial_unavailable', False):
            await asyncio.to_thread(identity_check, config.approval, feedback.serial)
        clients = (connect_factory or sdk.connect)(env, observed_serial=feedback.serial, channel=channel)
        sink = Go2Sink(*clients, phone_watchdog=True)
        sink.action_log_path = default_action_log_path()   # GO2_ACTION_RESULT 줄 (sink.py 위 설명)
        sink.posture_feedback = feedback.posture_snapshot
        feedback.sink = sink
        if getattr(config.approval, 'serial_unavailable', False):
            gate = ResumeGate(config.approval, feedback, check=identity_check)
        session = DriveSession(feedback, identity_gate=gate)
        from .goal import OnboardLocator, RealGoal
        from .sink import start_active
        from foothold_agent.policy import hipan
        hipan.loaded()   # 시작할 때 고른 HiPAN 판 (HIPAN_LOADED 한 줄, 설치 뒤 확인)
        session.goal = RealGoal(session, telemetry=feedback.telemetry, now=session.now, locator=OnboardLocator(session),
                                limits=lambda: sink.limits,
                                policy=lambda: (sink.gait.policy or 'start') if start_active() else 'factory',
                                # HiPAN: 실행기 START 관측 45 칸 (포트 47210 같은 통로의 {t: obs} 응답) · 묻기 켜고 끄기
                                hipan_obs=lambda: sink.runner.hipan_obs() if sink.runner is not None else None,
                                hipan_want=lambda on: setattr(sink, 'hipan_obs_wanted', bool(on)))
        client = client_factory(session, ServerSink(sink, session), config.link)
        from foothold_agent.mapping.runtime import attach
        mapping_task = attach(session, channel, config.link, getattr(config, 'robot', None), env)
        sink.start_threads()
        tasks = [asyncio.create_task(client.run()), asyncio.create_task(stop.wait())]
        # Observations own independent SDK workers and sockets. Their failure is
        # intentionally excluded from the control lifetime/health task set.
        if media_factory is not None:
            try:
                media = media_factory(config, env, channel)
                bind = getattr(media, 'bind_follow_capture', None)
                if bind is not None:
                    bind(session.follow_rgb_fence, session.follow_camera_stamp)
                media_task = asyncio.create_task(media.run())
            except Exception:
                pass
        healthy = False
        while not any(task.done() for task in tasks):
            if feedback.fault or time.monotonic() >= deadline:
                cause = 'feedback_identity_conflict' if feedback.fault else 'approval_expired'
                session.core.lock_log.emit('stop', cause)
                session.core.lock_log.emit('lock', cause)
                raise PermissionError('identity conflict or approval expired')
            if sink.error is not None:
                raise RuntimeError('Go2 output failed') from sink.error
            ready = feedback.consume(client)
            if gate is not None:
                gate.poll(client)
            if healthy and not feedback.healthy():
                client._emit(session.feedback_lost())
            healthy = feedback.healthy()
            session.update_devices(devices(feedback.telemetry(), session.now()))
            if session.goal is not None and session.goal.active:
                client._emit(session.goal_tick())
            await asyncio.sleep(.02)
        for task in tasks:
            if task.done():
                task.result()
    finally:
        # STOP is submitted before any network cancellation/close can await.
        try:
            if client is not None:
                client.sink.apply(MotionCommand('stop'))
        finally:
            if gate is not None:
                gate.close()
            for task in tasks:
                task.cancel()
            if media_task is not None:
                media_task.cancel()
            if mapping_task is not None:
                mapping_task.cancel()
            try:
                await asyncio.gather(*tasks, return_exceptions=True)
                if media_task is not None:
                    await asyncio.gather(media_task, return_exceptions=True)
                if mapping_task is not None:
                    await asyncio.gather(mapping_task, return_exceptions=True)
            finally:
                try:
                    if sink is not None:
                        sink.close()
                finally:
                    if channel is not None:
                        channel.close()
