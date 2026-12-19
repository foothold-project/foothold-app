"""Connection-bound lease state machine. No database, network, or wall clock I/O.

Callers apply returned effects in order. All deadlines use the injected monotonic
clock; UTC timestamps are presentation concerns in the transport adapter.
"""
from dataclasses import dataclass, field
from datetime import timedelta, timezone
from typing import Callable
from uuid import uuid4

MAX_SAFE_INTEGER = 2**53 - 1
CMD_RATE, CMD_BURST = 25, 10.0  # moving cmd token bucket: average per second · bunch (K-06 r3 11/29)
# Normal handovers (owner 11/28 19:24): the agent zeroes and stands, never latches; the same set as
# foothold_agent.safety.lock_log.HOLD_CAUSES. A latch is only a STOP button, a fall, a fault or a
# lost link (lease_expired · screen_disconnected · agent_* ...), and only a person clears it.
HOLD_CAUSES = frozenset({
    'lease_release', 'lease_take', 'lease_transfer', 'run_takeover', 'transfer_canceled',
    'run_finished', 'scheduled_run', 'run_paused',
    'admin_takeover',  # ORG_ADMIN force take (owner 11/28): the admin drives at once, still never unlocks
})
# 관제 배지 「조종 중」 (팀장 11/29 01:19): 조종권 보유만으로는 아니고, 움직이는 입력 (0 이 아닌 axes) 이
# 이 초 안에 서버를 지났을 때만. 화면은 20 Hz 로 보내므로 2 초는 40 프레임, 주행 중 짧은 손 뗌 · 망 끊김은
# 덮고, 조종권 유지용 0 입력 (데모 유지 스크립트 등) 은 세지 않는다. 0 입력도 heartbeat 라 15 초 만료와는 별개.
DRIVING_WINDOW_S = 2.0
# 조종권 규칙 (팀장 11/29 18:04, D11 05:24 「담당자에게」 를 대체): 남의 로봇 요청은 늘 총괄에게 (담당자에게 가지 않음).
# 총괄이 접속해 있지 않으면 바로 LEASE_NO_APPROVER, 30 초 안 답이 없으면 거절 (TIMEOUT). 수락 · 거절은 결재
# (approvals LEASE_REQUEST) 로 남는다. 누구에게 묻는지는 전송 층 (Realtime.lease_approvers) 이 정한다.
# 화면 단추는 lease_actions 로만 정한다.
REQUEST_TIMEOUT_S = 30
# X1 (팀장 12/06 18:47 다시 못박음): 조종권 요청은 총괄 승인 없이 바로 넘어간다 · 결재 칸은 넘어간 기록만.
# 담당 바꾸기 (PERMANENT) 는 결재 그대로. False = 옛 총괄 결재 흐름 (그 흐름을 재는 옛 시험만 끔)
REQUEST_DIRECT = True
# 넘겨주기 (팀장 12/03 06:18 · 12/05 21:06): 쥔 사람이 고른 사람이 7 초 안에 「받기」 를 눌러야 넘어간다.
# 거절 · 7 초 지남 · 쥔 사람이 바뀜 (반납 · 만료 · 회수 · 임무로) 이면 쥔 사람이 그대로 쥔다.
GIVE_TIMEOUT_S = 7
LEASE_ACTIONS = ('none', 'request', 'cancel', 'recall', 'return')
# 조종권 기간 (팀장 11/29 20:40 · A4): URGENT 긴급 (조종을 끝내면 바로 반납, 시간 끝 없음) · H1 1 시간 ·
# TODAY 그날 23:59 KST 까지 · PERMANENT 아예 (담당 바꾸기 결재, 시간 끝 없음). 끝나면 PERIOD_END 로 반납.
LEASE_DURATIONS = ('URGENT', 'H1', 'TODAY', 'PERMANENT')
PERIOD_END = 'lease_period_end'
KST = timezone(timedelta(hours=9))


def period_seconds(duration, at):
    """Seconds a granted lease lasts from UTC `at`, or None for no timer. Pure: the caller passes the time."""
    if duration == 'H1':
        return 3600
    if duration == 'TODAY':
        local = at.astimezone(KST)
        end = local.replace(hour=23, minute=59, second=0, microsecond=0)
        return max(0, int((end - local).total_seconds()))
    return None


# 사람 입력 없는 관문 닫힘: 서버는 t=stop 을 보내지 않고 lease null 만 (에이전트는 Move(0) 로 제자리).
# 팀장 12/06 22:42 「앱 연결이나 현장 승인이 끊기면 속도 0」 · Codex ROBOT3H 막음 3 · 4.
GATE_ONLY_CAUSES = frozenset({'archive_blocked', 'field_approval_revoked'})

class LeaseError(Exception):
    def __init__(self, code, message, status=409, detail=None):
        self.code, self.message, self.status = code, message, status
        self.detail = detail or {}  # extra reply error.detail fields (LEASE_HELD: client_kind · same_user)
        super().__init__(message)


@dataclass(frozen=True)
class Actor:
    user: str
    session: str
    connection: str
    display_name: str = field(default='', compare=False)
    role: str = field(default='OPERATOR', compare=False)
    # Session.client of this connection: 'web' (cookie) | 'app' (Bearer). Shown as holder.client_kind (11/29).
    client: str | None = field(default=None, compare=False)


@dataclass
class Holder:
    actor: Actor | None
    lease_id: str
    since: float
    heartbeat: float
    holder_type: str = 'USER'
    seq: int = -1
    # 에이전트로 보낸 cmd 의 seq (lease_id 마다 한 줄로 오름). 화면 seq 는 다시 붙으면(rebind) 1 부터라 그대로 넘기면
    # 에이전트가 「이미 받은 번호」 로 버린다 (Codex 재검증 12:28 · 다시 붙은 뒤 [1.5,0,0] 이 몸에 0 건)
    agent_seq: int = -1
    last_cmd: float = float('-inf')
    tokens: float = 10.0  # CMD_BURST
    last_drive: float = float('-inf')  # last accepted non-zero cmd (DRIVING_WINDOW_S)
    granted: bool = False  # reached through an approved request (or its return): lends rights (11/29 D11)
    duration: str | None = None  # LEASE_DURATIONS, from the approved request
    until: float | None = None  # injected-clock end of the period (H1 · TODAY); None: no timer


