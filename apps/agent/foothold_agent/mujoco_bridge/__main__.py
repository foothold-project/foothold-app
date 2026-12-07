"""MuJoCo simulation agent: ros_bridge's non-phone Session path with MujocoNode.

Environment (fail-closed, no defaults for credentials):
  FOOTHOLD_AGENT_WS_URL, FOOTHOLD_AGENT_TOKEN  same as every agent (link.client.Settings)
  FH_SIM_SRC                                   MuJoCo wasm / policy / Go2 assets for the child
  FH_SIM_MAP (collapsed-house-v2), FH_SIM_SEED (0), FH_SIM_NODE (node)
  FH_SIM_BATTERY_START (100, start SoC %), FH_SIM_AMBIENT_C (unset: per-robot 22~28 degC from FH_SIM_ROBOT_ID,
  else from the seed; set: that joint motor ambient degC), FH_SIM_VITALS_SPREAD (on; off = 25 degC and nominal heat for all).
  FH_SIM_JOINT_TEMP_START (12 SDK-order degC, '' unknown) and FH_SIM_REST_S: same body restart (simmgr).
  FH_SIM_WEAK_JOINT (warn | caution, unset = none): demo weak joint, set by simmgr only for robots in FH_SIM_WEAK_JOINTS.
  Battery and joint temperatures are integrated by the child from MuJoCo torques (apps/simagent/vitals.mjs).
  FH_SIM_MEDIA, FH_SIM_MEDIA_LIDAR_HZ (2), FH_SIM_MEDIA_VIDEO_FPS (5): drive-media lidar to the server relay (media.py)
  FH_SIM_STATE_LOG (optional JSON-lines tap of child states for validation tools)
  FH_SIM_READY_FILE (optional; simmgr MujocoLauncher) gets this pid once the server WS opened
  FH_SIM_PEERS_DIR, FH_SIM_PEER_ID, FH_SIM_PEER_BODIES (optional; simmgr) reach the child unchanged:
  same-world robots shown as collision-free bodies (apps/simagent/peers.mjs)
  Scenario runs (server run.start, 11/28): all of FH_SIM_ROBOT_ID, FH_SIM_ORG_ID, FH_SIM_MAP_BINDINGS
  (the server's SimMapBinding list, passed by simmgr), FOOTHOLD_SCENARIO_DATA_ORIGIN and
  FOOTHOLD_RUN_OUTBOX_PATH (FH_SIM_SPAWN_FLOOR, default l1, picks the binding for AgentState.pose). Then the phone Hub's ScenarioRun owns runs exactly as on the
  ROS path, with route.LocalNav in place of Nav2. Without them: Session only (no runs).
"""

import asyncio
import logging
import os
from pathlib import Path
import math
import shutil
import signal

from foothold_agent.link.client import Client, Settings
from foothold_agent.link.session import Session
from . import media as sim_media
from .node import MujocoNode, sim_charge, sim_event
from .gait import RunGait, SimGait, initial_gait
from .posture import SimPosture
from .actions import SimActions

CHILD = Path(__file__).resolve().parents[3] / 'simagent' / 'child.mjs'  # apps/simagent
VERSION = 'mujoco-bridge/0.1.0'
log = logging.getLogger(__name__)


def child_command(env):
    node = shutil.which(env.get('FH_SIM_NODE', 'node'))
    if node is None or not env.get('FH_SIM_SRC'):
        raise ValueError('set FH_SIM_SRC and a Node 22+ executable (FH_SIM_NODE)')
    spawn = []
    if env.get('FH_SIM_SPAWN'):  # 'x,y,yaw' from the simmgr slot (map-checked there); absent = map default spawn
        parts = env['FH_SIM_SPAWN'].split(',')
        try:
            values = [float(v) for v in parts]
        except ValueError:
            raise ValueError('FH_SIM_SPAWN must be x,y,yaw') from None
        if len(values) != 3 or not all(math.isfinite(v) for v in values):
            raise ValueError('FH_SIM_SPAWN must be x,y,yaw')
        spawn = ['--spawn', env['FH_SIM_SPAWN']]
    resume = []  # same body restart (simmgr from the server's last report); the child checks the shape
    if env.get('FH_SIM_JOINT_TEMP_START'):
        resume += ['--joint-temp-start', env['FH_SIM_JOINT_TEMP_START']]
    if env.get('FH_SIM_REST_S'):
        resume += ['--rest-s', env['FH_SIM_REST_S']]
    # Per-robot thermal spread (child.mjs --robot-id): only an explicit FH_SIM_AMBIENT_C fixes the ambient.
    unit = [*(['--robot-id', env['FH_SIM_ROBOT_ID']] if env.get('FH_SIM_ROBOT_ID') else []),
            *(['--ambient-c', env['FH_SIM_AMBIENT_C']] if env.get('FH_SIM_AMBIENT_C') else []),
            *(['--vitals-spread', env['FH_SIM_VITALS_SPREAD']] if env.get('FH_SIM_VITALS_SPREAD') else []),
            *(['--weak-joint', env['FH_SIM_WEAK_JOINT']] if env.get('FH_SIM_WEAK_JOINT') else []),
            *(['--time-scale', env['FH_SIM_TIME_SCALE']] if env.get('FH_SIM_TIME_SCALE') else [])]  # demo battery clock (simmgr)
    return [node, str(CHILD), '--map', env.get('FH_SIM_MAP', 'collapsed-house-v2'),
            '--seed', env.get('FH_SIM_SEED', '0'),
            '--battery-start', env.get('FH_SIM_BATTERY_START', '100'), *unit, *spawn, *resume]


