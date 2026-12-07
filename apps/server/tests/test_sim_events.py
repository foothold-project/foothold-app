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
    assert len(a) == 1  # 칸마다 10 % (이 씨앗 · 16 칸에서 1)
    assert sim_events.pick('1204', date(2026, 12, 3), IDS, 0.1) != a  # 씨앗이 바뀌면 다른 칸
    assert sim_events.pick('1203', date(2026, 12, 4), IDS, 0.1) != a  # 날이 바뀌면 다른 칸
    assert sim_events.pick('1203', date(2026, 12, 3), IDS, 0.0) == {}
    # 12/05 Codex final4 막음 2: 자리 배정기는 칸을 하루 동안 그때그때 연다. 칸이 늘어도 앞 칸의 결정은 그대로다
    more = sim_events.pick('1203', date(2026, 12, 3), IDS + [uuid5(NS, f'more:{i}') for i in range(40)], 0.1)
    assert {k: more[k] for k in IDS if k in more} == a
    for p in a.values():
        assert p['kind'] in dict(sim_events.KINDS) and 0.2 <= p['frac'] <= 0.7


def test_thirty_days_mix_all_four_kinds_near_their_weights():
    seen = Counter()
    for d in range(30):
        day = date(2026, 12, 3) + timedelta(days=d)
        picked = sim_events.pick('1203', day, [uuid5(NS, f'{day}:{i}') for i in range(160)], 0.1)
        assert 4 <= len(picked) <= 32  # 칸마다 10 % 라 날마다 흔들린다
        seen.update(p['kind'] for p in picked.values())
    total = sum(seen.values())
    assert 430 <= total <= 530, total  # 4,800 칸의 약 10 %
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
        assert 0 < drain <= s.battery_low_pct - 2
        top = max(s.joint_temp_warning_c, sim_events.SIM_HEAT_GUARD_C)
        assert top < hot <= top + 5  # 경고를 지나 시뮬 몸 보호 엎드림 (80 °C) 까지 오른다
        assert 8 <= cut <= 25
    assert sim_events.params('FALL', 3, s) == dict(soc_pct=None, temp_c=None, seconds=None)
    assert sim_events.params('PUSH', 3, s) == dict(soc_pct=None, temp_c=None, seconds=None)


def test_sim_event_contract_carries_one_value_for_its_kind():
    adapter = TypeAdapter(C.ServerAgentMessage)
    eid = str(uuid5(NS, 'e'))
    ok = adapter.validate_python(dict(t='sim.event', event_id=eid, kind='LINK_DROP', soc_pct=None, temp_c=None, seconds=12))
    assert isinstance(ok, C.AgentSimEvent) and ok.seconds == 12
    adapter.validate_python(dict(t='sim.event', event_id=eid, kind='FALL', soc_pct=None, temp_c=None, seconds=None))
    adapter.validate_python(dict(t='sim.event', event_id=eid, kind='PUSH', soc_pct=None, temp_c=None, seconds=None))
    for bad in (dict(kind='LINK_DROP', soc_pct=None, temp_c=None, seconds=None),
                dict(kind='FALL', soc_pct=None, temp_c=70, seconds=None),
                dict(kind='PUSH', soc_pct=None, temp_c=None, seconds=3),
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
        db.get(Robot, seeded['robots']['mine']).shift_crew = 'DAY'  # 근무조 순찰 로봇 (사건 후보)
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


def test_day_slots_leave_out_fixed_sims_without_a_crew(seeded):
    """12/07 07:14: 고정 시뮬 (무너진 집 K-18 · 장애물 경기장 K-10, shift_crew 없음) 은 대신 맡을 로봇이 없어 사건 (FALL 등)
    을 넣으면 넘어진 채 관절이 오른다 (K-10 06:52 71 °C). 사건은 인계가 되는 근무조 (shift_crew) 순찰 로봇 칸에서만 고른다."""
    good = synthetic_assignment(seeded)
    scenario = dict(scenario_id=UUID(good['scenario_id']), scenario_version=good['scenario_version'])
    engine = create_engine(seeded['urls']['migrate'])
    start = datetime(2026, 12, 7, 7, 0, tzinfo=KST)
    with DBSession(engine) as db:
        fixed, crew = db.get(Robot, seeded['robots']['mine']), db.get(Robot, seeded['robots']['theirs'])
        fixed.simulation, fixed.shift_crew = True, None    # 고정 시뮬 상시 걷기 (shift.fixed_sim)
        crew.simulation, crew.shift_crew = True, 'NIGHT'   # 근무조 순찰 로봇
        assert shift.fixed_sim(fixed)
        rows = {}
        for key, robot in (('fixed', 'mine'), ('crew', 'theirs')):
            rows[key] = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][robot], kind='CONFIRMED',
                start_at=start + timedelta(hours=1), end_at=start + timedelta(hours=1, minutes=80),
                memo=shift.FIXED_MEMO if key == 'fixed' else key, created_by=seeded['users']['one'], **scenario)
            db.add(rows[key])
        db.commit()
        crew_id = rows['crew'].id
    factory = sessionmaker(engine, expire_on_commit=False)
    assert sim_events.day_slots(factory, seeded['org'], start, start + timedelta(days=1)) == [crew_id]
    engine.dispose()


