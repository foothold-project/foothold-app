"""고정 시뮬 배터리 교체 끝은 서버 한 곳이 정한다 (Codex VERIFY-AME2-C4, 12/07).

예약기 (scheduler.Scheduler.charge) 가 칸 끝 시각에 닿아 낸 OFF 에만 done=true 를 싣고, 에이전트 (mujoco_bridge) 는 그 표시만
자식 (apps/simagent/child.mjs) 에 옮기며, 자식은 그 표시를 받으면 100 %. done 없는 OFF (사람 끄기 · 이른 중단) 는 교체 아님.
C4 재현 (ON 지연 0 · 15 · 200 ms × OFF +0 · +15 · +200 ms, 2 초 이른 끄기, 사람 끄기, 같은 자식 재연결, 새 자식 재기동, 만료 뒤
재연결) 을 실제 MuJoCo 자식으로 돌린다 (FH_SIM_SRC 없으면 건너뜀). 맨 앞 시험은 자식 없이 프레임만 본다."""
import json
import os
import queue
import subprocess
import threading
import time
from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import ScheduleSlot
from foothold_agent.mujoco_bridge.__main__ import charge_receiver
from foothold_agent.mujoco_bridge.node import MujocoNode

from .test_realtime import app_token, hello, receive, reply, screen, send
from .test_run_scheduler import add_slot, agent_ws, demo, frames  # noqa: F401

SIMAGENT = Path(__file__).resolve().parents[2] / 'simagent'
needs_sim = pytest.mark.skipif(not os.environ.get('FH_SIM_SRC'), reason='FH_SIM_SRC 없음 (MuJoCo 자식)')
RID = 'fixed-sim'
T = datetime(2026, 12, 7, 3, 0, tzinfo=timezone.utc)


def utc():
    return datetime.now(timezone.utc)


def bare_scheduler(clock=utc):
    """예약기의 충전 프레임 길만 (DB 없음): rt.put 이 받은 프레임을 sent 에 남긴다."""
    sent = []
    sched = scheduler.Scheduler.__new__(scheduler.Scheduler)
    peer = SimpleNamespace(simulation=True, closing=False, state={})
    sched.rt = SimpleNamespace(agents={RID: peer}, put=lambda p, f: sent.append((p, f)) or True, clock=time.monotonic)
    sched.charge_held, sched.charge_sent, sched.pending = set(), {}, {}
    sched.user_holds = lambda _: False
    sched.clock = clock
    return sched, sent


def new_peer(sched):
    sched.rt.agents[RID] = SimpleNamespace(simulation=True, closing=False, state={})
    return sched.rt.agents[RID]


def test_only_the_slot_end_off_is_done():
    end = T + timedelta(minutes=5)
    # 정상 끝: 고정 시뮬은 칸이 끝나면 charging() 에서 빠진다 ({}) . 그래도 OFF 가 가고 done
    sched, sent = bare_scheduler()
    sched.charge({RID: end}, at=T)
    sched.charge({RID: end}, at=end - timedelta(seconds=1))      # 같은 칸: 다시 보내지 않음
    sched.charge({}, at=end)
    sched.charge({}, at=end + timedelta(seconds=1))              # 끝난 뒤 틱: 더 보내지 않음
    assert [f for _, f in sent] == [{'t': 'sim.charge', 'on': True, 'until': '2026-12-07T03:05:00Z', 'done': False},
                                    {'t': 'sim.charge', 'on': False, 'until': None, 'done': True}]
    # 이른 중단 (정비 · 실행 시작 · 사람 조종이 막음): done 아님. 그 뒤 칸 끝이 와도 OFF 를 다시 내지 않음
    sched, sent = bare_scheduler()
    sched.charge({RID: end}, at=T)
    sched.charge({RID: end}, at=end - timedelta(seconds=2), blocked={RID})
    sched.charge({}, at=end)
    assert [f['done'] for _, f in sent] == [False, False]
    # 사람 끄기 (realtime.manual_charge_off → charge_off_now): done 아님
    sched, sent = bare_scheduler(clock=lambda: end - timedelta(seconds=3))
    sched.charge({RID: end}, at=T)
    sched.charge_off_now(RID)
    sched.charge({}, at=end)
    assert [(f['on'], f['done']) for _, f in sent] == [(True, False), (False, False)]


