"""현실 사건 모의 · 하루 임무의 약 10 % (팀장 12/02 14:52 · 04:20, 12/03 19:26 재확인).

정본 SCENARIO-MISSIONS-1202 의 순찰 · 충전 · 교대 하루 틀 안에 배터리 방전 · 과열 · 통신 끊김 · 넘어짐을 섞는다.

고르기 (pick)
- 운영일 = 현장 벽시계로 주간 교대 시각 (shift_change_times[0], 정본 07:00) 부터 다음 날 같은 시각까지. 교대가 없으면 자정.
- 그날의 임무 = 근무조 (shift_crew) 시뮬 로봇의 확정 칸 (CONFIRMED, 고정 시뮬 아님, 예행 이력 아님, 대신 맡기 칸 아님). 실기 (simulation false · Go2 X) 칸은
  세지도 고르지도 않는다.
- 칸마다 sha256(씨앗:운영일:칸 id) 의 앞 4 바이트를 0~1 로 보아 비율보다 작으면 고른다 (칸마다 따로 정해지는 약 10 %).
  같은 씨앗 · 같은 칸이면 같은 결정 · 같은 종류 · 같은 시점 (재현). 종류는 같은 해시의 다른 바이트로 무게를 둔다 (KINDS).
  12/05 Codex final4 막음 2: 이전에는 그날 칸을 줄 세워 앞에서 round(칸 수 × 비율) 개를 골랐다. 근무 자리 배정기
  (shift.seat_keeper) 는 순찰 칸을 하루 동안 그때그때 열어 칸 수가 늘 때마다 고른 칸이 바뀌고, 고른 칸이 이미 끝난 칸이
  되어 사건 주입이 0 이었다. 칸마다의 결정은 칸이 늘어도 바뀌지 않는다.
- 시점: 실행 시작부터 칸 끝까지의 20~70 % 지점, 또는 실행이 지점의 그만큼을 끝냈을 때 가운데 먼저 오는 것. 자리 배정 순찰
  칸은 80 분이고 실행은 경로를 다 돌면 끝나, 칸 길이로만 재면 사건 시점 전에 실행이 끝나 주입되지 않았다 (같은 막음).

보내기 (tick)
- 고른 칸의 실행이 STARTED 이고 그 시점을 지났고, 연결된 에이전트가 simulation 이며 이 실행을 걷는 중일 때 sim.event 를 한 번
  보내고 SIM_EVENT_INJECTED 를 남긴다. 칸마다 한 번: 서버를 다시 켜도 DB 사건이 있으면 다시 보내지 않는다.
- 시작하지 못한 칸 (교대 · 혼잡 보류, 충전 중 건너뜀, 놓침) 과 시점 전에 끝난 실행의 사건은 일어나지 않는다.

뒤처리는 근무조 규칙 (shift.py) 이 맡는다
- 방전 → 배터리 낮음 → 대신 맡기 · 원래 로봇은 충전 자리로 · 충전 칸.
- 과열 → 대신 맡기 · 원래 로봇은 충전 자리로 · 쉬는 칸 (shift.REST, 정비 칸이라 그동안 순찰은 다른 로봇이 맡는다).
  넘겨준 로봇은 식힘 값을 받아 식으며 걸어가고 (cool_handed_over), 받을 로봇이 없으면 80 °C 보호 엎드림
  (JOINT_HEAT_GUARD_DOWN 사건 · 클립).
- 끊김 → 에이전트가 seconds 동안 서버 연결을 끊는다. 시뮬 에이전트는 연결을 잃으면 실행을 PAUSED LINK_LOST 로 세우고 (10 분 뒤
  PAUSE_TIMEOUT 취소), 다시 붙으면 서버는 RUN 조종권을 거둔다. 다시 붙은 뒤 남은 지점은 대기조가 이어 가고 (shift 까닭 LINK_LOST),
  SIM_EVENT_LINK_RESTORED 가 끊긴 초 동안의 상태 · 영상을 미확보로 남긴다.
- 밀림 (PUSH) → 몸이 옆으로 비틀거리다 정책이 버텨 회복하고 임무를 이어 간다. 사건 클립 · 관절 기록이 그 동작을 남긴다
  (SIM_EVENT_INJECTED WARN 이라 incident_capture 가 10 초 전 · 5 초 뒤를 잡는다). 못 버티면 넘어짐 길 그대로.
- 넘어짐 → 넘어짐 감지 (ROBOT_FALL_OBSERVED · 기록 클립 · 알림, realtime.watch_fall) → 대신 맡기 (넘어진 몸에 복귀는
  보내지 않는다) · 쉬는 칸 (회수).

켜기: 환경 변수 FH_SIM_EVENT_RATE (0~0.5, 기본 0 = 끔), FH_SIM_EVENT_SEED (기본 '1203'). 운영 반영은 mai 몫.

운영자 지정 (12/07 03:24 발표 영상 · 사건을 운에 맡기지 않기)
- POST /api/v1/simulation/robots/{robot_id}/event {kind, at?} (ORG_ADMIN): 그 시뮬 로봇이 at (없으면 바로) 뒤 처음 임무를
  걷는 틱에 그 종류 사건을 넣는다. 고르기 (비율 · 씨앗) 만 건너뛰고 보내기 · 기록 · 뒤처리는 위 tick 과 같은 길이다
  (SIM_EVENT_INJECTED data.forced true). 비율이 0 이어도 된다. 로봇마다 하나, 다시 보내면 바꾼다. FORCE_WAIT 안에 걷지 않거나
  보내기가 거절되기만 하면 잊고 적는다 (SIM_EVENT_FORCE_EXPIRED, 거절은 다음 틱에 다시 보낸다). 명령 줄 도구: tools/demo_event.py.
"""
import asyncio
import hashlib
import os
import threading
from datetime import datetime, timedelta
from uuid import UUID, uuid5

