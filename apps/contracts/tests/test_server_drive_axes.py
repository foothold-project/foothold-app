"""Screen accepts exact trial SI tuples while other axes stay normalized."""
from uuid import uuid4
import pytest
from jsonschema import Draft202012Validator
from apps.contracts import models as C
from apps.contracts.server_drive import ALLOWED


def frame(axes):
    return dict(t='cmd',id='fake-speed',robot=str(uuid4()),lease_id=str(uuid4()),seq=0,axes=axes)


@pytest.mark.parametrize('axes',[list(value) for value in ALLOWED])
def test_exact_server_speed_table_matches_wire_schema(axes):
    value=frame(axes)
    assert C.ScreenCmd.model_validate(value).axes==axes
    Draft202012Validator(C.ScreenCmd.model_json_schema()).validate(value)


@pytest.mark.parametrize('axes',[[1.5,1.5,0],[1.50001,0,0],[0,2.5,0],[0,0,2.50001],
                                [0,0,-2.50001],[.1,0,2.5],[1.2,.6,0],[1.2,0,1.3],[True,0,0]])
def test_non_normalized_non_table_values_are_rejected(axes):
    value=frame(axes)
    with pytest.raises(ValueError):C.ScreenCmd.model_validate(value)
    # The schema states the simulation SI box loosely (each axis within 1.5); the exact box is runtime.
    if axes != [True,0,0] and any(abs(a) > 1.5 for a in axes):
        assert not Draft202012Validator(C.ScreenCmd.model_json_schema()).is_valid(value)


@pytest.mark.parametrize('axes',[[1.2,0,0],[-1.5,0,.5],[1.5,.5,-1.2],[-1.5,-.5,1.2],[0,0,1.2]])
def test_simulation_si_inside_the_ceiling_is_accepted(axes):
    # 11/29 조종 길 통일: the web sends teleop SI to a simulation robot (SIM_CEILING); the server
    # then checks the robot kind (realtime.screen_cmd_axes_ok).
    value=frame(axes)
    assert C.ScreenCmd.model_validate(value).axes==axes
    Draft202012Validator(C.ScreenCmd.model_json_schema()).validate(value)


# 11/29 Codex 2 차: the published schema and runtime validation agree on the same inputs,
# for the screen frame and the agent frame alike.
SAME = [([1.2, .6, 0], False), ([.1, 0, 2.5], False), ([1.5, 1.5, 0], False), ([0, 0, 1.3], False),
        ([1.6, 0, 0], False), ([1.2, 0, 0], True), ([1.5, .5, -1.2], True), ([-1.5, -.5, 1.2], True),
        ([1, -1, 1], True), ([1.5, 0, 2.5], True), ([0, 0, -2.5], True), ([1.5, 0, 0], True)]


def agent_frame(axes):
    return dict(t='cmd', lease_id=str(uuid4()), seq=0, axes=axes, t_server='2026-11-29T04:24:00Z')


@pytest.mark.parametrize('model,build', [(C.ScreenCmd, frame), (C.AgentCommand, agent_frame)])
@pytest.mark.parametrize('axes,ok', SAME)
def test_schema_and_runtime_agree(model, build, axes, ok):
    value = build(axes)
    schema_ok = Draft202012Validator(model.model_json_schema(mode='validation')).is_valid(value)
    try:
        model.model_validate(value)
        runtime_ok = True
    except ValueError:
        runtime_ok = False
    assert (schema_ok, runtime_ok) == (ok, ok)


def test_measure_vy_feature_is_optional_on_the_wire_for_old_servers():
    """Codex e099175c P2: 옛 서버의 features {'voice': ...} 도 발행 계약 (JSON schema · TS) 에 맞아야 한다."""
    old = dict(client='web', csrf_token=None, features={'voice': False})
    Draft202012Validator(C.SessionInfo.model_json_schema(mode='serialization')).validate(old)
    assert C.SessionInfo.model_validate(old).features.measure_vy is False
    new = dict(old, features={'voice': False, 'measure_vy': True})
    Draft202012Validator(C.SessionInfo.model_json_schema(mode='serialization')).validate(new)


def test_agent_hello_drive_features_are_optional_and_closed():
    base = dict(t='hello', proto='fh-agent/2', agent_version='fake-test', robot_model=None, firmware=None,
                devices=[], map_versions=[], last_floor_id=None, latched=True, stop_gen=1, lease_id=None, run=None)
    assert C.AgentHello.model_validate(base).drive_features is None
    assert C.AgentHello.model_validate(dict(base, drive_features=['measure_vy'])).drive_features == ['measure_vy']
    with pytest.raises(ValueError):
        C.AgentHello.model_validate(dict(base, drive_features=['fast']))
