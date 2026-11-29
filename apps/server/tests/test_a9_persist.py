"""A9 (기준표 11/29): 계정 · 로봇 · 배정 · 담당 바꾸기 · 로봇 추가 · 연결 끊기 · 보관 · 로봇 설정이 DB 에 남고 재기동 뒤 그대로.

규칙 (mai 11/29 17:08, 팀장 05:24): 시뮬 · 데모 · 실기 한 규칙. 이름 · 걷기 · 상한 · 연결 끊기 · 보관은 담당 또는 총괄,
담당 바꾸기는 총괄만 (mai 17:19). 로봇 추가는 운영자 · 총괄 모두 (붙인 사람이 담당). 운영자는 남의 로봇 배정 · 설정을 못 바꾼다.

각 동작 뒤 DB 를 직접 읽는다 (앱 연결이 아니라 fh_migrate 엔진). FH_A9_EVIDENCE=<파일> 이면 그 조회 결과를 JSON 줄로 남긴다.
재기동 = 첫 앱 (엔진 · 실시간 고리) 을 닫고 같은 DB 로 새 앱을 띄운다.
"""
import gc
import json
import os

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from apps.server.fh_server.api import Settings, create_app
from .test_maps import P, auth
from .test_pairing import paired
from .test_schedule import scenario
from .test_sim_robot_admin import manager_owner
from .test_api import csrf
from .test_pairing import trial  # noqa: F401  (fixture)
from .test_server_drive import trial as approved_trial  # noqa: F401  (fixture)
from .test_realtime import app_token, hello, receive, reply, screen, send, take
from .test_simulation import simulation_context, start_slot, clean_ros_environment, isolated_manager_startup  # noqa: F401


def evidence(step, rows):
    path = os.environ.get('FH_A9_EVIDENCE')
    if path:
        with open(path, 'a', encoding='utf-8') as out:
            out.write(json.dumps({'step': step, 'rows': rows}, ensure_ascii=False, default=str) + '\n')
    return rows


def query(urls, step, sql, **params):
    engine = create_engine(urls['migrate'])
    with engine.connect() as conn:
        rows = [dict(r._mapping) for r in conn.execute(text(sql), params)]
    engine.dispose()
    return evidence(step, rows)


# 연결 키는 지문 8 자만 (값은 남기지 않음).
ROBOT = ('SELECT r.name, r.simulation, r.default_gait, r.max_speed_mps, r.archived_at IS NOT NULL AS archived, '
         'r.disconnected_at IS NOT NULL AS disconnected, u.username AS owner, left(md5(r.agent_token_hash), 8) AS token '
         'FROM robots r LEFT JOIN users u ON u.id = r.owner_user_id WHERE r.id = :rid')


def boot(urls, org, tmp_path):
    gc.collect()
    app = create_app(Settings(urls['app'], org, files_root=str(tmp_path / 'files')))
    return app, TestClient(app, base_url='https://testserver')


