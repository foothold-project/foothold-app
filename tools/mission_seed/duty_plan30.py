#!/usr/bin/env python3
"""30 일치 교대표 · 사건 계획 생성기와 규칙 검사기 (팀장 12/04 03:56 「바로 시작」, item 7).

규칙 (팀장 결정, 여기서 바꾸지 않음)
- 관제 1 쪽 8 칸 = Go2 X (실기, 칸 없음) · K-10 (지형 코스를 쉬지 않고) · 근무조 6 = 임무 4 · 충전 1 · 점검 1. 교대 뒤에도 같다.
- 데모 14 대 = 주간 조 6 · 야간 조 6 · 예비 2 (K-08 · K-16, 조 없음). 예비는 고장 · 넘어짐 같은 변수 뒤에만 투입.
- 하루 틀 SCENARIO-MISSIONS-1202: 주간 07~19 · 야간 19~07, 교대 전 30 분 새 순찰 보류 (서버 SHIFT_HANDOVER_HOLD).
  순찰은 승인 지도 7 곳 (장애물 경기장 빼고), 지형 코스는 K-10 만.
- 사고 10 % (경고 · 주의: 배터리 낮음 · 과열 · 길 막힘 · 끊김), 변수 2~3 % (넘어짐 · 임무 실패 · 로봇 고장).
- 순찰 칸 = 실측 최대 + 여유 = 40 분. 충전 · 점검 칸은 같은 로봇의 순찰 바로 뒤에만.
- 배터리 (apps/simagent/vitals.mjs): 충전 43.75 %/h (CHARGER 3.5 A / 8 Ah) · 서 있기 38.8 W = 16.4 %/h (BATTERY.standbyW) ·
  걷기 약 38~41 %/h (8830 12/04 기록, 여기서는 41 로 보수적으로). 점검 칸 (MAINTENANCE) 중에는 충전이 꺼진다
  (scheduler.resting). 대기 로봇은 도크에서 90 % 아래면 꽂고 95 % 에서 뺀다 (scheduler CHARGE_START_BELOW · CHARGE_FULL).

모형 (자리 돌림)
- 근무조 6 자리. 40 분 한 마디마다 자리 s 의 일 = PATTERN[(마디 + s) % 6] = 순찰 · 순찰 · 충전 · 순찰 · 순찰 · 점검.
  그래서 매 마디 순찰 4 · 충전 1 · 점검 1 이고, 충전 · 점검 앞은 늘 순찰이다. 07:00 · 19:00 은 마디 경계 (12 시간 = 18 마디).
- 로봇은 자리에 들어와 (순찰 마디에서만) 배터리가 다음 순찰 두 개를 못 버틸 때 나간다 (shift_group 을 바꿔 1 쪽을 맞춤:
  들어오는 로봇 ON_DUTY · 나가는 로봇 STANDBY, demo8c 장부와 같은 PATCH). 나간 로봇은 도크로 가 충전한다.
- 교대 (서버 shift.rotate) 는 들어오는 조 6 대를 모두 ON_DUTY 로 만든다. 그래서 교대 시각에 충전 · 점검인 자리는 교대 두 마디 전부터
  들어오는 조 로봇이 앉아 있게 하고, 순찰 자리는 교대 시각에 나가는 조 → 들어오는 조로 바꾼다.
- 사건: 순찰 칸을 운영일 (07:00 시작) 마다 sha256(씨앗:날:칸) 으로 줄 세워 앞 10 % 는 사고, 다음 2.5 % 는 변수.
  자리를 비우게 하는 사건 (배터리 낮음 · 과열 · 끊김 · 넘어짐 · 고장 · 임무 실패) 은 그 시점에 원래 로봇의 칸을 자르고
  대신 맡을 로봇 (사고 = 대기 로봇, 넘어짐 · 고장 = 예비) 이 남은 순찰부터 그 자리를 이어 간다. 원래 로봇은 순찰 바로 뒤
  충전 (배터리 낮음) · 점검 (과열 · 넘어짐 · 고장) 칸으로 간다. 길 막힘은 자리를 비우지 않는다.

출력은 계획 JSON (칸 · 조 바꿈 · 사건). 기록은 지어내지 않는다: 이 파일은 계획과 계획 검사만 한다.

예: python3 tools/mission_seed/duty_plan30.py --start 2026-12-05T07:00 --days 30 --seed 1204 --out plan.json --check
"""
import argparse
import hashlib
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