UNAVAILABLE = 'MuJoCo bridge has no scenario step executor yet'


def identity(now):
    # This Session-only path has no step executor, so nothing is SUPPORTED
    # (same keys as ros_bridge's ExecutionSupport, never a false claim).
    actions = [dict(key=key, state='UNAVAILABLE', reason=UNAVAILABLE) for key in ('wait', 'photo.rgb')]
    return {'agent_version': VERSION, 'robot_model': 'unitree_go2', 'firmware': None,
            'execution_capabilities': dict(contract='scenario/2', revision=1, actions=actions)}


def sim_policy_name(env):
    """START policy the child opens (apps/simagent/world.mjs pickStartPolicy, same order; the child checks sha256)."""
    folder = Path(env.get('FH_SIM_POLICY_DIR') or env.get('FH_SIM_SRC') or '.')
    suffix = 'map_on' if env.get('FH_SIM_START_MAP') == 'reconstruction' else 'map_off'
    return next((m for m in ('start-F-Gamp3s2-m250', 'start-m15500') if (folder / f'{m}_{suffix}.onnx').exists()), 'start-m15500')


def run_config(env):
    keys = ('FH_SIM_ROBOT_ID', 'FH_SIM_ORG_ID', 'FH_SIM_MAP_BINDINGS', 'FOOTHOLD_SCENARIO_DATA_ORIGIN',
            'FOOTHOLD_RUN_OUTBOX_PATH')
    if not any(env.get(k) for k in keys[1:]):  # FH_SIM_ROBOT_ID alone is the thermal key (simmgr sets it always)
        return None
    if not all(env.get(k) for k in keys) or env['FOOTHOLD_RUN_OUTBOX_PATH'] == ':memory:':
        raise ValueError('scenario runs need all of ' + ', '.join(keys) + ' (durable outbox)')
    import json
    bindings = json.loads(env['FH_SIM_MAP_BINDINGS'])
    if not isinstance(bindings, list) or not bindings or not all(
            isinstance(b, dict) and {'world_id', 'floor_id', 'map_version_id', 'sha256'} <= set(b) for b in bindings):
        raise ValueError('FH_SIM_MAP_BINDINGS must be the server SimMapBinding list')
    return dict(robot=env['FH_SIM_ROBOT_ID'], org=env['FH_SIM_ORG_ID'], bindings=bindings,
                origin=env['FOOTHOLD_SCENARIO_DATA_ORIGIN'], outbox=env['FOOTHOLD_RUN_OUTBOX_PATH'],
                spawn_floor=env.get('FH_SIM_SPAWN_FLOOR') or 'l1', policy=sim_policy_name(env))


def body_binding(cfg):
    """The server-approved map of the floor the MuJoCo body stands on (AgentState.pose); None = no pose."""
    from foothold_agent.ros_bridge.telemetry import MapBinding
    if cfg is None:
        return None
    for b in cfg['bindings']:
        if b.get('ros_floor_id') == cfg.get('spawn_floor', 'l1'):  # run_config's default
            return MapBinding(b['world_id'], b['ros_floor_id'], b.get('ros_map_version') or b['ros_floor_id'],
                              b['floor_id'], b['map_version_id'], b['sha256'], 0, 'mujoco-local')
    return None


class Pose:
    """Latest child state as (episode, x, y, yaw, received_monotonic); written by the reader callback."""

    def __init__(self, now):
        self.now, self.value, self.nav = now, None, None

    def update(self, raw):
        import math
        try:
            values = (raw['episode'], raw['x'], raw['y'], raw['yaw'])
        except (KeyError, TypeError):
            return
        if type(values[0]) is int and all(type(v) in (int, float) and math.isfinite(v) for v in values[1:]):
            self.value = (values[0], float(values[1]), float(values[2]), float(values[3]), self.now())
            from foothold_agent.policy.hipan import nav_state
            nav = nav_state(raw)   # HiPAN 관측 재료 (START 걸음일 때만 자식이 싣는다)
            self.nav = None if nav is None else (nav, self.value[4])

    def __call__(self):
        return self.value