@dataclass
class Request:
    id: str
    actor: Actor
    holder: Actor | None  # whoever held when asked; None when the robot was free
    deadline: float
    approver: Actor | None = None  # who answered
    approvers: tuple[str, ...] = ()  # connections that may answer; the only ones asked
    route: str = 'OWNER'  # SITE: site supervisors · ADMIN: directors · OWNER: legacy
    started: float = 0.0  # injected clock when asked (the approval's created_at = decided - waited)
    assignee: dict | None = None  # {'id', 'display_name'} of the robot's assignee when asked, for the notice
    robot_name: str | None = None
    duration: str | None = None  # LEASE_DURATIONS chosen by the requester (A4 기간), or None
    hold_s: float | None = None  # period length from the grant; None: no timer
    auto: bool = False  # X1 결재 없이 바로 넘김: 대기 행 없음 · 결재 기록은 넘김이 끝난 grant() 에서만 (취소되면 아무 행도 없음)


@dataclass
class Transfer:
    actor: Actor | None
    deadline: float
    stop_ref: int
    request: Request | None = None
    hold: bool = False  # our own STOP was a handover: the agent confirms with zero output, not a latch
    granted: bool = False  # see Holder.granted
    period: tuple | None = None  # (duration, until) carried by a same-user handover or a return (A4 #643)


@dataclass
class Offer:
    id: str
    giver: Actor
    target: Actor
    lease_id: str
    deadline: float
    robot_name: str | None = None


@dataclass(frozen=True)
class Effect:
    target: str  # agent | screens | connection ID | audit
    robot: str
    body: dict
    cause: str | None = None  # diagnostic metadata, serialized by Realtime.apply


@dataclass
class RobotLease:
    holder: Holder | None = None
    request: Request | None = None
    transfer: Transfer | None = None
    offer: Offer | None = None  # 넘겨주기 7 초 창 (GIVE_TIMEOUT_S)
    cooldown: dict[str, float] = field(default_factory=dict)
    stop_gen: int = 0
    stop_ref: int = 0  # causal server STOP reference; never wrap or reuse for grants
    latched: bool = True
    # 사람이 누른 STOP (cause user_stop) 뒤 아직 풀린 보고가 없음 (팀장 12/03 04:20). 이미 잠긴 로봇에 누른 STOP 은
    # 에이전트 latch_cause (처음 건 까닭) 를 바꾸지 않으므로 예약 실행 (scheduler.latch_kind) 이 이 값도 본다.
    user_stop: bool = False
    # 앱 쪽 움직임의 사람 STOP 은 사람의 「조종 시작」 (받아들여진 화면 unlock) 으로만 풀린다 (MEMORY 11/30 23:15 ·
    # Codex 23:34 ~ 00:42 재검증). 리모컨은 앱 STOP 중에도 몸을 움직이지만 앱 STOP 을 풀지 않는다. 그 unlock 세대 이상의
    # latched False (unlock 이 받아들여진 뒤 새로 생긴 풀림) 만 user_stop 을 지운다.
    # 에이전트는 STOP 마다 stop_gen 을 올리고 unlock 은 그 세대에만 먹으므로 STOP 전 옛 보고 (낮은 세대) 는 못 지운다.
    # 거절된 unlock 은 잠금을 남겨 그 세대의 풀림 보고가 없다. 없으면 None (재연결 hello 도 None 으로 돌림).
    user_stop_release_gen: int | None = None
    # 서버가 사람 STOP 을 보낸 때 본 세대. 에이전트는 그 STOP 으로 세대를 올려 잠그고 같은 세대 unlock 은
    # GENERATION_MISMATCH 로 거절한다. 그러니 이 세대보다 큰 세대의 unlock 만 에이전트가 승인할 수 있는 해제다
    # (Codex 01:04 재검증: STOP 확인 전 같은 세대 unlock 을 서버가 받고 옛 비잠금 보고로 STOP 을 지움).
    user_stop_gen: int = 0
    # ORG_ADMIN recall (11/29): (admin who recalled, USER actor it was taken from or None, whether that
    # actor's lease was granted, that actor's A4 (duration, until) or None). lease.return hands the lease
    # back through the same safe handover, with the same period end (the remaining time goes on).
    recall: tuple[Actor, Actor | None, bool, tuple | None] | None = None

    @property
    def director_controls(self):
        return any(slot is not None and slot.actor is not None and slot.actor.role == 'ORG_ADMIN'
                   for slot in (self.holder, self.transfer))