TZ = ZoneInfo('Asia/Seoul')
PHASE = timedelta(minutes=40)           # 순찰 칸 = 실측 최대 38 분 (wentletrap 12/04 F-D) + 여유
PER_SHIFT = 18                          # 12 시간 / 40 분
PATTERN = ('P', 'P', 'C', 'P', 'P', 'M')
SEATS = 6
WALK_H, STAND_H, REST_H, CHARGE_H = 41.0, 38.8 / 236.8 * 100, 9.0 / 236.8 * 100, 43.75
DOCK_START, DOCK_FULL = 90.0, 95.0
FLOOR = 25.0          # 순찰 끝 배터리가 이 아래로 내려갈 계획은 두지 않는다 (서버 배터리 낮음 20 % + 여유)
START_MIN = 30.0      # 서버 run_min_battery_pct (8830 기본 30)
TO_DOCK = timedelta(minutes=10)         # 자리에서 나간 로봇이 도크까지 걷는 시간 (가정)
HOLD = (('06:30', '07:00'), ('18:30', '19:00'))  # 8830 busy_hours = 교대 보류 두 창 (12/04 04:1x 읽음)
DAY = ('K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07')
NIGHT = ('K-09', 'K-11', 'K-12', 'K-13', 'K-14', 'K-15')
SPARE = ('K-08', 'K-16')
REAL, TERRAIN = 'Go2 X', 'K-10'
# 승인 지도 7 곳의 순찰 (SCENARIO-MISSIONS-1202 승인 지도 표, 12/02 로컬 MuJoCo 시뮬 시간). 장애물 경기장은 넣지 않는다.
APPROVED7 = (('마당 교대 통로 순찰', '큰 공장 · 1층', 23), ('공정동 교대 출입구 점검', '큰 공장 · 2층', 11),
             ('지붕 강풍 후 배관 통로 점검', '큰 공장 · 지붕', 12), ('공동구 A 케이블 순찰', '지하 공동구 A', 11),
             ('공동구 B 접속부·방화문 순찰', '지하 공동구 B', 11), ('서문 및 남서쪽 공정 순찰', '해외 플랜트 · 1층', 27),
             ('배관층 접근 구간 점검', '해외 플랜트 · 배관 층', 17))
TERRAIN_PATROL = ('지형 코스 판 점검 (계단 · 상자 · 경사)', '지형 코스', 37)
INCIDENT_RATE, VARIABLE_RATE = 0.10, 0.025
INCIDENTS = (('BATTERY_LOW', 30, '경고'), ('OVERHEAT', 25, '주의'), ('PATH_BLOCKED', 25, '주의'), ('LINK_DROP', 20, '경고'))
VARIABLES = (('FALL', 40), ('MISSION_FAIL', 30), ('BREAKDOWN', 30))
LEAVES = {'BATTERY_LOW': 'C', 'OVERHEAT': 'M', 'LINK_DROP': None, 'FALL': 'M', 'MISSION_FAIL': None, 'BREAKDOWN': 'M'}
AFTER = {'BATTERY_LOW': 60, 'OVERHEAT': 30, 'FALL': 60, 'BREAKDOWN': 360}  # 사건 뒤 충전 · 점검 칸 분 (서버 REST 30 분, 고장은 가정)


def h(*parts):
    return hashlib.sha256(':'.join(map(str, parts)).encode()).digest()


def weighted(table, b):
    roll, acc = int.from_bytes(b, 'big') % sum(t[1] for t in table), 0
    for row in table:
        acc += row[1]
        if roll < acc:
            return row[0]


def crew_of(name):
    return 'DAY' if name in DAY else 'NIGHT' if name in NIGHT else None


