"""현실 사건 모의 · 사고 약 10 % · 변수 2~3 % (팀장 12/02 14:52 · 04:20, 12/03 19:26 재확인, 12/04 03:56 item 7).

사고 (경고 · 주의, FH_SIM_EVENT_RATE): 배터리 방전 · 과열 · 길 막힘 · 통신 끊김.
변수 (예상 밖, FH_SIM_VARIABLE_RATE): 넘어짐 · 임무 실패 · 로봇 고장. 변수 뒤에는 예비 (조 없는 데모 시뮬) 가 먼저 받는다 (shift.py).

정본 SCENARIO-MISSIONS-1202 의 순찰 · 충전 · 교대 하루 틀 안에 배터리 방전 · 과열 · 통신 끊김 · 넘어짐을 섞는다.

고르기 (pick)
- 운영일 = 현장 벽시계로 주간 교대 시각 (shift_change_times[0], 정본 07:00) 부터 다음 날 같은 시각까지. 교대가 없으면 자정.
- 그날의 임무 = 시뮬 로봇의 확정 칸 (CONFIRMED, 예행 이력 아님, 대신 맡기 칸 아님). 실기 (simulation false · Go2 X) 칸은
  세지도 고르지도 않는다.
- 칸마다 sha256(씨앗:운영일:칸 id) 로 줄 세워 앞에서 round(임무 수 × 사고 비율) 개는 사고, 그다음 round(임무 수 × 변수
  비율) 개는 변수. 같은 씨앗 · 같은 일정이면 같은 칸 ·
  같은 종류 · 같은 시점 (재현). 종류는 같은 해시의 다른 바이트로 무게를 둔다 (KINDS). 시점은 실행 시작부터 칸 끝까지의
  20~70 % 지점.

보내기 (tick)
- 고른 칸의 실행이 STARTED 이고 그 시점을 지났고, 연결된 에이전트가 simulation 이며 이 실행을 걷는 중일 때 sim.event 를 한 번
  보내고 SIM_EVENT_INJECTED 를 남긴다. 칸마다 한 번: 서버를 다시 켜도 DB 사건이 있으면 다시 보내지 않는다.
- 시작하지 못한 칸 (교대 · 혼잡 보류, 충전 중 건너뜀, 놓침) 과 시점 전에 끝난 실행의 사건은 일어나지 않는다.

뒤처리는 근무조 규칙 (shift.py) 이 맡는다
- 방전 → 배터리 낮음 → 대신 맡기 · 원래 로봇은 충전 자리로 · 충전 칸.
- 과열 → 대신 맡기 · 원래 로봇은 충전 자리로 · 쉬는 칸 (shift.REST, 정비 칸이라 그동안 순찰은 다른 로봇이 맡는다).
- 끊김 → 에이전트가 seconds 동안 서버 연결을 끊는다. 시뮬 에이전트는 연결을 잃으면 실행을 PAUSED LINK_LOST 로 세우고 (10 분 뒤
  PAUSE_TIMEOUT 취소), 다시 붙으면 서버는 RUN 조종권을 거둔다. 다시 붙은 뒤 남은 지점은 대기조가 이어 가고 (shift 까닭 LINK_LOST),
  SIM_EVENT_LINK_RESTORED 가 끊긴 초 동안의 상태 · 영상을 미확보로 남긴다.
- 넘어짐 → 넘어짐 감지 (ROBOT_FALL_OBSERVED · 기록 클립 · 알림, realtime.watch_fall) → 대신 맡기 (넘어진 몸에 복귀는
  보내지 않는다) · 쉬는 칸 (회수).
- 길 막힘 → 몸이 seconds (30~90) 동안 제자리에 선다 (sim.event PATH_BLOCKED, 걷기 명령 0). 자리는 그대로, 늦어진 만큼 칸 안에서.
- 임무 실패 · 고장 → 몸에는 보내지 않고 서버가 그 실행을 실패로 닫는다 (FAILED · SIM_MISSION_FAILED / ROBOT_BREAKDOWN, 넘어짐과
  같은 길: RUN 조종권을 거두면 에이전트가 세운다). 남은 지점은 예비가 먼저 받고, 고장은 쉬는 칸 (shift.REST, 수리 4 시간 가정).

켜기: 환경 변수 FH_SIM_EVENT_RATE (사고 0~0.5, 기본 0 = 끔), FH_SIM_VARIABLE_RATE (변수 0~0.1, 기본 0), FH_SIM_EVENT_SEED
(기본 '1203'). 운영 반영은 mai 몫.
"""
import asyncio
import hashlib
import os
from datetime import datetime, timedelta
from uuid import UUID, uuid5