def test_a9_real_robot_lifecycle_survives_restart(seeded, tmp_path):
    urls, org = seeded['urls'], seeded['org']
    app, http = boot(urls, org, tmp_path)
    with http:
        admin, one, two = auth(http), auth(http, 'one'), auth(http, 'two')

        # 1. 계정: 총괄이 운영자 계정을 만든다. 운영자는 못 만든다.
        made = http.post(P + '/users', headers=admin, json={'username': 'three', 'display_name': '셋째 운영',
                                                            'role': 'OPERATOR', 'temp_password': 'fake-test-password'})
        assert made.status_code == 201, made.text
        assert http.post(P + '/users', headers=one, json={'username': 'four', 'display_name': 'x', 'role': 'OPERATOR',
                                                          'temp_password': 'fake-test-password'}).status_code == 403
        rows = query(urls, '1 계정 추가', 'SELECT username, role, locked FROM users WHERE username IN (:a, :b)',
                     a='three', b='four')
        assert rows == [{'username': 'three', 'role': 'OPERATOR', 'locked': False}]

        # 2. 로봇 추가: 운영자는 연결 코드로 자기 로봇을 붙이고 (붙인 사람이 담당), 총괄이 붙이면 총괄이 담당.
        op_robot, _, _ = paired(http, one, name='운영자 로봇', serial='3456-7890')
        assert query(urls, '2a 운영자 로봇 추가', ROBOT, rid=op_robot['id'])[0]['owner'] == 'one'
        robot, _, _ = paired(http, admin, name='A9 실기', serial='2345-6781')
        rid = robot['id']
        rows = query(urls, '2b 총괄 로봇 추가', ROBOT, rid=rid)
        assert rows[0]['name'] == 'A9 실기' and rows[0]['owner'] == 'admin' and not rows[0]['archived']

        # 3. 담당 바꾸기 (배정): 총괄만. 운영자는 자기 로봇도 남의 로봇도 담당을 못 바꾼다.
        three_id = made.json()['id']
        assert http.patch(P + '/robots/' + rid, headers=admin, json={'owner_user_id': str(seeded['users']['one'])}).status_code == 200
        assert query(urls, '3a 총괄 담당 = one', ROBOT, rid=rid)[0]['owner'] == 'one'
        own_transfer = http.patch(P + '/robots/' + rid, headers=one, json={'owner_user_id': three_id})
        assert own_transfer.status_code == 403, own_transfer.text
        theirs = str(seeded['robots']['theirs'])
        assert http.patch(P + '/robots/' + theirs, headers=one, json={'owner_user_id': str(seeded['users']['one'])}).status_code == 403
        assert http.get(P + f'/robots/{rid}/owner-candidates', headers=one).status_code == 403
        assert http.get(P + f'/robots/{rid}/owner-candidates', headers=admin).status_code == 200
        assert query(urls, '3b 운영자 담당 바꾸기 거절 뒤', ROBOT, rid=rid)[0]['owner'] == 'one'
        assert query(urls, '3c 남의 로봇 그대로', ROBOT, rid=theirs)[0]['owner'] == 'two'

        # 4. 로봇 설정: 담당은 이름 · 걷기를 저장, 남은 403. 실기 상한은 409 (정해진 속도 표).
        saved = http.patch(P + '/robots/' + rid, headers=one, json={'name': 'A9 실기 1', 'default_gait': 'sport'})
        assert saved.status_code == 200, saved.text
        assert http.patch(P + '/robots/' + rid, headers=two, json={'name': '남의 이름'}).status_code == 403
        assert http.patch(P + '/robots/' + rid, headers=one, json={'max_speed_mps': 0.5}).status_code == 409
        rows = query(urls, '4 로봇 설정 저장', ROBOT, rid=rid)
        assert rows[0]['name'] == 'A9 실기 1' and rows[0]['default_gait'] == 'sport'

        # 5. 시나리오 배정: 담당 · 총괄은 배정, 남의 로봇은 403.
        value = scenario(http, admin)
        body = {'scenario_id': value['id'], 'scenario_version': value['number'], 'robot_id': rid}
        assert http.post(P + '/assignments', headers=two, json=body).status_code == 403
        assigned = http.post(P + '/assignments', headers=one, json=body)
        assert assigned.status_code == 201, assigned.text
        assignment_id = assigned.json()['id']
        rows = query(urls, '5 시나리오 배정', 'SELECT a.status, r.name AS robot FROM assignments a '
                     'JOIN robots r ON r.id = a.robot_id WHERE a.id = :aid', aid=assignment_id)
        assert rows == [{'status': 'ACTIVE', 'robot': 'A9 실기 1'}]
        assert http.delete(P + '/assignments/' + assignment_id, headers=two).status_code == 403

        # 6. 연결 끊기: 담당이 끊으면 연결 키가 폐기된다 (실기는 연결 코드로 다시).
        token_before = query(urls, '6a 끊기 전', ROBOT, rid=rid)[0]['token']
        assert http.delete(P + f'/robots/{rid}/connection', headers=two).status_code == 403
        assert http.delete(P + f'/robots/{rid}/connection', headers=one).status_code == 204
        rows = query(urls, '6b 연결 끊기', ROBOT, rid=rid)
        assert rows[0]['token'] != token_before
        assert http.post(P + f'/robots/{rid}/connection', headers=one).json()['error']['code'] == 'PAIRING_REQUIRED'

        # 7. 로봇 삭제 (= 보관): 남은 403, 담당은 보관.
        mine = str(seeded['robots']['mine'])
        assert http.delete(P + '/robots/' + mine, headers=two).status_code == 403
        assert http.delete(P + '/robots/' + mine, headers=one).status_code == 204
        assert query(urls, '7 보관', ROBOT, rid=mine)[0]['archived'] is True
        codes = [r['code'] for r in query(urls, '7b 사건', 'SELECT code FROM events WHERE robot_id IN (:a, :b) '
                 'ORDER BY at, id', a=rid, b=mine)]
        for code in ('ROBOT_CREATED', 'ROBOT_UPDATED', 'ASSIGNMENT_CREATED', 'ROBOT_DISCONNECTED', 'ROBOT_ARCHIVED'):
            assert code in codes, (code, codes)
    app.state.engine.dispose()
    del app, http

    # 8. 재기동: 같은 DB 로 새 앱. 화면이 읽는 API 가 같은 값을 돌려준다.
    app, http = boot(urls, org, tmp_path)
    with http:
        admin, one = auth(http), auth(http, 'one')
        summary = http.get(P + '/robots/' + rid, headers=admin).json()
        assert summary['name'] == 'A9 실기 1' and summary['default_gait'] == 'sport'
        assert summary['owner']['id'] == str(seeded['users']['one'])
        mine_list = [r['id'] for r in http.get(P + '/robots', headers=one).json()['items']]
        assert rid in mine_list and mine not in mine_list
        archived = [r['id'] for r in http.get(P + '/robots/archived', headers=admin).json()['items']]
        assert mine in archived
        listed = http.get(P + '/assignments', headers=admin, params={'robot_id': rid}).json()['items']
        assert [a['id'] for a in listed] == [assignment_id]
        users = {u['username'] for u in http.get(P + '/users', headers=admin).json()['items']}
        assert 'three' in users
        evidence('8 재기동 뒤 API', [{'robot': summary['name'], 'owner': summary['owner']['display_name'],
                                   'default_gait': summary['default_gait'], 'archived': archived,
                                   'assignments': [a['status'] for a in listed], 'has_three': 'three' in users}])
        # 재기동 뒤 조종 버튼: 담당 one 은 요청 없이 (none), 남 two 는 요청 (request).
        two = auth(http, 'two')
        assert http.get(P + '/robots/' + rid, headers=one).json()['lease_actions'] == 'none'
        assert http.get(P + '/robots/' + rid, headers=two).json()['lease_actions'] == 'request'
        # 재기동 뒤에도 권한은 그대로.
        assert http.patch(P + '/robots/' + rid, headers=one, json={'owner_user_id': str(seeded['users']['two'])}).status_code == 403
    app.state.engine.dispose()


