"""Read the handset packed into Go2 LowState, on the existing robot NIC."""
import math
import os
import struct
import threading

# 공식 정의 없음, 실측 근거: RS-REMOTE-STOP / RS-REMOTE-STATES.
# 1002 followed L2+A; 1001/2006 followed handset use.
# These are SportModeState.error_code values, NOT sport RPC API identifiers.
# 표시 · 기록 이름표일 뿐이다. 리모컨 사용 판정은 막대 · 키 활동 (observe) 만 본다 (팀장 12/04 13:08:
# L2+A 로 선 뒤 1002 가 남아도 손을 안 대면 앱 조종 · 동작을 막지 않는다).
REMOTE_MOTION_STATES = frozenset((1001, 1002, 2006))
# 2010 = 순정 Classic 상태값 (Go2 X 1.1.15, 11/30 trace 조사): Classic 에 있는 동안 내내 나온다.
# 리모컨 동작 중이 아니라 건강한 상태값이고, 앱 조종 (walkable) 을 막지 않는다.
FACTORY_GAIT_STATES = frozenset((2010,))
# 손 리모컨 막대 · 키를 놓은 뒤에도 리모컨 조종으로 보이는 시간 (server.remote_control · sink 장치 줄)
REMOTE_SHOW_S = 3.0
# 순정 자세 조합키 = 어깨 키 (R1 0 · L1 1 · R2 4 · L2 5 비트) + 얼굴 키 (A 8 · B 9 · X 10 · Y 11 비트) 를 함께 누름.
# unitree_sdk2_python wireless_controller 의 키 비트 순서. 이 조합 뒤에만 sink 가 잠금 정지 재발행을 REMOTE_SHOW_S 미룬다.
POSTURE_SHOULDER = (1 << 0) | (1 << 1) | (1 << 4) | (1 << 5)
POSTURE_FACE = (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11)


class RemoteActivity:
    def __init__(self, now, *, deadband, hold_s):
        if not (0 < deadband < 1 and 0 < hold_s and math.isfinite(hold_s)):
            raise ValueError('invalid Go2 remote deadband or hold duration')
        self.now, self.deadband, self.hold_s = now, deadband, hold_s
        self._lock = threading.Lock()
        # 자세 RPC 관문 (Codex 12/06 4 차 막음 1): 자세 워커가 「리모컨 확인 → SDK 호출」 을 이 잠금 안에서 하는 동안 새 표본은
        # 기다린다. 확인과 호출 사이에 들어온 입력이 호출 앞으로 끼지 못한다. 정지 길 (snapshot · inputs) 은 이 잠금을 쓰지 않는다.
        self.gate = threading.Lock()
        self._last_sample = self._last_activity = self._last_key = float('-inf')
        self._pressed = False   # 마지막 표본에 막대 · 키 입력이 있다

    @classmethod
    def configured(cls, now):
        return cls(now, deadband=float(os.getenv('FH_GO2_REMOTE_DEADBAND', '.15')),
                   hold_s=float(os.getenv('FH_GO2_REMOTE_HOLD_S', '.5')))

    def observe(self, data, received):
        # unitree_sdk2_python/example/wireless_controller/wireless_controller.py
        # Button mask at 2..3, little-endian floats lx, rx, ry, unused L2, ly.
        if not isinstance(data, (bytes, bytearray, list, tuple)) or len(data) != 40:
            return
        try:
            packet = bytes(data)
        except (TypeError, ValueError, OverflowError):
            return
        axes = struct.unpack_from('<fff4xf', packet, 4)
        if not all(math.isfinite(axis) and abs(axis) <= 1 for axis in axes):
            return
        with self.gate, self._lock:
            self._last_sample = received
            mask = packet[2] | packet[3] << 8
            self._pressed = bool(mask) or any(abs(axis) > self.deadband for axis in axes)
            if self._pressed:
                self._last_activity = received
            if mask & POSTURE_SHOULDER and mask & POSTURE_FACE:
                self._last_key = received   # 순정 자세 조합 (L2+A · L2+B · R1+B · R2+A 등)

    def snapshot(self):
        """Unknown/active/idle stick · key activity and its latest time, even across a slow RPC."""
        with self._lock:
            stamp = self.now()
            active = (stamp - self._last_activity < self.hold_s
                      if 0 <= stamp - self._last_sample < self.hold_s else None)
            return active, self._last_activity

    def inputs(self):
        """(지금 누름, 마지막 막대 · 키 활동, 마지막 순정 자세 조합키). 지금 누름은 신선한 (hold 안) 마지막 표본에 입력이 있을 때만."""
        with self._lock:
            fresh = 0 <= self.now() - self._last_sample < self.hold_s
            return fresh and self._pressed, self._last_activity, self._last_key

    def hand_recent(self, linger_s):
        """막대 · 키 활동이 linger_s 안에 있었다 (보이기 · 알림 말용, 앱 조종권 · 잠금과 상관없이)."""
        with self._lock:
            return 0 <= self.now() - self._last_activity < linger_s
