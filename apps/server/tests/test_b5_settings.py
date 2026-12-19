import hashlib
"""설정 탭 B5 (12/02): 시뮬 기본 보행 정책 · 시스템 판과 앱 설치 파일 · 실기 로봇 펌웨어."""
import json
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy import create_engine, update
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Robot
from apps.server.fh_server.schedule import GAIT_TABLE_UNMEASURED
from .test_maps import P, auth, maps  # noqa: F401  (maps 는 fixture)
from .test_robot_admin import WAIT
from .test_schedule import scenario, slot


def set_sim(seeded, rid, value=True):
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        db.execute(update(Robot).where(Robot.id == rid).values(simulation=value))
        db.commit()
    engine.dispose()


def test_sim_default_gait_setting_default_patch_and_validation(maps):
    http, admin, _ = maps
    assert http.get(P + '/org/settings', headers=admin).json()['sim_default_gait'] == 'start'  # 팀장 12/02 기본 운행 모드 START
    done = http.patch(P + '/org/settings', headers=admin, json={'sim_default_gait': 'sport'})
    assert done.status_code == 200 and done.json()['sim_default_gait'] == 'sport'
    assert http.patch(P + '/org/settings', headers=admin, json={'sim_default_gait': 'run'}).status_code == 400
    assert http.patch(P + '/org/settings', headers=admin, json={'sim_default_gait': None}).status_code == 400
    assert http.patch(P + '/org/settings', headers=auth(http, 'one'), json={'sim_default_gait': 'classic'}).status_code == 403


def test_sim_robot_without_default_walks_the_org_policy_real_robot_does_not(maps, seeded):
    http, admin, _ = maps
    value = scenario(http, admin, points=((.1, .1), (1.3, 1.7)), steps=(WAIT, WAIT))
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    assert http.patch(P + '/org/settings', headers=admin, json={'sim_default_gait': 'sport'}).status_code == 200
    body = {'scenario_id': value['id'], 'robot_id': str(theirs), 'start': '2026-12-04T03:00:00Z'}
    real = http.post(P + '/estimates', headers=admin, json=body)
    assert real.status_code == 200, real.text  # real robot: org sim policy never applies, START instead
    assert abs(real.json()['walk_s'] - 4.0) < 1e-9  # start 0.5 m/s · 2.0 m
    set_sim(seeded, theirs)
    sim = http.post(P + '/estimates', headers=admin, json=body)
    assert sim.status_code == 200, sim.text
    assert abs(sim.json()['walk_s'] - 2.5) < 1e-9  # sport 0.8 m/s · 2.0 m
    set_sim(seeded, mine)
    made = slot(http, admin, mine, '2026-12-04T00:00:00Z', '2026-12-04T00:10:00Z', value)
    assert made.status_code == 201, made.text
    assert (made.json()['gait'], made.json()['gait_chosen']) == ('sport', False)   # 칸은 비워 두고 시작 때 정한다 · 응답은 지금 값 (팀장 12/04 04:23)
    mine_body = {**body, 'robot_id': str(mine)}
    assert abs(http.post(P + '/estimates', headers=admin, json=mine_body).json()['walk_s'] - 2.5) < 1e-9  # 조직 정책 sport
    # 로봇 기본 걷기가 있으면 그것이 먼저.
    assert http.patch(P + '/robots/' + str(mine), headers=admin, json={'default_gait': 'classic'}).status_code == 200
    later = http.post(P + '/estimates', headers=admin, json=mine_body)
    assert abs(later.json()['walk_s'] - 2.0 / GAIT_TABLE_UNMEASURED['classic']['speed_mps']) < 1e-9


