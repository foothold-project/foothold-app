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
from collections import deque
import logging
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid5

from sqlalchemy import and_, or_, select

from apps.contracts import models as C
from .event_messages import render
from . import shift, sim_events, sim_low_battery
import math
import time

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


FIXED_YIELD_WAIT = timedelta(minutes=10)  # 상시 걷기가 finish 뒤 지점 하나를 마칠 시간. 넘으면 사용자 칸 SKIPPED RUN_ACTIVE


def fixed_finish_request_id(run_id):
    return f'fixed-walk-finish:{run_id}'


def note(db, org_id, row, code, *, user=None, severity='INFO', at=None, **data):
    # at: 일정기 시계 (claim_due · write 가 db.info['at'] 로 줌). 끝 사건의 이 시각이 고정 시뮬 쉼의 기준 (shift.fixed_rows)
    at = at or db.info.get('at')
    db.add(render(db, Event(**({'at': at} if at is not None else {}), org_id=org_id, category='RUN', code=code,
        severity=severity, user_id=user or row.created_by,
        robot_id=row.robot_id, data={'slot_id': str(row.id), 'run_id': str(row.run_id) if row.run_id else None,
                                     'action': data.get('reason'), **data})))


def settle(db, org_id, row, state, code=None):
    row.run_state, row.run_code = state, code
    if state in shift.FIXED_REST:  # 이 세션이 DONE 아닌 끝으로 닫은 칸 (claim_due 가 shift.fixed_ended 로 넘김)
        db.info.setdefault('fixed_ended', []).append((row.id, row.robot_id))
    note(db, org_id, row, {'STARTED': 'SCHEDULE_RUN_STARTED', 'DONE': 'SCHEDULE_RUN_DONE',
                           'FAILED': 'SCHEDULE_RUN_FAILED', 'SKIPPED': 'SCHEDULE_RUN_SKIPPED',
                           'MISSED': 'SCHEDULE_RUN_MISSED'}[state], reason=code)


def site_record(db, org_id, row):
    """조 시뮬의 다른 현장 (떠 있는 월드 층이 아닌) 시나리오 칸이면 True: 시뮬로 보내지 않고 기록만 (팀장 12/06 22:56
    「관제에서는 보이지 않지만 가상의 시나리오에 맞춰」). claim_due 가 시작 시각에 DONE SITE_RECORD 로 끝낸다."""
    robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == row.robot_id))
    if robot is None or robot.simulation is not True or robot.shift_crew is None or row.scenario_id is None:
        return False
    floor = shift.world_floor(db, org_id, robot.id)
    floors = db.scalar(select(ScenarioVersion.floor_ids).where(ScenarioVersion.scenario_id == row.scenario_id,
                                                              ScenarioVersion.number == row.scenario_version))
    return floor is not None and bool(floors) and floor not in floors


def fixed_started(factory, org_id, robot_id):
    """그 로봇의 도는 (STARTED) 상시 걷기 칸 id, 없으면 None (Codex 11 차: 재접속 직후 첫 틱)."""
    with factory() as db:
        return db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.robot_id == UUID(str(robot_id)), ScheduleSlot.run_state == 'STARTED',
            ScheduleSlot.memo == shift.FIXED_MEMO).limit(1))


def slot_state(factory, org_id, slot_id):
    with factory() as db:
        return db.scalar(select(ScheduleSlot.run_state).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id == slot_id))


