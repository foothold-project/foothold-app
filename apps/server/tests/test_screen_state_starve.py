"""느린 화면에서 사건이 꾸준히 오는 로봇의 state 가 굶지 않는다 (Claude 5 차 검증 12/06 · VERIFY-SENDQUEUE5.md 2 절).

591a75f65 는 그 로봇의 한 번뿐인 메시지가 큐에 남아 있으면 state 표 차례를 건너뛰기만 했다. 그래서 프레임당 0.05 초 화면에
사건 10 Hz, 0.2 초 화면에 사건 2 Hz 면 그 로봇 state 가 6~8 초 동안 0~1 번만 나갔다. 이제 그런 로봇은 지금 state 의 사본을
대기 메시지 뒤에 하나 넣는다. 화면 보내기 지연 · 사건 빈도 · 로봇 수를 바꿔 사건을 받는 로봇 (A) 의 state 간격을 잰다.
"""
import asyncio
from contextlib import ExitStack
import json
import time
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.leases import Effect
from apps.server.fh_server.models import Robot
from apps.server.fh_server.security import digest
from apps.server.tests.conftest import login
from apps.server.tests.test_realtime import hello, receive, reply, rt, screen, send, state  # noqa: F401
from apps.server.tests.test_realtime_review import run

DURATION = 6.0


async def _clock(rt):
    return rt.clock()


# (화면 보내기 지연 초, A 사건 Hz, 로봇 수, A state 간격 상한 초)
# 16 대 · 0.05 초 화면은 초당 20 프레임 중 사건이 10 을 쓰고 남은 10 을 16 대가 나눠, 어떤 순서로도 로봇마다 1.6 초
# 간격이 바닥이다 (보내기 대역 한계). 그래서 상한을 2.5 초로 둔다. 0.2 초 화면 16 대는 한 바퀴만 3.2 초라 넣지 않는다.
# 0.2 초 화면 · 2 대 · 2 Hz 는 1 초 다섯 칸을 서버 ping 1 · 사건 2 · A 1 · B 1 이 꽉 채워 간격 1.0 초가 바닥이다 (6 차 고침
# 12/06 측정). 부하로 한 칸이 0.2 초보다 길어지면 그만큼 늘어난다 (칸 0.28 초면 1.4 초): 순서로 줄일 수 없는 대역 한계.
CASES = [(0.05, 10, 2, 1.2), (0.2, 2, 2, 1.2), (0.05, 10, 16, 2.5)]


@pytest.mark.parametrize('send_delay,event_hz,robots,limit', CASES)
def test_robot_with_steady_events_still_gets_state(client, seeded, rt, send_delay, event_hz, robots, limit):
    engine = create_engine(seeded['urls']['migrate'])
    extra = [uuid4() for _ in range(robots - 1)]
    with DBSession(engine) as db:
        for i, rid in enumerate(extra):
            db.add(Robot(id=rid, org_id=seeded['org'], name=f'starve-{i}', model='unitree_go2',
                         owner_user_id=seeded['users']['one'], simulation=True,
                         agent_token_hash=digest('fake-test-' + str(rid))))
        db.commit()
    engine.dispose()
    a = str(seeded['robots']['mine'])
    fleet = [a, *map(str, extra)]
    assert login(client).status_code == 200
    log = []
    with ExitStack() as stack:
        ags = {}
        for rid in fleet:
            ag = stack.enter_context(client.websocket_connect('wss://testserver/api/v1/agent/ws',
                headers={'authorization': 'Bearer fake-test-' + rid}))
            ag.send_json(hello())
            receive(ag, 'lease')
            receive(ag, 'stop')
            ag.send_json(dict(state(20, stop_ref=ag.stop_ref), latched=False, speed=0, battery={'soc': 0.0}))
            ags[rid] = ag
        ws = stack.enter_context(screen(client, {'origin': 'https://testserver'}))
        assert reply(ws, send(ws, 'sub', robots=fleet, streams=['state']))['ok']
        for _ in fleet:
            receive(ws, 'state', timeout=5)
        peer = next(p for p in rt.screens.values() if p.actor.client == 'web')
        sock = peer.socket
        real_json, real_text = sock.send_json, sock.send_text
        stats = {'qmax': 0}

        def record(body):
            if body.get('t') in ('state', 'event'):
                log.append((rt.clock(), body['t'], body.get('robot'), (body.get('battery') or {}).get('soc')))

        async def send_json(body, *args, **kw):
            await asyncio.sleep(send_delay)
            record(body)
            return await real_json(body, *args, **kw)

        async def send_text(text, *args, **kw):
            await asyncio.sleep(send_delay)
            record(json.loads(text))
            return await real_text(text, *args, **kw)

        async def install():
            sock.send_json, sock.send_text = send_json, send_text

            async def events():
                n = 0
                while True:
                    n += 1
                    rt.apply([Effect('screens', a, {'t': 'event', 'code': 'RUN_HANDOVER_FAILED', 'data': {'probe': n}})])
                    stats['qmax'] = max(stats['qmax'], peer.queue.qsize())
                    await asyncio.sleep(1 / event_hz)
            stats['task'] = asyncio.get_running_loop().create_task(events())
            return rt.clock()

        t0 = run(client, install)
        tick = 0
        end = time.monotonic() + DURATION
        while time.monotonic() < end:
            tick += 1
            for rid in fleet:
                ags[rid].send_json(dict(state(20, stop_ref=ags[rid].stop_ref), latched=False, speed=0,
                                        battery={'soc': round(tick * 0.01, 2)}))
            time.sleep(0.1)

        async def stop():
            stats['task'].cancel()
            return rt.clock()
        t_end = run(client, stop)
        assert not peer.closing and peer.close_reason is None

    def gap(rid):
        times = [t0] + [t for t, kind, r, _ in log if kind == 'state' and r == rid and t >= t0] + [t_end]
        return max(y - x for x, y in zip(times, times[1:])), len(times) - 2
    a_gap, a_frames = gap(a)
    others = [gap(rid)[0] for rid in fleet[1:]]
    events = sum(1 for _, kind, r, _ in log if kind == 'event' and r == a)
    print('STARVE ' + json.dumps({'send_delay': send_delay, 'event_hz': event_hz, 'robots': robots,
                                  'queue_max': stats['qmax'], 'A_frames': a_frames, 'A_max_gap_s': round(a_gap, 3),
                                  'others_max_gap_s': round(max(others), 3), 'A_events': events}), flush=True)
    assert a_gap <= limit, a_gap
    assert max(others) <= limit, max(others)
    assert events >= DURATION * event_hz * 0.6  # 사건도 굶지 않는다


