#!/usr/bin/env python3
"""근무 시간 채우기 (12/03 06:44 팀장 「근무조는 지금 이 시각에 임무를 돌고 있어야」).

v3 일정 (register_v3) 은 정본 창 (09:00-11:17 · 13:15-14:42 · 19:00-22:42) 에만 칸을 둬서, 그 밖 근무 시간에는
근무조가 서 있다. 이 도구는 근무조 로봇마다 이미 가진 v3 순찰 (같은 시나리오 · 판 · 배정) 을 근무 시간 동안
「순찰 묶음 → 배터리 교체 (충전)」 차례로 이어 담는다. 교대 시각 뒤 들어간 조는 배터리 교체 칸으로 충전한다.

  칸      CONFIRMED (그 로봇의 v3 배정 그대로) · BATTERY_SWAP (데모 로봇이면 서버가 CHARGING 으로 충전, scheduler.charging)
  메모    「duty-fill <HH:MM> <로봇>」. 이미 있는 칸 (v3 포함) 과 겹치면 서버 409 를 받고 그 칸만 건너뜀 (남의 칸 안 건드림)
  보류    교대 전 shift_handover_min 분과 --hold-busy 를 주면 busy_hours 안에는 새 순찰을 두지 않음 (서버도 SKIPPED 로 둠)
  되돌리기 --rollback <ledger>: 만든 칸만 DELETE
  계정    --account-file (ADMIN_USER · ADMIN_PASS 또는 FH_SEED_USER · FH_SEED_PASSWORD). 값은 찍지 않는다.

예: python3 tools/mission_seed/duty_fill.py --api http://127.0.0.1:8830 --account-file accounts.env \
        --from 2026-12-03T07:00 --until 2026-12-04T07:00 --ledger ledger.json --dry-run
"""
import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from register_v3 import TAG, Api, ApiError  # noqa: E402

FILL = 'duty-fill'
CREWS = ('DAY', 'NIGHT')
TEST = 'TEST'        # --test-robot: 조 없이 하루 내내 자기 시험 순찰 (팀장 12/04 00:48 「시뮬 1대 (시험용, 지형 코스)」)
DUTY_PATH = '/api/v1/schedule/duty-slots'
GAP_MIN = 3          # 순찰과 순찰 사이 (출발점으로 가는 몫)
PATROL_MIN = 80      # 순찰 묶음 길이 (분)
SWAP_MIN = 60        # 배터리 교체 · 충전 (분). 시뮬 충전 43.75 %/h (apps/simagent/vitals.mjs CHARGER)
AFTER_SHIFT_MIN = 90 # 교대 뒤 들어간 조의 충전 칸
WALK_MPS = 0.5       # 시작점까지 걷기 (서버 GAIT_TABLE start 0.5 m/s, 8830 12/03 실측 0.54-0.57 m/s 직선)
DETOUR = 1.5         # 직선 대비 실제 길 (건물 · 둑 돌아가기)
APPROACH_UNKNOWN_MIN = 10  # 앞 자리를 모를 때 (8830 12/03 07:36 칸: 시작점까지 10 분 넘게 걸음)
KEY_NS = UUID('4f0d3a52-9c1e-4c7a-8b2d-6e5f1a3c9d70')  # 칸 자연 키 → Idempotency-Key


def natural(robot_id, kind, start, end):
    """칸의 자연 키 (로봇 · 종류 · 시작 · 끝, UTC 초). 같은 편성을 다시 돌리면 같은 키가 나온다."""
    utc = lambda t: t.astimezone(timezone.utc).replace(microsecond=0).isoformat()
    return f'{robot_id}|{kind}|{utc(start)}|{utc(end)}'


def idem_key(nat, run):
    """실행 (ledger.run) 안에서만 같은 키. 되돌린 뒤 다시 편성할 때 앞 실행의 영수증 (지운 칸 id) 을 돌려받지 않게.
    실행 사이의 같음은 자연 키 (ours) 가 맡는다."""
    return 'duty-fill-' + str(uuid5(KEY_NS, run + '|' + nat))


