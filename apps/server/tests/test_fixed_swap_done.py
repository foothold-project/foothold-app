"""고정 시뮬 배터리 교체 끝은 서버 한 곳이 정한다 (Codex VERIFY-AME2-C4 · C5, 12/07).

예약기 (scheduler.Scheduler.swaps_ended) 가 ON 의 칸 끝 시각에 닿은 교체를 로봇별 마지막 완료 칸 (칸 끝 = 칸 id) 으로 기록하고,
모든 sim.charge (붙을 때 · 다음 ON · 상태 동기화) 가 그 값을 swapped 로 싣는다. 에이전트 (mujoco_bridge) 는 그대로 옮기고,
자식 (apps/simagent/child.mjs) 은 자기가 ON 으로 받은 칸의 완료를 한 번만 100 % 로 쓴다. 사람 끄기 · 이른 중단은 완료가 아님.
C4 재현 (ON 지연 0 · 15 · 200 ms × OFF +0 · +15 · +200 ms, 2 초 이른 끄기, 사람 끄기, 같은 자식 재연결, 새 자식 재기동, 만료 뒤
재연결) 과 C5 재현 (15 % 로 들어간 칸 끝에 다음 칸이 바로 열림, 완료 OFF 송신 시간 초과 뒤 재연결) 을 실제 MuJoCo 자식으로
돌린다 (FH_SIM_SRC 없으면 건너뜀). 맨 앞 시험은 자식 없이 프레임만 본다."""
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
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession
from starlette.websockets import WebSocketDisconnect

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import Robot, ScheduleSlot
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


END = T + timedelta(minutes=5)
A = '2026-12-07T03:05:00Z'                         # 첫 칸 끝
SID = '3fd5a7d0-6b5e-5c2a-9719-56de1b331748'       # 첫 칸 id (DB 행 UUID)
SID2 = '9b0c1e1a-1111-4222-8333-444455556666'


def step(sched, states, at, ends=None, slots=None, **kw):
    """예약기 틱의 교체 부분: 완료 판정 (DB 행 = ends: 칸 id -> (로봇, 시작, 끝), 기본은 첫 칸 그대로) 뒤 sim.charge."""
    sched.swaps_record(sched.swaps_due(at), {SID: (RID, T, END)} if ends is None else ends, at)
    sched.charge(states, at=at, slots={RID: (SID, T)} if slots is None else slots, **kw)


def test_only_the_slot_end_completes_a_swap():
    end = END
    # 정상 끝: 고정 시뮬은 칸이 끝나면 charging() 에서 빠진다 ({}) . 그래도 OFF 가 가고 완료 칸 id 를 싣는다
    sched, sent = bare_scheduler()
    step(sched, {RID: end}, T)
    step(sched, {RID: end}, end - timedelta(seconds=1))      # 같은 칸: 다시 보내지 않음
    step(sched, {}, end)
    step(sched, {}, end + timedelta(seconds=1))              # 끝난 뒤 틱: 더 보내지 않음
    assert [f for _, f in sent] == [{'t': 'sim.charge', 'on': True, 'until': A, 'slot': SID, 'swapped': None},
                                    {'t': 'sim.charge', 'on': False, 'until': None, 'slot': None, 'swapped': SID}]
    # 이른 중단 (정비 · 실행 시작 · 사람 조종이 막음): 완료 아님. 그 뒤 칸 끝이 와도 OFF 를 다시 내지 않음
    sched, sent = bare_scheduler()
    step(sched, {RID: end}, T)
    step(sched, {RID: end}, end - timedelta(seconds=2), blocked={RID})
    step(sched, {}, end)
    assert [f['swapped'] for _, f in sent] == [None, None] and sched.swap_done == {}
    # 사람 끄기 (realtime.manual_charge_off → charge_off_now): 완료 아님
    sched, sent = bare_scheduler(clock=lambda: end - timedelta(seconds=3))
    step(sched, {RID: end}, T)
    sched.charge_off_now(RID)
    step(sched, {}, end)
    assert [(f['on'], f['swapped']) for _, f in sent] == [(True, None), (False, None)] and sched.swap_done == {}