def test_day_slots_keep_a_substitute_out_after_its_source_leaves_the_crew(seeded):
    """Codex VERIFY-EVENT-FIXED 12/07 08:49 막음: 인계 뒤 원본 로봇의 shift_crew 를 풀면 (고정 시뮬처럼 보임) 원본 칸이
    빠지면서 대신 맡기 칸 id 를 만들 원본이 사라져, 대신 맡기 칸이 사건 후보가 됐다 (BATTERY_DRAIN 주입)."""
    good = synthetic_assignment(seeded)
    scenario = dict(scenario_id=UUID(good['scenario_id']), scenario_version=good['scenario_version'])
    engine = create_engine(seeded['urls']['migrate'])
    start = datetime(2026, 12, 7, 7, 0, tzinfo=KST)
    with DBSession(engine) as db:
        source, standby = db.get(Robot, seeded['robots']['mine']), db.get(Robot, seeded['robots']['theirs'])
        source.simulation, source.shift_crew = True, 'DAY'
        standby.simulation, standby.shift_crew = True, 'NIGHT'
        row = ScheduleSlot(org_id=seeded['org'], robot_id=source.id, kind='CONFIRMED', start_at=start + timedelta(hours=2),
            end_at=start + timedelta(hours=2, minutes=80), memo='근무 순찰', created_by=seeded['users']['one'], **scenario)
        db.add(row); db.flush()
        db.add(ScheduleSlot(id=shift.substitute_slot_id(row.id), org_id=seeded['org'], robot_id=standby.id, kind='CONFIRMED',
            start_at=start + timedelta(hours=2, minutes=30), end_at=start + timedelta(hours=3, minutes=20),
            memo='대신 맡기 · 근무 순찰', created_by=seeded['users']['one'], **scenario))
        db.commit()
        source_id = row.id
    factory = sessionmaker(engine, expire_on_commit=False)
    assert sim_events.day_slots(factory, seeded['org'], start, start + timedelta(days=1)) == [source_id]
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).shift_crew = None  # 인계 뒤 원본을 조에서 뺌 (이제 shift.fixed_sim)
        db.commit()
    assert sim_events.day_slots(factory, seeded['org'], start, start + timedelta(days=1)) == []
    engine.dispose()


def test_day_slots_leave_out_a_crewless_demo_sim(seeded):
    """Codex 09:24 막음 1: 조 없는 데모 시뮬 (shift_crew NULL · demo true) 은 자동 인계 원본이 되지 못해 사건 후보가 아니다."""
    good = synthetic_assignment(seeded)
    scenario = dict(scenario_id=UUID(good['scenario_id']), scenario_version=good['scenario_version'])
    engine = create_engine(seeded['urls']['migrate'])
    start = datetime(2026, 12, 7, 7, 0, tzinfo=KST)
    with DBSession(engine) as db:
        demo, crew = db.get(Robot, seeded['robots']['mine']), db.get(Robot, seeded['robots']['theirs'])
        demo.simulation, demo.shift_crew, demo.demo = True, None, True
        crew.simulation, crew.shift_crew = True, 'DAY'
        assert not shift.fixed_sim(demo)
        rows = {}
        for key, robot in (('demo', demo), ('crew', crew)):
            rows[key] = ScheduleSlot(org_id=seeded['org'], robot_id=robot.id, kind='CONFIRMED',
                start_at=start + timedelta(hours=1), end_at=start + timedelta(hours=2), memo=key,
                created_by=seeded['users']['one'], **scenario)
            db.add(rows[key])
        db.commit()
        crew_id = rows['crew'].id
    factory = sessionmaker(engine, expire_on_commit=False)
    assert sim_events.day_slots(factory, seeded['org'], start, start + timedelta(days=1)) == [crew_id]
    engine.dispose()


