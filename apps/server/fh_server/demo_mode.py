"""채용 데모 모드 (FH_DEMO_MODE=1 일 때만 create_app 이 install 한다).

꺼져 있으면 이 파일의 어떤 경로 · 미들웨어도 앱에 붙지 않는다 (GET /api/v1/demo 404).
- GET  /api/v1/demo          인증 없음. 데모 서버인지, 다음 초기화 시각 (첫 「데모 시작」 + 주기)
- POST /api/v1/demo/session  비밀번호 없이 공용 데모 계정 (FH_DEMO_USERNAME, OPERATOR) 의 웹 세션
- 막음: 기체 등록 · 연결 · SLAM 올리기 · 계정 변경 · 조직 설정 · 비밀번호 로그인 은 403 DEMO_BLOCKED.
  지도 편집 · 현장 · 건물 · 층 · 지형 · 결재 · 휴지통 · 로봇 이름은 연다 (시뮬 범위, 30 분마다 되돌림)
- 조종권: 방문자는 모두 같은 계정이라 로그인 세션으로 가른다. 다른 방문자의 조종은 가져올 수 없고, 떠나거나 2 분 입력이 없으면 풀린다 (Shared)
- 정지: 사람이 누른 정지도 아무도 조종하지 않은 채 2 분이면 풀고 임무로 돌려보낸다. 데모에서만. 운영은 사람이 풀 때까지 그대로다 (Shared)
- 임무 순찰: 떠 있는 시뮬 로봇은 모두 배정된 임무를 차례로, 끝나면 바로 다음 것을 수행한다 (Tour)
초기화 자체는 이 서버 밖 (tools/demo) 이 데이터 폴더를 바꿔 끼워 한다. 여기서는 첫 시작 시각만 파일에 남긴다.
"""
import asyncio
import json
import logging
import math
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select

from apps.contracts import models as C

from .leases import PERIOD_END, Effect, LeaseError
from .scheduler import AUTO_LATCH, rearm_relink

log = logging.getLogger(__name__)
PREFIX = '/api/v1'
ANY = None
# (메서드 묶음 또는 ANY, /api/v1 뒤 경로 정규식). 버튼 숨김에 기대지 않고 서버가 거절한다.
BLOCKED = (
    ({'POST'}, r'/auth/(login|refresh)'),
    ({'POST'}, r'/robots'),
    ({'DELETE'}, r'/robots/[^/]+'),
    ({'POST', 'DELETE'}, r'/robots/[^/]+/connection'),
    ({'POST'}, r'/robots/[^/]+/(agent-token|restore|phone-pass|phone-state|records/mark-now)'),
    ({'POST'}, r'/robots/[^/]+/external-camera/[^/]+'),
    ({'POST'}, r'/robots/[^/]+/slam(/.*)?'),
    (ANY, r'/pairing(/.*)?'),
    (ANY, r'/system/apps(/.*)?'),
    (ANY, r'/robot-installer(/.*)?'),
    # 화면 안 지도 편집 (구역 · 금지 구역 · 이름 → 새 판) · 현장 · 층 · 지형 · 결재 · 휴지통은 연다 (30 분마다 되돌린다).
    # 파일 본문을 받는 길 (그림 올리기 · 다듬은 그림 · 3D 파일 · 점군 묶음) 은 막는다 (팀장 12/24 21:21)
    ({'POST'}, r'/uploads'),
    ({'POST'}, r'/floors/[^/]+/voxel-maps'),
    ({'PUT', 'POST'}, r'/map-versions/[^/]+/(model|derived-upload)'),
    ({'PATCH'}, r'/me'),
    ({'POST'}, r'/me/password'),
    ({'POST', 'PUT', 'PATCH', 'DELETE'}, r'/users(/.*)?'),
    ({'PATCH'}, r'/org/settings'),
    ({'POST', 'DELETE'}, r'/push/subscribe'),
)
_COMPILED = tuple((methods, re.compile(PREFIX + pattern + r'/?')) for methods, pattern in BLOCKED)


def blocked(method, path):
    return any((methods is ANY or method in methods) and rule.fullmatch(path) for methods, rule in _COMPILED)


SYSTEM_SECONDS = 120


