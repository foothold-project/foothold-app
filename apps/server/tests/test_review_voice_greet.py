"""음성 인사 (팀장 12/04 11:57): 인사 · 악수 · 하트 · 기지개는 자세와 같은 음성 주인 길로. 엎드림이면 잠금을 풀지 않는다."""
from .test_agent_voice import _confirm_handover, _post_in_thread, _pump, _state, bearer, command
from .test_realtime import agent, rt  # noqa: F401

GREET = {'command': 'Greet', 'transcript': '인사해'}


def test_system_latch_greet_takes_lease_unlocks_acts_and_releases(client, seeded, rt):
    from .test_realtime import state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2))   # 시스템 잠금 (재기동 뒤 · 사람 STOP 아님)
        thread, box = _post_in_thread(client, seeded, GREET)
        lease = _confirm_handover(ag, 3)
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'
        unlock = _pump(ag, _state(4, 3), 'unlock')
        assert unlock['lease_id'] == lease
        action = _pump(ag, _state(4, 3, False), 'action')
        assert action['lease_id'] == lease and action['action'] == 'Greet'
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        done = _state(4, 3, False, action_result={'request_id': action['request_id'], 'action': 'Greet',
                                                  'status': 'SUCCEEDED', 'code': 'OK', 'sdk_code': None,
                                                  'mode': None, 'enabled': None})
        assert _pump(ag, done, 'lease')['lease_id'] is None
        assert rt.arbiter.robot(rid).holder is None


def test_lying_go2_greet_is_refused_without_unlocking(client, seeded, rt):
    import time
    from .test_realtime import state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2, posture={'state': 'LYING', 'mode': 5}))
        for _ in range(40):
            if (rt.agents[rid].state.get('posture') or {}).get('state') == 'LYING':
                break
            time.sleep(0.05)
        before = rt.arbiter.robot(rid).stop_ref
        assert command(client, bearer(seeded), GREET).json() == {'delivered': False, 'reason': 'refused'}
        r = rt.arbiter.robot(rid)
        assert r.holder is None and r.transfer is None and r.stop_ref == before


def test_human_stop_or_remote_blocks_greet(client, seeded, rt):
    import time
    from .test_realtime import state
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        ag.send_json(state(2, latch_cause='user_stop'))
        for _ in range(40):
            if rt.agents[rid].state.get('latch_cause') == 'user_stop':
                break
            time.sleep(0.05)
        assert command(client, bearer(seeded), GREET).json() == {'delivered': False, 'reason': 'latched'}
        frame = state(3)
        frame['latched'], frame['remote_held'] = False, True
        ag.send_json(frame)
        for _ in range(40):
            if rt.agents[rid].state.get('remote_held') is True:
                break
            time.sleep(0.05)
        assert command(client, bearer(seeded), GREET).json() == {'delivered': False, 'reason': 'remote_active'}
        assert rt.arbiter.robot(rid).holder is None


# ---- Codex 12/04 음성 인사 반려 3 · 5 · 6 (재현 시험을 고친 뒤 기대로) ----

def _until(test, limit=4.0):
    import time
    end = time.monotonic() + limit
    while not test():
        assert time.monotonic() < end
        time.sleep(0.02)


def _result(frame, code='SDK_ACCEPTED', status='SUCCEEDED'):
    return dict(request_id=frame['request_id'], action=frame['action'], status=status,
                code=code, sdk_code=None, mode=None, enabled=None)


def test_second_voice_action_during_running_one_is_refused_and_screen_comes_back(client, seeded, rt):
    # 반려 3: 첫 Hello 가 RUNNING 인 동안 두 번째 음성 동작은 거절만 (lease · 돌려줄 사람 · 끝 대기 그대로)
    from .test_realtime import app_token, reply, screen, send
    rid = str(seeded['robots']['mine'])
    record = rt.arbiter.robot(rid)
    idle = _state(9, 0, False, stop_seen=0, posture={'state': 'STANDING', 'mode': 0})
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(idle)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        prior = _pump(ag, idle, 'lease', lambda f: f.get('lease_id'))['lease_id']
        owner = record.holder.actor
        t1, a1 = _post_in_thread(client, seeded, {'command': 'Hello', 'transcript': '악수'})
        first = _pump(ag, idle, 'action')
        t1.join(4)
        assert a1['r'].json() == {'delivered': True, 'reason': 'voice'}
        voice_lease = record.holder.lease_id
        idle['action_result'] = _result(first, 'SDK_ACCEPTED', 'RUNNING')
        ag.send_json(idle)
        for second in ('Hello', 'Heart', 'stand'):
            assert command(client, bearer(seeded), {'command': second, 'transcript': second}).json() == {
                'delivered': False, 'reason': 'refused'}
        assert record.holder.lease_id == voice_lease and record.transfer is None
        idle['action_result'] = _result(first)
        back = _pump(ag, idle, 'lease', lambda f: f.get('lease_id') not in (None, prior, voice_lease))
        assert record.holder.actor == owner and record.holder.lease_id == back['lease_id']


