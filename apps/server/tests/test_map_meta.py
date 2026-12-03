"""Map tab display fields (site region · scan plan · order, version scan facts) and REAL map 3D upload.

Synthetic maps and a tiny synthetic GLB only; no real scan file.
"""
import hashlib
import struct

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError

from apps.contracts import models as C
from apps.server.fh_server.map_files import MAX_MODEL
from .test_maps import P, auth, maps, save, tree, upload  # noqa: F401  (fixture)
from .test_map_models import glb
from .test_site_purpose import purpose_floor

META = {'point_count': 960_000_000, 'area_m2': 12500.5, 'origin_kind': 'FIELD_SCAN',
        'label': '11/20 · v3', 'captured_on': '2026-11-20'}
GLB = 'model/gltf-binary'


def site_row(http, headers, site_id):
    return next(s for s in http.get(P + '/sites', headers=headers).json()['items'] if s['id'] == site_id)


def test_contract_fields_are_optional_and_old_responses_still_validate():
    site = C.MapSite(id='00000000-0000-0000-0000-000000000001', name='장소', purpose='REAL')
    assert (site.region, site.scan_plan, site.sort_order) == (None, None, None)
    for name in ('region', 'scan_plan', 'sort_order'):
        assert name not in C.MapSite.model_json_schema().get('required', [])
    for name in META:
        assert name not in C.MapVersion.model_json_schema().get('required', [])
        assert C.MapVersion.model_fields[name].default is None
    with pytest.raises(Exception):
        C.SiteCreate(name='x', region='MARS')
    with pytest.raises(Exception):
        C.MapVersionMetaPatch(origin_kind='SLAM')
    with pytest.raises(Exception):
        C.MapVersionMetaPatch(point_count=-1)


def test_site_region_plan_order_create_patch_clear_and_tree_order(maps):
    http, headers, _ = maps
    made = {}
    for name, order in (('가 장소', None), ('나 장소', 2), ('다 장소', 1), ('라 장소', 1)):
        body = {'name': name} if order is None else {'name': name, 'sort_order': order}
        response = http.post(P + '/sites', headers=headers, json=body)
        assert response.status_code == 201, response.text
        made[name] = response.json()['id']
    # sort_order ascending, ties by name, unordered sites last by name.
    names = [s['name'] for s in http.get(P + '/sites', headers=headers).json()['items']]
    assert names == ['다 장소', '라 장소', '나 장소', '가 장소']
    created = http.post(P + '/sites', headers=headers, json={
        'name': '해외 장소', 'region': 'OVERSEAS', 'scan_plan': '스캔 예정 월 · 화', 'sort_order': 0})
    assert created.status_code == 201, created.text
    assert {k: created.json()[k] for k in ('region', 'scan_plan', 'sort_order')} == {
        'region': 'OVERSEAS', 'scan_plan': '스캔 예정 월 · 화', 'sort_order': 0}
    sid = created.json()['id']
    assert http.get(P + '/sites', headers=headers).json()['items'][0]['id'] == sid
    patched = http.patch(P + f'/sites/{sid}', headers=headers, json={'region': 'TEST', 'scan_plan': '수 · 목'})
    assert patched.status_code == 200, patched.text
    assert (patched.json()['name'], patched.json()['region'], patched.json()['scan_plan'], patched.json()['sort_order']) == (
        '해외 장소', 'TEST', '수 · 목', 0)
    row = site_row(http, headers, sid)
    assert (row['region'], row['scan_plan'], row['sort_order']) == ('TEST', '수 · 목', 0)
    cleared = http.patch(P + f'/sites/{sid}', headers=headers, json={'region': None, 'scan_plan': None, 'sort_order': None})
    assert cleared.status_code == 200, cleared.text
    row = site_row(http, headers, sid)
    assert (row['region'], row['scan_plan'], row['sort_order']) == (None, None, None)
    # Name stays non-clearable; bad values are refused.
    assert http.patch(P + f'/sites/{sid}', headers=headers, json={'name': None}).status_code in (400, 422)
    for bad in ({'region': 'MARS'}, {'scan_plan': ''}, {'scan_plan': 'x' * 65}, {'sort_order': -1}, {'sort_order': 1.5}):
        assert http.patch(P + f'/sites/{sid}', headers=headers, json=bad).status_code == 400, bad
    assert http.patch(P + f'/sites/{sid}', json={'region': 'TEST'}).status_code == 401


