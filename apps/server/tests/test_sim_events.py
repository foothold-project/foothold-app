"""현실 사건 모의 고르기 (fh_server/sim_events.py, 팀장 12/02 14:52 · 04:20 「사건 약 10 %」).

씨앗 고정 · 재현 · 하루 임무의 약 10 % · 실기 (Go2 X) 칸 제외 · 대신 맡기 칸 제외 · sim.event 계약."""
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import shift, sim_events
from apps.server.fh_server.models import Robot, ScheduleSlot
from .test_run_relay import synthetic_assignment

KST = ZoneInfo('Asia/Seoul')
NS = UUID('7e0b5d1a-2c3f-4a8e-b6d9-1f2e3a4b5c6d')
IDS = [uuid5(NS, str(i)) for i in range(16)]


def test_pick_is_reproducible_and_about_ten_percent():
    a = sim_events.pick('1203', date(2026, 12, 3), IDS, 0.1)
    assert a == sim_events.pick('1203', date(2026, 12, 3), list(reversed(IDS)), 0.1)  # 순서와 상관없이 같다
    assert len(a) == 2  # round(16 × 0.1)
    assert sim_events.pick('1204', date(2026, 12, 3), IDS, 0.1) != a  # 씨앗이 바뀌면 다른 칸
    assert sim_events.pick('1203', date(2026, 12, 4), IDS, 0.1) != a  # 날이 바뀌면 다른 칸
    assert sim_events.pick('1203', date(2026, 12, 3), IDS, 0.0) == {}
    assert len(sim_events.pick('1203', date(2026, 12, 3), IDS[:14], 0.1)) == 1  # 14 × 0.1 = 1.4 → 1
    for p in a.values():
        assert p['kind'] in dict(sim_events.KINDS) and 0.2 <= p['frac'] <= 0.7


def test_thirty_days_mix_all_four_kinds_near_their_weights():
    seen = Counter()
    for d in range(30):
        day = date(2026, 12, 3) + timedelta(days=d)
        picked = sim_events.pick('1203', day, [uuid5(NS, f'{day}:{i}') for i in range(160)], 0.1)
        assert len(picked) == 16
        seen.update(p['kind'] for p in picked.values())
    total = sum(seen.values())
    for kind, weight in sim_events.KINDS:
        assert abs(seen[kind] / total * 100 - weight) < 8, seen  # 480 건: 무게에서 8 %p 안


def test_config_reads_rate_and_seed_and_refuses_bad_rates():
    assert sim_events.config({}) == (0.0, '1203')
    assert sim_events.config({'FH_SIM_EVENT_RATE': '0.1', 'FH_SIM_EVENT_SEED': 'x'}) == (0.1, 'x')
    assert sim_events.config({'FH_SIM_EVENT_RATE': '0.9'})[0] == 0.0
    assert sim_events.config({'FH_SIM_EVENT_RATE': 'ten'})[0] == 0.0


def test_op_day_starts_at_the_day_shift():
    times = ['07:00', '19:00']
    at = lambda d, h, m: datetime(2026, 12, d, h, m, tzinfo=KST).astimezone(timezone.utc)
    assert sim_events.op_day(at(3, 6, 59), times) == datetime(2026, 12, 2, 7, 0, tzinfo=KST)  # 야간조 끝까지 전날
    assert sim_events.op_day(at(3, 7, 0), times) == datetime(2026, 12, 3, 7, 0, tzinfo=KST)
    assert sim_events.op_day(at(3, 23, 0), []) == datetime(2026, 12, 3, 0, 0, tzinfo=KST)


def test_params_follow_the_org_thresholds():
    s = C.OrgSettings()
    for n in range(256):
        drain = sim_events.params('BATTERY_DRAIN', n, s)['soc_pct']
        hot = sim_events.params('OVERHEAT', n, s)['temp_c']
        cut = sim_events.params('LINK_DROP', n, s)['seconds']
        assert 0 < drain <= s.battery_low_pct - 2 and s.joint_temp_warning_c < hot <= s.joint_temp_warning_c + 5
        assert 8 <= cut <= 25
    assert sim_events.params('FALL', 3, s) == dict(soc_pct=None, temp_c=None, seconds=None)


