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
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from register_v3 import TAG, Api, ApiError  # noqa: E402

FILL = 'duty-fill'
GAP_MIN = 3          # 순찰과 순찰 사이 (출발점으로 가는 몫)
PATROL_MIN = 80      # 순찰 묶음 길이 (분)
SWAP_MIN = 60        # 배터리 교체 · 충전 (분). 시뮬 충전 43.75 %/h (apps/simagent/vitals.mjs CHARGER)
AFTER_SHIFT_MIN = 90 # 교대 뒤 들어간 조의 충전 칸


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


def plan(robots, menus, spans, hours, hold_busy, tz, taken=None):
    """[(robot, kind, start, end, item)] 로봇마다 순찰 묶음 · 충전 차례. 로봇 순번으로 엇갈려 다 같이 충전하지 않게."""
    out = []
    cycle = PATROL_MIN + SWAP_MIN
    for crew, s, e in spans:
        crew_robots = sorted((r for r in robots if r['shift_crew'] == crew and menus.get(r['id'])), key=lambda r: r['name'])
        for i, r in enumerate(crew_robots):
            menu = menus[r['id']]
            t, k = s, 0
            # 엇갈림: i 번째 로봇은 i/n 주기만큼 앞 충전부터 (첫 주기만 짧게)
            lead = timedelta(minutes=round(cycle * i / max(len(crew_robots), 1)))
            if lead >= timedelta(minutes=PATROL_MIN):
                swap_end = min(t + lead - timedelta(minutes=PATROL_MIN), e)
                if swap_end - t >= timedelta(minutes=10):
                    out.append((r, 'BATTERY_SWAP', t, swap_end, None))
                t = swap_end
            block_end = t + timedelta(minutes=PATROL_MIN) - (lead if lead < timedelta(minutes=PATROL_MIN) else timedelta())
            while t < e:
                item = menu[k % len(menu)]
                end = t + timedelta(minutes=item['dur'])
                if end > e:
                    break
                if t >= block_end:   # 묶음 끝: 충전
                    swap_end = min(t + timedelta(minutes=SWAP_MIN), e)
                    busy = [b for a, b in (taken or {}).get(r['id'], []) if a < swap_end and t < b]
                    if busy:   # 충전 자리에 기존 칸: 그 칸 뒤로 미룸
                        t = max(busy) + timedelta(minutes=GAP_MIN)
                        continue
                    out.append((r, 'BATTERY_SWAP', t, swap_end, None))
                    t = swap_end
                    block_end = t + timedelta(minutes=PATROL_MIN)
                    continue
                clash = [b for a, b in (taken or {}).get(r['id'], []) if a < end and t < b]
                if clash:   # 이미 있는 칸 (v3 순찰 등): 그 칸이 순찰 몫, 끝난 뒤 이어서
                    t = max(clash) + timedelta(minutes=GAP_MIN)
                    continue
                if hold_busy and (busy_at(t, hours, tz) or busy_at(end - timedelta(minutes=1), hours, tz)):
                    t += timedelta(minutes=5)
                    continue
                out.append((r, 'CONFIRMED', t, end, item))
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
    p.add_argument('--hold-busy', action='store_true', help='busy_hours 안에는 새 순찰을 두지 않음 (서버 BUSY_HOUR_HOLD 와 같게)')
    p.add_argument('--ledger')
    p.add_argument('--rollback')
    p.add_argument('--dry-run', action='store_true')
    args = p.parse_args()
    if args.rollback:
        led = json.load(open(args.rollback, encoding='utf-8'))
        api = Api(args.api or led['api'], args.dry_run)
        api.login(*account(args.account_file))
        n = gone = 0
        for sid in led['slots']:
            try:
                api.call('DELETE', f'/api/v1/schedule/slots/{sid}', write=True)
                n += 1
            except ApiError as e:
                if e.status != 404:
                    raise
                gone += 1
        print(json.dumps(dict(deleted=n, already_gone=gone), ensure_ascii=False))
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
    # 메뉴: 로봇마다 그 로봇의 v3 CONFIRMED 칸 (시나리오 · 판 · 배정 · 길이), 시나리오마다 하나
    menus, seen, taken = {}, set(), {}
    iso = lambda v: datetime.fromisoformat(v.replace('Z', '+00:00'))
    d0 = (start - timedelta(days=1)).date()
    for k in range(3):
        day = (d0 + timedelta(days=k)).isoformat()
        for s in api.call('GET', '/api/v1/schedule', params=dict(day=day, tz=args.tz))['slots']:
            if s.get('run_state') not in ('SKIPPED', 'MISSED'):
                taken.setdefault(s['robot_id'], []).append((iso(s['start']), iso(s['end'])))
            if s['kind'] != 'CONFIRMED' or not (s.get('memo') or '').startswith(TAG) or not s.get('assignment_id'):
                continue
            key = (s['robot_id'], s['scenario_id'], s['scenario_version'])
            if key in seen:
                continue
            seen.add(key)
            dur = (datetime.fromisoformat(s['end'].replace('Z', '+00:00')) - datetime.fromisoformat(s['start'].replace('Z', '+00:00'))).total_seconds() / 60
            menus.setdefault(s['robot_id'], []).append(dict(scenario_id=s['scenario_id'], scenario_version=s['scenario_version'],
                assignment_id=s['assignment_id'], dur=int(dur), name=(s.get('memo') or '').split(' ')[1]))
    for m in menus.values():
        m.sort(key=lambda x: x['name'])
    spans = duty_spans(start, until, times, hold_min, tz)
    todo = plan(robots, menus, spans, hours, args.hold_busy, tz, taken)
    # 교대 뒤 대기조 충전: 각 근무 구간 끝 (보류 시작) 부터 교대 시각 + AFTER_SHIFT_MIN
    for crew, s, e in spans:
        for r in robots:
            if r['shift_crew'] == crew and menus.get(r['id']) and e < until:
                todo.append((r, 'BATTERY_SWAP', e + timedelta(minutes=hold_min) , e + timedelta(minutes=hold_min + AFTER_SHIFT_MIN), None))
    ledger = dict(api=args.api, dry_run=args.dry_run, at=datetime.now(tz).isoformat(), start=start.isoformat(),
                  until=until.isoformat(), slots=[], conflicts=[], by_robot={}, plan=[])
    for r, kind, s, e, item in sorted(todo, key=lambda x: (x[2], x[0]['name'])):
        if any(a < e and s < b for a, b in taken.get(r['id'], [])):
            ledger['conflicts'].append(dict(memo=f"{r['name']} {s.astimezone(tz).strftime('%H:%M')} 기존 칸과 겹침"))
            continue
        taken.setdefault(r['id'], []).append((s, e))
        memo = f"{FILL} {s.astimezone(tz).strftime('%m-%d %H:%M')} {r['name']}" + (f" {item['name']}" if item else ' 충전')
        body = dict(robot_id=r['id'], start=s.isoformat(), end=e.isoformat(), kind=kind, memo=memo)
        if item:
            body.update(scenario_id=item['scenario_id'], scenario_version=item['scenario_version'],
                        assignment_id=item['assignment_id'], gait='start')
        ledger['plan'].append(dict(robot=r['name'], kind=kind, start=s.astimezone(tz).strftime('%m-%d %H:%M'),
                                   end=e.astimezone(tz).strftime('%H:%M'), what=item['name'] if item else '충전'))
        try:
            out = api.call('POST', '/api/v1/schedule/slots', body, write=True)
        except ApiError as ex:
            if ex.code != 'SCHEDULE_CONFLICT':
                raise
            ledger['conflicts'].append(dict(memo=memo))
            continue
        ledger['slots'].append(out['id'] if out else 'dry')
        ledger['by_robot'][r['name']] = ledger['by_robot'].get(r['name'], 0) + 1
    if args.ledger:
        json.dump(ledger, open(args.ledger, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    kinds = {}
    for x in ledger['plan']:
        kinds[x['kind']] = kinds.get(x['kind'], 0) + 1
    print(json.dumps(dict(dry_run=args.dry_run, spans=[(c, s.astimezone(tz).strftime('%m-%d %H:%M'), e.astimezone(tz).strftime('%m-%d %H:%M')) for c, s, e in spans],
                          planned=kinds, made=len(ledger['slots']), conflicts=len(ledger['conflicts']), robots=len(ledger['by_robot']),
                          menus={r['name']: len(menus.get(r['id'], [])) for r in robots}), ensure_ascii=False))


if __name__ == '__main__':
    main()
