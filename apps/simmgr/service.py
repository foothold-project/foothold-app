"""Serialized lifecycle transitions with world-scoped runs.

A run is one started world (world id + spawn floor): its map bindings, its deadline and its expiry task.
Native Gazebo and the fake launcher keep exactly one run (another world is SIM_WORLD_BUSY). A launcher
with multi_world = True (local MuJoCo: one child process per robot) keeps one run per world at once
(팀장 12/02 15:20: 큰 공장 8 대가 떠 있는 동안 빈 공간 · 장애물 · 등록 지도). Robot/owner caps and the
failure latch stay manager-wide."""
import asyncio
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
import logging
import math
import os
import socket
from uuid import UUID

from apps.contracts.models import SIM_SITE_WORLDS, SIM_WORLD_ENVS, SimWorldStart

from .config import Slot
from .launcher import FakeLauncher, NativeLauncher
from .environment import validate_control_environment
from .native_catalogue import WorldValidationError
from .deploy_guard import DeploymentLease, DeploymentGuardError
from .preflight import ResourceGateError

# 계약 SimRobot.remaining_s 의 상한 (apps/contracts/models.py). KEEP 밖 시뮬의 만료는 이것을 넘지 않는다.
NON_KEEP_RUNTIME_MAX = 86400


class SimError(Exception):
    def __init__(self, code, status=409, detail=None):
        self.code, self.status = code, status
        self.detail = detail or {'reason': 'slot_busy' if code == 'SIM_SLOT_BUSY' else 'unknown'}


@dataclass
class Robot:
    slot: object
    owner: str
    world: str
    state: str
    generation: int
    spawn_floor_id: str | None = None
    run: str | None = None  # world key (world id + spawn floor) of the run this robot belongs to
    demo: bool = False  # 관제 · 시나리오 데모 몸: 담당자당 상한 (max_per_owner) 에 세지 않음 (mai 12/03 12:56)
    rehearsal: bool = False  # 시뮬 보기 임시 예행 몸: 담당자당 상한에 세지 않음 · 동시 실행 수 (max_robots) 에는 셈 (팀장 12/03 17:27)


@dataclass
class Run:
    world_id: str
    spawn_floor_id: str | None
    bindings: tuple
    expires_at: datetime | None  # None = 시간 만료 없음 (keep_worlds)
    deadline: float | None
    expiry_task: object = None


