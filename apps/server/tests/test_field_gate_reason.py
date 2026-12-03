"""field_gate_reason · body_age_s (팀장 12/03 15:54): 관문 닫힌 까닭 이름을 고정 목록으로 묶어 화면에 넘긴다."""
from typing import get_args

import pytest
from pydantic import ValidationError

from apps.contracts import models as C
from apps.server.fh_server.realtime import AGENT, Realtime
from apps.server.fh_server.robots import FIELD_GATE_REASONS, field_gate_reason
from .test_direct_server import real_ping, real_robot
from .test_latch_reason import runtime  # noqa: F401
from .test_realtime import agent, app_token, hello, receive, reply, rt, screen, send, state  # noqa: F401
from .test_status_since import connect, send_and_wait


# 에이전트 Gate 가 내는 까닭 이름 (merge/agent-1203h 위 fix/gate-cause-agent-1203 의 setup/runtime.py · identity.py).
# 이 가지의 apps/agent 는 옛 판이라 글자를 직접 적는다. approval_invalid 는 일부러 OTHER (중립 문구).
AGENT_GATE_CAUSES = {
    'activation_feedback_lost', 'activation_pending', 'approval_connection', 'approval_expired', 'approval_missing',
    'approval_replaced', 'approval_revoked', 'connection_changed', 'feedback_identity_conflict', 'identity_changed',
    'identity_check_delayed', 'identity_check_failed', 'identity_unavailable', 'identity_unconfirmed', 'link_lost',
    'nic_check_delayed', 'nic_check_failed', 'nic_mismatch', 'preflight_unavailable', 'runtime_exit', 'shutdown',
    'transport_closed'}


@pytest.mark.parametrize('cause, expected', [
    ('identity_unavailable', 'BODY_LINK'), ('identity_check_failed', 'BODY_LINK'),
    ('identity_changed', 'IDENTITY'), ('identity_unconfirmed', 'IDENTITY'),
    ('approval_missing', 'APPROVAL_OFF'), ('approval_revoked', 'APPROVAL_OFF'),
    ('approval_expired', 'APPROVAL_EXPIRED'), ('activation_pending', 'APPROVAL_PENDING'),
    ('preflight_unavailable', 'PREFLIGHT'), ('nic_mismatch', 'NIC'), ('link_lost', 'SESSION'),
    ('brand_new', 'OTHER'), (None, None),
])
def test_table(cause, expected):
    assert field_gate_reason('CLOSED', cause) == expected
    assert field_gate_reason('OPEN', cause) is None and field_gate_reason(None, cause) is None


def test_table_is_closed_and_covers_agent_gate_names():
    assert set(FIELD_GATE_REASONS.values()) <= set(get_args(C.FieldGateReason))
    assert AGENT_GATE_CAUSES - set(FIELD_GATE_REASONS) == set()
    assert field_gate_reason('CLOSED', 'approval_invalid') == 'OTHER'


@pytest.mark.parametrize('bad', ['Not_Upper', 'x\nTOKEN=y', 'a' * 65, '', 3, True])
def test_agent_contract_bounds_gate_cause(bad):
    with pytest.raises(ValidationError):
        AGENT.validate_python(state(field_gate='CLOSED', field_gate_cause=bad))


@pytest.mark.parametrize('bad', [-1, 86401, float('nan'), 'x'])
def test_agent_contract_bounds_body_age(bad):
    with pytest.raises(ValidationError):
        AGENT.validate_python(state(body_age_s=bad))


def screen_of(realtime, rid, **fields):
    realtime.agents[rid].auth_checked = realtime.clock()
    payload = state()
    payload.update(fields)
    assert Realtime.accept_state(realtime, rid, realtime.agents[rid], C.AgentState.model_validate(payload))
    return Realtime.screen_state(realtime, rid)


def test_screen_state_reason_and_body_age(runtime):
    realtime, rid = runtime
    first = screen_of(realtime, rid, field_gate='CLOSED', field_gate_cause='identity_unavailable', body_age_s=1200.0)
    assert first['field_gate_reason'] == 'BODY_LINK' and first['body_age_s'] == 1200.0
    realtime.clock.step(2)
    # 서버가 받은 뒤 지난 시간도 더한다 (상태가 3 초 안에 신선한 동안)
    assert Realtime.screen_state(realtime, rid)['body_age_s'] == 1202.0
    # 옛 에이전트: 까닭 · 나이 없음 → null (화면은 중립 문구)
    old = screen_of(realtime, rid, field_gate='CLOSED')
    assert old['field_gate_reason'] is None and old['body_age_s'] is None
    opened = screen_of(realtime, rid, field_gate='OPEN', field_gate_cause='approval_missing', body_age_s=0.0)
    assert opened['field_gate_reason'] is None and opened['body_age_s'] == 0.0
    realtime.clock.step(3.001)
    stale = Realtime.screen_state(realtime, rid)
    assert stale['field_gate_reason'] is None and stale['body_age_s'] is None
    assert C.ScreenState.model_validate(stale).field_gate_reason is None


def test_robot_summary_and_screen_socket_carry_reason(client, seeded, rt):
    rid = real_robot(client, seeded)
    admin = app_token(client, 'admin')
    with connect(client, rid) as ag:
        ag.send_json(hello())
        real_ping(ag)
        body = send_and_wait(client, ag, rid, admin, None, field_gate='CLOSED', field_gate_cause='identity_unavailable')
        assert body['field_gate_reason'] == 'BODY_LINK'
        with screen(client, app_token(client, 'admin')) as ws:
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            ag.send_json(state(7, field_gate='CLOSED', field_gate_cause='approval_missing', body_age_s=3.5))
            frame = receive(ws, 'state', predicate=lambda b: b['stop_gen'] == 7)
            assert frame['field_gate_reason'] == 'APPROVAL_OFF' and frame['body_age_s'] >= 3.5
            assert C.ScreenState.model_validate(frame).field_gate_reason == 'APPROVAL_OFF'
