from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from apps.server.fh_server.models import Base
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
import pytest

from .conftest import CONFIG
from .postgres import temporary_postgres


def test_demo_org_names_keep_identities_and_skip_other_organizations(monkeypatch):
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'a12_web_push')
            with engine.begin() as conn:
                org, unrelated = conn.scalars(text(
                    "INSERT INTO organizations(name) VALUES ('로컬 개발 조직'), ('로컬 개발 조직') RETURNING id"
                )).all()
                insert_user = text("""
                    INSERT INTO users(org_id, username, display_name, role, password_hash)
                    VALUES (:org, :login, :name, :role, 'test-hash') RETURNING id
                """)
                users = [
                    conn.scalar(insert_user, {'org': tenant, 'login': login, 'name': name, 'role': role})
                    for tenant, login, name, role in (
                        (org, 'demo-a', '나', 'ORG_ADMIN'),
                        (org, 'demo-b', '로컬 총괄', 'ORG_ADMIN'),
                        (org, 'demo-c', '운영자 A', 'OPERATOR'),
                        (unrelated, 'unrelated-a', '운영자 A', 'OPERATOR'),
                    )
                ]
                robot = conn.scalar(text("""
                    INSERT INTO robots(org_id, name, model, agent_token_hash, owner_user_id)
                    VALUES (:org, 'K-03', 'unitree_go2', decode('00','hex'), :owner) RETURNING id
                """), {'org': org, 'owner': users[2]})
            for revision, company, expected in (
                ('0051', '한결현장운영', ['정하윤', '정하윤 · 시험', '김도윤', '운영자 A']),
                ('a12_web_push', '로컬 개발 조직', ['나', '로컬 총괄', '운영자 A', '운영자 A']),
                ('0051', '한결현장운영', ['정하윤', '정하윤 · 시험', '김도윤', '운영자 A']),
            ):
                current = command.downgrade if revision == 'a12_web_push' else command.upgrade
                current(config, revision)
                with engine.connect() as conn:
                    assert conn.scalar(text('SELECT name FROM organizations WHERE id=:id'), {'id': org}) == company
                    assert conn.scalar(text('SELECT name FROM organizations WHERE id=:id'),
                                       {'id': unrelated}) == '로컬 개발 조직'
                    rows = conn.execute(text("""
                        SELECT display_name, username, password_hash, locked, archived_at
                        FROM users WHERE id = ANY(:ids)
                        ORDER BY array_position(CAST(:ids AS uuid[]), id)
                    """), {'ids': users}).all()
                    assert [row.display_name for row in rows] == expected
                    assert [row.username for row in rows] == ['demo-a', 'demo-b', 'demo-c', 'unrelated-a']
                    assert all(tuple(row[2:]) == ('test-hash', False, None) for row in rows)
                    assert conn.scalar(text('SELECT owner_user_id FROM robots WHERE id=:id'),
                                       {'id': robot}) == users[2]
        finally:
            engine.dispose()


def test_pairing_upgrade_preserves_legacy_robot_token_and_downgrade(monkeypatch):
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, '0021')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('synthetic pairing migration') RETURNING id"))
                rid = conn.scalar(text("""INSERT INTO robots(org_id,name,model,agent_token_hash)
                    VALUES (:org,'legacy','unitree_go2',decode('001122','hex')) RETURNING id"""), {'org': org})
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                legacy = conn.execute(text('SELECT name,agent_token_hash,serial,field_approval_expires_at FROM robots WHERE id=:id'), {'id': rid}).one()
                assert tuple(legacy) == ('legacy', bytes.fromhex('001122'), None, None)
                assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
            command.downgrade(config, '0021')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT agent_token_hash FROM robots WHERE id=:id'), {'id': rid}) == bytes.fromhex('001122')
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
        finally:
            engine.dispose()


