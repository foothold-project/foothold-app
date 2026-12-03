"""운영 값 두 가지: 클립 보관 30 일 (빈 때만) · 같은 판 금지 구역 이름만 (꼴 그대로, 되돌림)."""
from uuid import UUID

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from apps.server.fh_server.models import MapVersion, Organization
from apps.server.tools import field_values_1203 as V
from .test_runs import scenario  # noqa: F401 (fixture)
from .test_maps import P, auth, maps  # noqa: F401 (fixture)
from .test_realtime import rt  # noqa: F401 (fixture)


def test_retention_only_when_unset_and_zone_names_only(scenario):
    s = scenario
    org = s['seeded']['org']
    engine = create_engine(s['seeded']['urls']['migrate'])  # features: owner-only column
    factory = sessionmaker(engine, expire_on_commit=False)
    vid = UUID(s['started']['map_version_id'])
    square = [[0, 0], [1, 0], [1, 1]]
    with factory.begin() as db:
        row = db.get(MapVersion, vid)
        row.features = {**row.features, 'zones': [dict(id='nogo-1', type='NO_GO', name='금지 구역 1', polygon=square),
                                                 dict(id='nogo-2', type='NO_GO', name='고압 변전 설비', polygon=square),
                                                 dict(id='nogo-3', type='NO_GO', name='하역 중 구역', polygon=square),
                                                 dict(id='other', type='NO_GO', name='그대로', polygon=square)]}
    try:
        assert V.clip_retention(factory, org, None) == 30
        assert V.clip_retention(factory, org, None) is None  # a stored value is never overwritten
        with factory() as db:
            assert db.get(Organization, org).settings['clip_retention_days'] == 30
        assert V.zone_names(factory, org, None, version_id=vid) == ['nogo-1']
        with factory() as db:
            zones = db.get(MapVersion, vid).features['zones']
        assert [(z['name'], z['polygon']) for z in zones] == [('탱크 마당 둘레', square), ('고압 변전 설비', square),
                                                              ('하역 중 구역', square), ('그대로', square)]
        assert V.zone_names(factory, org, None, version_id=vid) == []  # idempotent
        assert V.zone_names(factory, org, None, version_id=vid, back=True) == ['nogo-1', 'nogo-2', 'nogo-3']
        with factory.begin() as db:
            row = db.get(MapVersion, vid)
            row.features = {**row.features, 'zones': [dict(id='nogo-1', type='NO_GO', name='누가 바꾼 이름', polygon=square)]}
        with pytest.raises(SystemExit):
            V.zone_names(factory, org, None, version_id=vid)
    finally:
        engine.dispose()


def test_retention_back_and_zone_guards(scenario):
    """12/03 반려: retention back removes only our 30; zones stop on a version that is not the approved one
    or when the three NO_GO ids are not all there."""
    s = scenario
    org = s['seeded']['org']
    engine = create_engine(s['seeded']['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)
    vid = UUID(s['started']['map_version_id'])
    square = [[0, 0], [1, 0], [1, 1]]
    try:
        assert V.clip_retention(factory, org, None, back=True) is None  # unset: nothing to remove
        assert V.clip_retention(factory, org, None) == 30
        assert V.clip_retention(factory, org, None, back=True) == 'removed'
        with factory() as db:
            assert 'clip_retention_days' not in db.get(Organization, org).settings
        with factory.begin() as db:
            row = db.get(MapVersion, vid)
            row.features = {**row.features, 'zones': [dict(id='nogo-1', type='NO_GO', name='금지 구역 1', polygon=square)]}
        with pytest.raises(SystemExit):
            V.zone_names(factory, org, None, version_id=vid)  # nogo-2 · 3 missing
        from apps.server.fh_server.models import Floor
        with factory.begin() as db:
            row = db.get(MapVersion, vid)
            row.features = {**row.features, 'zones': [dict(id=f'nogo-{i}', type='NO_GO', name=f'금지 구역 {i}',
                                                           polygon=square) for i in (1, 2, 3)]}
            db.get(Floor, row.floor_id).approved_version_id = None
        with pytest.raises(SystemExit):
            V.zone_names(factory, org, None, version_id=vid)  # not the current approved version
    finally:
        engine.dispose()
