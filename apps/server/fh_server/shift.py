"""근무조 · 대기조 교대와 대신 맡기 (팀장 12/03 03:46 「근무조, 대기조 번갈아가면서」).

교대
- 조직 설정 shift_change_times = [주간 시작, 야간 시작] (현장 벽시계, 기본 07:00 · 19:00). 빈 목록이면 교대 없음.
  정본 /home/jay/data/foothold/SCENARIO-MISSIONS-1202.md 「주간조 07:00–19:00, 야간조 19:00–다음 날 07:00」.
- 혼잡 시간 (조직 busy_hours, 기본 = 정본 「06:30–07:00 아침 교대 · 07:00–08:30 출근 집중 · 11:45–13:00 점심 집중 ·
  18:30–19:00 저녁 교대」) 에도 교대에 드는 로봇의 새 예약 칸은 SKIPPED BUSY_HOUR_HOLD (정본 「정규 순찰 예약 보류」).
  우회는 정본 혼잡 사건 표 (모의 사건) 의 몫이라 여기서 길을 바꾸지 않는다.
- 교대 전 shift_handover_min 분 (기본 30, 정본 06:30–07:00 · 18:30–19:00 「새 순찰 시작 보류 · 인계」) 동안
  교대에 드는 로봇의 새 예약 칸은 시작하지 않고 SKIPPED SHIFT_HANDOVER_HOLD (scheduler.claim_due). 그 구간 첫 틱에
  인계 사건 SHIFT_HANDOVER 하나: 나가는 조 로봇마다 배터리 · 도는 임무 · 끝낸 지점 수 · 남은 지점 수.
  도는 임무는 끊지 않는다. 대신 맡기 (아래) 는 새 순찰이 아니라 이어 걷기라 보류하지 않는다.
- robots.shift_crew 가 DAY · NIGHT 인 시뮬 로봇만 든다. 주간에는 DAY 가 근무조 (ON_DUTY), NIGHT 가 대기조 (STANDBY),
  야간은 반대. 실기 (simulation false) 는 조가 있어도 건드리지 않는다 (실기 예약 차단 그대로).
- 교대 시각 하나에 사건 SHIFT_CHANGED 하나. 그 시각의 사건이 이미 있으면 다시 바꾸지 않는다: 그 사이 총괄이 PATCH 로
  바꾼 조는 다음 교대 시각까지 그대로다. 서버가 꺼져 시각을 지나쳤으면 켜진 뒤 첫 틱에 지금 시간대로 한 번 맞춘다.
- 도는 일정 칸은 교대에 끊지 않는다. 칸의 로봇은 일정을 만들 때 (register_v3 --night-robot-map) 정한다.

대신 맡기
- shift_crew 가 null 인 로봇 (예: 지형 코스 전용, 12/03 04:04) 은 주지도 받지도 않는다.
- 근무조 시뮬 로봇의 예약 실행 (STARTED 칸) 이 배터리 낮음 (battery_low_pct 이하) · 과열 (최고 관절 온도
  joint_temp_warning_c 이상) 이면, 또는 실행이 FAILED · ABORTED 로 끝나면 대기조 시뮬 로봇 한 대가 남은 지점을
  이어받는다. 받는 로봇: 대기조 · 연결 · 예약 실행이 시작할 수 있음 (Scheduler.unready) · 배터리가 run_min_battery_pct 와
  HANDOVER_MIN_BATTERY 초과 · 같은 층 · 지도 판 · 남은 칸 시간에 다른 일정 없음 · 담당자의 도는 예약 실행이 OWNER_CAP 대 미만.
  배터리 교체 칸 (충전) 중이라도 CALL_OUT_PCT (60 %) 위면 불려 나가고, 그 교체 칸은 지금 끝나거나 칸 끝 뒤로 밀린다 (12/03).
  대기조에 받을 로봇이 없으면 같은 조건의 비어 있는 근무조 로봇이 받는다 (12/03 「다음 로봇에 넘긴다」).
  고르는 순서: 대기조 먼저, 원래 로봇과 같은 담당, 배터리 높은 순, 이름 순. 담당은 바꾸지 않는다.
- 받는 로봇에 새 일정 칸 (CONFIRMED, 지금부터 원래 칸 끝까지, memo 「대신 맡기 · ...」) 을 만들고 그 자리에서 예약 실행
  시작 기계 (start_from = 원래 실행의 끝낸 지점 수) 를 돌린다. 칸 id 는 원래 칸에서 정해져 한 칸에 한 번만 생긴다.
  사건: 원래 로봇에 SHIFT_SUBSTITUTED, 받은 로봇이 시작하지 못하면 SHIFT_SUBSTITUTE_FAILED, 받을 로봇이 없으면
  SHIFT_SUBSTITUTE_NONE (칸마다 한 번, 원래 로봇은 그대로 임무를 이어 간다).
- 받은 로봇의 시작이 확인된 (STARTED) 뒤에만, 배터리 · 과열 때 원래 로봇에 run.control return (충전 자리로) 을 보낸다.
  실패로 끝난 실행은 보낼 실행이 없어 원래 로봇은 그 자리에 둔다 (잠김 · 넘어짐은 사람이 푼다).
- 넘어짐 (robot_info.fallen, 현실 사건 모의 sim_events.py 포함) 도 대신 맡기 까닭 FALLEN 이다. 넘어진 몸에는 복귀를 보내지 않는다.
  원래 칸은 넘어짐을 본 틱에 FAILED · ROBOT_FALLEN 으로 닫고 RUN 조종권을 거둔다 (에이전트는 넘어져도 실행을 끝내지 않는다).
  받을 로봇이 없으면 칸 끝 1 분 전까지 다시 찾는다.
- 과열 · 넘어짐이면 받을 로봇이 있든 없든 원래 로봇에 쉬는 칸 (MAINTENANCE, REST) 을 연다: 그 사이 그 로봇의 순찰은
  claim_due 가 SKIPPED MAINTENANCE 로 건너뛰고 대기조가 맡는다. 받을 로봇이 없을 때 충전 자리로 보내는 것은 배터리 낮음 · 과열.
"""
import logging
import os
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from apps.contracts import models as C
from .event_messages import render
from .models import Assignment, Event, Robot, Run, RunStep, Scenario, ScenarioVersion, ScheduleSlot, User

log_ = logging.getLogger(__name__)

SITE_TZ = ZoneInfo('Asia/Seoul')  # 일정 · 혼잡 시간과 같은 현장 벽시계
NAMESPACE = UUID('8a5d0c3e-1f47-4b6a-9e2d-5c7b3a1f0e64')
CREW_LABEL = {'DAY': '주간 조', 'NIGHT': '야간 조'}
OWNER_CAP = 4  # 담당자당 동시에 도는 예약 실행 (팀장 12/03 03:57 「담당자당 4 대 상한」)
RETRY = timedelta(seconds=10)  # 받을 로봇이 없을 때 다시 찾는 간격
FAILED_RUNS = {'FAILED', 'ABORTED'}  # 대신 맡는 실패. CANCELED (사람 · 복귀) 는 넣지 않는다.
CALL_OUT_PCT = 60  # 배터리 교체 (충전) 칸 중인 대기조도 이 위면 불려 나간다 (12/03 조정: 실제 교대처럼)
BLOCKING = ('CONFIRMED', 'MAINTENANCE')  # 대신 맡을 로봇을 막는 칸 (BATTERY_SWAP 은 CALL_OUT_PCT 아래에서만)
LIVE = ScheduleSlot.run_state.is_(None) | ScheduleSlot.run_state.in_(('STARTING', 'STARTED'))  # 끝난 칸 (실패 포함) 은 막지 않는다


def docked(robot, location):
    """도크 충전 중일 수 있나 (scheduler.pose_charge 와 같은 거리). 자리를 모르면 충전 자리가 있는 데모 로봇은
    충전 중으로 본다 (60 % 경계를 지키는 쪽)."""
    from .scheduler import CHARGE_REACH_M
    pose = robot.charge_pose or {}
    if pose.get('x') is None or pose.get('y') is None:
        return False
    if not location or location.get('x') is None or location.get('y') is None:
        return robot.demo is True
    if (str(location.get('floor_id')), str(location.get('map_version_id'))) != (
            str(pose.get('floor_id')), str(pose.get('map_version_id'))):
        return False
    return ((float(location['x']) - float(pose['x'])) ** 2
            + (float(location['y']) - float(pose['y'])) ** 2) ** .5 <= CHARGE_REACH_M


def site_location(rt, rid, location):
    """에이전트 위치를 일정 · 충전 자리의 지도 판으로 (화면 robots.presented_location 과 같은 투영, 신선도는 보지 않는다).

    큰 공장 시뮬은 충돌 격자 판으로 위치를 보내고 순찰 판 · charge_pose 는 승인 마당 판이다. 8830 12/03 07:05~12:11:
    투영 없이 비교해 대신 맡기 13 번이 모두 SHIFT_SUBSTITUTE_NONE 이었고 도크 충전도 한 번도 켜지지 않았다."""
    pipeline = getattr(rt, 'agent_pipeline', None)
    pair = (getattr(getattr(pipeline, 'latest', None), 'yard_projection', None) or {}).get(rid)
    if not location or pair is None or (str(location.get('floor_id')), str(location.get('map_version_id'))) != pair[0]:
        return location
    return {**location, 'floor_id': pair[1][0], 'map_version_id': pair[1][1], 'floor_context': None}


def duty_slot(robot, slot, *, started=False):
    """근무조 순찰 칸인가: 서버의 근무조 편성 길로 만든 칸 (schedule_slots.duty, 사용자 요청으로는 못 씀) 이고, 조가 있는
    시뮬 로봇의 확정 칸이며, 그 로봇이 근무조이거나 이미 시작한 칸이다. 이 칸의 실행만 운영자 확인 무응답을
    「확인 없음」 으로 넘긴다 (12/03 검토 5 · 재검토 1). 메모 · 화면 ID 로는 정해지지 않는다."""
    return bool(robot is not None and robot.simulation is True and robot.shift_crew is not None
                and slot.kind == 'CONFIRMED' and not slot.sim_history and slot.duty is True
                and (started or robot.shift_group == 'ON_DUTY'))  # started: 교대가 지나도 시작 때 판정


def substitute_slot_id(slot_id):
    return uuid5(NAMESPACE, 'substitute:' + str(slot_id))


def period(at, times, tz=SITE_TZ):
    """(crew on duty, the change instant that began it) for `at`; None when rotation is off."""
    if not times:
        return None
    local = at.astimezone(tz)
    day, night = ((int(t[:2]), int(t[3:])) for t in times)
    day_start = datetime(local.year, local.month, local.day, *day, tzinfo=tz)
    night_start = datetime(local.year, local.month, local.day, *night, tzinfo=tz)
    if local >= night_start:
        return 'NIGHT', night_start
    if local >= day_start:
        return 'DAY', day_start
    before = local - timedelta(days=1)
    return 'NIGHT', datetime(before.year, before.month, before.day, *night, tzinfo=tz)


def holding(at, times, minutes, tz=SITE_TZ):
    """(next change instant, incoming crew) while `at` is in the hold before a change, else None."""
    if not times or not minutes:
        return None
    local = at.astimezone(tz)
    starts = []
    for k in (0, 1):
        d = local + timedelta(days=k)
        for crew, t in zip(('DAY', 'NIGHT'), times):
            starts.append((datetime(d.year, d.month, d.day, int(t[:2]), int(t[3:]), tzinfo=tz), crew))
    nxt, crew = min((b, c) for b, c in starts if b > local)
    return (nxt, crew) if nxt - timedelta(minutes=minutes) <= local else None


def handover(factory, org_id, at, nxt, incoming, minutes, states):
    """SHIFT_HANDOVER once per coming change. states: {robot_id str: peer state} of connected robots."""
    stamp = nxt.isoformat()
    with factory() as db, db.begin():
        robots = list(db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew.is_not(None), Robot.shift_crew != incoming)
            .order_by(Robot.name)))
        if not robots or db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SHIFT_HANDOVER',
                Event.data['boundary'].astext == stamp).limit(1)) is not None:
            return None
        rows = []
        for robot in robots:
            state = states.get(str(robot.id)) or {}
            run = state.get('reported_run') or {}
            progress = run.get('progress') or {}
            done, total = progress.get('done'), progress.get('total')
            rows.append(dict(robot_id=str(robot.id), name=robot.name, connected=str(robot.id) in states,
                             soc=(state.get('battery') or {}).get('soc'), run_id=run.get('run_id'),
                             run_status=run.get('status'), done=done,
                             remaining=total - done if type(done) is int and type(total) is int else None,
                             last_arrival=last_arrival(db, org_id, robot.id)))
        data = dict(boundary=stamp, crew=incoming, action=CREW_LABEL[incoming], minutes=minutes,
                    count=len(rows), robots=rows)
        db.add(render(db, Event(org_id=org_id, category='ACCOUNT', code='SHIFT_HANDOVER', at=at, data=data)))
        return data