class Battery:
    """한 로봇의 배터리 계획값. at 까지 지금 상태 (walk · stand · charge · dock) 로 흘려 보낸다."""

    def __init__(self, at, soc=100.0):
        self.at, self.soc, self.mode, self.low, self.then = at, soc, 'dock', soc, None

    def run(self, until):
        if self.then and self.then[0] < until:   # 정해 둔 뒤 상태 (도크 도착 · 쉬기 끝)
            at, mode = self.then
            self.then = None
            self._run(at)
            self.mode = mode
        self._run(until)

    def later(self, at, mode):
        """at 에 mode 로 바뀜 (시계를 앞당기지 않는다)."""
        self.then = (at, mode)

    def _run(self, until):
        hours = (until - self.at).total_seconds() / 3600
        if hours > 0:
            if self.mode == 'walk':
                self.soc -= WALK_H * hours
            elif self.mode == 'stand':
                self.soc -= STAND_H * hours
            elif self.mode == 'rest':   # 엎드려 힘을 뺌 (vitals.mjs BATTERY.restingW 9 W): 사건 뒤 점검 · 수리
                self.soc -= REST_H * hours
            elif self.mode == 'charge':
                self.soc = min(100.0, self.soc + CHARGE_H * hours)
            elif self.mode == 'dock' and self.soc < DOCK_START:
                self.soc = min(DOCK_FULL, self.soc + CHARGE_H * hours)
            if self.mode in ('walk', 'stand', 'charge'):   # 일하는 동안 (자리 · 도크로 걷기). 쉬는 · 수리 · 도크 대기는 따로
                self.low = min(self.low, self.soc)
        self.at = max(self.at, until)

    def peek(self, at):
        """at 의 배터리 (상태는 바꾸지 않음)."""
        b = Battery(self.at, self.soc)
        b.mode, b.then = self.mode, self.then
        b.run(at)
        return b.soc

    def set(self, at, mode):
        self.run(at)
        self.mode, self.then = mode, None


def drain(job):
    """한 마디 일의 배터리 변화 (%). 순찰 칸은 칸 내내 걷는다고 보수적으로 (실제 순찰 33~38 분 + 시작점까지)."""
    hours = PHASE.total_seconds() / 3600
    return {'P': -WALK_H * hours, 'C': CHARGE_H * hours, 'M': -STAND_H * hours}[job]


def need(k, s):
    """자리 s 의 마디 k 순찰을 맡으려면 있어야 하는 배터리 (%): FLOOR + 이 순찰 + 바로 뒤가 점검이면 그 몫.
    자리 바꿈은 어느 순찰 마디에서나 되므로 그 뒤는 다음 순찰 마디에서 다시 본다."""
    nxt = PATTERN[(k + s + 1) % 6]
    return FLOOR - drain('P') - (drain('M') if nxt == 'M' else 0) + WALK_H * TO_DOCK.total_seconds() / 3600


def pick_events(seed, start, n_phase):
    """{(k, s): event} 운영일 (07:00) 마다 근무조 순찰 칸 (마디 k · 자리 s) 을 해시로 줄 세워 앞 10 % 사고 · 다음 2.5 % 변수.
    칸의 자리는 돌림 모양으로 미리 정해져 있어 로봇과 상관없이 고른다 (같은 씨앗 = 같은 계획)."""
    byday = {}
    for k in range(n_phase):
        t0 = start + PHASE * k
        day = (t0.astimezone(TZ) - timedelta(hours=7)).date()
        for s in range(SEATS):
            if PATTERN[(k + s) % 6] == 'P':
                byday.setdefault(day, []).append((k, s))
    out = {}
    for day, cells in byday.items():
        cells.sort(key=lambda c: h(seed, day, *c))
        n_i, n_v = int(len(cells) * INCIDENT_RATE + 0.5), int(len(cells) * VARIABLE_RATE + 0.5)
        for i, c in enumerate(cells[:n_i + n_v]):
            d = h(seed, day, *c)
            cls = 'INCIDENT' if i < n_i else 'VARIABLE'
            out[c] = dict(cls=cls, kind=weighted(INCIDENTS if cls == 'INCIDENT' else VARIABLES, d[4:6]),
                          frac=0.2 + 0.5 * int.from_bytes(d[6:8], 'big') / 65535, op_day=day.isoformat())
    return out


