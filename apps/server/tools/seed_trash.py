"""휴지통 시드: 시나리오 DB 의 실제 현장을 앱의 「지우기」 와 같은 규칙으로 휴지통에 옮긴다 (팀장 12/07 · 휴지통은 실제 지운 기록만).

화면 글을 지어내지 않는다. 지운 기록 (언제 · 누가 · 무엇을) 은 앱이 지울 때와 같은 사건 (FLOOR_DELETED · BUILDING_DELETED · SITE_DELETED,
같은 data 꼴) 과 archived_at 으로만 남긴다. 휴지통 API (fh_server/trash.py) 가 그것을 그대로 읽는다.
순서도 앱과 같다: 층 (쓰는 곳이 있으면 거절 · 짝 지형도 함께) → 건물 → 현장. 현장 안에 운행 기록이 있으면 건너뛴다.

    FH_DATABASE_URL=... python -m apps.server.tools.seed_trash --site 테스트 --actor 총괄            # 미리 보기 (쓰지 않음)
    FH_DATABASE_URL=... python -m apps.server.tools.seed_trash --site 테스트 --actor 총괄 --apply    # 적용
    FH_DATABASE_URL=... python -m apps.server.tools.seed_trash --site 테스트 --actor 총괄 --restore  # 되돌리기 (휴지통 복원과 같은 사건)
    ... --site '시뮬 월드' --building '지형 코스' --actor 총괄 --apply   # 현장은 두고 그 건물 (층 · 짝 지형) 만 (12/06 옛 지형 코스)

DB 주소 · 계정 값은 출력하지 않는다. 운영 적용은 mai 만 한다.
"""
import argparse
import os
import sys

from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

from apps.server.fh_server.api import event
from apps.server.fh_server.models import Building, Floor, Run, Site, Terrain, User, now
from apps.server.fh_server.resource_archive import require_unused



class Refused(Exception):
    pass


def refuse(status, code, message):
    raise Refused(f'{code}: {message}')


def scope(row):
    if isinstance(row, Site):
        return {'site_id': str(row.id)}
    if isinstance(row, Building):
        return {'site_id': str(row.site_id), 'building_id': str(row.id)}
    return {'building_id': str(row.building_id), 'floor_id': str(row.id)}


def record(db, actor, code, row, **data):
    """maps.py record() 와 같은 꼴 (휴지통 「지운 사람」 은 이 사건의 user_id 로 읽힌다)."""
    event(db, actor.org_id, code, actor.id, {'id': str(row.id), 'name': row.name, 'number': None, **scope(row), **data})


def plan(db, org_id, site_name, building_name=None):
    site = db.scalar(select(Site).where(Site.org_id == org_id, Site.name == site_name))
    if site is None:
        raise Refused(f'현장 없음: {site_name}')
    where = [Building.org_id == org_id, Building.site_id == site.id]
    if building_name is not None:
        where.append(Building.name == building_name)
    buildings = list(db.scalars(select(Building).where(*where).order_by(Building.name)))
    if building_name is not None and len(buildings) != 1:
        raise Refused(f'{site_name}: 건물 「{building_name}」 을 하나로 정하지 못함 ({len(buildings)} 개)')
    floors = {b.id: list(db.scalars(select(Floor).where(Floor.org_id == org_id, Floor.building_id == b.id).order_by(Floor.level))) for b in buildings}
    ids = [f.id for fs in floors.values() for f in fs]
    # 현장 통째는 운행 기록이 있으면 건너뛴다. 건물 하나 (--building) 는 앱 「지우기」 와 같이 require_unused 만 본다
    # (끝난 운행 기록은 남고 휴지통에서 되돌릴 수 있음 · 쓰는 로봇 · 도는 임무가 있으면 거절).
    runs = db.scalar(select(func.count()).select_from(Run).where(Run.org_id == org_id, Run.floor_id.in_(ids))) if ids and building_name is None else 0
    if runs:
        raise Refused(f'{site_name}: 운행 기록 {runs} 건이 있어 건너뜀')
    return site, buildings, floors