def test_alembic_upgrade_downgrade_upgrade(monkeypatch):
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, '0001')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('시험 조직') RETURNING id"))
                user = conn.scalar(text("""INSERT INTO users(org_id, username, display_name, role, password_hash)
                    VALUES (:org, 'fake', '시험', 'OPERATOR', 'fake-test-hash') RETURNING id"""), {'org': org})
                conn.execute(text("""INSERT INTO sessions(org_id, user_id, token_hash, client, device_label, expires_at)
                    VALUES (:org, :user, decode('00', 'hex'), 'web', '', now() + interval '1 day')"""),
                    {'org': org, 'user': user})
            command.upgrade(config, 'head')
            command.downgrade(config, '0014')
            tables = set(inspect(engine).get_table_names())
            assert 'assignments' not in tables and 'idempotency_receipts' not in tables
            assert 'phone_passes' in tables
            assert {'simulation', 'sim_generation', 'sim_state'} <= {
                column['name'] for column in inspect(engine).get_columns('robots')}
            command.upgrade(config, '0015')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == '0015'
                assert conn.scalar(text('SELECT retired_refresh_hashes FROM sessions')) == []
            command.downgrade(config, '0002')
            assert 'auth_rate_windows' not in inspect(engine).get_table_names()
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT count(*) FROM sessions')) == 1
                assert conn.scalar(text('SELECT retired_refresh_hashes FROM sessions')) == []
            command.upgrade(config, 'head')
            command.downgrade(config, '0001')
            assert 'retired_refresh_hashes' not in {c['name'] for c in inspect(engine).get_columns('sessions')}
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT count(*) FROM sessions')) == 1
            command.upgrade(config, 'head')
            expected = {'organizations', 'users', 'sessions', 'robots', 'events', 'auth_rate_windows', 'lease_log', 'robot_devices', 'notifications', 'sites', 'buildings', 'floors', 'uploads', 'map_versions', 'floor_connectors', 'approvals', 'missions', 'mission_versions', 'scenarios', 'scenario_versions', 'assignments', 'idempotency_receipts', 'phone_passes', 'phone_revocations', 'phone_revocation_batches', 'phone_pass_denials', 'alembic_version', 'runs', 'run_steps', 'run_reports', 'run_report_rejections', 'agent_plan_maps', 'photos', 'pairings', 'pairing_rates', 'pairing_offers', 'file_deletions', 'terrains', 'mapping_sessions'}
            expected.add('mapping_tiles')
            expected.update({'mapping_voxel_states', 'mapping_voxels'})
            expected.add('schedule_slots')
            expected.update({'push_subscriptions', 'push_deliveries'})
            expected.add('mission_reports')
            assert set(inspect(engine).get_table_names()) == expected
            command.downgrade(config, 'base')
            assert set(inspect(engine).get_table_names()) == {'alembic_version'}
            command.upgrade(config, 'head')
            assert set(inspect(engine).get_table_names()) == expected
            with engine.connect() as conn:
                assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
                assert conn.scalar(text("SELECT has_table_privilege('fh_app', 'events', 'INSERT')"))
                assert not conn.scalar(text("SELECT has_table_privilege('fh_app', 'events', 'UPDATE')"))
                assert not conn.scalar(text("SELECT has_table_privilege('fh_app', 'events', 'DELETE')"))
            print('alembic upgrade head -> downgrade base -> upgrade head: PASS')
        finally:
            engine.dispose()


def test_reused_archived_name_rejects_downgrade_atomically(monkeypatch):
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'head')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('reuse regression') RETURNING id"))
                conn.execute(text("""INSERT INTO robots(org_id, name, model, agent_token_hash, archived_at)
                    VALUES (:org, 'reused', 'unitree_go2', decode('00', 'hex'), now()),
                           (:org, 'reused', 'unitree_go2', decode('01', 'hex'), NULL)"""), {'org': org})
                before = conn.execute(text('SELECT id, name, archived_at FROM robots ORDER BY id')).all()
            with pytest.raises(IntegrityError):
                command.downgrade(config, '0006')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == ScriptDirectory.from_config(config).get_current_head()
                assert conn.execute(text('SELECT id, name, archived_at FROM robots ORDER BY id')).all() == before
                assert conn.scalar(text("SELECT to_regclass('robots_active_org_name')")) == 'robots_active_org_name'
                assert conn.scalar(text("SELECT count(*) FROM pg_constraint WHERE conname='robots_org_id_name_key'")) == 0
            with engine.begin() as conn:
                conn.execute(text("UPDATE robots SET name='reconciled archive' WHERE archived_at IS NOT NULL"))
            command.downgrade(config, '0006')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == '0006'
                assert conn.scalar(text("SELECT to_regclass('robots_active_org_name')")) is None
                assert conn.scalar(text("SELECT count(*) FROM pg_constraint WHERE conname='robots_org_id_name_key'")) == 1
                assert conn.scalar(text('SELECT count(*) FROM robots')) == 2
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
                assert conn.scalar(text('SELECT count(*) FROM robots')) == 2
        finally:
            engine.dispose()


