"""일정 칸 예약 실행 (11/28): CONFIRMED 칸의 시작 시각에 서버가 #537 과 같은 run.start 를 에이전트에 보낸다.

- 요청자는 서버 (칸을 만든 사람 이름으로). 관문은 사람 요청과 같다 (blocked_agent_control · 배정 확인).
- 예약 실행의 조종권은 기존 RUN holder lease 다 (Arbiter.begin(actor=None) -> STOP 확인 뒤 'RUN:<run_id>').
  사람 USER lease · 요청 · 넘김이 있으면 기다리지 않고 SKIPPED LEASE_HELD.
- 실기 칸은 시작하지 않는다 (SKIPPED REAL_ROBOT_SCHEDULE_DISABLED, 11/28 10:58). 켜는 곳은 설정 하나
  (Settings.schedule_real_robots · FH_SCHEDULE_REAL_ROBOTS, 기본 꺼짐) 이고 실기 STOP 확인 뒤에 연다.
  로봇이 끊겨 있으면 MISSED ROBOT_OFFLINE.
- 한 칸은 한 번만: run_state IS NULL 인 줄만 FOR UPDATE SKIP LOCKED 로 잡고 같은 트랜잭션에서 STARTING 으로
  바꾼다. run_id 는 칸에서 정해지는 uuid5 이고 유일 키다. 다시 켜져 STARTING 으로 남은 칸은 시작 시한
  (START_TIMEOUT_S + 10 초) 이 지나면 보내지 않고 MISSED SCHEDULER_RESTARTED.
- 에이전트 소켓은 한 프로세스 메모리에 있다 (realtime). 서버는 한 프로세스로 돈다는 전제.
- 시계는 clock 으로 바꿔 끼운다 (시험).
- STARTED 칸은 끝없이 두지 않는다: end_at + 60 초가 지나고 이 프로세스가 60 초 넘게 보고를 못 보면 FAILED
  RUN_REPORT_LOST (사건). 그 뒤 늦게 온 끝 보고는 SCHEDULE_RUN_LATE_REPORT 사건만 남기고 칸은 그대로.
- 잠금은 사람만 푼다 (PRD SF-02 · ADR-003). 잠금은 STOP 버튼 · 넘어짐 · 고장 · 연결 끊김에만 걸린다 (팀장
  11/28 19:24). 조종권 놓기 · 넘김 · 임무 끝은 0 으로 세우기만 하고 잠그지 않으므로, 사람이 쥐고 있지 않은
  잠기지 않은 로봇이면 칸이 바로 시작한다. 칸 시각에 로봇이 잠겨 있으면 (latched=True, 새 state 가 없음도
  잠김으로 본다) SKIPPED STOP_LATCHED 이고 서버는 unlock 을 보내지 않는다. 사람이 풀면 그다음 칸부터 돈다.
  RUN lease 를 넘겨받을 때 서버가 내는 STOP 도 넘김 (cause scheduled_run) 이라 잠그지 않는다. 그 사이 사람
  STOP 이 오면 (stop_ref 가 바뀜) run.start 없이 SKIPPED STOP_LATCHED, 넘겨받은 뒤 로봇이 잠겨 있으면 (넘어짐 ·
  고장 · 옛 에이전트) 역시 SKIPPED STOP_LATCHED. 예약 «미리 풀기» (FH_SCHEDULE_PRE_UNLOCK) 는 이 규칙으로
  필요 없어져 지웠다.
- 시뮬 · 데모 로봇 칸은 조종권 · 자동 잠금에 막히지 않는다 (팀장 12/03 04:20 「조종권은 테스트로 잡은 것이지 실제 업무가
  아니다」). 시작 WARN_BEFORE (60 초) 전 쥔 화면에 lease 프레임 cause scheduled_run_soon, 시각이 되면 Arbiter.preempt 로
  사람 조종권 · 요청 · 넘김을 거두고 (cause scheduled_run, 잠그지 않음) RUN 으로 시작한다. 잠금은 까닭으로 가른다
  (latch_kind): 조종권 놓음 · 끊김 · 켜짐 (LatchReason LEASE_END · LINK_LOST · BOOT) 은 RUN lease 로 unlock 을 보내 풀고
  시작하고, 사람이 누른 STOP (에이전트 까닭 USER_STOP · 서버가 받은 user_stop) 은 SKIPPED USER_STOP 으로
  건너뛴다. 넘어짐 · 고장 · 까닭을 모름 (옛 에이전트) 은 예전처럼 SKIPPED STOP_LATCHED. 실기 칸 · 임무 넘기기 ·
  저전력 복귀는 이 규칙을 쓰지 않는다 (preempt 표시가 없음).
"""
import asyncio
import logging
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid5

from sqlalchemy import and_, or_, select

from apps.contracts import models as C
from .event_messages import render
from . import duty_autofill, shift, sim_events, sim_low_battery
import math

from .leases import Effect
from .models import Assignment, Event, Organization, Robot, ScenarioVersion, ScheduleSlot, User, now
from .robots import battery_blocks_run
from .runs import recent_inspection
from .schedule import robot_gait

log = logging.getLogger(__name__)
NAMESPACE = UUID('5d7c4c8e-62a5-4f0e-9a51-1f0d2e8b7c11')
START_TIMEOUT_S = 20
STALE_STARTING = timedelta(seconds=START_TIMEOUT_S + 10)
REPORT_GRACE = timedelta(seconds=60)  # no report for this long (after end_at) means lost
LATE_WINDOW = timedelta(days=1)  # how long a RUN_REPORT_LOST slot still notes a late report
# 서버 · simmgr 를 새로 띄운 직후 시뮬 에이전트가 다시 붙기 전에 온 순찰은 MISSED 로 닫지 않고 붙을 때까지 미룬다
# (12/03 9 차 반려 2). 첫 틱부터 이 시간 안 · 아직 한 번도 안 붙은 조 (shift_crew) 시뮬만. 지나면 예전처럼 MISSED ROBOT_OFFLINE.
STARTUP_GRACE = timedelta(seconds=180)
WARN_BEFORE = timedelta(seconds=60)  # 쥔 사람에게 「1 분 뒤 예약 임무가 이어 받습니다」
AUTO_LATCH = frozenset({'LEASE_END', 'LINK_LOST', 'BOOT'})  # 사람 STOP 이 아닌 자동 잠금 (robots.LATCH_REASONS)
UNLOCK_EVERY = timedelta(seconds=2)  # 풀기가 거절되면 (시뮬 STOP 확인 전 등) 다시 보내는 간격, 시작 시한 안에서
TERMINAL = {'COMPLETED': 'DONE', 'FAILED': 'FAILED', 'CANCELED': 'FAILED', 'ABORTED': 'FAILED'}


def run_id_for(slot_id):
    return uuid5(NAMESPACE, 'run:' + str(slot_id))


def screen_id_for(slot_id):
    return uuid5(NAMESPACE, 'screen:' + str(slot_id))


def relink_request_id(run_id):
    return f'sim-relink-resume:{run_id}'


RESUME_GRACE = timedelta(seconds=60)  # 팀장 12/04 00:48: 재접속 뒤 이 안에 원본이 다시 가지 않으면 대기조가 넘겨받는다
RELINK_WINDOW = timedelta(minutes=10)  # 에이전트 PAUSE_TIMEOUT 과 같은 기한: 그 뒤에는 이어 가지 않는다


def request_id_for(slot_id):
    return 'schedule:' + str(slot_id)


def gait_request_id_for(slot_id):
    return 'schedule-gait:' + str(slot_id)


def note(db, org_id, row, code, *, user=None, severity='INFO', **data):
    db.add(render(db, Event(org_id=org_id, category='RUN', code=code, severity=severity, user_id=user or row.created_by,
        robot_id=row.robot_id, data={'slot_id': str(row.id), 'run_id': str(row.run_id) if row.run_id else None,
                                     'action': data.get('reason'), **data})))


def settle(db, org_id, row, state, code=None):
    row.run_state, row.run_code = state, code
    note(db, org_id, row, {'STARTED': 'SCHEDULE_RUN_STARTED', 'DONE': 'SCHEDULE_RUN_DONE',
                           'FAILED': 'SCHEDULE_RUN_FAILED', 'SKIPPED': 'SCHEDULE_RUN_SKIPPED',
                           'MISSED': 'SCHEDULE_RUN_MISSED'}[state], reason=code)