from sqlalchemy import select

from apps.contracts import models as C
from .event_messages import render
from .models import Event, Robot, ScheduleSlot
from .shift import SITE_TZ, substitute_slot_id

NAMESPACE = UUID('0f6b1c52-7d3e-4a2b-9c84-3e5a1d7f9b20')
KINDS = (('BATTERY_DRAIN', 30), ('OVERHEAT', 25), ('PATH_BLOCKED', 25), ('LINK_DROP', 20))  # 사고, 무게 합 100
VARIABLES = (('FALL', 40), ('MISSION_FAIL', 30), ('BREAKDOWN', 30))                     # 변수, 무게 합 100
SERVER_ONLY = {'MISSION_FAIL': 'MISSION_FAILED', 'BREAKDOWN': 'BREAKDOWN'}  # 몸에 보내지 않고 서버가 실행을 닫는다 (shift.tick 까닭)
LABEL = {'BATTERY_DRAIN': '배터리 급방전', 'OVERHEAT': '관절 과열', 'LINK_DROP': '통신 끊김', 'FALL': '넘어짐',
         'PATH_BLOCKED': '길 막힘', 'MISSION_FAIL': '임무 실패', 'BREAKDOWN': '로봇 고장'}
CLASS = {**{k: 'INCIDENT' for k, _ in KINDS}, **{k: 'VARIABLE' for k, _ in VARIABLES}}
WALKING = {'MOVING', 'RUNNING'}
LINK_WAIT = timedelta(minutes=10)  # 끊긴 뒤 이만큼 다시 붙지 않으면 기다리지 않는다
REFRESH = timedelta(seconds=60)    # 그날 고른 칸을 다시 읽는 간격 (사람이 칸을 더하거나 지움)


def _rate(env, name, high):
    try:
        rate = float(env.get(name) or 0)
    except ValueError:
        return 0.0
    return rate if 0 <= rate <= high else 0.0


def config(env=None):
    """(사고 비율, 씨앗) 또는 변수 비율이 있으면 (사고 비율, 씨앗, 변수 비율). 숫자가 아니거나 범위 (사고 0~0.5 · 변수 0~0.1)
    밖이면 0 (끔)."""
    env = os.environ if env is None else env
    rate, seed = _rate(env, 'FH_SIM_EVENT_RATE', 0.5), str(env.get('FH_SIM_EVENT_SEED') or '1203')
    variable = _rate(env, 'FH_SIM_VARIABLE_RATE', 0.1)
    return (rate, seed, variable) if variable else (rate, seed)


def op_day(at, times, tz=SITE_TZ):
    """운영일의 시작 (현장 시각): 주간 교대 시각, 교대가 없으면 자정."""
    local = at.astimezone(tz)
    hh, mm = (int(times[0][:2]), int(times[0][3:])) if times else (0, 0)
    start = datetime(local.year, local.month, local.day, hh, mm, tzinfo=tz)
    if local < start:
        before = local - timedelta(days=1)
        start = datetime(before.year, before.month, before.day, hh, mm, tzinfo=tz)
    return start


def digest(seed, day, slot_id):
    return hashlib.sha256(f'{seed}:{day.isoformat()}:{slot_id}'.encode()).digest()


