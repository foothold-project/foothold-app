"""운영 값 두 가지 (mai 12/03 04:22: 지어낸 자료는 빼고 운영 값만 남김).

- 조직 설정 clip_retention_days = 30: 아직 저장된 값이 없을 때만 (save_settings 와 같은 검증 · ORG_SETTINGS_UPDATED 사건).
  back 은 저장된 값이 30 일 때만 그 키를 지운다 (기본값으로 돌아감). 한계: 그사이 만료 정리 (10 분 주기) 가 이미
  CLIP_EXPIRED 로 표시한 영상은 되살아나지 않는다 (clip_retention 은 표식만 더하고 되돌리지 않음).
- 큰 공장 1층 판 d0ec24f0 의 금지 구역 이름 셋: 같은 판 features.zones 의 name 칸만 바꾼다 (새 판 승인 없음, mai 04:04).
  map proof 는 이름을 쓰지 않는다 (runs.map_proof: 그림 sha · 원점 · 해상도 · 크기 · 세계 · 층). features 는 fh_app 이
  못 고치는 열이라 소유자 DB URL 로, 덤프 백업 뒤 한 번. back 으로 되돌린다.

  FH_DATABASE_URL=<소유자> python -m apps.server.tools.field_values_1203 --org <id> retention [back]
  FH_DATABASE_URL=<소유자> python -m apps.server.tools.field_values_1203 --org <id> zones apply|back
"""
import argparse
import json
import os
from uuid import UUID

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server.event_messages import render
from apps.server.fh_server.models import Event, Floor, MapVersion, Organization, User

ZONE_VERSION = UUID('d0ec24f0-a2b9-4ba5-80e2-ce557196e03a')
ZONE_NAMES = {'nogo-1': ('금지 구역 1', '탱크 마당 둘레'), 'nogo-2': ('금지 구역 2', '고압 변전 설비'),
              'nogo-3': ('금지 구역 3', '하역 중 구역')}


def clip_retention(factory, org_id, admin_id, days=30, *, back=False):
    with factory.begin() as db:
        org = db.get(Organization, org_id, with_for_update=True)
        stored = dict(org.settings or {})
        if back:
            if stored.get('clip_retention_days') != days:
                return None  # not ours to remove (unset, or someone chose another value)
            stored.pop('clip_retention_days')
            org.settings = stored
            db.add(render(db, Event(org_id=org_id, category='ACCOUNT', code='ORG_SETTINGS_UPDATED', user_id=admin_id,
                                    data=dict(clip_retention_days=None))))
            return 'removed'
        if 'clip_retention_days' in stored:
            return None
        values = dict(clip_retention_days=days)
        C.OrgSettingsPatch.model_validate(values)
        C.OrgSettings.model_validate({**C.OrgSettings.from_stored(stored).model_dump(), **values})
        org.settings = {**stored, **values}
        db.add(render(db, Event(org_id=org_id, category='ACCOUNT', code='ORG_SETTINGS_UPDATED', user_id=admin_id,
                                data=values)))
        return days


def zone_names(factory, org_id, admin_id, *, version_id=ZONE_VERSION, back=False):
    """이름만 바꾼다 (id · 꼴 · 좌표 · 판 id 그대로). 이름이 예상 밖이면 아무것도 바꾸지 않고 멈춘다."""
    with factory.begin() as db:
        row = db.get(MapVersion, version_id, with_for_update=True)
        if row is None or row.org_id != org_id:
            raise SystemExit('판이 없습니다')
        floor = db.get(Floor, row.floor_id)
        if floor is None or floor.approved_version_id != row.id or row.status != 'APPROVED':
            raise SystemExit('지금 승인된 판이 아닙니다; 멈춤')  # a newer approved version would keep the old names
        zones, changed = [dict(z) for z in row.features['zones']], []
        ids = [z.get('id') for z in zones]
        if any(ids.count(k) != 1 for k in ZONE_NAMES) or any(
                z.get('type') != 'NO_GO' or not isinstance(z.get('name'), str) for z in zones if z.get('id') in ZONE_NAMES):
            raise SystemExit('금지 구역 셋 (nogo-1 · 2 · 3, NO_GO) 이 그대로가 아닙니다; 멈춤')
        for z in zones:
            if z['id'] in ZONE_NAMES:
                old, new = ZONE_NAMES[z['id']][::-1] if back else ZONE_NAMES[z['id']]
                if z['name'] == old:
                    z['name'] = new
                    changed.append(z['id'])
                elif z['name'] != new:
                    raise SystemExit(f'{z["id"]} 이름이 예상과 다릅니다; 멈춤')
        if changed:
            if [z.get('polygon') for z in zones] != [z.get('polygon') for z in row.features['zones']]:
                raise SystemExit('구역 꼴이 바뀌었습니다; 멈춤')
            row.features = {**row.features, 'zones': zones}
            db.add(render(db, Event(org_id=org_id, category='ACCOUNT', code='MAP_VERSION_UPDATED', user_id=admin_id,
                                    data=dict(map_version_id=str(row.id), fields=['features.zones.name'], zones=changed))))
        return changed


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--org', type=UUID, required=True)
    p.add_argument('what', choices=('retention', 'zones'))
    p.add_argument('mode', nargs='?', choices=('apply', 'back'), default='apply')
    a = p.parse_args(argv)
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine, expire_on_commit=False)
    try:
        with factory() as db:
            admin_id = db.scalar(select(User.id).where(User.org_id == a.org, User.role == 'ORG_ADMIN',
                User.username == 'admin', User.archived_at.is_(None)))
        result = (clip_retention(factory, a.org, admin_id, back=a.mode == 'back') if a.what == 'retention'
                  else zone_names(factory, a.org, admin_id, back=a.mode == 'back'))
        print(json.dumps({a.what: result}, ensure_ascii=False))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
