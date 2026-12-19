"""로봇 16 대 구성 (팀장 12/05 18:11 최종 결정) 을 운영 DB 에 넣는 스크립트 · 되돌리기 포함.

분류 · 운영 DB 변경 도구 (mai 가 배포 때 돌림)
작성 · 2026-12-05 18:4x fix/fleet16-1815 작업자
근거 · 팀장 18:11 「로봇은 무조건 16 대」 · owner-0124/fix-1815/REPORT.md
요지 · 근무조 8 = Go2 X + 무너진 집 시뮬 + 조 데모 6 · 대기조 8 = Go2-8585 + 지형 K-10 + 조 데모 6. 데모 둘은 보관 (지우지 않음)
상태 · 격리 운영 복제 (12/04 덤프) 에서만 실행 확인

하는 일 (기본은 dry-run, 바꿀 것만 출력 · --apply 때만 씀 · 쓰기 전 되돌리기 파일을 먼저 남김):
  1. 특수 로봇 넷 조 고정: Go2 X · 무너진 집 = ON_DUTY, Go2-8585 · K-10 = STANDBY, 넷 다 shift_crew = NULL.
     shift.rotate · duty_roles 자리 배정 · 대신 맡기는 shift_crew 없는 로봇과 실기를 건드리지 않으므로 이 값이 곧 고정이다.
  2. 데모 둘 보관 (기본 K-08 · K-16, 둘 다 12/04 운영 복제에서 shift_crew 없음 · 앞으로의 일정 칸 없음): archived_at 만 채운다.
     그 로봇의 ACTIVE 배정은 남는 로봇이 같은 시나리오를 이미 맡았으면 REMOVED, 아니면 같은 조 (없으면 주간 · 야간 차례) 데모 가운데
     ACTIVE 배정이 가장 적은 로봇에 새 배정을 만들고 원래 것은 REMOVED. 아직 시작 안 한 앞으로의 일정 칸은 새 배정 로봇으로 옮긴다
     (그 시간에 겹치는 칸이 있으면 옮기지 않고 출력만).
  3. 무너진 집 시뮬 로봇 하나: sim_world_id collapsed_house_v2 · 실기 아님 · 데모 아님 · 조 없음 · ON_DUTY.
     휴지통의 붕괴 주택 건물 · 1층을 꺼내 이름을 「무너진 집」 으로.
  4. 로봇 이름은 다른 로봇과 같은 꼴 (K-nn). 팀장 12/06 15:52 「로봇 이름이 '무너진 집' 이냐?」: 「무너진 집」 은 장소 (지도 ·
     임무 줄) 이름이고 로봇 이름이 아니다. --house-name 을 주지 않으면 그 로봇이 이미 K-nn 이면 그대로, 아니면 (예: 「무너진 집」)
     조직의 모든 로봇 (보관 · 기록 전용 포함) 이 쓰지 않은 다음 K 번호로 바꾼다 (house_name). 되돌리기 파일에 옛 이름을 남긴다.

쓰기:
  python -m apps.server.tools.fleet16                 # dry-run
  python -m apps.server.tools.fleet16 --apply --backup <파일.json>
  python -m apps.server.tools.fleet16 --revert <파일.json> [--apply]
접속은 FH_MIGRATE_DATABASE_URL (없으면 FH_DATABASE_URL). 접속 문자열은 출력하지 않는다.
"""
import argparse
import hashlib
import json
import os
import re
import secrets
import sys
import uuid
from datetime import datetime, timezone

import psycopg
from psycopg.rows import dict_row

ORG = '00000000-0000-4000-8000-000000000001'
REAL_DUTY, REAL_REST = 'Go2 X', 'Go2-8585'
COURSE = 'K-10'
HOUSE_WORLD = 'collapsed_house_v2'
MEMO = '16 대 구성 (팀장 12/05 18:11)'


def connect():
    url = os.environ.get('FH_MIGRATE_DATABASE_URL') or os.environ.get('FH_DATABASE_URL')
    if not url:
        sys.exit('FH_MIGRATE_DATABASE_URL 또는 FH_DATABASE_URL 이 필요합니다.')
    return psycopg.connect(url.replace('postgresql+psycopg://', 'postgresql://'), row_factory=dict_row)


