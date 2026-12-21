"""local_up FH_SIM_SPAWNS -> simmgr 카탈로그 slot spawns (app-lx 11/28 15:18 · 15:20).

파일 꼴: {world_id: {robot_id: {spawn_xyyaw: [x, y, yaw], name: 참고}}}. 이번 기동 세계 값만 slot 에 {world_id: xyyaw}.
모르는 robot_id 는 경고하고 건너뜀 (기동을 막지 않음), 꼴이 틀린 값은 기동 전 거절.
"""
import json
import sys
from pathlib import Path
from uuid import uuid4

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools import local_up  # noqa: E402

A, B = str(uuid4()), str(uuid4())


def write(tmp_path, value):
    path = tmp_path / 'spawns.json'
    path.write_text(json.dumps(value))
    return str(path)


def test_no_file_keeps_old_slots():
    assert local_up.slot_spawns(None, [A, B], ['factory_site/f1']) == {}


def test_only_this_launch_world_values_reach_slots(tmp_path):
    path = write(tmp_path, {'note': '참고', 'factory_site/f1': {A: {'spawn_xyyaw': [1.0, -2.0, 0.5], 'name': 'K-01'}},
                            'plant_a/l1': {B: {'spawn_xyyaw': [3.0, 4.0, 0.0]}}})
    assert local_up.slot_spawns(path, [A, B], ['factory_site/f1']) == {A: {'factory_site/f1': [1.0, -2.0, 0.5]}}
    assert local_up.slot_spawns(path, [A, B], ['plant_a/l1', 'plant_a/l2']) == {B: {'plant_a/l1': [3.0, 4.0, 0.0]}}


def test_unknown_robot_is_skipped_with_a_warning(tmp_path, capsys):
    path = write(tmp_path, {'factory_site/f1': {str(uuid4()): {'spawn_xyyaw': [1.0, 1.0, 0.0], 'name': 'K-09'},
                                                A: {'spawn_xyyaw': [1.0, 1.0, 0.0]}}})
    assert local_up.slot_spawns(path, [A], ['factory_site/f1']) == {A: {'factory_site/f1': [1.0, 1.0, 0.0]}}
    assert 'K-09' in capsys.readouterr().err


@pytest.mark.parametrize('bad', [[1.0, 2.0], [1.0, 'x', 0.0], [1.0, float('inf'), 0.0], 'a', None])
def test_malformed_value_is_refused_before_start(tmp_path, bad):
    path = write(tmp_path, {'factory_site/f1': {A: {'spawn_xyyaw': bad}}}).replace('Infinity', '1e999')
    with pytest.raises(SystemExit):
        local_up.slot_spawns(path, [A], ['factory_site/f1'])


def test_unreadable_file_is_refused(tmp_path):
    (tmp_path / 'bad.json').write_text('{')
    with pytest.raises(SystemExit):
        local_up.slot_spawns(str(tmp_path / 'bad.json'), [A], ['factory_site/f1'])
    with pytest.raises(SystemExit):
        local_up.slot_spawns(str(tmp_path / 'missing.json'), [A], ['factory_site/f1'])


def test_catalog_slots_carry_spawns_only_when_given(tmp_path, monkeypatch):
    slots = local_up.catalog_slots('org', [A, B], {A: {'factory_site/f1': [1.0, 1.0, 0.0]}})
    assert slots[0]['spawns'] == {'factory_site/f1': [1.0, 1.0, 0.0]} and 'spawns' not in slots[1]
    assert [s['port'] for s in slots] == [9449, 9448]


