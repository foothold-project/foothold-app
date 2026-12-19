from collections import Counter
from datetime import date, datetime, time, timedelta
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
from uuid import UUID, uuid4, uuid5
from zoneinfo import ZoneInfo
from zipfile import ZipFile

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, Floor, Robot, Run
from .test_maps import P, maps, save, tree, upload

SEOUL = ZoneInfo('Asia/Seoul')
DEVICE = uuid5(UUID('5d1b5c2e-4f0a-4b8e-9a61-3c7f0e2b9d41'), 'device')


def read_ledger():
    path = os.environ.get('FH_TEST_RECORDS_LEDGER')
    if path:
        ledger = {file.stem: json.loads(file.read_text()) for file in sorted(Path(path).glob('s30_*-f1.json'))}
        assert ledger, 'expected at least one map ledger'
        return ledger
    first = date(2026, 10, 30)
    return {
        name: [{'day': day.isoformat(), 'start': datetime.combine(day, time(hour), SEOUL).isoformat()}
               for offset in range(30) for day in [first + timedelta(days=offset)] for hour in hours]
        for name, hours in [('산업동', [0, 8, 23]), ('실내 시험장', [8])]
    }


def test_approved_map_event_pages_match_30_day_ledger(maps, seeded):
    http, headers, _ = maps
    ledger = read_ledger()
    approved = {}
    for name in ledger:
        _, _, floor = tree_for_map(http, headers, name)
        saved = save(http, headers, floor, upload(http, headers))
        assert saved.status_code == 201 and saved.json()['status'] == 'APPROVED'
        approved[name] = (UUID(floor), UUID(saved.json()['id']))
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        robot = db.get(Robot, seeded['robots']['mine'])
        robot.simulation = True
        for name, rows in ledger.items():
            floor, version = approved[name]
            assert db.get(Floor, floor).approved_version_id == version
            def add(when, device=DEVICE):
                run = Run(id=uuid4(), org_id=robot.org_id, robot_id=robot.id, simulation=True, floor_id=floor,
                          map_version_id=version, started_by=robot.owner_user_id, device_id=device, surface='pc',
                          screen_id=uuid4(), agent_instance_id=uuid4(), status='COMPLETED',
                          plan={}, started_at=when, ended_at=when)
                db.add(run)
                db.flush()
                db.add(Event(org_id=robot.org_id, robot_id=robot.id, run_id=run.id, at=when,
                             category='RUN', code='RUN_DONE', severity='INFO', message='원장 대조'))
            for row in rows:
                add(datetime.fromisoformat(row['start']))
            start, end = bounds(rows)
            add(start - timedelta(microseconds=1))
            add(end + timedelta(microseconds=1))
            add(start, device=uuid4())   # 일반 시뮬은 저장된 이력의 원장에 합치지 않는다.
        db.commit()
    engine.dispose()

    for name, rows in ledger.items():
        start, end = bounds(rows)
        _, version = approved[name]
        query = {'source': 'sim_history', 'map_version_id': str(version), 'from': start.isoformat(), 'to': end.isoformat()}
        items = pages(http, headers, query)
        expected = Counter(row['day'] for row in rows)
        actual = Counter(datetime.fromisoformat(item['at']).astimezone(SEOUL).date().isoformat() for item in items)
        assert len(expected) == 30 and actual == expected, name
        assert len({item['id'] for item in items}) == len(rows), name
        export = http.get(f'{P}/events/export.json', headers=headers, params=query)
        assert export.status_code == 200 and export.json() == items, name
    print(f'{len(ledger)} approved maps, {sum(map(len, ledger.values()))} entries, 30 Seoul dates per map')


def bounds(rows):
    days = [date.fromisoformat(row['day']) for row in rows]
    return datetime.combine(min(days), time.min, SEOUL), datetime.combine(max(days), time.max, SEOUL)


def tree_for_map(http, headers, name):
    site, building, floor = tree(http, headers)
    response = http.patch(f'{P}/sites/{site}', headers=headers, json={'name': name})
    assert response.status_code == 200
    return site, building, floor


