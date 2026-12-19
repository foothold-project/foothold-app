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


def wait_notes(seeded, at_least=1, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        events, notes = disconnects(seeded)
        if notes >= at_least:
            return events, notes
        time.sleep(.05)
    return disconnects(seeded)


@pytest.fixture
def short_grace(monkeypatch):
    monkeypatch.setattr('apps.server.fh_server.realtime.SIM_RECONNECT_GRACE_S', .5)


def test_simulation_abnormal_close_notifies_when_it_does_not_come_back(client, seeded, rt, short_grace):
    with agent(client, seeded) as ws:
        report(ws)
        ws.close(code=1006)
    events, notes = wait_disconnect(seeded)
    assert notes == 0 and events[-1]['notify'] == 'deferred'  # recorded at once, alert waits for the grace
    assert events[-1]['sim_vitals']['battery_soc'] == 73.25  # the last report is kept either way
    assert wait_notes(seeded)[1] > 0


def test_simulation_drop_that_reconnects_within_grace_is_not_an_alert(client, seeded, rt, monkeypatch):
    # 11/29 02:33 (8830, load while 8 bodies started): 1013 / no-code drops reconnected within 3~13 s.
    monkeypatch.setattr('apps.server.fh_server.realtime.SIM_RECONNECT_GRACE_S', 1.5)
    with agent(client, seeded) as ws:
        report(ws)
        ws.close(code=1006)
    wait_disconnect(seeded)
    with agent(client, seeded) as ws:
        report(ws)
        time.sleep(2)  # past the grace while connected again
        assert disconnects(seeded)[1] == 0
        ws.close(code=1000)
    assert wait_disconnect(seeded, 2)[1] == 0


def test_server_silence_close_is_named_and_alerts_only_without_reconnect(client, seeded, rt, short_grace):
    from starlette.websockets import WebSocketDisconnect
    with agent(client, seeded) as ws:
        report(ws)
        # nothing more is sent: the server closes the silent link itself (1013), the client sees the close
        with pytest.raises(WebSocketDisconnect):
            receive(ws, predicate=lambda frame: False, timeout=8)
    events, _ = wait_disconnect(seeded)
    assert events[-1]['close_reason'] == 'agent_silent' and events[-1]['notify'] == 'deferred'
    assert wait_notes(seeded)[1] > 0


def record(client, seeded, op, **body):
    from apps.server.fh_server.leases import Effect
    from apps.server.fh_server.models import now
    return client.app.state.realtime.record(Effect('audit', str(seeded['robots']['mine']), {'op': op, 'at': now(), **body}))


@pytest.mark.parametrize('code', ['BATTERY_LOW', 'LINK_LOST'])
def test_robot_sent_event_cannot_silence_its_alert(client, seeded, code):
    """Review R1: only the server's own AGENT_DISCONNECTED can be quiet; robot-sent data never."""
    record(client, seeded, 'AGENT_EVENT', code=code, severity='WARN', data={'notify': False})
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        event = db.scalar(select(Event).where(Event.code == code).order_by(Event.id.desc()))
        assert event.data.get('notify') is False
        assert db.scalar(select(Notification.id).where(Notification.event_id == event.id)) is not None
    engine.dispose()


@pytest.mark.parametrize('code', [1000, 1012])
def test_real_robot_disconnect_still_notifies(client, seeded, rt, code):
    set_simulation(seeded, False)
    with agent(client, seeded, direct=True) as ws:
        ws.close(code=code)
    events, notes = wait_disconnect(seeded)
    assert notes > 0 and events[-1]['notify'] is True
    assert 'sim_vitals' not in events[-1]
