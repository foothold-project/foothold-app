"""임무 넘기기 (팀장 21:32 승인 · mai 21:38): 조종 끝내기의 셋째 고름. 정본 계약은 contracts MissionHandoverRequest.

POST /robots/{A}/mission/handover {to_robot_id: B, lease_id}
- 부르는 사람: A 의 지금 USER 조종권 주인 (lease_id 는 쥔 화면에만 간다) 이고 A · B 둘 다의 담당 또는 총괄.
- 넘길 것: A 가 지금 보고하는 실행 (끝나지 않음) 의 남은 지점. start_idx = 보고된 progress.done (끝낸 · 건너뛴 지점 수,
  에이전트가 차례로 센다). A 가 쥔 사진은 그 실행 · 지점 · 단계에 하나라 B 의 새 실행과 겹치지 않는다.
- 받는 로봇 B: 예약 실행이 시작할 수 있는 로봇 (Scheduler.unready) · 배터리 HANDOVER_MIN_BATTERY % 초과 · 지금 위치가
  A 실행의 층 · 지도 판과 같음. B 에 그 시나리오 판의 ACTIVE 배정이 없으면 POST /assignments 와 같은 규칙으로 만든다.
- 시작: 예약 실행의 시작 기계 (RUN 조종권 · STOP 확인 · run.start) 를 그대로 쓰고 run.start 에 start_from 을 싣는다.
  B 의 시작이 확인된 뒤에만 A 에 run.control return (충전 자리로) 을 보낸다. B 가 시작하지 못하면 A 는 PAUSED 인 채
  사람이 계속 쥔다 (사건 RUN_HANDOVER_FAILED).
- 시작된 B 의 RUN 조종권은 A3 넘김 (Realtime.handoffs) 과 같이 그 실행이 멈추거나 끝나면 돌아간다.
- 서버는 한 프로세스 (scheduler.py 와 같은 전제). 넘기기 상태는 메모리에만 있다: 서버가 다시 켜지면 시작 중이던 넘기기는
  사라지고 A 는 PAUSED 로 남는다.
- 실기 받는 로봇 (MS51 · 팀장 12/02 04:43): 관문 · 배정까지 같고 시작 기계에 넣지 않는다 (WAITING_START · wait_start true).
  사람이 POST .../mission/handover/{handover_id}/start 를 누르면 관문을 다시 보고 그때 시작한다. 시뮬 · 데모는 지금처럼 바로.
  KEEP_S 안에 누르지 않으면 FAILED START_TIMEOUT (A 는 PAUSED 인 채 사람이 쥠).
- GET .../mission/handover/{handover_id} (app-design 21:59): 사건이 오지 않았을 때 다시 묻는 길. PENDING · DONE · FAILED.
  끝난 넘기기는 KEEP_S (10 분) 동안만 둔다. 모르거나 (서버 재시작 · 10 분 지남 · 다른 로봇 길) 404 HANDOVER_UNKNOWN:
  웹은 「결과 모름」 으로 읽고 조종권을 놓지 않는다.
"""
import asyncio
from functools import partial
from uuid import UUID, uuid4, uuid5

from sqlalchemy import select

from apps.contracts import models as C
from .leases import LeaseError
from .models import Assignment, Robot, Run, Scenario, ScenarioVersion
from .runs import TERMINAL

NAMESPACE = UUID('0b7b0f3e-5a39-4c0e-8d3a-2f6c1e9a7d41')
BUSY = {'LEASE_HELD', 'RUN_ACTIVE', 'STOP_LATCHED', 'SAFETY_STOP'}
KEEP_S = 600  # a finished handover answers GET this long (s, realtime clock)


def records(rt, sched):
    """handover_id -> {info, state, return_code, reason, ended_at}; finished ones older than KEEP_S are dropped."""
    kept = sched.__dict__.setdefault('handover_records', {})
    for key, row in list(kept.items()):
        if row['state'] == 'WAITING_START' and rt.clock() - row['waiting_since'] > KEEP_S:
            row.update(state='FAILED', reason='START_TIMEOUT', ended_at=rt.clock())  # nobody pressed 시작: B never moved
            row.pop('begin', None)
        if row['ended_at'] is not None and rt.clock() - row['ended_at'] > KEEP_S:
            del kept[key]
    return kept