def plan(h, table=KINDS):
    """해시 하나 → {kind, frac, n}: 종류 (무게), 실행 시작부터 칸 끝까지의 시점 (0.2~0.7), 값 퍼짐 바이트."""
    roll, acc = int.from_bytes(h[4:6], 'big') % 100, 0
    for kind, weight in table:
        acc += weight
        if roll < acc:
            break
    return dict(kind=kind, frac=round(0.2 + 0.5 * int.from_bytes(h[6:8], 'big') / 65535, 4), n=h[8])


def pick(seed, day, slot_ids, rate, variable=0.0):
    """{slot_id: plan} 그날 임무 중 round(n × rate) 개는 사고 (KINDS), 그다음 round(n × variable) 개는 변수 (VARIABLES)."""
    ranked = sorted(slot_ids, key=lambda s: digest(seed, day, s))
    k, v = int(len(ranked) * rate + 0.5), int(len(ranked) * variable + 0.5)
    out = {s: plan(digest(seed, day, s)) for s in ranked[:k]}
    out.update({s: plan(digest(seed, day, s), VARIABLES) for s in ranked[k:k + v]})
    return out


def params(kind, n, settings):
    """sim.event 의 값: 방전은 배터리 낮음 문턱 2~6 %p 아래, 과열은 경고 온도 1~5 °C 위, 끊김은 8~25 초 (짧은 끊김),
    길 막힘은 30~90 초 (사람 · 장비가 지나가는 대기, SCENARIO-MISSIONS-1202 혼잡 사건 표의 45~60 초 대기 둘레)."""
    if kind == 'BATTERY_DRAIN':
        return dict(soc_pct=float(max(5, settings.battery_low_pct - 2 - n % 5)), temp_c=None, seconds=None)
    if kind == 'OVERHEAT':
        return dict(soc_pct=None, temp_c=float(min(150, settings.joint_temp_warning_c + 1 + n % 5)), seconds=None)
    if kind == 'LINK_DROP':
        return dict(soc_pct=None, temp_c=None, seconds=float(8 + n % 18))
    if kind == 'PATH_BLOCKED':
        return dict(soc_pct=None, temp_c=None, seconds=float(30 + n % 61))
    return dict(soc_pct=None, temp_c=None, seconds=None)


def day_slots(factory, org_id, start, end):
    """[slot_id] 그날의 시뮬 임무 칸 (대신 맡기 칸 빼고)."""
    with factory() as db:
        ids = set(db.scalars(select(ScheduleSlot.id).join(Robot, (Robot.org_id == ScheduleSlot.org_id)
            & (Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'CONFIRMED',
            ScheduleSlot.sim_history.is_(False), Robot.simulation.is_(True),
            ScheduleSlot.start_at >= start, ScheduleSlot.start_at < end)))
    subs = {substitute_slot_id(i) for i in ids}
    return sorted((i for i in ids if i not in subs), key=str)


def chosen(factory, org_id, at, times, rate, seed, variable=0.0):
    start = op_day(at, times)
    return start, pick(seed, start.date(), day_slots(factory, org_id, start, start + timedelta(days=1)), rate, variable)


def already(factory, org_id, slot_id):
    with factory() as db:
        return db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SIM_EVENT_INJECTED',
                                                Event.data['slot_id'].astext == str(slot_id)).limit(1)) is not None


def record(factory, org_id, slot_id, at, code, **data):
    """SIM_EVENT_* 사건 하나 (칸의 로봇 · 확정한 사람). 칸이 실기 로봇이면 남기지 않고 False."""
    with factory() as db, db.begin():
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.id == slot_id))
        robot = row and db.get(Robot, row.robot_id)
        if row is None or robot is None or robot.simulation is not True:
            return False
        db.add(render(db, Event(org_id=org_id, category='RUN', code=code, severity='WARN', robot_id=row.robot_id,
                                user_id=row.confirmed_by or row.created_by, at=at,
                                data=dict(slot_id=str(slot_id), run_id=str(row.run_id) if row.run_id else None, **data))))
        return True


