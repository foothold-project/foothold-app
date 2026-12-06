"""관제 화면 state 합치기 · 흔들리는 장치 보고 (Codex 2 차 재현 VERIFY-SENDQUEUE2-CODEX.md 11:45 §1) 와
잠금 풀린 16 대 속도 0.049 ↔ 0.051 (Codex 3 차 VERIFY-SENDQUEUE3-CODEX.md 12:19 §1, speed_jitter_events) 을 옮긴 시험.

로봇 16 대가 두 틱마다 장치 OK ↔ MISSING (또는 Go2 코드 0 ↔ 2010) 을 보고하고 관제 writer 가 2 초 막혀도, 장치 상태는
표시 값이라 로봇마다 최신 하나로 합쳐 큐가 차지 않고 (98cd801c4 는 1.5 초에 1013), 큐에 넣은 사건은 순서대로 도착한다.
"""
import asyncio
from contextlib import ExitStack
import json
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession
from starlette.websockets import WebSocketDisconnect

from apps.server.fh_server.leases import Effect, LeaseError
from apps.server.fh_server.models import Robot
from apps.server.fh_server.security import digest
from apps.server.tests.conftest import login
from apps.server.tests.test_realtime import hello, receive, reply, rt, screen, send, state
from apps.server.tests.test_realtime_review import run


