"""배터리 규칙 (mai 11/30 21:05): 20 % 주의 (BATTERY_LOW) · 10 % 경고 (BATTERY_CRITICAL) · 30 % (run_min_battery_pct) 아래는
임무를 시작하지 않는다 (화면 run.start · 일정 시작 모두). 데모 시뮬은 충전 자리에 닿아 쉬면 95 % 까지 찬다 (일정 칸에 묶이지 않음)."""
from datetime import datetime, timezone

import pytest

from apps.contracts import models as C
from apps.server.fh_server.leases import LeaseError
from apps.server.fh_server.robots import attention, battery_blocks_run
from apps.server.fh_server.scheduler import pose_charge
from .test_run_relay import prepare
from .test_server_drive_flag_stop import relay  # noqa: F401  (fixture)


def test_attention_two_battery_stages_from_org_settings():
    s = C.OrgSettings()
    assert (s.battery_low_pct, s.battery_critical_pct, s.run_min_battery_pct) == (20, 10, 30)
    at = lambda soc, st=s: attention(True, dict(status='IDLE', battery=dict(soc=soc)), False, st)
    assert at(25) == [] and at(20) == []
    assert at(19.9) == ['BATTERY_LOW'] and at(10) == ['BATTERY_LOW']
    assert at(9.9) == ['BATTERY_CRITICAL'] and at(0) == ['BATTERY_CRITICAL']
    assert at(14, C.OrgSettings(battery_critical_pct=15)) == ['BATTERY_CRITICAL']
    # 경고 문턱이 주의 문턱 이상으로 저장돼 있으면 주의 문턱을 넘지 않는다 (옛 저장값 battery_low_pct 5 와 함께 깨지지 않게)
    assert at(6, C.OrgSettings(battery_low_pct=8, battery_critical_pct=10)) == ['BATTERY_CRITICAL']
    assert at(9, C.OrgSettings(battery_low_pct=8, battery_critical_pct=10)) == []


def test_run_min_battery_blocks_start_only():
    s = C.OrgSettings()
    assert battery_blocks_run({'battery': {'soc': 29.9}}, s) and battery_blocks_run({'battery': {'soc': 0}}, s)
    assert not battery_blocks_run({'battery': {'soc': 30}}, s)
    assert not battery_blocks_run({'battery': None}, s) and not battery_blocks_run({}, s)  # 모르는 배터리는 막지 않음 (실기 값 없음)


def test_screen_run_start_refused_under_run_min(relay):
    realtime, rid, peer, actor, msg = prepare(relay)
    peer.simulation, peer.server_drive = True, False
    realtime.field_approved = lambda rid: False
    peer.state['battery'] = {'soc': 12.0}
    with pytest.raises(LeaseError) as raised:
        realtime.send_run(rid, actor, msg, settings=C.OrgSettings())
    assert raised.value.code == 'RUN_BATTERY_LOW' and peer.queue.empty()
    peer.state['battery'] = {'soc': 31.0}
    realtime.send_run(rid, actor, msg, settings=C.OrgSettings())
    assert peer.queue._queue[-1]['t'] == 'run.start'
    _, _, peer, actor, pause = prepare(relay, 'pause')
    peer.state['battery'] = {'soc': 1.0}
    realtime.send_run(rid, actor, pause, settings=C.OrgSettings())  # 멈춤 · 복귀 쪽은 배터리로 막지 않음
    assert peer.queue._queue[-1]['op'] == 'pause'


POSE = {'x': 10.0, 'y': 5.0, 'yaw': 0.0, 'floor_id': 'f1', 'map_version_id': 'mv1'}
AT = datetime(2026, 11, 30, 12, 0, 7, tzinfo=timezone.utc)


def st(x=10.2, y=5.1, soc=40.0, run=None, mv='mv1'):
    return {'battery': {'soc': soc}, 'location': {'x': x, 'y': y, 'floor_id': 'f1', 'map_version_id': mv},
            **({'reported_run': {'status': run}} if run else {})}


def test_pose_charge_on_at_the_charge_place_until_95():
    until = pose_charge(st(), POSE, AT)
    assert until is not None and until > AT
    assert pose_charge(st(soc=60), POSE, AT) == until  # 같은 5 분 칸 끝: 매 틱 새 프레임을 보내지 않음
    assert pose_charge(st(soc=95), POSE, AT, charging_now=True) is None  # 다 참
    assert pose_charge(st(soc=92), POSE, AT) is None      # 90 % 위에서는 새로 꽂지 않음 (엎드렸다 섰다 깜빡임 막기)
    assert pose_charge(st(soc=92), POSE, AT, charging_now=True) == until  # 꽂힌 채면 95 까지
    assert pose_charge(st(x=13), POSE, AT) is None        # 충전 자리 밖 (0.8 m 넘음)
    assert pose_charge(st(mv='mv2'), POSE, AT) is None    # 다른 지도 판
    assert pose_charge(st(run='MOVING'), POSE, AT) is None  # 임무 중
    assert pose_charge(st(run='COMPLETED'), POSE, AT) is not None
    assert pose_charge(st(), None, AT) is None and pose_charge({}, POSE, AT) is None


# reviewer 22:22 B3 · B7: 예약 시작 기계와 Scheduler.charge 의 실제 갈래를 시험한다 (함수만이 아니라 나가는 프레임까지).
from datetime import timedelta  # noqa: E402

from .test_realtime import hello  # noqa: E402
from .test_run_scheduler import (T0, FakeAgent, add_slot, agent_ws, demo, run_ticks, sent,  # noqa: E402,F401
                                 slot_row)
from .test_run_relay import synthetic_assignment  # noqa: E402
from .test_sim_charge_push import charges, set_demo  # noqa: E402


@pytest.mark.parametrize('soc, want', [(20.0, ('SKIPPED', 'BATTERY_LOW')), (31.0, ('STARTED', None))])
def test_scheduled_slot_under_run_min_is_skipped_battery_low(demo, seeded, soc, want):
    client, sched, clock = demo
    slot_id = add_slot(seeded, synthetic_assignment(seeded))
    clock[0] = T0 + timedelta(minutes=3)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws, extra={'battery': {'soc': soc}})
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] in ('SKIPPED', 'STARTED'))
        row = slot_row(seeded, slot_id)
        assert (row['state'], row['code']) == want
        assert bool(sent(agent, 'run.start')) == (want[0] == 'STARTED')


def test_charge_sends_sim_charge_on_at_the_charge_place(demo, seeded):
    client, sched, clock = demo
    set_demo(seeded, True)
    rid = str(seeded['robots']['mine'])
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        peer = client.app.state.realtime.agents[rid]
        client.portal.call(lambda: _charge(sched, peer, rid, st(), AT))
        agent.pump()
        assert charges(agent) == [True]  # 일정 칸 없이 충전 자리에서 쉼 → on
        client.portal.call(lambda: _charge(sched, peer, rid, st(x=13), AT))
        agent.pump()
        assert charges(agent) == [True, False]  # 자리를 벗어나면 off


async def _charge(sched, peer, rid, state, at):
    peer.state.update(state)
    sched.charge({rid: None}, {rid: POSE}, at)
