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
