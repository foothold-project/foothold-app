"""run.start 앞 끝나지 않은 run 관문 (12/05 K-02).

예약 칸 run 이 PERFORMING 으로 남은 채 시뮬 에이전트가 새 프로세스로 붙으면, 화면의 새 run 의 RUN_STARTED 가
one_active_run 에 걸려 RUN_REPORT_CONFLICT 로 격리되고 화면만 「시작했습니다」 였다. 이제 서버가 run.start 를 보내기
전에 본다: 지금 에이전트가 알리는 run 이면 RUN_ACTIVE 로 거절, 붙은 시뮬 에이전트가 모르는 run 이면 FAILED
RUN_REPORT_LOST 로 닫고 (칸도) 시작, 실기는 닫지 않고 RUN_ACTIVE 로 거절한다.
"""
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, select, update
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.server.fh_server.models import Event, Run, ScheduleSlot, now
from apps.server.fh_server.realtime import stale_run_gate
from .test_dup_inspect import add_run
from .test_realtime import app_token, hello, receive, reply, screen, send, take
from .test_run_relay import approve_synthetic_map, real_run_state, synthetic_assignment
from .test_run_scheduler import add_slot, slot_row
from .test_server_drive import trial  # noqa: F401


def add_open(seeded, good, status, simulation=False):
    run_id = add_run(seeded, good, status=status, simulation=simulation)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.execute(update(Run).where(Run.id == run_id).values(ended_at=None))
        db.commit()
    engine.dispose()
    return run_id


def gate(seeded, live=(), close=True, robot='mine'):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        return stale_run_gate(sessionmaker(engine), seeded['org'], seeded['robots'][robot], set(live), close)
    finally:
        engine.dispose()


def run_row(seeded, run_id):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(Run, run_id)
        result = (row.status, row.fail_code, row.ended_at is not None)
    engine.dispose()
    return result


def test_no_open_run_passes(seeded):
    good = synthetic_assignment(seeded)
    add_run(seeded, good, status='COMPLETED')
    assert gate(seeded) is None


def test_live_run_is_refused_and_kept(seeded):
    good = synthetic_assignment(seeded)
    open_id = add_open(seeded, good, 'PERFORMING', simulation=True)
    assert gate(seeded, live={str(open_id)}) == (str(open_id), False)
    assert run_row(seeded, open_id) == ('PERFORMING', None, False)


def test_real_robot_open_run_is_refused_not_closed(seeded):
    good = synthetic_assignment(seeded)
    open_id = add_open(seeded, good, 'MOVING')
    assert gate(seeded, close=False) == (str(open_id), False)
    assert run_row(seeded, open_id) == ('MOVING', None, False)


def test_orphan_sim_run_and_its_slot_are_closed(seeded):
    good = synthetic_assignment(seeded)
    open_id = add_open(seeded, good, 'PERFORMING', simulation=True)
    slot_id = add_slot(seeded, good)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.execute(update(ScheduleSlot).where(ScheduleSlot.id == slot_id).values(run_state='STARTED', run_id=open_id, run_at=now()))
        db.commit()
    engine.dispose()
    assert gate(seeded, live={str(uuid4())}) == (str(open_id), True)
    assert run_row(seeded, open_id) == ('FAILED', 'RUN_REPORT_LOST', True)
    assert slot_row(seeded, slot_id) == dict(state='FAILED', run_id=open_id, code='RUN_REPORT_LOST')
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        assert db.scalar(select(Event.code).where(Event.code == 'SCHEDULE_RUN_FAILED')) == 'SCHEDULE_RUN_FAILED'
    engine.dispose()
    assert gate(seeded) is None  # the next start goes through


def test_screen_start_on_real_robot_with_open_run_is_refused(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    good = synthetic_assignment(seeded)
    open_id = add_open(seeded, good, 'MOVING')
    approve_synthetic_map(trial, seeded, rid, owner, good)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello(execution_capabilities={'contract': 'scenario/2', 'revision': 1, 'actions': []}))
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            ag.send_json(real_run_state(good, ag.stop_ref))
            denied = reply(ws, send(ws, 'run.start', rid, lease_id=lease, run_id=str(uuid4()),
                                    screen_id=str(uuid4()), **good))
            assert denied['ok'] is False and denied['error']['code'] == 'RUN_ACTIVE'
            assert denied['error']['detail'] == {'run_id': str(open_id), 'status': 409}
            with pytest.raises(BaseException):
                receive(ag, 'run.start', timeout=.3)
    assert run_row(seeded, open_id) == ('MOVING', None, False)