def claim_due(factory, org_id, at, *, real_enabled=False, hold=False, skipped=None, user_holds=None, not_yet=None,
              ends=None, waiting=()):
    """Claim due CONFIRMED slots exactly once. Returns start requests for slots left STARTING.
    skipped: a list that gets (slot_id, run_id[, why]) of crew patrols skipped because the robot is charging (CHARGING)
    or resting in a MAINTENANCE slot (why RESTING), so shift.tick hands them to a standby robot.
    not_yet: rid -> bool, 시작 직후 아직 붙지 않은 시뮬 (STARTUP_GRACE). 참이면 그 순찰은 잡지 않고 다음 틱에 다시 본다.
    user_holds: rid -> bool, 사람 조종권. 참이면 그 로봇의 충전 칸을 이 트랜잭션 안에서 끝내고 순찰을 건너뛰지 않는다.
    waiting: 상시 걷기가 비켜 주기를 기다리는 사용자 칸 id (Scheduler.yielding) 와 그 뒤 시작 중인 칸 (pending). 살아 있는
    대기라 재시작 잔여로 닫지 않는다 (pending 은 START_TIMEOUT_S 로 스스로 닫힘)
    (Codex 9 차 12/06: +31 초에 MISSED · SCHEDULER_RESTARTED 로 닫힌 칸에 run.start 가 나감)."""
    claimed = []
    with factory() as db, db.begin():
        db.info['at'] = at  # 이 틱에 닫는 칸의 끝 사건 시각 (note)
        # A STARTING slot older than any live start (START_TIMEOUT_S) lost its process: never re-sent.
        for row in db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.run_state == 'STARTING', ScheduleSlot.run_at < at - STALE_STARTING,
                ScheduleSlot.id.not_in(list(waiting) or [UUID(int=0)]))
                .with_for_update(skip_locked=True)):
            # 되살리기 (restore) 는 로봇 행을 잠근다. 일정 PATCH 는 로봇 → 칸 차례라 칸을 쥔 채 로봇을 기다리면 교착한다
            # (12/03 재검토 3 차 2 · 40P01): 로봇 행을 기다리지 않고 잡고, 누가 쥐고 있으면 이 칸은 다음 틱에 다시 본다.
            if db.scalar(select(Robot.id).where(Robot.org_id == org_id, Robot.id == row.robot_id)
                         .with_for_update(key_share=True, skip_locked=True)) is None:
                continue
            settle(db, org_id, row, 'MISSED', 'SCHEDULER_RESTARTED')
            # 시작 중 재시작된 대신 맡기 칸: 잘랐던 배터리 교체 칸을 DB 의 SHIFT_SUBSTITUTED 기록으로 되살린다 (12/03 재검토 5).
            shift.restore_substitute(db, org_id, row.id)
        # 이미 STARTED 인 다른 현장 칸 (조 시뮬을 1 층 월드로 옮기기 전에 시작한 것, duty_factory1f_sims --apply): 그 시뮬은 이제
        # 그 층에 없으니 기록으로 닫는다. 남겨 두면 shift.seat_rows 가 칸 끝까지 순찰 중으로 세어 1 층 순찰 자리를 차지한다 (Codex 3 차 4)
        for row in db.scalars(select(ScheduleSlot).join(Robot, and_(Robot.org_id == ScheduleSlot.org_id,
                Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id,
                ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.run_state == 'STARTED', Robot.simulation.is_(True),
                Robot.shift_crew.is_not(None)).with_for_update(of=ScheduleSlot, skip_locked=True)).all():
            if site_record(db, org_id, row):
                settle(db, org_id, row, 'DONE', 'SITE_RECORD')
        rows = db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.run_state.is_(None), ScheduleSlot.start_at <= at)
            .order_by(ScheduleSlot.start_at, ScheduleSlot.id).with_for_update(skip_locked=True)).all()
        for row in rows:
            row.run_at, row.run_id, row.run_state = at, run_id_for(row.id), 'STARTING'
            if row.end_at <= at:  # 이미 지난 칸은 다른 현장 칸이라도 놓침 (Codex 3 차 2: 기록만 보다 먼저)
                settle(db, org_id, row, 'MISSED', 'WINDOW_PASSED')
                continue
            if site_record(db, org_id, row):
                # 다른 현장 칸: 시뮬 START 없이 시작 시각에 DONE SITE_RECORD 로 남김. 칸 시각 안에 진행 (run_state 없음) 으로 두면
                # 자리 배정기 (shift.seat_rows) 가 그 로봇을 순찰 중으로 세어 1 층 순찰을 열지 않으므로 바로 끝낸다
                settle(db, org_id, row, 'DONE', 'SITE_RECORD')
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
                duty=shift.duty_slot(robot, row), fixed=row.memo == shift.FIXED_MEMO,
                # 무인 표지는 칸의 출처 (서버가 만든 근무조 칸) 로만 정한다. 자리 배정기가 충전 · 쉬기마다 로봇 조를
                # ON_DUTY ↔ STANDBY 로 바꾸므로 시작 순간의 조로 정하면 대기조 몫이 된 근무조 칸 (12/07 14:30 K-04) 이
                # 운영자 확인 120 초 무응답에서 ACTION_FAILED 로 실행 전체가 끝났다. 받는 쪽 검사 (runs · unanswered_matches) 와 같은 값.
                unattended=shift.duty_slot(robot, row, started=True)))
    if ends is not None:  # 놓침 · 건너뜀 · 재시작으로 닫은 칸: 닫은 이 틱 시각 (shift.fixed_ended)
        for sid, rid in db.info.pop('fixed_ended', ()):
            shift.fixed_ended(ends, sid, rid, at)
    return claimed


def upcoming(factory, org_id, at, *, hold=False):
    """[(slot_id, robot_id)] for CONFIRMED simulation slots that start within WARN_BEFORE and are not yet claimed.
    hold: a shift handover hold is on (or starts within WARN_BEFORE), so shift_crew robots are left out (claim_due skips them).
    다른 현장 칸 (site_record) 은 시뮬을 쓰지 않으므로 넣지 않는다 (scheduled_run_soon 없음, Codex 3 차 2)."""
    with factory() as db:
        rows = db.execute(select(ScheduleSlot, Robot.shift_crew)
            .join(Robot, and_(Robot.org_id == ScheduleSlot.org_id, Robot.id == ScheduleSlot.robot_id))
            .where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.run_state.is_(None),
                   ScheduleSlot.start_at > at, ScheduleSlot.start_at <= at + WARN_BEFORE,
                   Robot.simulation.is_(True), Robot.archived_at.is_(None))).all()
        return [(row.id, str(row.robot_id)) for row, crew in rows
                if not (hold and crew is not None) and not (crew is not None and site_record(db, org_id, row))]