def test_slot_changed_in_the_db_is_not_a_swap():
    """C6 · C7: 첫 ON 이 본 로봇 · 시작 · 끝 중 하나라도 DB 에서 바뀐 칸은 원래 끝 뒤 재연결해도 완료 아님 (배터리 그대로):
    일찍 끝냄 (shift.end_charge · PATCH) · 지움 · 다른 로봇으로 옮김 · 시작 늦춤 · 늘림. 연결 중 PATCH 로 줄여 새 끝의 ON 이
    다시 나가도 완료 아님."""
    for ends in ({SID: (RID, T, END - timedelta(seconds=5))}, {}, {SID: ('other-robot', T, END)},
                 {SID: (RID, END - timedelta(seconds=.25), END)}, {SID: (RID, T, END + timedelta(minutes=1))}):
        sched, sent = bare_scheduler()
        step(sched, {RID: END}, T)
        sched.rt.agents.pop(RID)
        step(sched, {}, END + timedelta(minutes=2), ends=ends)
        peer = new_peer(sched)
        step(sched, {}, END + timedelta(minutes=2, seconds=1), ends=ends)
        assert [(p is peer, f['on'], f['swapped']) for p, f in sent] == [(False, True, None), (True, False, None)], ends
        assert sched.swap_done == {} and sched.swap_planned == {}
    short = END - timedelta(seconds=3)                            # 연결 중 PATCH: 새 끝으로 같은 칸 ON
    sched, sent = bare_scheduler()
    step(sched, {RID: END}, T, ends={SID: (RID, T, short)})
    step(sched, {RID: short}, T + timedelta(minutes=1), ends={SID: (RID, T, short)})
    step(sched, {}, short, ends={SID: (RID, T, short)})
    assert [(f['on'], f['slot'], f['swapped']) for _, f in sent] == [(True, SID, None), (True, SID, None), (False, None, None)]


def test_short_or_late_charged_slot_is_not_a_swap():
    """C7: 첫 ON 전에 줄인 칸 (교체 시간 shift.FIXED_SWAP 보다 짧음) · 첫 ON 이 칸 시작보다 한참 늦은 칸 (ON 체류가 칸을
    다 채우지 못함) 은 그대로여도 완료 아님. 첫 ON 이 한 틱 늦은 정상 칸은 완료."""
    cut = T + timedelta(seconds=2)
    sched, _ = bare_scheduler()
    step(sched, {RID: cut}, T, ends={SID: (RID, T, cut)})
    step(sched, {}, cut, ends={SID: (RID, T, cut)})
    assert sched.swap_done == {}
    sched, _ = bare_scheduler()
    step(sched, {RID: END}, T + timedelta(minutes=1))           # 실행 중이라 1 분 늦게 켬
    step(sched, {}, END)
    assert sched.swap_done == {}
    sched, _ = bare_scheduler()
    step(sched, {RID: END}, T + timedelta(seconds=1.5))         # 한 틱 늦음: 완료
    step(sched, {}, END)
    assert sched.swap_done[RID][0] == SID and sched.swap_planned == {}