def test_day_slots_leave_out_a_substitute_whose_source_is_on_the_day_before(seeded):
    """Codex 09:24 막음 2: 원본은 전날 운영일 06:58 시작, 대신 맡기 칸만 오늘 07:01 시작이어도 대신 맡기 칸은 후보가 아니다."""
    good = synthetic_assignment(seeded)
    scenario = dict(scenario_id=UUID(good['scenario_id']), scenario_version=good['scenario_version'])
    engine = create_engine(seeded['urls']['migrate'])
    start = datetime(2026, 12, 7, 7, 0, tzinfo=KST)
    with DBSession(engine) as db:
        source, standby = db.get(Robot, seeded['robots']['mine']), db.get(Robot, seeded['robots']['theirs'])
        source.simulation, source.shift_crew = True, 'NIGHT'
        standby.simulation, standby.shift_crew = True, 'DAY'
        row = ScheduleSlot(org_id=seeded['org'], robot_id=source.id, kind='CONFIRMED', start_at=start - timedelta(minutes=2),
            end_at=start + timedelta(minutes=30), memo='야간 순찰', created_by=seeded['users']['one'], **scenario)
        db.add(row); db.flush()
        db.add(ScheduleSlot(id=shift.substitute_slot_id(row.id), org_id=seeded['org'], robot_id=standby.id, kind='CONFIRMED',
            start_at=start + timedelta(minutes=1), end_at=start + timedelta(minutes=30), memo='대신 맡기 · 야간 순찰',
            created_by=seeded['users']['one'], **scenario))
        db.commit()
        source_id = row.id
    factory = sessionmaker(engine, expire_on_commit=False)
    assert sim_events.op_day(start + timedelta(minutes=1), ['07:00', '19:00']) == start
    assert sim_events.day_slots(factory, seeded['org'], start, start + timedelta(days=1)) == []
    day_before = start - timedelta(days=1)
    assert sim_events.day_slots(factory, seeded['org'], day_before, start) == [source_id]
    engine.dispose()


def test_handed_over_overheat_robot_is_cooled_once_and_waiting_one_is_not():
    """12/07 조정 02:00: 과열 주입 뒤 실행이 대신 맡기로 넘어간 로봇 (handed_over_runs) 에만 식힘 값 (경고 - 5) 을 한 번 보낸다.
    받을 로봇이 없어 넘어가지 않은 로봇은 그대로 올라 80 °C 보호 엎드림. 30 분이 지나면 잊는다."""
    import asyncio
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace
    from apps.server.fh_server import sim_events as S
    at = datetime(2026, 12, 7, 2, 0, tzinfo=timezone.utc)
    sent = []
    peers = {r: SimpleNamespace(closing=False) for r in ('a', 'b', 'c')}
    rt = SimpleNamespace(agents=peers, handed_over_runs={'run-a', 'run-c'},
                         put=lambda peer, frame: sent.append((peer, frame)) or True)
    sched = SimpleNamespace(rt=rt, settings=SimpleNamespace(joint_temp_warning_c=60),
                            sim_event_heat={'a': ('run-a', 's-a', at), 'b': ('run-b', 's-b', at),
                                            'c': ('run-c', 's-c', at - timedelta(minutes=31))})
    asyncio.run(S.cool_handed_over(sched, at, '1203'))
    assert [(p, f['kind'], f['temp_c']) for p, f in sent] == [(peers['a'], 'OVERHEAT', 55.0)]
    assert sched.sim_event_heat == {'b': ('run-b', 's-b', at)}
    asyncio.run(S.cool_handed_over(sched, at + timedelta(seconds=1), '1203'))
    assert len(sent) == 1