def plan(start, days, seed, menu=APPROVED7):
    """{slots, groups, events, battery_low}. start = 교대 시각 (07:00 또는 19:00, 현장 시각)."""
    local = start.astimezone(TZ)
    if (local.hour, local.minute) not in ((7, 0), (19, 0)):
        raise SystemExit('--start 는 07:00 또는 19:00 (교대 시각)')
    n_phase = days * 2 * PER_SHIFT
    end = start + PHASE * n_phase
    robots = DAY + NIGHT + SPARE
    bat = {r: Battery(start) for r in robots + (TERRAIN,)}
    on_crew = 'DAY' if local.hour == 7 else 'NIGHT'
    seat = list(DAY if on_crew == 'DAY' else NIGHT)
    server = {r: ('ON_DUTY' if crew_of(r) == on_crew else 'STANDBY') for r in robots}  # 서버 shift_group (rotate 흉내)
    slots, groups, events = [], [], []
    down = {}   # 로봇 → 이 시각까지 자리에 못 앉음 (사건 뒤 충전 · 점검 · 수리)
    planned = pick_events(seed, start, n_phase)
    notes = []   # 계획을 세우다 못 지킨 것 (검사기가 함께 낸다)

    def put(robot, kind, s, e, what=None, mapname=None, why=None, seat_no=None):
        slots.append(dict(robot=robot, kind=kind, start=s, end=e, what=what, map=mapname, why=why, seat=seat_no))
        return slots[-1]

    def sync(at, why):
        """1 쪽 = 자리에 앉은 6 대. 서버 shift_group 과 다르면 PATCH (들어오는 로봇 ON_DUTY · 나가는 로봇 STANDBY)."""
        want = set(seat)
        for r in robots:
            g = 'ON_DUTY' if r in want else 'STANDBY'
            if server[r] != g:
                server[r] = g
                groups.append(dict(at=at, robot=r, group=g, why=why))

    def leave(r, at):
        """자리에서 나간 로봇: 도크까지 걸어가 충전 (대기)."""
        bat[r].set(at, 'walk')
        bat[r].later(at + TO_DOCK, 'dock')

    def free(at, k, s, pool, prefer=None):
        """자리 s 를 마디 k 부터 받을 로봇: 앉지 않음 · 쉬지 않음 · 다음 충전까지 버팀. prefer 조 먼저, 배터리 높은 순."""
        cands = []
        for r in pool:
            if r in seat or down.get(r, start) > at:
                continue
            soc = bat[r].peek(at)
            if soc < max(need(k, s), START_MIN):
                continue
            cands.append(((crew_of(r) != prefer) if prefer else False, -soc, r))
        return min(cands)[2] if cands else None

    for k in range(n_phase):
        t0, t1 = start + PHASE * k, start + PHASE * (k + 1)
        shift_k = k % PER_SHIFT
        if shift_k == 0 and k:
            on_crew = 'NIGHT' if on_crew == 'DAY' else 'DAY'
            for r in DAY + NIGHT:   # 서버 rotate
                server[r] = 'ON_DUTY' if crew_of(r) == on_crew else 'STANDBY'
            groups.append(dict(at=t0, robot='*', group=on_crew, why='SHIFT_ROTATE'))
        next_crew = 'NIGHT' if on_crew == 'DAY' else 'DAY'
        to_change = PER_SHIFT - shift_k
        for s in range(SEATS):
            if PATTERN[(k + s) % 6] != 'P':
                continue
            r = seat[s]
            bat[r].run(t0)
            # 자리 바꿈은 순찰 마디에서만 (받는 로봇은 순찰부터, 나가는 로봇은 순찰 뒤): 배터리 · 쉬는 중 · 교대
            change_job = PATTERN[(k + to_change + s) % 6]
            crew_now = shift_k == 0 and crew_of(r) != on_crew                 # 교대 시각: 순찰 자리는 들어오는 조로
            crew_soon = (to_change <= 2 and change_job in 'CM' and crew_of(r) != next_crew)  # 교대 때 충전 · 점검 자리
            weak = bat[r].soc < max(need(k, s), START_MIN)
            if weak or crew_now or crew_soon or down.get(r, start) > t0:
                prefer = next_crew if crew_soon or to_change <= 3 else on_crew
                pool = [x for x in DAY + NIGHT if crew_of(x) == prefer] if (crew_now or crew_soon) else DAY + NIGHT
                x = free(t0, k, s, pool, prefer) or (free(t0, k, s, DAY + NIGHT, prefer) if weak else None)
                if x is None and (weak or crew_now or crew_soon):
                    notes.append((t0, 'NO_SWAP_CANDIDATE', f"{r} {bat[r].soc:.0f} % 자리 {s} "
                                  + ('배터리' if weak else '교대')))
                if x is not None:
                    leave(r, t0)
                    seat[s] = x
        sync(t0, '교대 · 자리 바꿈' if shift_k == 0 else '자리 바꿈')
        for s in range(SEATS):
            job = PATTERN[(k + s) % 6]
            r = seat[s]
            if job == 'C':
                put(r, 'BATTERY_SWAP', t0, t1, '충전', seat_no=s)
                bat[r].set(t0, 'charge')
                bat[r].set(t1, 'stand')
                continue
            if job == 'M':
                put(r, 'MAINTENANCE', t0, t1, '점검', seat_no=s)
                bat[r].set(t0, 'stand')
                continue
            busy = {z['what'] for z in slots if z['kind'] == 'CONFIRMED' and z['start'] == t0}
            item = next((menu[(k * 4 + s * 3 + j) % len(menu)] for j in range(len(menu))
                         if menu[(k * 4 + s * 3 + j) % len(menu)][0] not in busy), menu[0])
            row = put(r, 'CONFIRMED', t0, t1, item[0], item[1], seat_no=s)
            bat[r].set(t0, 'walk')
            ev = planned.get((k, s))
            if ev is None:
                bat[r].set(t1, 'stand')
                continue
            at = (t0 + PHASE * ev['frac']).replace(second=0, microsecond=0)
            ev = dict(ev, at=at, robot=r, seat=s, what=item[0], handover=None)
            events.append(ev)
            if ev['kind'] == 'PATH_BLOCKED':   # 길 막힘: 대기 · 우회, 자리는 그대로
                bat[r].set(t1, 'stand')
                continue
            # 자리를 비우는 사건: 원래 칸을 사건 시각에 자르고 남은 순찰을 대신 맡을 로봇이 받는다 (서버 대신 맡기 칸과 같은 모양)
            pool = (SPARE + DAY + NIGHT) if ev['cls'] == 'VARIABLE' else (DAY + NIGHT)
            pool = [x for x in pool if x not in seat and down.get(x, start) <= at]
            sub = None
            for x in sorted(pool, key=lambda x: (x not in SPARE if ev['cls'] == 'VARIABLE' else False, -bat[x].peek(at))):
                if bat[x].peek(at) >= max(need(k, s), START_MIN):
                    sub = x
                    break
            if sub is None:   # 받을 로봇이 없다: 서버 SHIFT_SUBSTITUTE_NONE 처럼 원래 로봇이 그대로 (검사기가 셈)
                ev['handover_none'] = True
                bat[r].set(t1, 'stand')
                continue
            row['end'], row['cut'] = at, ev['kind']
            bat[r].set(at, 'stand')
            after = LEAVES[ev['kind']]
            if after:
                kind = 'BATTERY_SWAP' if after == 'C' else 'MAINTENANCE'
                rest_end = at + timedelta(minutes=AFTER[ev['kind']])
                put(r, kind, at, rest_end, '충전' if after == 'C' else '점검', why=ev['kind'])
                bat[r].set(at, 'charge' if after == 'C' else 'rest')
                bat[r].later(rest_end, 'dock')
                down[r] = rest_end
            else:
                leave(r, at)
            ev['handover'] = sub
            put(sub, 'CONFIRMED', at, t1, item[0], item[1], why='대신 맡기 · ' + ev['kind'], seat_no=s)
            bat[sub].set(at, 'walk')
            bat[sub].set(t1, 'stand')
            seat[s] = sub
            sync(at, '대신 맡기 · ' + ev['kind'])
        # K-10: 지형 코스를 쉬지 않고 (데모 로봇이 아니라 도크 충전 밖: scheduler.pose_charge 는 demo 만)
        put(TERRAIN, 'CONFIRMED', t0, t1, TERRAIN_PATROL[0], TERRAIN_PATROL[1])
        bat[TERRAIN].set(t0, 'walk')
        for r in robots:
            if r not in seat and bat[r].mode == 'stand' and down.get(r, start) <= t1:
                bat[r].set(t1, 'dock')
    for b in bat.values():
        b.run(end)
    return dict(start=start, end=end, days=days, seed=seed, slots=sorted(slots, key=lambda z: (z['start'], z['robot'])),
                groups=groups, events=sorted(events, key=lambda e: e['at']), notes=notes,
                battery_low={r: round(b.low, 1) for r, b in bat.items()})


