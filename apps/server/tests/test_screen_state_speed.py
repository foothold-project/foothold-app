"""관제 화면 state 합치기 · STOP 확인 속도 0 (Codex 2 차 재현 VERIFY-SENDQUEUE2-CODEX.md 11:45 §2 를 옮긴 시험).

잠긴 STOP 확인 state 에서 수평 속도만 0.20 → 0.00 으로 바뀐다. 웹 stopLine 은 속도 0.05 미만일 때만 「로봇 정지 확인」 을
띄우므로 이 바뀜은 합치면 안 된다 (98cd801c4 는 0.20 만 보내 정지 확인이 뜨지 않았다).
아래는 1 차 재현 설명.

관제 하나가 로봇 16 대 state 를 구독하고, 그 화면 writer 만 권한 확인 (refresh_policy) 에서 약 0.33 초 또는 2 초 멈춘다.
- 2 초 멈춰도 큐가 128 칸을 채우지 않아 1013 으로 끊지 않는다 (final7 은 send_queue_full).
- STOP 잠금 확인 · 임무 거절 (run_result) · INPUT_GAP · 잠금 해제 같은 전이 state 는 건너뛰지 않는다.
- 사건 · 조종권 프레임과 state 의 순서가 뒤바뀌지 않는다.
FH_SENDQUEUE_FRAMES 가 있으면 stop_then_unlock 의 실제 프레임을 거기 써서 웹 재생 시험에 쓴다.
"""
import asyncio
from contextlib import ExitStack
import json
import os
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession
from starlette.websockets import WebSocketDisconnect

from apps.server.fh_server.leases import Effect, LeaseError
from apps.server.fh_server.models import Robot
from apps.server.fh_server.security import digest
from apps.server.tests.conftest import login
from apps.server.tests.test_realtime import app_token, hello, receive, reply, rt, screen, send, state, take
from apps.server.tests.test_realtime_review import run


@pytest.mark.parametrize("scenario", ["stop_then_unlock"])
def test_sendqueue_wire(client, seeded, rt, monkeypatch, scenario):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        fleet = [seeded['robots']['mine']]
        for i in range(15):
            rid = uuid4()
            db.add(Robot(id=rid, org_id=seeded['org'], name=f'probe-{i}', model='unitree_go2',
                         owner_user_id=seeded['users']['one'], simulation=True,
                         agent_token_hash=digest('fake-test-' + str(rid))))
            fleet.append(rid)
        db.commit()
    engine.dispose()
    fleet = [str(rid) for rid in fleet]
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
        while len(seen) < 16:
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
            states = [item for item in queued if item.get('t') == 'state']
            return {'close_reason': peer.close_reason, 'q': len(queued),
                    'states': len(states), 'robots': len({item['robot'] for item in states}),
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
                          speed=0.20, safety_reason='INPUT_GAP'))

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
        ag.send_json(dict(state(21, stop_ref=stop["stop_ref"], run_result=result),
                          speed=0.0, safety_reason="INPUT_GAP"))
        async def wait_slow_report():
            async with asyncio.timeout(1):
                while rt.agents[robot].state["speed"] != 0.0:
                    await asyncio.sleep(.002)
            return peer.state_sent
        received_zero = run(client, wait_slow_report)
        run(client, lambda: tick(received_zero))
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
        run(client, lambda: tick(cleared))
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
                if frame.get('t') == 'state' and frame.get('robot') == robot and (
                        frame['stop_gen'] == 21 and frame['run_result'] is None):
                    break
        except WebSocketDisconnect as close:
            wire.append(['close', close.code])
        print(json.dumps({'scenario': scenario, **measured, 'wire': wire}))
        if scenario == 'stop_then_unlock' and os.environ.get('FH_SENDQUEUE2_FRAMES'):
            Path(os.environ['FH_SENDQUEUE2_FRAMES']).write_text(
                json.dumps({'robot': robot, 'reply': stop_ack, 'states': focused_frames}) + '\n')

        assert measured['close_reason'] is None
        # 큐의 주기 state 는 로봇마다 하나 + 이 로봇의 전이 둘 (STOP 잠금 확인 · 임무 결과 사라짐) 을 넘지 않는다
        assert measured["robots"] <= 1  # 큐에는 이 로봇의 전이만
        stopped_speeds = [frame["speed"] for frame in focused_frames
                          if frame.get("latched") is True and frame.get("stop_applied") is True]
        print(json.dumps({"stopped_speeds": stopped_speeds,
                          "measured": measured}), flush=True)
        assert stopped_speeds == [0.20, 0.0], stopped_speeds
        # 사건 · 조종권 순서 그대로, 전이 state 는 그 사이 제자리에
        assert [x for x in wire if x[0] != 'state'] == [['event', 1], ['event', 2], ['lease']], wire
        confirm = ['state', 21, True, True, True, 'INPUT_GAP']
        assert confirm in wire, wire
        assert wire.index(['event', 1]) < wire.index(confirm) < wire.index(['event', 2]), wire
        wire_states = [x for x in wire if x[0] == 'state']
        assert wire_states[0] == ['state', 20, False, None, False, None]
        assert wire_states[-1] == ['state', 21, latched, True if latched else None, False, None]