def last_arrival(db, org_id, robot_id):
    """마지막 도착 기록 (정본 「마지막 도착 기록과 배터리 상태를 인계」): 그 로봇 실행의 가장 늦은 arrived_at 지점.
    {at, run_id, idx, name, floor_id, map_version_id, x, y, remaining} 또는 None (도착한 적 없음)."""
    row = db.execute(select(RunStep.run_id, RunStep.idx, RunStep.arrived_at, Run.plan).join(Run, Run.id == RunStep.run_id)
        .where(Run.org_id == org_id, Run.robot_id == robot_id, RunStep.arrived_at.is_not(None))
        .order_by(RunStep.arrived_at.desc()).limit(1)).first()
    if row is None:
        return None
    segment = ((row.plan or {}).get('segments') or [{}])[0]
    goals = segment.get('goals') or []
    goal = goals[row.idx] if 0 <= row.idx < len(goals) else {}
    pending = db.scalar(select(func.count()).select_from(RunStep).where(RunStep.run_id == row.run_id,
        RunStep.status.in_(('PENDING', 'ARRIVED'))))
    return dict(at=row.arrived_at.astimezone(timezone.utc).isoformat(), run_id=str(row.run_id), idx=row.idx,
                name=goal.get('name') or goal.get('waypoint_ref'), floor_id=goal.get('floor_id') or segment.get('floor_id'),
                map_version_id=goal.get('map_version_id') or segment.get('map_version_id'),
                x=goal.get('x'), y=goal.get('y'), remaining=pending)


WEEKDAYS = ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')


def busy(at, hours, tz=SITE_TZ):
    """혼잡 시간 (조직 busy_hours, 정본 출근 07:00–08:30 · 점심 11:45–13:00) 의 이름표, 아니면 None."""
    local = at.astimezone(tz)
    day, hhmm = WEEKDAYS[local.weekday()], local.strftime('%H:%M')
    for row in hours:
        if row.day == day and row.start <= hhmm < row.end:
            return row.label
    return None


def rotate(factory, org_id, at, times):
    """Apply the shift of `at` once per change instant. Returns the SHIFT_CHANGED data, or None."""
    now_period = period(at, times)
    if now_period is None:
        return None
    crew, boundary = now_period
    stamp = boundary.isoformat()
    with factory() as db, db.begin():
        robots = list(db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew.is_not(None)).order_by(Robot.name).with_for_update()))
        if not robots:
            return None
        done = db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SHIFT_CHANGED',
                                                Event.data['boundary'].astext == stamp).limit(1))
        if done is not None:
            return None
        changed = 0
        for robot in robots:
            want = 'ON_DUTY' if robot.shift_crew == crew else 'STANDBY'
            if robot.shift_group != want:
                robot.shift_group, changed = want, changed + 1
        data = dict(boundary=stamp, crew=crew, action=CREW_LABEL[crew], changed=changed,
                    count=sum(r.shift_group == 'ON_DUTY' for r in robots),
                    on_duty=[r.name for r in robots if r.shift_group == 'ON_DUTY'],
                    standby=[r.name for r in robots if r.shift_group == 'STANDBY'])
        db.add(render(db, Event(org_id=org_id, category='ACCOUNT', code='SHIFT_CHANGED', at=at, data=data)))
        return data


def trouble(state, settings):
    """Why a working robot should hand over now: FALLEN · BATTERY_LOW · OVERHEAT, or None.
    FALLEN: robot_info.fallen (넘어짐 감지, realtime.watch_fall 과 같은 값). 넘어진 몸은 걸을 수 없어 남은 지점을 넘긴다."""
    if ((state.get('robot_info') or {}).get('fallen')) is True:
        return 'FALLEN'
    soc = (state.get('battery') or {}).get('soc')
    if soc is not None and 0 < soc <= settings.battery_low_pct:
        return 'BATTERY_LOW'
    joints = (((state.get('robot_info') or {}).get('temperature') or {}).get('joints')) or []
    hot = [t for t in joints if type(t) is int]
    if hot and max(hot) >= settings.joint_temp_warning_c:
        return 'OVERHEAT'
    return None


def working(factory, org_id, slot_ids, unstarted=()):
    """Of these STARTED slots, the ones on an on-duty simulation robot that no substitute has taken yet.
    unstarted: 한 지점도 못 가고 실패한 칸. 그것이 대신 맡기 칸이면 다시 넘기지 않는다 (격리 12/04 19:00: 시작이 막힌 순찰이
    「대신 맡기 · 대신 맡기 · …」 로 10 초마다 끝없이 다른 로봇에 넘어가며 자리 · 충전 칸을 흔들었다)."""
    if not slot_ids:
        return set()
    with factory() as db:
        rows = db.execute(select(ScheduleSlot.id).join(Robot, (Robot.org_id == ScheduleSlot.org_id)
            & (Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id.in_(slot_ids),
            ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.sim_history.is_(False), Robot.simulation.is_(True),
            Robot.shift_group == 'ON_DUTY', Robot.shift_crew.is_not(None),
            *([~(ScheduleSlot.id.in_(list(unstarted)) & func.coalesce(ScheduleSlot.memo, '').startswith('대신 맡기'))]
              if unstarted else []))).scalars().all()
        taken = set(db.scalars(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.id.in_([substitute_slot_id(r) for r in rows]))))
        return {r for r in rows if substitute_slot_id(r) not in taken}


class _Unusable(Exception):
    pass


def _refuse(*_args, **_kwargs):
    raise _Unusable()


def confirmed_done(db, org_id, run_id):
    """(서버가 기록한 원래 실행의 끝낸 지점 수, 복귀로 넘긴 지점이 있는가). 끝낸 지점 = 앞에서부터 이어진 DONE · 건너뜀
    단계와 run.progress.done 중 큰 것. 복귀로 넘긴 지점이 있으면 단계만.

    Codex 1203p 7 차: 원본 연결이 끝난 뒤 (NO_LINK) 관문이 원본 프레임을 하나도 보지 못하면 진행도가 0 이라 대기조가
    첫 지점부터 갔다 (1/4 · 2/12 완료 뒤 start_from=0). 끊기기 전에 서버가 받은 기록은 DB 에 남아 있다.
    복귀 (OPERATOR_RETURN) 로 넘긴 지점은 끝낸 것이 아니다: 복귀한 실행은 progress.done 이 전체 지점 수가 되므로
    (executor/scenario_run.py) 그때는 단계만 센다 (04:30 인계 뒤 원 로봇 「13/13」)."""
    if run_id is None:
        return 0, False
    run = db.scalar(select(Run).where(Run.org_id == org_id, Run.id == run_id))
    if run is None:
        return 0, False
    steps = db.execute(select(RunStep.idx, RunStep.status, RunStep.results).where(RunStep.run_id == run.id)
                       .order_by(RunStep.idx)).all()
    done = (run.progress or {}).get('done')
    done = done if type(done) is int and done >= 0 else 0
    lead = 0
    for idx, status, results in steps:
        if idx != lead or not finished_step(status, results):
            break
        lead += 1
    if any(returned_step(status, results) for _, status, results in steps):
        return lead, True  # progress.done 은 넘긴 지점까지 셌다
    return max(done, lead), False


def returned_step(status, results):
    return status == 'SKIPPED' and (results or {}).get('reason') == 'OPERATOR_RETURN'


def finished_step(status, results):
    """끝낸 지점: DONE, 또는 복귀가 아닌 까닭으로 건너뜀 (재개 때 넘긴 지점, 11/28 19:24)."""
    return status == 'DONE' or (status == 'SKIPPED' and not returned_step(status, results))


def claim(factory, org_id, slot_id, reason, start_from, ready, at, min_battery, source_stop=None, *, connected=None,
          photo_ok=None):
    """Make the substitute slot (STARTING) and return the start item for Scheduler.begin, or None.

    ready: {robot_id str: (soc, floor_id str, map_version_id str)} of standby simulation robots the scheduler
    could start now (unready is None). Writes SHIFT_SUBSTITUTED, or SHIFT_SUBSTITUTE_NONE once per slot.
    connected: 연결된 (에이전트가 붙은) 로봇 id 집합. 충전 자리 보존은 이 로봇들의 충전 칸만 센다 (끊긴 로봇의 일정 행은 실제
    충전이 아님, Codex 5 차 1). None 이면 일정 행 전부 (예전). photo_ok(rid): 사진 단계 칸이면 이것이 거짓인 후보를 뺀다
    (실행 검사와 같은 기준, Codex 5 차 2)."""
    from .scheduler import run_id_for  # scheduler imports this module
    from .schedule import robot_gait
    new_id = substitute_slot_id(slot_id)
    with factory() as db, db.begin():
        slot = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id == slot_id)
                         .with_for_update())
        if (slot is None or db.get(ScheduleSlot, new_id) is not None or slot.assignment_id is None
                or slot.end_at <= at + timedelta(minutes=1)):
            return None
        source = db.get(Robot, slot.robot_id)
        assignment = db.get(Assignment, slot.assignment_id)
        version = assignment and db.get(ScenarioVersion, assignment.scenario_version_id)
        if (source is None or not source.simulation or version is None or len(version.floor_ids) != 1
                or len(version.map_version_ids) != 1):
            return None
        where = (str(version.floor_ids[0]), str(version.map_version_ids[0]))
        confirmed, returned = confirmed_done(db, org_id, slot.run_id)
        # 복귀한 원본이 보고한 progress.done 은 넘긴 지점까지 센다: 그때는 서버가 기록한 끝낸 지점만 쓴다
        start_from = confirmed if returned else max(start_from or 0, confirmed)
        candidates = []
        # 에이전트가 다시 켜져 실행을 잃은 칸 (AGENT_RESTARTED): 다시 붙은 원래 로봇도 받을 수 있다 (같은 자리 · 같은 지도,
        # 12/05 Codex final4 막음 2 「인계받을 로봇 없음 4」: 격리 스택을 다시 띄우자 실패 6 칸 가운데 넷이 받을 로봇 없이 비었다).
        mine = reason == 'AGENT_RESTARTED'
        # 지금 충전 칸 안의 조 시뮬. 충전 중인 로봇이 이 하나뿐이면 대신 맡기로 부르지 않는다: 부르면 call_out 이 교체 칸을
        # 잘라 관제 충전 자리가 0 대가 된다 (Codex 4 차 2 · 3: 00:51:26 K-06 충전을 잘라 9 분 50 초 공백)
        charging_now = set(db.scalars(select(ScheduleSlot.robot_id).join(Robot, (Robot.org_id == ScheduleSlot.org_id)
            & (Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'BATTERY_SWAP',
            ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at, Robot.simulation.is_(True), Robot.shift_crew.is_not(None),
            Robot.archived_at.is_(None))))
        # 정비 (점검 · 쉬는 칸) 안인 로봇은 스케줄러가 충전을 끈다 (in_maintenance): 충전 행이 겹쳐도 충전 자리가 아니다 (Codex 재검수 2)
        charging_now -= set(db.scalars(select(ScheduleSlot.robot_id).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.kind == 'MAINTENANCE', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at)))
        if connected is not None:
            charging_now = {r for r in charging_now if str(r) in connected}
        photo = photo_ok is not None and needs_photo(db, version)
        for robot in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
                Robot.simulation.is_(True), Robot.shift_group.in_(('STANDBY', 'ON_DUTY')),
                Robot.shift_crew.is_not(None), *(() if mine else (Robot.id != source.id,)),
                Robot.id.in_([UUID(r) for r in ready]))):
            soc, floor_id, map_version_id, *where_now = ready[str(robot.id)]
            if (floor_id, map_version_id) != where or soc is None or soc <= min_battery:
                continue
            # 8830 12/03 07:05 K-03 과열: 대기조 모두 07:09 배터리 교체 칸이라 받을 로봇 0. 충전 중 (교체 칸 · 도크)
            # 이라도 CALL_OUT_PCT 위면 불려 나간다 (교체 칸은 고른 뒤 잘리고 도크 충전은 꺼진다). 정비 · 다른 순찰
            # 칸은 그대로 막는다. 충전 중이 아니면 min_battery 로 충분하다.
            charging = docked(robot, where_now[0] if where_now else None) or db.scalar(select(ScheduleSlot.id).where(
                ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id, ScheduleSlot.kind == 'BATTERY_SWAP',
                ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).limit(1)) is not None
            if charging and soc <= CALL_OUT_PCT:
                continue
            if charging and not (charging_now - {robot.id}):
                continue   # 하나뿐인 충전 로봇: 충전 자리를 비우지 않는다
            if photo and not photo_ok(str(robot.id)):
                continue   # 사진 단계 칸을 사진 못 하는 로봇에 넘기지 않는다 (서버가 EXECUTION_UNAVAILABLE 로 거절)
            busy = db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id == robot.id, ScheduleSlot.start_at < slot.end_at, ScheduleSlot.end_at > at,
                ScheduleSlot.kind.in_(BLOCKING if soc > CALL_OUT_PCT else BLOCKING + ('BATTERY_SWAP',)), LIVE).limit(1))
            owner = robot.owner_user_id and db.get(User, robot.owner_user_id)
            if busy is not None or not owner or owner.locked or owner.archived_at is not None:
                continue
            if owner.role not in ('ORG_ADMIN', 'OPERATOR'):
                continue
            running = db.scalar(select(func.count()).select_from(ScheduleSlot).join(Robot,
                (Robot.org_id == ScheduleSlot.org_id) & (Robot.id == ScheduleSlot.robot_id)).where(
                ScheduleSlot.org_id == org_id, Robot.owner_user_id == owner.id, ScheduleSlot.id != slot.id,
                ScheduleSlot.run_state.in_(('STARTING', 'STARTED'))))
            if running >= OWNER_CAP:
                continue
            # 대기조 먼저. 대기조가 없으면 칸을 비어 있는 다음 근무조 로봇에 넘긴다 (12/03 조정).
            candidates.append((robot.id != source.id, robot.shift_group != 'STANDBY',
                               robot.owner_user_id != source.owner_user_id, -soc, robot.name, robot, owner, charging))
        candidates.sort(key=lambda c: c[:5])
        scenario = db.get(Scenario, version.scenario_id)
        for *_, robot, owner, charging in candidates:
            target = db.scalar(select(Assignment).where(Assignment.org_id == org_id, Assignment.robot_id == robot.id,
                Assignment.scenario_version_id == version.id, Assignment.status == 'ACTIVE'))
            if target is None:
                try:
                    with db.begin_nested():
                        from .assignments import add
                        target = add(db, owner, scenario, version, robot, _refuse, '대신 맡기')
                except _Unusable:
                    continue
            try:
                with db.begin_nested():
                    cut = call_out(db, org_id, robot.id, at, slot.end_at)
                    row = ScheduleSlot(id=new_id, org_id=org_id, robot_id=robot.id, scenario_id=slot.scenario_id,
                        scenario_version=slot.scenario_version, gait=slot.gait, start_at=at, end_at=slot.end_at,
                        kind='CONFIRMED', assignment_id=target.id, memo=('대신 맡기 · ' + (slot.memo or ''))[:200],
                        created_by=slot.created_by, confirmed_by=owner.id, run_state='STARTING', run_at=at,
                        run_id=run_id_for(new_id), duty=duty_slot(source, slot, started=True))
                    db.add(row)
                    db.flush([row])  # 새 칸만: 자른 교체 칸은 로봇 잠금 뒤에 내보낸다
                    # 일정 API (schedule.lock_robots → 칸 FOR UPDATE) 와 같은 차례로 로봇 행부터 잠근 뒤 겹침을 다시 본다:
                    # 다른 원본 칸의 대신 맡기나 사람이 그 사이 커밋한 칸이 있으면 이 로봇은 물린다 (12/03 검토 7 · 재검토 6).
                    # NO KEY UPDATE: 칸 INSERT 의 외래 키 KEY SHARE 와 겹치지 않아 교착이 없다.
                    with db.no_autoflush:
                        db.scalar(select(Robot.id).where(Robot.org_id == org_id, Robot.id == robot.id)
                                  .with_for_update(key_share=True))
                        clash = db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id,
                            ScheduleSlot.robot_id == robot.id, ScheduleSlot.id != new_id, ScheduleSlot.start_at < slot.end_at,
                            ScheduleSlot.end_at > at, ScheduleSlot.kind.in_(BLOCKING), LIVE))
                        if clash is not None or not verify_cut(db, org_id, robot.id, at, slot.end_at, cut):
                            raise _Unusable()
                    db.flush()
            except _Unusable:
                continue
            db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_SUBSTITUTED', severity='WARN',
                robot_id=source.id, user_id=slot.confirmed_by, at=at, data={
                    'slot_id': str(slot.id), 'run_id': str(slot.run_id) if slot.run_id else None,
                    'to_slot_id': str(new_id), 'to_robot_id': str(robot.id), 'to_run_id': str(row.run_id),
                    'action': robot.name, 'reason': reason, 'start_from': start_from,
                    'from_crew': robot.shift_group, 'swap_cut': cut,
                    **({'source_stop': source_stop} if source_stop else {})})))
            return dict(slot_id=new_id, robot_id=str(robot.id), run_id=row.run_id, user_id=owner.id,
                        assignment_id=target.id, scenario_id=slot.scenario_id, scenario_version=slot.scenario_version,
                        floor_id=version.floor_ids[0], map_version_id=version.map_version_ids[0], gait=slot.gait or robot_gait(db, robot),
                        start_from=start_from, handover=True, sim_only=True, from_user_id=slot.confirmed_by,
                        call_out=charging, swap_cut=cut,
                        duty=row.duty)  # 근무조 순찰을 이어받으면 받은 칸도 근무조 순찰
        if db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SHIFT_SUBSTITUTE_NONE',
                Event.robot_id == source.id, Event.data['slot_id'].astext == str(slot.id)).limit(1)) is None:
            db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_SUBSTITUTE_NONE', severity='WARN',
                robot_id=source.id, user_id=slot.confirmed_by, at=at,
                data={'slot_id': str(slot.id), 'reason': reason, 'ready': len(ready)})))
        return None