def build_hub(cfg, sink, settings, pose, now, *, bridge=None):
    """Same Hub/ScenarioRun/Observer wiring as ros_bridge.__main__, with LocalNav for Nav2."""
    import os
    from foothold_agent.executor.nav2 import NavExecutor, PolicyAdapter
    from foothold_agent.executor.nav2.actions import GoalActions
    from foothold_agent.executor.nav2.simulation import SimulationBinding
    from foothold_agent.executor.run_outbox import RunOutbox
    from foothold_agent.executor.scenario import ScenarioSource
    from foothold_agent.executor.confirmations import ConfirmationClient
    from foothold_agent.executor.photos import PhotoClient, SensorLogClient
    from foothold_agent.executor.steps import ExecutionSupport
    from foothold_agent.phone.hub import Hub
    from foothold_agent.phone.observer import Observer
    from foothold_agent.phone.tickets import Verifier
    from .route import GridSource, LocalNav
    maps = tuple((b['world_id'], str(b['floor_id']), b['sha256']) for b in cfg['bindings'])
    versions = {b['sha256']: str(b['map_version_id']) for b in cfg['bindings']}
    # The physical alphabet stays the fallback; the Hub swaps in the SI simulation adapter
    # only for a goal whose (world, floor, map sha) is one of the server-approved bindings.
    nav = NavExecutor(PolicyAdapter(dict(allow_curves=False, yaw_zero_threshold_rps=.04,
        commands=[dict(si=[0, 0, 0], axes=[0, 0, 0]), dict(si=[.6, 0, 0], axes=[1, 0, 0])])), GoalActions())
    grids = {}
    # Rubble world: arrival heading is best effort (route.LocalNav yaw_soft_maps).
    soft = frozenset(b['sha256'] for b in cfg['bindings'] if str(b['world_id']).startswith('collapsed_house'))
    # Terrain course (obstacle_arena): a goal the body cannot get to ends as STUCK and the run skips it (route.LocalNav).
    stuck = frozenset(b['sha256'] for b in cfg['bindings'] if str(b['world_id']).startswith('obstacle_arena'))
    local = LocalNav(nav, pose, grids=grids, now=now, yaw_soft_maps=soft, stuck_maps=stuck)
    # No phone listener here: the verifier holds a random key nobody has, so no phone can connect.
    verifier = Verifier(cfg['robot'], {'mujoco-no-phone': os.urandom(32)}, org=cfg['org'],
                        replay_path=':memory:', clock_trusted=True)
    binding = SimulationBinding(verifier.robot, 'mujoco-local', 0, 0, maps)

    def context(request, plan):
        proof = plan.map_proof
        context.failure = None
        valid = (local.actions.ready() and (proof['world_id'], request['floor_id'], proof['image_sha256']) in maps
                 and versions.get(proof['image_sha256']) == request['map_version_id'])
        if not valid:
            try:  # diagnostic only: read after the decision, never changes it (ScenarioRun reads it after _halt)
                p = local.pose()
                context.failure = dict(nav_ready=local.actions.ready(), pose_present=p is not None,
                    pose_age_s=round(local.now() - p[4], 3) if p is not None else None,
                    pose_max_age_s=local.pose_max_age_s,
                    map_bound=(proof.get('world_id'), request.get('floor_id'), proof.get('image_sha256')) in maps,
                    map_version_match=versions.get(proof.get('image_sha256')) == request.get('map_version_id'))
            except Exception as exc:
                context.failure = dict(diagnostics_error=type(exc).__name__)
        return valid
    context.failure = None
    context.failure_diagnostics = lambda: dict(context.failure) if context.failure is not None else None

    def arrival(b, goal):
        p = pose()
        if p is None or p[0] != b.episode:
            return None
        return dict(binding=b, received_at=p[4], pose=dict(floor_id=b.floor, map_version_id=versions.get(b.map_sha),
                    x=p[1], y=p[2], yaw=p[3], confidence=1.))
    journal = RunOutbox(cfg['outbox'])
    source = GridSource(ScenarioSource(cfg['origin'], settings.token), grids)
    source.shape = lambda grid: shape_grid(grid, sim_map_folder(os.environ),  # 경기장 학습 판 (다른 지도는 그대로)
                                           fixed=os.environ.get('FH_SIM_FIXED') == '1')
    hub = Hub(verifier, sink, nav=nav, run_context=context, arrival_evidence=arrival,
              policy_name=cfg.get('policy', 'start-m15500'), policy_version='mujoco-local', simulation=True,
              scenario_source=source, run_journal=journal, simulation_binding=binding)
    hub.runs.sim_scans = None
    if bridge is not None:
        hub.runs.confirmation_client = ConfirmationClient(source.origin, settings.token)
        # SENSOR_LOG lidar records the same L1 ring the drive-media relay shows (run() shares this source).
        scans = hub.runs.sim_scans = sim_media.scan_source(os.environ, pose)
        if scans is not None:  # LIDAR device OK while the ring is fresh, like ros_bridge's L1 topic receipt
            scans.on_scan = lambda received: bridge.inputs.mailbox.put(lidar=received)
        # PHOTO rgb / SENSOR_LOG rgb: the map model operators see, rendered at the body pose (render_camera.py).
        body = body_binding(cfg)
        if body is not None:
            from .render_camera import RenderCamera, view_model_fetcher
            bridge.camera = RenderCamera(pose, view_model_fetcher(source.origin, settings.token, body.map_version_id))
            bridge.camera.warm()
            source.on_plan = bridge.camera.warm  # 06:21 warm-up gets 403 until the robot has a plan on that map
        hub.runs.support = ExecutionSupport(now=now, sim_camera=bridge.camera,
            operator_poll=hub.runs.confirmation_client.poll, gait=RunGait(hub), gas_virtual=True,
            uploader=PhotoClient(source.origin, settings.token),
            battery_sample=lambda: (bridge.inputs.telemetry.snapshot().get('battery') or {}).get('soc'),
            lidar_sample=None if scans is None else (lambda: scans.sample('lidar')),
            log_uploader=SensorLogClient(source.origin, settings.token))
    source.support = hub.runs.support
    session = Observer(hub)
    hub.record = session.retain
    return hub, session, local, journal, verifier


