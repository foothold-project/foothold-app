"""예행 · 실제 임무 보고서 저장 · 찾기 (12/02 승인 시안 r1 · r2 · r3)."""
from apps.contracts import models as C
from .test_maps import P, auth


def body(id, kind='REHEARSAL', **extra):
    return {'id': id, 'kind': kind, 'day': '2026-12-02', 'floor_id': None, 'run_id': None,
            'body': {'format': 'fh.mission-report/1', 'kind': kind, 'id': id, 'runs': [], 'checks': [], **extra}}


def test_save_list_and_no_overwrite(client, seeded):
    one = auth(client, 'one')
    saved = client.post(f'{P}/mission-reports', headers=one, json=body('reh-f1-2026-12-02-1'))
    assert saved.status_code == 201, saved.text
    got = C.MissionReportRecord.model_validate(saved.json())
    assert got.made_by == seeded['users']['one'] and got.body['format'] == 'fh.mission-report/1'
    again = client.post(f'{P}/mission-reports', headers=one, json=body('reh-f1-2026-12-02-1', note='바꿈'))
    assert again.status_code == 409 and again.json()['error']['code'] == 'MISSION_REPORT_EXISTS'
    # 같은 조직 다른 사용자도 읽음 · 날로 거름
    listed = client.get(f'{P}/mission-reports?day=2026-12-02', headers=auth(client, 'two'))
    assert listed.status_code == 200, listed.text
    assert [x['id'] for x in listed.json()['items']] == ['reh-f1-2026-12-02-1']
    assert 'note' not in listed.json()['items'][0]['body']
    assert client.get(f'{P}/mission-reports?day=2026-12-03', headers=one).json()['items'] == []
    assert client.get(f'{P}/mission-reports?kind=ACTUAL', headers=one).json()['items'] == []


def test_shape_is_checked(client, seeded):
    one = auth(client, 'one')
    assert client.post(f'{P}/mission-reports', headers=one, json=body('a1', 'ACTUAL')).status_code == 201
    bad = body('a2', 'ACTUAL'); bad['body']['kind'] = 'REHEARSAL'
    assert client.post(f'{P}/mission-reports', headers=one, json=bad).status_code == 400
    wrong = body('a3'); wrong['body']['format'] = 'other/1'
    assert client.post(f'{P}/mission-reports', headers=one, json=wrong).status_code == 400
    huge = body('a4', blob='x' * (C.MISSION_REPORT_MAX_BYTES + 1))
    assert client.post(f'{P}/mission-reports', headers=one, json=huge).status_code == 400
    assert client.post(f'{P}/mission-reports', json=body('a5')).status_code == 401