def call_out(db, org_id, robot_id, at, until):
    """Free a called-out robot's BATTERY_SWAP slots in [at, until): the one charging now ends at `at` (charging
    stops, availability is no longer CHARGING); a later one starts at `until`, or goes if it lay wholly inside.
    Returns [{slot_id, start_at, end_at, action}] of what changed (for the SHIFT_SUBSTITUTED record).

    잠그지 않고 세션 안에서만 바꾼다 (12/03 재검토 6): 쓰기 순서는 claim 이 일정 PATCH 와 같게 로봇 행 → 칸 행으로
    잡고, 잠근 뒤 칸이 그대로인지 (verify_cut) 본 다음에 내보낸다."""
    cut = []
    for swap in db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot_id,
            ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.start_at < until, ScheduleSlot.end_at > at)):
        note = dict(slot_id=str(swap.id), start_at=swap.start_at.isoformat(), end_at=swap.end_at.isoformat(),
                    robot_id=str(swap.robot_id), memo=swap.memo, created_by=str(swap.created_by))
        if swap.start_at < at:
            swap.end_at, note['action'] = at, 'ENDED'
        elif swap.end_at > until:
            swap.start_at, note['action'] = until, 'DELAYED'
        else:
            db.delete(swap)
            note['action'] = 'REMOVED'
        if note['action'] != 'REMOVED':  # 되살릴 때 이 값 그대로일 때만 (그 사이 사람 고침을 덮지 않는다)
            note.update(cut_start_at=swap.start_at.isoformat(), cut_end_at=swap.end_at.isoformat())
        cut.append(note)
    return cut


def verify_cut(db, org_id, robot_id, at, until, cut):
    """로봇 행을 잠근 뒤: call_out 이 본 교체 칸이 DB 에서 그대로인지 칸 행을 잠그며 본다 (그 사이 사람이 고쳤으면 False)."""
    from datetime import datetime as dt
    seen = {UUID(n['slot_id']): (dt.fromisoformat(n['start_at']), dt.fromisoformat(n['end_at'])) for n in cut}
    now = {i: (start, end) for i, start, end in db.execute(select(ScheduleSlot.id, ScheduleSlot.start_at,
        ScheduleSlot.end_at).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot_id,
        ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.start_at < until, ScheduleSlot.end_at > at)
        .with_for_update())}
    return now == seen


def restore_substitute(db, org_id, slot_id):
    """끝내 시작하지 못한 대신 맡기 칸 (재시작 등): SHIFT_SUBSTITUTED 기록의 swap_cut 으로 교체 칸을 되살린다.

    서버가 쓴 기록만 믿는다 (12/03 재검토 2 차 1): 에이전트 사건은 같은 code 를 보내도 message_code 가 AGENT_EVENT 이고
    category 가 RUN 이 아니다. 기록이 가리키는 받은 로봇 · 대신 맡기 칸 id · 잘린 칸의 로봇이 이 칸과 모두 맞아야 한다."""
    row = db.get(ScheduleSlot, slot_id)
    if row is None or row.org_id != org_id:
        return
    for data in db.scalars(select(Event.data).where(Event.org_id == org_id, Event.code == 'SHIFT_SUBSTITUTED',
            Event.message_code == 'SHIFT_SUBSTITUTED', Event.category == 'RUN', Event.user_id.is_not(None),
            Event.data['to_slot_id'].astext == str(slot_id))):
        cut = data.get('swap_cut') or []
        if (data.get('to_robot_id') != str(row.robot_id) or not data.get('slot_id')
                or substitute_slot_id(data['slot_id']) != row.id
                or any(n.get('robot_id') != str(row.robot_id) for n in cut)):
            continue
        restore(db, org_id, cut, skip=row.id)
        return


def restore(db, org_id, cut, skip=None):
    """시작하지 못한 대신 맡기: call_out 이 자르거나 밀거나 지운 배터리 교체 칸을 원래 시각으로 되살린다 (12/03 검토 4).

    잘린 뒤 그대로인 칸만 되돌린다 (12/03 재검토 2 차 2): 그 사이 운영자가 PATCH 로 고친 칸 (시각이 call_out 이 남긴 값과
    다름) 은 사람 값을 둔다. 지운 칸은 같은 id 가 없을 때만 다시 만든다. 잠금 차례는 일정 PATCH 와 같게 로봇 행 → 칸 행.

    그 사이 생긴 다른 칸 (운영자가 빈 구간에 넣은 정비 등) 과는 겹치지 않게 되살린다 (12/03 재검토 3 차 2): 늘리는 쪽은
    다른 칸 바로 앞 · 뒤까지만, 지운 칸은 겹치는 칸이 있으면 다시 만들지 않는다. skip: 시작하지 못한 대신 맡기 칸 자신."""
    from datetime import datetime as dt
    notes = [n for n in cut or () if n.get('slot_id')]
    for rid in sorted({n['robot_id'] for n in notes}):
        db.scalar(select(Robot.id).where(Robot.org_id == org_id, Robot.id == UUID(rid)).with_for_update(key_share=True))
    ours = [UUID(n['slot_id']) for n in notes] + ([skip] if skip is not None else [])  # 같이 잘린 칸끼리는 원래대로
    for note in notes:
        start, end = dt.fromisoformat(note['start_at']), dt.fromisoformat(note['end_at'])
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                        ScheduleSlot.id == UUID(note['slot_id'])).with_for_update())
        others = [(a, b) for a, b in db.execute(select(ScheduleSlot.start_at, ScheduleSlot.end_at).where(
            ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == UUID(note['robot_id']),
            ScheduleSlot.id.not_in(ours),
            ScheduleSlot.start_at < end, ScheduleSlot.end_at > start, LIVE))]
        if row is None:
            if note.get('action') == 'REMOVED' and not others:
                db.add(ScheduleSlot(id=UUID(note['slot_id']), org_id=org_id, robot_id=UUID(note['robot_id']),
                    kind='BATTERY_SWAP', start_at=start, end_at=end, memo=note.get('memo') or '',
                    created_by=UUID(note['created_by'])))
        elif (row.kind == 'BATTERY_SWAP' and str(row.robot_id) == note['robot_id'] and note.get('cut_start_at')
                and (row.start_at, row.end_at) == (dt.fromisoformat(note['cut_start_at']),
                                                   dt.fromisoformat(note['cut_end_at']))):
            row.start_at = max([start] + [b for a, b in others if b <= row.start_at])
            row.end_at = min([end] + [a for a, b in others if a >= row.end_at])


def failed(factory, org_id, item, code):
    with factory() as db, db.begin():
        restore(db, org_id, item.get('swap_cut'), skip=UUID(str(item['slot_id'])))
        db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_SUBSTITUTE_FAILED', severity='WARN',
            robot_id=UUID(item['robot_id']), user_id=item['user_id'],
            data={'slot_id': str(item['slot_id']), 'from_slot_id': str(item['from_slot_id']), 'reason': code})))


def send_home(sched, source):
    """run.control return to the robot that handed over, under the scheduler's own RUN lease. False if not sent."""
    from .scheduler import screen_id_for
    from .sim_low_battery import return_request_id
    rt, rid = sched.rt, source['robot_id']
    peer = rt.agents.get(rid)
    holder = rt.arbiter.robot(rid).holder
    slot = rt.scheduled_runs.get(rid) or {}
    if (peer is None or peer.closing or holder is None or holder.holder_type != 'RUN' or holder.actor is not None
            or slot.get('run_id') != source['run_id']):
        return False
    # 서버 RUN lease 아래 return 은 저전력 복귀와 같은 요청 id 하나만 관문을 지난다 (realtime.blocked_agent_control).
    body = C.AgentRunControl(request_id=return_request_id(source['run_id']), user_id=source['user_id'],
        lease_id=holder.lease_id, run_id=source['run_id'], screen_id=screen_id_for(source['slot_id']),
        op='return').model_dump(mode='json')
    if rt.blocked_agent_control(peer, body):
        return False
    return bool(rt.put(peer, body))