def write(factory, org_id, outcomes, at=None):
    """outcomes: [(slot_id, state, code)] for slots this process owns (STARTING/STARTED).
    at: 이 끝을 정한 틱 시각 (끝 사건 Event.at). 없으면 DB 기본 (지금)."""
    with factory() as db, db.begin():
        db.info['at'] = at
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


def slot_robots(factory, org_id, slot_ids):
    with factory() as db:
        return db.execute(select(ScheduleSlot.id, ScheduleSlot.robot_id).where(
            ScheduleSlot.org_id == org_id, ScheduleSlot.id.in_(slot_ids))).all()


def started(factory, org_id, at):
    """STARTED slots, plus RUN_REPORT_LOST slots of the last day whose late report may still arrive."""
    with factory() as db:
        return [dict(slot_id=r.id, robot_id=str(r.robot_id), run_id=str(r.run_id), end_at=r.end_at, user_id=r.confirmed_by,
                     run_at=r.run_at, fixed=r.memo == shift.FIXED_MEMO,
                     lost=r.run_state == 'FAILED') for r in db.scalars(
            select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, (ScheduleSlot.run_state == 'STARTED') | (
                (ScheduleSlot.run_state == 'FAILED') & (ScheduleSlot.run_code == 'RUN_REPORT_LOST')
                & (ScheduleSlot.end_at > at - LATE_WINDOW))))]


def charging(factory, org_id, at, ids=None):
    """{robot_id: slot end or None} for demo simulation robots (S16): the end while a BATTERY_SWAP slot covers `at`.
    ids (a dict) gets robot_id -> (that slot's id, its start) (the one with the latest end), the sim.charge slot.

    Same rule as GET /robots/availability state CHARGING (schedule.py). The agent passes it to the MuJoCo
    child, whose battery then rises at the charger rate (apps/simagent/vitals.mjs CHARGER)."""
    with factory() as db:
        robots = list(db.scalars(select(Robot.id).where(Robot.org_id == org_id, Robot.simulation.is_(True),
            Robot.demo.is_(True), Robot.archived_at.is_(None))))
        # 고정 시뮬 (shift.fixed_walk) 은 그 틱이 연 충전 칸 동안만 (다른 데모 아닌 시뮬은 그대로 충전 없음)
        fixed = list(db.scalars(select(ScheduleSlot.robot_id).join(Robot, Robot.id == ScheduleSlot.robot_id).where(
            ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'BATTERY_SWAP', ScheduleSlot.memo.startswith(shift.FIXED_MEMO),
            ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at, Robot.simulation.is_(True), Robot.shift_crew.is_(None),
            Robot.archived_at.is_(None))))
        robots += [r for r in fixed if r not in robots]
        if not robots:
            return {}
        ends = {}
        for sid, rid, start, end in db.execute(select(ScheduleSlot.id, ScheduleSlot.robot_id, ScheduleSlot.start_at,
                ScheduleSlot.end_at).where(
                ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id.in_(robots), ScheduleSlot.kind == 'BATTERY_SWAP',
                ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at).order_by(ScheduleSlot.end_at)):
            ends[rid] = end  # overlapping swap slots: the latest end
            if ids is not None:
                ids[str(rid)] = (str(sid), start)
        return {str(rid): ends.get(rid) for rid in robots}


def slot_ends(factory, org_id, slot_ids):
    """{slot id: (robot id, start_at, end_at)} of the BATTERY_SWAP rows still in the DB (Scheduler.swaps_ended)."""
    with factory() as db:
        return {str(sid): (str(rid), start, end) for sid, rid, start, end in db.execute(select(
            ScheduleSlot.id, ScheduleSlot.robot_id, ScheduleSlot.start_at, ScheduleSlot.end_at).where(
            ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'BATTERY_SWAP',
            ScheduleSlot.id.in_([UUID(i) for i in slot_ids])))}


def in_maintenance(factory, org_id, at):
    """{robot_id str} whose MAINTENANCE slot covers `at` (정비 중: 도크 · 교체 칸 충전을 끈다)."""
    with factory() as db:
        return {str(rid) for rid in db.scalars(select(ScheduleSlot.robot_id).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.kind == 'MAINTENANCE', ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at))}


