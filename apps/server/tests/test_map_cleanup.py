"""23 점 정리 (조정 12/05 00:27): 다듬은 그림 + 원본 판의 지도 YAML = 새 판. 같은 틀이라 원본 짝을 이어받는다."""
import hashlib

from .test_maps import P, PGM, auth, maps, save, tree, upload  # noqa: F401


def raw(http, headers, image):
    got = http.post(P + '/uploads', headers={**headers, 'content-type': 'image/x-portable-graymap'}, content=image)
    assert got.status_code == 201, got.text
    return got.json()['upload_id']


def test_derived_upload_keeps_frame_and_saves_edit_version(maps):
    http, headers, _ = maps
    _, _, floor = tree(http, headers)
    first = save(http, headers, floor, upload(http, headers)).json()
    cleaned = PGM[:-16] + bytes([254] * 16)   # 4 x 4 다 빈 곳(떠 있는 점 지움)
    got = http.post(P + f"/map-versions/{first['id']}/derived-upload", headers=headers, json={'image': raw(http, headers, cleaned)})
    assert got.status_code == 201, got.text
    assert got.json()['sha256'] == hashlib.sha256(cleaned).hexdigest()
    made = save(http, headers, floor, got.json()['upload_id'], base=first['id'])
    assert made.status_code == 201, made.text
    v = made.json()
    assert v['base_version_id'] == first['id'] and v['number'] == first['number'] + 1
    assert [v[k] for k in ('width', 'height', 'resolution', 'origin')] == [first[k] for k in ('width', 'height', 'resolution', 'origin')]
    # 크기가 다른 그림 · 이미 YAML 이 붙은 업로드는 거절
    other = b'P5\n3 3\n255\n' + bytes([254] * 9)
    assert http.post(P + f"/map-versions/{first['id']}/derived-upload", headers=headers, json={'image': raw(http, headers, other)}).status_code == 422
    assert http.post(P + f"/map-versions/{first['id']}/derived-upload", headers=headers, json={'image': got.json()['upload_id']}).status_code == 422
    assert http.post(P + f"/map-versions/{first['id']}/derived-upload", json={'image': got.json()['upload_id']}).status_code == 401
