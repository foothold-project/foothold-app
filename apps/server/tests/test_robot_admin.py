"""로봇 설정 · 보관 되살리기 · 로봇별 오늘 일정 · 혼잡 시간 예상 (S2 · S3, REQ-lead-1129 D17 · D18 · D22 · D25)."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, Robot
from .test_maps import P, auth, maps  # noqa: F401  (maps 는 fixture)
from .test_schedule import scenario, slot, online

WAIT = ({'action': 'WAIT', 'params': {'seconds': 1}},)


def archive(http, headers, rid):
    response = http.delete(P + '/robots/' + str(rid), headers=headers)
    assert response.status_code == 204, response.text


def codes(seeded, rid):
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        result = list(db.scalars(select(Event.code).where(Event.robot_id == rid).order_by(Event.at, Event.id)))
    engine.dispose()
    return result


# ---- S2: 로봇 기본 걷기 모드 ----

def test_default_gait_patch_summary_and_validation(maps, seeded):
    http, admin, _ = maps
    mine = str(seeded['robots']['mine'])
    one, two = auth(http, 'one'), auth(http, 'two')
    assert http.get(P + '/robots/' + mine, headers=admin).json()['default_gait'] is None
    done = http.patch(P + '/robots/' + mine, headers=one, json={'default_gait': 'sport'})
    assert done.status_code == 200, done.text
    assert done.json()['default_gait'] == 'sport'
    listing = http.get(P + '/robots?scope=all', headers=admin).json()['items']
    assert next(r for r in listing if r['id'] == mine)['default_gait'] == 'sport'
    # 남의 로봇은 못 바꾸고, 모르는 걷기 이름은 400, null 은 기본값 지우기.
    assert http.patch(P + '/robots/' + mine, headers=two, json={'default_gait': 'classic'}).status_code == 403
    assert http.patch(P + '/robots/' + mine, headers=one, json={'default_gait': 'run'}).status_code == 400
    cleared = http.patch(P + '/robots/' + mine, headers=admin, json={'default_gait': None})
    assert cleared.status_code == 200 and cleared.json()['default_gait'] is None
    assert 'ROBOT_UPDATED' in codes(seeded, seeded['robots']['mine'])


def test_default_gait_fills_slot_and_estimate(maps, seeded):
    http, admin, _ = maps
    value = scenario(http, admin, points=((.1, .1), (1.3, 1.7)), steps=(WAIT, WAIT))
    mine = seeded['robots']['mine']
    assert http.patch(P + '/robots/' + str(mine), headers=admin, json={'default_gait': 'sport'}).status_code == 200
    made = slot(http, admin, mine, '2026-12-04T00:00:00Z', '2026-12-04T00:10:00Z', value)
    assert made.status_code == 201, made.text
    assert made.json()['gait'] == 'sport'
    # 보낸 걷기가 있으면 그것을 쓴다.
    given = slot(http, admin, mine, '2026-12-04T01:00:00Z', '2026-12-04T01:10:00Z', value, gait='classic')
    assert given.json()['gait'] == 'classic'
    body = {'scenario_id': value['id'], 'robot_id': str(mine), 'start': '2026-12-04T03:00:00Z'}
    sport = http.post(P + '/estimates', headers=admin, json=body)
    assert sport.status_code == 200, sport.text
    assert abs(sport.json()['walk_s'] - 2.5) < 1e-9  # sport 0.8 m/s · 2.0 m
    theirs = seeded['robots']['theirs']
    missing = http.post(P + '/estimates', headers=admin, json={**body, 'robot_id': str(theirs)})
    assert missing.status_code == 400 and missing.json()['error']['code'] == 'VALIDATION'


# ---- S2: 보관 로봇 목록 · 되살리기 ----

def test_archived_robot_list_and_restore(maps, seeded):
    http, admin, _ = maps
    one, two = auth(http, 'one'), auth(http, 'two')
    mine = seeded['robots']['mine']
    archive(http, one, mine)
    assert all(r['id'] != str(mine) for r in http.get(P + '/robots?scope=all', headers=admin).json()['items'])
    listed = http.get(P + '/robots/archived', headers=admin)
    assert listed.status_code == 200, listed.text
    item = next(r for r in listed.json()['items'] if r['id'] == str(mine))
    assert item['name'] == 'mine' and item['simulation'] is False and item['archived_at']
    assert item['owner']['id'] == str(seeded['users']['one'])
    # 운영자는 자기가 담당이던 것만 본다.
    assert [r['id'] for r in http.get(P + '/robots/archived', headers=one).json()['items']] == [str(mine)]
    assert http.get(P + '/robots/archived', headers=two).json()['items'] == []
    # 남은 되살리지 못하고, 담당이던 운영자 · 총괄은 된다.
    denied = http.post(P + '/robots/' + str(mine) + '/restore', headers=two)
    assert denied.status_code == 404
    restored = http.post(P + '/robots/' + str(mine) + '/restore', headers=one)
    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert body['id'] == str(mine) and body['owner']['id'] == str(seeded['users']['one'])
    assert body['connection'] == 'OFFLINE'
    assert any(r['id'] == str(mine) for r in http.get(P + '/robots?scope=all', headers=admin).json()['items'])
    assert http.get(P + '/robots/archived', headers=admin).json()['items'] == []
    # 이미 살아 있는 로봇은 404 (보관 목록에 없음). 다른 조직 로봇도 404.
    assert http.post(P + '/robots/' + str(mine) + '/restore', headers=admin).status_code == 404
    assert http.post(P + '/robots/' + str(seeded['robots']['foreign']) + '/restore', headers=admin).status_code == 404
    assert codes(seeded, mine)[-2:] == ['ROBOT_ARCHIVED', 'ROBOT_RESTORED']


def test_restore_name_conflict_and_gone_owner(maps, seeded):
    http, admin, _ = maps
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    archive(http, admin, mine)
    # 같은 이름의 살아 있는 로봇이 생기면 되살리기는 409, 데이터는 그대로.
    assert http.patch(P + '/robots/' + str(theirs), headers=admin, json={'name': 'mine'}).status_code == 200
    clash = http.post(P + '/robots/' + str(mine) + '/restore', headers=admin)
    assert clash.status_code == 409 and clash.json()['error']['code'] == 'ROBOT_NAME_TAKEN'
    assert http.patch(P + '/robots/' + str(theirs), headers=admin, json={'name': 'theirs'}).status_code == 200
    # 담당이던 운영자가 잠기면 되살린 로봇은 담당 없음 (총괄이 다시 정한다).
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        from apps.server.fh_server.models import User
        db.get(User, seeded['users']['one']).locked = True
        db.commit()
    engine.dispose()
    restored = http.post(P + '/robots/' + str(mine) + '/restore', headers=admin)
    assert restored.status_code == 200, restored.text
    assert restored.json()['owner'] is None


# ---- S3: 로봇별 오늘 일정 ----

def test_schedule_day_defaults_to_today_and_filters_robot(maps, seeded):
    http, admin, _ = maps
    value = scenario(http, admin)
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    today = datetime.now(ZoneInfo('Asia/Seoul')).date()
    noon = datetime(today.year, today.month, today.day, 12, tzinfo=ZoneInfo('Asia/Seoul')).astimezone(timezone.utc)
    iso = lambda d: d.strftime('%Y-%m-%dT%H:%M:%SZ')
    from datetime import timedelta
    a = slot(http, admin, mine, iso(noon), iso(noon + timedelta(minutes=30)), value)
    b = slot(http, admin, theirs, iso(noon), iso(noon + timedelta(minutes=30)), value)
    assert a.status_code == 201 and b.status_code == 201
    whole = http.get(P + '/schedule', headers=admin)
    assert whole.status_code == 200, whole.text
    assert whole.json()['day'] == today.isoformat()
    assert {s['id'] for s in whole.json()['slots']} >= {a.json()['id'], b.json()['id']}
    only = http.get(P + '/schedule', headers=admin, params={'robot_id': str(mine)}).json()
    assert [s['id'] for s in only['slots']] == [a.json()['id']]


# ---- S3: 혼잡 시간을 임무 예상이 읽음 ----

def test_estimate_reports_busy_hour_overlap(maps, seeded):
    http, admin, _ = maps
    value = scenario(http, admin, points=((.1, .1), (1.3, 1.7)), steps=(WAIT, WAIT))
    mine = seeded['robots']['mine']
    online(http, mine, 80)
    # 2026-12-07 은 월요일. 서울 09:00 = UTC 00:00.
    busy = [{'day': 'mon', 'start': '09:00', 'end': '09:30', 'label': '출근'},
            {'day': 'tue', 'start': '09:00', 'end': '09:30', 'label': '화요일'}]
    assert http.patch(P + '/org/settings', headers=admin, json={'busy_hours': busy}).status_code == 200
    body = {'scenario_id': value['id'], 'robot_id': str(mine), 'gait': 'classic'}
    inside = http.post(P + '/estimates', headers=admin, json={**body, 'start': '2026-12-07T00:10:00Z'}).json()
    assert inside['busy_overlaps'] == [{'label': '출근', 'start': '2026-12-07T00:00:00Z', 'end': '2026-12-07T00:30:00Z'}]
    outside = http.post(P + '/estimates', headers=admin, json={**body, 'start': '2026-12-07T01:00:00Z'}).json()
    assert outside['busy_overlaps'] == []
    # 다른 시간대를 주면 그 시간대의 벽시계로 읽는다 (UTC 09:00 월요일).
    utc = http.post(P + '/estimates', headers=admin, json={**body, 'start': '2026-12-07T09:05:00Z', 'tz': 'UTC'}).json()
    assert [o['label'] for o in utc['busy_overlaps']] == ['출근']
    assert http.post(P + '/estimates', headers=admin, json={**body, 'tz': 'Mars/Base'}).status_code == 400
