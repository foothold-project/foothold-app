"""로봇 설정 · 보관 되살리기 · 로봇별 오늘 일정 · 혼잡 시간 예상 (S2 · S3, REQ-lead-1129 D17 · D18 · D22 · D25)."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, Robot
from apps.server.fh_server.schedule import GAIT_TABLE_UNMEASURED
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
    # 생략한 칸은 비워 두고 시작 때 로봇 기본을 쓴다 (팀장 12/04 04:23 · 칸을 깐 뒤 로봇 설정을 바꿔도 먹게, test_run_scheduler).
    # 응답 gait 는 지금 걸을 값 (로봇 기본), gait_chosen 거짓 = 칸에 고르지 않음.
    assert (made.json()['gait'], made.json()['gait_chosen']) == ('sport', False)
    # 보낸 걷기가 있으면 그것을 쓴다.
    given = slot(http, admin, mine, '2026-12-04T01:00:00Z', '2026-12-04T01:10:00Z', value, gait='classic')
    assert (given.json()['gait'], given.json()['gait_chosen']) == ('classic', True)
    # 로봇 설정을 바꾸면 고르지 않은 칸의 gait 가 따라 바뀌고, 고른 칸은 그대로 (하루 보기 칩)
    assert http.patch(P + '/robots/' + str(mine), headers=admin, json={'default_gait': 'ame2'}).status_code == 200
    seen = {s['id']: (s['gait'], s['gait_chosen']) for s in http.get(P + '/schedule', headers=admin,
            params={'day': '2026-12-04', 'tz': 'UTC'}).json()['slots']}
    assert seen[made.json()['id']] == ('ame2', False) and seen[given.json()['id']] == ('classic', True)
    assert http.patch(P + '/robots/' + str(mine), headers=admin, json={'default_gait': 'sport'}).status_code == 200
    body = {'scenario_id': value['id'], 'robot_id': str(mine), 'start': '2026-12-04T03:00:00Z'}
    sport = http.post(P + '/estimates', headers=admin, json=body)
    assert sport.status_code == 200, sport.text
    assert abs(sport.json()['walk_s'] - 2.5) < 1e-9  # sport 0.8 m/s · 2.0 m
    # 기본 걷기가 비었으면 START (팀장 12/02 14:52 「기본 운행 모드는 START」): 칸에도 예상에도 start.
    theirs = seeded['robots']['theirs']
    unset = http.post(P + '/estimates', headers=admin, json={**body, 'robot_id': str(theirs)})
    assert unset.status_code == 200, unset.text
    assert abs(unset.json()['walk_s'] - 2.0 / GAIT_TABLE_UNMEASURED['start']['speed_mps']) < 1e-9
    assert http.patch(P + '/robots/' + str(mine), headers=admin, json={'default_gait': None}).status_code == 200
    started = slot(http, admin, mine, '2026-12-04T02:00:00Z', '2026-12-04T02:10:00Z', value)
    assert started.status_code == 201, started.text
    assert (started.json()['gait'], started.json()['gait_chosen']) == ('start', False)


# ---- S2: 보관 로봇 목록 · 되살리기 ----

def test_archived_robot_list_and_restore(maps, seeded):
    http, admin, _ = maps
    one, two = auth(http, 'one'), auth(http, 'two')
    mine = seeded['robots']['mine']
    archive(http, one, mine)
    archive(http, two, seeded['robots']['theirs'])  # 운영자 거름: one 은 two 의 보관 로봇을 보지 않는다
    assert all(r['id'] != str(mine) for r in http.get(P + '/robots?scope=all', headers=admin).json()['items'])
    listed = http.get(P + '/robots/archived', headers=admin)
    assert listed.status_code == 200, listed.text
    item = next(r for r in listed.json()['items'] if r['id'] == str(mine))
    assert item['name'] == 'mine' and item['simulation'] is False and item['archived_at']
    assert item['owner']['id'] == str(seeded['users']['one'])
    # 운영자는 자기가 담당이던 것만 본다.
    assert [r['id'] for r in http.get(P + '/robots/archived', headers=one).json()['items']] == [str(mine)]
    assert [r['id'] for r in http.get(P + '/robots/archived', headers=two).json()['items']] == [str(seeded['robots']['theirs'])]
    assert len(http.get(P + '/robots/archived', headers=admin).json()['items']) == 2
    # 남은 되살리지 못하고, 담당이던 운영자 · 총괄은 된다.
    denied = http.post(P + '/robots/' + str(mine) + '/restore', headers=two)
    assert denied.status_code == 404
    restored = http.post(P + '/robots/' + str(mine) + '/restore', headers=one)
    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert body['id'] == str(mine) and body['owner']['id'] == str(seeded['users']['one'])
    assert body['connection'] == 'OFFLINE'
    assert any(r['id'] == str(mine) for r in http.get(P + '/robots?scope=all', headers=admin).json()['items'])
    assert [r['id'] for r in http.get(P + '/robots/archived', headers=admin).json()['items']] == [str(seeded['robots']['theirs'])]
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


# ---- 2 단계: 현장 네트워크 (설정 탭 「네트워크 추가」) ----

NETWORKS = [{'kind': 'WIFI', 'ssid': '현장-5G', 'apn': None, 'priority': 1, 'note': '1 층'},
            {'kind': 'LTE', 'ssid': None, 'apn': 'internet.example', 'priority': 2, 'note': ''}]


def test_site_networks_saved_whole_and_never_carry_secrets(maps, seeded):
    http, admin, _ = maps
    assert http.get(P + '/org/settings', headers=admin).json()['networks'] == []
    saved = http.patch(P + '/org/settings', headers=admin, json={'networks': NETWORKS})
    assert saved.status_code == 200, saved.text
    got = http.get(P + '/org/settings', headers=auth(http, 'one')).json()['networks']
    assert [(n['kind'], n['ssid'], n['apn'], n['priority']) for n in got] == [
        ('WIFI', '현장-5G', None, 1), ('LTE', None, 'internet.example', 2)]
    # 비밀번호 칸은 받지 않는다 (저장 · 응답 모두 없음).
    for bad in ([{**NETWORKS[0], 'password': 'x' * 12}],
                [{'kind': 'WIFI', 'ssid': None, 'apn': None, 'priority': 1, 'note': ''}],  # ssid 없음
                [{'kind': 'WIFI', 'ssid': 'a', 'priority': 1, 'note': ''}],  # apn 칸 빠짐
                [{'kind': 'LTE', 'ssid': 'a', 'apn': 'b', 'priority': 1, 'note': ''}],  # LTE 에 ssid
                [NETWORKS[0], {**NETWORKS[0], 'note': '겹침'}],           # 같은 망 두 번
                [{**NETWORKS[0], 'priority': 0}]):
        response = http.patch(P + '/org/settings', headers=admin, json={'networks': bad})
        assert response.status_code in (400, 422), (bad, response.text)
    assert 'password' not in http.get(P + '/org/settings', headers=admin).text
    # 운영자는 조직 설정을 못 바꾼다.
    assert http.patch(P + '/org/settings', headers=auth(http, 'one'), json={'networks': []}).status_code == 403
    assert http.patch(P + '/org/settings', headers=admin, json={'networks': []}).json()['networks'] == []


# ---- 2 단계: 로봇별 최근 사건 5 건 ----

def test_robot_recent_five_events(maps, seeded):
    http, admin, _ = maps
    mine = str(seeded['robots']['mine'])
    for n in range(7):
        assert http.patch(P + '/robots/' + mine, headers=admin, json={'name': f'mine-{n}'}).status_code == 200
    response = http.get(P + '/events', headers=admin, params={'robot_id': mine, 'limit': 5})
    assert response.status_code == 200, response.text
    items = response.json()['items']
    assert len(items) == 5 and all(i['robot_id'] == mine for i in items)
    assert all({'code', 'at', 'message', 'severity'} <= i.keys() for i in items)
    assert [i['at'] for i in items] == sorted((i['at'] for i in items), reverse=True)
    assert response.json()['next_cursor'] is not None


def set_serial(seeded, rid, serial):
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        db.get(Robot, rid).serial = serial
        db.commit()
    engine.dispose()


def test_restore_serial_conflict(maps, seeded):
    # 검토 R6: 기체번호 검사를 빼면 이 시험이 실패한다 (DB 부분 유일 색인만 남으면 409 VERSION_CONFLICT).
    http, admin, _ = maps
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    set_serial(seeded, mine, 'B42D-TEST-0001')
    archive(http, admin, mine)
    set_serial(seeded, theirs, 'B42D-TEST-0001')
    clash = http.post(P + '/robots/' + str(mine) + '/restore', headers=admin)
    assert clash.status_code == 409 and clash.json()['error']['code'] == 'ROBOT_SERIAL_TAKEN'
    set_serial(seeded, theirs, None)
    assert http.post(P + '/robots/' + str(mine) + '/restore', headers=admin).status_code == 200


def test_active_name_and_serial_are_unique_in_db(seeded):
    # 동시 생성 · 되살리기가 앞 검사를 둘 다 지나도 DB 의 활성 행 부분 유일 색인 (0007 · 0031) 이 하나만 남긴다.
    import pytest
    from sqlalchemy.exc import IntegrityError
    from apps.server.fh_server.security import digest
    engine = create_engine(seeded['urls']['migrate'])
    try:
        for extra in ({'name': 'mine'}, {'name': 'other', 'serial': 'B42D-TEST-0002'}):
            with Session(engine) as db:
                if 'serial' in extra:
                    db.get(Robot, seeded['robots']['mine']).serial = extra['serial']
                    db.commit()
                db.add(Robot(org_id=seeded['org'], model='unitree_go2', agent_token_hash=digest('x'),
                             owner_user_id=seeded['users']['one'], **extra))
                with pytest.raises(IntegrityError):
                    db.commit()
    finally:
        engine.dispose()


# ---- Codex 3447b19b P2: 서머타임 (없는 시각 · 겹치는 시각) ----

def test_busy_overlaps_dst_rule():
    from datetime import datetime as dt, timezone as tz
    from apps.contracts import models as C
    from apps.server.fh_server.schedule import busy_overlaps
    ny = ZoneInfo('America/New_York')
    utc = lambda *a: dt(*a, tzinfo=tz.utc)
    win = lambda s, e, label: C.BusyHour(day='sun', start=s, end=e, label=label)
    whole = lambda day: (utc(2026, day[0], day[1], 0), utc(2026, day[0], day[1] + 1, 12))
    # 봄 (2026-03-08 일, 02:00 → 03:00): 없는 시작은 전환 순간으로, 구간 전체가 없는 시각이면 그날은 없다.
    spring = busy_overlaps([win('01:30', '02:30', '걸침'), win('02:10', '02:40', '없음')], *whole((3, 8)), ny)
    assert [(o.label, o.start, o.end) for o in spring] == [('걸침', utc(2026, 3, 8, 6, 30), utc(2026, 3, 8, 7, 0))]
    # 가을 (2026-11-01 일, 02:00 → 01:00): 겹치는 시작은 먼저 오는 쪽, 겹치는 끝은 나중 쪽 (두 번 다 덮음).
    fall = busy_overlaps([win('01:00', '01:30', '두번'), win('00:30', '01:10', '앞')], *whole((11, 1)), ny)
    got = {o.label: (o.start, o.end) for o in fall}
    assert got['두번'] == (utc(2026, 11, 1, 5, 0), utc(2026, 11, 1, 6, 30))
    assert got['앞'] == (utc(2026, 11, 1, 4, 30), utc(2026, 11, 1, 6, 10))
    assert all(o.start < o.end for o in fall + spring)
    # 서울 (서머타임 없음) 은 그대로.
    seoul = busy_overlaps([C.BusyHour(day='mon', start='09:00', end='09:30', label='x')],
                          utc(2026, 12, 7, 0), utc(2026, 12, 7, 1), ZoneInfo('Asia/Seoul'))
    assert [(o.start, o.end) for o in seoul] == [(utc(2026, 12, 7, 0), utc(2026, 12, 7, 0, 30))]


# ---- Codex 3447b19b P2: MAC 으로 만든 임시 기체번호는 겹쳐도 되살린다 ----

def test_restore_ignores_mac_placeholder_serial(maps, seeded):
    http, admin, _ = maps
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    placeholder = '4294967000-00:11:22:33:44:55'  # 0xFFFF0000..0xFFFFFFFF 범위 (0031 색인 예외와 같음)
    set_serial(seeded, mine, placeholder)
    archive(http, admin, mine)
    set_serial(seeded, theirs, placeholder)
    restored = http.post(P + '/robots/' + str(mine) + '/restore', headers=admin)
    assert restored.status_code == 200, restored.text


# ---- Codex 3447b19b P1: 보관 직후 되살리면 실시간 삭제 상태도 지운다 ----

def test_restore_right_after_archive_clears_realtime_deleted_state(maps, seeded):
    http, admin, _ = maps
    mine = str(seeded['robots']['mine'])
    rt = http.app.state.realtime
    archive(http, admin, mine)
    assert mine in rt.deleted_robots
    from types import SimpleNamespace
    rt.screens['fake-screen'] = SimpleNamespace(delivery_epochs={mine: 3}, revoked_robots={mine})
    epochs_before = {k: dict(p.delivery_epochs) for k, p in rt.screens.items()}
    restored = http.post(P + '/robots/' + mine + '/restore', headers=admin)
    assert restored.status_code == 200, restored.text
    assert mine not in rt.deleted_robots and mine not in rt.deleted_at
    assert mine not in rt.arbiter.robots or rt.arbiter.robots[mine].holder is None
    # 옛 화면 프레임은 새 세대로 막힌다 (전달 세대가 올라감, 0 으로 되돌리지 않음).
    for key, peer in rt.screens.items():
        assert peer.delivery_epochs.get(mine, 0) > epochs_before[key].get(mine, -1)
    # 옛 화면의 거둔 표시는 남는다: 다시 보려면 구독을 DB 로 새로 확인한다 (옛 권한 되살리지 않음).
    assert mine in rt.screens['fake-screen'].revoked_robots
    rt.screens.pop('fake-screen')
    # 다시 짝지은 연결 키는 받는다 (보관 때 폐기된 옛 키는 계속 거절).
    from apps.server.fh_server.security import digest
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        db.get(Robot, seeded['robots']['mine']).agent_token_hash = digest('fake-new-agent-token')
        db.commit()
    engine.dispose()
    assert rt.agent_auth({'authorization': 'Bearer fake-new-agent-token'}) == (mine, False)
    # 옛 키 (시드의 같은 키를 다른 로봇들도 씀) 는 더 이상 이 로봇으로 붙지 않는다.
    try:
        assert rt.agent_auth({'authorization': 'Bearer fake-agent-token'})[0] != mine
    except rt.api_error as error:
        assert error.status == 403