BAY_BLOCKED = {'wall', 'obstacles', 'crawl'}  # 학습 지형 판 가운데 넘는 것이 아닌 벽 · 기둥 숲 · 낮은 천장


def terrain_bays(folder, kinds=False):
    """지도 폴더 metadata.json 의 source.json bays 가운데 넘을 판 (BAY_BLOCKED 빼고) 의 rect_m 목록. 없으면 [].
    kinds=True 면 (kind, rect_m) 목록."""
    import json
    try:
        meta = json.loads((folder / 'metadata.json').read_text())
        bays = json.loads(Path(meta['source']['json']).read_text())['bays']
        rects = [(b.get('kind'), tuple(float(v) for v in b['rect_m'])) for b in bays if b.get('kind') not in BAY_BLOCKED]
        return rects if kinds else [rect for _, rect in rects]
    except (OSError, ValueError, KeyError, TypeError):
        return []


STEP_MAX_M = .12    # 길이 넘는 높이 차. 12/06 격리: START 정책은 경기장 계단 (단 약 0.17 m) 중간에서 서고 돌지도 못했다.
                    # 그래서 단 · 계단 · 벽 · 깊은 틈 가장자리는 막고, 경사 · 자갈 · 낮은 상자 격자는 연다
STEP_WINDOW_M = .25  # 칸 가운데에서 ± 이 거리 안 높이장 표본의 최고 − 최저. 0.5 m 에 0.12 m = 경사 약 13° 까지
                     # (격리 13:5x: 급경사 내림 oa-37 구덩이 오르막 24° 에서 섰다)


def terrain_heights(folder):
    """지도 폴더 <지도>.xml 의 높이장 판 (hfield · geom pos) 과 .bin (MuJoCo 이진: nrow · ncol int32, float32 0~1).
    [(x 최소, y 최소, x 간격, y 간격, ncol, nrow, 바닥 z, 높이 z 배율, 값 목록)]. 읽을 수 없으면 []."""
    import re
    from array import array
    try:
        xml = next(folder.glob('*.xml')).read_text()
        fields = {m['name']: (m['file'], [float(v) for v in m['size'].split()]) for m in
                  re.finditer(r'<hfield name="(?P<name>[^"]+)" file="(?P<file>[^"/]+)" size="(?P<size>[^"]+)"', xml)}
        tiles = []
        for m in re.finditer(r'<geom [^>]*type="hfield" hfield="(?P<name>[^"]+)" pos="(?P<pos>[^"]+)"', xml):
            name, (px, py, pz) = m['name'], (float(v) for v in m['pos'].split())
            file, (rx, ry, sz, _) = fields[name]
            raw = (folder / file).read_bytes()
            nrow, ncol = array('i', raw[:8])
            data = array('f', raw[8:8 + 4 * nrow * ncol])
            if len(data) != nrow * ncol:
                return []
            tiles.append((px - rx, py - ry, 2 * rx / (ncol - 1), 2 * ry / (nrow - 1), ncol, nrow, pz, sz, data))
        return tiles
    except (OSError, ValueError, KeyError, TypeError, StopIteration):
        return []


AME2_STEP_MAX_M = .30  # AME-2 걸음의 길 (12/07 조정 00:53): 계단 (단 .17) · 상자 (.14~.18) 단을 열고, 1 m 상자 단 벽 (oa-28) ·
                       # 높은 턱처럼 몸 높이를 넘는 가장자리는 막는다. START 는 STEP_MAX_M 그대로
# AME2_STEP_MAX_M 을 쓰는 판 종류: 평평한 단 · 계단 (높이 차가 단 가장자리에만). 경사 (slope) · 자갈 · 돌 · 외나무 · 틈은
# STEP_MAX_M 그대로다. 12/07 Codex 검증: 판 전체에 .30 을 쓰자 K-10 길이 oa-37 급경사 안쪽 (67.35,-70.25, ±.25 m 높이 차
# .253) 으로 나 35 초에 넘어졌다 (그 칸은 .12 격자에서 막혀 북쪽 경계 통로로 간다).
AME2_STEP_KINDS = frozenset({'boxes', 'box', 'discrete_obstacles', 'discrete_grid', 'pallets', 'stair_up', 'stair_down',
                             'pyramid_stairs', 'pyramid_stairs_inv', 'inverted_pyramid_stairs', 'stage_stairs',
                             'stairs_high', 'stairs_high_inv', 'climb_up', 'climb_down'})


def step_too_high(tiles, x, y, step_max=STEP_MAX_M):
    """(x, y) 둘레 ± STEP_WINDOW_M 높이 차가 step_max 넘으면 True (벽 · 단 · 깊은 틈 가장자리). 높이장 밖이면 False."""
    for x0, y0, dx, dy, ncol, nrow, z0, zs, data in tiles:
        if not (x0 <= x <= x0 + dx * (ncol - 1) and y0 <= y <= y0 + dy * (nrow - 1)):
            continue
        c0, c1 = max(0, int((x - STEP_WINDOW_M - x0) / dx)), min(ncol - 1, int((x + STEP_WINDOW_M - x0) / dx) + 1)
        r0, r1 = max(0, int((y - STEP_WINDOW_M - y0) / dy)), min(nrow - 1, int((y + STEP_WINDOW_M - y0) / dy) + 1)
        low = high = None
        for r in range(r0, r1 + 1):
            row = data[r * ncol + c0:r * ncol + c1 + 1]
            low, high = min(row) if low is None else min(low, min(row)), max(row) if high is None else max(high, max(row))
        return (high - low) * zs > step_max
    return False