def write(api, todo, taken, ours, ledger, tz):
    """계획 todo 를 쓴다. 다시 돌려도 같은 결과 (12/03 4 차 반려 c):
    - ours: 이미 있는 duty-fill 칸의 자연 키. 계획 칸의 자연 키가 있으면 이미 만든 칸이라 건너뛴다 (existing).
    - 그 밖에 기존 칸 (ours 포함) 과 겹치면 쓰지 않는다 (conflicts).
    - POST 마다 자연 키에서 만든 Idempotency-Key 를 붙인다. 보내기 전에 ledger.pending 에 적고, 응답을 받으면 slots 로
      옮긴다. 응답이 사라지면 (시간 초과 · 연결 끊김) 같은 키로 한 번 다시 보내 서버가 첫 응답을 돌려준다. 그래도 못 받으면
      pending 에 남아 --rollback 이 같은 키로 id 를 받아 지운다."""
    for r, kind, s, e, item in sorted(todo, key=lambda x: (x[2], x[0]['name'])):
        nat = natural(r['id'], kind, s, e)
        if nat in ours:
            ledger['existing'] += 1
            continue
        if any(a < e and s < b for a, b in taken.get(r['id'], [])):
            ledger['conflicts'].append(dict(memo=f"{r['name']} {s.astimezone(tz).strftime('%H:%M')} 기존 칸과 겹침"))
            continue
        taken.setdefault(r['id'], []).append((s, e))
        memo = f"{FILL} {s.astimezone(tz).strftime('%m-%d %H:%M')} {r['name']}" + (f" {item['name']}" if item else ' 충전')
        body = dict(robot_id=r['id'], start=s.isoformat(), end=e.isoformat(), kind=kind, memo=memo)
        if item:
            body.update(scenario_id=item['scenario_id'], scenario_version=item['scenario_version'],
                        assignment_id=item['assignment_id'])
            # gait 는 보내지 않는다: 서버가 로봇 설정 기본 걷기 모드(robots.default_gait · schedule.robot_gait)를 쓴다.
            # 예전에 'start' 를 박아 K-10 을 로봇 설정에서 AME-2 로 바꿔도 칸마다 START 로 돌았다(팀장 12/04 03:13 · 03:38)
        ledger['plan'].append(dict(robot=r['name'], kind=kind, start=s.astimezone(tz).strftime('%m-%d %H:%M'),
                                   end=e.astimezone(tz).strftime('%H:%M'), what=item['name'] if item else '충전'))
        # 순찰 칸은 관리자 전용 근무조 길 (서버가 duty 표지를 둔다 · 12/03 재검토 1), 충전 칸은 일반 길.
        # 조가 없는 시험 로봇 (--test-robot) 의 순찰은 서버가 근무조 길을 받지 않아 (DUTY_NO_CREW) 일반 길로
        path = DUTY_PATH if kind == 'CONFIRMED' and r.get('shift_crew') in CREWS else '/api/v1/schedule/slots'
        pending = dict(key=idem_key(nat, ledger['run']), path=path, body=body)
        if not getattr(api, 'dry', False):
            ledger['pending'].append(pending)
        try:
            try:
                out = api.call('POST', path, body, write=True, headers={'Idempotency-Key': pending['key']})
            except (TimeoutError, OSError):
                out = api.call('POST', path, body, write=True, headers={'Idempotency-Key': pending['key']})
        except ApiError as ex:
            if ex.code != 'SCHEDULE_CONFLICT':
                raise
            ledger['pending'].remove(pending)
            ledger['conflicts'].append(dict(memo=memo))
            continue
        if not getattr(api, 'dry', False):
            ledger['pending'].remove(pending)
        ledger['slots'].append(out['id'] if out else 'dry')
        ledger['by_robot'][r['name']] = ledger['by_robot'].get(r['name'], 0) + 1


