"""Explicit server trial: one existing fh-agent/2 Client, Core and Go2Sink."""
import asyncio
from datetime import datetime, timezone
import time
import logging

from foothold_agent.link.client import Client
from foothold_agent.link.session import Session, MotionCommand, Effects, LINK_TIMEOUT, LOCAL_RECONNECT
from foothold_agent.safety.core import DEAD, Z, _log_source
from foothold_agent.phone.tickets import json_object
from . import sdk
from .feedback import Feedback
from .reporting import devices, project
from .sink import Go2Sink, goal_velocity, server_velocity, start_active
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
SCAN_TODO = {'GAIT_NOT_STANDING': '일어선 뒤 다시 누르기', 'GAIT_LEASE_LOST': '리모컨에서 손 떼고 다시 누르기',
             'GAIT_MOVING': '멈춘 뒤 다시 누르기'}   # 시간 초과 · SDK 오류 · 그 밖은 '다시 누르기'


def project_velocity(vx, vy, wz):
    return server_velocity((vx, vy, wz)), ''


# 손 리모컨 조종 중 표시: 막대 · 키를 놓은 뒤 이만큼 지나면 거둔다 (팀장 12/03 18:19)
from .remote import REMOTE_SHOW_S  # noqa: E402 (옛 가져오기 자리 유지)


def server_seconds(t_server):
    """서버가 적은 t_server (ISO, 시간대 필수) 를 초로. 형식이 틀리면 None. 에이전트 벽시계와는 견주지 않는다."""
    try:
        sent = datetime.fromisoformat(str(t_server).replace('Z', '+00:00'))
    except (TypeError, ValueError, OverflowError):
        return None
    return sent.timestamp() if sent.tzinfo is not None else None


def auth_left(ttl_ms, late=0.):
    """서버 맥박의 받은 순간부터 남은 유효 시간 (초): min(ttl - late, GOAL_AUTH_S). 형식이 틀리면 None.

    late = max(최근 왕복 RTT 최대값, 이 틀이 평소보다 늦게 온 만큼). 편도는 시계 없이 잴 수 없으므로 왕복 전체를 빼서
    서버 권한 검사부터 0.5 초를 넘기지 않는다 (편도 <= 최근 최대 왕복일 때). 에이전트 벽시계는 쓰지 않는다 (Codex 12/04 r5 · r6)."""
    if not isinstance(ttl_ms, (int, float)) or isinstance(ttl_ms, bool) or not ttl_ms == ttl_ms:
        return None
    return min(GOAL_AUTH_S, max(0., ttl_ms / 1000) - max(0., late))


class RoundTrip:
    """에이전트가 ping 답에 순번 (probe) 을 싣고 새 서버가 rtt.echo 로 바로 되돌린다. 자기 monotonic 으로 잰 왕복의
    최근 WINDOW_S 최대값. 아직 돌아오지 않은 순번은 지금까지 걸린 시간을 왕복으로 친다 (늦을수록 커짐). 없으면 None."""
    WINDOW_S = 10.
    LOST_S = 3.

    def __init__(self):
        self.reset()

    def reset(self):
        self.next, self.sent, self.seen, self.across_stop = 0, {}, [], set()

    def probe(self, now):
        self.next = (self.next + 1) % 2**31
        self.sent = {k: at for k, at in self.sent.items() if 0 <= now - at < self.LOST_S}
        self.across_stop &= set(self.sent)
        self.sent[self.next] = now
        return self.next

    def stop_received(self):
        """서버 STOP 을 받았다: 그 전에 보낸 순번의 echo 는 서버가 STOP 뒤로 미뤄 보낸 것이라 왕복 표본으로 쓰지 않는다
        (Codex 9차 반려 1 · 222 ms 송신 지연에서 0.55 s 표본이 10 s 동안 새 목표를 막음). 돌아오기 전까지는 기다린 시간을
        지금처럼 왕복으로 친다 (worst)."""
        self.across_stop |= set(self.sent)

    def echo(self, now, probe):
        at = self.sent.pop(probe, None) if isinstance(probe, int) and not isinstance(probe, bool) else None
        if probe in self.across_stop:
            self.across_stop.discard(probe)
            return
        if at is not None and 0 <= now - at < self.LOST_S:
            self.seen.append((now, now - at))

    def worst(self, now):
        self.seen = [(at, r) for at, r in self.seen if 0 <= now - at <= self.WINDOW_S]
        if not self.seen:
            return None
        return max([r for _, r in self.seen] + [now - at for at in self.sent.values() if 0 <= now - at < self.LOST_S])