class Manager:
    def __init__(self, settings, launcher=None):
        validate_control_environment()
        self.settings = settings
        if launcher is None:
            if settings.real:
                launcher = NativeLauncher(settings)
            elif settings.local_backend == 'mujoco':
                from .mujoco_launcher import MujocoLauncher
                launcher = MujocoLauncher(settings)
            else:
                launcher = FakeLauncher()
        self.launcher = launcher
        if self.launcher.real != settings.real:
            raise ValueError('launcher mode mismatch')
        self.deployment_lease = DeploymentLease(os.environ.get('FH_SIM_DEPLOY_GUARD_DIR'))
        self.lock = asyncio.Lock()
        self.runs = {}  # world key -> Run
        self.robots = {}
        # Process-local cancellation receipts; the server DB owns lifetime generations.
        self.removed_generation = {}
        self.closing = self.failed = False
        self.retained_shutdown = False
        self.starting = None  # read-only listing target while world creation awaits
        self.expiring = False
        self.expired = {}  # one completed generation per provisioned slot

    @property
    def multi_world(self):
        return not self.launcher.real and getattr(self.launcher, 'multi_world', False) is True

    def _sole(self):
        # Single-run view (native, fake, tests): the one run, or the first when several are up.
        return next(iter(self.runs.values()), None)

    @property
    def world(self):
        run = self._sole()
        return None if run is None else run.world_id

    @property
    def spawn_floor_id(self):
        run = self._sole()
        return None if run is None else run.spawn_floor_id

    @property
    def world_bindings(self):
        run = self._sole()
        return () if run is None else run.bindings

    @property
    def expiry_task(self):
        run = self._sole()
        return None if run is None else run.expiry_task

    @expiry_task.setter
    def expiry_task(self, value):
        run = self._sole()
        if run is not None:
            run.expiry_task = value

    @property
    def expires_at(self):
        run = self._sole()
        return None if run is None else run.expires_at

    @expires_at.setter
    def expires_at(self, value):
        for run in self.runs.values():
            run.expires_at = value

    @property
    def deadline(self):
        run = self._sole()
        return None if run is None else run.deadline

    @deadline.setter
    def deadline(self, value):
        for run in self.runs.values():
            run.deadline = value

    async def healthy(self):
        if self.retained_shutdown:
            raise SimError('SIM_RECOVERY_REFUSED')
        if self.launcher.real and await self.launcher.check_health():
            self.failed = True
        if self.closing or self.failed:
            raise SimError('SIM_UNAVAILABLE', 503)

    def describe(self, robot):
        slot = robot.slot
        native = self.launcher.real
        if native and robot.state not in ('STARTING', 'STOPPING') and getattr(self.launcher, 'failure', False):
            robot.state = 'ERROR'
        if self.live and robot.state == 'RUNNING' and not self.launcher.alive(slot):
            robot.state = 'ERROR'  # the agent process exited; never report a dead child as live
        run = self.runs.get(robot.run)
        expires_at, deadline = (None, None) if run is None else (run.expires_at, run.deadline)
        return dict(generation=robot.generation, robot_id=slot.robot_id, owner_id=robot.owner, world_id=robot.world,
            simulation=True, state=robot.state, spawn_floor_id=robot.spawn_floor_id, agent_address=f'ws://{self.settings.agent_host}:{slot.port}/phone/ws',
            namespace='' if native else slot.namespace,
            tf_prefix='' if native else slot.namespace.lstrip('/') + '/',
            command_topic='/v2_live/cmd_vel' if native else slot.namespace + '/v2_live/cmd_vel',
            launcher='native-single' if native else getattr(self.launcher, 'label', 'fake'), expires_at=expires_at,
            remaining_s=None if deadline is None or expires_at is None else
                max(0, math.ceil(deadline - asyncio.get_running_loop().time())))

    @property
    def live(self):
        # Non-native launchers that own real agent processes (local MuJoCo).
        return getattr(self.launcher, 'live', False) is True

    @staticmethod
    def selection(world_id, spawn_floor_id=None):
        try:
            request = SimWorldStart(world_id=world_id, spawn_floor_id=spawn_floor_id)
        except ValueError:
            raise SimError('SIM_VALIDATION', 400) from None
        key = (request.world_id + '/' + request.spawn_floor_id
               if request.spawn_floor_id is not None else request.world_id)
        return request.world_id, request.spawn_floor_id, key

    async def start_world(self, world_id, spawn_floor_id=None):
        async with self.lock:
            return await self._world(world_id, spawn_floor_id)

    def catalogue_world(self, key):
        """The provisioned world, or a launcher's own world for this key (local MuJoCo: a server-written
        terrain spec, mujoco_launcher.terrain_world). None = SIM_WORLD_NOT_FOUND."""
        world = self.settings.worlds.get(key)
        dynamic = getattr(self.launcher, 'terrain_world', None)
        return world if world is not None or dynamic is None else dynamic(key)

    async def _world(self, world_id, spawn_floor_id=None, map_bindings=()):
        await self.healthy()
        world_id, spawn_floor_id, key = self.selection(world_id, spawn_floor_id)
        world = self.catalogue_world(key)
        if world is None:
            raise SimError('SIM_WORLD_NOT_FOUND', 404)
        if key in self.runs:
            return key
        if self.runs and not self.multi_world:
            raise SimError('SIM_WORLD_BUSY')
        if world_id == 'v5_building':
            if self.launcher.real and (len(map_bindings) != 2
                    or {b['ros_floor_id'] for b in map_bindings} != {'l1', 'l2'}):
                raise SimError('SIM_VALIDATION', 400)
            world = replace(world, map_bindings=tuple(map_bindings))
        if world_id == 'warehouse/f1' or (not self.launcher.real and (world_id in ('plant_a', 'factory_site/f1')
                                                       or world_id.partition('/')[0] in SIM_WORLD_ENVS
                                                       or world_id.partition('/')[0] in SIM_SITE_WORLDS)):
            # plant_a · factory_site/f1 on the local MuJoCo backend: the agent's pose and server run.start need
            # these bindings (factory_site 11/28 15:35: without them every robot's location was null).
            world = replace(world, map_bindings=tuple(map_bindings))
        if self.launcher.real and (not world.world_file.is_file() or not world.map_file.is_file()):
            raise SimError('SIM_ASSET_MISSING', 503)
        keep = self.multi_world and world_id.partition('/')[0] in self.settings.keep_worlds
        # 12/06 runtime 상한이 604800 (KEEP 월드 무중단용) 으로 올라도 KEEP 밖 시뮬은 원래 하루 상한으로 돈다.
        # 계약 SimRobot.remaining_s 는 0..86400 이라 그보다 길면 응답 검증이 503 · 목록 전체가 깨진다 (Codex 12/06).
        runtime = min(self.settings.runtime_seconds, NON_KEEP_RUNTIME_MAX)
        deadline = None if keep else asyncio.get_running_loop().time() + runtime
        expires_at = None if keep else datetime.now(timezone.utc) + timedelta(seconds=runtime)
        try:
            self.deployment_lease.acquire()
        except (OSError, RuntimeError) as error:
            stage = error.stage if isinstance(error, DeploymentGuardError) else 'lease_acquire'
            number = error.errno if isinstance(error, (OSError, DeploymentGuardError)) else None
            reason = error.reason if isinstance(error, DeploymentGuardError) else 'unknown'
            logging.getLogger(__name__).warning('simulation admission refused stage=%s errno=%s', stage, number)
            # The exclusive deployment lock rejects before creation; not a
            # failed episode and never a reason to restart the simulator.
            raise SimError('SIM_UNAVAILABLE', 503, {'reason': reason, 'start_not_created': True}) from None
        try:
            await self.launcher.start_world(world)
        except WorldValidationError as error:
            # Only the initial resolver rejection is proven to precede creation.
            # The same check inside a supervisor/child must retain the latch.
            if getattr(self.launcher, 'sim', None) is not None or getattr(self.launcher, 'failed', False):
                self.failed = True
                raise RuntimeError('world validation failed after possible launch') from error
            self.deployment_lease.release(True)
            raise SimError(error.code, 400) from None
        except ResourceGateError:
            # Only the launcher's exact pre-creation resource gates use this
            # exception. No world/agent exists, so there is nothing to latch.
            self.deployment_lease.release(True)
            raise SimError('SIM_UNAVAILABLE', 503,
                           {'reason': 'resources_low', 'start_not_created': True}) from None
        except BaseException:
            self.failed = True
            raise
        run = self.runs[key] = Run(world_id, spawn_floor_id, world.map_bindings, expires_at, deadline)
        if deadline is not None:
            run.expiry_task = asyncio.create_task(self._expire_at(deadline, key))
        return key

    async def _close_run(self, key):
        # Only after every robot of this run is gone. The deployment lease is one per manager:
        # released when the last run closes.
        run = self.runs.get(key)
        if run is None:
            return
        if self.multi_world:
            await self.launcher.close_world(key)
        else:
            await self.launcher.close_world()
        del self.runs[key]
        if run.expiry_task and run.expiry_task is not asyncio.current_task():
            run.expiry_task.cancel()
        if not self.runs:
            self._release_deployment_lease()

    async def _expire_at(self, deadline, key=None):
        await asyncio.sleep(max(0, deadline - asyncio.get_running_loop().time()))
        async with self.lock:
            if key is None:
                key = next(iter(self.runs), None)  # tests drive a single run directly
            self.expiring = True
            try:
                for rid, row in list(self.robots.items()):
                    if row.run != key:
                        continue  # another world's run keeps its own deadline
                    await self._remove(rid, row.generation)
                    self.expired[rid] = dict(robot_id=rid, generation=row.generation,
                                             owner_id=row.owner, org_id=row.slot.org_id)
                if self.multi_world:
                    await self._close_run(key)
                else:
                    # Native/fake: the single world closes even when native cleanup already dropped the run.
                    await self.launcher.close_world()
                    self.runs.pop(key, None)
                    self._release_deployment_lease()
            except Exception:
                # A deadline is not cleanup evidence. Keep ownership and the
                # failure latch exactly as for a failed explicit DELETE.
                self.failed = True
                logging.getLogger(__name__).error('simulation deadline cleanup unconfirmed')
            finally:
                self.expiring = False

    def completions(self, org_id):
        return [{k: v for k, v in row.items() if k != 'org_id'}
                for row in self.expired.values() if row['org_id'] == org_id]

    def available_port(self, preferred=None):
        occupied = {row.slot.port for row in self.robots.values()}
        ports = self.settings.dynamic_ports
        if preferred in ports:
            ports.remove(preferred)
            ports.insert(0, preferred)
        for port in ports:
            if port in occupied:
                continue
            with socket.socket() as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    probe.bind((self.settings.agent_host, port))
                except OSError:
                    continue
            return port
        raise SimError('SIM_ROBOT_LIMIT')

    async def add(self, world_id, robot_id, owner_id, org_id, agent_token, generation, spawn_floor_id=None, map_bindings=(),
                  vitals=None, spawn=None, demo=False, rehearsal=False, objects=()):
        async with self.lock:
            await self.healthy()
            world_id, spawn_floor_id, key = self.selection(world_id, spawn_floor_id)
            for value in (robot_id, owner_id, org_id):
                if str(UUID(value)) != value:
                    raise SimError('SIM_IDENTITY_INVALID', 400)
            slot = self.settings.slots.get(robot_id)
            if ((slot is None and (self.settings.dynamic_org != org_id or UUID(robot_id).version != 4))
                    or (slot is not None and slot.org_id != org_id)):
                raise SimError('SIM_SLOT_NOT_FOUND', 404)
            if generation <= self.removed_generation.get(robot_id, 0):
                raise SimError('SIM_GENERATION_STALE')
            existing = self.robots.get(robot_id)
            if existing is not None:
                if existing.generation == generation and existing.owner == owner_id and existing.world == world_id and existing.spawn_floor_id == spawn_floor_id and existing.state not in ('ERROR', 'STOPPING'):
                    return self.describe(existing)
                raise SimError('SIM_SLOT_BUSY')
            if not demo and not rehearsal and self.owned(owner_id) >= self.settings.max_per_owner:
                raise SimError('SIM_OWNER_LIMIT')
            if self.launcher.real and self.robots:
                raise SimError('SIM_NATIVE_SINGLE_ONLY')
            if len(self.robots) >= self.settings.max_robots:
                raise SimError('SIM_ROBOT_LIMIT')
            if not isinstance(agent_token, str) or not 32 <= len(agent_token) <= 256:
                raise SimError('SIM_CREDENTIAL_INVALID', 400)
            if spawn is not None:
                # Requested start point: checked before any row/process, so a refusal never latches the manager.
                check = getattr(self.launcher, 'check_spawn', None)
                if check is None:
                    raise SimError('SIM_SPAWN_UNSUPPORTED')
                world = self.catalogue_world(key)
                if world is None:
                    raise SimError('SIM_WORLD_NOT_FOUND', 404)
                try:
                    check(world, spawn)
                except WorldValidationError as error:
                    raise SimError(error.code, 400) from None
                spawn = [float(v) for v in spawn]
            if slot is None:
                slot = Slot(robot_id, org_id, '/nonexistent/key', '/nonexistent/replay', self.available_port())
            elif self.settings.dynamic_org == org_id:
                slot = replace(slot, port=self.available_port(slot.port))
            row = Robot(slot, owner_id, world_id, 'STARTING', generation, spawn_floor_id, key, demo=bool(demo), rehearsal=bool(rehearsal))
            self.starting = row
            try:
                await self._world(world_id, spawn_floor_id, map_bindings)
            finally:
                self.starting = None
            self.expired.pop(robot_id, None)
            self.robots[robot_id] = row
            try:
                await self.launcher.add(slot, {'agent_token': agent_token, 'generation': generation,
                    'spawn_floor_id': spawn_floor_id, 'map_bindings': self.runs[key].bindings, 'vitals': vitals,
                    'spawn_xyyaw': spawn, 'world_key': key, 'objects': list(objects)})
            except BaseException:
                row.state = 'ERROR'
                # Retain ownership and capacity until confirmed cleanup; never reuse.
                self.failed = True
                raise
            # The launcher returns only after its readiness check; FakeLauncher has no process.
            row.state = 'RUNNING' if self.launcher.real or self.live else 'PREPARED'
            return self.describe(row)

    async def set_demo(self, robot_id, generation, demo):
        """띄운 몸의 데모 여부 (서버 PATCH /robots demo 뒤). 세대가 다르면 거절, 몸 · 담당은 그대로."""
        async with self.lock:
            row = self.robots.get(robot_id)
            if row is None:
                raise SimError('SIM_SLOT_NOT_FOUND', 404)
            if row.generation != generation:
                raise SimError('SIM_GENERATION_MISMATCH')
            row.demo = bool(demo)
            return self.describe(row)

    def owned(self, owner):
        """담당자가 「시뮬 로봇 만들기」 로 띄운 몸 수. 데모 몸 · 임시 예행 몸은 세지 않는다."""
        return sum(r.owner == owner and not r.demo and not r.rehearsal for r in self.robots.values())

    async def reassign(self, robot_id, generation, previous_owner, owner, *, restore=False):
        """띄운 몸의 담당만 바꾼다 (11/29). 몸 · 세대 · 연결 키 · 월드는 그대로, 서버 DB 가 원본이다.

        서버가 아는 옛 담당 · 세대가 이 기억과 같을 때만 바꾼다. 다르면 아무것도 바꾸지 않는다.
        restore: 서버 DB 쓰기가 실패해 직전 바꾸기를 되돌린다. 지금 담당이 previous_owner (서버가 방금 넣은 담당)
        일 때만, 한 사람 대수 한도 없이 owner 로 돌린다. 되돌림이 한도에 막혀 두 곳이 어긋나지 않게 한다."""
        async with self.lock:
            await self.healthy()
            for value in (robot_id, previous_owner, owner):
                try:
                    canonical = str(UUID(value)) == value
                except ValueError:
                    canonical = False
                if not canonical:
                    raise SimError('SIM_IDENTITY_INVALID', 400)
            row = self.robots.get(robot_id)
            if row is None:
                raise SimError('SIM_SLOT_NOT_FOUND', 404)
            if row.generation != generation:
                raise SimError('SIM_GENERATION_MISMATCH')
            if row.owner == owner and row.state not in ('STARTING', 'STOPPING', 'ERROR'):
                # 답을 잃은 서버가 같은 바꾸기 (또는 되돌림) 를 다시 보냈다: 이미 그 담당이다 (Codex f3b7e8c4 P1).
                return self.describe(row)
            if row.owner != previous_owner or row.state in ('STARTING', 'STOPPING', 'ERROR'):
                raise SimError('SIM_SLOT_BUSY')
            if (not restore and owner != row.owner and not row.demo
                    and self.owned(owner) >= self.settings.max_per_owner):
                raise SimError('SIM_OWNER_LIMIT')
            row.owner = owner
            return self.describe(row)

    async def remove(self, robot_id, generation):
        async with self.lock:
            row = self.robots.get(robot_id)
            absent = await self._remove(robot_id, generation)
            if (not absent and self.multi_world and row is not None and not self.failed
                    and not any(r.run == row.run for r in self.robots.values())):
                # The last robot of a world left: close that run so its deadline never fires on a later robot.
                await self._close_run(row.run)
            return absent

    async def _remove(self, robot_id, generation):
        if self.retained_shutdown:
            raise SimError('SIM_RECOVERY_REFUSED')
        self.removed_generation[robot_id] = max(generation, self.removed_generation.get(robot_id, 0))
        row = self.robots.get(robot_id)
        if row is None:
            return True  # cancellation receipt also fences late POST delivery
        if generation != row.generation:
            raise SimError('SIM_GENERATION_MISMATCH')
        row.state = 'STOPPING'
        try:
            await self.launcher.stop_agent(row.slot)
            await self.launcher.remove(row.slot)
        except BaseException:
            row.state = 'ERROR'
            self.failed = True
            raise
        del self.robots[robot_id]
        if self.launcher.real:
            # Only a fully verified native cleanup clears the episode failure;
            # a deadline, failed ACK or absent manager row is not that proof.
            if not getattr(self.launcher, 'failure', False):
                self.failed = False
            run = self.runs.pop(row.run, None)
            self._release_deployment_lease()
            if run and run.expiry_task and run.expiry_task is not asyncio.current_task():
                run.expiry_task.cancel()
        elif self.live and not getattr(self.launcher, 'failure', False):
            # The launcher reaped the agent and proved its process group empty.
            self.failed = False
        return False

    def _release_deployment_lease(self):
        clean = not self.failed and not getattr(self.launcher, 'failure', False)
        self.deployment_lease.release(clean)

    async def prepare_retained_shutdown(self):
        from .recovery import local_absence
        async with self.lock:
            directory = self.deployment_lease.directory
            if (directory is None or not (directory / 'state/unproven').is_file()
                    or (self.closing and not self.retained_shutdown)
                    or self.starting is not None or self.expiring
                    or any(row.state != 'ERROR' for row in self.robots.values())):
                raise SimError('SIM_RECOVERY_REFUSED')
            # The watcher also owns cleanup independently of HTTP. Drain any
            # in-flight lifecycle operation, then freeze it before the proof.
            async with getattr(self.launcher, 'lifecycle_lock', asyncio.Lock()):
                proof = local_absence()
                # No await between proof and admission closure.
                self.closing = self.retained_shutdown = True
                self.failed = True
                self.launcher._watching = False
                for run in self.runs.values():
                    if run.expiry_task:
                        run.expiry_task.cancel()
                return dict(prepared=True, slots='error-or-empty', absence=proof)

    async def close(self):
        tasks = [run.expiry_task for run in self.runs.values() if run.expiry_task]
        if self.retained_shutdown:
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            # Root independently rechecks absence before stopping the normal pair.
            # Keep all episode objects/evidence; never claim clean release.
            self.deployment_lease.release(False)
            return
        self.closing = True
        if tasks:
            if not self.expiring:
                for task in tasks:
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        errors = []
        for rid in list(self.robots):
            try:
                await self.remove(rid, self.robots[rid].generation)
            except BaseException as error:
                errors.append(error)
        if errors:
            raise RuntimeError('STOP/zero unconfirmed; world retained') from errors[0]
        async with self.lock:
            await self.launcher.close_world()  # every remaining run (MuJoCo: all worlds) at once
            self.runs.clear()
            self._release_deployment_lease()

    async def listing(self, org_id):
        # Never wait behind native startup or STOP/zero/world cleanup. The
        # event-loop snapshot below has no awaits, so transitions cannot split it.
        # Health polling stays serialized when idle; polling an intentional exit
        # during cleanup would incorrectly latch a failed episode.
        if not self.retained_shutdown and not self.lock.locked():
            async with self.lock:
                if self.launcher.real:
                    await self.launcher.check_health()
        rows = list(self.robots.values())
        if self.starting is not None:
            rows.append(self.starting)
        return [self.describe(row) for row in rows if row.slot.org_id == org_id]
