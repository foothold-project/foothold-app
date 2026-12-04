#!/usr/bin/env python3
"""옛 duty-fill 칸 취소 (서버 자동 편성 duty_autofill 자리 돌림으로 넘어갈 때, 12/04 task_2ad7145f2eb7).

8830 에는 tools/mission_seed/duty_fill.py 가 넣은 근무조 칸 (memo 「duty-fill 」 로 시작, 「duty-fill 자동」 아님) 이
앞으로 하루치 남아 있다. 그대로 두면 자동 편성은 겹치지 않는 틈만 채워 1 쪽 8 칸 구성 (순찰 4 · 충전 1 · 점검 1) 이 안 된다.

- 지우지 않는다: 시작 안 한 칸 (run_state 없음 · 끝이 --after 뒤, 이미 시작한 충전 · 점검 칸 포함: 교대 자리 지키기를 붙잡지 않게) 을 SKIPPED · run_code DUTY_FILL_SUPERSEDED 로 둔다.
  서버는 시작하지 않고 (claim_due 는 run_state 없는 칸만), 자동 편성은 그 칸을 겹침으로 세지 않는다 (duty_autofill.SUPERSEDED).
- 대상: 조 (shift_crew) 가 있는 시뮬 로봇의 칸만. K-10 (조 없음) · 사람이 만든 칸 · 이미 시작한 칸은 그대로.
- 되돌리기: --revert <장부> 가 장부의 칸 중 아직 이 표시 그대로인 것만 run_state · run_at · run_code 를 비운다.
- 자동 편성의 그 구간 사건 (SHIFT_DUTY_FILLED) 이 이미 있으면 다시 채우지 않으므로, 반영 순서는 이 스크립트 → 서버 바꿈.

DB 주소는 환경 변수 FH_MIGRATE_DATABASE_URL (값은 출력하지 않음). 기본은 미리 보기, --apply 로 씀.
예: python3 tools/mission_seed/duty_fill_supersede.py --org <org id> --ledger /path/ledger.json [--apply]
    python3 tools/mission_seed/duty_fill_supersede.py --revert /path/ledger.json --apply
"""
import argparse
import json
import os
from datetime import datetime, timezone

from sqlalchemy import create_engine, text

CODE = 'DUTY_FILL_SUPERSEDED'
PICK = """
select s.id::text, r.name, s.kind, s.start_at, s.end_at, s.memo from schedule_slots s join robots r on r.id = s.robot_id
 where s.org_id = :org and r.org_id = :org and r.simulation and r.shift_crew is not null and r.archived_at is null
   and s.memo like 'duty-fill %%' and s.memo not like 'duty-fill 자동%%'
   and s.run_state is null and s.end_at > :after and not s.sim_history
 order by s.start_at, r.name"""


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('--org')
    p.add_argument('--after', help='ISO 시각. 기본 지금')
    p.add_argument('--ledger', help='취소한 칸 장부 (되돌리기용)')
    p.add_argument('--revert', help='장부 파일: 그 칸들의 취소를 되돌림')
    p.add_argument('--apply', action='store_true')
    a = p.parse_args()
    engine = create_engine(os.environ['FH_MIGRATE_DATABASE_URL'])
    now = datetime.now(timezone.utc)
    with engine.begin() as db:
        if a.revert:
            led = json.load(open(a.revert, encoding='utf-8'))
            ids = [x['id'] for x in led['slots']]
            n = db.execute(text("update schedule_slots set run_state = null, run_at = null, run_code = null"
                                " where id = any(cast(:ids as uuid[])) and run_state = 'SKIPPED' and run_code = :code"),
                           dict(ids=ids, code=CODE)).rowcount if a.apply else len(ids)
            print(json.dumps(dict(revert=n, of=len(ids), applied=a.apply), ensure_ascii=False))
            return
        after = datetime.fromisoformat(a.after) if a.after else now
        rows = db.execute(text(PICK), dict(org=a.org, after=after)).all()
        slots = [dict(id=i, robot=n, kind=k, start=s.isoformat(), end=e.isoformat(), memo=m) for i, n, k, s, e, m in rows]
        if a.apply and slots:
            db.execute(text("update schedule_slots set run_state = 'SKIPPED', run_at = :now, run_code = :code"
                            " where id = any(cast(:ids as uuid[])) and run_state is null"),
                       dict(now=now, code=CODE, ids=[x['id'] for x in slots]))
        if a.ledger:
            with open(a.ledger, 'w', encoding='utf-8') as f:
                json.dump(dict(org=a.org, at=now.isoformat(), applied=a.apply, code=CODE, slots=slots), f, ensure_ascii=False, indent=1)
        by = {}
        for x in slots:
            by[x['robot']] = by.get(x['robot'], 0) + 1
        print(json.dumps(dict(count=len(slots), robots=by, applied=a.apply), ensure_ascii=False))


if __name__ == '__main__':
    main()