from sqlalchemy import select

from apps.contracts import models as C
from .event_messages import render
from .models import Event, Robot, ScheduleSlot
from .shift import SITE_TZ, fixed_sim, substitute_slot_id

NAMESPACE = UUID('0f6b1c52-7d3e-4a2b-9c84-3e5a1d7f9b20')
# 12/07 01:05 PUSH 더함 (팀장 00:45 「가만히 서 있는 관절 재현을 보여 줄 거냐」): 몸이 실제로 움직이는 사건 (FALL · PUSH) 을 35 %로
KINDS = (('BATTERY_DRAIN', 25), ('OVERHEAT', 20), ('LINK_DROP', 20), ('FALL', 10), ('PUSH', 25))  # 무게 합 100
LABEL = {'BATTERY_DRAIN': '배터리 급방전', 'OVERHEAT': '관절 과열', 'LINK_DROP': '통신 끊김', 'FALL': '넘어짐',
         'PUSH': '밀림 · 넘어질 뻔한 회복'}
WALKING = {'MOVING', 'RUNNING'}
SIM_HEAT_GUARD_C = 80  # apps/simagent/vitals.mjs HEAT_GUARD.sitC (시뮬 몸 보호 엎드림)
LINK_WAIT = timedelta(minutes=10)  # 끊긴 뒤 이만큼 다시 붙지 않으면 기다리지 않는다
HEAT_WATCH = timedelta(minutes=30)   # 과열 주입 뒤 대신 맡기를 기다리는 동안 (넘으면 잊는다)
COOL_BELOW_WARNING_C = 5               # 대신 맡긴 로봇은 경고 온도보다 이만큼 아래까지 식는다 (빨간 관절이 풀림)
REFRESH = timedelta(seconds=60)    # 그날 고른 칸을 다시 읽는 간격 (사람이 칸을 더하거나 지움)
FORCE_WAIT = timedelta(minutes=15)  # 운영자 지정 사건이 걷는 실행을 기다리는 동안
# 지정 요청 쓰기 (총괄 API, 동기 요청 작업 스레드) 와 스케줄러의 「지금 값이 그 요청이면 지움」 을 같은 잠금으로 묶는다.
# 묶지 않으면 확인과 지움 사이에 202 로 받은 교체가 지워졌다 (Codex 12/07 09:10 막음). 잠금 안에서는 await 하지 않는다.
FORCED_LOCK = threading.Lock()


def put_forced(sched, rid, entry):
    """총괄 API 가 로봇 rid 의 지정 요청을 넣거나 바꾼다."""
    with FORCED_LOCK:
        sched.__dict__.setdefault('sim_event_forced', {})[rid] = entry


