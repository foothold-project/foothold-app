"""로봇 일정 칸 · 기간 가용 · 시나리오 예상 시간 (app-design-lx 11/28 합의).

권한은 배정과 같다: 조직 사용자는 모두 읽고, 바꾸기는 총괄 또는 그 로봇 담당만 한다.
겹침 검사는 로봇 행을 배타 잠금한 뒤에 하므로 같은 로봇에 동시에 넣어도 하나만 들어간다.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Body, Query
from sqlalchemy import select
from apps.contracts import models as C
from . import idempotency
from .event_messages import render
from .robots import live_state, robot_objects
from .models import (Assignment, Building, Event, Floor, MapVersion, MissionVersion, Organization, Robot, Scenario,
                     ScenarioVersion, ScheduleSlot, now)
from .zones import location_zone


def robot_gait(db, robot):
    """Robot default gait, then (simulation only) the org sim_default_gait (B5 12/02), then DEFAULT_GAIT start (팀장 12/02 14:52)."""
    if robot.default_gait is not None:
        return robot.default_gait
    if robot.simulation:
        return C.OrgSettings.from_stored(db.get(Organization, robot.org_id).settings).sim_default_gait
    return DEFAULT_GAIT

# 미실측 추정 표. 실기 · 시뮬에서 잰 값이 아니다. 잰 값이 생기기 전까지 estimate_source 는
# 항상 TABLE_UNMEASURED 다. 값을 바꿀 때는 이 표 한 곳만 고친다.
#   speed_mps: 직선 경로 평균 걷기 속도 (m/s)
#   battery_pct_per_min: 걷기 · 할 일 시간 전체에 같은 비율로 빼는 배터리 소모 (%/분)
GAIT_TABLE_UNMEASURED = {
    'classic': {'speed_mps': 0.4, 'battery_pct_per_min': 0.8},
    'sport': {'speed_mps': 0.8, 'battery_pct_per_min': 1.0},
    'start': {'speed_mps': 0.5, 'battery_pct_per_min': 0.9},
    'ame2': {'speed_mps': 0.5, 'battery_pct_per_min': 0.9},
}
# 시간 값이 없는 할 일의 미실측 고정 시간 (초). WAIT · SENSOR_LOG 는 임무에 적힌 초를 쓴다.
TASK_TABLE_UNMEASURED = {'PHOTO': 5.0, 'OPERATOR_CONFIRM': 30.0, 'GAIT_SWITCH': 18.0}   # 걷기 모드: 서서 0.3 분 (설계 가정)

LABELS = {'BATTERY_SWAP': '배터리 교체', 'MAINTENANCE': '정비'}


def slot_gait(db, row, robots=None):
    """(gait the slot walks, chosen): the slot's own gait, else the robot default now (robot_gait). No scenario = no walk.
    robots: 한 응답 안의 로봇 id → 기본 걷기 모드 기억 (PERF-8830-1447: 하루 892 칸마다 조직 설정을 다시 풀던 것)."""
    if row.gait is not None:
        return row.gait, True
    if row.scenario_id is None:
        return None, False
    if robots is not None and row.robot_id in robots:
        return robots[row.robot_id], False
    robot = db.get(Robot, row.robot_id)
    gait = robot_gait(db, robot) if robot is not None else DEFAULT_GAIT
    if robots is not None:
        robots[row.robot_id] = gait
    return gait, False


def slot_object(db, row, robots=None):
    gait, chosen = slot_gait(db, row, robots)
    return C.ScheduleSlot(id=row.id, robot_id=row.robot_id, scenario_id=row.scenario_id,
        scenario_version=row.scenario_version, gait=gait, gait_chosen=chosen, start=row.start_at, end=row.end_at,
        kind=row.kind, assignment_id=row.assignment_id, memo=row.memo, busy_label=row.busy_label,
        created_by=row.created_by, created_at=row.created_at,
        run_state=row.run_state, run_id=row.run_id, run_code=row.run_code, confirmed_by=row.confirmed_by)


def require_not_run(row, fail):
    if row.run_state is not None:
        fail(409, 'SCHEDULE_SLOT_RUN', '예약 실행이 이미 걸린 일정은 바꾸거나 지울 수 없습니다.')


def record(db, user, row, code, **extra):
    db.add(render(db, Event(org_id=user.org_id, category='RUN', code=code, user_id=user.id,
        robot_id=row.robot_id, data={**extra, 'slot_id': str(row.id), 'kind': row.kind,
            'start': row.start_at.astimezone(timezone.utc).isoformat(),
            'end': row.end_at.astimezone(timezone.utc).isoformat(),
            'scenario_id': str(row.scenario_id) if row.scenario_id else None,
            'scenario_version': row.scenario_version})))


def lock_robots(db, user, ids, fail, *, creating):
    # 여러 로봇은 id 순서로 잠가 교착을 막는다. 권한 판단은 배정의 robot_for_write 와 같다.
    robots = {}
    for robot_id in sorted(set(ids), key=str):
        query = select(Robot).where(Robot.org_id == user.org_id, Robot.id == robot_id)
        if creating:
            query = query.where(Robot.archived_at.is_(None))
        robot = db.scalar(query.with_for_update())
        if robot is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        if user.role != 'ORG_ADMIN' and robot.owner_user_id != user.id:
            fail(403, 'FORBIDDEN', '담당 로봇의 일정만 바꿀 수 있습니다.')
        robots[robot_id] = robot
    return robots


# 걷기 모드 계약 (#525): ame2 는 로봇에 student 모델이 있어야 「준비됨」 (팀장 11/30 16:10, 에이전트와 같은 규칙).
# 모델 자리 · 꼴 검사는 로봇 쪽 (foothold_agent/policy/ame2.py) 이 하고, 준비되면 GaitState.available 에 ame2 를 넣는다.
# 서버는 그 보고만 믿는다: 연결 중인 로봇이 ame2 를 알릴 때만 확정 칸, 아니면 (모델 없음 · 꼴 다름 · 연결 없음) 초안만.
GAITS_NEED_MODEL = frozenset({'ame2'})
# 로봇 기본 걷기 (default_gait) 가 비었을 때 임무가 쓰는 걷기 (팀장 12/02 14:52). 웹도 null 을 START 로 보인다.
DEFAULT_GAIT = 'start'
AME2_NOT_READY_TEXT = 'AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.'


def require_gait_ready(kind, gait, fail, realtime, robot_id):
    if kind != 'CONFIRMED' or gait not in GAITS_NEED_MODEL:
        return
    _, state = live_state(realtime, str(robot_id))
    if gait not in ((state.get('gait') or {}).get('available') or ()):
        # 문구는 한 글자도 바꾸지 않는다 (app-lx 11/30 16:31: 웹이 그대로 보여 주고 영어 사전도 이 글자로 짝짓는다).
        # 에이전트 foothold_agent/policy/ame2.py NOT_READY_TEXT 와 같은 글자.
        fail(409, 'GAIT_NOT_READY', AME2_NOT_READY_TEXT)


def overlapping(db, org_id, robot_id, start, end, exclude=None):
    query = select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot_id,
        ScheduleSlot.start_at < end, ScheduleSlot.end_at > start)
    if exclude is not None:
        query = query.where(ScheduleSlot.id != exclude)
    return list(db.scalars(query.order_by(ScheduleSlot.start_at, ScheduleSlot.id)))


def require_free(db, org_id, robot_id, start, end, fail, exclude=None):
    rows = overlapping(db, org_id, robot_id, start, end, exclude)
    if rows:
        fail(409, 'SCHEDULE_CONFLICT', '같은 로봇의 다른 일정과 겹칩니다.',
             {'slot_ids': [str(row.id) for row in rows]})


def scenario_version(db, user, scenario_id, number, fail):
    scenario = db.scalar(select(Scenario).where(Scenario.org_id == user.org_id, Scenario.id == scenario_id))
    if scenario is None or scenario.sim_history:
        fail(404, 'NOT_FOUND', '시나리오를 찾을 수 없습니다.')
    version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == user.org_id,
        ScenarioVersion.scenario_id == scenario.id,
        ScenarioVersion.number == (number if number is not None else scenario.latest_version)))
    if version is None:
        fail(404, 'NOT_FOUND', '시나리오 판을 찾을 수 없습니다.')
    return scenario, version


def task_seconds(db, org_id, version, fail):
    total = 0.0
    for point in version.waypoints:
        mission = db.scalar(select(MissionVersion).where(MissionVersion.org_id == org_id,
            MissionVersion.mission_id == UUID(str(point['mission_id'])),
            MissionVersion.number == point['mission_version']))
        if mission is None:
            fail(422, 'PLAN_UNAVAILABLE', '고정 임무 판을 찾을 수 없습니다.')
        for step in mission.steps:
            params = step.get('params') or {}
            if step['action'] == 'WAIT':
                # 지점의 wait_s 가 임무의 대기 초를 덮는다 (runs.py 와 같은 규칙).
                total += point.get('wait_s') or params.get('seconds', C.WaitParams().seconds)
            elif step['action'] == 'SENSOR_LOG':
                total += params.get('seconds', C.SensorLogParams().seconds)
            elif step['action'] == 'GAS_MEASURE':
                total += params.get('seconds', C.GasMeasureParams().seconds)
            else:
                total += TASK_TABLE_UNMEASURED[step['action']]
    return total


def zone_of(tz, fail):
    try:
        return ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        fail(400, 'VALIDATION', '시간대 이름을 확인하세요.')


WEEKDAYS = ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')


def wall_to_utc(naive, zone, *, latest):
    """현장 벽시계 시각 → UTC. 서머타임 규칙 (Codex 3447b19b P2):
    없는 시각 (봄 건너뜀) 은 전환 순간 (그 뒤 첫 시각), 겹치는 시각 (가을 되풀이) 은 시작이면 먼저 오는 쪽,
    끝이면 나중 쪽을 쓴다. 그래서 구간은 뒤집히지 않고, 되풀이되는 시간은 두 번 다 덮는다."""
    fold0 = naive.replace(tzinfo=zone, fold=0).astimezone(timezone.utc)
    fold1 = naive.replace(tzinfo=zone, fold=1).astimezone(timezone.utc)
    real = [t for t in (fold0, fold1) if t.astimezone(zone).replace(tzinfo=None) == naive]
    if real:
        return max(real) if latest else min(real)
    # 없는 시각: 두 해석 사이에서 벽시계가 naive 를 처음 넘는 분 (실제 전환은 분 단위).
    t = min(fold0, fold1)
    while t.astimezone(zone).replace(tzinfo=None) < naive:
        t += timedelta(minutes=1)
    return t


def busy_overlaps(busy_hours, start, end, zone):
    """현장 혼잡 시간 (요일 · 벽시계 HH:MM, OrgSettings.busy_hours) 중 [start, end] 와 겹치는 구간을 UTC 로.

    벽시계는 그 시간대의 날짜마다 다시 세워 서머타임 날도 그날의 시각을 쓴다. 겹침은 닫힌 구간
    (끝이 혼잡 시작과 같으면 겹침) 이다: 예상 끝이 혼잡 시작에 닿는 것도 알린다."""
    result = []
    day = start.astimezone(zone).date() - timedelta(days=1)
    last = end.astimezone(zone).date()
    while day <= last:
        for item in busy_hours:
            if WEEKDAYS[day.weekday()] != item.day:
                continue
            (sh, sm), (eh, em) = (map(int, item.start.split(':')), map(int, item.end.split(':')))
            lo = wall_to_utc(datetime(day.year, day.month, day.day, sh, sm), zone, latest=False)
            hi = wall_to_utc(datetime(day.year, day.month, day.day, eh, em), zone, latest=True)
            if lo >= hi:
                continue  # 구간 전체가 서머타임으로 없는 시각인 날
            if lo <= end and hi >= start:
                result.append(C.BusyOverlap(label=item.label, start=lo, end=hi))
        day += timedelta(days=1)
    return sorted(result, key=lambda o: (o.start, o.end, o.label))


def active_slot(rows, run):
    """가용 한 줄의 칸: rows = 지금 겹치는 (칸, 이름) 을 끝 시각 순으로. 진행 중 실행 (run) 이 있으면 그 실행의 칸,
    없으면 정비 · 배터리 교체가 아닌 칸 중 끝이 가장 늦은 것, 그것도 없으면 (None, 시나리오 이름).
    실행이 없으면 예전처럼 끝이 가장 늦은 칸. 다만 끝난 칸 (DONE · FAILED · SKIPPED · MISSED) 은 살아 있는 칸이 있으면
    고르지 않는다 (격리 12/05 15:50: 실패로 끝난 순찰 칸 17:09 끝이 근무 자리 점검 칸 16:50 을 가려 관제에 «대기»)."""
    if run is None:
        live = [r for r in rows if getattr(r[0], 'run_state', None) in (None, 'STARTING', 'STARTED')]
        return (live or rows)[-1] if rows else (None, None)
    mine = [r for r in rows if r[0].run_id is not None and str(r[0].run_id) == str(run.id)]
    plain = [r for r in rows if r[0].kind not in ('MAINTENANCE', 'BATTERY_SWAP')]
    return (mine or plain or [(None, run.scenario_name)])[-1]


def day_range(day, tz, fail):
    zone = zone_of(tz, fail)
    start = datetime(day.year, day.month, day.day, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), datetime.min.time(), tzinfo=zone)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def install(app, DB, Identity, fail):
    @app.get('/api/v1/schedule', response_model=C.ScheduleDay)
    def day_view(auth: Identity, db: DB, day: date | None = None,
                 tz: Annotated[str, Query(min_length=1, max_length=64)] = 'Asia/Seoul',
                 robot_id: UUID | None = None):
        # day 생략 = 그 시간대의 오늘 (「오늘 일정」, 11/29 D18). robot_id 를 주면 그 로봇 칸만.
        if day is None:
            day = now().astimezone(zone_of(tz, fail)).date()
        start, end = day_range(day, tz, fail)
        query = select(ScheduleSlot).where(ScheduleSlot.org_id == auth[0].org_id,
            ScheduleSlot.sim_history.is_(False), ScheduleSlot.start_at < end, ScheduleSlot.end_at > start)
        if robot_id is not None:
            query = query.where(ScheduleSlot.robot_id == robot_id)
        rows, robots = db.scalars(query.order_by(ScheduleSlot.start_at, ScheduleSlot.robot_id, ScheduleSlot.id)), {}
        return C.ScheduleDay(day=day, tz=tz, slots=[slot_object(db, row, robots) for row in rows])

    @app.post('/api/v1/schedule/slots', response_model=C.ScheduleSlot, status_code=201)
    def create(body: C.ScheduleSlotCreate, auth: Identity, db: DB, idempotency_key: idempotency.KeyHeader = None):
        return add_slot(body, auth[0], db, idempotency_key, duty=False)

    @app.post('/api/v1/schedule/duty-slots', response_model=C.ScheduleSlot, status_code=201)
    def create_duty(body: C.ScheduleSlotCreate, auth: Identity, db: DB, idempotency_key: idempotency.KeyHeader = None):
        # 근무조 순찰 칸 (12/03 재검토 1 · 조정 승인): 관리자가 근무조 편성 도구 (register_v3 · duty_fill) 로 일부러 부르는 길.
        # 이 길로 만든 칸만 schedule_slots.duty 가 참이고, 그 실행만 운영자 확인 무응답을 「확인 없음」 으로 넘긴다.
        # 메모 · 화면 ID 로는 정해지지 않는다. 실기는 받지 않는다 (무응답 넘기기는 시뮬 순찰 전용).
        user = auth[0]
        if user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '근무조 순찰 칸은 관리자만 만들 수 있습니다.')
        if body.kind != 'CONFIRMED' or body.scenario_id is None or body.assignment_id is None:
            fail(422, 'VALIDATION', '근무조 순찰 칸은 시나리오와 배정이 있는 확정 칸만 됩니다.')
        robot = db.scalar(select(Robot).where(Robot.org_id == user.org_id, Robot.id == body.robot_id))
        if robot is not None and robot.simulation is not True:
            fail(422, 'DUTY_SIM_ONLY', '근무조 순찰 칸은 시뮬 로봇에만 만들 수 있습니다.')
        if robot is not None and robot.shift_crew is None:
            fail(422, 'DUTY_NO_CREW', '근무조가 없는 로봇입니다.')
        return add_slot(body, user, db, idempotency_key, duty=True)

    @app.get('/api/v1/schedule/duty-slots/{slot_id}/duty')
    def read_duty(slot_id: UUID, auth: Identity, db: DB):
        # 표지를 바꾸기 전에 지금 값을 읽는다 (12/03 6 차 반려 2): 편성 도구가 이미 true 인 칸에 표지 요청을 보내지 않게.
        # 일반 일정 응답 (ScheduleSlot) 에는 duty 를 넣지 않는다 (재검토 1). 표지 길과 같은 관리자 전용.
        user = auth[0]
        if user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '근무조 순찰 칸은 관리자만 볼 수 있습니다.')
        row = find(db, user, slot_id)
        return dict(id=str(row.id), duty=row.duty)

    @app.post('/api/v1/schedule/duty-slots/{slot_id}/duty')
    def mark_duty(slot_id: UUID, auth: Identity, db: DB, duty: Annotated[bool, Body(embed=True)] = True,
                  request_id: Annotated[UUID | None, Body(embed=True)] = None,
                  undo: Annotated[UUID | None, Body(embed=True)] = None):
        # request_id: 이 표지 요청의 id (감사 data.request_id 로 남는다). undo: 되돌리기는 그 id 의 요청이 바꾼 표지가
        # 지금도 마지막 표지 변경일 때만 (12/03 7 차 반려 2: 응답을 잃은 뒤 롤백이 다른 관리자가 켠 표지를 지웠다).
        # 이미 있는 칸의 근무조 표지 (12/03 4 차 반려 d): 이주 전에 만든 v3 칸 (duty false) 을 편성 도구가 제자리에서
        # 고친다. 만들기 길과 같은 관리자 전용 · 같은 조건 (조가 있는 시뮬 로봇의 시나리오 · 배정 있는 확정 칸) 이고,
        # 시작하지 않은 칸만. 메모로 정하지 않는다: 관리자가 칸 id 를 골라 부르는 것이 출처다. duty false 는 되돌리기.
        user = auth[0]
        if user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '근무조 순찰 칸은 관리자만 정할 수 있습니다.')
        original = find(db, user, slot_id)
        robot = lock_robots(db, user, [original.robot_id], fail, creating=False)[original.robot_id]
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == user.org_id,
            ScheduleSlot.id == slot_id).with_for_update().execution_options(populate_existing=True))
        if row is None or row.robot_id != original.robot_id:
            fail(409, 'VERSION_CONFLICT', '일정이 바뀌었습니다. 다시 불러오세요.')
        require_not_run(row, fail)
        if duty and (row.kind != 'CONFIRMED' or row.scenario_id is None or row.assignment_id is None or row.sim_history):
            fail(422, 'VALIDATION', '근무조 순찰 칸은 시나리오와 배정이 있는 확정 칸만 됩니다.')
        if duty and (robot.simulation is not True or robot.shift_crew is None):
            fail(422, 'DUTY_SIM_ONLY', '근무조 순찰 칸은 근무조가 있는 시뮬 로봇에만 만들 수 있습니다.')
        if undo is not None:
            if duty:
                fail(422, 'VALIDATION', '되돌리기는 duty false 만 됩니다.')
            last = db.scalar(select(Event).where(Event.org_id == user.org_id, Event.code == 'SCHEDULE_SLOT_UPDATED',
                Event.data['slot_id'].astext == str(row.id), Event.data.has_key('duty'))
                .order_by(Event.at.desc(), Event.id.desc()).limit(1))
            mine = (last is not None and last.data.get('request_id') == str(undo) and last.data.get('duty') is True)
            if not mine or row.duty is not True:
                return dict(id=str(row.id), duty=row.duty, changed=False)  # 내가 바꾼 것이 아니거나 이미 다른 변경 뒤
        changed = row.duty is not duty
        if changed:
            row.duty = duty
            db.flush()
            record(db, user, row, 'SCHEDULE_SLOT_UPDATED', duty=duty,
                   **({'request_id': str(request_id)} if request_id is not None else {}))
        return dict(id=str(row.id), duty=row.duty, changed=changed)

    def add_slot(body, user, db, idempotency_key, *, duty):
        receipt, replay = idempotency.begin(db, user, idempotency_key,
                                            'POST /schedule/duty-slots' if duty else 'POST /schedule/slots', body, fail)
        if replay is not None:
            return replay
        if body.scenario_id is not None:
            scenario, _ = scenario_version(db, user, body.scenario_id, body.scenario_version, fail)
            if scenario.archived_at is not None:
                fail(422, 'SCENARIO_ARCHIVED', '보관된 시나리오는 일정에 넣을 수 없습니다.')
        if body.assignment_id is not None and db.scalar(select(Assignment.id).where(
                Assignment.org_id == user.org_id, Assignment.id == body.assignment_id)) is None:
            fail(404, 'NOT_FOUND', '배정을 찾을 수 없습니다.')
        robot = lock_robots(db, user, [body.robot_id], fail, creating=True)[body.robot_id]
        if duty and (robot.simulation is not True or robot.shift_crew is None):  # 잠근 뒤 다시 (그 사이 바뀐 로봇)
            fail(422, 'DUTY_SIM_ONLY', '근무조 순찰 칸은 근무조가 있는 시뮬 로봇에만 만들 수 있습니다.')
        # gait 생략이면 칸에는 비워 두고 (null) 시작할 때 로봇 기본 걷기 (로봇 설정, 11/29 D22) 를 쓴다 (scheduler.claim_due ·
        # shift 대신 맡기). 그래야 칸을 깐 뒤 로봇 설정을 AME-2 로 바꿔도 다음 칸부터 그 모드로 걷는다 (팀장 12/04 04:23).
        # 사람이 칸에 고른 gait 는 그대로 이긴다. 로봇 기본도 없으면 START (팀장 12/02 14:52), 시뮬은 조직 sim_default_gait (robot_gait).
        gait = body.gait if 'gait' in body.model_fields_set else None
        require_gait_ready(body.kind, gait or (robot_gait(db, robot) if body.scenario_id is not None else None),
                           fail, app.state.realtime, body.robot_id)
        require_free(db, user.org_id, body.robot_id, body.start, body.end, fail)
        row = ScheduleSlot(org_id=user.org_id, robot_id=body.robot_id, scenario_id=body.scenario_id,
            scenario_version=body.scenario_version, gait=gait, start_at=body.start, end_at=body.end,
            kind=body.kind, assignment_id=body.assignment_id, memo=body.memo, busy_label=body.busy_label, created_by=user.id,
            confirmed_by=user.id if body.kind == 'CONFIRMED' else None, duty=duty)
        db.add(row)
        db.flush()
        record(db, user, row, 'SCHEDULE_DUTY_SLOT_CREATED' if duty else 'SCHEDULE_SLOT_CREATED')
        db.flush()
        return idempotency.finish(receipt, slot_object(db, row))

    def find(db, user, slot_id):
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == user.org_id, ScheduleSlot.id == slot_id))
        if row is None:
            fail(404, 'NOT_FOUND', '일정을 찾을 수 없습니다.')
        return row

    @app.patch('/api/v1/schedule/slots/{slot_id}', response_model=C.ScheduleSlot)
    def patch(slot_id: UUID, body: C.ScheduleSlotPatch, auth: Identity, db: DB):
        user = auth[0]
        values = body.model_dump(exclude_unset=True)
        original = find(db, user, slot_id)
        target = values.get('robot_id', original.robot_id)
        # 옮기기는 원래 로봇과 새 로봇 둘 다 바꿀 권한이 있어야 한다. 두 로봇은 한 번에 id 순서로 잠근다.
        robots = lock_robots(db, user, [original.robot_id, target], fail, creating=False)
        if robots[target].archived_at is not None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == user.org_id,
            ScheduleSlot.id == slot_id).with_for_update().execution_options(populate_existing=True))
        if row is None:
            fail(404, 'NOT_FOUND', '일정을 찾을 수 없습니다.')
        if row.robot_id != original.robot_id:
            fail(409, 'VERSION_CONFLICT', '일정이 다른 로봇으로 옮겨졌습니다. 다시 불러오세요.')
        require_not_run(row, fail)
        start, end = values.get('start', row.start_at), values.get('end', row.end_at)
        kind = values.get('kind', row.kind)
        if end <= start:
            fail(400, 'VALIDATION', '끝 시각은 시작 시각보다 뒤여야 합니다.')
        if row.scenario_id is None and kind not in C.SCENARIOLESS_KINDS:
            fail(400, 'VALIDATION', '시나리오 없는 일정은 배터리 교체 · 정비만 됩니다.')
        walk = values.get('gait', row.gait)   # null = 시작 때 그 로봇의 기본 걷기 (옮긴 로봇이면 옮긴 로봇의 것)
        require_gait_ready(kind, walk or (robot_gait(db, robots[target]) if row.scenario_id is not None else None),
                           fail, app.state.realtime, target)
        require_free(db, user.org_id, target, start, end, fail, exclude=row.id)
        if 'assignment_id' in values:   # 임무 넘기기 (X9): 받는 로봇의 같은 시나리오 · 판 ACTIVE 배정만
            given = db.scalar(select(Assignment).where(Assignment.org_id == user.org_id,
                Assignment.id == values['assignment_id']).with_for_update(read=True))
            version = db.get(ScenarioVersion, given.scenario_version_id) if given is not None and given.scenario_version_id else None
            if (given is None or given.status != 'ACTIVE' or given.robot_id != target or version is None
                    or version.scenario_id != row.scenario_id or version.number != row.scenario_version):
                fail(422, 'VALIDATION', '받는 로봇의 같은 임무 · 같은 판 배정이어야 합니다.')
            row.assignment_id = given.id
        if kind != row.kind:  # who confirmed is who pre-pressed unlock (simulation scheduled run)
            row.confirmed_by = user.id if kind == 'CONFIRMED' else None
        if target != row.robot_id or kind != 'CONFIRMED':
            row.duty = False  # 다른 로봇 · 다른 종류로 바꾼 칸은 더는 근무조 순찰 칸이 아니다
        row.robot_id, row.start_at, row.end_at, row.kind = target, start, end, kind
        if 'gait' in values:
            row.gait = values['gait']
        if 'busy_label' in values:
            row.busy_label = values['busy_label']
        db.flush()
        record(db, user, row, 'SCHEDULE_SLOT_UPDATED')
        return slot_object(db, row)

    @app.delete('/api/v1/schedule/slots/{slot_id}', status_code=204)
    def remove(slot_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        original = find(db, user, slot_id)
        lock_robots(db, user, [original.robot_id], fail, creating=False)
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == user.org_id,
            ScheduleSlot.id == slot_id).with_for_update().execution_options(populate_existing=True))
        if row is None:
            return
        if row.robot_id != original.robot_id:
            fail(409, 'VERSION_CONFLICT', '일정이 다른 로봇으로 옮겨졌습니다. 다시 불러오세요.')
        require_not_run(row, fail)
        record(db, user, row, 'SCHEDULE_SLOT_DELETED')
        db.delete(row)

    def labels(db, org_id, rows):
        keys = {(r.scenario_id, r.scenario_version) for r in rows if r.scenario_id}
        names = {}
        if keys:
            for version in db.scalars(select(ScenarioVersion).where(ScenarioVersion.org_id == org_id,
                    ScenarioVersion.scenario_id.in_({k[0] for k in keys}))):
                names[(version.scenario_id, version.number)] = version.name
        return {r.id: r.busy_label or LABELS.get(r.kind) or names.get((r.scenario_id, r.scenario_version)) for r in rows}

    def world_key(world):
        # custom/<지형 id> 는 지형마다 다른 세계 (지형 증명이 그 지형 층만 받음) · 나머지는 앞 이름 (site_factory/... = site_factory)
        world = world or ''
        return world if world.startswith('custom/') else world.partition('/')[0]

    def sim_worlds_on_floor(db, org_id, floor_id):
        """이 층에 그린 임무를 돌릴 수 있는 시뮬 세계: 그 층 건물의 세계 + 현장 지도 짝(ui1_factory 승인 판 ↔ 시뮬 판).
        모르는 층이면 None (거르지 않음)."""
        from .ui1_factory import FIELD, registered_yards
        row = db.execute(select(Building.sim_world_id).join(Floor, (Floor.building_id == Building.id)
            & (Floor.org_id == Building.org_id)).where(Floor.org_id == org_id, Floor.id == floor_id)).first()
        if row is None:
            return None
        worlds = {world_key(row[0])} if row[0] else set()
        for world in FIELD:
            pair = registered_yards(db, org_id, world)
            if pair is not None and floor_id in (pair[0].floor_id, pair[1].floor_id):
                worlds.add(world)
        return worlds

    def floor_labels(db, org_id, floor_ids):
        if not floor_ids:
            return {}
        return {floor_id: building + ' · ' + floor for floor_id, floor, building in db.execute(
            select(Floor.id, Floor.name, Building.name).join(Building, (Building.id == Floor.building_id)
                & (Building.org_id == Floor.org_id)).where(Floor.org_id == org_id, Floor.id.in_(floor_ids)))}

    @app.get('/api/v1/robots/availability', response_model=C.RobotAvailabilityList)
    def availability(auth: Identity, db: DB, start: Annotated[C.UTCDateTime, Query()],
                     end: Annotated[C.UTCDateTime, Query()], floor_id: Annotated[UUID | None, Query()] = None):
        user = auth[0]
        if end <= start:
            fail(400, 'VALIDATION', '끝 시각은 시작 시각보다 뒤여야 합니다.')
        robots = list(db.scalars(select(Robot).where(Robot.org_id == user.org_id,
            Robot.archived_at.is_(None), Robot.sim_rehearsal_at.is_(None)).order_by(Robot.name, Robot.id)))   # 임시 예행 로봇은 일정에 안 보임
        # 임무 층(floor_id)을 주면 그 지도를 돌릴 수 없는 다른 세계의 시뮬 로봇은 뺀다 (팀장 12/06 18:47 img3:
        # 지붕 세계 K-03 이 1 층 임무 후보로 떠서 「지금 시작」 이 MAP_PROOF_UNAVAILABLE 로 거절됨).
        worlds = sim_worlds_on_floor(db, user.org_id, floor_id) if floor_id else None
        # 짝 지도 없는 층(빈 집합)은 시뮬을 모두 뺌 · 다른 custom/ 지형 시뮬도 뺌 (Codex 20:25 img3 · X14: 증명에서 422)
        if worlds is not None:
            robots = [r for r in robots if not r.simulation or world_key(r.sim_world_id) in worlds]
        # 연결 · 배터리 · 위치는 로봇 요약과 같은 가림 규칙을 따른다 (담당 아닌 운영자는 모름).
        summaries = {s.id: s for s in robot_objects(db, robots, user, app.state.realtime)}
        busy = {}
        if robots:
            rows = list(db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == user.org_id,
                ScheduleSlot.robot_id.in_([r.id for r in robots]), ScheduleSlot.start_at < end,
                ScheduleSlot.end_at > start).order_by(ScheduleSlot.end_at, ScheduleSlot.id)))
            names = labels(db, user.org_id, rows)
            for row in rows:  # 끝 시각 순: 마지막이 끝이 가장 늦은 칸
                busy.setdefault(row.robot_id, []).append((row, names[row.id]))
        places = floor_labels(db, user.org_id, {s.location.floor_id for s in summaries.values()
                                                if s.location and s.location.floor_id})
        # Named zone the robot stands in (smallest area, then id; any type), else building · floor.
        # The pose's map version, or its floor's approved version when the robot did not say.
        approved = dict(db.execute(select(Floor.id, Floor.approved_version_id).where(Floor.org_id == user.org_id,
            Floor.id.in_(places))).all()) if places else {}
        version_of = lambda location: location.map_version_id or approved.get(location.floor_id)
        versions = {version_of(s.location) for s in summaries.values() if s.location} - {None}
        zones = {v.id: v.features.get('zones', []) for v in db.scalars(select(MapVersion).where(
            MapVersion.org_id == user.org_id, MapVersion.id.in_(versions)))} if versions else {}
        def place(location):
            if location is None:
                return None
            if location.x is not None and location.y is not None and version_of(location) in zones:
                zone = location_zone(zones[version_of(location)], location.x, location.y)
                if zone is not None:
                    return zone['name']
            return places.get(location.floor_id)
        items = []
        sched = app.state.scheduler
        charge_now = sched.clock()
        for robot in robots:
            summary = summaries[robot.id]
            slot, label = active_slot(busy.get(robot.id, []), summary.current_run)
            running = summary.current_run is not None
            # 겹치는 일정이 먼저다. 정비 칸은 MAINTENANCE, 그 밖의 칸 (배터리 교체 포함) 은 BUSY.
            # CHARGING 은 데모 로봇 (시뮬 · Robot.demo) 의 배터리 교체 칸에만 낸다 (팀장 11/29 00:33 「데모 1 대 충전 중」):
            # 데모 하루 일과의 충전 구간을 일정 칸으로 정한 것이다. 같은 규칙으로 scheduler.py 가 그 로봇 에이전트에 sim.charge 를
            # 보내 시뮬 배터리가 충전기 속도로 오른다 (S16). 실기 · 사용자 시뮬은 그대로 BUSY (실기 충전 신호는 서버에 없다, 11/28 15:03).
            charging = slot is not None and slot.kind == 'BATTERY_SWAP' and robot.simulation is True and robot.demo is True
            # 진행 중 실행이 일정 칸보다 먼저다 (팀장 12/04 18:43 K-15: 임무 중 로봇이 점검 · 충전으로 보이면 틀림).
            # 실행이 돌면 state 는 BUSY 하나, 칸은 그 실행의 칸 (없으면 정비 · 교체가 아닌 칸, 그것도 없으면 칸 없이 시나리오 이름).
            charging = not running and charging
            state = ('BUSY' if running else ('MAINTENANCE' if slot.kind == 'MAINTENANCE' else 'CHARGING' if charging else 'BUSY') if slot
                     else 'OFFLINE' if summary.connection == 'OFFLINE' else 'FREE')
            live_until = None
            if robot.simulation and not running and state not in ('MAINTENANCE', 'OFFLINE') and (
                    start - timedelta(seconds=5) <= charge_now < end):
                live_until = sched.live_charge_until(robot.id)
            if live_until and not charging:
                state, slot, label = 'CHARGING', None, '충전 중'
            items.append(C.RobotAvailability(robot_id=robot.id, robot_name=robot.name, state=state,
                busy_until=slot.end_at if slot else live_until, busy_slot_id=slot.id if slot else None,
                busy_label=label, battery_pct=summary.battery.soc if summary.battery else None,
                demo=summary.demo is True, sim=robot.simulation is True,
                location_label=place(summary.location)))
        return C.RobotAvailabilityList(items=items)

    @app.post('/api/v1/estimates', response_model=C.Estimate)
    def estimate(body: C.EstimateRequest, auth: Identity, db: DB):
        user = auth[0]
        robot = db.scalar(select(Robot).where(Robot.org_id == user.org_id, Robot.id == body.robot_id,
            Robot.archived_at.is_(None)))
        if robot is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        _, version = scenario_version(db, user, body.scenario_id, body.scenario_version, fail)
        zone = zone_of(body.tz, fail)
        gait = body.gait or robot_gait(db, robot)
        table = GAIT_TABLE_UNMEASURED[gait]
        # 길이는 시나리오 저장 때 지점 순서로 잰 직선 · 연결점 경유 거리다 (Nav2 경로 아님).
        length = float(version.est_distance_m)
        walk_s = length / table['speed_mps']
        task_s = task_seconds(db, user.org_id, version, fail)
        start = body.start or now()
        eta = start + timedelta(seconds=walk_s + task_s)
        # 시작 시각에 진행 중인 칸도 본다 (end_at > start). 그런 칸이면 여유가 음수가 된다.
        query = select(ScheduleSlot.start_at).where(ScheduleSlot.org_id == user.org_id,
            ScheduleSlot.robot_id == robot.id, ScheduleSlot.end_at > start)
        if body.exclude_slot_id is not None:
            query = query.where(ScheduleSlot.id != body.exclude_slot_id)
        following = db.scalar(query.order_by(ScheduleSlot.start_at).limit(1))
        summary = robot_objects(db, [robot], user, app.state.realtime)[0]
        end_battery = None
        if summary.battery is not None:
            end_battery = max(0.0, summary.battery.soc - table['battery_pct_per_min'] * (walk_s + task_s) / 60)
        # 혼잡 시간은 설정에 적은 값을 임무 예상이 읽는다 (11/29 D17). 막지 않고 겹침만 알린다.
        busy = C.OrgSettings.from_stored(db.get(Organization, user.org_id).settings).busy_hours
        return C.Estimate(length_m=length, walk_s=walk_s, task_s=task_s, eta=eta,
            margin_s=(following - eta).total_seconds() if following else None,
            end_battery_pct=end_battery, estimate_source='TABLE_UNMEASURED',
            busy_overlaps=busy_overlaps(busy, start, eta, zone))
