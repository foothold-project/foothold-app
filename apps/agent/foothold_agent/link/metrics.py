"""D6 실시간 지표 (AgentState.metrics). 보기 전용: Core · 조종권 · 잠금 풀기 · 어떤 관문도 읽지 않는다.

받는 자리에서 tick(이름) 만 부르고, 상태를 낼 때 주기를 잰다. 재지 못한 값은 None (0 을 지어내지 않는다).
  cam   go2_direct/media.py Source._read_camera  앱이 받아 온 앞 카메라 그림 (GetImageSample 성공 · 기존 약 5, 영상 WS 켜면 15/20 fps 상한)
  lidar go2_direct/media.py Source.cloud         원시 점군 콜백 (deskew 아님 · 줄이기 전)
  imu   go2_direct/feedback.py Feedback.lowstate 받아들인 LowState (IMU 가 함께 온다)
  depth depth/source.py Source.run_preview       새 D435i 미리보기 판 (depth_bridge 가 쓴 파일의 stamp 가 바뀔 때 · 화면에 올리는 깊이 그대로).
                                                  미리보기를 안 쓰는 DDS 길은 아직 재지 않아 depth_fps 는 null
정책 주기는 이 과정에서 돌지 않는다: 시뮬 자식이 잰 값 (snapshot metrics) 만 쓴다. rtt 는 서버가 잰다.
옛 서버는 모르는 칸이 든 상태 프레임 전체를 거절한다: 서버가 ping 으로 알린 연결에서만 싣는다 (attach).
"""
from collections import deque
import math
import threading
import time

WINDOW_S = 2.0   # 이 안의 도착만 센다
STALE_S = 1.0    # 마지막 도착이 이보다 오래면 모름
KEYS = ('rtt_ms', 'cam_latency_ms', 'cam_fps', 'lidar_hz', 'depth_fps', 'imu_hz', 'policy_hz',
        'gait_mode', 'link', 'body_temp_c')
RATE_KEYS = {'cam': 'cam_fps', 'lidar': 'lidar_hz', 'depth': 'depth_fps', 'imu': 'imu_hz'}
PRODUCER_KEYS = ('cam_latency_ms', 'cam_fps', 'lidar_hz', 'depth_fps', 'imu_hz', 'policy_hz')
FEATURE = 'metrics'   # 서버 ping 의 features 에 이 이름이 있으면 그 연결에서만 metrics 를 싣는다
GAIT_MESSAGE = 'gait_message'   # 같은 방식: 알린 연결에서만 gait_result.message 를 싣는다
GOAL_NAV = 'goal_nav'   # 같은 방식: 알린 연결에서만 goal.state 에 nav · nav_why (HiPAN · 격자와 까닭) 를 싣는다


def finite(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


class Rates:
    def __init__(self, now=time.monotonic):
        self.now = now
        self._lock = threading.Lock()
        self._seen = {}

    def tick(self, name):
        at = self.now()
        with self._lock:
            seen = self._seen.setdefault(name, deque(maxlen=4096))
            seen.append(at)

    def hz(self, name):
        at = self.now()
        with self._lock:
            seen = self._seen.get(name)
            if not seen:
                return None
            while seen and at - seen[0] > WINDOW_S:
                seen.popleft()
            if len(seen) < 2 or at - seen[-1] > STALE_S or seen[-1] <= seen[0]:
                return None
            return round((len(seen) - 1) / (seen[-1] - seen[0]), 1)


RATES = Rates()


def live_metrics(state, rates=RATES):
    """state = 이번에 낼 상태 dict (gait · robot_info · 생산자 metrics 를 읽는다)."""
    out = dict.fromkeys(KEYS)
    for name, key in RATE_KEYS.items():
        out[key] = rates.hz(name)
    produced = state.get('metrics')
    if isinstance(produced, dict):
        for key in PRODUCER_KEYS:
            if finite(produced.get(key)):
                out[key] = produced[key]
    gait = state.get('gait')
    if isinstance(gait, dict) and isinstance(gait.get('gait'), str):
        out['gait_mode'] = gait['gait']
    temperature = (state.get('robot_info') or {}).get('temperature')
    body = temperature.get('body') if isinstance(temperature, dict) else None
    readings = [v for v in body if type(v) is int and 1 <= v <= 150] if isinstance(body, list) else []
    out['body_temp_c'] = max(readings) if readings else None
    return out


def advertised(frame, feature=FEATURE):
    """서버 ping 이 그 칸 (기본 metrics) 을 받는다고 알렸는지 (목록 안의 이름만 믿는다)."""
    features = frame.get('features') if isinstance(frame, dict) else None
    return isinstance(features, list) and feature in features


def gait_message(state, supported):
    """알리지 않은 서버 (옛 판) 로는 gait_result.message 를 빼고 보낸다: 모르는 칸 하나로 상태 전체가 거절되지 않게."""
    result = state.get('gait_result')
    if not supported and isinstance(result, dict) and 'message' in result:
        state['gait_result'] = {k: v for k, v in result.items() if k != 'message'}
    return state


def goal_nav(frames, supported):
    """알리지 않은 서버 (옛 판) 로는 goal.state 의 nav · nav_why 를 빼고 보낸다 (extra=forbid 로 목표 상태가 거절되지 않게)."""
    if supported:
        return tuple(frames)
    return tuple({k: v for k, v in f.items() if k not in ('nav', 'nav_why')}
                 if isinstance(f, dict) and f.get('t') == 'goal.state' else f for f in frames)


def attach(state, produced, supported, rates=RATES):
    """보낼 상태에 metrics 를 붙인다. 하위 클래스가 robot_info 를 붙인 뒤 (마지막 상태) 에 부른다."""
    if supported:
        state['metrics'] = live_metrics({**state, 'metrics': produced}, rates)
    return state
