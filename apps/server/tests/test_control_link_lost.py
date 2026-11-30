"""조종 입력 끊김 규칙 (팀장 11/30 23:29): 조종 화면 연결이 끊기거나 cmd 가 5 초 없으면 조종이 끝난 것.
로봇은 0 으로 선 채 (잠금 STOP 아님) 조종권을 놓고, 쥐었던 화면은 lease 프레임 cause 'control_link_lost' 를 받는다.
잠금은 앱 STOP 과 조종권을 빼앗겼을 때만 (그 둘은 지금 그대로)."""
import logging
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.leases import Actor, Effect
from apps.server.fh_server.models import LeaseLog, Robot
from foothold_agent.safety.lock_log import HOLD_CAUSES
from .test_leases import Clock, held, rig  # noqa: F401
from .test_realtime import agent, app_token, drain_audit, receive, reply, rt, screen, send, take  # noqa: F401
from .test_realtime_review import run

LINK_LOST = 'control_link_lost'


def agent_frames(effects):
    return [e for e in effects if e.target == 'agent']


def stands_unlatched(effects):
    """lease null 먼저, 그다음 에이전트가 0 으로 서기만 하는 (잠그지 않는) 까닭의 STOP."""
    frames = agent_frames(effects)
    assert [(e.body['t'], e.body.get('lease_id', 'x')) for e in frames] == [('lease', None), ('stop', 'x')]
    assert frames[1].cause == 'lease_release' and frames[1].cause in HOLD_CAUSES
    return frames


# --- 중재기 (DB 없음) ---

def test_five_seconds_without_cmd_releases_without_latch(rig):
    c, a, owner, _ = held(rig)
    c.step(5.0)
    effects = a.tick()
    assert a.robot('r').holder is None
    stands_unlatched(effects)
    mine = [e.body for e in effects if e.target == owner.connection and e.body.get('t') == 'lease']
    assert mine and mine[-1]['cause'] == LINK_LOST and mine[-1]['holder'] is None
    (row,) = [e.body for e in effects if e.target == 'audit' and e.body['op'] == 'EXPIRE']
    assert (row['reason'], row['data']) == (LINK_LOST, {'reason': LINK_LOST})


def test_cmd_after_4_9_seconds_keeps_lease(rig):
    c, a, owner, _ = held(rig)
    h = a.robot('r').holder
    for seq in range(3):
        c.step(4.9)
        assert a.tick() == []
        a.cmd('r', owner, h.lease_id, seq, [0, 0, 0])
    c.step(4.9)
    assert a.tick() == [] and a.robot('r').holder is h


def test_app_stop_and_recall_keep_their_causes(rig):
    c, a, owner, _ = held(rig)
    stop = agent_frames(a.stop('r', owner))
    assert [e.body['t'] for e in stop] == ['stop'] and stop[0].cause == 'user_stop'
    assert stop[0].cause not in HOLD_CAUSES  # 앱 STOP 은 잠근다
    assert a.robot('r').holder.actor == owner  # STOP 은 조종권을 놓지 않는다
    boss = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    taken = agent_frames(a.recall('r', boss))
    assert [e.body['t'] for e in taken] == ['lease', 'stop'] and taken[1].cause == 'admin_takeover'


# --- 연결 (화면 · 에이전트 웹소켓) ---

def link_lost_row(client, rt, rid):
    drain_audit(client, rt)
    with DBSession(client.app.state.engine) as db:
        return [r.end_reason for r in db.scalars(select(LeaseLog).where(
            LeaseLog.robot_id == UUID(str(rid)), LeaseLog.op.in_(('RELEASE', 'EXPIRE'))))]


@pytest.mark.parametrize('simulation', [False, True])
def test_screen_close_releases_lease_without_latch(client, seeded, rt, simulation):
    rid = seeded['robots']['mine']
    if simulation:  # 기본 seeded 로봇은 실기
        with DBSession(client.app.state.engine) as db:
            db.get(Robot, rid).simulation = True
            db.commit()
    with agent(client, seeded) as ag:
        with screen(client, app_token(client)) as ws:
            take(ws, ag, rid)
        assert receive(ag, 'lease', timeout=1)['lease_id'] is None
        assert receive(ag, 'stop', timeout=1)['cause'] == 'lease_release'
        assert rt.arbiter.robot(str(rid)).holder is None
    assert LINK_LOST in link_lost_row(client, rt, rid)


def test_five_seconds_without_cmd_on_the_wire(client, seeded, rt):
    rid = seeded['robots']['mine']
    clock = Clock()
    rt.arbiter.clock = clock
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        clock.at += 4.9
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=[0, 0, 0]))['ok']
        receive(ag, 'cmd')
        assert rt.arbiter.robot(str(rid)).holder.lease_id == lease
        clock.at += 5.0
        send(ws, 'ping')  # 화면 입력 전 tick: 만료 (reply 를 기다리면 그 앞 프레임을 버리므로 보내기만)
        assert receive(ag, 'lease')['lease_id'] is None
        assert receive(ag, 'stop')['cause'] == 'lease_release'
        ended = receive(ws, 'lease', predicate=lambda x: x.get('cause') == LINK_LOST)
        C.ScreenLeaseUpdate.model_validate(ended)
        assert ended['holder'] is None and ended.get('lease_id') is None
    assert LINK_LOST in link_lost_row(client, rt, rid)


def test_cmd_gap_not_logged_after_stop(client, seeded, rt, caplog):
    """리뷰 지적: STOP 뒤 1 초 쉬고 다시 몰면 첫 cmd 는 끊김이 아니다 (lease 바뀜도 같음)."""
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        clock = [100.0]

        def cmd(seq, axes):
            rt.apply([Effect('agent', rid, {'t': 'cmd', 'lease_id': lease, 'seq': seq, 'axes': axes})])

        async def drive():
            rt.agents[rid].auth_checked = float('inf')
            rt.clock = lambda: clock[0]
            cmd(1, [0.5, 0, 0])
            rt.apply([Effect('agent', rid, {'t': 'stop', 'by_user_id': None, 'stop_ref': 99})])
            clock[0] += 1.0
            cmd(2, [0.5, 0, 0])
            rt.apply([Effect('agent', rid, {'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})])
            clock[0] += 1.0
            cmd(3, [0.5, 0, 0])
        with caplog.at_level(logging.INFO, logger='uvicorn.error.fh_cmd'):
            run(client, drive)
    gaps = [r.getMessage() for r in caplog.records
            if r.name == 'uvicorn.error.fh_cmd' and r.getMessage().startswith('FH_CMD_GAP')]
    assert gaps == []