def test_system_info_versions_and_app_downloads(maps, seeded):
    http, admin, _ = maps
    root = Path(http.app.state.realtime.settings.files_root)
    info = http.get(P + '/system/info', headers=auth(http, 'one'))
    assert info.status_code == 200, info.text
    body = info.json()
    assert body['server_version'] and len(body['server_version']) == 40  # S29 12/05: git 작업 사본에서도 늘 보임
    assert {a['kind']: a['available'] for a in body['apps']} == {'mobile': False, 'pc': False, 'agent': False}
    assert all(r['seen_at'] is None for r in body['robots'])
    assert http.get(P + '/system/apps/mobile', headers=admin).status_code == 404
    assert http.post(P + '/system/apps/mobile/link', headers=admin).status_code == 404
    folder = root / 'apps' / 'mobile'
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'foothold-old.apk').write_bytes(b'old')
    (folder / 'foothold-1.4.2.apk').write_bytes(b'apk bytes')
    (folder / 'manifest.json').write_text(json.dumps({'version': '1.4.2', 'filename': 'foothold-1.4.2.apk'}))
    rid = str(seeded['robots']['mine'])
    http.app.state.realtime.agent_versions[rid] = {'robot_model': 'Go2 EDU', 'firmware': '1.1.7',
                                                   'agent_version': '0.9.3', 'seen_at': '2026-12-02T06:20:00Z'}
    body = http.get(P + '/system/info', headers=admin).json()
    mobile = next(a for a in body['apps'] if a['kind'] == 'mobile')
    assert mobile == {**mobile, 'available': True, 'version': '1.4.2', 'filename': 'foothold-1.4.2.apk', 'size': 9}
    row = next(r for r in body['robots'] if r['robot_id'] == rid)
    assert row['firmware'] == '1.1.7' and row['agent_version'] == '0.9.3' and row['robot_model'] == 'Go2 EDU'
    got = http.get(P + '/system/apps/mobile', headers=admin)
    assert got.status_code == 200 and got.content == b'apk bytes'
    assert got.headers['content-type'] == 'application/vnd.android.package-archive'
    link = http.post(P + '/system/apps/mobile/link', headers=admin)
    assert link.status_code == 200, link.text
    url = link.json()['url']
    anonymous = http.get(url)  # QR on a phone: no session
    assert anonymous.status_code == 200 and anonymous.content == b'apk bytes'
    assert http.get(url[:-4] + 'beef').status_code == 404
    assert http.get(url.replace('/mobile/', '/pc/')).status_code == 404
    assert http.get(P + '/system/apps/mobile').status_code == 401


def test_agent_bundle_needs_login_and_has_no_anonymous_link(maps, seeded):
    """12/04 설정 > 시스템 「로봇 에이전트 · Jetson」: 묶음 · 안내는 로그인한 사용자만. sha256 은 SHA256SUMS 에서."""
    http, admin, _ = maps
    root = Path(http.app.state.realtime.settings.files_root)
    assert http.get(P + '/system/apps/agent/guide', headers=admin).status_code == 404
    folder = root / 'apps' / 'agent'
    folder.mkdir(parents=True, exist_ok=True)
    name = 'foothold-jetson-aarch64-cp310.tar.gz'
    (folder / name).write_bytes(b'bundle bytes')
    digest = hashlib.sha256(b'bundle bytes').hexdigest()
    (folder / 'SHA256SUMS').write_text(f'{digest}  {name}\n')
    (folder / 'INSTALL-KO.md').write_text('# 설치\n', encoding='utf-8')
    agent = next(a for a in http.get(P + '/system/info', headers=admin).json()['apps'] if a['kind'] == 'agent')
    assert agent == {**agent, 'available': True, 'filename': name, 'size': 12, 'sha256': digest, 'guide': True}
    got = http.get(P + '/system/apps/agent', headers=admin)
    assert got.status_code == 200 and hashlib.sha256(got.content).hexdigest() == digest
    guide = http.get(P + '/system/apps/agent/guide', headers=admin)
    assert guide.status_code == 200 and guide.text == '# 설치\n'
    assert http.get(P + '/system/apps/agent').status_code == 401
    assert http.get(P + '/system/apps/agent/guide').status_code == 401
    assert http.post(P + '/system/apps/agent/link', headers=admin).status_code == 404


