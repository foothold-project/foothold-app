"""30 일 예행 하루 틀 입력기 (s30_dayframe): 정본 SCENARIO-MISSIONS-1202 하루 틀 · shift_crew 로스터 · seed 재현."""
import json
from collections import Counter
from datetime import date, datetime, timedelta
from uuid import UUID

import pytest

from apps.server.tools import s30_dayframe as F
from apps.server.tools.sim_ui1_history import MAPS

END = date(2026, 12, 1)


def frame(**kw):
    return F.build(1203, END, **kw)


def test_same_inputs_give_the_same_frame_and_another_seed_moves_only_incidents():
    a, b, c = frame(), frame(), F.build(1204, END)
    assert a == b and a['digest'] == b['digest']
    assert a['digest'] != c['digest']
    strip = lambda f: [{k: v for k, v in run.items() if k != 'drill'} for run in f['runs']]
    assert strip(a) == strip(c)   # 순찰 · 사건 시각과 로봇은 seed 와 무관, 방전 · 과열 자리만 바뀐다


def test_thirty_operating_days_with_both_crews_on_all_eight_maps():
    f = frame()
    assert f['first_day'] == str(END - timedelta(days=29)) and f['days'] == 30
    patrols = [run for run in f['runs'] if run['kind'] == 'patrol']
    assert len(patrols) == 30 * 8 * 2
    assert {F.world_of(key) for key, *_ in MAPS} == {run['world'] for run in f['runs']}
    for run in patrols:
        start = datetime.fromisoformat(run['start'])
        assert str(start.date()) == run['day'] and start.utcoffset() == timedelta(hours=9)
        hhmm = f'{start:%H:%M}'
        assert (run['crew'] == 'DAY') == ('07:00' <= hhmm < '19:00')
        assert not F.held(hhmm) and F.busy_label(hhmm) is None
        assert run['waypoints'] and datetime.fromisoformat(run['end']) > start
    yard = [run for run in patrols if run['map'] == 'factory-yard' and run['day'] == f['first_day']]
    assert [run['start'][11:16] for run in yard] == ['09:00', '19:00']
    assert len(yard[0]['waypoints']) == 9 and yard[0]['scenario'] == '마당 교대 통로 순찰'


def test_eight_congestion_events_each_day_and_the_0645_one_is_next_morning_for_the_night_crew():
    f = frame()
    events = [run for run in f['runs'] if run['kind'] == 'congestion']
    assert len(events) == 8 * 30
    first = [run for run in events if run['day'] == f['first_day']]
    assert sorted(run['start'][11:16] for run in first) == sorted(
        ['07:20', '11:55', '18:35', '07:50', '18:45', '08:05', '06:45', '12:35'])
    pipes = next(run for run in first if run['map'] == 'overseas-pipes')
    assert pipes['crew'] == 'NIGHT' and pipes['start'][:10] == str(date.fromisoformat(f['first_day']) + timedelta(days=1))
    assert pipes['robot'] == f['roster']['NIGHT']['overseas-pipes'] and pipes['held']
    roof = next(run for run in first if run['map'] == 'factory-roof')
    assert roof['event']['kind'] == '경로 막힘 → 우회' and roof['held'] and roof['busy_label'] == '저녁 교대 직전'
    assert [(p['x'], p['y']) for p in roof['waypoints']] == [(4.7, -59), (4.7, -4.7), (75, -4.7), (145.3, -4.7)]
    assert all(run['crew'] == 'DAY' for run in first if run is not pipes)
    assert {run['busy_label'] for run in first} == {'출근', '점심', '저녁 교대 직전', '아침 교대 직전'}


def test_handover_holds_are_the_thirty_minutes_before_each_change():
    f = frame()
    assert len(f['handovers']) == 60
    day = f['handovers'][0]
    assert (day['hold_from'][11:16], day['change_at'][11:16], day['outgoing']) == ('18:30', '19:00', 'DAY')
    night = f['handovers'][1]
    assert (night['hold_from'][11:16], night['change_at'][11:16], night['outgoing']) == ('06:30', '07:00', 'NIGHT')
    assert night['change_at'][:10] == str(date.fromisoformat(f['first_day']) + timedelta(days=1))
    assert [F.held(t) for t in ('06:29', '06:30', '06:59', '07:00', '18:30', '19:00')] == [
        False, True, True, False, True, False]


