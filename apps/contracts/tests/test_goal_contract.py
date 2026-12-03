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


def test_append_defaults_false_and_forwards():
    """판 1.2: append 가 없으면 false (새 목록), true 면 에이전트까지 그대로."""
    assert SCREEN.validate_python(doc_goal()).append is False
    screen = SCREEN.validate_python(doc_goal(append=True))
    agent = C.AgentGoal(request_id=screen.id, lease_id=screen.lease_id,
                        **screen.model_dump(include=set(C.GoalPoint.model_fields)))
    assert AGENT_OUT.validate_python(agent.model_dump(mode='json')).append is True
    with pytest.raises(ValidationError):
        SCREEN.validate_python(doc_goal(append='yes'))


def test_marks_and_index_round_trip():
    """판 1.2: marks [{x, y, yaw, state}] 와 index (지금 가는 점)."""
    gid, rid = str(uuid4()), str(uuid4())
    marks = [{'x': 1.0, 'y': 0.0, 'yaw': None, 'state': 'passed'},
             {'x': 2.0, 'y': 1.0, 'yaw': None, 'state': 'current'},
             {'x': 3.0, 'y': 1.0, 'yaw': 0.5, 'state': 'pending'}]
    raw = {'t': 'goal.state', 'goal_id': gid, 'state': 'moving', 'reason': None, 'path': None,
           'remaining_m': 2.4, 'policy': 'start', 'marks': marks, 'index': 1}
    agent = AGENT_IN.validate_python(raw)
    out = C.ScreenGoalState(robot=rid, robot_id=rid, **agent.model_dump(exclude={'t'})).model_dump(mode='json')
    assert out['marks'] == marks and out['index'] == 1
    Draft202012Validator(C.ScreenGoalState.model_json_schema(mode='serialization')).validate(out)
    old = AGENT_IN.validate_python({k: v for k, v in raw.items() if k not in ('marks', 'index')})
    assert old.marks is None and old.index is None  # 판 1.1 에이전트도 받는다
    for bad in ({'index': -1}, {'marks': [{**marks[0], 'state': 'done'}]}, {'marks': marks * 100}):
        with pytest.raises(ValidationError):
            AGENT_IN.validate_python({**raw, **bad})


def test_bad_goal_output_reason():
    """mai 01:36: 실기 목표 출력이 상자 밖 · NaN 이면 failed BAD_GOAL_OUTPUT (잠금 아님)."""
    raw = {'t': 'goal.state', 'goal_id': str(uuid4()), 'state': 'failed', 'reason': 'BAD_GOAL_OUTPUT',
           'path': None, 'remaining_m': None, 'policy': 'factory'}
    assert AGENT_IN.validate_python(raw).reason == 'BAD_GOAL_OUTPUT'


def test_link_lost_reason():
    """mai 01:59: 목표 중 연결 · 목표 입력이 끊기면 failed LINK_LOST (다시 이어져도 스스로 가지 않음)."""
    raw = {'t': 'goal.state', 'goal_id': str(uuid4()), 'state': 'failed', 'reason': 'LINK_LOST',
           'path': None, 'remaining_m': None, 'policy': 'start'}
    assert AGENT_IN.validate_python(raw).reason == 'LINK_LOST'


def test_goal_z_is_optional_and_forwarded():
    """판 1.4 (mai 03:06): 계단 위 · 언덕 목표의 높이 z (m, 지도 좌표 위쪽). 없으면 null, 있으면 에이전트까지 그대로."""
    assert SCREEN.validate_python(doc_goal()).z is None  # 판 1.3 화면 그대로
    screen = SCREEN.validate_python(doc_goal(z=1.25))
    agent = C.AgentGoal(request_id=screen.id, lease_id=screen.lease_id,
                        **screen.model_dump(include=set(C.GoalPoint.model_fields)))
    wire = agent.model_dump(mode='json')
    assert wire['z'] == 1.25 and AGENT_OUT.validate_python(wire).z == 1.25
    Draft202012Validator(C.AgentGoal.model_json_schema()).validate(wire)
    for bad in (float('nan'), float('inf'), -float('inf'), 1e9, 'high'):  # x · y 와 같은 GoalCoordinate 규칙
        with pytest.raises(ValidationError):
            SCREEN.validate_python(doc_goal(z=bad))


def test_marks_carry_z_and_old_marks_still_pass():
    """판 1.4: goal.state marks 의 z 는 받은 목표 z 의 되돌림. z 없는 (판 1.3) 에이전트 marks 도 받고 화면엔 칸 없이."""
    gid, rid = str(uuid4()), str(uuid4())
    marks = [{'x': 1.0, 'y': 0.0, 'yaw': None, 'z': 1.25, 'state': 'current'},
             {'x': 2.0, 'y': 1.0, 'yaw': None, 'state': 'pending'}]
    raw = {'t': 'goal.state', 'goal_id': gid, 'state': 'moving', 'reason': None, 'path': None,
           'remaining_m': 2.4, 'policy': 'start', 'marks': marks, 'index': 0}
    agent = AGENT_IN.validate_python(raw)
    out = C.ScreenGoalState(robot=rid, robot_id=rid, **agent.model_dump(exclude={'t'})).model_dump(mode='json')
    assert out['marks'] == marks  # z 없는 점은 칸 없이 그대로
    Draft202012Validator(C.ScreenGoalState.model_json_schema(mode='serialization')).validate(out)
    with pytest.raises(ValidationError):
        AGENT_IN.validate_python({**raw, 'marks': [{**marks[0], 'z': float('nan')}]})
