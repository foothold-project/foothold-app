import io
from zipfile import ZipFile

from .conftest import login
from .test_events import records, rows
from .test_maps import P, auth


def test_json_matches_visible_list(client, records):
    assert login(client).status_code == 200
    params = {'severity': 'WARN'}
    result = client.get(f'{P}/events/export.json', params=params)
    assert result.status_code == 200
    assert result.json() == rows(client, **params)['items']
    assert result.headers['cache-control'] == 'no-store'


def test_zip_contains_records_and_reports_included_clips(client, records):
    headers = auth(client, 'one')
    response = client.get(f'{P}/events/export.zip', params={'format': 'json', 'severity': 'WARN'}, headers=headers)
    assert response.status_code == 200
    assert response.headers['x-clip-count'] == '0'
    with ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.namelist() == ['events.json']
        assert response.headers['content-length'] == str(len(response.content))
        assert str(records['ids']['action']).encode() in archive.read('events.json')
