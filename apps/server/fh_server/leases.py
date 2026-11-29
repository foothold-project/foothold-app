"""Connection-bound lease state machine. No database, network, or wall clock I/O.

Callers apply returned effects in order. All deadlines use the injected monotonic
clock; UTC timestamps are presentation concerns in the transport adapter.
"""
from dataclasses import dataclass, field
from typing import Callable
from uuid import uuid4

MAX_SAFE_INTEGER = 2**53 - 1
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
# 조종권 새 규칙 (팀장 11/29 05:24, REQ-lead-1129-0524 D11): 남의 로봇 요청은 담당자에게, 담당자가 접속해 있지
# 않으면 총괄에게. 30 초 안 답이 없으면 거절 (TIMEOUT). 화면 단추는 lease_actions 로만 정한다.
REQUEST_TIMEOUT_S = 30
LEASE_ACTIONS = ('none', 'request', 'cancel', 'recall', 'return')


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
    last_cmd: float = float('-inf')
    tokens: float = 3.0
    last_drive: float = float('-inf')  # last accepted non-zero cmd (DRIVING_WINDOW_S)
    granted: bool = False  # reached through an approved request (or its return): lends rights (11/29 D11)


@dataclass
class Request:
    id: str
    actor: Actor
    holder: Actor | None  # whoever held when asked; None when the robot was free
    deadline: float
    approver: Actor | None = None  # who answered (the assignee, or ORG_ADMIN when routed there)
    approvers: tuple[str, ...] = ()  # connections that may answer; the only ones asked
    route: str = 'OWNER'  # OWNER: the robot's assignee · ADMIN: assignee not connected (or none)


@dataclass
class Transfer:
    actor: Actor | None
    deadline: float
    stop_ref: int
    request: Request | None = None
    hold: bool = False  # our own STOP was a handover: the agent confirms with zero output, not a latch
    granted: bool = False  # see Holder.granted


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
    cooldown: dict[str, float] = field(default_factory=dict)
    stop_gen: int = 0
    stop_ref: int = 0  # causal server STOP reference; never wrap or reuse for grants
    latched: bool = True
    # ORG_ADMIN recall (11/29): (admin who recalled, USER actor it was taken from or None, whether that
    # actor's lease was granted). lease.return hands the lease back through the same safe handover.
    recall: tuple[Actor, Actor | None, bool] | None = None


