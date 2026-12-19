from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import uuid4

import pytest

from apps.server.fh_server import map_thumbnails
from apps.server.fh_server.map_files import gray_png, sha256
from .test_map_models import approved, declare, glb, world_folder  # noqa: F401
from .test_maps import P, maps  # noqa: F401
from .test_sim_maps import sync


@pytest.fixture
def cache(tmp_path, monkeypatch):
    renderer = tmp_path / 'renderer.js'
    renderer.write_text('render')
    monkeypatch.setattr(map_thumbnails, 'RENDERER', renderer)
    monkeypatch.setattr(map_thumbnails.shutil, 'which', lambda name: 'chromium')
    return tmp_path, []


def fake_renderer(calls):
    def render(chrome, renderer, data, grid):
        calls.append((data, grid))
        return gray_png(3, 2, b'\0' * 6)
    return render


def test_private_cached_thumbnail_route(maps, seeded, world_folder, cache, monkeypatch):
    http, headers, files = maps
    _, calls = cache
    monkeypatch.setattr(map_thumbnails, 'render_png', fake_renderer(calls))
    declare(world_folder, glb())
    sync(http, seeded, world_folder, files)
    version = approved(http, headers)
    endpoint = P + f'/map-versions/{version["id"]}/thumbnail'
    assert http.get(endpoint).status_code == 401
    assert not calls
    first = http.get(endpoint, headers=headers)
    assert first.status_code == 200, first.text
    assert first.headers['content-type'] == 'image/png'
    assert first.headers['cache-control'] == 'private, no-store'
    assert http.get(endpoint, headers=headers).content == first.content
    assert len(calls) == 1
    assert calls[0][1]['origin'] == version['origin']
    assert http.get(P + f'/map-versions/{uuid4()}/thumbnail', headers=headers).status_code == 404


def test_no_model_returns_404(maps, seeded, world_folder):
    http, headers, files = maps
    sync(http, seeded, world_folder, files)
    version = approved(http, headers)
    result = http.get(P + f'/map-versions/{version["id"]}/thumbnail', headers=headers)
    assert result.status_code == 404
    assert result.json()['error']['code'] == 'THUMBNAIL_NOT_FOUND'


def test_cache_concurrency_version_and_same_version_model_replacement(cache, monkeypatch):
    root, calls = cache
    monkeypatch.setattr(map_thumbnails, 'render_png', fake_renderer(calls))
    path = root / 'model.glb'
    path.write_bytes(b'first model')
    version = SimpleNamespace(org_id=uuid4(), id=uuid4(), model_path=path.name,
        model_sha256=sha256(path.read_bytes()), width=20, height=13, resolution=.1, origin_x=1, origin_y=2, origin_yaw=.4)
    with ThreadPoolExecutor(4) as workers:
        thumbnails = list(workers.map(lambda _: map_thumbnails.find_thumbnail(root, version), range(8)))
    assert len(set(thumbnails)) == 1 and len(calls) == 1
    next_version = SimpleNamespace(**{**vars(version), 'id': uuid4()})
    assert map_thumbnails.find_thumbnail(root, next_version) != thumbnails[0]
    assert len(calls) == 2
    path.write_bytes(b'updated model')
    version.model_sha256 = sha256(path.read_bytes())
    assert map_thumbnails.find_thumbnail(root, version) != thumbnails[0]
    assert len(calls) == 3
    assert calls[-1][0] == b'updated model'
    assert len(list((root / 'maps/thumbnails').rglob('*.png'))) == 3


def test_failed_render_is_retried_and_does_not_publish_a_file(cache, monkeypatch):
    root, calls = cache
    path = root / 'model.glb'
    path.write_bytes(b'model')
    version = SimpleNamespace(org_id=uuid4(), id=uuid4(), model_path=path.name,
        model_sha256=sha256(path.read_bytes()), width=20, height=13, resolution=.1, origin_x=1, origin_y=2, origin_yaw=.4)
    monkeypatch.setattr(map_thumbnails, 'render_png', lambda *args: b'invalid image')
    with pytest.raises(ValueError):
        map_thumbnails.find_thumbnail(root, version)
    assert not list((root / 'maps/thumbnails').rglob('*.png'))
    monkeypatch.setattr(map_thumbnails, 'render_png', fake_renderer(calls))
    assert map_thumbnails.find_thumbnail(root, version).is_file()
