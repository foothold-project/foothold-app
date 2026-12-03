"""Installation mission adapter. The existing USER lease and DriveSession own every output."""
import math
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid5

from foothold_agent.executor.scenario_run import ScenarioRun, ServerRelay
from foothold_agent.go2_direct.goal import MIN_CONFIDENCE, OnboardLocator, RealGoal
from foothold_agent.go2_direct.reporting import fresh
from foothold_agent.go2_direct.sink import Limits, start_active
from foothold_agent.link.session import Effects, MAX_SEQ, MotionCommand
from foothold_agent.phone.tickets import uuid
from foothold_agent.safety.core import DEAD, Z


class MissionNav:
    """Expose the RealGoal queue to ScenarioRun as measured, ordered waypoint arrivals."""
    def __init__(self, mission, locator):
        self.mission, self.session, self.locator = mission, mission.session, locator
        self.actions = self
        self.binding = self.root = self.result = self.result_at = self.first_rejection = None
        self.state = None
        self.queued = []
        self.mark = 0
        self.goal = RealGoal(self.session, telemetry=self.session.feedback.telemetry,
            policy=mission.policy, now=mission.now, locator=locator, require_grid=True,
            limits=self.limits,
            on_state=self.goal_state)

    def limits(self):
        current = self.mission.runs.current
        plan = current['plan'] if current is not None else None
        vx, wz = plan.motion_caps if plan is not None else (0., 0.)
        sink = self.session.posture_sink
        if sink is not None:
            vx = min(vx, sink.limits.vx[1])
            return Limits(vx=(0., vx), wz=(max(-wz, sink.limits.wz[0]), min(wz, sink.limits.wz[1])))
        return Limits(vx=(0., 0.), wz=(0., 0.))

    def goal_state(self, state):
        self.state = state

    @property
    def passing(self):
        return bool(self.queued)

    @property
    def rejected(self):
        return self.result == 'FAILED'

    def ready(self):
        return self.mission.pose() is not None and self.mission.walkable()

    def cancel_confirmed(self, binding):
        return not self.goal.active

    def source_expired(self):
        return False  # DriveSession.goal_tick and the local gate check the original clocks

    def begin_route(self, binding, point, following):
        self.binding, self.result, self.result_at = binding, None, None
        if self.queued and self.queued[0] == point:
            self.queued.pop(0)
            self.mark += 1
            return
        self.root, self.mark, self.queued = binding.goal_id, 0, list(following)
        self.state = self.first_rejection = None
        request = dict(goal_id=self.root, lease_id=self.session.lease_id, frame='map',
                       map_version_id=self.mission.runs.current['request']['map_version_id'])
        for i, waypoint in enumerate([point, *following]):
            self.goal.request(dict(request, x=waypoint['x'], y=waypoint['y'], yaw=waypoint.get('yaw'), append=i > 0))
            if not self.goal.active:
                break

    def poll(self, run):
        # Use exactly the same lease, deadman, velocity and sink path as a manual map goal.
        self.mission._emit(self.session.goal_tick())
        state = self.state or {}
        if state.get('state') in ('failed', 'cancelled') or state.get('reason') == 'NO_PATH':
            self.result = 'FAILED'
            self.first_rejection = {'reason': state.get('reason')}
        elif (state.get('state') == 'arrived'
              or (self.goal.active and self.goal.goal['mark'] > self.mark)):
            self.result, self.result_at = 'SUCCEEDED', self.mission.now()

    def revoke(self, reason):
        self.binding = self.root = None
        self.queued.clear()
        self.goal.cancel(reason)