def open_grid_bays(grid, folder, inflate_m=.3, step_max=STEP_MAX_M, step_kinds=None):
    """시나리오 길 (route.Grid · 서버 승인 판 그림) 에도 open_terrain_bays 와 같은 판 열기. 12/06 07:15 격리: 판 안 경유점
    (oa-28 · oa-21) 이 막힌 판 그림 위 A* 로 격자 전체를 훑느라 발행 스레드를 9 초 굶기고 NAV_TIMEOUT. 판 북서 모서리 =
    격자 왼쪽 위 (경기장 판 그림 전체가 격자일 때만).
    12/06 13:3x K-10: 판을 통째로 열면 길이 상자 단 oa-28 의 1 m 벽으로 곧장 나 몸이 앞을 든 채 13 분 끼었다 (관절 150 °C).
    그래서 판 안이라도 높이장 (지도 폴더 .xml · .bin, 시뮬 자식이 걷는 그 바닥) 의 높이 차가 STEP_MAX_M 넘는 칸은 막아
    두고 몸 반지름 (inflate_m) 만큼 부풀린다. 높이장이 없는 지도는 예전처럼 판 전체를 연다.
    step_kinds: 주면 그 종류 판에만 step_max, 다른 판은 STEP_MAX_M (AME-2 격자, shape_grid)."""
    bays = terrain_bays(folder, kinds=True) if folder is not None else []
    if not bays:
        return grid
    tiles = terrain_heights(folder)
    res, (ox, oy) = grid.resolution, grid.origin
    top = oy + grid.height * res
    walls = []
    for kind, (x0, y0, w, h) in bays:
        limit = step_max if step_kinds is None or kind in step_kinds else STEP_MAX_M
        for row in range(max(0, int((top - y0 - h - oy) / res)), min(grid.height, int((top - y0 - oy) / res))):
            line = grid.blocked[row]
            for col in range(max(0, int(x0 / res)), min(grid.width, int((x0 + w) / res))):
                line[col] = False
                if tiles and step_too_high(tiles, ox + (col + .5) * res, oy + (row + .5) * res, limit):
                    walls.append((row, col))
    r = int(math.ceil(inflate_m / res))
    disc = [(dy, dx) for dy in range(-r, r + 1) for dx in range(-r, r + 1) if dx * dx + dy * dy <= r * r]
    for row, col in walls:
        for dy, dx in disc:
            if 0 <= row + dy < grid.height and 0 <= col + dx < grid.width:
                grid.blocked[row + dy][col + dx] = True
    return grid


AME2_TRAINED_FAMILY = 'B'  # obstacle_arena.json family B = oa-14~25: AME-2 ame2-m30001 의 12 학습 지형 (석헌 task N9P12)
AME2_RETARGET_INSET_M = 1.  # 옮긴 경유점은 학습 판 가장자리에서 이만큼 안쪽 (판 둘레 경계에 걸려 판 밖 지형을 밟지 않게)
AME2_RETARGET_MAX_M = 30.  # 이보다 멀리 옮겨야 하면 옮기지 않고 건너뜀 (임무 경유점의 뜻을 너무 바꾸지 않게)


def ame2_retarget(folder):
    """장애물 경기장 (obstacle-arena) 만 (조사 보고 ame2-why-1207 §6-3, 12/07 조정 07:42): AME-2 걸음의 임무 경유점이 학습 밖 판
    (family B 아닌 판: 피라미드 계단 oa-01 · oa-31 등, 오프라인에서 오르지 못하고 기울어 멈춤 · 넘어짐) 안이면 가장 가까운 학습 판
    (oa-14~25) 안 점으로 옮긴다. 돌려주는 함수 (x, y) -> ('keep', x, y) · ('moved', x2, y2, 판 id, 옮긴 판 id) · ('skip', 판 id).
    임무 정의 (서버 DB) 는 그대로이고 이 자리 (시뮬 LocalNav) 에서만 바꾼다. 경기장이 아니거나 판 정보가 없으면 None."""
    import json
    if folder is None or folder.name != 'obstacle-arena':
        return None
    try:
        meta = json.loads((folder / 'metadata.json').read_text())
        bays = [(b['id'], b.get('family'), tuple(float(v) for v in b['rect_m']))
                for b in json.loads(Path(meta['source']['json']).read_text())['bays']]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    # rect_m = 경기장 북서 모서리 기준 [x, y 남쪽, 폭, 높이] -> 세계 (x0, x1, y0, y1) (세계 y = -남쪽)
    world = [(bid, fam, (x, x + w, -y - h, -y)) for bid, fam, (x, y, w, h) in bays]
    trained = [(bid, r) for bid, fam, r in world if fam == AME2_TRAINED_FAMILY]
    if not trained:
        return None

    def retarget(x, y):
        inside = next((bid for bid, fam, (x0, x1, y0, y1) in world if x0 <= x <= x1 and y0 <= y <= y1
                       and fam != AME2_TRAINED_FAMILY), None)
        if inside is None:
            return ('keep', x, y)
        best = None
        for bid, (x0, x1, y0, y1) in trained:
            m = AME2_RETARGET_INSET_M
            px, py = min(max(x, x0 + m), x1 - m), min(max(y, y0 + m), y1 - m)
            d = math.hypot(px - x, py - y)
            if best is None or d < best[0]:
                best = (d, px, py, bid)
        if best[0] > AME2_RETARGET_MAX_M:
            return ('skip', inside)
        return ('moved', best[1], best[2], inside, best[3])
    return retarget