def test_state_flows_again_after_revoke_and_resubscribe(client, seeded, rt):
    """사본 (_state_snap) 이 큐에 있을 때 권한을 회수하고 같은 연결로 다시 구독해도 그 로봇 state 가 다시 흐른다.

    Claude 6 차 검증 12/06 (VERIFY-SENDQUEUE6.md 1 절): 회수는 큐의 사본을 버리면서 state_snapped 에서 그 로봇을 지우지
    않아, 다시 구독한 뒤 11 초 동안 A 1 프레임 · B 38 프레임이었다.
    """
    engine = create_engine(seeded['urls']['migrate'])
    b = uuid4()
    with DBSession(engine) as db:
        db.add(Robot(id=b, org_id=seeded['org'], name='snap-b', model='unitree_go2', owner_user_id=seeded['users']['one'],
                     simulation=True, agent_token_hash=digest('fake-test-' + str(b))))
        db.commit()
    engine.dispose()
    a = str(seeded['robots']['mine'])
    fleet = [a, str(b)]
    assert login(client).status_code == 200
    log = []
    with ExitStack() as stack:
        ags = {}
        for rid in fleet:
            ag = stack.enter_context(client.websocket_connect('wss://testserver/api/v1/agent/ws',
                headers={'authorization': 'Bearer fake-test-' + rid}))
            ag.send_json(hello())
            receive(ag, 'lease')
            receive(ag, 'stop')
            ag.send_json(dict(state(20, stop_ref=ag.stop_ref), latched=False, speed=0, battery={'soc': 0.0}))
            ags[rid] = ag
        ws = stack.enter_context(screen(client, {'origin': 'https://testserver'}))
        assert reply(ws, send(ws, 'sub', robots=fleet, streams=['state']))['ok']
        for _ in fleet:
            receive(ws, 'state', timeout=5)
        peer = next(p for p in rt.screens.values() if p.actor.client == 'web')
        sock = peer.socket
        real_json, real_text = sock.send_json, sock.send_text
        st = {'revoked': False}

        def record(body):
            if body.get('t') == 'state':
                log.append((rt.clock(), body.get('robot')))

        async def send_json(body, *args, **kw):
            await asyncio.sleep(0.2)
            record(body)
            return await real_json(body, *args, **kw)

        async def send_text(text, *args, **kw):
            await asyncio.sleep(0.2)
            record(json.loads(text))
            return await real_text(text, *args, **kw)

        async def install():
            sock.send_json, sock.send_text = send_json, send_text

            async def events():
                n = 0
                while True:  # 2 Hz 사건으로 A 의 사본을 큐에 넣고, 사본이 큐에 있는 순간 회수한다
                    n += 1
                    rt.apply([Effect('screens', a, {'t': 'event', 'code': 'RUN_HANDOVER_FAILED', 'data': {'probe': n}})])
                    if a in peer.state_snapped and any(i.get('_state_snap') == a for i in list(peer.queue._queue)):
                        rt.revoke_robot_peer(peer, a, force=True)
                        st['revoked'] = True
                        return
                    await asyncio.sleep(0.5)
            st['task'] = asyncio.get_running_loop().create_task(events())

        run(client, install)
        tick = 0
        resub_at = None
        end = time.monotonic() + 30
        while time.monotonic() < end:
            tick += 1
            for rid in fleet:
                ags[rid].send_json(dict(state(20, stop_ref=ags[rid].stop_ref), latched=False, speed=0,
                                        battery={'soc': round(tick * 0.01, 2)}))
            if st['revoked'] and resub_at is None:
                send(ws, 'sub', robots=fleet, streams=['state'])  # 웹이 같은 연결로 다시 구독
                resub_at = time.monotonic()
                end = resub_at + 6
            time.sleep(0.1)
        assert st['revoked'], 'A 의 사본이 큐에 있는 순간을 잡지 못함'

        async def finish():
            st['task'].cancel()
            return rt.clock(), sorted(peer.state_snapped), a in peer.subscriptions
        t_end, snapped, subscribed = run(client, finish)
        assert not peer.closing and peer.close_reason is None
    assert subscribed, '다시 구독이 받아들여지지 않음'
    later = [r for t, r in log if t >= t_end - 4.5]  # 다시 구독하고 1 초 넘게 지난 뒤
    print('SNAPREVOKE ' + json.dumps({'A': later.count(a), 'B': later.count(str(b)), 'snapped': snapped}), flush=True)
    assert later.count(a) >= 3, (later.count(a), later.count(str(b)), snapped)