def test_sim_event_contract_carries_one_value_for_its_kind():
    adapter = TypeAdapter(C.ServerAgentMessage)
    eid = str(uuid5(NS, 'e'))
    ok = adapter.validate_python(dict(t='sim.event', event_id=eid, kind='LINK_DROP', soc_pct=None, temp_c=None, seconds=12))
    assert isinstance(ok, C.AgentSimEvent) and ok.seconds == 12
    adapter.validate_python(dict(t='sim.event', event_id=eid, kind='FALL', soc_pct=None, temp_c=None, seconds=None))
    for bad in (dict(kind='LINK_DROP', soc_pct=None, temp_c=None, seconds=None),
                dict(kind='FALL', soc_pct=None, temp_c=70, seconds=None),
                dict(kind='BATTERY_DRAIN', soc_pct=150, temp_c=None, seconds=None),
                dict(kind='EXPLODE', soc_pct=None, temp_c=None, seconds=None)):
        with pytest.raises(ValidationError):
            adapter.validate_python(dict(t='sim.event', event_id=eid, **bad))


def test_day_slots_leave_out_real_robots_substitutes_and_history(seeded):
    good = synthetic_assignment(seeded)
    scenario = dict(scenario_id=UUID(good['scenario_id']), scenario_version=good['scenario_version'])
    engine = create_engine(seeded['urls']['migrate'])
    start = datetime(2026, 12, 3, 7, 0, tzinfo=KST)
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).simulation = True
        db.get(Robot, seeded['robots']['theirs']).simulation = False  # 실기 (Go2 X 자리)
        rows = {}
        for key, robot, extra in (('sim', 'mine', {}), ('real', 'theirs', {}), ('history', 'mine', dict(sim_history=True))):
            rows[key] = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][robot], kind='CONFIRMED',
                start_at=start + timedelta(hours=len(rows) + 2), end_at=start + timedelta(hours=len(rows) + 2, minutes=25),
                memo=key, created_by=seeded['users']['one'], **scenario, **extra)
            db.add(rows[key])
        db.flush()
        sub = ScheduleSlot(id=shift.substitute_slot_id(rows['sim'].id), org_id=seeded['org'], robot_id=seeded['robots']['mine'],
            kind='CONFIRMED', start_at=start + timedelta(hours=9), end_at=start + timedelta(hours=9, minutes=10),
            memo='대신 맡기 · sim', created_by=seeded['users']['one'], **scenario)
        db.add(sub)
        db.commit()
        sim_id = rows['sim'].id
    factory = sessionmaker(engine, expire_on_commit=False)
    assert sim_events.day_slots(factory, seeded['org'], start, start + timedelta(days=1)) == [sim_id]
    engine.dispose()


def test_variables_follow_incidents_with_their_own_kinds():
    """12/04 item 7: 사고 10 % (방전 · 과열 · 길 막힘 · 끊김) 다음 순위에서 변수 2.5 % (넘어짐 · 임무 실패 · 고장)."""
    ids = [uuid5(NS, f'v{i}') for i in range(120)]
    day = date(2026, 12, 3)
    incidents = sim_events.pick('1203', day, ids, 0.1)
    both = sim_events.pick('1203', day, ids, 0.1, 0.025)
    assert len(incidents) == 12 and len(both) == 15
    assert {k: v for k, v in both.items() if k in incidents} == incidents  # 사고는 그대로
    assert {p['kind'] for k, p in both.items() if k not in incidents} <= dict(sim_events.VARIABLES).keys()
    assert {p['kind'] for p in incidents.values()} <= dict(sim_events.KINDS).keys()
    assert sim_events.config({'FH_SIM_EVENT_RATE': '0.1', 'FH_SIM_VARIABLE_RATE': '0.025'}) == (0.1, '1203', 0.025)
    assert sim_events.config({'FH_SIM_EVENT_RATE': '0.1', 'FH_SIM_VARIABLE_RATE': '0.5'}) == (0.1, '1203')  # 범위 밖 = 끔
    s = C.OrgSettings()
    assert {sim_events.params('PATH_BLOCKED', n, s)['seconds'] for n in range(256)} == set(map(float, range(30, 91)))
    adapter = TypeAdapter(C.ServerAgentMessage)
    ok = adapter.validate_python(dict(t='sim.event', event_id=str(uuid5(NS, 'p')), kind='PATH_BLOCKED', soc_pct=None,
                                      temp_c=None, seconds=45))
    assert ok.kind == 'PATH_BLOCKED' and ok.seconds == 45
    for kind in ('MISSION_FAIL', 'BREAKDOWN'):  # 서버만 다루는 변수: 몸에 보내는 계약에는 없다
        with pytest.raises(ValidationError):
            adapter.validate_python(dict(t='sim.event', event_id=str(uuid5(NS, 'q')), kind=kind, soc_pct=None,
                                         temp_c=None, seconds=None))