async def tick(sched, at, items):
    """Scheduler tick part (after started()): fire due planned events, note links that came back."""
    rate, seed, *more = sched.__dict__.setdefault('sim_event_config', config())
    variable = more[0] if more else 0.0
    if rate <= 0 and variable <= 0:
        return
    rt = sched.rt
    fired = sched.__dict__.setdefault('sim_event_fired', set())
    links = sched.__dict__.setdefault('sim_event_links', {})
    for rid, (old, since, slot_id, seconds) in list(links.items()):
        peer = rt.agents.get(rid)
        if peer is not None and peer is not old and not peer.closing and peer.state_received_at != float('-inf'):
            links.pop(rid)
            run = peer.state.get('reported_run') or {}
            await asyncio.to_thread(record, sched.factory, sched.org_id, slot_id, at, 'SIM_EVENT_LINK_RESTORED',
                                    window_s=round(max(0.0, (at - since).total_seconds())), planned_s=seconds,
                                    run_status=run.get('status'), unsecured='STATE_AND_VIDEO', reason='LINK_DROP',
                                    action=LABEL['LINK_DROP'])
        elif at - since > LINK_WAIT:
            links.pop(rid)
    live = [i for i in items if not i['lost'] and i['slot_id'] not in fired]
    if not live:
        return
    cache = sched.__dict__.get('sim_event_plan')
    if cache is None or at - cache[0] >= REFRESH or op_day(at, sched.settings.shift_change_times) != cache[1]:
        day, picked = await asyncio.to_thread(chosen, sched.factory, sched.org_id, at,
                                              sched.settings.shift_change_times, rate, seed, variable)
        cache = sched.sim_event_plan = (at, day, picked)
    picked = cache[2]
    for item in live:
        p = picked.get(item['slot_id'])
        if p is None or item.get('run_at') is None:
            continue
        begun = item['run_at']
        if at < begun + (item['end_at'] - begun) * p['frac']:
            continue
        rid = item['robot_id']
        peer = rt.agents.get(rid)
        run = (peer.state.get('reported_run') if peer is not None else None) or {}
        if (peer is None or peer.closing or peer.simulation is not True or str(run.get('run_id')) != item['run_id']
                or run.get('status') not in WALKING):
            continue  # 다음 틱에 다시 (끝난 실행이면 그 칸의 사건은 없다)
        if await asyncio.to_thread(already, sched.factory, sched.org_id, item['slot_id']):
            fired.add(item['slot_id'])
            continue
        values = params(p['kind'], p['n'], sched.settings)
        event_id = uuid5(NAMESPACE, f'{seed}:{item["slot_id"]}')
        fired.add(item['slot_id'])
        if p['kind'] in SERVER_ONLY:
            # 임무 실패 · 고장: 몸에는 보내지 않는다. shift.tick 이 이 실행을 실패로 닫고 예비에게 남은 지점을 넘긴다.
            frame = dict(event_id=str(event_id))
            rt.__dict__.setdefault('sim_failed_runs', {})[str(item['run_id'])] = SERVER_ONLY[p['kind']]
        else:
            frame = C.AgentSimEvent(event_id=event_id, kind=p['kind'], **values).model_dump(mode='json')
            if not rt.put(peer, frame):
                continue
        soc = (peer.state.get('battery') or {}).get('soc')
        await asyncio.to_thread(record, sched.factory, sched.org_id, item['slot_id'], at, 'SIM_EVENT_INJECTED',
                                kind=p['kind'], action=LABEL[p['kind']], reason=p['kind'], seed=seed, rate=rate,
                                cls=CLASS[p['kind']], variable_rate=variable,
                                op_day=cache[1].date().isoformat(), frac=p['frac'], soc_before=soc,
                                done=(run.get('progress') or {}).get('done'), event_id=frame['event_id'],
                                **{k: v for k, v in values.items() if v is not None})
        if p['kind'] == 'LINK_DROP':
            links[rid] = (peer, at, item['slot_id'], values['seconds'])
            # 계획된 끊김은 인계를 보이려는 사건 (Codex 1203p 3 차): 원본은 이어 가지 않고 대기조가 넘겨받는다
            rt.__dict__.setdefault('relink_refused', set()).add(str(item['run_id']))
