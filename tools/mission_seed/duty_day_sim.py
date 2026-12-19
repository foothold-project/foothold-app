#!/usr/bin/env python3
"""관제 1 쪽 8 칸 구성 하루 모의 (팀장 12/05 「실제 배터리 소모 속도로 12 시간 근무를 하루 모의로 돌려 8 칸 구성이 몇 % 시간 맞는지」).

서버 틱과 같은 배정기 (apps/server/fh_server/duty_roles.py needs · regroup) 를 1 분 걸음으로 부르고, 몸은 아래 숫자로 움직인다.
  걷기 (순찰) 41 %/h   8830 12/04 실측 38~41 %/h 중 보수값 (duty_plan30 과 같음). --walk 로 바꿈
  서 있음 (점검) 16.4 %/h  apps/simagent/vitals.mjs BATTERY.standbyW 38.8 W / 236.8 Wh
  쉼 (일 없음) 3.8 %/h  쉬는 몸 9 W / 236.8 Wh
  충전 80 %/h          CHARGER 6.4 A / 8 Ah (팀장 12/05 0→100 75 분). FULL 95 % 에서 뺌 (scheduler.CHARGE_FULL)
  순찰 한 묶음 80 분 (duty_fill PATROL_MIN) · 점검 60 분 · 배터리 낮음 20 % (battery_low_pct) 에서 대신 맡기 → 돌아가기 5 분
  사건 --events 비율 (서버 FH_SIM_EVENT_RATE 처럼 순찰 묶음의 몫, 묶음 20~70 % 지점): 방전 35 (배터리 15 % 로) · 과열 25 (쉬는 칸 30 분) ·
  끊김 25 (60 초 뒤 인계 · 몸은 2 분 내림) · 넘어짐 15 (쉬는 칸 30 분), sim_events.KINDS 무게
  일을 연 뒤 첫 걸음은 서버가 칸을 잡는 한 틱 (1 분) 이라 그 1 분은 일 없음으로 둔다.
조 로봇 15 대 (주간 K-01~K-08 · 야간 K-09 · K-11~K-16), 지형 K-10 은 자리 밖에서 걷기 → 20 % → 충전 95 % 를 되풀이 (따로 센다).
07:00 · 19:00 교대 (shift.rotate) 는 그 시각 조 로봇 shift_group 을 조대로 다시 놓는다.

  python3 tools/mission_seed/duty_day_sim.py --start 07:00 --hours 12 --events 0.1 --seed 1 --out sim.json
"""
import argparse
import json
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
from apps.server.fh_server.duty_roles import FULL_PCT, Bot, measure, needs, regroup  # noqa: E402

STAND, REST, CHARGE = 38.8 / 236.8 * 100, 9 / 236.8 * 100, 80.0
PATROL, INSPECT, RETURN, LOW = 80, 60, 5, 20.0
KINDS = (('BATTERY_DRAIN', 35), ('OVERHEAT', 25), ('LINK_DROP', 25), ('FALL', 15))
DOWN = {'OVERHEAT': 30, 'FALL': 30, 'LINK_DROP': 2}
DAY = ['K-%02d' % i for i in range(1, 9)]
NIGHT = ['K-09'] + ['K-%02d' % i for i in range(11, 17)]


class Body:
    def __init__(self, name, crew, soc):
        self.name, self.crew, self.soc = name, crew, soc
        self.group, self.role, self.left, self.event = 'STANDBY', 'idle', 0.0, None

    def bot(self, day):
        return Bot(self.name, self.name, self.group, self.role, self.soc, (self.crew == 'DAY') == day,
                   self.left if self.role in ('run', 'maint') else 0.0)


def day_at(minute, start):
    clock = (start + minute) % 1440
    return 7 * 60 <= clock < 19 * 60


