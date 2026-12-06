"""관제 근무조 8 칸을 큰 공장 1 층 임무로 (팀장 12/06 20:52 「지금까지 화면에 보여진 건 쭉 큰 공장 1 층 마당과 배관」).

분류 · 운영 DB 변경 도구 (mai 가 배포 때 돌림)
작성 · 2026-12-06 21:0x fix/duty8-factory1f-2058 작업자 (Claude)
근거 · owner-0124/deliver-1205/DUTY-1F-2058.md · SITES-SCENARIO-0608.md (12/06 06:38~09:11 현장 배치)
요지 · 서버를 멈춘 사이에 돌림. 조 시뮬 (shift_crew 있음) 의 1 층 밖 ACTIVE 배정을 REMOVED, 시뮬을 옮길 로봇의 도는 칸을 FAILED DUTY_FIELD_SWITCH, 1 층 밖 아직 안 한 앞으로의 칸을 지움 (행 전체를 되돌리기 파일에). 시뮬 월드 옮기기는 API (sites_apply --revert) 몫
상태 · 격리 8830 복제에서만 실행 확인

조 없는 로봇 (Go2 X · Go2-8585 · 무너진 집 · 장애물 경기장 K-10) 과 실기는 건드리지 않는다. 지난 칸 · 도는 칸 · 기록은 그대로.
자리 배정기 (shift.seat_write) 는 이 브랜치부터 배정이 ACTIVE 인 마지막 근무조 칸을 본뜨므로, 이 스크립트 뒤 조 로봇은
1 층 F-x 배정 칸을 본떠 순찰을 연다.

쓰기:
  python -m apps.server.tools.duty_factory1f                 # dry-run
  python -m apps.server.tools.duty_factory1f --apply --backup <파일.json>
  python -m apps.server.tools.duty_factory1f --revert <파일.json> [--apply]
접속은 FH_MIGRATE_DATABASE_URL (없으면 FH_DATABASE_URL). 접속 문자열은 출력하지 않는다.
"""
import argparse
import json
import os
import sys
import uuid
from datetime import datetime, timezone

import psycopg
from psycopg.rows import dict_row

ORG = '00000000-0000-4000-8000-000000000001'
BUILDING, FLOOR_PREFIX = '큰 공장', '1층'
FIELD_WORLD = 'factory_site'


def connect():
    url = os.environ.get('FH_MIGRATE_DATABASE_URL') or os.environ.get('FH_DATABASE_URL')
    if not url:
        sys.exit('FH_MIGRATE_DATABASE_URL 또는 FH_DATABASE_URL 이 필요합니다.')
    return psycopg.connect(url.replace('postgresql+psycopg://', 'postgresql://'), row_factory=dict_row)


def field_floors(cur, org):
    cur.execute('select f.id from floors f join buildings b on b.id = f.building_id where f.org_id = %s and b.name = %s '
                'and f.name like %s and f.archived_at is null', (org, BUILDING, FLOOR_PREFIX + '%'))
    return [r['id'] for r in cur.fetchall()]