def robots(cur, org):
    cur.execute('select id, name, simulation, demo, shift_group, shift_crew, archived_at, owner_user_id, sim_world_id, sim_state '
                'from robots where org_id = %s', (org,))
    return cur.fetchall()


K_NAME = re.compile(r'^K-(\d+)$')


def house_name(cur, org):
    """무너진 집 시뮬 로봇의 이름: 이미 K-nn 이면 그대로, 아니면 조직 로봇 (보관 · 기록 전용 포함) 이 쓰지 않은 다음 K 번호."""
    cur.execute('select name, sim_world_id, archived_at from robots where org_id = %s', (org,))
    rows = cur.fetchall()
    house = next((r for r in rows if r['archived_at'] is None and r['sim_world_id'] == HOUSE_WORLD), None)
    if house is not None and K_NAME.match(house['name']):
        return house['name']
    used = [int(m.group(1)) for r in rows if (m := K_NAME.match(r['name']))]
    return f'K-{max(used, default=0) + 1:02d}'


def live(rows, name):
    hit = [r for r in rows if r['name'] == name and r['archived_at'] is None]
    return hit[0] if len(hit) == 1 else None


def plan(cur, org, hold, house_name):
    """바꿀 것 목록 (아무것도 쓰지 않음)."""
    rows = robots(cur, org)
    p = dict(groups=[], hold=[], assign=[], slots=[], house=None, free=None, building=None, rename=None, warn=[])
    by = {r['name']: r for r in rows if r['archived_at'] is None}
    house = next((r for r in rows if r['archived_at'] is None and r['sim_world_id'] == HOUSE_WORLD), None)
    want = [(REAL_DUTY, 'ON_DUTY'), (REAL_REST, 'STANDBY'), (COURSE, 'STANDBY')]
    for name, group in want:
        r = live(rows, name)
        if r is None:
            p['warn'].append(f'{name}: 살아 있는 로봇이 하나가 아님 (없거나 이름 겹침) · 조를 바꾸지 않음')
            continue
        if r['shift_group'] != group or r['shift_crew'] is not None:
            p['groups'].append(dict(id=str(r['id']), name=name, group=group))
    if house is None:
        p['house'] = dict(name=house_name)
    else:
        if house['name'] != house_name:
            p['rename'] = dict(id=str(house['id']), old=house['name'], new=house_name)
        if house['shift_group'] != 'ON_DUTY' or house['shift_crew'] is not None:
            p['groups'].append(dict(id=str(house['id']), name=house['name'], group='ON_DUTY'))
        if house['sim_state'] == 'IDLE' and house['owner_user_id'] is not None:
            # 쉬는 시뮬 슬롯은 담당이 없어야 시작된다 (api.py · simulation.start: 담당 있는 IDLE = SIM_SLOT_BUSY).
            # 앞 판 fleet16 이 Go2 X 담당을 넣어 만든 행을 바로잡는다 (Codex 12/05 20:05 무너진 집 기동 409).
            p['free'] = dict(id=str(house['id']), name=house['name'], owner=str(house['owner_user_id']))
    # 데모 보관 · 남는 조 데모
    keep = [r for r in by.values() if r['demo'] and r['name'] not in hold]
    for name in hold:
        r = by.get(name)
        if r is None:
            p['warn'].append(f'{name}: 살아 있는 로봇이 아님 · 보관하지 않음')
            continue
        if not r['demo']:
            p['warn'].append(f'{name}: 데모가 아님 · 보관하지 않음')
            continue
        p['hold'].append(dict(id=str(r['id']), name=name, crew=r['shift_crew']))
    crew_count = {c: sum(r['shift_crew'] == c for r in keep) for c in ('DAY', 'NIGHT')}
    if (crew_count['DAY'], crew_count['NIGHT']) != (6, 6):
        p['warn'].append(f'보관 뒤 조 데모 주간 {crew_count["DAY"]} · 야간 {crew_count["NIGHT"]} (6 · 6 이어야 대기 인계 6 대)')
    if p['hold']:
        held = [uuid.UUID(h['id']) for h in p['hold']]
        cur.execute("select a.id, a.robot_id, a.scenario_version_id, sv.scenario_id from assignments a "
                    "left join scenario_versions sv on sv.id = a.scenario_version_id "
                    "where a.org_id = %s and a.status = 'ACTIVE'", (org,))
        active = cur.fetchall()
        keep_ids = {r['id'] for r in keep} | {r['id'] for r in by.values() if not r['demo']}
        load = {r['id']: sum(a['robot_id'] == r['id'] for a in active) for r in keep if r['shift_crew']}
        covered = {a['scenario_id'] for a in active if a['robot_id'] in keep_ids}
        for i, h in enumerate(p['hold']):
            crew = h['crew'] or ('DAY', 'NIGHT')[i % 2]
            pool = [r for r in keep if r['shift_crew'] == crew]
            for a in (a for a in active if a['robot_id'] == uuid.UUID(h['id'])):
                if a['scenario_id'] in covered:
                    p['assign'].append(dict(old=str(a['id']), new=None, to=None, to_name=None, src=h['name']))
                    continue
                to = min(pool, key=lambda r: (load[r['id']], r['name']))
                load[to['id']] += 1
                covered.add(a['scenario_id'])
                p['assign'].append(dict(old=str(a['id']), new=str(uuid.uuid4()), to=str(to['id']), to_name=to['name'], src=h['name']))
        moves = {x['old']: x for x in p['assign']}
        cur.execute("select id, robot_id, assignment_id, start_at, end_at from schedule_slots where org_id = %s and robot_id = any(%s) "
                    "and start_at > now() and run_state is null and not sim_history", (org, held))
        for s in cur.fetchall():
            m = moves.get(str(s['assignment_id']))
            if m is None or m['to'] is None:
                p['warn'].append(f'일정 칸 {s["id"]} ({s["start_at"]:%m-%d %H:%M}): 옮길 배정 없음 · 보관 로봇에 남김 (스케줄러는 보관 로봇을 돌리지 않음)')
                continue
            cur.execute("select 1 from schedule_slots where robot_id = %s and start_at < %s and end_at > %s and "
                        "(run_state is null or run_state in ('STARTING','STARTED')) limit 1", (uuid.UUID(m['to']), s['end_at'], s['start_at']))
            if cur.fetchone():
                p['warn'].append(f'일정 칸 {s["id"]} ({s["start_at"]:%m-%d %H:%M}): {m["to_name"]} 에 겹치는 칸 · 옮기지 않음')
                continue
            p['slots'].append(dict(id=str(s['id']), robot=str(s['robot_id']), assignment=str(s['assignment_id']), to=m['to'], new=m['new']))
    cur.execute('select b.id, b.name, b.archived_at, f.id as floor_id, f.archived_at as floor_archived from buildings b '
                'left join floors f on f.building_id = b.id where b.org_id = %s and b.sim_world_id = %s', (org, HOUSE_WORLD))
    b = cur.fetchall()
    if b:
        p['building'] = dict(id=str(b[0]['id']), name=b[0]['name'], archived=b[0]['archived_at'] is not None,
                             floors=[str(x['floor_id']) for x in b if x['floor_id'] and x['floor_archived'] is not None])
    else:
        p['warn'].append('붕괴 주택 건물 없음 · 지도는 sync_worlds 뒤에 다시 돌릴 것')
    return p