def test_broken_charge_is_not_a_swap():
    """C8: 같은 칸 ON 이 끊기지 않고 이어진 칸만 완료. 끝을 줄였다 원래로 되돌림 (줄인 끝의 ON 이 나감, 293.87 초 이른 100 %),
    정비로 OFF 뒤 다시 ON, A → B → A (다른 칸 ON 이 끼어듦), 첫 ON 들의 큐 거절 (자식에 닿은 첫 ON 이 늦음) 은 DB 행 · 끝이
    그대로여도 완료 아님. 같은 ON 을 새 연결로 다시 보낸 것은 끊김이 아님 (완료)."""
    short = T + timedelta(seconds=6)
    sched, sent = bare_scheduler()                                # 줄였다 되돌림
    step(sched, {RID: END}, T)
    step(sched, {RID: short}, T + timedelta(seconds=3.13))
    step(sched, {RID: END}, short)                                # 되돌린 DB 행: 줄인 끝 틱에는 완료 아님
    assert sched.swap_done == {} and sent[-1][1]['on'] is True and sent[-1][1]['swapped'] is None
    step(sched, {}, END)                                          # 원래 끝에 닿아도 완료 아님
    assert sched.swap_done == {} and [f['swapped'] for _, f in sent] == [None, None, None, None]
    sched, _ = bare_scheduler()                                   # 정비 OFF 뒤 다시 ON
    step(sched, {RID: END}, T)
    step(sched, {RID: END}, T + timedelta(seconds=3), blocked={RID})
    step(sched, {RID: END}, T + timedelta(seconds=7))
    step(sched, {}, END)
    assert sched.swap_done == {}
    sched, _ = bare_scheduler()                                   # A → B → A
    step(sched, {RID: END}, T)
    step(sched, {RID: END + timedelta(seconds=2)}, T + timedelta(seconds=3), slots={RID: (SID2, T)})
    step(sched, {RID: END}, T + timedelta(seconds=7))
    step(sched, {}, END)
    assert sched.swap_done == {}
    sched, sent = bare_scheduler()                                # 첫 ON 두 번 큐 거절
    refused = [False, False]
    sched.rt.put = lambda p, f: (refused.pop(0) if refused else True) and (sent.append((p, f)) or True)
    for s in (0, 1, 3.2):
        step(sched, {RID: END}, T + timedelta(seconds=s))
    step(sched, {}, END)
    assert len(sent) == 2 and sched.swap_done == {}
    sched, sent = bare_scheduler()                                # 같은 ON 을 새 연결로: 완료
    step(sched, {RID: END}, T)
    peer = new_peer(sched)
    step(sched, {RID: END}, T + timedelta(seconds=30))
    step(sched, {}, END)
    assert sent[1][0] is peer and sent[1][1] == sent[0][1] and sched.swap_done[RID][0] == SID


def test_first_on_taken_late_in_a_slow_tick_is_not_a_swap():
    """C9: 틱 앞쪽 DB 조회가 3.1 초 걸려 첫 ON 을 큐가 +3.7 초에 받았는데 틱 시각 (+0.5 초) 으로 적어 완료가 됐다 (99.9995 %).
    첫 ON 시각은 틱 시각 + 틱이 시작한 뒤 지난 시간. 늦지 않은 틱은 그대로 완료."""
    sched, _ = bare_scheduler()
    at = T + timedelta(seconds=.5)
    sched.tick_began = (at, time.monotonic() - 3.2)               # 이 틱은 3.2 초 전에 시작했다
    step(sched, {RID: END}, at)
    assert sched.swap_planned[SID][3] >= T + timedelta(seconds=3.7)
    step(sched, {}, END)
    assert sched.swap_done == {}
    sched, _ = bare_scheduler()
    sched.tick_began = (at, time.monotonic())
    step(sched, {RID: END}, at)
    step(sched, {}, END)
    assert sched.swap_done[RID][0] == SID


def test_completed_swap_is_state_resent_on_every_connection():
    end = END
    sched, sent = bare_scheduler()
    old = sched.rt.agents[RID]
    step(sched, {RID: end}, T)
    sched.rt.agents.pop(RID)                                   # 끊김 동안 칸이 끝남
    step(sched, {}, end)
    peer = new_peer(sched)                                     # 만료 뒤 재연결 (같은 자식 · 새 자식)
    step(sched, {}, end + timedelta(seconds=1))
    step(sched, {}, end + timedelta(seconds=2))
    assert [(p, f['on'], f['swapped']) for p, f in sent] == [(old, True, None), (peer, False, SID)]
    # C5 막음 2: 큐가 받은 완료 OFF 가 송신에서 끊겨도 (charge_sent 에는 보낸 것으로 남음) 다음 연결에 같은 완료를 다시 싣는다.
    # 자식은 같은 id 를 한 번만 쓴다 (child.mjs swapDone). 데모 시뮬처럼 states 에 남는 로봇도 같다
    again = new_peer(sched)
    step(sched, {RID: None}, end + timedelta(seconds=3))
    assert [(p, f['on'], f['swapped']) for p, f in sent[2:]] == [(again, False, SID)]
    # 칸 안에 다시 붙으면 같은 ON 을 다시 보내고, 칸 끝 OFF 는 완료
    sched, sent = bare_scheduler()
    step(sched, {RID: end}, T)
    peer = new_peer(sched)
    step(sched, {RID: end}, T + timedelta(minutes=2))
    step(sched, {}, end)
    assert [(p is peer, f['on'], f['swapped']) for p, f in sent] == [(False, True, None), (True, True, None), (True, False, SID)]
    # 서버 재시작: 기록은 메모리라 새 예약기는 옛 완료를 보내지 않는다 (거짓 100 % 없음)
    sched, sent = bare_scheduler()
    step(sched, {RID: None}, end + timedelta(seconds=4))
    assert [f['swapped'] for _, f in sent] == [None]


