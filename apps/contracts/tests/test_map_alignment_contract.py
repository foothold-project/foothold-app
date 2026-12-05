"""지도 위치 맞추기 (재위치 추정): 웹 PUT 본문 · 서버 → 실기 에이전트 t='map.align'."""
import math
from uuid import uuid4

import pytest
from pydantic import TypeAdapter, ValidationError

from apps.contracts import models as C

SERVER_AGENT = TypeAdapter(C.ServerAgentMessage)


def body(**overrides):
    return {'floor_id': str(uuid4()), 'map_version_id': str(uuid4()), 'x': 1.5, 'y': -2, 'yaw': 0.5, **overrides}


def test_set_body_is_finite_bounded_map_pose():
    got = C.MapAlignmentSet.model_validate(body())
    assert (got.x, got.y, got.yaw) == (1.5, -2.0, 0.5)
    for bad in (body(x=float('nan')), body(yaw=4.0), body(x=20000.0), body(x='1'), {'x': 1.0, 'y': 1.0, 'yaw': 0.0},
                body(floor_id='f1'), body(extra=1)):
        with pytest.raises(ValidationError):
            C.MapAlignmentSet.model_validate(bad)


def test_agent_frame_anchor_needs_alignment_and_null_clears():
    pose = {'alignment_id': str(uuid4()), **body(yaw=math.pi)}
    anchored = SERVER_AGENT.validate_python({'t': 'map.align', 'anchor': True, 'alignment': pose})
    assert isinstance(anchored, C.AgentMapAlignment) and anchored.alignment.yaw == math.pi
    cleared = SERVER_AGENT.validate_python({'t': 'map.align', 'anchor': False, 'alignment': None})
    assert cleared.alignment is None
    for bad in ({'t': 'map.align', 'anchor': True, 'alignment': None},
                {'t': 'map.align', 'anchor': 1, 'alignment': pose},
                {'t': 'map.align', 'anchor': False}):
        with pytest.raises(ValidationError):
            SERVER_AGENT.validate_python(bad)


def test_raster_identity_is_optional_and_checked():
    pose = {'alignment_id': str(uuid4()), **body()}
    raster = {'image_sha256': 'a' * 64, 'resolution': 0.05, 'origin_x': -2.0, 'origin_y': -1.0, 'origin_yaw': 0.0,
              'width': 200, 'height': 160}
    got = SERVER_AGENT.validate_python({'t': 'map.align', 'anchor': True, 'alignment': {**pose, 'raster': raster}})
    assert got.alignment.raster.width == 200
    assert SERVER_AGENT.validate_python({'t': 'map.align', 'anchor': True, 'alignment': pose}).alignment.raster is None
    for bad in ({**raster, 'image_sha256': 'A' * 64}, {**raster, 'resolution': 0}, {**raster, 'width': 0}):
        with pytest.raises(ValidationError):
            SERVER_AGENT.validate_python({'t': 'map.align', 'anchor': True, 'alignment': {**pose, 'raster': bad}})