# ---------------------------------------------------------------- 검사기

def timeline_groups(p):
    """[(at, {robot: group})] 조 바꿈을 시각 차례로 적용."""
    start = p['start']
    local = start.astimezone(TZ)
    on = 'DAY' if local.hour == 7 else 'NIGHT'
    g = {r: ('ON_DUTY' if crew_of(r) == on else 'STANDBY') for r in DAY + NIGHT + SPARE}
    out = [(start, dict(g))]
    for row in sorted(p['groups'], key=lambda x: (x['at'], x['robot'] != '*')):
        if row['robot'] == '*':
            for r in DAY + NIGHT:
                g[r] = 'ON_DUTY' if crew_of(r) == row['group'] else 'STANDBY'
        else:
            g[row['robot']] = row['group']
        out.append((row['at'], dict(g)))
    return out


def check(p, step=timedelta(minutes=1)):
    """[(시각, 규칙, 내용)] 어긋난 것 전부와 요약."""
    bad = []
    slots, start, end = p['slots'], p['start'], p['end']
    by_robot = {}
    for z in slots:
        by_robot.setdefault(z['robot'], []).append(z)
    # 1. 겹침 0
    for r, v in by_robot.items():
        v.sort(key=lambda z: z['start'])
        for a, b in zip(v, v[1:]):
            if b['start'] < a['end']:
                bad.append((b['start'], 'OVERLAP', f"{r} {a['kind']} {a['start']:%m-%d %H:%M}-{a['end']:%H:%M} ↔ {b['kind']} {b['start']:%H:%M}"))
    # 2. 충전 · 점검은 같은 로봇의 순찰 바로 뒤 (첫 마디의 시작 자리는 따로 셈)
    first_cm = 0
    for r, v in by_robot.items():
        for i, z in enumerate(v):
            if z['kind'] not in ('BATTERY_SWAP', 'MAINTENANCE'):
                continue
            prev = v[i - 1] if i else None
            if z['start'] == start:
                first_cm += 1
                continue
            if prev is None or prev['kind'] != 'CONFIRMED' or prev['end'] != z['start']:
                bad.append((z['start'], 'CM_NOT_AFTER_PATROL', f"{r} {z['kind']} {z['start']:%m-%d %H:%M} 앞: "
                            + (f"{prev['kind']} {prev['end']:%H:%M}" if prev else '없음')))
    # 3. 보류 창에 조 로봇의 새 순찰 시작 없음
    for z in slots:
        if z['kind'] == 'CONFIRMED' and crew_of(z['robot']) and not (z.get('why') or '').startswith('대신 맡기'):
            hm = z['start'].astimezone(TZ).strftime('%H:%M')
            if any(a <= hm < b for a, b in HOLD):
                bad.append((z['start'], 'PATROL_IN_HOLD', f"{z['robot']} {hm}"))
    # 4. 같은 순찰을 같은 시각 두 대 (지형 코스 빼고)
    pat = sorted((z for z in slots if z['kind'] == 'CONFIRMED' and z['robot'] != TERRAIN), key=lambda z: z['start'])
    for i, a in enumerate(pat):
        for b in pat[i + 1:]:
            if b['start'] >= a['end']:
                break
            if a['what'] == b['what'] and a['robot'] != b['robot'] and not (a.get('why') or b.get('why') or '').startswith('대신'):
                bad.append((b['start'], 'SAME_PATROL_TWICE', f"{a['what']} {a['robot']} · {b['robot']}"))
    # 5. 매 시각 1 쪽 구성: ON_DUTY 6 대 = 임무 4 · 충전 1 · 점검 1, K-10 임무
    gl = timeline_groups(p)
    gi = 0
    t = start
    minutes = ok = 0
    idx = {r: 0 for r in by_robot}
    while t < end:
        while gi + 1 < len(gl) and gl[gi + 1][0] <= t:
            gi += 1
        g = gl[gi][1]
        on = [r for r, x in g.items() if x == 'ON_DUTY']
        state = {}
        for r in on + [TERRAIN]:
            v = by_robot.get(r, [])
            while idx.get(r, 0) < len(v) and v[idx[r]]['end'] <= t:
                idx[r] += 1
            cur = next((z for z in v[idx.get(r, 0):idx.get(r, 0) + 3] if z['start'] <= t < z['end']), None)
            state[r] = cur['kind'] if cur else None
        count = dict(CONFIRMED=0, BATTERY_SWAP=0, MAINTENANCE=0, none=0)
        for r in on:
            count[state[r] or 'none'] += 1
        good = (len(on) == 6 and count['CONFIRMED'] == 4 and count['BATTERY_SWAP'] == 1 and count['MAINTENANCE'] == 1
                and state[TERRAIN] == 'CONFIRMED')
        minutes += 1
        ok += good
        if not good:
            bad.append((t, 'PAGE1', f"근무조 {len(on)} · 임무 {count['CONFIRMED']} · 충전 {count['BATTERY_SWAP']} · "
                        f"점검 {count['MAINTENANCE']} · 빈 {count['none']} · K-10 {state[TERRAIN] or '없음'} · "
                        + ','.join(sorted(r for r in on if state[r] is None))))
        t += step
    # 6. 사고 · 변수 비율 (운영일마다)
    rates = {}
    for e in p['events']:
        rates.setdefault(e['op_day'], dict(INCIDENT=0, VARIABLE=0))[e['cls']] += 1
    patrols = {}
    for z in slots:
        if z['kind'] == 'CONFIRMED' and z['robot'] != TERRAIN and not (z.get('why') or '').startswith('대신 맡기'):
            d = (z['start'].astimezone(TZ) - timedelta(hours=7)).date().isoformat()
            patrols[d] = patrols.get(d, 0) + 1
    for d, n in sorted(patrols.items()):
        r = rates.get(d, dict(INCIDENT=0, VARIABLE=0))
        if n >= 20 and not (0.08 <= r['INCIDENT'] / n <= 0.12):
            bad.append((None, 'INCIDENT_RATE', f"{d} {r['INCIDENT']}/{n}"))
        if n >= 20 and not (0.02 <= r['VARIABLE'] / n <= 0.03 + 1 / n):
            bad.append((None, 'VARIABLE_RATE', f"{d} {r['VARIABLE']}/{n}"))
    # 7. 배터리 계획값 바닥 (일하는 동안). K-10 은 쉬지 않고 걷는 규칙이라 충전이 없어 따로 적는다.
    for r, low in p['battery_low'].items():
        if r == TERRAIN:
            if low < FLOOR:
                bad.append((None, 'TERRAIN_BATTERY', f'K-10 쉬지 않고 걸으면 {100 - FLOOR:.0f} %p 를 {(100 - FLOOR) / WALK_H:.1f} 시간에 '
                            '씀 (충전 칸 없음 · 데모 로봇이 아니라 도크 충전 밖). 결정 필요'))
        elif low < FLOOR - 0.05:
            bad.append((None, 'BATTERY_PLAN_LOW', f'{r} 최저 {low} %'))
    bad.extend(p.get('notes') or [])
    # 8. 대신 맡을 로봇 없음 · 예비는 변수에만
    for e in p['events']:
        if e.get('handover_none'):
            bad.append((e['at'], 'HANDOVER_NONE', f"{e['kind']} {e['robot']}"))
    for row in p['groups']:
        if row['robot'] in SPARE and row['group'] == 'ON_DUTY' and not any(k in row['why'] for k in ('FALL', 'BREAKDOWN', 'MISSION_FAIL', '예비', '교대')):
            bad.append((row['at'], 'SPARE_NOT_FOR_VARIABLE', f"{row['robot']} {row['why']}"))
    kinds = {}
    for e in p['events']:
        kinds[e['kind']] = kinds.get(e['kind'], 0) + 1
    total_p = sum(patrols.values())
    summary = dict(minutes=minutes, page1_ok=ok, page1_ok_pct=round(100 * ok / max(minutes, 1), 3), first_cm=first_cm,
                   patrols=total_p, incidents=sum(r['INCIDENT'] for r in rates.values()),
                   variables=sum(r['VARIABLE'] for r in rates.values()), kinds=kinds,
                   handovers=sum(1 for e in p['events'] if e.get('handover')),
                   swaps=sum(1 for g in p['groups'] if g['robot'] != '*' and g['group'] == 'ON_DUTY'),
                   battery_low=p['battery_low'], violations={})
    for _, rule, _ in bad:
        summary['violations'][rule] = summary['violations'].get(rule, 0) + 1
    return bad, summary


