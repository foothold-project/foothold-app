"""Serialized lifecycle transitions, one owner/robot and one active world."""
import asyncio
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
import logging
import math
import os
import time
from uuid import UUID

from apps.contracts.models import SimWorldStart

from .launcher import FakeLauncher, NativeLauncher
from .environment import validate_control_environment
from .native_catalogue import WorldValidationError
from .deploy_guard import DeploymentLease, DeploymentGuardError
from .preflight import ResourceGateError

# 서버 중계 쓰기 timeout 180 초보다 길게: 서버가 되돌릴 수 있는 동안 옛 담당 자리를 잡아 둔다.
OWNER_HOLD_SECONDS = 240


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
        self.world = None
        self.spawn_floor_id = None
        self.world_bindings = ()
        self.robots = {}
        # 담당 바꾸기 뒤 서버 commit 전까지 옛 담당의 자리를 잡아 둔다: {robot_id: (옛 담당, 기한)}.
        # 서버가 되돌릴 때 SIM_OWNER_LIMIT 에 막히지 않게 (Codex f2cb2c9d P2). 서버의 같은 바꾸기 되풀이 (확정) 로 푼다.
        self.owner_holds = {}
        # Process-local cancellation receipts; the server DB owns lifetime generations.
        self.removed_generation = {}
        self.closing = self.failed = False
        self.retained_shutdown = False
        self.expires_at = None
        self.deadline = None
        self.starting = None  # read-only listing target while world creation awaits
        self.expiry_task = None
        self.expiring = False
        self.expired = {}  # one completed generation per provisioned slot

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
        return dict(generation=robot.generation, robot_id=slot.robot_id, owner_id=robot.owner, world_id=robot.world,
            simulation=True, state=robot.state, spawn_floor_id=robot.spawn_floor_id, agent_address=f'ws://{self.settings.agent_host}:{slot.port}/phone/ws',
            namespace='' if native else slot.namespace,
            tf_prefix='' if native else slot.namespace.lstrip('/') + '/',
            command_topic='/v2_live/cmd_vel' if native else slot.namespace + '/v2_live/cmd_vel',
            launcher='native-single' if native else getattr(self.launcher, 'label', 'fake'), expires_at=self.expires_at,
            remaining_s=None if self.deadline is None or self.expires_at is None else
                max(0, math.ceil(self.deadline - asyncio.get_running_loop().time())))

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

    async def _world(self, world_id, spawn_floor_id=None, map_bindings=()):
        await self.healthy()
        world_id, spawn_floor_id, key = self.selection(world_id, spawn_floor_id)
        if key not in self.settings.worlds:
            raise SimError('SIM_WORLD_NOT_FOUND', 404)
        if self.world is not None:
            if self.world != world_id or self.spawn_floor_id != spawn_floor_id:
                raise SimError('SIM_WORLD_BUSY')
            return
        world = self.settings.worlds[key]
        if world_id == 'v5_building':
            if self.launcher.real and (len(map_bindings) != 2
                    or {b['ros_floor_id'] for b in map_bindings} != {'l1', 'l2'}):
                raise SimError('SIM_VALIDATION', 400)
            world = replace(world, map_bindings=tuple(map_bindings))
        if world_id == 'warehouse/f1' or (world_id in ('plant_a', 'factory_site/f1') and not self.launcher.real):
            # plant_a · factory_site/f1 on the local MuJoCo backend: the agent's pose and server run.start need
            # these bindings (factory_site 11/28 15:35: without them every robot's location was null).
            world = replace(world, map_bindings=tuple(map_bindings))
        if self.launcher.real and (not world.world_file.is_file() or not world.map_file.is_file()):
            raise SimError('SIM_ASSET_MISSING', 503)
        deadline = asyncio.get_running_loop().time() + self.settings.runtime_seconds
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=self.settings.runtime_seconds)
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
        self.world = world_id
        self.spawn_floor_id, self.world_bindings = spawn_floor_id, world.map_bindings
        self.expires_at = expires_at
        self.deadline = deadline
        self.expiry_task = asyncio.create_task(self._expire_at(deadline))

    async def _expire_at(self, deadline):
        await asyncio.sleep(max(0, deadline - asyncio.get_running_loop().time()))
        async with self.lock:
            self.expiring = True
            try:
                for rid, row in list(self.robots.items()):
                    await self._remove(rid, row.generation)
                    self.expired[rid] = dict(robot_id=rid, generation=row.generation,
                                             owner_id=row.owner, org_id=row.slot.org_id)
                await self.launcher.close_world()
                self.world = self.expires_at = None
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

    async def add(self, world_id, robot_id, owner_id, org_id, agent_token, generation, spawn_floor_id=None, map_bindings=(),
                  vitals=None):
        async with self.lock:
            await self.healthy()
            world_id, spawn_floor_id, _ = self.selection(world_id, spawn_floor_id)
            for value in (robot_id, owner_id, org_id):
                if str(UUID(value)) != value:
                    raise SimError('SIM_IDENTITY_INVALID', 400)
            slot = self.settings.slots.get(robot_id)
            if slot is None or slot.org_id != org_id:
                raise SimError('SIM_SLOT_NOT_FOUND', 404)
            if generation <= self.removed_generation.get(robot_id, 0):
                raise SimError('SIM_GENERATION_STALE')
            existing = self.robots.get(robot_id)
            if existing is not None:
                if existing.generation == generation and existing.owner == owner_id and existing.world == world_id and existing.spawn_floor_id == spawn_floor_id and existing.state not in ('ERROR', 'STOPPING'):
                    return self.describe(existing)
                raise SimError('SIM_SLOT_BUSY')
            if self.owned(owner_id) >= self.settings.max_per_owner:
                raise SimError('SIM_OWNER_LIMIT')
            if self.launcher.real and self.robots:
                raise SimError('SIM_NATIVE_SINGLE_ONLY')
            if len(self.robots) >= self.settings.max_robots:
                raise SimError('SIM_ROBOT_LIMIT')
            if not isinstance(agent_token, str) or not 32 <= len(agent_token) <= 256:
                raise SimError('SIM_CREDENTIAL_INVALID', 400)
            row = Robot(slot, owner_id, world_id, 'STARTING', generation, spawn_floor_id)
            self.starting = row
            try:
                await self._world(world_id, spawn_floor_id, map_bindings)
            finally:
                self.starting = None
            self.expired.pop(robot_id, None)
            self.robots[robot_id] = row
            try:
                await self.launcher.add(slot, {'agent_token': agent_token, 'generation': generation,
                    'spawn_floor_id': spawn_floor_id, 'map_bindings': self.world_bindings, 'vitals': vitals})
            except BaseException:
                row.state = 'ERROR'
                # Retain ownership and capacity until confirmed cleanup; never reuse.
                self.failed = True
                raise
            # The launcher returns only after its readiness check; FakeLauncher has no process.
            row.state = 'RUNNING' if self.launcher.real or self.live else 'PREPARED'
            return self.describe(row)

    async def reassign(self, robot_id, generation, previous_owner, owner):
        """띄운 몸의 담당만 바꾼다 (11/29). 몸 · 세대 · 연결 키 · 월드는 그대로, 서버 DB 가 원본이다.

        서버가 아는 옛 담당 · 세대가 이 기억과 같을 때만 바꾼다. 다르면 아무것도 바꾸지 않는다."""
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
                # 답을 잃은 서버가 같은 바꾸기를 다시 보냈다, 또는 commit 뒤 확정: 이미 그 담당이다 (Codex f3b7e8c4 P1).
                self.owner_holds.pop(robot_id, None)
                return self.describe(row)
            if row.owner != previous_owner or row.state in ('STARTING', 'STOPPING', 'ERROR'):
                raise SimError('SIM_SLOT_BUSY')
            hold = self.live_hold(robot_id)
            if hold == owner:
                # 서버 되돌림: 잡아 둔 옛 담당 자리로 돌아간다. 한도에 막히지 않는다.
                self.owner_holds.pop(robot_id, None)
            else:
                if self.owned(owner) >= self.settings.max_per_owner:
                    raise SimError('SIM_OWNER_LIMIT')
                self.owner_holds[robot_id] = (previous_owner, time.monotonic() + OWNER_HOLD_SECONDS)
            row.owner = owner
            return self.describe(row)

    def live_hold(self, robot_id):
        hold = self.owner_holds.get(robot_id)
        if hold is None or hold[1] <= time.monotonic() or robot_id not in self.robots:
            self.owner_holds.pop(robot_id, None)
            return None
        return hold[0]

    def owned(self, owner):
        """지금 맡은 몸 수 + 되돌림을 위해 잡아 둔 자리 수."""
        held = sum(1 for rid in list(self.owner_holds) if self.live_hold(rid) == owner
                   and self.robots[rid].owner != owner)
        return sum(r.owner == owner for r in self.robots.values()) + held

    async def remove(self, robot_id, generation):
        async with self.lock:
            return await self._remove(robot_id, generation)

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
            self.world = self.expires_at = None
            self._release_deployment_lease()
            if self.expiry_task and self.expiry_task is not asyncio.current_task():
                self.expiry_task.cancel()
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
                if self.expiry_task:
                    self.expiry_task.cancel()
                return dict(prepared=True, slots='error-or-empty', absence=proof)

    async def close(self):
        if self.retained_shutdown:
            if self.expiry_task:
                await asyncio.gather(self.expiry_task, return_exceptions=True)
            # Root independently rechecks absence before stopping the normal pair.
            # Keep all episode objects/evidence; never claim clean release.
            self.deployment_lease.release(False)
            return
        self.closing = True
        if self.expiry_task:
            if not self.expiring:
                self.expiry_task.cancel()
            await asyncio.gather(self.expiry_task, return_exceptions=True)
        errors = []
        for rid in list(self.robots):
            try:
                await self.remove(rid, self.robots[rid].generation)
            except BaseException as error:
                errors.append(error)
        if errors:
            raise RuntimeError('STOP/zero unconfirmed; world retained') from errors[0]
        async with self.lock:
            await self.launcher.close_world()
            self.world = None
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
