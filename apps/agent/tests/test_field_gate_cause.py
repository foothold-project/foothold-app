"""관문 닫힘 까닭 보고 (팀장 12/03 15:54): Go2 본체가 말이 없으면 승인 꺼짐보다 본체 끊김을 먼저 알린다."""
import time

from foothold_agent.go2_direct.reporting import project
from test_setup_pairing import rig, SERIAL


def test_closed_cause_never_approved_is_approval_missing_and_open_has_none():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    value = session._state()
    assert value['field_gate'] == 'CLOSED' and value['field_gate_cause'] == 'approval_missing'
    session.receive({'t': 'field_approval', 'expires_at': 1100}); activate()
    value = session._state()
    assert value['field_gate'] == 'OPEN' and 'field_gate_cause' not in value
    session.receive({'t': 'field_approval', 'expires_at': None})
    assert session._state()['field_gate_cause'] == 'approval_revoked'


def test_closed_cause_expired_approval():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    session.receive({'t': 'field_approval', 'expires_at': 1100}); activate()
    assert gate.active is not None
    wall.value, now.value = 1200, now.value + 200
    inputs.serial_received = time.monotonic()
    assert session._state()['field_gate_cause'] == 'approval_expired'


def test_closed_cause_body_silent_wins_over_approval():
    """15:37 실기: lowstate 끊김 → serial_stale → identity_unavailable. 승인이 없어도 본체 끊김을 보고."""
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    inputs.serial_received = time.monotonic() - 60
    value = session._state()
    assert value['field_gate'] == 'CLOSED' and value['field_gate_cause'] == 'identity_unavailable'


def test_closed_cause_nic_and_preflight():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    nic_ok[0] = False
    assert session._state()['field_gate_cause'] == 'nic_mismatch'
    gate, session, *_ = rig(ready=False)
    assert session._state()['field_gate_cause'] == 'preflight_unavailable'


def test_closed_cause_other_body_serial_is_identity_changed():
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    gate.serial = '9999-9999'
    inputs.serial_received = time.monotonic()
    assert session._state()['field_gate_cause'] == 'identity_changed'


def test_body_age_reports_lowstate_age_and_omits_never_received():
    snap = {'sources': {'lowstate': {'fresh': False, 'age_s': 1200.04}}}
    assert project(snap, 0)['body_age_s'] == 1200.0
    assert 'body_age_s' not in project({'sources': {'lowstate': {'fresh': False, 'age_s': None}}}, 0)
    assert 'body_age_s' not in project({}, 0)
    assert project({'sources': {'lowstate': {'fresh': False, 'age_s': 9e9}}}, 0)['body_age_s'] == 86400.0


def test_clear_before_activation_reports_revoked_not_pending():
    """Codex 12/03 반려 1: 승인 1100 → 활성화 전 승인 비움 → approval_replaced (APPROVAL_PENDING) 가 남지 않음."""
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    session.receive({'t': 'field_approval', 'expires_at': 1100})
    assert session._state()['field_gate_cause'] == 'activation_pending'
    session.receive({'t': 'field_approval', 'expires_at': None})
    value = session._state()
    assert value['field_gate'] == 'CLOSED' and value['field_gate_cause'] == 'approval_revoked'


def test_body_cause_does_not_outlive_body_recovery_after_clear():
    """Codex 12/03 반려 2: 활성 → serial 60 초 늙어 닫힘 (identity_unavailable) → 승인 비움 → 본체 복구 → approval_revoked."""
    from test_go2_feedback import low, sport
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    session.receive({'t': 'field_approval', 'expires_at': 1100}); activate()
    assert gate.active is not None
    inputs.serial_received = time.monotonic() - 60
    assert session._state()['field_gate_cause'] == 'body_link_revoked'   # 출력을 실제로 거둠 (서버 BODY_LINK · lease 풀기)
    session.receive({'t': 'field_approval', 'expires_at': None})
    inputs.lowstate(low(2)); inputs.sportmodestate(sport(2))
    value = session._state()
    assert value['field_gate'] == 'CLOSED' and value['field_gate_cause'] == 'approval_revoked'


def test_body_cause_passes_to_revoked_once_body_is_back_without_clear():
    """본체 때문에 닫힌 뒤 본체가 돌아와도 (승인 비움이 없어도) 까닭은 본체 쪽 그대로 (서버 BODY_LINK · 앱 「로봇 본체와 연결이 끊겨」).
    예전 기대 approval_revoked 는 앱에 「현장 승인이 꺼져 있어」 거짓 문구를 냈다 (조정 12/08 17:24 · 80beed817)."""
    from test_go2_feedback import low, sport
    gate, session, client, inputs, wall, now, nic_ok, made, activate = rig()
    session.receive({'t': 'field_approval', 'expires_at': 1100}); activate()
    inputs.serial_received = time.monotonic() - 60
    assert session._state()['field_gate_cause'] == 'body_link_revoked'   # 출력을 실제로 거둠 (서버 BODY_LINK · lease 풀기)
    inputs.lowstate(low(3)); inputs.sportmodestate(sport(3))
    assert session._state()['field_gate_cause'] == 'body_link_revoked'