def pages(http, headers, query):
    params = {**query, 'limit': 13}
    items, seen = [], set()
    while True:
        response = http.get(f'{P}/events', headers=headers, params=params)
        assert response.status_code == 200
        page = response.json()
        items.extend(page['items'])
        cursor = page['next_cursor']
        if cursor is None:
            return items
        assert cursor not in seen
        seen.add(cursor)
        params['cursor'] = cursor


def test_search_joins_filters_and_treats_percent_literally(maps, seeded):
    http, headers, _ = maps
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        for key, code, message, note in [('mine', 'RUN_DONE', '펌프 100%', '온도'),
                                          ('mine', 'STOP', '펌프 100%', '온도'),
                                          ('mine', 'RUN_DONE', '펌프 100A', '다른 메모'),
                                          ('theirs', 'RUN_DONE', '펌프 100%', '온도')]:
            db.add(Event(org_id=seeded['org'], robot_id=seeded['robots'][key], category='RUN',
                         code=code, severity='INFO', message=message, data={'note': note}))
        db.commit()
    engine.dispose()
    params = {'q': ' 펌프 100% ', 'code': 'RUN_DONE', 'severity': 'INFO', 'robot_id': str(seeded['robots']['mine'])}
    results = pages(http, headers, params)
    assert [row['message'] for row in results] == ['펌프 100%']
    assert len(pages(http, headers, {**params, 'q': '온도'})) == 1
    assert len(pages(http, headers, {**params, 'q': 'mine'})) == 2
    assert pages(http, headers, {**params, 'q': '찾을 수 없는 말'}) == []


def test_archived_simulation_assets_are_exported_only_for_history_runs(maps, seeded):
    http, headers, root = maps
    rid = seeded['robots']['mine']
    directory = root / 'sim-history' / str(rid)
    directory.mkdir(parents=True)
    video = b'\x00\x00\x00\x18ftypisom' + bytes(range(32))
    (directory / 'capture.mp4').write_bytes(video)
    (directory / 'capture.json').write_bytes(b'{}')
    at = datetime(2026, 11, 28, 12, tzinfo=SEOUL)
    identifier = uuid4()
    log = {'path': f'sim-history/{rid}/capture.json', 'sha256': sha256(b'{}').hexdigest(),
           'video': {'id': str(identifier), 'sha256': sha256(video).hexdigest(),
                      'start_at': (at - timedelta(seconds=10)).isoformat(), 'end_at': at.isoformat()}}
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        robot = db.get(Robot, rid)
        robot.simulation = True
        trusted_event = None
        for device in (DEVICE, uuid4()):
            run = Run(id=uuid4(), org_id=robot.org_id, robot_id=rid, simulation=True, started_by=robot.owner_user_id,
                      device_id=device, surface='pc', screen_id=uuid4(), agent_instance_id=uuid4(),
                      status='COMPLETED', plan={}, started_at=at, ended_at=at)
            db.add(run)
            db.flush()
            event = Event(org_id=robot.org_id, robot_id=rid, run_id=run.id, at=at, category='RUN',
                          code='RUN_DONE', severity='INFO', message='이력-시험', data={'joint_log': log})
            db.add(event)
            db.flush()
            if device == DEVICE:
                trusted_event = str(event.id)
        db.commit()
    engine.dispose()
    assert trusted_event is not None
    assert [row['id'] for row in pages(http, headers, {'has_clip': 'true'})] == [trusted_event]
    url = f'{P}/robots/{rid}/records/clips/{identifier}/media'
    assert http.get(url, headers=headers).content == video
    response = http.get(f'{P}/events/export.zip', headers=headers)
    assert response.headers['x-clip-count'] == '1'
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.read(f'clips/{trusted_event}/clip.mp4') == video
        assert archive.read(f'clips/{trusted_event}/joints.json') == b'{}'
    (directory / 'capture.mp4').unlink()
    assert pages(http, headers, {'has_clip': 'true'}) == []
    assert http.get(f'{P}/events/export.zip', headers=headers).headers['x-clip-count'] == '0'