def test_robot_link_fields_real_only_from_hello_then_stored_seen(maps, seeded):
    """B2.3 로봇 설정 「연결」: 실기 상세 · 목록에 에이전트 판 · 마지막 연결 · 마지막 SSID (SSID 는 에이전트가 안 보내 늘 null)."""
    http, admin, _ = maps
    rid = str(seeded['robots']['mine'])
    pick = lambda: {k: v for k, v in http.get(P + '/robots/' + rid, headers=admin).json().items()
                    if k in ('agent_version', 'agent_seen_at', 'last_ssid')}
    listed = lambda: next({k: v for k, v in r.items() if k in ('agent_version', 'agent_seen_at', 'last_ssid')}
                          for r in http.get(P + '/robots', headers=admin).json()['items'] if r['id'] == rid)
    assert pick() == {'agent_version': None, 'agent_seen_at': None, 'last_ssid': None}  # 연결한 적 없음
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        db.execute(update(Robot).where(Robot.id == rid).values(last_seen_at='2026-12-01T11:52:00Z'))
        db.commit()
    engine.dispose()
    assert pick() == {'agent_version': None, 'agent_seen_at': '2026-12-01T11:52:00Z', 'last_ssid': None}  # 서버 재시작 뒤: 저장 시각만
    http.app.state.realtime.agent_versions[rid] = {'robot_model': 'Go2 EDU', 'firmware': '1.1.7',
                                                   'agent_version': '1.4', 'seen_at': '2026-12-02T06:20:00Z'}
    want = {'agent_version': '1.4', 'agent_seen_at': '2026-12-02T06:20:00Z', 'last_ssid': None}
    assert pick() == want and listed() == want
    set_sim(seeded, rid)  # 시뮬 · 데모는 이 칸을 쓰지 않음
    assert pick() == {'agent_version': None, 'agent_seen_at': None, 'last_ssid': None}


def test_demo_robot_link_from_demo_data_plain_sim_and_real_untouched(maps, seeded):
    """PUBLIC-GAP 12/07 A2 · A4: 데모 로봇만 서버 데모 자료 (demo_org.DEMO_LINK) 로 망 이름 · 신호 · 판. 순수 시뮬 · 실기는 지어내지 않음."""
    http, admin, _ = maps
    rid = str(seeded['robots']['mine'])
    keys = ('agent_version', 'last_ssid', 'wifi_signal')
    pick = lambda: {k: http.get(P + '/robots/' + rid, headers=admin).json().get(k) for k in keys}
    listed = lambda: next({k: r.get(k) for k in keys} for r in http.get(P + '/robots', headers=admin).json()['items'] if r['id'] == rid)
    assert pick() == {'agent_version': None, 'last_ssid': None, 'wifi_signal': None}  # 실기: 에이전트가 안 보냄
    set_sim(seeded, rid)
    assert pick() == {'agent_version': None, 'last_ssid': None, 'wifi_signal': None}  # 순수 시뮬
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        db.execute(update(Robot).where(Robot.id == rid).values(demo=True))
        db.commit()
    engine.dispose()
    want = {'agent_version': '1.4', 'last_ssid': 'FACTORY-5G', 'wifi_signal': 'GOOD'}
    assert pick() == want and listed() == want