async def tick(sched, at, started_items, failed_slots):
    """Scheduler tick part: rotate, then hand troubled or failed on-duty runs to a standby robot.

    started_items: Scheduler started() rows of this tick. failed_slots: {slot_id: (run_id, done)} whose run
    ended FAILED · ABORTED this tick. Returns slot outcomes for the scheduler's write()."""
    import asyncio
    rt, settings = sched.rt, sched.settings
    data = await asyncio.to_thread(rotate, sched.factory, sched.org_id, at, settings.shift_change_times)
    if data is not None:
        sched.shift_log.append(data)
    hold = holding(at, settings.shift_change_times, settings.shift_handover_min)
    if hold is not None:
        states = {rid: peer.state.copy() for rid, peer in list(rt.agents.items()) if not peer.closing}
        data = await asyncio.to_thread(handover, sched.factory, sched.org_id, at, *hold,
                                       settings.shift_handover_min, states)
        if data is not None:
            sched.shift_log.append(data)
    forget(sched, at, started_items)
    want, stops = {}, {}
    for item in started_items:
        if item['lost'] or item['slot_id'] in sched.pending or str(item['robot_id']) in map(str, sched.paired_simulators):
            continue
        peer = rt.agents.get(item['robot_id'])
        refused = rt.__dict__.get('relink_refused', set())
        if (item['run_id'] in refused and item['run_id'] not in rt.__dict__.get('fallen_runs', set())
                and item['run_id'] not in rt.__dict__.get('handed_over_runs', set())):
            # Codex 1203p 6 차: 이어 가기를 포기한 실행 (60 초 · 계획된 끊김) 은 원본의 연결 · 보고 상태와 상관없이 인계한다.
            # 이전에는 연결된 원본이 PAUSED LINK_LOST 를 보고할 때만 열려, 움직였다가 회수된 원본 (PAUSED · 사유 없음) 과
            # 연결이 없는 원본은 인계가 일어나지 않았다. 출발은 원본이 서 있을 때만 (source_gate).
            if sched.user_holds(item['robot_id']):
                continue
            stop = source_gate(rt, item)
            gate = rt.__dict__.get('source_gates', {}).get(item['run_id']) or {}
            if gate.get('resent') and not gate.get('noted'):
                gate['noted'] = True  # 한 실행에 한 번: 원본이 회수 뒤에도 서지 않아 STOP 을 다시 보내며 인계를 미룸
                await asyncio.to_thread(log, sched.factory, sched.org_id, 'SHIFT_SOURCE_STILL_MOVING', item['robot_id'],
                                        None, at, slot_id=str(item['slot_id']), run_id=item['run_id'], reason='STOP 미확인')
            if stop is None:
                continue
            stops[item['slot_id']] = stop
            want[item['slot_id']] = ('LINK_LOST', gate.get('done') or 0, item)
            continue
        reported = (peer.state.get('reported_run') if peer is not None else None) or {}
        if peer is None or not peer.simulation or str(reported.get('run_id')) != item['run_id']:
            continue
        why = trouble(peer.state, settings)
        if why is None and item['run_id'] in rt.__dict__.get('fallen_runs', set()):
            why = 'FALLEN'  # Codex 1203p 2 차 반려 2: 넘어진 뒤 연결이 바뀌어 지금 상태에는 넘어짐이 없다
        if why is None and reported.get('status') == 'PAUSED' and reported.get('wait_reason') == 'LINK_LOST':
            # 끊김 뒤 재접속 (현실 사건 모의 LINK_DROP 포함): 시뮬 에이전트는 서버 연결을 잃으면 실행을 PAUSED LINK_LOST 로
            # 세우고 (executor/scenario_run.execution_disconnected), 서버는 다시 붙을 때 RUN 조종권을 거둔다 (agent_connected).
            # 그대로면 10 분 뒤 PAUSE_TIMEOUT 으로 취소돼 남은 지점이 미확보로 남는다: 다시 붙은 지금 대기조가 이어 간다.
            why = 'LINK_LOST'
            marks = rt.__dict__.get('relinked_runs', {})
            if (str((marks.get(item['robot_id']) or (None,))[0]) == item['run_id']
                    or item['run_id'] in rt.__dict__.get('relink_resumed', set())):
                # Codex 1203p 2 차 반려 1: 원본이 같은 실행을 이어 가는 중 (scheduler.relink): 대기조를 함께 띄우지 않는다.
                # 원본이 이어 가지 못하고 기한이 지나면 표시가 지워지고 그때 대기조가 맡는다.
                continue
        if why is not None and sched.user_holds(item['robot_id']):
            continue  # 사람이 원래 로봇을 조종 중: 대신 맡기를 열지 않는다 (같은 순찰 둘이 돌지 않게, 12/03 4 차 반려 b)
        if why is not None:
            want[item['slot_id']] = (why, (reported.get('progress') or {}).get('done') or 0, item)
    for slot_id, (run_id, done, *why) in failed_slots.items():
        want[slot_id] = (why[0] if why else 'RUN_FAILED', done, None)  # why: 근무조 칸을 배터리 낮음으로 건너뜀
    # 실패 · 건너뜀 칸은 그 틱 한 번만 찾았다: 받을 로봇이 그때 없으면 (재시작 직후 모두 연결 전 등) 남은 지점이 비었다
    # (12/05 Codex final4 「인계받을 로봇 없음 4」). 받을 로봇이 생길 때까지 RETRY 마다 다시 찾는다 (칸 끝 1 분 전까지 · claim).
    reopen = sched.__dict__.setdefault('failed_open', {})
    for slot_id, (run_id, done, *why) in failed_slots.items():
        if slot_id not in reopen:
            reopen[slot_id] = (why[0] if why else 'RUN_FAILED', done, at + FAILED_RETRY_FOR, not why and not done)
    for slot_id, (why, done, until, _) in list(reopen.items()):
        if at >= until:
            reopen.pop(slot_id)
        else:
            want.setdefault(slot_id, (why, done, None))
    fallen = sched.__dict__.setdefault('fallen_open', {})  # 넘어짐으로 닫은 칸: 받을 로봇이 생길 때까지 다시 찾는다
    for slot_id, (done, end_at) in list(fallen.items()):
        if at >= end_at - timedelta(minutes=1):
            fallen.pop(slot_id)
        else:
            want.setdefault(slot_id, ('FALLEN', done, None))
    await recharge(sched, at)
    await fixed_walk(sched, at)
    for slot_id, entry in (await seat_keeper(sched, at, started_items)).items():
        want.setdefault(slot_id, entry)
    want = {k: v for k, v in want.items() if sched.substitute_tried.get(k, at - RETRY) <= at - RETRY}
    if not want:
        return []
    unstarted = {k for k, (*_, first) in reopen.items() if first}  # 한 지점도 못 간 실패 (다시 찾을 때도 같은 판정)
    live = await asyncio.to_thread(working, sched.factory, sched.org_id, set(want), unstarted)
    want = {k: v for k, v in want.items() if k in live}
    if not want:
        return []
    ready = {}
    for rid, peer in list(rt.agents.items()):
        if peer.simulation and sched.unready(rid) is None:
            loc = site_location(rt, rid, peer.state.get('location') or {}) or {}
            ready[rid] = ((peer.state.get('battery') or {}).get('soc'), str(loc.get('floor_id')),
                          str(loc.get('map_version_id')), loc)  # loc: 도크 충전 판단 (docked)
    floor = max(C.HANDOVER_MIN_BATTERY, settings.run_min_battery_pct)
    outcomes = []
    # 자리 배정기가 켜져 있으면 순찰 수는 배정기 몫이다. 지난 칸을 다시 찾는 것 (item 없음: 실패 · 넘어짐 뒤) 은 순찰 자리가
    # 빌 때만 받는다. 12/06 01:04 격리 재기동: 재시작으로 닫힌 칸을 다른 로봇이 이어 받는 동안 배정기도 같은 자리에 새 순찰을
    # 열어 순찰이 6 대가 됐다. 지금 실패를 보고 넘기는 것 (item 있음: 배터리 · 과열 · 끊김 · 충전 자리 교대) 은 그대로.
    full = None
    for slot_id, (why, done, item) in want.items():
        if item is not None and sched.user_holds(item['robot_id']):
            continue  # 확정 직전 다시: 그 사이 사람이 조종권을 받았다
        if item is None and seats_on():
            if full is None:
                from .duty_roles import SEATS
                full = await asyncio.to_thread(patrols_now, sched.factory, sched.org_id, at) >= SEATS['run']
            if full:
                continue
        sched.substitute_tried[slot_id] = at
        if why in REST and item is not None and slot_id not in sched.__dict__.setdefault('rested', set()):
            # 과열 · 넘어짐: 받을 로봇이 있든 없든 원래 로봇은 쉰다 (정비 칸, 그동안 순찰은 claim_due 가 건너뛰고 대기조가 맡는다)
            sched.rested.add(slot_id)
            await asyncio.to_thread(rest, sched.factory, sched.org_id, item['robot_id'], at, why, slot_id)
        if why == 'FALLEN' and item is not None and slot_id not in fallen:
            # 넘어짐: 원래 칸을 지금 닫는다 (FAILED · ROBOT_FALLEN). 시뮬 에이전트는 넘어져도 실행을 끝내지 않아
            # 칸이 STARTED 로 남으면 그 로봇의 다음 순찰이 모두 RUN_ACTIVE 로 넘어가고 충전도 열리지 않았다
            # (50 % 부하 하루 틀, 12/03 20:3x 배터리 0 %). RUN 조종권을 거두면 에이전트가 실행을 세우고 (PAUSED,
            # executor/scenario_run.handover) 10 분 뒤 스스로 취소한다. 남은 지점은 대기조가 맡는다 (fallen_open).
            fallen[slot_id] = (done, item['end_at'])
            outcomes.append((slot_id, 'FAILED', 'ROBOT_FALLEN'))
            sched._release(item['robot_id'], None, item['run_id'])
        live = {rid for rid, p in sched.rt.agents.items() if not p.closing}
        claimed = await asyncio.to_thread(claim, sched.factory, sched.org_id, slot_id, why, done, ready, at, floor,
                                          stops.get(slot_id), connected=live,
                                          photo_ok=lambda rid: can_photo(sched.rt, rid))
        if claimed is None and why == 'LINK_LOST' and item is not None and not sched.user_holds(item['robot_id']):
            # SIM-REAL-1556: 받을 로봇이 없으면 다시 붙은 원래 로봇이 이어 간다 (대기조 출발 없음 = 한 임무 한 몸 그대로).
            # 사람 STOP 잠금 · 넘어짐 · 사람 조종권은 relink · rearm_relink 가 그대로 둔다.
            from .scheduler import rearm_relink
            rearm_relink(rt, item['robot_id'], item['run_id'])
        if claimed is None:
            if why in ('BATTERY_LOW', 'OVERHEAT') and item is not None and slot_id not in sched.sent_home:
                # 받을 로봇이 없어도 배터리 낮은 근무조는 걷기를 멈추고 충전 자리로 (8830 12/03 12:07 「배터리 0 으로 서 있다」:
                # 이전에는 원래 로봇이 계속 걸어 0 % 까지 갔다). 남은 지점은 다음 시도에서 받을 로봇이 생기면 넘어간다.
                user = await asyncio.to_thread(slot_user, sched.factory, sched.org_id, slot_id)
                source = dict(robot_id=item['robot_id'], run_id=item['run_id'], slot_id=slot_id, user_id=user)
                if user is not None and send_home(sched, source):
                    sched.sent_home.add(slot_id)
                    await asyncio.to_thread(log, sched.factory, sched.org_id, 'SHIFT_SENT_HOME', item['robot_id'], user,
                                            at, slot_id=str(slot_id), run_id=item['run_id'], reason=why)
            continue
        fallen.pop(slot_id, None)
        reopen.pop(slot_id, None)
        ready.pop(claimed['robot_id'], None)
        claimed['from_slot_id'] = slot_id
        if item is not None and sched.user_holds(item['robot_id']):
            # 확정 (DB) 동안 사람이 원래 로봇 조종권을 받았다 (12/03 5 차 반려 1): 원래 로봇이 다시 걸을 수 있으니
            # 대체를 시작하지 않는다. 확정한 칸은 FAILED 로 닫고 자른 충전 칸은 되돌린다 (settled → failed).
            sched.substitute_items[claimed['slot_id']] = claimed
            outcomes.append((claimed['slot_id'], 'FAILED', 'SOURCE_LEASE_HELD'))
            continue
        if item is not None:
            sched.substitutes[claimed['slot_id']] = dict(robot_id=item['robot_id'], run_id=item['run_id'],
                                                         slot_id=slot_id, user_id=claimed['from_user_id'], why=why)
        [(new_id, state, code)] = sched.begin(claimed, at)
        if state != 'STARTING':
            sched.substitutes.pop(new_id, None)
            await asyncio.to_thread(failed, sched.factory, sched.org_id, claimed, code)
        else:
            sched.substitute_items[new_id] = claimed
            if item is not None:  # 시작 중에도 원래 실행 resume 을 거절한다 (STARTED 전 경합, 12/03 5 차 반려 1)
                rt.__dict__.setdefault('handed_over_runs', set()).add(str(item['run_id']))
        outcomes.append((new_id, state, code))
    return outcomes


