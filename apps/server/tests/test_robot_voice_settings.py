"""로봇 스피커 주기 알림 설정 (팀장 11/30 22:40 · 로봇 설정).

voice_periodic_enabled (기본 true) · voice_periodic_min (기본 60, 5 ~ 720) · voice_quiet_hours ('HH:MM-HH:MM' | null).
시뮬 · 실기 모두 바꿀 수 있고 (권한은 다른 로봇 설정과 같음), 에이전트에는 t='voice.settings' 로 간다 (붙을 때 · 바꿀 때마다).
"""
import asyncio
from threading import Event as ThreadEvent
from types import SimpleNamespace

from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Event, Robot
from .test_api import csrf
from .test_realtime import rt  # noqa: F401
from .test_simulation import simulation_context, start_slot, clean_ros_environment, isolated_manager_startup  # noqa: F401

P = '/api/v1'
DEFAULT = {'voice_periodic_enabled': True, 'voice_periodic_min': 60, 'voice_quiet_hours': None}


def voice(body):
    return {k: body[k] for k in DEFAULT}


def test_real_robot_voice_settings_round_trip_audit_and_permission(simulation_context, seeded):
    client = simulation_context[0]
    mine = str(seeded['robots']['mine'])
    admin = csrf(client, 'admin')
    assert voice(client.get(f'{P}/robots/{mine}', headers=admin).json()) == DEFAULT
    change = {'voice_periodic_enabled': False, 'voice_periodic_min': 30, 'voice_quiet_hours': '22:00-06:00'}
    done = client.patch(f'{P}/robots/{mine}', headers=csrf(client, 'one'), json=change)  # 담당 운영자
    assert done.status_code == 200, done.text
    assert voice(done.json()) == change
    admin = csrf(client, 'admin')
    listing = client.get(f'{P}/robots?scope=all', headers=admin).json()['items']
    assert voice(next(r for r in listing if r['id'] == mine)) == change
    with DBSession(client.app.state.engine) as db:
        row = db.get(Robot, mine)
        assert (row.voice_periodic_enabled, row.voice_periodic_min, row.voice_quiet_hours) == (False, 30, '22:00-06:00')
        audit = [e.data for e in db.scalars(select(Event).where(Event.robot_id == mine, Event.code == 'ROBOT_UPDATED'))]
    assert any(d.get('voice_periodic_min') == 30 and d.get('voice_quiet_hours') == '22:00-06:00' for d in audit)
    assert client.patch(f'{P}/robots/{mine}', headers=csrf(client, 'two'), json={'voice_periodic_min': 5}).status_code == 403
    admin = csrf(client, 'admin')
    cleared = client.patch(f'{P}/robots/{mine}', headers=admin, json={'voice_quiet_hours': None})
    assert cleared.status_code == 200 and cleared.json()['voice_quiet_hours'] is None
    assert cleared.json()['voice_periodic_min'] == 30  # 보낸 칸만 바뀐다


def test_voice_settings_are_validated(simulation_context, seeded):
    client = simulation_context[0]
    mine = str(seeded['robots']['mine'])
    admin = csrf(client, 'admin')
    bad = [('voice_periodic_min', v) for v in (4, 721, 0, -60, 60.5, '60', True, None)]
    bad += [('voice_periodic_enabled', v) for v in (None, 'yes', 1)]
    bad += [('voice_quiet_hours', v) for v in ('22-06', '24:00-06:00', '22:00-06:60', '22:00~06:00', '07:00-07:00',
                                               ' 22:00-06:00', '22:00-06:00 ', 2200, '')]
    for key, value in bad:
        response = client.patch(f'{P}/robots/{mine}', headers=admin, json={key: value})
        assert response.status_code == 400, (key, value, response.text)
    assert voice(client.get(f'{P}/robots/{mine}', headers=admin).json()) == DEFAULT
    for good in ({'voice_periodic_min': 5}, {'voice_periodic_min': 720}, {'voice_quiet_hours': '23:59-00:00'},
                 {'voice_quiet_hours': '01:00-03:30'}):
        response = client.patch(f'{P}/robots/{mine}', headers=admin, json=good)
        assert response.status_code == 200 and all(response.json()[k] == v for k, v in good.items()), response.text


def test_agent_gets_voice_settings_on_connect_and_on_change(simulation_context, seeded):
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'voice_periodic_min': 15}).status_code == 200
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        assert receive(ws, 'voice.settings') == {'t': 'voice.settings', 'periodic_enabled': True, 'periodic_min': 15,
                                                 'quiet_hours': None}
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'voice_quiet_hours': '22:00-06:00'}).status_code == 200
        got = receive(ws, 'voice.settings')
        assert (got['periodic_min'], got['quiet_hours']) == (15, '22:00-06:00')
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'voice_periodic_enabled': False}).status_code == 200
        assert receive(ws, 'voice.settings')['periodic_enabled'] is False
        # 다른 로봇 설정만 바꾸면 보내지 않는다 (다음에 오는 voice.settings 는 아래 바꿈의 것)
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'name': 'sim-voice'}).status_code == 200
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'voice_periodic_min': 45}).status_code == 200
        assert receive(ws, 'voice.settings')['periodic_min'] == 45
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        assert receive(ws, 'voice.settings') == {'t': 'voice.settings', 'periodic_enabled': False, 'periodic_min': 45,
                                                 'quiet_hours': '22:00-06:00'}


def test_voice_settings_publish_follows_commit_order():
    from apps.server.fh_server.realtime import Realtime
    sent = []
    rt = SimpleNamespace(voice_settings={}, agents={'r': SimpleNamespace()},
                         put=lambda p, body: sent.append(body['periodic_min']))
    Realtime.voice_settings_changed(rt, 'r', {'periodic_min': 20}, 2)
    Realtime.voice_settings_changed(rt, 'r', {'periodic_min': 10}, 1)  # 앞 commit 의 늦은 알림: 버림
    assert sent == [20] and rt.voice_settings['r'][1] == {'periodic_min': 20}


def test_patch_published_during_real_agent_hello_wins(client, seeded, rt, monkeypatch):
    from apps.server.fh_server.realtime import robot_voice_settings
    from .test_realtime import hello, receive

    mine = seeded['robots']['mine']
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, mine).simulation = False
        db.commit()
    original_read = rt.read
    read_finished, release_hello = ThreadEvent(), ThreadEvent()

    async def read(function, *args):
        result = await original_read(function, *args)
        if function is robot_voice_settings:
            assert result['periodic_min'] == 60
            read_finished.set()
            assert await asyncio.to_thread(release_hello.wait, 5)
        return result

    monkeypatch.setattr(rt, 'read', read)
    admin = csrf(client, 'admin')
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(mine)}) as ws:
        ws.send_json(hello())
        try:
            assert read_finished.wait(5)
            updated = client.patch(f'{P}/robots/{mine}', headers=admin, json={'voice_periodic_min': 15})
            assert updated.status_code == 200, updated.text
        finally:
            release_hello.set()
        assert receive(ws, 'voice.settings')['periodic_min'] == 15