def shape_grid(grid, folder, fixed=False):
    """시나리오 길 격자 둘: 모든 걸음의 grid (open_grid_bays, STEP_MAX_M) 와 AME-2 걸음일 때만 LocalNav 가 쓰는 grid.ame2
    (AME2_STEP_MAX_M, AME2_STEP_KINDS 판만). 판 정보가 없는 지도는 손대지 않고 grid.ame2 도 없다 (LocalNav 는 grid 그대로).
    fixed: 고정 시뮬 (simmgr FH_SIM_FIXED_ROBOTS → FH_SIM_FIXED=1) 일 때만 경유점 옮기기를 건다. 근무조 AME-2 는 임무
    경유점 그대로 (Codex VERIFY-AME2-C 막음 1, 12/07 11:09)."""
    import copy
    if folder is None or not terrain_bays(folder):
        return grid
    ame2 = copy.copy(grid)
    ame2.blocked = [row[:] for row in grid.blocked]
    open_grid_bays(grid, folder)
    grid.ame2 = open_grid_bays(ame2, folder, step_max=AME2_STEP_MAX_M, step_kinds=AME2_STEP_KINDS)
    grid.ame2.retarget = ame2_retarget(folder) if fixed else None  # 고정 시뮬 경기장만 (LocalNav 가 AME-2 걸음일 때만 본다)
    return grid


def open_terrain_bays(occ, folder):
    """장애물 경기장 (학습 지형 코스) 만: 지형 판 사각형 안을 길 찾기 격자에서 빈칸으로 둔다. 팀장 12/06 06:53 「경기장은 지형을
    넘으라고 만든 코스, 판 위로 길을 낸다」. 격리 06:41 K-10 상자 단 oa-28 · 팔레트 oa-21 로 가는 길이 NO_PATH 였다 (상자 ·
    팔레트 칸이 장애물로 부풀려져 판 안이 막힘). 판 정보 = 지도 폴더 metadata.json 의 source.json (obstacle_arena.json bays
    rect_m, 경기장 북서 모서리 기준 · y 남쪽) 이 있는 지도에만 걸린다. 실기 (go2_direct) 와 다른 시뮬 지도는 그대로."""
    bays = terrain_bays(folder)
    if not bays:
        return occ
    px = bytearray(occ.px)
    for x0, y0, w, h in bays:
        for row in range(max(0, int(y0 / occ.res)), min(occ.h, int((y0 + h) / occ.res))):
            for col in range(max(0, int(x0 / occ.res)), min(occ.w, int((x0 + w) / occ.res))):
                px[row * occ.w + col] = 254
    return type(occ)(occ.w, occ.h, occ.res, occ.origin, bytes(px))


def goal_map(env, floor):
    """찍은 목표의 층 지도: 시뮬 자식이 월드를 읽는 자리와 같다 (apps/simagent/world.mjs mapSource). 저장소
    mobile/sim/maps.json 에 있으면 mobile/sim/assets/<지도>, 아니면 FH_SIM_MAPS_DIR/maps.json 에 있는 <지도> (현장
    지도 월드 site-* 처럼 저장소 밖). 그 폴더의 map-<층>.json, 없으면 map.json (시뮬 라이다와 같은 칸)."""
    import json
    import re
    from .route import OccupancyMap
    map_id = env.get('FH_SIM_MAP', 'collapsed-house-v2')
    if not re.fullmatch(r'[A-Za-z0-9_-]+', floor or ''):
        return None
    folder = sim_map_folder(env)
    if folder is None:
        log.info('GOAL map not listed: %s', map_id)
        return None
    for name in ('map-%s.json' % floor, 'map.json'):
        if (folder / name).is_file():
            try:
                return open_terrain_bays(OccupancyMap.from_json(json.loads((folder / name).read_text())), folder)
            except (OSError, ValueError, KeyError, TypeError):
                log.info('GOAL map unreadable: %s', name)
                return None
    return None


def sim_map_folder(env):
    """시뮬 지도 폴더 (goal_map 과 같은 자리): 저장소 mobile/sim/assets/<지도> 또는 FH_SIM_MAPS_DIR/<지도>. 없으면 None."""
    import json
    import re
    map_id = env.get('FH_SIM_MAP', 'collapsed-house-v2')
    if not re.fullmatch(r'[a-z0-9-]+', map_id):
        return None
    sim = Path(__file__).resolve().parents[4] / 'mobile' / 'sim'

    def listed(root):
        try:
            return any(m.get('id') == map_id for m in json.loads((root / 'maps.json').read_text()))
        except (OSError, ValueError, TypeError, AttributeError):
            return False
    outside = Path(env['FH_SIM_MAPS_DIR']) if env.get('FH_SIM_MAPS_DIR') else None
    return (sim / 'assets' / map_id if listed(sim)
            else outside / map_id if outside is not None and listed(outside) else None)