def forget(sched, at, started_items):
    """끝난 칸의 기억을 지운다 (12/05 Codex final4: 16 대가 며칠 돌면 칸마다의 표가 계속 늘었다). 남기는 것: 지금 도는 칸
    (rested · sent_home 은 도는 칸에만 묻는다), 한 시간 안에 찾은 칸 (substitute_tried 는 RETRY 간격만 본다)."""
    live = {i['slot_id'] for i in started_items}
    for name in ('rested', 'sent_home'):
        seen = sched.__dict__.get(name)
        if seen:
            seen.intersection_update(live)
    old = at - timedelta(hours=1)
    for slot_id in [k for k, t in sched.substitute_tried.items() if t < old]:
        sched.substitute_tried.pop(slot_id, None)


STOP_CONFIRM_WAIT = 10.0
# 60 초 인계 때 원본 회수 stop 의 확인을 기다리다 STOP 을 다시 보내기 시작하는 시각 (초). Codex 1203p 5 차에서 회수
# 프레임이 7.2 초 늦게 닿았다. 6 차: 시한이 지나도 원본이 움직이면 출발하지 않는다 (두 로봇이 함께 움직이는 순간 0).
SOURCE_QUIET = 3.0
# 원본이 움직이지 않는다고 볼 시간 (초): 연결된 원본의 0 출력 보고 · 보고 없음 · 연결 없음이 이만큼 이어져야 출발한다.
# 시뮬 에이전트는 서버 연결을 잃으면 실행을 PAUSED LINK_LOST 로 세운다 (executor/scenario_run.execution_disconnected).
RESTOP_EVERY = 2.0  # 원본이 아직 움직이면 STOP 을 다시 보내는 간격 (초)


def source_gate(rt, item):
    """이어 가기를 포기한 원본 실행을 대기조가 넘겨받아도 되는가 (Codex 1203p 5 · 6 차). None 이면 아직 기다린다.

    CONFIRMED: 원본이 회수 stop_ref 이상에서 0 출력을 회수 뒤에 보고했다 (상태 · 정지 사유는 보지 않는다: 이미 움직였다가
    회수된 원본은 PAUSED · 사유 없음으로 선다). STILL: 연결된 원본이 0 출력 (또는 보고 없음) 으로 SOURCE_QUIET 를 넘겼다.
    NO_LINK: 원본 연결이 SOURCE_QUIET 넘게 없다. 원본이 움직인다고 보고하는 동안은 출발하지 않고, 회수 뒤
    STOP_CONFIRM_WAIT 가 지나면 RESTOP_EVERY 마다 STOP 을 다시 보내며 기다린다 (경고 · 사건 SHIFT_SOURCE_STILL_MOVING)."""
    rid, run = item['robot_id'], str(item['run_id'])
    now = rt.clock()
    pending = rt.__dict__.setdefault('relink_stopping', {})
    rec = pending.get(rid)
    if rec is not None and rec[0] != run:
        rec = None
    gate = rt.__dict__.setdefault('source_gates', {}).setdefault(
        run, {'since': rec[2] if rec else now, 'still_since': None, 'still_peer': None, 'no_link_since': None,
              'stop_at': float('-inf'), 'resent': 0, 'done': 0})
    peer = rt.agents.get(rid)
    live = peer is not None and not peer.closing
    state = peer.state if live else {}
    fresh = live and 0 <= now - getattr(peer, 'state_received_at', float('-inf')) <= 1.0
    if fresh and str((state.get('reported_run') or {}).get('run_id')) == run:
        gate['done'] = ((state.get('reported_run') or {}).get('progress') or {}).get('done') or gate['done']
    applied = state.get('applied') if fresh else None
    moving = fresh and applied is not None and any(applied)
    if (rec is not None and fresh and not moving and (state.get('stop_ref') or 0) >= rec[1]
            and peer.state_received_at >= rec[2]):
        verdict = 'CONFIRMED'
    elif live and (moving or not fresh or rec is not None):
        # 연결된 원본: 움직인다고 보고하거나, 보고가 끊겼거나, 회수 stop 을 아직 확인하지 않았다 (회수 프레임보다 먼저
        # 보낸 resume 이 늦게 닿을 수 있다, 4 · 5 차) 면 기다린다. 회수 뒤 STOP_CONFIRM_WAIT 가 지나면 STOP 을 다시 보낸다.
        gate['still_since'] = gate['no_link_since'] = None
        if rec is not None and now - gate['since'] > STOP_CONFIRM_WAIT and now - gate['stop_at'] >= RESTOP_EVERY:
            rt.apply(rt.arbiter.revoke(rid, op=None, cause='run_paused'))  # 잠그지 않고 0 으로 (run_paused)
            pending[rid] = (run, rt.arbiter.robot(rid).stop_ref, rec[2])
            gate['stop_at'] = now
            gate['resent'] += 1
            log_.warning('Source not confirmed stopped after its revoke (moving=%s); STOP resent, the standby waits: '
                         'robot=%s run=%s', moving, rid, run)
        return None
    else:
        # 연결 없음, 또는 회수할 것이 없던 (계획된 끊김) 원본의 0 출력 보고: 각자 SOURCE_QUIET 동안 이어져야 출발한다.
        # Codex 1203p 7 차: 두 시계를 따로 잰다. 끊겨 있던 시간은 STILL 에 섞이지 않고 (재접속 뒤 첫 0 출력부터 3 초),
        # 연결된 0 출력 시간도 NO_LINK 에 섞이지 않는다 (끊긴 순간부터 3 초). 연결이 바뀌면 (새 peer) STILL 을 다시 잰다.
        if live:
            gate['no_link_since'] = None
            if gate['still_since'] is None or gate['still_peer'] != id(peer):
                gate['still_since'], gate['still_peer'] = now, id(peer)
            if now - gate['still_since'] < SOURCE_QUIET:
                return None
            verdict = 'STILL'
        else:
            gate['still_since'] = gate['still_peer'] = None
            if gate['no_link_since'] is None:
                gate['no_link_since'] = now
            if now - gate['no_link_since'] < SOURCE_QUIET:
                return None
            verdict = 'NO_LINK'
    pending.pop(rid, None)
    return verdict


REST = {'OVERHEAT': (timedelta(minutes=30), '과열 쉬기'), 'FALLEN': (timedelta(minutes=30), '넘어짐 회수')}
# 과열 30 분: 시뮬 엉덩이 열 시정수 3050 s (apps/simagent/vitals.mjs THERMAL) 로 62 °C 가 주의 50 °C 아래 (약 45 °C) 로 식는 시간.
# 넘어짐 30 분: 사람이 가서 세우고 몸을 보는 시간 (가정, 실측 아님).


def rest(factory, org_id, robot_id, at, why, slot_id):
    """원래 로봇의 쉬는 칸 (MAINTENANCE, 지금부터 REST 동안) 하나와 SHIFT_RESTING. 이미 정비 칸 안이면 None.
    정비 칸이라 대신 맡기 후보에서 빠지고 (BLOCKING) 충전도 켜지 않으며, 그 사이 이 로봇의 순찰은 claim_due 가 건너뛴다."""
    span, memo = REST[why]
    with factory() as db, db.begin():
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(str(robot_id)))
                          .with_for_update(key_share=True))
        if robot is None or robot.simulation is not True or robot.owner_user_id is None:
            return None
        if db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                ScheduleSlot.kind == 'MAINTENANCE', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).limit(1)):
            return None
        row = ScheduleSlot(org_id=org_id, robot_id=robot.id, kind='MAINTENANCE', start_at=at, end_at=at + span,
                           memo=f'{memo} · 자동', created_by=robot.owner_user_id)
        db.add(row)
        db.flush()
        db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_RESTING', severity='WARN', robot_id=robot.id,
            user_id=robot.owner_user_id, at=at, data=dict(slot_id=str(row.id), from_slot_id=str(slot_id), reason=memo,
                                                          minutes=int(span.total_seconds() // 60), why=why,
                                                          until=(at + span).isoformat()))))
        return row.id


def slot_user(factory, org_id, slot_id):
    with factory() as db:
        return db.scalar(select(ScheduleSlot.confirmed_by).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id == slot_id))


def log(factory, org_id, code, robot_id, user_id, at, **data):
    with factory() as db, db.begin():
        db.add(render(db, Event(org_id=org_id, category='RUN', code=code, severity='WARN', robot_id=UUID(str(robot_id)),
                                user_id=user_id, at=at, data=dict(data, action=data.get('reason')))))


CHARGE_PCT_PER_H = 100 * 6.4 / 8.0  # 시뮬 충전 속도 80 %/h (0→100 75 분 · 팀장 12/05) = apps/simagent/vitals.mjs CHARGER = simulation.CHARGE_PCT_PER_H
CHARGE_STEP = timedelta(minutes=5)
READY_PCT = 80.0  # 자동 충전을 편성 순찰 칸 앞에서 끊어도 되는 배터리 (순찰 한 번 · 80 분 걷기 넉넉)


def charge_minutes(soc):
    """soc 에서 scheduler.CHARGE_FULL 까지 시뮬 충전기로 걸리는 시간, 5 분 단위로 올림 (최소 10 분)."""
    from .scheduler import CHARGE_FULL
    need = timedelta(hours=max(0.0, CHARGE_FULL - soc) / CHARGE_PCT_PER_H)
    return max(timedelta(minutes=10), CHARGE_STEP * -(-need // CHARGE_STEP))


def open_charge(factory, org_id, robot_id, soc, at, reason, min_pct=None):
    """쉬는 조 로봇의 충전 칸 (BATTERY_SWAP, 지금부터 다 찰 때까지) 하나를 만든다. 이미 충전 칸 안이면 None.

    시뮬의 배터리 교체 칸은 자리와 상관없이 충전한다 (scheduler.charging). 칸 안의 그 로봇 순찰은 claim_due 가
    CHARGING 으로 건너뛰고, 근무조 칸이면 대기조가 대신 맡는다."""
    with factory() as db, db.begin():
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(str(robot_id)))
                          .with_for_update(key_share=True))
        if (robot is None or robot.archived_at is not None or robot.simulation is not True or robot.shift_crew is None
                or robot.demo is not True or robot.owner_user_id is None):  # 충전 칸으로 충전하는 몸은 데모 시뮬뿐 (charging)
            return None
        if db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).limit(1)):
            return None
        end = at + charge_minutes(soc)
        # 정비 중이면 열지 않고, 곧 정비가 잡혀 있으면 그 앞에서 끝낸다 (12/03 재검토 3 차 1: 정비 중 충전 ON)
        end = min([end] + list(db.scalars(select(ScheduleSlot.start_at).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.robot_id == robot.id, ScheduleSlot.kind == 'MAINTENANCE', ScheduleSlot.start_at < end,
            ScheduleSlot.end_at > at))))
        # 편성 순찰 칸 (CONFIRMED) 을 덮지 않는다 (8830 12/03 K-11: 22:19 자동 충전이 23:59 까지라 편성 충전 뒤
        # 23:42 순찰이 CHARGING 으로 건너뛰어짐). 순찰 시작 기준 (min_pct) 까지 찰 수 있는 첫 순찰 칸 앞에서 끝낸다.
        # 그보다 이른 칸은 막지 않는다: 덜 찬 채 나갔다 다시 바닥나는 되풀이를 막는 칸 안 규칙 (test_shift_rotation
        # BATTERY_LOW 뒤 10:40 칸) 을 그대로 두려고, 순찰 한 번을 넉넉히 걷는 READY_PCT 까지 찰 수 있는 칸만 본다.
        ready = at + timedelta(hours=max(0.0, max(READY_PCT, min_pct or 0) - soc) / CHARGE_PCT_PER_H)
        patrol = db.scalar(select(ScheduleSlot.start_at).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.robot_id == robot.id, ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.start_at >= max(ready, at),
            ScheduleSlot.start_at < end).order_by(ScheduleSlot.start_at).limit(1))
        if patrol is not None:
            end = patrol
        if end <= at:
            return None
        row = ScheduleSlot(org_id=org_id, robot_id=robot.id, kind='BATTERY_SWAP', start_at=at, end_at=end,
                           memo=f'자동 충전 · 배터리 {round(soc)} %', created_by=robot.owner_user_id)
        db.add(row)
        db.flush()
        db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_CHARGE_STARTED', severity='INFO',
            robot_id=robot.id, user_id=robot.owner_user_id, at=at, data=dict(
                slot_id=str(row.id), reason=reason, action=reason, soc=soc, until=end.isoformat()))))
        return row.id