class StartWindow:
    """첫 「데모 시작」 시각. 파일에 두어 서버를 다시 띄워도 이어지고, 초기화가 데이터 폴더째 바꾸면 사라진다."""

    def __init__(self, path, period_s, clock=time.time):
        self.path, self.period_s, self.clock = Path(path) if path else None, period_s, clock
        self.lock = threading.Lock()
        self.memory = None

    def started(self):
        if self.path is None:
            return self.memory
        try:
            return float(json.loads(self.path.read_text())['first_start'])
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def mark(self):
        with self.lock:
            first = self.started()
            if first is not None:
                return first
            first = self.clock()
            if self.path is None:
                self.memory = first
            else:
                tmp = self.path.with_suffix('.tmp')
                tmp.write_text(json.dumps({'first_start': first}))
                tmp.replace(self.path)
            return first

    def reset_at(self):
        first = self.started()
        return None if first is None else datetime.fromtimestamp(first + self.period_s, timezone.utc)


class Limiter:
    """데모 세션 발급 한도 (서버 전체). 방문자별 IP 한도는 게이트웨이가 건다 (이 서버는 127.0.0.1 뒤)."""

    def __init__(self, per_minute, clock=time.monotonic):
        self.per_minute, self.clock, self.hits, self.lock = per_minute, clock, [], threading.Lock()

    def allow(self):
        with self.lock:
            now = self.clock()
            self.hits = [t for t in self.hits if now - t < 60]
            if len(self.hits) >= self.per_minute:
                return False
            self.hits.append(now)
            return True


class Tour:
    """관제에 늘 임무 수행 중인 시뮬 로봇이 보이게 한다. 임무는 운영과 같은 일정 칸으로 돈다 (scheduler.claim_due 가 시작).

    여기서는 칸만 넣고 옮긴다: 로봇마다 다음 칸 하나를 미리 두고, 로봇이 비면 그 칸을 지금으로 당긴다.
    사람이 쥐었거나 멈춘 (USER_STOP) 로봇은 건드리지 않고 다음 칸을 뒤로 민다. 칸은 상시 걷기 표시 (shift.FIXED_MEMO) 라
    방문자가 넣은 칸이 오면 일정기가 비켜 준다 (yield_fixed)."""
    AHEAD, PUSH, RETRY = timedelta(minutes=2), timedelta(minutes=5), timedelta(seconds=60)
    WALK_MPS = .5   # 일정표에 그릴 칸 길이에만 쓴다 (시뮬 걷기 약 0.57 m/s, 12/21 잼). 실제 끝은 로봇이 끝낸 때

    def __init__(self, sched):
        self.sched, self.opened, self.steady = sched, {}, {}

    def free(self, rid):
        """임무를 바로 시작할 수 있는가: 일정기의 관문 (unready) 에 shift.fixed_walk 의 조건 (사람이 쥠 · 넘어짐 · 자세) 을 더한 것."""
        sched = self.sched
        if sched.user_holds(rid) or sched.unready(rid, preempt=True) is not None:
            return False
        state = sched.rt.agents[rid].state
        info = state.get('robot_info') or {}
        return not (info.get('fallen') is True or info.get('sim_heat_rest') is True
                    or (state.get('posture') or {}).get('state') not in (None, 'STANDING')
                    or any(str(p.get('robot_id')) == rid for p in sched.pending.values()))

    def robots(self):
        from .models import Robot
        with self.sched.factory() as db:
            return [str(i) for i in db.scalars(select(Robot.id).where(Robot.org_id == self.sched.org_id, Robot.simulation.is_(True),
                Robot.sim_state == 'ACTIVE', Robot.archived_at.is_(None)))]

    async def tick(self, at):
        for rid in await asyncio.to_thread(self.robots):
            # 데모 아닌 시뮬 (시뮬 로봇 3) 에는 운영의 상시 걷기도 80 분 칸을 연다. 칸을 넣는 곳은 여기 하나여야 한다 (방금 본 것으로 적어 쉬게)
            self.sched.__dict__.setdefault('fixed_seen', {})[rid] = at
            # 막 붙은 로봇은 상태가 끊겨 오다 이어진다: 세 틱 이어서 비어 있어야 시작한다 (되돌린 직후 MISSED ROBOT_OFFLINE, 12/21)
            self.steady[rid] = self.steady.get(rid, 0) + 1 if self.free(rid) else 0
            await asyncio.to_thread(self.plan, rid, at, self.steady[rid] >= 3)

    def plan(self, rid, at, free):
        from .models import Assignment, Robot, ScenarioVersion, ScheduleSlot
        from .shift import FIXED_MEMO
        org = self.sched.org_id
        with self.sched.factory() as db, db.begin():
            rows = db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org, ScheduleSlot.robot_id == UUID(rid),
                ScheduleSlot.kind == 'CONFIRMED').order_by(ScheduleSlot.start_at).with_for_update()).all()
            mine = [r for r in rows if r.memo == FIXED_MEMO]
            running = next((r for r in rows if r.run_state in ('STARTING', 'STARTED')), None)
            past = [r for r in mine if r.run_state is not None]
            following = next((r for r in mine if r.run_state is None), None)
            if following is None:
                tours = db.execute(select(Assignment, ScenarioVersion).join(ScenarioVersion,
                    (ScenarioVersion.org_id == Assignment.org_id) & (ScenarioVersion.id == Assignment.scenario_version_id))
                    .where(Assignment.org_id == org, Assignment.robot_id == UUID(rid), Assignment.status == 'ACTIVE')
                    .order_by(Assignment.created_at, Assignment.id)).all()
                owner = db.scalar(select(Robot.owner_user_id).where(Robot.org_id == org, Robot.id == UUID(rid)))
                if not tours or owner is None:
                    return
                ids = [a.id for a, _ in tours]
                turn = (ids.index(past[-1].assignment_id) + 1) % len(ids) if past and past[-1].assignment_id in ids else 0
                assignment, version = tours[turn]
                start = max([at + self.PUSH, *(r.end_at for r in rows)])
                length = timedelta(minutes=5 * math.ceil((version.est_distance_m or 300) / self.WALK_MPS / 300))
                following = ScheduleSlot(org_id=org, robot_id=UUID(rid), kind='CONFIRMED', start_at=start, end_at=start + length,
                    scenario_id=version.scenario_id, scenario_version=version.number, gait='start', assignment_id=assignment.id,
                    memo=FIXED_MEMO, confirmed_by=owner, created_by=owner)
                db.add(following)
            length = following.end_at - following.start_at
            theirs = any(r.memo != FIXED_MEMO and r.run_state is None and r.end_at > at and r.start_at <= at + self.RETRY for r in rows)
            wait = self.RETRY if past and past[-1].run_state != 'DONE' else timedelta(0)
            if running is None and free and not theirs and at - self.opened.get(rid, at - self.RETRY) >= wait:
                for r in past:   # 예정보다 일찍 끝난 칸은 끝난 때까지만 그린다
                    if r.end_at > at > r.start_at:
                        r.end_at = at
                following.start_at, following.end_at = at, at + length
                self.opened[rid] = at
                return
            if running is not None and running.memo == FIXED_MEMO and running.end_at < at + self.RETRY:
                running.end_at = at + self.PUSH   # 예정보다 오래 걷는 중
            start = max(following.start_at, running.end_at if running is not None else at)
            if start < at + self.AHEAD:
                start = at + self.PUSH
            if start != following.start_at:
                following.start_at, following.end_at = start, start + length


