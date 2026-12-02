"""30 일 예행 하루 틀 입력기 (S30 day frame, 12/03).

정본 /home/jay/data/foothold/SCENARIO-MISSIONS-1202.md 의 하루 틀을 sim_daily_history 의 입력으로 만든다.

- 운영일 = 주간 시작 07:00 부터 다음 날 07:00 전. 주간조 07:00-19:00, 야간조 19:00-07:00.
- 지도 8 개의 정규 순찰 고리를 주 · 야 한 번씩 (승인 지도 표의 시각 · 지점).
- 교대 전 30 분 (06:30-07:00 · 18:30-19:00) 은 새 순찰 시작 보류 · 인계 (handovers).
- 출근 07:00-08:30 · 점심 11:45-13:00 은 혼잡 구간. 정규 순찰은 그 밖에 둔다.
- 혼잡 사건 8 개를 매 운영일 (06:45 배관 층은 다음 날 아침, 야간조 귀속).
- 방전 (battery) · 과열 (heat) 사건은 정규 순찰의 약 rate (기본 10 %), 로봇마다 같은 비율로 seed 에 따라 고른다.
- 로스터: shift_crew 규칙 (feat/shift-rotation-1203 tools/mission_seed/register_v3.py). 주간 조 K-02~K-08,
  야간 조 K-09~K-16, Go2 X (실기) 와 --exclude (지형 코스 전용 등) 는 뺀다. 로봇 행 JSON (GET /robots 의
  name · shift_crew · simulation) 을 주면 그 표지를 읽는다.

같은 입력 (seed · 끝 운영일 · 로스터 · rate) 이면 같은 틀 (digest 포함) 이 나온다.

쓰기: python -m apps.server.tools.s30_dayframe --seed 1203 --end-date 2026-12-01 --exclude <지형 코스 로봇> --out frame.json
"""
import argparse
import hashlib
import json
import random
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ZONE = ZoneInfo('Asia/Seoul')
DAYS = 30
DAY_START, NIGHT_START = '07:00', '19:00'   # 서버 OrgSettings.shift_change_times 기본 (shift-rotation 50a705e4)
HOLD_MIN = 30                              # 서버 shift_handover_min 기본
INCIDENT_RATE = .10
LIVE_ROBOTS = ('Go2 X',)                   # 실기는 예행 로스터에 넣지 않는다
# register_v3 DEFAULT_ROBOTS (F1~F7 -> K-02~K-08) · NIGHT_ROBOTS (F1~F8 -> K-09~K-16)
DAY_ROBOTS = tuple(f'K-{i:02d}' for i in range(2, 9))
NIGHT_ROBOTS = tuple(f'K-{i:02d}' for i in range(9, 17))
BUSY = (('출근', '07:00', '08:30'), ('점심', '11:45', '13:00'))