def test_cool_waits_for_the_substitute_start_and_skips_a_failed_one():
    """Codex 12/07 02:30 막음 1: shift.tick 은 대기조 칸이 STARTING 일 때 이미 handed_over_runs 에 넣는다. 그때 식히면 대기조가
    START_TIMEOUT 으로 끝나도 원본이 식었다. 대체가 shift.substitutes 에 기다리는 동안은 보내지 않고, 실패하면 (settled 가
    handed_over_runs 에서 지움) 보내지 않으며, STARTED (substitutes 에서 빠지고 handed 에 남음) 뒤에만 한 번 보낸다."""
    import asyncio
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from apps.server.fh_server import sim_events as S
    at = datetime(2026, 12, 7, 2, 40, tzinfo=timezone.utc)
    sent = []
    peers = {'a': SimpleNamespace(closing=False), 'b': SimpleNamespace(closing=False)}
    rt = SimpleNamespace(agents=peers, handed_over_runs={'run-a', 'run-b'},
                         put=lambda peer, frame: sent.append((peer, frame)) or True)
    sched = SimpleNamespace(rt=rt, settings=SimpleNamespace(joint_temp_warning_c=60),
                            substitutes={'new-a': dict(robot_id='a', run_id='run-a', slot_id='s-a'),
                                         'new-b': dict(robot_id='b', run_id='run-b', slot_id='s-b')},
                            sim_event_heat={'a': ('run-a', 's-a', at), 'b': ('run-b', 's-b', at)})
    asyncio.run(S.cool_handed_over(sched, at, '1203'))
    assert sent == []                                    # 둘 다 STARTING: 아직
    sched.substitutes.pop('new-b')                       # b: START_TIMEOUT (settled 가 substitutes · handed 에서 뺌)
    rt.handed_over_runs.discard('run-b')
    asyncio.run(S.cool_handed_over(sched, at, '1203'))
    assert sent == []
    sched.substitutes.pop('new-a')                       # a: STARTED (settled 가 substitutes 에서 빼고 handed 에 둠)
    asyncio.run(S.cool_handed_over(sched, at, '1203'))
    assert [(p, f['temp_c']) for p, f in sent] == [(peers['a'], 55.0)] and 'b' in sched.sim_event_heat


def test_operator_forced_event_fires_on_named_robot_even_with_rate_zero(monkeypatch):
    """12/07 03:24 발표 영상: 운영자 지정 사건은 비율 0 이어도 정한 로봇이 정한 시각 뒤 걸을 때 한 번 나가고, 다른 로봇과
    시각 전에는 나가지 않으며, 같은 sim.event · SIM_EVENT_INJECTED (forced) 길을 탄다. 15 분 안에 못 걸으면 잊고 적는다."""
    import asyncio
    from types import SimpleNamespace
    from apps.server.fh_server import sim_events as S
    at = datetime(2026, 12, 7, 3, 40, tzinfo=timezone.utc)
    sent, rows = [], []
    monkeypatch.setattr(S, 'record', lambda *a, **k: rows.append((a[4], k)) or True)
    monkeypatch.setattr(S, 'note_expired', lambda *a: rows.append(('EXPIRED', a[2])))
    monkeypatch.setattr(S, 'already', lambda *a: True)  # 이미 무작위 사건이 있던 칸이어도 지정은 나간다

    def peer(run_id):
        return SimpleNamespace(closing=False, simulation=True, state={
            'reported_run': {'run_id': run_id, 'status': 'MOVING', 'progress': {'done': 1, 'total': 9}},
            'battery': {'soc': 70}})
    rt = SimpleNamespace(agents={'a': peer('run-a'), 'b': peer('run-b')}, put=lambda p, f: sent.append((p, f)) or True)
    sched = SimpleNamespace(rt=rt, factory=None, org_id=None, sim_event_config=(0.0, '1203'),
                            settings=SimpleNamespace(shift_change_times=['07:00', '19:00'], battery_low_pct=20,
                                                     joint_temp_warning_c=60),
                            sim_event_forced={'a': dict(kind='OVERHEAT', at=at + timedelta(minutes=1), n=3, user_id=None),
                                              'z': dict(kind='FALL', at=at - timedelta(minutes=16), n=0, user_id=None)})
    items = [dict(slot_id=f's-{r}', robot_id=r, run_id=f'run-{r}', run_at=at - timedelta(minutes=5),
                  end_at=at + timedelta(minutes=60), lost=False) for r in ('a', 'b')]
    asyncio.run(S.tick(sched, at, items))
    assert sent == [] and rows == [('EXPIRED', 'z')]  # 시각 전 · 다른 로봇 없음 · 오래된 지정은 잊고 적음
    asyncio.run(S.tick(sched, at + timedelta(minutes=1), items))
    assert [(p is rt.agents['a'], f['kind'], f['temp_c']) for p, f in sent] == [(True, 'OVERHEAT', 84.0)]
    assert rows[1][0] == 'SIM_EVENT_INJECTED' and rows[1][1]['forced'] is True and rows[1][1]['kind'] == 'OVERHEAT'
    assert sched.sim_event_forced == {} and 'a' in sched.sim_event_heat  # 과열 뒤처리 (식힘) 길에 오름
    asyncio.run(S.tick(sched, at + timedelta(minutes=2), items))
    assert len(sent) == 1