def claim_due(factory, org_id, at, *, real_enabled=False, hold=False, skipped=None, user_holds=None, not_yet=None,
              swap=None):
    """Claim due CONFIRMED slots exactly once. Returns start requests for slots left STARTING.
    skipped: a list that gets (slot_id, run_id[, why]) of crew patrols skipped because the robot is charging (CHARGING)
    or resting in a MAINTENANCE slot (why RESTING), so shift.tick hands them to a standby robot.
    not_yet: rid -> bool, 시작 직후 아직 붙지 않은 시뮬 (STARTUP_GRACE). 참이면 그 순찰은 잡지 않고 다음 틱에 다시 본다.
    user_holds: rid -> bool, 사람 조종권. 참이면 그 로봇의 충전 칸을 이 트랜잭션 안에서 끝내고 순찰을 건너뛰지 않는다.
    swap: (soc_of, settings). 근무조 순찰 칸 (duty) 을 시작할 때 배터리 (soc_of(rid)) 가 shift.swap_need 아래면 SKIPPED
    BATTERY_SWAP_DUE 로 두고 skipped 에 넣어 대기조가 자리를 받는다 (shift.py 「자리 넘기기」, 12/04)."""
    claimed = []
    with factory() as db, db.begin():
        # A STARTING slot older than any live start (START_TIMEOUT_S) lost its process: never re-sent.
        for row in db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.run_state == 'STARTING', ScheduleSlot.run_at < at - STALE_STARTING)
                .with_for_update(skip_locked=True)):
            # 되살리기 (restore) 는 로봇 행을 잠근다. 일정 PATCH 는 로봇 → 칸 차례라 칸을 쥔 채 로봇을 기다리면 교착한다
            # (12/03 재검토 3 차 2 · 40P01): 로봇 행을 기다리지 않고 잡고, 누가 쥐고 있으면 이 칸은 다음 틱에 다시 본다.
            if db.scalar(select(Robot.id).where(Robot.org_id == org_id, Robot.id == row.robot_id)
                         .with_for_update(key_share=True, skip_locked=True)) is None:
                continue
            settle(db, org_id, row, 'MISSED', 'SCHEDULER_RESTARTED')
            # 시작 중 재시작된 대신 맡기 칸: 잘랐던 배터리 교체 칸을 DB 의 SHIFT_SUBSTITUTED 기록으로 되살린다 (12/03 재검토 5).
            shift.restore_substitute(db, org_id, row.id)
        rows = db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.run_state.is_(None), ScheduleSlot.start_at <= at)
            .order_by(ScheduleSlot.start_at, ScheduleSlot.id).with_for_update(skip_locked=True)).all()
        for row in rows:
            row.run_at, row.run_id, row.run_state = at, run_id_for(row.id), 'STARTING'
            if row.end_at <= at:
                settle(db, org_id, row, 'MISSED', 'WINDOW_PASSED')
                continue
            robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == row.robot_id))
            if robot is None or robot.archived_at is not None:
                settle(db, org_id, row, 'MISSED', 'ROBOT_OFFLINE')
                continue
            if robot.simulation is not True and not real_enabled:
                settle(db, org_id, row, 'SKIPPED', 'REAL_ROBOT_SCHEDULE_DISABLED')
                continue
            if (robot.simulation is True and robot.shift_crew is not None and not_yet is not None
                    and not_yet(str(robot.id))):  # 조 (근무조 · 대기조) 시뮬만: 일반 일정은 예전대로
                row.run_at = row.run_id = row.run_state = None  # 미룸: 에이전트가 붙으면 다음 틱에 시작
                continue
            if hold and robot.simulation is True and robot.shift_crew is not None:
                # 교대 전 새 순찰 시작 보류 (SHIFT_HANDOVER_HOLD) · 혼잡 시간 정규 순찰 보류 (BUSY_HOUR_HOLD), shift.py
                settle(db, org_id, row, 'SKIPPED', hold if isinstance(hold, str) else 'SHIFT_HANDOVER_HOLD')
                continue
            if robot.simulation is True and robot.shift_crew is not None and user_holds is not None and user_holds(str(robot.id)):
                # 사람 조종권 로봇의 충전은 이미 OFF 다 (realtime.manual_charge_off). 남은 충전 칸은 판정과 같은 트랜잭션에서
                # 끝낸다 (12/03 7 차 반려 1: 틱 앞 정리와 claim 사이에 조종권을 받으면 순찰이 SKIPPED / CHARGING 이 됐다).
                # 잠긴 충전 칸 (충전 끝내기 · 일정 PATCH 가 커밋 전) 은 기다리지 않는다. 그 칸이 있으면 이 순찰은 확정하지
                # 않고 다음 틱에 다시 본다 (12/03 8 차 반려: 커밋 전 종료를 옛 값으로 읽어 SKIPPED / CHARGING 이 됐다).
                live = (ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id,
                        ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at)
                every = set(db.scalars(select(ScheduleSlot.id).where(*live)))
                locked = db.scalars(select(ScheduleSlot).where(*live).with_for_update(skip_locked=True)).all()
                for charge in locked:
                    if charge.start_at >= at:
                        db.delete(charge)
                    else:
                        charge.end_at = at
                db.flush()
                if every - {c.id for c in locked}:
                    row.run_at = row.run_id = row.run_state = None  # 미룸: 아직 확정하지 않은 칸 그대로
                    continue
            if robot.simulation is True and robot.shift_crew is not None and db.scalar(select(ScheduleSlot.id).where(
                    ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id, ScheduleSlot.kind == 'BATTERY_SWAP',
                    ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).limit(1)) is not None:
                # 충전 칸 안의 조 로봇은 순찰을 시작하지 않는다 (30 % 넘자마자 나가 다시 바닥나는 되풀이 막기, 8830 12/03).
                settle(db, org_id, row, 'SKIPPED', 'CHARGING')
                if skipped is not None:
                    skipped.append((row.id, str(row.run_id)))
                continue
            if robot.simulation is True and robot.shift_crew is not None and db.scalar(select(ScheduleSlot.id).where(
                    ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot.id, ScheduleSlot.kind == 'MAINTENANCE',
                    ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).limit(1)) is not None:
                # 쉬는 칸 · 정비 칸 안의 조 로봇은 순찰을 시작하지 않고 대기조가 맡는다 (과열 · 넘어짐 뒤 쉬기, shift.rest)
                settle(db, org_id, row, 'SKIPPED', 'MAINTENANCE')
                if skipped is not None:
                    skipped.append((row.id, str(row.run_id), 'RESTING'))
                continue
            if swap is not None and row.duty is True and shift.seat_robot(robot) and robot.shift_group == 'ON_DUTY':
                soc = swap[0](str(robot.id))
                following = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                    ScheduleSlot.robot_id == robot.id, ScheduleSlot.id != row.id,
                    ScheduleSlot.start_at >= row.end_at - timedelta(minutes=1),
                    ScheduleSlot.start_at <= row.end_at + timedelta(minutes=1)).order_by(ScheduleSlot.start_at).limit(1))
                if soc is not None and soc < shift.swap_need(swap[1], row, following):
                    settle(db, org_id, row, 'SKIPPED', 'BATTERY_SWAP_DUE')
                    if skipped is not None:
                        skipped.append((row.id, str(row.run_id), 'BATTERY_SWAP_DUE'))
                    continue
            confirmer = row.confirmed_by and db.scalar(select(User).where(
                User.org_id == org_id, User.id == row.confirmed_by))
            if (not confirmer or confirmer.locked or confirmer.archived_at is not None
                    or (confirmer.role != 'ORG_ADMIN' and robot.owner_user_id != confirmer.id)):
                settle(db, org_id, row, 'SKIPPED', 'CONFIRMER_NOT_ALLOWED')  # the run goes in their name, now
                continue
            if row.assignment_id is None:
                settle(db, org_id, row, 'SKIPPED', 'NO_ASSIGNMENT')
                continue
            assignment = db.scalar(select(Assignment).where(Assignment.org_id == org_id,
                                                            Assignment.id == row.assignment_id))
            version = assignment and db.scalar(select(ScenarioVersion).where(
                ScenarioVersion.org_id == org_id, ScenarioVersion.id == assignment.scenario_version_id))
            if (assignment is None or assignment.status != 'ACTIVE' or assignment.robot_id != row.robot_id
                    or version is None or version.scenario_id != row.scenario_id
                    or version.number != row.scenario_version):
                settle(db, org_id, row, 'SKIPPED', 'ASSIGNMENT_INVALID')
                continue
            if len(version.floor_ids) != 1 or len(version.map_version_ids) != 1:
                settle(db, org_id, row, 'SKIPPED', 'MULTI_FLOOR')
                continue
            repeat = recent_inspection(db, org_id, row.robot_id, row.scenario_id, at)
            if repeat is not None:
                # 중복 점검 기준 (u9_8 「알려 줍니다」): 확정된 칸은 건너뛰지 않고 시작하며 WARN 사건만 남긴다.
                # 혼잡 시간 (설정 「현장 혼잡 시간」) 안이면 그 이름을 알림에 함께 적는다 (C6 연계 · 감사 23:14 51 줄).
                busy = shift.busy(at, C.OrgSettings.from_stored(db.get(Organization, org_id).settings or {}).busy_hours)
                extra = {k: repeat[k] for k in ('last_run_id', 'last_ended_at', 'dup_inspect_min')}
                if busy:
                    note(db, org_id, row, 'SCHEDULE_RUN_DUPLICATE_BUSY', severity='WARN', reason=busy, busy_hour=busy, **extra)
                else:
                    note(db, org_id, row, 'SCHEDULE_RUN_DUPLICATE', severity='WARN', **extra)
            row.run_state = 'STARTING'
            claimed.append(dict(slot_id=row.id, robot_id=str(row.robot_id), run_id=row.run_id,
                user_id=row.confirmed_by, assignment_id=row.assignment_id, scenario_id=row.scenario_id,
                scenario_version=row.scenario_version, floor_id=version.floor_ids[0],
                map_version_id=version.map_version_ids[0], gait=row.gait or robot_gait(db, robot), preempt=True,
                duty=shift.duty_slot(robot, row)))
    return claimed


def upcoming(factory, org_id, at, *, hold=False):
    """[(slot_id, robot_id)] for CONFIRMED simulation slots that start within WARN_BEFORE and are not yet claimed.
    hold: a shift handover hold is on (or starts within WARN_BEFORE), so shift_crew robots are left out (claim_due skips them)."""
    with factory() as db:
        return [(sid, str(rid)) for sid, rid, crew in db.execute(select(ScheduleSlot.id, ScheduleSlot.robot_id, Robot.shift_crew)
            .join(Robot, and_(Robot.org_id == ScheduleSlot.org_id, Robot.id == ScheduleSlot.robot_id))
            .where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.run_state.is_(None),
                   ScheduleSlot.start_at > at, ScheduleSlot.start_at <= at + WARN_BEFORE,
                   Robot.simulation.is_(True), Robot.archived_at.is_(None))) if not (hold and crew is not None)]


