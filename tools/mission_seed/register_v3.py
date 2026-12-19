#!/usr/bin/env python3
"""임무 설계 3 차 (12/02) 등록: 충전 자리 · 임무 (할 일) · 시나리오 · 배정 · 하루 일정을 서버 API 로 넣는다.

입력은 설계가 만든 plan-v3.json (map-missions-1202/design/src3/export_v3.py). 표준 라이브러리만 쓴다.

  멱등   같은 이름의 임무 · 시나리오가 같은 내용이면 그대로 쓰고, 내용이 다르면 새 판 (PUT).
         배정은 (로봇, 시나리오, 판) 이 이미 있으면 그대로, 일정 칸은 메모 표지 「mission-v3 <임무> <시각> <로봇>」 이 있으면 건너뜀.
  하루 틀 두 조 (기본) 는 설계 시각을 정본 창 (WINDOWS) 에 다시 담는다. 창에 못 든 회차는 ledger dropped 에 남긴다.
  되돌리기  실행마다 ledger (JSON) 를 남긴다. --rollback <ledger> 는 만든 일정 칸 · 배정을 지우고, 만든 임무 · 시나리오를
         보관 (DELETE), 고친 것은 앞 판 내용으로 다시 PUT, 충전 자리는 앞 값으로 되돌린다.
         도는 회차가 쓰는 시나리오 · 임무 (409 RESOURCE_IN_USE) 는 남기고 이름을 알린 뒤 종료 코드 3. 회차가 끝난 뒤 같은 ledger 로 다시.
  계정   FH_SEED_USER · FH_SEED_PASSWORD (환경 변수) 또는 --account-file (KEY=VALUE 줄). 값은 어디에도 찍지 않는다.
  사건   서버에 「계획된 사건」 을 넣는 길이 없다. 가스 경보만 GAS_MEASURE.alert_rate 로 실행기가 만든다.
         --alert 'F-H:1:1.0' 은 격리 사본 시연용 (그 임무 n 번째 가스 노드의 경보 사례 확률을 바꿈). 운영에는 쓰지 않는다.

예:
  FH_SEED_USER=... FH_SEED_PASSWORD=... python3 tools/mission_seed/register_v3.py --api http://127.0.0.1:8894 \
      --plan plan-v3.json --day 2026-12-03 --ledger ledger.json [--dry-run]
  python3 tools/mission_seed/register_v3.py --api ... --rollback ledger.json
"""
import argparse
import hashlib
import json
import uuid
import math
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

TAG = 'mission-v3'
PASS_NAME = 'v3 지나가기 (할 일 없음)'
DEFAULT_ROBOTS = {f'F{i}': f'K-{i + 1:02d}' for i in range(1, 8)}   # F1 -> K-02 ... F7 -> K-08
# F8 은 로봇 하나에 묶지 않고 근무조 K-02~K-08 에 나눠 담는다 (12/03 결정: K-09 는 대기조).
# --robot-map F8=<로봇> 을 주면 예전처럼 한 로봇에 묶는다.
SPREAD = ('F8',)
SPREAD_GAP_MIN = 10   # 나눠 담을 때 그 로봇의 앞뒤 일정과 띄우는 분
# 두 조 (팀장 12/03 03:46 「근무조, 대기조 번갈아가면서」): 주간 시각에 시작하는 회차는 주간 조 (DEFAULT_ROBOTS),
# 야간 시각은 야간 조. 야간 조는 대기조 K-09~K-16 이 F1~F8 을 하나씩 맡는다. 서버가 shift_change_times 에 조를 바꾼다.
NIGHT_ROBOTS = {f'F{i}': f'K-{i + 8:02d}' for i in range(1, 9)}   # F1 -> K-09 ... F8 -> K-16
SHIFT_TIMES = '07:00,19:00'   # 서버 OrgSettings.shift_change_times 기본 · 정본 SCENARIO-MISSIONS-1202 주간 07:00–19:00
HOLD_MIN = 30   # 교대 전 새 순찰 시작 보류 (정본 06:30–07:00 · 18:30–19:00, 서버 shift_handover_min)
# 정본 하루 틀 (SCENARIO-MISSIONS-1202 「30일 예행의 하루 일정」, 팀장 12/03 04:31): 정규 순찰은 오전 09:00–11:17 ·
# 오후 13:15–14:42 · 야간 19:00–22:42 안에서만 시작하고 끝난다. 06:30–09:00 · 11:45–13:00 · 18:30–19:00 보류 구간과
# 22:42–다음 날 06:30 지연분 처리 구간에는 칸을 만들지 않는다. 설계 시각은 버리고 조의 로봇에 차례로 다시 담는다.
WINDOWS = {'DAY': (('09:00', '11:17'), ('13:15', '14:42')), 'NIGHT': (('19:00', '22:42'),)}

