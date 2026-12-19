"""FH_WS_ORIGIN 쉼표 목록 (mai 11/29 19:55): 목록에 정확히 있는 Origin 만 WS 를 연다. 접두 · 와일드카드 없음."""
from dataclasses import replace
from types import SimpleNamespace
from uuid import uuid4

import pytest
from starlette.websockets import WebSocketDisconnect

from apps.server.fh_server import robot_installer_api
from apps.server.fh_server.api import Settings
from .conftest import login
from .test_drive_media import closed_after_accept, trial  # noqa: F401
from .test_server_drive import trial as drive_trial  # noqa: F401
from .test_realtime import rt, screen  # noqa: F401

A, B = 'http://localhost:5195', 'http://localhost:5197'
OUTSIDE = ('http://localhost:5196', A + '.evil', A + '/', A + ':80', 'http://localhost', 'https://testserver.evil')


def env(monkeypatch, value):
    monkeypatch.setenv('FH_DATABASE_URL', 'unused')
    monkeypatch.setenv('FH_ORG_ID', str(uuid4()))
    if value is None:
        monkeypatch.delenv('FH_WS_ORIGIN', raising=False)
    else:
        monkeypatch.setenv('FH_WS_ORIGIN', value)
    return Settings.from_env()


def test_ws_origin_env_is_an_exact_ordered_list(monkeypatch):
    assert env(monkeypatch, f' {A} ,{B} ,, ').ws_origin == (A, B)
    assert env(monkeypatch, A).ws_origin == (A,)
    for empty in (None, '', ' , '):
        assert env(monkeypatch, empty).ws_origin == ()
    # A plain string handed to Settings is a one-item list, never a substring match.
    assert Settings('unused', uuid4(), ws_origin=A).ws_origin == (A,)


def test_screen_ws_accepts_each_listed_origin_only(client, seeded, rt):
    rt.settings = replace(rt.settings, ws_origin=(A, B))
    login(client)
    for origin in (A, B):
        with screen(client, {'origin': origin}):
            pass
    for other in OUTSIDE + ('https://testserver',):
        with pytest.raises(WebSocketDisconnect) as error:
            with client.websocket_connect('wss://testserver/api/v1/ws', headers={'origin': other}):
                pass
        assert error.value.status_code == 403, other


def test_screen_ws_empty_list_keeps_same_origin(client, seeded, rt):
    rt.settings = replace(rt.settings, ws_origin=())
    login(client)
    with screen(client, {'origin': 'https://testserver'}):
        pass
    for other in (A, 'https://testserver.evil'):
        with pytest.raises(WebSocketDisconnect) as error:
            with client.websocket_connect('wss://testserver/api/v1/ws', headers={'origin': other}):
                pass
        assert error.value.status_code == 403


def test_drive_media_ws_origin_list(trial, seeded):
    # Origin is checked before login here: a listed origin reaches the login check (4401), others 4403.
    rt = trial.app.state.realtime
    path = f"/api/v1/robots/{seeded['robots']['mine']}/drive-media/rgb"
    rt.settings = replace(rt.settings, ws_origin=(A, B))
    for origin in (A, B):
        closed_after_accept(trial, path, {'origin': origin}, 4401)
    for other in OUTSIDE + ('http://testserver',):
        closed_after_accept(trial, path, {'origin': other}, 4403)
    rt.settings = replace(rt.settings, ws_origin=())
    closed_after_accept(trial, path, {'origin': 'http://testserver'}, 4401)
    closed_after_accept(trial, path, {'origin': A}, 4403)


def test_robot_installer_uses_first_listed_origin(tmp_path, monkeypatch):
    seen = []
    class Manager:
        def __init__(self, root, source, commit, origin, *, enabled=True):
            seen.append(origin)
    monkeypatch.setattr(robot_installer_api, 'InstallerManager', Manager)
    monkeypatch.setattr(robot_installer_api, 'commit_at', lambda root: 'x')
    for origins, expected in (((A, B), A), ((), None)):
        app = SimpleNamespace(state=SimpleNamespace(), get=lambda *a, **k: (lambda f: f))
        robot_installer_api.install(app, None, None, None, SimpleNamespace(
            files_root=str(tmp_path), ws_origin=origins, robot_installer_enabled=True))
        assert seen[-1] == expected