def write(factory, org_id, outcomes):
    """outcomes: [(slot_id, state, code)] for slots this process owns (STARTING/STARTED)."""
    with factory() as db, db.begin():
        for slot_id, state, code in outcomes:
            row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id == slot_id)
                            .with_for_update())
            if state == 'LATE':
                # A report after RUN_REPORT_LOST: record it once, never change the slot state again.
                if row is not None and row.run_code == 'RUN_REPORT_LOST' and not any(
                        e.data.get('slot_id') == str(row.id) for e in db.scalars(select(Event).where(
                            Event.org_id == org_id, Event.code == 'SCHEDULE_RUN_LATE_REPORT',
                            Event.robot_id == row.robot_id))):
                    note(db, org_id, row, 'SCHEDULE_RUN_LATE_REPORT', status=code, reason=code)
                continue
            if row is None or row.run_state not in ('STARTING', 'STARTED') or row.run_state == state:
                continue
            was = row.run_state
            settle(db, org_id, row, state, code)
            if state in ('DONE', 'FAILED') and was == 'STARTED':  # N1: read before settle
                following = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                    ScheduleSlot.robot_id == row.robot_id, ScheduleSlot.start_at >= row.end_at)
                    .order_by(ScheduleSlot.start_at).limit(1))
                if following is not None and following.kind == 'BATTERY_SWAP':
                    # This unit records only; nothing is started for a battery swap slot.
                    note(db, org_id, following, 'SCHEDULE_BATTERY_SWAP_NEXT', after_slot_id=str(row.id))


def started(factory, org_id, at):
    """STARTED slots, plus RUN_REPORT_LOST slots of the last day whose late report may still arrive."""
    with factory() as db:
        return [dict(slot_id=r.id, robot_id=str(r.robot_id), run_id=str(r.run_id), end_at=r.end_at, user_id=r.confirmed_by,
                     run_at=r.run_at,
                     lost=r.run_state == 'FAILED') for r in db.scalars(
            select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, (ScheduleSlot.run_state == 'STARTED') | (
                (ScheduleSlot.run_state == 'FAILED') & (ScheduleSlot.run_code == 'RUN_REPORT_LOST')
                & (ScheduleSlot.end_at > at - LATE_WINDOW))))]


def charging(factory, org_id, at):
    """{robot_id: slot end or None} for simulation robots (S16; 12/04 데모 · 조와 상관없이, 지형 코스 K-10 포함): the end
    while a BATTERY_SWAP slot covers `at`. 실기 로봇은 서버 충전 신호가 없어 그대로 뺀다.

    Same rule as GET /robots/availability state CHARGING (schedule.py). The agent passes it to the MuJoCo
    child, whose battery then rises at the charger rate (apps/simagent/vitals.mjs CHARGER)."""
    with factory() as db:
        robots = list(db.scalars(select(Robot.id).where(Robot.org_id == org_id, Robot.simulation.is_(True),
            Robot.archived_at.is_(None))))
        if not robots:
            return {}
        ends = {}
        for rid, end in db.execute(select(ScheduleSlot.robot_id, ScheduleSlot.end_at).where(
                ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id.in_(robots), ScheduleSlot.kind == 'BATTERY_SWAP',
                ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at)):
            ends[rid] = max(end, ends.get(rid, end))  # overlapping swap slots: the latest end
        return {str(rid): ends.get(rid) for rid in robots}


def service_slots(factory, org_id, at, robot_ids):
    """[(slot_id, robot_id, kind, created_by)] 지금 걸린 충전 (BATTERY_SWAP) · 점검 (MAINTENANCE) 칸, 이 로봇들만."""
    with factory() as db:
        return [(r.id, str(r.robot_id), r.kind, r.created_by) for r in db.scalars(select(ScheduleSlot).where(
            ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id.in_([UUID(str(r)) for r in robot_ids]),
            ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE')), ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at))
            if not db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SLOT_DEFERRED_BY_RUN',
                                                    Event.data['slot_id'].as_string() == str(r.id)).limit(1))]


def reopen_deferred(factory, org_id, at, idle):
    """idle {robot_id: soc}: 실행 뒤로 미룬 칸 (사건은 있고 칸은 그 사건 전부터) 을 지금부터 다시 연다. 옮긴 칸 id 목록.

    한 로봇의 칸은 겹치지 않게 차례로 놓는다 (Codex SLOT 2 차: 맞붙은 두 칸을 같은 시각에 열었다). 우선순위는
    점검 → 다시 연 충전 → 그 밖의 충전 (자동 충전 등): 점검이 먼저 서고, 그 사이 열린 다른 충전 칸은 그 뒤로 민다
    (K-15 꼴: 저전력 복귀 뒤 다시 연 점검을 같은 시각 자동 충전이 가려 CHARGING · 충전 ON)."""
    moved, todo = [], {}
    with factory() as db, db.begin():
        for event in db.scalars(select(Event).where(Event.org_id == org_id, Event.code == 'SLOT_DEFERRED_BY_RUN',
                                                    Event.at > at - timedelta(days=1)).order_by(Event.at)):
            slot_id = (event.data or {}).get('slot_id')
            rid = str(event.robot_id)
            if slot_id is None or rid not in idle:
                continue
            row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id == UUID(slot_id))
                            .with_for_update())
            if row is None or row.start_at > event.at or row.kind not in ('BATTERY_SWAP', 'MAINTENANCE'):
                continue  # 지워졌거나 이미 옮겼다
            todo.setdefault(rid, []).append(row)
        for rid, rows in todo.items():
            ids = [row.id for row in rows]
            # 이미 선 다른 점검은 그대로 두고 그 끝부터 놓는다 (Codex SLOT 3 차: 그 위에 다시 연 충전이 CHARGING 으로 가렸다)
            fixed = dict(db.execute(select(ScheduleSlot.id, ScheduleSlot.end_at).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.robot_id == UUID(rid), ScheduleSlot.kind == 'MAINTENANCE', ScheduleSlot.id.not_in(ids),
                ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at)).all())
            cursor = max([at, *fixed.values()])
            for row in sorted(rows, key=lambda r: r.kind != 'MAINTENANCE'):  # 점검 먼저
                length = row.end_at - row.start_at
                if row.kind == 'BATTERY_SWAP' and idle[rid] is not None:
                    length = shift.charge_minutes(float(idle[rid]))
                row.start_at, row.end_at = cursor, cursor + length
                cursor = row.end_at
                moved.append(row.id)
            # 그 사이에 걸리는 다른 충전 · 점검 칸은 차례로 뒤로 민다. 민 칸이 다음 칸과 겹치면 그것도 민다 (Codex SLOT 3 차:
            # 한 번만 골라 밀어 다음 충전과 3 분 겹쳤다). 점검이 충전보다 먼저.
            pushed = set(ids) | set(fixed)
            while True:
                other = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                    ScheduleSlot.robot_id == UUID(rid), ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE')),
                    ScheduleSlot.id.not_in(pushed), ScheduleSlot.start_at < cursor, ScheduleSlot.end_at > at)
                    .order_by(ScheduleSlot.kind != 'MAINTENANCE', ScheduleSlot.start_at).limit(1).with_for_update())
                if other is None:
                    break
                length = other.end_at - max(other.start_at, at)
                other.start_at, other.end_at = cursor, cursor + length
                cursor = other.end_at
                pushed.add(other.id)
                db.flush()
    return moved


def in_maintenance(factory, org_id, at):
    """{robot_id str} whose MAINTENANCE slot covers `at` (정비 중: 도크 · 교체 칸 충전을 끈다)."""
    with factory() as db:
        return {str(rid) for rid in db.scalars(select(ScheduleSlot.robot_id).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.kind == 'MAINTENANCE', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at))}


CHARGE_REACH_M = 0.8      # 충전 자리에 닿았다고 보는 거리 (데모 시뮬, mai 11/30)
CHARGE_START_BELOW = 90   # 이 아래에서만 새로 꽂는다 (서기 · 엎드리기 깜빡임 막기)
CHARGE_FULL = 95          # 여기까지 차면 뺀다
CHARGE_BUCKET = timedelta(minutes=5)
ACTIVE_RUN_DONE = {'COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'}