# 혼잡 시간의 순찰 사건 (정본 65-78 줄). 30 일 예행 하루 틀 (feat/s30-dayframe-1203 s30_dayframe.CONGESTION) 과 같은 줄:
# s30 지도, 시각, 다음 날, 조, 혼잡 이름, 사건, 사건 위치, 대기점, 대기 초, 이동, 못 지나가면.
# v3 는 칸을 만들지 않고 표지만 남긴다: 그 지도 시나리오 notes 의 예행 입력 한 줄 + ledger drills (s30 회차 모양).
# 실제 주행은 30 일 예행 (sim_ui1_history --day-frame) 이 같은 모양으로 한다.
DRILLS = (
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
# v3 설계 지도 key -> s30 지도 (경기장은 v3 에 없음: 표지는 ledger 에만)
V3_MAP = {'f1': 'factory-yard', 'f2': 'factory-inside', 'f3': 'factory-roof', 't1': 'tunnel-a', 't2': 'tunnel-b',
          'p1': 'overseas-ground', 'p2': 'overseas-pipes'}


def _xy(p):
    return f'({p[0]:g}, {p[1]:g})'


def drill_note(row):
    """시나리오 notes 의 예행 입력 한 줄 (정본 78 줄: 사건 종류 · 모의 발생 시각 · 예정 대응)."""
    _, at, next_day, crew, label, event, where, wait_at, wait_s, route, otherwise = row
    return (f"예행 {'다음 날 ' if next_day else ''}{at} {label} · {event} · 사건 위치 {_xy(where)} · "
            f"대기점 {_xy(wait_at)} {wait_s}초 · 확인 뒤 {' → '.join(map(_xy, route))} 도착 기록 · 안 되면 {otherwise}")


def drills(day, tz):
    """운영일 day (07:00 시작) 의 사건 표지 8 개. 모양은 s30_dayframe 회차 (kind congestion) 에서 robot · world 를 뺀 것."""
    out = []
    for row in DRILLS:
        key, at, next_day, crew, label, event, where, wait_at, wait_s, route, otherwise = row
        d = day + timedelta(days=int(next_day))
        when = datetime(d.year, d.month, d.day, int(at[:2]), int(at[3:]), tzinfo=tz)
        out.append(dict(id=f'{day}:{key}:{crew}:congestion', day=str(day), map=key,
                        v3_map=next((k for k, v in V3_MAP.items() if v == key), None), crew=crew, kind='congestion',
                        drill=f'{label} · {event}', start=when.isoformat(), end=(when + timedelta(minutes=10)).isoformat(),
                        busy_label=label, held=held(at, SHIFT_TIMES.split(',')),
                        waypoints=[dict(x=wait_at[0], y=wait_at[1], name='대기점', wait_s=wait_s)]
                                  + [dict(x=x, y=y, name='이동') for x, y in route],
                        event=dict(kind=event, at=list(where), wait_s=wait_s, otherwise=otherwise), note=drill_note(row)))
    return out


class ApiError(Exception):
    def __init__(self, status, code, text):
        super().__init__(text)
        self.status, self.code = status, code


class Api:
    def __init__(self, base, dry=False):
        self.base, self.dry, self.token = base.rstrip('/'), dry, None

    def call(self, method, path, body=None, params=None, write=False, headers=None):
        if write and self.dry:
            return None
        url = self.base + path + ('?' + urllib.parse.urlencode(params) if params else '')
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header('Content-Type', 'application/json')
        if self.token:
            req.add_header('Authorization', 'Bearer ' + self.token)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors='replace')[:400]
            try:
                code = json.loads(detail)['error']['code']
            except Exception:
                code = None
            raise ApiError(e.code, code, f'{method} {path} -> {e.code} {detail}') from None

    def login(self, user, password):
        out = self.call('POST', '/api/v1/auth/login', dict(username=user, password=password, client='app',
                                                           device_label='mission-v3 seed'))
        self.token = out['access_token']

    def all(self, path, params=None):
        items, cursor = [], None
        while True:
            p = dict(params or {}, limit=100)
            if cursor:
                p['cursor'] = cursor
            page = self.call('GET', path, params=p)
            items += page['items']
            cursor = page.get('next_cursor')
            if not cursor:
                return items


def credentials(args):
    env = dict(os.environ)
    if args.account_file:
        for line in open(args.account_file, encoding='utf-8'):
            if '=' in line and not line.lstrip().startswith('#'):
                k, v = line.strip().split('=', 1)
                env.setdefault(k, v.strip().strip('"\''))
    user, password = env.get('FH_SEED_USER') or env.get('ISO_USER'), env.get('FH_SEED_PASSWORD') or env.get('ISO_PASSWORD')
    if not user or not password:
        raise SystemExit('계정이 없습니다: FH_SEED_USER · FH_SEED_PASSWORD 또는 --account-file')
    return user, password


def floors(api):
    out = []
    for site in api.call('GET', '/api/v1/sites')['items']:
        for b in site.get('buildings', []):
            for f in b.get('floors', []):
                out.append(dict(site=site['name'], building=b['name'], **f))
    return out


