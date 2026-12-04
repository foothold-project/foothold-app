"""근무조 순찰 · 충전 칸 자동 채우기 (mai 12/04 08:47 · task_cb2ddbb6d25b).

사람이 tools/mission_seed/duty_fill.py 를 돌리지 않아도 근무 구간마다 칸이 생기게 한다. 짜는 규칙은 duty_fill 과 같다.

- 근무 구간: 조직 설정 shift_change_times (정본 SCENARIO-MISSIONS-1202 주간 07:00–19:00 · 야간 19:00–07:00) 에서
  교대 전 shift_handover_min (인계 보류) 을 뺀 구간. 시작이 지금부터 LOOKAHEAD (24 시간) 안이고 아직 끝나지 않은 구간만.
- 로봇: 그 구간 조 (shift_crew) 의 시뮬 로봇 중 담당이 있고 보관 · 임시 예행이 아닌 것. 실기 · 조 없는 로봇은 건드리지 않는다.
- 메뉴: 그 로봇의 v3 순찰 칸 (memo 「mission-v3 」, 확정 · 배정 있음) 중 배정이 ACTIVE 이고 시나리오가 보관되지 않은 것,
  시나리오 · 판마다 하나. 칸 길이 = v3 칸 길이 + 시작점까지 걷기 (duty_fill.approach_min 과 같은 셈).
- 차례 (팀장 12/04 「메인 8 칸 = Go2 X · 지형 시뮬 · 근무조 6 자리 = 충전 1 · 점검 1 · 나머지 임무, 07 · 19 교대 뒤에도」):
  tools/mission_seed/duty_plan30.py 의 자리 돌림과 같다. 조 로봇 (이름 순) 앞 SEATS 대가 자리 0..5, 48 분 마디 (PHASE,
  주간 시작 시각에서 셈 · 12 시간 = 15 마디) 마다 자리 s 의 일 = PATTERN[(마디 + s) % 6] = 순찰 · 순찰 · 충전 · 순찰 · 순찰 · 점검.
  그래서 어느 마디든 순찰 4 · 충전 (BATTERY_SWAP) 1 · 점검 (MAINTENANCE) 1. 교대 시각 마디가 충전 · 점검인 자리는 그 칸을
  나가는 조의 같은 자리 로봇 것으로 둔다 (바로 앞 마디에 순찰한 로봇, shift.seat_holds 가 그 칸 끝까지 근무조로 남김).
  같은 시각에 같은 순찰을 두 대가 돌지 않게 고른다. 혼잡 시간 (busy_hours) 에 시작하는 순찰 마디는 두지 않는다
  (서버도 BUSY_HOUR_HOLD 로 건너뛴다). 인계 보류 (교대 전 shift_handover_min) 에 시작하는 순찰도 두지 않는다.
- 겹침 0: 로봇 행을 잠근 채 그 로봇의 모든 칸 (끝난 칸 포함, schedule.require_free 와 같은 규칙) 과 겹치지 않는 칸만 넣는다.
- 한 구간에 한 번: 채운 구간마다 사건 SHIFT_DUTY_FILLED (data.boundary = 구간 시작) 하나. 사건이 있는 구간은 다시 채우지
  않는다. 그래서 서버를 다시 띄워도 두 번 넣지 않고, 사람이 지운 칸도 다시 만들지 않는다. 같은 구간을 두 프로세스가
  동시에 보면 로봇 행 잠금 (FOR UPDATE) 뒤 사건을 다시 봐 하나만 쓴다 (shift.rotate 와 같은 방식).
- 순찰 칸은 duty true (근무조 편성 길과 같음), 만든 사람 · 확인한 사람은 로봇 담당. gait 는 비워 시작 때 로봇 기본 걷기.
"""
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from .event_messages import render
from .models import Assignment, Event, Robot, Scenario, ScenarioVersion, ScheduleSlot
from .shift import CREW_LABEL, SITE_TZ, busy

log = logging.getLogger(__name__)

