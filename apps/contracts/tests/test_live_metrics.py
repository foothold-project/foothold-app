"""D6 실시간 지표 (state.metrics): 모든 칸 선택 · 받지 못한 값은 null · 0 을 지어내지 않음."""
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from apps.contracts.models import AgentState, LiveMetrics, ScreenState

FULL = dict(rtt_ms=27.5, cam_latency_ms=120., cam_fps=5., lidar_hz=10.1, depth_fps=30.,
            imu_hz=500., policy_hz=50., gait_mode='start', link='wifi', body_temp_c=41.)


def agent_state(**kw):
    return dict(t='state', pose=dict(floor_id=None, x=None, y=None, yaw=None, confidence=None),
                speed=None, battery=dict(soc=None), latched=True, stop_gen=0, stop_ref=0,
                applied=[0, 0, 0], mode='FREE', **kw)


def test_round_trip_full_and_empty():
    assert LiveMetrics.model_validate(FULL).model_dump(mode='json') == FULL
    empty = LiveMetrics().model_dump(mode='json')
    assert set(empty) == set(FULL) and all(v is None for v in empty.values())
    assert LiveMetrics.model_validate_json(json.dumps(FULL)) == LiveMetrics(**FULL)


@pytest.mark.parametrize('bad', [dict(cam_fps=-1), dict(link='5g'), dict(gait_mode='trot'),
                                 dict(rtt_ms=float('inf')), dict(imu_hz='500'), dict(body_temp_c=255),
                                 dict(body_temp_c=-41), dict(lidar_hz=10 ** 400), dict(policy_hz=True),
                                 dict(cam_latency_ms=[1]), dict(depth_fps=float('nan'))])
def test_invalid_display_values_become_null_not_rejected(bad):
    """보기 전용 칸: 틀린 값은 None (거절하면 latched · stop_gen 이 든 상태 전체가 버려진다)."""
    (key, _), = bad.items()
    assert getattr(LiveMetrics.model_validate(bad), key) is None


def test_unknown_key_is_still_rejected():
    with pytest.raises(ValidationError):
        LiveMetrics.model_validate(dict(extra=1))


def test_agent_state_survives_bad_body_temperature():
    state = AgentState.model_validate(agent_state(metrics=dict(body_temp_c=255, imu_hz=500)))
    assert state.latched is True and state.stop_gen == 0
    assert state.metrics.body_temp_c is None and state.metrics.imu_hz == 500


def test_agent_state_metrics_optional_and_omitted_when_absent():
    old = AgentState.model_validate(agent_state())
    assert old.metrics is None and 'metrics' not in old.model_dump(mode='json')
    new = AgentState.model_validate(agent_state(metrics=dict(imu_hz=500., cam_fps=None)))
    dumped = new.model_dump(mode='json')['metrics']
    assert dumped['imu_hz'] == 500 and dumped['cam_fps'] is None and dumped['lidar_hz'] is None


def test_screen_state_metrics_optional_in_generated_schema():
    schemas = Path(__file__).resolve().parents[1] / 'schema'
    for name in ('AgentState', 'ScreenState'):
        schema = json.loads((schemas / f'{name}.json').read_text())
        assert 'metrics' in schema['properties'] and 'metrics' not in schema.get('required', [])
    frame = dict(robot='00000000-0000-0000-0000-000000000001', connection='ONLINE', status=None,
                 battery=None, location=None, devices=[], speed=None, latency_ms=None, latched=None,
                 stop_gen=None, applied=None)
    assert ScreenState.model_validate(frame).metrics is None
    assert ScreenState.model_validate({**frame, 'metrics': FULL}).metrics == LiveMetrics(**FULL)


@pytest.mark.parametrize('bad', [[1, 2], 'fast', 3, True, dict(extra=1), dict(cam_fps=5, nope=None)])
def test_agent_state_survives_malformed_metrics_object(bad):
    """metrics 칸 자체가 틀린 형이어도 상태 (latched · stop_gen) 는 받고 metrics 만 None."""
    state = AgentState.model_validate(agent_state(metrics=bad))
    assert state.metrics is None and state.latched is True and state.stop_gen == 0
    assert 'metrics' not in state.model_dump(mode='json')
    parsed = AgentState.model_validate_json(json.dumps(agent_state(metrics=bad)))
    assert parsed.metrics is None and parsed.latched is True


def test_cam_fps_description_says_app_fetch_count():
    doc = LiveMetrics.model_fields['cam_fps'].description or ''
    assert '앱이 받아 온 그림 횟수' in doc and '5' in doc


def deep(n):
    value = 1
    for _ in range(n):
        value = [value]
    return value


@pytest.mark.parametrize('bad', [dict(link='wi\x00fi'), dict(gait_mode='\x00'), ['\x00'], 'x\x00',
                                 dict(cam_fps=deep(70))])
def test_nul_or_deep_metrics_drop_only_metrics_before_nul_check(bad):
    """보기 칸의 NUL · 깊은 중첩: 재귀 NUL 검사 (reject_nul) 보다 먼저 metrics 만 버린다 (서버 AgentMessage 길도)."""
    from pydantic import TypeAdapter
    from apps.contracts.models import AgentMessage
    raw = json.dumps(agent_state(metrics=bad))  # NUL 은 \u0000 으로 escape 된 JSON
    assert '\\u0000' in raw or 'cam_fps' in raw
    for parsed in (AgentState.model_validate(agent_state(metrics=bad)), AgentState.model_validate_json(raw),
                   TypeAdapter(AgentMessage).validate_json(raw)):
        assert parsed.metrics is None and parsed.latched is True and parsed.stop_gen == 0


def test_nul_outside_metrics_is_still_rejected():
    with pytest.raises(ValidationError):
        AgentState.model_validate(agent_state(metrics=dict(cam_fps=5)) | {'mode': 'F\x00'})
    with pytest.raises(ValidationError):
        AgentState.model_validate_json(json.dumps(agent_state(metrics=dict(link='\x00')) | {'mode': 'F\x00'}))


@pytest.mark.parametrize('levels', [62, 63, 64, 65])
def test_nesting_boundary_keeps_state_and_valid_neighbours(levels):
    """cam_fps 에 깊은 배열: LiveMetrics 혼자는 63 단까지 읽고 (cam_fps 만 None), 그보다 깊으면 metrics 만 None.
    어느 경우에도 바깥 재귀 검사가 state 전체를 거절하지 않는다 (검증한 객체를 그대로 넘김)."""
    from pydantic import TypeAdapter
    from apps.contracts.models import AgentMessage
    raw = json.dumps(agent_state(metrics=dict(cam_fps=deep(levels), imu_hz=500)))
    for parsed in (AgentState.model_validate(json.loads(raw)), AgentState.model_validate_json(raw),
                   TypeAdapter(AgentMessage).validate_json(raw)):
        assert parsed.latched is True and parsed.stop_gen == 0
        if levels <= 63:
            assert parsed.metrics.cam_fps is None and parsed.metrics.imu_hz == 500
        else:
            assert parsed.metrics is None
