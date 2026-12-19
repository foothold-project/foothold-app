"""START --mode auto 지도 켬/끔 보고: 실행기 파일 → 에이전트 state.policy_map (보고만 · 계약 StartMapState)."""
import json

from apps.contracts import models as C
from foothold_agent.go2_direct import reporting


def write(path, **over):
    row = {'wall': 1000.0, 'policy_map': 'off', 'depth_link': 'usb2', 'depth_gap_s': 1.234, 'map_filled_s': 0.0,
           'map_hold': False, **over}
    path.write_text(json.dumps(row))


def test_fresh_file_reports_map_state(tmp_path):
    path = tmp_path / 'map.json'
    write(path)
    assert reporting.start_map(path, wall=lambda: 1001.0) == {
        'policy_map': 'off', 'depth_link': 'usb2', 'depth_gap_s': 1.234, 'map_hold': False}


def test_stale_missing_or_malformed_file_reports_nothing(tmp_path):
    path = tmp_path / 'map.json'
    assert reporting.start_map(path, wall=lambda: 1000.0) is None
    write(path)
    assert reporting.start_map(path, wall=lambda: 1003.5) is None          # 3 초 넘음 (실행기 멈춤 · 정책 밖)
    for bad in ({'policy_map': 'maybe'}, {'depth_link': 'usb1'}, {'map_hold': 1}, {'wall': 'x'}):
        write(path, **bad)
        assert reporting.start_map(path, wall=lambda: 1000.5) is None
    path.write_text('{')
    assert reporting.start_map(path, wall=lambda: 1000.5) is None
    write(path, depth_gap_s=None)
    assert reporting.start_map(path, wall=lambda: 1000.5)['depth_gap_s'] is None


def test_agent_state_contract_accepts_and_omits_policy_map():
    base = {'t': 'state', 'pose': dict.fromkeys(('floor_id', 'map_version_id', 'x', 'y', 'yaw', 'confidence')),
            'speed': None, 'battery': {'soc': None}, 'latched': False, 'stop_gen': 0, 'stop_ref': 0,
            'applied': [0, 0, 0], 'mode': 'FREE'}
    state = C.AgentState.model_validate({**base, 'policy_map': {'policy_map': 'on', 'depth_link': 'usb3',
                                                               'depth_gap_s': 0.03, 'map_hold': False}})
    assert state.policy_map.policy_map == 'on'
    assert 'policy_map' not in C.AgentState.model_validate(base).model_dump(mode='json')