def test_approval_grants_and_notification_kind_migrate_round_trip(monkeypatch):
    import json
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, '0010')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('approval migration') RETURNING id"))
                for name, prefs in [('old', {'APPROVAL_RESULT': False, 'LINK_LOST': True}),
                                    ('both', {'APPROVAL_RESULT': False, 'APPROVAL_DECIDED': True})]:
                    user = conn.scalar(text("""INSERT INTO users(org_id,username,display_name,role,password_hash,notify_prefs)
                        VALUES (:org,:name,:name,'OPERATOR','synthetic',CAST(:prefs AS jsonb)) RETURNING id"""),
                        {'org': org, 'name': name, 'prefs': json.dumps(prefs)})
                    conn.execute(text("""INSERT INTO notifications(org_id,user_id,kind,title,body,link)
                        VALUES (:org,:user,'APPROVAL_RESULT','synthetic','synthetic','#/approvals')"""),
                        {'org': org, 'user': user})
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert not conn.scalar(text("SELECT has_table_privilege('fh_app','approvals','UPDATE')"))
                for column in ('status', 'decider_id', 'decided_at', 'decision_comment'):
                    assert conn.scalar(text("SELECT has_column_privilege('fh_app','approvals',:column,'UPDATE')"), {'column': column})
                for column in ('org_id', 'kind', 'target_id', 'base_ref_id', 'requester_id', 'reason', 'created_at'):
                    assert not conn.scalar(text("SELECT has_column_privilege('fh_app','approvals',:column,'UPDATE')"), {'column': column})
                assert set(conn.scalars(text('SELECT kind FROM notifications'))) == {'APPROVAL_DECIDED'}
                prefs = dict(conn.execute(text('SELECT username,notify_prefs FROM users')).all())
                assert prefs['old'] == {'APPROVAL_DECIDED': False, 'LINK_LOST': True}
                assert prefs['both'] == {'APPROVAL_DECIDED': True}
            command.downgrade(config, '0010')
            with engine.connect() as conn:
                assert conn.scalar(text("SELECT has_table_privilege('fh_app','approvals','UPDATE')"))
                assert set(conn.scalars(text('SELECT kind FROM notifications'))) == {'APPROVAL_RESULT'}
                prefs = dict(conn.execute(text('SELECT username,notify_prefs FROM users')).all())
                assert prefs['old'] == {'APPROVAL_RESULT': False, 'LINK_LOST': True}
                assert prefs['both'] == {'APPROVAL_RESULT': True}
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert not conn.scalar(text("SELECT has_table_privilege('fh_app','approvals','UPDATE')"))
                assert set(conn.scalars(text('SELECT kind FROM notifications'))) == {'APPROVAL_DECIDED'}
        finally:
            engine.dispose()


def test_mission_snapshot_and_parent_grants(migrated):
    engine = create_engine(migrated['app'])
    try:
        with engine.connect() as conn:
            for table in ('mission_versions', 'scenario_versions', 'missions', 'scenarios'):
                assert conn.scalar(text('SELECT has_table_privilege(current_user,:table,\'INSERT\')'), {'table': table})
                assert conn.scalar(text('SELECT has_table_privilege(current_user,:table,\'SELECT\')'), {'table': table})
                for operation in ('UPDATE', 'DELETE', 'TRUNCATE'):
                    assert not conn.scalar(text('SELECT has_table_privilege(current_user,:table,:op)'), {'table': table, 'op': operation})
                for column in conn.scalars(text('SELECT column_name FROM information_schema.columns WHERE table_schema=\'public\' AND table_name=:table'), {'table': table}):
                    allowed = table in ('missions', 'scenarios') and column in ('name', 'version', 'latest_version', 'archived_at')
                    assert conn.scalar(text('SELECT has_column_privilege(current_user,:table,:column,\'UPDATE\')'), {'table': table, 'column': column}) == allowed
    finally:
        engine.dispose()


