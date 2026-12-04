"""12/04 16:31 팀장: 등록된 실기 로봇의 「QR 읽기 켜기」. 붙어 있는 에이전트에 t='qr.read' 를 보내고, 끄면 on=false."""
from .test_map_alignment import P, agent_ws, auth, world  # noqa: F401  (world 는 fixture)
from .test_realtime import hello, receive


def test_owner_turns_qr_read_on_and_off_on_a_connected_real_robot(world, seeded):
    http, *_ = world
    mine = seeded['robots']['mine']
    one, two = auth(http, 'one'), auth(http, 'two')
    url = f'{P}/robots/{mine}/qr-read'
    assert http.post(url, json={'on': True}).status_code == 401
    assert http.post(url, headers=one, json={'on': True}).status_code == 409  # 에이전트가 안 붙음
    assert http.post(url, headers=one, json={'on': 'yes'}).status_code in (400, 422)
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        receive(ag, 'ping')
        assert http.post(url, headers=two, json={'on': True}).status_code in (403, 404)  # 남의 로봇
        got = http.post(url, headers=one, json={'on': True})
        assert got.status_code == 200 and got.json() == {'on': True, 'seconds_left': 300}
        assert receive(ag, 'qr.read') == {'t': 'qr.read', 'on': True, 'seconds': 300}
        assert http.get(url, headers=one).json()['on'] is True
        assert http.post(url, headers=one, json={'on': False}).json() == {'on': False, 'seconds_left': 0}
        assert receive(ag, 'qr.read') == {'t': 'qr.read', 'on': False, 'seconds': 0}
    assert http.get(url, headers=one).json() == {'on': False, 'seconds_left': 0}
