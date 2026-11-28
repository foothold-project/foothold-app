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