class Arbiter:
    def __init__(self, clock: Callable[[], float], ids=lambda: str(uuid4())):
        self.clock, self.ids = clock, ids
        self.robots: dict[str, RobotLease] = {}

    def robot(self, robot):
        return self.robots.setdefault(robot, RobotLease())

    def effect(self, target, robot, *, cause=None, **body):
        return Effect(target, robot, body, cause)

    def audit(self, robot, op, actor=None, other=None, severity=None):
        extra = {'severity': severity} if severity else {}
        return self.effect('audit', robot, op=op, user_id=actor.user if actor else None,
                           session_id=actor.session if actor else None,
                           other_user_id=other.user if other else None, **extra)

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
        return self.result(robot, req, 'CANCELED') if req else []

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
        r.holder = r.transfer = None
        if r.recall and ((h and h.actor == r.recall[0]) or (tr and tr.actor == r.recall[0])):
            r.recall = None  # the recalling admin let go (release, expiry, a new handover)
        r.stop_ref = min(MAX_SAFE_INTEGER, r.stop_ref + 1)
        # Safety ordering is contractual: lease null reaches the agent before stop.
        effects = [self.effect('agent', robot, t='lease', lease_id=None, holder_type=None, cause=cause),
                   self.effect('agent', robot, t='stop', by_user_id=actor.user if actor else None, stop_ref=r.stop_ref, cause=cause),
                   self.announce(robot), *self.cancel_request(robot)]
        if h and h.actor:
            body = self.announce(robot).body
            if notice:
                body = {**body, 'cause': notice}  # screen body field; Effect.cause is agent-only metadata
            effects += [Effect(h.actor.connection, robot, body)]
        if tr and tr.request:
            effects += self.result(robot, tr.request, 'CANCELED')
        elif tr and tr.actor and (cause == 'admin_takeover' or notice == 'same_user_handover'):
            effects += [self.effect(tr.actor.connection, robot, t='lease.result', request_id=None, result='CANCELED')]
        if op is not None and (h or tr):
            # A forced take names the ORG_ADMIN who took it as the other party.
            effects += [self.audit(robot, op, h.actor if h else tr.actor,
                                   actor if cause == 'admin_takeover' else None)]
        return effects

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
        effects = self.begin(robot, actor, cause='lease_transfer', notice='same_user_handover', granted=granted)
        if previous and slot.actor == previous[0] and r.transfer:
            r.recall = (actor, previous[1], previous[2])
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
                original, granted = previous[1], previous[2]
            elif held is not None and held.user != actor.user:
                original, granted = held, r.holder.granted
            else:
                original, granted = None, False
            effects = self.begin(robot, actor, cause='admin_takeover')
            r.recall = (actor, original, granted)
            return effects
        if (owner and not force and other is not None and other.user != actor.user
                and other.role != 'ORG_ADMIN' and not (r.recall and other == r.recall[0])):
            return self.begin(robot, actor, cause='lease_take', notice='owner_takeover')
        if r.holder or r.transfer:
            raise self.held(other, actor)
        r.recall = None
        return self.begin(robot, actor)

    def recall(self, robot, actor):
        """ORG_ADMIN 「조종권 회수」 (11/29): the force take. Zero and STOP first, the lease only after
        the agent confirms zero on that stop_ref; remembered for lease.return."""
        return self.take(robot, actor, force=True)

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
        original, granted = rec[1], rec[2]
        if original is None or not reachable(original, granted):
            return self.revoke(robot, actor, cause='lease_release')
        return self.begin(robot, original, cause='lease_transfer', granted=granted)

    def lease_actions(self, robot, user, *, owner, admin, connection=None, session=None):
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
        if admin:
            if others(h) or others(tr):
                return 'recall'
            if h and r.recall and r.recall[0].user == user and h.actor == r.recall[0]:
                return 'return'
            return 'take' if h is None and tr is None else 'none'
        if owner:
            return 'none'
        if r and r.request and r.request.actor.user == user:
            return 'cancel'
        if (h and h.actor and h.actor.user == user) or (tr and tr.actor and tr.actor.user == user):
            return 'none'
        return 'request'

    def request(self, robot, actor, timeout=REQUEST_TIMEOUT_S, *, approvers=None, route=None):
        """A non-assignee asks for someone else's robot (11/29 D11), free or held. approvers: the
        connections asked, chosen by the transport: the assignee's screens, or ORG_ADMIN screens when the
        assignee is not connected (route ADMIN). Only they may answer. None keeps the old holder-asks rule;
        then the route follows the holder's role (ADMIN for an ORG_ADMIN holder), never a fixed OWNER."""
        r = self.robot(robot)
        if self.clock() < r.cooldown.get(actor.user, float('-inf')):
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
        if not approvers:
            raise LeaseError('LEASE_NO_APPROVER', '허가할 담당자 · 총괄이 접속해 있지 않습니다.')
        route = route or 'OWNER'
        req = Request(self.ids(), actor, holder, self.clock() + timeout, approvers=approvers, route=route)
        r.request = req
        body = dict(t='lease.requested', request_id=req.id, route=route,
                    requester={'display_name': actor.display_name, 'role': actor.role}, expires_in=timeout)
        return [*(self.effect(c, robot, **body) for c in approvers), self.notify(robot, actor),
                self.audit(robot, 'REQUEST', actor, holder)]

    def respond(self, robot, actor, request_id, accept, *, eligible=None):
        """Only a connection the request was sent to answers (11/29 D11: the assignee, or ORG_ADMIN
        when the assignee was not connected). An admin recalls instead of answering the assignee's.
        eligible(route) (A4 P1, 11/29): the transport rechecks the answerer's role now (ADMIN: still
        ORG_ADMIN · OWNER: still the assignee). False keeps the request and refuses the answer."""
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
        if not accept:
            r.cooldown[req.actor.user] = self.clock() + 30
            return [*self.result(robot, req, 'DECLINED'), self.audit(robot, 'DECLINE', actor, req.actor)]
        return self.begin(robot, req.actor, req, cause='lease_transfer')

    def release(self, robot, actor, *, cause="lease_release"):
        self.owned(self.robot(robot), actor)
        return self.revoke(robot, actor, cause=cause)

    def hidden(self, robot, actor):
        r = self.robot(robot)
        if r.transfer and r.transfer.actor == actor:
            return self.revoke(robot, actor, cause="screen_hidden")
        return self.release(robot, actor, cause="screen_hidden")

    def heartbeat(self, robot, actor, lease_id, seq, neutral=False):
        h = self.owned(self.robot(robot), actor, lease_id)
        if type(seq) is not int or not 0 <= seq <= MAX_SAFE_INTEGER or seq <= h.seq:
            raise LeaseError('CMD_SEQ', '명령 순서가 올바르지 않습니다.', 400)
        at = self.clock()
        # 20 Hz intent tolerates scheduler jitter and a burst of three. A zero
        # input is always safe to forward, even when the movement budget is gone.
        h.tokens = min(3.0, h.tokens + max(0, at - h.last_cmd) * 25)
        h.last_cmd = at
        if h.tokens < 1 and not neutral:
            raise LeaseError('CMD_RATE_LIMIT', '조종 입력이 너무 빠릅니다.', 429)
        h.tokens = max(0, h.tokens - 1)
        h.seq, h.last_cmd, h.heartbeat = seq, at, at

    def cmd(self, robot, actor, lease_id, seq, axes):
        self.heartbeat(robot, actor, lease_id, seq, axes == [0, 0, 0])
        if any(axes):
            self.robot(robot).holder.last_drive = self.clock()
        return [self.effect('agent', robot, t='cmd', lease_id=lease_id, seq=seq, axes=axes)]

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
        return [self.effect('agent', robot, t='unlock', lease_id=lease_id, stop_gen=stop_gen)]

    def stop(self, robot, actor, *, cause="user_stop"):
        # Cancel an in-flight handoff so an old stop acknowledgement cannot grant it.
        r = self.robot(robot)
        tr, r.transfer = r.transfer, None
        r.stop_ref = min(MAX_SAFE_INTEGER, r.stop_ref + 1)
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
        tr = r.transfer
        if (not tr or self.clock() >= tr.deadline or not (latched or tr.hold) or applied != [0, 0, 0]
                or stop_ref != tr.stop_ref):
            return []
        at = self.clock()
        r.transfer = None
        r.holder = Holder(tr.actor, self.ids(), at, at, 'USER' if tr.actor else 'RUN', granted=tr.granted)
        effects = [self.effect('agent', robot, t='lease', lease_id=r.holder.lease_id, holder_type=r.holder.holder_type),
                   self.announce(robot), self.audit(robot, 'TAKE', tr.actor)]
        if tr.request:
            effects += [*self.result(robot, tr.request, 'ACCEPTED'),
                        self.audit(robot, 'ACCEPT', tr.request.approver or tr.request.holder, tr.actor)]
        return effects

    def tick(self):
        effects, at = [], self.clock()
        for robot, r in self.robots.items():
            if r.transfer and at >= r.transfer.deadline:
                tr, r.transfer = r.transfer, None
                if r.recall and tr.actor == r.recall[0]:
                    r.recall = None
                effects += [self.announce(robot), self.audit(robot, 'STOP_CONFIRM_FAILED', tr.actor, severity='ERROR')]
                if tr.request:
                    effects += self.result(robot, tr.request, 'CANCELED', 'STOP_CONFIRM_FAILED')
                elif tr.actor:
                    effects += [self.effect(tr.actor.connection, robot, t='lease.result', request_id=None,
                                            result='CANCELED', error='STOP_CONFIRM_FAILED')]
            if r.request and at >= r.request.deadline:
                req, r.request = r.request, None
                r.cooldown[req.actor.user] = at + 30
                effects += [*self.result(robot, req, 'TIMEOUT'), self.audit(robot, 'TIMEOUT', req.actor, req.holder)]
            if r.holder and r.holder.actor and at - r.holder.heartbeat >= 15:
                effects += self.revoke(robot, op='EXPIRE')
        return effects