def agent_sample(index, tick, scenario):
    blink = scenario.startswith('fleet_5hz') or (scenario == 'one_robot_5hz' and index == 0)
    changed = blink and ((tick + index % 2) // 2) % 2 == 1
    code_only = scenario == 'fleet_5hz_accepted_code'
    missing = changed and not code_only
    raw_code = 2010 if changed and code_only else 0
    device = {'key': 'go2-sport', 'kind': 'OTHER', 'label': '기체 기본 보행 상태',
              'state': 'MISSING' if missing else 'OK'}
    if code_only:
        device['status_code'] = {'raw': raw_code, 'level': 'ACCEPTED' if raw_code else 'OK', 'reason': None}
    temp = 40 + tick % 3
    speed = 0
    if scenario == 'speed_jitter_events':  # Codex 3 차 (12:19): 잠금 풀린 16 대 속도가 0.05 경계를 오간다
        speed = 0.049 if ((tick + index % 2) // 2) % 2 else 0.051
    return dict(state(20, stop_ref=0), latched=False, speed=speed,
                battery={'soc': 80 + tick / 100},
                robot_info={'source': 'GO2_DDS', 'attitude': {'roll': 0.0, 'pitch': 0.0},
                            'error_code': None if missing else raw_code, 'fallen': False,
                            'fallen_source': 'imu_tilt_estimate',
                            'temperature': {'joints': [temp] * 12, 'battery': [temp] * 4,
                                            'imu': temp, 'body': [temp] * 2, 'age_s': 0.025}},
                devices_changed=[device])


@pytest.mark.parametrize('scenario', ['numeric_only', 'one_robot_5hz', 'fleet_5hz',
                                      'fleet_5hz_events', 'fleet_5hz_accepted_code', 'speed_jitter_events'])
def test_screen_writer_jitter(client, seeded, rt, monkeypatch, scenario):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        fleet = [seeded['robots']['mine']]
        for idx in range(15):
            rid = uuid4()
            db.add(Robot(id=rid, org_id=seeded['org'], name=f'jitter-{idx}',
                         model='unitree_go2', owner_user_id=seeded['users']['one'],
                         simulation=True, agent_token_hash=digest('fake-test-' + str(rid))))
            fleet.append(rid)
        db.commit()
    engine.dispose()
    fleet = [str(rid) for rid in fleet]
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

    real_mark_retry = rt.mark_retry

    def mark_retry(peer, reason):
        if peer.actor and peer.actor.client == 'web' and 'closed_at' not in control:
            control['closed_at'] = rt.clock()
        return real_mark_retry(peer, reason)

    monkeypatch.setattr(rt, 'writer', writer)
    monkeypatch.setattr(rt, 'cached_access', access)
    monkeypatch.setattr(rt, 'refresh_policy', refresh)
    monkeypatch.setattr(rt, 'mark_retry', mark_retry)
    assert login(client).status_code == 200

    with ExitStack() as stack:
        agents = []
        for idx, rid in enumerate(fleet):
            ag = stack.enter_context(client.websocket_connect('wss://testserver/api/v1/agent/ws',
                headers={'authorization': 'Bearer fake-test-' + rid}))
            ag.send_json(hello())
            receive(ag, 'lease')
            receive(ag, 'stop')
            ag.send_json(agent_sample(idx, 0, scenario))
            agents.append(ag)
        ws = stack.enter_context(screen(client, {'origin': 'https://testserver'}))
        assert reply(ws, send(ws, 'sub', robots=fleet, streams=['state']))['ok']
        seen = set()
        while len(seen) < len(fleet):
            frame = receive(ws, 'state')
            assert frame['connection'] == 'ONLINE'
            assert frame['robot_info']['temperature']['joints'][0] == 40
            assert frame['battery']['soc'] == 80
            assert frame['devices'][0]['state'] == 'OK'
            seen.add(frame['robot'])
        assert seen == set(fleet)
        peer = next(peer for peer in rt.screens.values() if peer.actor.client == 'web')

        async def inject():
            control.update(armed=True, release=asyncio.Event(), entered=asyncio.Event())
            await asyncio.wait_for(control['entered'].wait(), 2)
            begin = control['blocked_at']
            ticks = []
            key_counts = []
            try:
                for n in range(1, 22):
                    if peer.close_reason is not None or rt.clock() - begin >= 2.0:
                        break
                    sent = peer.state_sent
                    frames = [agent_sample(i, n, scenario) for i in range(len(fleet))]
                    await asyncio.gather(*(ag._receive_tx.send(
                        {'type': 'websocket.receive', 'text': json.dumps(frame)})
                        for ag, frame in zip(agents, frames)))
                    async with asyncio.timeout(1):
                        while any(rt.agents[rid].state['battery']['soc'] != frames[i]['battery']['soc']
                                  for i, rid in enumerate(fleet)):
                            await asyncio.sleep(.002)
                    assert all(rt.agents[rid].state['devices'][0]['state'] == frames[i]['devices_changed'][0]['state']
                               and rt.agents[rid].state['robot_info']['error_code'] == frames[i]['robot_info']['error_code']
                               and rt.agents[rid].state['robot_info']['temperature']['joints'][0] ==
                               frames[i]['robot_info']['temperature']['joints'][0]
                               for i, rid in enumerate(fleet))
                    async with asyncio.timeout(1):
                        while peer.state_sent <= sent and peer.close_reason is None:
                            await asyncio.sleep(.002)
                    if scenario in ('fleet_5hz_events', 'speed_jitter_events') and n in (2, 4):
                        rt.apply([Effect('screens', fleet[0], {
                            't': 'event', 'code': 'RUN_HANDOVER_FAILED', 'data': {'probe': n},
                        })])
                    if scenario in ('fleet_5hz_events', 'speed_jitter_events') and n == 3:
                        rt.apply([rt.arbiter.announce(fleet[0])])
                    ticks.append([n, round(rt.clock() - begin, 3), peer.queue.qsize()])
                    key_counts.append(len(set(peer.state_keys.values())))
                await asyncio.sleep(max(0, 2 - (rt.clock() - begin)))
                bodies = [entry.get('_delivery', entry.get('_notice', entry)) for entry in peer.queue._queue]
                queued_markers = [body['data']['probe'] for body in bodies
                                  if body.get('t') == 'event' and 'probe' in body.get('data', {})]
                return {
                    'scenario': scenario, 'ticks': ticks, 'max_keys': max(key_counts),
                    'peak_queue': max(tick[2] for tick in ticks), 'close_reason': peer.close_reason,
                    'queued_markers': queued_markers,
                    'close_after_s': (round(control['closed_at'] - begin, 3)
                                      if 'closed_at' in control else None),
                }
            finally:
                control['armed'] = False
                control['release'].set()

        measurement = run(client, inject)
        # 대기가 풀린 뒤 연결이 살아 있고, 큐에 있던 사건이 순서대로 오고, 로봇마다 state 가 계속 온다
        delivered_markers, seen = [], {}
        for _ in range(400):
            frame = receive(ws)
            if frame.get('t') == 'event' and 'probe' in frame.get('data', {}):
                delivered_markers.append(frame['data']['probe'])
            if frame.get('t') == 'state':
                seen[frame['robot']] = seen.get(frame['robot'], 0) + 1
            if len(seen) == len(fleet) and min(seen.values()) >= 3:
                break
        assert len(seen) == len(fleet) and min(seen.values()) >= 3, seen
        measurement['delivered_markers'] = delivered_markers
        print(json.dumps(measurement), flush=True)
        assert measurement['close_reason'] is None
        assert measurement['peak_queue'] <= 20, measurement
        if scenario in ('fleet_5hz_events', 'speed_jitter_events'):
            assert delivered_markers == [2, 4], measurement