def end_charge(factory, org_id, robot_ids, at):
    """사람이 조종권을 쥔 로봇의 지금 충전 칸 (BATTERY_SWAP, 자동 · 예약 모두) 을 `at` 에 끝낸다 (12/03 4 차 반려 a).

    충전 칸이 남아 있으면 가용성이 CHARGING 이고 다음 틱에 다시 켜진다. 막 시작한 칸 (start == at) 은 지운다.
    잠금 차례는 일정 PATCH 와 같게 로봇 행 → 칸 행."""
    # 잠긴 행 (다른 트랜잭션) 은 기다리지 않고 남긴다 (12/03 9 차 반려 1: 한 로봇의 잠긴 충전 칸이 틱 전체를 막아 다른
    # 로봇의 순찰 · 자동 충전이 밀렸다). 남은 칸은 claim_due 가 그 로봇 순찰만 미루고 다음 틱에 다시 끝낸다.
    # 돌려주는 값: 잠겨서 끝내지 못한 칸이 남은 로봇 id 들 (부른 쪽이 다음 틱에 다시 부른다, 10 차 반려 1).
    left = set()
    with factory() as db, db.begin():
        for rid in sorted(robot_ids):
            live = (ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == UUID(rid), ScheduleSlot.kind == 'BATTERY_SWAP',
                    ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at)
            if db.scalar(select(Robot.id).where(Robot.org_id == org_id, Robot.id == UUID(rid))
                         .with_for_update(key_share=True, skip_locked=True)) is None:
                if db.scalar(select(ScheduleSlot.id).where(*live).limit(1)) is not None:
                    left.add(rid)
                continue
            every = set(db.scalars(select(ScheduleSlot.id).where(*live)))
            rows = db.scalars(select(ScheduleSlot).where(*live).with_for_update(skip_locked=True)).all()
            if every - {row.id for row in rows}:
                left.add(rid)
            for row in rows:
                if row.start_at >= at:
                    db.delete(row)
                else:
                    row.end_at = at
    return left


async def recharge(sched, at):
    """조 (shift_crew) 시뮬 로봇이 임무 없이 run_min_battery_pct 아래로 서 있고 충전 중이 아니면 충전 칸을 연다.

    8830 12/03: 근무조 칸이 09:00 부터 BATTERY_LOW 로 건너뛰어졌지만 아무도 충전을 시작하지 않아 0 % 로 섰다
    (정해진 충전 칸은 11 시 무렵). 도크 충전 (pose_charge) 이 켜진 로봇은 그대로 둔다."""
    import asyncio
    rt, settings = sched.rt, sched.settings
    if settings is None or not settings.shift_change_times:
        return
    for rid, peer in list(rt.agents.items()):
        if peer.closing or not peer.simulation or at - sched.recharged.get(rid, at - RETRY * 6) < RETRY * 6:
            continue
        soc = (peer.state.get('battery') or {}).get('soc')
        run = (peer.state.get('reported_run') or {}).get('status')
        sent = sched.charge_sent.get(rid)
        lease = rt.arbiter.robot(rid)
        if (lease.holder and lease.holder.holder_type == 'USER') or lease.request or lease.transfer:
            continue  # 사람이 조종 중 (또는 받는 중): 충전 중에는 몸이 움직이지 않는다 (12/03 재검토 3 차 1)
        if (soc is None or soc >= settings.run_min_battery_pct or (run is not None and run not in ACTIVE_DONE)
                or rid in getattr(rt, 'scheduled_runs', {}) or any(str(p.get('robot_id')) == rid
                                                                   for p in sched.pending.values())
                or (sent is not None and sent[0] is peer and sent[1].get('on') is True)):
            continue
        sched.recharged[rid] = at  # 1 분에 한 번만 본다 (칸이 있으면 open_charge 가 아무것도 하지 않는다)
        await asyncio.to_thread(open_charge, sched.factory, sched.org_id, rid, soc, at, 'BATTERY_LOW',
                                settings.run_min_battery_pct)


ACTIVE_DONE = {'COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'}
FAILED_RETRY_FOR = timedelta(minutes=90)  # 실패 · 건너뜀 칸의 받을 로봇을 다시 찾는 기한 (자리 순찰 칸 80 분보다 길게, claim 이 칸 끝에서 멈춤)



async def settled(sched, outcomes):
    """After the start machine: send the source home once its substitute STARTED; note a failed substitute."""
    import asyncio
    for slot_id, state, code in outcomes:
        item = sched.substitute_items.get(slot_id)
        if item is None or state == 'STARTING':
            continue
        sched.substitute_items.pop(slot_id, None)
        source = sched.substitutes.pop(slot_id, None)
        if state == 'STARTED':
            if source is not None:
                # 받은 로봇이 돌기 시작했으면 원래 실행은 다시 걷지 않는다: 복귀를 못 보냈어도 (사람 조종권 등)
                # 그 실행의 resume 을 서버가 거절한다 (realtime.send_run · 12/03 4 차 반려 b).
                sched.rt.__dict__.setdefault('handed_over_runs', set()).add(str(source['run_id']))
                if source.get('why') not in ('FALLEN', 'LINK_LOST'):  # 넘어진 몸은 사람이 회수 · 멈춘 실행은 조종권이 없다
                    send_home(sched, source)
        else:
            if source is not None:  # 대체가 물렸다: 원래 실행은 다시 재개할 수 있다
                sched.rt.__dict__.get('handed_over_runs', set()).discard(str(source['run_id']))
            await asyncio.to_thread(failed, sched.factory, sched.org_id, item, code)


# 관제 1 쪽 근무 6 자리 (duty_roles · 팀장 12/04 · 12/05). 켜기: FH_DUTY_SEATS=1 (운영 · 격리 실서버). 기본 꺼짐: 이 틱
# 앞의 교대 · 대신 맡기 시험들은 로봇 두세 대의 조를 직접 본다.
SEAT_PATROL = timedelta(minutes=80)   # 자리 배정이 여는 순찰 칸 (duty_fill PATROL_MIN). 실행은 경로를 다 돌면 끝난다
SEAT_INSPECT = timedelta(minutes=60)  # 점검 자리 칸 (MAINTENANCE · 그동안 충전 꺼짐 · 순찰 건너뜀)
SEAT_MEMO = '자리 배정'
SEAT_COOLDOWN = timedelta(minutes=5)  # 순찰을 시작하지 못한 로봇에 새 순찰 칸을 다시 열기까지 (첫 실패)
SEAT_COOLDOWN_MAX = timedelta(minutes=60)  # 거듭 실패하면 5 · 10 · 20 · 40 · 60 분으로 물러난다 (이 창 안의 실패 수로 셈)
START_FAILS = ('EXECUTION_UNAVAILABLE', 'PLAN_UNAVAILABLE', 'MAP_VERSION_MISMATCH', 'NAV_UNAVAILABLE',
               'FLOOR_TRANSITION_UNSUPPORTED', 'RUN_PRECHECK_FAILED',
               # 기록 장치가 막힌 로봇 (실행 보고 격리 뒤 에이전트가 새 실행을 RECORDING_UNAVAILABLE 로 거절). 12/06 8830:
               # 이 둘이 빠져 K-03 · K-05 에 5 초마다 새 칸을 열어 40 분에 실패 칸 400 개가 쌓였다 (K03-STORM-0440)
               'RECORDING_UNAVAILABLE', 'RECORDING_REJECTED')
SEAT_RELIEVE = '충전 자리 교대'       # 대신 맡기 까닭: 충전 자리가 비어 순찰 로봇을 찬 대기조와 바꿈


def patrols_now(factory, org_id, at):
    """지금 도는 (또는 막 연 · 시작 중인) 조 시뮬 순찰 칸 수 (seat_rows 의 'run' · 'starting' 과 같은 칸)."""
    with factory() as db:
        return db.scalar(select(func.count(ScheduleSlot.id)).join(Robot, (Robot.org_id == ScheduleSlot.org_id)
            & (Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'CONFIRMED',
            ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at, Robot.simulation.is_(True), Robot.shift_crew.is_not(None),
            Robot.archived_at.is_(None), ScheduleSlot.run_state.is_(None) | ScheduleSlot.run_state.in_(('STARTING', 'STARTED'))))


def seat_cooldown(fails):
    """시작 실패 n 번째 (최근 SEAT_COOLDOWN_MAX 안) 뒤 새 순찰 칸을 열지 않는 시간: 5 분에서 두 배씩, 60 분 상한."""
    return min(SEAT_COOLDOWN * 2 ** max(0, min(fails, 8) - 1), SEAT_COOLDOWN_MAX)


def seats_on():
    import os
    return os.environ.get('FH_DUTY_SEATS') == '1'


def seat_rows(factory, org_id, at):
    """조 시뮬 로봇 (shift_crew 있음 · 보관 안 됨) 과 지금 칸 종류: [(id, name, crew, group, {kind}, run_slot_end)]."""
    with factory() as db:
        robots = list(db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew.is_not(None)).order_by(Robot.name)))
        kinds = {}
        for rid, kind, state in db.execute(select(ScheduleSlot.robot_id, ScheduleSlot.kind, ScheduleSlot.run_state).where(
                ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id.in_([r.id for r in robots]),
                ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at,
                ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE')) | ScheduleSlot.run_state.in_(('STARTING', 'STARTED'))
                | ((ScheduleSlot.kind == 'CONFIRMED') & ScheduleSlot.run_state.is_(None)))):
            # 방금 연 순찰 칸 (아직 잡지 않음 · run_state 없음) 과 STARTING 칸은 'starting' (seat_bots 가 순찰로 셈). 12/06 00:34
            # 격리 14 대: 충전을 마친 대기조 여럿이 함께 80 % 를 넘자 시작 기계가 도는 몇 초 동안 틱 (1 초) 마다 다른 로봇에
            # 칸을 하나씩 더 열어 순찰이 9 대가 됐다
            kinds.setdefault(str(rid), set()).add('run' if state == 'STARTED' else 'starting' if kind == 'CONFIRMED' else kind)
        # 방금 순찰을 시작조차 못 한 로봇 (실행 기능 · 계획 · 지도 문제): 그동안 새 칸을 열지 않는다. 12/05 격리 14 대:
        # 시뮬 카메라가 준비되지 않아 모든 순찰이 EXECUTION_UNAVAILABLE 로 곧바로 실패했고, 배정기가 틱마다 새 칸을
        # 열어 실패 칸이 1 분에 약 50 개씩 쌓였다 (대신 맡기 칸까지 같은 실패).
        for rid, fails, last in db.execute(select(ScheduleSlot.robot_id, func.count(ScheduleSlot.id),
                func.max(ScheduleSlot.run_at)).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id.in_([r.id for r in robots]), ScheduleSlot.kind == 'CONFIRMED',
                ScheduleSlot.run_state == 'FAILED', ScheduleSlot.run_code.in_(START_FAILS),
                ScheduleSlot.run_at > at - SEAT_COOLDOWN_MAX).group_by(ScheduleSlot.robot_id)):
            if last is not None and at - last < seat_cooldown(fails):
                kinds.setdefault(str(rid), set()).add('cooldown')
        return [(str(r.id), r.name, r.shift_crew, r.shift_group, kinds.get(str(r.id), set())) for r in robots]


def needs_photo(db, version):
    """시나리오 판의 임무 단계가 photo.rgb 를 쓰는가 (runs 실행 검사가 요구하는 기능과 같은 계산)."""
    from .models import MissionVersion
    for w in version.waypoints or ():
        try:
            v = db.scalar(select(MissionVersion).where(MissionVersion.mission_id == UUID(str(w['mission_id'])),
                                                       MissionVersion.number == w['mission_version']))
        except (KeyError, TypeError, ValueError):
            continue
        if v is not None and 'photo.rgb' in C.mission_capabilities([C.MissionStep.model_validate(x) for x in v.steps]):
            return True
    return False


def can_photo(rt, rid):
    """사진 순찰을 받을 수 있는가: RGB 카메라가 OK 아님이 아니고 (MISSING · 데워지는 중) 실행 검사로 photo.rgb 가 된다."""
    peer = rt.agents.get(str(rid))
    state = peer.state if peer is not None and not peer.closing else {}
    if any(d.get('kind') == 'CAMERA_RGB' and d.get('state') != 'OK'
           for d in state.get('devices') or () if isinstance(d, dict)):
        return False
    return photo_ready(rt, rid)


def photo_ready(rt, rid):
    """실행 검사 (runs.execution_capabilities) 와 같은 기준으로 photo.rgb 를 할 수 있는지. 기능을 광고한 몸이 photo.rgb 를
    SUPPORTED 로 못 받으면 (장치 보고가 비었거나 RGB 카메라가 OK 아님) False: 1 층 순찰 칸은 사진 단계가 있어 서버가
    EXECUTION_UNAVAILABLE 로 거절한다 (Codex 4 차 4: devices=[] 인 K-12 에 F-F 칸을 열었다). 광고 전 (None) 은 판단하지 않는다."""
    from .runs import execution_capabilities
    try:
        caps = execution_capabilities(rt, rid)
    except Exception:   # noqa: BLE001 깨진 광고는 실행 검사도 거절한다
        return False
    if caps is None:
        return True
    return any(a.key == 'photo.rgb' and a.state == 'SUPPORTED' for a in caps.actions)


