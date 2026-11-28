"""계획된 재기동의 끊김은 기록만, 사람 알림은 없음 (11/29 01:2x 재기동마다 AGENT_DISCONNECTED 알림 28 개).

시뮬 몸이 정상 종료 (WS close 1000 · 1001 · 서버 재시작 1012) 로 끊기면 사건은 남기되 알림은 내지 않는다.
시뮬 몸의 비정상 끊김 (1006) 과 실기 로봇의 끊김은 지금처럼 알린다.
시뮬 몸이 끊길 때 마지막 배터리 · 관절 온도를 사건에 남긴다 (재시작 때 그 값으로 시작, test_sim_vitals_resume).
"""
import time

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Event, Notification, Robot
from .test_realtime import agent, rt, receive, state  # noqa: F401


def disconnects(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with DBSession(engine) as db:
            rid = seeded['robots']['mine']
            events = list(db.scalars(select(Event).where(Event.robot_id == rid,
                Event.code == 'AGENT_DISCONNECTED').order_by(Event.id)))
            notes = list(db.scalars(select(Notification).where(Notification.event_id.in_([e.id for e in events]))))
            return [e.data for e in events], len(notes)
    finally:
        engine.dispose()


def wait_disconnect(seeded, count=1):
    end = time.monotonic() + 5
    while time.monotonic() < end:
        events, notes = disconnects(seeded)
        if len(events) >= count:
            return events, notes
        time.sleep(.05)
    pytest.fail('AGENT_DISCONNECTED not recorded')


def set_simulation(seeded, value):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).simulation = value
        db.commit()
    engine.dispose()


TEMPS = [41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52]
INFO = dict(source='GO2_DDS', attitude=dict(roll=0, pitch=0), error_code=None, fallen=False,
            fallen_source='imu_tilt_estimate',
            temperature=dict(joints=TEMPS, battery=[None] * 4, imu=None, body=[None, None], age_s=0.1))


def report(ws):
    frame = state(robot_info=INFO)
    frame['battery'] = {'soc': 73.25}
    ws.send_json(frame)
    time.sleep(.3)


@pytest.mark.parametrize('code', [1000, 1001, 1012])
def test_simulation_clean_close_records_without_notification(client, seeded, rt, code):
    with agent(client, seeded) as ws:
        report(ws)
        ws.close(code=code)
    events, notes = wait_disconnect(seeded)
    assert notes == 0
    data = events[-1]
    assert data['close_code'] == code and data['notify'] is False
    vitals = data['sim_vitals']
    assert vitals['battery_soc'] == 73.25 and vitals['joint_temp_c'] == TEMPS
    assert 0 <= vitals['state_age_s'] < 5


def test_simulation_abnormal_close_still_notifies(client, seeded, rt):
    with agent(client, seeded) as ws:
        report(ws)
        ws.close(code=1006)
    events, notes = wait_disconnect(seeded)
    assert notes > 0 and events[-1]['notify'] is True
    assert events[-1]['sim_vitals']['battery_soc'] == 73.25  # the last report is kept either way


@pytest.mark.parametrize('code', [1000, 1012])
def test_real_robot_disconnect_still_notifies(client, seeded, rt, code):
    set_simulation(seeded, False)
    with agent(client, seeded, direct=True) as ws:
        ws.close(code=code)
    events, notes = wait_disconnect(seeded)
    assert notes > 0 and events[-1]['notify'] is True
    assert 'sim_vitals' not in events[-1]