def final_goal(runs, binding):
    """True when the run's goal now driven is its last one (or the run is gone / ending): that heading is kept."""
    c = getattr(runs, 'current', None)
    try:
        if c is None or c.get('run_id') != binding.run_id or c.get('ending'):
            return True
        return c['step'] >= len(c['plan']['segments'][0]['goals']) - 1
    except (KeyError, IndexError, TypeError):
        return True


def attach_goal(session, cfg, pose, bridge, gait, now, env=os.environ):
    """찍은 목표점 (mujoco_bridge.goal) 을 Hub Observer 에 꽂는다. 몸이 선 층의 승인 지도 판만 frame=map 으로 받는다."""
    from .goal import SimGoal
    binding = next((b for b in cfg['bindings'] if b.get('ros_floor_id') == cfg['spawn_floor']), None)
    session.goal = SimGoal(session, pose=pose, occupancy=goal_map(env, cfg['spawn_floor']),
                           map_version=str(binding['map_version_id']) if binding else None,
                           gait=lambda: gait.current, child_goal=lambda point: bridge.goal(point), now=now)
    return session.goal


async def hub_loop(hub, local, goal=None):
    while True:  # Hub is the only run/link timer (phone Server._watchdog does this at 50 ms)
        local.spin()
        if goal is not None:
            goal.spin()
        hub.tick()
        await asyncio.sleep(.02)