def run(hours=12, start=7 * 60, walk=41.0, events=0.0, seed=1, step=0.5):
    """step 분 = 서버 틱 (scheduler 30 초). 배정기가 연 일은 다음 걸음부터 (칸을 잡고 시작하는 한 틱)."""
    rnd = random.Random(seed)
    # 07:00 들어오는 주간 조는 밤새 대기조로 차 있고 (85~100), 나가는 야간 조는 근무 뒤라 (25~90). 19:00 시작이면 반대
    fresh = 'DAY' if day_at(0, start) else 'NIGHT'
    bodies = [Body(n, c, rnd.uniform(85, 100) if c == fresh else rnd.uniform(25, 90))
              for c, names in (('DAY', DAY), ('NIGHT', NIGHT)) for n in names]
    for b in bodies:
        b.group = 'ON_DUTY' if b.crew == fresh else 'STANDBY'
    by = {b.name: b for b in bodies}
    terrain = dict(soc=rnd.uniform(60, 100), role='run')
    n = int(hours * 60 / step)
    ok_n, both, terrain_run, breaks, low, swaps, log = 0, 0, 0, {}, 100.0, 0, []
    jobs = []
    for i in range(n):
        m = i * step
        day = day_at(int(m), start)
        clock = (start + int(m)) % 1440
        if i and m == int(m) and clock in (7 * 60, 19 * 60):   # shift.rotate
            for b in bodies:
                b.group = 'ON_DUTY' if (b.crew == 'DAY') == day else 'STANDBY'
        for rid, kind in jobs:   # 앞 틱에 연 일
            b = by[rid]
            if kind == 'relieve':          # 대신 맡기 → 충전 칸을 바로 열고 충전 자리로 걸어감 (그동안 오르지 않음)
                b.role, b.left, b.event = 'charge', RETURN, None
            elif kind == 'run' and b.role == 'run':   # 이어 가는 순찰 (지금 칸 끝에 잡은 다음 칸)
                b.left += PATROL
            else:
                b.role, b.left = kind, {'run': PATROL, 'maint': INSPECT, 'charge': 0}[kind]
                if kind == 'run' and rnd.random() < events:
                    b.event = (rnd.choices([k for k, _ in KINDS], [w for _, w in KINDS])[0],
                               m + PATROL * rnd.uniform(0.2, 0.7))
        # 몸 한 걸음
        for b in bodies:
            rate = {'run': -walk, 'maint': -STAND, 'charge': CHARGE if b.left <= 0 else -STAND, 'idle': -REST,
                    'down': -STAND}[b.role] / 60
            b.soc = max(0.0, min(100.0, b.soc + rate * step))
            low = min(low, b.soc)
            if b.role == 'run' and b.event and b.event[1] is not None and m >= b.event[1]:
                kind, b.event = b.event[0], None
                if kind == 'BATTERY_DRAIN':
                    b.soc = min(b.soc, 15.0)
                else:
                    b.role, b.left = 'down', DOWN[kind]
                    continue
            if b.role == 'run' and b.soc <= LOW:
                b.role, b.left = 'down', RETURN   # 대신 맡기 · 충전 자리로 걸어감
                continue
            b.left -= step
            if b.role == 'charge' and b.soc >= FULL_PCT:
                b.role = 'idle'
            elif b.role in ('run', 'maint', 'down') and b.left <= 0:
                b.role = 'idle'
        t = terrain
        t['soc'] += (-walk if t['role'] == 'run' else CHARGE) / 60 * step
        if t['role'] == 'run' and t['soc'] <= LOW:
            t['role'] = 'charge'
        elif t['role'] == 'charge' and t['soc'] >= FULL_PCT:
            t['role'] = 'run'
        terrain_run += t['role'] == 'run'
        # 배정기 (서버 틱과 같은 함수): 조 나누기는 이 틱, 연 일은 다음 틱부터
        for rid, group in regroup([b.bot(day) for b in bodies]):
            by[rid].group = group
            swaps += 1
        ok, why = measure([b.bot(day) for b in bodies])
        ok_n += ok
        both += ok and t['role'] == 'run'
        if not ok:
            breaks[why] = breaks.get(why, 0) + step
        if m % 30 == 0 or not ok:
            log.append(dict(minute=m, clock='%02d:%02d' % divmod(clock, 60), ok=ok, why=why,
                            duty=sorted((b.name, b.role, round(b.soc)) for b in bodies if b.group == 'ON_DUTY')))
        jobs = needs([b.bot(day) for b in bodies], step)
    return dict(hours=hours, start='%02d:%02d' % divmod(start, 60), walk_pct_h=walk, events=events, seed=seed,
                composition_pct=round(100 * ok_n / n, 2), terrain_run_pct=round(100 * terrain_run / n, 2),
                both_pct=round(100 * both / n, 2), break_minutes=dict(sorted(breaks.items(), key=lambda x: -x[1])),
                min_soc=round(low, 1), group_changes=swaps, log=log)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--start', default='07:00')
    ap.add_argument('--hours', type=float, default=12)
    ap.add_argument('--walk', type=float, default=41.0)
    ap.add_argument('--events', type=float, default=0.0)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--out')
    a = ap.parse_args()
    hh, mm = map(int, a.start.split(':'))
    res = run(a.hours, hh * 60 + mm, a.walk, a.events, a.seed)
    if a.out:
        with open(a.out, 'w') as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in res.items() if k != 'log'}, ensure_ascii=False))


if __name__ == '__main__':
    main()
