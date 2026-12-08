"""기체 확인으로 에이전트가 조종권을 거두면 서버도 lease 를 푼다 (demo-fix-1405 · 17:50 격리 예행).

에이전트 setup/runtime.py Gate.revoke 는 출력 · lease_id 만 지우고 상태 보고의 field_gate CLOSED · 까닭 (identity_check_delayed)
으로만 알렸다. 서버가 lease 를 쥔 채라 앱은 계속 「조종권」 · 엎드리기는 결과 기다림에서 멈춤 · Classic 은 gait-failed.
"""
from .test_realtime import agent, app_token, receive, reply, screen, send, state, take
from .test_remote_control import ready, subscribe
from .test_server_drive import trial  # noqa: F401


def take_closed(ws, ag, rid, gen, **gate_fields):
    """test_realtime.take 와 같고 에이전트 상태에 관문 칸을 싣는다 (실기 에이전트는 늘 싣는다)."""
    assert reply(ws, send(ws, 'lease.take', rid))['ok']
    assert receive(ag, 'lease')['lease_id'] is None
    stop = receive(ag, 'stop')
    ag.send_json(state(gen, stop_ref=stop['stop_ref'], **gate_fields))
    lease = receive(ag, 'lease')['lease_id']
    assert lease is not None
    receive(ws, 'lease', predicate=lambda x: x.get('lease_id') == lease)
    return lease


def gate(ws, reason):
    return receive(ws, 'state', predicate=lambda msg: msg.get('field_gate_reason') == reason)


def test_body_link_close_releases_the_app_lease_and_take_works_again(trial, seeded):
    rid = seeded['robots']['mine']
    with agent(trial, seeded) as ag, screen(trial, app_token(trial)) as ws:
        ready(ag)
        subscribe(ws, rid)
        take(ws, ag, rid)
        ag.send_json(state(3, field_gate='OPEN'))
        ag.send_json(state(4, field_gate='CLOSED', field_gate_cause='identity_check_delayed'))
        assert receive(ag, 'lease')['lease_id'] is None
        assert receive(ag, 'stop')['cause'] == 'field_approval_revoked'   # 에이전트 NO_LATCH: 서기만
        assert receive(ws, 'lease', predicate=lambda m: m.get('lease_id') is None)['holder'] is None
        assert gate(ws, 'BODY_LINK')['robot'] == str(rid)   # 앱 「로봇 본체와 연결이 끊겨 …」
        # 까닭이 그대로 BODY_LINK 인 채 다시 「조종 시작」: 새 lease 는 거두지 않는다 (바뀐 순간만)
        take_closed(ws, ag, rid, 5, field_gate='CLOSED', field_gate_cause='identity_check_delayed')
        ag.send_json(state(6, field_gate='CLOSED', field_gate_cause='activation_pending'))
        gate(ws, 'APPROVAL_PENDING')
        ag.send_json(state(7, field_gate='OPEN'))
        receive(ws, 'state', predicate=lambda msg: msg.get('field_gate') == 'OPEN')
        assert reply(ws, send(ws, 'lease.release', rid))['ok']
        assert receive(ag, 'stop')['cause'] == 'lease_release'   # 앞에 다른 lease null 이 없었다


def test_other_closed_reasons_keep_the_lease(trial, seeded):
    rid = seeded['robots']['mine']
    with agent(trial, seeded) as ag, screen(trial, app_token(trial)) as ws:
        ready(ag)
        subscribe(ws, rid)
        take(ws, ag, rid)
        ag.send_json(state(3, field_gate='CLOSED', field_gate_cause='activation_pending'))
        gate(ws, 'APPROVAL_PENDING')
        assert reply(ws, send(ws, 'lease.release', rid))['ok']
        assert receive(ag, 'stop')['cause'] == 'lease_release'