class WireClock:
    """서버 틀의 전송 지연을 벽시계 차이 없이 어림한다 (Codex 12/04 r5 · 에이전트 시계 ±9 분).

    서버 틀 (1 초마다 ping · goal · goal.auth) 마다 off = 받은 monotonic - t_server. 두 시계의 차이는 off 에 고정값으로
    들어가므로 최근 WINDOW_S 안의 가장 작은 off (가장 빨리 온 틀) 를 기준으로 하면 off - 기준 = 그 틀이 더 늦게 온 시간이다.
    이 값을 ttl 에서 빼므로 서버 검사부터의 이동 상한은 0.5 초 + 최소 편도 지연이다. 서버 시계가 뒤로 뛰면 틀이 늦은 것으로
    보여 서기만 한다 (멈추는 쪽). 창은 monotonic 과 서버 시계의 느린 어긋남이 쌓이지 않게 둔다."""
    WINDOW_S = 30.

    def __init__(self):
        self.seen = []   # (받은 monotonic, off)

    def reset(self):
        self.seen = []

    def late(self, received, t_server):
        """이 틀을 기록하고 늦게 온 시간 (초, 0 이상) 을 돌려준다. t_server 형식이 틀리면 None."""
        sent = server_seconds(t_server)
        if sent is None:
            return None
        off = received - sent
        self.seen = [(at, o) for at, o in self.seen if 0 <= received - at <= self.WINDOW_S] + [(received, off)]
        return max(0., off - min(o for _, o in self.seen))


GOAL_AUTH_S = .5   # 목표 주행 맥박 (goal.auth) 이 이만큼 끊기면 목표를 0 으로 붙잡는다 (서버 움직임 문턱과 같음)
REMOTE_CONTROL_KEY = 'go2-remote-control'
REMOTE_CONTROL_LABEL = '리모컨으로 조종 중'