def test_next_slot_on_carries_the_previous_completion():
    """C5 막음 1: 칸 끝에 다음 칸이 바로 열려도 ON 이 앞 칸 완료를 싣는다 (자식은 앞 칸 완료를 먼저 쓴다)."""
    sched, sent = bare_scheduler()
    step(sched, {RID: END}, T)
    nxt = END + timedelta(minutes=5)
    step(sched, {RID: nxt}, END + timedelta(milliseconds=10), slots={RID: (SID2, END)})
    assert [(f['on'], f['until'], f['slot'], f['swapped']) for _, f in sent] == [
        (True, A, SID, None), (True, '2026-12-07T03:10:00Z', SID2, SID)]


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
def test_fixed_swap_matrix(case, on_ms, off_ms, monkeypatch):
    """C4 표: 정상 만료 (지연 · 재연결 · 자식 교체 · 만료 뒤 재연결) 는 모두 100 %, 이른 · 사람 끄기는 100 % 아님."""
    start = utc()
    end = start + timedelta(seconds=SLOT_S)
    off_at = end + timedelta(milliseconds=off_ms)
    sched, _ = bare_scheduler()
    monkeypatch.setattr(shift, 'FIXED_SWAP', timedelta(seconds=SLOT_S))   # 시험 칸 길이가 교체 시간
    with ExitStack() as stack:
        node, until = stack.enter_context(body(27))
        cur = {'node': node, 'first': True}

        def forward(on, for_s=None, slot=None, swapped=None):   # 첫 ON 만 on_ms 늦게 자식에 닿는다 (서버 · 링크 지연)
            if on and cur['first'] and on_ms:
                time.sleep(on_ms / 1000)
            cur['first'] = False
            cur['node'].charge(on, for_s, slot, swapped)
        relay = charge_receiver(lambda _: None, lambda *a: forward(*a))
        sched.rt.put = lambda peer, frame: relay(frame) or True
        ends = {SID: (RID, start, end)}
        step(sched, {RID: end}, utc(), ends, slots={RID: (SID, start)})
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
                step(sched, {}, utc(), ends)        # 끊긴 동안의 칸 끝 틱: 보낼 곳 없음
                until(lambda s: not s['battery_charging'])   # 자식 칸 끝 시계로 꺼짐 (교체 아님)
            else:
                wait_wall(start + timedelta(seconds=SLOT_S * .5))
            new_peer(sched)
            now = utc()
            step(sched, {RID: end} if now < end else {}, now, ends, slots={RID: (SID, start)})
            until(lambda s: s['charge_ack'] == cur['node']._charge_seq)

        if case != 'expired_reconnect':
            wait_wall(off_at)
            if case == 'manual':
                sched.clock = utc
                sched.charge_off_now(RID)
            elif case == 'early':
                step(sched, {RID: end}, utc(), ends, slots={RID: (SID, start)}, blocked={RID})
            else:
                step(sched, {}, utc(), ends)        # 칸 끝 틱 (고정 시뮬은 charging() 에서 빠짐)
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
def test_fixed_swap_screen(demo, seeded, case, monkeypatch):  # noqa: F811
    """C4 관제 표: 실제 예약기 틱 · 에이전트 소켓 · 관제 state 구독. 서버가 낸 교체 끝은 재연결 · 자식 교체 뒤에도 100 % (거짓 27 % 없음)."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    monkeypatch.setattr(shift, 'FIXED_SWAP', timedelta(seconds=SLOT_S))   # 시험 칸 길이가 교체 시간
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
        assert first['on'] and first['swapped'] is None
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
        assert off == {'t': 'sim.charge', 'on': False, 'until': None, 'slot': None, 'swapped': first['slot']}
        forward(off)
        swapped = until(lambda s: s['charge_ack'] == cur['node']._charge_seq and not s['battery_charging'])
        clock[0] = utc()
        client.portal.call(sched.tick)
        assert not any(f['t'] == 'sim.charge' for f in frames(ws, .12))   # 한 번만
        assert screen_soc(ws, sc, swapped['battery_soc'], ref) >= 99.9


def attach_agent(client, seeded, sockets):
    ws = sockets.enter_context(agent_ws(client, seeded))
    ws.send_json({**hello(), 'latched': False})
    ref = next((f['stop_ref'] for f in reversed(frames(ws, .12)) if f['t'] == 'stop'), 0)
    assert ref
    return ws, ref


@needs_sim
def test_c5_next_swap_slot_does_not_hide_the_completion(demo, seeded, monkeypatch):  # noqa: F811
    """C5 막음 1 (active-fixed-realtime.log): 15 % 로 들어간 첫 5 분 교체 칸이 정상 만료된 다음 틱, 21.6 % state 로 두 번째 칸이
    열려 완료 OFF 가 가려졌다 (관제 21.64 %). 실제 예약기 틱 · fixed_walk · 에이전트 소켓 · MuJoCo 자식 · 관제 state."""
    client, sched, clock = demo
    id_ = seeded['robots']['mine']
    rid = str(id_)
    monkeypatch.setenv('FH_SIM_FIXED_ROBOTS', rid)
    engine = create_engine(seeded['urls']['migrate'])

    def swaps():
        with DBSession(engine) as db:
            return [(s.start_at, s.end_at) for s in db.scalars(select(ScheduleSlot).where(
                ScheduleSlot.robot_id == id_, ScheduleSlot.kind == 'BATTERY_SWAP').order_by(ScheduleSlot.start_at))]
    try:
        with DBSession(engine) as db:
            robot = db.get(Robot, id_)
            robot.demo, robot.shift_crew, robot.sim_state = False, None, 'ACTIVE'
            db.commit()
        with body(15) as (node, until), screen(client, app_token(client)) as sc, ExitStack() as sockets:
            assert reply(sc, send(sc, 'sub', robots=[rid], streams=['state']))['ok']
            ws, ref = attach_agent(client, seeded, sockets)
            forward = charge_receiver(lambda _: None, node.charge)
            screen_soc(ws, sc, until(lambda s: not s['stop_requested'])['battery_soc'], ref)
            clock[0] = utc()
            client.portal.call(sched.tick)                      # fixed_walk 가 첫 교체 칸을 열고 ON
            first = receive(ws, 'sim.charge')
            forward(first)
            until(lambda s: s['battery_charging'] and s['charge_ack'] == 1)
            (start, end), = swaps()
            assert end - start == shift.FIXED_SWAP and first['until'] == end.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
            low = 15 + 80 * 5 / 60                              # 5 분 충전 뒤 21.7 % (순찰 기준 30 % 아래)
            assert low < sched.settings.run_min_battery_pct
            screen_soc(ws, sc, low, ref)
            clock[0] = end + timedelta(milliseconds=10)         # 칸 끝 다음 틱 (C5 와 같은 10 ms)
            client.portal.call(sched.tick)
            off = receive(ws, 'sim.charge')
            assert off == {'t': 'sim.charge', 'on': False, 'until': None, 'slot': None, 'swapped': first['slot']}, off
            forward(off)
            swapped = until(lambda s: s['charge_ack'] == 2 and not s['battery_charging'])
            measured = screen_soc(ws, sc, swapped['battery_soc'], ref)
            clock[0] = end + timedelta(seconds=2)               # 다음 틱: 반영된 100 % 로 교체 칸을 다시 열지 않음
            client.portal.call(sched.tick)
            print('C5_NEXT_SLOT', measured, swapped['stop_requested'], swaps(), flush=True)
            assert measured >= 99.9 and not swapped['stop_requested'] and len(swaps()) == 1
            assert not any(f['t'] == 'sim.charge' and f['on'] for f in frames(ws, .12))
    finally:
        engine.dispose()


@needs_sim
def test_c5_completion_lost_after_enqueue_comes_back_on_reconnect(demo, seeded, monkeypatch):  # noqa: F811
    """C5 막음 2 (loss.log): 완료 OFF 를 큐가 받은 뒤 송신 시간 초과로 1013 끊김. 다시 붙은 연결에 같은 완료를 다시 실어 100 %."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    monkeypatch.setattr(shift, 'FIXED_SWAP', timedelta(seconds=SLOT_S))   # 시험 칸 길이가 교체 시간
    with screen(client, app_token(client)) as sc, ExitStack() as sockets, body(27) as (node, until):
        assert reply(sc, send(sc, 'sub', robots=[rid], streams=['state']))['ok']
        ws, ref = attach_agent(client, seeded, sockets)
        screen_soc(ws, sc, until(lambda s: True)['battery_soc'], ref)
        start = utc() - timedelta(seconds=.6)
        ending = start + timedelta(seconds=SLOT_S)
        slot_id = add_slot(seeded, kind='BATTERY_SWAP', start=start, minutes=SLOT_S / 60)
        engine = create_engine(seeded['urls']['migrate'])
        with DBSession(engine) as db:
            db.get(ScheduleSlot, slot_id).memo = shift.FIXED_MEMO
            db.commit()
        engine.dispose()
        forward = charge_receiver(lambda _: None, node.charge)
        clock[0] = utc()
        client.portal.call(sched.tick)
        first = receive(ws, 'sim.charge')
        forward(first)
        until(lambda s: s['battery_charging'])
        while utc() < ending:
            publish(ws, until(lambda s: True)['battery_soc'], ref)
            time.sleep(.15)
        original = sched.rt.send_body
        faults = []

        async def send_body(peer, frame, *args, **kwargs):
            if frame.get('t') == 'sim.charge' and frame.get('swapped') and not faults:
                faults.append(frame)
                raise TimeoutError('C5 injected send timeout after enqueue')
            return await original(peer, frame, *args, **kwargs)
        monkeypatch.setattr(sched.rt, 'send_body', send_body)
        clock[0] = utc()
        client.portal.call(sched.tick)
        with pytest.raises(WebSocketDisconnect) as closed:
            receive(ws, 'sim.charge', timeout=3)
        assert closed.value.code == 1013 and len(faults) == 1
        sockets.close()
        until(lambda s: not s['battery_charging'], 15)          # 자식 칸 끝 시계 (교체 아님)
        ws, ref = attach_agent(client, seeded, sockets)
        clock[0] = utc()
        client.portal.call(sched.tick)
        off = receive(ws, 'sim.charge')
        assert off == {'t': 'sim.charge', 'on': False, 'until': None, 'slot': None, 'swapped': first['slot']}, off
        forward(off)
        state = until(lambda s: s['charge_ack'] == node._charge_seq)
        measured = screen_soc(ws, sc, state['battery_soc'], ref)
        clock[0] = utc()
        client.portal.call(sched.tick)
        assert not any(f['t'] == 'sim.charge' for f in frames(ws, .12))   # 같은 연결에는 다시 보내지 않음
        print('C5_LOSS', measured, state['stop_requested'], closed.value.code, flush=True)
        assert measured >= 99.9 and not state['stop_requested']