def show(p):
    for g in p['groups']:
        print(f'조 고정  {g["name"]} → {g["group"]} · 조 없음 (교대 · 자리 배정에서 빠짐)')
    for h in p['hold']:
        print(f'보관     {h["name"]} (조 {h["crew"] or "없음"})')
    for a in p['assign']:
        print(f'배정     {a["src"]} 배정 {a["old"][:8]} → ' + (f'{a["to_name"]} 로 옮김' if a['to'] else '이미 남은 로봇이 맡음 · REMOVED'))
    for s in p['slots']:
        print(f'일정 칸  {s["id"][:8]} → 새 배정 로봇으로')
    if p['house']:
        print(f'새 로봇  {p["house"]["name"]} (시뮬 · {HOUSE_WORLD} · 근무조 · 조 없음 · 쉬는 슬롯이라 담당 없음 · 띄운 사람이 담당)')
    if p.get('rename'):
        print(f'이름     {p["rename"]["old"]} → {p["rename"]["new"]} (로봇 이름은 K-nn · 「무너진 집」 은 장소 이름)')
    if p['free']:
        print(f'슬롯     {p["free"]["name"]} 쉬는 시뮬 슬롯의 담당을 비움 (담당 있는 IDLE 은 시작이 SIM_SLOT_BUSY)')
    if p['building'] and (p['building']['archived'] or p['building']['floors'] or p['building']['name'] != '무너진 집'):
        print(f'지도     {p["building"]["name"]} 휴지통에서 꺼냄 · 이름 「무너진 집」')
    for w in p['warn']:
        print('주의     ' + w)


