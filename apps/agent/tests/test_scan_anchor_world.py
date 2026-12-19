"""실기 스캔 진입점 (WorldAccumulator.add_world) 의 첫 자세 원점 · Codex VERIFY-MAPTAB 막음 1 재현.

상시 켜진 Point-LIO 를 다시 켜지 않으므로 (6d76f665b) 스캔 첫 자세가 Point-LIO 세계의 아무 자리다.
첫 입력 (10.21, 5.31, 90°) 이면 점 · 격자 · 로봇 자리 · 위치 보고가 모두 (0, 0, 0°) 에서 시작해야 한다.
"""
import math

from foothold_agent.mapping.world import WorldAccumulator

SID, FID = '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'
HALF = math.pi / 4
HALF_COS, HALF_SIN = math.cos(HALF), math.sin(HALF)
Q90 = (HALF_COS, 0., 0., HALF_SIN)   # w, x, y, z · yaw 90°


def start(acc, sid=SID):
    assert acc.command({'t': 'slam', 'op': 'start', 'session_id': sid, 'floor_id': FID})


def test_live_scan_starts_at_the_first_pose():
    acc = WorldAccumulator(frame='odom', max_points=100000, cap=100000)
    start(acc)
    # 몸 앞 1 m (세계 +y) 점
    acc.add_world([[10.21, 6.31, 0.5]], (10.21, 5.31, 0.3), Q90, stamp=1, frame='odom', complete_chunk=True)
    assert max(map(abs, acc.robot)) < 1e-6                     # 로봇 자리 (0, 0, 0°)
    (x, y, z), = acc.cells.values()
    assert abs(x - 1) < .05 and abs(y) < .05 and abs(z - .5) < .05   # 스캔 원점 앞 +x 1 m
    assert acc.last_pose == (10.21, 5.31, 0.3)                  # 위치 튐 검사는 Point-LIO 자리 그대로
    assert acc.floor_z == 0.3 - .3
    # 몸 기준 앞으로 1 m (세계 +y)
    acc.add_world([[10.21, 7.31, 0.5]], (10.21, 6.31, 0.3), Q90, stamp=2, frame='odom', complete_chunk=True)
    assert abs(acc.robot[0] - 1) < 1e-6 and abs(acc.robot[1]) < 1e-6 and abs(acc.robot[2]) < 1e-6


def test_position_report_uses_the_same_anchor():
    acc = WorldAccumulator(frame='odom', max_points=100000, cap=100000)
    assert acc.anchor_pose(3., 4., .5) == (3., 4., .5)          # 원점 전에는 그대로
    start(acc)
    acc.add_world([[10.21, 6.31, 0.5]], (10.21, 5.31, 0.3), Q90, stamp=1, frame='odom', complete_chunk=True)
    x, y, yaw = acc.anchor_pose(10.21, 7.31, math.pi / 2)
    assert abs(x - 2) < 1e-9 and abs(y) < 1e-9 and abs(yaw) < 1e-9


def test_new_session_takes_a_new_anchor():
    acc = WorldAccumulator(frame='odom', max_points=100000, cap=100000)
    start(acc)
    acc.add_world([[10.21, 6.31, 0.5]], (10.21, 5.31, 0.3), Q90, stamp=1, frame='odom', complete_chunk=True)
    assert acc.command({'t': 'slam', 'op': 'cancel', 'session_id': SID, 'floor_id': FID})
    start(acc, '00000000-0000-4000-8000-000000000003')
    assert acc.anchor is None
    acc.add_world([[0., 0., 0.5]], (-2., 1., 0.3), (1., 0., 0., 0.), stamp=2, frame='odom', complete_chunk=True)
    assert max(map(abs, acc.robot)) < 1e-6 and acc.anchor == (-2., 1., 0.)


def test_leveled_scan_is_anchored_too():
    acc = WorldAccumulator(frame='odom', max_points=500000, cap=100000, level=True)
    start(acc)
    floor = [[x * .1 + 10, y * .1 + 5, 0.] for x in range(-20, 21) for y in range(-20, 21)]
    for i in range(40):   # 바닥 맞춤이 끝날 만큼 (처음 2 초)
        acc.add_world(floor, (10., 5., .3), Q90, stamp=(i + 1) * 100_000_000, frame='odom', complete_chunk=True)
    assert acc.robot is not None
    assert math.hypot(acc.robot[0], acc.robot[1]) < .05 and abs(acc.robot[2]) < .05