def install(app, DB, Identity, fail):
    def both(db, user, robot_id, other_id):
        robots = {r.id: r for r in db.scalars(select(Robot).where(Robot.org_id == user.org_id,
            Robot.id.in_([robot_id, other_id]), Robot.archived_at.is_(None)))}
        if len(robots) != 2:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        if user.role != 'ORG_ADMIN' and any(r.owner_user_id != user.id for r in robots.values()):
            fail(403, 'HANDOVER_FORBIDDEN', '두 로봇 모두의 담당만 임무를 넘길 수 있습니다.')
        return robots

    @app.get('/api/v1/robots/{robot_id}/mission/handover/{handover_id}', response_model=C.MissionHandoverStatus)
    async def handover_status(robot_id: UUID, handover_id: UUID, auth: Identity, db: DB):
        row = records(app.state.realtime, app.state.scheduler).get(handover_id)
        if row is None or row['info'].from_robot_id != robot_id:
            fail(404, 'HANDOVER_UNKNOWN', '이 넘기기의 결과를 알 수 없습니다.')
        await asyncio.to_thread(both, db, auth[0], robot_id, row['info'].to_robot_id)
        return C.MissionHandoverStatus(**row['info'].model_dump(), state=row['state'],
                                       return_code=row['return_code'], reason=row['reason'])

    @app.post('/api/v1/robots/{robot_id}/mission/handover', status_code=202, response_model=C.MissionHandover)
    async def handover(robot_id: UUID, body: C.MissionHandoverRequest, auth: Identity, db: DB):
        user = auth[0]
        rt, sched = app.state.realtime, app.state.scheduler
        if body.to_robot_id == robot_id:
            fail(422, 'HANDOVER_SELF', '자기 자신에게는 넘길 수 없습니다.')
        robots = await asyncio.to_thread(both, db, user, robot_id, body.to_robot_id)
        a, b = str(robot_id), str(body.to_robot_id)
        peer = rt.agents.get(a)
        reported = ((peer.state.get('reported_run') if peer is not None else None) or {})
        progress = reported.get('progress') or {}
        done, total = progress.get('done'), progress.get('total')
        def mission():
            run = None
            if reported.get('run_id') and reported.get('status') not in TERMINAL:
                run = db.scalar(select(Run).where(Run.org_id == user.org_id, Run.robot_id == robot_id,
                                                  Run.id == UUID(str(reported['run_id']))))
            return run, run and run.scenario_version_id and db.scalar(select(ScenarioVersion).where(
                ScenarioVersion.org_id == user.org_id, ScenarioVersion.id == run.scenario_version_id))
        run, version = await asyncio.to_thread(mission)
        holder = rt.arbiter.robot(a).holder
        if (holder is None or holder.holder_type != 'USER' or holder.actor is None
                or holder.actor.user != str(user.id) or holder.lease_id != str(body.lease_id)):
            fail(409, 'HANDOVER_NOT_CONTROLLER', '이 로봇의 지금 조종권으로만 넘길 수 있습니다.')
        if (not version or type(done) is not int or type(total) is not int or not 0 <= done < total
                or len(version.floor_ids) != 1 or len(version.map_version_ids) != 1):
            fail(409, 'HANDOVER_NO_MISSION', '넘길 임무 · 남은 지점이 없습니다.')
        known = records(rt, sched)
        if any(row['state'] in ('PENDING', 'WAITING_START') and row['info'].from_robot_id == robot_id for row in known.values()):
            fail(409, 'HANDOVER_NO_MISSION', '이 임무는 이미 넘기는 중입니다.', {'reason': 'HANDOVER_PENDING'})
        target_ready(rt, sched, b, run.floor_id, run.map_version_id, fail)
        wait = needs_start(robots[body.to_robot_id])
        handover_id, to_run = uuid4(), uuid4()
        home = C.ScreenRunControl(t='run.control', id=str(uuid5(NAMESPACE, 'return:' + str(handover_id))), robot=a,
            lease_id=holder.lease_id, run_id=reported['run_id'], screen_id=uuid5(NAMESPACE, 'screen:' + str(handover_id)),
            op='return')
        try:
            rt.send_run(a, holder.actor, home, enqueue=False)  # A's return gates now; nothing is queued yet
        except LeaseError as exc:
            fail(exc.status, exc.code, exc.message, exc.detail)
        # Left on the loop on purpose: from the gates through send_run and sched.begin is one loop
        # turn, so the target cannot change in between (an await here would break that).
        scenario = db.scalar(select(Scenario).where(Scenario.org_id == user.org_id, Scenario.id == version.scenario_id))
        assignment = db.scalar(select(Assignment).where(Assignment.org_id == user.org_id,
            Assignment.robot_id == body.to_robot_id, Assignment.scenario_version_id == version.id,
            Assignment.status == 'ACTIVE'))
        if assignment is None:
            from .assignments import add
            assignment = add(db, user, scenario, version, robots[body.to_robot_id], fail, '임무 넘기기')
        db.commit()
        info = C.MissionHandover(handover_id=handover_id, from_robot_id=robot_id, to_robot_id=body.to_robot_id,
            from_run_id=run.id, to_run_id=to_run, scenario_id=version.scenario_id, scenario_version=version.number,
            scenario_name=version.name, start_idx=done, points=total - done, wait_start=wait)
        item = dict(slot_id=handover_id, robot_id=b, run_id=to_run, user_id=user.id, assignment_id=assignment.id,
                    scenario_id=version.scenario_id, scenario_version=version.number, floor_id=version.floor_ids[0],
                    map_version_id=version.map_version_ids[0], start_from=done)
        row = dict(info=info, state='PENDING', return_code=None, reason=None, ended_at=None)
        go = partial(begin, rt, sched, item, partial(finish, rt, info, home, holder.actor, user.id, row), fail)
        if wait:
            row.update(state='WAITING_START', waiting_since=rt.clock(), begin=go,
                       floor=(run.floor_id, run.map_version_id))
        else:
            go()
        known[handover_id] = row
        return info

    @app.post('/api/v1/robots/{robot_id}/mission/handover/{handover_id}/start', status_code=202,
              response_model=C.MissionHandover)
    async def handover_start(robot_id: UUID, handover_id: UUID, body: C.MissionHandoverStart, auth: Identity, db: DB):
        """MS51: the person's 시작 for a real spare. Same gates as the request, checked again now."""
        user = auth[0]
        rt, sched = app.state.realtime, app.state.scheduler
        row = records(rt, sched).get(handover_id)
        if row is None or row['info'].from_robot_id != robot_id:
            fail(404, 'HANDOVER_UNKNOWN', '이 넘기기의 결과를 알 수 없습니다.')
        await asyncio.to_thread(both, db, user, robot_id, row['info'].to_robot_id)
        if row['state'] != 'WAITING_START':  # re-read after the await: one press starts it
            fail(409, 'HANDOVER_NOT_WAITING', '시작을 기다리는 넘기기가 아닙니다.', {'state': row['state']})
        holder = rt.arbiter.robot(str(robot_id)).holder
        if (holder is None or holder.holder_type != 'USER' or holder.actor is None
                or holder.actor.user != str(user.id) or holder.lease_id != str(body.lease_id)):
            fail(409, 'HANDOVER_NOT_CONTROLLER', '이 로봇의 지금 조종권으로만 넘길 수 있습니다.')
        target_ready(rt, sched, str(row['info'].to_robot_id), *row['floor'], fail)
        row['begin']()
        row['state'] = 'PENDING'
        row.pop('begin')
        return row['info']