def test_version_meta_on_create_list_detail_patch_and_rollback(maps, seeded):
    http, headers, _ = maps
    _, _, floor = tree(http, headers)
    image = upload(http, headers)
    body = {'base_version_id': None, 'image': image, 'features': {'zones': [], 'waypoints': [], 'connectors': [], 'edits': []},
            'reason': '합성 지도 시험', **META}
    first = http.post(P + f'/floors/{floor}/map-versions', headers=headers, json=body)
    assert first.status_code == 201, first.text
    first = first.json()
    assert {k: first[k] for k in META} == META
    assert http.get(P + f'/map-versions/{first["id"]}', headers=headers).json() == first
    assert http.get(P + f'/floors/{floor}/map-versions', headers=headers).json()['items'] == [first]
    # Old clients that send no meta still save; fields come back null.
    second = save(http, headers, floor, image, base=first['id']).json()
    assert all(second[k] is None for k in META)
    patched = http.patch(P + f'/map-versions/{second["id"]}/meta', headers=headers,
                         json={'point_count': 5, 'origin_kind': 'IMPORTED', 'label': '11/21 · v2'})
    assert patched.status_code == 200, patched.text
    assert (patched.json()['point_count'], patched.json()['origin_kind'], patched.json()['label'], patched.json()['area_m2']) == (
        5, 'IMPORTED', '11/21 · v2', None)
    # Superseded versions take meta too (display only), and null clears.
    cleared = http.patch(P + f'/map-versions/{first["id"]}/meta', headers=headers, json={'label': None})
    assert cleared.status_code == 200 and cleared.json()['label'] is None and cleared.json()['point_count'] == META['point_count']
    for bad in ({'origin_kind': 'SLAM'}, {'point_count': -1}, {'area_m2': 0}, {'area_m2': 'NaN'}, {'label': ''},
                {'label': 'x' * 33}, {'captured_on': '2026-13-01'}, {'reason': 'x'}):
        assert http.patch(P + f'/map-versions/{second["id"]}/meta', headers=headers, json=bad).status_code == 400, bad
    # The snapshot itself stays immutable.
    assert http.patch(P + f'/map-versions/{first["id"]}', headers=headers, json={}).status_code == 405
    engine = create_engine(seeded['urls']['app'])
    try:
        with engine.connect() as connection, pytest.raises(DBAPIError):
            connection.execute(text('UPDATE map_versions SET reason=reason'))
    finally:
        engine.dispose()
    # Rollback copies the scan facts of the copied version, not its label.
    back = http.post(P + f'/map-versions/{first["id"]}/rollback', headers=headers,
                     json={'base_version_id': second['id'], 'reason': '되돌림 시험'})
    assert back.status_code == 201, back.text
    back = back.json()
    assert (back['point_count'], back['area_m2'], back['origin_kind'], back['captured_on'], back['label']) == (
        META['point_count'], META['area_m2'], 'FIELD_SCAN', '2026-11-20', None)
    assert http.patch(P + f'/map-versions/{second["id"]}/meta', json={'label': 'x'}).status_code == 401


def test_real_version_model_put_then_get_and_checks(maps, seeded):
    http, headers, files = maps
    _, _, floor = tree(http, headers)
    version = save(http, headers, floor, upload(http, headers)).json()
    path = P + f'/map-versions/{version["id"]}/model'
    assert http.get(path, headers=headers).status_code == 404
    data = glb(b'real scan')
    put = http.put(path, headers={**headers, 'content-type': GLB}, content=data)
    assert put.status_code == 200, put.text
    digest = hashlib.sha256(data).hexdigest()
    assert put.json()['model_sha256'] == digest and put.json()['id'] == version['id']
    assert http.get(P + f'/map-versions/{version["id"]}', headers=headers).json()['model_sha256'] == digest
    got = http.get(path, headers=headers)
    assert got.status_code == 200 and got.content == data and got.headers['etag'] == '"' + digest + '"'
    assert list(files.rglob('*.glb')) == [files / 'maps/models' / floor / (digest + '.glb')]
    # Same bytes again is a no-op; a new model replaces the pointer.
    assert http.put(path, headers={**headers, 'content-type': GLB}, content=data).json()['model_sha256'] == digest
    other = glb(b'second scan')
    assert http.put(path, headers={**headers, 'content-type': GLB}, content=other).json()['model_sha256'] == hashlib.sha256(other).hexdigest()
    assert http.get(path, headers=headers).content == other
    # Format, size, type and access checks.
    bad_version = b'glTF' + struct.pack('<II', 1, len(data)) + data[12:]
    bad_length = data[:8] + struct.pack('<I', len(data) + 4) + data[12:]
    bad_json = data[:20] + b'}' + data[21:]
    for body in (b'not a glb at all', bad_version, bad_length, bad_json, data[:16]):
        response = http.put(path, headers={**headers, 'content-type': GLB}, content=body)
        assert response.status_code == 422 and response.json()['error']['code'] == 'INVALID_MODEL', body[:20]
    response = http.put(path, headers={**headers, 'content-type': 'image/png'}, content=data)
    assert response.status_code == 422 and response.json()['error']['code'] == 'INVALID_MODEL'
    response = http.put(path, headers={**headers, 'content-type': GLB, 'content-length': str(MAX_MODEL + 1)}, content=b'')
    assert response.status_code == 413 and response.json()['error']['code'] == 'UPLOAD_TOO_LARGE'
    assert http.get(path, headers=headers).content == other  # refused uploads leave the model as it was
    assert http.put(path, headers={'content-type': GLB}, content=data).status_code == 401
    operator = auth(http, 'one')
    assert http.put(path, headers={**operator, 'content-type': GLB}, content=data).status_code == 200