def test_slot_end_off_reaches_a_connection_made_after_the_end():
    end = T + timedelta(minutes=5)
    sched, sent = bare_scheduler()
    old = sched.rt.agents[RID]
    sched.charge({RID: end}, at=T)
    sched.rt.agents.pop(RID)                                   # 끊김 동안 칸이 끝남
    sched.charge({}, at=end)
    peer = new_peer(sched)                                     # 만료 뒤 재연결 (같은 자식 · 새 자식)
    sched.charge({}, at=end + timedelta(seconds=1))
    sched.charge({}, at=end + timedelta(seconds=2))
    assert [(p, f['on'], f['done']) for p, f in sent] == [(old, True, False), (peer, False, True)]
    # 이미 done 을 낸 뒤 다시 붙어도 done 을 또 내지 않는다 (교체는 한 번). 데모 시뮬처럼 states 에 남는 로봇이면 보통 OFF 하나
    again = new_peer(sched)
    sched.charge({RID: None}, at=end + timedelta(seconds=3))
    assert [(p, f['on'], f['done']) for p, f in sent[2:]] == [(again, False, False)]
    # 칸 안에 다시 붙으면 같은 ON 을 다시 보내고, 칸 끝 OFF 는 done
    sched, sent = bare_scheduler()
    sched.charge({RID: end}, at=T)
    peer = new_peer(sched)
    sched.charge({RID: end}, at=T + timedelta(minutes=2))
    sched.charge({}, at=end)
    assert [(p is peer, f['on'], f['done']) for p, f in sent] == [(False, True, False), (True, True, False), (True, False, True)]


@contextmanager
def body(soc):
    """실제 MuJoCo 자식 (고정 시뮬). 상태 줄은 마지막 64 개만 큐에 둔다."""
    with subprocess.Popen(
        ['node', 'child.mjs', '--map', 'sim-empty', '--battery-start', str(soc), '--vitals-spread', 'off'],
        cwd=SIMAGENT, env={**os.environ, 'FH_SIM_FIXED': '1'}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    ) as child:
        states = queue.Queue(maxsize=64)

        def read_outputs():
            for line in child.stdout:
                if states.full():
                    try:
                        states.get_nowait()
                    except queue.Empty:
                        pass
                states.put_nowait(json.loads(line))
        thread = threading.Thread(target=read_outputs, daemon=True)
        thread.start()

        def write(line):
            child.stdin.write(json.dumps(line) + '\n')
            child.stdin.flush()
        node = MujocoNode.__new__(MujocoNode)
        node._charge_seq, node.charge_sent = 0, None
        node.now = time.monotonic
        node._send = write

        def until(pred, timeout=10):
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                state = states.get(timeout=max(0, end - time.monotonic()))
                if pred(state):
                    return state
            raise AssertionError('child state timeout')
        try:
            until(lambda s: True, 20)
            write({'t': 'resume'})
            until(lambda s: not s['stop_requested'])
            yield node, until
        finally:
            child.stdin.close()
            child.wait(timeout=10)
            thread.join(timeout=10)


def wait_wall(target):
    while (left := (target - utc()).total_seconds()) > 0:
        time.sleep(min(left, .05))


SLOT_S = 5
CASES = [('normal', on, off) for on in (0, 15, 200) for off in (0, 15, 200)] + [
    ('early', 0, -2000), ('manual', 0, -3000), ('reconnect', 0, 15), ('reconnect', 200, 15), ('restart', 0, 200),
    ('expired_reconnect', 15, 300)]


@needs_sim
@pytest.mark.parametrize('case,on_ms,off_ms', CASES)
def test_fixed_swap_matrix(case, on_ms, off_ms):
    """C4 표: 정상 만료 (지연 · 재연결 · 자식 교체 · 만료 뒤 재연결) 는 모두 100 %, 이른 · 사람 끄기는 100 % 아님."""
    start = utc()
    end = start + timedelta(seconds=SLOT_S)
    off_at = end + timedelta(milliseconds=off_ms)
    sched, _ = bare_scheduler()
    with ExitStack() as stack:
        node, until = stack.enter_context(body(27))
        cur = {'node': node, 'first': True}

        def forward(on, for_s=None, done=False):   # 첫 ON 만 on_ms 늦게 자식에 닿는다 (서버 · 링크 지연)
            if on and cur['first'] and on_ms:
                time.sleep(on_ms / 1000)
            cur['first'] = False
            cur['node'].charge(on, for_s, done)
        relay = charge_receiver(lambda _: None, lambda *a: forward(*a))
        sched.rt.put = lambda peer, frame: relay(frame) or True
        sched.charge({RID: end}, at=utc())
        charging = until(lambda s: s['battery_charging'] and s['charge_ack'] == 1)
        assert charging['battery_soc'] < 28

        if case in ('reconnect', 'restart', 'expired_reconnect'):
            wait_wall(start + timedelta(seconds=SLOT_S * .23))
            sched.rt.agents.pop(RID)
            if case == 'restart':   # 본체 재기동: 마지막 SoC 로 새 자식
                soc = until(lambda s: s['battery_charging'])['battery_soc']
                stack.close()
                cur['node'], until = stack.enter_context(body(soc))
            if case == 'expired_reconnect':
                wait_wall(off_at)
                sched.charge({}, at=utc())          # 끊긴 동안의 칸 끝 틱: 보낼 곳 없음
                until(lambda s: not s['battery_charging'])   # 자식 칸 끝 시계로 꺼짐 (교체 아님)
            else:
                wait_wall(start + timedelta(seconds=SLOT_S * .5))
            new_peer(sched)
            now = utc()
            sched.charge({RID: end} if now < end else {}, at=now)
            until(lambda s: s['charge_ack'] == cur['node']._charge_seq)

        if case != 'expired_reconnect':
            wait_wall(off_at)
            if case == 'manual':
                sched.clock = utc
                sched.charge_off_now(RID)
            elif case == 'early':
                sched.charge({RID: end}, at=utc(), blocked={RID})
            else:
                sched.charge({}, at=utc())          # 칸 끝 틱 (고정 시뮬은 charging() 에서 빠짐)
        seq = cur['node']._charge_seq
        off = until(lambda s: s['charge_ack'] == seq and not s['battery_charging'])
        later = until(lambda s: s['sim_t'] > off['sim_t'] + .5)
        if case in ('early', 'manual'):
            assert off['battery_soc'] < 50, (case, off['battery_soc'])
        else:
            assert off['battery_soc'] >= 99.9 and later['battery_soc'] >= 99.9, (case, on_ms, off_ms, off['battery_soc'])


