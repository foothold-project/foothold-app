"""관제 1 쪽 근무 6 자리 역할 배정 (duty_roles) 과 하루 모의 (tools/mission_seed/duty_day_sim.py)."""
from apps.server.fh_server.duty_roles import Bot, measure, needs, regroup, seats
from tools.mission_seed.duty_day_sim import run


def bot(name, role='idle', soc=90.0, group='STANDBY', crew_on=True, left=0.0):
    return Bot(name, name, group, role, soc, crew_on, left)


def test_needs_opens_four_patrols_one_inspection_and_charges_low():
    fleet = [bot(f'K-{i:02d}', soc=100 - i) for i in range(1, 7)] + [bot('K-07', soc=50), bot('K-08', soc=20)]
    jobs = dict(needs(fleet))
    assert sorted(k for k, v in jobs.items() if v == 'run') == ['K-01', 'K-02', 'K-03', 'K-04']
    assert jobs['K-07'] == 'maint'   # 점검은 기준 (40) 위 가장 낮은 로봇: 찬 로봇은 순찰 몫
    assert jobs['K-08'] == 'charge'


def test_patrol_seat_continues_until_low_and_next_slot_is_booked_before_the_end():
    runners = [bot(f'K-0{i}', 'run', 60, 'ON_DUTY', left=30) for i in range(1, 4)]
    ending = bot('K-04', 'run', 45, 'ON_DUTY', left=0.4)
    fresh = bot('K-09', soc=99)
    rest = [bot('K-05', 'charge', 50, 'ON_DUTY'), bot('K-06', 'maint', 70, 'ON_DUTY', left=20)]
    jobs = needs(runners + [ending, fresh] + rest, tick=0.5)
    assert ('K-04', 'run') in jobs and ('K-09', 'run') not in jobs   # 근무 순찰 로봇이 이어 감 (대기조 로봇 안 부름)


def test_empty_charge_seat_relieves_the_lowest_runner_for_a_full_standby():
    runners = [bot('K-01', 'run', 65, 'ON_DUTY', left=40), bot('K-02', 'run', 75, 'ON_DUTY', left=40),
               bot('K-03', 'run', 66, 'ON_DUTY', left=40), bot('K-04', 'run', 90, 'ON_DUTY', left=40)]
    fleet = runners + [bot('K-05', 'maint', 70, 'ON_DUTY', left=30), bot('K-06', soc=96, group='ON_DUTY'),
                       bot('K-09', soc=97)]
    jobs = needs(fleet)
    assert ('K-01', 'relieve') in jobs and ('K-09', 'run') in jobs


def test_seats_keep_six_prefer_current_duty_and_measure():
    fleet = [bot('K-01', 'run', group='ON_DUTY'), bot('K-02', 'run', group='ON_DUTY'), bot('K-03', 'run'),
             bot('K-04', 'run', group='ON_DUTY'), bot('K-05', 'run'), bot('K-06', 'charge'),
             bot('K-07', 'maint', group='ON_DUTY'), bot('K-08', group='ON_DUTY'), bot('K-09', 'charge', group='ON_DUTY')]
    on = seats(fleet)
    assert len(on) == 6 and {'K-01', 'K-02', 'K-04', 'K-07', 'K-09'} <= on and len(on & {'K-03', 'K-05'}) == 1
    moved = dict(regroup(fleet))
    assert moved['K-08'] == 'STANDBY' and 'K-01' not in moved
    after = [Bot(b.id, b.name, moved.get(b.id, b.group), b.role, b.soc, b.crew_on) for b in fleet]
    assert measure(after) == (True, '')
    assert measure(fleet) == (False, 'run 3/4')


def test_day_sim_holds_the_composition_most_of_the_day():
    """12 시간 · 걷기 41 %/h · 충전 80 %/h · 사건 10 %. 12/05 16:2x 실측 98.12 % (seed 1): 회귀만 막는다."""
    res = run(hours=12, events=0.1, seed=1)
    assert res['composition_pct'] >= 97
    assert res['min_soc'] > 10
