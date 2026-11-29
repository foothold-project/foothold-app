"""중복 점검 기준 (설정 u9_8 · OrgSettings.dup_inspect_min, 11/30 서버 단위 5).

규칙: 같은 시나리오 (판 무관 · 로봇 무관) 가 시뮬 여부가 같은 로봇에서 COMPLETED 로 끝난 지
dup_inspect_min 분이 안 됐으면 run.start 는 RUN_DUPLICATE_INSPECTION (409) 로 거절한다. 화면이
confirm_duplicate=true 로 다시 보내면 시작한다. 예약 칸은 SKIPPED DUPLICATE_INSPECTION (사건 남김).
STOP · 일시정지 · 중단 · 복귀 (run.control) · 수동 조종은 이 규칙을 보지 않는다.
"""
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.server.fh_server import runs as RN
from apps.server.fh_server import scheduler as S
from apps.server.fh_server.models import Organization, Run, ScenarioVersion, now
from .test_server_drive import trial
from .test_realtime import app_token, hello, receive, reply, screen, send, state, take
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import (T0, FakeAgent, add_slot, agent_ws, demo, events, run_ticks, sent,  # noqa: F401
                                 slot_row)


def add_run(seeded, good, *, robot='mine', status='COMPLETED', ended=None, simulation=False):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == UUID(good['scenario_id'])))
        ended = ended or now() - timedelta(minutes=10)
        row = Run(id=uuid4(), org_id=seeded['org'], robot_id=seeded['robots'][robot], simulation=simulation,
            assignment_id=UUID(good['assignment_id']), scenario_version_id=version.id,
            floor_id=UUID(good['floor_id']), map_version_id=UUID(good['map_version_id']),
            started_by=seeded['users']['one'], device_id=uuid4(), surface='pc', screen_id=uuid4(),
            agent_instance_id=uuid4(), status=status, plan={}, started_at=ended - timedelta(minutes=5),
            ended_at=ended)
        db.add(row); db.commit()
        rid = row.id
    engine.dispose()
    return rid


def set_window(seeded, minutes):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        org = db.get(Organization, seeded['org'])
        org.settings = {**(org.settings or {}), 'dup_inspect_min': minutes}
        db.commit()
    engine.dispose()


def check(seeded, good, at=None, robot='mine'):
    engine = create_engine(seeded['urls']['migrate'])
    with sessionmaker(engine)() as db:
        result = RN.recent_inspection(db, seeded['org'], seeded['robots'][robot], UUID(good['scenario_id']),
                                      at or now())
    engine.dispose()
    return result


def test_window_follows_setting_and_counts_only_completed_same_scenario(seeded):
    good = synthetic_assignment(seeded)
    other = synthetic_assignment(seeded)
    assert check(seeded, good) is None  # nothing done yet
    last = add_run(seeded, good, ended=now() - timedelta(minutes=10))
    hit = check(seeded, good)
    assert hit['last_run_id'] == str(last) and hit['dup_inspect_min'] == 240
    assert 229 * 60 <= hit['retry_after_s'] <= 230 * 60
    assert check(seeded, other) is None  # another scenario (another place) is unaffected
    assert check(seeded, good, robot='theirs') is not None  # same place by another real robot is still a repeat
    # Outside the window: allowed. Widening the setting brings it back in.
    assert check(seeded, good, at=now() + timedelta(minutes=231)) is None
    set_window(seeded, 300)
    assert check(seeded, good, at=now() + timedelta(minutes=231))['dup_inspect_min'] == 300
    set_window(seeded, 30)
    assert check(seeded, good) is not None and check(seeded, good, at=now() + timedelta(minutes=21)) is None


@pytest.mark.parametrize('status', ['FAILED', 'CANCELED', 'ABORTED'])
def test_run_that_did_not_finish_is_not_an_inspection(seeded, status):
    good = synthetic_assignment(seeded)
    add_run(seeded, good, status=status)
    assert check(seeded, good) is None


def test_simulation_run_does_not_block_real_robot(seeded):
    good = synthetic_assignment(seeded)
    add_run(seeded, good, simulation=True)
    assert check(seeded, good) is None  # 'mine' is real in the seed


def test_screen_start_refused_then_confirmed_and_stop_untouched(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    good = synthetic_assignment(seeded)
    last = add_run(seeded, good)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            ag.send_json(state(3, stop_ref=ag.stop_ref))
            run_id, screen_id = str(uuid4()), str(uuid4())
            denied = reply(ws, send(ws, 'run.start', rid, lease_id=lease, run_id=run_id, screen_id=screen_id, **good))
            assert denied['ok'] is False and denied['error']['code'] == 'RUN_DUPLICATE_INSPECTION'
            detail = denied['error']['detail']
            assert detail['status'] == 409 and detail['last_run_id'] == str(last)
            assert detail['dup_inspect_min'] == 240 and detail['retry_after_s'] > 0 and detail['allowed_at']
            with pytest.raises(BaseException):
                receive(ag, 'run.start', timeout=.3)
            ag.send_json(state(3, stop_ref=ag.stop_ref))
            ident = send(ws, 'run.start', rid, lease_id=lease, run_id=run_id, screen_id=screen_id,
                         confirm_duplicate=True, **good)
            assert reply(ws, ident)['ok']
            body = receive(ag, 'run.start')
            assert 'confirm_duplicate' not in body and body['run_id'] == run_id
            # Return / abort / STOP never look at the rule.
            back = send(ws, 'run.control', rid, lease_id=lease, run_id=run_id, screen_id=screen_id, op='abort')
            assert reply(ws, back)['ok'] and receive(ag, 'run.control')['op'] == 'abort'
            assert reply(ws, send(ws, 'stop', rid))['ok']
            receive(ag, 'stop')


def test_scheduled_slot_inside_window_is_skipped_with_event(demo, seeded):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    add_run(seeded, good, simulation=True, ended=T0 - timedelta(minutes=10))
    slot_id = add_slot(seeded, good)
    clock[0] = T0 + timedelta(minutes=3)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        run_ticks(client, sched, agent, 5)
        assert (slot_row(seeded, slot_id)['state'], slot_row(seeded, slot_id)['code']) == (
            'SKIPPED', 'DUPLICATE_INSPECTION')
        assert 'run.start' not in agent.kinds()
    skipped = [d for _, d in events(seeded, 'SCHEDULE_RUN_SKIPPED')]
    assert [(d['slot_id'], d['reason']) for d in skipped] == [(str(slot_id), 'DUPLICATE_INSPECTION')]


def test_scheduled_slot_outside_window_starts(demo, seeded):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    add_run(seeded, good, simulation=True, ended=T0 - timedelta(minutes=300))
    slot_id = add_slot(seeded, good)
    clock[0] = T0 + timedelta(minutes=3)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