def test_resource_archive_upgrade_preserves_rows_and_guarded_downgrade(monkeypatch):
    from sqlalchemy.exc import DBAPIError
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, '0020')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('archive migration') RETURNING id"))
                site = conn.scalar(text("INSERT INTO sites(id, org_id, name) VALUES (gen_random_uuid(), :org, 'synthetic') RETURNING id"), {'org': org})
                building = conn.scalar(text("INSERT INTO buildings(id, org_id, site_id, name) VALUES (gen_random_uuid(), :org, :site, 'synthetic') RETURNING id"), {'org': org, 'site': site})
                floor = conn.scalar(text("INSERT INTO floors(id, org_id, building_id, name, level) VALUES (gen_random_uuid(), :org, :building, 'synthetic', 1) RETURNING id"), {'org': org, 'building': building})
            command.upgrade(config, 'head')
            with engine.begin() as conn:
                # 0027 archives this unpaired SIM floor, retaining its identity.
                assert conn.scalar(text('SELECT count(*) FROM floors WHERE id=:floor AND archived_at IS NOT NULL'), {'floor': floor}) == 1
                conn.execute(text('UPDATE floors SET archived_at=now() WHERE id=:floor'), {'floor': floor})
            with pytest.raises(DBAPIError, match='Reconcile archived map resources'):
                command.downgrade(config, '0020')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == ScriptDirectory.from_config(config).get_current_head()
                assert conn.scalar(text('SELECT count(*) FROM floors WHERE id=:floor AND archived_at IS NOT NULL'), {'floor': floor}) == 1
            with engine.begin() as conn:
                conn.execute(text('UPDATE floors SET archived_at=NULL WHERE id=:floor'), {'floor': floor})
                conn.execute(text('UPDATE buildings SET archived_at=NULL WHERE id=:id'), {'id': building})
                conn.execute(text('UPDATE sites SET archived_at=NULL WHERE id=:id'), {'id': site})
            command.downgrade(config, '0020')
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
                assert conn.scalar(text('SELECT count(*) FROM floors WHERE id=:floor'), {'floor': floor}) == 1
        finally:
            engine.dispose()


def test_terrain_source_identity_blocks_downgrade_with_live_data(monkeypatch):
    from sqlalchemy.exc import DBAPIError
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'head')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('terrain migration') RETURNING id"))
                conn.execute(text("INSERT INTO terrains(id,org_id,spec,version) VALUES ('test',:org,'{}',1)"), {'org': org})
            with pytest.raises(DBAPIError, match='Retire terrain data before downgrade'):
                command.downgrade(config, '0024')
            with engine.begin() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == ScriptDirectory.from_config(config).get_current_head()
                assert conn.scalar(text('SELECT count(*) FROM terrains')) == 1
                conn.execute(text('DELETE FROM terrains'))
            command.downgrade(config, '0024')
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert compare_metadata(MigrationContext.configure(conn), Base.metadata) == []
        finally:
            engine.dispose()


def test_wifi_only_downgrade_keeps_rows_and_closes_wifi_only_offers(monkeypatch):
    """Unit 2 review N10: downgrade drops the column, never the rows; a wifi_only offer must not
    become a claimable registration offer."""
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'head')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('synthetic wifi') RETURNING id"))
                user = conn.scalar(text("""INSERT INTO users(org_id,username,display_name,role,password_hash)
                    VALUES (:o,'w','w','OPERATOR','x') RETURNING id"""), {'o': org})
                rid = conn.scalar(text("""INSERT INTO robots(org_id,name,model,agent_token_hash)
                    VALUES (:o,'r','unitree_go2',decode('00','hex')) RETURNING id"""), {'o': org})
                rows = {}
                for key, extra in [('only', "true, :r, NULL"), ('tool', "false, NULL, 'WIFI_TOOL_FAILED'")]:
                    rows[key] = conn.scalar(text(f"""INSERT INTO pairing_offers(id,org_id,created_by,code_hash,expires_at,state,
                        wifi_only,robot_id,wifi_reason) VALUES (gen_random_uuid(),:o,:u,decode(:h,'hex'),now()+interval '5 minutes',
                        'WAITING',{extra}) RETURNING id"""), {'o': org, 'u': user, 'r': rid, 'h': key.encode().hex()})
            command.downgrade(config, 'wifiqr_offer_wifi')
            with engine.connect() as conn:
                got = {r.id: (r.state, r.wifi_reason, r.robot_id) for r in conn.execute(text(
                    'SELECT id,state,wifi_reason,robot_id FROM pairing_offers'))}
            assert got[rows['only']] == ('EXPIRED', None, rid)
            assert got[rows['tool']] == ('WAITING', None, None)
            command.upgrade(config, 'head')
        finally:
            engine.dispose()