def test_roster_follows_shift_crews_without_go2x_or_the_excluded_terrain_robot():
    f = frame(exclude=['K-16'])
    day, night = f['roster']['DAY'], f['roster']['NIGHT']
    assert set(day.values()) == set(F.DAY_ROBOTS) and set(night.values()) == set(F.NIGHT_ROBOTS) - {'K-16'}
    assert (day['factory-yard'], day['tunnel-a'], day['arena']) == ('K-06', 'K-04', 'K-07')   # 정본 주간 후보
    robots = {run['robot'] for run in f['runs']}
    assert 'Go2 X' not in robots and 'K-16' not in robots and 'Go2 X' in f['excluded']
    assert day['overseas-pipes'] == day['overseas-ground']   # 남은 지도는 같은 현장 로봇이 더 맡는다
    for crew in ('DAY', 'NIGHT'):   # 7 대가 8 지도: 한 대가 두 지도를 맡되 시각이 겹치지 않는다
        doubled = [robot for robot, n in Counter(f['roster'][crew].values()).items() if n > 1]
        assert len(doubled) == 1
        own = sorted((run['start'], run['end']) for run in f['runs']
                     if run['robot'] == doubled[0] and run['kind'] == 'patrol' and run['day'] == f['first_day'])
        assert all(a[1] <= b[0] for a, b in zip(own, own[1:]))
    with pytest.raises(F.FrameError, match='both crews'):
        F.assign_maps({'DAY': ['K-02'], 'NIGHT': ['K-02']})
    with pytest.raises(F.FrameError, match='live robot'):
        F.assign_maps({'DAY': ['Go2 X'], 'NIGHT': ['K-09']})


def test_shift_crew_rows_are_read_and_null_or_live_robots_are_left_out():
    rows = [dict(name='K-02', shift_crew='DAY', simulation=True), dict(name='K-09', shift_crew='NIGHT', simulation=True),
            dict(name='K-10', shift_crew=None, simulation=True), dict(name='Go2 X', shift_crew='DAY', simulation=False),
            dict(name='K-11', shift_crew='NIGHT', simulation=True)]
    assert F.crews_from_rows(rows, {'K-11'}) == {'DAY': ['K-02'], 'NIGHT': ['K-09']}
    f = frame(crews=F.crews_from_rows(rows))
    assert set(f['roster']['DAY'].values()) == {'K-02'} and set(f['roster']['NIGHT'].values()) == {'K-09', 'K-11'}


@pytest.mark.parametrize('exclude', [[], ['K-16']])
def test_battery_and_overheat_are_about_ten_percent_of_each_robot_patrols(exclude):
    f = frame(exclude=exclude)
    patrols = [run for run in f['runs'] if run['kind'] == 'patrol']
    drills = Counter(run['drill'] for run in patrols)
    assert set(drills) == {'routine', 'battery', 'heat'}
    share = (drills['battery'] + drills['heat']) / len(patrols)
    assert .09 <= share <= .11 and abs(drills['battery'] - drills['heat']) <= 1
    for pair in {(run['robot'], run['map']) for run in patrols}:   # 로봇 · 지도마다 적어도 한 번 (select_clips)
        assert any((run['robot'], run['map']) == pair and run['drill'] != 'routine' for run in patrols)
    assert all(run['drill'] == 'routine' for run in F.build(1203, END, exclude=exclude, rate=0)['runs']
               if run['kind'] == 'patrol')


def test_calendar_feeds_prepare_plan_with_distinct_keys_per_robot_day(tmp_path):
    f = frame(exclude=['K-16'])
    path = tmp_path / 'frame.json'
    path.write_text(json.dumps(f, ensure_ascii=False))
    loaded = F.load(path)
    world = F.world_of('overseas-pipes')
    names = F.robots_for(loaded, world)
    assert names[0] == loaded['roster']['DAY']['overseas-pipes']
    ids = {name: UUID(int=i + 1) for i, name in enumerate(names)}
    days = list(F.calendar(loaded, world, ids))
    assert len(days) == 30 and days[0][0] == date.fromisoformat(loaded['first_day'])
    for day, scheduled in days:
        assert [item[1] for item in scheduled] == sorted(item[1] for item in scheduled)
        keys = [(robot, extra['key']) for robot, _, _, _, extra in scheduled]
        assert len(keys) == len(set(keys)) == 3   # 주 · 야 순찰 + 06:45 사건
        congestion = [item for item in scheduled if item[4]['condition']]
        assert len(congestion) == 1 and congestion[0][1].date() == day + timedelta(days=1)
        assert congestion[0][3] == '아침 교대 직전 · 경로 막힘'
    yard = next(F.calendar(loaded, F.world_of('factory-yard'), {n: UUID(int=9) for n in F.robots_for(loaded, F.world_of('factory-yard'))}))
    commute = next(item for item in yard[1] if item[4]['condition'])
    assert commute[2] == '출근' and commute[4]['busy_windows'] == ['07:00–08:30']
    with pytest.raises(F.FrameError, match='not in the rehearsal roster'):
        list(F.calendar(loaded, world, {}))
    edited = dict(f, runs=f['runs'][1:])
    path.write_text(json.dumps(edited, ensure_ascii=False))
    with pytest.raises(F.FrameError, match='edited'):
        F.load(path)


def test_command_line_writes_the_frame(tmp_path, capsys):
    out = tmp_path / 'f.json'
    F.main(['--seed', '1203', '--end-date', str(END), '--exclude', 'K-16', '--out', str(out)])
    summary = json.loads(capsys.readouterr().out)
    assert summary['digest'] == F.load(out)['digest'] == frame(exclude=['K-16'])['digest']
    assert summary['runs'] == 30 * (16 + 8)