def _forced_rig(monkeypatch, put):
    import asyncio
    from types import SimpleNamespace
    from apps.server.fh_server import sim_events as S
    at = datetime(2026, 12, 7, 3, 40, tzinfo=timezone.utc)
    sent, rows = [], []
    monkeypatch.setattr(S, 'record', lambda *a, **k: rows.append((a[4], k)) or True)
    monkeypatch.setattr(S, 'note_expired', lambda *a: rows.append(('EXPIRED', a[2], a[4].get('refused', 0))))
    monkeypatch.setattr(S, 'already', lambda *a: False)
    agent = SimpleNamespace(closing=False, simulation=True, state={
        'reported_run': {'run_id': 'run-a', 'status': 'MOVING', 'progress': {'done': 1, 'total': 9}}, 'battery': {'soc': 70}})
    rt = SimpleNamespace(agents={'a': agent}, put=lambda p, f: put(f) and (sent.append(f) or True))
    sched = SimpleNamespace(rt=rt, factory=None, org_id=None, sim_event_config=(0.0, '1203'),
                            settings=SimpleNamespace(shift_change_times=['07:00', '19:00'], battery_low_pct=20,
                                                     joint_temp_warning_c=60),
                            sim_event_forced={'a': dict(kind='OVERHEAT', at=at, n=3, user_id=None)})
    items = [dict(slot_id='s-a', robot_id='a', run_id='run-a', run_at=at - timedelta(minutes=5),
                  end_at=at + timedelta(minutes=60), lost=False)]
    return asyncio, S, at, sent, rows, sched, items


def test_forced_event_replaced_during_plan_lookup_waits_for_its_new_time(monkeypatch):
    """Codex 12/07 04:32 막음 1: 자동 계획 조회 (await) 동안 같은 로봇의 도래한 요청을 5 분 뒤 FALL 로 바꾸면 그 틱에 나가면 안 된다."""
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: True)
    sched.sim_event_config = (0.1, '1203')

    def chosen(*a):
        sched.sim_event_forced['a'] = dict(kind='FALL', at=at + timedelta(minutes=5), n=0, user_id=None)
        return S.op_day(at, ['07:00', '19:00']), {}
    monkeypatch.setattr(S, 'chosen', chosen)
    asyncio.run(S.tick(sched, at, items))
    assert sent == [] and rows == [] and sched.sim_event_forced['a']['kind'] == 'FALL'
    asyncio.run(S.tick(sched, at + timedelta(minutes=5), items))
    assert [f['kind'] for f in sent] == ['FALL'] and rows[0][1]['forced'] is True and sched.sim_event_forced == {}