class Shared:
    """한 데모를 여러 방문자가 함께 쓴다. 이 서버의 조종권 (Arbiter) · 일정기 인스턴스의 메서드만 감싼다 (운영 코드는 그대로).

    - 다른 방문자 (같은 계정, 다른 로그인 세션) 가 쥔 조종권은 가져오기 (handover) · 일정 칸 (preempt) 으로도 끊지 못한다. 정지는 누구나 누른다.
    - 쥔 방문자가 떠났거나 (연결 끊김 GONE_S) 입력 없이 IDLE_S 가 지나면 조종권을 푼다.
    - 시뮬 로봇의 사람 정지는 마지막 정지 · 조종 뒤 IDLE_S 동안 아무도 쥐지 않으면 푼다. 푸는 길은 일정기가 자동 잠금 (AUTO) 을
      푸는 그 길이다: 멈춘 임무가 있으면 relink 로 이어 가고, 없으면 다음 칸의 시작이 푼다. 넘어짐 · 고장 잠금은 풀지 않는다."""
    IDLE_S, GONE_S = 120, 5   # GONE_S: 새로 고침한 같은 방문자가 다시 붙을 (Arbiter.rebind) 틈

    def __init__(self, sched):
        self.sched, self.rt = sched, sched.rt
        self.active, self.gone = {}, {}   # 로봇 -> 마지막으로 사람이 조종한 때 · (끊긴 연결, 처음 본 때)
        arbiter = self.rt.arbiter
        self.stopped, self.releasing = {}, set()   # 로봇 -> 마지막 정지를 누른 때 · 2 분이 지나 푸는 중인 로봇
        take, unlock, stop = arbiter.take, arbiter.unlock, arbiter.stop
        unready, self.latch_kind = sched.unready, sched.latch_kind

        def guarded_take(robot, actor, **kw):
            r = arbiter.robot(robot)
            other = r.holder.actor if r.holder else r.transfer.actor if r.transfer else None
            if other is not None and other.session != actor.session:
                raise LeaseError('LEASE_HELD', '다른 방문자가 조종하고 있습니다.', detail={'client_kind': other.client, 'other_visitor': True})
            return take(robot, actor, **kw)

        def seen_unlock(robot, *args):
            effects = unlock(robot, *args)
            self.touch(robot)
            return effects

        def seen_stop(robot, actor, **kw):
            self.stopped[robot] = self.rt.clock()
            self.releasing.discard(robot)
            return stop(robot, actor, **kw)

        def demo_latch_kind(rid, peer):
            kind = self.latch_kind(rid, peer)
            return 'AUTO' if kind == 'USER' and rid in self.releasing and self.releasable(peer) else kind

        def guarded_unready(rid, preempt=False):
            if preempt and sched.user_holds(rid):
                return 'SKIPPED', 'LEASE_HELD'
            return unready(rid, preempt=preempt)

        arbiter.take, arbiter.unlock, arbiter.stop = guarded_take, seen_unlock, seen_stop
        sched.unready, sched.latch_kind = guarded_unready, demo_latch_kind
        for name in ('send_action', 'send_posture', 'send_goal', 'send_gait', 'send_run'):
            setattr(self.rt, name, self.touching(getattr(self.rt, name)))

    def touch(self, rid):
        self.active[rid] = self.rt.clock()

    def touching(self, send):
        def sent(rid, *args, **kw):
            self.touch(rid)
            return send(rid, *args, **kw)
        return sent

    @staticmethod
    def releasable(peer):
        state = peer.state
        return (peer.simulation and state.get('latch_reason') in AUTO_LATCH | {'USER_STOP'} and state.get('safety_reason') is None
                and state.get('fallen') is not True and (state.get('robot_info') or {}).get('fallen') is not True)

    def scheduled(self, rid, run_id):
        from .models import ScheduleSlot
        with self.sched.factory() as db:
            return db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == self.sched.org_id, ScheduleSlot.robot_id == UUID(rid),
                ScheduleSlot.run_id == UUID(run_id), ScheduleSlot.run_state == 'STARTED')) is not None

    async def release_stops(self):
        rt = self.rt
        for rid, peer in list(rt.agents.items()):
            if peer.state.get('latched') is False:
                self.stopped.pop(rid, None)
                self.releasing.discard(rid)
                continue
            r = rt.arbiter.robot(rid)
            if (r.holder and r.holder.holder_type == 'USER') or r.request or (r.transfer and r.transfer.actor):   # 사람의 것만
                self.releasing.discard(rid)
                continue
            if peer.closing or rid in self.releasing or self.latch_kind(rid, peer) != 'USER' or not self.releasable(peer):
                continue
            pressed = self.stopped.setdefault(rid, rt.clock())
            if rt.clock() - max(pressed, self.active.get(rid, pressed)) < self.IDLE_S or (r.user_stop and r.stop_gen <= r.user_stop_gen):
                continue
            run = peer.state.get('reported_run') or {}
            waiting = run.get('status') == 'PAUSED' and await asyncio.to_thread(self.scheduled, rid, str(run['run_id']))
            if self.stopped.get(rid) != pressed or (r.holder and r.holder.holder_type == 'USER') or r.transfer:
                continue   # 읽는 사이 누가 다시 정지했거나 조종을 시작했다
            self.releasing.add(rid)
            if r.user_stop:   # Arbiter.unlock 이 사람의 「조종 시작」 에 적는 것과 같은 값: 이 세대의 풀림 보고가 오면 정지가 끝난다
                r.user_stop_release_gen = r.stop_gen
            if waiting:
                rt.__dict__.get('relink_rearmed', set()).discard(str(run['run_id']))   # 한 임무가 두 번 정지될 수 있다
                rearm_relink(rt, rid, run['run_id'])
            log.info('Demo stop on %s released after %s s without control', rid, self.IDLE_S)

    def tick(self):
        now, arbiter = self.rt.clock(), self.rt.arbiter
        for rid, r in list(arbiter.robots.items()):
            h = r.holder
            slot = self.rt.scheduled_runs.get(rid)
            if slot and h is not None and h.actor is None and h.holder_type == 'RUN':
                # relink 는 이 표지를 새로 적으며 lease_id 를 빠뜨린다. 없으면 이어 간 임무를 화면에서 멈출 수 없다 (schedule_pause)
                slot.setdefault('lease_id', h.lease_id)
            if h is None or h.actor is None or h.holder_type != 'USER':
                self.gone.pop(rid, None)
                continue
            if self.rt.__dict__.get('goals', {}).get(rid):   # 찍은 목표로 걷는 중
                self.touch(rid)
            last = self.active[rid] = max(h.since, h.last_drive, self.active.get(rid, h.since))
            connection = h.actor.connection
            if connection in self.rt.screens:
                self.gone.pop(rid, None)
            elif self.gone.get(rid, (None,))[0] != connection:
                self.gone[rid] = connection, now
            left = rid in self.gone and now - self.gone[rid][1] >= self.GONE_S
            if left or now - last >= self.IDLE_S:
                self.gone.pop(rid, None)
                # 「조종 끝내기」 와 같은 길 (임무가 돌고 있으면 임무로). 화면에는 까닭을 한 번 더 붙여 보낸다.
                # revoke 의 notice 로 넣으면 기록 탭에 「요청한 기간이 끝나」 라는 틀린 사건이 남는다
                effects = arbiter.release(rid, h.actor)
                self.rt.apply([*effects, Effect(connection, rid, {**arbiter.announce(rid).body, 'cause': PERIOD_END})])