def apply(cur, org, p, house_name, now):
    undo = dict(org=org, at=now.isoformat(), robots=[], created_robot=None, assignments_removed=[], assignments_created=[],
                slots=[], building=None)
    ids = [g['id'] for g in p['groups']] + [h['id'] for h in p['hold']]
    if ids:
        cur.execute('select id, shift_group, shift_crew, archived_at from robots where id = any(%s)', ([uuid.UUID(i) for i in ids],))
        undo['robots'] = [dict(id=str(r['id']), shift_group=r['shift_group'], shift_crew=r['shift_crew'],
                               archived_at=r['archived_at'] and r['archived_at'].isoformat()) for r in cur.fetchall()]
    for g in p['groups']:
        cur.execute('update robots set shift_group = %s, shift_crew = null where id = %s', (g['group'], uuid.UUID(g['id'])))
    for h in p['hold']:
        cur.execute('update robots set archived_at = %s where id = %s and archived_at is null', (now, uuid.UUID(h['id'])))
    for a in p['assign']:
        cur.execute("update assignments set status = 'REMOVED', removed_at = %s where id = %s and status = 'ACTIVE'", (now, uuid.UUID(a['old'])))
        undo['assignments_removed'].append(a['old'])
        if a['to']:
            cur.execute("insert into assignments (id, org_id, scenario_version_id, robot_id, status, approval_id, memo, created_by, scenario_name_snapshot) "
                        "select %s, org_id, scenario_version_id, %s, 'ACTIVE', approval_id, %s, created_by, scenario_name_snapshot "
                        "from assignments where id = %s", (uuid.UUID(a['new']), uuid.UUID(a['to']), f'{MEMO} · {a["src"]} 에서', uuid.UUID(a['old'])))
            undo['assignments_created'].append(a['new'])
    for s in p['slots']:
        cur.execute('update schedule_slots set robot_id = %s, assignment_id = %s where id = %s',
                    (uuid.UUID(s['to']), uuid.UUID(s['new']), uuid.UUID(s['id'])))
        undo['slots'].append(dict(id=s['id'], robot_id=s['robot'], assignment_id=s['assignment']))
    if p['free']:
        cur.execute("update robots set owner_user_id = null where id = %s and sim_state = 'IDLE'", (uuid.UUID(p['free']['id']),))
        undo['freed_owner'] = dict(id=p['free']['id'], owner=p['free']['owner'])
    if p.get('rename'):
        r = p['rename']
        cur.execute('update robots set name = %s where id = %s and name = %s', (r['new'], uuid.UUID(r['id']), r['old']))
        undo['renamed'] = r
    if p['house']:
        rid = uuid.uuid4()   # v4: 시뮬 관리자의 동적 슬롯 (simulation.start dynamic_robot)
        token = hashlib.sha256(secrets.token_bytes(32)).digest()   # 아무도 모르는 토큰: 시뮬 관리자가 띄울 때 새로 줌
        # 쉬는 슬롯 = 담당 없음 (api.py patch_robot 「쉬는 시뮬 슬롯은 담당이 없는 것이 규칙」). 띄운 사람이 담당이 된다.
        cur.execute("insert into robots (id, name, model, owner_user_id, agent_token_hash, org_id, simulation, sim_generation, sim_state, "
                    "sim_world_id, demo, default_gait, shift_group, shift_crew, history_only) values "
                    "(%s, %s, 'unitree_go2', null, %s, %s, true, 1, 'IDLE', %s, false, 'ame2', 'ON_DUTY', null, false)",
                    (rid, house_name, token, org, HOUSE_WORLD))
        undo['created_robot'] = str(rid)
    b = p['building']
    if b and (b['archived'] or b['floors'] or b['name'] != '무너진 집'):
        undo['building'] = dict(id=b['id'], name=b['name'], archived=b['archived'], floors=b['floors'])
        cur.execute('update buildings set archived_at = null, name = %s where id = %s', ('무너진 집', uuid.UUID(b['id'])))
        if b['floors']:
            cur.execute('update floors set archived_at = null where id = any(%s)', ([uuid.UUID(f) for f in b['floors']],))
    return undo