def test_agent_install_one_line_key_is_ten_minutes_and_one_use(maps, seeded, monkeypatch):
    """12/04 16:24 팀장 「설치 명령 복사」: 로그인한 사람만 열쇠를 받고, 열쇠 없이 · 지난 열쇠 · 쓴 열쇠는 401."""
    from fh_server import system_info
    http, admin, _ = maps
    root = Path(http.app.state.realtime.settings.files_root)
    assert http.post(P + '/system/apps/agent/install', headers=admin).status_code == 404  # 묶음이 없으면 열쇠도 없음
    folder = root / 'apps' / 'agent'
    folder.mkdir(parents=True, exist_ok=True)
    name = 'foothold-jetson-aarch64-cp310.tar.gz'
    (folder / name).write_bytes(b'bundle bytes')
    digest = hashlib.sha256(b'bundle bytes').hexdigest()
    (folder / 'SHA256SUMS').write_text(f'{digest}  {name}\n')
    assert http.post(P + '/system/apps/agent/install').status_code == 401  # 로그인 없이
    got = http.post(P + '/system/apps/agent/install', headers=admin)
    assert got.status_code == 200 and got.headers['cache-control'] == 'private, no-store'
    url = got.json()['url']
    assert url.startswith(P + '/system/apps/agent/i/')
    script = http.get(url)
    assert script.status_code == 200 and f"SHA='{digest}'" in script.text and f"NAME='{name}'" in script.text
    assert http.get(url).status_code == 200  # 스크립트를 다시 받아도 열쇠는 아직 살아 있음
    bundle = http.get(url + '/bundle')
    assert bundle.status_code == 200 and bundle.content == b'bundle bytes'
    assert http.get(url + '/bundle').status_code == 401  # 쓴 열쇠
    assert http.get(url).status_code == 401
    assert http.get(P + '/system/apps/agent/i/').status_code == 401  # 열쇠 없이
    assert http.get(P + '/system/apps/agent/i').status_code == 401
    assert http.get(P + '/system/apps/agent/i/made-up-key/bundle').status_code == 401
    late = http.post(P + '/system/apps/agent/install', headers=admin).json()['url']
    now = system_info.time.time()
    monkeypatch.setattr(system_info.time, 'time', lambda: now + system_info.INSTALL_S + 1)
    assert http.get(late).status_code == 401 and http.get(late + '/bundle').status_code == 401  # 지난 열쇠


def test_install_is_registration_ticket_claim_once_and_expiry(maps, seeded, monkeypatch):
    """팀장 12/04 19:10 「설치 = 등록」: 설치 열쇠 → 1 회용 등록 표 → 로봇 claim → 낸 사람 이름으로 등록 · poll 로 토큰.
    표는 열쇠당 하나, 한 번 쓰면 끝, 지나면 거절, 원문은 서버에 남지 않는다."""
    from fh_server import system_info
    from fh_server.models import Event
    http, admin, _ = maps
    root = Path(http.app.state.realtime.settings.files_root)
    folder = root / 'apps' / 'agent'
    folder.mkdir(parents=True, exist_ok=True)
    name = 'foothold-jetson-aarch64-cp310.tar.gz'
    (folder / name).write_bytes(b'bundle bytes')
    (folder / 'SHA256SUMS').write_text(f'{hashlib.sha256(b"bundle bytes").hexdigest()}  {name}\n')
    url = http.post(P + '/system/apps/agent/install', headers=admin).json()['url']
    script = http.get(url).text
    assert '/ticket' in script and 'enroll-ticket' in script and 'echo "$TICKET"' not in script
    got = http.post(url + '/ticket')
    assert got.status_code == 200 and got.headers['cache-control'] == 'no-store'
    ticket = got.text
    assert len(ticket) == 32
    assert http.post(url + '/ticket').status_code == 401  # 열쇠당 표 하나
    assert ticket not in repr(system_info._enroll_tickets)  # 원문 저장 안 함
    assert http.get(url + '/bundle').status_code == 200  # 표를 받아도 설치 묶음은 그대로

    claim = lambda t, serial='4321-9876': http.post(P + '/pairing/install/claim', json={'ticket': t, 'robot_serial': serial})
    bad = claim('x' * 32)
    assert bad.status_code == 404
    done = claim(ticket)
    assert done.status_code == 200, done.text
    body = done.json()
    assert set(body) == {'pairing_id', 'expires_at', 'poll_secret'}
    assert claim(ticket).status_code == 404  # 재사용 거절
    paired = http.post(P + f"/pairing/{body['pairing_id']}/poll", json={'poll_secret': body['poll_secret']}).json()
    assert paired['agent_token'] and paired['robot_id']
    robot = http.get(P + '/robots/' + paired['robot_id'], headers=admin).json()
    assert robot['name'] == 'Go2-9876'
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        ev = db.query(Event).filter(Event.robot_id == paired['robot_id'], Event.code == 'ROBOT_CREATED').one()
        assert ev.data['via'] == 'INSTALL' and ev.user_id is not None
        assert ticket not in json.dumps(ev.data)
    engine.dispose()

    # 만료: 표를 받고 TICKET_S 가 지나면 거절
    late = http.post(P + '/system/apps/agent/install', headers=admin).json()['url']
    old = http.post(late + '/ticket').text
    now = system_info.time.time()
    monkeypatch.setattr(system_info.time, 'time', lambda: now + system_info.TICKET_S + 1)
    assert claim(old, '4321-1111').status_code == 404