# 승인 지도 표 (정본 23-32 줄). key 는 sim_ui1_history.MAPS 의 key. 지점 (x, y, 이름). 후보는 주간 / 야간.
PATROLS = (
    ('factory-yard', '마당 교대 통로 순찰', ('09:00', '09:29'), ('19:00', '19:29'), ('K-06', 'K-08'), (
        (350, -284.5, '제어실 앞 도로'), (310, -284.5, '서쪽 도로 남단'), (310, -11, '서북 모서리'),
        (392.8571, -11, '북쪽 도로 동단'), (393.25, -49.75, '계기 통로 입구'), (392.8571, -80, '게이지 사진'),
        (394.25, -112.75, '계기 통로 남쪽 경유'), (392.8571, -209, '중간 도로 동단'), (310, -209, '중간 도로 서단'))),
    ('factory-inside', '공정동 교대 출입구 점검', ('09:30', '09:46'), ('19:30', '19:46'), (), (
        (4.75, -86, '서쪽 화물 승강기 앞'), (4.75, -117, '서쪽 벽과 동서 통로 2 교차'),
        (60, -117, '동서 통로 2와 남북 통로 1 교차'), (120, -117, '동서 통로 2와 남북 통로 2 교차'),
        (120, -58, '남북 통로 2와 동서 통로 1 교차'), (4.75, -58, '동서 통로 1과 서쪽 벽 교차'))),
    ('factory-roof', '지붕 강풍 후 배관 통로 점검', ('10:00', '10:18'), ('20:00', '20:18'), (), (
        (4.7, -59, '서쪽 길과 가운데 동서 길 교차'), (4.7, -4.7, '북서 교차'), (75, -4.7, '북쪽 길과 가운데 남북 길 교차'),
        (145.3, -4.7, '북동 교차'), (145.3, -59, '동쪽 길과 가운데 동서 길 교차'), (75, -59, '가운데 교차'))),
    ('tunnel-a', '공동구 A 케이블 순찰', ('10:30', '10:46'), ('20:30', '20:46'), ('K-04',), (
        (7.322, 12.786, 'E-1 아래'), (10.828, 13.006, 's01 출발'), (24.83, 13.786, '케이블 20 m'),
        (44.816, 14.775, '케이블 40 m'), (64.796, 15.719, '케이블 60 m'), (84.771, 16.666, '케이블 80 m'),
        (124.707, 18.67, '케이블 120 m'), (164.62, 20.944, '케이블 160 m'))),
    ('tunnel-b', '공동구 B 접속부·방화문 순찰', ('11:00', '11:17'), ('21:00', '21:17'), (), (
        (7.725, 13.133, '접속부 J-2'), (14.846, 15.614, 'E-2 아래'), (18.66, 16.891, 's07 출발'),
        (41.775, 23.85, '방화문 F-05 전력실 측'), (63.272, 29.091, '케이블 1260 m'), (83.055, 32.833, '케이블 1280 m'),
        (103.017, 35.524, '케이블 1300 m'), (123.057, 37.236, '케이블 1320 m'), (163.229, 38.223, '케이블 1360 m'))),
    ('overseas-ground', '서문 및 남서쪽 공정 순찰', ('13:15', '13:40'), ('21:30', '21:55'), (), (
        (340, -720, '서쪽 정문 안'), (310, -720, '서쪽 남북로와 정문 도로 교차'), (310, -890, '서쪽 남북로와 남쪽 동서로 교차'),
        (600, -890, '남쪽 동서로와 두 번째 남북로 교차'), (600, -720, '두 번째 남북로와 정문 도로 교차'),
        (458, -727, '공장 11 앞'))),
    ('overseas-pipes', '배관층 접근 구간 점검', ('14:00', '14:24'), ('22:00', '22:24'), (), (
        (323.75, -62.82, 'st-01a 위 쉼판'), (334, -62.82, '배관대 01 표지 맞은편 통로'), (458, -62.82, '배관대 01 통로 중앙'),
        (591.5, -62.82, 'ln-34·ln-35 접속 입구'), (592.25, -62.82, 'st-01b 위 쉼판'))),
    ('arena', '경기장 출발 구역 점검', ('14:30', '14:42'), ('22:30', '22:42'), ('K-07',), (
        (63.5, -83, '출발 자리'), (63.5, -79, '남쪽 바깥 통로'), (18.5, -79, '서쪽 통로 남단'),
        (18.5, -48.5, '서쪽 통로와 중간 횡단로 교차'), (41, -48.5, '평지 oa-27 북쪽 통로'),
        (78.5, -48.5, '중간 횡단로와 동쪽 세로 통로 교차'), (78.5, -79, '동쪽 세로 통로 남단'))),
)