CODE = 'SHIFT_DUTY_FILLED'
MEMO = 'duty-fill 자동'   # duty_fill.py 의 「duty-fill 」 칸으로 읽혀 그 도구도 남의 칸으로 겹치지 않는다
V3_TAG = 'mission-v3 '   # tools/mission_seed/register_v3.TAG
LOOKAHEAD = timedelta(hours=24)
SUPERSEDED = 'DUTY_FILL_SUPERSEDED'   # duty_fill_supersede.py 가 취소한 옛 칸: 겹침으로 세지 않는다
LEAD = timedelta(minutes=2)       # 지금보다 앞선 칸은 만들지 않는다
MENU_BACK = timedelta(days=14)    # v3 칸을 찾는 지난 기간
EVERY = timedelta(minutes=5)      # 틱마다 보지 않는다
PHASE = timedelta(minutes=48)                    # duty_plan30.PHASE (순찰 실측 최대 43 분 + 여유 5 분)
PATTERN = ('P', 'P', 'C', 'P', 'P', 'M')          # duty_plan30.PATTERN
SEATS = 6                                         # duty_plan30.SEATS: 1 쪽 8 칸 = Go2 X + 지형 시뮬 + 자리 6
WALK_MPS, DETOUR, APPROACH_UNKNOWN_MIN = 0.5, 1.5, 10


def spans(at, times, hold_min, tz=SITE_TZ):
    """[(crew, boundary, end)] 지금 구간부터 시작이 at + LOOKAHEAD 안인 근무 구간. end 는 다음 교대 - 인계 보류."""
    if not times:
        return []
    local = at.astimezone(tz)
    starts = []
    for k in (-1, 0, 1, 2):
        d = local + timedelta(days=k)
        for crew, t in zip(('DAY', 'NIGHT'), times):
            starts.append((datetime(d.year, d.month, d.day, int(t[:2]), int(t[3:]), tzinfo=tz), crew))
    starts.sort()
    out = []
    for (b, crew), (nxt, _) in zip(starts, starts[1:]):
        end = nxt - timedelta(minutes=hold_min)
        if end > at and b < at + LOOKAHEAD:
            out.append((crew, b, end))
    return out