SWAP_ON_SLACK = timedelta(seconds=2)     # 교체 칸 첫 on 이 칸 시작보다 늦어도 되는 만큼 (틱 1 초 + 여유)
SWAP_PLANNED_KEEP = timedelta(hours=1)   # 판정 못 한 첫 on 기록을 칸 끝 뒤 이만큼만 둔다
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
    """Dock charging for demo robots and actively registered members of the simulator pairs."""
    with factory() as db:
        return {str(rid): pose for rid, pose in db.execute(select(Robot.id, Robot.charge_pose).where(
            Robot.org_id == org_id, Robot.simulation.is_(True), Robot.archived_at.is_(None),
            or_(Robot.demo.is_(True), and_(Robot.id.in_(paired), Robot.sim_state == 'ACTIVE',
                Robot.sim_generation > 0, Robot.sim_manager_instance_id.is_not(None))))) if pose}


def org_settings(factory, org_id):
    with factory() as db:
        return C.OrgSettings.from_stored(db.scalar(select(Organization.settings).where(Organization.id == org_id)) or {})


class Scheduler:
    def __init__(self, realtime, factory, org_id, *, clock=None, real_enabled=False, low_battery_pairs=()):
        self.rt, self.factory, self.org_id = realtime, factory, org_id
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
        self.shift_log = deque(maxlen=500)  # SHIFT_CHANGED data this process wrote (최근 것만: 며칠 돌아도 늘지 않게)
        self.failed_runs = {}        # slot_id -> (run_id, done) whose run ended FAILED · ABORTED this tick
        self.substitutes = {}        # substitute slot_id -> the source run to send home once it STARTED
        self.substitute_items = {}   # substitute slot_id -> its start item (until STARTED or ended)
        self.substitute_tried = {}   # source slot_id -> last time a substitute was looked for
        self.sent_home = set()       # source slot_id whose low-battery run was sent to the dock without a substitute
        self.recharged = {}          # robot_id -> last time shift.recharge looked (idle crew robot below run_min)
        self.warned = set()  # (slot_id, connection) already told scheduled_run_soon

    async def tick(self):
        at = self.clock()
        self.tick_began = (at, time.monotonic())  # 큐가 받은 때 = at + 지난 시간 (charge, Codex VERIFY-AME2-C9)
        self.settings = await asyncio.to_thread(org_settings, self.factory, self.org_id)  # run_min_battery_pct (mai 11/30)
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
        charging_skips = []
        claimed = await asyncio.to_thread(claim_due, self.factory, self.org_id, at, real_enabled=self.real_enabled,
                                          hold=hold, skipped=charging_skips, user_holds=self.charge_off,
                                          not_yet=self.not_yet_connected(at),
                                          ends=self.__dict__.setdefault('fixed_ends', {}),
                                          waiting=(*self.__dict__.get('yielding', {}), *self.pending))
        for slot_id, run_id, *why in charging_skips:  # 대기조가 이 순찰을 맡는다 (shift.tick)
            self.failed_runs[slot_id] = (run_id, 0, why[0] if why else 'BATTERY_LOW')
        outcomes = []
        yielding = self.__dict__.setdefault('yielding', {})
        for item in claimed:
            if not item.get('fixed') and not (self.rt.scheduled_runs.get(item['robot_id']) or {}).get('fixed'):
                # Codex 11 차: 재접속 직후 첫 틱엔 relink (watch 뒤쪽) 가 고정 표지를 아직 안 되살렸다. DB 의 도는 고정 칸을 본다
                item['fixed_running'] = await asyncio.to_thread(fixed_started, self.factory, self.org_id, item['robot_id'])
            if self.yield_fixed(item, at):
                yielding[item['slot_id']] = dict(item, yield_deadline=at + FIXED_YIELD_WAIT)
                continue
            begun = self.begin(item, at)
            if item.get('duty') and begun and begun[0][1:] == ('SKIPPED', 'RUN_ACTIVE'):
                # 근무조 순찰인데 로봇이 아직 다른 실행 중 (끊김 뒤 멈춘 실행 등): 대기조가 맡는다 (shift.tick)
                self.failed_runs[item['slot_id']] = (str(item['run_id']), 0, 'RUN_ACTIVE')
            outcomes += begun
        for slot_id, item in list(yielding.items()):
            # 비켜 주는 중인 상시 걷기가 끝나면 (watch 가 끝을 받아 scheduled_runs 에서 뺌) 사용자 칸을 시작한다
            fixed_running = item.get('fixed_running')
            if ((self.rt.scheduled_runs.get(item['robot_id']) or {}).get('fixed')
                    or (fixed_running is not None  # 재접속 뒤 relink 전: DB 의 고정 칸이 아직 STARTED 면 계속 기다림
                        and await asyncio.to_thread(slot_state, self.factory, self.org_id, fixed_running) == 'STARTED')):
                self.yield_fixed(item, at)  # relink 가 표지를 되살린 뒤 아직 안 보낸 finish 를 보낸다 (한 번만)
                if at >= item['yield_deadline']:
                    yielding.pop(slot_id)
                    outcomes.append((slot_id, 'SKIPPED', 'RUN_ACTIVE'))
                continue
            yielding.pop(slot_id)
            if await asyncio.to_thread(slot_state, self.factory, self.org_id, slot_id) != 'STARTING':
                continue  # 기다리는 사이 다른 길로 닫힌 칸 (MISSED 등) 은 시작하지 않는다 (Codex 9 차)
            outcomes += self.begin(item, at)
        for slot_id, p in list(self.pending.items()):
            outcomes += self.step(slot_id, p, at)
        outcomes = [o for o in outcomes if not self.handed(o)]
        items = await asyncio.to_thread(started, self.factory, self.org_id, at)
        for item in items:
            outcomes += self.watch(item, at)
        await sim_events.tick(self, at, items)  # 현실 사건 모의 (끄면 아무것도 하지 않는다)
        failed, self.failed_runs = self.failed_runs, {}
        await self.fixed_ended(outcomes, at)  # DB 에 쓰기 (write) 전, shift.tick 의 fixed_walk 보다 먼저
        await self.swaps_ended(at)  # 끝난 교체 칸을 fixed_walk 보다 먼저 기록 (다음 칸을 바로 열지 않게, Codex VERIFY-AME2-C5 막음 1)
        outcomes += await shift.tick(self, at, items, failed)
        await self.fixed_ended(outcomes, at)  # shift.tick 이 더한 끝 (이미 기록된 칸은 그대로)
        if outcomes:
            await asyncio.to_thread(write, self.factory, self.org_id, outcomes, at)
        await shift.settled(self, outcomes)
        slot_ids = {}
        charge_slots = await asyncio.to_thread(charging, self.factory, self.org_id, at, slot_ids)
        docks = await asyncio.to_thread(demo_charge_poses, self.factory, self.org_id, self.paired_simulators)
        for rid in self.paired_simulators:
            if str(rid) in docks:
                charge_slots.setdefault(str(rid), None)
        # 사람 조종권 · 정비 중에는 충전하지 않는다 (12/03 4 차 반려 a · 정비): 충전 중이면 몸이 움직이지 않는다.
        # 사람이 조종권을 쥔 로봇의 지금 충전 칸 (자동 · 예약) 은 지금 끝낸다 (가용성도 CHARGING 이 아니게).
        held = {rid for rid, until in charge_slots.items() if until is not None and self.charge_off(rid)}
        await self.end_charges(held, at)
        fixing = await asyncio.to_thread(in_maintenance, self.factory, self.org_id, at)
        # held: 이번 틱에 끝낸 충전 칸의 로봇도 이 틱에는 켜지 않는다. charge_slots 는 끝내기 전에 읽은 값이라
        # 끝내기가 성공해 charge_end_wanted 에서 빠지면 옛 칸으로 ON 이 한 틱 나갔다 (12/03 11 차 반려 1).
        self.charge(charge_slots, docks, at, blocked=set(fixing) | self.charge_end_wanted | held, slots=slot_ids)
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

    def user_holds(self, rid):
        """사람 (USER) 이 조종권을 쥐었거나 받는 중인가."""
        lease = self.rt.arbiter.robot(rid)
        return bool((lease.holder and lease.holder.holder_type == 'USER') or lease.request or lease.transfer)

    @property
    def swap_done(self):
        """robot id -> (slot id of its last completed battery swap, server time recorded). Memory only: after a
        restart nothing is resent, so an old swap never makes a false 100 % (Codex VERIFY-AME2-C5)."""
        return self.__dict__.setdefault('_swap_done', {})

    @property
    def swap_planned(self):
        """slot id -> (robot id, start, end, server time, unbroken) of the slot's first on (charge) the queue took.
        unbroken turns False for good (swap_broken) when anything but that same on is sent to the robot, or that on is
        sent elsewhere or with another end (Codex VERIFY-AME2-C8). Dropped once judged, or an hour after its end
        (SWAP_PLANNED_KEEP), so it does not grow per slot (Codex VERIFY-AME2-C7)."""
        return self.__dict__.setdefault('_swap_planned', {})

    def swaps_due(self, at):
        """[(robot id, slot id)] whose last frame is an on for a schedule slot whose end (that on's until) is reached.
        A broken record (swap_broken) is never due: it stays until pruned so a later on of that slot does not start
        a new one. Also forgets first-on records an hour past their end (an early off left them, never due)."""
        for slot, (_, _, end, *_) in list(self.swap_planned.items()):
            if end < at - SWAP_PLANNED_KEEP:
                self.swap_planned.pop(slot, None)
        return [(rid, last['slot']) for rid, (_, last) in self.charge_sent.items()
                if last.get('on') is True and self.swap_planned.get(last.get('slot'), (False,))[-1] is True
                and at >= datetime.fromisoformat(last['until'])]

    def swaps_record(self, due, rows, at):
        """The swap verdict is made here only (Codex VERIFY-AME2-C4 · C5 · C6 · C7), once per slot id: a completed
        swap is a slot whose DB row (rows: slot id -> (robot id, start, end)) still has the robot, start and end its
        first on saw (not moved, postponed, ended early, shortened or lengthened, not deleted), is at least a full
        swap long (shift.FIXED_SWAP, also against a slot cut before its first on), and was charged from its first on
        for all of it (less one tick, SWAP_ON_SLACK) without a break (swap_broken). Anything else is not a swap: the battery stays. An off sent
        before the end (a person takes control, blocked, an early stop) replaced the on in charge_sent, so it is never
        due."""
        for rid, slot in due:
            planned = self.swap_planned.pop(slot, None)
            if planned is None:
                continue
            robot, start, end, on_at, unbroken = planned
            if (unbroken and rows.get(slot) == (robot, start, end) and robot == rid and end - start >= shift.FIXED_SWAP
                    and end - on_at >= end - start - SWAP_ON_SLACK):
                self.swap_done[rid] = (slot, at)

    def swap_broken(self, rid, frame):
        """A sim.charge frame the queue took for robot rid. The swap of a slot is broken for good when its robot got an
        off, a dock on or another slot's on, or the slot's on went to another robot or with another end (a shortened end
        restored later, an off for maintenance then on again, A to B to A): the child did not charge it as one whole
        swap, so it never completes (Codex VERIFY-AME2-C8 · 293.87 s early 100 %)."""
        for slot, (robot, start, end, on_at, unbroken) in list(self.swap_planned.items()):
            if not unbroken:
                continue
            same = frame.get('slot') == str(slot)
            if (robot == rid and not same) or (same and (robot != rid or not frame.get('until')
                                                                   or datetime.fromisoformat(frame['until']) != end)):
                self.swap_planned[slot] = (robot, start, end, on_at, False)

    async def swaps_ended(self, at):
        due = self.swaps_due(at)
        if due:
            ends = await asyncio.to_thread(slot_ends, self.factory, self.org_id, {slot for _, slot in due})
            self.swaps_record(due, ends, at)

    def charge(self, states, poses=None, at=None, blocked=(), slots=None):
        """sim.charge to each connected demo simulation agent: once per connection and on every change (on/off,
        a new slot end or a new completed swap). on carries the slot end, so a missed off frame (link down past the
        end) never extends it.

        An on for a schedule slot carries its id (slots: robot id -> slot id, charging(ids=)); the end that slot's
        first on carried is its planned end (swap_planned).
        Every frame carries swapped, the robot's last completed swap (swaps_ended) as a state: a lost frame or a
        connection closed after the queue took it is made good by the frame resent on the next connection, and an
        on for the next slot carries it too (Codex VERIFY-AME2-C5). A robot whose last frame was on, or that has a
        completed swap, stays in this loop after its slot drops out of `states` (a fixed sim leaves charging() when
        its slot ends)."""
        ended = {rid: None for rid, (_, last) in self.charge_sent.items() if last.get('on') is True}
        for rid, until in {**{rid: None for rid in self.swap_done}, **ended, **states}.items():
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
            if starting or (run is not None and run not in ACTIVE_RUN_DONE):
                until = None
            if until is None and poses and at is not None and not starting:  # 일정 칸이 없으면 충전 자리에 닿았는지 (mai 11/30)
                state = {**peer.state, 'location': shift.site_location(self.rt, rid, peer.state.get('location'))}
                until = pose_charge(state, poses.get(rid), at, charging_now=on_now or rid in self.charge_held)
            if not starting and (until is None or on_now):
                self.charge_held.discard(rid)  # 도크를 떠났거나 다시 켰다
            slot, start = (slots or {}).get(rid) if until is not None and until == states.get(rid) else None, None
            if slot is not None:
                slot, start = slot
            frame = C.AgentSimCharge(on=until is not None, until=until, slot=slot,
                                     swapped=self.swap_done.get(rid, (None,))[0]).model_dump(mode='json')
            if last is not None and last[0] is peer and last[1] == frame:
                continue
            if self.rt.put(peer, frame):
                self.charge_sent[rid] = (peer, frame)
                self.swap_broken(rid, frame)
                if slot is not None:  # 큐가 받은 첫 on 부터 잰다 (거절된 on 은 자식에 닿지 않았다, Codex VERIFY-AME2-C8)
                    self.swap_planned.setdefault(slot, (rid, start, until, self.accepted_at(at), True))

    def accepted_at(self, at):
        """The time the queue took a frame put now: the tick's time plus the wall time since the tick began, not the
        tick's time alone. A slow DB read before charge() (3.1 s) made a first on taken at +3.7 s look like +0.5 s, so
        a late swap passed the dwell check (SWAP_ON_SLACK) as complete (Codex VERIFY-AME2-C9 · 99.9995 %)."""
        if at is None:
            return self.clock()
        began = self.__dict__.get('tick_began')
        if began is None or began[0] != at:
            return at
        return at + timedelta(seconds=max(0.0, time.monotonic() - began[1]))

    def charge_off_now(self, rid):
        """사람 명령 직전: 이 연결에 충전 ON 을 보냈으면 지금 OFF 를 먼저 보낸다 (realtime.manual_charge_off)."""
        peer = self.rt.agents.get(rid)
        last = self.charge_sent.get(rid)
        if peer is None or last is None or last[0] is not peer or last[1].get('on') is not True:
            return
        frame = C.AgentSimCharge(on=False, until=None, swapped=self.swap_done.get(rid, (None,))[0]).model_dump(mode='json')
        self.charge_held.discard(rid)
        if self.rt.put(peer, frame):
            self.charge_sent[rid] = (peer, frame)
            self.swap_broken(rid, frame)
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

    async def fixed_ended(self, outcomes, at):
        """이 틱에 정한 DONE 아닌 끝을 shift.fixed_ended 에 그 틱 시각으로 남긴다 (Codex 3 차 12/06: 끝 보고가 DB 의
        종료 기록보다 먼저 와도, 예정 끝이 80 분 넘게 지났어도 고정 시뮬은 이 시각 + 5 분 전에 새 칸을 열지 않음)."""
        ends = self.__dict__.setdefault('fixed_ends', {})
        want = [sid for sid, state, _ in outcomes if state in shift.FIXED_REST and sid not in ends]
        if want:
            for sid, rid in await asyncio.to_thread(slot_robots, self.factory, self.org_id, want):
                shift.fixed_ended(ends, sid, rid, at)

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

    def yield_fixed(self, item, at):
        """사용자 칸이 왔는데 그 로봇이 고정 시뮬 상시 걷기 중이면 (12/06 19:00 조정 · 12/03 「예약 칸 건너뛰지 않음」)
        상시 걷기에 run.control finish 를 보내고 True: 에이전트가 지금 지점의 도착 · 기록 뒤 COMPLETED 로 닫는다.
        STOP · 잠금 · StopMove 없는 보통 끝. 끝 보고가 오면 다음 틱에 사용자 칸을 시작한다 (FIXED_YIELD_WAIT 넘으면 RUN_ACTIVE)."""
        rt, rid = self.rt, item['robot_id']
        running = rt.scheduled_runs.get(rid) or {}
        if item.get('fixed'):
            return False
        if not running.get('fixed'):
            # 재접속 뒤 relink 가 아직 표지를 되살리기 전: 그 로봇에 도는 (STARTED) 상시 걷기 칸이 있으면 기다린다.
            # relink 가 같은 실행을 이어 받으면 (fixed 표지 되살림) 다음 틱에 finish 를 보낸다. 멈춤 중 finish 는 바로 COMPLETED.
            return item.get('fixed_running') is not None
        peer = rt.agents.get(rid)
        holder = rt.arbiter.robot(rid).holder
        if (peer is None or peer.closing or not peer.simulation or holder is None or holder.holder_type != 'RUN'
                or holder.actor is not None):
            return False
        if not running.get('finish_sent'):
            body = C.AgentRunControl(request_id=fixed_finish_request_id(running['run_id']), user_id=running['user_id'],
                lease_id=holder.lease_id, run_id=running['run_id'], screen_id=screen_id_for(running['slot_id']),
                op='finish').model_dump(mode='json')
            if rt.blocked_agent_control(peer, body) or not rt.put(peer, body):
                return False
            running['finish_sent'] = True
            log.info('fixed walk %s yields to user slot %s (finish sent)', running['run_id'], item['slot_id'])
        return True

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
        if item.get('fixed') and item.get('user_id') is not None:  # 고정 시뮬 상시 걷기: 사용자 칸이 오면 finish 로 비켜 준다
            rt.scheduled_runs[rid].update(fixed=True, user_id=str(item['user_id']))  # (yield_fixed)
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
                    unattended=True if p.get('unattended') else None).model_dump(mode='json')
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
        if projected and str(projected.get('run_id')) == item['run_id'] and (
                run is None or (projected.get('status') in TERMINAL and run.get('status') not in TERMINAL)):
            # 이미 접수 · 저장된 끝 보고가 같은 실행의 마지막 상태 프레임 (MOVING) 보다 앞선다 (Codex 7 차 12/06: +58 초
            # MOVING 프레임 뒤 +59 초 run.update COMPLETED 가 rt.runs 에 있어도 칸이 STARTED 로 영영 남음).
            run = projected
        if item['lost']:
            return [(item['slot_id'], 'LATE', run['status'])] if run and run.get('status') in TERMINAL else []
        seen = self.reported.setdefault(item['slot_id'], at)
        if run is not None and run is not projected:
            # 에이전트가 방금 보낸 보고만 마지막 보고 시각을 갱신한다. 재시작 뒤 DB 에서 읽어 채운 실행 (rt.runs, realtime
            # hello 의 snapshot) 은 새 보고가 아니다: 그것으로 갱신하면 무보고 STARTED 가 RUN_REPORT_LOST 로 닫히지
            # 않는다 (Codex 5 차 12/06: 모의 48 시간 STARTED).
            self.reported[item['slot_id']] = at
        elif (not (run and run.get('status') in TERMINAL)  # 접수 · 저장된 끝 보고 (rt.runs) 는 마감보다 먼저 (Codex 6 차)
              and at >= item['end_at'] + REPORT_GRACE and at - seen >= REPORT_GRACE):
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
            self.failed_runs[item['slot_id']] = (item['run_id'], (run.get('progress') or {}).get('done') or 0,
                                                 *(('AGENT_RESTARTED',) if run.get('fail_code') == 'AGENT_RESTARTED' else ()))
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
        fixed = (str(rid) in rt.__dict__.get('fixed_sim_ids', set())   # 대신 맡기 없는 고정 시뮬 (SIM-REAL-1556)
                 # Codex VERIFY-SIMREAL: 받을 로봇이 없어 다시 건 실행도 60 초 뒤 다시 거두지 않는다 (run_paused STOP · RUN 조종권 한 번)
                 or str(item['run_id']) in rt.__dict__.get('relink_rearmed', set()))
        if (str(item['run_id']) in rt.__dict__.get('relink_refused', set())
                or (not fixed and rt.clock() - mark[1] > RESUME_GRACE.total_seconds() and (not run or run.get('status') == 'PAUSED'))):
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
        if item.get('fixed'):
            # Codex 10 차 12/06: 다시 붙어 이어 가는 고정 시뮬 상시 걷기도 사용자 칸에 비켜 준다 (yield_fixed 가 이 표지를 본다).
            # 예전에는 이 줄이 표지를 지워 사용자 칸이 finish 없이 SKIPPED RUN_ACTIVE 가 됐다.
            rt.scheduled_runs[rid].update(fixed=True, user_id=str(item['user_id']))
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