# 혼잡 시간의 순찰 사건 (정본 67-76 줄): 지도, 시각, 다음 날, 조, 혼잡 이름, 사건, 사건 위치, 대기점, 대기 초, 이동, 못 지나가면.
CONGESTION = (
    ('factory-yard', '07:20', False, 'DAY', '출근', '통행 대기', (350, -284.5), (310, -284.5), 60,
     ((350, -284.5),), '대기 계속'),
    ('factory-inside', '11:55', False, 'DAY', '점심', '경로 막힘 → 우회', (60, -117), (4.75, -117), 60,
     ((4.75, -58), (120, -58), (120, -117)), '대기 계속'),
    ('factory-roof', '18:35', False, 'DAY', '저녁 교대 직전', '경로 막힘 → 우회', (145.3, -59), (4.7, -59), 60,
     ((4.7, -4.7), (75, -4.7), (145.3, -4.7)), '막힌 동쪽 교차부 다음 조 인계'),
    ('tunnel-a', '07:50', False, 'DAY', '출근', '통행 대기', (7.322, 12.786), (10.828, 13.006), 45,
     ((7.322, 12.786),), '대기 계속'),
    ('tunnel-b', '18:45', False, 'DAY', '저녁 교대 직전', '경로 막힘', (41.775, 23.85), (14.846, 15.614), 60,
     ((41.775, 23.85),), '마지막 도착 기록과 남은 지점 인계'),
    ('overseas-ground', '08:05', False, 'DAY', '출근', '통행 대기', (310, -720), (340, -720), 90,
     ((310, -720),), '대기 계속'),
    ('overseas-pipes', '06:45', True, 'NIGHT', '아침 교대 직전', '경로 막힘', (334, -62.82), (323.75, -62.82), 60,
     ((334, -62.82),), '쉼판 도착 기록과 남은 구간 주간조 인계'),
    ('arena', '12:35', False, 'DAY', '점심', '경로 막힘 → 우회', (18.5, -48.5), (63.5, -83), 60,
     ((63.5, -79), (78.5, -79), (78.5, -48.5), (41, -48.5)), '대기 계속'),
)


class FrameError(ValueError):
    pass


def world_of(key):
    """sim_ui1_history 의 세계 키 (s30_<key>/f1)."""
    return 's30_' + key.replace('-', '_') + '/f1'


def minutes(hhmm):
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def held(hhmm, hold_min=HOLD_MIN):
    """교대 시각 전 hold_min 분 안 (register_v3.held 와 같은 규칙)."""
    return any(0 < (minutes(t) - minutes(hhmm)) % 1440 <= hold_min for t in (DAY_START, NIGHT_START))


def busy_label(hhmm):
    return next((label for label, a, b in BUSY if minutes(a) <= minutes(hhmm) < minutes(b)), None)


def crews_from_rows(rows, exclude=()):
    """GET /robots 행 (name · shift_crew · simulation) -> {DAY: [...], NIGHT: [...]}. null · 실기 · 뺀 로봇은 빠진다."""
    out = {'DAY': [], 'NIGHT': []}
    for row in rows:
        crew = row.get('shift_crew')
        if crew in out and row.get('simulation', True) and row['name'] not in exclude and row['name'] not in LIVE_ROBOTS:
            out[crew].append(row['name'])
    return {crew: sorted(names) for crew, names in out.items()}


def default_crews(exclude=()):
    return {'DAY': [n for n in DAY_ROBOTS if n not in exclude], 'NIGHT': [n for n in NIGHT_ROBOTS if n not in exclude]}


def assign_maps(crews):
    """조마다 지도 8 개에 로봇을 하나씩. 정본 후보가 그 조에 있으면 먼저, 남은 지도는 표 순서로 이름 순 로봇.

    로봇이 지도보다 적으면 남은 지도는 맡은 지도가 가장 적은 로봇, 그 가운데 같은 현장 (큰 공장 · 공동구 · 해외)
    지도를 맡은 로봇, 그다음 이름 순으로 더 맡는다 (register_v3 spread_runs 처럼 같은 조 안에 나눠 담음.
    순찰 고리 시각이 겹치지 않아 한 로봇이 이어 돈다).
    """
    if set(crews['DAY']) & set(crews['NIGHT']):
        raise FrameError('a robot cannot belong to both crews')
    out = {}
    for index, crew in enumerate(('DAY', 'NIGHT')):
        robots = list(crews[crew])
        if not robots:
            raise FrameError(f'{crew}: the crew has no simulation robot')
        if set(robots) & set(LIVE_ROBOTS):
            raise FrameError('Go2 X is a live robot and cannot rehearse')
        free, plan = list(robots), {}
        for key, _, _, _, candidates, _ in PATROLS:
            preferred = candidates[index] if index < len(candidates) else None
            if preferred in free:
                plan[key] = preferred
                free.remove(preferred)
        for key, *_ in PATROLS:
            if key not in plan and free:
                plan[key] = free.pop(0)
        for key, *_ in PATROLS:
            if key not in plan:
                load = {robot: sum(v == robot for v in plan.values()) for robot in robots}
                site = {robot for k, robot in plan.items() if k.split('-')[0] == key.split('-')[0]}
                plan[key] = min(robots, key=lambda robot: (load[robot], robot not in site, robot))
        out[crew] = {key: plan[key] for key, *_ in PATROLS}
    return out


