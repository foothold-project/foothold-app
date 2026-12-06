"""Read the handset packed into Go2 LowState, on the existing robot NIC."""
import math
import os
import struct
import threading
from collections import deque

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
        self._last_sample = self._last_activity = self._last_key = float('-inf')
        self._pressed = False   # 마지막 표본에 막대 · 키 입력이 있다
        # 송신 관문 (Codex ROBOT3C 막음): 손 입력이 없을 때만 내는 정지 RPC 는 이 관문 안에서 마지막 확인과 송신을 함께 한다.
        # observe 는 관문을 기다리지 않는다: 관문이 잡혀 있으면 표본을 _inbox 에 두고 바로 돌아가며 (LowState 늦음 없음),
        # 읽는 쪽 (snapshot · inputs · hand_recent) 이 먼저 꺼내 반영한다. 관문을 잡기 전에 끝난 표본은 확인이 반드시 본다.
        self._send_gate = threading.Lock()
        self._inbox = deque()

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
        # 표본은 늘 바로 적는다: 정지 길 (snapshot · inputs) 이 새 손 리모컨을 같은 틱에 본다 (Codex 12/06 7 차 막음 1).
        # LowState 는 어떤 잠금도 기다리지 않는다 (5 차 교착). 확인 뒤 SDK 호출 전에 온 입력은 sink 가 호출 뒤 활동 시각으로 본다.
        if not self._send_gate.acquire(blocking=False):
            self._inbox.append((mask, axes, received))
            return
        try:
            with self._lock:
                self._drain()
                self._apply(mask, axes, received)
        finally:
            self._send_gate.release()

    def _drain(self):
        # Caller owns self._lock. 송신 관문이 잡힌 동안 온 표본을 도착 순서대로 반영한다.
        while self._inbox:
            self._apply(*self._inbox.popleft())

    def send_if_idle(self, call):
        """손 리모컨이 활성이 아닐 때만 call(idle) 을 부르고 그 값을 돌려준다 (활성이면 None). 확인과 송신을 송신 관문 안에서
        함께 하고, call 은 SDK 송신 바로 앞에서 idle() 로 inbox 까지 다시 읽는다 (Codex ROBOT3D: 확인 뒤 · 송신 전 틈 줄임).
        송신 중 온 표본은 기다리지 않고 _inbox 로 간다."""
        with self._send_gate:
            if self.snapshot()[0] is True:
                return None
            return call(lambda: self.snapshot()[0] is not True)

    def _apply(self, mask, axes, received):
        # Caller owns self._lock.
        self._last_sample = received
        self._pressed = bool(mask) or any(abs(axis) > self.deadband for axis in axes)
        if self._pressed:
            self._last_activity = received
        if mask & POSTURE_SHOULDER and mask & POSTURE_FACE:
            self._last_key = received   # 순정 자세 조합 (L2+A · L2+B · R1+B · R2+A 등)

    def snapshot(self):
        """Unknown/active/idle stick · key activity and its latest time, even across a slow RPC."""
        with self._lock:
            self._drain()
            stamp = self.now()
            active = (stamp - self._last_activity < self.hold_s
                      if 0 <= stamp - self._last_sample < self.hold_s else None)
            return active, self._last_activity

    def inputs(self):
        """(지금 누름, 마지막 막대 · 키 활동, 마지막 순정 자세 조합키). 지금 누름은 신선한 (hold 안) 마지막 표본에 입력이 있을 때만."""
        with self._lock:
            self._drain()
            fresh = 0 <= self.now() - self._last_sample < self.hold_s
            return fresh and self._pressed, self._last_activity, self._last_key

    def hand_recent(self, linger_s):
        """막대 · 키 활동이 linger_s 안에 있었다 (보이기 · 알림 말용, 앱 조종권 · 잠금과 상관없이)."""
        with self._lock:
            self._drain()
            return 0 <= self.now() - self._last_activity < linger_s
