"""재기동 보정 (mai 결정 80, 11/29): 8830 재기동 직후 한 번 돌려 시뮬 로봇마다 시작 배터리를 정한다.

시작 SoC = 마지막 기록 값 + 확인된 정지 (그 몸의 SIM_ROBOT_REMOVED) 부터 지금까지 꺼진 동안 충전
(simulation.CHARGE_PCT_PER_H, S16b 와 같은 계산 last_vitals), 상한 100. 기록이 없으면 80 %.
결과는 SIM_VITALS_ADJUSTED 사건 (category LINK, data.reason restart_adjust · before · after) 로 남기고,
다음 시뮬 시작은 그 값에서 충전을 다시 더하지 않는다 (simulation.last_vitals). 같은 재기동에서 두 번 돌리면
두 번째는 이미 보정된 기록을 보고 아무것도 쓰지 않는다. 그 뒤 새 끊김 기록이 오면 그것이 이긴다.

  FH_DATABASE_URL=… python -m apps.server.tools.sim_restart_adjust [--dry-run] [--org <uuid>]
FH_DATABASE_URL 은 환경 변수로만 받고 출력하지 않는다. --org 가 없으면 FH_ORG_ID.
"""
import argparse
import json
import os
from uuid import UUID

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server.event_messages import render
from apps.server.fh_server.models import Event, Robot, now
from apps.server.fh_server.simulation import ADJUSTED, VITALS_CODES, last_vitals, vitals_after

NO_RECORD_SOC = 80.0
REASON = 'restart_adjust'


def adjust(db, org_id, *, robot_ids=None, dry_run=False):
    """[{robot_id, before, after, applied}] for each simulation robot (or the given ids). Writes unless dry_run."""
    if robot_ids is None:
        robot_ids = [str(r) for r in db.scalars(select(Robot.id).where(Robot.org_id == org_id,
            Robot.simulation.is_(True), Robot.archived_at.is_(None)).order_by(Robot.name, Robot.id))]
    rows = []
    for rid in robot_ids:
        after = vitals_after(db, org_id, rid)  # same release boundary as last_vitals (reviewer, 1d137040)
        latest = None if after is None else db.scalar(select(Event).where(Event.org_id == org_id,
            Event.robot_id == rid, Event.code.in_(VITALS_CODES), Event.data.has_key('sim_vitals'), Event.id > after)
            .order_by(Event.id.desc()).limit(1))
        if latest is not None and latest.code == ADJUSTED:  # this restart is already adjusted: never twice
            soc = latest.data['sim_vitals'].get('battery_soc')
            rows.append(dict(robot_id=rid, before=latest.data.get('before'), after=soc, applied=False))
            continue
        vitals = last_vitals(db, org_id, rid)
        before = latest.data['sim_vitals'].get('battery_soc') if latest is not None and vitals is not None else None
        after = round(vitals['battery_soc'], 3) if vitals and vitals.get('battery_soc') is not None else NO_RECORD_SOC
        rows.append(dict(robot_id=rid, before=before, after=after, applied=not dry_run))
        if not dry_run:
            db.add(render(db, Event(org_id=org_id, robot_id=rid, at=now(), category='LINK', code=ADJUSTED, severity='INFO',
                         data={'robot_id': rid, 'reason': REASON, 'before': before, 'after': after, 'sim_vitals': {
                             'battery_soc': after, 'joint_temp_c': (vitals or {}).get('joint_temp_c'),
                             'state_age_s': (vitals or {}).get('rest_s') or 0}})))
    return rows


def main(argv=None):
    parser = argparse.ArgumentParser(description='재기동 보정: 시뮬 로봇 시작 배터리')
    parser.add_argument('--dry-run', action='store_true', help='로봇별 전 · 후 값만 출력, 쓰지 않음')
    parser.add_argument('--org', default=os.environ.get('FH_ORG_ID'))
    args = parser.parse_args(argv)
    if not args.org:
        parser.error('--org 또는 FH_ORG_ID 필요')
    engine = create_engine(os.environ['FH_DATABASE_URL'])  # env only, never printed
    try:
        with Session(engine) as db:
            rows = adjust(db, UUID(args.org), dry_run=args.dry_run)
            if not args.dry_run:
                db.commit()
            names = dict(db.execute(select(Robot.id, Robot.name).where(Robot.org_id == UUID(args.org))).all())
        for row in rows:
            print(json.dumps({'robot': names.get(UUID(row['robot_id']), row['robot_id']), **row}, ensure_ascii=False))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