def stamp(day, hhmm):
    return datetime.combine(day, time(*divmod(minutes(hhmm), 60)), ZONE)


def check_frame_rules():
    """정규 순찰은 보류 · 혼잡 밖, 주간 순찰은 주간조 시간, 야간은 야간조 시간 (정본 48-61 줄)."""
    for key, name, day_slot, night_slot, *_ in PATROLS:
        for crew, (start, end) in (('DAY', day_slot), ('NIGHT', night_slot)):
            if held(start) or busy_label(start):
                raise FrameError(f'{name}: regular patrol starts inside a hold or busy window')
            inside = minutes(DAY_START) <= minutes(start) < minutes(NIGHT_START)
            if inside != (crew == 'DAY') or minutes(end) <= minutes(start):
                raise FrameError(f'{name}: {crew} patrol is outside its shift')


def build(seed, end_day, *, crews=None, exclude=(), rate=INCIDENT_RATE, days=DAYS):
    """30 운영일 하루 틀. end_day 는 마지막 운영일 (그날 07:00 - 다음 날 07:00)."""
    check_frame_rules()
    if not 0 <= rate <= .5:
        raise FrameError('incident rate must be between 0 and 0.5')
    crews = crews or default_crews(exclude)
    roster = assign_maps(crews)
    first = end_day - timedelta(days=days - 1)
    routes = {key: (name, day_slot, night_slot, points) for key, name, day_slot, night_slot, _, points in PATROLS}
    runs = []
    for offset in range(days):
        day = first + timedelta(days=offset)
        for key, (name, day_slot, night_slot, points) in routes.items():
            for crew, (start, end) in (('DAY', day_slot), ('NIGHT', night_slot)):
                runs.append(dict(id=f'{day}:{key}:{crew}:patrol', day=str(day), map=key, world=world_of(key),
                    crew=crew, robot=roster[crew][key], kind='patrol', drill='routine',
                    start=stamp(day, start).isoformat(), end=stamp(day, end).isoformat(), scenario=name,
                    busy_label=None, waypoints=[dict(x=x, y=y, name=label) for x, y, label in points]))
        for key, at, next_day, crew, label, event, where, wait_at, wait_s, route, otherwise in CONGESTION:
            when = stamp(day + timedelta(days=int(next_day)), at)
            runs.append(dict(id=f'{day}:{key}:{crew}:congestion', day=str(day), map=key, world=world_of(key),
                crew=crew, robot=roster[crew][key], kind='congestion', drill=f'{label} · {event}',
                start=when.isoformat(), end=(when + timedelta(minutes=10)).isoformat(),
                scenario=f'{routes[key][0]} · {event}', busy_label=label, held=held(at),
                waypoints=[dict(x=wait_at[0], y=wait_at[1], name='대기점', wait_s=wait_s)]
                          + [dict(x=x, y=y, name='이동') for x, y in route],
                event=dict(kind=event, at=list(where), wait_s=wait_s, otherwise=otherwise)))
    # 방전 · 과열: 로봇 · 지도마다 그 정규 순찰의 rate 만큼 (적어도 한 번), 번갈아 battery · heat.
    # 지도마다 두는 까닭: sim_ui1_history.select_clips 가 세계마다 로봇마다 사건 하나를 요구한다.
    rng = random.Random(f'{seed}:incidents')
    patrols = {}
    for index, run in enumerate(runs):
        if run['kind'] == 'patrol':
            patrols.setdefault((run['robot'], run['map']), []).append(index)
    turn = 0
    for pair in sorted(patrols):
        owned = patrols[pair]
        count = min(len(owned), max(1, round(rate * len(owned)))) if rate else 0
        for index in sorted(rng.sample(owned, count)):
            runs[index]['drill'] = ('battery', 'heat')[turn % 2]
            turn += 1
    runs.sort(key=lambda run: (run['start'], run['map'], run['crew']))
    handovers = []
    for offset in range(days):
        day = first + timedelta(days=offset)
        for outgoing, incoming, at, change in (('DAY', 'NIGHT', day, NIGHT_START),
                                               ('NIGHT', 'DAY', day + timedelta(days=1), DAY_START)):
            begin = stamp(at, change) - timedelta(minutes=HOLD_MIN)
            handovers.append(dict(day=str(day), hold_from=begin.isoformat(), change_at=stamp(at, change).isoformat(),
                                  outgoing=outgoing, incoming=incoming, robots=sorted(set(roster[outgoing].values()))))
    frame = dict(version=1, seed=seed, first_day=str(first), end_day=str(end_day), days=days, incident_rate=rate,
                 shift=dict(day_start=DAY_START, night_start=NIGHT_START, hold_min=HOLD_MIN),
                 busy=[dict(label=label, start=a, end=b) for label, a, b in BUSY],
                 excluded=sorted(set(exclude) | set(LIVE_ROBOTS)), roster=roster, runs=runs, handovers=handovers)
    frame['digest'] = digest(frame)
    return frame