def forced_items(forced):
    """[(rid, 요청)] 잠금 안에서 뜬 복사본. 순회는 이것으로 잠금 밖에서 한다: 공유 사전을 그대로 돌면 그 사이 다른 로봇의
    202 쓰기로 RuntimeError (dictionary changed size) 가 나 틱과 뒤이은 근무조 처리 (shift.tick) 가 그 틱을 건너뛰었다
    (Codex 12/07 09:3x 막음, 4091b6ce5 부터 있던 것)."""
    with FORCED_LOCK:
        return list(forced.items())


def drop_forced(forced, rid, entry):
    """지금 값이 entry 일 때만 지운다 (그 사이 바뀐 요청은 남김). 지웠으면 True."""
    with FORCED_LOCK:
        if forced.get(rid) is not entry:
            return False
        del forced[rid]
        return True


def config(env=None):
    """(rate, seed). rate 가 숫자가 아니거나 0~0.5 밖이면 0 (끔)."""
    env = os.environ if env is None else env
    try:
        rate = float(env.get('FH_SIM_EVENT_RATE') or 0)
    except ValueError:
        rate = 0.0
    if not 0 <= rate <= 0.5:
        rate = 0.0
    return rate, str(env.get('FH_SIM_EVENT_SEED') or '1203')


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


def plan(h):
    """해시 하나 → {kind, frac, n}: 종류 (무게), 실행 시작부터 칸 끝까지의 시점 (0.2~0.7), 값 퍼짐 바이트."""
    roll, acc = int.from_bytes(h[4:6], 'big') % 100, 0
    for kind, weight in KINDS:
        acc += weight
        if roll < acc:
            break
    return dict(kind=kind, frac=round(0.2 + 0.5 * int.from_bytes(h[6:8], 'big') / 65535, 4), n=h[8])


def drawn(h, rate):
    """해시 앞 4 바이트 (0~1) 가 비율보다 작은가: 칸 하나의 사건 여부."""
    return int.from_bytes(h[:4], 'big') / 2 ** 32 < rate


def pick(seed, day, slot_ids, rate):
    """{slot_id: plan} 그날 임무 가운데 칸마다 비율의 확률로 고른 것 (씨앗 고정, 칸이 늘어도 앞 결정은 그대로)."""
    return {s: plan(h) for s in slot_ids if drawn(h := digest(seed, day, s), rate)}


def due(item, p, at, run):
    """사건 시점이 왔나: 실행 시작부터 칸 끝까지의 frac 지점, 또는 실행이 지점의 frac 만큼 끝냄."""
    begun = item['run_at']
    if at >= begun + (item['end_at'] - begun) * p['frac']:
        return True
    progress = (run or {}).get('progress') or {}
    done, total = progress.get('done'), progress.get('total')
    return type(done) is int and type(total) is int and total > 0 and done / total >= p['frac']


def params(kind, n, settings):
    """sim.event 의 값: 방전은 배터리 낮음 문턱 2~6 %p 아래, 과열은 max(경고, 보호 80) 1~5 °C 위, 끊김은 8~25 초 (짧은 끊김)."""
    if kind == 'BATTERY_DRAIN':
        return dict(soc_pct=float(max(5, settings.battery_low_pct - 2 - n % 5)), temp_c=None, seconds=None)
    if kind == 'OVERHEAT':
        # 12/07: 시뮬 몸은 이 값까지 몇십 초에 걸쳐 오르고 (child.mjs HEAT_RAMP_CPS) 80 °C 에서 보호 엎드림 (vitals HEAT_GUARD, Go2 X
        # 실기 동작 · 팀장 12/06 15:52). 경고 온도와 보호 온도 가운데 높은 쪽 + 1~5 °C 라 경고를 지나 엎드림까지 간다.
        return dict(soc_pct=None, temp_c=float(min(150, max(settings.joint_temp_warning_c, SIM_HEAT_GUARD_C) + 1 + n % 5)),
                    seconds=None)
    if kind == 'LINK_DROP':
        return dict(soc_pct=None, temp_c=None, seconds=float(8 + n % 18))
    return dict(soc_pct=None, temp_c=None, seconds=None)


