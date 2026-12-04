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

자리 넘기기 (팀장 12/04 01:59 「1 쪽 8 칸 = Go2 X · K-10 · 임무 4 · 충전 1 · 점검 1, 교대 뒤에도」 · 조정 04:07)
- 예비 (데모 시뮬 · 조 없음, K-08 · K-16) 도 받는 로봇이다. 넘어짐 · 실패 · 고장 (VARIABLE_WHY) 이면 예비 먼저, 그 밖에는 예비를 맨 뒤에.
- 근무조 (ON_DUTY) 로봇의 칸을 받은 로봇이 시작 (STARTED) 하면 take_seat: 받은 로봇 ON_DUTY · 내준 로봇 STANDBY 로 바꾸고,
  내준 로봇의 남은 자리 칸 (원래 칸 끝 뒤 · 다음 교대 전 · 아직 시작 안 함: 순찰 · 충전 · 점검, 순찰은 duty 가 아니어도) 을
  받은 로봇에게 옮긴다 (대기조 로봇의 칸은 대신 맡기 밖이라 남겨 두면 아무도 걷지 않는다). 그래서 1 쪽은 늘 자리 6 칸이고 그 자리의 충전 · 점검 칸도 따라간다 (tools/mission_seed/duty_plan30.py 의 자리 돌림).
- 자리 바꿈 (BATTERY_SWAP_DUE, scheduler.claim_due): 근무조 순찰 칸을 시작할 때 배터리가 swap_need 아래면 그 칸을 시작하지
  않고 대기조에 넘긴다 (순찰 하나를 다 걷고도 battery_low_pct + SWAP_MARGIN 위로 끝나지 못할 때). 내준 로봇은 충전 칸을 연다.
