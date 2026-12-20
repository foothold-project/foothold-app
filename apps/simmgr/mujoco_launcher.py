"""Local MuJoCo backend: one headless mujoco_bridge agent process per robot. No Gazebo/ROS.

Opt-in with FH_SIM_LOCAL_BACKEND=mujoco (never together with FH_SIM_RUN=1).
RUNNING means the agent child is alive AND it wrote its own pid to
FH_SIM_READY_FILE, which mujoco_bridge does only after the authenticated
server WebSocket opened (HTTP 101 after the agent token check). A child that
exits, times out or writes another pid is never RUNNING.

The child is its own session/process group (it starts the Node physics
child). Cleanup signals only that group by number: SIGTERM to the agent (it
sends STOP/zero to the physics child and closes it), then SIGKILL to the group
after stop_timeout. Absence of every group member is checked before success.
"""
import asyncio
import hashlib
import logging
import os
from pathlib import Path
import re
import shutil
import signal
import json
import stat
import subprocess
import tempfile
from urllib.parse import quote

from .config import World
from .environment import BASE_KEYS
from .native_catalogue import WorldValidationError

ROOT = Path(__file__).resolve().parents[2]
WORLDS = ROOT / 'apps/simmgr/worlds'  # repository world catalogue: the spawn check reads its gt_map, not the slot catalogue
# Only these sim knobs reach the agent; never DB URLs, service keys or pass keys.
FULL_START_WORLDS = frozenset({'obstacle_arena'})  # 늘 가득 찬 배터리로 뜨는 월드 (학습 지형 경기장 · 충전 없음, 옛 지형 코스 자리 12/06)
SIM_KEYS = ('FH_SIM_SRC', 'FH_SIM_NODE', 'FH_SIM_SEED', 'FH_SIM_BATTERY_START', 'FH_SIM_BATTERY_DRAIN',
            'FH_SIM_ORT_NODE', 'FH_SIM_START_MAP', 'FH_SIM_POLICY_DIR',
            'FH_SIM_STEP_STATS',  # START m15500 policy (world.mjs)
            # A24 로봇 이름 부르기 (켤 때만 둔다, 없으면 음성 없음): 시뮬 에이전트는 녹음 파일 · PC 마이크로 시험한다.
            'FOOTHOLD_VOICE_NAME', 'FOOTHOLD_VOICE_IO', 'FOOTHOLD_VOICE_SPOOL', 'FOOTHOLD_VOICE_CAPTURE',
            'FOOTHOLD_VOICE_PLAYBACK', 'FOOTHOLD_VOICE_WAKE_MODEL', 'FOOTHOLD_VOICE_THREADS', 'FOOTHOLD_VOICE_REPLIES',
            'FOOTHOLD_VOICE_THRESHOLD', 'FOOTHOLD_VOICE_STT', 'FOOTHOLD_VOICE_CPUS', 'FOOTHOLD_VOICE_NICE',  # STT: auto · local · server (A25 · Codex 7 차 P2)
            'FH_SIM_MAPS_DIR',  # maps outside the repository (world.mjs): maps.json + <id>/, e.g. obstacle-arena
            'FH_HIPAN_MODEL',
            # onnxruntime 원격 측정 끄기 (docs/Privacy.md: 초기화 전에 ORT_DISABLE_TELEMETRY=1). 준 스택만, 없으면 키도 없음
            'ORT_DISABLE_TELEMETRY')  # START 목표 길 HiPAN 정본 폴더 (policy/hipan.py). 없으면 HIPAN_DEFAULT
# 12/05 Codex final4 막음 1: 설정 없이 띄운 시뮬도 START 목표를 HiPAN 정본으로 간다. 12/06 13:57 팀장: 정본 E m5750.
# 되돌리기: FH_HIPAN_MODEL=/home/jay/data/foothold/hipan-m3200-onnx (앞 정본 ctrl m3200) 를 주면 그 판으로 돈다.
# 이 폴더도 없으면 넣지 않는다: 에이전트가 격자 길로 가며 NAV_SELECT why=hipan_not_installed 와 화면 까닭을 남긴다.
HIPAN_DEFAULT = '/home/jay/data/foothold/hipan-e5750-onnx'
MAP_ID = re.compile(r'[a-z0-9-]{1,64}')
PEER_MAX = 7  # apps/simagent/peers.mjs PEER_MAX (FH_SIM_SLOTS 8 - self)
# Server world ids use '_' (plant_a); the MuJoCo map list (mobile/sim/maps.json) uses '-' (plant-a).
# A user terrain world (fh_custom_terrain/1, server POST /api/v1/terrains/{id}/simulate): the server writes the spec
# to FH_SIM_TERRAIN_DIR/<id>.json and the id carries the first 32 hex of its sha256.
TERRAIN_ID = re.compile(r'terrain-([0-9a-f]{32})')
TERRAIN_MAX_BYTES = 65536
TERRAIN_SCRIPT = ROOT / 'apps/simagent/terrain-world.mjs'