@needs_sim
@pytest.mark.parametrize('case', ['cut_offline', 'same_end_other_row', 'patch_offline', 'patch_online',
                                  'cut_before_first_on', 'moved_offline', 'postponed_offline'])
def test_c6_slot_ended_early_is_not_a_swap(demo, seeded, case, monkeypatch):  # noqa: F811
    """C6 (adversarial.log · schedule-api2.log): 교체 칸을 DB 에서 일찍 끝냄 (끊긴 동안 shift.end_charge · 일정 PATCH, 연결 중
    PATCH) · 끝 시각이 같은 다른 칸. 원래 끝 뒤 재연결 · 새 끝 틱에서 완료가 아니어야 한다 (거짓 100 % 없음, 배터리 그대로)."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    token = app_token(client)
    engine = create_engine(seeded['urls']['migrate'])
    monkeypatch.setattr(shift, 'FIXED_SWAP', timedelta(seconds=6))   # 6 초 시험 칸이 온전한 교체 (바뀜만으로 걸러지게)

    def add(start, end):
        sid = add_slot(seeded, kind='BATTERY_SWAP', start=start, minutes=(end - start).total_seconds() / 60)
        with DBSession(engine) as db:
            db.get(ScheduleSlot, sid).memo = shift.FIXED_MEMO
            db.commit()
        return sid

    def tick(at=None):
        clock[0] = at or utc()
        client.portal.call(sched.tick)

    def patch(sid, values, headers=token):
        res = client.patch(f'/api/v1/schedule/slots/{sid}', json=values, headers=headers)
        assert res.status_code == 200, res.text

    def patch_end(sid, end):
        patch(sid, {'end': end.isoformat()})

    try:
        with screen(client, token) as sc, ExitStack() as sockets, body(27) as (node, until):
            assert reply(sc, send(sc, 'sub', robots=[rid], streams=['state']))['ok']
            forward = charge_receiver(lambda _: None, node.charge)
            ws, ref = attach_agent(client, seeded, sockets)
            screen_soc(ws, sc, until(lambda s: True)['battery_soc'], ref)
            start = utc() - timedelta(seconds=.6)
            end = start + timedelta(seconds=6)
            sid = add(start, end)
            if case == 'cut_before_first_on':                  # C7: 첫 ON 전에 줄임 (첫 ON 이 줄인 끝을 실음)
                end = utc() + timedelta(seconds=1.5)
                patch_end(sid, end)
            tick()
            first = receive(ws, 'sim.charge')
            assert first['on'] and first['slot'] == str(sid) and first['swapped'] is None
            forward(first)
            until(lambda s: s['battery_charging'] and s['charge_ack'] == 1)
            if case == 'cut_before_first_on':
                while utc() < end:
                    publish(ws, until(lambda s: True)['battery_soc'], ref)
                    time.sleep(.12)
                tick()
                off = receive(ws, 'sim.charge')
            elif case in ('moved_offline', 'postponed_offline'):   # C7: 끊긴 동안 다른 로봇으로 · 시작 늦춤 (끝 그대로)
                sockets.close()
                patch(sid, {'robot_id': str(seeded['robots']['theirs'])} if case == 'moved_offline'
                      else {'start': (end - timedelta(seconds=.25)).isoformat()}, headers=app_token(client, 'admin'))
                wait_wall(end + timedelta(milliseconds=60))
                tick()
                ws, ref = attach_agent(client, seeded, sockets)
                tick()
                off = receive(ws, 'sim.charge')
            elif case == 'patch_online':                         # 연결 중 3 초 앞당김: 새 끝으로 같은 칸 ON
                cut = utc() + timedelta(seconds=1.5)
                patch_end(sid, cut)
                tick()
                again = receive(ws, 'sim.charge')
                assert again['on'] and again['slot'] == str(sid) and again['until'] != first['until']
                forward(again)
                while utc() < cut:
                    publish(ws, until(lambda s: True)['battery_soc'], ref)
                    time.sleep(.12)
                tick()
                off = receive(ws, 'sim.charge')
            else:
                sockets.close()
                cut = utc()
                if case == 'patch_offline':
                    patch_end(sid, cut + timedelta(milliseconds=50))
                else:
                    assert shift.end_charge(sched.factory, sched.org_id, {rid}, cut) == set()
                tick(cut + timedelta(milliseconds=60))
                if case == 'same_end_other_row':               # 같은 끝 시각의 다른 칸 (ON 은 받지 않음)
                    other = add(cut + timedelta(milliseconds=100), end)
                    assert other != sid
                wait_wall(end + timedelta(milliseconds=60))
                tick()
                ws, ref = attach_agent(client, seeded, sockets)
                tick()
                off = receive(ws, 'sim.charge')
            assert off['on'] is False and off['swapped'] is None, off
            assert rid not in sched.swap_done
            forward(off)
            state = until(lambda s: s['charge_ack'] == node._charge_seq and not s['battery_charging'])
            measured = screen_soc(ws, sc, state['battery_soc'], ref)
            print('C6', case, measured, state['stop_requested'], flush=True)
            assert measured < 30 and not state['stop_requested']
    finally:
        engine.dispose()
