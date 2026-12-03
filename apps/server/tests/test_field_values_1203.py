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
                                                 dict(id='other', type='NO_GO', name='그대로', polygon=square)]}
    try:
        assert V.clip_retention(factory, org, None) == 30
        assert V.clip_retention(factory, org, None) is None  # a stored value is never overwritten
        with factory() as db:
            assert db.get(Organization, org).settings['clip_retention_days'] == 30
        assert V.zone_names(factory, org, None, version_id=vid) == ['nogo-1']
        with factory() as db:
            zones = db.get(MapVersion, vid).features['zones']
        assert [(z['name'], z['polygon']) for z in zones] == [('탱크 마당 둘레', square), ('그대로', square)]
        assert V.zone_names(factory, org, None, version_id=vid) == []  # idempotent
        assert V.zone_names(factory, org, None, version_id=vid, back=True) == ['nogo-1']
        with factory.begin() as db:
            row = db.get(MapVersion, vid)
            row.features = {**row.features, 'zones': [dict(id='nogo-1', type='NO_GO', name='누가 바꾼 이름', polygon=square)]}
        with pytest.raises(SystemExit):
            V.zone_names(factory, org, None, version_id=vid)
    finally:
        engine.dispose()