def test_forced_event_refused_by_the_queue_is_retried_then_noted(monkeypatch):
    """Codex 12/07 04:32 막음 2: 보내기가 거절돼도 지정이 사라지지 않고 다음 틱에 다시 나간다. 끝내 거절되면 NOT_SENT 로 적는다."""
    ok = {'v': False}
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: ok['v'])
    asyncio.run(S.tick(sched, at, items))
    assert sent == [] and rows == [] and 'a' in sched.sim_event_forced
    ok['v'] = True
    asyncio.run(S.tick(sched, at + timedelta(seconds=2), items))
    assert [f['kind'] for f in sent] == ['OVERHEAT'] and [r[0] for r in rows] == ['SIM_EVENT_INJECTED']
    assert sched.sim_event_forced == {}
    # 끝내 거절: 15 분 뒤 refused 를 단 만료 기록
    ok['v'] = False
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: ok['v'])
    for s in range(0, 60, 2):
        asyncio.run(S.tick(sched, at + timedelta(seconds=s), items))
    asyncio.run(S.tick(sched, at + S.FORCE_WAIT + timedelta(seconds=1), items))
    assert sent == [] and rows == [('EXPIRED', 'a', 30)] and sched.sim_event_forced == {}


def test_auto_event_refused_by_the_queue_is_not_marked_fired(monkeypatch):
    """막음 2 의 자동 쪽: 거절된 칸을 fired 에 넣지 않아 다음 틱에 다시 보낸다."""
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: False)
    sched.sim_event_forced.clear()
    sched.sim_event_config = (0.1, '1203')
    monkeypatch.setattr(S, 'chosen', lambda *a: (S.op_day(at, ['07:00', '19:00']), {'s-a': dict(kind='PUSH', frac=0.0, n=0)}))
    asyncio.run(S.tick(sched, at, items))
    assert sent == [] and 's-a' not in sched.sim_event_fired
    sched.rt.put = lambda p, f: sent.append(f) or True
    asyncio.run(S.tick(sched, at + timedelta(seconds=2), items))
    assert [f['kind'] for f in sent] == ['PUSH'] and 's-a' in sched.sim_event_fired


def test_expiry_keeps_a_replacement_accepted_while_another_expiry_is_saved(monkeypatch):
    """Codex 12/07 08:52 막음: A 의 만료를 저장하는 (await) 사이 202 로 받은 B 의 새 예약 (5 분 뒤 PUSH) 을 B 의 옛 만료가 지우면
    안 된다. 옛 B 는 바뀌었으니 만료로 적지 않고, 새 B 는 그 시각에 한 번 나간다."""
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: True)
    old = at - S.FORCE_WAIT - timedelta(minutes=1)
    new_b = dict(kind='PUSH', at=at + timedelta(minutes=5), n=1, user_id=None)
    sched.sim_event_forced = {'z': dict(kind='OVERHEAT', at=old, n=0, user_id=None),
                              'a': dict(kind='FALL', at=old, n=0, user_id=None)}

    def note(factory, org_id, rid, when, f):
        rows.append(('EXPIRED', rid, f['kind']))
        if rid == 'z':  # A 저장 중에 총괄 API 가 B (여기 'a') 를 바꿈
            sched.sim_event_forced['a'] = new_b
    monkeypatch.setattr(S, 'note_expired', note)
    asyncio.run(S.tick(sched, at, items))
    assert rows == [('EXPIRED', 'z', 'OVERHEAT')] and sched.sim_event_forced == {'a': new_b} and sent == []
    asyncio.run(S.tick(sched, at + timedelta(minutes=5), items))
    assert [f['kind'] for f in sent] == ['PUSH'] and rows[1][0] == 'SIM_EVENT_INJECTED' and sched.sim_event_forced == {}


class _GapDict(dict):
    """스케줄러가 「지금 값이 그 요청인가」 를 읽는 순간 (get) 다른 스레드가 총괄 API 길 (put_forced) 로 교체를 넣게 한다.
    교체 스레드를 0.2 초까지 기다린다: 잠금이 없으면 그 사이 교체가 끝나 뒤이은 지움이 새 요청을 지운다."""
    def arm(self, rid, old, put):
        self.rid, self.old, self.put, self.writer = rid, old, put, None
        return self

    def get(self, key, default=None):
        value = super().get(key, default)
        if key == self.rid and value is self.old and self.writer is None:
            import threading
            self.writer = threading.Thread(target=self.put)
            self.writer.start()
            self.writer.join(0.2)
        return value