def rollback(api, led):
    """ledger 의 칸을 지운다. pending (응답을 못 받은 POST) 은 같은 Idempotency-Key 로 다시 보내 id 를 받아 지운다:
    첫 POST 가 들어갔으면 서버가 그 응답을 돌려주고, 안 들어갔으면 새로 만든 칸을 바로 지운다 (어느 쪽이든 남지 않음)."""
    ids = list(led['slots'])
    for p in led.get('pending') or ():
        try:
            out = api.call('POST', p['path'], p['body'], write=True, headers={'Idempotency-Key': p['key']})
        except ApiError as e:
            if e.code != 'SCHEDULE_CONFLICT':  # 겹침 = 첫 POST 가 없고 그 자리에 다른 칸: 지울 것 없음
                raise
            continue
        if out:
            ids.append(out['id'])
    n = gone = 0
    for sid in ids:
        try:
            api.call('DELETE', f'/api/v1/schedule/slots/{sid}', write=True)
            n += 1
        except ApiError as e:
            if e.status != 404:
                raise
            gone += 1
    unmarked = 0
    for sid in led.get('marked', []) + led.get('mark_pending', []):  # 표지만 되돌린다 (이 요청이 바꾼 것만, register_v3 와 같음)
        body = dict(duty=False, **({'undo': led['mark_requests'][sid]} if sid in led.get('mark_requests', {}) else {}))
        try:
            out = api.call('POST', f'/api/v1/schedule/duty-slots/{sid}/duty', body, write=True)
        except ApiError as e:
            if e.status not in (404, 409):
                raise
            continue
        unmarked += bool((out or {}).get('changed', True))
    return dict(deleted=n, already_gone=gone, unmarked=unmarked)


def mark_existing(api, slots, ledger):
    """앞 편성이 duty 표지 길이 생기기 전에 만든 순찰 칸 (duty false) 에 근무조 표지를 붙인다 (8830 12/03 22:0x:
    06:52 에 만든 duty-fill 칸 66 개가 duty false 라 운영자 확인 무응답 120 초에 순찰이 ACTION_FAILED 로 끝났다).
    관리자 표지 길 (register_v3 와 같은 길 · 같은 장부 키). 시작 전 · 배정 있는 확정 칸만, 이미 true 면 보내지 않는다."""
    for s in slots:
        if s.get('kind') != 'CONFIRMED' or s.get('run_state') is not None or not s.get('assignment_id'):
            continue
        if (api.call('GET', f"/api/v1/schedule/duty-slots/{s['id']}/duty") or {}).get('duty') is not False:
            continue
        pending = ledger.setdefault('mark_pending', [])
        pending.append(s['id'])  # 보내기 전에 적는다: 응답만 잃어도 --rollback 이 되돌린다
        req = ledger.setdefault('mark_requests', {})[s['id']] = str(uuid4())
        try:
            out = api.call('POST', f"/api/v1/schedule/duty-slots/{s['id']}/duty", dict(duty=True, request_id=req), write=True)
        except ApiError as e:
            if e.status not in (409, 422):
                raise
            pending.remove(s['id'])
            ledger.setdefault('mark_refused', []).append(dict(memo=s.get('memo'), code=e.code))
            continue
        if out is not None or getattr(api, 'dry', False):
            pending.remove(s['id'])
        if out and out.get('changed'):
            ledger.setdefault('marked', []).append(out['id'])


