"""D435i 깊이가 끊기지 않고 들어오는지 1 초마다 한 줄 (팀장 11/23 11:23). ROS 2 realsense2_camera 의 깊이 주제를 구독만 한다.

  source /opt/ros/humble/setup.bash && ROS_LOCALHOST_ONLY=1 python3 -m foothold_agent.policy.depth_health --out ~/foothold-policy-1122/trace

한 줄: wall · 받은 장 수 · 가장 긴 틈 (ms) · 영상 크기 · 0 값 (미검출) 비율 · 찍힘부터 받기까지 지연 p50 · p95 · 최대 (ms). 같은 줄을 status 파일에도 덮어써서 원격에서 바로 읽는다.
ROS_LOCALHOST_ONLY=1: 카메라 영상이 로봇 유선 랜 (DDS · LowState) 으로 나가지 않게.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

TOPIC = '/camera/camera/depth/image_rect_raw'
# 스캔하는 동안 에이전트가 두는 파일 (mapping/background.py). 30 초 안에 새로 찍힌 것만 믿는다 (에이전트가 죽어도 다시 기록).
SCAN_FLAG = Path('/tmp/foothold-scan-active')
SCAN_FLAG_FRESH_S = 30.


def scan_paused(flag=SCAN_FLAG, now=None):
    try:
        age = (time.time() if now is None else now) - flag.stat().st_mtime
    except OSError:
        return False
    return -5. <= age <= SCAN_FLAG_FRESH_S


def summarize(stamps, sizes, zero_fracs, now, carried=0, lat_ms=()):
    gaps = [b - a for a, b in zip(stamps, stamps[1:])]
    lat = sorted(lat_ms)
    out = {'wall': round(now, 3), 'frames': len(stamps) - carried, 'max_gap_ms': round(max(gaps) * 1e3, 1) if gaps else None,
            'size': sizes[-1] if sizes else None, 'zero_frac': round(sum(zero_fracs) / len(zero_fracs), 4) if zero_fracs else None}
    if lat:   # 카메라가 찍은 시각 (영상 머리 stamp) 부터 이 프로그램이 받은 때까지 (ms) · 팀장 11/23 21:03: 지도 켬 전 깊이 지연
        out['lat_ms_p50'], out['lat_ms_p95'], out['lat_ms_max'] = round(lat[len(lat) // 2], 1), round(lat[int(len(lat) * .95)], 1), round(lat[-1], 1)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True, type=Path)
    ap.add_argument('--topic', default=TOPIC)
    a = ap.parse_args(argv)
    from .trace import pin_cpus
    pin_cpus(range(0, 4))   # MAXN 이면 실행기 코어 (4~7) 를 비워 둠
    import numpy as np
    import rclpy
    from rclpy.qos import qos_profile_sensor_data
    from sensor_msgs.msg import Image
    a.out.mkdir(parents=True, exist_ok=True)
    log = open(a.out / f'depth-health-{time.strftime("%Y%m%d-%H%M%S")}.jsonl', 'a')
    status = a.out / 'depth-health-status.json'
    rclpy.init()
    node = rclpy.create_node('foothold_depth_health')
    stamps, sizes, zeros, lats = [], [], [], []

    def on_img(msg):
        stamps.append(time.monotonic())
        st = msg.header.stamp
        if st.sec:   # realsense 는 기본으로 카메라 시각을 시스템 시계에 맞춰 stamp 를 줌 (global time) · 0 이면 셈하지 않음
            lats.append((time.time() - (st.sec + st.nanosec * 1e-9)) * 1e3)
        sizes.append([msg.width, msg.height])
        if len(stamps) % 5 == 1 and msg.encoding == '16UC1':   # 5 장에 한 번만 0 값 비율 (CPU)
            d = np.frombuffer(msg.data, np.uint16)
            zeros.append(float((d == 0).mean()))
    subscription = node.create_subscription(Image, a.topic, on_img, qos_profile_sensor_data)
    last, carried = time.monotonic(), 0
    try:
        while rclpy.ok():
            rclpy.spin_once(node, timeout_sec=.1)
            if time.monotonic() - last >= 1.:
                paused = scan_paused()
                # 스캔 중에는 깊이 영상을 받지 않는다 (팀장 12/04 17:54 · CPU 를 원본 녹화에). 카메라는 켠 채.
                if paused and subscription is not None:
                    node.destroy_subscription(subscription); subscription = None
                elif not paused and subscription is None:
                    subscription = node.create_subscription(Image, a.topic, on_img, qos_profile_sensor_data)
                    stamps.clear(); sizes.clear(); zeros.clear(); lats.clear(); carried = 0
                if paused:
                    row = {'wall': round(time.time(), 3), 'frames': None, 'paused': 'scan'}
                    status.write_text(json.dumps(row))
                    last = time.monotonic()
                    continue
                row = summarize(stamps, sizes, zeros, time.time(), carried=carried, lat_ms=lats)
                log.write(json.dumps(row) + '\n'); log.flush()
                status.write_text(json.dumps(row))
                stamps[:] = stamps[-1:]; sizes.clear(); zeros.clear(); lats.clear()
                carried = len(stamps)   # 앞 창의 마지막 장은 틈 계산에만 씀
                last = time.monotonic()
    except KeyboardInterrupt:
        pass
    finally:
        log.close()
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