def archive(db, actor, site, buildings, floors, *, keep_site=False):
    done = []
    for b in buildings:
        for f in floors[b.id]:
            if f.archived_at is None:
                require_unused(db, actor.org_id, refuse, floor=f)
                f.archived_at = now()
                if f.terrain_id:
                    t = db.get(Terrain, (f.terrain_id, actor.org_id), with_for_update=True)
                    if t is not None:
                        t.archived_at = f.archived_at
                        record(db, actor, 'TERRAIN_ARCHIVED', f, terrain_id=t.id)
                record(db, actor, 'FLOOR_DELETED', f)
                done.append(('floor', f.name))
        if b.archived_at is None:
            b.archived_at = now()
            record(db, actor, 'BUILDING_DELETED', b)
            done.append(('building', b.name))
    if site.archived_at is None and not keep_site:
        site.archived_at = now()
        record(db, actor, 'SITE_DELETED', site)
        done.append(('site', site.name))
    return done


def restore(db, actor, site, buildings, floors, *, keep_site=False):
    """trash.py restore 와 같은 사건 · 위에서 아래로 (현장 → 건물 → 층)."""
    done = []
    for row, kind in ([] if keep_site else [(site, 'site')]) + [(b, 'building') for b in buildings] + [(f, 'floor') for b in buildings for f in floors[b.id]]:
        if row.archived_at is None:
            continue
        if kind == 'floor' and row.terrain_id:
            t = db.get(Terrain, (row.terrain_id, actor.org_id), with_for_update=True)
            if t is not None:
                t.archived_at = None
                event(db, actor.org_id, 'TERRAIN_RESTORED', actor.id, {'terrain_id': t.id, 'name': t.spec['name']})
        row.archived_at = None
        event(db, actor.org_id, kind.upper() + '_RESTORED', actor.id, {'id': str(row.id), 'name': row.name})
        done.append((kind, row.name))
    return done


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument('--site', action='append', required=True, help='현장 이름 (여러 번)')
    p.add_argument('--building', help='이 건물만 (현장은 두고 · --site 하나와 함께)')
    p.add_argument('--actor', required=True, help='지운 사람 (총괄 계정 표시 이름)')
    g = p.add_mutually_exclusive_group()
    g.add_argument('--apply', action='store_true')
    g.add_argument('--restore', action='store_true')
    a = p.parse_args(argv)
    if a.building is not None and len(a.site) != 1:
        p.error('--building 은 --site 하나와 함께')
    keep = a.building is not None
    url = os.environ.get('FH_DATABASE_URL')
    if not url:
        sys.exit('FH_DATABASE_URL 이 없습니다')
    factory = sessionmaker(create_engine(url), expire_on_commit=False)
    with factory.begin() as db:
        actors = list(db.scalars(select(User).where(User.display_name == a.actor, User.role == 'ORG_ADMIN', User.archived_at.is_(None))))
        if len(actors) != 1:
            sys.exit(f'총괄 계정 「{a.actor}」 을 하나로 정하지 못했습니다 ({len(actors)} 개)')
        actor = actors[0]
        for name in a.site:
            try:
                site, buildings, floors = plan(db, actor.org_id, name, a.building)
                if a.restore:
                    done = restore(db, actor, site, buildings, floors, keep_site=keep)
                elif a.apply:
                    done = archive(db, actor, site, buildings, floors, keep_site=keep)
                else:
                    done = [('floor', f.name) for b in buildings for f in floors[b.id] if f.archived_at is None] + \
                           [('building', b.name) for b in buildings if b.archived_at is None] + \
                           ([('site', site.name)] if site.archived_at is None and not keep else [])
                    print('미리 보기 (쓰지 않음)')
                for kind, n in done:
                    print(f'  {name} · {kind} · {n}')
            except Refused as e:
                print(f'  건너뜀 · {e}')
        if not (a.apply or a.restore):
            db.rollback()


if __name__ == '__main__':
    main()
