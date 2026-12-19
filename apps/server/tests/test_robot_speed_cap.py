"""로봇별 속도 상한 max_speed_mps (로봇 설정 「속도 상한」, REQ-lead-1129 D22 · S19).

null = 정책 · 조직 상한 그대로. 값은 0 초과 · 시뮬 전진 상한 (SIM_CEILING max_vx 1.5) 이하.
시뮬 로봇만: 실기 server-drive 는 정해진 속도 표 ({0, ±1.5} 등) 라 잘라 보낼 수 없어 409.
에이전트에는 t='limits' 프레임으로 간다 (붙을 때 한 번 · 바꿀 때마다).
"""
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Event, Robot
from .test_api import csrf
from .test_simulation import simulation_context, start_slot, clean_ros_environment, isolated_manager_startup  # noqa: F401

P = '/api/v1'


def test_sim_speed_cap_round_trip_audit_and_permission(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['max_speed_mps'] is None
    done = client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': 0.8})
    assert done.status_code == 200, done.text
    assert done.json()['max_speed_mps'] == 0.8
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['max_speed_mps'] == 0.8
    listing = client.get(f'{P}/robots?scope=all', headers=admin).json()['items']
    assert next(r for r in listing if r['id'] == rid)['max_speed_mps'] == 0.8
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, rid).max_speed_mps == 0.8
        audit = [e.data for e in db.scalars(select(Event).where(Event.robot_id == rid, Event.code == 'ROBOT_UPDATED'))]
    assert any(d.get('max_speed_mps') == 0.8 for d in audit)
    # 시뮬도 실기와 같은 규칙 (A9 · mai 11/29): 담당 (띄운 운영자) 은 바꾸고, 남 운영자는 403, 값은 그대로.
    owned = client.patch(f'{P}/robots/{rid}', headers=csrf(client, 'one'), json={'max_speed_mps': 1.2})
    assert owned.status_code == 200, owned.text
    refused = client.patch(f'{P}/robots/{rid}', headers=csrf(client, 'two'), json={'max_speed_mps': 0.3})
    assert refused.status_code == 403, refused.text
    admin = csrf(client, 'admin')  # 쿠키 세션은 마지막 로그인이다
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['max_speed_mps'] == 1.2
    cleared = client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': None})
    assert cleared.status_code == 200 and cleared.json()['max_speed_mps'] is None


def test_speed_cap_range_is_checked(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    for bad in (0, 0.0, -0.5, 1.51, 3, 'fast', True):
        response = client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': bad})
        assert response.status_code == 400, (bad, response.text)
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['max_speed_mps'] is None
    for good in (0.1, 1.5):
        response = client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': good})
        assert response.status_code == 200 and response.json()['max_speed_mps'] == good


def test_real_robot_speed_cap_is_refused(simulation_context, seeded):
    client = simulation_context[0]
    mine = str(seeded['robots']['mine'])
    # 남의 실기는 권한부터 403, 담당 · 총괄은 409 (실기 출력은 정해진 속도 표라 자를 수 없다).
    assert client.patch(f'{P}/robots/{mine}', headers=csrf(client, 'two'), json={'max_speed_mps': 0.8}).status_code == 403
    for name in ('one', 'admin'):
        refused = client.patch(f'{P}/robots/{mine}', headers=csrf(client, name), json={'max_speed_mps': 0.8})
        assert refused.status_code == 409, refused.text
        assert refused.json()['error']['code'] == 'SPEED_CAP_REQUIRES_SIMULATION'
    assert client.get(f'{P}/robots/{mine}', headers=csrf(client, 'admin')).json()['max_speed_mps'] is None


def test_agent_gets_limits_on_connect_and_on_change(simulation_context, seeded):
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': 0.7}).status_code == 200
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        assert receive(ws, 'limits')['max_speed_mps'] == 0.7
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': 1.1}).status_code == 200
        assert receive(ws, 'limits')['max_speed_mps'] == 1.1
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'max_speed_mps': None}).status_code == 200
        assert receive(ws, 'limits')['max_speed_mps'] is None
    # 다시 붙으면 지금 값 (null) 을 다시 받는다.
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        assert receive(ws, 'limits')['max_speed_mps'] is None


def test_speed_cap_publish_follows_commit_order():
    # Codex b6f0d537 P2: two overlapping PATCHes commit in lock order (seq), but their loop callbacks may
    # run in either order. A stale callback (smaller seq) must not overwrite the later commit's cap.
    from types import SimpleNamespace
    from apps.server.fh_server.realtime import Realtime
    sent = []
    peer = SimpleNamespace(simulation=True)
    rt = SimpleNamespace(speed_caps={}, speed_cap_seq={}, clock=lambda: 1.0, agents={'r': peer},
                         put=lambda p, body: sent.append(body['max_speed_mps']))
    Realtime.speed_cap_changed(rt, 'r', 0.4, 2)   # later commit's callback runs first
    Realtime.speed_cap_changed(rt, 'r', 1.2, 1)   # earlier commit's callback arrives late: dropped
    assert sent == [0.4] and rt.speed_caps['r'][1] == 0.4
    Realtime.speed_cap_changed(rt, 'r', None, 3)
    assert sent == [0.4, None] and rt.speed_caps['r'][1] is None
