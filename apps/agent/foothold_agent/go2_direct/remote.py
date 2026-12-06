"""Read the handset packed into Go2 LowState, on the existing robot NIC."""
import contextlib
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
        self._window = threading.Lock()   # 자세 창 (posture_window)
        self._pending = None              # 창 동안 온 마지막 표본 (mask, axes, received)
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
        mask = packet[2] | packet[3] << 8
        # 자세 창 (posture_window) 이 열려 있으면 이 표본은 창이 닫힐 때 적는다. LowState 는 어떤 잠금도 기다리지 않는다
        # (Codex 12/06 5 차 교착) · 창 안의 「확인 → SDK 호출」 뒤에 들어온 입력은 호출 뒤에 적힌다 (Codex 12/06 4 · 6 차 경합).
        if not self._window.acquire(blocking=False):
            with self._lock:
                self._pending = (mask, axes, received)
            return
        try:
            with self._lock:
                self._apply(mask, axes, received)
        finally:
            self._window.release()

    def _apply(self, mask, axes, received):
        # Caller owns self._lock.
        self._last_sample = received
        self._pressed = bool(mask) or any(abs(axis) > self.deadband for axis in axes)
        if self._pressed:
            self._last_activity = received
        if mask & POSTURE_SHOULDER and mask & POSTURE_FACE:
            self._last_key = received   # 순정 자세 조합 (L2+A · L2+B · R1+B · R2+A 등)

    @contextlib.contextmanager
    def posture_window(self):
        """자세 워커만 쓴다: 이 창 안의 리모컨 확인과 SDK 호출 사이에 새 표본이 끼지 않는다. 창 동안 온 표본은 닫을 때 적는다.
        정지 길 (snapshot · inputs) 과 LowState 는 이 창을 기다리지 않는다."""
        self._window.acquire()
        try:
            yield
        finally:
            with self._lock:
                pending, self._pending = self._pending, None
                if pending is not None and pending[2] >= self._last_sample:
                    self._apply(*pending)
            self._window.release()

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