def publish(ws, soc, ref):
    ws.send_json(dict(t='state', pose={'floor_id': None, 'x': None, 'y': None, 'yaw': None, 'confidence': None},
                      speed=0, battery={'soc': soc}, latched=False, stop_gen=1, stop_ref=ref, applied=[0, 0, 0], mode='FREE'))


def screen_soc(ws, sc, soc, ref):
    publish(ws, soc, ref)
    return receive(sc, 'state', predicate=lambda f: (f.get('battery') or {}).get('soc') == soc, timeout=6)['battery']['soc']


@needs_sim
@pytest.mark.parametrize('case', ['normal', 'reconnect', 'restart', 'expired_reconnect'])
def test_fixed_swap_screen(demo, seeded, case):  # noqa: F811
    """C4 관제 표: 실제 예약기 틱 · 에이전트 소켓 · 관제 state 구독. 서버가 낸 교체 끝은 재연결 · 자식 교체 뒤에도 100 % (거짓 27 % 없음)."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    with screen(client, app_token(client)) as sc, ExitStack() as children, ExitStack() as sockets:
        assert reply(sc, send(sc, 'sub', robots=[rid], streams=['state']))['ok']

        def attach():
            ws = sockets.enter_context(agent_ws(client, seeded))
            ws.send_json({**hello(), 'latched': False})
            got = frames(ws, .12)
            ref = next((f['stop_ref'] for f in reversed(got) if f['t'] == 'stop'), 0)
            assert ref, got
            return ws, ref

        cur = {}
        cur['node'], until = children.enter_context(body(27))
        ws, ref = attach()
        screen_soc(ws, sc, until(lambda s: True)['battery_soc'], ref)
        start = utc() - timedelta(seconds=.6)          # 슬롯 시작 0.6 초 뒤 첫 ON (C4 와 같게)
        ending = start + timedelta(seconds=SLOT_S)
        slot_id = add_slot(seeded, kind='BATTERY_SWAP', start=start, minutes=SLOT_S / 60)
        engine = create_engine(seeded['urls']['migrate'])
        with DBSession(engine) as db:
            db.get(ScheduleSlot, slot_id).memo = shift.FIXED_MEMO
            db.commit()
        engine.dispose()
        forward = charge_receiver(lambda _: None, lambda *a: cur['node'].charge(*a))
        clock[0] = utc()
        assert scheduler.charging(sched.factory, sched.org_id, clock[0]) == {rid: ending}
        client.portal.call(sched.tick)
        first = receive(ws, 'sim.charge')
        assert first['on'] and not first['done']
        forward(first)
        charging = until(lambda s: s['battery_charging'])
        if case != 'normal':
            sockets.close()
            if case == 'restart':
                children.close()
                cur['node'], until = children.enter_context(body(charging['battery_soc']))
            if case == 'expired_reconnect':
                until(lambda s: not s['battery_charging'], 15)   # 자식 칸 끝 시계 (교체 아님)
                wait_wall(ending)
            ws, ref = attach()
            if case != 'expired_reconnect':
                clock[0] = utc()
                assert clock[0] < ending
                client.portal.call(sched.tick)
                resent = receive(ws, 'sim.charge')
                assert resent == first
                forward(resent)
                until(lambda s: s['battery_charging'] and s['charge_ack'] == cur['node']._charge_seq)

        while utc() < ending:   # 에이전트처럼 state 를 이어 보낸다 (안 보내면 서버가 묵은 연결로 닫음)
            publish(ws, until(lambda s: True)['battery_soc'], ref)
            time.sleep(.15)
        clock[0] = utc()
        assert scheduler.charging(sched.factory, sched.org_id, clock[0]) == {}
        client.portal.call(sched.tick)
        off = receive(ws, 'sim.charge')
        assert off == {'t': 'sim.charge', 'on': False, 'until': None, 'done': True}
        forward(off)
        swapped = until(lambda s: s['charge_ack'] == cur['node']._charge_seq and not s['battery_charging'])
        clock[0] = utc()
        client.portal.call(sched.tick)
        assert not any(f['t'] == 'sim.charge' for f in frames(ws, .12))   # 한 번만
        assert screen_soc(ws, sc, swapped['battery_soc'], ref) >= 99.9
