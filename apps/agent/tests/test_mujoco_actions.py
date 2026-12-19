import asyncio
import os
from pathlib import Path
import shutil
import time
from uuid import uuid4

import pytest

from foothold_agent.link.session import Session
from foothold_agent.mujoco_bridge.actions import SimActions, child_result
from foothold_agent.mujoco_bridge.node import MujocoNode
from test_mujoco_posture import Clock, cloud, telemetry


def action(lease, name='Hello', request_id='screen-action'):
    return dict(t='action', lease_id=lease, action=name, request_id=request_id)


def test_session_only_reports_completion_for_current_child_request():
    clock, sent = Clock(), []
    session = Session(now=clock)
    session.action_handler = SimActions(sent.append, now=clock)
    session.connect()
    lease = str(uuid4())
    session.receive(dict(t='lease', lease_id=lease, holder_type='USER'))
    session.core.latch = False
    sample = telemetry('STANDING', clock())
    session.update_telemetry(sample)
    session.receive(action(str(uuid4())))
    assert session._state()['action_result']['code'] == 'NOT_AUTHORIZED'
    assert sent == []

    session.receive(action(lease))
    assert session._state()['action_result']['status'] == 'RUNNING'
    assert sent and sent[0]['t'] == 'action' and sent[0]['action'] == 'Hello'
    session.receive(dict(t='cmd', lease_id=lease, seq=1, axes=[0.5, 0, 0]))
    assert session.core.intent == (0, 0, 0)
    record = (sent[0]['request_id'], 'Hello', 'SUCCEEDED', 'CONFIRMED')
    session.update_telemetry(dict(sample, action_sample=('previous', *record[1:])))
    assert session._state()['action_result']['status'] == 'RUNNING'
    session.update_telemetry(dict(sample, action_sample=record))
    report = session._state()['action_result']
    assert report['request_id'] == 'screen-action' and report['status'] == 'SUCCEEDED'
    assert session.core.latch is False and session.core.need_neutral is True


def test_rise_sit_goes_to_child_and_its_result_is_read():
    # Sit holds the sitting body (posture.mjs); RiseSit stands it up. Both must pass the parent like the other stock names.
    clock, sent = Clock(), []
    actions = SimActions(sent.append, now=clock)
    sample = telemetry('UNKNOWN', clock())
    assert actions.request(action('lease', 'RiseSit'), authorized=True, moving=False, latched=False,
                           telemetry=sample, busy=False)
    assert sent[-1]['action'] == 'RiseSit'
    raw = dict(action_result=dict(request_id=sent[-1]['request_id'], action='RiseSit', status='SUCCEEDED', code='CONFIRMED'))
    assert child_result(raw) == (sent[-1]['request_id'], 'RiseSit', 'SUCCEEDED', 'CONFIRMED')


def test_damp_needs_confirmation_like_the_real_agent():
    # go2_direct actions.DANGEROUS: Damp without confirmed=True is CONFIRM_REQUIRED and never reaches the body.
    clock, sent = Clock(), []
    actions = SimActions(sent.append, now=clock)
    sample = telemetry('STANDING', clock())
    assert not actions.request(action('lease', 'Damp', 'd1'), authorized=True, moving=False, latched=False,
                               telemetry=sample, busy=False)
    assert actions.result['code'] == 'CONFIRM_REQUIRED' and sent == []
    assert actions.request(dict(action('lease', 'Damp', 'd2'), confirmed=True), authorized=True, moving=False,
                           latched=False, telemetry=sample, busy=False)
    assert sent[-1]['action'] == 'Damp'
    raw = dict(action_result=dict(request_id=sent[-1]['request_id'], action='Damp', status='SUCCEEDED', code='CONFIRMED'))
    assert child_result(raw) == (sent[-1]['request_id'], 'Damp', 'SUCCEEDED', 'CONFIRMED')


def test_damp_is_the_one_action_allowed_while_latched():
    # 힘 빼기 단추는 정지 잠금 뒤에만 보인다 (PC 로봇 탭). 다른 동작은 잠금이면 STOPPED 그대로 (점검 1946)
    clock, sent = Clock(), []
    actions = SimActions(sent.append, now=clock)
    sample = telemetry('STANDING', clock())
    assert not actions.request(action('lease', 'Hello', 'h1'), authorized=True, moving=False, latched=True,
                               telemetry=sample, busy=False)
    assert actions.result['code'] == 'STOPPED' and sent == []
    assert actions.request(dict(action('lease', 'Damp', 'd1'), confirmed=True), authorized=True, moving=False,
                           latched=True, telemetry=sample, busy=False)
    assert sent[-1]['action'] == 'Damp'