def test_sim_rehearsal_column_round_trip_archives_rehearsal_rows_on_downgrade(monkeypatch):
    """임시 예행 로봇 열 (sim_rehearsal_1203): 올리면 시뮬만 가질 수 있음 · 되돌리면 남은 예행 줄은 보관돼 옛 판 목록에 안 보임."""
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'sim_rehearsal_1203')
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('rehearsal migration') RETURNING id"))
                add = text("""INSERT INTO robots(org_id,name,model,agent_token_hash,simulation,sim_rehearsal_at)
                    VALUES (:org,:name,'unitree_go2',decode('00','hex'),:sim,:at) RETURNING id""")
                rehearsal = conn.scalar(add, {'org': org, 'name': '예행 1', 'sim': True, 'at': '2026-12-03T08:00:00Z'})
                normal = conn.scalar(add, {'org': org, 'name': 'K-08', 'sim': True, 'at': None})
            with pytest.raises(IntegrityError), engine.begin() as conn:
                conn.execute(add, {'org': org, 'name': '실기', 'sim': False, 'at': '2026-12-03T08:00:00Z'})
            command.downgrade(config, 'shift_crew_1203')
            with engine.connect() as conn:
                assert 'sim_rehearsal_at' not in {c['name'] for c in inspect(conn).get_columns('robots')}
                archived = dict(conn.execute(text('SELECT id, archived_at IS NOT NULL FROM robots WHERE id = ANY(:ids)'),
                                             {'ids': [rehearsal, normal]}).all())
                assert archived == {rehearsal: True, normal: False}
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT sim_rehearsal_at FROM robots WHERE id=:id'), {'id': normal}) is None
        finally:
            engine.dispose()


def test_duty_and_rehearsal_heads_merge_into_one_and_round_trip(monkeypatch):
    """운영 head slot_duty_1203 에서 upgrade head 가 예행 열까지 올리고 하나의 head 로 끝남 · 병합 아래로 내렸다 다시 올림 (Codex 21:00)."""
    from alembic.script import ScriptDirectory
    config = Config(str(CONFIG))
    assert ScriptDirectory.from_config(config).get_heads() == ['charge_label_1207']   # 병합 위 충전 자리 이름 (자료만 · 12/07)
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        engine = create_engine(urls['migrate'])
        cols = lambda conn, table: {c['name'] for c in inspect(conn).get_columns(table)}
        try:
            command.upgrade(config, 'slot_duty_1203')   # 운영 합본 1203k 의 head
            with engine.connect() as conn:
                assert 'duty' in cols(conn, 'schedule_slots') and 'sim_rehearsal_at' not in cols(conn, 'robots')
            command.upgrade(config, 'merge_duty_rehearsal_1203')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == 'merge_duty_rehearsal_1203'
                assert 'duty' in cols(conn, 'schedule_slots') and 'sim_rehearsal_at' in cols(conn, 'robots')
            command.downgrade(config, 'sim_rehearsal_1203')   # 병합만 내려가고 두 head 로 돌아감 (스키마 그대로)
            with engine.connect() as conn:
                assert set(conn.scalars(text('SELECT version_num FROM alembic_version'))) == {'slot_duty_1203', 'sim_rehearsal_1203'}
                assert 'duty' in cols(conn, 'schedule_slots') and 'sim_rehearsal_at' in cols(conn, 'robots')
            command.downgrade(config, 'shift_crew_1203')   # 두 갈래 다 내림
            with engine.connect() as conn:
                assert 'duty' not in cols(conn, 'schedule_slots') and 'sim_rehearsal_at' not in cols(conn, 'robots')
            command.upgrade(config, 'head')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == 'charge_label_1207'
                assert 'duty' in cols(conn, 'schedule_slots')
            command.downgrade(config, 'merge_duty_rehearsal_1203')   # 충전 자리 이름 이전은 자료만 · 내림도 오류 없음
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == 'merge_duty_rehearsal_1203'
        finally:
            engine.dispose()