@pytest.mark.parametrize('path', ['expiry', 'sent'])
def test_replacement_accepted_between_check_and_delete_survives(monkeypatch, path):
    """Codex 12/07 09:10 막음: 만료 (또는 보낸 뒤 치우기) 가 지금 값을 확인한 뒤 지우기 전에 총괄 API 가 202 로 받은 교체가
    사라지면 안 된다. API 쓰기와 확인 · 지움이 같은 잠금 (sim_events.FORCED_LOCK) 이라 교체는 지움 뒤에 들어가 남는다."""
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: True)
    monkeypatch.setattr(S, 'note_expired', lambda *a: rows.append(('EXPIRED', a[2], a[4]['kind'])))
    old = dict(kind='FALL', at=at - S.FORCE_WAIT - timedelta(minutes=1) if path == 'expiry' else at, n=0, user_id=None)
    new = dict(kind='PUSH', at=at + timedelta(minutes=5), n=1, user_id=None)
    forced = _GapDict(a=old).arm('a', old, lambda: S.put_forced(sched, 'a', new))
    sched.sim_event_forced = forced
    asyncio.run(S.tick(sched, at, items))
    forced.writer.join(5)
    assert sched.sim_event_forced == {'a': new}
    assert [r[0] for r in rows] == (['EXPIRED'] if path == 'expiry' else ['SIM_EVENT_INJECTED'])
    assert [f['kind'] for f in sent] == ([] if path == 'expiry' else ['FALL'])
    asyncio.run(S.tick(sched, at + timedelta(minutes=5), items))
    assert [f['kind'] for f in sent][-1] == 'PUSH' and sched.sim_event_forced == {}


class _IterGapDict(dict):
    """틱이 예약 사전을 돌다 첫 항목을 읽은 순간 다른 스레드가 총괄 API 길 (put_forced) 로 다른 로봇 예약을 넣게 한다.
    잠금 밖에서 공유 사전을 그대로 돌면 RuntimeError (dictionary changed size during iteration) 가 난다."""
    def arm(self, put):
        self.put, self.writer = put, None
        return self

    def items(self):
        for pair in super().items():
            yield pair
            if self.writer is None:
                import threading
                self.writer = threading.Thread(target=self.put)
                self.writer.start()
                self.writer.join(0.2)


def test_another_robot_booking_while_the_tick_walks_the_bookings_does_not_break_the_tick(monkeypatch):
    """Codex 12/07 09:38 막음: 틱이 예약을 도는 사이 다른 로봇 예약이 202 로 들어와도 틱이 멈추지 않고 (뒤이은 근무조 처리도
    그대로), 새 예약은 남아 제 시각에 나간다."""
    asyncio, S, at, sent, rows, sched, items = _forced_rig(monkeypatch, lambda f: True)
    from types import SimpleNamespace
    sched.rt.agents['b'] = SimpleNamespace(closing=False, simulation=True, state={
        'reported_run': {'run_id': 'run-b', 'status': 'MOVING', 'progress': {'done': 1, 'total': 9}}, 'battery': {'soc': 70}})
    items.append(dict(slot_id='s-b', robot_id='b', run_id='run-b', run_at=at - timedelta(minutes=5),
                      end_at=at + timedelta(minutes=60), lost=False))
    new_b = dict(kind='PUSH', at=at + timedelta(minutes=5), n=1, user_id=None)
    forced = _IterGapDict(a=dict(kind='OVERHEAT', at=at, n=3, user_id=None)).arm(lambda: S.put_forced(sched, 'b', new_b))
    sched.sim_event_forced = forced
    asyncio.run(S.tick(sched, at, items))
    forced.writer.join(5)
    assert [f['kind'] for f in sent] == ['OVERHEAT'] and sched.sim_event_forced == {'b': new_b}
    asyncio.run(S.tick(sched, at + timedelta(minutes=5), items))
    assert [f['kind'] for f in sent] == ['OVERHEAT', 'PUSH'] and sched.sim_event_forced == {}