def rearm_relink(rt, rid, run_id):
    """대신 맡을 로봇이 없는 LINK_LOST 실행을 다시 붙은 원래 로봇이 이어 가게 다시 건다 (SIM-REAL-1556).

    relink 가 60 초 안에 못 이어 가 relink_refused 로 적은 실행은 대기조만 기다리다 10 분 뒤 PAUSE_TIMEOUT 으로 끝났다
    (8830 12/06: 받을 로봇 없음 14 번 · PAUSE_TIMEOUT 20 칸). 받을 로봇이 없을 때만 부른다 (shift.tick): 대기조가 출발하지
    않았으니 한 임무에 몸은 하나다. 연결된 시뮬이고, 넘어짐 · 대기조에 넘긴 실행이 아니고, 조종권이 비었거나 RUN 일 때만
    거절 표시 · STOP 재전송 표를 지우고 재접속 때와 같은 0 확인 예약 (Transfer hold) · relinked_runs 표시를 다시 만든다.
    이어 가기 (자동 잠금 풀기 · resume) 는 relink 그대로라 사람 STOP 잠금 (latch_kind 가 AUTO 아님) 은 풀지 않는다."""
    raw, run_id = run_id, str(run_id)
    peer = rt.agents.get(rid)
    if (peer is None or peer.closing or not peer.simulation
            or any(run_id in rt.__dict__.get(name, set()) for name in ('fallen_runs', 'handed_over_runs', 'relink_rearmed'))):
        return False
    r = rt.arbiter.robot(rid)
    run_holder = r.holder is not None and r.holder.holder_type == 'RUN' and r.holder.actor is None
    if not (run_holder or (r.holder is None and r.transfer is None)):
        return False   # 사람이 쥐었거나 넘김 중
    rt.__dict__.setdefault('relink_refused', set()).discard(run_id)
    rt.__dict__.get('relink_resumed', set()).discard(run_id)
    if (rt.__dict__.get('relink_stopping', {}).get(rid) or (None,))[0] == run_id:
        rt.relink_stopping.pop(rid, None)
    rt.__dict__.get('source_gates', {}).pop(run_id, None)
    if r.holder is None:
        from .leases import Transfer
        r.transfer = Transfer(None, rt.clock() + 2, r.stop_ref, hold=True)
    rt.__dict__.setdefault('relinked_runs', {})[rid] = (raw, rt.clock())   # relink 은 item run_id 와 그대로 견줌
    rt.__dict__.setdefault('relink_rearmed', set()).add(run_id)   # 한 실행에 한 번 (Codex VERIFY-SIMREAL 2)
    return True


async def watch(app):
    scheduler = app.state.scheduler
    while True:
        await asyncio.sleep(1)
        try:
            await scheduler.tick()
        except Exception:
            log.warning('Schedule runner tick failed; retrying', exc_info=True)
