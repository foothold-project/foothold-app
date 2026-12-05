"""seed_trash --building: 현장은 두고 그 건물 (층) 만 휴지통으로 · 되돌리기 (12/06 옛 「지형 코스」 빼기)."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Building, Floor, Site, User
from apps.server.tools import seed_trash as T
from .test_maps import P, maps, tree  # noqa: F401


def test_building_only_archives_that_building_and_keeps_the_site(maps):
    http, headers, _ = maps
    site, building, floor = tree(http, headers)
    other = http.post(P + f'/sites/{site}/buildings', headers=headers, json={'name': '남는 건물'})
    assert other.status_code == 201, other.text
    with Session(http.app.state.engine, expire_on_commit=False) as db:
        actor = db.scalar(select(User).where(User.role == 'ORG_ADMIN', User.archived_at.is_(None)).limit(1))
        name = db.get(Site, __import__('uuid').UUID(site)).name
        s, bs, fs = T.plan(db, actor.org_id, name, '시험 건물')
        assert [b.name for b in bs] == ['시험 건물']
        done = T.archive(db, actor, s, bs, fs, keep_site=True)
        assert ('building', '시험 건물') in done and ('site', name) not in done
        db.commit()
    names = {b['name'] for s_ in http.get(P + '/sites', headers=headers).json()['items'] for b in s_['buildings']}
    assert '시험 건물' not in names and '남는 건물' in names
    items = http.get(P + '/trash', headers=headers).json()['items']
    assert {i['kind'] for i in items} == {'building', 'floor'}
    with Session(http.app.state.engine) as db:
        actor = db.merge(actor)
        s, bs, fs = T.plan(db, actor.org_id, name, '시험 건물')
        T.restore(db, actor, s, bs, fs, keep_site=True)
        db.commit()
        assert db.get(Building, bs[0].id).archived_at is None and db.get(Floor, fs[bs[0].id][0].id).archived_at is None
        assert db.get(Site, s.id).archived_at is None
