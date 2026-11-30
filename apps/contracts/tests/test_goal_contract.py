"""찍은 목표점으로 이동 (약속 판 1.1): goal · goal.cancel · goal.state 모양."""
from uuid import uuid4

import pytest
from jsonschema import Draft202012Validator
from pydantic import TypeAdapter, ValidationError

from apps.contracts import models as C

SCREEN, AGENT_IN, AGENT_OUT = (TypeAdapter(C.ScreenMessage), TypeAdapter(C.AgentMessage),
                               TypeAdapter(C.ServerAgentMessage))


def doc_goal(**over):
    """문서 그대로의 꼴: robot_id, id 없음."""
    return {'t': 'goal', 'robot_id': str(uuid4()), 'lease_id': str(uuid4()), 'goal_id': str(uuid4()),
            'frame': 'map', 'map_version_id': str(uuid4()), 'floor_id': str(uuid4()), 'x': 3.2, 'y': -1.05,
            'yaw': None, **over}


def test_document_shape_is_accepted_and_forwarded():
    frame = doc_goal()
    screen = SCREEN.validate_python(frame)
    assert screen.id == frame['goal_id'] and str(screen.robot) == frame['robot_id']
    agent = C.AgentGoal(request_id=screen.id, lease_id=screen.lease_id,
                        **screen.model_dump(include=set(C.GoalPoint.model_fields)))
    wire = agent.model_dump(mode='json')
    assert AGENT_OUT.validate_python(wire).x == 3.2
    Draft202012Validator(C.AgentGoal.model_json_schema()).validate(wire)


def test_robot_name_and_explicit_id():
    rid = str(uuid4())
    screen = SCREEN.validate_python(doc_goal(robot=rid, robot_id=rid, id='abc'))
    assert screen.id == 'abc' and str(screen.robot) == rid
    with pytest.raises(ValidationError):
        SCREEN.validate_python(doc_goal(robot=str(uuid4())))  # robot != robot_id


@pytest.mark.parametrize('over', [{'map_version_id': None}, {'floor_id': None}, {'x': float('nan')},
                                  {'yaw': 10.0}, {'frame': 'world'}, {'lease_id': None}])
def test_bad_goal_rejected(over):
    with pytest.raises(ValidationError):
        SCREEN.validate_python(doc_goal(**over))


def test_odom_needs_no_map():
    screen = SCREEN.validate_python(doc_goal(frame='odom', map_version_id=None, floor_id=None, yaw=1.0))
    assert screen.frame == 'odom' and screen.yaw == 1.0


def test_cancel_both_ways():
    gid, rid = str(uuid4()), str(uuid4())
    screen = SCREEN.validate_python({'t': 'goal.cancel', 'robot_id': rid, 'goal_id': gid})
    assert screen.id == gid
    wire = C.AgentGoalCancel(goal_id=gid, reason='HAND').model_dump(mode='json')
    assert AGENT_OUT.validate_python(wire).reason == 'HAND'
    with pytest.raises(ValidationError):
        C.AgentGoalCancel(goal_id=gid, reason='BLOCKED')  # 로봇이 정하는 이유는 서버가 보내지 않는다


def test_state_round_trip_to_screen():
    gid, rid = str(uuid4()), str(uuid4())
    raw = {'t': 'goal.state', 'goal_id': gid, 'state': 'moving', 'reason': None,
           'path': [[0, 0], [1.5, 2.0]], 'remaining_m': 2.4, 'policy': 'start'}
    agent = AGENT_IN.validate_python(raw)
    out = C.ScreenGoalState(robot=rid, robot_id=rid, **agent.model_dump(exclude={'t'})).model_dump(mode='json')
    assert out['path'] == [[0, 0], [1.5, 2.0]] and out['robot_id'] == rid
    Draft202012Validator(C.ScreenGoalState.model_json_schema(mode='serialization')).validate(out)
    for bad in ({'state': 'walking'}, {'reason': 'WHY'}, {'policy': 'nvidia'}, {'remaining_m': -1},
                {'path': [[0, 0]] * 2001}):
        with pytest.raises(ValidationError):
            AGENT_IN.validate_python({**raw, **bad})