def plan(cur, org, end_running='moving'):
    f1 = field_floors(cur, org)
    if not f1:
        sys.exit(f'{BUILDING} {FLOOR_PREFIX} 층을 찾지 못함 · 바꾸지 않음')
    cur.execute('select id, name, sim_world_id, shift_crew from robots where org_id = %s and archived_at is null '
                'and simulation and shift_crew is not null order by name', (org,))
    crew = cur.fetchall()
    ids = [r['id'] for r in crew]
    cur.execute('select a.id, a.robot_id, sv.name from assignments a join scenario_versions sv on sv.id = a.scenario_version_id '
                "where a.org_id = %s and a.status = 'ACTIVE' and a.robot_id = any(%s) and not (sv.floor_ids <@ %s)",
                (org, ids, f1))
    assignments = cur.fetchall()
    cur.execute('select s.id, s.robot_id, s.start_at, sv.name from schedule_slots s join scenario_versions sv '
                'on sv.scenario_id = s.scenario_id and sv.number = s.scenario_version where s.org_id = %s and s.robot_id = any(%s) '
                "and s.kind = 'CONFIRMED' and s.run_state is null and s.start_at > now() and not s.sim_history "
                'and not (sv.floor_ids <@ %s)', (org, ids, f1))
    slots = cur.fetchall()
    # 1 층 배정이 하나도 남지 않는 로봇은 자리 배정기가 순찰을 열 본이 없다
    cur.execute('select distinct a.robot_id from assignments a join scenario_versions sv on sv.id = a.scenario_version_id '
                "where a.org_id = %s and a.status = 'ACTIVE' and a.robot_id = any(%s) and sv.floor_ids <@ %s", (org, ids, f1))
    has_f1 = {r['robot_id'] for r in cur.fetchall()}
    # 시뮬을 옮길 로봇 (월드가 1 층 아님) 의 도는 · 시작 중 칸: 시뮬을 내리면 그 실행은 사라지는데 칸은 end_at + 60 초까지
    # STARTED 로 남아 자리 배정기가 순찰로 센다 (Codex VERIFY-DUTY1F 15 분: 새 1 층 순찰 1 대). 서버를 멈춘 사이에 끝낸다.
    moving = [r['id'] for r in crew if (r['sim_world_id'] or '') != FIELD_WORLD] if end_running == 'moving' else (
        ids if end_running == 'all' else [])
    cur.execute("select s.id, s.robot_id, s.run_state from schedule_slots s where s.org_id = %s and s.robot_id = any(%s) "
                "and s.run_state in ('STARTING', 'STARTED')", (org, moving))
    running = cur.fetchall()
    return dict(crew=crew, assignments=assignments, slots=slots, has_f1=has_f1, running=running)


def show(p):
    names = {r['id']: r['name'] for r in p['crew']}
    for r in p['crew']:
        a = sum(x['robot_id'] == r['id'] for x in p['assignments'])
        s = sum(x['robot_id'] == r['id'] for x in p['slots'])
        world = r['sim_world_id'] or '-'
        flag = '' if world == FIELD_WORLD else f' · 시뮬을 {FIELD_WORLD}/f1 로 다시 띄워야 함 (API)'
        miss = '' if r['id'] in p['has_f1'] else ' · 주의: 1 층 ACTIVE 배정 없음 (순찰 본 없음)'
        g = sum(x['robot_id'] == r['id'] for x in p['running'])
        print(f'{r["name"]:6} {r["shift_crew"]:5} 월드 {world:22} 1 층 밖 배정 {a} → REMOVED · 앞 칸 {s} → 지움 · 도는 칸 {g} → 끝냄{flag}{miss}')
    print(f'합계 배정 {len(p["assignments"])} · 칸 {len(p["slots"])} · 도는 칸 {len(p["running"])} · 조 로봇 {len(p["crew"])} '
          f'(이름 {", ".join(sorted(set(names.values())))})')