class DriveSession(Session):
    def __init__(self, feedback, *, identity_gate=None, **kwargs):
        self.feedback = feedback
        self.identity_gate = identity_gate
        self.posture_sink = None
        self.posture_gate = lambda: True
        self.run_result = None
        self._stop_confirm_logged = None
        self.goal = None  # 찍은 목표점 (go2_direct.goal.RealGoal), run() 이 꽂는다
        # 목표 주행 맥박 (goal.auth) 기한: dict(id=목표, until=이때까지 움직여도 됨, seq=마지막 순번) 또는 None.
        # 새 서버의 goal (goal_auth True) 이나 그 목표의 첫 맥박에서 켜진다. None = 옛 서버 (지금 규칙)
        self.goal_auth = None
        self.wire = WireClock()   # 서버 틀 전송 지연 어림 (벽시계 차이와 무관)
        self.rtt = RoundTrip()    # ping 답 순번 · rtt.echo 로 잰 왕복 (새 서버)
        self.goal_intent = False  # Core 의 지금 입력이 목표점 칸 것이면 참 (투영 · sink 검사가 상자 한도)
        # 기다리는 스캔 start: dict(frame, request_id, deadline, queued). Classic 이 신선한 표본으로 확인되면 지도 길로
        self.scan_start = None
        super().__init__(identity={'robot_model': 'unitree_go2', 'drive_features': ['measure_vy']},
                         axes_validator=axes, velocity_projection=self._project, **kwargs)
        self.core.physical = True   # 실기: 측정 정지 1 s 로 정지 재발행을 멈춘다 (safety/core.py want_stop_pub · L5)

    def _project(self, vx, vy, wz):
        if self.goal_intent:
            return goal_velocity((vx, vy, wz)), ''
        return project_velocity(vx, vy, wz)

    def _goal_pulse(self, frame):
        gid = self.goal.goal_id() if self.goal is not None and self.goal.active else None
        if gid is None or not isinstance(frame.get('goal_id'), str) or frame['goal_id'].lower() != str(gid).lower():
            return   # 다른 목표 · 목표 없음 · goal_id 빠짐: 버린다
        ga = self.goal_auth if self.goal_auth is not None and self.goal_auth['id'] == gid else None
        strict = ga is not None and ga.get('strict')
        if strict and any(frame.get(k) is None for k in ('seq', 'ttl_ms', 't_server')):
            return   # 새 서버 목표: 계약 칸 (seq · ttl_ms · t_server) 이 빠진 맥박은 버린다 (Codex 00:56 3)
        seq, ttl = frame.get('seq'), frame.get('ttl_ms', GOAL_AUTH_S * 1000)
        if seq is not None and (not isinstance(seq, int) or isinstance(seq, bool)
                                or (ga is not None and ga['seq'] is not None and seq <= ga['seq'])):
            return   # 묵은 · 뒤바뀐 맥박
        late = self.wire.late(self.now(), frame['t_server']) if frame.get('t_server') is not None else 0.
        rtt = self.rtt.worst(self.now())
        if strict and rtt is None:
            return   # 새 서버 목표: 왕복을 아직 못 쟀으면 움직이지 않는다 (Codex 12/04 6차)
        valid = auth_left(ttl, max(late, rtt or 0.)) if late is not None else None
        if valid is None or valid <= 0:
            return   # 전송 중 만료 (서버 시각 + ttl 이 지남) · 형식 오류
        self.goal_auth = dict(id=gid, until=self.now() + valid, strict=bool(strict),
                              seq=seq if seq is not None else (ga or {}).get('seq'))

    def ping_probe(self):
        return self.rtt.probe(self.now())

    def _goal_input(self, axes):
        """목표점 칸 입력 (상자 안인 값만, goal_tick 이 먼저 거른다)."""
        self._command_input(goal_velocity(axes), goal=True)

    def _goal_release(self):
        """목표가 바깥에서 끝났을 때 (화면 취소 · 조종권 바뀜): 남은 목표 입력을 바로 0 으로 (잠그지 않음)."""
        if self.goal_intent and self.lease_confirmed and self.holder_type == 'USER':
            self._command_input((0., 0., 0.))  # 0 은 두 표에 다 있다. 손 조종 표로 넣어 목표 칸을 푼다 (goal_intent False)

    def disconnect(self):
        # Socket close is an immediate local STOP, independent of link grace.
        # 팀장 12/04 02:42: 끊김은 목표를 끝내지 않는다 (0 으로 섰다가 같은 조종권으로 이어지면 이어 간다).
        # 새 서버 목표의 권한은 만료로 두어, 다시 이어진 뒤 새 왕복 표본 · 맞는 맥박이 와야 움직인다.
        if self.goal_auth is not None:
            self.goal_auth = dict(self.goal_auth, until=float('-inf'), held=False, seq=None)
        self.wire.reset()
        self.rtt.reset()
        self.note_link_loss()
        if self.link_hold():
            return self._link_hold_drop(super().disconnect)
        return self.shutdown()

    def _link_hold_drop(self, drop):
        """LINK-CHAIN L3: 같은 조종권자 후보의 소켓 끊김은 Core 를 잠그지 않고 서기만 (sink 는 Move(0) 만)."""
        if self.posture_handler is not None:
            self.posture_handler.cancel('DISCONNECTED')
        self.core._void()
        self.core.out = Z
        self.lease_confirmed = False
        return drop()

    def connect(self):
        self.core.st = None  # no old measurement can acknowledge this STOP epoch
        return super().connect()

    def _finish(self, actions=(), *, state=False):
        if self.scan_start is not None and self.posture_sink is not None:
            self.posture_sink.gait_result   # 걷기 결과를 지금 값으로 (순정 일감 · 실행기 넘김 끝)
            self._settle_scan_start()
        effects = super()._finish(actions, state=state)
        if self.goal is not None and self.goal.outgoing and self.connected:
            effects, self.goal.outgoing = Effects(effects.motion, effects.messages + tuple(self.goal.outgoing)), []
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
        if gait.pending is not None:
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

    def _refuse_scan_start(self, refuse):
        """기다리던 start 를 녹화 · Point-LIO 없이 닫게 넘긴다. 뒤에 쌓인 pause · resume · save 는 버린다 (세션이 FAILED)."""
        held, self.scan_start = self.scan_start, None
        if held is not None:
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
                self.mapping.command(frame)
                return Effects((), self.tick().messages)
            self._refuse_scan_start((SCAN_GAIT_FAILED, '다시 누르기'))   # 다른 세션 프레임: 앞 start 는 닫는다
        if (frame.get('op') == 'start' and frame.get('gait') == 'classic' and self.posture_sink is not None
                and not self._scan_classic_seen()):   # 이미 Classic (신선한 표본 · 다른 요청 없음) 이면 몸 명령 없이 바로 녹화
            request_id = 'scan:' + str(frame.get('command_id') or frame.get('session_id'))[:120]
            self.scan_start = dict(frame={key: value for key, value in frame.items() if key != 'gait'},
                                   request_id=request_id, deadline=None, queued=[],
                                   after=self.feedback.latest_sport_sequence(), low=False)   # 요청 뒤 받은 표본만
            moving = self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)
            if self.posture_sink.gait.request(request_id, 'classic', SCAN_START, moving=moving, latched=self.core.latch):
                self.core.stop('gait requested')
                self.posture_sink.actions.core_hold(self.core.stop_gen)
            self._settle_scan_start()
            return self._finish(state=True)
        self.mapping.command(frame)
        return Effects((), self.tick().messages)

    def auto_unlock_blocked(self):
        # 출력 쪽 _operator_stop (사람 STOP · START 실행기 재시작 · 넘김 중 START 끊김 · 비상 정지) 은 자동으로 풀지 않는다:
        # 실행기 잠금은 조종권자의 명시적 풀기로만 (Codex r5 결정 · SF-02). 링크 끊김 닫힘 잠금 (_self_latch 만) 은 푼다.
        sink = self.posture_sink
        if sink is not None and start_active():
            return True   # START 저수준 제어 중: 실행기가 움직임을 쥔다. 풀기 길이 순정 StopMove 를 부르므로 자동으로 풀지 않는다
        return bool(sink is not None and getattr(sink, '_operator_stop', False)
                    and not (getattr(sink, '_self_latch', False) and not getattr(sink, '_runner_relatched', False)
                             and not getattr(sink, '_human_stop', False)))

    @property
    def remote_held(self):
        """리모컨을 쥔 중: sink._remote_active 와 같은 RemoteActivity 관측 (부수 효과 없이 읽기만)."""
        remote = getattr(self.feedback, 'remote', None)
        return remote is not None and remote.snapshot()[0] is True

    @property
    def remote_control(self):
        """손 리모컨이 몸을 조종 중 (막대를 움직임, 놓은 뒤 REMOTE_SHOW_S 까지 · 키만 누른 것은 아님). 앱 조종권 · 잠금 · 관문과 상관없이."""
        remote = getattr(self.feedback, 'remote', None)
        return remote is not None and remote.stick_recent(REMOTE_SHOW_S)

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
            # 서버 연결이나 목표 입력 (Core deadman) 이 끊기면 목표 · 조종권은 두고 0 으로 선다 (감속 경사 없이, 잠금 없음).
            # 팀장 12/04 02:42 「이어지면 바로 이어 간다」 가 mai 01:59 (C2) 「끝내고 사람이 새로 찍음」 을 대신한다.
            # 조종권이 바뀌어 돌아오면 goal.spin 이 LEASE_LOST 로 끝낸다.
            if not self.goal.__dict__.get('link_held') and self.posture_sink is not None:
                self.posture_sink.cut_ramp()
            self.goal.link_held = True
            if self.connected and self.lease_confirmed and self.holder_type == 'USER':
                self._goal_input((0., 0., 0.))
            return self._finish()
        if self.goal is not None:
            self.goal.link_held = False
        ga = self.goal_auth
        if (self.goal is not None and self.goal.active and ga is not None
                and ga['id'] == self.goal.goal_id() and self.now() > ga['until']):
            # 서버 인증이 늦다 (Codex 12/03 23:59 · 12/04 00:23). 목표 · 조종권은 두고 바로 0 으로 선다 (감속 경사 없이).
            # 0 을 목표 칸 입력으로 넣어 Core deadman 이 목표를 LINK_LOST 로 끝내지 않게 하고, 맞는 맥박이 다시 오면 이어 간다.
            if not ga.get('held') and self.posture_sink is not None:
                self.posture_sink.cut_ramp()
            ga['held'] = True
            if self.lease_confirmed and self.holder_type == 'USER':
                self._goal_input((0., 0., 0.))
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
        if (axes is not None and axes != (0., 0., 0.) and self.core.need_neutral and not self.core.latch
                and not self.core.resume_pending):
            axes = (0., 0., 0.)   # 스스로 풀린 뒤 목표가 이어 가도록 손 뗌 한 번을 목표 칸 0 으로 (다음 걸음부터 축)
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
        self.core.stop('local feedback unavailable', cause=cause)
        return self._finish((MotionCommand('stop'),), state=True)

    def transport_closed(self, close_code, *, retry):
        if retry:
            self.note_link_loss()
            if self.link_hold():
                return self._link_hold_drop(lambda: super(DriveSession, self).transport_closed(close_code, retry=retry))
        self.core.stop('server transport closed')
        self.lease_confirmed = False
        effects = super().transport_closed(close_code, retry=retry)
        return Effects((MotionCommand('stop'),) + effects.motion, effects.messages)

    def receive(self, raw):
        try:
            frame = json_object(raw) if isinstance(raw, (str, bytes)) else raw
        except (ValueError, TypeError, UnicodeError, RecursionError):
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'slam' and getattr(self, 'mapping', None) is not None:
            return self._scan_frame(frame)
        if isinstance(frame, dict) and frame.get('t') == 'rtt.echo':
            self.rtt.echo(self.now(), frame.get('probe'))
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'ping' and frame.get('t_server') is not None:
            self.wire.late(self.now(), frame['t_server'])   # 1 초마다 오는 서버 ping 이 지연 기준을 채운다
        if isinstance(frame, dict):
            if frame.get('t') == 'action' and self.posture_sink is not None:
                super().receive({'t': 'ping'})
                trial_blocked = self.posture_sink.movement_trial_blocked(frame.get('action'))
                if self.posture_sink.actions.request(frame.get('request_id'), frame.get('action'),
                        frame.get('params', {}), frame.get('lease_id'), frame.get('confirmed', False),
                        moving=trial_blocked or self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.)):
                    self.core.stop('action requested')
                    self.posture_sink.actions.core_hold(self.core.stop_gen)
                return self._finish(state=True)
            if frame.get('t') == 'posture' and self.posture_sink is not None:
                super().receive({'t': 'ping'})
                action, request_id = frame.get('action'), frame.get('request_id')
                if action not in ('stand_up', 'stand_down') or not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
                    return self.tick()
                if self.core.intent != (0., 0., 0.) or self.core.out != (0., 0., 0.):
                    self.posture_sink.posture_result = dict(request_id=request_id, action=action,
                        status='REJECTED', code='MOVING', sdk_code=None)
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
            if frame.get('t') == 'goal.auth':
                # 서버가 인증이 신선할 때만 보내는 목표 주행 맥박. 지금 목표의 것 · 앞 순번보다 큰 것만, 서버가 적은
                # 남은 유효 시간 (ttl_ms, 최대 GOAL_AUTH_S) 만큼. 링크 생존은 다른 틀처럼 super 가 센다
                self._goal_pulse(frame)
                return super().receive(frame)
            if frame.get('t') == 'goal' and self.goal is not None:
                super().receive({'t': 'ping'})
                self.goal.request(frame)
                gid = self.goal.goal_id() if self.goal.active else None
                if (frame.get('goal_auth') is True and gid is not None and isinstance(frame.get('goal_id'), str)
                        and frame['goal_id'].lower() == str(gid).lower()):
                    # 새 서버의 목표: 첫 맥박이 빠져도 서버가 적은 남은 유효 시간 (ttl_ms · t_server) 안에 선다.
                    # 그 칸이 없거나 이미 지났으면 처음부터 맥박을 기다린다 (Codex 00:23 1 · 00:56 1)
                    late = self.wire.late(self.now(), frame.get('t_server')) if frame.get('t_server') is not None else None
                    rtt = self.rtt.worst(self.now())   # 왕복을 못 쟀으면 (첫 틀) 움직이지 않는다 (Codex 12/04 6차)
                    left = auth_left(frame.get('ttl_ms'), max(late, rtt)) if late is not None and rtt is not None else None
                    self.goal_auth = dict(id=gid, until=self.now() + max(0., left or 0.), seq=None, strict=True)
                elif self.goal_auth is not None and self.goal_auth['id'] != gid:
                    self.goal_auth = None
                return self._finish(state=True)
            if frame.get('t') == 'goal.cancel' and self.goal is not None:
                if frame.get('reason') in ('HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED'):
                    self.goal.cancel(frame['reason'], frame.get('goal_id'))
                    if not self.goal.active:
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
                self.rtt.stop_received()   # 이 STOP 전에 보낸 순번의 echo 는 왕복 표본이 아니다 (Codex 9차 반려 1)
                # 사람 STOP 만 목표를 끝낸다. 잠깐 멈춤 (회수 · 권한 늦음 등) 은 목표를 남겨 0 으로 섰다가 이어 간다 (팀장 12/04 02:42)
                if self.goal is not None and frame.get('cause') == 'user_stop':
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

    def _state(self):
        result = {**super()._state(), **project(self.feedback.telemetry(), self.now())}
        posture = self.feedback.posture_snapshot()
        result['posture'] = {key: posture[key] for key in ('state', 'mode')}
        if self.posture_sink is not None:
            result['response_health'] = self.posture_sink.response_health()
        result['posture_result'] = None if self.posture_sink is None else self.posture_sink.posture_result
        result['action_result'] = None if self.posture_sink is None else self.posture_sink.actions.result
        result['run_result'] = self.run_result
        # 서버 음성 주인 (12/04 Codex 3 차 반려 3 · 팀장 위계 리모컨 > 사람 STOP > 음성): 막대를 움직이면 음성 이동을 끝내고
        # 조종권을 내놓는다. 옛 서버는 모르는 칸이라 버린다 (화면 조종권은 이 칸으로 바뀌지 않음).
        result['remote_stick'] = bool(self.remote_control)
        # 받은 마지막 서버 STOP 의 stop_ref (Codex 3 차 반려 1): 잠기지 않은 넘김은 정지 확인 전이라 아래 stop_ref 가 0 이므로,
        # 서버가 STOP 뒤의 보고 (이 보고의 applied 0 · 잠기지 않음) 인지 이 값으로 가린다. 옛 서버는 모르는 칸이라 버린다.
        # 자세 SDK 호출이 진행 중이면 올리지 않는다 (Codex 12/04 7 차 · 판정 09:00 선택지 a): 서버는 회수 STOP 의 stop_seen 을
        # 「에이전트가 새 조종권을 받아 옛 자세 호출을 끊음」 의 확인으로 보고서야 총괄에게 회수 성공을 보낸다.
        if not getattr(self.posture_sink, 'posture_in_sdk', False):
            self.stop_seen_reported = self.stop_heard
        result['stop_seen'] = getattr(self, 'stop_seen_reported', 0)
        if self.remote_control:
            # 관문이 닫혀 movement_gate 가 없을 때 (링크 끊김 뒤 등) 에도 보이게 따로 줄 하나 (웹 조종 상태 자리)
            rows = [row for row in result.get('devices_changed') or [] if row.get('key') != REMOTE_CONTROL_KEY]
            result['devices_changed'] = rows[:15] + [dict(key=REMOTE_CONTROL_KEY, kind='OTHER',
                                                          label=REMOTE_CONTROL_LABEL, state='OK')]
        if self.posture_sink is not None:
            from .sink import start_active
            result['control'] = 'LOWLEVEL' if start_active() else 'FACTORY'
            result['gait'] = self.posture_sink.gait.state()
            result['gait_result'] = self.posture_sink.gait_result
        # 정지 확인 (stop_requested: 앱 움직임 0 · 몸 정지 · 리모컨 손 안 씀, 자세 · 상태값 무관) 이 서면 서버 stop_ref 를
        # 그대로 돌려준다 (12/03 20:36 「조종 시작」 STOP_CONFIRM_FAILED: 리모컨으로 세운 1002 · 2006 에서 확인이 늘 거짓).
        # 확인 전에는 0 이고 까닭 (remote_active · body_moving · app_motion · awaiting_sample · no_sample) 을 stop_confirm 에.
        # 확인 전에 돌려주면 서버 넘김 직후 오는 unlock 을 Core 가 「STOP 확인 전」 으로 거절한다 (loopback 시험).
        confirm = dict(getattr(self.feedback, 'stop_confirm', None) or dict(confirmed=False, reason='no_sample', remote=False))
        # 확인은 Core 가 받은 마지막 stop_requested (지금 잠금 세대) 와 신선한 표본. 지난 표본 · 새 STOP 전 계산은 아니다.
        if confirm['confirmed'] and not (self.core.st and self.core.st.get('stop_requested') is True):
            confirm.update(confirmed=False, reason='awaiting_sample')
        if confirm['confirmed'] and self.feedback.sample() is None:
            confirm.update(confirmed=False, reason='sample_old')
        if self.posture_sink is not None:
            confirm['remote'] = self.posture_sink.stop_confirm_block() == 'remote_active'
        if confirm['remote']:
            confirm.update(confirmed=False, reason='remote_active')
        if confirm['confirmed'] and getattr(self.posture_sink, 'posture_in_sdk', False):
            # 자세 SDK 호출이 돌아오기 전에는 정지 확인을 내지 않는다: 서버가 새 조종권을 주는 것도 그 뒤 (판정 12/04 09:00)
            confirm.update(confirmed=False, reason='posture_in_sdk')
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
            self.session.core.stop('gait cancelled')
            self.session.operator_stop = True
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
        sink.posture_feedback = feedback.posture_snapshot
        feedback.sink = sink
        if getattr(config.approval, 'serial_unavailable', False):
            gate = ResumeGate(config.approval, feedback, check=identity_check)
        session = DriveSession(feedback, identity_gate=gate)
        from .goal import OnboardLocator, RealGoal
        from .sink import start_active
        session.goal = RealGoal(session, telemetry=feedback.telemetry, now=session.now, locator=OnboardLocator(session),
                                limits=lambda: sink.limits,
                                policy=lambda: (sink.gait.policy or 'start') if start_active() else 'factory')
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