def test_a9_sim_owner_edits_and_admin_transfers(simulation_context, seeded):
    """시뮬 · 데모: 담당 운영자가 이름 · 걷기 · 상한 · 연결 끊기 · 보관, 담당 바꾸기 · 데모 여부는 총괄만."""
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context, 'one')
    assert result.status_code == 201, result.text
    urls = seeded['urls']
    # 웹 쿠키 세션은 하나라 부를 때마다 그 사람으로 다시 로그인한다.
    one, two, admin = (lambda: csrf(client, 'one')), (lambda: csrf(client, 'two')), (lambda: csrf(client, 'admin'))
    saved = client.patch(f'{P}/robots/{rid}', headers=one(), json={'name': 'K-A9', 'default_gait': 'classic',
                                                                'max_speed_mps': 0.6})
    assert saved.status_code == 200, saved.text
    assert client.patch(f'{P}/robots/{rid}', headers=two(), json={'name': '남'}).status_code == 403
    assert client.patch(f'{P}/robots/{rid}', headers=one(), json={'demo': True}).status_code == 403
    rows = query(urls, 'S1 시뮬 담당 설정', ROBOT, rid=rid)
    assert rows[0]['name'] == 'K-A9' and rows[0]['default_gait'] == 'classic' and rows[0]['max_speed_mps'] == 0.6
    # 담당 바꾸기: 운영자 403, 총괄 200 (시뮬 관리자 기억도 같게).
    two_id = str(seeded['users']['two'])
    assert client.patch(f'{P}/robots/{rid}', headers=one(), json={'owner_user_id': two_id}).status_code == 403
    assert query(urls, 'S2a 운영자 담당 바꾸기 거절', ROBOT, rid=rid)[0]['owner'] == 'one'
    moved = client.patch(f'{P}/robots/{rid}', headers=admin(), json={'owner_user_id': two_id})
    assert moved.status_code == 200, moved.text
    assert query(urls, 'S2b 총괄 담당 바꾸기', ROBOT, rid=rid)[0]['owner'] == 'two' and manager_owner(sim, rid) == two_id
    # 새 담당이 연결 끊기 · 다시 연결 · 보관.
    assert client.delete(f'{P}/robots/{rid}/connection', headers=one()).status_code == 403
    assert client.delete(f'{P}/robots/{rid}/connection', headers=two()).status_code == 204
    assert query(urls, 'S3 시뮬 연결 끊기', ROBOT, rid=rid)[0]['disconnected'] is True
    assert client.post(f'{P}/robots/{rid}/connection', headers=two()).status_code == 204
    assert query(urls, 'S4 시뮬 다시 연결', ROBOT, rid=rid)[0]['disconnected'] is False
    gone = client.delete(f'{P}/robots/{rid}', headers=two())
    assert gone.status_code == 204, gone.text
    assert query(urls, 'S5 시뮬 보관', ROBOT, rid=rid)[0]['archived'] is True
    assert rid not in sim.app.state.manager.robots
    # 보관은 되돌릴 수 있다 (되살리면 쉬는 슬롯).
    back = client.post(f'{P}/robots/{rid}/restore', headers=admin())
    assert back.status_code == 200, back.text
    assert query(urls, 'S6 시뮬 되살리기', ROBOT, rid=rid)[0]['archived'] is False


