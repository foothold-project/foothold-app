"""Physical Go2 display data uses existing registered-agent -> web summaries."""
import time
import json

import pytest

from sqlalchemy.orm import Session as DBSession

from foothold_agent.go2_direct.reporting import project, devices
from apps.server.fh_server.models import Robot
from .test_realtime import agent, app_token, rt, state, screen, send, reply, receive


def test_go2_existing_fields_reach_web_and_expired_measurements_become_unknown(client, seeded, rt):
    rid = seeded['robots']['mine']
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()
    snapshot = dict(battery={'soc': 75., 'voltage': 28.}, attitude={'roll': 0., 'pitch': 0.},
                    fallen=False, error_code=0, speed_sample={'speed': .5, 'received': 100.},
                    sources={k: {'fresh': True, 'age_s': 0.} for k in ('lowstate', 'sportmodestate')})
    headers = app_token(client)
    with agent(client, seeded, direct=True, robot_model='unitree_go2') as ag:
        for expired in (False, True):
            if expired:
                for source in snapshot['sources'].values():
                    source['age_s'] = 1.01
            frame = state()
            frame.update(project(snapshot, 101.01 if expired else 100.))
            frame['devices_changed'] = [{k: v for k, v in d.items() if k != 'received_monotonic_s'}
                                        for d in devices(snapshot, 100.)]
            ag.send_json(frame)
            deadline = time.monotonic()+2
            while True:
                response = client.get(f'/api/v1/robots/{rid}', headers=headers)
                assert response.status_code == 200
                detail = response.json()
                battery_ready = detail['battery'] is None if expired else detail['battery'] is not None
                device_ready = bool(detail['devices']) and all(
                    d['state'] == ('MISSING' if expired else 'OK') for d in detail['devices'])
                if battery_ready and device_ready:
                    break
                assert time.monotonic() < deadline
                time.sleep(.01)
            assert detail['location'] is None
            assert detail['connection'] == 'ONLINE'  # agent link health is separate from sensor health
            if not expired:
                assert detail['battery']['soc'] == 75.
            assert detail['robot_info']['attitude'] == (dict(roll=None, pitch=None) if expired else dict(roll=0., pitch=0.))
            assert detail['robot_info']['error_code'] == (None if expired else 0)


@pytest.mark.parametrize('kind', ['present', 'absent', 'nan', 'out_of_range'])
def test_go2_display_values_reach_rest_and_screen_ws_without_changing_safety(client, seeded, rt, kind):
    rid = seeded['robots']['mine']
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()
    headers = app_token(client)
    info = dict(source='GO2_DDS', attitude=dict(roll=.1, pitch=-.2), error_code=100,
                fallen=False, fallen_source='imu_tilt_estimate')
    expected = info
    if kind in ('nan', 'out_of_range'):
        bad = float('nan') if kind == 'nan' else 4.
        info = {**info, 'attitude': dict(roll=bad, pitch=-.2),
                'error_code': bad if kind == 'nan' else 0x100000000}
        expected = {**info, 'attitude': dict(roll=None, pitch=-.2), 'error_code': None}
    if kind == 'absent':
        expected = None
    with agent(client, seeded, direct=True, robot_model='unitree_go2') as ag, screen(client, headers) as ws:
        assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
        # A later legacy frame must also clear the previous optional readout.
        for value in (info, None) if kind == 'absent' else (info,):
            frame = state()
            if value is not None:
                frame['robot_info'] = value
            ag.send_text(json.dumps(frame))
            wanted = None if value is None else expected if kind != 'absent' else info
            receive(ws, 'state', predicate=lambda row: row.get('robot_info') == wanted)
            detail = client.get(f'/api/v1/robots/{rid}', headers=headers).json()
            assert detail['robot_info'] == wanted
            assert detail['status'] == 'STOP_LATCHED' and detail['lease'] is None
            assert detail['phone_relay'] is None


def test_start_map_state_reaches_screen_and_a_later_frame_clears_it(client, seeded, rt):
    """START --mode auto 지도 켬/끔 (StartMapState · 보고만) 이 화면 state 로 간다. 없는 frame 은 지운다."""
    rid = seeded['robots']['mine']
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()
    headers = app_token(client)
    mapped = {'policy_map': 'off', 'depth_link': 'none', 'depth_gap_s': None, 'map_hold': False}
    with agent(client, seeded, direct=True, robot_model='unitree_go2') as ag, screen(client, headers) as ws:
        assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
        for value in (mapped, None):
            frame = state()
            if value is not None:
                frame['policy_map'] = value
            ag.send_text(json.dumps(frame))
            receive(ws, 'state', predicate=lambda row: row.get('policy_map') == value)


def test_qr_wait_reaches_the_screen(client, seeded, rt):
    """음성 QR 등록 (OWNER-1859): 에이전트 상태 qr_wait 가 화면 state 의 qr_wait 로 그대로 간다."""
    rid = seeded['robots']['mine']
    headers = app_token(client)
    waiting = {'state': 'WAITING', 'left_s': 120.0}
    with agent(client, seeded) as ag, screen(client, headers) as ws:
        assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
        for value in (waiting, None):
            frame = state()
            if value is not None:
                frame['qr_wait'] = value
            ag.send_text(json.dumps(frame))
            receive(ws, 'state', predicate=lambda row: row.get('qr_wait') == value)


def test_qr_wait_is_null_for_a_robot_without_a_live_link(client, seeded, rt):
    """reviewer O12 (20:58): 연결이 닫히는 중 (closing) 이거나 끊긴 로봇의 qr_wait 는 null. 마지막으로 받은 대기를 남기지 않는다."""
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        frame = state()
        frame['qr_wait'] = {'state': 'WAITING', 'left_s': 120.0}
        ag.send_text(json.dumps(frame))
        deadline = time.monotonic() + 2
        while rt.screen_state(rid).get('qr_wait') is None and time.monotonic() < deadline:
            time.sleep(.02)
        assert rt.screen_state(rid).get('qr_wait') is not None
        rt.agents[rid].closing = True
        assert rt.screen_state(rid).get('qr_wait') is None
    assert rt.screen_state(rid).get('qr_wait') is None