def needs_start(robot):
    """MS51 (팀장 12/02 04:43): a real spare waits for a person's 시작; a simulation · demo robot starts at once."""
    return robot.simulation is not True


def target_ready(rt, sched, b, floor_id, map_version_id, fail):
    """The receiving robot's gates (request and 시작 alike): a slot could start on it, battery, same floor · map."""
    blocked = sched.unready(b)
    if blocked is not None:
        code = blocked[1]
        if code == 'ROBOT_OFFLINE':
            fail(409, 'HANDOVER_TARGET_OFFLINE', '받을 로봇이 연결되어 있지 않습니다.')
        if code == 'SERVER_BUSY':
            fail(503, 'SERVER_BUSY', '잠시 뒤 다시 시도하세요.')
        fail(409, 'HANDOVER_TARGET_BUSY', '받을 로봇이 대기 중이 아닙니다.',
             {'reason': code if code in BUSY else 'REAL_ROBOT_DISABLED'})
    target = rt.agents[b]
    battery = (target.state.get('battery') or {}).get('soc')
    if battery is None or battery <= C.HANDOVER_MIN_BATTERY:
        fail(409, 'HANDOVER_TARGET_BATTERY', f'받을 로봇의 배터리가 {C.HANDOVER_MIN_BATTERY} % 를 넘어야 합니다.',
             {'battery_pct': battery})
    location = target.state.get('location') or {}
    if (str(location.get('floor_id')), str(location.get('map_version_id'))) != (str(floor_id), str(map_version_id)):
        fail(409, 'HANDOVER_TARGET_MAP', '받을 로봇이 같은 층 · 지도에 있지 않습니다.')


def begin(rt, sched, item, done, fail):
    [(_, state, code)] = sched.begin(item, sched.clock())
    if state != 'STARTING':  # the robot changed since the gate above (same loop turn: not expected)
        fail(409, 'HANDOVER_TARGET_BUSY', '받을 로봇이 대기 중이 아닙니다.', {'reason': code})
    sched.handovers[item['slot_id']] = done


def event(rt, rid, code, user_id, data):
    rt.apply([rt.arbiter.effect('audit', rid, op=code, user_id=str(user_id) if user_id else None, data=data)])


def keep_target_run(rt, rid, run_id):
    holder = rt.arbiter.robot(rid).holder
    rt.scheduled_runs.pop(rid, None)
    if holder is not None and holder.holder_type == 'RUN':
        rt.__dict__.setdefault('handoffs', {})[rid] = (str(run_id), holder.lease_id)


def finish(rt, info, home, actor, user_id, row, state, code):
    """B's start machine ended. STARTED: B's RUN lease follows its run (A3 handoffs), then A goes home."""
    a, b = str(info.from_robot_id), str(info.to_robot_id)
    data = info.model_dump(mode='json')
    row['ended_at'] = rt.clock()
    if state != 'STARTED':
        row.update(state='FAILED', reason=code)
        event(rt, a, 'RUN_HANDOVER_FAILED', user_id, {**data, 'reason': code})
        return
    keep_target_run(rt, b, info.to_run_id)
    returned = None
    try:
        rt.send_run(a, actor, home)
    except LeaseError as exc:
        returned = exc.code  # the person let go or moved meanwhile: A stays as it is (paused or theirs)
    data['return_code'] = returned
    row.update(state='DONE', return_code=returned)
    event(rt, a, 'RUN_HANDOVER', user_id, data)
    event(rt, b, 'RUN_HANDOVER_RECEIVED', user_id, data)