def test_a9_owner_change_moves_control_to_new_owner(trial, seeded):
    """담당 바꾸기 (총괄) 뒤: 새 담당은 요청 없이 조종 시작, 옛 담당은 요청해야 한다 (팀장 18:31 · D11)."""
    rid = str(seeded['robots']['mine'])
    one, two, admin = app_token(trial), app_token(trial, 'two'), app_token(trial, 'admin')
    urls = seeded['urls']
    assert trial.patch(P + '/robots/' + rid, headers=one, json={'owner_user_id': str(seeded['users']['two'])}).status_code == 403
    moved = trial.patch(P + '/robots/' + rid, headers=admin, json={'owner_user_id': str(seeded['users']['two'])})
    assert moved.status_code == 200, moved.text
    assert query(urls, 'C1 총괄 담당 바꾸기 one → two', ROBOT, rid=rid)[0]['owner'] == 'two'
    assert trial.get(P + '/robots/' + rid, headers=two).json()['lease_actions'] == 'none'
    assert trial.get(P + '/robots/' + rid, headers=one).json()['lease_actions'] == 'request'
    with trial.websocket_connect(P + '/agent/ws', headers={'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, one) as old_ws, screen(trial, two) as new_ws, screen(trial, admin) as boss:
            denied = reply(old_ws, send(old_ws, 'lease.take', rid))
            assert not denied['ok'] and denied['error']['code'] == 'LEASE_REQUEST_REQUIRED', denied
            evidence('C2 옛 담당 one 조종 시작', [{'ok': denied['ok'], 'code': denied['error']['code']}])
            # 옛 담당의 요청은 새 담당이 아니라 총괄에게 간다 (팀장 18:04 · A4). 총괄이 거절하면 요청자에게 결과.
            assert reply(old_ws, send(old_ws, 'lease.request', rid))['ok']
            asked = receive(boss, 'lease.requested')
            assert asked['route'] == 'ADMIN'
            no = reply(new_ws, send(new_ws, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
            assert no['error']['code'] == 'LEASE_NOT_APPROVER'
            assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=False))['ok']
            assert receive(old_ws, 'lease.result')['result'] == 'DECLINED'
            evidence('C2b 옛 담당 요청 → 총괄', [{'route': asked['route'], 'new_owner_answer': no['error']['code'],
                                              'admin_decline': 'DECLINED'}])
        with screen(trial, two) as ws:
            lease = take(ws, ag, rid)
            holder = trial.app.state.realtime.arbiter.robot(rid).holder
            assert lease is not None and holder.actor.user == str(seeded['users']['two'])
            evidence('C3 새 담당 two 조종 시작', [{'ok': True, 'holder': 'two'}])


def test_a9_sim_owner_change_rechecks_admin_role_after_manager_call(simulation_context, seeded):
    """Codex A9 P1: 시뮬 관리자를 부르는 사이 총괄이 운영자로 내려가면, 그 사람이 이 로봇 담당이어도 담당 바꾸기를 쓰지 않는다."""
    from sqlalchemy import update
    from apps.server.fh_server.models import Robot as RobotRow, User
    from .test_sim_robot_admin import wrap_relay
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'admin')[0].status_code == 201  # 띄운 총괄이 담당
    admin_id = seeded['users']['admin']

    def demote(real, method, path, body):
        out = real(method, path, body)
        if method == 'PATCH' and body['owner_id'] == str(seeded['users']['two']):
            engine = create_engine(seeded['urls']['app'])
            with engine.begin() as conn:
                conn.execute(update(User).where(User.id == admin_id).values(role='OPERATOR'))
            engine.dispose()
        return out
    undo = wrap_relay(client, demote)
    try:
        refused = client.patch(f'{P}/robots/{rid}', headers=csrf(client, 'admin'),
                               json={'owner_user_id': str(seeded['users']['two'])})
    finally:
        undo()
    assert refused.status_code == 403, refused.text
    assert manager_owner(sim, rid) == str(admin_id)
    engine = create_engine(seeded['urls']['migrate'])
    with engine.connect() as conn:
        assert conn.execute(text('SELECT owner_user_id FROM robots WHERE id = :r'), {'r': rid}).scalar() == admin_id
    engine.dispose()
