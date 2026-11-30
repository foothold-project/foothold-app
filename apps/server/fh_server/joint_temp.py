"""Joint temperature anomaly alerts: a fast rise, and one joint hotter than the rest of its leg.

Input is AgentState robot_info.temperature.joints (12 int °C or null, SDK motor order
FR · FL · RR · RL × hip · thigh · calf), the same field for simulation and real robots.
One watch lives on each agent connection (realtime Peer), so it is dropped with the link.
An alert fires when its condition starts; it fires again only after the condition cleared.
Integer °C readings wobble by 1 at a threshold, so an alert clears only CLEAR_MARGIN_C below its
condition, and the same joint and kind alerts again no sooner than MIN_INTERVAL_S.
Alerts never stop a robot. A null reading is skipped: it neither raises nor clears an alert.
"""
from collections import deque
from typing import get_args

from apps.contracts import models as C

JOINTS = get_args(C.Go2JointName)
LEGS = [JOINTS[i:i + 3] for i in range(0, 12, 3)]
CLEAR_MARGIN_C = 2
MIN_INTERVAL_S = 300.0


class JointTempWatch:
    def __init__(self):
        # Per joint, a sliding-window minimum: (time, °C) with strictly rising °C. Readings are
        # int 1..150 (Go2TemperatureReading), so each deque holds at most 150 entries.
        self.lows = [deque() for _ in JOINTS]
        self.active = set()  # (code, joint index) alerted and not yet cleared
        self.alerted_at = {}  # (code, joint index) -> time of its last alert

    def observe(self, at, joints, policy):
        """Alerts [(code, data)] newly raised by this reading. policy None records only."""
        if not isinstance(joints, list) or len(joints) != 12:
            return []
        joints = [v if type(v) is int else None for v in joints]
        window = policy.joint_temp_spike_window_s if policy is not None else None
        for i, value in enumerate(joints):
            lows = self.lows[i]
            if value is not None:
                while lows and lows[-1][1] >= value:
                    lows.pop()
                lows.append((at, value))
            while lows and window is not None and at - lows[0][0] > window:
                lows.popleft()
        if policy is None:
            return []
        alerts = []
        for i, value in enumerate(joints):
            if value is None:
                continue
            low = self.lows[i][0][1]
            rise = value - low
            self.edge(alerts, at, 'JOINT_TEMP_SPIKE', i, rise, policy.joint_temp_spike_c,
                      policy.joint_temp_spike_alert, lambda: dict(
                joint=JOINTS[i], leg=JOINTS[i][:2], temperature_c=value, from_c=low, rise_c=value - low,
                window_s=window))
        for leg in LEGS:
            readings = [joints[JOINTS.index(name)] for name in leg]
            for k, name in enumerate(leg):
                others = readings[:k] + readings[k + 1:]
                if readings[k] is None or None in others:
                    continue
                value, top = readings[k], max(others)
                self.edge(alerts, at, 'JOINT_TEMP_OUTLIER', JOINTS.index(name), value - top,
                          policy.joint_temp_outlier_c, policy.joint_temp_outlier_alert, lambda: dict(joint=name, leg=name[:2], temperature_c=value, others_c=top, diff_c=value - top))
        return alerts

    def edge(self, alerts, at, code, index, amount, threshold, enabled, data):
        key = (code, index)
        if amount < threshold - CLEAR_MARGIN_C:
            self.active.discard(key)
        elif amount >= threshold and enabled and key not in self.active:
            # A disabled alert keeps no latch: turning it on while the condition holds alerts once.
            last = self.alerted_at.get(key)
            if last is not None and at - last < MIN_INTERVAL_S:
                return  # too soon after the last one; alerts once the interval passes if still held
            self.active.add(key)
            self.alerted_at[key] = at
            alerts.append((code, data()))