@pytest.mark.parametrize(('interruption', 'code'), [
    ('stop', 'STOPPED'), ('lease', 'LEASE_CHANGED'), ('disconnect', 'DISCONNECTED'),
])
def test_hub_cancels_running_action_and_ignores_late_child_success(interruption, code):
    h, observer, _ = cloud()
    sent = []
    session = h.hub.session
    session.action_handler = SimActions(sent.append, now=h.clock)
    lease = str(uuid4())
    observer.receive(dict(t='lease', lease_id=lease, holder_type='USER'))
    session.core.latch = False
    sample = telemetry('STANDING', h.clock())
    session.update_telemetry(sample)
    observer.receive(action(lease))
    assert observer._state()['action_result']['status'] == 'RUNNING'
    observer.receive(dict(t='cmd', lease_id=lease, user_id=str(uuid4()), seq=1, axes=[0, 0, 0]))
    assert session.action_busy and h.hub.owner is None

    if interruption == 'disconnect':
        observer.disconnect()
    elif interruption == 'lease':
        observer.receive(dict(t='lease', lease_id=str(uuid4()), holder_type='USER'))
    else:
        observer.receive(dict(t='stop', stop_ref=1))
    assert sent[-1] == {'t': 'action.cancel', 'request_id': sent[0]['request_id']}
    session.update_telemetry(dict(sample, action_sample=(sent[0]['request_id'], 'Hello', 'SUCCEEDED', 'CONFIRMED')))
    report = observer._state()['action_result']
    assert report['status'] == 'FAILED' and report['code'] == code


@pytest.mark.skipif(not (os.environ.get('FH_SIM_SRC') and os.environ.get('FH_SIM_ORT_NODE')),
                    reason='MuJoCo and START assets required')
def test_action_round_trip_across_real_child_pipes():
    child = Path(__file__).resolve().parents[2] / 'simagent' / 'child.mjs'

    async def run():
        session = Session()
        bridge = MujocoNode([shutil.which('node'), str(child)], cwd=str(child.parent))
        session.action_handler = SimActions(bridge.action)
        sink = None

        def apply(effects):
            if sink is not None:
                for command in effects.motion:
                    sink.apply(command)

        async def until(predicate, timeout=25):
            deadline = time.monotonic() + timeout
            next_ping = 0
            while time.monotonic() < deadline:
                if time.monotonic() >= next_ping:
                    apply(session.receive(dict(t='ping', ping_id='test')))
                    next_ping = time.monotonic() + .5
                apply(session.tick())
                report = session._state()
                if predicate(report):
                    return report
                await asyncio.sleep(.025)
            pytest.fail(f'Child condition timed out: {report.get("action_result")}')

        try:
            sink = await bridge.start(lambda raw: apply(session.on_robot_state(raw)),
                                      on_telemetry=session.update_telemetry)
            apply(session.connect())
            lease = str(uuid4())
            apply(session.receive(dict(t='lease', lease_id=lease, holder_type='USER')))
            after_stop = session.core.state_seq
            await until(lambda _: session.core.state_seq > after_stop and session.core.st['stop_requested']
                        and session.core.st['sim_t'] > 2)
            apply(session.receive(dict(t='unlock', lease_id=lease, stop_gen=session.core.stop_gen)))
            await until(lambda _: not session.core.latch and
                        session.core.st['sim_t'] > 2 and
                        (session._telemetry.get('posture_sample') or (None,))[0] == 'STANDING' and
                        session._telemetry['posture_sample'][1] is True)
            async def succeeded(request_id):
                report = await until(lambda row: (row.get('action_result') or {}).get('request_id') == request_id
                                     and row['action_result']['status'] != 'RUNNING')
                assert report['action_result']['status'] == 'SUCCEEDED', report['action_result']
                return report

            apply(session.receive(action(lease, name='Stretch')))
            await until(lambda row: (row.get('action_result') or {}).get('code') == 'STARTED')
            done = await succeeded('screen-action')
            assert done['posture']['state'] == 'STANDING'

            # Sit stays seated (the wire has no SITTING: UNKNOWN, like the real Go2's factory sit) until RiseSit.
            await until(lambda _: session._telemetry['posture_sample'][1] is True)
            apply(session.receive(action(lease, name='Sit', request_id='sit')))
            seated = await succeeded('sit')
            assert seated['posture']['state'] == 'UNKNOWN'
            await until(lambda _: session._telemetry['posture_sample'][1] is True)
            apply(session.receive(action(lease, name='RiseSit', request_id='rise')))
            risen = await succeeded('rise')
            assert risen['posture']['state'] == 'STANDING'

            await until(lambda _: session._telemetry['posture_sample'][1] is True)
            apply(session.receive(action(lease, name='Stretch', request_id='cancel')))
            await until(lambda row: (row.get('action_result') or {}).get('code') == 'STARTED')
            apply(session.receive(dict(t='stop', stop_ref=1)))
            stopped = await until(lambda _: session.core.st['stop_requested'])
            assert stopped['action_result']['code'] == 'STOPPED'
            assert stopped['latched']
            assert stopped['applied'] == [0, 0, 0]
        finally:
            bridge.close()

    asyncio.run(run())