def test_install_claim_mac_placeholder_serial_twin_becomes_new_robot(maps, seeded):
    """12/04 19:48 실기: 조선대 EDU 와 Go2 X 가 같은 MAC 대체 serial (0xFFFF7F1D-…). 표로 등록하면 기존 로봇 이름을
    가져와 이름 겹침 409 가 났다. 새 로봇으로 등록되고 기존 로봇의 이름 · 토큰은 그대로여야 한다."""
    http, admin, _ = maps
    root = Path(http.app.state.realtime.settings.files_root)
    folder = root / 'apps' / 'agent'
    folder.mkdir(parents=True, exist_ok=True)
    name = 'foothold-jetson-aarch64-cp310.tar.gz'
    (folder / name).write_bytes(b'bundle bytes')
    (folder / 'SHA256SUMS').write_text(f'{hashlib.sha256(b"bundle bytes").hexdigest()}  {name}\n')
    serial = '4294934045-1969288585'

    def enroll():
        url = http.post(P + '/system/apps/agent/install', headers=admin).json()['url']
        ticket = http.post(url + '/ticket').text
        got = http.post(P + '/pairing/install/claim', json={'ticket': ticket, 'robot_serial': serial})
        assert got.status_code == 200, got.text
        body = got.json()
        return http.post(P + f"/pairing/{body['pairing_id']}/poll", json={'poll_secret': body['poll_secret']}).json()
    first = enroll()
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        db.execute(update(Robot).where(Robot.id == first['robot_id']).values(name='Go2 X'))
        db.commit()
        before = db.get(Robot, first['robot_id']).agent_token_hash
    second = enroll()
    third = enroll()
    assert len({first['robot_id'], second['robot_id'], third['robot_id']}) == 3
    with Session(engine) as db:
        kept = db.get(Robot, first['robot_id'])
        assert kept.name == 'Go2 X' and kept.agent_token_hash == before
        names = {db.get(Robot, r['robot_id']).name for r in (second, third)}
        assert 'Go2-8585' in names and len(names) == 2
    engine.dispose()


def test_server_version_from_commit_file_else_git_else_none(tmp_path):
    """S29 (12/05): 묶음은 COMMIT 파일, git 작업 사본은 HEAD, 둘 다 없으면 None (화면 「받기 전」)."""
    import subprocess
    from apps.server.fh_server.system_info import server_version
    bundle = tmp_path / 'bundle'
    bundle.mkdir()
    (bundle / 'COMMIT').write_text('a' * 40 + '\n')
    assert server_version(bundle) == 'a' * 40
    bare = tmp_path / 'bare'
    bare.mkdir()
    assert server_version(bare) is None
    repo = tmp_path / 'repo'
    repo.mkdir()
    git = ['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@t']
    subprocess.run([*git, 'init', '-q'], check=True)
    subprocess.run([*git, 'commit', '-q', '--allow-empty', '-m', 'x'], check=True)
    head = subprocess.run([*git, 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()
    assert server_version(repo) == head