def day_slots(factory, org_id, start, end):
    """[slot_id] 사건 후보: 그날 shift_crew 있는 시뮬 로봇의 확정 칸 가운데 고정 시뮬이 아니고 대신 맡기 칸이 아닌 것.
    - 고정 시뮬 (무너진 집 K-18 · 장애물 경기장 K-10, shift.fixed_sim) · 조 없는 데모는 대신 맡을 로봇이 없어 뺀다
      (12/07 07:14: K-10 FALL 뒤 넘어진 채 관절 71 °C).
    - 대신 맡기 칸은 오늘과 전날 운영일의 모든 시뮬 칸 (조 · 고정 판정 전) 에서 만든 id 로 뺀다: 인계 뒤 원본의 조를
      풀거나, 원본은 전날 · 대신 맡기 칸만 오늘이어도 후보가 되지 않게 (Codex VERIFY-EVENT-FIXED 08:49 · 09:24 막음)."""
    with factory() as db:
        rows = db.execute(select(ScheduleSlot.id, ScheduleSlot.start_at, Robot).join(Robot, (Robot.org_id == ScheduleSlot.org_id)
            & (Robot.id == ScheduleSlot.robot_id)).where(ScheduleSlot.org_id == org_id, ScheduleSlot.kind == 'CONFIRMED',
            ScheduleSlot.sim_history.is_(False), Robot.simulation.is_(True),
            ScheduleSlot.start_at >= start - timedelta(days=1), ScheduleSlot.start_at < end)).all()
        subs = {substitute_slot_id(i) for i, _, _ in rows}
        return sorted((i for i, at, robot in rows if at >= start and robot.shift_crew is not None and not fixed_sim(robot)
                       and i not in subs), key=str)


def chosen(factory, org_id, at, times, rate, seed):
    start = op_day(at, times)
    return start, pick(seed, start.date(), day_slots(factory, org_id, start, start + timedelta(days=1)), rate)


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


async def cool_handed_over(sched, at, seed):
    """과열 주입을 받은 로봇의 실행이 대신 맡기로 넘어가면 (받은 로봇이 STARTED: handed_over_runs 에 있고 shift.substitutes 에
    기다리는 대체가 없음) 그 로봇에
    OVERHEAT 식힘 값 (경고 - COOL_BELOW_WARNING_C) 을 한 번 보낸다 (12/07 조정 02:00). 임무 짐이 빠져 더 오르지 않고 식으며 충전
    자리로 걸어가고, 길 위에서 80 °C 보호 엎드림을 하지 않는다. 받을 로봇이 없으면 실행이 넘어가지 않아 보내지 않는다 (그대로 올라
    보호 엎드림). 교대 · 대신 맡기 (shift.py) 는 읽기만 한다. 사건 줄은 남기지 않는다 (몸 상태는 관절 온도 그대로 보임)."""
    heat = sched.__dict__.get('sim_event_heat')
    if not heat:
        return
    rt = sched.rt
    handed = rt.__dict__.get('handed_over_runs') or set()
    for rid, (run_id, slot_id, since) in list(heat.items()):
        peer = rt.agents.get(rid)
        if at - since > HEAT_WATCH or peer is None or peer.closing:
            heat.pop(rid)
            continue
        if str(run_id) not in handed or any(str(s.get('run_id')) == str(run_id)
                                            for s in (getattr(sched, 'substitutes', None) or {}).values()):
            # 받은 로봇이 아직 출발 확정 (STARTED) 전이다: shift.tick 은 STARTING 때 이미 handed_over_runs 에 넣고,
            # 시작이 실패하면 shift.settled 가 지운다 (Codex 12/07 02:30 막음 1: START_TIMEOUT 인데 원본이 식었다)
            continue
        temp = float(max(1, sched.settings.joint_temp_warning_c - COOL_BELOW_WARNING_C))
        frame = C.AgentSimEvent(event_id=uuid5(NAMESPACE, f'{seed}:{slot_id}:cool'), kind='OVERHEAT', soc_pct=None,
                                temp_c=temp, seconds=None).model_dump(mode='json')
        if rt.put(peer, frame):
            heat.pop(rid)