def test_prepare_plan_turns_the_frame_into_distinct_specs_on_a_ui1_world(tmp_path, monkeypatch):
    """sim_daily_history.prepare_plan 이 틀의 시각 · 사건 · 이름을 그대로 쓰고, 한 로봇의 하루 여러 회차가 다른 id 를 갖는다."""
    from types import SimpleNamespace as N
    from apps.server.fh_server.models import Floor, Organization, Robot, User
    from apps.server.tools import sim_daily_history as D

    f = frame(exclude=['K-16'])
    world = F.world_of('overseas-pipes')
    names = F.robots_for(f, world)
    ids = {name: UUID(int=i + 1) for i, name in enumerate(names)}
    org, owner = UUID(int=100), UUID(int=200)
    rows = {(Organization, org): N(settings={}),
            (User, owner): N(id=owner, archived_at=None, locked=False, display_name='운영자 A')}
    for name, rid in ids.items():
        rows[(Robot, rid)] = N(id=rid, org_id=org, name=name, simulation=True, archived_at=None, history_only=False,
                               owner_user_id=owner)

    class Db:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def get(self, model, key):
            if model is Floor:
                return N(id=key, archived_at=None, approved_version_id=UUID(int=300), floor_z=0.)
            return rows.get((model, key))

    proof = dict(floor_id=str(UUID(int=301)), map_version_id=str(UUID(int=300)), image_sha256='0' * 64)
    monkeypatch.setattr(D, 'map_proof', lambda *a, **k: N(model_dump=lambda mode: proof))
    monkeypatch.setattr(D.S, 'load_grid', lambda *a: N(cell=lambda x, y: (x, y), line_free=lambda a, b: True))
    (tmp_path / 's30-overseas-pipes').mkdir()
    (tmp_path / 's30-overseas-pipes' / 's30-overseas-pipes.xml').write_text('<mujoco/>')
    monkeypatch.setenv('FH_SIM_MAPS_DIR', str(tmp_path))
    overlay = dict(world_id='s30_overseas_pipes', floor_id='f1', floor_z=0., name='해외 플랜트 · 배관 층',
                   endpoints=[(323.75, -62.82), (325., -62.82)], conditions=('계단 쉼판 양보',), source_map=None)
    specs, _, thresholds = D.prepare_plan(Db, org, tmp_path, list(ids.values()), 'pipes', 1203, END, world_key=world,
        overlay=overlay, full_roster=True, retain_names=True, dates=F.calendar(f, world, ids))
    assert len(specs) == 30 * 3
    assert len({spec['plan']['scenario_id'] for spec in specs}) == len(specs)   # 같은 로봇 · 같은 날도 다른 id
    assert all(spec['suffix'] for spec in specs)
    by_drill = Counter(spec['drill'] for spec in specs)
    assert by_drill['아침 교대 직전 · 경로 막힘'] == 30
    event = next(spec for spec in specs if spec['drill'] == '아침 교대 직전 · 경로 막힘')
    assert event['condition'] == event['drill'] and event['start'][11:16] == '06:45'
    assert event['busy_label'] == '아침 교대 직전' and '배관층 접근 구간 점검 · 경로 막힘' in event['plan']['name']
    patrol = next(spec for spec in specs if spec['drill'] == 'routine')
    assert '배관층 접근 구간 점검' in patrol['plan']['name'] and patrol['condition'] is None
    battery = [spec for spec in specs if spec['drill'] == 'battery']
    assert all(spec['battery_start'] < thresholds[0] for spec in battery)
    planned = {(spec['start'], spec['robot']) for spec in specs}
    expected = {(run['start'], str(ids[run['robot']])) for run in f['runs'] if run['world'] == world}
    assert planned == expected


def test_ui1_history_takes_the_frame_in_place_of_a_roster_and_checks_its_inputs(tmp_path):
    from apps.server.tools import sim_ui1_history as U

    path, fleet = tmp_path / 'frame.json', tmp_path / 'fleet8.json'
    path.write_text(json.dumps(frame(), ensure_ascii=False))
    fleet.write_text(json.dumps([dict(name=f'K-{i:02}', robot_id=str(UUID(int=i))) for i in range(1, 9)]))
    base = ['--source-org', str(UUID(int=1)), '--org', str(UUID(int=1)), '--actor', str(UUID(int=2)),
            '--approved-files', str(tmp_path), '--out', str(tmp_path / 'out'), '--fleet', str(fleet),
            '--end-date', str(END), '--day-frame', str(path)]
    with pytest.raises(SystemExit):
        U.main(base + ['--seed', '1204'])   # 틀과 다른 seed
    with pytest.raises(SystemExit):
        U.main(base + ['--seed', '1203', '--roster', str(path)])   # 로스터와 틀은 둘 중 하나
    with pytest.raises(SystemExit):
        U.main(base + ['--seed', '1203', '--s8-only'])