"""
import logging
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
VARIABLE_WHY = ('FALLEN', 'RUN_FAILED', 'MISSION_FAILED', 'BREAKDOWN')  # 변수 (팀장 12/04 「예비는 대신 맡을 로봇이 필요할 때」)
# 자리 바꿈 배터리 (apps/simagent/vitals.mjs · 8830 12/04 기록). 같은 값이 tools/mission_seed/duty_plan30.py 의 계획에 있다.
WALK_PCT_H = 41.0                   # 걷기 38~41 %/h (8830 12/04), 위쪽을 쓴다
STAND_PCT_H = 38.8 / 236.8 * 100    # 서 있기 BATTERY.standbyW 38.8 W / 236.8 Wh (점검 칸은 충전이 꺼진다)
DOCK_WALK = timedelta(minutes=10)   # 자리에서 나와 충전 자리까지 (가정)
AUTO_CHARGE = '자동 충전'   # open_charge 칸 memo 머리 (자리 칸과 구분, take_seat 가 비킴)
SWAP_MARGIN = 5                     # battery_low_pct 위 여유 (%p)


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
    return bool(seat_robot(robot)
                and slot.kind == 'CONFIRMED' and not slot.sim_history and slot.duty is True
                and (started or robot.shift_group == 'ON_DUTY'))  # started: 교대가 지나도 시작 때 판정


def swap_need(settings, slot, following):
    """근무조 순찰 칸 slot 을 이 로봇이 시작해도 되는 배터리 (%): 칸 내내 걷고 (WALK_PCT_H), 바로 뒤가 점검 칸이면 그동안 서
    있고 (STAND_PCT_H), 그 뒤 충전 자리까지 걸어도 battery_low_pct + SWAP_MARGIN 위."""
    hours = (slot.end_at - slot.start_at).total_seconds() / 3600
    need = settings.battery_low_pct + SWAP_MARGIN + WALK_PCT_H * (hours + DOCK_WALK.total_seconds() / 3600)
    if following is not None and following.kind == 'MAINTENANCE':
        need += STAND_PCT_H * (following.end_at - following.start_at).total_seconds() / 3600
    return need


def seat_robot(robot):
    """자리에 앉는 로봇: 조 (주간 · 야간) 시뮬, 또는 예비 (데모 시뮬 · 조 없음). 지형 코스 K-10 (데모 아님 · 조 없음) 은 아니다."""
    return robot is not None and robot.simulation is True and (robot.shift_crew is not None or robot.demo is True)


def next_change(at, times, tz=SITE_TZ):
    """at 뒤 첫 교대 시각 (현장 벽시계), 교대가 없으면 None."""
    now = period(at, times, tz)
    if now is None:
        return None
    crew, began = now
    local = began.astimezone(tz)
    hh, mm = (int(x) for x in times[1 if crew == 'DAY' else 0].split(':'))
    nxt = datetime(local.year, local.month, local.day, hh, mm, tzinfo=tz)
    return nxt if nxt > began else nxt + timedelta(days=1)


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
        # 예비 (조 없는 데모 시뮬) 도 교대 때 대기로 돌아간다: 대신 맡아 올라간 자리는 그 조의 시간까지만 (take_seat)
        robots = list(db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew.is_not(None) | Robot.demo.is_(True))
            .order_by(Robot.name).with_for_update()))
        if not robots:
            return None
        done = db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SHIFT_CHANGED',
                                                Event.data['boundary'].astext == stamp).limit(1))
        if done is not None:
            return None
        held, given = seat_holds(db, org_id, robots, crew, boundary)
        keep = {h['from_robot_id'] for h in held} | {h['to_robot_id'] for h in held}
        changed = 0
        for robot in robots:
            want = 'ON_DUTY' if robot.shift_crew == crew else 'STANDBY'
            if robot.shift_crew is None and robot.shift_group is None:
                continue  # 조 · 자리 표시가 없는 데모 로봇은 그대로 (예전처럼)
            if str(robot.id) in keep:
                continue  # 교대 자리 넘기기: 충전 · 점검 칸이 끝날 때 release_seats 가 바꾼다
            if robot.shift_group != want:
                robot.shift_group, changed = want, changed + 1
        data = dict(boundary=stamp, crew=crew, action=CREW_LABEL[crew], changed=changed, held=held, given=given,
                    count=sum(r.shift_group == 'ON_DUTY' for r in robots),
                    on_duty=[r.name for r in robots if r.shift_group == 'ON_DUTY'],
                    standby=[r.name for r in robots if r.shift_group == 'STANDBY'])
        db.add(render(db, Event(org_id=org_id, category='ACCOUNT', code='SHIFT_CHANGED', at=at, data=data)))
        return data


def seat_holds(db, org_id, robots, crew, boundary):
    """교대 자리 넘기기 (조정 12/04 04:51 「교대 직후에도 순찰 4 · 충전 1 · 점검 1, 순찰 없이 서 있는 근무 로봇 없게」).

    교대 시각에 근무 중 (ON_DUTY) 인 나가는 로봇이 교대 시각에 걸친 자리 충전 · 점검 칸 (BATTERY_SWAP · MAINTENANCE) 을
    가졌으면 그 칸이 끝날 때까지 근무조로 둔다 (그 칸 바로 앞은 그 로봇의 순찰). 그 대신 들어오는 조 로봇 하나 (교대 시각에
    칸이 없고 다음 칸이 가장 이른 로봇) 를 그때까지 대기로 둔다. 돌려주는 값: ([{from_robot_id, to_robot_id, until, slot_id}],
    [{from_robot_id, to_robot_id, slot_id}] 기다릴 로봇이 없어 이미 근무조인 들어오는 로봇에게 넘긴 칸)."""
    out, taken, given = [], set(), []
    cover = lambda rid, kinds: db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
        ScheduleSlot.robot_id == rid, ScheduleSlot.kind.in_(kinds), ScheduleSlot.start_at <= boundary,
        ScheduleSlot.end_at > boundary, ScheduleSlot.sim_history.is_(False), LIVE).order_by(ScheduleSlot.end_at).limit(1))
    incoming, already = [], []
    for robot in robots:
        # 이미 근무조인 들어오는 로봇 (낮에 자리를 받아 올라간 로봇) 은 기다리게 할 수 없다: 짝으로 고르면 rotate 가 그대로
        # 근무조로 두어 근무 7 대가 되고, 나가는 로봇이 그 사이 자리를 내주면 풀기 (release_seats) 를 건너뛰어 밤새 7 대였다
        # (격리 2 일 실측 12/04 6a7aa95d8). 대기 중인 로봇만 짝이 된다. 짝이 없으면 나가는 로봇도 붙잡지 않는다.
        if robot.shift_crew == crew and cover(robot.id, ('CONFIRMED', 'BATTERY_SWAP', 'MAINTENANCE')) is None:
            first = db.scalar(select(func.min(ScheduleSlot.start_at)).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id == robot.id, ScheduleSlot.start_at > boundary, LIVE))
            if first is not None:
                (incoming if robot.shift_group != 'ON_DUTY' else already).append((first, robot.name, robot))
    incoming.sort(key=lambda x: x[:2])
    already.sort(key=lambda x: x[:2])
    for robot in robots:
        if robot.shift_crew in (crew, None) or robot.shift_group != 'ON_DUTY' or not seat_robot(robot):
            continue  # 예비는 자리 지키기에 쓰지 않는다 (조정 05:14): rotate 가 대기로 돌린다
        slot = cover(robot.id, ('BATTERY_SWAP', 'MAINTENANCE'))
        if slot is None:
            continue
        nxt = next((r for first, _, r in incoming if r.id not in taken), None)
        if nxt is None:
            # 기다릴 들어오는 로봇이 없으면 이미 근무조인 들어오는 로봇 (교대 시각에 칸 없음) 이 그 충전 · 점검 칸을 맡고 나가는
            # 로봇은 대기로 (교대 직후 48 분 점검 칸이 비던 것, 격리 0.55 일 실측 12/04). 그 칸과 겹치는 칸이 있으면 넘기지 않는다.
            for first, _, r in already:
                if r.id in taken or first < slot.end_at:
                    continue
                taken.add(r.id)
                slot.robot_id = r.id
                given.append(dict(from_robot_id=str(robot.id), to_robot_id=str(r.id), slot_id=str(slot.id),
                                  action=robot.name, to=r.name))
                break
            continue
        taken.add(nxt.id)
        out.append(dict(from_robot_id=str(robot.id), to_robot_id=str(nxt.id), until=slot.end_at.isoformat(),
                        slot_id=str(slot.id), action=robot.name, to=nxt.name))
    return out, given


def release_seats(factory, org_id, at, holds):
    """교대 자리 넘기기의 끝 (seat_holds): until 이 지난 쌍마다 나가는 로봇 STANDBY · 들어오는 로봇 ON_DUTY,
    SHIFT_SEAT_TAKEN 을 남긴다. 이미 바뀐 쌍 (다시 켜짐 등) 은 건너뛴다. 끝낸 쌍의 slot_id 목록을 돌려준다."""
    done = []
    due = [h for h in holds if datetime.fromisoformat(h['until']) <= at]
    if not due:
        return done
    with factory() as db, db.begin():
        for h in due:
            ids = sorted({UUID(h['from_robot_id']), UUID(h['to_robot_id'])})
            robots = {r.id: r for r in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.id.in_(ids))
                                                   .order_by(Robot.id).with_for_update(key_share=True))}
            src, dst = robots.get(UUID(h['from_robot_id'])), robots.get(UUID(h['to_robot_id']))
            done.append(h['slot_id'])
            if src is None or dst is None or src.shift_group != 'ON_DUTY':
                continue
            src.shift_group = 'STANDBY'
            if dst.shift_group == 'STANDBY':
                dst.shift_group = 'ON_DUTY'
            db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_SEAT_TAKEN', severity='INFO',
                robot_id=dst.id, at=at, data=dict(from_slot_id=h['slot_id'], from_robot_id=str(src.id), action=src.name,
                                                  reason='교대 자리 넘기기', moved=[], kept=[], until=h['until']))))
    return done


def pending_holds(factory, org_id, at, times):
    """지금 교대 (period) 의 SHIFT_CHANGED held 중 아직 바꾸지 않은 쌍 (SHIFT_SEAT_TAKEN 이 없는 것). 다시 켜졌을 때."""
    now_period = period(at, times)
    if now_period is None:
        return []
    with factory() as db:
        data = db.scalar(select(Event.data).where(Event.org_id == org_id, Event.code == 'SHIFT_CHANGED',
                                                  Event.data['boundary'].astext == now_period[1].isoformat()).limit(1))
        held = list((data or {}).get('held') or [])
        if not held:
            return []
        done = set(db.scalars(select(Event.data['from_slot_id'].astext).where(Event.org_id == org_id,
            Event.code == 'SHIFT_SEAT_TAKEN', Event.data['from_slot_id'].astext.in_([h['slot_id'] for h in held]))))
    return [h for h in held if h['slot_id'] not in done]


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
            Robot.shift_group == 'ON_DUTY', Robot.shift_crew.is_not(None) | Robot.demo.is_(True),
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


def claim(factory, org_id, slot_id, reason, start_from, ready, at, min_battery, source_stop=None, settings=None,
          reserved=()):
    """Make the substitute slot (STARTING) and return the start item for Scheduler.begin, or None.

    ready: {robot_id str: (soc, floor_id str, map_version_id str)} of standby simulation robots the scheduler
    could start now (unready is None). Writes SHIFT_SUBSTITUTED, or SHIFT_SUBSTITUTE_NONE once per slot.
    settings: 근무조 순찰 (duty) 칸이면 남은 순찰 · 바로 뒤 점검 · 도크까지 버틸 로봇 (swap_need) 을 먼저 고른다. 그런
    로봇이 없으면 전처럼 min_battery 위 로봇 (30 일 계획 12/04: 30 % 로 받은 로봇이 남은 35 분 뒤 점검 · 도크 걷기에서 0 % 아래).
    reserved: 교대 자리 넘기기를 기다리는 로봇 id (seat_holds 의 to_robot_id). 고르지 않는다."""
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
        enough, coming = None, None
        if settings is not None and slot.duty and settings.shift_change_times:
            # 교대에 닿는 근무조 칸: 버틸 수 있는 로봇 중 들어오는 조 로봇은 뒤 (교대 자리 넘기기는 나가는 로봇 · 예비가 한다, seat_holds)
            change = next_change(at, settings.shift_change_times)
            if change is not None and slot.end_at >= change - timedelta(minutes=1):
                coming = period(change, settings.shift_change_times)[0]
        if settings is not None and slot.duty:
            following = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id == source.id, ScheduleSlot.start_at == slot.end_at, LIVE).limit(1))
            enough = swap_need(settings, type('Rest', (), dict(start_at=at, end_at=slot.end_at)), following)
        candidates = []
        for robot in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
                Robot.simulation.is_(True), Robot.shift_group.in_(('STANDBY', 'ON_DUTY')),
                Robot.shift_crew.is_not(None) | Robot.demo.is_(True), Robot.id != source.id,
                Robot.id.in_([UUID(r) for r in ready if r not in reserved]))):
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
            # 대기조 먼저. 대기조가 없으면 칸을 비어 있는 다음 근무조 로봇에 넘긴다 (12/03 조정). 예비 (조 없음) 는
            # 변수 (넘어짐 · 실패 · 고장) 면 맨 앞, 그 밖에는 맨 뒤 (12/04 「예비는 대신 맡을 로봇이 필요할 때」).
            if robot.shift_crew is None and reason == 'BATTERY_SWAP_DUE':
                continue  # 예비는 사건 · 변수로 바꿀 때만 (팀장 03:09 「교체가 필요할 때 투입」, 조정 05:14). 자리 바꿈은 대기조
            spare = (robot.shift_crew is None) != (reason in VARIABLE_WHY)
            candidates.append((enough is not None and soc < enough,
                               robot.shift_crew is not None and robot.shift_crew == coming, spare, robot.shift_group != 'STANDBY', robot.owner_user_id != source.owner_user_id, -soc,
                               robot.name, robot, owner, charging))
        candidates.sort(key=lambda c: c[:7])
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


def take_seat(factory, org_id, from_slot_id, to_robot_id, at, times, ahead=False):
    """받은 로봇이 근무조 자리를 이어 받는다 (모듈 머리말 「자리 넘기기」). 내준 로봇이 ON_DUTY 이고 받은 로봇이 아직 근무조가
    아닐 때만: 근무조 로봇이 대신 맡은 순찰은 그 한 번뿐이고 내준 로봇이 자리를 지킨다 (격리 실측 12/04: 충전 차례 근무조 로봇이
    받아 자리 둘이 하나로 합쳐져 근무 5 대로 몇 시간).
    ahead: 칸 시작 전 미리 바꿈 (pre_swap) 이면 from_slot 자신부터 옮기고, 받은 로봇의 지금 충전 칸은 지금 끝낸다. 조 (shift_group)
    는 그 칸이 시작될 때 바꾼다 (flip_seat): 그때까지 내준 로봇이 자리 (지금 점검 · 충전 칸) 를 지킨다 (조정 07:18 (1)).
    돌려주는 값: {from_robot_id, to_robot_id, moved, kept} 또는 None. 잠금 차례는 일정 PATCH 와 같게 로봇 행 → 칸 행."""
    from .assignments import add
    with factory() as db, db.begin():
        source_slot = db.get(ScheduleSlot, UUID(str(from_slot_id)))
        if source_slot is None or source_slot.org_id != org_id:
            return None
        ids = sorted({source_slot.robot_id, UUID(str(to_robot_id))})
        robots = {r.id: r for r in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.id.in_(ids))
                                               .order_by(Robot.id).with_for_update(key_share=True))}
        src, dst = robots.get(source_slot.robot_id), robots.get(UUID(str(to_robot_id)))
        if (not (seat_robot(src) and seat_robot(dst)) or src.id == dst.id or src.shift_group != 'ON_DUTY'
                or dst.shift_group == 'ON_DUTY'):
            return None
        if ahead:
            call_out(db, org_id, dst.id, at, source_slot.end_at)
        # 칸의 duty 와 상관없이 바꾼다 (8830 12/04 04:25 K-03 과열 → K-12 가 받고도 대기조에 남음). 대기조 로봇의 칸은
        # 대신 맡기 (working) 밖이라, 내준 로봇의 남은 순찰은 duty 가 아니어도 자리와 함께 옮긴다.
        if not ahead:
            src.shift_group, dst.shift_group = 'STANDBY', 'ON_DUTY'
        until = next_change(at, times)
        # 받은 로봇의 자동 충전 칸 (open_charge, 자리 칸 아님) 은 자리 칸에 비켜 준다: 겹치면 자리 칸이 내준 로봇에 남아
        # (kept) 받은 근무 로봇은 그 마디 칸이 없고 대기조가 충전 · 점검을 했다 (하루치 실측 12/04 주간 1 쪽 37 %)
        for own in db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == dst.id,
                ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.memo.startswith(AUTO_CHARGE), ScheduleSlot.end_at > at,
                *((ScheduleSlot.start_at < until,) if until is not None else ())).with_for_update()):
            if own.start_at < at:
                own.end_at = at
            else:
                db.delete(own)
        seat = ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE', 'CONFIRMED'))
        rows = db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == src.id,
            ScheduleSlot.start_at >= (source_slot.start_at if ahead else source_slot.end_at), ScheduleSlot.run_state.is_(None),
            ScheduleSlot.sim_history.is_(False), seat,
            *(((ScheduleSlot.start_at < until) | ((ScheduleSlot.start_at == until)
                & ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE'))),) if until is not None else ()))
            .order_by(ScheduleSlot.start_at).with_for_update()).all()
        owner = dst.owner_user_id and db.get(User, dst.owner_user_id)
        moved, kept = [], []
        for row in rows:
            clash = db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == dst.id,
                ScheduleSlot.start_at < row.end_at, ScheduleSlot.end_at > row.start_at, LIVE).limit(1))
            target = None
            if clash is None and row.kind == 'CONFIRMED':
                version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == org_id,
                    ScenarioVersion.scenario_id == row.scenario_id, ScenarioVersion.number == row.scenario_version))
                target = version and db.scalar(select(Assignment).where(Assignment.org_id == org_id,
                    Assignment.robot_id == dst.id, Assignment.scenario_version_id == version.id,
                    Assignment.status == 'ACTIVE'))
                if target is None and version is not None and owner is not None:
                    try:
                        with db.begin_nested():
                            target = add(db, owner, db.get(Scenario, version.scenario_id), version, dst, _refuse,
                                         '자리 넘기기')
                    except _Unusable:
                        target = None
            if clash is not None or (row.kind == 'CONFIRMED' and target is None):
                kept.append(str(row.id))
                continue
            row.robot_id = dst.id
            if target is not None:
                row.assignment_id = target.id
            if row.kind == 'CONFIRMED' and owner is not None:
                # 실행은 확정한 사람 이름으로 돈다: 받은 로봇 담당자로 (claim 과 같게). 그대로 두면 담당자가 다른 운영자일 때
                # SKIPPED CONFIRMER_NOT_ALLOWED (격리 2 일 실측 12/04: 53 칸)
                row.confirmed_by = owner.id
            moved.append(str(row.id))
        db.flush()
        db.add(render(db, Event(org_id=org_id, category='RUN', code='SHIFT_SEAT_TAKEN', severity='INFO',
            robot_id=dst.id, user_id=source_slot.confirmed_by, at=at, data=dict(
                from_slot_id=str(source_slot.id), from_robot_id=str(src.id), action=src.name, reason='자리 넘기기',
                moved=moved, kept=kept, until=until.isoformat() if until else None, ahead=ahead))))
        return dict(from_robot_id=str(src.id), to_robot_id=str(dst.id), moved=moved, kept=kept)


PRE_SWAP = timedelta(minutes=10)   # 자리 바꿈을 다음 순찰 칸 시작 이만큼 앞에서 (조정 12/04 07:18 (2))


def ahead_pairs(factory, org_id, at, socs, ready, settings, reserved, walking=()):
    """[(slot_id, receiver robot_id, start_at)] 미리 바꿀 근무조 칸과 받을 대기조 로봇.

    칸: 근무조 (ON_DUTY · 조 있음) 로봇의 아직 시작 안 한 duty 순찰 칸, (at, at + PRE_SWAP] 에 시작. 그 로봇이 지금 걷는 중
    (walking: 보고한 실행이 끝나지 않음. 앞 순찰 칸은 다 걸은 뒤에도 칸 끝까지 STARTED 라 칸 상태로는 보지 않는다) 이
    아니고 칸 시작 때 배터리 (지금 − 서 있기 소모) 가 swap_need 아래. 받을 로봇: 같은 층 · 지도의 대기조 (조 있음, 예비는
    자리 바꿈에 쓰지 않음 05:14), 칸 시작 때 swap_need 위, 칸 동안 순찰 · 점검 칸 없음 (충전 칸은 CALL_OUT_PCT 위면 불려
    나감), 담당자가 운영자. 교대에 닿는 칸이면 들어오는 조는 뒤 (claim 과 같은 차례), 그다음 배터리 높은 차례."""
    out, taken = [], set(reserved)
    with factory() as db:
        rows = db.scalars(select(ScheduleSlot).join(Robot, (Robot.org_id == ScheduleSlot.org_id)
            & (Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'CONFIRMED',
            ScheduleSlot.duty.is_(True), ScheduleSlot.run_state.is_(None), ScheduleSlot.sim_history.is_(False),
            ScheduleSlot.start_at > at, ScheduleSlot.start_at <= at + PRE_SWAP, Robot.shift_group == 'ON_DUTY',
            Robot.shift_crew.is_not(None), Robot.simulation.is_(True)).order_by(ScheduleSlot.start_at)).all()
        for slot in rows:
            soc = socs.get(str(slot.robot_id))
            lead = (slot.start_at - at).total_seconds() / 3600
            following = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id == slot.robot_id, ScheduleSlot.start_at == slot.end_at, LIVE).limit(1))
            need = swap_need(settings, slot, following)
            if soc is None or soc - STAND_PCT_H * lead >= need:
                continue
            if str(slot.robot_id) in walking:
                continue  # 아직 앞 순찰을 걷는 중 (보고한 실행이 끝나지 않음): 칸 시작 때 claim_due 가 본다
            version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == org_id,
                ScenarioVersion.scenario_id == slot.scenario_id, ScenarioVersion.number == slot.scenario_version))
            if version is None or len(version.floor_ids) != 1 or len(version.map_version_ids) != 1:
                continue
            where = (str(version.floor_ids[0]), str(version.map_version_ids[0]))
            change = next_change(at, settings.shift_change_times)
            coming = (period(change, settings.shift_change_times)[0]
                      if change is not None and slot.end_at >= change - timedelta(minutes=1) else None)
            best = []
            for robot in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
                    Robot.simulation.is_(True), Robot.shift_group == 'STANDBY', Robot.shift_crew.is_not(None),
                    Robot.id.in_([UUID(r) for r in ready if r not in taken]))):
                rsoc, floor_id, map_version_id, *_ = ready[str(robot.id)]
                if (floor_id, map_version_id) != where or rsoc is None or rsoc - STAND_PCT_H * lead < need:
                    continue
                if db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                        ScheduleSlot.start_at < slot.end_at, ScheduleSlot.end_at > at, LIVE,
                        ScheduleSlot.kind.in_(BLOCKING if rsoc > CALL_OUT_PCT else BLOCKING + ('BATTERY_SWAP',))).limit(1)):
                    continue
                owner = robot.owner_user_id and db.get(User, robot.owner_user_id)
                if not owner or owner.locked or owner.archived_at is not None or owner.role not in ('ORG_ADMIN', 'OPERATOR'):
                    continue
                best.append((robot.shift_crew == coming, -rsoc, robot.name, str(robot.id)))
            if best:
                pick = min(best)[-1]
                taken.add(pick)
                out.append((slot.id, pick, slot.start_at))
    return out


def flip_seat(factory, org_id, from_robot_id, to_robot_id):
    """미리 바꾼 자리 (take_seat ahead) 의 조를 바꾼다: 내준 로봇 STANDBY · 받은 로봇 ON_DUTY. 둘이 아직 그대로일 때만 True."""
    with factory() as db, db.begin():
        ids = sorted({UUID(str(from_robot_id)), UUID(str(to_robot_id))})
        robots = {r.id: r for r in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.id.in_(ids))
                                               .order_by(Robot.id).with_for_update(key_share=True))}
        src, dst = robots.get(UUID(str(from_robot_id))), robots.get(UUID(str(to_robot_id)))
        if src is None or dst is None or src.shift_group != 'ON_DUTY' or dst.shift_group != 'STANDBY':
            return False
        src.shift_group, dst.shift_group = 'STANDBY', 'ON_DUTY'
        return True


def pending_flips(factory, org_id, at):
    """다시 켠 뒤: 아직 조를 바꾸지 않은 미리 바꿈 [{slot_id, from, to, start}] (SHIFT_SEAT_TAKEN ahead, 지난 1 시간)."""
    with factory() as db:
        out = []
        for data in db.scalars(select(Event.data).where(Event.org_id == org_id, Event.code == 'SHIFT_SEAT_TAKEN',
                Event.at >= at - timedelta(hours=1), Event.data['ahead'].as_boolean().is_(True))):
            first = db.get(ScheduleSlot, UUID(data['moved'][0])) if data.get('moved') else None
            src, dst = db.get(Robot, UUID(data['from_robot_id'])), first and db.get(Robot, first.robot_id)
            if first is not None and src is not None and src.shift_group == 'ON_DUTY' and dst.shift_group == 'STANDBY':
                out.append(dict(slot_id=str(first.id), src=str(src.id), dst=str(dst.id), start=first.start_at))
        return out


async def pre_swap(sched, at):
    """자리 바꿈을 미리 (조정 12/04 07:18 (2)): 칸 시작 PRE_SWAP 앞에서 받을 로봇에 그 칸부터 자리를 넘긴다 (take_seat ahead).
    받은 로봇은 그 칸을 제 순찰로 제때 시작한다. 조는 그 칸 시작 틱에 바꾸고 (flip_seat, 그때까지 내준 로봇이 자리를 지킴),
    그때 내준 로봇은 충전 칸 (SEAT_HANDED). 받을 로봇이 없으면 전처럼 칸 시작 때
    claim_due 가 BATTERY_SWAP_DUE 로 건너뛰고 대신 맡기를 연다."""
    import asyncio
    rt, settings = sched.rt, sched.settings
    if 'ahead_flips' not in sched.__dict__:
        sched.ahead_flips = await asyncio.to_thread(pending_flips, sched.factory, sched.org_id, at)
    for item in [f for f in sched.ahead_flips if f['start'] <= at]:
        # 받은 로봇의 칸이 시작되는 틱 (claim_due 앞): 이제 조를 바꾸고 내준 로봇은 충전 칸
        sched.ahead_flips.remove(item)
        if await asyncio.to_thread(flip_seat, sched.factory, sched.org_id, item['src'], item['dst']):
            peer = rt.agents.get(item['src'])
            soc = ((peer.state.get('battery') or {}).get('soc')) if peer is not None else None
            if soc is not None:
                await asyncio.to_thread(open_charge, sched.factory, sched.org_id, item['src'], soc, at,
                                        'SEAT_HANDED', settings.run_min_battery_pct)
    change = next_change(at, settings.shift_change_times)
    if change is None or change <= at + PRE_SWAP:
        return  # 교대 바로 앞: 조가 곧 바뀐다 (rotate · 교대 자리 넘기기가 맡음)
    socs, ready, walking = {}, {}, set()
    for rid, peer in list(rt.agents.items()):
        if peer.closing or not peer.simulation:
            continue
        socs[rid] = (peer.state.get('battery') or {}).get('soc')
        run = (peer.state.get('reported_run') or {}).get('status')
        if (run is not None and run not in ACTIVE_DONE) or any(str(p.get('robot_id')) == rid for p in sched.pending.values()):
            walking.add(rid)
        if sched.unready(rid) is None and not sched.user_holds(rid):
            loc = site_location(rt, rid, peer.state.get('location') or {}) or {}
            ready[rid] = (socs[rid], str(loc.get('floor_id')), str(loc.get('map_version_id')))
    reserved = {h['to_robot_id'] for h in sched.__dict__.get('seat_holds') or ()}
    pairs = await asyncio.to_thread(ahead_pairs, sched.factory, sched.org_id, at, socs, ready, settings, reserved, walking)
    for slot_id, rid, start in pairs:
        seat = await asyncio.to_thread(take_seat, sched.factory, sched.org_id, slot_id, rid, at,
                                       settings.shift_change_times, True)
        if seat is not None and str(slot_id) in seat['moved']:
            sched.ahead_flips.append(dict(slot_id=str(slot_id), src=seat['from_robot_id'], dst=seat['to_robot_id'],
                                          start=start))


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


async def go_home(sched, slot_id, item, why, at):
    """배터리 낮음 · 과열인 실행을 충전 자리로 돌려보낸다 (한 칸에 한 번, SHIFT_SENT_HOME)."""
    import asyncio
    if slot_id in sched.sent_home:
        return
    user = await asyncio.to_thread(slot_user, sched.factory, sched.org_id, slot_id)
    source = dict(robot_id=item['robot_id'], run_id=item['run_id'], slot_id=slot_id, user_id=user)
    if user is not None and send_home(sched, source):
        sched.sent_home.add(slot_id)
        await asyncio.to_thread(log, sched.factory, sched.org_id, 'SHIFT_SENT_HOME', item['robot_id'], user,
                                at, slot_id=str(slot_id), run_id=item['run_id'], reason=why)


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
        sched.seat_holds = list(data.get('held') or [])  # 교대 자리 넘기기 (release_seats, Scheduler.tick 의 claim_due 앞)
    hold = holding(at, settings.shift_change_times, settings.shift_handover_min)
    if hold is not None:
        states = {rid: peer.state.copy() for rid, peer in list(rt.agents.items()) if not peer.closing}
        data = await asyncio.to_thread(handover, sched.factory, sched.org_id, at, *hold,
                                       settings.shift_handover_min, states)
        if data is not None:
            sched.shift_log.append(data)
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
        if why is None and item['run_id'] in rt.__dict__.get('sim_failed_runs', {}):
            why = rt.sim_failed_runs[item['run_id']]  # 현실 사건 모의 변수 (임무 실패 · 고장, sim_events.SERVER_ONLY)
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
    fallen = sched.__dict__.setdefault('fallen_open', {})  # 넘어짐 · 변수로 닫은 칸: 받을 로봇이 생길 때까지 다시 찾는다
    for slot_id, (done, end_at, *closed_why) in list(fallen.items()):
        if at >= end_at - timedelta(minutes=1):
            fallen.pop(slot_id)
        else:
            want.setdefault(slot_id, (closed_why[0] if closed_why else 'FALLEN', done, None))
    await recharge(sched, at)
    want = {k: v for k, v in want.items() if sched.substitute_tried.get(k, at - RETRY) <= at - RETRY}
    if not want:
        return []
    unstarted = {k for k, (run_id, done, *why) in failed_slots.items() if not why and not done}
    live = await asyncio.to_thread(working, sched.factory, sched.org_id, set(want), unstarted)
    for slot_id, (why, _, item) in want.items():
        if slot_id not in live and why in ('BATTERY_LOW', 'OVERHEAT') and item is not None:
            # 대신 맡을 자리가 없는 로봇 (지형 코스 K-10 · 조 없음 · 대기조 순찰): 배터리 낮음 · 과열이면 그냥 복귀시킨다.
            # 이전에는 working 밖이라 아무 일도 없어 K-10 이 방전 사건 뒤 0.8 % 까지 걸었다 (격리 2 일 실측 12/04)
            await go_home(sched, slot_id, item, why, at)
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
    for slot_id, (why, done, item) in want.items():
        if item is not None and sched.user_holds(item['robot_id']):
            continue  # 확정 직전 다시: 그 사이 사람이 조종권을 받았다
        sched.substitute_tried[slot_id] = at
        if why in REST and item is not None and slot_id not in sched.__dict__.setdefault('rested', set()):
            # 과열 · 넘어짐: 받을 로봇이 있든 없든 원래 로봇은 쉰다 (정비 칸, 그동안 순찰은 claim_due 가 건너뛰고 대기조가 맡는다)
            sched.rested.add(slot_id)
            await asyncio.to_thread(rest, sched.factory, sched.org_id, item['robot_id'], at, why, slot_id)
        if why in CLOSE and item is not None and slot_id not in fallen:
            # 넘어짐: 원래 칸을 지금 닫는다 (FAILED · ROBOT_FALLEN). 시뮬 에이전트는 넘어져도 실행을 끝내지 않아
            # 칸이 STARTED 로 남으면 그 로봇의 다음 순찰이 모두 RUN_ACTIVE 로 넘어가고 충전도 열리지 않았다
            # (50 % 부하 하루 틀, 12/03 20:3x 배터리 0 %). RUN 조종권을 거두면 에이전트가 실행을 세우고 (PAUSED,
            # executor/scenario_run.handover) 10 분 뒤 스스로 취소한다. 남은 지점은 대기조가 맡는다 (fallen_open).
            # 임무 실패 · 고장 (현실 사건 모의 변수) 도 같은 길: 서버가 칸을 닫고 조종권을 거둔다.
            fallen[slot_id] = (done, item['end_at'], why)
            outcomes.append((slot_id, 'FAILED', CLOSE[why]))
            sched._release(item['robot_id'], None, item['run_id'])
        claimed = await asyncio.to_thread(claim, sched.factory, sched.org_id, slot_id, why, done, ready, at, floor,
                                          stops.get(slot_id), settings,
                                          {h['to_robot_id'] for h in sched.__dict__.get('seat_holds') or ()})
        if claimed is None:
            if why in ('BATTERY_LOW', 'OVERHEAT') and item is not None:
                # 받을 로봇이 없어도 배터리 낮은 근무조는 걷기를 멈추고 충전 자리로 (8830 12/03 12:07 「배터리 0 으로 서 있다」:
                # 이전에는 원래 로봇이 계속 걸어 0 % 까지 갔다). 남은 지점은 다음 시도에서 받을 로봇이 생기면 넘어간다.
                await go_home(sched, slot_id, item, why, at)
            continue
        fallen.pop(slot_id, None)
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
            if item is not None and why == 'BATTERY_LOW':
                # 배터리 낮음 (방전 사건 포함) 은 받은 로봇이 출발할 때까지 기다리지 않고 지금 복귀 (격리 2 일 실측 12/04:
                # 받는 로봇 시작을 기다리는 동안 더 걸어 8 % 까지). 남은 지점은 받은 로봇이 이어 간다 (start_from)
                await go_home(sched, slot_id, item, why, at)
        outcomes.append((new_id, state, code))
    return outcomes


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


REST = {'OVERHEAT': (timedelta(minutes=30), '과열 쉬기'), 'FALLEN': (timedelta(minutes=30), '넘어짐 회수'),
        'BREAKDOWN': (timedelta(hours=4), '고장 수리')}
CLOSE = {'FALLEN': 'ROBOT_FALLEN', 'MISSION_FAILED': 'SIM_MISSION_FAILED', 'BREAKDOWN': 'ROBOT_BREAKDOWN'}
# 서버가 칸을 바로 닫는 까닭 → 칸 실패 코드. 고장 수리 4 시간은 가정 (실측 아님, 예비가 그 조 끝까지 맡는 길이).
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


CHARGE_PCT_PER_H = 43.75  # 시뮬 충전 속도: apps/simagent/vitals.mjs CHARGER 3.5 A / 8 Ah
CHARGE_STEP = timedelta(minutes=5)
READY_PCT = 80.0  # 자동 충전을 편성 순찰 칸 앞에서 끊어도 되는 배터리 (순찰 한 번 · 80 분 걷기 넉넉)


def charge_minutes(soc):
    """soc 에서 scheduler.CHARGE_FULL 까지 시뮬 충전기로 걸리는 시간, 5 분 단위로 올림 (최소 10 분)."""
    from .scheduler import CHARGE_FULL
    need = timedelta(hours=max(0.0, CHARGE_FULL - soc) / CHARGE_PCT_PER_H)
    return max(timedelta(minutes=10), CHARGE_STEP * -(-need // CHARGE_STEP))


def open_charge(factory, org_id, robot_id, soc, at, reason, min_pct=None, low_pct=None):
    """쉬는 조 로봇의 충전 칸 (BATTERY_SWAP, 지금부터 다 찰 때까지) 하나를 만든다. 이미 충전 칸 안이면 None.

    시뮬의 배터리 교체 칸은 자리와 상관없이 충전한다 (scheduler.charging). 칸 안의 그 로봇 순찰은 claim_due 가
    CHARGING 으로 건너뛰고, 근무조 칸이면 대기조가 대신 맡는다."""
    with factory() as db, db.begin():
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(str(robot_id)))
                          .with_for_update(key_share=True))
        if (robot is None or robot.archived_at is not None or robot.simulation is not True
                or robot.owner_user_id is None):  # 충전 칸으로 충전하는 몸은 시뮬 (charging, 12/04 데모 · 조와 상관없이)
            return None
        if db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).limit(1)):
            return None
        end = at + charge_minutes(soc)
        # 정비 중이면 열지 않고, 곧 정비가 잡혀 있으면 그 앞에서 끝낸다 (12/03 재검토 3 차 1: 정비 중 충전 ON).
        # 다만 low_pct (배터리 낮음 + 여유) 아래면 정비 · 쉬는 칸 안에서도 연다 (scheduler 가 점검 칸 중 그 아래면 충전을 켬):
        # 과열 · 고장 뒤 4 시간 쉬는 칸 내내 서 있다 1.8 % 까지 (격리 2 일 실측 12/04 K-09).
        if low_pct is None or soc >= low_pct:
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
                           memo=f'{AUTO_CHARGE} · 배터리 {round(soc)} %', created_by=robot.owner_user_id)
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
        if rid in map(str, sched.paired_simulators):
            continue  # 저전력 짝 시뮬은 제 복귀 · 도크 충전 길 (sim_low_battery) 이 맡는다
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
                                settings.run_min_battery_pct, settings.battery_low_pct + SWAP_MARGIN)


ACTIVE_DONE = {'COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'}


async def settled(sched, outcomes):
    """After the start machine: send the source home once its substitute STARTED; note a failed substitute."""
    import asyncio
    for slot_id, state, code in outcomes:
        item = sched.substitute_items.get(slot_id)
        if item is None or state == 'STARTING':
            continue
        sched.substitute_items.pop(slot_id, None)
        source = sched.substitutes.pop(slot_id, None)
        if state == 'STARTED' and item.get('from_slot_id') is not None:
            # 근무조 자리를 받은 로봇에게 (1 쪽 6 칸 유지). 내준 로봇이 서 있으면 (자리 바꿈 · 충전 중 건너뜀) 충전 칸을 연다.
            seat = await asyncio.to_thread(take_seat, sched.factory, sched.org_id, item['from_slot_id'], item['robot_id'],
                                           sched.clock(), sched.settings.shift_change_times)
            if seat is not None and source is None:
                peer = sched.rt.agents.get(seat['from_robot_id'])
                soc = ((peer.state.get('battery') or {}).get('soc')) if peer is not None else None
                if soc is not None:
                    await asyncio.to_thread(open_charge, sched.factory, sched.org_id, seat['from_robot_id'], soc,
                                            sched.clock(), 'SEAT_HANDED', sched.settings.run_min_battery_pct)
        if state == 'STARTED':
            if source is not None:
                # 받은 로봇이 돌기 시작했으면 원래 실행은 다시 걷지 않는다: 복귀를 못 보냈어도 (사람 조종권 등)
                # 그 실행의 resume 을 서버가 거절한다 (realtime.send_run · 12/03 4 차 반려 b).
                sched.rt.__dict__.setdefault('handed_over_runs', set()).add(str(source['run_id']))
                if (source.get('why') not in ('FALLEN', 'LINK_LOST') + tuple(CLOSE)  # 넘어진 몸은 사람이 회수 · 멈춘 실행은 조종권이 없다
                        and source['slot_id'] not in sched.sent_home):  # 배터리 낮음은 시작 중에 이미 보냄 (go_home)
                    send_home(sched, source)
        else:
            if source is not None:  # 대체가 물렸다: 원래 실행은 다시 재개할 수 있다
                sched.rt.__dict__.get('handed_over_runs', set()).discard(str(source['run_id']))
            await asyncio.to_thread(failed, sched.factory, sched.org_id, item, code)