async def tick(sched, at, items):
    """Scheduler tick part (after started()): fire due planned events, note links that came back."""
    rate, seed = sched.__dict__.setdefault('sim_event_config', config())
    forced = sched.__dict__.setdefault('sim_event_forced', {})
    links = sched.__dict__.setdefault('sim_event_links', {})
    if rate <= 0 and not (forced or links or sched.__dict__.get('sim_event_heat')):
        return
    rt = sched.rt
    fired = sched.__dict__.setdefault('sim_event_fired', set())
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
    await cool_handed_over(sched, at, seed)
    fired.intersection_update(i['slot_id'] for i in items)  # 끝난 칸은 잊는다 (며칠 돌아도 늘지 않게 · DB 사건이 다시 막음)
    for rid, f in forced_items(forced):
        # 앞 만료를 저장하는 (await) 사이 총괄 API 가 이 로봇의 요청을 바꿨으면 옛 요청은 바뀐 것이지 만료가 아니다. 새 요청을
        # 지우지 않는다 (Codex 12/07 08:52 막음: 202 로 받은 미래 예약이 사라짐). 확인과 지움은 FORCED_LOCK 안에서 한 번에 (09:10 막음)
        if at - f['at'] > FORCE_WAIT and drop_forced(forced, rid, f):
            await asyncio.to_thread(note_expired, sched.factory, sched.org_id, rid, at, f)
    wanted = {rid for rid, f in forced_items(forced) if at >= f['at']}  # 거르기만: 쓸 때 아래에서 다시 읽는다
    live = [i for i in items if not i['lost'] and (i['slot_id'] not in fired or i['robot_id'] in wanted)]
    if not live:
        return
    picked = {}
    if rate > 0:
        cache = sched.__dict__.get('sim_event_plan')
        if cache is None or at - cache[0] >= REFRESH or op_day(at, sched.settings.shift_change_times) != cache[1]:
            day, chosen_slots = await asyncio.to_thread(chosen, sched.factory, sched.org_id, at,
                                                        sched.settings.shift_change_times, rate, seed)
            cache = sched.sim_event_plan = (at, day, chosen_slots)
        picked = cache[2]
    day = op_day(at, sched.settings.shift_change_times)
    for item in live:
        rid = item['robot_id']
        # 지정은 이 칸을 볼 때 다시 읽는다: 위 계획 조회 (await) 동안 같은 로봇의 요청이 더 늦은 시각으로 바뀌면 그 시각 전에는
        # 나가지 않는다 (Codex 12/07 04:32 막음 1: 바뀐 요청이 300 초 일찍 나감)
        f = forced.get(rid)
        manual = f if f is not None and at >= f['at'] else None
        p = (dict(kind=manual['kind'], frac=0.0, n=manual['n']) if manual is not None
             else None if item['slot_id'] in fired else picked.get(item['slot_id']))
        if p is None or item.get('run_at') is None:
            continue
        peer = rt.agents.get(rid)
        run = (peer.state.get('reported_run') if peer is not None else None) or {}
        if manual is None and not due(item, p, at, run if str(run.get('run_id')) == item['run_id'] else None):
            continue
        if (peer is None or peer.closing or peer.simulation is not True or str(run.get('run_id')) != item['run_id']
                or run.get('status') not in WALKING):
            continue  # 다음 틱에 다시 (끝난 실행이면 그 칸의 사건은 없다)
        if manual is None and await asyncio.to_thread(already, sched.factory, sched.org_id, item['slot_id']):
            fired.add(item['slot_id'])
            continue
        values = params(p['kind'], p['n'], sched.settings)
        key = f'{seed}:{item["slot_id"]}' if manual is None else f'force:{item["slot_id"]}:{manual["at"].isoformat()}'
        frame = C.AgentSimEvent(event_id=uuid5(NAMESPACE, key), kind=p['kind'], **values).model_dump(mode='json')
        if not rt.put(peer, frame):
            # 보내지 못했다 (큐 가득 등): 칸 · 지정을 그대로 두어 다음 틱에 다시 보낸다. 지정은 FORCE_WAIT 를 넘으면
            # SIM_EVENT_FORCE_EXPIRED (reason NOT_SENT) 로 남는다 (Codex 12/07 04:32 막음 2: 거절되면 기록 없이 사라짐)
            if manual is not None:
                manual['refused'] = manual.get('refused', 0) + 1
            continue
        fired.add(item['slot_id'])
        if manual is not None:
            drop_forced(forced, rid, manual)
        soc = (peer.state.get('battery') or {}).get('soc')
        await asyncio.to_thread(record, sched.factory, sched.org_id, item['slot_id'], at, 'SIM_EVENT_INJECTED',
                                kind=p['kind'], action=LABEL[p['kind']], reason=p['kind'], seed=seed, rate=rate,
                                op_day=day.date().isoformat(), frac=p['frac'], soc_before=soc,
                                done=(run.get('progress') or {}).get('done'), event_id=frame['event_id'],
                                forced=manual is not None, **{k: v for k, v in values.items() if v is not None})
        if p['kind'] == 'OVERHEAT':
            sched.__dict__.setdefault('sim_event_heat', {})[rid] = (item['run_id'], item['slot_id'], at)
        if p['kind'] == 'LINK_DROP':
            links[rid] = (peer, at, item['slot_id'], values['seconds'])
            # 계획된 끊김은 인계를 보이려는 사건 (Codex 1203p 3 차): 원본은 이어 가지 않고 대기조가 넘겨받는다
            rt.__dict__.setdefault('relink_refused', set()).add(str(item['run_id']))


