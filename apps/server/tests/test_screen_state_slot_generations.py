"""관제 화면 state 표 (_state_slot) 가 한 번뿐인 메시지를 앞지르지 않음 (Claude 4 차 검증 VERIFY-SENDQUEUE4.md 역전 재현을 옮긴 시험, generations).

표가 큐 앞에 남아 있어도 최신 state 는 그보다 먼저 들어온 사건 · STOP 잠금 확인 뒤에 나가야 한다 (8325d9526 은 해제 → 잠김 → 해제).
"""
import asyncio
from contextlib import ExitStack
import json
import os
from pathlib import Path
from uuid import uuid4

import pytest
from starlette.websockets import WebSocketDisconnect

from apps.server.fh_server.leases import Effect, LeaseError
from apps.server.fh_server.security import digest
from apps.server.tests.conftest import login
from apps.server.tests.test_realtime import app_token, hello, receive, reply, rt, screen, send, state, take
from apps.server.tests.test_realtime_review import run


@pytest.mark.parametrize("scenario", ["stop_then_unlock"])
def test_sendqueue_wire(client, seeded, rt, monkeypatch, scenario):
    fleet = [str(seeded['robots']['mine'])]
    robot = fleet[0]
    control = {}
    real_writer, real_access, real_refresh = rt.writer, rt.cached_access, rt.refresh_policy

    async def writer(peer, screen=False):
        if screen and peer.actor.client == 'web':
            control['writer'] = asyncio.current_task()
        await real_writer(peer, screen)

    def access(peer, robots, permission, **kw):
        if (control.get('armed') and permission == 'ROBOT_READ'
                and control.get('writer') is asyncio.current_task()):
            raise LeaseError('POLICY_STALE', 'injected writer policy read delay', 503)
        return real_access(peer, robots, permission, **kw)

    async def refresh(peer, **kw):
        if control.get('armed') and control.get('writer') is asyncio.current_task():
            control['blocked_at'] = rt.clock()
            control['entered'].set()
            await control['release'].wait()
        return await real_refresh(peer, **kw)

    monkeypatch.setattr(rt, 'writer', writer)
    monkeypatch.setattr(rt, 'cached_access', access)
    monkeypatch.setattr(rt, 'refresh_policy', refresh)
    assert login(client).status_code == 200

    with ExitStack() as stack:
        agents = []
        for rid in fleet:
            ag = stack.enter_context(client.websocket_connect('wss://testserver/api/v1/agent/ws',
                headers={'authorization': 'Bearer fake-test-' + rid}))
            ag.send_json(hello())
            receive(ag, 'lease')
            receive(ag, 'stop')
            ag.send_json(dict(state(20, stop_ref=ag.stop_ref), latched=False, speed=0))
            agents.append(ag)
        ag = agents[0]
        if scenario == 'stop_then_unlock':
            owner = stack.enter_context(screen(client, app_token(client)))
            lease = take(owner, ag, robot, gen=20)
            assert reply(owner, send(owner, 'unlock', robot, lease_id=lease, stop_gen=20))['ok']
            assert receive(ag, 'unlock')['stop_gen'] == 20
            ag.send_json(dict(state(20, stop_ref=ag.stop_ref), latched=False, speed=0))
        ws = stack.enter_context(screen(client, {'origin': 'https://testserver'}))
        assert reply(ws, send(ws, 'sub', robots=fleet, streams=['state']))['ok']
        seen = set()
        while len(seen) < len(fleet):
            first = receive(ws, 'state')
            assert first['connection'] == 'ONLINE'
            seen.add(first['robot'])
        assert seen == set(fleet)
        peer = next(peer for peer in rt.screens.values() if peer.actor.client == 'web')
        assert peer.actor.client == 'web'

        async def arm():
            control.update(armed=True, release=asyncio.Event(), entered=asyncio.Event())
            await asyncio.wait_for(control['entered'].wait(), 2)
            return peer.state_sent

        async def tick(after):
            async with asyncio.timeout(2):
                while peer.state_sent <= after and peer.close_reason is None:
                    await asyncio.sleep(.005)
            return peer.state_sent

        async def mark(n):
            rt.apply([Effect('screens', robot, {'t': 'event',
                                               'code': 'RUN_HANDOVER_FAILED', 'data': {'probe': n}})])

        async def where():
            queued = [item.get('_delivery', item.get('_notice', item)) for item in peer.queue._queue]
            states = [item for item in queued if item.get("t") == "state"]
            queue_order = [
                ["slot"] if "_state_slot" in item else
                ["state", item.get("stop_gen"), item.get("latched")] if item.get("t") == "state" else
                ["event", item.get("data", {}).get("probe")] if item.get("t") == "event" else
                [item.get("t")]
                for item in queued if "_state_slot" in item or item.get("robot") == robot
            ]
            return {'close_reason': peer.close_reason, 'q': len(queued),
                    'queue_order': queue_order, 'states': len(states), 'robots': len({item['robot'] for item in states}),
                    'focus': [(x['stop_gen'], x['latched'], x['stop_applied'],
                               bool(x['run_result'])) for x in states if x['robot'] == robot],
                    'duration': round(rt.clock() - control['blocked_at'], 3)}

        async def release():
            control['armed'] = False
            control['release'].set()

        initial_tick = run(client, arm)
        old_tick = run(client, lambda: tick(initial_tick))
        run(client, lambda: mark(1))
        stop_ack = reply(ws, send(ws, 'stop', robot))
        assert stop_ack['ok'] and stop_ack['delivered'] is True
        stop = receive(ag, 'stop')
        result = dict(request_id='probe-run-result', op='resume', run_id=str(uuid4()),
                      status='REJECTED', code='RUN_STOPPED')
        ag.send_json(dict(state(21, stop_ref=stop['stop_ref'], run_result=result),
                          speed=0, safety_reason='INPUT_GAP'))

        async def observed(gen, latched, has_result):
            async with asyncio.timeout(1):
                while True:
                    snapshot = rt.agents[robot].state
                    if (snapshot['stop_gen'] == gen and snapshot['latched'] is latched
                            and bool(snapshot.get('run_result')) == has_result):
                        return peer.state_sent
                    await asyncio.sleep(.005)

        echoed = run(client, lambda: observed(21, True, True))
        assert echoed >= old_tick
        run(client, lambda: tick(echoed))
        run(client, lambda: mark(2))

        async def announce():
            rt.apply([rt.arbiter.announce(robot)])

        run(client, announce)
        latched = scenario != 'stop_then_unlock'
        if not latched:
            # The second screen holds the lease and can issue an explicit unlock
            # once the agent confirmed the STOP, while the observer writer waits.
            assert reply(owner, send(owner, 'unlock', robot, lease_id=lease, stop_gen=21))['ok']
            assert receive(ag, 'unlock')['stop_gen'] == 21
        ag.send_json(dict(state(21, stop_ref=stop['stop_ref']), latched=latched, speed=0))
        cleared = run(client, lambda: observed(21, latched, False))
        final_transition_tick = run(client, lambda: tick(cleared))
        stop2_ack = reply(ws, send(ws, "stop", robot))
        assert stop2_ack["ok"] and stop2_ack["delivered"]
        stop2 = receive(ag, "stop")
        ag.send_json(dict(state(22, stop_ref=stop2["stop_ref"]), speed=0))
        await_state_22 = run(client, lambda: observed(22, True, False))
        final_transition_tick = run(client, lambda: tick(await_state_22))
        # A subsequent steady sample marks the robot dirty again without moving
        # the already queued marker from ahead of the STOP and unlock reports.
        run(client, lambda: tick(final_transition_tick))
        run(client, lambda: mark(3))
        if scenario == 'stall_2s':
            async def wait_until_two_seconds():
                await asyncio.sleep(max(0, 2 - (rt.clock() - control['blocked_at'])))
            run(client, wait_until_two_seconds)
        measured = run(client, where)
        run(client, release)

        wire, focused_frames = [], []
        try:
            while True:
                frame = receive(ws, timeout=4)
                if frame.get('robot') == robot:
                    if frame['t'] == 'state':
                        focused_frames.append(frame)
                        wire.append(['state', frame['stop_gen'], frame['latched'],
                                     frame['stop_applied'], bool(frame['run_result']), frame['safety_reason']])
                    elif frame['t'] == 'event' and 'probe' in frame['data']:
                        wire.append(['event', frame['data']['probe']])
                    elif frame['t'] == 'lease':
                        wire.append(['lease'])
                if frame.get("t") == "event" and frame.get("data", {}).get("probe") == 3:
                    break
        except WebSocketDisconnect as close:
            wire.append(['close', close.code])
        print(json.dumps({'scenario': scenario, **measured, 'wire': wire}))
        if scenario == 'stop_then_unlock' and os.environ.get('FH_SENDQUEUE_FRAMES'):
            Path(os.environ['FH_SENDQUEUE_FRAMES']).write_text(
                json.dumps({'robot': robot, 'reply': stop_ack, 'states': focused_frames}) + '\n')

        assert measured['close_reason'] is None
        stop_generations = [row[1] for row in wire if row[0] == "state"]
        print(json.dumps({"stop_generations": stop_generations, "order_reversed":
                          any(a > b for a, b in zip(stop_generations, stop_generations[1:]))}))
        if False:
            assert stop_generations.index(22) < stop_generations.index(21)
            assert stop_generations[-1] == 22
        else:
            assert stop_generations == sorted(stop_generations)