def test_model_put_refused_on_sim_place_and_oversize_stream(maps, seeded, monkeypatch):
    http, headers, _ = maps
    _, _, version = purpose_floor(http, headers, 'SIM', seeded)
    response = http.put(P + f'/map-versions/{version["id"]}/model', headers={**headers, 'content-type': GLB}, content=glb())
    assert response.status_code == 409 and response.json()['error']['code'] == 'SIM_PLACE_BY_TERRAIN'
    # Body larger than the cap without a usable content-length is cut while streaming.
    from apps.server.fh_server import maps as maps_module
    monkeypatch.setattr(maps_module, 'MAX_MODEL', 64)
    _, _, floor = tree(http, headers)
    real = save(http, headers, floor, upload(http, headers)).json()
    def chunks():
        yield glb()[:50]
        yield glb()[50:]
    response = http.put(P + f'/map-versions/{real["id"]}/model', headers={**headers, 'content-type': GLB}, content=chunks())
    assert response.status_code == 413 and response.json()['error']['code'] == 'UPLOAD_TOO_LARGE'


def padded_glb(size):
    """Synthetic GLB of exactly `size` bytes: JSON chunk + a zero BIN chunk (no real scan)."""
    body = b'{"asset":{"version":"2.0"}}' + b' '
    binary = b'\0' * (size - 12 - 8 - len(body) - 8)
    chunks = struct.pack('<II', len(body), 0x4E4F534A) + body + struct.pack('<II', len(binary), 0x004E4942) + binary
    return b'glTF' + struct.pack('<II', 2, 12 + len(chunks)) + chunks


# Web clay set sizes on 11/28 (factory_kr.glb · tunnel_s01.glb · tunnel_s07.glb), bytes.
@pytest.mark.parametrize('size', [1_908_604, 1_055_836, 1_214_612])
def test_web_clay_sized_model_fits_cap_and_fills_model_sha256(maps, size):
    http, headers, _ = maps
    assert size < MAX_MODEL
    _, _, floor = tree(http, headers)
    version = save(http, headers, floor, upload(http, headers)).json()
    assert version['model_sha256'] is None
    data = padded_glb(size)
    assert len(data) == size
    put = http.put(P + f'/map-versions/{version["id"]}/model', headers={**headers, 'content-type': GLB}, content=data)
    assert put.status_code == 200, put.text
    digest = hashlib.sha256(data).hexdigest()
    assert put.json()['model_sha256'] == digest
    listed = http.get(P + f'/floors/{floor}/map-versions', headers=headers).json()['items'][0]
    assert listed['model_sha256'] == digest
    assert http.get(P + f'/map-versions/{version["id"]}/model', headers=headers).content == data


def test_edit_and_rollback_keep_the_floor_3d_model(maps):
    # 12/03 map-view-2230: one edit used to drop the floor's GLB (and its top view).
    http, headers, _ = maps
    _, _, floor = tree(http, headers)
    first = save(http, headers, floor, upload(http, headers)).json()
    data = glb()
    put = http.put(P + f'/map-versions/{first["id"]}/model', headers={**headers, 'content-type': GLB}, content=data)
    assert put.status_code == 200, put.text
    digest = hashlib.sha256(data).hexdigest()
    edited = save(http, headers, floor, upload(http, headers), base=first['id'])
    assert edited.status_code == 201, edited.text
    edited = edited.json()
    assert edited['source'] == 'EDIT' and edited['model_sha256'] == digest
    assert http.get(P + f'/map-versions/{edited["id"]}/model', headers=headers).content == data
    back = http.post(P + f'/map-versions/{first["id"]}/rollback', headers=headers,
        json={'base_version_id': edited['id'], 'reason': '되돌리기 시험'})
    assert back.status_code == 201, back.text
    back = back.json()
    assert back['source'] == 'ROLLBACK' and back['model_sha256'] == digest
    assert http.get(P + f'/map-versions/{back["id"]}/model', headers=headers).content == data


def test_rollback_to_a_pre_model_version_keeps_the_current_model(maps):
    http, headers, _ = maps
    _, _, floor = tree(http, headers)
    first = save(http, headers, floor, upload(http, headers)).json()
    second = save(http, headers, floor, upload(http, headers), base=first['id']).json()
    assert second['model_sha256'] is None
    data = glb()
    assert http.put(P + f'/map-versions/{second["id"]}/model', headers={**headers, 'content-type': GLB},
        content=data).status_code == 200
    back = http.post(P + f'/map-versions/{first["id"]}/rollback', headers=headers,
        json={'base_version_id': second['id'], 'reason': '되돌리기 시험'})
    assert back.status_code == 201, back.text
    assert back.json()['model_sha256'] == hashlib.sha256(data).hexdigest()