def note_expired(factory, org_id, robot_id, at, f):
    """운영자 지정 사건이 FORCE_WAIT 안에 걷는 실행을 만나지 못했거나 보내기가 계속 거절됨 (조용히 잊지 않는다)."""
    with factory() as db, db.begin():
        db.add(render(db, Event(org_id=org_id, category='RUN', code='SIM_EVENT_FORCE_EXPIRED', severity='INFO',
                                robot_id=UUID(robot_id), user_id=f['user_id'], at=at,
                                data=dict(kind=f['kind'], action=LABEL[f['kind']],
                                          reason='NOT_SENT' if f.get('refused') else 'NOT_WALKING',
                                          refused=f.get('refused', 0), asked_at=f['at'].isoformat()))))


def install(app, DB, Identity, fail):
    """운영자 지정 사건 (머리말 「운영자 지정」). 보내기는 다음 스케줄러 틱이 한다."""
    from datetime import timezone
    from typing import Literal, Optional
    from pydantic import BaseModel

    class Ask(BaseModel):
        kind: Literal['BATTERY_DRAIN', 'OVERHEAT', 'LINK_DROP', 'FALL', 'PUSH']
        at: Optional[datetime] = None  # 시각대 붙은 ISO, 없으면 바로

    @app.post('/api/v1/simulation/robots/{robot_id}/event', status_code=202)
    def ask(robot_id: UUID, body: Ask, auth: Identity, db: DB):
        user = auth[0]
        if user.role != 'ORG_ADMIN':
            fail(403, 'SIM_EVENT_FORBIDDEN', '사건 넣기는 총괄만 할 수 있습니다.')
        row = db.get(Robot, robot_id)
        if row is None or row.org_id != user.org_id or row.simulation is not True or row.archived_at:
            fail(404, 'NOT_FOUND', '시뮬 로봇을 찾을 수 없습니다.')
        now = datetime.now(timezone.utc)
        when = now if body.at is None else body.at
        if when.tzinfo is None:
            fail(422, 'SIM_EVENT_AT_TZ', '시각에 시각대를 붙여 주세요 (예: 2026-12-07T04:00:00+09:00).')
        rid = str(robot_id)
        peer = app.state.realtime.agents.get(rid)
        run = ((peer.state.get('reported_run') if peer is not None else None) or {})
        if when <= now and (peer is None or run.get('status') not in WALKING):
            fail(409, 'SIM_EVENT_NOT_WALKING', '이 로봇은 지금 임무를 걷고 있지 않습니다. 걷는 로봇을 고르거나 시각을 주세요.')
        n = int(hashlib.sha256(f'{rid}:{when.isoformat()}'.encode()).hexdigest()[:2], 16)
        put_forced(app.state.scheduler, rid, dict(kind=body.kind, at=when, n=n, user_id=user.id))
        return dict(robot_id=rid, kind=body.kind, at=when.isoformat(), walking=run.get('status') in WALKING,
                    run_id=run.get('run_id'))