def resolve_version(api, fl, prefix):
    for f in fl:
        if (f.get('approved_version_id') or '').startswith(prefix):
            return f['id'], f['approved_version_id'], True
    for f in fl:
        for v in api.call('GET', f'/api/v1/floors/{f["id"]}/map-versions')['items']:
            if v['id'].startswith(prefix):
                return f['id'], v['id'], False
    return None, None, False


SHORT = dict(PHOTO='사진', WAIT='대기', OPERATOR_CONFIRM='확인', SENSOR_LOG='기록', GAIT_SWITCH='모드', GAS_MEASURE='가스')


def job_name(steps):
    """같은 단계 = 같은 임무 (할 일). 이름 = 단계 요약 + 내용 해시 6 자리라 다시 돌려도 같은 이름."""
    text = ' · '.join(SHORT.get(st['action'], st['action']) + (f" {st['params'].get('gait') or st['params'].get('spot') or st['params'].get('device') or ''}".rstrip()
                                                               if st['action'] in ('GAIT_SWITCH', 'GAS_MEASURE', 'SENSOR_LOG') else '') for st in steps)
    digest = hashlib.sha1(json.dumps(steps, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:6]
    return f'v3 {text}'[:118] + f' · {digest}'


def yaw_to(a, b):
    return math.atan2(b[1] - a[1], b[0] - a[0]) if a != b else 0.


def covers(have, want):
    """서버 값 have 가 보낸 값 want 를 담는가 (서버가 채운 기본값 · 응답 전용 칸은 무시, 실수는 1e-6)."""
    if isinstance(want, dict):
        return isinstance(have, dict) and all(covers(have.get(k), v) for k, v in want.items())
    if isinstance(want, list):
        return isinstance(have, list) and len(have) == len(want) and all(covers(h, w) for h, w in zip(have, want))
    if isinstance(want, float) or isinstance(have, float):
        return isinstance(have, (int, float)) and abs(have - want) < 1e-6
    return have == want


def _day_min(hhmm):   # 설계 하루 (06:00 시작) 안의 분
    hh, mm = map(int, hhmm.split(':'))
    return ((hh - 6) % 24) * 60 + mm


def crew_of(hhmm, times):
    """'DAY' if the run starts within [주간 시작, 야간 시작) on the wall clock, else 'NIGHT'."""
    day, night = times
    return 'DAY' if day <= hhmm < night else 'NIGHT'


def held(hhmm, times, minutes=HOLD_MIN):
    """True if the run starts in the hold before a change (정본 「새 순찰 시작 보류」): no slot is made."""
    m = int(hhmm[:2]) * 60 + int(hhmm[3:])
    return any(0 < (int(t[:2]) * 60 + int(t[3:]) - m) % 1440 <= minutes for t in times)


def crew_maps(day_map, night_map, exclude):
    """robot maps of the two crews with excluded robot names dropped (their runs are spread instead)."""
    return ({k: v for k, v in day_map.items() if v not in exclude},
            {k: v for k, v in night_map.items() if v not in exclude})


def spread_runs(runs, robot_map, spread=SPREAD):
    """robot_map 에 없는 설계 로봇 (SPREAD) 의 회차를 지도에 있는 로봇들에 나눈다.

    회차마다 앞뒤 SPREAD_GAP_MIN 분 안에 겹치는 일정이 없는 로봇 가운데, 그때까지 맡은 분이 가장 적은 로봇 순으로
    후보를 돌려준다 (같으면 설계 이름 순). 입력이 같으면 결과도 같다 (멱등). 반환: {id(run): [설계 로봇, ...]}
    """
    hosts = sorted({r['robot'] for r in runs if r['robot'] in robot_map})
    busy = {h: [] for h in hosts}
    for r in runs:
        if r['robot'] in busy:
            s = _day_min(r['start']); busy[r['robot']].append((s, s + r['dur_min']))
    load = {h: sum(e - s for s, e in busy[h]) for h in hosts}
    out = {}
    for r in sorted((r for r in runs if r['robot'] not in robot_map and r['robot'] in spread),
                    key=lambda r: (_day_min(r['start']), r['mission'])):
        s = _day_min(r['start']); e = s + r['dur_min']
        free = [h for h in hosts if all(e + SPREAD_GAP_MIN <= a or s >= b + SPREAD_GAP_MIN for a, b in busy[h])]
        free.sort(key=lambda h: (load[h], h))
        out[id(r)] = free
        if free:
            busy[free[0]].append((s, e)); load[free[0]] += e - s
    return out


def _clock(hhmm):
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def retime(runs, robot_map, windows, gap=SPREAD_GAP_MIN):
    """한 조의 회차를 정본 창 (windows) 안에 다시 담는다.

    설계 시각 순서대로 회차마다 그 조 로봇 (robot_map 의 설계 이름) 가운데 가장 일찍 시작할 수 있는 로봇에 넣는다
    (같으면 맡은 분이 적은 로봇 · 설계 이름 순). 한 로봇의 앞 회차와 gap 분을 띄우고, 회차는 창이 끝나기 전에 끝나야
    한다. 어느 창에도 들지 않는 회차는 빠진다. 입력이 같으면 결과도 같다.
    반환: (placed [(run, 설계 로봇, 'HH:MM')], dropped [run])
    """
    hosts = sorted(robot_map)
    free = {h: None for h in hosts}   # 그 로봇이 다음 회차를 시작할 수 있는 분 (None = 아직 없음)
    load = {h: 0 for h in hosts}
    spans = [(_clock(a), _clock(b)) for a, b in windows]
    placed, dropped = [], []
    for r in sorted(runs, key=lambda r: (_day_min(r['start']), r['mission'], r['robot'])):
        need = math.ceil(r['dur_min'])
        best = None
        for h in hosts:
            for a, b in spans:
                s = a if free[h] is None else max(a, free[h])
                if s + need <= b:
                    if best is None or (s, load[h], h) < best[:3]:
                        best = (s, load[h], h)
                    break
        if best is None:
            dropped.append(r)
            continue
        s, _, h = best
        free[h], load[h] = s + need + gap, load[h] + need
        placed.append((r, h, f'{s // 60:02d}:{s % 60:02d}'))
    return placed, dropped


def upsert(api, kind, existing, name, body, ledger):
    """kind = 'missions' | 'scenarios'. returns (id, version)"""
    row = existing.get(name)
    if row is not None:
        if covers({k: row.get(k) for k in body}, body):
            return row['id'], row['latest_version']
        out = api.call('PUT', f'/api/v1/{kind}/{row["id"]}', body, write=True, headers={'If-Match': f'"{row["version"]}"'})
        ledger['updated'].append(dict(kind=kind, id=row['id'], previous={k: row[k] for k in body}))
        if out is None:
            return row['id'], row['latest_version'] + 1
        existing[name] = out
        return out['id'], out['latest_version']
    out = api.call('POST', f'/api/v1/{kind}', body, write=True)
    if out is None:
        fake = f'dry-{kind}-{len(existing)}'
        existing[name] = dict(id=fake, latest_version=1, version=1, **body)
        ledger['created'].append(dict(kind=kind, id=fake, name=name))
        return fake, 1
    ledger['created'].append(dict(kind=kind, id=out['id'], name=name))
    existing[name] = out
    return out['id'], out['latest_version']


def apply_alerts(plan, alerts):
    for spec in alerts or []:
        mid, nth, rate = spec.split(':')
        n = 0
        for m in plan['maps']:
            for ms in m['missions']:
                if ms['id'] != mid:
                    continue
                for pt in ms['points']:
                    for st in pt['steps']:
                        if st['action'] == 'GAS_MEASURE':
                            n += 1
                            if n == int(nth):
                                st['params']['alert_rate'] = float(rate)


def charge(api, ledger, r, dock, docks, used, floor_id, version_id):
    """충전 자리: 로봇마다 그 충전소의 자리 하나씩 (설계 robots · docks.poses)."""
    k = used.get(dock, 0); used[dock] = k + 1
    x, y = docks[dock]['poses'][k % len(docks[dock]['poses'])]
    pose = dict(floor_id=floor_id, map_version_id=version_id, x=float(x), y=float(y), yaw=0.)
    current = api.call('GET', f'/api/v1/robots/{r["id"]}').get('charge_pose')
    if current and all(abs(current.get(f, 0) - pose[f]) < 1e-6 for f in ('x', 'y')) and current.get('map_version_id') == version_id:
        return
    api.call('PATCH', f'/api/v1/robots/{r["id"]}', dict(charge_pose=pose), write=True)
    ledger['charge'].append(dict(robot_id=r['id'], robot=r['name'], previous=current, new=pose))


def set_crews(api, robots, maps, exclude, ledger):
    """로봇 shift_crew 를 조에 맞춘다 (DAY · NIGHT, 뺀 로봇은 null). 앞 값은 ledger crews 에 남겨 되돌린다."""
    want = {name: crew for crew, cmap in maps.items() for name in cmap.values()}
    want.update({name: None for name in exclude})
    for name, crew in sorted(want.items()):
        r = robots.get(name)
        if r is None or (crew is not None and not r.get('simulation')):
            ledger['skipped'].append(dict(robot=name, why='조를 정할 시뮬 로봇이 아님'))
            continue
        if r.get('shift_crew') == crew:
            continue
        api.call('PATCH', f'/api/v1/robots/{r["id"]}', dict(shift_crew=crew), write=True)
        ledger.setdefault('crews', []).append(dict(robot_id=r['id'], robot=name, previous=r.get('shift_crew'), new=crew))


def same_slot(s, robot_ids, sid, sv, start, end):
    """GET /schedule 칸이 계획한 v3 칸과 로봇 · 시나리오 · 판 · 시작 · 끝까지 같은가."""
    return (str(s.get('robot_id')) in robot_ids and str(s.get('scenario_id')) == str(sid)
            and s.get('scenario_version') == sv and datetime.fromisoformat(s['start']) == start
            and datetime.fromisoformat(s['end']) == end)


def register(args):
    plan = json.load(open(args.plan, encoding='utf-8'))
    apply_alerts(plan, args.alert)
    api = Api(args.api, args.dry_run)
    api.login(*credentials(args))
    ledger = dict(tag=TAG, api=args.api, at=datetime.now().isoformat(timespec='seconds'), dry_run=args.dry_run,
                  created=[], updated=[], charge=[], crews=[], assignments=[], slots=[], skipped=[], conflicts=[])
    try:
        _register(api, args, plan, ledger)
    finally:   # 중간에 멈춰도 그때까지 쓴 것은 ledger 에 남아 되돌릴 수 있다
        if args.ledger:
            with open(args.ledger, 'w', encoding='utf-8') as f:
                json.dump(ledger, f, ensure_ascii=False, indent=1)
    print(json.dumps(dict(created=len(ledger['created']), updated=len(ledger['updated']), charge=len(ledger['charge']),
                          assignments=len(ledger['assignments']), slots=len(ledger['slots']),
                          marked=len(ledger.get('marked', [])), conflicts=len(ledger['conflicts']),
                          spread=len(ledger.get('spread', [])), crews=len(ledger['crews']), held=len(ledger.get('held', [])),
                          dropped=len(ledger.get('dropped', [])), drills=len(ledger.get('drills', [])),
                          by_robot=ledger.get('by_robot'),
                          skipped=ledger['skipped'], maps=ledger.get('summary'), dry_run=args.dry_run), ensure_ascii=False))


def _register(api, args, plan, ledger):
    fl = floors(api)
    missions = {m['name']: m for m in api.all('/api/v1/missions')}
    scenarios = {s['name']: s for s in api.all('/api/v1/scenarios')}
    robots = ({r['name']: r for r in api.all('/api/v1/robots', params=dict(scope='all'))}
              if args.day or args.set_crews else {})
    times = args.shift_times.split(',')
    day_map = dict(DEFAULT_ROBOTS, **dict(x.split('=') for x in (args.robot_map or [])))
    night_map = day_map if args.single_crew else dict(NIGHT_ROBOTS, **dict(x.split('=') for x in (args.night_robot_map or [])))
    exclude = set(args.exclude or [])
    maps = dict(zip(('DAY', 'NIGHT'), crew_maps(day_map, night_map, exclude)))
    crew_for = (lambda hhmm: 'DAY') if args.single_crew else (lambda hhmm: crew_of(hhmm, times))
    windows = dict(WINDOWS)
    for spec in args.windows or []:   # 'DAY=09:00-11:17,13:15-14:42'
        crew, spans = spec.split('=', 1)
        windows[crew] = tuple(tuple(x.split('-')) for x in spans.split(','))
    if args.set_crews and robots:
        set_crews(api, robots, maps, exclude, ledger)
    keys = set(args.maps.split(',')) if args.maps else None
    pass_id, pass_v = upsert(api, 'missions', missions, PASS_NAME, dict(name=PASS_NAME, steps=[]), ledger)
    tz = ZoneInfo(args.tz)
    summary = []
    for m in plan['maps']:
        if keys and m['key'] not in keys:
            continue
        floor_id, version_id, approved = resolve_version(api, fl, m['version_prefix'])
        if floor_id is None:
            ledger['skipped'].append(dict(map=m['key'], why=f'지도 판 {m["version_prefix"]} 를 찾지 못함'))
            continue
        if not approved:
            ledger['skipped'].append(dict(map=m['key'], why=f'{m["version_prefix"]} 가 승인 판이 아님 (그 판 좌표로 등록)'))
        scen = {}
        for ms in m['missions']:
            wps = []
            pts = ms['points']
            for i, pt in enumerate(pts):
                if pt['steps']:
                    name = job_name(pt['steps'])
                    mid, mv = upsert(api, 'missions', missions, name, dict(name=name, steps=pt['steps']), ledger)
                else:
                    mid, mv = pass_id, pass_v
                nxt = pts[i + 1]['xy'] if i + 1 < len(pts) else pt['xy']
                wp = dict(floor_id=floor_id, map_version_id=version_id, x=float(pt['xy'][0]), y=float(pt['xy'][1]),
                          yaw=round(yaw_to(pt['xy'], nxt), 4), mission_id=mid, mission_version=mv)
                if pt['label']:
                    wp['name'] = pt['label'][:60]
                wps.append(wp)
            notes = f'{TAG} · {ms["kind"]} · {ms["length_m"]} m · {ms["dur_min"]} 분 (설계 3 차)'
            if not args.single_crew:   # 정본 혼잡 사건 표지 (그 지도 것 하나)
                notes += ''.join(' · ' + drill_note(row) for row in DRILLS if row[0] == V3_MAP.get(m['key']))
            body = dict(name=ms['name'][:128], waypoints=wps, finish=dict(mode='STAY'), notes=notes)
            scen[ms['id']] = upsert(api, 'scenarios', scenarios, body['name'], body, ledger)
        summary.append((m['key'], len(m['missions'])))
        if not args.day or m['key'] not in (args.schedule_maps or 'f1').split(','):
            continue
        # 충전 자리: 로봇마다 그 충전소의 자리 하나씩 (설계 robots · docks.poses)
        used = {}
        docks = {d['id']: d for d in m['docks']}
        placed = set()   # 두 조가 같은 충전소를 쓰면 자리를 이어서 나눈다 (한 로봇에 한 번)
        for cmap in maps.values():
            for design, dock in sorted(m['robots'].items()):
                if design not in cmap or cmap[design] in placed:
                    continue   # 나눠 담는 설계 로봇 · 뺀 로봇: 충전 자리는 맡은 로봇 것을 쓴다
                placed.add(cmap[design])
                r = robots.get(cmap[design])
                if r is None:
                    ledger['skipped'].append(dict(map=m['key'], why=f'로봇 {cmap[design]} ({design}) 없음'))
                    continue
                charge(api, ledger, r, dock, docks, used, floor_id, version_id)
        # 배정 · 일정
        assigned = {(a['robot_id'], a['scenario_id'], a['scenario_version']): a for a in
                    api.all('/api/v1/assignments', params=dict(status='ACTIVE'))}
        day0 = date.fromisoformat(args.day)
        if not args.single_crew:   # 표지만: 칸 · 주행 없음 (30 일 예행이 같은 모양으로 돈다)
            ledger['drills'] = drills(day0, tz)
        existing, made = {}, set()   # memo -> 그 메모의 칸들 · 이번에 만든 메모
        for d in (day0, day0 + timedelta(days=1)):
            for s in api.call('GET', '/api/v1/schedule', params=dict(day=d.isoformat(), tz=args.tz))['slots']:
                if s.get('memo', '').startswith(TAG) and s['id'] not in {x['id'] for x in existing.get(s['memo'], [])}:
                    existing.setdefault(s['memo'], []).append(s)
        crews = {c: [r for r in m['runs'] if crew_for(r['start']) == c] for c in maps}
        spread, todo = {}, []
        if args.single_crew:   # 예전 한 조: 설계 시각 그대로, F8 만 나눠 담음
            for c, cmap in maps.items():
                spread.update(spread_runs(crews[c], cmap, spread={r['robot'] for r in crews[c]} - set(cmap)))
            todo = [(run, None, run['start']) for run in m['runs']]
        else:   # 두 조: 정본 하루 틀 창에 다시 담는다 (설계 시각의 조를 따름)
            for c, cmap in maps.items():
                placed, dropped = retime(crews[c], cmap, windows[c])
                todo += [(run, cmap[h], at) for run, h, at in placed]
                ledger.setdefault('dropped', []).extend(
                    dict(map=m['key'], crew=c, mission=r['mission'], design_start=r['start'], dur_min=r['dur_min'])
                    for r in dropped)
        for run, name, at in todo:
            memo = f"{TAG} {run['mission']} {at}" + (f' {name}' if name else '')
            if memo in made:
                continue
            if name is not None:
                cands = [robots[name]] if name in robots else []
                if not cands:
                    ledger['skipped'].append(dict(map=m['key'], why=f'{memo}: 로봇 {name} 없음'))
                    continue
            else:
                robot_map = maps[crew_for(run['start'])]
                designs = spread.get(id(run), [run['robot']])
                cands = [robots[robot_map[x]] for x in designs if robot_map.get(x) in robots]
            sid, sv = scen[run['mission']]
            hh, mm = map(int, at.split(':'))
            # 운영일 = 주간 시작 (07:00) 부터 다음 날 주간 시작 전 (정본). 예전 한 조는 06:00 기준 그대로.
            d = day0 + timedelta(days=1 if (hh < 6 if args.single_crew else at < times[0]) else 0)
            start = datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz)
            end = start + timedelta(minutes=math.ceil(run['dur_min']))
            # 이미 넣은 칸은 메모만이 아니라 계획 값 (로봇 · 시나리오 · 판 · 시작 · 끝) 이 모두 같은 칸만 (12/03 5 차 반려 3):
            # 메모가 같은 일반 일정은 v3 칸이 아니다. 그 칸에 표지를 붙이지도, 그 칸 때문에 계획 칸을 건너뛰지도 않는다.
            mine = [s for s in existing.get(memo, []) if same_slot(s, {str(r['id']) for r in cands}, sid, sv, start, end)]
            if mine:          # 이미 넣은 칸: 배정도 만들지 않는다
                # 이주 전에 만든 칸 (duty false) 은 관리자 전용 표지 길로 제자리에서 근무조 순찰로 고친다 (12/03 4 차 반려 d).
                # 서버가 조건 (조 있는 시뮬 · 시나리오 · 배정 · 시작 전) 을 다시 보고, 이미 true 면 바꾸지 않는다.
                s0 = mine[0]
                # 이미 true 인 칸은 보내지 않는다 (6 차 반려 2): 응답을 잃으면 mark_pending 롤백이 원래 true 를 false 로 바꾼다.
                if (not args.single_crew and s0.get('kind') == 'CONFIRMED' and s0.get('run_state') is None
                        and s0.get('assignment_id')
                        and (api.call('GET', f'/api/v1/schedule/duty-slots/{s0["id"]}/duty') or {}).get('duty') is False):
                    # 보내기 전에 ledger 에 적는다: 서버가 바꾸고 응답만 잃어도 되돌릴 수 있게 (12/03 5 차 반려 4)
                    pending = ledger.setdefault('mark_pending', [])
                    pending.append(s0['id'])
                    # 요청 id 를 같이 적는다: 롤백은 이 요청이 바꾼 표지만 되돌린다 (그 사이 다른 관리자의 변경은 두기, 7 차 반려 2)
                    req = ledger.setdefault('mark_requests', {})[s0['id']] = str(uuid.uuid4())
                    try:
                        out = api.call('POST', f'/api/v1/schedule/duty-slots/{s0["id"]}/duty',
                                       dict(duty=True, request_id=req), write=True)
                    except ApiError as e:
                        if e.status not in (409, 422):
                            raise
                        pending.remove(s0['id'])
                        ledger.setdefault('mark_refused', []).append(dict(memo=memo, code=e.code))
                        continue
                    if out is not None or args.dry_run:
                        pending.remove(s0['id'])
                    if out and out.get('changed'):
                        ledger.setdefault('marked', []).append(out['id'])
                continue
            if not args.single_crew and held(at, times, args.hold_min):
                ledger.setdefault('held', []).append(memo)   # 교대 전 보류: 칸을 만들지 않는다 (창 밖이면 생기지 않음)
                continue
            if not cands:
                if id(run) in spread:
                    ledger['skipped'].append(dict(map=m['key'], why=f'{memo} ({run["robot"]}) 를 담을 빈 로봇 없음'))
                continue
            for i, r in enumerate(cands):
                akey = (r['id'], sid, sv)
                if akey not in assigned:
                    out = api.call('POST', '/api/v1/assignments', dict(scenario_id=sid, scenario_version=sv, robot_id=r['id'],
                                                                       memo=f'{TAG} {run["mission"]}'), write=True)
                    assigned[akey] = out or dict(id=f'dry-assign-{len(assigned)}')
                    ledger['assignments'].append(out['id'] if out else 'dry')
                try:
                    # 근무조 순찰 칸: 관리자 전용 근무조 길 (서버가 duty 표지를 둔다 · 12/03 재검토 1)
                    # gait 는 보내지 않는다: 시작 때 서버가 로봇 설정 기본 걷기를 쓴다 (팀장 12/04 04:23 · duty_fill 과 같음)
                    out = api.call('POST', '/api/v1/schedule/duty-slots', dict(robot_id=r['id'], scenario_id=sid, scenario_version=sv,
                                   start=start.isoformat(), end=end.isoformat(), kind='CONFIRMED',
                                   assignment_id=assigned[akey]['id'], memo=memo), write=True)
                except ApiError as e:
                    if e.code != 'SCHEDULE_CONFLICT':
                        raise
                    if i + 1 < len(cands):
                        continue          # 나눠 담는 회차: 다음 후보 로봇에
                    ledger['conflicts'].append(dict(memo=memo, robot=r['name'], start=start.isoformat(), detail=str(e)[-160:]))
                    break   # 남의 일정은 건드리지 않는다: 겹친 칸은 적어 두고 사람이 정한다
                ledger['slots'].append(out['id'] if out else 'dry')
                by = ledger.setdefault('by_robot', {})
                by[r['name']] = by.get(r['name'], 0) + 1
                if id(run) in spread:
                    ledger.setdefault('spread', []).append(dict(memo=memo, design=run['robot'], robot=r['name']))
                made.add(memo)
                break
    ledger['summary'] = summary