def test_charge_label_names_near_points_and_skips_huge_coordinates(monkeypatch):
    """charge_label_1207 (Codex VERIFY-CHARGE 1 절): 계약이 받는 아주 큰 유한 좌표 (1e155) 는 float8 제곱에서 넘쳤다.
    이제 그런 행은 이름 없이 넘어가고 이전은 끝까지 간다. 가까운 행은 이름을 받고, 내리면 이름만 빠진다."""
    import json
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'merge_duty_rehearsal_1203')
            floor, mv = '977c50ed-1488-4ea2-a792-4594fa4826d8', 'd0ec24f0-a2b9-4ba5-80e2-ce557196e03a'
            pose = lambda x: json.dumps(dict(floor_id=floor, map_version_id=mv, x=x, y=-440.0, yaw=0.0))
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('charge label') RETURNING id"))
                user = conn.scalar(text("""INSERT INTO users(org_id,username,display_name,role,password_hash)
                    VALUES (:org,'cl','cl','ORG_ADMIN','x') RETURNING id"""), {'org': org})
                scenario = conn.scalar(text("""INSERT INTO scenarios(org_id,name,latest_version,version,created_by)
                    VALUES (:org,'충전',1,1,:u) RETURNING id"""), {'org': org, 'u': user})
                conn.execute(text("""INSERT INTO scenario_versions(org_id,scenario_id,name,number,required_devices,waypoints,finish,
                    notes,floor_ids,map_version_ids,est_distance_m,created_by)
                    VALUES (:org,:s,'충전',1,'{}',CAST(:w AS jsonb),'{"mode":"STAY"}','',ARRAY[CAST(:f AS uuid)],ARRAY[CAST(:mv AS uuid)],0,:u)"""),
                    {'org': org, 's': scenario, 'u': user, 'f': floor, 'mv': mv,
                     'w': json.dumps([dict(name='충전소 2', x=878.0, y=-440.0, yaw=0.0, floor_id=floor, map_version_id=mv)])})
                add = text("""INSERT INTO robots(org_id,name,model,agent_token_hash,simulation,charge_pose)
                    VALUES (:org,:name,'unitree_go2',decode('00','hex'),true,CAST(:p AS jsonb)) RETURNING id""")
                near = conn.scalar(add, {'org': org, 'name': 'K-12', 'p': pose(878.0)})
                huge = conn.scalar(add, {'org': org, 'name': 'K-99', 'p': pose(1e155)})
                low = conn.scalar(add, {'org': org, 'name': 'K-98', 'p': pose(-1.7e308)})
            command.upgrade(config, 'head')
            labels = lambda conn: dict(conn.execute(text("SELECT id, charge_pose->>'label' FROM robots WHERE org_id=:org"), {'org': org}).all())
            with engine.connect() as conn:
                assert labels(conn) == {near: '충전소 2', huge: None, low: None}
                assert conn.scalar(text("SELECT (charge_pose->>'x')::float8 FROM robots WHERE id=:id"), {'id': huge}) == 1e155
            command.downgrade(config, 'merge_duty_rehearsal_1203')
            with engine.connect() as conn:
                assert labels(conn) == {near: None, huge: None, low: None}
        finally:
            engine.dispose()


def test_charge_label_offline_sql_generation(monkeypatch):
    """alembic upgrade --sql (오프라인) 도 charge_label_1207 을 SQL 로 낸다 (Codex VERIFY-CHARGE2 1 절: SELECT 결과 None 으로 AttributeError)."""
    import io
    buf = io.StringIO()
    config = Config(str(CONFIG), output_buffer=buf)
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', 'postgresql+psycopg://test@/offline_only')
    command.upgrade(config, 'merge_duty_rehearsal_1203:charge_label_1207', sql=True)
    out = buf.getvalue()
    assert "UPDATE robots r SET charge_pose = r.charge_pose || jsonb_build_object('label'" in out
    assert "::numeric" in out and '%%' not in out
    assert "version_num='charge_label_1207'" in out