def test_running_result_keeps_voice_lease_until_body_tracking_ends(client, seeded, rt):
    # 반려 2: 에이전트가 SDK 수락 뒤 RUNNING/SDK_ACCEPTED 로 두는 동안은 돌려주지 않는다
    import time
    rid = str(seeded['robots']['mine'])
    record = rt.arbiter.robot(rid)
    idle = _state(9, 0, False, stop_seen=0, posture={'state': 'STANDING', 'mode': 0})
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        t1, a1 = _post_in_thread(client, seeded, {'command': 'Heart', 'transcript': '하트'})
        frame = _pump(ag, idle, 'action')
        t1.join(4)
        voice_lease = record.holder.lease_id
        idle['action_result'] = _result(frame, 'SDK_ACCEPTED', 'RUNNING')
        for _ in range(10):
            ag.send_json(idle)
            time.sleep(0.05)
        assert record.holder is not None and record.holder.lease_id == voice_lease
        idle['action_result'] = _result(frame)
        assert _pump(ag, idle, 'lease')['lease_id'] is None
        assert record.holder is None


def test_posture_change_during_handover_refuses_before_unlock(client, seeded, rt):
    # 반려 5: 넘김 STOP 뒤 표본이 LYING · TRANSITIONING 으로 바뀌면 잠금을 풀지 않고 동작도 보내지 않는다
    rid = str(seeded['robots']['mine'])
    for posture in ('LYING', 'TRANSITIONING'):
        with agent(client, seeded) as ag:
            before = _state(9, 0, True, stop_seen=0, posture={'state': 'STANDING', 'mode': 0})
            ag.send_json(before)
            _until(lambda: (rt.agents[rid].state.get('posture') or {}).get('state') == 'STANDING')
            worker, box = _post_in_thread(client, seeded, {'command': 'Hello', 'transcript': '악수'})
            stop = _pump(ag, before, 'stop', lambda f: f.get('cause') == 'lease_transfer')
            after = _state(9, stop['stop_ref'], True, stop_seen=stop['stop_ref'], posture={'state': posture, 'mode': 5})
            frames = []
            for _ in range(40):
                ag.send_json(after)
                frames.append(ag.receive_json())
                if not worker.is_alive():
                    break
            worker.join(6)
            assert box['r'].json() == {'delivered': False, 'reason': 'refused'}, posture
            assert not any(f.get('t') in ('unlock', 'action') for f in frames), posture


def test_voice_action_audit_is_recorded_not_quarantined(client, seeded, rt, monkeypatch):
    # 반려 6: 음성 GO2_ACTION 이력이 사용자 FK 로 격리되지 않는다 (사람 칸 비움 · via voice)
    from sqlalchemy.exc import IntegrityError
    from .test_realtime import drain_audit
    rows, failures = [], []
    original = rt.record

    def record(effect):
        if effect.body['op'] != 'GO2_ACTION':
            return original(effect)
        try:
            out = original(effect)
        except IntegrityError as exc:
            failures.append(exc.orig.diag.constraint_name)
            raise
        rows.append(effect.body)
        return out
    monkeypatch.setattr(rt, 'record', record)
    idle = _state(9, 0, False, stop_seen=0, posture={'state': 'STANDING', 'mode': 0})
    with agent(client, seeded) as ag:
        ag.send_json(idle)
        worker, box = _post_in_thread(client, seeded, {'command': 'Hello', 'transcript': '악수'})
        action = _pump(ag, idle, 'action')
        worker.join(4)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        drain_audit(client, rt)
    assert not failures
    assert [(b['user_id'], b['data']['request_id'], b['data']['via']) for b in rows] == [(None, action['request_id'], 'voice')]