def approach_min(here, there):
    """지금 자리에서 다음 순찰 첫 지점까지 걷는 분 (올림). 자리를 모르면 APPROACH_UNKNOWN_MIN."""
    if here is None or there is None:
        return APPROACH_UNKNOWN_MIN
    metres = ((here[0] - there[0]) ** 2 + (here[1] - there[1]) ** 2) ** .5
    return -(-int(metres * DETOUR / WALK_MPS) // 60)


def ends(scenario):
    """(첫 지점, 순찰을 마친 자리) 의 (x, y): finish STAY = 마지막 지점, RETURN_TO_START = 첫 지점, GO_TO = 목표."""
    points = scenario.get('waypoints') or []
    if not points:
        return None, None
    first = (points[0]['x'], points[0]['y'])
    finish = scenario.get('finish') or {}
    if finish.get('mode') == 'RETURN_TO_START':
        return first, first
    if finish.get('mode') == 'GO_TO' and finish.get('target'):
        return first, (finish['target']['x'], finish['target']['y'])
    return first, (points[-1]['x'], points[-1]['y'])


def spot(robot):
    """로봇의 지금 자리 (location), 없으면 충전 자리 (charge_pose) 의 (x, y), 둘 다 없으면 None."""
    for key in ('location', 'charge_pose'):
        p = robot.get(key) or {}
        if p.get('x') is not None and p.get('y') is not None:
            return p['x'], p['y']
    return None


def account(path):
    env = dict(os.environ)
    if path:
        for line in open(path, encoding='utf-8'):
            if '=' in line and not line.lstrip().startswith('#'):
                k, v = line.strip().split('=', 1)
                env.setdefault(k, v.strip().strip('"\''))
    user = env.get('FH_SEED_USER') or env.get('ADMIN_USER')
    password = env.get('FH_SEED_PASSWORD') or env.get('ADMIN_PASS')
    if not user or not password:
        raise SystemExit('계정이 없습니다')
    return user, password


def hm(s):
    return int(s[:2]) * 60 + int(s[3:])


def duty_spans(start, until, times, hold_min, tz):
    """[(crew, span_start, span_end)] 근무 구간 (교대 전 보류 분은 뺌)."""
    out, day = [], (start.astimezone(tz) - timedelta(days=1)).date()
    while True:
        for crew, a, b in (('DAY', times[0], times[1]), ('NIGHT', times[1], times[0])):
            s = datetime(day.year, day.month, day.day, tzinfo=tz) + timedelta(minutes=hm(a))
            e = datetime(day.year, day.month, day.day, tzinfo=tz) + timedelta(minutes=hm(b) + (1440 if crew == 'NIGHT' else 0))
            e -= timedelta(minutes=hold_min)
            s, e = max(s, start), min(e, until)
            if e > s:
                out.append((crew, s, e))
        day += timedelta(days=1)
        if datetime(day.year, day.month, day.day, tzinfo=tz) > until:
            return out


def busy_at(t, hours, tz):
    local = t.astimezone(tz)
    wd = ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')[local.weekday()]
    hhmm = local.strftime('%H:%M')
    return any(h['day'] == wd and h['start'] <= hhmm < h['end'] for h in hours)


def plan(robots, menus, spans, hours, hold_busy, tz, taken=None, others=()):
    """[(robot, kind, start, end, item)] 로봇마다 순찰 묶음 · 충전 차례. 로봇 순번으로 엇갈려 다 같이 충전하지 않게.

    8830 12/03 07:00 고침 둘:
    - 같은 순찰 (시나리오) 을 같은 시각에 두 대 이상 돌리지 않는다 (07:00 F-A 에 4 대). 로봇마다 메뉴 시작을 엇갈리고,
      고를 때 그 시각에 다른 로봇이 돌고 있는 순찰은 건너뛴다. 메뉴가 모두 겹치면 그 로봇은 그 순찰을 그대로 둔다.
    - 칸 길이 = 시작점까지 걷기 (approach_min) + 순찰 길이. 순찰 길이 (v3 칸 길이) 는 첫 지점부터 잰 값이라
      앞 자리에서 첫 지점까지가 빠져 있었다 (07:36 칸: 시작점까지 10 분 넘게 걸어 할 일 0/13).
      item 의 first · last (지점 좌표) 와 robot 의 location · charge_pose 로 잰다. 충전 칸 뒤 자리는 충전 자리.
    """
    out = []
    for crew, s, e in spans:
        crew_robots = sorted((r for r in robots if r['shift_crew'] == crew and menus.get(r['id'])), key=lambda r: r['name'])
        # (start, end, scenario) of patrols on this span: placed here, plus every robot's existing patrols
        # (others: v3 칸 등, 12/03 검토 9) so a pick also avoids a patrol another robot already has then.
        rounds = list(others)
        order = {r['id']: i for i, r in enumerate(crew_robots)}  # 엇갈림 순번은 이름 순
        # 고르기는 메뉴가 짧은 로봇부터 (고를 순찰이 적은 로봇이 먼저 자리를 잡는다)
        for r in sorted(crew_robots, key=lambda r: (len(menus[r['id']]), r['name'])):
            i = order[r['id']]
            menu = menus[r['id']]
            t, k = s, i % len(menu)
            here, dock = spot(r), spot(dict(location=r.get('charge_pose')))
            # 엇갈림: 첫 순찰 묶음만 로봇 순번에 따라 짧게 (교대 시작은 가득 찬 배터리로 모두 순찰부터, 충전 시각만 갈림)
            first = max(20, round(PATROL_MIN * (1 - i / max(len(crew_robots), 1))))
            block_end = t + timedelta(minutes=first)
            while t < e:
                best = None
                for j in range(len(menu)):   # 그 시각에 같은 순찰을 도는 로봇이 가장 적은 것 (0 이면 바로), 같으면 메뉴 차례
                    cand = menu[(k + j) % len(menu)]
                    cand_end = t + timedelta(minutes=approach_min(here, cand.get('first')) + cand['dur'])
                    if cand_end > e:
                        continue  # 구간을 넘는 것은 건너뛰고 더 짧은 것을 본다 (12/03 검토 9)
                    key = cand.get('scenario_id', cand['name'])
                    crowd = sum(key == other and a < cand_end and t < b for a, b, other in rounds)
                    if best is None or crowd < best[0]:
                        best = (crowd, cand, cand_end, (k + j) % len(menu))
                    if crowd == 0:
                        break
                if best is None:
                    break   # 남은 시간에 들어가는 순찰이 없다
                _, item, end, k = best
                if t >= block_end:   # 묶음 끝: 충전
                    swap_end = min(t + timedelta(minutes=SWAP_MIN), e)
                    busy = [b for a, b in (taken or {}).get(r['id'], []) if a < swap_end and t < b]
                    if busy:   # 충전 자리에 기존 칸: 그 칸 뒤로 미룸
                        t = max(busy) + timedelta(minutes=GAP_MIN)
                        continue
                    out.append((r, 'BATTERY_SWAP', t, swap_end, None))
                    t = swap_end
                    here = dock or here
                    block_end = t + timedelta(minutes=PATROL_MIN)
                    continue
                clash = [b for a, b in (taken or {}).get(r['id'], []) if a < end and t < b]
                if clash:   # 이미 있는 칸 (v3 순찰 등): 그 칸이 순찰 몫, 끝난 뒤 이어서 (자리는 모름)
                    t = max(clash) + timedelta(minutes=GAP_MIN)
                    here = None
                    continue
                if hold_busy and (busy_at(t, hours, tz) or busy_at(end - timedelta(minutes=1), hours, tz)):
                    t += timedelta(minutes=5)
                    continue
                out.append((r, 'CONFIRMED', t, end, item))
                rounds.append((t, end, item.get('scenario_id', item['name'])))
                here = item.get('last') or None
                k += 1
                t = end + timedelta(minutes=GAP_MIN)
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('--api')
    p.add_argument('--account-file')
    p.add_argument('--from', dest='start', help='YYYY-MM-DDTHH:MM (현장 시각). 기본 지금 + 2 분')
    p.add_argument('--until', help='YYYY-MM-DDTHH:MM (현장 시각)')
    p.add_argument('--tz', default='Asia/Seoul')
    p.add_argument('--robots', help='쉼표 이름. 기본 shift_crew 가 있는 시뮬 전부')
    p.add_argument('--test-robot', help='조 없는 시뮬 하나 (예 K-10 지형 코스). 그 로봇의 배정 붙은 확정 칸을 메뉴로 '
                   '--from ~ --until 내내 순찰 · 충전을 잇는다 (교대 없음)')
    p.add_argument('--hold-busy', action='store_true', help='busy_hours 안에는 새 순찰을 두지 않음 (서버 BUSY_HOUR_HOLD 와 같게)')
    p.add_argument('--ledger')
    p.add_argument('--rollback')
    p.add_argument('--dry-run', action='store_true')
    args = p.parse_args()
    if args.rollback:
        led = json.load(open(args.rollback, encoding='utf-8'))
        api = Api(args.api or led['api'], args.dry_run)
        api.login(*account(args.account_file))
        print(json.dumps(rollback(api, led), ensure_ascii=False))
        return
    tz = ZoneInfo(args.tz)
    api = Api(args.api, args.dry_run)
    api.login(*account(args.account_file))
    start = (datetime.fromisoformat(args.start).replace(tzinfo=tz) if args.start
             else datetime.now(tz).replace(second=0, microsecond=0) + timedelta(minutes=2))
    until = datetime.fromisoformat(args.until).replace(tzinfo=tz)
    settings = api.call('GET', '/api/v1/org/settings')
    times, hold_min, hours = settings['shift_change_times'], settings['shift_handover_min'], settings.get('busy_hours') or []
    rb = api.call('GET', '/api/v1/robots')
    rb = rb['items'] if isinstance(rb, dict) else rb
    want = set(args.robots.split(',')) if args.robots else None
    robots = [r for r in rb if r.get('simulation') and r.get('shift_crew') and (want is None or r['name'] in want)]
    tester = next((r for r in rb if r.get('simulation') and not r.get('shift_crew') and r['name'] == args.test_robot), None)
    if args.test_robot and tester is None:
        raise SystemExit(f'조 없는 시뮬 로봇 {args.test_robot} 이 없습니다')
    if tester:
        robots.append({**tester, 'shift_crew': TEST})
    # 메뉴: 로봇마다 그 로봇의 v3 CONFIRMED 칸 (시나리오 · 판 · 배정 · 길이), 시나리오마다 하나
    menus, seen, taken, others, ours, mine, fills = {}, set(), {}, [], set(), {}, []
    iso = lambda v: datetime.fromisoformat(v.replace('Z', '+00:00'))
    d0 = (start - timedelta(days=1)).date()
    for k in range(3):
        day = (d0 + timedelta(days=k)).isoformat()
        for s in api.call('GET', '/api/v1/schedule', params=dict(day=day, tz=args.tz))['slots']:
            if (s.get('memo') or '').startswith(FILL + ' '):
                # 앞 편성이 만든 칸: 계획은 그 칸이 없는 것처럼 짜서 (같은 입력 = 같은 계획) 자연 키로 맞춘다
                ours.add(natural(s['robot_id'], s['kind'], iso(s['start']), iso(s['end'])))
                if s.get('id') not in {x.get('id') for x in fills}:
                    fills.append(s)
                mine.setdefault(s['robot_id'], set()).add((iso(s['start']), iso(s['end'])))
            elif s.get('run_state') not in ('SKIPPED', 'MISSED'):
                taken.setdefault(s['robot_id'], []).append((iso(s['start']), iso(s['end'])))
                if s['kind'] == 'CONFIRMED' and s.get('scenario_id'):
                    others.append((iso(s['start']), iso(s['end']), s['scenario_id']))
            tagged = (s.get('memo') or '').startswith(TAG) or (tester is not None and s['robot_id'] == tester['id'])
            if s['kind'] != 'CONFIRMED' or not tagged or not s.get('assignment_id'):
                continue
            key = (s['robot_id'], s['scenario_id'], s['scenario_version'])
            if key in seen:
                continue
            seen.add(key)
            dur = (datetime.fromisoformat(s['end'].replace('Z', '+00:00')) - datetime.fromisoformat(s['start'].replace('Z', '+00:00'))).total_seconds() / 60
            menus.setdefault(s['robot_id'], []).append(dict(scenario_id=s['scenario_id'], scenario_version=s['scenario_version'],
                assignment_id=s['assignment_id'], dur=int(dur),
                name=(s.get('memo') or '').split(' ')[1] if (s.get('memo') or '').startswith(TAG) else (s.get('memo') or '').split(' · ')[0]))
    for m in menus.values():
        m.sort(key=lambda x: x['name'])
    # 순찰마다 첫 지점 · 마친 자리 (시작점까지 걷는 시간을 칸 길이에 넣으려고)
    points = {}
    for m in menus.values():
        for item in m:
            key = (item['scenario_id'], item['scenario_version'])
            if key not in points:
                points[key] = ends(api.call('GET', f"/api/v1/scenarios/{item['scenario_id']}",
                                            params=dict(version=item['scenario_version'])))
            item['first'], item['last'] = points[key]
    spans = duty_spans(start, until, times, hold_min, tz) + ([(TEST, start, until)] if tester else [])
    todo = plan(robots, menus, spans, hours, args.hold_busy, tz, taken, others)
    # 교대 뒤 대기조 충전: 각 근무 구간 끝 (보류 시작) 부터 교대 시각 + AFTER_SHIFT_MIN
    for crew, s, e in spans:
        for r in robots:
            if r['shift_crew'] == crew and menus.get(r['id']) and e < until:
                todo.append((r, 'BATTERY_SWAP', e + timedelta(minutes=hold_min) , e + timedelta(minutes=hold_min + AFTER_SHIFT_MIN), None))
    ledger = dict(api=args.api, dry_run=args.dry_run, at=datetime.now(tz).isoformat(), start=start.isoformat(),
                  until=until.isoformat(), run=str(uuid4()), slots=[], pending=[], existing=0, conflicts=[], by_robot={}, plan=[])
    for rid, spans_ in mine.items():  # 쓸 때는 앞 편성 칸도 겹침으로 본다 (자연 키가 같은 칸만 existing)
        taken.setdefault(rid, []).extend(spans_)
    try:
        mark_existing(api, [f for f in fills if iso(f['start']) >= start], ledger)
        write(api, todo, taken, ours, ledger, tz)
    finally:  # 중간에 멈춰도 (요청 오류 · 중단) 그때까지 만든 칸은 ledger 에 남아 --rollback 으로 지운다 (12/03 재검토 3 차 4)
        if args.ledger:
            with open(args.ledger, 'w', encoding='utf-8') as f:
                json.dump(ledger, f, ensure_ascii=False, indent=1)
    kinds = {}
    for x in ledger['plan']:
        kinds[x['kind']] = kinds.get(x['kind'], 0) + 1
    print(json.dumps(dict(dry_run=args.dry_run, spans=[(c, s.astimezone(tz).strftime('%m-%d %H:%M'), e.astimezone(tz).strftime('%m-%d %H:%M')) for c, s, e in spans],
                          planned=kinds, made=len(ledger['slots']), existing=ledger['existing'], marked=len(ledger.get('marked', [])), pending=len(ledger['pending']), conflicts=len(ledger['conflicts']), robots=len(ledger['by_robot']),
                          menus={r['name']: len(menus.get(r['id'], [])) for r in robots}), ensure_ascii=False))


if __name__ == '__main__':
    main()
