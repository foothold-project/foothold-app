"""D6 state.metrics: 에이전트가 잰 값은 그대로, rtt_ms 는 서버가 잰 왕복 (latency_ms) · 없으면 null."""
from uuid import UUID

from apps.contracts import models as C
from apps.server.fh_server.realtime import Realtime
from .test_response_latency import rig
from .test_realtime import state

MEASURED = dict(cam_fps=5., lidar_hz=10., imu_hz=500., gait_mode='start', rtt_ms=1.)


def test_agent_metrics_reach_screen_and_rtt_is_server_measured():
    runtime, peer, rid = rig()
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(metrics=MEASURED)))
    frame = Realtime.screen_state(runtime, rid)
    m = frame['metrics']
    assert (m['cam_fps'], m['lidar_hz'], m['imu_hz'], m['gait_mode']) == (5, 10, 500, 'start')
    # 에이전트가 보낸 rtt 1 ms 는 쓰지 않는다: 서버가 잰 값이 없으면 null
    assert m['rtt_ms'] is None and frame['latency_ms'] is None
    assert m['depth_fps'] is None and m['policy_hz'] is None and m['link'] is None and m['body_temp_c'] is None
    challenge = Realtime.agent_ping(runtime, peer)
    runtime.clock.step(.031)
    Realtime.accept_ping(runtime, peer, challenge['ping_id'])
    frame = Realtime.screen_state(runtime, rid)
    assert frame['metrics']['rtt_ms'] == frame['latency_ms'] == 31
    assert C.ScreenState.model_validate(frame).metrics.cam_fps == 5


def test_no_metrics_from_old_agent_stale_or_offline():
    runtime, peer, rid = rig()
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state()))
    assert Realtime.screen_state(runtime, rid)['metrics'] is None  # 옛 에이전트 · 서버 rtt 없음
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(metrics=MEASURED)))
    runtime.clock.step(3.001)
    assert Realtime.screen_state(runtime, rid)['metrics'] is None  # 3 s 넘은 상태
    assert Realtime.screen_state(runtime, str(UUID(int=2)))['metrics'] is None  # 모르는 로봇
    peer.auth_checked = runtime.clock()  # 인증 확인이 0.5 s 안이어야 받는다
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(metrics=MEASURED)))
    peer.closing = True
    assert Realtime.screen_state(runtime, rid)['metrics'] is None


def test_server_ping_advertises_metrics_support():
    """에이전트는 이 알림을 받은 연결에서만 metrics 를 싣는다 (옛 서버는 알리지 않음)."""
    runtime, peer, rid = rig()
    frame = Realtime.agent_ping(runtime, peer)
    assert frame['features'] == ['metrics', 'gait_message', 'ssid']   # gait_message: gait_result.message (AME-2 11/30) · ssid: metrics.ssid (B2.3 12/03)
    assert C.AgentServerPing.model_validate(frame).features == ['metrics', 'gait_message', 'ssid']
    assert 'features' not in C.AgentServerPing(t_server='2026-11-29T06:50:00Z').model_dump(mode='json')


def test_metrics_ssid_keeps_last_wifi_name_and_bad_value_is_null():
    """B2.3 현장 Wi-Fi: 상태 metrics.ssid 가 오면 마지막 값 (hello 값을 덮음) · null 은 지우지 않음 · 틀린 값은 null 로 (상태는 받음)."""
    runtime, peer, rid = rig()
    runtime.agent_versions = {rid: {'agent_version': '1.4', 'ssid': 'FACTORY-2G'}}
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(metrics={**MEASURED, 'ssid': 'FACTORY-5G'})))
    assert runtime.agent_versions[rid]['ssid'] == 'FACTORY-5G'
    assert Realtime.screen_state(runtime, rid)['metrics']['ssid'] == 'FACTORY-5G'
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(metrics=MEASURED)))
    assert runtime.agent_versions[rid]['ssid'] == 'FACTORY-5G'   # 모름 (null) 은 마지막 값을 지우지 않음
    for bad in ('', 'x' * 33, '\u4e00' * 11, 'a\nb', 7):   # 빈 글 · 33 바이트 · 한자 11 자 = 33 바이트 · 제어 글자 · 수
        frame = C.AgentState.model_validate(state(metrics={**MEASURED, 'ssid': bad}))
        assert frame.metrics.ssid is None
    assert C.LiveMetrics.model_validate({'ssid': '\ud55c\uae00 \ud604\uc7a5'}).ssid == '\ud55c\uae00 \ud604\uc7a5'


def test_hello_ssid_is_optional_and_bad_value_does_not_reject_hello():
    base = dict(t='hello', proto='fh-agent/2', agent_version='1.4', robot_model=None, firmware=None, devices=[],
                map_versions=[], last_floor_id=None, latched=True, stop_gen=0, lease_id=None, run=None)
    assert C.AgentHello.model_validate(base).ssid is None
    assert 'ssid' not in C.AgentHello.model_validate(base).model_dump(mode='json')
    assert C.AgentHello.model_validate({**base, 'ssid': 'FACTORY-5G'}).ssid == 'FACTORY-5G'
    assert C.AgentHello.model_validate({**base, 'ssid': 'x' * 40}).ssid is None