def test_progress_odom_turned_90_uses_the_scan_frame(tmp_path):
    """Codex VERIFY-MAPTAB2 막음 1 재현: 첫 자세 (10.21, 5.31, 90°) · 점 48 개 → slam.update.odom 도 (0, 0, 0°)"""
    from test_mapping_service_invariants import always_on_runtime, close_runtime, drain
    from test_slam_mapping import command, pose, cloud, wait_for, FRONTEND, CLOUD
    rt, clock, active, calls = always_on_runtime(tmp_path)
    def feed(stamp, x, y):
        msg = pose(stamp=stamp)
        msg.pose.pose.position.x, msg.pose.pose.position.y = x, y
        msg.pose.pose.orientation.w, msg.pose.pose.orientation.z = HALF_COS, HALF_SIN
        rt.receive(FRONTEND, msg)
        pts = tuple((x + .1 * (i % 8) - .35, y + 1. + .1 * (i // 8), .3) for i in range(48))
        rt.receive(CLOUD, cloud(points=pts, stamp=stamp))
        drain(rt)
    try:
        feed(1, 10.21, 5.31)
        rt.command(command()); drain(rt)
        wait_for(lambda: rt.services.status == 'STARTED')
        feed(2, 10.21, 5.31)
        assert rt.core.anchor is not None
        odom = rt.report_body()[0]['odom']
        assert max(abs(odom['x']), abs(odom['y']), abs(odom['yaw'])) < 1e-6
        xs = [c[0] * .05 for c in rt.core.cells]
        assert min(xs) > .8 and max(xs) < 1.6   # 점은 몸 앞 (스캔 +x) 1 m 부터, 화살표 (0, 0) 와 같은 자리
        feed(3, 10.21, 6.31)                      # 몸 앞으로 1 m
        odom = rt.report_body()[0]['odom']
        assert abs(odom['x'] - 1) < 1e-6 and abs(odom['y']) < 1e-6
    finally:
        close_runtime(rt)


def test_glim_final_odom_matches_final_map_after_leveling(tmp_path):
    """Codex VERIFY-MAPTAB3 막음 재현: 18° 바닥 보정 (LEVELED) 뒤 GLIM 최종 판 자세 (10.21, 5.31, 0°).
    최종 누적기는 바닥 맞춤 없이 원점만 쓰므로 진행 · 저장 odom 도 그 자리 (0, 0) 여야 한다 (전에는 0.262 m 어긋남)"""
    import json
    import numpy as np
    from test_slam_mapping import runtime, configure_dump, own_services, finish_dump, command, pose, cloud, FRONTEND, CLOUD
    from test_mapping_level import tilted
    rt = runtime(tmp_path)
    rt.env['FH_MAPPING_LEVEL'] = 'true'
    configure_dump(rt, tmp_path)
    sent = []
    def request(session, suffix, data):
        if suffix == 'bundle':
            sent.append(json.loads(data))
            return {'session_id': session, 'status': 'SAVED'}
        return {'accepted': True}
    rt.request = request
    try:
        rt.online = True
        cmd = command()
        rt.command(cmd); rt.step()
        own_services(rt)
        pts, _ = tilted(np.random.default_rng(43), 18., axis=(1., 1., 0.), n=9000)
        for i, xyz in enumerate(np.array_split(pts, 8), 1):
            rt.receive(FRONTEND, pose(stamp=i))
            rt.receive(CLOUD, cloud(xyz, stamp=i))
            rt.step()
        assert rt.core.leveler.state == 'LEVELED'
        rt.command(command('save', cmd)); rt.step()
        finish_dump(rt, [[10., 4., .3], [11., 4., .3], [10., 5., .3]], z=.3, xy=(10.21, 5.31))
        for _ in range(20):
            rt.step()
            for future in (rt.report_future, rt.save_future):
                if future is not None:
                    future.result(timeout=5)
            if sent:
                break
        assert rt.source.source == 'glim' and rt.final_received and sent
        odom = rt.report_body()[0]['odom']
        grid = rt.core.robot
        for got in (odom, sent[0]['odom']):
            assert math.dist((got['x'], got['y']), grid[:2]) < 1e-6
            assert abs(math.remainder(got['yaw'] - grid[2], math.tau)) < 1e-6
    finally:
        rt.close()