def test_charge_label_online_and_offline_agree_at_15m_boundary_and_tiny_distances(monkeypatch):
    """Codex VERIFY-CHARGE3 2 절: 오프라인 SQL (numeric) 만 -46.999 / -31.999 (float 15.000000000000004) 에 이름을 붙였다.
    두 경로 모두 float8 (dx*dx)+(dy*dy) <= 225 로 맞춤: 정확히 15 · 바로 안 · 대각 15 는 붙고, 바로 밖 · Codex 입력은 안 붙는다."""
    import io, json, math
    floor, mv = '977c50ed-1488-4ea2-a792-4594fa4826d8', 'd0ec24f0-a2b9-4ba5-80e2-ce557196e03a'
    cases = {   # 이름: (로봇 x, y, 지점 x, y, 붙는가)
        'K-EX': (0.0, 0.0, 15.0, 0.0, True),
        'K-IN': (0.0, 1000.0, math.nextafter(15.0, 0.0), 1000.0, True),
        'K-OUT': (0.0, 2000.0, math.nextafter(15.0, 99.0), 2000.0, False),
        'K-CDX': (-46.999, 3000.0, -31.999, 3000.0, False),
        'K-DIAG': (0.0, 4000.0, 9.0, 4012.0, True),
        # 미소 거리 (VERIFY-CHARGE3 5 절): 오프라인 SQL 제곱이 22003 underflow 로 이주 전체를 되돌렸다
        'K-T200': (0.0, 5000.0, 1e-200, 5000.0, True),
        'K-T160': (0.0, 6000.0, 1e-160, 6000.0, True),
        'K-Z0': (0.0, 7000.0, 0.0, 7000.0, True),
    }
    from apps.server.fh_server.robots import nearest_charge_name   # PATCH 가 쓰는 같은 규칙
    for n, (x, y, px, py, hit) in cases.items():
        assert nearest_charge_name([(f'충전 {n}', px, py)], x, y) == (f'충전 {n}' if hit else None), n
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        buf = io.StringIO()
        command.upgrade(Config(str(CONFIG), output_buffer=buf), 'merge_duty_rehearsal_1203:charge_label_1207', sql=True)
        offline = [s for s in buf.getvalue().split(';') if s.strip() and s.strip() not in ('BEGIN', 'COMMIT')]
        assert any('UPDATE robots r SET charge_pose' in s for s in offline)
        config = Config(str(CONFIG))
        engine = create_engine(urls['migrate'])
        try:
            command.upgrade(config, 'merge_duty_rehearsal_1203')
            pose = lambda x, y: json.dumps(dict(floor_id=floor, map_version_id=mv, x=x, y=y, yaw=0.0))
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('charge edge') RETURNING id"))
                user = conn.scalar(text("""INSERT INTO users(org_id,username,display_name,role,password_hash)
                    VALUES (:org,'ce','ce','ORG_ADMIN','x') RETURNING id"""), {'org': org})
                scenario = conn.scalar(text("""INSERT INTO scenarios(org_id,name,latest_version,version,created_by)
                    VALUES (:org,'충전',1,1,:u) RETURNING id"""), {'org': org, 'u': user})
                points = [dict(name=f'충전 {n}', x=px, y=py, yaw=0.0, floor_id=floor, map_version_id=mv)
                          for n, (_, _, px, py, _) in cases.items()]
                conn.execute(text("""INSERT INTO scenario_versions(org_id,scenario_id,name,number,required_devices,waypoints,finish,
                    notes,floor_ids,map_version_ids,est_distance_m,created_by)
                    VALUES (:org,:s,'충전',1,'{}',CAST(:w AS jsonb),'{"mode":"STAY"}','',ARRAY[CAST(:f AS uuid)],ARRAY[CAST(:mv AS uuid)],0,:u)"""),
                    {'org': org, 's': scenario, 'u': user, 'f': floor, 'mv': mv, 'w': json.dumps(points)})
                for n, (x, y, _, _, _) in cases.items():
                    conn.execute(text("""INSERT INTO robots(org_id,name,model,agent_token_hash,simulation,charge_pose)
                        VALUES (:org,:name,'unitree_go2',decode('00','hex'),true,CAST(:p AS jsonb))"""), {'org': org, 'name': n, 'p': pose(x, y)})
            labels = lambda conn: dict(conn.execute(text("SELECT name, charge_pose->>'label' FROM robots WHERE org_id=:org"), {'org': org}).all())
            expected = {n: (f'충전 {n}' if hit else None) for n, (*_, hit) in cases.items()}
            with engine.connect() as conn:
                tx = conn.begin()
                for stmt in offline:   # 생성된 스크립트 그대로 (이름 UPDATE + 리비전 UPDATE)
                    conn.exec_driver_sql(stmt)
                assert labels(conn) == expected
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == 'charge_label_1207'
                tx.rollback()
            command.upgrade(config, 'charge_label_1207')
            with engine.connect() as conn:
                assert labels(conn) == expected
                assert conn.scalar(text('SELECT version_num FROM alembic_version')) == 'charge_label_1207'
        finally:
            engine.dispose()
