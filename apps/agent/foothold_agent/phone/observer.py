"""Cloud facade with NO second Session, Core or robot output port.

Reuse bounded history and Client transport; only server STOP and pass revocation reach the Hub.
"""
import asyncio
from copy import deepcopy

from foothold_agent.link.session import Session, Effects, MAX_BUFFER, SAFETY_EVENTS
from foothold_agent.link.history import History
from foothold_agent.link.metrics import GAIT_MESSAGE, GOAL_NAV, advertised, attach, gait_message, goal_nav
from foothold_agent.safety.lock_log import (HOLD_CAUSES, SCREEN_END_CAUSES, SERVER_LINK_CAUSES, STALE_CAUSES, TAKEN_CAUSES,
                                            server_cause)
from .tickets import json_object, uuid
from .protocol import sequence
from foothold_agent.voice.actor import qr_wait


class DiscardSink:
    def apply(self, command):
        pass  # facade emits no motion, including on cloud reconnect


class Observer:
    retain = Session.retain
    pop_history = Session.pop_history
    restore = Session.restore
    _event = Session._event
    transport_retry = Session.transport_retry

    def __init__(self, phone):
        self.phone, self.now = phone, phone.now
        self._messages = History(MAX_BUFFER - 1, lambda m: m.get('code') in SAFETY_EVENTS
                                 or m.get('code', '').startswith('PHONE_LEASE_')
                                 or m.get('t') == 'run.update')
        self.history_ready = asyncio.Event()
        self.before_history = None
        self.emit_history = False
        self._retry_event = None
        self._buffer_dropped = 0
        self.connected = self.protocol_rejected = self.reconnect_required = self.link_lost = False
        self.last_report = float('-inf')
        self.last_ping = self.now()
        self.server_metrics = False  # 서버 ping 이 알린 연결에서만 AgentState.metrics
        self.server_gait_message = False  # 같은 방식으로 gait_result.message
        self.server_goal_nav = False  # 같은 방식으로 goal.state nav · nav_why
        self._replay = []
        self.server_stop_ref = 0
        self._rgb_unavailable_since = None
        self.run_result = None
        self.run_gate = None  # () -> refusal code or None for start/resume (MuJoCo battery, S16)
        self.relay = None  # ServerRelay key, registered in the Hub only when the server path is used
        self.relay_seq = 0
        self.server_seq = -1  # last accepted server cmd seq for seq_lease
        self.seq_lease = None  # last lease UUID seen: a reconnect clears authority, not the seq (rule 10)
        self._cmd_ack = None  # latest relayed cmd outcome, sent with the next state (05 §10 cmd.ack)
        self.server_lease = self.relay_lease = self.server_run = None
        self.goal = None  # 찍은 목표점 (mujoco_bridge.goal.SimGoal): 시뮬 Hub 에서만 꽂는다
        from uuid import uuid5, NAMESPACE_URL
        self.relay_device = str(uuid5(NAMESPACE_URL, 'fh-server-relay:' + str(phone.robot)))

    def _hold(self, f):
        """A server STOP / lease null that only stands the robot: a normal handover (11/28 19:24). On a
        simulation robot every named server cause but a person's STOP (owner 11/28 23:08: a screen login
        running out, a lost screen): zero and stand, no latch. user_stop, a cause-less (legacy) STOP and
        a person taking the lease away (TAKEN_CAUSES, mai 12/01 02:15) still latch. A real robot keeps its latches,
        except a closed screen (SCREEN_END_CAUSES: login ended, overload close, mai 12/01 02:20), which stands both."""
        cause = server_cause(f)
        # 서버 연결 바뀜 (SERVER_LINK_CAUSES) 도 실기 · 시뮬 모두 서기만 (12/06 Codex NOLATCH3 2)
        return cause in HOLD_CAUSES | STALE_CAUSES | SCREEN_END_CAUSES | SERVER_LINK_CAUSES or (
            self.phone.simulation is True and cause not in ('user_stop', 'unknown', *TAKEN_CAUSES))

    @property
    def run(self):
        return self.phone.runs.snapshot()

    @property
    def core(self):
        return self.phone.session.core  # read by Client's before-history guard

    def _state(self):
        from datetime import datetime, timezone
        owner = self.phone.peers.get(self.phone.owner)
        identity = ((owner.user, owner.device) if owner is not None else
                    self.phone.reservation['identity'] if self.phone.reservation else (None, None))
        if identity != getattr(self, '_controller_identity', None):
            self._controller_identity = identity
            self._controller_since = (datetime.fromtimestamp(self.phone.wall(), timezone.utc).isoformat()
                                      if identity[0] is not None else None)
        return {**self.phone.session._state(), 'stop_ref': self.server_stop_ref,
                'controller': identity[0], 'controller_device': identity[1],
                'controller_connected': owner is not None,
                'controller_since': self._controller_since,
                'reported_run': self.phone.runs.snapshot(), 'run_result': self.run_result,
                # Only while waiting: an older server's AgentState does not know the field (OWNER-1859).
                **({'qr_wait': wait} if (wait := qr_wait(self.phone)) else {})}

    def _report(self):
        """서버로 가는 상태: 하위 클래스 (ReadOnlyObserver) 가 robot_info 를 붙인 뒤에 metrics."""
        state = self._state()
        return gait_message(attach(state, self.phone.session._produced_metrics, self.server_metrics),
                            self.server_gait_message)

    def _finish(self):
        messages = ()
        if self.connected and self.now() - self.last_report >= .1:
            messages = (self._report(),)
            if self._cmd_ack is not None:
                messages, self._cmd_ack = (*messages, self._cmd_ack), None
            self.last_report = self.now()
        self.link_lost = self.connected and self.now() - self.last_ping >= 3
        support = self.phone.runs.support
        if self.connected and support.advertised is not None:
            advertised_rgb = any(a['key'] == 'photo.rgb' and a['state'] == 'SUPPORTED'
                                 for a in support.advertised['actions'])
            ready = support.rgb_ready() and support.uploader is not None
            if ready:
                self._rgb_unavailable_since = None
            elif self._rgb_unavailable_since is None:
                self._rgb_unavailable_since = self.now()
            changed = ((ready and not advertised_rgb) or
                       (not ready and advertised_rgb and
                        self.now() - self._rgb_unavailable_since >= 3))
            # Keep the cloud STOP channel and fixed run revision stable. PHOTO
            # checks its own live frame source; WAIT has no RGB dependency.
            if changed and not self.phone.runs.active:
                self.reconnect_required = True
        if self.link_lost or self.reconnect_required:
            self.phone.runs.execution_disconnected()
        if self.connected:
            reports, self.phone.runs.outgoing = self.phone.runs.outgoing, []
            messages = (*messages, *self._replay, *reports)
            self._replay = []
            if self.goal is not None and self.goal.outgoing:
                messages, self.goal.outgoing = (*messages, *goal_nav(self.goal.outgoing, getattr(self, 'server_goal_nav', False))), []
        return Effects((), messages)

    tick = _finish

    def connect(self):
        self.connected = True
        self.server_metrics = False  # 새 연결은 다시 알릴 때까지 싣지 않는다
        self.server_gait_message = False
        self.server_goal_nav = False
        self.protocol_rejected = self.reconnect_required = self.link_lost = False
        self.last_ping = self.now()
        self.server_stop_ref = 0
        self._rgb_unavailable_since = None
        journal = self.phone.runs.journal
        if journal is not None:
            journal.poll()
            self._replay = journal.replay()
            self.phone.runs.outgoing.clear()
        hello = {**deepcopy(self.phone.session.identity), 't': 'hello', 'proto': 'fh-agent/2',
                 'latched': self.phone.session._reported_latch(), 'stop_gen': self.phone.session._generation(),
                 'lease_id': None, 'run': self.run,
                 'devices': self.phone.session._device_snapshot(),
                 'execution_capabilities': self.phone.runs.support.hello()}
        return Effects((), (hello, gait_message(self._state(), False)))   # 첫 상태는 ping 전: 옛 서버일 수 있다

    def disconnect(self):
        self.phone.session.cancel_action('DISCONNECTED')
        if self.goal is not None:
            self.goal.cancel('LEASE_LOST')
            self.goal.outgoing = []  # 끊긴 연결로는 보낼 곳이 없다
        if self.phone.session.posture_handler is not None:
            self.phone.session.posture_handler.cancel('DISCONNECTED')
        if self.phone.session.gait_handler is not None:
            self.phone.session.gait_handler.cancel()
        # Server link loss is the relay's link loss. On a simulation robot it is a server restart, not a
        # latch reason (owner 11/28 20:45): the robot stands, an owned run pauses. A real robot latches.
        self._relay_release(hold=self.phone.simulation is True, reason='LINK_LOST')
        self.server_lease = self.relay_lease = self.server_run = None
        self._cmd_ack = None
        self.phone.runs.execution_disconnected()
        self.connected = False
        return Effects(())

    shutdown = disconnect

    def transport_closed(self, close_code, *, retry):
        self._event('SERVER_CLOSED', close_code=close_code, retry=retry)
        return self.disconnect()

    def protocol_mismatch(self):
        self.protocol_rejected = True
        self._event('PROTOCOL_MISMATCH')
        return Effects(())

    def storage_blocked(self, reason):
        if self.phone.runs.active:
            self.phone.runs._halt('PAUSED', 'RECORDING_UNAVAILABLE')
        self.connected = False
        return Effects(())

    def transport_overflow(self):
        self.reconnect_required = True
        return Effects(())

    def on_robot_state(self, raw, *, record_errors=True):
        return self.tick()  # bridge already updated the ONE phone Session

    def update_telemetry(self, snapshot):
        self.phone.session.update_telemetry(snapshot)

    def update_devices(self, devices):
        self.phone.session.update_devices(devices)

    def receive(self, raw):
        try:
            f = json_object(raw) if isinstance(raw, (str, bytes)) else raw
        except (ValueError, TypeError, UnicodeError, RecursionError):
            return self.tick()
        if isinstance(f, dict):
            if f.get('t') == 'stop':
                # A server handover STOP (lease null came first) stands the robot; anything else latches.
                # Malformed STOP also only moves toward safety.
                hold = self._hold(f)
                if self.goal is not None:
                    self.goal.cancel('LEASE_LOST' if hold else 'STOP')
                if hold:
                    self.phone.session.cancel_action('LEASE_CHANGED')
                    self.phone.hold()
                else:
                    self.phone.stop(cause=server_cause(f))
                ref = f.get('stop_ref')
                if sequence(ref) and ref > 0 and (self.core.latch or hold) and not any(self.core.out):
                    self.server_stop_ref = ref
            elif f.get('t') == 'phone.revoke' and self.connected:
                self.phone.revoke(f)
                effects = self.tick()
                return Effects((), (*effects.messages, {'t': 'phone.revoke.ack', 'seq': f['seq']}))
            elif f.get('t') == 'run.recorded' and self.connected:
                journal = self.phone.runs.journal
                if (journal is not None and set(f) == {'t', 'agent_instance_id', 'report_seq'}
                        and isinstance(f['agent_instance_id'], str) and sequence(f['report_seq'])):
                    journal.ack(f['agent_instance_id'], f['report_seq'])
            elif f.get('t') == 'run.report_rejected' and self.connected:
                self._report_rejected(f)
            elif f.get('t') in ('run.start', 'run.control') and self.connected:
                self._relay_run(f)
            elif f.get('t') == 'lease' and self.connected:
                self._server_lease(f)
            elif f.get('t') == 'unlock' and self.connected:
                self._server_unlock(f)
            elif f.get('t') == 'posture' and self.connected:
                self._posture(f)
            elif f.get('t') == 'gait' and self.connected:
                self._gait(f)
            elif f.get('t') == 'action' and self.connected:
                self._action(f)
            elif f.get('t') == 'goal' and self.connected and self.goal is not None:
                self.goal.request(f)
            elif f.get('t') == 'goal.cancel' and self.connected and self.goal is not None:
                if f.get('last') is True and f.get('reason') == 'CANCELLED':
                    self.goal.drop_last(f.get('goal_id'))  # 화면 Delete: 마지막 점만
                elif f.get('reason') in ('HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED', 'PERSON_LOST'):
                    self.goal.cancel(f['reason'], f.get('goal_id'))
            elif f.get('t') == 'cmd' and self.connected:
                self._server_cmd(f)
            elif f.get('t') == 'voice.settings' and self.connected:
                self.phone.session.voice_settings_frame(f)  # 주기 알림 설정: 음성 Actor 가 Hub Session 에서 읽는다
            elif f.get('t') == 'voice.wake' and self.connected:
                self.phone.session.voice_wake_frame(f)
            elif f.get('t') == 'limits' and self.connected:
                self.phone.session.limits(f)  # 로봇별 속도 상한: 시뮬 자식을 움직이는 Hub Session 의 Core 가 자른다
            elif f.get('t') == 'ping':
                self.last_ping = self.now()
                self.server_metrics = advertised(f)
                self.server_gait_message = advertised(f, GAIT_MESSAGE)
                self.server_goal_nav = advertised(f, GOAL_NAV)
                if self.relay is not None and self.relay in self.phone.peers:
                    self.phone.peers[self.relay].last_ping = self.now()  # server link keeps the relay alive
                ping_id = f.get('ping_id')
                if self.connected and isinstance(ping_id, str) and 0 < len(ping_id) <= 64:
                    # Echo only the opaque challenge, as Session does; the server measures RTT on its own clock.
                    effects = self.tick()
                    return Effects(effects.motion, (*effects.messages, {'t': 'ping', 'ping_id': ping_id}))
        return self.tick()  # lease/unlock/cmd/run.* reach the Hub only via the relay (simulation)

    # ---- Server path (11/28 05:09): the server's USER lease is a Hub controller ----
    # Only on a simulation Hub. A physical Hub never gets a server-driven unlock; its
    # run machine keeps FORBIDDEN. A phone that holds the Hub first still wins.

    def _hub(self, kind, **body):
        import json
        self.relay_seq += 1
        return self.phone.receive(self.relay, json.dumps(
            {'t': kind, 'id': 'server-%d' % self.relay_seq, 'robot': self.phone.robot, **body}))

    def _relay_peer(self, user, name=...):
        from foothold_agent.executor.scenario_run import ServerRelay
        from .hub import Peer
        h = self.phone
        if self.relay is None:
            self.relay = ServerRelay()
        h.closing.pop(self.relay, None)  # an expired relay may register again
        p = h.peers.get(self.relay)
        if p is None:
            p = h.peers[self.relay] = Peer(user=user, device=self.relay_device, purpose='control',
                                           surface='server', deadline=float('inf'), last_ping=self.now())
        c = h.runs.current
        if not (h.runs.active and c['peer'] is self.relay):
            p.user = user  # keep the starter's identity while its run lives
        if name is not ...:
            p.name = name  # display only: the person behind the relay, from the server unlock
        return p

    def _relay_release(self, *, hold=False, reason=None):
        h = self.phone
        if self.relay is not None and self.relay in h.peers:
            if hold:
                h.let_go(self.relay, reason=reason)  # a server handover: zero, an owned run pauses, no latch
            else:
                h.disconnect(self.relay, reserve=False, hold=False)  # STOP/zero; an owned run pauses LINK_LOST (서기 원인은 위 hold 길)

    def _relay_control(self):
        """Hub lease for the relay if the server lease is valid and no phone holds the Hub."""
        from .hub import PhoneError
        h = self.phone
        if h.owner is self.relay and self.relay is not None:
            return None
        if h.owner is not None or h.reservation is not None:
            return 'LEASE_HELD'
        try:
            reply = self._hub('lease.take')
        except PhoneError as error:
            return error.code
        return None if reply.get('ok') else reply['error']['code']

    def _server_lease(self, f):
        # USER: a person's server lease. 'RUN:<run_id>': a schedule slot's RUN lease (11/28), good only
        # for starting that run, a simulator-only low-battery return and a simulator relink resume (see _relay_run).
        kind = f.get('holder_type')
        run = kind[4:] if isinstance(kind, str) and kind.startswith('RUN:') else None
        lease = f.get('lease_id') if kind == 'USER' or run else None
        try:  # 05 §10.3 rule 1: a malformed lease (empty, not a UUID) is no authority, never a grant
            malformed = lease is not None and uuid(lease) != lease
        except (ValueError, TypeError, AttributeError):
            malformed = True
        if malformed:
            self._event('LEASE_INVALID')
            lease = run = None
        if lease is not None and lease != self.seq_lease:
            self.seq_lease, self.server_seq = lease, -1  # a different lease counts from the start (rule 10)
        if lease is None or lease != self.server_lease:
            self._cmd_ack = None  # an ack carries no lease: never report it under another authority
        self.server_lease = lease
        self.server_run = run if self.server_lease else None
        if self.server_lease != self.relay_lease:
            self.phone.session.cancel_action('LEASE_CHANGED')
            if self.goal is not None:
                self.goal.cancel('LEASE_LOST')
        if self.phone.session.posture_handler is not None and self.server_lease != self.relay_lease:
            self.phone.session.posture_handler.cancel('LEASE_CHANGED')
        if self.phone.session.gait_handler is not None and self.server_lease != self.relay_lease:
            self.phone.session.gait_handler.cancel()
        if self.relay is not None and self.relay in self.phone.peers and self.phone.owner is self.relay:
            if self.server_lease is None or lease != self.relay_lease:
                # A malformed lease is the lease-loss path (STOP, latch), not a normal handover.
                self._relay_release(hold=not malformed and self._hold(f))
        self.relay_lease = self.server_lease

    def _server_unlock(self, f):
        from .hub import PhoneError
        h = self.phone
        user = f.get('user_id')
        try:
            if (h.simulation is not True or self.server_lease is None or f.get('lease_id') != self.server_lease
                    or uuid(user) != user):
                return
        except ValueError:
            return
        if h.session.action_busy or (h.session.posture_handler is not None and h.session.posture_handler.busy):
            return  # go2_direct: no unlock while a posture runs
        stop_gen = f.get('stop_gen')
        if type(stop_gen) is not int or stop_gen != h.session._generation():
            return  # sent before a newer STOP (phone · sim · server): that STOP waits for a fresh unlock (H1)
        name = f.get('display_name')
        run_holder = self.server_run is not None  # a schedule run's RUN lease: shown as RUN, no name
        p = self._relay_peer(user, None if run_holder else name if isinstance(name, str) and 1 <= len(name) <= 64 else None)
        p.run_holder = run_holder
        if self._relay_control() is not None:
            return
        try:
            # Checked above against the screen's stop_gen. A newer generation here is only the relay's own
            # lease.take STOP in this same call (nothing else runs in between), so it is ours to clear.
            self._hub('unlock', lease_id=h.session.lease_id, stop_gen=h.session.core.stop_gen)
        except PhoneError:
            pass

    def _posture(self, f):
        """Server posture on a simulation Hub (MuJoCo bridge): the same request and result as the real
        agent (mujoco_bridge.posture). Authority is the person's server USER lease, as for unlock; a phone
        that holds the Hub still wins. A scenario run driving the robot refuses it (BUSY)."""
        h = self.phone
        if h.session.posture_handler is None or h.simulation is not True:
            return
        authorized = (self.server_lease is not None and self.server_run is None
                      and f.get('lease_id') == self.server_lease and h.owner in (None, self.relay))
        driving = h.runs.active and h.runs.current['status'] != 'PAUSED'
        h._emit(h.session.posture(f, authorized, busy=driving))

    def _gait(self, f):
        """Server gait on a simulation Hub (MuJoCo bridge, A7): same authority as _posture, plus a schedule
        slot's RUN lease before its run starts (server scheduler.gait_first, 12/02: the slot's gait, START by
        default, is set before run.start). Once that run is active the RUN lease switches nothing."""
        h = self.phone
        if h.session.gait_handler is None or h.simulation is not True:
            return
        authorized = (self.server_lease is not None and (self.server_run is None or not h.runs.active)
                      and f.get('lease_id') == self.server_lease and h.owner in (None, self.relay))
        driving = h.runs.active and h.runs.current['status'] != 'PAUSED'
        h._emit(h.session.gait(f, authorized, busy=driving))

    def _action(self, f):
        h = self.phone
        if h.simulation is not True or h.session.action_handler is None:
            return
        authorized = (self.server_lease is not None and self.server_run is None
                      and f.get('lease_id') == self.server_lease and h.owner in (None, self.relay)
                      and h.reservation is None)
        driving = h.runs.active and h.runs.current['status'] != 'PAUSED'
        h._emit(h.session.action(f, authorized, busy=driving))

    def _voice_cmd_allowed(self, f):
        """시뮬 Hub 판 음성 cmd 관문 (link.session._voice_cmd_allowed 와 같은 뜻). 시뮬에는 따라가기 표식
        (follow.capture) 이 없으므로 voice='follow' 회전은 받지 않는다. 표시 없는 cmd 는 이 에이전트가 「따라와」 를
        보낸 창 안의 음성 주인 것만 막고, 「돌아」 · 앞으로 같은 일반 음성 이동과 화면 조종은 그대로 둔다."""
        from foothold_agent.link.session import voice_follow_unmarked
        mark = f.get('voice')
        if mark is None:
            return not voice_follow_unmarked(self.phone.session, f, by_user=True)
        return mark == 'drive'

    def _server_cmd(self, f):
        """A person's server USER-lease input on a simulation Hub (11/29). Before this every server cmd was
        dropped here, so a sim body with no run never moved under a screen's lease. The relay takes the
        free Hub (a handover: zero, no latch) and sends the SAME Hub cmd a phone sends, so every Hub and
        Core gate stays: owner · lease · seq · RUN_ACTIVE · latch · fresh neutral · deadman.

        Units (조종 길 통일, 11/29 review): the screen sends SI (teleop stick_velocity), as a real
        server-drive agent gets; the server checks the simulation ceiling. This Hub takes the value
        unchanged and only clips it to SIMULATION_LIMITS, never scales it again.
        05 §10.3: while the local executor owns motion, server cmd is ignored (rule 3); a bad or replayed
        seq (rule 10) or malformed axes (rule 8) zero and void only the relay's input. A phone that holds
        the Hub wins; a physical Hub and a schedule run's RUN lease never get here."""
        import math
        from .hub import PhoneError
        from .protocol import SIMULATION_LIMITS as L
        h = self.phone
        user, axes, seq = f.get('user_id'), f.get('axes'), f.get('seq')
        try:
            if (h.simulation is not True or self.server_lease is None or self.server_run is not None
                    or f.get('lease_id') != self.server_lease or uuid(user) != user):
                return
        except ValueError:
            return
        if h.runs.active and h.runs.current['status'] != 'PAUSED':
            return  # the run's executor owns motion; a zero heartbeat must not overwrite it
        if h.owner is not None and h.owner is not self.relay:
            return  # a phone holds the Hub: nothing of this frame touches it
        ok_seq = sequence(seq)
        # Bound ints before any float math: a huge JSON int would overflow math.isfinite (Codex 2 차).
        valid = (ok_seq and seq > self.server_seq and isinstance(axes, list) and len(axes) == 3
                 and all((type(a) is int and -10 <= a <= 10) or (type(a) is float and math.isfinite(a))
                         for a in axes))
        if not valid:
            if h.owner is self.relay:
                h.hold()  # zero now and a fresh neutral before the next motion (no latch)
            if ok_seq and seq > self.server_seq:
                self.server_seq = seq
            return
        self.server_seq = seq
        if any(axes) and not self._voice_cmd_allowed(f):
            # 따라와 9 차 막음 1: 음성 따라가기 회전으로 볼 수 있는 cmd 는 Hub 로 보내지 않고 멈춘다 (잠그지 않음)
            from foothold_agent.link.session import voice_follow_pending
            if h.owner is self.relay:
                if not voice_follow_pending(h.session):
                    h.hold()
                else:   # 11 차: 다음 말 응답 대기 중은 멈추되 손 뗌 요구 없이 (받아들여진 「돌아」 가 응답 뒤 바로 돌게)
                    h.session.core.intent, h.session.core.intent_t = (0., 0., 0.), -1e9
                    h._emit(h.session.tick())
            return
        if self.goal is not None and (self.goal.active or self.goal.braking is not None):
            if not any(axes):
                return  # 찍은 목표가 움직이는 동안 화면의 0 (손 뗌 · 심장 박동) 은 목표 명령을 덮지 않는다
            self.goal.cancel('HAND')  # 막대 · 키: 목표만 끊고 잠그지 않는다 (예전 앱 hand), 이 입력이 바로 이어진다
        if h.session.action_busy and h.owner is None:
            return  # A queued command must not claim the free Hub during the action.
        name = f.get('display_name')
        p = self._relay_peer(user, name if isinstance(name, str) and 1 <= len(name) <= 64 else None)
        p.run_holder = False
        if self._relay_control() is not None:
            return
        vx, vy, wz = (min(L[k + '_max'], max(L[k + '_min'], float(a))) + 0.0
                      for a, k in zip(axes, ('vx', 'vy', 'wz')))
        try:
            reply = self._hub('cmd', lease_id=h.session.lease_id, seq=h.session.last_seq + 1, vx=vx, vy=vy, wz=wz)
        except PhoneError:
            return
        if reply.get('t') == 'cmd.ack':
            self._cmd_ack = {'t': 'cmd.ack', 'seq': seq, 'applied': reply['applied'], 'reason': reply['reason']}

    def goal_control(self):
        """찍은 목표가 움직일 relay 조종 (손 조종과 같은 Hub lease). 없으면 거절 code."""
        if self.relay is None or self.relay not in self.phone.peers:
            return 'LEASE_LOST'  # 서버 unlock · cmd 로 relay 가 생긴 적이 없다
        return self._relay_control()

    def goal_velocity(self, vx, vy, wz):
        """찍은 목표의 속도를 서버 손 조종과 같은 Hub cmd 로 (owner · lease · seq · 잠금 · 손 뗌 · deadman 그대로).
        SIMULATION_LIMITS 로만 자른다. 성공이면 None, 아니면 이유."""
        from .hub import PhoneError
        from .protocol import SIMULATION_LIMITS as L
        h = self.phone
        if h.simulation is not True or h.owner is not self.relay or self.relay is None:
            return 'LEASE_LOST'
        vx, vy, wz = (min(L[k + '_max'], max(L[k + '_min'], float(a))) + 0.0
                      for a, k in zip((vx, vy, wz), ('vx', 'vy', 'wz')))
        try:
            reply = self._hub('cmd', lease_id=h.session.lease_id, seq=h.session.last_seq + 1, vx=vx, vy=vy, wz=wz)
        except PhoneError as error:
            return error.code
        return None if reply.get('t') == 'cmd.ack' else reply.get('error', {}).get('code', 'REFUSED')

    def _relay_run(self, f):
        """Server run.* -> the phone frame -> the SAME Hub.receive -> ScenarioRun.handle."""
        import json
        from .hub import PhoneError
        from .protocol import frame as phone_frame
        h = self.phone
        request_id = f.get('request_id')
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
            return
        op = 'start' if f['t'] == 'run.start' else f.get('op')
        body = {k: v for k, v in f.items() if k not in ('request_id', 'user_id', 't')}
        answer = dict(request_id=request_id, op=op if op in ('start', 'pause', 'resume', 'abort', 'return', 'finish') else 'start',
                      run_id=f.get('run_id'), status='REJECTED', code='VALIDATION')
        def done(code):
            self.run_result = {**answer, 'status': 'REJECTED' if code else 'SUCCEEDED', 'code': code or 'OK'}
        if op == 'resume':
            body['resume_token'] = '-'  # shape only; the relay proof is the server lease (owns())
        try:
            phone_frame(json.dumps({**body, 't': f['t'], 'id': request_id, 'robot': h.robot}), h.robot)
            user = f.get('user_id')
            if op not in ('start', 'pause', 'resume', 'abort', 'return', 'finish') or 'resume_token' in f or uuid(user) != user:
                raise ValueError('VALIDATION')
        except (ValueError, TypeError, OverflowError, RecursionError):
            self.run_result = answer if isinstance(answer['run_id'], str) else None
            return
        self._relay_peer(user)
        # The server's low-battery policy is the only RUN-lease exception.
        scheduled_return = (h.simulation is True and op == 'return'
                            and request_id == f"sim-low-battery-return:{f.get('run_id')}")
        # SIM-REAL-1556 (Codex VERIFY-SIMREAL): 시뮬이 끊겼다 다시 붙으면 서버는 같은 실행의 RUN 조종권으로 resume 을
        # 보낸다 (scheduler.relink). 그 실행의 resume 만 받는다. 사람 STOP 잠금은 아래 실행 관문이 그대로 막는다.
        scheduled_resume = h.simulation is True and op == 'resume'
        # 고정 시뮬 상시 걷기를 사용자 칸에 비켜 주는 서버 finish (12/06 19:00): 그 실행 · 그 요청 id 하나만
        scheduled_return = scheduled_return or (h.simulation is True and op == 'finish'
                                                and request_id == f"fixed-walk-finish:{f.get('run_id')}")
        self.relay.verified = f['lease_id'] == self.server_lease and (
            self.server_run is None
            or ((op == 'start' or scheduled_return or scheduled_resume) and f.get('run_id') == self.server_run))
        if not self.relay.verified:
            return done('NOT_CONTROLLER')  # not the server's current USER lease
        # the session's safety-aware path: a watchdog trip beats a due timer (Codex A7 r3 P2)
        if op in ('start', 'resume') and h.session.gait_switching():
            # Codex A7 P2 #3 (90ab940f): a run's executor writes past _command_input, so it never starts or
            # resumes over a running gait switch. run_result.code is an open string.
            return done('GAIT_BUSY')
        try:
            if h.session.action_busy and op in ('start', 'resume', 'return'):
                return done('BUSY')
            gate = self.run_gate() if self.run_gate is not None and op in ('start', 'resume') else None
            if gate is not None:
                return done(gate)  # BATTERY_EMPTY · BATTERY_CHARGING: the child would not move anyway
            # 복귀 while PAUSED takes the Hub like resume; while moving the relay already owns it (no neutral).
            takes = op in ('start', 'resume') or (op == 'return' and h.runs.active and h.runs.current['status'] == 'PAUSED')
            if h.simulation is True and takes and h.owner is None:
                # No unlock comes for a handover any more (11/28 19:24): the relay takes the free Hub here.
                # A latch (a person's STOP) stays; the run gates below refuse to move while latched.
                code = self._relay_control()
                if code is not None:
                    return done(code)
            if h.simulation is True and takes and h.owner is self.relay:
                # Safety-reducing neutral from the relay itself: the run gate wants fresh ZERO.
                self._hub('cmd', lease_id=h.session.lease_id, seq=h.session.last_seq + 1, vx=0, vy=0, wz=0)
            if h.owner not in (None, self.relay) and op in ('start', 'pause', 'resume', 'return'):
                return done('LEASE_HELD')  # a phone controller holds the Hub; it wins
            body['lease_id'] = h.session.lease_id or f['lease_id']  # Hub-local lease
            if scheduled_return and self.server_run is not None:
                body['id'] = request_id
            # 서버 예약 시작 (그 실행의 RUN 조종권) 일 때만 예약 id 와 서버의 unattended (근무조 칸) 를 넘긴다.
            # 사람의 USER 조종권으로 온 시작은 id 가 schedule: 로 시작해도 예약이 아니다 (12/03 재검토 2).
            scheduled_start = op == 'start' and self.server_run is not None and f.get('run_id') == self.server_run
            if scheduled_start and request_id.startswith('schedule:'):
                body['id'] = request_id
            else:
                body.pop('unattended', None)
            reply = self._hub(f['t'], **body)
        except PhoneError as error:
            return done(error.code)
        finally:
            self.relay.verified = False
        done(None if reply.get('ok') else reply['error']['code'])

    def _report_rejected(self, f):
        journal, runs = self.phone.runs.journal, self.phone.runs
        required = {'t', 'agent_instance_id', 'report_seq', 'run_id', 'disposition', 'code'}
        if (journal is None or not required <= set(f) or set(f) - required - {'expected_report_seq'}
                or not isinstance(f['agent_instance_id'], str) or not sequence(f['report_seq'])):
            return
        key = (f['agent_instance_id'], f['report_seq'])
        if key not in journal.committed:
            return
        original = journal.entries[key]
        run_id = original.get('run_id') if original['t'] == 'run.update' else original.get('data', {}).get('run_id')
        if f['run_id'] != run_id:
            return
        retry = f['code'] in ('RUN_REPORT_SEQUENCE', 'RUN_REPORT_STORAGE')
        permanent = {'RUN_REPORT_OWNER', 'RUN_REPORT_MAP', 'RUN_REPORT_PLAN', 'RUN_REPORT_STATE',
                     'RUN_REPORT_STEP', 'RUN_REPORT_PROVENANCE', 'RUN_REPORT_CONFLICT',
                     'RUN_REPORT_INSTANCE', 'RUN_REPORT_ROBOT', 'RUN_REPORT_NOT_FOUND', 'RUN_REPORT_INVALID'}
        if retry and f['disposition'] == 'RETRY':
            if f['code'] == 'RUN_REPORT_SEQUENCE':
                expected = f.get('expected_report_seq')
                if not sequence(expected):
                    return
                if expected <= f['report_seq'] and (f['agent_instance_id'], expected) not in journal.committed:
                    runs.storage_failed = True
                    if runs.active:
                        runs._halt('PAUSED', 'RECORDING_UNAVAILABLE')
                    return
                # Including expected > seq: resend the identical original. Only
                # run.recorded can acknowledge an already committed report.
            elif 'expected_report_seq' in f:
                return
            self.reconnect_required = True  # Client's existing backoff, no busy replay
        elif f['code'] in permanent and f['disposition'] == 'QUARANTINE' and 'expected_report_seq' not in f:
            if journal.reject(f):
                runs.recording_rejected = True
                quarantined = key
                self._replay = [m for m in self._replay if (m.get('agent_instance_id'), m.get('report_seq')) != quarantined]
                runs.outgoing = [m for m in runs.outgoing if (m.get('agent_instance_id'), m.get('report_seq')) != quarantined]
                if runs.active:
                    # 팀장 규칙: STOP 잠금은 앱 STOP · 음성 STOP 만. 격리 거절은 사람의 STOP 이 아니므로 실기 · 시뮬 모두
                    # 지금 실행을 FAILED 로 끝내고 0 에 세우기만 한다 (hold: 잠금 없음). 다음 실행은 recording_rejected 가 막는다.
                    # 이미 멈춘 뒤 늦게 온 같은 실행의 거절 (12/05 K-02 셋) 은 아무것도 하지 않는다 (예전 phone.stop() 잠금 없앰).
                    runs._halt('FAILED', 'RECORDING_REJECTED', hold=True)
