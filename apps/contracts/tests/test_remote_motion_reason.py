"""#511·#512 에이전트가 리모컨 순정 모드 중 보내는 장치 상태 까닭을 서버가 받는다 (11/27 실기: 거절돼 연결이 끊김)."""
import pytest
from pydantic import ValidationError

from apps.contracts import models as C


def test_device_status_reason_remote_motion_state_is_valid():
    device = C.Device.model_validate({'key': 'go2-sport', 'kind': 'OTHER', 'label': 'sport', 'state': 'OK',
                                      'status_code': {'raw': 2010, 'level': 'ACCEPTED', 'reason': 'REMOTE_MOTION_STATE'}})
    assert device.status_code.reason == 'REMOTE_MOTION_STATE'


@pytest.mark.parametrize('model', [C.AgentHello, C.AgentState])
def test_remote_held_is_an_optional_strict_boolean(model):
    field = model.model_json_schema()['properties']['remote_held']
    assert field['type'] == 'boolean'
    assert 'remote_held' not in model.model_json_schema()['required']


def test_remote_control_event_preserves_boolean_semantics():
    message = dict(t='event', code='REMOTE_CONTROL_CHANGED', severity='info', robot_at=None)
    assert C.AgentEvent(**message, data={'held': True}).data == {'held': True}
    for data in ({}, {'held': 'false'}, {'held': 1}, {'held': None}):
        with pytest.raises(ValidationError):
            C.AgentEvent(**message, data=data)