def rollback(args):
    ledger = json.load(open(args.rollback, encoding='utf-8'))
    if ledger.get('dry_run'):
        raise SystemExit('dry-run ledger 는 되돌릴 것이 없습니다')
    api = Api(args.api or ledger['api'], args.dry_run)
    api.login(*credentials(args))
    done = dict(slots=0, assignments=0, archived=0, restored=0, charge=0, crews=0, gone=0)
    blocked = []

    def gone(fn, what=None):   # 이미 지워진 것 (되돌리기 두 번) 은 넘어간다
        try:
            fn()
            return True
        except ApiError as e:
            if e.status == 409 and e.code == 'RESOURCE_IN_USE' and what:   # 도는 회차가 쓰는 중: 남기고 나머지는 계속
                blocked.append(what)
                return False
            if e.status != 404:
                raise
            done['gone'] += 1
            return False
    for sid in ledger['slots']:
        done['slots'] += gone(lambda: api.call('DELETE', f'/api/v1/schedule/slots/{sid}', write=True))
    done['unmarked'] = 0
    for sid in ledger.get('marked', []) + ledger.get('mark_pending', []):   # 제자리에서 근무조로 고친 칸은 표지만 되돌린다 (응답 잃은 것 포함)
        body = dict(duty=False, **({'undo': ledger['mark_requests'][sid]} if sid in ledger.get('mark_requests', {}) else {}))
        res = {}
        ok = gone(lambda: res.update(out=api.call('POST', f'/api/v1/schedule/duty-slots/{sid}/duty', body, write=True)))
        # 실제로 바꾼 것만 센다: 다른 관리자의 표지를 두면 서버가 changed false (8 차 지적)
        done['unmarked'] += bool(ok and (res.get('out') or {}).get('changed', True))
    for aid in ledger['assignments']:
        done['assignments'] += gone(lambda: api.call('DELETE', f'/api/v1/assignments/{aid}', write=True))
    for c in reversed(ledger.get('crews', [])):
        api.call('PATCH', f'/api/v1/robots/{c["robot_id"]}', dict(shift_crew=c['previous']), write=True); done['crews'] += 1
    for c in reversed(ledger['charge']):
        api.call('PATCH', f'/api/v1/robots/{c["robot_id"]}', dict(charge_pose=c['previous']), write=True); done['charge'] += 1
    for u in reversed(ledger['updated']):
        row = api.call('GET', f'/api/v1/{u["kind"]}/{u["id"]}')
        api.call('PUT', f'/api/v1/{u["kind"]}/{u["id"]}', u['previous'], write=True, headers={'If-Match': f'"{row["version"]}"'})
        done['restored'] += 1
    for c in sorted(ledger['created'], key=lambda c: c['kind'] != 'scenarios'):   # 시나리오 먼저, 임무 나중
        done['archived'] += gone(lambda: api.call('DELETE', f'/api/v1/{c["kind"]}/{c["id"]}', write=True), c)
    print(json.dumps(dict(done, blocked=len(blocked), dry_run=args.dry_run), ensure_ascii=False))
    if blocked:   # 회차가 끝난 뒤 같은 ledger 로 다시 돌리면 남은 것만 지운다
        for c in blocked:
            print(f'쓰는 중이라 남김: {c["kind"]} {c["id"]} {c.get("name", "")}', file=sys.stderr)
        raise SystemExit(3)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('--api')
    p.add_argument('--plan')
    p.add_argument('--maps', help='등록할 지도 key (쉼표). 기본 전부')
    p.add_argument('--day', help='일정을 넣을 날 (YYYY-MM-DD, 06:00 부터 다음날 06:00). 없으면 임무 · 시나리오만')
    p.add_argument('--schedule-maps', default='f1', help='충전 자리 · 배정 · 일정을 넣을 지도 (운영에 시뮬 로봇이 있는 곳)')
    p.add_argument('--tz', default='Asia/Seoul')
    p.add_argument('--robot-map', nargs='*', help='주간 조: 설계 이름=운영 로봇 이름 (기본 F1=K-02 ... F7=K-08, F8 은 그 일곱에 나눠 담음)')
    p.add_argument('--night-robot-map', nargs='*', help='야간 조: 설계 이름=운영 로봇 이름 (기본 F1=K-09 ... F8=K-16)')
    p.add_argument('--shift-times', default=SHIFT_TIMES, help='주간 시작,야간 시작 (HH:MM, 서버 shift_change_times 와 같게)')
    p.add_argument('--hold-min', type=int, default=HOLD_MIN, help='교대 전 새 순찰 시작 보류 분 (서버 shift_handover_min 과 같게)')
    p.add_argument('--single-crew', action='store_true', help='예전처럼 하루 전부를 주간 조 (--robot-map) 에 설계 시각 그대로 담는다')
    p.add_argument('--windows', nargs='*', help="정규 순찰 창 바꾸기: 'DAY=09:00-11:17,13:15-14:42' 'NIGHT=19:00-22:42' (기본 = 정본 하루 틀)")
    p.add_argument('--exclude', nargs='*', help='교대 · 일정에서 뺄 로봇 이름 (예: 지형 코스 전용). 그 설계 로봇의 회차는 같은 조에 나눠 담음')
    p.add_argument('--set-crews', action='store_true', help='로봇 shift_crew 를 조에 맞춰 PATCH (뺀 로봇은 null). ledger 로 되돌림')
    p.add_argument('--alert', nargs='*', help="격리 시연만: '임무:가스노드순번:확률'")
    p.add_argument('--account-file')
    p.add_argument('--ledger')
    p.add_argument('--rollback')
    p.add_argument('--dry-run', action='store_true')
    args = p.parse_args(argv)
    if args.rollback:
        rollback(args)
    else:
        if not (args.api and args.plan):
            p.error('--api 와 --plan 이 필요합니다')
        register(args)


if __name__ == '__main__':
    main()
