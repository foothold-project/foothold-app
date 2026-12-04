"""23 시뮬 물체: 지도 판 features.objects 저장 · 범위 · 중복 검사 · 판 비교 (조정 12/05 00:27 (나))."""
import copy

from .test_maps import maps, auth, tree, upload, save, P, FEATURES  # noqa: F401

BOX = {'id': 'box1', 'name': '상자', 'x': .2, 'y': .2, 'yaw': 0, 'sx': .5, 'sy': .4, 'h': .6}


def test_objects_saved_checked_and_diffed(maps):
    http, headers, _ = maps
    _, _, floor = tree(http, headers)
    image = upload(http, headers)
    first = save(http, headers, floor, image).json()
    assert 'objects' not in first['features'] or first['features']['objects'] in (None, [])
    far = save(http, headers, floor, image, base=first['id'], features={**FEATURES, 'objects': [{**BOX, 'x': 999}]})
    assert far.status_code == 422 and far.json()['error']['detail']['element'] == 'features.objects.0'
    dup = save(http, headers, floor, image, base=first['id'], features={**FEATURES, 'objects': [BOX, copy.deepcopy(BOX)]})
    assert dup.status_code == 422 and dup.json()['error']['detail']['element'] == 'features.objects.1.id'
    big = save(http, headers, floor, image, base=first['id'], features={**FEATURES, 'objects': [{**BOX, 'h': 9}]})
    assert big.status_code == 422
    made = save(http, headers, floor, image, base=first['id'], features={**FEATURES, 'objects': [BOX]})
    assert made.status_code == 201, made.text
    second = made.json()
    assert second['features']['objects'] == [BOX]
    diff = http.get(P + f'/map-versions/{second["id"]}/diff', headers=headers).json()
    added = [c for c in diff['changes'] if c['kind'] == 'objects']
    assert [(c['key'], c['change']) for c in added] == [('id:box1', 'added')]