class ReadySession(Session):
    """Session that tells a local launcher once the authenticated server WS opened.

    Client calls connect() only inside the websockets connect() context, i.e. after
    HTTP 101; a rejected token is 401/403 and never gets here. The file holds only
    this pid (no URL or token) and is replaced atomically.
    """

    def __init__(self, *args, ready_file=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.ready_file = ready_file

    def connect(self):
        effects = super().connect()
        if self.ready_file:
            path, self.ready_file = self.ready_file, None
            temporary = path + '.tmp'
            with open(temporary, 'w') as stream:
                stream.write(str(os.getpid()))
            os.replace(temporary, path)
        return effects


def charge_receiver(receive, charge, event=None):
    """Session.receive that first passes a server sim.charge frame to the child (S16) and a sim.event frame
    (현실 사건 모의) to event({kind, value}); the session still gets both."""
    def wrapped(frame):
        got = sim_charge(frame)
        if got is not None:
            charge(*got)
        happened = sim_event(frame) if event is not None else None
        if happened is not None:
            event(happened)
        return receive(frame)
    return wrapped


def event_handler(bridge, client):
    """sim.event: LINK_DROP drops the server link for value seconds (Client.drop_link), the rest go to the child."""
    def handle(happened):
        if happened['kind'] == 'LINK_DROP':
            client.drop_link(happened['value'])
        else:
            bridge.event(happened['kind'], happened['value'])
    return handle


async def holder_loop(driver, bridge, period=0.2):
    """Tell the child whether a USER (app) lease is held (bridge.holder, sent on change): a fixed sim (FH_SIM_FIXED)
    then rights a fallen body where it lies instead of carrying it back to a safe spot."""
    while True:
        try:
            bridge.holder(getattr(driver, 'holder_type', None) == 'USER')
        except (OSError, ValueError, AttributeError):
            pass  # child gone or not started: bridge.wait_failure ends the agent
        await asyncio.sleep(period)


def install_battery_gate(observer, posture, bridge):
    """Refuse run.start / resume (observer) and stand_up (posture) while the child is charging or empty.
    The reason comes from the bridge's own parse of the child line (bridge.battery_refusal)."""
    if observer is not None:
        observer.run_gate = bridge.battery_refusal
    if posture is not None:
        posture.battery = bridge.battery_refusal


async def run(settings, command, cfg=None):
    bridge = MujocoNode(command, cwd=str(CHILD.parent), state_log=os.environ.get('FH_SIM_STATE_LOG'),
                        map_binding=body_binding(cfg))
    client = hub = local = journal = verifier = goal = None
    pose = Pose(__import__('time').monotonic)
    tasks = []
    media = voice = None
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    try:
        def on_state(raw):
            pose.update(raw)
            if hub is not None:
                hub.on_robot_state(raw)
            if client is not None:
                client.on_robot_state(raw)

        def on_telemetry(snapshot):
            if hub is not None:
                hub.session.update_telemetry(snapshot)
            if client is not None:
                client.update_telemetry(snapshot)

        def on_devices(devices):
            if hub is not None:
                hub.session.update_devices(devices)
            if client is not None:
                client.update_devices(devices)

        sink = await bridge.start(on_state, on_telemetry=on_telemetry, on_devices=on_devices)
        if cfg is not None:
            from foothold_agent.phone.observer import DiscardSink
            hub, session, local, journal, verifier = build_hub(cfg, sink, settings, pose, __import__('time').monotonic, bridge=bridge)
            weak_joint = bool(os.environ.get('FH_SIM_WEAK_JOINT'))
            person = os.environ.get('FH_SIM_DEMO_PERSON') == '1'
            if weak_joint or person:
                from .demo_incidents import DemoIncidents
                demo = DemoIncidents(now=hub.now, temperature=weak_joint, person=person)
                local.velocity_filter = lambda binding, velocity: demo.velocity(
                    hub.runs, binding, velocity, bridge.inputs.telemetry.snapshot)
            ready_file = os.environ.get('FH_SIM_READY_FILE')
            connect = session.connect
            def ready_connect():  # same readiness rule as ReadySession: only after the authenticated WS opened
                nonlocal ready_file
                effects = connect()
                if ready_file:
                    path, ready_file = ready_file, None
                    with open(path + '.tmp', 'w') as stream:
                        stream.write(str(os.getpid()))
                    os.replace(path + '.tmp', path)
                return effects
            session.connect = ready_connect
            client = Client(session, DiscardSink(), settings)
            hub.session.update_telemetry(bridge.inputs.telemetry.snapshot())
            hub.session.update_devices(bridge.inputs.device_observations())
        else:
            session = ReadySession(identity=identity(loop.time),  # always starts latched
                                   ready_file=os.environ.get('FH_SIM_READY_FILE'))
            client = Client(session, sink, settings)
        # Posture (stand_down / stand_up): the one Session that drives the child owns it, on both paths.
        driver = hub.session if hub is not None else session
        posture = driver.posture_handler = SimPosture(bridge.posture)
        # Walking mode (A7): starts classic (FACTORY) like a booted Go2, or start (LOWLEVEL) when FH_SIM_POLICY_DIR
        # is a START policy folder; the child walks its START ONNX in every mode but ame2 (AME-2 ame2-m30001).
        driver.gait_handler = SimGait(initial=initial_gait(os.environ), child=bridge)
        if local is not None:  # route.LocalNav: ame2 arrival radius · middle-waypoint heading skip
            local.gait = lambda: driver.gait_handler.current
            local.is_final = lambda binding, runs=hub.runs: final_goal(runs, binding)
            local.resting = getattr(bridge, 'heat_resting', lambda: False)  # 고정 시뮬 스스로 식히는 쉼: 같은 경유점에서 기다림
            local.rest_hold = lambda seconds, runs=hub.runs: runs.hold_goal(seconds)
            local.child_goal = lambda point: bridge.goal(point)  # AME-2: world waypoint goal (same child line as goal.py · the app)
        goal = (attach_goal(session, cfg, pose, bridge, driver.gait_handler, __import__('time').monotonic)
                if hub is not None else None)
        driver.action_handler = SimActions(bridge.action, battery=bridge.battery_refusal)
        install_battery_gate(session, posture, bridge)  # S16: Observer (hub) or the plain Session
        session.receive = charge_receiver(session.receive, bridge.charge,  # the session the Client reads into
                                          event_handler(bridge, client))
        client.update_telemetry(bridge.inputs.telemetry.snapshot())
        client.update_devices(bridge.inputs.device_observations())
        tasks = [asyncio.create_task(client.run()), asyncio.create_task(bridge.wait_failure()),
                 asyncio.create_task(stop.wait()), asyncio.create_task(holder_loop(driver, bridge))]
        if hub is not None:
            tasks.append(asyncio.create_task(hub_loop(hub, local, goal)))
        # Drive-media lidar beside the link (media.py); off/unavailable = None. Not in `tasks`:
        # its end never ends the agent.
        try:
            media = sim_media.start(os.environ, settings, pose,
                                    source=getattr(hub.runs, 'sim_scans', None) if hub is not None else None)
        except Exception:
            log.info('SIM_MEDIA start failed; agent continues without media', exc_info=True)
        # A24 로봇 이름 부르기 (FOOTHOLD_VOICE_NAME 이 있을 때만, Hub 길에서만): 시뮬은 녹음 폴더 (FOOTHOLD_VOICE_IO=spool) 나 PC 마이크 (alsa).
        if hub is not None:
            try:
                from foothold_agent.voice.runner import attach as attach_voice
                voice = attach_voice(hub, os.environ, token=settings.token, ws_url=settings.url)
            except Exception:
                log.warning('VOICE start failed; agent continues without voice', exc_info=True)
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        if voice is not None:
            voice.close()
        if hub is not None:
            hub.close()  # local STOP before network task cancellation
            hub.runs.support.uploader.close()
            hub.runs.confirmation_client.close()
        for task in tasks + ([media] if media else []):
            task.cancel()
        await asyncio.gather(*tasks, *([media] if media else []), return_exceptions=True)
        try:
            if bridge.camera is not None:
                bridge.camera.close()
            bridge.close()
        finally:
            for closer in (local and local.close, journal and journal.close, verifier and verifier.close,
                           goal and goal.close):
                if closer:
                    closer()
            for sig in (signal.SIGINT, signal.SIGTERM):
                loop.remove_signal_handler(sig)


def main():
    settings = Settings.from_env()  # never echoes URL/token
    asyncio.run(run(settings, child_command(os.environ), run_config(os.environ)))


if __name__ == '__main__':
    main()