def revert(cur, undo, now):
    named = undo.get('renamed')
    if named:
        cur.execute('update robots set name = %s where id = %s and name = %s', (named['old'], uuid.UUID(named['id']), named['new']))
    freed = undo.get('freed_owner')
    if freed:
        cur.execute("update robots set owner_user_id = %s where id = %s and sim_state = 'IDLE' and owner_user_id is null",
                    (uuid.UUID(freed['owner']), uuid.UUID(freed['id'])))
    if undo['created_robot']:
        rid = uuid.UUID(undo['created_robot'])
        cur.execute('select count(*) as n from runs where robot_id = %s', (rid,))
        if cur.fetchone()['n']:
            print('무너진 집 로봇에 실행 기록이 있어 지우지 않고 보관만 함')
            cur.execute('update robots set archived_at = %s where id = %s', (now, rid))
        else:
            cur.execute('delete from robots where id = %s', (rid,))
    for s in undo['slots']:
        cur.execute('update schedule_slots set robot_id = %s, assignment_id = %s where id = %s and run_state is null',
                    (uuid.UUID(s['robot_id']), uuid.UUID(s['assignment_id']), uuid.UUID(s['id'])))
    for a in undo['assignments_created']:
        cur.execute("update assignments set status = 'REMOVED', removed_at = %s where id = %s", (now, uuid.UUID(a)))
    for a in undo['assignments_removed']:
        cur.execute("update assignments set status = 'ACTIVE', removed_at = null where id = %s", (uuid.UUID(a),))
    for r in undo['robots']:
        cur.execute('update robots set shift_group = %s, shift_crew = %s, archived_at = %s where id = %s',
                    (r['shift_group'], r['shift_crew'], r['archived_at'], uuid.UUID(r['id'])))
    b = undo['building']
    if b:
        cur.execute('update buildings set name = %s, archived_at = case when %s then %s else null end where id = %s',
                    (b['name'], b['archived'], now, uuid.UUID(b['id'])))
        if b['floors']:
            cur.execute('update floors set archived_at = %s where id = any(%s)', (now, [uuid.UUID(f) for f in b['floors']]))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--org', default=ORG)
    ap.add_argument('--hold', nargs=2, default=['K-08', 'K-16'], help='보관할 데모 둘')
    ap.add_argument('--house-name', help='무너진 집 시뮬 로봇 이름 (기본: 지금 K-nn 이름 또는 쓰지 않은 다음 K 번호)')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--backup', help='--apply 때 되돌리기 파일 (필수)')
    ap.add_argument('--revert', help='되돌리기 파일로 되돌림 (--apply 없으면 내용만 출력)')
    a = ap.parse_args(argv)
    now = datetime.now(timezone.utc)
    with connect() as conn, conn.cursor() as cur:
        if a.revert:
            undo = json.load(open(a.revert, encoding='utf-8'))
            print(json.dumps(undo, ensure_ascii=False, indent=1)[:4000])
            if a.apply:
                revert(cur, undo, now)
                conn.commit()
                print('되돌림 완료')
            else:
                conn.rollback()
                print('dry-run: --apply 로 되돌림')
            return
        a.house_name = a.house_name or house_name(cur, a.org)
        p = plan(cur, a.org, a.hold, a.house_name)
        show(p)
        if not a.apply:
            conn.rollback()
            print('dry-run: 바꾸지 않음 · --apply --backup <파일> 로 씀')
            return
        if not a.backup:
            sys.exit('--apply 에는 --backup 이 필요합니다')
        undo = apply(cur, a.org, p, a.house_name, now)
        with open(a.backup, 'x', encoding='utf-8') as f:   # 있는 파일을 덮지 않음
            json.dump(undo, f, ensure_ascii=False, indent=1)
        conn.commit()
        print(f'적용 완료 · 되돌리기 파일 {a.backup}')


if __name__ == '__main__':
    main()