def mujoco_maps():
    try:
        return {item['id'] for item in json.loads((ROOT / 'mobile/sim/maps.json').read_text())}
    except (OSError, ValueError, KeyError, TypeError):
        return set()  # no list: refuse every world rather than start an unknown map


def extra_maps(folder):
    """Map ids of FH_SIM_MAPS_DIR/maps.json (large heightfields stay out of Git); none without that folder."""
    if not folder:
        return set()
    try:
        return {item['id'] for item in json.loads((Path(folder) / 'maps.json').read_text())}
    except (OSError, ValueError, KeyError, TypeError):
        return set()


def full_start(world_id):
    """장애물 경기장처럼 늘 가득 찬 배터리로 뜨는 월드인지. 카탈로그 월드 id 는 층이 붙는다 ('obstacle_arena/f1')."""
    return world_id.partition('/')[0] in FULL_START_WORLDS


def mujoco_map(world_id):
    # plant_a/l1: the spawn floor is not a separate MuJoCo map.
    return world_id.partition('/')[0].replace('_', '-')


def spawn_arg(world, xyyaw):
    """Slot spawn [x, y, yaw] -> 'x,y,yaw' for FH_SIM_SPAWN, refused (never moved) unless finite, inside the
    repository map of that world (apps/simmgr/worlds/worlds.json gt_map) and on a free cell of its occupancy image."""
    import math
    from apps.server.fh_server.map_files import cell_free, gray_pixels, map_yaml
    try:
        x, y, yaw = (float(v) for v in xyyaw)
    except (TypeError, ValueError):
        raise WorldValidationError('시작 자리 (spawn_xyyaw) 는 [x, y, yaw] 숫자 3 개', 'SIM_SPAWN_INVALID') from None
    if not all(math.isfinite(v) for v in (x, y, yaw)):
        raise WorldValidationError('시작 자리 (spawn_xyyaw) 는 유한한 숫자', 'SIM_SPAWN_INVALID')
    try:
        from apps.server.fh_server.sim_maps import catalogue_entries
        entries = catalogue_entries(WORLDS)  # packaged + outside site_* catalogue (FH_SIM_MAPS_DIR)
        root, entry = entries.get(world.id) or next(v for v in entries.values() if v[1].get('world_id') == world.id)
        map_file = root / entry['gt_map']
        meta = map_yaml(map_file.read_bytes())
        width, height, pixels = gray_pixels((map_file.parent / meta['image']).read_bytes())
    except (OSError, ValueError, KeyError, TypeError, StopIteration):
        raise WorldValidationError(f'시작 자리 검사용 저장소 지도가 없음 ({world.id})', 'SIM_SPAWN_INVALID') from None
    ox, oy, _ = meta['origin']
    col, row = math.floor((x - ox) / meta['resolution']), math.floor((y - oy) / meta['resolution'])
    if not (0 <= col < width and 0 <= row < height):
        raise WorldValidationError(f'시작 자리 ({x}, {y}) 가 지도 밖', 'SIM_SPAWN_INVALID')
    if not cell_free(pixels, width, height, col, row, meta['negate'], meta['free_thresh']):
        raise WorldValidationError(f'시작 자리 ({x}, {y}) 가 빈 칸이 아님', 'SIM_SPAWN_INVALID')
    return f'{x!r},{y!r},{yaw!r}'  # repr: no rounding of the catalogue value


