"""duty_fill 계획: 근무 구간 · 기존 칸 피함 · 충전 칸 · 보류 시각 (python3 -m pytest tools/mission_seed/test_duty_fill.py)."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from duty_fill import duty_spans, plan

TZ = ZoneInfo('Asia/Seoul')


def at(h, m=0, d=3):
    return datetime(2026, 12, d, h, m, tzinfo=TZ)


def test_spans_drop_handover_hold():
    spans = duty_spans(at(7), at(7, d=4), ['07:00', '19:00'], 30, TZ)
    assert spans == [('DAY', at(7), at(18, 30)), ('NIGHT', at(19), at(6, 30, d=4))]


def test_plan_fills_duty_without_overlap_and_charges():
    robots = [dict(id='a', name='K-02', shift_crew='DAY'), dict(id='b', name='K-09', shift_crew='NIGHT')]
    menus = {'a': [dict(name='F-A', dur=30)], 'b': [dict(name='F-B', dur=30)]}
    taken = {'a': [(at(9), at(10))]}
    out = plan(robots, menus, [('DAY', at(7), at(18, 30))], [], False, TZ, taken)
    mine = [(k, s, e) for r, k, s, e, _ in out if r['id'] == 'a']
    assert mine[0][1] == at(7) and all(r['id'] == 'a' for r, *_ in out)   # 야간 로봇은 주간 구간에 없음
    assert all(not (s < at(10) and at(9) < e) for _, s, e in mine)          # 기존 칸과 안 겹침
    assert any(k == 'BATTERY_SWAP' for k, _, _ in mine)
    assert all(e <= at(18, 30) for _, _, e in mine)
    assert all(a[2] <= b[1] for a, b in zip(mine, mine[1:]))                # 차례로, 겹침 없음


def test_hold_busy_keeps_patrols_out():
    robots = [dict(id='a', name='K-02', shift_crew='DAY')]
    hours = [dict(day='thu', start='07:00', end='08:30', label='출근 집중')]
    out = plan(robots, {'a': [dict(name='F-A', dur=30)]}, [('DAY', at(7), at(10))], hours, True, TZ)
    assert all(s >= at(8, 30) for _, k, s, _, _ in out if k == 'CONFIRMED')


def test_shift_start_patrols_first_for_every_robot():
    """교대 시작에 충전부터 하는 로봇이 없다 (07:07 K-07 · K-08 충전 출발 고침)."""
    robots = [dict(id=f'r{i}', name=f'K-0{i + 2}', shift_crew='DAY') for i in range(7)]
    menus = {r['id']: [dict(name='F-A', dur=30)] for r in robots}
    out = plan(robots, menus, [('DAY', at(7), at(18, 30))], [], False, TZ)
    first = {}
    for r, k, s, _, _ in sorted(out, key=lambda x: x[2]):
        first.setdefault(r['id'], (k, s))
    assert all(v == ('CONFIRMED', at(7)) for v in first.values())
    swaps = sorted(s for r, k, s, _, _ in out if k == 'BATTERY_SWAP' and s < at(10))
    assert len(set(swaps)) > 1   # 충전 시각은 로봇마다 갈림


def test_one_robot_per_patrol_at_a_time():
    """8830 12/03 07:00: K-02 · K-03 · K-04 · K-06 이 모두 F-A 를 같은 시각에 돌았다. 메뉴가 같아도 갈라 돈다."""
    robots = [dict(id=f'r{i}', name=f'K-0{i + 2}', shift_crew='DAY') for i in range(4)]
    menu = [dict(name=n, scenario_id=n, dur=30, first=(0., 0.), last=(0., 0.)) for n in ('F-A', 'F-B', 'F-C', 'F-H')]
    out = plan(robots, {r['id']: list(menu) for r in robots}, [('DAY', at(7), at(12))], [], False, TZ)
    patrols = [(s, e, item['scenario_id']) for _, k, s, e, item in out if k == 'CONFIRMED']
    assert {sc for s, _, sc in patrols if s == at(7)} == {'F-A', 'F-B', 'F-C', 'F-H'}
    for i, (s, e, sc) in enumerate(patrols):
        assert not any(sc == o and s < oe and os_ < e for j, (os_, oe, o) in enumerate(patrols) if j != i)


def test_slot_length_includes_walking_to_the_first_point():
    """07:36 칸: 시작점까지 10 분 넘게 걸어 칸 안에 할 일 0/13. 칸 = 걷기 + 순찰."""
    robot = dict(id='a', name='K-04', shift_crew='DAY', location=dict(x=0., y=0.), charge_pose=dict(x=0., y=0.))
    far = dict(name='F-C', scenario_id='F-C', dur=30, first=(300., 0.), last=(300., 200.))
    out = plan([robot], {'a': [far]}, [('DAY', at(7), at(9))], [], False, TZ)
    (_, kind, s, e, _), (_, _, s2, e2, _) = out[:2]
    assert kind == 'CONFIRMED' and e - s == timedelta(minutes=30 + 15)   # 300 m x 1.5 / 0.5 m/s = 15 분
    assert e2 - s2 == timedelta(minutes=30 + 10)                           # 끝 (300, 200) -> 첫 (300, 0): 200 m = 10 분


def test_existing_patrol_of_another_robot_counts_as_crowd():
    """12/03 검토 9: 다른 로봇의 기존 v3 순찰과 같은 시각의 같은 순찰은 피한다."""
    robots = [dict(id='a', name='K-02', shift_crew='DAY')]
    menu = [dict(name=n, scenario_id=n, dur=30, first=(0., 0.), last=(0., 0.)) for n in ('F-A', 'F-B')]
    out = plan(robots, {'a': menu}, [('DAY', at(7), at(8))], [], False, TZ, others=[(at(7), at(8), 'F-A')])
    assert out[0][4]['scenario_id'] == 'F-B'


def test_patrols_go_through_the_admin_duty_route_and_rollback_deletes_them(monkeypatch, tmp_path):
    """12/03 재검토 1: 순찰 칸은 서버가 duty 표지를 두는 POST /schedule/duty-slots 로, 충전 칸은 일반 길로 만든다.
    --rollback 은 장부의 칸 id 를 일반 DELETE 로 지운다 (근무조 칸도 같은 길)."""
    import json
    import sys
    import duty_fill

    calls = []

    class FakeApi:
        def __init__(self, base, dry=False):
            pass

        def login(self, *_):
            pass

        def call(self, method, path, body=None, params=None, write=False, headers=None):
            calls.append((method, path, body))
            if path == '/api/v1/org/settings':
                return dict(shift_change_times=['07:00', '19:00'], shift_handover_min=30, busy_hours=[])
            if path == '/api/v1/robots':
                return [dict(id='a', name='K-02', simulation=True, shift_crew='DAY')]
            if path == '/api/v1/schedule':
                return dict(slots=[dict(robot_id='a', kind='CONFIRMED', scenario_id='s1', scenario_version=1,
                                        assignment_id='as1', memo='mission-v3 F-A 06:00', run_state='DONE',
                                        start=at(6, 0).isoformat(), end=at(6, 30).isoformat())]
                            if params['day'] == '2026-12-03' else [])
            if path.startswith('/api/v1/scenarios/'):
                return dict(waypoints=[dict(x=0, y=0)])
            if method == 'POST':
                return dict(id=f'slot-{len(calls)}')
            return None

    monkeypatch.setattr(duty_fill, 'Api', FakeApi)
    monkeypatch.setattr(duty_fill, 'account', lambda _: ('u', 'p'))
    ledger = tmp_path / 'ledger.json'
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--api', 'http://fake', '--from', '2026-12-03T07:00',
                                      '--until', '2026-12-03T19:30', '--ledger', str(ledger)])
    duty_fill.main()
    posts = [(path, body['kind']) for method, path, body in calls if method == 'POST']
    assert posts and all(path == duty_fill.DUTY_PATH for path, kind in posts if kind == 'CONFIRMED')
    assert all(path == '/api/v1/schedule/slots' for path, kind in posts if kind != 'CONFIRMED')
    assert any(kind == 'CONFIRMED' for _, kind in posts)
    # 걷기 모드는 서버가 로봇 설정 기본값(robot_gait)으로 정한다(12/04 K-10 AME-2 고정): 칸 몸에 gait 를 넣지 않음
    assert all('gait' not in body for method, _, body in calls if method == 'POST')
    made = json.loads(ledger.read_text(encoding='utf-8'))['slots']
    calls.clear()
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--account-file', '', '--rollback', str(ledger)])
    duty_fill.main()
    assert [path for method, path, _ in calls if method == 'DELETE'] == [f'/api/v1/schedule/slots/{i}' for i in made]


def test_interrupted_fill_still_writes_the_ledger_of_slots_made(monkeypatch, tmp_path):
    """12/03 재검토 3 차 4: 쓰기 둘이 된 뒤 503 으로 멈춰도 ledger 에 두 칸이 남아 --rollback 이 지운다."""
    import json
    import sys
    import pytest
    import duty_fill

    calls = []

    class FakeApi:
        def __init__(self, base, dry=False):
            pass

        def login(self, *_):
            pass

        def call(self, method, path, body=None, params=None, write=False, headers=None):
            calls.append((method, path, body))
            if path == '/api/v1/org/settings':
                return dict(shift_change_times=['07:00', '19:00'], shift_handover_min=30, busy_hours=[])
            if path == '/api/v1/robots':
                return [dict(id='a', name='K-02', simulation=True, shift_crew='DAY')]
            if path == '/api/v1/schedule':
                return dict(slots=[dict(robot_id='a', kind='CONFIRMED', scenario_id='s1', scenario_version=1,
                                        assignment_id='as1', memo='mission-v3 F-A 06:00', run_state='DONE',
                                        start=at(6, 0).isoformat(), end=at(6, 30).isoformat())]
                            if params['day'] == '2026-12-03' else [])
            if path.startswith('/api/v1/scenarios/'):
                return dict(waypoints=[dict(x=0, y=0)])
            if method == 'POST':
                if sum(m == 'POST' for m, *_ in calls) > 2:
                    raise duty_fill.ApiError(503, 'TEST_INTERRUPTION', 'synthetic')
                return dict(id=f'slot-{len(calls)}')
            return None

    monkeypatch.setattr(duty_fill, 'Api', FakeApi)
    monkeypatch.setattr(duty_fill, 'account', lambda _: ('u', 'p'))
    ledger = tmp_path / 'ledger.json'
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--api', 'http://fake', '--from', '2026-12-03T07:00',
                                      '--until', '2026-12-03T19:30', '--ledger', str(ledger)])
    with pytest.raises(duty_fill.ApiError):
        duty_fill.main()
    saved = json.loads(ledger.read_text(encoding='utf-8'))
    made = saved['slots']
    assert len(made) == 2 and len(saved['pending']) == 1  # 503 받은 세 번째: 들어갔는지 모르니 키와 함께 남는다
    calls.clear()
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--account-file', '', '--rollback', str(ledger)])
    duty_fill.main()
    # 되돌리기: 같은 키로 다시 보내 받은 id 도 지운다 (첫 POST 가 안 들어갔으면 지금 만든 칸을 지워 0 이 된다)
    replay = [path for method, path, _ in calls if method == "POST"]
    deletes = [path for method, path, _ in calls if method == 'DELETE']
    assert len(replay) == 1 and deletes[:2] == [f'/api/v1/schedule/slots/{i}' for i in made] and len(deletes) == 3


class KeyedApi:
    """일정 API 흉내: Idempotency-Key 영수증 (같은 키 = 첫 응답) · 겹침 409 · 응답 유실 주입."""
    dry = False

    def __init__(self):
        self.rows, self.receipts, self.lose_after, self.fail_after_loss = {}, {}, None, False
        self.posts = 0

    def call(self, method, path, body=None, params=None, write=False, headers=None):
        from register_v3 import ApiError
        if method == 'DELETE':
            sid = path.rsplit('/', 1)[1]
            if self.rows.pop(sid, None) is None:
                raise ApiError(404, 'NOT_FOUND', 'gone')
            return None
        key = (headers or {}).get('Idempotency-Key')
        if self.fail_after_loss:
            raise ApiError(503, 'TEST_INTERRUPTION', 'down')
        if key in self.receipts:
            return self.receipts[key]
        sid = f's{len(self.rows) + len(self.receipts) + 1}'
        self.rows[sid] = body
        self.receipts[key] = dict(id=sid)
        self.posts += 1
        if self.lose_after is not None and self.posts == self.lose_after:
            self.fail_after_loss = True
            raise TimeoutError('response lost after commit')
        return dict(id=sid)


def _todo():
    r = dict(id='a', name='K-02', shift_crew='DAY')
    item = dict(name='F-A', scenario_id='x', scenario_version=1, assignment_id='y')
    return [(r, 'CONFIRMED', at(7), at(7, 30), item), (r, 'BATTERY_SWAP', at(7, 33), at(8, 33), None),
            (r, 'CONFIRMED', at(8, 36), at(9, 6), item)]


def _ledger():
    return dict(run='r1', slots=[], pending=[], existing=0, conflicts=[], by_robot={}, plan=[])


def test_rerun_converges_to_the_first_result():
    """Codex 4 차 (c): 같은 입력으로 다시 돌려도 칸이 늘지 않는다 (앞 편성 칸은 자연 키로 existing)."""
    from duty_fill import natural, write
    api = KeyedApi()
    first = _ledger()
    write(api, _todo(), {}, set(), first, TZ)
    assert len(api.rows) == 3
    ours = {natural(b['robot_id'], b['kind'], datetime.fromisoformat(b['start']), datetime.fromisoformat(b['end']))
            for b in api.rows.values()}
    taken = {'a': [(datetime.fromisoformat(b['start']), datetime.fromisoformat(b['end'])) for b in api.rows.values()]}
    again = _ledger()
    write(api, _todo(), taken, ours, again, TZ)
    assert len(api.rows) == 3 and again['slots'] == [] and again['existing'] == 3


def test_lost_response_is_rolled_back_by_its_key():
    """Codex 4 차: 세 번째 POST 가 들어간 뒤 응답만 사라짐 → ledger 2 + pending 1, --rollback 뒤 0 칸."""
    import pytest
    from register_v3 import ApiError
    from duty_fill import rollback, write
    api = KeyedApi()
    api.lose_after = 3
    led = _ledger()
    with pytest.raises(ApiError):
        write(api, _todo(), {}, set(), led, TZ)
    assert len(api.rows) == 3 and len(led['slots']) == 2 and len(led['pending']) == 1
    api.fail_after_loss = False
    out = rollback(api, led)
    assert out == dict(deleted=3, already_gone=0, unmarked=0) and api.rows == {}


def test_lost_response_retry_with_same_key_gets_the_first_id():
    from duty_fill import write
    api = KeyedApi()
    api.lose_after = 2
    api_retry_ok = api.call

    def call(*a, **k):  # 유실 뒤 바로 다시 보내면 서버가 살아 있다
        try:
            return api_retry_ok(*a, **k)
        finally:
            api.fail_after_loss = False
    api.call = call
    led = _ledger()
    write(api, _todo(), {}, set(), led, TZ)
    assert len(api.rows) == 3 and sorted(led['slots']) == sorted(api.rows) and led['pending'] == []


def test_existing_fill_patrols_made_before_the_duty_route_get_marked_and_rollback_unmarks(monkeypatch, tmp_path):
    """8830 12/03: 06:52 편성 칸 (duty false) 은 운영자 확인 무응답에 순찰이 ACTION_FAILED 로 끝났다. 다시 돌리면 시작 전
    자기 순찰 칸에 근무조 표지를 붙이고 (이미 true · 시작한 칸 · 충전 칸 · 남의 칸 · 지난 칸은 두기), --rollback 은 그 표지만 되돌린다."""
    import json
    import sys
    import duty_fill

    calls, duty = [], {'f1': False, 'f2': True, 'f3': False, 'v1': False, 'old': False}

    def slot(sid, memo, h, kind='CONFIRMED', run_state=None):
        return dict(id=sid, robot_id='a', kind=kind, scenario_id='s1', scenario_version=1, assignment_id='as1',
                    memo=memo, run_state=run_state, start=at(h).isoformat(), end=at(h, 30).isoformat())

    class FakeApi:
        dry = False

        def __init__(self, base, dry=False):
            pass

        def login(self, *_):
            pass

        def call(self, method, path, body=None, params=None, write=False, headers=None):
            calls.append((method, path, body))
            if path == '/api/v1/org/settings':
                return dict(shift_change_times=['07:00', '19:00'], shift_handover_min=30, busy_hours=[])
            if path == '/api/v1/robots':
                return [dict(id='a', name='K-14', simulation=True, shift_crew='NIGHT')]
            if path == '/api/v1/schedule':
                return dict(slots=[slot('v1', 'mission-v3 F-D 20:17', 20),
                                   slot('old', 'duty-fill 12-03 18:00 K-14 F-D', 18),
                                   slot('f1', 'duty-fill 12-03 23:01 K-14 F-A', 23),
                                   slot('f2', 'duty-fill 12-03 21:48 K-14 F-D', 21),
                                   slot('f3', 'duty-fill 12-03 22:30 K-14 F-C', 22, run_state='STARTED'),
                                   slot('c1', 'duty-fill 12-03 22:01 K-14 충전', 22, kind='BATTERY_SWAP')]
                            if params['day'] == '2026-12-03' else [])
            if path.startswith('/api/v1/scenarios/'):
                return dict(waypoints=[dict(x=0, y=0)])
            if path.endswith('/duty') and method == 'GET':
                return dict(id=path.split('/')[-2], duty=duty[path.split('/')[-2]])
            if path.endswith('/duty'):
                sid = path.split('/')[-2]
                changed = duty[sid] is not body['duty']
                duty[sid] = body['duty']
                return dict(id=sid, duty=body['duty'], changed=changed)
            if method == 'POST':
                raise duty_fill.ApiError(409, 'SCHEDULE_CONFLICT', 'overlap')
            return None

    monkeypatch.setattr(duty_fill, 'Api', FakeApi)
    monkeypatch.setattr(duty_fill, 'account', lambda _: ('u', 'p'))
    ledger = tmp_path / 'ledger.json'
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--api', 'http://fake', '--from', '2026-12-03T21:00',
                                      '--until', '2026-12-04T03:00', '--ledger', str(ledger)])
    duty_fill.main()
    marks = [path for method, path, body in calls if method == 'POST' and path.endswith('/duty')]
    assert marks == ['/api/v1/schedule/duty-slots/f1/duty']
    assert duty == {'f1': True, 'f2': True, 'f3': False, 'v1': False, 'old': False}
    led = json.loads(ledger.read_text(encoding='utf-8'))
    assert led['marked'] == ['f1'] and led['mark_pending'] == []
    calls.clear()
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--account-file', '', '--rollback', str(ledger)])
    duty_fill.main()
    assert [(p, b) for m, p, b in calls if m == 'POST'] == [
        ('/api/v1/schedule/duty-slots/f1/duty', {'duty': False, 'undo': led['mark_requests']['f1']})]
    assert duty['f1'] is False and duty['f2'] is True


def test_test_robot_without_crew_patrols_all_day_on_the_plain_route(monkeypatch, tmp_path):
    """팀장 12/04 00:48 「시뮬 1대 (시험용, 지형 코스)」: 조 없는 K-10 은 근무조 길이 받지 않으므로 (DUTY_NO_CREW)
    --test-robot 으로 자기 배정 칸 (지형 코스 판 점검) 을 메뉴로 하루 내내 순찰 · 충전 칸을 일반 길로 만든다. 조 로봇은 그대로."""
    import json
    import sys
    import duty_fill

    calls = []

    class FakeApi:
        def __init__(self, base, dry=False):
            pass

        def login(self, *_):
            pass

        def call(self, method, path, body=None, params=None, write=False, headers=None):
            calls.append((method, path, body))
            if path == '/api/v1/org/settings':
                return dict(shift_change_times=['07:00', '19:00'], shift_handover_min=30, busy_hours=[])
            if path == '/api/v1/robots':
                return [dict(id='a', name='K-02', simulation=True, shift_crew='DAY'),
                        dict(id='t', name='K-10', simulation=True, shift_crew=None)]
            if path == '/api/v1/schedule':
                return dict(slots=[dict(robot_id='t', kind='CONFIRMED', scenario_id='terrain', scenario_version=1,
                                        assignment_id='as-t', memo='지형 코스 판 점검 · 시뮬 K-10 (팀장 12/03 03:50) · 배정 붙임',
                                        run_state='DONE', start=at(4, 27).isoformat(), end=at(4, 47).isoformat())]
                            if params['day'] == '2026-12-03' else [])
            if path.startswith('/api/v1/scenarios/'):
                return dict(waypoints=[dict(x=0, y=0)])
            if method == 'POST':
                return dict(id=f'slot-{len(calls)}')
            return None

    monkeypatch.setattr(duty_fill, 'Api', FakeApi)
    monkeypatch.setattr(duty_fill, 'account', lambda _: ('u', 'p'))
    ledger = tmp_path / 'ledger.json'
    monkeypatch.setattr(sys, 'argv', ['duty_fill', '--api', 'http://fake', '--from', '2026-12-03T07:00',
                                      '--until', '2026-12-03T19:30', '--test-robot', 'K-10', '--ledger', str(ledger)])
    duty_fill.main()
    posts = [(path, body) for method, path, body in calls if method == 'POST']
    tests = [(path, body) for path, body in posts if body['robot_id'] == 't']
    patrols = [body for path, body in tests if body['kind'] == 'CONFIRMED']
    assert len(patrols) >= 10 and all(b['assignment_id'] == 'as-t' and b['scenario_id'] == 'terrain' for b in patrols)
    assert all(path == '/api/v1/schedule/slots' for path, _ in tests)          # 근무조 길 아님
    assert any(b['kind'] == 'BATTERY_SWAP' for _, b in tests)                 # 하루 내내 순찰만 하지 않고 충전도
    assert all(b['robot_id'] != 'a' for _, b in posts)                        # K-02 는 메뉴 (v3 칸) 가 없어 그대로
    plan = json.loads(ledger.read_text(encoding='utf-8'))['plan']
    assert {p['what'] for p in plan if p['robot'] == 'K-10'} == {'지형 코스 판 점검', '충전'}