class RealMission:
    """Server relay for ScenarioRun. HTTP plan access proves SF-12 for this run ID."""
    simulation = False

    def __init__(self, session, robot, source, journal, *, locator=None):
        self.session, self.robot, self.now = session, robot, session.now
        self.locator = locator if locator is not None else OnboardLocator(session)
        self.relay = ServerRelay()
        self.owner = self.reservation = self.mark = self.pending = None
        self.auto_since = None   # 사람 STOP 이 아닌 잠금으로 서 있는 임무 (팀장 12/04 02:42 · Codex 9차 2)
        self.link_paused = None   # 소켓 끊김으로 PAUSED 된 임무 (lease_id, 끊긴 때) (Codex 10차 2)
        session.auto_run_owner = lambda run_id: self.driving and self.runs.current['run_id'] == run_id
        self.verifier = SimpleNamespace(org=None)  # wait runs locally; RGB is advertised only with an uploader
        self.peers = {self.relay: SimpleNamespace(user=None, surface='server', last_ping=0.,
            device=str(uuid5(NAMESPACE_URL, 'fh-server-relay:' + robot)), run_start_reply=None)}
        self.motion, self.messages = [], []
        self.nav = MissionNav(self, self.locator)
        self.runs = ScenarioRun(self, nav=self.nav, source=source, journal=journal, context=self.context,
                                arrival=self.arrival, real_authorized=self.stationary)
        source.support = self.runs.support
        session.goal = self.nav.goal

    @property
    def driving(self):
        return self.runs.active and self.runs.current['status'] != 'PAUSED'

    def policy(self):
        # The installed C++ parser has no world-goal capability. If AME-2
        # advertises its policy on a compatible sink, use the START follower's axes.
        return 'start' if start_active() else 'factory'

    def walkable(self):
        s = self.session
        sink = s.posture_sink
        return (sink is not None and not sink.posture_busy
                and s.feedback.posture_snapshot()['walkable'] is True)

    def stationary(self):
        s = self.session
        return (s.gate.allowed() and s.posture_authorized(s.lease_id) and self.walkable()
                and not s.remote_held and s.core.out == Z and s.core.intent == Z
                and (s.movement_gate is None or not s.movement_gate())
                and s.feedback.posture_snapshot()['still'] is True)

    def battery_ok(self, plan):
        telemetry = self.session.feedback.telemetry()
        soc = telemetry.get('battery', {}).get('soc')
        return (fresh(telemetry, 'lowstate') and type(soc) in (int, float)
                and plan.battery_min_pct <= soc <= 100)

    def pose(self):
        pose = self.locator.map_pose()
        if (isinstance(pose, dict) and type(pose.get('confidence')) in (int, float)
                and MIN_CONFIDENCE <= pose['confidence'] <= 1
                and all(type(pose.get(k)) in (int, float) and math.isfinite(pose[k]) for k in ('x', 'y', 'yaw'))):
            return pose
        return None

    def context(self, request, plan):
        pose = self.pose()
        if pose is None or (pose.get('floor_id'), pose.get('map_version_id')) != (
                request['floor_id'], request['map_version_id']):
            return False
        raster = self.locator.raster()
        proof = plan.map_proof
        if raster is None or raster[0] != (request['map_version_id'], proof['image_sha256']):
            return False
        grid = raster[1]
        return ((grid.width, grid.height) == (proof['width'], proof['height'])
                and grid.resolution == proof['resolution'] and abs(grid.origin_yaw) <= 1e-9
                and (grid.origin_x, grid.origin_y, grid.origin_yaw) == tuple(proof['origin']))

    def arrival(self, binding, goal):
        pose, received_at = self.pose(), self.locator.received_at()
        if pose is not None and received_at is not None:
            return dict(binding=binding, pose=pose, received_at=received_at)
        return None

    def _notify(self, peer, message):
        pass  # the installed WS publishes the same ScenarioRun snapshot and durable journal

    def _emit(self, effects):
        self.motion.extend(effects.motion)
        self.messages.extend(effects.messages)

    def drain(self, effects=None):
        if effects is not None:
            self._emit(effects)
        # A tick can discover an error after computing axes. Publish only its
        # final apply so an intermediate command cannot leave after a hold.
        stops = [m for m in self.motion if m.kind != 'apply']
        last = next((m for m in reversed(self.motion) if m.kind == 'apply'), None)
        if any(m.kind == 'stop' for m in stops):
            last = MotionCommand(velocity=Z)
        result = Effects(tuple(stops) + ((last,) if last is not None else ()), tuple(self.messages))
        self.motion.clear()
        self.messages.clear()
        return result

    def command_result(self, frame, code=None):
        self.session.run_result = dict(request_id=frame['request_id'], run_id=frame['run_id'],
            op='start' if frame['t'] == 'run.start' else frame['op'],
            status='REJECTED' if code else 'SUCCEEDED', code=code or 'OK')

    def receive(self, frame):
        s = self.session
        start = frame['t'] == 'run.start'
        try:
            op = 'start' if start else frame['op']
            if op not in (('start',) if start else ('pause', 'resume', 'abort', 'return')):
                raise ValueError
            if not isinstance(frame['request_id'], str) or not 1 <= len(frame['request_id']) <= 128:
                raise ValueError
            keys = ('run_id', 'lease_id', 'user_id', 'screen_id')
            if start:
                keys += ('assignment_id', 'scenario_id', 'floor_id', 'map_version_id')
                if (type(frame['scenario_version']) is not int or not 1 <= frame['scenario_version'] < 2**31
                        or frame.get('start_from') is not None):
                    raise ValueError
            if any(frame[key] != uuid(frame[key]) for key in keys):
                raise ValueError
            if 'resume_from' in frame and (op != 'resume' or type(frame['resume_from']) is not int
                                           or not 0 <= frame['resume_from'] <= 200):
                raise ValueError
        except (KeyError, ValueError, TypeError):
            return
        if not s.gate.allowed() or not s.posture_authorized(frame['lease_id']):
            self.command_result(frame, 'NOT_CONTROLLER')
            return
        c = self.runs.current
        if not start and (c is None or frame['run_id'] != c['run_id']):
            self.command_result(frame, 'RUN_NOT_FOUND')
            return
        if not start and any(frame[k] != c['request'][k] for k in ('lease_id', 'user_id', 'screen_id')):
            self.command_result(frame, 'RUN_OWNER_MISMATCH')
            return
        if self.runs.active and op == 'start':
            self.command_result(frame, 'RUN_ACTIVE')
            return
        if self.pending is not None and op in ('resume', 'return'):
            self.command_result(frame, 'RUN_STATE_CONFLICT')
            return
        peer = self.peers[self.relay]
        peer.user, peer.last_ping = frame['user_id'], s.last_server
        self.owner = self.relay
        self.relay.verified = True
        try:
            code, _ = self.runs.handle(self.relay, frame)
        finally:
            self.relay.verified = False
        if code is None and start:
            self.pending = dict(frame)
        else:
            self.command_result(frame, code)
        if code is None and (start or op in ('resume', 'return')):
            self.mark = (s.gate.epoch, s.lease_id, s.core.stop_gen, self.policy())

    def interrupt(self, status, reason=None):
        if self.driving or (self.runs.active and status == 'CANCELED'):
            if self.pending is not None:
                pending, self.pending = self.pending, None
                self.command_result(pending, 'RUN_STOPPED' if reason == 'STOPPED_BY_USER' else reason or 'RUN_STOPPED')
                if 'start_data' in self.runs.current:
                    status, reason = 'CANCELED', None
            self.runs._halt(status, reason)

    def feedback_guard(self):
        s = self.session
        if not s.connected or not s.gate.allowed() or not s.posture_authorized(s.lease_id):
            return 'LEASE_LOST'
        if s.remote_held:
            return 'REMOTE_HELD'
        if self.mark != (s.gate.epoch, s.lease_id, s.core.stop_gen, self.policy()) or not self.walkable():
            return 'DRIVE_CHANGED'
        if s.goal_intent and s.core.intent != Z and s.now()-s.core.intent_t > DEAD:
            return 'EXECUTOR_STALLED'
        return None

    def auto_holding(self):
        """사람 STOP · 운영 설정 바뀜이 아닌 잠금 (서버 회수 · 권한 늦음 · 안쪽 잠금) 동안 임무를 끊지 않고 0 으로 서 있다.
        목표 (RealGoal) 는 잠금 동안 0 을 내고 남는다. 풀리면 같은 목표로 이어 간다. 30 초가 넘으면 지금처럼 끊는다."""
        s = self.session
        if not (s.core.latch or s.core.resume_pending is not None) or not self.driving:
            return False
        if (s._human_stopped() or s.core.latch_cause == 'drive_settings_changed' or s.remote_held
                or self.mark is None or (self.mark[0], self.mark[1]) != (s.gate.epoch, s.lease_id)):
            return False
        if self.auto_since is None:
            self.auto_since = self.now()
        return 0 <= self.now() - self.auto_since <= s.link_loss_wait_s

    def link_pause(self):
        """같은 조종권자 후보의 소켓 끊김: 임무를 끝내지 않고 0 · PAUSED (일반 목표 · 수동 조종과 같은 규칙)."""
        if self.driving and self.session.lease_id is not None:
            self.link_paused = (self.session.lease_id, self.now())
            self.runs.link_pause()
            return True
        return False

    def _link_resume_tick(self):
        s, c = self.session, self.runs.current
        lease, since = self.link_paused
        waiting = self.runs.active and c['status'] == 'PAUSED' and c.get('wait_reason') == 'LINK_LOST'
        human = s._human_stopped()
        if (not waiting or human or s.remote_held or not 0 <= self.now() - since <= s.link_loss_wait_s
                or (s.lease_confirmed and s.lease_id != lease)):
            self.link_paused = None   # 사람 STOP · 리모컨 · 다른 조종권 · 너무 오래: 지금처럼 끝낸다
            if waiting:
                self.runs._halt('PAUSED', 'STOPPED_BY_USER') if human else self.runs._halt('CANCELED', 'LEASE_LOST')
            return
        if (s.connected and not s.link_lost and not s.reconnect_required and s.lease_confirmed and s.lease_id == lease
                and s.gate.allowed() and not s.core.latch and s.core.resume_pending is None):
            self.link_paused = None
            if not self.walkable():   # 넘어짐 · 자세 바뀜: 지금처럼 끝
                self.runs._halt('CANCELED', 'DRIVE_CHANGED')
                return
            self.owner = self.relay
            self.mark = (s.gate.epoch, s.lease_id, s.core.stop_gen, self.policy())
            self.runs.link_resume()

    def tick(self):
        s = self.session
        self.peers[self.relay].last_ping = s.last_server or 0.
        if self.link_paused is not None:
            self._link_resume_tick()
        if self.driving:
            if s.core.latch or s.core.resume_pending is not None:
                if not self.auto_holding():
                    self.auto_since = None
                    self.interrupt('PAUSED', 'STOPPED_BY_USER')
            else:
                if self.auto_since is not None:
                    # 스스로 풀렸다: 같은 승인 · 같은 lease · 같은 정책이면 새 정지 세대를 받아들이고 그대로 이어 간다
                    self.auto_since = None
                    if (self.mark is not None and (self.mark[0], self.mark[1], self.mark[3])
                            == (s.gate.epoch, s.lease_id, self.policy())):
                        self.mark = (s.gate.epoch, s.lease_id, s.core.stop_gen, self.policy())
                if reason := self.feedback_guard():
                    self.interrupt('CANCELED', reason)
        self.runs.tick()
        if self.pending is not None:
            c = self.runs.current
            if c['status'] != 'PREPARING':
                frame, self.pending = self.pending, None
                self.command_result(frame, None if c['status'] == 'MOVING' else c['fail_code'] or 'RUN_STOPPED')
                self._emit(s._finish(state=True))
        if s.connected:
            self.messages.extend(self.runs.outgoing)
        self.runs.outgoing.clear()
        return self.drain()

    def report_receipt(self, frame):
        journal = self.runs.journal
        instance, seq = frame.get('agent_instance_id'), frame.get('report_seq')
        if not isinstance(instance, str) or type(seq) is not int or not 0 <= seq <= MAX_SEQ:
            return
        if frame['t'] == 'run.recorded':
            journal.ack(instance, seq)
        elif (instance, seq) in journal.committed:
            if frame.get('disposition') == 'RETRY':
                self.session.reconnect_required = True  # replay the durable FIFO on reconnect
                self.interrupt('CANCELED', 'RECORDING_RETRY')
            elif frame.get('disposition') == 'QUARANTINE' and journal.reject(frame):
                self.runs.recording_rejected = True
                self.interrupt('FAILED', 'RECORDING_REJECTED')

    def close(self):
        if self.nav.goal.planner is not None:
            self.nav.goal.planner.shutdown(wait=False, cancel_futures=True)
        self.runs.source.pool.shutdown(wait=False, cancel_futures=True)
        self.runs.journal.close()