def install_tour(app):
    """일정기의 한 틱 바로 앞에서 조종권을 살피고 순찰 칸을 맞춘다. 실패해도 일정기는 그대로 돈다."""
    sched = app.state.scheduler
    tour, tick = Tour(sched), sched.tick
    shared = app.state.demo_shared = Shared(sched)

    async def with_tour():
        try:
            shared.tick()
            await shared.release_stops()
        except Exception:
            log.warning('Demo lease tick failed; retrying', exc_info=True)
        try:
            await tour.tick(sched.clock())
        except Exception:
            log.warning('Demo tour tick failed; retrying', exc_info=True)
        await tick()
    sched.tick = with_tour


def install(app, settings, DB, fail, event, user_object):
    from .models import Session, User, now
    from .security import digest, token, web_csrf

    window = StartWindow(settings.demo_state_file, settings.demo_period_seconds)
    limiter = Limiter(settings.demo_sessions_per_minute)
    app.state.demo_window = window
    install_tour(app)

    @app.middleware('http')
    async def demo_block(request: Request, call_next):
        if blocked(request.method, request.url.path):
            return JSONResponse({'error': {'code': 'DEMO_BLOCKED', 'message': '채용 데모에서는 쓸 수 없는 기능입니다.', 'detail': {}}},
                                status_code=403, headers={'Cache-Control': 'no-store'})
        return await call_next(request)

    @app.get(PREFIX + '/demo', response_model=C.DemoInfo)
    def demo_info(response: Response):
        response.headers['Cache-Control'] = 'no-store'
        return C.DemoInfo(demo=True, reset_at=window.reset_at(), period_s=settings.demo_period_seconds)

    @app.post(PREFIX + '/demo/session', response_model=C.LoginResponse)
    def demo_session(request: Request, response: Response, db: DB, system: bool = False):
        # system=1: 이 PC 의 스택 도구가 로봇을 띄울 때 (127.0.0.1 직접 · 게이트웨이를 거치지 않음 = X-Forwarded-For 없음).
        # 방문으로 세지 않아 30 분 창을 열지 않는다. 게이트웨이를 거친 요청은 늘 방문이다.
        system = system and request.client is not None and request.client.host == '127.0.0.1' \
            and 'x-forwarded-for' not in request.headers
        if not limiter.allow():
            fail(429, 'RATE_LIMITED', '데모 시작 요청이 많습니다. 잠시 뒤 다시 시도하세요.')
        user = db.scalar(select(User).where(User.org_id == settings.org_id, User.username == settings.demo_username,
                                            User.archived_at.is_(None), User.locked.is_(False)))
        if user is None or user.role != 'OPERATOR':
            fail(503, 'DEMO_UNAVAILABLE', '데모 계정을 준비하지 못했습니다.')
        access = token()
        csrf = web_csrf(access)
        db.add(Session(org_id=user.org_id, user_id=user.id, client='web', token_hash=digest(access),
                       device_label='demo', expires_at=now() + timedelta(seconds=SYSTEM_SECONDS if system else settings.web_session_seconds),
                       csrf_hash=digest(csrf)))
        # 스택 도구의 system 세션은 방문이 아니다: 창을 열지 않고, 기록에 로그인 줄을 남기지 않고, 2 분 뒤 스스로 끝난다
        # (로그아웃을 부르면 그 줄이 기록 탭에 쌓인다)
        if not system:
            event(db, user.org_id, 'LOGIN', user.id, {'demo': True})
            window.mark()
        result = C.LoginResponse(**user_object(db, user).model_dump())
        result.csrf_token = csrf
        response.headers['Cache-Control'] = 'no-store'
        response.set_cookie('fh_s', access, max_age=settings.web_session_seconds,
                            httponly=True, secure=True, samesite='strict', path='/api/v1')
        return result