class Arbiter:
    def __init__(self, clock: Callable[[], float], ids=lambda: str(uuid4())):
        self.clock, self.ids = clock, ids
        self.robots: dict[str, RobotLease] = {}
        # A3 (팀장 11/29 19:10): 이 로봇의 임무가 지금 돌고 있는가. 실시간 층이 건다 (기본 = 없음 = 예전 규칙).
        self.run_continues: Callable[[str], bool] = lambda robot: False

    def robot(self, robot):
        return self.robots.setdefault(robot, RobotLease())

    def effect(self, target, robot, *, cause=None, **body):
        return Effect(target, robot, body, cause)

    def audit(self, robot, op, actor=None, other=None, severity=None, data=None, **fields):
        extra = {k: v for k, v in fields.items() if v is not None}  # lease_log duration · reason (A4)
        if severity:
            extra['severity'] = severity
        if data:
            extra['data'] = data
        return self.effect('audit', robot, op=op, user_id=actor.user if actor else None,
                           session_id=actor.session if actor else None,
                           other_user_id=other.user if other else None, **extra)

    REBIND_S = 15   # 화면이 다시 붙어 조종권을 이어 받을 수 있는 때 = heartbeat 만료(아래 15 s)와 같은 값

    def rebind(self, robot, actor, gone):
        """같은 사람 · 같은 로그인 세션의 화면이 끊겼다가 REBIND_S 안에 다시 붙으면 그 조종권을 새 연결로 옮긴다
        (팀장 12/01 「조종권 · 잠금은 끊김 · 버벅임마다 잠기면 안 된다」 · 12/05). gone(connection) = 그 연결이 이미 닫혔는가.
        lease_id 는 그대로(에이전트 · 잠금 · stop_gen 그대로), seq 만 새 연결 기준으로. 다른 사람의 요청 · 넘김은 기존 규칙"""
        r = self.robots.get(robot)
        h = r.holder if r else None
        if (not h or not h.actor or h.holder_type != 'USER' or h.actor == actor or h.actor.user != actor.user
                or h.actor.session != actor.session or not gone(h.actor.connection)
                or self.clock() - h.heartbeat >= self.REBIND_S or r.transfer is not None):
            return []
        h.actor = actor; h.seq = -1; h.heartbeat = self.clock()
        return [self.announce(robot)]

    def owned(self, r, actor, lease_id=None):
        h = r.holder
        if not h or h.actor != actor or (lease_id is not None and h.lease_id != lease_id):
            raise LeaseError('LEASE_MISMATCH', '현재 연결의 조종권이 아닙니다.', 403)
        return h

    def announce(self, robot):
        h = self.robot(robot).holder
        return self.effect('screens', robot, t='lease', holder=None if not h else {
            'holder_type': h.holder_type, 'user': None if not h.actor else {
                'id': h.actor.user, 'display_name': h.actor.display_name},
            'client_kind': h.actor.client if h.actor else None},
            lease_id=h.lease_id if h else None, connection=h.actor.connection if h and h.actor else None,
            since=h.since if h else None)

    def result(self, robot, req, result, error=None):
        body = dict(t='lease.result', request_id=req.id, result=result)
        if error:
            body['error'] = error
        if result in ('ACCEPTED', 'DECLINED'):
            # Who answered (S10, 11/29): the request went only to that route's screens and only they answer.
            # TIMEOUT and CANCELED (cancel, recall, failed STOP confirmation) had no answerer: no route.
            body['route'] = req.route
        targets = dict.fromkeys([req.actor.connection, *req.approvers])
        effects = [self.effect(c, robot, **body) for c in targets]
        if result != 'ACCEPTED':
            effects += [self.notify(robot, req.actor)]  # the requester's button goes back (lease_actions)
        return effects

    def notify(self, robot, actor):
        """A lease frame for one connection only, so its lease_actions follow a request starting or ending
        (11/29 Codex P2). The transport adds lease_actions per recipient; lease_id only for the holder."""
        return Effect(actor.connection, robot, self.announce(robot).body)

    def cancel_request(self, robot):
        r = self.robot(robot)
        req, r.request = r.request, None
        # 대기 결재 행을 닫는다 (A4 #643). 요청자가 거둠 · 회수 · 정지 · 끊김 모두 여기를 지난다.
        return [*self.result(robot, req, 'CANCELED'), *([] if req.auto else [self.audit(robot, 'REQUEST_CLOSED', req.actor)])] if req else []

    def cancel(self, robot, actor):
        r = self.robot(robot)
        if r.request and r.request.actor == actor:
            r.cooldown[actor.user] = self.clock() + 30
            return self.cancel_request(robot)
        # Accept may have won the race, but STOP confirmation has not granted
        # the lease yet. Cancel that transfer too, preserving lease-null/STOP.
        if r.transfer and r.transfer.request and r.transfer.actor == actor:
            r.cooldown[actor.user] = self.clock() + 30
            return self.revoke(robot, actor, cause='transfer_canceled')
        raise LeaseError('LEASE_REQUEST_STALE', '현재 연결의 요청이 끝났습니다.')

    def revoke(self, robot, actor=None, op='RELEASE', *, cause=None, notice=None):
        cause = cause or ('lease_expired' if op == 'EXPIRE' else 'lease_release')
        notice = notice or ('admin_takeover' if cause == 'admin_takeover' else None)
        r = self.robot(robot)
        h, tr = r.holder, r.transfer
        offer = self.close_offer(robot, 'CANCELED')
        r.holder = r.transfer = None
        if r.recall and ((h and h.actor == r.recall[0]) or (tr and tr.actor == r.recall[0])):
            r.recall = None  # the recalling admin let go (release, expiry, a new handover)
        # Safety ordering is contractual: lease null reaches the agent before stop.
        effects = [self.effect('agent', robot, t='lease', lease_id=None, holder_type=None, cause=cause)]
        if cause not in GATE_ONLY_CAUSES:
            r.stop_ref = min(MAX_SAFE_INTEGER, r.stop_ref + 1)
            effects.append(self.effect('agent', robot, t='stop', by_user_id=actor.user if actor else None,
                                       stop_ref=r.stop_ref, cause=cause))
        effects += [self.announce(robot), *self.cancel_request(robot), *offer]
        if h and h.actor:
            body = self.announce(robot).body
            if notice:
                body = {**body, 'cause': notice}  # screen body field; Effect.cause is agent-only metadata
            effects += [Effect(h.actor.connection, robot, body)]
        if tr and tr.request:
            effects += self.result(robot, tr.request, 'CANCELED')
        elif tr and tr.actor and (cause in ('admin_takeover', 'scheduled_run') or notice == 'same_user_handover'):
            effects += [self.effect(tr.actor.connection, robot, t='lease.result', request_id=None, result='CANCELED')]
        if op is not None and (h or tr):
            # A forced take names the ORG_ADMIN who took it as the other party.
            effects += [self.audit(robot, op, h.actor if h else tr.actor,
                                   actor if cause == 'admin_takeover' else None,
                                   duration=h.duration if h else None,
                                   reason=(notice or cause) if h and h.duration else None,  # 기간 조종권만
                                   code='LEASE_PERIOD_END' if notice == PERIOD_END else None)]
        return effects

    def link_kept(self, robot):
        """같은 조종권 재연결 (mai 12/01 01:36): 로봇 연결이 끊겨도 사람 (USER) 조종권은 둔다."""
        h = self.robot(robot).holder
        return bool(h and h.actor and h.holder_type == 'USER')

    def relink(self, robot, cause):
        """다시 붙은 에이전트에 둔 조종권을 그대로 다시 알린다: 0 · 서기 stop (잠금 원인 아님) 뒤 같은 lease.
        에이전트는 같은 lease 면 손 뗌 한 번 뒤 이어 가고, 다른 lease 면 잠근다."""
        r = self.robot(robot)
        h = r.holder
        return [self.effect('agent', robot, t='stop', by_user_id=None, stop_ref=r.stop_ref, cause=cause),
                self.effect('agent', robot, t='lease', lease_id=h.lease_id, holder_type=h.holder_type)]

    def begin(self, robot, actor, req=None, op='RELEASE', *, cause='lease_take', notice=None, granted=None):
        r = self.robot(robot)
        exhausted = r.stop_ref >= MAX_SAFE_INTEGER
        effects = self.revoke(robot, actor, op=op, cause=cause, notice=notice)
        if exhausted:
            # Safety STOP still goes out, but an exhausted reference may never
            # confirm another grant. Restart/reconciliation requires a new link.
            if req:
                effects += self.result(robot, req, 'CANCELED', 'STOP_REF_EXHAUSTED')
            elif actor:
                effects += [self.effect(actor.connection, robot, t='lease.result', request_id=None,
                                        result='CANCELED', error='STOP_REF_EXHAUSTED')]
            return effects
        r.transfer = Transfer(actor, self.clock() + 2, r.stop_ref, req, hold=cause in HOLD_CAUSES,
                              granted=req is not None if granted is None else granted)
        return effects

    def preempt(self, robot):
        """예약 칸이 사람 조종권을 거둔다 (시뮬 · 데모만, 팀장 12/03 04:20 「조종권은 테스트로 잡은 것이지 실제 업무가
        아니다」). 쥔 사람 · 넘겨받는 중인 사람 · 요청은 모두 끝나고, 평소 넘김 그대로 lease null → STOP (scheduled_run,
        HOLD: 잠그지 않음) → 0 확인 뒤 RUN. 쥐었던 화면은 cause scheduled_run 을 받는다. 실기 칸은 부르지 않는다."""
        self.robot(robot).recall = None
        return self.begin(robot, None, op='RELEASE', cause='scheduled_run', notice='scheduled_run')

    def held(self, other, actor, message='다른 연결이 조종 중입니다.'):
        detail = None if other is None else {'client_kind': other.client, 'same_user': other.user == actor.user}
        return LeaseError('LEASE_HELD', message, detail=detail)

    def handover(self, robot, actor):
        """Same person, other device (mai 11/29 20:09): only after the screen confirmed (handover). The
        usual safe handover (lease null, STOP, zero confirmation on that stop_ref); the agent only stands
        (lease_transfer is a HOLD cause). The old device's frame names same_user_handover. Grant and an
        admin's recall stay with the person."""
        r = self.robot(robot)
        slot = r.holder or r.transfer
        previous, granted = r.recall, slot.granted
        period = ((slot.duration, slot.until) if slot.duration else None) if isinstance(slot, Holder) else slot.period
        effects = self.begin(robot, actor, cause='lease_transfer', notice='same_user_handover', granted=granted)
        if r.transfer and period:
            r.transfer.period = period  # 기간 (A4) 은 사람을 따라간다: 끝 시각 그대로
        if previous and slot.actor == previous[0] and r.transfer:
            r.recall = (actor, *previous[1:])
        return effects

    def take(self, robot, actor, *, force=False, owner=None, handover=False):
        """force: the caller is ORG_ADMIN (팀장 결정 11/28). It takes a USER holder or an
        in-flight handover without asking (회수, 11/29). The handover stays the safe one: lease null, STOP,
        a fresh zero confirmation on the same stop_ref. Like every handover (HOLD_CAUSES) the agent
        only stands, so the admin drives at once; a robot a person already STOPped stays latched.
        Nothing here unlocks.

        owner (11/29 D11): True when the caller is the robot's assignee, False for anyone else. The
        assignee needs no approval: it takes a free robot, and takes back from another (non-admin)
        user it had granted, through the same handover. A non-assignee must request. An admin's lease
        (a recall) is not taken back by the assignee; the admin returns it. None keeps the old
        caller-checked behaviour (no takeover) for callers that gate O_OWN themselves."""
        r = self.robot(robot)
        other = r.holder.actor if r.holder else r.transfer.actor if r.transfer else None
        if other is not None and other != actor and other.user == actor.user:
            # 같은 사람의 다른 기기: 총괄도 강제로 빼앗지 않는다. 확인 (handover) 뒤에만 넘겨받는다.
            if not handover:
                raise self.held(other, actor, '같은 계정의 다른 기기가 조종 중입니다.')
            return self.handover(robot, actor)
        if owner is False and not force:
            raise LeaseError('LEASE_REQUEST_REQUIRED', '담당 로봇이 아닙니다. 조종권을 요청하세요.', 403)
        if r.holder and r.holder.holder_type == 'RUN' and not r.transfer:
            r.recall = None
            effects = self.begin(robot, actor, op=None, cause='run_takeover')
            return effects + [self.audit(robot, 'RUN_PAUSE_TAKEOVER', actor)]
        mine = (r.holder and r.holder.actor == actor) or (r.transfer and r.transfer.actor == actor)
        if force and (r.holder or r.transfer) and not mine:
            # Remember whom to return to: only a user who actually held. A handover still waiting for its
            # zero confirmation names someone who never drove (Codex P2), so return frees the lease then.
            # Recalling from another recalling admin keeps that admin's original.
            previous = r.recall
            held = r.holder.actor if r.holder else None
            if previous and other == previous[0]:
                original, granted, period = previous[1:]
            elif held is not None and held.user != actor.user:
                h = r.holder
                original, granted, period = held, h.granted, (h.duration, h.until) if h.duration else None
            else:
                original, granted, period = None, False, None
            effects = self.begin(robot, actor, cause='admin_takeover')
            r.recall = (actor, original, granted, period)
            return effects
        if (owner and not force and other is not None and other.user != actor.user
                and other.role != 'ORG_ADMIN' and not (r.recall and other == r.recall[0])):
            return self.begin(robot, actor, cause='lease_take', notice='owner_takeover')
        if r.holder or r.transfer:
            raise self.held(other, actor)
        r.recall = None
        return self.begin(robot, actor)

    def recall(self, robot, actor, *, scoped=False):
        """ORG_ADMIN 「조종권 회수」 (11/29): the force take. Zero and STOP first, the lease only after
        the agent confirms zero on that stop_ref; remembered for lease.return."""
        r = self.robot(robot)
        if scoped and not (r.holder or r.transfer):
            raise LeaseError('LEASE_FREE', '회수할 조종권이 없습니다.')
        if scoped and r.director_controls:
            raise LeaseError('LEASE_ADMIN_ONLY', '총괄이 쥔 조종권은 현장 책임자가 회수할 수 없습니다.', 403)
        effects = self.take(robot, actor, force=True)
        if scoped and r.recall is None:
            r.recall = (actor, None, False, None)
        return effects

    def return_(self, robot, actor, *, reachable=lambda actor, granted: True):
        """ORG_ADMIN 「돌려주기」: hand a recalled lease back to the user it was taken from, through the
        same handover (lease null, STOP, zero confirmation). If that user is gone, the lease is freed
        and the assignee takes it without asking."""
        r = self.robot(robot)
        self.owned(r, actor)
        rec = r.recall
        if not rec or rec[0] != actor:
            raise LeaseError('LEASE_NOT_RECALLED', '회수한 조종권이 아닙니다.')
        r.recall = None
        original, granted, period = rec[1:]
        if original is None or not reachable(original, granted):
            return self.release(robot, actor)  # nobody to hand back to: a release (a running mission goes on)
        effects = self.begin(robot, original, cause='lease_transfer', granted=granted)
        if r.transfer:
            r.transfer.period = period  # 기간 (A4) 은 사람을 따라간다: 끝 시각 그대로
        return effects

    def lease_actions(self, robot, user, *, owner, admin, supervisor=False, connection=None, session=None):
        """The one lease button a viewer may see (11/29 D11). The web never computes this policy.
        none: nothing to press (assignee, or the current holder or handover target).
        take: ORG_ADMIN, nobody holds and no handover is in flight (decision 81, 11/29: 총괄 =
        모든 로봇). The drive gates still apply on the take itself (a physical robot without
        server_drive_allowed refuses it), so this names the button, not the permission to move.
        request: someone else's robot. cancel: own request is pending.
        recall: ORG_ADMIN, someone else holds. return: ORG_ADMIN holds by a recall.
        take also (11/29 20:39): the same person holds on another device (connection for a screen, session
        for REST); the screen asks first (holder.client_kind) and sends lease.take handover. Every role."""
        r = self.robots.get(robot)
        h = r.holder if r else None
        tr = r.transfer if r else None
        for slot in (h, tr):
            if slot is not None and slot.actor is not None and slot.actor.user == user and (
                    (connection is not None and slot.actor.connection != connection)
                    or (session is not None and slot.actor.session != session)):
                return 'take'
        def others(slot):
            return slot is not None and (slot.actor is None or slot.actor.user != user)
        if admin or (supervisor and (r is None or not r.director_controls)):
            if others(h) or others(tr):
                return 'recall'
            if h and r.recall and r.recall[0].user == user and h.actor == r.recall[0]:
                return 'return'
            if admin:
                return 'take' if h is None and tr is None else 'none'
        if owner:
            return 'none'
        if r and r.request and r.request.actor.user == user:
            return 'cancel'
        if (h and h.actor and h.actor.user == user) or (tr and tr.actor and tr.actor.user == user):
            return 'none'
        return 'request'

    def request(self, robot, actor, timeout=REQUEST_TIMEOUT_S, *, approvers=None, route=None,
                assignee=None, robot_name=None, duration=None, hold_s=None, immediate=False):
        """A non-assignee asks for someone else's robot, free or held. approvers: the connections asked,
        chosen by the transport: the site's supervisors or directors. Only
        they may answer. None keeps the old holder-asks rule; then the route follows the holder's role
        (ADMIN for an ORG_ADMIN holder), never a fixed OWNER. assignee ({'id', 'display_name'} or None)
        and robot_name ride on the notice so it names requester, assignee and robot."""
        r = self.robot(robot)
        if self.clock() < r.cooldown.get(actor.user, float('-inf')) and not immediate:
            raise LeaseError('LEASE_REQUEST_COOLDOWN', '30초 뒤 다시 요청하세요.', 429)
        if r.transfer:
            raise LeaseError('LEASE_FREE', '조종권을 넘기고 있습니다.')
        holder = r.holder.actor if r.holder else None
        if r.holder and holder is None:
            raise LeaseError('LEASE_HELD', '예약 실행이 조종 중입니다.')
        if approvers is None:
            if holder is None:
                raise LeaseError('LEASE_FREE', '조종권 상태가 바뀌었습니다.')
            approvers = [holder.connection]
            route = route or ('ADMIN' if holder.role == 'ORG_ADMIN' else 'OWNER')
        if (holder and (holder == actor or holder.user == actor.user)) or r.request:
            raise LeaseError('LEASE_REQUEST_PENDING', '이미 조종 중이거나 요청이 있습니다.')
        approvers = tuple(dict.fromkeys(c for c in approvers if c != actor.connection))
        if immediate:
            # X1 (팀장 12/06 18:47 다시 못박음): 조종권 요청은 총괄 승인 없이 바로 넘어간다. 넘김은 늘 하던 안전 넘김
            # (begin · STOP 확인 · 0 확인) 그대로이고, 결재 칸에는 넘어간 기록 한 줄 (APPROVAL_DECIDED auto) 만 남는다.
            at = self.clock()
            req = Request(self.ids(), actor, holder, at + timeout, approvers=(), route=route or 'ADMIN', started=at,
                          assignee=assignee, robot_name=robot_name, duration=duration, hold_s=hold_s)
            req.auto = True
            data = {'request_id': req.id, 'assignee_id': assignee['id'] if assignee else None,
                    'route': 'AUTO', 'duration': duration}
            # 결재 기록 (넘어갔습니다) 은 안전 넘김이 실제로 끝난 grant() 에서만 남긴다 (Codex VERIFY-ROBOTTAB-1931).
            # REQUEST 의 route AUTO 는 대기 행을 열지 않는다 (realtime.record · VERIFY-ROBOTTAB2): STOP · 리모컨 · 0 확인
            # 시간 넘김으로 취소되면 결재 칸에 아무것도 남지 않음
            return [self.audit(robot, 'REQUEST', actor, holder, data=data),
                    *self.begin(robot, actor, req, cause='lease_transfer')]
        if not approvers:
            raise LeaseError('LEASE_NO_APPROVER', '허가할 현장 책임자나 총괄이 접속해 있지 않습니다.')
        route = route or 'OWNER'
        at = self.clock()
        req = Request(self.ids(), actor, holder, at + timeout, approvers=approvers, route=route, started=at,
                      assignee=assignee, robot_name=robot_name, duration=duration, hold_s=hold_s)
        r.request = req
        body = dict(t='lease.requested', request_id=req.id, route=route, duration=duration,
                    requester={'id': actor.user, 'display_name': actor.display_name, 'role': actor.role},
                    expires_in=timeout, assignee=assignee, robot_name=robot_name)
        return [*(self.effect(c, robot, **body) for c in approvers), self.notify(robot, actor),
                self.audit(robot, 'REQUEST', actor, holder,
                           data={'request_id': req.id, 'assignee_id': assignee['id'] if assignee else None,
                                 'route': route, 'duration': duration})]

    def respond(self, robot, actor, request_id, accept, *, eligible=None):
        """Only a connection the request was sent to answers.
        The transport also rechecks the answerer's role for the chosen route.
        An ineligible answer leaves the request pending."""
        r = self.robot(robot)
        req = r.request
        if not req or req.id != request_id or self.clock() >= req.deadline:
            raise LeaseError('LEASE_REQUEST_STALE', '요청이 끝났습니다.')
        if actor.connection not in req.approvers:
            raise LeaseError('LEASE_NOT_APPROVER', '이 요청을 허가할 수 없습니다.', 403)
        if eligible is not None and not eligible(req.route):
            raise LeaseError('LEASE_NOT_APPROVER', '권한이 바뀌어 이 요청을 허가할 수 없습니다.', 403)
        r.request = None
        if not (r.holder and r.holder.actor == actor):
            req.approver = actor
        # 결재 (11/29 18:04): the decision itself, at the moment it is made (accept is recorded even if the
        # handover's STOP confirmation later fails; the lease log keeps that outcome).
        decided = self.effect('audit', robot, op='APPROVAL_DECIDED', code='APPROVAL_DECIDED', user_id=actor.user,
                              session_id=actor.session, other_user_id=req.actor.user, approval={
                                  'approved': bool(accept), 'requester_id': req.actor.user, 'request_id': req.id,
                                  'assignee_id': req.assignee['id'] if req.assignee else None,
                                  'waited_s': max(0.0, self.clock() - req.started), 'duration': req.duration})
        if not accept:
            r.cooldown[req.actor.user] = self.clock() + 30
            return [*self.result(robot, req, 'DECLINED'), self.audit(robot, 'DECLINE', actor, req.actor), decided]
        return [*self.begin(robot, req.actor, req, cause='lease_transfer'), decided]

    def give_result(self, robot, offer, result):
        body = dict(t='lease.give.result', offer_id=offer.id, result=result)
        return [self.effect(c, robot, **body) for c in dict.fromkeys([offer.giver.connection, offer.target.connection])]

    def close_offer(self, robot, result):
        r = self.robot(robot)
        offer, r.offer = r.offer, None
        return [*self.give_result(robot, offer, result),
                self.audit(robot, 'GIVE_' + result, offer.giver, offer.target)] if offer else []

    def give(self, robot, actor, target, timeout=GIVE_TIMEOUT_S, *, robot_name=None):
        """넘겨주기: 쥔 사람 (actor, 사람 조종권) 이 target 연결에 7 초 창을 연다. 조종권은 아직 그대로다."""
        r = self.robot(robot)
        h = self.owned(r, actor)
        if h.holder_type != 'USER':
            raise LeaseError('LEASE_MISMATCH', '현재 연결의 조종권이 아닙니다.', 403)
        if target.user == actor.user:
            raise LeaseError('LEASE_GIVE_SELF', '같은 계정에는 넘겨줄 수 없습니다. 그 기기에서 조종 시작을 누르세요.')
        if r.transfer or r.request or r.offer:
            raise LeaseError('LEASE_GIVE_BUSY', '이미 넘기거나 요청이 있습니다. 끝난 뒤 다시 넘겨주세요.')
        at = self.clock()
        offer = Offer(self.ids(), actor, target, h.lease_id, at + timeout, robot_name)
        r.offer = offer
        giver = {'id': actor.user, 'display_name': actor.display_name, 'role': actor.role}
        to = {'id': target.user, 'display_name': target.display_name, 'role': target.role,
              'client_kind': target.client or ''}
        return [self.effect(target.connection, robot, t='lease.offered', offer_id=offer.id, giver=giver,
                            robot_name=robot_name, expires_in=timeout),
                self.effect(actor.connection, robot, t='lease.give.result', offer_id=offer.id, result='PENDING',
                            to=to, expires_in=timeout),
                self.audit(robot, 'GIVE_OFFER', actor, target, data={'offer_id': offer.id})]

    def give_respond(self, robot, actor, offer_id, accept):
        """받는 사람의 답. 받기면 평소 넘김 (lease null → STOP 손 뗌 → 0 확인 뒤 받는 사람). 잠긴 로봇은 그대로 잠김"""
        r = self.robot(robot)
        offer = r.offer
        if not offer or offer.id != offer_id or self.clock() >= offer.deadline:
            raise LeaseError('LEASE_GIVE_STALE', '넘겨주기가 끝났습니다.')
        if actor != offer.target:
            raise LeaseError('LEASE_NOT_TARGET', '이 넘겨주기를 받을 수 없습니다.', 403)
        h = r.holder
        if not accept or not h or h.actor != offer.giver or h.lease_id != offer.lease_id or r.transfer:
            return self.close_offer(robot, 'DECLINED' if not accept else 'CANCELED')
        r.offer = None
        effects = self.begin(robot, actor, cause='lease_transfer', granted=True)
        return [*effects, *self.give_result(robot, offer, 'ACCEPTED'),
                self.audit(robot, 'GIVE_ACCEPTED', offer.giver, actor)]

    def release(self, robot, actor, *, cause="lease_release"):
        h = self.owned(self.robot(robot), actor)
        if h.holder_type == 'USER' and self.run_continues(robot):
            # 돌려주기 (8830 11/29 19:37:50, 모두 재개 뒤): a running mission keeps going on the same lease (A3
            # to_run). Only a person driving by hand (no run, a paused run) stands the robot as before.
            # 시안 1130 표 「이어 간 뒤 조종권을 임무에 돌려주기」: 사건 RUN_HANDBACK (누가 · 언제) 까닭 manual.
            return self.to_run(robot, 'manual')
        return self.revoke(robot, actor, cause=cause)

    def hidden(self, robot, actor):
        r = self.robot(robot)
        if r.transfer and r.transfer.actor == actor:
            return self.revoke(robot, actor, cause="screen_hidden")
        h = self.owned(r, actor)
        if h.holder_type == 'USER' and self.run_continues(robot):
            return self.to_run(robot, 'hidden')
        return self.release(robot, actor, cause="screen_hidden")

    def to_run(self, robot, reason):
        """A3 (팀장 11/29 19:10): 임무는 사람이 보든 안 보든 돈다. 사람이 떠나도 (탭 숨김 · 화면 닫힘 · 심장 박동
        끊김) 이 로봇의 임무가 돌고 있으면 같은 lease 를 임무 몫 (RUN, 사람 없음) 으로 둔다. 에이전트에는 보내지 않는다:
        lease 가 그대로라 임무가 끊기지 않는다. 그 뒤는 RUN holder 규칙 그대로: STOP 은 바로 · take · 회수는
        lease null → STOP → 0 확인 넘김 · 임무 끝은 run_finished 반납 · 사람 심장 박동 만료 없음.
        reason (contracts RunHandbackReason): 사건 RUN_HANDBACK 의 data.reason 과 lease_log end_reason (mai 18:16)."""
        r = self.robot(robot)
        h = r.holder
        r.holder = Holder(None, h.lease_id, h.since, self.clock(), 'RUN')
        offer = self.close_offer(robot, 'CANCELED')
        if r.recall and h.actor == r.recall[0]:
            r.recall = None
        return [self.announce(robot), Effect(h.actor.connection, robot, self.announce(robot).body),
                *self.cancel_request(robot), *offer, self.audit(robot, 'RELEASE', h.actor, code='RUN_HANDBACK',
                                                                 reason=reason, data={'reason': reason})]

    def heartbeat(self, robot, actor, lease_id, seq, neutral=False):
        h = self.owned(self.robot(robot), actor, lease_id)
        if type(seq) is not int or not 0 <= seq <= MAX_SAFE_INTEGER or seq <= h.seq:
            raise LeaseError('CMD_SEQ', '명령 순서가 올바르지 않습니다.', 400)
        at = self.clock()
        # 20 Hz intent at 25/s on average tolerates network jitter: a bunch of up to CMD_BURST frames
        # (K-06 r3 11/29: a burst of three dropped bunched 20 Hz input and tripped the deadman). A zero
        # input is always safe to forward, even when the movement budget is gone.
        h.tokens = min(CMD_BURST, h.tokens + max(0, at - h.last_cmd) * CMD_RATE)
        h.last_cmd = at
        if h.tokens < 1 and not neutral:
            raise LeaseError('CMD_RATE_LIMIT', '조종 입력이 너무 빠릅니다.', 429)
        h.tokens = max(0, h.tokens - 1)
        h.seq, h.last_cmd, h.heartbeat = seq, at, at

    def cmd(self, robot, actor, lease_id, seq, axes):
        self.heartbeat(robot, actor, lease_id, seq, axes == [0, 0, 0])
        if any(axes):
            self.robot(robot).holder.last_drive = self.clock()
        return [self.agent_cmd(robot, axes, seq)]

    def agent_cmd(self, robot, axes, seq=-1):
        """화면 seq 를 그대로 넘기되, 그보다 앞선 번호를 이미 보냈으면(rebind 뒤 · 닫힘 0) 그 다음 번호로"""
        h = self.robot(robot).holder
        h.agent_seq = max(h.agent_seq + 1, seq)
        return self.effect('agent', robot, t='cmd', lease_id=h.lease_id, seq=h.agent_seq, axes=axes)

    def driving(self, robot, user=None):
        r = self.robots.get(robot)
        h = r.holder if r else None
        return bool(h and h.actor and (user is None or h.actor.user == user)
                    and self.clock() - h.last_drive < DRIVING_WINDOW_S)

    def unlock(self, robot, actor, lease_id, stop_gen):
        r = self.robot(robot)
        self.owned(r, actor, lease_id)
        if type(stop_gen) is not int or not 0 <= stop_gen <= MAX_SAFE_INTEGER or stop_gen != r.stop_gen:
            raise LeaseError('STOP_GEN_MISMATCH', '정지 상태가 바뀌었습니다.')
        if r.user_stop and stop_gen > r.user_stop_gen:
            # 사람 STOP 위의 unlock 은 사람의 「조종 시작」 뿐이다 (음성은 사람 STOP 이면 unlock 하지 않음 · agent_voice.human_stop)
            r.user_stop_release_gen = stop_gen   # 이 세대의 unlock 이 받아들여진 뒤에만 그 세대 풀림 보고가 생긴다
        return [self.effect('agent', robot, t='unlock', lease_id=lease_id, stop_gen=stop_gen)]

    def stop(self, robot, actor, *, cause="user_stop"):
        # Cancel an in-flight handoff so an old stop acknowledgement cannot grant it.
        r = self.robot(robot)
        tr, r.transfer = r.transfer, None
        r.stop_ref = min(MAX_SAFE_INTEGER, r.stop_ref + 1)
        if cause == 'user_stop':
            r.user_stop, r.user_stop_release_gen, r.user_stop_gen = True, None, r.stop_gen
        effects = [self.effect('agent', robot, t='stop', by_user_id=actor.user, stop_ref=r.stop_ref, cause=cause)]
        if tr and tr.request:
            effects += self.result(robot, tr.request, 'CANCELED')
        elif tr and tr.actor:
            effects += [self.effect(tr.actor.connection, robot, t='lease.result', request_id=None, result='CANCELED')]
        return effects + [self.audit(robot, 'STOP', actor)]

    def state(self, robot, latched, applied, stop_gen, stop_ref=0):
        r = self.robot(robot)
        if (type(stop_gen) is not int or not 0 <= stop_gen <= MAX_SAFE_INTEGER
                or type(stop_ref) is not int or not 0 <= stop_ref <= MAX_SAFE_INTEGER):
            return []
        r.stop_gen, r.latched = max(r.stop_gen, stop_gen), latched
        if latched is False and r.user_stop_release_gen is not None and stop_gen >= r.user_stop_release_gen:
            r.user_stop, r.user_stop_release_gen = False, None
        tr = r.transfer
        # 잠기지 않은 로봇으로의 평소 넘김 (화면 · 음성 · 음성의 돌려주기, 팀장 12/04 02:37 · 03:09 「조종 시작해도 바로
        # 연결 해제」): go2 에이전트는 정지 확인을 잠금 세대에서만 세워 넘김 STOP 의 stop_ref 를 돌려주지 않는다. 잠기지
        # 않음 · 출력 0 · stop_ref 0 (확인 없음) 보고면 넘긴다. 옛 stop_ref (STOP 전 보고 · 확인하는 시뮬 에이전트) 는 지금처럼
        # 같은 stop_ref 를 기다린다. 잠긴 로봇 · 사람 STOP (잠금) 도 지금처럼 stop_ref 확인.
        unlatched = tr is not None and tr.hold and latched is False and stop_ref == 0
        if (not tr or self.clock() >= tr.deadline or not (latched or tr.hold) or applied != [0, 0, 0]
                or (stop_ref != tr.stop_ref and not unlatched)):
            return []
        r.transfer = None
        return self.grant(robot, tr)

    def grant(self, robot, tr):
        r = self.robot(robot)
        at = self.clock()
        req = tr.request
        r.holder = Holder(tr.actor, self.ids(), at, at, 'USER' if tr.actor else 'RUN', granted=tr.granted,
                          duration=req.duration if req else tr.period[0] if tr.period else None,
                          # TODAY's hold_s was measured to 23:59 KST when asked: count it from the request,
                          # so the approval wait never runs it past the day's end. H1 counts from the grant.
                          until=((req.started if req.duration == 'TODAY' else at) + req.hold_s
                                 if req and req.hold_s is not None
                                 else tr.period[1] if tr.period and not req else None))
        effects = [self.effect('agent', robot, t='lease', lease_id=r.holder.lease_id, holder_type=r.holder.holder_type),
                   self.announce(robot), self.audit(robot, 'TAKE', tr.actor)]
        if tr.request and tr.request.auto:
            req = tr.request
            effects.append(self.effect('audit', robot, op='APPROVAL_DECIDED', code='APPROVAL_DECIDED', user_id=req.actor.user,
                                       session_id=req.actor.session, other_user_id=req.actor.user, approval={
                                           'approved': True, 'auto': True, 'requester_id': req.actor.user, 'request_id': req.id,
                                           'assignee_id': req.assignee['id'] if req.assignee else None,
                                           'waited_s': max(0.0, at - req.started), 'duration': req.duration,
                                           'holder_id': req.holder.user if req.holder else None}))
        if tr.request:
            effects += [*self.result(robot, tr.request, 'ACCEPTED'),
                        self.audit(robot, 'ACCEPT', tr.request.approver or tr.request.holder, tr.actor,
                                   duration=tr.request.duration)]
        return effects

    def tick(self):
        effects, at = [], self.clock()
        for robot, r in self.robots.items():
            if r.transfer and at >= r.transfer.deadline and r.transfer.actor and r.latched:
                # 팀장 12/03 22:43 「사용자가 조종권을 가져가면 무조건 가져가게」: 잠긴 로봇이 아직 움직여 정지 확인
                # (stop_ref) 이 2 초 안에 안 와도 조종권은 사람에게 준다. 잠금은 그대로라 앱 출력은 0 이고, 풀기는 에이전트가
                # 정지를 확인한 뒤에만 받는다 (그 전 unlock 은 STOP_UNCONFIRMED). 잠기지 않은 넘김 · RUN 은 옛 취소 그대로.
                tr, r.transfer = r.transfer, None
                effects += self.grant(robot, tr)
            elif r.transfer and at >= r.transfer.deadline:
                tr, r.transfer = r.transfer, None
                if r.recall and tr.actor == r.recall[0]:
                    r.recall = None
                effects += [self.announce(robot), self.audit(robot, 'STOP_CONFIRM_FAILED', tr.actor, severity='ERROR')]
                if tr.request:
                    effects += self.result(robot, tr.request, 'CANCELED', 'STOP_CONFIRM_FAILED')
                elif tr.actor:
                    effects += [self.effect(tr.actor.connection, robot, t='lease.result', request_id=None,
                                            result='CANCELED', error='STOP_CONFIRM_FAILED')]
            if r.offer and at >= r.offer.deadline:
                effects += self.close_offer(robot, 'TIMEOUT')
            if r.request and at >= r.request.deadline:
                req, r.request = r.request, None
                r.cooldown[req.actor.user] = at + 30
                effects += [*self.result(robot, req, 'TIMEOUT'), self.audit(robot, 'TIMEOUT', req.actor, req.holder)]
            if r.holder and r.holder.actor and r.holder.until is not None and at >= r.holder.until:
                # 기간 끝 (A4): 넘김처럼 0 으로 세우고 (잠그지 않음) 쥔 화면에 까닭. 조종권은 풀려 담당자에게
                # (돌고 있는 임무는 heartbeat 만료와 같이 RUN 으로 이어 간다).
                effects += (self.to_run(robot, 'period_end') if r.holder.holder_type == 'USER' and self.run_continues(robot)
                            else self.revoke(robot, op='EXPIRE', cause='lease_release', notice=PERIOD_END))
            elif r.holder and r.holder.actor and at - r.holder.heartbeat >= 15:
                effects += (self.to_run(robot, 'heartbeat') if r.holder.holder_type == 'USER' and self.run_continues(robot)
                            else self.revoke(robot, op='EXPIRE'))
        return effects
