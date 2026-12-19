"""8830 16 대 두 조 한 번에 적용 (fleet16 DB + 시뮬 띄우기) · 되돌리기 포함.

분류 · 운영 적용 도구 (mai 가 돌림)
작성 · 2026-12-06 05:5x fix/fleet16-order-0543 작업자
근거 · 팀장 12/06 05:34 확정 (근무조 = Go2 X + 무너진 집 시뮬 · 대기조 = Go2-8585 + 장애물 경기장 시뮬) · 05:25 정정 (지형 학습 시뮬 = 장애물 경기장) ·
       owner-0124/deliver-1205/FLEET16-APPLY-0538.md
요지 · 기본 dry-run. --apply 때만: 1) 떠 있는 K-08 · K-16 내림 (내리기가 지운 demo 값은 되살림) 2) fleet16 DB 적용 (되돌리기 파일) 3) 무너진 집 POST collapsed_house_v2/f1
       4) K-10 DELETE 뒤 obstacle_arena/f1 로 POST (demo 값 그대로) 5) 16 대 · 조 · 세계 · 연결 표
상태 · 격리 복제에서 DB 단계 확인 · 시뮬 단계는 격리에 시뮬 관리자가 없어 미확인

쓰기 (serve 사본 루트에서):
  python -m apps.server.tools.fleet16_apply                                   # dry-run (아무것도 안 씀)
  python -m apps.server.tools.fleet16_apply --apply --backup <파일.json>      # 적용 (<파일.json> · <파일.json>.sim.json 둘을 새로 만듦)
  python -m apps.server.tools.fleet16_apply --revert <파일.json> [--apply]    # 되돌리기
DB 접속은 fleet16 와 같음 (FH_MIGRATE_DATABASE_URL 없으면 FH_DATABASE_URL). API 는 --base (기본 8830) 에 --accounts 의
<ROLE>_USER · <ROLE>_PASS 로 로그인. 접속 문자열 · 계정 값은 출력하지 않는다.
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from apps.server.tools import fleet16 as F

HOUSE_WORLD, ARENA_WORLD, COURSE_WORLD = 'collapsed_house_v2/f1', 'obstacle_arena/f1', 'terrain_course/f1'


class Api:
    def __init__(self, base, accounts, role):
        vals = dict(l.split('=', 1) for l in Path(accounts).read_text().splitlines() if '=' in l and not l.startswith('#'))
        self.base, self.token = base.rstrip('/'), None
        self.token = self.call('POST', '/api/v1/auth/login', {'username': vals[role + '_USER'], 'password': vals[role + '_PASS'],
                                                              'client': 'app'})['access_token']

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        head = {'content-type': 'application/json'} if data else {}
        if self.token:
            head['authorization'] = 'Bearer ' + self.token
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=head)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                text = r.read()
                return json.loads(text) if text else None
        except urllib.error.HTTPError as e:
            raise RuntimeError(f'{method} {path.split("?")[0]} → {e.code} {e.read()[:300].decode("utf-8", "replace")}') from None


def rows(org):
    with F.connect() as conn, conn.cursor() as cur:
        cur.execute('select id, name, simulation, demo, shift_group, shift_crew, sim_world_id, sim_state, owner_user_id '
                    'from robots where org_id = %s and archived_at is null order by name', (org,))
        return {r['name']: r for r in cur.fetchall()}


def wait_state(org, name, want, sec=90):
    end = time.monotonic() + sec
    while time.monotonic() < end:
        r = rows(org).get(name)
        if r and r['sim_state'] in want:
            return r['sim_state']
        time.sleep(1)
    return (rows(org).get(name) or {}).get('sim_state')


def down(api, org, name):
    r = rows(org).get(name)
    if not r or r['sim_state'] == 'IDLE':
        return 'IDLE'
    api.call('DELETE', f'/api/v1/simulation/robots/{r["id"]}')
    return wait_state(org, name, {'IDLE'})


def up(api, org, name, world, demo):
    r = rows(org)[name]
    got = api.call('POST', '/api/v1/simulation/robots', {'robot_id': str(r['id']), 'world_id': world, 'demo': bool(demo)})
    return (got or {}).get('state'), wait_state(org, name, {'ACTIVE'}, 120)


def keep_demo(org, name, was):
    with F.connect() as conn, conn.cursor() as cur:
        cur.execute('update robots set demo = %s where org_id = %s and name = %s and archived_at is null and demo is distinct from %s',
                    (was, org, name, was))
        if cur.rowcount:
            print(f'{name} demo {was} 되살림 (내리기가 지운 값)')
        conn.commit()


def table(org, api=None):
    conn = {}
    if api:
        try:
            conn = {x['name']: x.get('connection') for x in api.call('GET', '/api/v1/robots')['items']}
        except RuntimeError as e:
            print('연결 표 못 읽음:', e)
    rs = rows(org)
    order = sorted(rs.values(), key=lambda r: (r['shift_group'] != 'ON_DUTY', r['simulation'], r['demo'], r['name']))
    print(f'\n로봇 {len(rs)} 대 · 근무조 {sum(r["shift_group"] == "ON_DUTY" for r in rs.values())} · 대기조 {sum(r["shift_group"] == "STANDBY" for r in rs.values())}')
    print(f'{"이름":<10} {"조":<8} {"교대":<6} {"종류":<6} {"세계":<20} {"시뮬 상태":<9} 연결')
    for r in order:
        kind = '실기' if not r['simulation'] else '데모' if r['demo'] else '시뮬'
        print(f'{r["name"]:<10} {r["shift_group"] or "-":<8} {r["shift_crew"] or "-":<6} {kind:<6} {r["sim_world_id"] or "-":<20} '
              f'{r["sim_state"] or "-":<9} {conn.get(r["name"], "-")}')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--org', default=F.ORG)
    ap.add_argument('--hold', nargs=2, default=['K-08', 'K-16'])
    ap.add_argument('--house-name', help='무너진 집 시뮬 로봇 이름 (기본: fleet16.house_name · K-nn)')
    ap.add_argument('--course', default=F.COURSE, help='장애물 경기장으로 옮길 지형 시뮬 (기본 K-10)')
    ap.add_argument('--base', default='http://127.0.0.1:8830')
    ap.add_argument('--accounts', default='/home/jay/data/foothold/demo-day-8820/accounts.env')
    ap.add_argument('--role', default='ADMIN')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--backup')
    ap.add_argument('--revert')
    a = ap.parse_args(argv)

    if a.revert:
        sim = json.loads(Path(a.revert + '.sim.json').read_text(encoding='utf-8'))
        print('되돌릴 것: 무너진 집 내림 ·', f'{a.course} 를 {sim["course_world"]} 로 다시 띄움 · fleet16 --revert', a.revert)
        if not a.apply:
            print('dry-run: --apply 로 되돌림')
            return
        if not a.house_name:
            with F.connect() as conn, conn.cursor() as cur:
                a.house_name = F.house_name(cur, a.org)
        api = Api(a.base, a.accounts, a.role)
        if sim.get('house_up'):
            print('무너진 집 내림:', down(api, a.org, a.house_name))
        if sim.get('course_moved'):
            print(f'{a.course} 내림:', down(api, a.org, a.course))
            print(f'{a.course} → {sim["course_world"]}:', up(api, a.org, a.course, sim['course_world'], sim['course_demo']))
        F.main(['--revert', a.revert, '--apply'])
        print('보관했던 K-08 · K-16 은 DB 만 돌아옴 · 다시 띄우려면 POST /api/v1/simulation/robots (world factory_site/f1)')
        table(a.org, api)
        return

    # 1) DB 계획 (fleet16 dry-run 과 같은 출력)
    with F.connect() as conn, conn.cursor() as cur:
        a.house_name = a.house_name or F.house_name(cur, a.org)
        p = F.plan(cur, a.org, a.hold, a.house_name)
        F.show(p)
        conn.rollback()
    rs = rows(a.org)
    course = rs.get(a.course)
    hold_up = [h for h in a.hold if h in rs and rs[h]['sim_state'] != 'IDLE']
    print(f'\n시뮬 단계 (API {a.base}):')
    for h in hold_up:
        print(f'  내림   {h} (보관 전 · 지금 {rs[h]["sim_state"]})')
    house = next((r for r in rs.values() if r['sim_world_id'] == HOUSE_WORLD.split('/')[0]), None)
    if house is None or house['sim_state'] != 'ACTIVE':
        print(f'  띄움   {a.house_name} → {HOUSE_WORLD} (demo 아님 · 띄운 계정이 담당)')
    move = course is not None and course['sim_world_id'] != ARENA_WORLD.split('/')[0]
    if course is None:
        print(f'  주의   {a.course} 없음 · 세계 안 바꿈')
    elif move:
        print(f'  옮김   {a.course} {course["sim_world_id"]} → {ARENA_WORLD} (DELETE 뒤 POST · demo {course["demo"]} 그대로)')
    table(a.org)
    if not a.apply:
        print('\ndry-run: 바꾸지 않음 · --apply --backup <파일.json> 로 씀')
        return
    if not a.backup:
        sys.exit('--apply 에는 --backup 이 필요합니다')
    side = Path(a.backup + '.sim.json')
    if Path(a.backup).exists() or side.exists():
        sys.exit('되돌리기 파일이 이미 있음 · 덮지 않음')
    api = Api(a.base, a.accounts, a.role)
    sim = dict(course=a.course, course_world=(course['sim_world_id'] + '/f1') if course and course['sim_world_id'] else COURSE_WORLD,
               course_demo=bool(course and course['demo']), course_moved=False, house_up=False, held_down=[])
    side.write_text(json.dumps(sim, ensure_ascii=False, indent=1), encoding='utf-8')
    for h in hold_up:
        was = bool(rs[h]['demo'])
        try:
            print(f'{h} 내림:', down(api, a.org, h)); sim['held_down'].append(h)
        except RuntimeError as e:
            print(f'주의 {h} 내리기 실패 (보관은 계속):', e)
        # 시뮬을 내리면 서버가 쉬는 슬롯의 demo 를 false 로 지운다 (12/06 05:50 8830 실측). fleet16 은 데모만 보관하므로
        # 내리기 전 demo 값을 되살린 뒤 보관한다 (그 전에는 「데모가 아님 · 보관하지 않음」 으로 건너뜀)
        keep_demo(a.org, h, was)
    F.main(['--apply', '--backup', a.backup, '--hold', *a.hold, '--house-name', a.house_name])
    try:
        print(f'{a.house_name} 띄움:', up(api, a.org, a.house_name, HOUSE_WORLD, False)); sim['house_up'] = True
    except RuntimeError as e:
        print('주의 무너진 집 띄우기 실패:', e)
    if move:
        try:
            print(f'{a.course} 내림:', down(api, a.org, a.course)); sim['course_moved'] = True
            print(f'{a.course} → {ARENA_WORLD}:', up(api, a.org, a.course, ARENA_WORLD, sim['course_demo']))
        except RuntimeError as e:
            print(f'주의 {a.course} 옮기기 실패:', e)
            if sim['course_moved']:
                try:
                    print(f'{a.course} 원래 세계로:', up(api, a.org, a.course, sim['course_world'], sim['course_demo']))
                    sim['course_moved'] = False
                except RuntimeError as e2:
                    print(f'주의 {a.course} 원래 세계로도 실패 · 손으로 POST 필요:', e2)
    side.write_text(json.dumps(sim, ensure_ascii=False, indent=1), encoding='utf-8')
    table(a.org, api)
    print(f'\n되돌리기: python -m apps.server.tools.fleet16_apply --revert {a.backup} --apply')


if __name__ == '__main__':
    main()