def apply(cur, p, now):
    a_ids = [x['id'] for x in p['assignments']]
    s_ids = [x['id'] for x in p['slots']]
    cur.execute("update assignments set status = 'REMOVED', removed_at = %s where id = any(%s) and status = 'ACTIVE' returning id",
                (now, a_ids))
    a_done = [str(r['id']) for r in cur.fetchall()]
    # 칸은 지운다 (run_state 는 run_at · run_code 짝 제약이 있어 SKIPPED 로 둘 수 없음). 되돌리기용으로 행 전체를 남긴다
    cur.execute('delete from schedule_slots where id = any(%s) and run_state is null returning *', (s_ids,))
    s_done = [{k: (v.isoformat() if hasattr(v, 'isoformat') else str(v) if isinstance(v, uuid.UUID) else v)
               for k, v in r.items()} for r in cur.fetchall()]
    # 도는 칸 끝냄: FAILED · DUTY_FIELD_SWITCH (START_FAILS · RUN_REPORT_LOST 가 아니라 쉬기 · 늦은 보고 감시 · 대신 맡기에 안 걸림).
    # 서버가 멈춘 동안에만 (스케줄러가 메모리에 든 칸을 다시 쓰지 않게) 부른다. 원래 상태를 되돌리기 파일에.
    r_ids = [x['id'] for x in p['running']]
    cur.execute("update schedule_slots s set run_state = 'FAILED', run_code = 'DUTY_FIELD_SWITCH' from schedule_slots o "
                "where s.id = o.id and s.id = any(%s) and s.run_state in ('STARTING', 'STARTED') "
                'returning s.id, o.run_state, o.run_code', (r_ids,))
    r_done = [dict(id=str(r['id']), run_state=r['run_state'], run_code=r['run_code']) for r in cur.fetchall()]
    return dict(at=now.isoformat(), assignments=a_done, slots=s_done, ended=r_done)


def revert(cur, undo):
    cur.execute("update assignments set status = 'ACTIVE', removed_at = null where id = any(%s) and status = 'REMOVED'",
                ([uuid.UUID(i) for i in undo['assignments']],))
    a = cur.rowcount
    n = 0
    for row in undo['slots']:
        cols = list(row)
        cur.execute(f'insert into schedule_slots ({", ".join(cols)}) values ({", ".join(["%s"] * len(cols))}) '
                    'on conflict do nothing', [json.dumps(v) if isinstance(v, (dict, list)) else v for v in row.values()])
        n += cur.rowcount
    e = 0
    for row in undo.get('ended', []):
        cur.execute("update schedule_slots set run_state = %s, run_code = %s where id = %s and run_state = 'FAILED' "
                    "and run_code = 'DUTY_FIELD_SWITCH'", (row['run_state'], row['run_code'], uuid.UUID(row['id'])))
        e += cur.rowcount
    print(f'되돌림 배정 {a} · 칸 {n} · 끝낸 칸 {e} (끝낸 칸의 실행은 시뮬을 내려 이미 없음: 되돌려도 end_at 뒤 RUN_REPORT_LOST 로 끝남)')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--org', default=ORG)
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--backup', help='--apply 때 되돌리기 파일 (필수, 있는 파일은 덮지 않음)')
    ap.add_argument('--revert', help='되돌리기 파일로 되돌림 (--apply 없으면 dry-run)')
    ap.add_argument('--end-running', choices=('moving', 'all', 'none'), default='moving',
                    help='끝낼 도는 칸: moving = 시뮬을 옮길 로봇만 (운영 기본), all = 조 로봇 전부 (격리 덤프의 남은 칸), none')
    a = ap.parse_args(argv)
    now = datetime.now(timezone.utc)
    with connect() as conn, conn.cursor() as cur:
        if a.revert:
            undo = json.load(open(a.revert, encoding='utf-8'))
            print(f'되돌리기 파일: 배정 {len(undo["assignments"])} · 칸 {len(undo["slots"])}')
            if a.apply:
                revert(cur, undo)
                conn.commit()
            else:
                conn.rollback()
                print('dry-run: --apply 로 되돌림')
            return
        p = plan(cur, a.org, a.end_running)
        show(p)
        if not a.apply:
            conn.rollback()
            print('dry-run: 바꾸지 않음 · --apply --backup <파일> 로 씀')
            return
        if not a.backup:
            sys.exit('--apply 에는 --backup 이 필요합니다')
        undo = apply(cur, p, now)
        with open(a.backup, 'x', encoding='utf-8') as f:
            json.dump(undo, f, ensure_ascii=False, indent=1)
        conn.commit()
        print(f'적용 완료 · 배정 {len(undo["assignments"])} · 칸 {len(undo["slots"])} · 끝낸 칸 {len(undo["ended"])} · 되돌리기 파일 {a.backup}')


if __name__ == '__main__':
    main()