def digest(frame):
    body = {key: value for key, value in frame.items() if key != 'digest'}
    return hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def load(path):
    frame = json.loads(Path(path).read_text(encoding='utf-8'))
    if frame.get('version') != 1 or frame.get('digest') != digest(frame):
        raise FrameError('the day frame was edited after it was built; rebuild it from the same inputs')
    return frame


def robots_for(frame, world_key):
    """그 세계에 나오는 로봇 이름 (주간 조 먼저, 이름 순)."""
    rows = [run for run in frame['runs'] if run['world'] == world_key]
    return sorted({run['robot'] for run in rows}, key=lambda name: (
        next(run['crew'] for run in rows if run['robot'] == name) != 'DAY', name))


def calendar(frame, world_key, ids):
    """sim_daily_history.prepare_plan 의 dates 와 같은 모양: (운영일, [(robot_id, start, busy_label, drill, extra)]).

    ids: 로봇 이름 -> UUID. drill 은 routine · battery · heat 또는 혼잡 사건 이름 (extra.condition 이 참).
    """
    by_day = {}
    for run in frame['runs']:
        if run['world'] != world_key:
            continue
        if run['robot'] not in ids:
            raise FrameError(f"{run['robot']}: the frame robot is not in the rehearsal roster")
        congestion = run['kind'] == 'congestion'
        extra = dict(key=run['id'].split(':', 1)[1], purpose=run['scenario'], condition=congestion,
                     busy_windows=[f"{b['start']}–{b['end']}" for b in frame['busy'] if b['label'] == run['busy_label']])
        by_day.setdefault(run['day'], []).append(
            (ids[run['robot']], datetime.fromisoformat(run['start']), run['busy_label'], run['drill'], extra))
    for day in sorted(by_day):
        yield date.fromisoformat(day), sorted(by_day[day], key=lambda item: item[1])


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--seed', type=int, required=True)
    parser.add_argument('--end-date', type=date.fromisoformat, required=True, help='마지막 운영일 (KST, 07:00 시작)')
    parser.add_argument('--exclude', nargs='*', default=[], help='로스터에서 뺄 로봇 이름 (지형 코스 전용 등)')
    parser.add_argument('--robots', type=Path, help='GET /robots 행 JSON (name · shift_crew · simulation). 없으면 register_v3 기본 조')
    parser.add_argument('--rate', type=float, default=INCIDENT_RATE, help='방전 · 과열 사건 비율 (기본 0.10)')
    parser.add_argument('--out', type=Path, required=True)
    a = parser.parse_args(argv)
    try:
        crews = None
        if a.robots:
            rows = json.loads(a.robots.read_text(encoding='utf-8'))
            crews = crews_from_rows(rows.get('items', rows) if isinstance(rows, dict) else rows, set(a.exclude))
        frame = build(a.seed, a.end_date, crews=crews, exclude=a.exclude, rate=a.rate)
    except FrameError as error:
        parser.error(str(error))
    a.out.write_text(json.dumps(frame, ensure_ascii=False, indent=1), encoding='utf-8')
    kinds = {}
    for run in frame['runs']:
        kinds[run['drill'] if run['kind'] == 'patrol' else 'congestion'] = kinds.get(
            run['drill'] if run['kind'] == 'patrol' else 'congestion', 0) + 1
    print(json.dumps(dict(out=str(a.out), digest=frame['digest'], runs=len(frame['runs']), kinds=kinds,
                          roster=frame['roster']), ensure_ascii=False))


if __name__ == '__main__':
    main()