def seat_bots(sched, rows, at):
    """배정기 입력. 사람이 조종권을 쥐었거나 받는 중인 로봇은 넣지 않는다 (배정기가 빼앗지도 조를 바꾸지도 않음)."""
    from .duty_roles import Bot
    rt, settings = sched.rt, sched.settings
    day = settings.shift_change_times and period(at, settings.shift_change_times)[0] == 'DAY'
    out = []
    for rid, name, crew, group, kinds in rows:
        starting = 'starting' in kinds or any(str(p.get('robot_id')) == rid for p in sched.pending.values())
        if sched.user_holds(rid) and not starting:
            # 시작 중인 로봇은 시작 기계가 조종권을 넘겨받는 동안 «받는 중» 으로 보인다 (12/06 가상 16 대: 06:00:30 에 연
            # 넷이 빠져 순찰 8 대). 시뮬 조 칸은 사람 조종권을 거두고 시작하므로 (scheduler preempt) 그 로봇은 순찰이다
            continue
        peer = rt.agents.get(rid)
        state = peer.state if peer is not None and not peer.closing else None
        run = ((state or {}).get('reported_run') or {}).get('status')
        soc = ((state or {}).get('battery') or {}).get('soc')
        if state is None or soc is None:
            role = 'down'   # 끊김: 일을 열지 않는다
        elif starting:
            # 시작 기계 (STOP → 풀기 → run.start) 가 도는 동안은 잠김 (latched) 으로 보여도 순찰이다. 12/06 가상 16 대:
            # 06:00:30 에 넷을 열고 2 초 뒤 그 넷이 잠김 → 'down' 으로 세어 넷을 더 열었다 (순찰 8 대)
            role = 'run'
        elif (state.get('latched') or 'cooldown' in kinds
                or ((state.get('robot_info') or {}).get('fallen')) is True):
            role = 'down'   # 잠김 (STOP · 넘어짐 · 고장) · 넘어짐 · 시작 실패 쉬기: 일을 열지 않는다
        elif 'run' in kinds or (run is not None and run not in ACTIVE_DONE) or rid in getattr(rt, 'scheduled_runs', {}):
            role = 'run'
        elif 'MAINTENANCE' in kinds:
            role = 'maint'
        elif 'BATTERY_SWAP' in kinds:
            role = 'charge'
        else:
            role = 'idle'
        # 사진 조건은 새 순찰에만 (duty_roles.needs 의 photo): 카메라 MISSING · 장치 보고 빔이어도 충전 · 점검은 받는다 (Codex 5 차 3)
        out.append(Bot(rid, name, group or 'STANDBY', role, float(soc or 0.0), (crew == 'DAY') == bool(day),
                       photo=state is not None and can_photo(rt, rid)))
    return out


def seat_write(factory, org_id, at, regroup, jobs):
    """조 바꿈 (shift_group) 과 새 칸 (순찰 CONFIRMED duty · 점검 MAINTENANCE). 순찰 칸은 그 로봇의 마지막 근무조 순찰 칸
    (배정 · 시나리오 판 · 걸음새 · 확정한 사람) 을 본뜬다. 지금 · 곧 시작할 칸이 있으면 열지 않는다. 돌려주는 값: 연 칸 수."""
    opened = 0
    with factory() as db, db.begin():
        for rid, group in regroup:
            robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(rid))
                              .with_for_update(key_share=True, skip_locked=True))
            if robot is not None and robot.shift_crew is not None and robot.simulation is True:
                robot.shift_group = group
        for rid, kind in jobs:
            robot_id = UUID(rid)
            busy = db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot_id,
                ScheduleSlot.start_at <= at + RETRY * 6, ScheduleSlot.end_at > at,
                ScheduleSlot.kind.in_(('CONFIRMED', 'MAINTENANCE')), LIVE).limit(1))
            if busy is not None:
                continue
            if kind == 'maint':
                owner = db.scalar(select(Robot.owner_user_id).where(Robot.org_id == org_id, Robot.id == robot_id))
                if owner is None:
                    continue
                db.add(ScheduleSlot(org_id=org_id, robot_id=robot_id, kind='MAINTENANCE', start_at=at,
                                    end_at=at + SEAT_INSPECT, memo=f'{SEAT_MEMO} · 점검', created_by=owner))
                opened += 1
                continue
            # 본은 배정이 살아 있는 (ACTIVE) 마지막 근무조 칸. 그 가운데 로봇이 지금 떠 있는 시뮬 월드의 승인 층 칸을 먼저 고른다
            # (팀장 12/06 21:3x: 관제 8 칸은 큰 공장 1 층, 8 칸 밖은 다른 현장). 근무조 시뮬을 1 층 월드로 옮겨도 다른 현장
            # 배정 · 일정을 지우지 않고, 1 층 월드에 뜬 로봇은 1 층 칸을, 현장 월드에 뜬 로봇은 그 현장 칸을 본뜬다.
            # 맞는 칸이 없으면 앞 판처럼 마지막 ACTIVE 칸 (DUTY-1F-2058.md 10 절).
            live = (select(ScheduleSlot).join(Assignment, (Assignment.org_id == ScheduleSlot.org_id)
                & (Assignment.id == ScheduleSlot.assignment_id)).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id == robot_id, ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.duty.is_(True),
                ScheduleSlot.sim_history.is_(False), Assignment.status == 'ACTIVE', Assignment.robot_id == robot_id)
                .order_by(ScheduleSlot.start_at.desc()).limit(1))
            last = None
            floor = world_floor(db, org_id, robot_id)
            if floor is not None:
                last = db.scalar(live.join(ScenarioVersion, (ScenarioVersion.scenario_id == ScheduleSlot.scenario_id)
                    & (ScenarioVersion.number == ScheduleSlot.scenario_version)).where(ScenarioVersion.floor_ids.any(floor)))
            last = last or db.scalar(live)
            if last is None:
                continue
            db.add(ScheduleSlot(org_id=org_id, robot_id=robot_id, kind='CONFIRMED', start_at=at, end_at=at + SEAT_PATROL,
                                scenario_id=last.scenario_id, scenario_version=last.scenario_version, gait=last.gait,
                                assignment_id=last.assignment_id, memo=f'{SEAT_MEMO} · 순찰', duty=True,
                                confirmed_by=last.confirmed_by, created_by=last.created_by))
            opened += 1
    return opened


def world_floor(db, org_id, robot_id):
    """로봇이 떠 있는 시뮬 월드 (factory_site · site_*) 와 짝인 승인 현장 층 id, 없으면 None."""
    from .ui1_factory import approved_yard, field_world
    world = field_world(db.scalar(select(Robot.sim_world_id).where(Robot.org_id == org_id, Robot.id == robot_id)))
    yard = approved_yard(db, org_id, world) if world is not None else None
    return yard.floor_id if yard is not None else None


def seat_jobs(jobs, relieve, hold):
    """needs 의 일 가운데 칸으로 쓸 것. 충전 자리 교대 ('relieve' 바로 뒤 'run') 의 받는 쪽은 칸을 열지 않는다: 교대가 서면
    claim 이 그 로봇에 대신 맡기 칸을 열고, 교대가 보류 (한 번에 하나 · 내린 로봇이 아직 걷는 중) 면 아무것도 열지 않는다.
    12/06 격리 00:34 · 가상 08:35: 보류된 교대의 받는 쪽을 보통 순찰로 열어 틱 (1 초) 마다 순찰이 한 대씩 늘었다 (4 → 9 · 10 대)."""
    paired = {jobs[i + 1][0] for i, (_, kind) in enumerate(jobs[:-1]) if kind == 'relieve' and jobs[i + 1][1] == 'run'}
    return [(rid, kind) for rid, kind in jobs
            if kind == 'maint' or (kind == 'run' and rid not in paired and not relieve and not hold)]


async def seat_keeper(sched, at, started_items):
    """근무 6 자리 (duty_roles). 조를 나누고 일을 연다. 돌려주는 값: 충전 자리 교대로 넘길 {slot_id: (까닭, 끝낸 지점, item)}.
    지금 시간대 조 · 교대 (rotate) 는 그대로 두고, 그 뒤 자리를 고를 때 지금 조를 먼저 고른다 (duty_roles 머리말)."""
    import asyncio
    from .duty_roles import needs, regroup
    if not seats_on() or not sched.settings.shift_change_times:
        return {}
    rows = await asyncio.to_thread(seat_rows, sched.factory, sched.org_id, at)
    bots = seat_bots(sched, rows, at)
    moves, jobs = regroup(bots), needs(bots, tick=RETRY.total_seconds() * 3 / 60)
    # 교대 전 인계 보류 · 혼잡 시간 보류 안에는 새 순찰 칸을 열지 않는다 (claim_due 가 어차피 SKIPPED 로 둔다)
    hold = (holding(at, sched.settings.shift_change_times, sched.settings.shift_handover_min) is not None
            or busy(at, sched.settings.busy_hours))
    relieve = {rid for rid, kind in jobs if kind == 'relieve'}
    # 한 번에 하나: 내린 로봇이 충전 자리로 걸어가는 동안 (아직 실행 중으로 보임) 다시 내리지 않는다
    relieving = sched.__dict__.setdefault('seat_relieving', {})
    for rid, since in list(relieving.items()):
        if at - since > timedelta(minutes=10):
            relieving.pop(rid)
    if relieving:
        relieve = set()
    relieving.update(dict.fromkeys(relieve, at))
    write = seat_jobs(jobs, relieve, hold)
    if moves or write:
        opened = await asyncio.to_thread(seat_write, sched.factory, sched.org_id, at, moves, write)
        if moves:
            sched.shift_log.append(dict(at=at.isoformat(), seats=moves, opened=opened))
            log_.info('duty seats %s opened %s', moves, opened)
    for rid, kind in jobs:
        if kind == 'charge':
            soc = next(b.soc for b in bots if b.id == rid)
            await asyncio.to_thread(open_charge, sched.factory, sched.org_id, rid, soc, at, SEAT_MEMO)
    want = {}
    for item in started_items:
        if item['robot_id'] in relieve and not item['lost']:
            peer = sched.rt.agents.get(item['robot_id'])
            done = (((peer.state.get('reported_run') or {}).get('progress') or {}).get('done') or 0) if peer else 0
            want[item['slot_id']] = (SEAT_RELIEVE, done, item)
    return want


# 조 없는 고정 시뮬 (무너진 집 · 장애물 경기장 K-10 처럼 한 세계에 늘 붙은 시뮬, 데모 아님): 팀장 12/05 15:39 · 12/06 05:38
# 「12/10 까지 로봇 임무 시뮬은 계속 돌아가야」. 자리 배정 (seat_keeper) 은 조 (shift_crew) 로봇만 보므로, 여기서 칸이 없고
# 서 있는 고정 시뮬에 그 로봇의 마지막 확정 칸 (배정 · 시나리오 판) 을 본뜬 걷기 칸을 다시 열고, 배터리가 낮으면 충전 칸을
# 연다 (scheduler.charging 이 이 로봇에도 충전기를 켠다). 교대 · 대신 맡기 (claim 은 shift_crew 로봇만 고름) 와는 무관하다.
FIXED_WALK = timedelta(minutes=80)
FIXED_MEMO = '상시 시뮬 · 걷기'
FIXED_COOLDOWN = SEAT_COOLDOWN  # 실패한 걷기 칸 뒤 새 칸까지
# 고정 시뮬 충전 칸 = 배터리 교체 (조정 12/07 07:56: 대신 맡을 로봇이 없어 27 % 에서 80 %/h 충전 55 분을 근무 중 앉아 있었다).
# 실기 Go2 X 처럼 꺼서 배터리를 바꿔 끼우는 시간 [가정 5 분] 뒤 100 % (apps/simagent/child.mjs SWAP · simmgr FH_SIM_FIXED_ROBOTS)
FIXED_SWAP = timedelta(minutes=5)
SWAP_REFLECT = timedelta(minutes=1)  # 끝난 교체가 state 에 닿기를 기다리는 동안 (fixed_walk)


def fixed_swap(robot_id):
    """이 고정 시뮬이 배터리 교체 (FIXED_SWAP) 를 하는가. simmgr 가 FH_SIM_FIXED=1 (child.mjs SWAP) 을 주는 같은 목록
    FH_SIM_FIXED_ROBOTS 에 있을 때만. 없으면 예전 그대로 다 찰 때까지 충전 (Codex VERIFY-AME2-GAP 막음 2, 12/07 09:36)."""
    return str(robot_id) in {i.strip() for i in os.environ.get('FH_SIM_FIXED_ROBOTS', '').split(',') if i.strip()}
# 쉼을 거는 끝: 실패만이 아니라 건너뜀 · 놓침도. 8830 12/06 09:15 무너진 집 칸이 SKIPPED · SAFETY_STOP (에이전트
# safety_reason sim_stale) 로 닫히자 쉼 없이 30 초 뒤 새 칸이 열려 약 1 분마다 쌓였다.
FIXED_REST = ('FAILED', 'SKIPPED', 'MISSED', 'ABORTED')
FIXED_OPEN = ('STARTING', 'STARTED')
FIXED_END_EVENTS = ('SCHEDULE_RUN_FAILED', 'SCHEDULE_RUN_SKIPPED', 'SCHEDULE_RUN_MISSED')  # scheduler.settle 의 DONE 아닌 끝
FIXED_END_LOOK = timedelta(hours=3)  # 끝 사건을 찾는 범위 (걷기 칸 80 분 두 번 + 여유)