def pose_charge(state, pose, at, charging_now=False):
    """충전 자리 충전 (mai 11/30 21:05): 데모 시뮬이 자기 charge_pose (같은 층 · 같은 지도 판, CHARGE_REACH_M 안) 에서
    임무 없이 있으면 충전한다. 끝 시각은 5 분 칸 끝 + 5 분: 같은 칸 안에서는 같은 프레임이라 매 틱 보내지 않고,
    끈 프레임을 놓쳐도 그 시각에 자식이 스스로 끈다. 다 차면 (CHARGE_FULL) None."""
    if not pose or not pose.get('map_version_id'):
        return None
    loc, soc = state.get('location') or {}, (state.get('battery') or {}).get('soc')
    if soc is None or loc.get('x') is None or loc.get('y') is None:
        return None
    if (str(loc.get('floor_id')), str(loc.get('map_version_id'))) != (str(pose.get('floor_id')), str(pose['map_version_id'])):
        return None
    if math.hypot(float(loc['x']) - float(pose['x']), float(loc['y']) - float(pose['y'])) > CHARGE_REACH_M:
        return None
    run = (state.get('reported_run') or {}).get('status')
    if run is not None and run not in ACTIVE_RUN_DONE:
        return None
    if soc >= (CHARGE_FULL if charging_now else CHARGE_START_BELOW):
        return None
    epoch = at.replace(minute=0, second=0, microsecond=0)
    return epoch + CHARGE_BUCKET * ((at - epoch) // CHARGE_BUCKET + 2)


def demo_charge_poses(factory, org_id, paired=()):
    """Dock charging for simulation robots (12/04: 데모 · 조와 상관없이) and actively registered members of the
    simulator pairs (짝 시뮬은 등록이 살아 있을 때만)."""
    paired = [UUID(str(r)) for r in paired]
    with factory() as db:
        return {str(rid): pose for rid, pose in db.execute(select(Robot.id, Robot.charge_pose).where(
            Robot.org_id == org_id, Robot.simulation.is_(True), Robot.archived_at.is_(None),
            or_(Robot.id.not_in(paired), and_(Robot.id.in_(paired), Robot.sim_state == 'ACTIVE',
                Robot.sim_generation > 0, Robot.sim_manager_instance_id.is_not(None))))) if pose}


def org_settings(factory, org_id):
    with factory() as db:
        return C.OrgSettings.from_stored(db.scalar(select(Organization.settings).where(Organization.id == org_id)) or {})


class Scheduler:
    def __init__(self, realtime, factory, org_id, *, clock=None, real_enabled=False, low_battery_pairs=(),
                 duty_autofill=False):
        self.rt, self.factory, self.org_id = realtime, factory, org_id
        self.duty_autofill = duty_autofill  # 근무조 칸 자동 채우기 (duty_autofill.py, Settings.duty_autofill)
        self.autofilled_at = None           # 마지막으로 본 시각 (memory only: 다시 켜지면 첫 틱에 본다, 사건이 두 번을 막음)
        self.real_enabled = real_enabled  # the one switch for real robots (default off)
        self.clock = clock or (lambda: now().astimezone(timezone.utc))
        self.pending = {}   # slot_id -> start state machine (memory only; restart = MISSED)
        self.reported = {}  # slot_id -> last time a report (or, after a restart, the first look) was seen
        self.charge_sent = {}  # robot_id -> (peer, frame) last sim.charge put on that connection
        self.charge_held = set()  # 시작 때문에 끈 도크 충전: 시작이 물리면 같은 충전을 이어 간다 (90 % 새 문턱 아님)
        self.low_battery_pairs = low_battery_pairs
        realtime.__dict__['before_manual_cmd'] = self.charge_off_now  # realtime.manual_charge_off
        self.paired_simulators = frozenset(rid for pair in low_battery_pairs for rid in pair)
        self.low_battery_sent = {}  # robot ID -> source run ID, a return already queued on this process
        self.settings = None   # org settings read each tick (run_min_battery_pct)
        self.handovers = {}  # 임무 넘기기 id -> callback(state, code): a start machine that is not a slot (handover.py)
        # 근무조 · 대기조 (shift.py, 12/03): memory only, a restart loses nothing a slot row does not keep
        self.shift_log = []          # SHIFT_CHANGED data this process wrote
        self.failed_runs = {}        # slot_id -> (run_id, done) whose run ended FAILED · ABORTED this tick
        self.substitutes = {}        # substitute slot_id -> the source run to send home once it STARTED
        self.substitute_items = {}   # substitute slot_id -> its start item (until STARTED or ended)
        self.substitute_tried = {}   # source slot_id -> last time a substitute was looked for
        self.sent_home = set()       # source slot_id whose low-battery run was sent to the dock without a substitute
        self.recharged = {}          # robot_id -> last time shift.recharge looked (idle crew robot below run_min)
        self.warned = set()  # (slot_id, connection) already told scheduled_run_soon

    async def tick(self):
        at = self.clock()
        self.settings = await asyncio.to_thread(org_settings, self.factory, self.org_id)  # run_min_battery_pct (mai 11/30)
        if self.duty_autofill and (self.autofilled_at is None or at - self.autofilled_at >= duty_autofill.EVERY):
            self.autofilled_at = at
            await asyncio.to_thread(duty_autofill.tick, self.factory, self.org_id, at, self.settings)
        hold = ('SHIFT_HANDOVER_HOLD' if shift.holding(at, self.settings.shift_change_times,
                                                       self.settings.shift_handover_min) is not None
                else 'BUSY_HOUR_HOLD' if self.settings.shift_change_times and shift.busy(at, self.settings.busy_hours)
                else False)
        # 보류에 들 칸 (shift_crew 시뮬) 은 60 초 전 알리지 않는다: 시작하지 않을 칸으로 사람 조종권을 거둔다고 말하지 않게
        soon = at + WARN_BEFORE
        hold_soon = bool(hold) or shift.holding(soon, self.settings.shift_change_times,
                                                self.settings.shift_handover_min) is not None or bool(
            self.settings.shift_change_times and shift.busy(soon, self.settings.busy_hours))
        self.warn(await asyncio.to_thread(upcoming, self.factory, self.org_id, at, hold=hold_soon))
        # 사람 조종권을 쥔 로봇의 충전 칸은 실행을 잡기 전에 끝낸다 (12/03 6 차 반려 1): OFF 를 보냈어도 칸 행이 남으면
        # 이번 틱 claim_due 가 그 로봇의 예정 순찰을 SKIPPED / CHARGING 으로 닫는다.
        # 사람 명령으로 끈 충전 (charge_end_wanted) 은 칸을 끝낼 때까지 남긴다: 잠금 중 조종권을 돌려줘도 다음 틱에
        # 충전이 다시 켜지지 않게 (12/03 10 차 반려 1).
        held = {rid for rid, until in (await asyncio.to_thread(charging, self.factory, self.org_id, at)).items()
                if until is not None and self.charge_off(rid)} | set(self.charge_end_wanted)
        await self.end_charges(held, at)
        if self.settings.shift_change_times:
            # 교대 자리 넘기기 (shift.seat_holds): 나가는 로봇의 충전 · 점검 칸이 끝나면 들어오는 로봇이 근무조로. 그 로봇의
            # 첫 순찰을 이번 틱 claim_due 가 근무조 칸으로 잡도록 먼저.
            if 'seat_holds' not in self.__dict__:
                self.seat_holds = await asyncio.to_thread(shift.pending_holds, self.factory, self.org_id, at,
                                                          self.settings.shift_change_times)
            if self.seat_holds:
                done = await asyncio.to_thread(shift.release_seats, self.factory, self.org_id, at, self.seat_holds)
                self.seat_holds = [h for h in self.seat_holds if h['slot_id'] not in done]
            # 자리 바꿈을 미리 (shift.pre_swap): 다음 근무조 순찰을 끝까지 걷지 못할 로봇의 자리를 칸 시작 전에 대기조로.
            # 받은 로봇이 이번 · 다음 틱 claim_due 에서 그 칸을 제 칸으로 시작한다 (BATTERY_SWAP_DUE 로 건너뛴 뒤 받기까지 빈 시간 없음)
            await shift.pre_swap(self, at)
        charging_skips = []
        claimed = await asyncio.to_thread(claim_due, self.factory, self.org_id, at, real_enabled=self.real_enabled,
                                          hold=hold, skipped=charging_skips, user_holds=self.charge_off,
                                          not_yet=self.not_yet_connected(at), swap=(self.agent_soc, self.settings))
        for slot_id, run_id, *why in charging_skips:  # 대기조가 이 순찰을 맡는다 (shift.tick)
            self.failed_runs[slot_id] = (run_id, 0, why[0] if why else 'BATTERY_LOW')
        outcomes = []
        for item in claimed:
            begun = self.begin(item, at)
            if item.get('duty') and begun and begun[0][1:] == ('SKIPPED', 'RUN_ACTIVE'):
                # 근무조 순찰인데 로봇이 아직 다른 실행 중 (끊김 뒤 멈춘 실행 등): 대기조가 맡는다 (shift.tick)
                self.failed_runs[item['slot_id']] = (str(item['run_id']), 0, 'RUN_ACTIVE')
            outcomes += begun
        for slot_id, p in list(self.pending.items()):
            outcomes += self.step(slot_id, p, at)
        outcomes = [o for o in outcomes if not self.handed(o)]
        items = await asyncio.to_thread(started, self.factory, self.org_id, at)
        # running(): 순찰 칸이 시작 · 진행 중인 로봇. 늦은 보고를 기다리는 RUN_REPORT_LOST 칸 (lost) 은 실행 중이 아니고,
        # 이 틱에 끝난 칸도 뺀다 (Codex SLOT 검증: 끝난 뒤 한 틱 더 실행 중으로 남았다).
        live = [item for item in items if not item['lost']]
        self.started_robots = {str(item['robot_id']) for item in live}
        for item in items:
            ended = self.watch(item, at)
            outcomes += ended
            if ended and not item['lost']:
                self.started_robots.discard(str(item['robot_id']))
        await sim_events.tick(self, at, items)  # 현실 사건 모의 (끄면 아무것도 하지 않는다)
        failed, self.failed_runs = self.failed_runs, {}
        outcomes += await shift.tick(self, at, items, failed)
        if outcomes:
            await asyncio.to_thread(write, self.factory, self.org_id, outcomes)
        await shift.settled(self, outcomes)
        # 미룬 칸 다시 열기는 충전 칸을 읽기 전에 (Codex SLOT 3 차 K-15 꼴: 다시 열기가 뒤에 있어 같은 틱에 옛 자동 충전 칸으로
        # ON 이 나가고, 다음 틱에야 점검이 막아 약 1 초 충전됐다). 기록 (note_deferred) 은 쓰기가 실패해도 충전 판단을 막지
        # 않게 충전 뒤에 둔다. 다만 지난 틱에 쓰지 못한 기록은 다시 열기 전에 먼저 다시 쓴다 (Codex SLOT 4 차: 점검 사건 첫
        # 쓰기 실패 뒤 순찰 종료가 재시도 틱과 겹치면 사건이 없어 점검을 다시 열지 못하고 뒤 충전 칸으로 ON · CHARGING).
        # 그래도 못 쓴 로봇은 이 틱 충전을 켜지 않는다.
        owed = await self.retry_deferred(at)
        await self.resume_deferred(at)
        charge_slots = await asyncio.to_thread(charging, self.factory, self.org_id, at)
        docks = await asyncio.to_thread(demo_charge_poses, self.factory, self.org_id, self.paired_simulators)
        for rid in self.paired_simulators:
            if str(rid) in docks:
                charge_slots.setdefault(str(rid), None)
        # 사람 조종권 · 정비 중에는 충전하지 않는다 (12/03 4 차 반려 a · 정비): 충전 중이면 몸이 움직이지 않는다.
        # 사람이 조종권을 쥔 로봇의 지금 충전 칸 (자동 · 예약) 은 지금 끝낸다 (가용성도 CHARGING 이 아니게).
        held = {rid for rid, until in charge_slots.items() if until is not None and self.charge_off(rid)}
        await self.end_charges(held, at)
        fixing = await asyncio.to_thread(in_maintenance, self.factory, self.org_id, at)
        # 점검 칸이어도 배터리가 낮음 + 여유 (25 %) 아래면 충전은 켠다 (칸 종류는 점검 그대로, 조정 12/04 05:14: 차선으로
        # 자리를 받은 로봇이 바로 뒤 점검 칸에서 서 있다 15.9 % 까지 내려간 30 일 계획 경우)
        # 켠 뒤에는 순찰 시작 최소 (run_min_battery_pct) 까지 이어 간다 (25 % 문턱에서 켜고 끄기를 되풀이하며 25 % 아래로 처지지 않게)
        def low_in_fix(rid):
            soc = self.agent_soc(rid)
            sent = self.charge_sent.get(rid)
            on = sent is not None and sent[1].get('on') is True
            return soc is not None and (soc < self.settings.battery_low_pct + shift.SWAP_MARGIN
                                        or (on and soc < self.settings.run_min_battery_pct))
        fixing = {rid for rid in fixing if not low_in_fix(rid)}
        # held: 이번 틱에 끝낸 충전 칸의 로봇도 이 틱에는 켜지 않는다. charge_slots 는 끝내기 전에 읽은 값이라
        # 끝내기가 성공해 charge_end_wanted 에서 빠지면 옛 칸으로 ON 이 한 틱 나갔다 (12/03 11 차 반려 1).
        self.charge(charge_slots, docks, at, blocked=set(fixing) | self.charge_end_wanted | held | owed)
        await self.note_deferred(at)
        if self.low_battery_pairs:
            await sim_low_battery.tick(self, at)

    @property
    def charge_end_wanted(self):
        """사람 명령으로 충전을 끈 뒤 아직 칸 (BATTERY_SWAP) 을 끝내지 못한 로봇 id 들."""
        return self.__dict__.setdefault('_charge_end_wanted', set())

    def charge_off(self, rid):
        """충전을 끄고 칸을 끝내야 하는 로봇인가: 사람 조종권이거나, 사람 명령으로 끈 뒤 칸이 아직 남았다."""
        return self.user_holds(rid) or rid in self.charge_end_wanted

    async def end_charges(self, rids, at):
        if not rids:
            return
        left = await asyncio.to_thread(shift.end_charge, self.factory, self.org_id, rids, at)
        self.charge_end_wanted.difference_update(set(rids) - set(left or ()))

    def agent_soc(self, rid):
        """지금 연결된 시뮬 로봇의 배터리 (%), 모르면 None (자리 바꿈 판단, claim_due swap)."""
        peer = self.rt.agents.get(rid)
        if peer is None or peer.closing or not peer.simulation:
            return None
        return (peer.state.get('battery') or {}).get('soc')

    def not_yet_connected(self, at):
        """시작 직후 (첫 틱부터 STARTUP_GRACE) 지금 연결이 준비되지 않은 로봇이면 참인 함수. 그 뒤에는 None.

        준비 = 지금 연결 (닫히는 중 아님) 에서 신선한 state (0.5 초 안) 를 받음. hello 만 · 새로 다시 붙은 연결의
        첫 state 전 · 묵은 state 는 준비가 아니다 (12/03 10 차 반려 2 · 11 차 반려 2: 로봇 id 로 한 번 본 것을
        기억하면 두 번째 연결의 첫 state 전에 STOP_LATCHED 로 닫혔다)."""
        rt = self.rt
        if self.__dict__.get('first_tick_at') is None:
            self.first_tick_at = at
        if at - self.first_tick_at >= STARTUP_GRACE:
            return None

        def not_ready(rid):
            peer = rt.agents.get(rid)
            return (peer is None or peer.closing
                    or not 0 <= rt.clock() - getattr(peer, 'state_received_at', float('-inf')) <= .5)
        return not_ready

    def running(self, rid):
        """이 로봇에 실행 (순찰 · 임무 · 복귀) 이 돌고 있는가 (팀장 12/04 03:14: 그동안 충전 · 점검 칸은 실행 뒤로 미룬다).

        연결된 몸만 본다. 순찰 칸이 시작 · 진행 중 (STARTING · STARTED) 이거나, 시작 예약 · 대기 중이거나, 에이전트가
        움직이는 실행을 보고한다 (PAUSED 만으로는 아니다: 넘어진 뒤 멈춘 실행은 칸이 이미 끝났고 쉬는 칸이 바로 선다)."""
        peer = self.rt.agents.get(rid)
        if peer is None or peer.closing:
            # 끊긴 몸: 순찰 칸이 STARTED 로 남아 끝 보고가 없으면 아직 실행 중으로 본다 (Codex SLOT 2 차: 끊기자 점검이 먼저
            # 보였다). 보고를 잃으면 칸이 RUN_REPORT_LOST 로 닫히고 (watch) 그때 미룬 칸이 선다.
            return rid in self.started_now()
        status = (peer.state.get('reported_run') or {}).get('status')
        return (rid in self.started_now() or rid in getattr(self.rt, 'scheduled_runs', {})
                or any(str(p.get('robot_id')) == rid for p in self.pending.values())
                or (status is not None and status not in ACTIVE_RUN_DONE and status != 'PAUSED'))

    def started_now(self):
        """순찰 칸이 시작 · 진행 중인 로봇 (틱이 채움). 새로 뜬 뒤 첫 틱 전이면 DB 에서 읽는다 (Codex SLOT 3 차: 재시작
        직후 첫 가용성 읽기가 끊긴 순찰 로봇을 MAINTENANCE 로 냈다)."""
        known = self.__dict__.get('started_robots')
        if known is not None:
            return known
        return {str(item['robot_id']) for item in started(self.factory, self.org_id, self.clock()) if not item['lost']}

    async def note_deferred(self, at):
        """실행 중이라 미룬 충전 · 점검 칸을 칸마다 한 번 사건 (SLOT_DEFERRED_BY_RUN) 으로 남긴다."""
        self.bump_view()
        try:
            await self._note_deferred(at)
        finally:
            self.bump_view()

    async def _note_deferred(self, at):
        # 쓸 차례인 칸: 쓰기가 성공할 때까지 남긴다. 칸 끝이 지나 service_slots 가 더는 내지 않아도, 로봇이 실행을 마쳤어도
        # 다시 쓴다 (Codex SLOT 3 차: 칸 끝 1 초 전 쓰기가 실패하면 사건 · 재개 모두 빠졌다).
        due = self.__dict__.setdefault('deferred_due', {})
        busy = [rid for rid in set(self.rt.agents) | set(self.__dict__.get('started_robots', ())) if self.running(rid)]
        if busy:
            for slot_id, rid, kind, user_id in await asyncio.to_thread(  # 이미 남긴 칸은 DB 에서 뺀다
                    service_slots, self.factory, self.org_id, at, busy):
                due.setdefault(slot_id, (rid, kind, user_id))
        await self.write_deferred(at)

    async def write_deferred(self, at):
        due = self.__dict__.setdefault('deferred_due', {})
        for slot_id, (rid, kind, user_id) in list(due.items()):
            await asyncio.to_thread(shift.log, self.factory, self.org_id, 'SLOT_DEFERRED_BY_RUN', rid, user_id, at,
                                    slot_id=str(slot_id), reason='점검' if kind == 'MAINTENANCE' else '충전',
                                    kind=kind)
            del due[slot_id]

    @property
    def view_epoch(self):
        """미룸 기록 (note_deferred · retry_deferred) 을 시작할 때와 끝날 때 하나씩 오른다. 홀수면 쓰는 중."""
        return self.__dict__.get('_view_epoch', 0)

    def bump_view(self):
        self.__dict__['_view_epoch'] = self.view_epoch + 1

    def availability_view(self):
        """(epoch, 실행 중 로봇 id, 못 쓴 점검) 가용성이 한 번의 답에 쓰는 메모리 (schedule.availability). epoch 홀수면 쓰는 중."""
        epoch = self.view_epoch
        rt = self.rt
        rids = (set(rt.agents) | set(self.started_now()) | {str(r) for r in getattr(rt, 'scheduled_runs', {})}
                | {str(p.get('robot_id')) for p in list(self.pending.values())})
        return epoch, frozenset(rid for rid in rids if self.running(rid)), self.owed_maintenance()

    def owed_maintenance(self):
        """{robot_id: slot_id} 쓰지 못해 들고 있는 점검 미룸 기록 (가용성이 점검 재개 대기로 본다)."""
        return {rid: sid for sid, (rid, kind, _) in list(self.__dict__.get('deferred_due', {}).items())
                if kind == 'MAINTENANCE'}

    async def retry_deferred(self, at):
        """지난 틱에 쓰지 못한 미룬 칸 기록을 다시 쓴다. 또 실패하면 기록하고 넘어가며, 아직 못 쓴 로봇 id 들을 낸다."""
        if not self.__dict__.get('deferred_due'):
            return set()
        self.bump_view()
        try:
            await self.write_deferred(at)
        except Exception:
            log.exception('SLOT_DEFERRED_BY_RUN retry failed')
        finally:
            self.bump_view()
        return {rid for rid, _, _ in self.deferred_due.values()}

    async def resume_deferred(self, at):
        """미룬 충전 · 점검 칸을 실행이 끝난 뒤 지금부터 다시 연다 (Codex SLOT 검증: 실행 중 칸 끝이 지나면 다시 열리지 않았다).

        SLOT_DEFERRED_BY_RUN 사건 (하루 안) 이 있고 아직 옮기지 않은 (칸 시작이 사건보다 앞) 칸이면, 그 로봇이 연결돼 있고
        실행 중이 아닐 때 칸을 지금부터로 옮긴다. 점검은 원래 길이, 충전은 지금 배터리로 다 찰 때까지 (shift.charge_minutes,
        최소 10 분). 사건 · 칸 행이 기록이라 서버가 다시 떠도 이어진다."""
        idle = {rid: (peer.state.get('battery') or {}).get('soc') for rid, peer in list(self.rt.agents.items())
                if not peer.closing and not self.running(rid)}
        if idle:  # 재개 커밋은 가용성의 한 스냅숏이 맞춘다 (6 차): 쓰는 중 표지 (view_epoch) 는 미룸 기록에만
            await asyncio.to_thread(reopen_deferred, self.factory, self.org_id, at, idle)

    def user_holds(self, rid):
        """사람 (USER) 이 조종권을 쥐었거나 받는 중인가."""
        lease = self.rt.arbiter.robot(rid)
        return bool((lease.holder and lease.holder.holder_type == 'USER') or lease.request or lease.transfer)

    def charge(self, states, poses=None, at=None, blocked=()):
        """sim.charge to each connected demo simulation agent: once per connection and on every change (on/off or
        a new slot end). on carries the slot end, so a missed off frame (link down past the end) never extends it."""
        for rid, until in states.items():
            peer = self.rt.agents.get(rid)
            if peer is None or peer.closing or not peer.simulation:
                continue
            last = self.charge_sent.get(rid)
            # 예약 실행이 잡혔거나 시작 중인 로봇 (대신 맡기로 불려 나감 포함) 은 도크 충전을 끈다: 충전 중이면
            # 에이전트가 run.start 를 거절한다 (BATTERY_CHARGING). 12/03 검토 4.
            starting = rid in getattr(self.rt, 'scheduled_runs', {}) or any(
                str(p.get('robot_id')) == rid for p in self.pending.values())
            on_now = last is not None and last[0] is peer and last[1].get('on') is True
            if rid in blocked or self.user_holds(rid):  # 정비 중 · 사람 조종 중: 일정 칸 · 도크 모두 끈다
                until, starting = None, True
                self.charge_held.discard(rid)
            elif starting and on_now:
                self.charge_held.add(rid)
            # 순찰 중 (끝나지 않은 실행) · 시작 중인 몸에는 일정 칸 (BATTERY_SWAP) 충전도 켜지 않는다: 켜면 시뮬 몸이
            # 엎드려 정책이 멈추고 순찰이 NAV_TIMEOUT 으로 끝난다 (8830 12/03 K-12 22:01 충전 칸 · 22:08 실패).
            # 실행이 끝나면 (watch 가 scheduled_runs 를 비움 · 보고가 끝 상태) 다음 틱에 남은 칸으로 켠다.
            run = (peer.state.get('reported_run') or {}).get('status')
            busy = self.running(rid)  # 팀장 12/04 03:14: 실행이 도는 동안 충전 ON 은 실행 뒤로 (8830 K-16 NAV_TIMEOUT)
            if starting or busy or (run is not None and run not in ACTIVE_RUN_DONE):
                until = None
            if until is None and poses and at is not None and not starting and not busy:  # 일정 칸이 없으면 충전 자리에 닿았는지 (mai 11/30)
                state = {**peer.state, 'location': shift.site_location(self.rt, rid, peer.state.get('location'))}
                until = pose_charge(state, poses.get(rid), at, charging_now=on_now or rid in self.charge_held)
            if not starting and (until is None or on_now):
                self.charge_held.discard(rid)  # 도크를 떠났거나 다시 켰다
            frame = C.AgentSimCharge(on=until is not None, until=until).model_dump(mode='json')
            if last is not None and last[0] is peer and last[1] == frame:
                continue
            if self.rt.put(peer, frame):
                self.charge_sent[rid] = (peer, frame)

    def charge_off_now(self, rid):
        """사람 명령 직전: 이 연결에 충전 ON 을 보냈으면 지금 OFF 를 먼저 보낸다 (realtime.manual_charge_off)."""
        peer = self.rt.agents.get(rid)
        last = self.charge_sent.get(rid)
        if peer is None or last is None or last[0] is not peer or last[1].get('on') is not True:
            return
        frame = C.AgentSimCharge(on=False, until=None).model_dump(mode='json')
        self.charge_held.discard(rid)
        if self.rt.put(peer, frame):
            self.charge_sent[rid] = (peer, frame)
        # 칸 행도 지금 끝낸다 (가용성이 다음 틱까지 CHARGING 으로 남지 않게, 6 차 반려 1). 틱 첫머리에서도 다시 끝낸다.
        self.charge_end_wanted.add(rid)  # 끝낼 때까지 남긴다 (틱이 다시 부른다, 10 차 반려 1)
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        at = self.clock()
        task = loop.create_task(self.end_charges({rid}, at))
        self.__dict__.setdefault('charge_end_tasks', set()).add(task)
        task.add_done_callback(self.charge_end_tasks.discard)

    def live_charge_until(self, robot_id):
        """Availability for the configured fleet's existing pose-based charging."""
        if robot_id not in self.paired_simulators:
            return None
        rid = str(robot_id)
        peer, frame = self.charge_sent.get(rid, (None, {}))
        if peer is None or self.rt.agents.get(rid) is not peer or peer.closing or not peer.simulation or not frame.get('on'):
            return None
        until = datetime.fromisoformat(frame['until'])
        return until if self.clock() < until else None

    # -- 시뮬 · 데모 칸: 쥔 사람에게 미리 알림 (팀장 12/03 04:20) --

    def person(self, rid):
        """The person holding or getting this robot's lease (the screen to warn), or None."""
        r = self.rt.arbiter.robots.get(rid)
        if r is None:
            return None
        if r.holder and r.holder.holder_type == 'USER' and r.holder.actor:
            return r.holder.actor
        return r.transfer.actor if r.transfer else None

    def warn(self, soon):
        """Once per slot and screen: lease frame cause scheduled_run_soon to whoever holds a simulation robot whose
        slot starts within WARN_BEFORE. The lease itself stays until the slot time (preempt)."""
        live = set()
        for slot_id, rid in soon:
            peer = self.rt.agents.get(rid)
            actor = self.person(rid)
            if peer is None or not peer.simulation or actor is None:
                continue
            key = (slot_id, actor.connection)
            live.add(key)
            if key not in self.warned:
                body = {**self.rt.arbiter.announce(rid).body, 'cause': 'scheduled_run_soon'}
                self.rt.apply([Effect(actor.connection, rid, body)])
        self.warned = live

    def latch_kind(self, rid, peer):
        """'AUTO' (a lease end · lost link · boot latch the slot clears), 'USER' (a person's STOP: never cleared) or
        None (a fall · fault · unknown cause: never cleared either). Only for a latched simulation robot."""
        if peer.state.get('latch_reason') == 'USER_STOP' or self.rt.arbiter.robot(rid).user_stop:
            return 'USER'
        if peer.simulation and peer.state.get('latch_reason') in AUTO_LATCH and peer.state.get('safety_reason') is None:
            return 'AUTO'
        return None

    # -- start state machine (GRANT -> START -> RESULT) --

    def unready(self, rid, preempt=False):
        """Why the server cannot start a run on this robot now ((state, code)), or None. Also the 임무 넘기기
        receiving-robot gate (handover.py), so a handover target waits for nothing a slot would not.
        preempt (a schedule slot): on a simulation robot a person's lease · request · handover is taken at the slot
        time and an automatic latch is cleared (latch_kind AUTO); a person's STOP is SKIPPED USER_STOP."""
        rt = self.rt
        peer = rt.agents.get(rid)
        if peer is None or peer.closing or rt.clock() - peer.auth_checked > .5:
            return 'MISSED', 'ROBOT_OFFLINE'
        if not peer.simulation and not self.real_enabled:
            return 'SKIPPED', 'REAL_ROBOT_SCHEDULE_DISABLED'
        if rt.owner_uncertain or getattr(rt, 'failed', False):
            return 'MISSED', 'SERVER_BUSY'
        r = rt.arbiter.robot(rid)
        preempt = bool(preempt and peer.simulation)
        if (r.holder and r.holder.holder_type == 'USER') or r.request or r.transfer:
            if not preempt or (r.transfer and r.transfer.actor is None):
                return 'SKIPPED', 'LEASE_HELD'  # a person holds or is getting control: never wait
        reported = peer.state.get('reported_run')
        if ((r.holder and r.holder.holder_type != 'USER') or (reported and reported.get('status') not in TERMINAL)
                or rid in rt.scheduled_runs):
            return 'SKIPPED', 'RUN_ACTIVE'
        fresh = 0 <= rt.clock() - peer.state_received_at <= .5
        if fresh and peer.state.get('latched') is True and preempt:
            kind = self.latch_kind(rid, peer)
            if kind == 'USER':
                return 'SKIPPED', 'USER_STOP'  # a person's STOP stands (SF-02)
            if kind is None:
                return 'SKIPPED', 'STOP_LATCHED'
        elif not fresh or peer.state.get('latched') is not False:
            return 'SKIPPED', 'STOP_LATCHED'  # only a person unlocks (SF-02); never auto-resume
        if peer.state.get('safety_reason') is not None:
            return 'SKIPPED', 'SAFETY_STOP'
        return None

    def begin(self, item, at):
        rt, rid, slot_id = self.rt, item['robot_id'], item['slot_id']
        blocked = self.unready(rid, preempt=item.get('preempt'))
        if blocked is not None:
            return [(slot_id, *blocked)]
        if item.get('sim_only') and not rt.agents[rid].simulation:
            return [(slot_id, 'SKIPPED', 'REAL_ROBOT_SCHEDULE_DISABLED')]
        r = rt.arbiter.robot(rid)
        if item.get('preempt') and (r.holder or r.request or r.transfer):
            rt.apply(rt.arbiter.preempt(rid))  # simulation only (unready): the person's lease ends, then STOP
        else:
            rt.apply(rt.arbiter.begin(rid, None, op=None, cause='scheduled_run'))  # lease null first, then STOP
        rt.scheduled_runs[rid] = {'run_id': str(item['run_id']), 'slot_id': str(slot_id)}
        if item.get('sim_only'):
            rt.scheduled_runs[rid]['sim_only'] = True
        if item.get('preempt') and rt.agents[rid].simulation:
            rt.scheduled_runs[rid]['preempt'] = True  # realtime.blocked_agent_control: its unlock under the RUN lease
        self.pending[slot_id] = dict(item, phase='GRANT', lease=None, ref=r.stop_ref,  # our own STOP's ref
                                     deadline=at + timedelta(seconds=START_TIMEOUT_S))
        return [(slot_id, 'STARTING', None)]

    def handed(self, outcome):
        """임무 넘기기: the start machine is a slot's, but the outcome goes to its own callback, never a slot row."""
        slot_id, state, code = outcome
        done = self.handovers.get(slot_id)
        if done is None:
            return False
        if state != 'STARTING':
            self.handovers.pop(slot_id)
            done(state, code)
        return True

    def _end(self, slot_id, p, state, code):
        self.pending.pop(slot_id, None)
        rt, rid = self.rt, p['robot_id']
        if state != 'STARTED':
            self._release(rid, p.get('lease'))
        return [(slot_id, state, code)]

    def _release(self, rid, lease, run_id=None):
        rt = self.rt
        if run_id is not None and (rt.scheduled_runs.get(rid) or {}).get('run_id') != run_id:
            return  # the RUN lease now belongs to someone else
        holder = rt.arbiter.robot(rid).holder
        transfer = rt.arbiter.robot(rid).transfer
        handed = (rt.__dict__.get('handoffs', {}).get(rid) or (None, None))[1]
        if (holder and holder.holder_type == 'RUN' and holder.lease_id != handed
                and (lease is None or holder.lease_id == lease)) or (
                transfer and transfer.actor is None and lease is None):
            rt.apply(rt.arbiter.revoke(rid, op=None, cause='run_finished'))
        rt.scheduled_runs.pop(rid, None)

    def step(self, slot_id, p, at):
        rt, rid = self.rt, p['robot_id']
        peer = rt.agents.get(rid)
        if peer is None or peer.closing:
            return self._end(slot_id, p, 'FAILED', 'ROBOT_OFFLINE')
        if at >= p['deadline']:
            return self._end(slot_id, p, 'FAILED', 'START_TIMEOUT')
        r = rt.arbiter.robot(rid)
        holder = r.holder
        if r.stop_ref != p['ref']:
            return self._end(slot_id, p, 'SKIPPED', 'STOP_LATCHED')  # a person's STOP since ours: no unlock
        if p['phase'] == 'GRANT':
            if holder and holder.holder_type == 'RUN' and holder.actor is None:
                # Our STOP was a handover (scheduled_run): nothing to unlock, the robot only stands.
                p['lease'], p['phase'] = holder.lease_id, 'START'
                return []
            if holder is not None:
                return self._end(slot_id, p, 'SKIPPED', 'LEASE_HELD')
            if r.transfer is None:
                return self._end(slot_id, p, 'FAILED', 'STOP_CONFIRM_FAILED')
            return []
        if holder is None or holder.lease_id != p['lease']:
            return self._end(slot_id, p, 'FAILED', 'LEASE_LOST')
        if p['phase'] == 'START':
            fresh = 0 <= rt.clock() - peer.state_received_at <= .5
            if fresh and p.get('handover'):
                loc = shift.site_location(rt, rid, peer.state.get('location') or {}) or {}
                if ((str(loc.get('floor_id')), str(loc.get('map_version_id')))
                        != (str(p['floor_id']), str(p['map_version_id']))):
                    return self._end(slot_id, p, 'SKIPPED', 'HANDOVER_TARGET_MAP')
                soc = (peer.state.get('battery') or {}).get('soc')
                floor = shift.CALL_OUT_PCT if p.get('call_out') else C.HANDOVER_MIN_BATTERY  # 충전 중 불려 나감: 60 %
                if soc is None or soc <= floor:
                    return self._end(slot_id, p, 'SKIPPED', 'BATTERY_LOW')
            if fresh and peer.state.get('latched') is True:
                kind = self.latch_kind(rid, peer) if p.get('preempt') else None
                if kind == 'AUTO':
                    # 시뮬 · 데모 칸: 조종권 놓음 · 끊김 잠금은 RUN lease 로 푼다 (팀장 12/03 04:20).
                    if p.get('unlock_at') is None or at - p['unlock_at'] >= UNLOCK_EVERY:
                        p['unlock_at'] = at
                        rt.apply([rt.arbiter.effect('agent', rid, t='unlock', lease_id=p['lease'], stop_gen=r.stop_gen,
                                                    user_id=str(p['user_id']))])  # the run's name (run.start user_id)
                    return []
                # A latch after the grant is a person's STOP (USER_STOP) or a fall · fault · old agent: only a person
                # clears it.
                return self._end(slot_id, p, 'SKIPPED', 'USER_STOP' if kind == 'USER' else 'STOP_LATCHED')
            if fresh and self.settings is not None and battery_blocks_run(peer.state, self.settings):
                if not p.get('handover'):  # 근무조 칸이면 대기조가 맡고 (shift.tick) 이 로봇은 충전 (shift.recharge)
                    self.failed_runs[slot_id] = (str(p['run_id']), 0, 'BATTERY_LOW')
                return self._end(slot_id, p, 'SKIPPED', 'BATTERY_LOW')  # 30 % 아래: 충전 먼저 (mai 11/30)
            if fresh and peer.state.get('latched') is False and peer.state.get('applied') == [0, 0, 0]:
                switching = self.gait_first(slot_id, p, peer)
                if switching is not None:
                    return switching
                body = C.AgentRunStart(request_id=request_id_for(slot_id), user_id=p['user_id'],
                    lease_id=p['lease'], run_id=p['run_id'], screen_id=screen_id_for(slot_id),
                    scenario_id=p['scenario_id'], scenario_version=p['scenario_version'], floor_id=p['floor_id'],
                    map_version_id=p['map_version_id'], assignment_id=p['assignment_id'],
                    start_from=p.get('start_from'),
                    # 근무조 칸 (schedule_slots.duty) 만: 운영자 확인 무응답을 「확인 없음」 으로 넘기라는 서버 값
                    unattended=True if p.get('duty') else None).model_dump(mode='json')
                if rt.blocked_agent_control(peer, body):
                    return self._end(slot_id, p, 'SKIPPED', 'RUN_NOT_ALLOWED')
                rt.put(peer, body)
                p['phase'] = 'RESULT'
            return []
        if p['phase'] == 'GAIT':
            return self.gait_wait(slot_id, p, peer)
        result = peer.state.get('run_result') or {}
        if result.get('request_id') != request_id_for(slot_id):
            return []
        if result.get('status') == 'SUCCEEDED':
            return self._end(slot_id, p, 'STARTED', None)
        return self._end(slot_id, p, 'FAILED', str(result.get('code') or 'REJECTED')[:64])

    # -- 걷기 모드 (팀장 12/02 14:52 「기본 운행 모드는 START」): run.start 앞에 칸의 gait 로 바꾼다 --

    def gait_first(self, slot_id, p, peer):
        """None: go on to run.start. A list: the step's outcome (a switch sent, phase GAIT, or the slot ended).

        칸의 gait (null 이면 start, claim_due) 를 수동 걷기 전환과 같은 AgentGait 로 RUN lease 아래 보낸다.
        로봇이 이미 그 모드면 보내지 않는다. 걷기 상태를 알리지 않는 에이전트 (gait 미지원) 에게도 보내지 않는다."""
        want = p.get('gait')
        current = (peer.state.get('gait') or {}).get('gait')
        if want is None or p.get('gait_done') or not peer.state.get('gait') or current == want:
            return None
        body = C.AgentGait(request_id=gait_request_id_for(slot_id), lease_id=p['lease'], gait=want).model_dump(mode='json')
        if self.rt.blocked_agent_control(peer, body):
            return self._end(slot_id, p, 'SKIPPED', 'GAIT_NOT_ALLOWED')
        if not self.rt.put(peer, body):
            return self._end(slot_id, p, 'FAILED', 'ROBOT_OFFLINE')
        p['phase'] = 'GAIT'
        return []

    def gait_wait(self, slot_id, p, peer):
        result = peer.state.get('gait_result') or {}
        if result.get('request_id') != gait_request_id_for(slot_id) or result.get('status') == 'RUNNING':
            return []
        if result.get('status') == 'SUCCEEDED':
            if (peer.state.get('gait') or {}).get('gait') == p['gait']:
                p['gait_done'], p['phase'] = True, 'START'  # run.start on the next tick, with fresh state
            return []
        # 거절 · 실패: 다른 모드로 임무를 걷지 않는다. 칸 FAILED + 사건 SCHEDULE_RUN_FAILED (까닭 = 에이전트 code).
        return self._end(slot_id, p, 'FAILED', str(result.get('code') or 'GAIT_REJECTED')[:64])

    # -- STARTED: finish when the agent reports the run terminal --

    def watch(self, item, at):
        rt, rid = self.rt, item['robot_id']
        if item['slot_id'] in self.pending:
            return []
        peer = rt.agents.get(rid)
        run = None
        if peer is not None:
            reported = peer.state.get('reported_run')
            if reported and reported.get('run_id') == item['run_id']:
                run = reported
        projected = rt.runs.get(rid)
        if run is None and projected and str(projected.get('run_id')) == item['run_id']:
            run = projected
        if item['lost']:
            return [(item['slot_id'], 'LATE', run['status'])] if run and run.get('status') in TERMINAL else []
        seen = self.reported.setdefault(item['slot_id'], at)
        if run:
            self.reported[item['slot_id']] = at
        elif at >= item['end_at'] + REPORT_GRACE and at - seen >= REPORT_GRACE:
            # No agent report past the slot's end (and for a grace this process watched): not STARTED forever.
            self.reported.pop(item['slot_id'], None)
            self._release(rid, None, item['run_id'])
            return [(item['slot_id'], 'FAILED', 'RUN_REPORT_LOST')]
        if not run or run.get('status') not in TERMINAL:
            self.relink(item, run)
            return []
        rt.__dict__.get('relinked_runs', {}).pop(rid, None)
        state = TERMINAL[run['status']]
        code = None if state == 'DONE' else str(run.get('fail_code') or run['status'])[:64]
        if run['status'] in shift.FAILED_RUNS:  # 대신 맡기 (shift.py): the remaining points go to a standby robot
            self.failed_runs[item['slot_id']] = (item['run_id'], (run.get('progress') or {}).get('done') or 0)
        holder = rt.arbiter.robot(rid).holder
        handed = (rt.__dict__.get('handoffs', {}).get(rid) or (None, None))[1]
        if holder and holder.holder_type == 'RUN' and holder.actor is None and holder.lease_id != handed:
            # A3 (Codex r5 P1): a lease a leaving person handed to another mission is not this slot's to revoke.
            rt.apply(rt.arbiter.revoke(rid, op=None, cause='run_finished'))
        rt.scheduled_runs.pop(rid, None)
        self.reported.pop(item['slot_id'], None)
        return [(item['slot_id'], state, code)]

    def relink(self, item, run):
        """시뮬 · 데모 예약 순찰이 끊겼다 다시 붙음 (12/03 K-14 EXPIRE → 재접속 → PAUSE_TIMEOUT).

        realtime 이 재접속 때 같은 run 의 RUN 조종권을 0 확인 뒤 다시 잡아 두면 (relinked_runs), 이 칸이 그 lease 를 다시
        제 것으로 적고, 자동 잠금 (조종권 놓음 · 끊김) 만 풀고, 멈춘 run 에 resume 을 보낸다. 사람 조종권 · 사람 STOP ·
        넘어짐 · 실기는 하지 않는다. 기한 (RELINK_WINDOW) 이 지나거나 run 이 다시 가면 표시를 지운다."""
        rt, rid = self.rt, item['robot_id']
        marks = rt.__dict__.get('relinked_runs', {})
        mark = marks.get(rid)
        if mark is None or mark[0] != item['run_id']:
            return
        peer = rt.agents.get(rid)
        if peer is None or peer.closing or not peer.simulation or rt.clock() - mark[1] > RELINK_WINDOW.total_seconds():
            marks.pop(rid, None)
            rt.__dict__.get('relink_resumed', set()).discard(str(item['run_id']))  # 원본이 못 이어 감: 대기조가 맡을 수 있다
            return
        if (str(item['run_id']) in rt.__dict__.get('relink_refused', set())
                or (rt.clock() - mark[1] > RESUME_GRACE.total_seconds() and (not run or run.get('status') == 'PAUSED'))):
            # Codex 1203p 3 차 · 팀장 12/04 00:48: 60 초 안에 resume 이 확인되지 않았거나 (아직 PAUSED) 계획된 끊김이면
            # 원본은 이어 가지 않는다. 표시를 지우고 다시 잡지 않게 적어 두면 shift.tick 이 LINK_LOST 인계를 연다.
            marks.pop(rid, None)
            rt.__dict__.get('relink_resumed', set()).discard(str(item['run_id']))
            rt.__dict__.setdefault('relink_refused', set()).add(str(item['run_id']))
            # Codex 1203p 4 차: 대기조가 출발하기 전 (같은 틱의 shift.tick 앞) 원본에 내준 RUN 조종권 · 0 확인 예약을 거둔다.
            # 에이전트에는 lease null 다음 stop 이 가서, 이미 보낸 resume 이 늦게 닿아도 옛 lease_id 라 NOT_CONTROLLER 다.
            # 사람이 쥔 조종권 · 사람의 예약은 건드리지 않는다.
            r = rt.arbiter.robot(rid)
            if ((r.holder is not None and r.holder.holder_type == 'RUN' and r.holder.actor is None)
                    or (r.holder is None and r.transfer is not None and r.transfer.actor is None)):
                rt.apply(rt.arbiter.revoke(rid, op=None, cause='run_paused'))  # 잠그지 않고 0 으로 세움
                # Codex 1203p 5 차: 대기조는 원본이 이 stop_ref 에서 0 출력을 보고한 뒤 출발한다 (shift.source_gate)
                rt.__dict__.setdefault('relink_stopping', {})[rid] = (str(item['run_id']), r.stop_ref, rt.clock())
            if (rt.scheduled_runs.get(rid) or {}).get('run_id') == item['run_id']:
                rt.scheduled_runs.pop(rid, None)
            return
        r = rt.arbiter.robot(rid)
        holder = r.holder
        if holder is None:
            if r.transfer is None:
                marks.pop(rid, None)  # the reserve did not hold (a person's STOP · take): nothing to resume
            return  # still waiting for the zero confirmation
        if holder.holder_type != 'RUN' or holder.actor is not None or not run or item['user_id'] is None:
            marks.pop(rid, None)
            return
        if run.get('status') != 'PAUSED':
            marks.pop(rid, None)  # going again (or already ended): done
            return
        # Codex 1203p 반려 3 · 4: 넘어진 몸 (잠금 없이도) 과 대기조에 넘긴 원본 실행은 자동으로 다시 걷지 않는다
        if ((peer.state.get('robot_info') or {}).get('fallen') is True or peer.state.get('fallen') is True
                or str(item['run_id']) in rt.__dict__.get('handed_over_runs', set())
                or str(item['run_id']) in rt.__dict__.get('fallen_runs', set())):  # 2 차 반려 2: 옛 연결의 넘어짐
            marks.pop(rid, None)
            return
        rt.scheduled_runs[rid] = {'run_id': item['run_id'], 'slot_id': str(item['slot_id']), 'preempt': True}
        at = rt.clock()
        fresh = 0 <= at - peer.state_received_at <= .5
        if not fresh or (len(mark) > 2 and at - mark[2] < UNLOCK_EVERY.total_seconds()):
            return  # one unlock · resume per UNLOCK_EVERY while it stays paused
        if peer.state.get('latched') is True:
            if self.latch_kind(rid, peer) != 'AUTO':
                marks.pop(rid, None)  # a person's STOP · a fall stays: only a person clears it
                return
            rt.apply([rt.arbiter.effect('agent', rid, t='unlock', lease_id=holder.lease_id, stop_gen=r.stop_gen,
                                        user_id=str(item['user_id']))])
        elif peer.state.get('latched') is False and peer.state.get('applied') == [0, 0, 0]:
            body = C.AgentRunControl(request_id=relink_request_id(item['run_id']), user_id=item['user_id'],
                lease_id=holder.lease_id, run_id=item['run_id'], screen_id=screen_id_for(item['slot_id']),
                op='resume').model_dump(mode='json')
            if rt.blocked_agent_control(peer, body):
                return
            rt.put(peer, body)
            # 2 차 반려 1: 원본에 resume 을 보낸 실행은 대기조에 넘기지 않는다 (shift.tick 의 LINK_LOST 인계와 한쪽만)
            rt.__dict__.setdefault('relink_resumed', set()).add(str(item['run_id']))
        else:
            return
        marks[rid] = (mark[0], mark[1], at)


async def watch(app):
    scheduler = app.state.scheduler
    while True:
        await asyncio.sleep(1)
        try:
            await scheduler.tick()
        except Exception:
            log.warning('Schedule runner tick failed; retrying', exc_info=True)