def approach_min(here, there):
    if here is None or there is None:
        return APPROACH_UNKNOWN_MIN
    metres = ((here[0] - there[0]) ** 2 + (here[1] - there[1]) ** 2) ** .5
    return -(-int(metres * DETOUR / WALK_MPS) // 60)


def ends(version):
    """(첫 지점, 마친 자리) 의 (x, y). duty_fill.ends 와 같다."""
    points = version.waypoints or []
    if not points:
        return None, None
    first = (points[0]['x'], points[0]['y'])
    finish = version.finish or {}
    if finish.get('mode') == 'RETURN_TO_START':
        return first, first
    if finish.get('mode') == 'GO_TO' and finish.get('target'):
        return first, (finish['target']['x'], finish['target']['y'])
    return first, (points[-1]['x'], points[-1]['y'])


def dock(robot):
    pose = robot.charge_pose or {}
    return (pose['x'], pose['y']) if pose.get('x') is not None and pose.get('y') is not None else None


def menus(db, org_id, robots, at):
    """robot_id -> [item] v3 순찰 메뉴 (이름 순). item: scenario_id · scenario_version · assignment_id · dur · name · first · last."""
    ids = [r.id for r in robots]
    if not ids:
        return {}
    rows = db.execute(select(ScheduleSlot, Assignment.status, Scenario.archived_at)
        .join(Assignment, (Assignment.org_id == ScheduleSlot.org_id) & (Assignment.id == ScheduleSlot.assignment_id))
        .join(Scenario, (Scenario.org_id == ScheduleSlot.org_id) & (Scenario.id == ScheduleSlot.scenario_id))
        .where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id.in_(ids), ScheduleSlot.kind == 'CONFIRMED',
               ScheduleSlot.sim_history.is_(False), ScheduleSlot.memo.startswith(V3_TAG),
               ScheduleSlot.start_at >= at - MENU_BACK)
        .order_by(ScheduleSlot.start_at, ScheduleSlot.id)).all()
    out, seen, points = {}, set(), {}
    for slot, status, archived in rows:
        key = (slot.robot_id, slot.scenario_id, slot.scenario_version)
        if key in seen or status != 'ACTIVE' or archived is not None:
            continue
        seen.add(key)
        if (slot.scenario_id, slot.scenario_version) not in points:
            version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == org_id,
                ScenarioVersion.scenario_id == slot.scenario_id, ScenarioVersion.number == slot.scenario_version))
            points[(slot.scenario_id, slot.scenario_version)] = ends(version) if version else (None, None)
        first, last = points[(slot.scenario_id, slot.scenario_version)]
        out.setdefault(slot.robot_id, []).append(dict(
            scenario_id=slot.scenario_id, scenario_version=slot.scenario_version, assignment_id=slot.assignment_id,
            dur=int((slot.end_at - slot.start_at).total_seconds() // 60), name=slot.memo[len(V3_TAG):].split(' ')[0],
            first=first, last=last))
    for m in out.values():
        m.sort(key=lambda x: x['name'])
    return out


def phase_base(boundary, times, tz=SITE_TZ):
    """boundary (교대 시각) 의 마디 번호: 그날 주간 시작 시각에서 몇 마디 지났나 (주간 시작 = 0 · 12 시간 뒤 야간 시작 = 15)."""
    local = boundary.astimezone(tz)
    hh, mm = (int(x) for x in times[0].split(':'))
    day = datetime(local.year, local.month, local.day, hh, mm, tzinfo=tz)
    if day > local:
        day -= timedelta(days=1)
    return int((local - day) / PHASE)


def seat_plan(robots, menu, outgoing, boundary, nxt, start, end, hours, others, base):
    """[(robot, kind, start, end, item)] 한 근무 구간의 자리 돌림 (머리말 「차례」). robots = 이 조 (이름 순),
    outgoing = 나가는 조 (이름 순, 교대 시각 충전 · 점검 칸 주인), base = boundary 의 마디 번호."""
    out, rounds = [], list(others)
    seats = [r for r in sorted(robots, key=lambda r: r.name) if menu.get(r.id)][:SEATS]
    old = sorted(outgoing, key=lambda r: r.name)[:SEATS]
    k = 0
    while boundary + PHASE * k < nxt:
        t0 = boundary + PHASE * k
        t1 = min(t0 + PHASE, nxt)
        for s, r in enumerate(seats):
            job = PATTERN[(base + k + s) % len(PATTERN)]
            if job != 'P':
                a = max(t0, start)
                if a < t1:
                    # 교대 앞에 채운 칸만 나가는 로봇 것 (seat_holds 는 교대 시각에 걸친 칸만 본다). 교대 뒤 늦게 채우면 이 조 로봇
                    owner = old[s] if k == 0 and a == t0 and s < len(old) else r
                    out.append((owner, 'BATTERY_SWAP' if job == 'C' else 'MAINTENANCE', a, t1, None))
                continue
            if t0 < start or t0 >= end or busy(t0, hours):
                continue
            items = menu[r.id]
            pick = None
            for j in range(len(items)):
                cand = items[(k + s + j) % len(items)]
                if not any(cand['scenario_id'] == sid and a < t1 and t0 < b for a, b, sid in rounds):
                    pick = cand
                    break
            pick = pick or items[(k + s) % len(items)]
            out.append((r, 'CONFIRMED', t0, t1, pick))
            rounds.append((t0, t1, pick['scenario_id']))
        k += 1
    return out


def fill_span(factory, org_id, at, crew, boundary, end, settings):
    """한 근무 구간을 채운다. 사건 data 를 돌려주고, 이미 채웠거나 채울 로봇 · 메뉴가 없으면 None."""
    stamp = boundary.isoformat()
    with factory() as db, db.begin():
        robots = list(db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew == crew, Robot.owner_user_id.is_not(None),
            Robot.sim_rehearsal_at.is_(None)).order_by(Robot.id).with_for_update()))
        if not robots:
            return None
        if db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == CODE,
                                            Event.data['boundary'].astext == stamp).limit(1)) is not None:
            return None
        menu = menus(db, org_id, robots, at)
        if not any(menu.get(r.id) for r in robots):
            return None   # 메뉴가 생기면 다음에 채운다 (표시를 남기지 않음)
        start = max(boundary, at + LEAD)
        start = start.replace(second=0, microsecond=0) + (timedelta(minutes=1) if start.second or start.microsecond else timedelta())
        after = end + timedelta(minutes=settings.shift_handover_min)
        taken, others = {}, []
        for s in db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.start_at < after, ScheduleSlot.end_at > start,
                ScheduleSlot.run_code.is_distinct_from(SUPERSEDED))):   # 옛 duty-fill 취소 칸 (tools/mission_seed/duty_fill_supersede.py)
            taken.setdefault(s.robot_id, []).append((s.start_at, s.end_at))
            if s.kind == 'CONFIRMED' and s.scenario_id is not None:
                others.append((s.start_at, s.end_at, s.scenario_id))
        other = 'NIGHT' if crew == 'DAY' else 'DAY'
        outgoing = list(db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.archived_at.is_(None),
            Robot.simulation.is_(True), Robot.shift_crew == other, Robot.sim_rehearsal_at.is_(None))))
        todo = seat_plan(robots, menu, outgoing, boundary, after, start, end, settings.busy_hours, others,
                         phase_base(boundary, settings.shift_change_times))
        made = []
        for r, kind, a, b, item in sorted(todo, key=lambda x: (x[2], x[0].name)):
            mine = taken.setdefault(r.id, [])
            if any(x < b and a < y for x, y in mine):
                continue   # 겹침 0 (구간 끝 충전이 남의 칸과 겹치는 경우 등)
            mine.append((a, b))
            local = a.astimezone(SITE_TZ).strftime('%m-%d %H:%M')
            row = ScheduleSlot(org_id=org_id, robot_id=r.id, kind=kind, start_at=a, end_at=b,
                memo=f"{MEMO} {local} {r.name} {item['name'] if item else '충전' if kind == 'BATTERY_SWAP' else '점검'}", created_by=r.owner_user_id,
                **(dict(scenario_id=item['scenario_id'], scenario_version=item['scenario_version'],
                        assignment_id=item['assignment_id'], confirmed_by=r.owner_user_id, duty=True) if item else {}))
            db.add(row)
            made.append(row)
        db.flush()
        patrols = sum(row.kind == 'CONFIRMED' for row in made)
        data = dict(boundary=stamp, crew=crew, action=CREW_LABEL[crew], count=patrols,
                    charges=sum(row.kind == 'BATTERY_SWAP' for row in made),
                    checks=sum(row.kind == 'MAINTENANCE' for row in made),
                    start=start.isoformat(), end=end.isoformat(), robots=sorted({r.name for r, *_ in todo}),
                    slot_ids=[str(row.id) for row in made])
        db.add(render(db, Event(org_id=org_id, category='RUN', code=CODE, at=at, data=data)))
        return data


def tick(factory, org_id, at, settings):
    """지금부터 24 시간 안의 근무 구간 중 아직 채우지 않은 것을 채운다. [사건 data]."""
    done = []
    for crew, boundary, end in spans(at, settings.shift_change_times, settings.shift_handover_min):
        try:
            data = fill_span(factory, org_id, at, crew, boundary, end, settings)
        except Exception:   # 한 구간이 실패해도 예약 실행 틱은 멈추지 않는다. 다음 EVERY 에 다시 본다.
            log.exception('duty autofill %s %s', crew, boundary)
            continue
        if data:
            done.append(data)
    return done
