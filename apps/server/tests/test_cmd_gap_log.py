"""실기 조종 끊김 근거 (mai 11/30 23:18): 8830 이 에이전트로 보내는 cmd 사이가 벌어지거나 cmd 를 버리면 서버 기록에 한 줄."""
import logging

from apps.server.fh_server.leases import Effect
from .test_realtime import agent, app_token, rt, screen, take
from .test_realtime_review import run


def cmd(rt, rid, lease, seq, axes):
    rt.apply([Effect('agent', rid, {'t': 'cmd', 'lease_id': lease, 'seq': seq, 'axes': axes})])


def test_gap_after_moving_cmd_logs_one_line(client, seeded, rt, caplog):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        clock = [100.0]

        async def send():
            rt.agents[rid].auth_checked = float('inf')
            rt.clock = lambda: clock[0]
            cmd(rt, rid, lease, 1, [0.5, 0, 0])
            clock[0] += .05
            cmd(rt, rid, lease, 2, [0.5, 0, 0])     # 50 ms: no line
            clock[0] += .35
            cmd(rt, rid, lease, 3, [0.5, 0, 0])     # 350 ms after a moving cmd: one line
            clock[0] += .05
            cmd(rt, rid, lease, 4, [0, 0, 0])
            clock[0] += 1.0
            cmd(rt, rid, lease, 5, [0, 0, 0])       # after a zero cmd: no line
        with caplog.at_level(logging.INFO, logger='uvicorn.error.fh_cmd'):
            run(client, send)
    lines = [r.getMessage() for r in caplog.records if r.name == 'uvicorn.error.fh_cmd']
    gaps = [line for line in lines if line.startswith('FH_CMD_GAP')]
    assert len(gaps) == 1 and f'robot={rid}' in gaps[0] and 'gap_ms=350' in gaps[0], lines


def test_dropped_cmd_logs_once_a_second(client, seeded, rt, caplog):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        clock = [200.0]

        async def send():
            rt.clock = lambda: clock[0]
            rt.agents[rid].auth_checked = clock[0] - .8
            for seq in range(1, 11):
                cmd(rt, rid, lease, seq, [0.5, 0, 0])
                clock[0] += .05
            clock[0] += 1.0
            rt.agents[rid].auth_checked = clock[0] - .7
            cmd(rt, rid, lease, 11, [0.5, 0, 0])
        with caplog.at_level(logging.INFO, logger='uvicorn.error.fh_cmd'):
            run(client, send)
    drops = [r.getMessage() for r in caplog.records if r.name == 'uvicorn.error.fh_cmd' and r.getMessage().startswith('FH_CMD_DROPPED')]
    assert len(drops) == 2, drops
    assert 'reason=AUTH_STALE' in drops[0] and 'auth_age_ms=800' in drops[0] and f'robot={rid}' in drops[0]
