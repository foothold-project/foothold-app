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
