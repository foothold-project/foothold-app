"""Reuse existing cookie robot-detail permission and in-memory live-state path."""
import time
from uuid import uuid4

from apps.contracts.tests.test_go2_replay_contract import replay_info, temperature_sample
import pytest

from .test_realtime import agent, app_token, rt, state, screen, send, reply, receive


def test_replay_received_forwarded_expired_and_legacy_clears(client, seeded, rt):
    rid = seeded['robots']['mine']
    headers = app_token(client)
    path = f'/api/v1/robots/{rid}'
    info = replay_info()
    info['temperature'] = temperature_sample()
    with agent(client, seeded, direct=True, robot_model='unitree_go2') as ag:
        frame = state()
        frame['robot_info'] = info
        ag.send_json(frame)
        deadline = time.monotonic() + 2
        while not (client.get(path, headers=headers).json().get('robot_info') or {}).get('joints'):
            assert time.monotonic() < deadline
            time.sleep(.01)
        detail = client.get(path, headers=headers).json()
        for key in ('joints', 'quaternion', 'position', 'temperature'):
            sample = detail['robot_info'][key]
            assert 0 <= sample['age_s'] < 1
            assert {k: v for k, v in sample.items() if k != 'age_s'} == {k: v for k, v in info[key].items() if k != 'age_s'}
            assert rt.agents[str(rid)].state['robot_info'][key]['age_s'] == 0  # cache not mutated by GET
        assert detail['lease'] is None and detail['status'] == 'STOP_LATCHED'
        rt.agents[str(rid)].state_received_at -= 1.1
        aged = client.get(path, headers=headers).json()['robot_info']
        assert aged['joints']['age_s'] >= 1.1
        assert aged['temperature']['age_s'] >= 1.1
        rt.agents[str(rid)].state_received_at -= 4
        assert client.get(path, headers=headers).json()['robot_info'] is None
        ag.send_json(state())  # old agents still work and clear all optional samples
        deadline = time.monotonic() + 2
        while client.get(path, headers=headers).json()['status'] is None:
            assert time.monotonic() < deadline
            time.sleep(.01)
        assert client.get(path, headers=headers).json()['robot_info'] is None


def test_existing_cookie_permission_unknown_and_foreign_robot(client, seeded):
    rid = seeded['robots']['mine']
    assert client.get(f'/api/v1/robots/{rid}').status_code == 401
    headers = app_token(client)
    assert client.get(f'/api/v1/robots/{rid}', headers=headers).status_code == 200
    for robot in (seeded['robots']['foreign'], uuid4()):
        assert client.get(f'/api/v1/robots/{robot}', headers=headers).status_code == 404


@pytest.mark.parametrize('kind', ['sdk_order', 'out_of_range'])
def test_live_joint_angles_reach_screen_state_unchanged_or_drop_alone(client, seeded, rt, kind):
    """11/29: 관제 타일이 그리는 관절 각 robot_info.joints 는 서버가 순서 · 값을 그대로 화면 state 로 넘긴다.
    값이 한 바퀴 (±2π rad) 밖이면 joints 만 빠지고 나머지 robot_info 는 남는다. DB 에는 쓰지 않는다 (텔레메트리)."""
    rid = seeded['robots']['mine']
    headers = app_token(client)
    info = replay_info()
    q = [-0.1, 0.8, -1.5, 0.1, 0.81, -1.51, -0.11, 1.0, -1.52, 0.12, 1.01, -1.53]
    info['joints']['positions'] = q if kind == 'sdk_order' else q[:11] + [45.0]
    with agent(client, seeded, direct=True, robot_model='unitree_go2') as ag, screen(client, headers) as ws:
        assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
        frame = state()
        frame['robot_info'] = info
        ag.send_json(frame)
        row = receive(ws, 'state', predicate=lambda r: (r.get('robot_info') or {}).get('quaternion') is not None)
        if kind == 'sdk_order':
            assert row['robot_info']['joints']['names'] == info['joints']['names']
            assert row['robot_info']['joints']['positions'] == q
            assert 0 <= row['robot_info']['joints']['age_s'] < 1
        else:
            assert 'joints' not in row['robot_info'] or row['robot_info']['joints'] is None
            assert row['robot_info']['attitude'] == info['attitude']