def spans(bad):
    """PAGE1 어긋남을 이어진 구간으로 묶음 (목록이 읽히게)."""
    out, cur = [], None
    for t, rule, what in sorted((b for b in bad if b[0] is not None), key=lambda b: (b[1], b[0])):
        if cur and cur['rule'] == rule and cur['what'] == what and t - cur['to'] <= timedelta(minutes=1):
            cur['to'] = t
            continue
        cur = dict(rule=rule, at=t, to=t, what=what)
        out.append(cur)
    return out + [dict(rule=r, at=None, to=None, what=w) for t, r, w in bad if t is None]


def dumps(o):
    return json.dumps(o, ensure_ascii=False, indent=1, default=lambda v: v.astimezone(TZ).isoformat() if isinstance(v, datetime) else str(v))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--start', required=True, help='YYYY-MM-DDTHH:MM 현장 시각, 07:00 또는 19:00')
    ap.add_argument('--days', type=int, default=30)
    ap.add_argument('--seed', default='1204')
    ap.add_argument('--out')
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--check-out', help='어긋난 시각 목록 JSON')
    a = ap.parse_args()
    p = plan(datetime.fromisoformat(a.start).replace(tzinfo=TZ), a.days, a.seed)
    if a.out:
        open(a.out, 'w', encoding='utf-8').write(dumps(p))
    kinds = {}
    for z in p['slots']:
        kinds[z['kind']] = kinds.get(z['kind'], 0) + 1
    print(json.dumps(dict(slots=kinds, groups=len(p['groups']), events=len(p['events'])), ensure_ascii=False))
    if a.check:
        bad, summary = check(p)
        listed = spans(bad)
        if a.check_out:
            open(a.check_out, 'w', encoding='utf-8').write(dumps(dict(summary=summary, violations=listed)))
        print(dumps(summary))
        for row in listed[:40]:
            print(row['rule'], row['at'] and f"{row['at'].astimezone(TZ):%m-%d %H:%M}~{row['to'].astimezone(TZ):%H:%M}", row['what'])


if __name__ == '__main__':
    main()