def read_terrain(folder, world_id):
    """The spec bytes of a terrain world: own regular file (no symlink), at most 64 KiB, sha256 = id. Else refused."""
    match = TERRAIN_ID.fullmatch(world_id)
    if match is None or folder is None:
        raise WorldValidationError('terrain world id', 'SIM_WORLD_INVALID')
    try:
        fd = os.open(Path(folder) / (world_id + '.json'), os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        raise WorldValidationError('terrain spec unreadable', 'SIM_WORLD_INVALID') from None
    with os.fdopen(fd, 'rb') as stream:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise WorldValidationError('terrain spec is not a file', 'SIM_WORLD_INVALID')
        data = stream.read(TERRAIN_MAX_BYTES + 1)
    if len(data) > TERRAIN_MAX_BYTES or hashlib.sha256(data).hexdigest()[:32] != match[1]:
        raise WorldValidationError('terrain spec size or sha256 mismatch', 'SIM_WORLD_INVALID')
    return data


def weak_joints(value):
    """FH_SIM_WEAK_JOINTS 'robot_id:warn,robot_id:caution' -> {robot_id: tier} (apps/simagent/vitals.mjs WEAK).
    Demo only: unset or '' means no robot gets one. Malformed, unknown tier or a robot named twice: refused."""
    out = {}
    for item in filter(None, (part.strip() for part in (value or '').split(','))):
        robot, sep, tier = item.rpartition(':')
        if not sep or not robot or tier not in ('warn', 'caution') or robot in out:
            raise ValueError(f'FH_SIM_WEAK_JOINTS: robot_id:warn|caution, each robot once ({item!r})')
        out[robot] = tier
    return out


def robot_numbers(value, name, lo, hi):
    """'robot_id:number,...' -> {robot_id: float} in [lo, hi] (demo clock FH_SIM_TIME_SCALES 1~120,
    demo start battery FH_SIM_BATTERY_STARTS 0~100, mai 11/30 21:05). Unset or '' = none. Bad item or a robot twice: refused."""
    out = {}
    for item in filter(None, (part.strip() for part in (value or '').split(','))):
        robot, sep, raw = item.rpartition(':')
        try:
            number = float(raw)
        except ValueError:
            number = None
        if not sep or not robot or robot in out or number is None or not lo <= number <= hi:
            raise ValueError(f'{name}: robot_id:{lo}~{hi}, each robot once ({item!r})')
        out[robot] = number
    return out



def terrain_kind(name) -> dict:
    """지도 편집 「지형 추가」 로 놓은 학습 지형 (웹 mapedit terrainOf: 이름 「계단 n」 · 「경사 n」) 은 시뮬에서도 그 모양 (objects.mjs). 그 밖은 상자 (키 없음)."""
    if isinstance(name, str) and name.startswith('계단 '):
        return {'kind': 'stairs'}
    if isinstance(name, str) and name.startswith('경사 '):
        return {'kind': 'ramp'}
    return {}

class MujocoLauncher:
    real = False   # not the native Gazebo episode; Manager keeps its non-native rules
    live = True    # but rows are live processes, so RUNNING/ERROR instead of PREPARED
    label = 'mujoco-local'
    # Each robot is its own child with its own FH_SIM_MAP, so several worlds run side by side
    # (Manager keeps one run per world key; 팀장 12/02 15:20).
    multi_world = True

    def __init__(self, settings, *, command=None, env=None, ready_timeout=90.0, stop_timeout=5.0):
        source = os.environ if env is None else env
        if not source.get('FH_SIM_SRC'):
            raise ValueError('FH_SIM_LOCAL_BACKEND=mujoco requires FH_SIM_SRC (MuJoCo assets)')
        self.settings = settings
        self.command = list(command or [settings.agent_python, '-m', 'foothold_agent.mujoco_bridge'])
        self.base_env = {k: source[k] for k in (*BASE_KEYS, *SIM_KEYS) if k in source}
        if not self.base_env.get('FH_HIPAN_MODEL') and Path(HIPAN_DEFAULT).is_dir():
            self.base_env['FH_HIPAN_MODEL'] = HIPAN_DEFAULT
        self.base_env.setdefault('PATH', os.defpath)
        self.weak = weak_joints(source.get('FH_SIM_WEAK_JOINTS'))  # never in base_env: only the named slot gets its tier
        self.demo_person_robot = source.get('FH_SIM_DEMO_PERSON_ROBOT')
        # 고정 시뮬 (대신 맡을 로봇 없음, 12/07): 'robot_id,robot_id'. 이름 붙은 슬롯만 FH_SIM_FIXED=1 (child.mjs 넘어짐 되돌리기 · 배터리 교체)
        self.fixed = frozenset(i.strip() for i in (source.get('FH_SIM_FIXED_ROBOTS') or '').split(',') if i.strip())
        # Demo only (mai 11/30): a compressed battery clock and a staggered start SoC per named robot.
        self.time_scale = robot_numbers(source.get('FH_SIM_TIME_SCALES'), 'FH_SIM_TIME_SCALES', 1, 120)
        self.battery_start = robot_numbers(source.get('FH_SIM_BATTERY_STARTS'), 'FH_SIM_BATTERY_STARTS', 0, 100)
        self.ready_timeout, self.stop_timeout = ready_timeout, stop_timeout
        self.children = {}
        self.worlds = {}       # world key -> World of every started run
        self.robot_world = {}  # robot id -> world key of its child
        self.world = None      # last started world (single-world callers)
        self.terrains = {}     # terrain world key -> its built FH_SIM_MAPS_DIR folder
        self.failure = False

    async def check_health(self):
        return False  # per-robot liveness is alive(); a dead child never latches the manager

    def check_spawn(self, world, xyyaw):
        # Manager calls this before any row or process: a requested start point is refused, never moved.
        return spawn_arg(world, xyyaw)

    def terrain_world(self, key):
        """Manager.catalogue_world: a server-written terrain spec is a world of its own (checked fully in start_world)."""
        folder = self.settings.terrain_dir
        if folder is None or TERRAIN_ID.fullmatch(key) is None:
            return None
        spec = Path(folder) / (key + '.json')
        return World(key, spec, spec, name='만든 지형') if spec.is_file() else None

    async def _build_terrain(self, world):
        """Before any child: the same buildTerrain as the browser (validateTerrain included) writes the
        FH_SIM_MAPS_DIR folder (apps/simagent/terrain-world.mjs). Any failure is a pre-creation refusal."""
        data = read_terrain(self.settings.terrain_dir, world.id)
        node = shutil.which(self.base_env.get('FH_SIM_NODE', 'node'), path=self.base_env.get('PATH'))
        if node is None:
            raise WorldValidationError('node for terrain build missing', 'SIM_WORLD_INVALID')
        folder = self._base() / 'terrains' / world.id
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(mode=0o700, parents=True)
        try:
            done = await asyncio.to_thread(subprocess.run, [node, str(TERRAIN_SCRIPT), str(folder), world.id],
                input=data, capture_output=True, timeout=30, cwd=str(ROOT), env={'PATH': self.base_env['PATH']})
            if done.returncode != 0:
                logging.getLogger(__name__).warning('terrain %s refused: %s', world.id,
                                                    done.stderr.decode(errors='replace')[:300].strip())
                raise WorldValidationError('terrain build refused', 'SIM_WORLD_INVALID')
        except (OSError, subprocess.TimeoutExpired):
            shutil.rmtree(folder, ignore_errors=True)
            raise WorldValidationError('terrain build failed', 'SIM_WORLD_INVALID') from None
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise
        return folder

    def alive(self, slot):
        child = self.children.get(slot.robot_id)
        return child is not None and child.poll() is None

    async def start_world(self, world):
        if self.terrain_world(world.id) is not None:
            self.terrains[world.id] = await self._build_terrain(world)
        # The world id is the MuJoCo map id (mobile/sim/maps.json); the child checks the list itself.
        else:
            known = mujoco_maps() | extra_maps(self.base_env.get('FH_SIM_MAPS_DIR'))
            if not MAP_ID.fullmatch(mujoco_map(world.id)) or mujoco_map(world.id) not in known:
                raise WorldValidationError('MuJoCo map id required', 'SIM_WORLD_INVALID')
        self.worlds[world.id] = self.world = world

    def _base(self):
        base = Path(self.settings.run_dir) if self.settings.run_dir else Path(tempfile.gettempdir()) / f'fh-mujoco-{os.getuid()}'
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        return base

    def _folder(self, slot):
        folder = self._base() / slot.robot_id
        folder.mkdir(mode=0o700, exist_ok=True)
        return folder

    def peers_dir(self, world, org_id):
        # Same-world robots of one organisation see each other (apps/simagent/peers.mjs): one folder per
        # (org, world id), quoted so 'a_b/c' and 'a/b_c' never share it; another org on the same world never
        # sees these poses (review 00:24). Each child writes only <its robot id>.json there.
        return self._base() / 'peers' / quote(str(org_id), safe='') / quote(world.id, safe='')

    async def add(self, slot, credentials):
        # The Manager names the run (world key); a caller without one means the single started world.
        key = credentials.get('world_key')
        world = self.worlds.get(key) if key is not None else (self.world if len(self.worlds) == 1 else None)
        if slot.robot_id in self.children or world is None:
            raise RuntimeError('MuJoCo slot busy or no world')
        # The server-chosen start point (POST /v1/robots start) wins over the slot's catalogue spawn.
        xyyaw = credentials.get('spawn_xyyaw') or (slot.spawns or {}).get(world.id)  # another world's slot value is never used here
        spawn = None if xyyaw is None else spawn_arg(world, xyyaw)
        folder = self._folder(slot)
        ready = folder / 'ready'
        ready.unlink(missing_ok=True)
        env = {**self.base_env,
               'PYTHONPATH': os.pathsep.join((str(ROOT / 'apps' / 'agent'), str(ROOT))),
               'PYTHONDONTWRITEBYTECODE': '1',
               'FOOTHOLD_AGENT_WS_URL': self.settings.agent_ws_url,
               'FOOTHOLD_AGENT_TOKEN': credentials['agent_token'],
               'FH_SIM_MAP': mujoco_map(world.id), 'FH_SIM_READY_FILE': str(ready)}
        if spawn is not None:
            env['FH_SIM_SPAWN'] = spawn
        if credentials.get('objects'):  # 23 시뮬 물체 (apps/simagent/objects.mjs)
            env['FH_SIM_OBJECTS'] = json.dumps([{**{k: o[k] for k in ('x', 'y', 'z', 'yaw', 'sx', 'sy', 'h')}, **terrain_kind(o.get('name'))} for o in credentials['objects']])
        if world.id in self.terrains:  # the built terrain folder: world.mjs mapSource and the media lidar grid
            env['FH_SIM_MAPS_DIR'] = str(self.terrains[world.id])
            env['FH_SIM_MEDIA_MAP_JSON'] = str(self.terrains[world.id] / world.id / 'map.json')
        # Per-robot thermal spread key (child.mjs --robot-id), for every slot: without it all slots share seed:0.
        env['FH_SIM_ROBOT_ID'] = slot.robot_id
        if slot.robot_id in self.weak:
            env['FH_SIM_WEAK_JOINT'] = self.weak[slot.robot_id]  # demo weak joint (child.mjs --weak-joint)
        if slot.robot_id in self.time_scale:
            env['FH_SIM_TIME_SCALE'] = repr(self.time_scale[slot.robot_id])  # child --time-scale (battery only)
        if slot.robot_id in self.battery_start:
            env['FH_SIM_BATTERY_START'] = repr(self.battery_start[slot.robot_id])  # a vitals restart below wins
        if slot.robot_id == self.demo_person_robot:
            env['FH_SIM_DEMO_PERSON'] = '1'
        if slot.robot_id in self.fixed:
            env['FH_SIM_FIXED'] = '1'
        vitals = credentials.get('vitals')
        if vitals:
            # Same body restart: the server's last received report (SimVitalsStart), never a made-up value.
            if vitals.get('battery_soc') is not None:
                env['FH_SIM_BATTERY_START'] = repr(float(vitals['battery_soc']))
            if vitals.get('joint_temp_c') is not None:
                env['FH_SIM_JOINT_TEMP_START'] = ','.join('' if c is None else str(int(c)) for c in vitals['joint_temp_c'])
            env['FH_SIM_REST_S'] = repr(float(vitals.get('rest_s') or 0))
        if full_start(world.id):
            # 학습 지형 시험 몸 (장애물 경기장 · 옛 지형 코스, FIX-LIST 13 · 01:44 조정): 충전 일정 · 충전 자리가 없어 저장된 배터리 0 이면 영영 눕는다.
            # 뜰 때마다 가득 찬 배터리로 시작 (다른 시뮬은 위 vitals · 설정 그대로).
            env['FH_SIM_BATTERY_START'] = '100.0'
        bodies = min(PEER_MAX, len(self.settings.slots) - 1)  # every other provisioned slot, hidden until it moves
        if bodies > 0:
            peers = self.peers_dir(world, slot.org_id)  # this child's world: other worlds' robots never show
            peers.mkdir(mode=0o700, parents=True, exist_ok=True)
            env.update({'FH_SIM_PEERS_DIR': str(peers), 'FH_SIM_PEER_ID': slot.robot_id, 'FH_SIM_PEER_BODIES': str(bodies)})
        if env.get('FH_SIM_STEP_STATS') == '1':
            env['FH_SIM_STEP_STATS'] = str(folder / 'step-stats.jsonl')  # measurement tap, slot folder only
        else:
            env.pop('FH_SIM_STEP_STATS', None)
        bindings = credentials.get('map_bindings') or ()
        if bindings and self.settings.agent_ws_url:
            # Server-approved SIMULATION map bindings enable server run.start (route.LocalNav).
            from urllib.parse import urlsplit
            url = urlsplit(self.settings.agent_ws_url)
            env.update({'FH_SIM_ORG_ID': slot.org_id,
                        'FH_SIM_MAP_BINDINGS': json.dumps(list(bindings)),
                        'FOOTHOLD_SCENARIO_DATA_ORIGIN': ('https' if url.scheme == 'wss' else 'http') + '://' + url.netloc,
                        'FOOTHOLD_RUN_OUTBOX_PATH': str(folder / 'run-outbox.sqlite')})
            if credentials.get('spawn_floor_id'):
                env['FH_SIM_SPAWN_FLOOR'] = credentials['spawn_floor_id']
            elif len(bindings) == 1 and bindings[0].get('ros_floor_id'):
                # One-floor world (factory_site/f1): no spawn floor is chosen; the agent default 'l1' would match
                # no binding and send no pose, so name the one bound floor.
                env['FH_SIM_SPAWN_FLOOR'] = bindings[0]['ros_floor_id']
        with open(folder / 'agent.log', 'ab') as log:
            child = subprocess.Popen(self.command, cwd=str(ROOT), env=env, stdin=subprocess.DEVNULL,
                                     stdout=log, stderr=log, start_new_session=True)
        self.children[slot.robot_id] = child
        self.robot_world[slot.robot_id] = world.id
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.ready_timeout
        try:
            while True:
                if child.poll() is not None:
                    raise RuntimeError(f'MuJoCo agent exited before readiness (code {child.returncode})')
                try:
                    if ready.read_text().strip() == str(child.pid):
                        return
                except OSError:
                    pass
                if loop.time() > deadline:
                    raise RuntimeError('MuJoCo agent readiness unconfirmed (no server connection)')
                await asyncio.sleep(.05)
        except BaseException:
            # Never leave an unready child running; DELETE still confirms absence.
            await self._terminate(slot)
            raise

    async def _terminate(self, slot):
        child = self.children.get(slot.robot_id)
        if child is None:
            return
        group = child.pid  # start_new_session: pgid == pid of our own child
        if child.poll() is None:
            child.send_signal(signal.SIGTERM)
            try:
                await asyncio.wait_for(asyncio.to_thread(child.wait), self.stop_timeout)
            except asyncio.TimeoutError:
                pass
        # Leftover group members (the Node physics child) and a stubborn agent.
        try:
            os.killpg(group, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await asyncio.wait_for(asyncio.to_thread(child.wait), 5)
        loop = asyncio.get_running_loop()
        end = loop.time() + 5
        while _group_alive(group):
            if loop.time() > end:
                self.failure = True
                raise RuntimeError('MuJoCo process group still present after SIGKILL')
            await asyncio.sleep(.05)

    async def stop_agent(self, slot):
        await self._terminate(slot)

    async def remove(self, slot):
        await self._terminate(slot)
        self.children.pop(slot.robot_id, None)
        key = self.robot_world.pop(slot.robot_id, None)
        (self._folder(slot) / 'ready').unlink(missing_ok=True)
        world = self.worlds.get(key) if key is not None else self.world
        if world is not None:  # a killed child leaves its pose; others would hide it after 1 s anyway
            (self.peers_dir(world, slot.org_id) / f'{slot.robot_id}.json').unlink(missing_ok=True)

    async def close_world(self, key=None):
        # key: one world's run; None: every world (manager close or the single-world path).
        if key is None:
            if self.children:
                raise RuntimeError('MuJoCo agents still present')
            self.worlds.clear()
            self.world = None
            for folder in self.terrains.values():
                shutil.rmtree(folder, ignore_errors=True)
            self.terrains.clear()
            return
        if any(self.robot_world.get(rid) == key for rid in self.children):
            raise RuntimeError('MuJoCo agents of this world still present')
        self.worlds.pop(key, None)
        if key in self.terrains:
            shutil.rmtree(self.terrains.pop(key), ignore_errors=True)
        if self.world is not None and self.world.id == key:
            self.world = next(iter(self.worlds.values()), None)


def _group_alive(group):
    """Any non-zombie process in our own process group (by number, /proc only)."""
    for entry in os.listdir('/proc'):
        if not entry.isdigit():
            continue
        try:
            fields = Path('/proc', entry, 'stat').read_text().rsplit(')', 1)[1].split()
        except OSError:
            continue
        if int(fields[2]) == group and fields[0] != 'Z':
            return True
    return False
