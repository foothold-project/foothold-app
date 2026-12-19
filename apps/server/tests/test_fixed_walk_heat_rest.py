"""고정 시뮬이 식히려 엎드려 쉬는 동안 (sim_heat_rest) 은 걷기 칸을 열지 않는다 (12/07 8830 NOT_CONTROLLER 47 칸).

8830 기록 (읽기 전용): K-10 08:35:33 · K-18 10:25:59 JOINT_HEAT_GUARD_DOWN 뒤 정책이 멈춘 몸에 shift.fixed_walk 가 5 분마다
걷기 칸을 열었고, 에이전트가 run.start 를 NOT_CONTROLLER (scenario_run _safe · sim_block 「정책 미실행」) 로 거절했다.
끊김 · 조종권 확인 순서는 원인이 아니었다 (첫 거절 앞에 재연결 없음)."""
from datetime import timedelta
from types import SimpleNamespace

from sqlalchemy import select

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import ScheduleSlot
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, demo  # noqa: F401
from .test_shift_rotation import set_robots


def test_no_walk_slot_while_the_body_rests_to_cool(demo, seeded):  # noqa: F811
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=False, sim_state='ACTIVE', shift_crew=None))
    add_slot(seeded, good, start=T0 - timedelta(hours=4), minutes=80)   # 본뜰 마지막 확정 칸
    sched.settings = scheduler.org_settings(sched.factory, seeded['org'])
    peer = SimpleNamespace(state=dict(latched=False, battery=dict(soc=95), robot_info=dict(sim_heat_rest=True)),
                           closing=False)
    sched.rt.agents[rid] = peer

    def opened():
        with sched.factory() as db:
            return db.scalars(select(ScheduleSlot.id).where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
    before = sched.rt.arbiter.robot(rid).stop_gen
    try:
        for minutes in (0, 5, 10):                     # 쉬는 동안: 5 분마다 열던 칸이 없다
            clock[0] = T0 + timedelta(minutes=minutes)
            client.portal.call(shift.fixed_walk, sched, clock[0])
        assert opened() == []
        peer.state['robot_info'] = {}                  # 60 °C 아래로 식어 쉼은 끝났지만 아직 일어서는 중 (Codex C8)
        peer.state['posture'] = dict(state='TRANSITIONING', mode=None)
        clock[0] = T0 + timedelta(minutes=15)
        client.portal.call(shift.fixed_walk, sched, clock[0])
        assert opened() == []
        peer.state['posture'] = dict(state='STANDING', mode=None)   # 섰다
        clock[0] = T0 + timedelta(minutes=15, seconds=1)
        client.portal.call(shift.fixed_walk, sched, clock[0])
        assert len(opened()) == 1
        assert sched.rt.arbiter.robot(rid).stop_gen == before and peer.state['latched'] is False   # 새 STOP 없음
    finally:
        sched.rt.agents.pop(rid, None)