def test_weak_joints_typo_stops_before_any_service(tmp_path, monkeypatch):
    """11/29 Codex P2: a bad FH_SIM_WEAK_JOINTS (robot_id:warning) must end local_up before simmgr or the API start."""
    monkeypatch.setenv('FH_SIM_WEAK_JOINTS', f'{A}:warning')
    with pytest.raises(SystemExit) as error:
        local_up.check_weak_joints({})
    assert 'FH_SIM_WEAK_JOINTS' in str(error.value)
    monkeypatch.setenv('FH_SIM_WEAK_JOINTS', f'{A}:warn,{B}:caution')
    assert local_up.check_weak_joints({}) == {A: 'warn', B: 'caution'}
    monkeypatch.delenv('FH_SIM_WEAK_JOINTS')
    assert local_up.check_weak_joints({}) == {}
    with pytest.raises(SystemExit):
        local_up.check_weak_joints({'FH_SIM_WEAK_JOINTS': f'{A}:hot'})  # .env value is checked too


def test_sim_setup_checks_weak_joints_first(tmp_path, monkeypatch):
    monkeypatch.setenv('FH_SIM_WEAK_JOINTS', f'{A}:warning')
    src = tmp_path / 'src'
    src.mkdir()
    with pytest.raises(SystemExit) as error:
        local_up.sim_setup(local_up.REPOSITORY, {'FH_SIM_SRC': str(src), 'FH_ORG_ID': str(uuid4())}, tmp_path / 'data')
    assert 'FH_SIM_WEAK_JOINTS' in str(error.value) and not (tmp_path / 'data').exists()


def test_weak_joints_setting_reaches_simmgr_environment():
    """W10: FH_SIM_WEAK_JOINTS 는 POLICY_KEYS 로 simmgr 환경까지 간다 (없으면 키도 없음)."""
    assert 'FH_SIM_WEAK_JOINTS' in local_up.POLICY_KEYS
    values = {'FH_SIM_PORT': '9441', 'FH_API_PORT': '8830'}
    sim = {'FH_SIM_CATALOG': '/c', 'FH_SIM_AUTH_FILE': '/a', 'FH_SIM_SRC': '/s', 'SIM_RUN_DIR': '/r'}
    env = local_up.simmgr_env(local_up.REPOSITORY, values, {**sim, 'FH_SIM_WEAK_JOINTS': f'{A}:warn'})
    assert env['FH_SIM_WEAK_JOINTS'] == f'{A}:warn'
    assert 'FH_SIM_WEAK_JOINTS' not in local_up.simmgr_env(local_up.REPOSITORY, values, sim)


def test_terrain_dir_is_the_same_for_server_and_simmgr():
    """16:00 반려 1: 저장 지형 폴더가 simmgr 에 빠져 POST /terrains/{id}/simulate 404. 서버와 simmgr 가 한 값을 받는다."""
    assert 'FH_SIM_TERRAIN_DIR' in local_up.POLICY_KEYS
    values = {'FH_SIM_PORT': '9441', 'FH_API_PORT': '8830', 'FH_DB_PORT': '1', 'FH_DB_NAME': 'x', 'FH_SIM_TERRAIN_DIR': '/old'}
    sim = {'FH_SIM_CATALOG': '/c', 'FH_SIM_AUTH_FILE': '/a', 'FH_SIM_SRC': '/s', 'SIM_RUN_DIR': '/r',
           'FH_PHONE_PASS_KEYS': '/p', 'FH_SIM_TERRAIN_DIR': '/data/terrains'}
    assert local_up.simmgr_env(local_up.REPOSITORY, values, sim)['FH_SIM_TERRAIN_DIR'] == '/data/terrains'
    assert local_up.server_env(values, {}, '/d', sim)['FH_SIM_TERRAIN_DIR'] == '/data/terrains'
    no_dir = {k: v for k, v in sim.items() if k != 'FH_SIM_TERRAIN_DIR'}
    assert 'FH_SIM_TERRAIN_DIR' not in local_up.server_env(values, {}, '/d', no_dir)


def test_ort_telemetry_switch_is_a_policy_key():
    """ORT_DISABLE_TELEMETRY 는 POLICY_KEYS 로 simmgr 환경까지 간다 (없으면 키도 없음)."""
    assert 'ORT_DISABLE_TELEMETRY' in local_up.POLICY_KEYS
