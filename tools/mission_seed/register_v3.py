#!/usr/bin/env python3
"""임무 설계 3 차 (12/02) 등록: 충전 자리 · 임무 (할 일) · 시나리오 · 배정 · 하루 일정을 서버 API 로 넣는다.

입력은 설계가 만든 plan-v3.json (map-missions-1202/design/src3/export_v3.py). 표준 라이브러리만 쓴다.

  멱등   같은 이름의 임무 · 시나리오가 같은 내용이면 그대로 쓰고, 내용이 다르면 새 판 (PUT).
         배정은 (로봇, 시나리오, 판) 이 이미 있으면 그대로, 일정 칸은 메모 표지 「mission-v3 <임무> <시각>」 이 있으면 건너뜀.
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


def spread_runs(runs, robot_map):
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
    for r in sorted((r for r in runs if r['robot'] not in robot_map and r['robot'] in SPREAD),
                    key=lambda r: (_day_min(r['start']), r['mission'])):
        s = _day_min(r['start']); e = s + r['dur_min']
        free = [h for h in hosts if all(e + SPREAD_GAP_MIN <= a or s >= b + SPREAD_GAP_MIN for a, b in busy[h])]
        free.sort(key=lambda h: (load[h], h))
        out[id(r)] = free
        if free:
            busy[free[0]].append((s, e)); load[free[0]] += e - s
    return out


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


def register(args):
    plan = json.load(open(args.plan, encoding='utf-8'))
    apply_alerts(plan, args.alert)
    api = Api(args.api, args.dry_run)
    api.login(*credentials(args))
    ledger = dict(tag=TAG, api=args.api, at=datetime.now().isoformat(timespec='seconds'), dry_run=args.dry_run,
                  created=[], updated=[], charge=[], assignments=[], slots=[], skipped=[], conflicts=[])
    try:
        _register(api, args, plan, ledger)
    finally:   # 중간에 멈춰도 그때까지 쓴 것은 ledger 에 남아 되돌릴 수 있다
        if args.ledger:
            with open(args.ledger, 'w', encoding='utf-8') as f:
                json.dump(ledger, f, ensure_ascii=False, indent=1)
    print(json.dumps(dict(created=len(ledger['created']), updated=len(ledger['updated']), charge=len(ledger['charge']),
                          assignments=len(ledger['assignments']), slots=len(ledger['slots']), conflicts=len(ledger['conflicts']),
                          spread=len(ledger.get('spread', [])),
                          skipped=ledger['skipped'], maps=ledger.get('summary'), dry_run=args.dry_run), ensure_ascii=False))


def _register(api, args, plan, ledger):
    fl = floors(api)
    missions = {m['name']: m for m in api.all('/api/v1/missions')}
    scenarios = {s['name']: s for s in api.all('/api/v1/scenarios')}
    robots = {r['name']: r for r in api.all('/api/v1/robots', params=dict(scope='all'))} if args.day else {}
    robot_map = dict(DEFAULT_ROBOTS, **dict(x.split('=') for x in (args.robot_map or [])))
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
            body = dict(name=ms['name'][:128], waypoints=wps, finish=dict(mode='STAY'),
                        notes=f'{TAG} · {ms["kind"]} · {ms["length_m"]} m · {ms["dur_min"]} 분 (설계 3 차)')
            scen[ms['id']] = upsert(api, 'scenarios', scenarios, body['name'], body, ledger)
        summary.append((m['key'], len(m['missions'])))
        if not args.day or m['key'] not in (args.schedule_maps or 'f1').split(','):
            continue
        # 충전 자리: 로봇마다 그 충전소의 자리 하나씩 (설계 robots · docks.poses)
        used = {}
        docks = {d['id']: d for d in m['docks']}
        for design, dock in sorted(m['robots'].items()):
            if design in SPREAD and design not in robot_map:
                continue   # 나눠 담는 설계 로봇: 충전 자리는 맡은 로봇 것을 쓴다
            r = robots.get(robot_map.get(design, ''))
            if r is None:
                ledger['skipped'].append(dict(map=m['key'], why=f'로봇 {robot_map.get(design)} ({design}) 없음'))
                continue
            k = used.get(dock, 0); used[dock] = k + 1
            x, y = docks[dock]['poses'][k % len(docks[dock]['poses'])]
            pose = dict(floor_id=floor_id, map_version_id=version_id, x=float(x), y=float(y), yaw=0.)
            current = api.call('GET', f'/api/v1/robots/{r["id"]}').get('charge_pose')
            if current and all(abs(current.get(f, 0) - pose[f]) < 1e-6 for f in ('x', 'y')) and current.get('map_version_id') == version_id:
                continue
            api.call('PATCH', f'/api/v1/robots/{r["id"]}', dict(charge_pose=pose), write=True)
            ledger['charge'].append(dict(robot_id=r['id'], robot=r['name'], previous=current, new=pose))
        # 배정 · 일정
        assigned = {(a['robot_id'], a['scenario_id'], a['scenario_version']): a for a in
                    api.all('/api/v1/assignments', params=dict(status='ACTIVE'))}
        day0 = date.fromisoformat(args.day)
        existing = set()
        for d in (day0, day0 + timedelta(days=1)):
            for s in api.call('GET', '/api/v1/schedule', params=dict(day=d.isoformat(), tz=args.tz))['slots']:
                if s.get('memo', '').startswith(TAG):
                    existing.add(s['memo'])
        spread = spread_runs(m['runs'], robot_map)
        for run in m['runs']:
            memo = f"{TAG} {run['mission']} {run['start']}"
            if memo in existing:          # 이미 넣은 칸 (어느 로봇이든): 배정도 만들지 않는다
                continue
            designs = spread.get(id(run), [run['robot']])
            cands = [robots[robot_map[x]] for x in designs if robot_map.get(x) in robots]
            if not cands:
                if id(run) in spread:
                    ledger['skipped'].append(dict(map=m['key'], why=f'{memo} ({run["robot"]}) 를 담을 빈 로봇 없음'))
                continue
            sid, sv = scen[run['mission']]
            hh, mm = map(int, run['start'].split(':'))
            d = day0 + timedelta(days=1 if hh < 6 else 0)          # 설계 하루 = 06:00 부터 다음날 06:00
            start = datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz)
            end = start + timedelta(minutes=math.ceil(run['dur_min']))
            for i, r in enumerate(cands):
                akey = (r['id'], sid, sv)
                if akey not in assigned:
                    out = api.call('POST', '/api/v1/assignments', dict(scenario_id=sid, scenario_version=sv, robot_id=r['id'],
                                                                       memo=f'{TAG} {run["mission"]}'), write=True)
                    assigned[akey] = out or dict(id=f'dry-assign-{len(assigned)}')
                    ledger['assignments'].append(out['id'] if out else 'dry')
                try:
                    out = api.call('POST', '/api/v1/schedule/slots', dict(robot_id=r['id'], scenario_id=sid, scenario_version=sv,
                                   gait='start', start=start.isoformat(), end=end.isoformat(), kind='CONFIRMED',
                                   assignment_id=assigned[akey]['id'], memo=memo), write=True)
                except ApiError as e:
                    if e.code != 'SCHEDULE_CONFLICT':
                        raise
                    if i + 1 < len(cands):
                        continue          # 나눠 담는 회차: 다음 후보 로봇에
                    ledger['conflicts'].append(dict(memo=memo, robot=r['name'], start=start.isoformat(), detail=str(e)[-160:]))
                    break   # 남의 일정은 건드리지 않는다: 겹친 칸은 적어 두고 사람이 정한다
                ledger['slots'].append(out['id'] if out else 'dry')
                if id(run) in spread:
                    ledger.setdefault('spread', []).append(dict(memo=memo, design=run['robot'], robot=r['name']))
                existing.add(memo)
                break
    ledger['summary'] = summary


def rollback(args):
    ledger = json.load(open(args.rollback, encoding='utf-8'))
    if ledger.get('dry_run'):
        raise SystemExit('dry-run ledger 는 되돌릴 것이 없습니다')
    api = Api(args.api or ledger['api'], args.dry_run)
    api.login(*credentials(args))
    done = dict(slots=0, assignments=0, archived=0, restored=0, charge=0, gone=0)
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
    for aid in ledger['assignments']:
        done['assignments'] += gone(lambda: api.call('DELETE', f'/api/v1/assignments/{aid}', write=True))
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
    p.add_argument('--robot-map', nargs='*', help='설계 이름=운영 로봇 이름 (기본 F1=K-02 ... F7=K-08, F8 은 그 일곱에 나눠 담음)')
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
