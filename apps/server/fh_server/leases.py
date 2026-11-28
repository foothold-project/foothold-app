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


class LeaseError(Exception):
    def __init__(self, code, message, status=409):
        self.code, self.message, self.status = code, message, status
        super().__init__(message)


@dataclass(frozen=True)
class Actor:
    user: str
    session: str
    connection: str
    display_name: str = field(default='', compare=False)
    role: str = field(default='OPERATOR', compare=False)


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


@dataclass
class Request:
    id: str
    actor: Actor
    holder: Actor
    deadline: float
    approver: Actor | None = None  # ORG_ADMIN who answered instead of the holder (11/28)


@dataclass
class Transfer:
    actor: Actor | None
    deadline: float
    stop_ref: int
    request: Request | None = None
    hold: bool = False  # our own STOP was a handover: the agent confirms with zero output, not a latch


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
                'id': h.actor.user, 'display_name': h.actor.display_name}},
            lease_id=h.lease_id if h else None, connection=h.actor.connection if h and h.actor else None,
            since=h.since if h else None)

    def result(self, robot, req, result, error=None):
        body = dict(t='lease.result', request_id=req.id, result=result)
        if error:
            body['error'] = error
        return [self.effect(c, robot, **body) for c in {req.actor.connection, req.holder.connection}]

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

    def revoke(self, robot, actor=None, op='RELEASE', *, cause=None):
        cause = cause or ('lease_expired' if op == 'EXPIRE' else 'lease_release')
        r = self.robot(robot)
        h, tr = r.holder, r.transfer
        r.holder = r.transfer = None
        r.stop_ref = min(MAX_SAFE_INTEGER, r.stop_ref + 1)
        # Safety ordering is contractual: lease null reaches the agent before stop.
        effects = [self.effect('agent', robot, t='lease', lease_id=None, holder_type=None, cause=cause),
                   self.effect('agent', robot, t='stop', by_user_id=actor.user if actor else None, stop_ref=r.stop_ref, cause=cause),
                   self.announce(robot), *self.cancel_request(robot)]
        if h and h.actor:
            body = self.announce(robot).body
            if cause == 'admin_takeover':
                body = {**body, 'cause': cause}  # screen body field; Effect.cause is agent-only metadata
            effects += [Effect(h.actor.connection, robot, body)]
        if tr and tr.request:
            effects += self.result(robot, tr.request, 'CANCELED')
        elif tr and tr.actor and cause == 'admin_takeover':
            effects += [self.effect(tr.actor.connection, robot, t='lease.result', request_id=None, result='CANCELED')]
        if op is not None and (h or tr):
            # A forced take names the ORG_ADMIN who took it as the other party.
            effects += [self.audit(robot, op, h.actor if h else tr.actor,
                                   actor if cause == 'admin_takeover' else None)]
        return effects

    def begin(self, robot, actor, req=None, op='RELEASE', *, cause='lease_take'):
        r = self.robot(robot)
        exhausted = r.stop_ref >= MAX_SAFE_INTEGER
        effects = self.revoke(robot, actor, op=op, cause=cause)
        if exhausted:
            # Safety STOP still goes out, but an exhausted reference may never
            # confirm another grant. Restart/reconciliation requires a new link.
            if req:
                effects += self.result(robot, req, 'CANCELED', 'STOP_REF_EXHAUSTED')
            elif actor:
                effects += [self.effect(actor.connection, robot, t='lease.result', request_id=None,
                                        result='CANCELED', error='STOP_REF_EXHAUSTED')]
            return effects
        r.transfer = Transfer(actor, self.clock() + 2, r.stop_ref, req, hold=cause in HOLD_CAUSES)
        return effects

    def take(self, robot, actor, *, force=False):
        """force: the caller is ORG_ADMIN (팀장 결정 11/28). It takes a USER holder or an
        in-flight handover without asking. The handover stays the safe one: lease null, STOP,
        a fresh zero confirmation on the same stop_ref. Like every handover (HOLD_CAUSES) the agent
        only stands, so the admin drives at once; a robot a person already STOPped stays latched.
        Nothing here unlocks."""
        r = self.robot(robot)
        if r.holder and r.holder.holder_type == 'RUN' and not r.transfer:
            effects = self.begin(robot, actor, op=None, cause='run_takeover')
            return effects + [self.audit(robot, 'RUN_PAUSE_TAKEOVER', actor)]
        mine = (r.holder and r.holder.actor == actor) or (r.transfer and r.transfer.actor == actor)
        if force and (r.holder or r.transfer) and not mine:
            return self.begin(robot, actor, cause='admin_takeover')
        if r.holder or r.transfer:
            raise LeaseError('LEASE_HELD', '다른 연결이 조종 중입니다.')
        return self.begin(robot, actor)

    def request(self, robot, actor, timeout=10):
        r = self.robot(robot)
        if self.clock() < r.cooldown.get(actor.user, float('-inf')):
            raise LeaseError('LEASE_REQUEST_COOLDOWN', '30초 뒤 다시 요청하세요.', 429)
        if r.transfer:
            raise LeaseError('LEASE_FREE', '조종권을 넘기고 있습니다.')
        if not r.holder or not r.holder.actor:
            raise LeaseError('LEASE_FREE', '조종권 상태가 바뀌었습니다.')
        if r.holder.actor == actor or r.holder.actor.user == actor.user or r.request:
            raise LeaseError('LEASE_REQUEST_PENDING', '이미 조종 중이거나 요청이 있습니다.')
        req = Request(self.ids(), actor, r.holder.actor, self.clock() + timeout)
        r.request = req
        body = dict(t='lease.requested', request_id=req.id,
                    requester={'display_name': actor.display_name, 'role': actor.role}, expires_in=timeout)
        # 'admins': every ORG_ADMIN screen on this robot may approve too; the transport skips these two.
        return [self.effect(req.holder.connection, robot, **body),
                self.effect('admins', robot, **body, skip=[req.holder.connection, actor.connection]),
                self.audit(robot, 'REQUEST', actor, req.holder)]

    def respond(self, robot, actor, request_id, accept, *, approver=False):
        """The holder answers; an ORG_ADMIN (approver=True) may answer instead (팀장 결정 11/28)."""
        r = self.robot(robot)
        if not approver:
            self.owned(r, actor)
        req = r.request
        if not req or req.id != request_id or self.clock() >= req.deadline:
            raise LeaseError('LEASE_REQUEST_STALE', '요청이 끝났습니다.')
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
        r.holder = Holder(tr.actor, self.ids(), at, at, 'USER' if tr.actor else 'RUN')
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