def fixed_resting(ended_at, at):
    """이 칸 끝 뒤 고정 시뮬이 쉬는 중인가 (새 걷기 칸을 열지 않음). ended_at = 이 서버가 그 칸을 DONE 아닌 끝으로
    처리한 시각 (fixed_ended 한 곳에 기록, Codex 3 차 12/06 11:14: 경우별 덧대기 대신 기준 하나)."""
    return ended_at is not None and ended_at > at - FIXED_COOLDOWN


def fixed_ended(ends, slot_id, robot_id, at):
    """서버가 칸을 DONE 아닌 끝 (FAILED · MISSED · SKIPPED · ABORTED · 시간 넘김) 으로 처리한 시각을 남기는 단 한 곳.
    ends: 칸 id -> (로봇 id, 시각). 같은 칸은 처음 처리한 시각만 (setdefault). 부르는 곳: Scheduler.tick (그 틱에 정한
    끝, DB 에 쓰기 전) · claim_due 의 settle · fixed_rows (재시작 등으로 이 서버가 처음 보는 끝난 칸)."""
    ends.setdefault(slot_id, (str(robot_id), at))


def fixed_sim(robot):
    return bool(robot is not None and robot.simulation is True and robot.shift_crew is None and robot.demo is not True
                and robot.archived_at is None)


def fixed_rows(factory, org_id, at, ends=None):
    """[(id, owner_user_id, {kind})] 고정 시뮬 (도는 몸) 과 지금 · 곧 칸 종류.
    ends: 칸 id -> (로봇 id, 서버가 DONE 아닌 끝으로 처리한 시각), fixed_ended 기록 (Scheduler 가 들고 있음)."""
    ends = {} if ends is None else ends
    live = set()
    with factory() as db:
        robots = [r for r in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew.is_(None), Robot.sim_state == 'ACTIVE')) if fixed_sim(r)]
        kinds = {}
        if robots:
            ids = [r.id for r in robots]
            # DB 의 끝 사건 (일정기가 칸을 DONE 아닌 끝으로 닫으며 그 틱 시각으로 남김, scheduler.note): 재시작 뒤에도
            # 이 시각부터 5 분 (Codex 4 차 12/06 11:55). 예정 끝 · 실행 기록과 무관하게 사건 시각으로만 본다.
            logged = {}
            for rid, slot, ended_at in db.execute(select(Event.robot_id, Event.data['slot_id'].astext, Event.at).where(
                    Event.org_id == org_id, Event.robot_id.in_(ids), Event.code.in_(FIXED_END_EVENTS),
                    Event.at <= at, Event.at > at - FIXED_END_LOOK)):
                if slot:
                    sid = UUID(slot)
                    logged[sid] = min(logged.get(sid, ended_at), ended_at)
                    live.add(sid)
                    fixed_ended(ends, sid, rid, logged[sid])
            for sid, rid, kind, state, end_at in db.execute(select(ScheduleSlot.id, ScheduleSlot.robot_id,
                    ScheduleSlot.kind, ScheduleSlot.run_state, ScheduleSlot.end_at)
                    .outerjoin(Run, (Run.org_id == ScheduleSlot.org_id) & (Run.id == ScheduleSlot.run_id)).where(
                    ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id.in_(ids),
                    # 끝 처리 안 된 칸 (STARTING · STARTED) 은 예정 끝이 얼마나 지났든 본다 (일정기가 늦어도 end_at + 60 초
                    # 뒤 RUN_REPORT_LOST 로 닫음). 끝난 칸은 사건이 없을 때 처음 본 시각을 쓰려고 걷기 한 번 길이만큼 본다
                    ScheduleSlot.start_at <= at + RETRY * 6, (ScheduleSlot.end_at > at - FIXED_COOLDOWN)
                    | ScheduleSlot.run_state.in_(FIXED_OPEN)
                    | (ScheduleSlot.run_state.in_(FIXED_REST) & (ScheduleSlot.end_at > at - FIXED_WALK))
                    | (Run.ended_at > at - FIXED_COOLDOWN))):
                live.add(sid)
                if state in FIXED_REST:
                    fixed_ended(ends, sid, rid, at)  # 끝 사건이 없는 끝난 칸 (예전 기록 등): 이 서버가 처음 본 지금
                elif end_at > at and (state is None or state in FIXED_OPEN):
                    kinds.setdefault(str(rid), set()).add(kind)
                elif state in FIXED_OPEN:
                    # 예정 끝을 넘긴 실행이 아직 끝 처리 안 됨: 끝 처리된 뒤 (DONE 이면 바로, 아니면 그 시각 + 5 분) 판단
                    kinds.setdefault(str(rid), set()).add('closing')
        for sid, (rid, ended_at) in list(ends.items()):
            if fixed_resting(ended_at, at):
                kinds.setdefault(rid, set()).add('cooldown')
            elif sid not in live:  # 쉼이 지났고 조회에서도 빠진 기록만 잊는다 (창에서 빠져도 쉼은 기록 + 5 분까지,
                ends.pop(sid, None)  # 쉼이 지났어도 조회에 남은 칸은 다시 「처음 봄」 이 되지 않게 남김)
        return [(str(r.id), r.owner_user_id, kinds.get(str(r.id), set())) for r in robots]


def fixed_write(factory, org_id, robot_id, at, kind, soc=None):
    """고정 시뮬 칸 하나: 'walk' = 마지막 확정 칸을 본뜬 CONFIRMED 80 분, 'charge' = BATTERY_SWAP (FH_SIM_FIXED_ROBOTS 에
    있으면 배터리 교체 FIXED_SWAP, 없으면 다 찰 때까지)."""
    with factory() as db, db.begin():
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(robot_id))
                          .with_for_update(key_share=True))
        if not fixed_sim(robot) or robot.owner_user_id is None:
            return None
        if db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                ScheduleSlot.start_at <= at + RETRY * 6, ScheduleSlot.end_at > at,
                ScheduleSlot.kind.in_(('CONFIRMED', 'MAINTENANCE', 'BATTERY_SWAP')), LIVE).limit(1)) is not None:
            return None
        if kind == 'charge':
            swap = fixed_swap(robot.id)
            row = ScheduleSlot(org_id=org_id, robot_id=robot.id, kind='BATTERY_SWAP', start_at=at,
                               end_at=at + (FIXED_SWAP if swap else charge_minutes(soc or 0.0)),
                               memo=f"{FIXED_MEMO} · {'배터리 교체' if swap else '충전'} {round(soc or 0)} %",
                               created_by=robot.owner_user_id)
        else:
            # 사용자가 일정에 넣은 칸이 늘 이긴다 (12/06 18:00 조정 · 12/03 결정 「예약 칸 건너뛰지 않음」). 걷기는 칸 끝에
            # 멈추지 않으므로, 걷기 한 번 길이 (80 분) 안에 시작하는 사람 칸이 있으면 열지 않고 비켜 준다. 열면 그 칸이
            # SKIPPED RUN_ACTIVE 가 된다 (17:35:34 고정 걷기 → 17:40 사용자 칸, MISSION-FLOW-1656 K-19).
            if db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                    ScheduleSlot.start_at < at + FIXED_WALK, ScheduleSlot.end_at > at,
                    ScheduleSlot.kind.in_(('CONFIRMED', 'MAINTENANCE', 'BATTERY_SWAP')),
                    ScheduleSlot.memo.is_distinct_from(FIXED_MEMO), ScheduleSlot.run_state.is_(None)).limit(1)) is not None:
                return None
            last = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.assignment_id.is_not(None),
                ScheduleSlot.sim_history.is_(False)).order_by(ScheduleSlot.start_at.desc()).limit(1))
            assignment = last and db.get(Assignment, last.assignment_id)
            if assignment is None or assignment.status != 'ACTIVE':
                return None
            row = ScheduleSlot(org_id=org_id, robot_id=robot.id, kind='CONFIRMED', start_at=at, end_at=at + FIXED_WALK,
                               scenario_id=last.scenario_id, scenario_version=last.scenario_version, gait=last.gait,
                               assignment_id=last.assignment_id, memo=FIXED_MEMO,
                               confirmed_by=last.confirmed_by, created_by=last.created_by)
        db.add(row)
        db.flush()
        return row.id


async def fixed_walk(sched, at):
    """고정 시뮬이 칸 없이 서 있으면 걷기 칸 (배터리 낮으면 충전 칸) 을 연다. 사람이 쥔 로봇 · 끊김 · 잠김 · 넘어짐은 둔다."""
    import asyncio
    rt, settings = sched.rt, sched.settings
    if settings is None:
        return
    last = sched.__dict__.setdefault('fixed_seen', {})
    ends = sched.__dict__.setdefault('fixed_ends', {})
    rows = await asyncio.to_thread(fixed_rows, sched.factory, sched.org_id, at, ends)
    # SIM-REAL-1556: 고정 시뮬은 대신 맡기가 없으니 끊겼다 붙으면 원래 몸이 이어 간다 (scheduler.relink 가 이 표를 본다)
    rt.__dict__['fixed_sim_ids'] = {rid for rid, *_ in rows}
    for rid, owner, kinds in rows:
        if kinds or at - last.get(rid, at - RETRY * 6) < RETRY * 3:
            continue
        peer = rt.agents.get(rid)
        state = peer.state if peer is not None and not peer.closing else None
        soc = ((state or {}).get('battery') or {}).get('soc')
        run = ((state or {}).get('reported_run') or {}).get('status')
        # safety_reason (시뮬 멈칫 sim_stale 등) 이 있으면 scheduler.unready 가 SKIPPED · SAFETY_STOP 으로 닫을 칸이라 열지 않는다
        # 잠금: 시뮬의 자동 잠금 (LINK_LOST · LEASE_END · BOOT, latch_kind AUTO) 은 건너뛰지 않는다. 칸 시작이 그 잠금을
        # 풀고 걷는다 (팀장 12/06: 서버 · 에이전트가 스스로 건 정지로 시뮬이 영영 서 있지 않게). 사람 STOP · 그 밖은 그대로 둔다
        if (state is None or soc is None or sched.user_holds(rid)
                or (state.get('latched') and sched.latch_kind(rid, peer) != 'AUTO')
                or state.get('safety_reason') is not None
                or ((state.get('robot_info') or {}).get('fallen')) is True
                # 식히려 엎드려 쉬는 중 (에이전트 sim_heat_rest, child.mjs heat_rest): 정책이 멈춰 에이전트가 run.start 를
                # NOT_CONTROLLER 로 거절한다 (_safe · sim_block 「정책 미실행」). 12/07 8830 K-10 08:35 · K-18 10:25
                # JOINT_HEAT_GUARD_DOWN 뒤 5 분마다 연 걷기 칸 47 개가 그렇게 실패했다. 60 °C 아래로 식어 스스로 서면 연다
                or ((state.get('robot_info') or {}).get('sim_heat_rest')) is True
                or (run is not None and run not in ACTIVE_DONE) or rid in getattr(rt, 'scheduled_runs', {})
                or any(str(p.get('robot_id')) == rid for p in sched.pending.values())):
            continue
        kind = 'charge' if soc < settings.run_min_battery_pct else 'walk'
        # 방금 끝난 교체 (Scheduler.swaps_ended, 이 틱 앞에서 기록) 가 아직 state 에 닿지 않은 낮은 SoC 로 다음 교체 칸을
        # 열지 않는다 (Codex VERIFY-AME2-C5 막음 1: 21.6 % 로 두 번째 칸이 열려 완료가 가려짐). 완료는 이 틱 끝 sim.charge 로
        # 간다. SWAP_REFLECT 안에 닿지 않으면 (끊김 등) 예전처럼 연다 (그 ON 도 완료를 싣는다).
        swapped = sched.__dict__.get('_swap_done', {}).get(rid)
        if kind == 'charge' and swapped is not None and at - swapped[1] < SWAP_REFLECT:
            continue
        # 열 쉼이 끝나도 (sim_heat_rest 꺼짐) 몸은 약 1 초 일어서는 중 (posture TRANSITIONING, 정책 미실행) 이라 그 틱에 연
        # 걷기 칸은 NOT_CONTROLLER 로 거절된다 (Codex VERIFY-AME2-C8 · K-18 · K-10). 걷기는 선 (STANDING) 것을 본 뒤 연다
        posture = (state.get('posture') or {}).get('state')
        if kind == 'walk' and posture is not None and posture != 'STANDING':
            continue
        last[rid] = at
        opened = await asyncio.to_thread(fixed_write, sched.factory, sched.org_id, rid, at, kind, soc)
        if opened is not None:
            log_.info('fixed sim %s opened %s %s', rid, kind, opened)
