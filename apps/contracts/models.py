"""Pydantic v2 source for FH-SPEC-05 §§1, 2, 3, 5, 6, 7, 8."""
from datetime import date, timedelta, timezone
import base64
import binascii
import math
import struct
import unicodedata
from typing import Annotated, Any, Literal, get_args
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator, AwareDatetime, BaseModel, ConfigDict, Field, JsonValue, StrictBool, StrictFloat, StrictInt, StrictStr, TypeAdapter, ValidationError, create_model, field_validator, model_validator
from .server_drive import ALLOWED as SERVER_DRIVE_ALLOWED, MAX_TURN_RATE
from .teleop import SIM_CEILING, sim_box, within_sim_ceiling
from .messages import DEMO_INCIDENT_CODES, MESSAGE_PARAMS, PARAM_TYPES
from .mapping_sources import DEFAULT_MAPPING_SOURCE, DEFAULT_FINAL_SOURCE, DEFAULT_ODOM_SOURCE, MappingSource, LiveMappingSource, FinalMappingSource, mapping_adapter

UTCDateTime = Annotated[AwareDatetime, AfterValidator(lambda value: value.astimezone(timezone.utc))]
# 걷기 모드 이름 (#525). 로봇 기본 걷기 (RobotSummary.default_gait) 와 실시간 gait 명령이 같은 목록을 쓴다.
GaitName = Literal['classic', 'sport', 'start', 'ame2']


def omitted(**constraints):
    # Missing PATCH fields are omitted with exclude_unset; supplied null is invalid.
    return Field(default=None, json_schema_extra=lambda schema: schema.pop('default', None), **constraints)

# 422: simulated map snapshots can only target server-provisioned simulation robots.
SIM_MAP_REQUIRES_SIM_ROBOT = 'SIM_MAP_REQUIRES_SIM_ROBOT'
SIM_SCENARIO_NO_ASSIGN = 'SIM_SCENARIO_NO_ASSIGN'
SCENARIO_MIXED_PURPOSE = 'SCENARIO_MIXED_PURPOSE'
# 409: demo is a simulation robot role; real robots stay demo=false.
DEMO_REQUIRES_SIMULATION = 'DEMO_REQUIRES_SIMULATION'

SitePurpose = Literal['SIM', 'REAL']

Role = Literal['ORG_ADMIN', 'OPERATOR']
Category = Literal['RUN', 'ROUTE', 'LINK', 'LEASE', 'APPROVAL', 'SAFETY', 'ACCOUNT']
SafetyReason = Literal['OUTPUT_STALLED', 'NEED_NEUTRAL', 'INPUT_GAP']   # INPUT_GAP = 시뮬 상태 끊김 동안 0 · 누른 입력은 그대로 · 다시 붙으면 이어 감(12/05)
# Why the current STOP latch was first set, folded by the server from the agent's
# lock cause name (AgentState.latch_cause). Display only: no lock or unlock
# decision reads it. null: not latched, not reported (old agent) or stale state.
LatchReason = Literal['BOOT', 'USER_STOP', 'FALL', 'LINK_LOST', 'DEVICE_FAULT', 'POLICY', 'LEASE_END', 'OTHER']
# Agent-local field approval gate. CLOSED: a STOP is not forwarded to the robot,
# so latched with zero applied does not mean a stop was output. null: no gate or unknown.
FieldGate = Literal['OPEN', 'CLOSED']
# 현장 관문이 닫힌 까닭 묶음 (에이전트 field_gate_cause 를 서버가 고정 목록으로 바꾼 값 · 화면 문구 고르기용).
# BODY_LINK: Go2 본체가 말이 없음 (DDS serial 끊김 · 기체 확인 실패) · IDENTITY: 다른 기체로 읽히거나 기체 확인 전
# APPROVAL_OFF: 현장 승인 없음 · 거둠 · APPROVAL_EXPIRED: 만료 · APPROVAL_PENDING: 승인 받고 출력 만드는 중
# PREFLIGHT: 사전 점검 전 · NIC: 로봇 쪽 네트워크 카드 · SESSION: 로봇 컴퓨터와 서버 연결 바뀜 · OTHER: 모르는 이름
FieldGateReason = Literal['BODY_LINK', 'IDENTITY', 'APPROVAL_OFF', 'APPROVAL_EXPIRED', 'APPROVAL_PENDING',
                          'PREFLIGHT', 'NIC', 'SESSION', 'OTHER']
# 사건 RUN_HANDBACK 의 data.reason (mai 18:16): 사람 lease 가 돌고 있는 임무 (RUN) 몫으로 넘어간 까닭. lease_log
# end_reason 도 같은 값. manual = 사람이 놓기 (돌려주기) 단추 · hidden = 탭 숨김 · disconnect = 화면 연결 끊김 ·
# heartbeat = 15 s 심장 박동 없음 · period_end = 요청한 기간 (H1 · TODAY) 끝. manual 밖은 message_code
# RUN_HANDBACK_AUTO (period_end 는 RUN_HANDBACK_PERIOD_END).
RunHandbackReason = Literal['manual', 'hidden', 'disconnect', 'heartbeat', 'period_end']
RunStatus = Literal['QUEUED', 'PREPARING', 'MOVING', 'AT_WAYPOINT', 'PERFORMING',
                    'WAIT_CONFIRM', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELED']
# Read compatibility only: new direct reports must use RunStatus.
RunRecordStatus = RunStatus | Literal['ABORTED']
RunWaitReason = Literal['LINK_LOST', 'STOPPED_BY_USER', 'RECORDING_UNAVAILABLE', 'SIM_SELF_STOP']
RunFailCode = Literal['NAV_GOAL_REJECTED', 'NAV_ROUTE_FAILED', 'NAV_TIMEOUT', 'LOCALIZATION_LOST',
                      'BATTERY_LOW', 'DEVICE_MISSING', 'OPERATOR_ABORT', 'PAUSE_TIMEOUT',
                      'FLOOR_TRANSITION_FAILED', 'NAV_UNAVAILABLE', 'MAP_VERSION_MISMATCH',
                      'FLOOR_TRANSITION_UNSUPPORTED', 'PLAN_UNAVAILABLE', 'RECORDING_REJECTED',
                      'OPERATOR_RETURN']
RunRejectCode = Literal['NOT_CONTROLLER', 'FORBIDDEN', 'RUN_ACTIVE', 'RUN_CONFLICT',
                        'RUN_NOT_FOUND', 'RUN_STATE_CONFLICT', 'RUN_OWNER_MISMATCH',
                        'RESUME_REJECTED', 'UNSUPPORTED_OPERATION', 'RECORDING_UNAVAILABLE',
                        'NAV_UNAVAILABLE', 'MAP_VERSION_MISMATCH',
                        'FLOOR_TRANSITION_UNSUPPORTED', 'PLAN_UNAVAILABLE']


class Contract(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False,
                              json_schema_serialization_defaults_required=True)

    @model_validator(mode='before')
    @classmethod
    def reject_nul(cls, value):
        def visit(item, depth=0):
            if depth > 64:
                raise ValueError('JSON nesting exceeds 64')
            if isinstance(item, str):
                item.encode('utf-8')  # PostgreSQL UTF8 cannot store lone surrogates.
                if '\x00' in item:
                    raise ValueError('NUL is not allowed')
            if isinstance(item, dict):
                for key, child in item.items():
                    visit(key, depth + 1)
                    visit(child, depth + 1)
            elif isinstance(item, (list, tuple)):
                for child in item:
                    visit(child, depth + 1)
        visit(value)
        return value


def optional_response_fields(*names):
    # Keep existing response defaults required; only additive fields are optional
    # so clients compiled against the previous contract remain valid.
    def adjust(schema):
        schema['required'] = [key for key in schema.get('required', []) if key not in names]
    return adjust


class ErrorBody(Contract):
    code: str
    message: str
    detail: dict[str, Any] = Field(default_factory=dict)


class ApiError(Contract):
    error: ErrorBody


class LoginRequest(Contract):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=1024)
    client: Literal['web', 'app'] = 'web'
    device_label: str = Field(default='', max_length=128)


class User(Contract):
    id: UUID
    username: str
    display_name: str
    role: Role
    lease_site: Literal['factory', 'tunnel', 'overseas'] | None = Field(
        default=None, exclude_if=lambda value: value is None)
    locked: bool
    robot_ids: list[UUID]
    created_at: UTCDateTime


class UserListItem(User):
    # GET /users 목록 한 줄. 설정 사용자 표 「마지막 접속」 이 사람마다 세션 목록을 다 받지 않게 한다 (PC 앱 12/02 A4).
    last_seen_at: UTCDateTime | None = Field(description='그 사람 세션 가운데 가장 늦은 last_seen_at (끝난 세션 포함, 없으면 null).')


class Me(User):
    # GET/PATCH /me only. Other users' lists never carry personal alert choices.
    notify_prefs: dict[str, bool] = Field(default_factory=dict)


class LoginResponse(User):
    csrf_token: str | None = None
    access_token: str | None = None
    refresh_token: str | None = None


class RefreshRequest(Contract):
    refresh_token: str = Field(min_length=1, max_length=256)


class TokenResponse(Contract):
    access_token: str
    refresh_token: str


class SessionFeatures(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('measure_vy', 'demo'))
    # voice: 이 서버에서 POST /robots/{id}/voice 를 쓸 수 있다 (STT 패키지 · 모델 파일이 이 서버에 있음).
    # false 면 화면은 말하기 단추를 숨긴다. 필드가 없는 옛 서버도 false 로 본다.
    voice: bool
    # measure_vy: 이 서버가 측정 고정 옆 속도 (server_drive.MEASURE · vy ±0.10 · ±0.15 m/s) 를 총괄에게만 실기로 보낸다.
    # 총괄이 아닌 사람이 보내면 표 밖 입력과 같이 STOP + 400 SERVER_DRIVE_COMMAND. 필드가 없는 옛 서버는 false 로 본다.
    measure_vy: bool = False
    # demo: 채용 데모 서버 (FH_DEMO_MODE=1). 화면은 띠 · 가이드를 그린다. 운영 서버는 이 칸을 싣지 않는다.
    demo: bool = Field(default=False, exclude_if=lambda value: not value)


class DemoInfo(Contract):
    # GET /api/v1/demo (데모 서버에만 있음, 인증 없음). reset_at: 마지막 초기화 뒤 첫 「데모 시작」 + period_s, 아직 없으면 null.
    demo: bool
    reset_at: UTCDateTime | None = None
    period_s: int


class SessionInfo(Contract):
    client: Literal['web', 'app']
    csrf_token: str | None
    features: SessionFeatures


class MePatch(Contract):
    display_name: str = omitted(min_length=1, max_length=128)
    notify_prefs: dict[str, StrictBool] = omitted(max_length=30)


class PushConfig(Contract):
    public_key: str | None


class PushUnsubscribe(Contract):
    endpoint: str = Field(min_length=1, max_length=1024)


class PushSubscriptionKeys(Contract):
    auth: str = Field(pattern=r'^[A-Za-z0-9_-]{22}$')
    p256dh: str = Field(pattern=r'^[A-Za-z0-9_-]{87}$')


class PushSubscribe(PushUnsubscribe):
    keys: PushSubscriptionKeys
    expirationTime: StrictInt | None = Field(default=None, ge=0, le=2**53 - 1)


class PasswordChange(Contract):
    current_password: str = Field(min_length=1, max_length=1024)
    new_password: str = Field(min_length=1, max_length=1024)


class UserCreate(Contract):
    username: str = Field(min_length=1, max_length=128)
    display_name: str = Field(min_length=1, max_length=128)
    role: Role
    temp_password: str = Field(min_length=1, max_length=1024)


class UserPatch(Contract):
    display_name: str = omitted(min_length=1, max_length=128)
    role: Role = omitted()
    locked: bool = omitted()


class UserPasswordReset(Contract):
    # 총괄이 남의 임시 비밀번호를 다시 정한다. 규칙은 UserCreate.temp_password 와 같다 (화면이 만들어 한 번만 보인다).
    temp_password: str = Field(min_length=1, max_length=1024)


class Session(Contract):
    id: UUID
    client: Literal['web', 'app']
    device_label: str
    created_at: UTCDateTime
    last_seen_at: UTCDateTime
    expires_at: UTCDateTime
    revoked_at: UTCDateTime | None


class Person(Contract):
    id: UUID
    display_name: str


# 배터리 남은 분 (11/28): 정수 분, 모르면 null. 표시용이라 틀린 값은 null 로 바꾸고 상태 프레임은 버리지 않는다.
# 실기는 모형이 없어 null, 시뮬은 남은 에너지 ÷ 최근 평균 전력 (apps/simagent/vitals.mjs).
MinutesLeft = Annotated[
    Annotated[int, Field(ge=0, le=1440, strict=True)] | None,
    BeforeValidator(lambda v: v if type(v) is int and 0 <= v <= 1440 else None),
]


class Battery(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('minutes_left'))
    soc: float = Field(ge=0, le=100)
    updated_at: UTCDateTime
    minutes_left: MinutesLeft = None


# Sim worlds whose observations carry a floor context; the only world-to-floor table.
SIM_WORLD_FLOORS = {'v5_building': ('l1', 'l2'), 'plant_a': ('l1', 'l2', 'l3'), 'warehouse': ('f1',), 'factory_site': ('f1',),
                    'sim_empty': ('f1',), 'sim_obstacles': ('f1',), 'terrain_course': ('f1',),
                    'obstacle_arena': ('f1',), 'collapsed_house_v2': ('f1',), **{world: ('f1',) for world in (
                        'site_factory_f2', 'site_factory_roof', 'site_tunnel_a', 'site_tunnel_b',
                        'site_overseas_ground', 'site_overseas_pipes')}}
# Field-map worlds (owner-0124 sim-worlds-0451): one MuJoCo world per approved field map, same world metres.
SIM_SITE_WORLDS = ('site_factory_f2', 'site_factory_roof', 'site_tunnel_a', 'site_tunnel_b',
                   'site_overseas_ground', 'site_overseas_pipes')
# Environment worlds (app-design 11/30 chip): everything else is a site world. No stairs or steps.
# terrain_course (지형 코스): 학습 지형 판을 걸어 보는 시험 자리, 임무 배정 공간이 아님 (팀장 12/02 12:42 장애물 경기장과 같은 성격).
# obstacle_arena (장애물 경기장): 「장애물」 칩이 고르는 세계 (팀장 12/03 12:07 · 같은 env 면 웹이 이것을 먼저 씀).
# collapsed_house_v2 (무너진 집): 「장애물」 칩의 두 번째 지도 (팀장 12/05 18:11 「무너진 집 시뮬 · 근무조 고정」 · 품질은 나중).
SIM_WORLD_ENVS = {'sim_empty': 'empty', 'sim_obstacles': 'obstacles', 'obstacle_arena': 'obstacles',
                  'collapsed_house_v2': 'obstacles', 'terrain_course': 'course'}


class FloorContext(Contract):
    """Observation identity; compare the entire token before using asynchronous map results.

    This context never grants control or changes STOP/deadman gates. Positions are
    absent during transit/unknown and when the approved grid binding is invalid.
    """
    robot_id: UUID
    generation: int = Field(ge=1, strict=True)
    run_id: str = Field(min_length=1, max_length=128)
    epoch: int = Field(ge=0, strict=True)
    floor_rev: int = Field(ge=0, strict=True)
    world_id: Literal['v5_building', 'plant_a', 'warehouse', 'factory_site', 'sim_empty', 'sim_obstacles', 'terrain_course', 'obstacle_arena',
                      'site_factory_f2', 'site_factory_roof', 'site_tunnel_a', 'site_tunnel_b', 'site_overseas_ground', 'site_overseas_pipes',
                      'collapsed_house_v2']
    building_id: UUID
    spawn_floor_id: Literal['l1', 'l2', 'l3', 'f1']
    current_floor_id: Literal['l1', 'l2', 'l3', 'f1'] | None
    floor_id: UUID | None
    map_version_id: UUID | None
    sha256: str | None = Field(pattern=r'^[0-9a-f]{64}$')
    source_pgm_sha256: str | None = Field(pattern=r'^[0-9a-f]{64}$')
    source: Literal['gt_geometry']
    floor_state: Literal['on_floor', 'transit', 'unknown']
    reason: str = Field(min_length=1, max_length=128)
    confirmed_sim_t: float | None

    @model_validator(mode='after')
    def coherent_floor(self):
        floors = SIM_WORLD_FLOORS[self.world_id]
        if self.spawn_floor_id not in floors or self.current_floor_id not in (*floors, None):
            raise ValueError('floor does not belong to world')
        if self.world_id == 'warehouse' and (self.current_floor_id != 'f1' or self.floor_state != 'on_floor'):
            raise ValueError('static world has one fixed floor')
        if (self.floor_state == 'on_floor') != (self.current_floor_id is not None):
            raise ValueError('current_floor_id is present exactly when on_floor')
        ready = self.map_version_id is not None
        if ready != (self.floor_id is not None) or ready != (self.sha256 is not None) or ready != (self.source_pgm_sha256 is not None):
            raise ValueError('grid identity must be complete or absent')
        if ready and (self.floor_state != 'on_floor' or self.confirmed_sim_t is None):
            raise ValueError('grid identity requires a confirmed floor')
        return self


class Location(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('floor_context'))
    floor_context: FloorContext | None = None
    floor_id: UUID | None
    map_version_id: UUID | None
    x: float | None
    y: float | None
    yaw: float | None
    confidence: Annotated[float, Field(ge=0, le=1)] | None
    updated_at: UTCDateTime


# 조종권 단추 (팀장 11/29 05:24 D11). 서버가 보는 사람마다 정해 주고, 화면은 정책을 계산하지 않는다.
# none: 누를 것 없음 (담당자 본인 · 지금 쥔 사람 · 비어 있는 로봇의 총괄은 바로 조종)
# take: 총괄 · 아무도 안 잡은 로봇 (결정 81), 또는 같은 사람이 다른 기기에서 쥠 (11/29 20:39, 모든 역할) → 확인 창
#   (holder.client_kind) 뒤 lease.take handover:true
# request: 남의 로봇 → lease.request (담당자가 아니라 언제나 총괄에게 · 팀장 11/29 18:04 A4. 30 초 안 답 없으면 거절)
# cancel: 내 요청이 기다리는 중 → lease.cancel
# recall: 총괄, 다른 사람이 쥠 → lease.recall (0 입력 · STOP 확인 뒤 총괄에게)
# return: 총괄이 회수해 쥔 중 → lease.return (원래 쥔 사람에게, 없으면 비움)
LeaseAction = Literal['none', 'take', 'request', 'cancel', 'recall', 'return']


class Lease(Contract):
    holder_type: Literal['USER', 'RUN']
    user: Person | None
    since: UTCDateTime
    driving: bool = Field(default=False, description='조종권 보유자의 움직이는 조종 입력 (0 이 아닌 cmd) 이 2 초 안에 서버를 지났으면 true. '
                          '조종권만 쥔 채 입력이 없거나 0 입력뿐이면 false. 폰 직결처럼 서버를 지나지 않는 조종은 늘 false')


class Progress(Contract):
    done: int = Field(ge=0)
    total: int = Field(ge=0)


class CurrentRun(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('assignment_id', 'scenario_version_id', 'scenario_id', 'scenario_version'))
    id: UUID
    status: RunRecordStatus
    scenario_name: str
    progress: Progress
    # 같은 이름의 배정이 여럿일 때 웹이 이름 대신 id 로 배정 · 시나리오 판을 찾게 한다.
    # 에이전트 보고 실행이 서버 DB 실행과 다르면 None.
    assignment_id: UUID | None = None
    scenario_version_id: UUID | None = None
    # 그 판의 경유점은 GET /scenarios/{scenario_id}?version={scenario_version} 로 읽는다.
    scenario_id: UUID | None = None
    scenario_version: int | None = None
    # 인계 · 복귀 실행 (조정 12/04 04:30): 남은 지점을 복귀 (OPERATOR_RETURN) 로 넘기고 충전 자리로 가는 중이면 true.
    # 화면은 「임무 중」 이 아니라 「복귀 중」 으로 그리고, progress.done 은 그때 넘긴 지점을 세지 않는다. 아니면 칸 없음.
    returning: bool | None = Field(default=None, strict=True, exclude_if=lambda v: v is None)


class DeviceStatusCode(Contract):
    raw: int = Field(strict=True, ge=0, le=0xFFFFFFFF)
    level: Literal['OK', 'ACCEPTED', 'ERROR']
    # REMOTE_MOTION_STATE: 리모컨이 순정 모드(Classic 등)로 움직이는 중 (#511·#512 에이전트가 보냄)
    reason: Literal['EXPLICIT_SERVER_ALLOWLIST', 'REMOTE_MOTION_STATE'] | None


class UnlockAxis(Contract):
    axis: Literal['vx', 'vy', 'vz', 'wz', 'gyro_x', 'gyro_y', 'gyro_z',
                  'joint_0', 'joint_1', 'joint_2', 'joint_3', 'joint_4', 'joint_5',
                  'joint_6', 'joint_7', 'joint_8', 'joint_9', 'joint_10', 'joint_11']
    value: float
    limit: float = Field(gt=0)
    unit: Literal['m/s', 'rad/s']


class UnlockRefused(Contract):
    reason: Literal['LEASE_UNCONFIRMED', 'LEASE_MISMATCH', 'INVALID_GENERATION',
                    'OUTPUT_HELD', 'NO_CONTROLLER', 'NOT_LATCHED', 'GENERATION_MISMATCH',
                    'RESET_PENDING', 'RESUME_PENDING', 'STOP_UNCONFIRMED', 'STATE_UNSEEN',
                    'STATE_STALE', 'STATE_RESETTING', 'POLICY_NOT_RUNNING', 'SIM_BUSY', 'STILL_MOVING']
    at: UTCDateTime
    axes: list[UnlockAxis] = Field(max_length=19)


class Device(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('status_code'))
    key: str
    kind: Literal['CAMERA_RGB', 'CAMERA_DEPTH', 'LIDAR', 'BATTERY', 'OTHER']
    label: str
    state: Literal['OK', 'MISSING', 'ERROR']
    status_code: DeviceStatusCode | None = Field(default=None, exclude_if=lambda value: value is None)


class StopRequest(Contract):
    request_id: UUID


# START · AME-2 저수준 제어 중 누를 수 있는 동작 (팀장 11/26 08:01 · 동작표 action-table-1126).
# 팀장 12/01 00:09 · 00:35: 앱 일곱 동작 (앉기 · 일어서기 · 엎드리기 · 기지개 · 악수 · 하트 · 인사) 은 어떤 모드에서도 된다.
# 일어서기 StandUp 은 실행기 L2+A (서 있으면 에이전트가 키 없이 끝낸다).
LowlevelGestureAction = Literal['Stretch', 'Hello', 'Heart', 'Greet']
LowlevelAction = Literal['Sit', 'RiseSit', 'StandUp', 'StandDown', LowlevelGestureAction, 'Damp']

# 음성 명령 (A6 · 11/29 mai 결정: 서버 안 STT, 소리는 밖으로 나가지 않는다).
# POST /api/v1/robots/{id}/voice 에 녹음 조각을 그대로 올린다 (Content-Type audio/webm · audio/ogg · audio/wav ·
#   audio/mp4, 512 KB · 10 초까지). 인증 · CSRF · 권한은 STOP 과 같다 (ROBOT_STOP).
# 서버가 글로 바꾸고 (faster-whisper, 이 서버 안 CPU) 정해진 낱말로만 명령을 낸다. 모르는 말은 command null 과 들린 글.
# 정지 (멈춰 · 정지 · 스톱 · 그만) 는 서버가 그 자리에서 STOP 길로 건다 (조종권 없이 · stop_delivered 는 StopAccepted.delivered 뜻).
# 그 밖은 서버가 로봇에 보내지 않는다. 화면이 지금 쓰는 길 그대로 보낸다 (조종권 · 잠김 · 멈춤 관문을 그대로 탄다):
#   drive: 화면 cmd 흐름에 axes (시뮬 SI vx · vy · wz) 를 duration_s 동안 넣고 0 으로 돌린다. 막대 · 키를 쥔 것과 같다.
#   run_op: 지금 run 에 ScreenRunControl (resume · return).
#   posture: ScreenPosture (엎드려 lie_down = stand_down · 일어나 = stand_up). 앉아 sit 은 posture 없음: 화면 「앉기」 단추 (ScreenAction Sit) 길.
#   action: ScreenAction (기지개 · 악수 · 하트 · 인사). 단추와 같은 이름과 관문을 쓴다.
#   status (상태 알려줘, 11/30 mai 11:58): 몸에 닿는 칸 없음 (drive · run_op · posture 모두 null). 말로 지금 상태만 알린다.
# 화면은 STOP · 새 말 · 손 입력이 오면 남은 drive 를 버린다.
# pair_qr (QR 등록, 팀장 18:59 · OWNER-1859): 몸에 닿는 칸 없음. 로봇 마이크로 들으면 에이전트가 QR 읽기 대기를 켠다
#   (AgentState.qr_wait). 앱 마이크 /voice 로 들으면 결과만 돌려준다 (로봇에 보내는 길 없음).
#   대기만 켠다: 로봇은 QR 을 읽지 않는다 (reviewer 20:58). QR 은 앱의 로봇 추가 화면에서 읽는다 (6e0fd39c). 답 소리는 refused, 문구는 로봇 추가 화면으로 보낸다.
VoiceAction = LowlevelGestureAction
VOICE_ACTIONS = get_args(VoiceAction)
VoiceBodyCommand = Literal['forward', 'back', 'left', 'right', 'turn_left', 'turn_right', 'turn_around',
                           'resume', 'return', 'sit', 'stand', 'lie_down', 'go_to', 'follow', VoiceAction]
VoiceCommand = Literal[VoiceBodyCommand, 'stop', 'status', 'pair_qr']
VoiceErrorCode = Literal['VOICE_AUDIO_INVALID', 'VOICE_UNAVAILABLE', 'VOICE_BUSY']
VOICE_MAX_M = 5.0  # 음성 숫자 이동 한 번의 상한 (m, 팀장 12/05 19:46 「5m 전진해」)
# 「(물체 이름) 으로 가」 (팀장 12/05 22:10 · detect-2216): 서버 탐지 (channel detect) 의 그 이름 박스 + D435i 깊이로 목표를 잡는다.
# target 은 탐지 낱말표의 한국어 이름 (apps/server/fh_server/detect.py VOCAB). 갈 수 있는 거리는 VOICE_GOTO_MAX_M 까지.
VOICE_GOTO_MAX_M = 8.0
VoiceTarget = Annotated[str, Field(min_length=1, max_length=32)]


class VoiceDrive(Contract):
    axes: Annotated[list[float], Field(min_length=3, max_length=3)]
    duration_s: float = Field(gt=0, le=5)


class VoiceResult(Contract):
    transcript: str = Field(max_length=200)
    command: VoiceCommand | None
    stop_delivered: bool | None = None
    drive: VoiceDrive | None = None
    run_op: Literal['resume', 'return'] | None = None
    posture: Literal['stand_up', 'stand_down'] | None = None
    action: VoiceAction | None = Field(default=None, exclude_if=lambda value: value is None)
    # 숫자 명령 (팀장 12/05 19:46 「2m 전진해 · 90 도 돌아」): 말에 거리 · 각도가 있으면. 없으면 칸을 빼고 내보낸다 (옛 꼴 그대로).
    distance_m: float | None = Field(default=None, gt=0, le=VOICE_MAX_M, exclude_if=lambda value: value is None)
    angle_deg: float | None = Field(default=None, gt=0, le=360, exclude_if=lambda value: value is None)
    # command go_to 의 물체 이름 (detect-2216). 그 밖 명령에는 없다.
    target: VoiceTarget | None = Field(default=None, exclude_if=lambda value: value is None)


class VoiceWake(Contract):
    """POST /robots/{id}/voice/wake (A24): 앱이 소리 크기로 끊은 말 한 토막. 서버가 받아써 「헤이 <로봇 이름>」 인지 본다.
    woke false 면 들린 글도 돌려주지 않는다. 이름 뒤에 명령이 붙어 있으면 result 는 /voice 와 같다 (정지는 이미 걸림)."""
    woke: bool
    result: VoiceResult | None = None


class RobotWake(Contract):
    """GET · PUT /robots/{id}/voice/robot-wake (팀장 12/07 13:07): 로봇 마이크 「헤이 <이름>」 깨움 듣기 켜고 끄기.
    서버가 로봇별로 메모리에 든다 (기본 꺼짐 · 서버를 다시 켜면 꺼짐). 꺼져도 로봇 마이크 「정지」 · 「멈춰」 와 앱 STOP 은 늘 먹는다.
    available: 실기 에이전트가 지금 붙어 있음 (시뮬 · 끊김이면 false, 화면은 단추를 회색으로)."""
    enabled: StrictBool
    available: bool = False


class RobotWakeSet(Contract):
    enabled: StrictBool


# 실기 설치 길 로봇 마이크 몸 명령 (11/30 app-lx 12:13 · 팀장 「음성 명령 다 해」). 시뮬과 같은 꼴: 몸은 화면이 움직인다.
# 에이전트는 정지 (로봇 안에서 바로) · 상태 알려줘 (로봇 안 읽기) 밖의 몸 명령만 올린다. 서버는 그 로봇의 지금 조종권
# (USER lease) 을 쥔 화면 연결 하나에만 ScreenVoiceCommand 를 보낸다. 없으면 delivered false · reason no_lease.
# 화면이 받은 뒤의 조종은 화면의 기존 길 (cmd · posture · action · run.control) 이라 서버 구동 관문 · 현장 승인 · 잠김이 그대로 걸린다.


class AgentVoiceCommand(Contract):
    """POST /api/v1/agent/voice/command (에이전트 토큰). 로봇이 들은 몸 명령 하나."""
    command: VoiceBodyCommand
    transcript: str = Field(max_length=200)
    # 숫자 명령 (12/05): 서버 음성 주인이 거리는 목표 이동 (AgentGoal frame body), 각도는 그만큼의 돌기로 낸다
    distance_m: float | None = Field(default=None, gt=0, le=VOICE_MAX_M, exclude_if=lambda value: value is None)
    angle_deg: float | None = Field(default=None, gt=0, le=360, exclude_if=lambda value: value is None)
    target: VoiceTarget | None = Field(default=None, exclude_if=lambda value: value is None)


class AgentVoiceCommandResult(Contract):
    """delivered: 조종권을 쥔 화면 연결의 보낼 줄에 들어갔다 (화면이 실행했다는 뜻은 아님)."""
    delivered: bool
    # latched: 사람이 누른 STOP 잠금 · remote_active: 손 리모컨 사용 중 (팀장 12/04 01:20 리모컨 > 사람 STOP > 음성).
    # voice: 서버 음성 주인이 조종권을 잠깐 쥐고 실행함 (시스템 잠금은 풀고). 그 밖 거절은 refused.
    # not_seen: go_to 의 물체가 지금 앞 카메라 탐지에 없음 · no_depth: 박스는 있으나 거리를 못 잼 (detect-2216)
    # many_people: 따라와 때 사람이 둘 넘게 보여 말한 사람을 가릴 수 없음 (거절 · 에이전트가 말로 알림 · Codex 06:26)
    reason: Literal['no_lease', 'latched', 'remote_active', 'voice', 'refused', 'not_seen', 'no_depth', 'many_people'] | None = None


class ScreenVoiceCommand(Contract):
    """서버 → 그 로봇의 lease_id 를 지금 쥔 화면 연결 하나 (fh-rt/1). 그 lease 가 끝났으면 보내지 않는다.
    화면은 result 를 앱 마이크 /voice 결과와 같이 실행한다 (drive · posture · action · run_op)."""
    t: Literal['voice_command'] = 'voice_command'
    robot: UUID
    lease_id: str = Field(min_length=1, max_length=128)
    result: VoiceResult


class StopAccepted(Contract):
    """POST /robots/{id}/stop 202. delivered: the stop entered a connected agent
    queue at that moment. False is not "did not stop"; see contracts README."""
    requested: Literal[True] = True
    delivered: bool


class StopRequestAck(Contract):
    stage: Literal['PHONE_RECEIVED', 'HUMAN_CONFIRMED']


class StopRequestStatus(Contract):
    request_id: UUID
    robot_id: UUID
    status: Literal['REQUESTED', 'PHONE_RECEIVED', 'HUMAN_CONFIRMED', 'STOP_CONFIRMED']
    message: str


class Go2Attitude(Contract):
    """Display-only LowState IMU rpy, radians; invalid axes become unknown."""
    roll: Annotated[float, Field(ge=-math.pi, le=math.pi)] | None
    pitch: Annotated[float, Field(ge=-math.pi, le=math.pi)] | None

    @field_validator('roll', 'pitch', mode='before')
    @classmethod
    def finite_radians(cls, value):
        return value if type(value) in (int, float) and -math.pi <= value <= math.pi else None


Go2JointName = Literal['FR_hip_joint', 'FR_thigh_joint', 'FR_calf_joint',
                       'FL_hip_joint', 'FL_thigh_joint', 'FL_calf_joint',
                       'RR_hip_joint', 'RR_thigh_joint', 'RR_calf_joint',
                       'RL_hip_joint', 'RL_thigh_joint', 'RL_calf_joint']


# 관절 각 한 바퀴 (rad) 안만 받는다: 도 (deg) 로 잘못 보낸 값 · 엔코더 원값을 거른다. Go2 관절 범위 (뒷다리 허벅지 최대 약 4.54) 는 다 들어간다.
Go2JointPosition = Annotated[float, Field(ge=-2 * math.pi, le=2 * math.pi)]


class Go2Joints(Contract):
    """Display-only measured joint angles (LowState motor_state[i].q or the MuJoCo sim's qpos), rad, in names order.
    Senders use the SDK motor order FR · FL · RR · RL × hip · thigh · calf. A bad sample becomes null (Go2RobotInfo)."""
    received_at: UTCDateTime
    age_s: float = Field(ge=0)
    names: list[Go2JointName] = Field(min_length=12, max_length=12)
    positions: list[Go2JointPosition] = Field(min_length=12, max_length=12)

    @model_validator(mode='after')
    def unique_names(self):
        if len(set(self.names)) != 12:
            raise ValueError('twelve unique joint names required')
        return self


class Go2Quaternion(Contract):
    received_at: UTCDateTime
    age_s: float = Field(ge=0)
    wxyz: list[float] = Field(min_length=4, max_length=4)

    @model_validator(mode='after')
    def unit_quaternion(self):
        if not .9 <= math.hypot(*self.wxyz) <= 1.1:
            raise ValueError('invalid quaternion norm')
        return self


class Go2Position(Contract):
    received_at: UTCDateTime
    age_s: float = Field(ge=0)
    xyz: list[float] = Field(min_length=3, max_length=3)
    origin: Literal['BOOT_ORIGIN_UNVERIFIED']


Go2TemperatureReading = Annotated[
    Annotated[int, Field(ge=1, le=150, strict=True)] | None,
    BeforeValidator(lambda v: v if type(v) is int and 1 <= v <= 150 else None),
]


class Go2Temperature(Contract):
    joints: list[Go2TemperatureReading] = Field(min_length=12, max_length=12)
    battery: list[Go2TemperatureReading] = Field(min_length=4, max_length=4)
    imu: Go2TemperatureReading
    body: list[Go2TemperatureReading] = Field(min_length=2, max_length=2)
    age_s: float = Field(ge=0, strict=True)


class Go2RobotInfo(Contract):
    """Readout only; never an input to STOP, lease, readiness or accepted codes."""
    source: Literal['GO2_DDS']
    attitude: Go2Attitude
    error_code: Annotated[int, Field(ge=0, le=0xFFFFFFFF, strict=True)] | None = Field(
        description='SportModeState raw uint32; firmware may use motion-state numbers (100=Agile in V2).')
    fallen: bool | None = Field(strict=True)
    fallen_source: Literal['imu_tilt_estimate']
    model_config = ConfigDict(json_schema_extra=optional_response_fields('joints', 'quaternion', 'position', 'temperature'))
    joints: Go2Joints | None = Field(default=None, exclude_if=lambda v: v is None)
    quaternion: Go2Quaternion | None = Field(default=None, exclude_if=lambda v: v is None)
    position: Go2Position | None = Field(default=None, exclude_if=lambda v: v is None)
    temperature: Go2Temperature | None = Field(default=None, exclude_if=lambda v: v is None)
    # 시뮬 전용 (MuJoCo 에이전트만 보냄): 몸통 − 네 발 평균 높이 m. 실기 position (오돔 · BOOT_ORIGIN_UNVERIFIED) 과 따로 두어
    # 오돔 뜻을 바꾸지 않는다. 사건 기록 (incident_capture) 의 몸 z 로만 쓴다 (팀장 12/07 00:45 넘어진 몸이 떠 있던 문제).
    sim_body_height_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    # 시뮬 전용 (MuJoCo 에이전트만 보냄): 고정 시뮬이 80 °C 보호 전에 스스로 식히려 엎드려 쉬는 중 (72 °C 쉼 · 60 °C 아래 다시 섬,
    # apps/simagent/child.mjs REST_*). 관제는 이것으로 「과열로 멈춤」 대신 「임무 중 · 잠깐 식히는 중」 을 고른다 (12/07 Codex VERIFY-AME2-C 막음 2)
    sim_heat_rest: bool | None = Field(default=None, exclude_if=lambda v: v is None)

    @field_validator('sim_body_height_m', mode='before')
    @classmethod
    def sim_height(cls, value):
        # 보기 전용 값: 틀린 값이 상태 전체를 버리게 하지 않는다
        return value if type(value) in (int, float) and math.isfinite(value) and -1 <= value <= 2 else None

    @field_validator('sim_heat_rest', mode='before')
    @classmethod
    def sim_rest(cls, value):
        return value if type(value) is bool else None

    @field_validator('temperature', mode='wrap')
    @classmethod
    def measured_temperature(cls, value, handler):
        try:
            sample = handler(value)
        except ValidationError:
            return None
        if sample is not None and any(v is not None for v in (*sample.joints, *sample.battery, sample.imu, *sample.body)):
            return sample
        return None

    @field_validator('joints', 'quaternion', 'position', mode='before')
    @classmethod
    def display_sample(cls, value, info):
        if value is None:
            return None
        model, field = {'joints': (Go2Joints, 'positions'), 'quaternion': (Go2Quaternion, 'wxyz'),
                        'position': (Go2Position, 'xyz')}[info.field_name]
        if isinstance(value, model):
            return value
        # Bad display data must not discard an otherwise valid legacy state.
        try:
            if not all(type(v) in (int, float) and math.isfinite(v) for v in value[field]):
                return None
            return model.model_validate(value)
        except (ValueError, TypeError, KeyError):
            return None

    @field_validator('error_code', mode='before')
    @classmethod
    def raw_uint32(cls, value):
        return value if type(value) is int and 0 <= value <= 0xFFFFFFFF else None

    @field_validator('fallen', mode='before')
    @classmethod
    def measured_bool(cls, value):
        return value if type(value) is bool else None


class PhoneRelayState(Contract):
    """Display only: never a direct connection, device inventory or capability."""
    model_config = ConfigDict(json_schema_extra=optional_response_fields('robot_info'))
    robot_info: Go2RobotInfo | None = None
    source: Literal['PHONE'] = 'PHONE'
    battery: Battery | None
    speed: float | None
    devices: list[Device]
    age_s: float = Field(ge=0)
    valid_for_s: float = Field(ge=0, le=3)


# 로봇 장비 등급 (11/28 15:04): 총괄이 정하는 속성. 로봇 동작 · 권한 판단에는 쓰지 않는다.
EquipmentTier = Literal['STANDARD', 'UPPER']

# 운용 조 (팀장 12/02 12:20 「근무조 · 대기조」). ON_DUTY = 근무조, STANDBY = 대기조.
ShiftGroup = Literal['ON_DUTY', 'STANDBY']
# 주간 · 야간 조 (팀장 12/03 03:46). 정해진 로봇만 조직 설정 shift_change_times 에 shift_group 이 바뀐다 (서버 shift.py).
ShiftCrew = Literal['DAY', 'NIGHT']


# 로봇별 속도 상한 (11/29 D22): 0 초과 · 시뮬 전진 상한 (teleop.SIM_CEILING max_vx) 이하.
RobotSpeedCap = Annotated[float, Field(strict=True, gt=0, le=SIM_CEILING['max_vx'], allow_inf_nan=False)]
SPEED_CAP_REQUIRES_SIMULATION = 'SPEED_CAP_REQUIRES_SIMULATION'


class ChargePose(Contract):
    """충전 자리 (11/29 팀장 「복귀 = 충전 자리, 없으면 임무 출발점」). 그 지도 판 좌표 m · rad.
    좌표는 map_version_id 의 틀이다: 임무가 다른 지도 판이면 쓰지 않고 출발점으로 간다 (다시 만든 지도는 원점이 다를 수 있음)."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    floor_id: UUID
    map_version_id: UUID
    x: float = Field(strict=True, allow_inf_nan=False)
    y: float = Field(strict=True, allow_inf_nan=False)
    yaw: float = Field(default=0, strict=True, allow_inf_nan=False)
    label: str | None = omitted(max_length=128, exclude_if=lambda value: value is None, description=(
        '자리 이름 (팀장 12/07 00:07 · B2 시안 「충전소 A 앞 · 방향 0°」). 서버가 저장 때 정한다: 같은 지도 판의 시나리오 지점 가운데 '
        '이름에 「충전」 이 든 가장 가까운 곳 (CHARGE_LABEL_M 안) 의 이름. 없으면 빠진다. 보내도 서버 값으로 바뀐다. 표시 전용.'))


class RobotSummary(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields(
        'last_state_received_at', 'status_since', 'latch_reason', 'field_gate_reason', 'state_stale', 'controller', 'controller_device', 'controller_connected', 'phone_relay',
        'robot_serial', 'field_approval_expires_at', 'robot_info', 'server_drive_blocked', 'demo', 'equipment_tier',
        'shift_group', 'shift_crew', 'lease_actions', 'default_gait', 'disconnected_at', 'max_speed_mps', 'charge_pose', 'measure_vy',
        'agent_version', 'agent_seen_at', 'last_ssid', 'wifi_signal', 'rehearsal'))
    robot_info: Go2RobotInfo | None = None
    agent_version: str | None = Field(default=None, max_length=128, description=(
        '실기 로봇 연결 프로그램 (foothold-robot 에이전트) 이 이 서버가 켜진 뒤 마지막 hello 에 알린 판 (B2.3 로봇 설정 「연결」). '
        'GET /system/info robots[].agent_version 과 같은 값. 데모 로봇은 hello 가 없으면 서버 데모 자료 (demo_org.DEMO_LINK). 서버가 다시 켜진 뒤 아직 hello 가 없거나, 순수 시뮬 · 전체 보기가 아니면 null. 표시 전용.'))
    agent_seen_at: UTCDateTime | None = Field(default=None, description=(
        '실기 로봇 연결 프로그램이 마지막으로 연결 (hello) 한 UTC (B2.3 「마지막 연결」). 이 서버가 켜진 뒤 hello 시각, '
        '없으면 저장된 robots.last_seen_at (장치 목록을 마지막으로 저장한 때). 한 번도 연결하지 않았거나 시뮬 · 전체 보기가 아니면 null. 표시 전용.'))
    last_ssid: str | None = Field(default=None, max_length=32, description=(
        '실기 로봇이 마지막으로 붙은 Wi-Fi 이름 (B2.3 「현장 Wi-Fi」). 지금 에이전트는 SSID 를 보내지 않아 실기는 늘 null, 데모 로봇은 서버 데모 자료 (demo_org.DEMO_LINK) '
        '(LiveMetrics.link 는 wifi · lte · wired 종류만). 에이전트가 보내기 시작하면 채운다. 표시 전용.'))
    wifi_signal: Literal['GOOD', 'FAIR', 'WEAK'] | None = Field(default=None, description=(
        '현장 Wi-Fi 신호 세기 (B2 시안 m1 점검 「FACTORY-5G · 신호 좋음」). 실기 에이전트는 아직 보내지 않아 null. '
        '데모 로봇만 서버 데모 자료 (fh_server.demo_org.DEMO_LINK) 로 채운다 (PUBLIC-GAP 12/07 A2). 표시 전용.'))
    phone_relay: PhoneRelayState | None = None
    last_state_received_at: UTCDateTime | None = None
    status_since: UTCDateTime | None = Field(default=None,
        description='서버가 지금 status 값을 이 연결에서 처음 받은 UTC. 같은 status 동안 그대로, 바뀌면 그 시각. '
                    '재연결 뒤에는 새로 센다. state가 신선하지 않거나 가려지면 null. 로봇 시계는 쓰지 않는다.')
    latch_reason: LatchReason | None = Field(default=None,
        description='정지 잠금을 처음 건 까닭(에이전트 latch_cause 를 서버가 고정 목록으로 바꾼 값). 모르는 이름은 OTHER. '
                    '잠기지 않았거나 옛 에이전트·state가 신선하지 않거나 가려지면 null. 표시 전용.')
    field_gate_reason: FieldGateReason | None = Field(default=None,
        description='ScreenState.field_gate_reason 과 같은 값 (server_drive_blocked 의 FIELD_GATE_CLOSED 까닭). 표시 전용.')
    state_stale: bool | None = True
    controller: Person | None = None
    controller_device: UUID | None = None
    controller_connected: bool | None = None
    simulation: bool = False
    demo: bool = Field(default=False, description='하루 일과를 계속 도는 시연 로봇. 시뮬 로봇만 true 일 수 있고 실기는 늘 false.')
    rehearsal: bool = Field(default=False, description='임시 예행 로봇 (팀장 12/03 17:27). 시뮬 보기에서만 쓰고 나가면 지운다. 목록 응답에는 띄운 사람 본인 것만 오고 이 값이 true.')
    equipment_tier: EquipmentTier | None = Field(default=None, description='장비 등급 (11/28 15:04). 정하지 않으면 null.')
    shift_group: ShiftGroup = Field(default='ON_DUTY', description=(
        '운용 조 (12/02). ON_DUTY = 근무조, STANDBY = 대기조. 관제 조 넘기기의 1/2 · 2/2 가 이 값을 따른다. '
        '새 로봇은 ON_DUTY. 예비 인계 때 저절로 바뀌지 않는다. shift_crew 가 있는 시뮬 로봇은 조 교대 시각마다 서버가 바꾼다.'))
    shift_crew: ShiftCrew | None = Field(default=None, description=(
        '주간 · 야간 조 (12/03). DAY 는 주간 시간에, NIGHT 는 야간 시간에 근무조. 조직 설정 shift_change_times 의 '
        '시각에 서버가 shift_group 을 바꾸고 사건 SHIFT_CHANGED 를 남긴다. null = 교대에 들지 않음 (실기는 늘 null 취급).'))
    default_gait: GaitName | None = Field(default=None, description=(
        '로봇 기본 걷기 모드 (로봇 설정, 11/29 D22). 일정 칸 · 예상에서 gait 를 생략하면 이 값. '
        '지금 걷는 모드를 바꾸지 않는다 (그것은 조종 화면 gait 명령). 정하지 않으면 null (그때 일정 칸 · 예상은 start, 팀장 12/02).'))
    charge_pose: 'ChargePose | None' = Field(default=None, description=(
        '로봇의 충전 자리 (로봇 설정, 11/29 A6 복귀). 복귀 (run.control return) 가 같은 층이면 여기로 간다. '
        '정하지 않으면 null (복귀는 임무 출발점으로).'))
    max_speed_mps: float | None = Field(default=None, description=(
        '로봇별 속도 상한 m/s (로봇 설정 「속도 상한」, 11/29 D22). 에이전트가 적용 출력의 몸통 평면 속도 '
        '|(vx, vy)| 를 이 값으로 줄인다 (방향 그대로, 돌기 wz 는 그대로). 시뮬 로봇만. null = 정책 · 조직 상한 그대로.'))
    disconnected_at: UTCDateTime | None = Field(default=None, description=(
        '시뮬 · 데모 로봇을 「연결 끊기」 한 시각 (11/29). 이 동안 서버가 그 몸의 에이전트 연결을 받지 않는다. '
        'POST /robots/{id}/connection 으로 다시 연결하면 null. 실기는 연결 키 폐기라 늘 null.'))
    server_drive_allowed: bool = False
    measure_vy: bool = Field(default=False, description=(
        '지금 연결된 이 로봇의 에이전트가 hello drive_features 에 measure_vy 를 알렸다 (측정 고정 옆 속도 '
        'server_drive.MEASURE 를 받는다). 연결이 없거나 옛 에이전트 · 전체 보기가 아니면 false. 표시 전용: '
        '서버 cmd 관문은 총괄 여부와 연결된 에이전트를 따로 본다.'))
    server_drive_blocked: list[Literal['SWITCH_OFF', 'NO_OWNER', 'NO_SERIAL', 'AGENT_OFFLINE', 'FIELD_GATE_CLOSED']] | None = Field(
        default=None, description='표시용 조종 불가 이유. 전체 보기 가능한 실기만 목록, 허용이면 빈 목록, 그 외 null. 허용 판단에는 쓰지 않는다. '
                                  'FIELD_GATE_CLOSED: 서버 쪽 이유가 없는데 에이전트 현장 승인 관문이 닫혀 앱 정지가 로봇에 가지 않는다(허용 값과 함께 올 수 있음).')
    robot_serial: str | None = None
    field_approval_expires_at: UTCDateTime | None = Field(default=None,
        description='폐기된 사람 현장 승인 호환 필드. 항상 null이며 자동 연결 관문은 server_drive_allowed를 쓴다.')
    id: UUID
    name: str
    model: str
    owner: Person | None
    connection: Literal['ONLINE', 'OFFLINE', 'UNKNOWN']
    status: Literal['IDLE', 'TELEOP', 'RUNNING', 'PAUSED', 'STOP_LATCHED', 'ERROR'] | None
    battery: Battery | None
    location: Location | None
    lease: Lease | None
    lease_supervisor: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    lease_actions: LeaseAction = Field(default='none', description='이 요청자가 누를 조종권 단추 (11/29 D11). '
        'none · take (총괄 · 아무도 안 잡은 로봇, 결정 81 · 같은 사람이 다른 기기에서 쥠: 확인 뒤 lease.take handover) · request · cancel · recall · return. '
        '화면은 이 값으로만 단추를 켠다. take 여도 실기는 구동 관문 (server_drive_allowed) 이 따로 막는다.')
    current_run: CurrentRun | None
    devices: list[Device]
    attention: list[str]


# S8 message codes: one registry in messages.py, a params model per code for the web.
MessageCodeText = Annotated[str, Field(pattern=r'^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$', max_length=64)]
MessageParams = dict[str, StrictStr | StrictInt | StrictFloat | StrictBool | None]
_MESSAGE_PARAM_TYPES = {
    'time': Annotated[str, Field(pattern=r'^[0-2][0-9]:[0-5][0-9]$')],
    'text': StrictStr | None,
    'number': StrictInt | StrictFloat | None,
    'bool': StrictBool | None,
    'compensation': Literal['NOT_CREATED', 'REMOVED_OR_ABSENT'] | None,
    'approval_kind': Literal['MAP_REVISION', 'MAP_ROLLBACK', 'SCENARIO_ASSIGNMENT', 'LEASE_REQUEST'] | None,
    'number_text': StrictStr | None,
}


def _message_params_model(code, params):
    pascal = ''.join(part.capitalize() for part in code.split('_'))
    return create_model('MessageParams' + pascal, __base__=Contract,
                        **{name: (_MESSAGE_PARAM_TYPES[PARAM_TYPES[name]], ...) for name in params})


MessageParamsByCode = create_model('MessageParamsByCode', __base__=Contract, __doc__=(
    'S8: message code -> its params (apps/contracts/messages.py). Type map only; the server never sends this object.'),
    **{code: (_message_params_model(code, params), ...) for code, params in MESSAGE_PARAMS.items()})


class RecordFallFacts(Contract):
    """Optional Event.data.fall fields measured for a fall. Null means unavailable."""
    floor_name: str | None
    position_m: tuple[float, float] | None
    peak_tilt_deg: float | None = Field(ge=0, le=180)
    prior_speed_mps: float | None = Field(ge=0)
    notification_recipients: list[str] | None


class RecordModeStage(Contract):
    step: Literal['STOPPED', 'SELECTED', 'SAT', 'STOOD']
    at: UTCDateTime


class RecordModeChange(Contract):
    """Event.data.mode_change for a confirmed gait transition."""
    stages: list[RecordModeStage] = Field(min_length=2, max_length=4)
    screen: Literal['web_robot', 'app_robot'] | None
    elapsed_ms: int = Field(ge=0)


class Event(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('message_code', 'message_params'))
    id: str = Field(pattern=r'^[0-9]+$')
    at: UTCDateTime
    robot_at: UTCDateTime | None
    category: Category
    code: str
    severity: Literal['INFO', 'WARN', 'ERROR']
    message: str
    robot_id: UUID | None
    user_id: UUID | None
    run_id: UUID | None
    data: dict[str, Any]
    message_code: MessageCodeText | None = Field(default=None, description=(
        'S8: message 글의 고정 코드 (apps/contracts/messages.py, MessageCode). 화면은 이것과 message_params 로 '
        '언어별 글을 만든다. 0046 이전 행은 null, 그때는 message 를 그대로 쓴다. 사건 code 와 다를 수 있다.'))
    message_params: MessageParams | None = Field(default=None, description=(
        'S8: message 에 들어간 값 (평평한 JSON, MessageParamsByCode[message_code]). 0046 이전 행은 null.'))


class EventList(Contract):
    items: list[Event]
    next_cursor: str | None
    total: Annotated[int, Field(ge=0)] | None = Field(
        default=None, exclude_if=lambda v: v is None,
        description='첫 쪽(cursor 없음)에만: 이 필터에 맞는 사건 전체 수. 다음 쪽은 없음')


DecimalID = Annotated[str, Field(pattern=r'^[1-9][0-9]{0,18}$')]


EventExportFormat = Literal['csv', 'json']
EventExportJSON = list[Event]
EventHistorySource = Literal['sim_history']


class Notification(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('title_code', 'message_code', 'message_params'))
    id: DecimalID
    event_id: DecimalID | None
    kind: str
    title: str
    body: str
    link: str
    read_at: UTCDateTime | None
    created_at: UTCDateTime
    title_code: MessageCodeText | None = Field(default=None, description=(
        'S8: title 의 고정 코드 (NOTICE_*, 값 없음). 0046 이전 행은 null, 그때는 title 을 쓴다.'))
    message_code: MessageCodeText | None = Field(default=None, description='S8: body 의 고정 코드 (사건 message_code 와 같음). 0046 이전 행은 null.')
    message_params: MessageParams | None = Field(default=None, description='S8: body 에 들어간 값. 0046 이전 행은 null.')


class NotificationList(Contract):
    items: list[Notification]
    next_cursor: str | None
    unread_count: int = Field(ge=0)


class NotificationsRead(Contract):
    ids: list[DecimalID] = omitted(min_length=1, max_length=100)
    all: Literal[True] = omitted()

    @model_validator(mode='after')
    def one_selection(self):
        if self.model_fields_set not in ({'ids'}, {'all'}):
            raise ValueError('Supply ids or all:true')
        if self.ids is not None and any(int(value) > 2**63 - 1 for value in self.ids):
            raise ValueError('ID exceeds bigint')
        return self


# u07 records (05 §8.1). Clips are cut on the server, same rule for sim and real robot:
# from CLIP_PRE_S before the event to CLIP_POST_S after it; a fall runs until the robot
# stands back up (end_at null while open). ERROR always gets a clip, WARN only when
# chosen, INFO is recorded only. Not built yet: the server answers NOT_BUILT / 501.
CLIP_PRE_S = 10
CLIP_POST_S = 5
ClipStatus = Literal['PENDING', 'READY', 'FAILED', 'NOT_BUILT']
RecordsNotBuiltCode = Literal['CLIP_PIPELINE_NOT_BUILT', 'JOINT_LOG_NOT_BUILT']
EventSeverity = Literal['INFO', 'WARN', 'ERROR']


def clip_window(at):
    return at - timedelta(seconds=CLIP_PRE_S), at + timedelta(seconds=CLIP_POST_S)


def clip_wanted(severity, chosen):
    """chosen None = rule default; a choice against the rule is an error, not ignored."""
    if severity == 'ERROR':
        if chosen is False:
            raise ValueError('ERROR events always get a clip')
        return True
    if severity == 'INFO':
        if chosen is True:
            raise ValueError('INFO events are recorded without a clip')
        return False
    return chosen is not False


RecordVideoSource = Literal['go2_front', 'simulation_camera', 'joint_replay']


class EventClip(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('source', 'recovered_at'))
    clip_id: UUID | None = Field(description='만든 영상 번호. 만들기 전(NOT_BUILT)에는 null')
    event_id: DecimalID
    robot_id: UUID
    start_at: UTCDateTime = Field(description='사건 10 초 전')
    end_at: UTCDateTime | None = Field(description='사건 5 초 뒤. 넘어짐은 다시 설 때까지라 서기 전에는 null')
    status: ClipStatus
    url: str | None = Field(description='READY 일 때만 값')
    reason: str | None = Field(description='NOT_BUILT · FAILED 의 까닭 코드 (예: CLIP_PIPELINE_NOT_BUILT)')

    source: RecordVideoSource | None = Field(default=None, exclude_if=lambda value: value is None)
    recovered_at: UTCDateTime | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode='after')
    def consistent(self):
        if (self.status == 'READY') != (self.url is not None):
            raise ValueError('url is present exactly when READY')
        if self.status == 'READY' and self.clip_id is None:
            raise ValueError('READY needs clip_id')
        if self.status == 'NOT_BUILT' and self.clip_id is not None:
            raise ValueError('NOT_BUILT has no clip_id')
        if self.status in ('NOT_BUILT', 'FAILED') and not self.reason:
            raise ValueError('NOT_BUILT and FAILED need a reason')
        if self.end_at is not None and self.end_at < self.start_at:
            raise ValueError('end_at before start_at')
        if self.recovered_at is not None and (self.end_at is None or not self.start_at <= self.recovered_at <= self.end_at):
            raise ValueError('recovery lies outside the clip')
        return self


class EventClipList(Contract):
    items: list[EventClip]
    next_cursor: str | None


class JointLogBase(Contract):
    xyz: list[float] = Field(min_length=3, max_length=3, description='몸통 위치 m (기록 좌표)')
    wxyz: list[float] = Field(min_length=4, max_length=4, description='몸통 자세 사원수')

    @model_validator(mode='after')
    def unit_quaternion(self):
        if not .9 <= math.hypot(*self.wxyz) <= 1.1:
            raise ValueError('invalid quaternion norm')
        return self


class JointLogFrame(Contract):
    t: float = Field(ge=0, description='JointLogReplay.start_at 부터 초')
    q: list[float] = Field(min_length=12, max_length=12, description='관절 각 rad, joint_names 순서')
    base: JointLogBase
    gait: Annotated[str, Field(min_length=1, max_length=32)] | None = Field(
        description='걷기 모드 이름 (classic · sport · start · ame2 등, 열린 문자열). 모르면 null')
    temps: list[Go2TemperatureReading] | None = Field(
        default=None, min_length=12, max_length=12, exclude_if=lambda v: v is None,
        description='그때 관절 온도 °C, joint_names 순서 (재지 못한 관절은 null). 온도를 받지 못한 기록은 없음')


class JointLogReplay(Contract):
    """3D replay frames. Playback rate (0.25/0.5/1/2) and loop are web-only controls."""
    event_id: DecimalID
    robot_id: UUID
    start_at: UTCDateTime
    joint_names: list[Go2JointName] = Field(min_length=12, max_length=12)
    rate_hz: int = Field(ge=1, le=1000)
    frames: list[JointLogFrame] = Field(max_length=100_000)

    @model_validator(mode='after')
    def ordered(self):
        if len(set(self.joint_names)) != 12:
            raise ValueError('twelve unique joint names required')
        if any(b.t <= a.t for a, b in zip(self.frames, self.frames[1:])):
            raise ValueError('frames must be strictly time ordered')
        return self


class RecordMarkRequest(Contract):
    severity: EventSeverity = 'WARN'
    note: Annotated[str, Field(max_length=200)] | None = None
    clip: StrictBool | None = Field(default=None, description='WARN 만 고를 수 있다. null 이면 규칙 기본값')

    @model_validator(mode='after')
    def policy(self):
        clip_wanted(self.severity, self.clip)
        return self


class RecordMarkResult(Contract):
    event: Event
    clip: EventClip | None = Field(description='영상을 남기지 않는 사건(INFO 등)은 null')


class RecordMarkSource(Contract):
    """Event.data.mark_source: archive event and time used instead of live frames."""
    event_id: DecimalID
    at: UTCDateTime



# 예행 · 실제 임무 보고서 (팀장 12/02 16:38 · 19:16 승인 시안). 본문은 웹이 만든 fh.mission-report/1 그대로 둔다.
# 서버는 형식 이름 · 종류 · 크기만 보고, 날 · 층 · 실행으로 다시 찾게 한다. 지우기 · 고치기 없음 (같은 id 를 다시 보내면 409).
MissionReportKind = Literal['REHEARSAL', 'ACTUAL']
MISSION_REPORT_FORMAT = 'fh.mission-report/1'
# 하루 예행 한 장 = 16 대 · 651 회에 약 0.8 MB (Codex 검증 30 · 256 KiB 에서 거절). 하루 상한 출동의 두 배 넘게 둠. 웹 rehearsereport.ts REPORT_MAX_BYTES 와 같은 값
MISSION_REPORT_MAX_BYTES = 2 * 1024 * 1024


class MissionReportWrite(Contract):
    id: Annotated[str, Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9._:-]+$')]
    kind: MissionReportKind
    day: date
    floor_id: UUID | None = None
    run_id: UUID | None = None
    body: dict[str, JsonValue]

    @model_validator(mode='after')
    def shape(self):
        import json
        if self.body.get('format') != MISSION_REPORT_FORMAT or self.body.get('kind') != self.kind or self.body.get('id') != self.id:
            raise ValueError('보고서 형식 · 종류 · id 가 머리와 맞지 않습니다.')
        # 웹 JSON.stringify 와 같은 꼴(빈칸 없음)으로 잼: 웹이 보내기 전에 같은 수로 한도를 미리 봄
        if len(json.dumps(self.body, ensure_ascii=False, separators=(',', ':')).encode()) > MISSION_REPORT_MAX_BYTES:
            raise ValueError('보고서가 너무 큽니다.')
        return self


class MissionReportRecord(Contract):
    id: str
    kind: MissionReportKind
    day: date
    floor_id: UUID | None
    run_id: UUID | None
    made_by: UUID
    made_at: UTCDateTime
    body: dict[str, JsonValue]


class MissionReportList(Contract):
    items: list[MissionReportRecord]


# Canonical IDs in mobile/sim/policy-modes.js. go2-demo is display-only;
# no running real policy is registered, so real policies inherit common values.
SIM_SETTING_FIELDS = frozenset(('sim_max_vx', 'sim_min_vx', 'sim_max_vy', 'sim_max_wz',
    'sim_key_vx', 'stick_deadzone', 'sim_runner_vx', 'sim_runner_wz', 'lidar_view_m'))
MODEL_SETTING_FIELDS = {key: SIM_SETTING_FIELDS for key in ('nvidia-demo', 'ame2-demo', 'start-demo')}
REAL_SETTING_FIELDS = frozenset(('real_no_fast_server_drive', 'real_max_vx', 'real_max_vx_back', 'real_max_vy', 'real_max_wz'))
REAL_SETTING_MODELS: frozenset[str] = frozenset()
MODEL_SETTING_FIELDS.update({key: REAL_SETTING_FIELDS for key in REAL_SETTING_MODELS})
MODEL_SETTING_FIELDS['go2-demo'] = frozenset()
SettingValue = StrictFloat | StrictInt | StrictBool


def validate_model_settings(value, *, patch=False):
    if not isinstance(value, dict):
        raise ValueError('모델별 설정은 객체여야 합니다.')
    for model, fields in value.items():
        if model not in MODEL_SETTING_FIELDS:
            raise ValueError('등록된 정식 모델 ID를 선택하세요.')
        if not isinstance(fields, dict):
            raise ValueError(f'{model}: 모델별 설정은 객체여야 합니다.')
        for key, item in fields.items():
            if key not in MODEL_SETTING_FIELDS[model]:
                raise ValueError(f'{model}: 허용되지 않는 모델 설정 칸입니다.')
            if item is None and patch:
                continue
            field = OrgSettings.model_fields[key]
            try:
                TypeAdapter(Annotated[field.annotation, *field.metadata]).validate_python(item)
            except ValidationError:
                raise ValueError(f'{model}: {key} 값의 형식과 범위를 확인하세요.') from None
    return value


Weekday = Literal['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
ClockTime = Annotated[str, Field(pattern=r'^([01][0-9]|2[0-3]):[0-5][0-9]$')]


class BusyHour(Contract):
    day: Weekday
    start: ClockTime
    end: ClockTime = Field(description="같은 날 start 보다 늦은 HH:MM. 자정을 넘는 구간은 두 줄로 나눈다.")
    label: str = Field(min_length=1, max_length=32)

    @model_validator(mode='after')
    def start_before_end(self):
        if self.start >= self.end:
            raise ValueError('혼잡 시간의 끝은 시작보다 늦어야 합니다.')
        return self


BusyHours = Annotated[list[BusyHour], Field(max_length=64)]
# 조직이 혼잡 시간을 한 번도 저장하지 않았을 때의 값 (현장 벽시계 · 매일). 근거: 승인 시나리오 정본 SCENARIO-MISSIONS-1202
# 「30일 예행의 하루 일정」 의 보류 구간 (팀장 12/03 04:31). 교대에 드는 로봇은 이 안에 새 예약 순찰을 시작하지 않는다
# (서버 shift.py · BUSY_HOUR_HOLD). 총괄이 고쳐 저장하면 그 목록이 이긴다.
DEFAULT_BUSY_HOURS = tuple(
    {'day': day, 'start': start, 'end': end, 'label': label}
    for day in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')
    for start, end, label in (('06:30', '07:00', '아침 교대'), ('07:00', '08:30', '출근 집중'),
                              ('11:45', '13:00', '점심 집중'), ('18:30', '19:00', '저녁 교대')))


def _shift_times(value):
    if value and (len(value) != 2 or value[0] >= value[1]):
        raise ValueError('조 교대 시각은 비우거나 [주간 시작, 야간 시작] 두 개를 이른 순으로 보내세요.')
    return value


# 조 교대 시각 (12/03): [] = 교대 없음, [주간 시작, 야간 시작]. 서버 shift.py 가 이 시각에 shift_group 을 바꾼다.
ShiftChangeTimes = Annotated[list[ClockTime], Field(max_length=2), AfterValidator(_shift_times)]
DEFAULT_SHIFT_CHANGE_TIMES = ('07:00', '19:00')  # 정본 SCENARIO-MISSIONS-1202 「주간 07:00-19:00 · 야간 19:00-07:00」


class SiteNetwork(Contract):
    """현장 네트워크 한 줄 (설정 탭 「네트워크 추가」, 11/29 D22 · D23). 실기로 보내지 않고 저장 · 조회만 한다.

    비밀번호 칸은 없다: 받지도 저장하지도 응답에 싣지도 않는다 (모르는 칸은 계약이 거부)."""
    kind: Literal['WIFI', 'LTE', 'ETHERNET']
    ssid: str | None = Field(min_length=1, max_length=32, description='WIFI 만 값, 다른 종류는 null. 칸은 늘 보낸다.')
    apn: str | None = Field(min_length=1, max_length=64, description='LTE 만 값, 다른 종류는 null. 칸은 늘 보낸다.')
    priority: int = Field(ge=1, le=99, strict=True, description='작을수록 먼저.')
    note: str = Field(max_length=64)

    @model_validator(mode='after')
    def shape(self):
        if (self.kind == 'WIFI') != (self.ssid is not None):
            raise ValueError('Wi-Fi 는 ssid 가 있어야 하고, 다른 종류는 ssid 를 쓰지 않습니다.')
        if (self.kind == 'LTE') != (self.apn is not None):
            raise ValueError('LTE 는 apn 이 있어야 하고, 다른 종류는 apn 을 쓰지 않습니다.')
        return self


def unique_networks(value):
    keys = [(n.kind, n.ssid, n.apn) for n in value]
    if len(set(keys)) != len(keys):
        raise ValueError('같은 네트워크를 두 번 넣을 수 없습니다.')
    return value


SiteNetworks = Annotated[list[SiteNetwork], Field(max_length=32), AfterValidator(unique_networks)]


VoiceReplyOutput = Literal['body', 'app']
VoiceReplyCue = Literal['wake', 'done', 'stopped', 'unknown', 'refused', 'error', 'many_people']


class OrgSettings(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields(
        'sim_max_vx', 'sim_min_vx', 'sim_max_vy', 'sim_max_wz', 'sim_key_vx',
        'stick_deadzone', 'sim_runner_vx', 'sim_runner_wz', 'lidar_view_m',
        'real_no_fast_server_drive', 'real_max_vx', 'real_max_vx_back',
        'real_max_vy', 'real_max_wz', 'model_overrides',
        'show_demo_label', 'busy_hours', 'dup_inspect_min', 'clip_retention_days', 'sim_default_gait', 'networks',
        'voice_reply_output', 'joint_temp_caution_c', 'joint_temp_warning_c', 'joint_temp_danger_c',
        'alert_sound', 'joint_temp_spike_alert', 'joint_temp_spike_c', 'joint_temp_spike_window_s',
        'joint_temp_outlier_alert', 'joint_temp_outlier_c', 'battery_critical_pct',
        'input_keyboard_enabled', 'input_joystick_enabled', 'input_mobile_enabled', 'shift_change_times', 'shift_handover_min'))

    battery_low_pct: int = Field(default=20, ge=5, le=50, strict=True)
    battery_critical_pct: int = Field(default=10, ge=3, le=30, strict=True, description="배터리 경고 문턱 %, 기본 10. 주의 (battery_low_pct) 보다 아래만 뜻이 있다.")
    run_min_battery_pct: int = Field(default=30, ge=10, le=90, strict=True)
    deviation_m: float = Field(default=1.5, ge=0.5, le=5, strict=True)
    lease_request_timeout_s: int = Field(default=30, ge=5, le=30, strict=True)
    link_loss_wait_s: int = Field(default=30, ge=0, le=30, strict=True)
    sim_max_vx: float = Field(default=1.5, ge=0.2, le=1.5, strict=True)
    sim_min_vx: float = Field(default=0.2, ge=0.0, le=0.5, strict=True)
    sim_max_vy: float = Field(default=0.5, ge=0.0, le=0.5, strict=True, description="시뮬 옆 상한 0~0.5 m/s, 기본 0.5. 실기 한도와 별개.")
    sim_max_wz: float = Field(default=1.2, ge=0.0, le=1.2, strict=True, description="시뮬 회전 상한 0~1.2 rad/s, 기본 1.2. 모드 상한 안에서만 적용.")
    sim_key_vx: float = Field(default=1.5, ge=0.1, le=1.5, strict=True)
    stick_deadzone: float = Field(default=0.1, ge=0.0, le=0.5, strict=True)
    sim_runner_vx: float = Field(default=0.4, ge=0.1, le=1.5, strict=True)
    sim_runner_wz: float = Field(default=0.6, ge=0.1, le=1.0, strict=True)
    lidar_view_m: int = Field(default=12, ge=1, le=30, strict=True)
    real_max_vx: float = Field(default=1.5, ge=0, le=1.5, strict=True)
    real_max_vx_back: float = Field(default=1.5, ge=0, le=1.5, strict=True)
    real_max_vy: float = Field(default=1.0, ge=0, le=1.0, strict=True)
    real_max_wz: float = Field(default=MAX_TURN_RATE, ge=0, le=MAX_TURN_RATE, strict=True)
    real_no_fast_server_drive: bool = Field(default=False, strict=True)
    model_overrides: dict[str, dict[str, SettingValue]] = Field(default_factory=dict)
    show_demo_label: bool = Field(default=True, strict=True, description="데모 로봇에 「데모」 표시. 끄면 표시만 숨긴다.")
    busy_hours: BusyHours = Field(default_factory=lambda: [BusyHour(**row) for row in DEFAULT_BUSY_HOURS],
                                  description="현장 혼잡 시간. PATCH 는 목록 전체를 바꾼다. 저장한 적 없으면 교대 · 출하 기본값.")
    networks: SiteNetworks = Field(default_factory=list, description="현장 네트워크 (Wi-Fi · LTE · 유선). PATCH 는 목록 전체를 바꾼다. 비밀번호 없음.")
    dup_inspect_min: int = Field(default=240, ge=30, le=1440, strict=True, description="같은 지점을 이 분 안에 다시 점검하면 겹침으로 알린다.")
    clip_retention_days: int = Field(default=30, ge=1, le=365, strict=True, description="클립을 보이는 날 수 1~365. 10 분마다 사건 시각이 이보다 오래된 영상을 기록에서 지운 것으로 표시한다 (사건 기록은 남음). 서버 파일은 지우지 않는다 (clip_retention.DELETE_FILES 꺼 둠, 12/02). 값을 저장하지 않은 조직도 기본 30 일로 표시한다 (12/03).")
    sim_default_gait: GaitName = Field(default='start', description="시뮬 기본 보행 정책 (기본 start, 팀장 12/02 기본 운행 모드 START). 시뮬 로봇에 기본 걷기가 없고 임무가 걷기를 비우면 이 값으로 걷는다. 실기 로봇에는 쓰지 않고 START 로 걷는다.")
    voice_reply_output: VoiceReplyOutput = 'body'
    # Alert policy (u9_5). Defaults are the former fixed tiers (agent demo 50 / 60, web 50 / 60 / 70).
    # Alerts only: motor protection and robot stopping thresholds are not here.
    joint_temp_caution_c: int = Field(default=50, ge=30, le=100, strict=True, description="최고 관절 온도 주의 단계 시작 °C. 주의 < 경고 < 위험.")
    joint_temp_warning_c: int = Field(default=60, ge=30, le=100, strict=True, description="최고 관절 온도 경고 단계 시작 °C.")
    joint_temp_danger_c: int = Field(default=70, ge=30, le=110, strict=True, description="최고 관절 온도 위험 단계 시작 °C. 서버 알림은 아직 주의 · 경고 두 단계만 낸다.")
    alert_sound: bool = Field(default=True, strict=True, description="경고 · 위험 알림에 소리. 지금은 값만 두고 소리를 내는 곳은 없다.")
    # Anomaly alerts on the reported joint temperatures (server joint_temp.py). Alerts only, never a stop.
    joint_temp_spike_alert: bool = Field(default=True, strict=True, description="관절 온도 급상승 알림 (JOINT_TEMP_SPIKE).")
    joint_temp_spike_c: int = Field(default=10, ge=3, le=50, strict=True, description="급상승: 창 안 최솟값보다 이 °C 이상 오르면 알림 3~50.")
    joint_temp_spike_window_s: int = Field(default=120, ge=30, le=600, strict=True, description="급상승을 보는 창 30~600 초.")
    joint_temp_outlier_alert: bool = Field(default=True, strict=True, description="한 관절만 뜨거움 알림 (JOINT_TEMP_OUTLIER).")
    joint_temp_outlier_c: int = Field(default=15, ge=5, le=50, strict=True, description="한 관절만: 같은 다리 나머지 둘 중 높은 값보다 이 °C 이상 높으면 알림 5~50.")
    # 입력 장치별 끄기 (팀장 11/30 11:42). 꺼진 장치의 움직이는 cmd 는 서버가 INPUT_SOURCE_DISABLED 로 거절한다.
    # STOP · 0 입력 cmd 는 늘 지난다. 장치 판정은 ScreenCmd.source 위 설명 · apps/server/INPUT-SWITCH-NOTE.md.
    input_keyboard_enabled: bool = Field(default=True, strict=True, description="웹 키보드 조종 입력 허용.")
    input_joystick_enabled: bool = Field(default=True, strict=True, description="웹 조이스틱 (게임패드) 조종 입력 허용.")
    input_mobile_enabled: bool = Field(default=True, strict=True, description="모바일 앱 (폰) 조종 입력 허용. 서버를 지나는 조종만 막는다.")
    shift_change_times: ShiftChangeTimes = Field(default_factory=lambda: list(DEFAULT_SHIFT_CHANGE_TIMES), description=(
        "조 교대 시각 (현장 벽시계 HH:MM, 매일). 첫 시각부터 둘째 시각 전까지가 주간 (DAY 가 근무조), 나머지가 야간. "
        "빈 목록이면 교대하지 않는다. 기본 07:00 · 19:00 (승인 시나리오 SCENARIO-MISSIONS-1202)."))
    shift_handover_min: int = Field(default=30, ge=0, le=120, strict=True, description=(
        "교대 시각 전 이 분 동안 교대에 드는 로봇의 새 예약 순찰 시작을 보류하고 (칸 SKIPPED SHIFT_HANDOVER_HOLD), "
        "그 시작에 인계 사건 SHIFT_HANDOVER (나가는 근무조의 배터리 · 도는 임무 남은 지점) 를 남긴다. 0 = 보류 없음. 기본 30."))

    @classmethod
    def from_stored(cls, settings):
        # Previously valid, explicitly saved limits can exceed the new ceiling.
        cap = settings.get('real_max_wz')
        if type(cap) in (int, float) and MAX_TURN_RATE < cap <= 4.0:
            settings = {**settings, 'real_max_wz': MAX_TURN_RATE}
        return cls.model_validate(settings)

    @field_validator('model_overrides', mode='before')
    @classmethod
    def valid_model_settings(cls, value):
        return validate_model_settings(value)

    @model_validator(mode='after')
    def simulation_speed_order(self):
        if not self.joint_temp_caution_c < self.joint_temp_warning_c < self.joint_temp_danger_c:
            raise ValueError('관절 온도 기준은 주의 < 경고 < 위험 순이어야 합니다.')
        if self.sim_min_vx > self.sim_max_vx:
            raise ValueError('시뮬 최소 전진 속도는 최대 전진 속도 이하여야 합니다.')
        if self.sim_key_vx > self.sim_max_vx:
            if 'sim_key_vx' in self.model_fields_set:
                raise ValueError('시뮬 키보드 전진 속도는 최대 전진 속도 이하여야 합니다.')
            # A retained explicit forward cap can be below the new inherited
            # key default after cleanup of old materialized defaults.
            self.sim_key_vx = self.sim_max_vx
        for model, overrides in self.model_overrides.items():
            if model not in ('nvidia-demo', 'ame2-demo', 'start-demo'):
                continue
            # All inherited values participate, including the common key cap.
            effective = {**self.model_dump(exclude={'model_overrides'}), **overrides}
            try:
                OrgSettings.model_validate(effective)
            except ValidationError as exc:
                message = exc.errors(include_input=False)[0]['msg'].removeprefix('Value error, ')
                raise ValueError(f'{model}: {message}') from None
        return self


class OrgSettingsPatch(Contract):
    voice_reply_output: VoiceReplyOutput = omitted()
    battery_low_pct: int = omitted(ge=5, le=50, strict=True)
    battery_critical_pct: int = omitted(ge=3, le=30, strict=True)
    run_min_battery_pct: int = omitted(ge=10, le=90, strict=True)
    deviation_m: float = omitted(ge=0.5, le=5, strict=True)
    lease_request_timeout_s: int = omitted(ge=5, le=30, strict=True)
    link_loss_wait_s: int = omitted(ge=0, le=30, strict=True)
    sim_max_vx: float = omitted(ge=0.2, le=1.5, strict=True)
    sim_min_vx: float = omitted(ge=0.0, le=0.5, strict=True)
    sim_max_vy: float = omitted(ge=0.0, le=0.5, strict=True)
    sim_max_wz: float = omitted(ge=0.0, le=1.2, strict=True)
    sim_key_vx: float = omitted(ge=0.1, le=1.5, strict=True)
    stick_deadzone: float = omitted(ge=0.0, le=0.5, strict=True)
    sim_runner_vx: float = omitted(ge=0.1, le=1.5, strict=True)
    sim_runner_wz: float = omitted(ge=0.1, le=1.0, strict=True)
    lidar_view_m: int = omitted(ge=1, le=30, strict=True)
    real_max_vx: float = omitted(ge=0, le=1.5, strict=True)
    real_max_vx_back: float = omitted(ge=0, le=1.5, strict=True)
    real_max_vy: float = omitted(ge=0, le=1.0, strict=True)
    real_max_wz: float = omitted(ge=0, le=MAX_TURN_RATE, strict=True)
    real_no_fast_server_drive: bool = omitted(strict=True)
    model_overrides: dict[str, dict[str, SettingValue | None]] = omitted()
    show_demo_label: bool = omitted(strict=True)
    busy_hours: BusyHours = omitted()
    networks: SiteNetworks = omitted()
    dup_inspect_min: int = omitted(ge=30, le=1440, strict=True)
    # Range lives on OrgSettings: out-of-range is a merged-settings 422, not a 400 body error.
    clip_retention_days: int = omitted(strict=True)
    sim_default_gait: GaitName = omitted()
    joint_temp_caution_c: int = omitted(ge=30, le=100, strict=True)
    joint_temp_warning_c: int = omitted(ge=30, le=100, strict=True)
    joint_temp_danger_c: int = omitted(ge=30, le=110, strict=True)
    alert_sound: bool = omitted(strict=True)
    joint_temp_spike_alert: bool = omitted(strict=True)
    joint_temp_spike_c: int = omitted(ge=3, le=50, strict=True)
    joint_temp_spike_window_s: int = omitted(ge=30, le=600, strict=True)
    joint_temp_outlier_alert: bool = omitted(strict=True)
    joint_temp_outlier_c: int = omitted(ge=5, le=50, strict=True)
    input_keyboard_enabled: bool = omitted(strict=True)
    input_joystick_enabled: bool = omitted(strict=True)
    input_mobile_enabled: bool = omitted(strict=True)
    shift_change_times: ShiftChangeTimes = omitted()
    shift_handover_min: int = omitted(ge=0, le=120, strict=True)

    @field_validator('model_overrides', mode='before')
    @classmethod
    def valid_model_settings(cls, value):
        return validate_model_settings(value, patch=True)


class RobotList(Contract):
    items: list[RobotSummary]
    next_cursor: str | None


class UserList(Contract):
    items: list[UserListItem]
    next_cursor: str | None


class RobotOwnerCandidate(Contract):
    user_id: UUID
    display_name: str


class RobotOwnerCandidateList(Contract):
    items: list[RobotOwnerCandidate]
    next_cursor: str | None


class SessionList(Contract):
    items: list[Session]
    next_cursor: str | None


# FH-SPEC-05 §§9–10: flat envelopes, no WebSocket subprotocol header.
Axis = Annotated[float, Field(ge=-1, le=1, strict=True)]
Axes = Annotated[list[Axis], Field(min_length=3, max_length=3)]
TranslationAxis = Annotated[float, Field(ge=-1.5, le=1.5, strict=True)]
TurnAxis = Annotated[float, Field(ge=-MAX_TURN_RATE, le=MAX_TURN_RATE, strict=True)]
ScreenAxisTuple = tuple[TranslationAxis, TranslationAxis, TurnAxis]
def command_axes_ok(axes):
    """One rule for screen and agent cmd axes (schema below says the same): normalized -1..1, the
    simulation SI box (teleop SIM_CEILING, 11/29) or an exact server-drive trial command."""
    return (all(abs(axis) <= 1 for axis in axes) or within_sim_ceiling(axes)
            or tuple(axes) in SERVER_DRIVE_ALLOWED)


def _command_axes(axes):
    if not command_axes_ok(axes):
        raise ValueError('normalized axes, simulation SI or exact server trial command required')
    return axes


_SIM_BOX = sim_box()
ScreenCommandAxes = Annotated[list[float],
    BeforeValidator(TypeAdapter(ScreenAxisTuple).validate_python, json_schema_input_type=ScreenAxisTuple),
    AfterValidator(_command_axes),
    Field(json_schema_extra={'anyOf': [
        {'type':'array','minItems':3,'maxItems':3,'items':{'type':'number','minimum':-1,'maximum':1}},
        {'type':'array','minItems':3,'maxItems':3,'items':False,
         'prefixItems':[{'type':'number','minimum':lo,'maximum':hi} for lo, hi in _SIM_BOX]},
        {'type':'array','enum':[list(value) for value in sorted(SERVER_DRIVE_ALLOWED)
                              if any(abs(axis)>1 for axis in value) and not within_sim_ceiling(value)]}]})]
Vector3 = Annotated[list[float], Field(min_length=3, max_length=3)]
MAX_SAFE_INTEGER = 2**53 - 1
Sequence = Annotated[int, Field(ge=0, le=MAX_SAFE_INTEGER, strict=True)]
StopReference = Annotated[int, Field(gt=0, le=MAX_SAFE_INTEGER, strict=True)]


class ScreenEnvelope(Contract):
    id: str = Field(min_length=1, max_length=128)
    proto: Literal['fh-rt/1'] = omitted(description='첫 메시지는 필수, 후속은 생략 가능; null은 거부한다.')


class ScreenRobot(ScreenEnvelope):
    robot: UUID


class ScreenSub(ScreenEnvelope):
    t: Literal['sub']
    robots: list[UUID] = Field(max_length=100)
    streams: list[Literal['state', 'rgb', 'depth', 'lidar', 'map']]


# 조종권 요청 기간 (팀장 11/29 20:40 · A4). URGENT: 긴급 (조종을 끝내면 바로 반납 · 시간 끝 없음) · H1: 1 시간 ·
# TODAY: 그날 23:59 (KST) 까지 · PERMANENT: 아예 (담당 바꾸기를 총괄이 결재 · 시간 끝 없음).
# H1 · TODAY 는 총괄이 수락해 조종권이 넘어간 때부터 센다. 끝나면 서버가 0 으로 세우고 (잠그지 않음) 조종권을 푼다:
# 쥐었던 화면은 lease 프레임 cause 'lease_period_end' 를 받고, 담당자는 요청 없이 다시 쥘 수 있다.
LeaseDuration = Literal['URGENT', 'H1', 'TODAY', 'PERMANENT']


class ScreenLease(ScreenRobot):
    # lease.recall · lease.return: 총괄만 (11/29 D11). 아니면 LEASE_ADMIN_ONLY.
    t: Literal['lease.take', 'lease.request', 'lease.release', 'lease.cancel', 'hidden', 'stop',
               'lease.recall', 'lease.return']
    # lease.request 에만. 생략 · null = 기간 없음 (heartbeat 15 초 만료만). 다른 t 에 주면 거부한다.
    duration: LeaseDuration | None = Field(default=None, exclude_if=lambda v: v is None)
    # lease.take 에만 뜻이 있다 (11/29 20:09): 같은 사람의 다른 기기가 쥐고 있을 때 확인 뒤 넘겨받기.
    # 없으면 LEASE_HELD (error.detail.client_kind · same_user). 다른 사람의 조종권에는 쓰이지 않는다.
    handover: bool = Field(default=False, strict=True)

    @model_validator(mode='after')
    def duration_only_on_request(self):
        if self.duration is not None and self.t != 'lease.request':
            raise ValueError('duration is only for lease.request')
        return self


class ScreenRespond(ScreenRobot):
    t: Literal['lease.respond']
    request_id: UUID
    accept: bool = Field(strict=True)


# 조종권 넘겨주기 (팀장 12/03 06:18 「ok」 · 12/05 21:06): 쥔 사람이 이 로봇을 보는 다른 사람에게 넘긴다.
# lease.give.list: 받을 수 있는 사람 목록을 lease.give.people 프레임으로 받는다 (쥔 연결만).
# lease.give: to_user 의 연결 (to_client 가 있으면 그 기기 web | app) 에 lease.offered (7 초 창) 를 보낸다.
# 받는 사람이 lease.give.respond accept true 를 7 초 안에 보내야 평소 넘김 (lease null → STOP 손 뗌 → 0 확인) 으로 넘어간다.
# 거절 · 7 초 지남 · 쥔 사람의 반납 · 정지 확인 실패면 쥔 사람이 그대로 쥔다. STOP 잠금 · 조종 시작 · 리모컨 우선은 그대로.
class ScreenGiveList(ScreenRobot):
    t: Literal['lease.give.list']


class ScreenGive(ScreenRobot):
    t: Literal['lease.give']
    to_user: UUID
    to_client: Literal['web', 'app'] | None = Field(default=None, exclude_if=lambda v: v is None)


class ScreenGiveRespond(ScreenRobot):
    t: Literal['lease.give.respond']
    offer_id: UUID
    accept: bool = Field(strict=True)


InputSource = Literal['keyboard', 'joystick', 'mobile']


class ScreenCmd(ScreenRobot):
    t: Literal['cmd']
    lease_id: UUID
    seq: Sequence
    axes: ScreenCommandAxes
    # 입력 장치 (11/30 입력 장치별 끄기). 웹은 keyboard · joystick 을 싣는다. 앱 (Bearer) 세션은 이 값과 상관없이
    # mobile 로도 본다. 없는 웹 cmd 는 keyboard · joystick 둘 다 켜져 있어야 지난다 (옛 웹 호환 · 안전 쪽).
    # 꺼진 장치의 움직이는 cmd 는 reply INPUT_SOURCE_DISABLED (error.detail.source). 0 입력 · STOP 은 늘 지난다.
    source: InputSource | None = Field(default=None, exclude_if=lambda v: v is None)

    # 시뮬 로봇에는 화면 SI 를 시뮬 천장 안에서 그대로 (11/29 조종 길 통일). 축 규칙은 ScreenCommandAxes 한 곳.


class ScreenUnlock(ScreenRobot):
    t: Literal['unlock']
    lease_id: UUID
    stop_gen: Sequence


class ScreenPing(ScreenEnvelope):
    t: Literal['ping']


# Experimental Go2 high-level requests; SDK success is not physical completion.
Go2ActionName = Literal['Damp', 'BalanceStand', 'StopMove', 'StandUp', 'StandDown', 'RecoveryStand', 'Euler', 'Sit', 'RiseSit', 'SpeedLevel', 'Hello', 'Stretch', 'Content', 'Dance1', 'Dance2', 'SwitchJoystick', 'Pose', 'Scrape', 'FrontFlip', 'FrontJump', 'FrontPounce', 'Heart', 'StaticWalk', 'TrotRun', 'EconomicGait', 'LeftFlip', 'BackFlip', 'HandStand', 'FreeWalk', 'FreeBound', 'FreeJump', 'FreeAvoid', 'ClassicWalk', 'WalkUpright', 'CrossStep', 'AutoRecoverySet', 'AutoRecoveryGet', 'SwitchAvoidMode', 'CheckMode', 'SelectMode', 'Greet']

# 옛 이름 (서버는 더 쓰지 않음). 팀장 12/01 00:09: 순정에서도 일곱 동작을 거절하지 않는다. Greet 은 에이전트가 순정 SDK Hello (1016) 로 보낸다 (12/06 06:20 · 이전 04219fd2 는 Scrape).
FactoryUnsupportedAction = Literal['Greet']
# 저수준 중에도 켜는 읽기 전용 순정 SDK 조회 (팀장 11/26 10:19 · #498 그대로). 실행기 키가 아니다
LowlevelQuery = Literal['CheckMode', 'AutoRecoveryGet']
# 누가 다리를 쥐고 있나: FACTORY 순정 sport 서비스 · LOWLEVEL START 실행기 (/tmp/foothold-start-active)
ControlMode = Literal['FACTORY', 'LOWLEVEL']


class Go2ActionParams(Contract):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False, json_schema_serialization_defaults_required=False)
    roll: Annotated[float, Field(ge=-0.5, le=0.5, strict=True)] | None = None
    pitch: Annotated[float, Field(ge=-0.5, le=0.5, strict=True)] | None = None
    yaw: Annotated[float, Field(ge=-0.5, le=0.5, strict=True)] | None = None
    level: Annotated[int, Field(ge=-1, le=1, strict=True)] | None = None
    enabled: StrictBool | None = None
    mode: Annotated[str, Field(min_length=1, max_length=32, pattern=r'^[A-Za-z][A-Za-z0-9_-]*$')] | None = None


class Go2ActionRequest(Contract):
    action: Go2ActionName
    params: Go2ActionParams = Field(default_factory=Go2ActionParams)
    confirmed: StrictBool = False

    @model_validator(mode='after')
    def action_arguments(self):
        flags = {'SwitchJoystick', 'Pose', 'HandStand', 'FreeBound', 'FreeJump',
                 'FreeAvoid', 'ClassicWalk', 'WalkUpright', 'CrossStep', 'AutoRecoverySet'}
        expected = ({'roll', 'pitch', 'yaw'} if self.action == 'Euler' else
                    {'level'} if self.action == 'SpeedLevel' else
                    {'enabled'} if self.action in flags else
                    {'mode'} if self.action == 'SelectMode' else set())
        supplied = self.params.model_dump(exclude_none=True)
        if set(supplied) != expected:
            raise ValueError('exact action parameters required')
        return self


class ScreenAction(ScreenRobot, Go2ActionRequest):
    t: Literal['action']
    lease_id: UUID


class ScreenPosture(ScreenRobot):
    t: Literal['posture']
    lease_id: UUID
    action: Literal['stand_up', 'stand_down']


# 걷기 모드 (팀장 11/28 04:02 · app-design-lx 04:04 합의). 멈춰 있을 때만 받는다.
# classic: 순정 Classic 걷기, sport: 순정 기본 걷기 (Sport, free_walk 와 다름) -> control FACTORY
# start: 우리 START 정책, ame2: student 정책 -> control LOWLEVEL
# ame2 준비 (팀장 11/30 16:10): 로봇의 정해진 자리 (FH_AME2_MODEL) 에 student ONNX 가 있고 입력 · 출력 꼴이 START 와 같을 때만.
#   준비되면 GaitState.available 에 ame2 가 들어가고 start 와 같은 길로 바꾼다. 아니면 gait_result GAIT_NOT_READY
#   (사람에게 보이는 문구 「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」), 일정 확정도 같은 보고로 GAIT_NOT_READY (초안은 됨).
# gait.gait 와 control 이 어긋나면 화면은 control 을 믿고 gait 는 모름으로 그린다 (control 이 실제 출력 주인).
#
# 거절이 오는 두 길:
#   동기 ScreenReply (ok=false, 서버가 막음): LEASE_MISMATCH 등 기존 lease 코드, GAIT_NOT_ALLOWED
#     (실기 승인 · 시험 스위치 · 인증 · 주인 확인 안 됨, 자세의 POSTURE_NOT_ALLOWED 와 같은 관문),
#     GAIT_LATCHED (정지 잠김), GAIT_MOVING (서버가 아는 속도 명령 · 에이전트 보고 속도가 0 이 아님)
#   비동기 gait_result (status REJECTED · FAILED, 에이전트가 막음): GAIT_MOVING (실측 속도),
#     GAIT_NOT_STANDING, GAIT_NOT_READY, GAIT_BUSY (다른 전환 중), GAIT_CANCELLED (STOP · lease 전환으로 취소),
#     GAIT_LEASE_LOST, GAIT_TIMEOUT, GAIT_SDK_ERROR. 성공은 status SUCCEEDED · code OK.
#   순정 -> start (실기, A7 11/29): 실행기 키 START+UP (리모컨 위+Start 와 같은 길). RUNNING · RUNNER_SENT ->
#     RUNNING · RUNNER_STARTED -> 실행기 상태 (0.2 초 안) 가 policy 면 SUCCEEDED · OK (표시 파일만으로는 아님).
#     실행기 거절은 REJECTED (앱 STOP 중 GAIT_LATCHED, 리모컨 쓰는 중 GAIT_BUSY), 보낸 뒤 20 초 안에 policy 가
#     아니면 FAILED GAIT_TIMEOUT. 리모컨 단추를 기다리는 코드는 없다 (옛 RUNNER_WAIT_REMOTE 는 3 판에서 없앰).
#   시뮬 · 데모 (mujoco_bridge.gait): 처음 classic (FACTORY). 어느 모드든 같은 ONNX 가 걷고 control 과 서버 관문만 바뀐다.
#     바꾸는 1 초 동안 입력을 버린다 (정지 잠금은 걸지 않음, 끝난 뒤 손 뗌 한 번이 있어야 움직임). 끊김 · STOP ·
#     새 정지 세대 (episode 바뀜 등) · 넘어짐 · 조종권 바뀜이면 GAIT_CANCELLED. 1 초보다 오래된 자세 표본은
#     GAIT_NOT_STANDING. 바꾸는 중 시나리오 run 시작 · 재개는 run_result GAIT_BUSY.
# gait_result.code 는 열린 문자열이다: 모르는 code 가 와도 상태 프레임 전체를 버리지 않는다.
# request_id 는 화면이 보낸 ScreenGait.id (ScreenEnvelope.id) 를 그대로 쓴다.
# GaitName 은 파일 위쪽 (RobotSummary.default_gait 보다 먼저) 에 둔다.
GAIT_ORDER = ('classic', 'sport', 'start', 'ame2')
GaitRejectCode = Literal['GAIT_MOVING', 'GAIT_NOT_STANDING', 'GAIT_NOT_READY', 'GAIT_LATCHED', 'GAIT_BUSY',
                         'GAIT_UNSUPPORTED', 'GAIT_CANCELLED', 'GAIT_LEASE_LOST', 'GAIT_TIMEOUT', 'GAIT_SDK_ERROR',
                         'GAIT_NOT_ALLOWED', 'GAIT_SCANNING']
# GAIT_SCANNING: 스캔 중이라 서버가 에이전트에 보내지 않았다 (화면 답은 ok, 상태 gait_result 한 줄로만 알림).


class ScreenGait(ScreenRobot):
    t: Literal['gait']
    lease_id: UUID
    gait: GaitName


# 임무 실행 서버 길 (팀장 11/28 05:09 · 05:14). 화면 -> 서버 -> 에이전트 실시간 메시지.
# 실기와 데모 (시뮬) 로봇이 같은 메시지 · 같은 관문을 탄다. 시뮬이라 다른 것은 지금 있는 안전 차이
#   (현장 승인 · 서버 조종 켬 · 총괄 실기 금지는 실기에만) 뿐이다.
# 이름 · 필드는 폰 직결 PhoneRunStart · PhoneRunControl 과 같게 둔다 (웹이 같은 단추로 붙게).
# 다른 점: assignment_id 필수 (데모도 배정 · 일정 칸에서 시작) · 모든 op 에 lease_id · screen_id 필수 ·
#   resume_token 없음 (서버 상태는 구독자 모두에게 가므로 비밀을 싣지 않는다. 같은 화면 증명은
#   서버가 조종권 lease 와 사용자로 한다).
# op 'return' (복귀 · A6 음성 11/29): 남은 지점을 건너뛰고 (RUN_WAYPOINT_SKIPPED reason OPERATOR_RETURN)
#   로봇의 충전 자리 (Robot.charge_pose, 임무와 같은 층이면 AgentScenario.charge_target) 로 간다. 없으면 임무 출발점
#   (첫 지점). 팀장 11/29 17:13 「복귀 = 충전 자리, 없으면 임무 출발점」. 닿으면 CANCELED · fail_code OPERATOR_RETURN. 관문: 움직이는 중이면 pause 와 같고 (지금 조종자 ·
#   lease 일치), PAUSED 면 resume 과 같다 (멈춤 · 정지 잠김 아님 · 길 찾기 준비). 이미 복귀 중이면 OK (다시 보내도 같음).
# 서버 관문: 담당 · 조종권 lease 일치 (USER) · 인증 0.5 초 안 · 담당 변경 중 아님 · 소유 확실,
#   실기는 더해 서버 조종 켬 · 현장 승인 · 총괄 (ADMIN) 실기 조종 금지. 정지 · 반납 · 승인 바뀜 ·
#   조종권 바뀜 뒤 큐에 남은 run.start · run.control 은 보내지 않는다. start · resume 은 멈춰 있을 때만 (RUN_MOVING).
#
# 거절이 오는 두 길:
#   동기 ScreenReply (ok=false, 서버가 막음): 기존 lease · 권한 코드 (LEASE_MISMATCH · ADMIN_NO_REAL_CONTROL ·
#     NOT_ROBOT_OWNER 등), RUN_NOT_ALLOWED (관문), RUN_MOVING, RUN_ASSIGNMENT_INVALID (배정이 ACTIVE 가 아님 ·
#     로봇 · 시나리오 판이 다름), RUN_STOPPED (배정 확인 중 STOP 이 와서 큐에 넣지 않음)
#   비동기 run_result (status REJECTED, 에이전트 실행 기계가 막음): 폰 직결 reply 와 같은 코드
#     (FORBIDDEN · NOT_CONTROLLER · RUN_ACTIVE · RUN_NOT_FOUND · RUN_OWNER_MISMATCH · RUN_STATE_CONFLICT ·
#     RESUME_REJECTED · NAV_UNAVAILABLE · PLAN_UNAVAILABLE · RECORDING_UNAVAILABLE · RUN_CONFLICT),
#     RUN_UNSUPPORTED (실행 기계가 없는 에이전트), VALIDATION (폰 프레임 검사 실패),
#     LEASE_HELD (폰 직결 조종자가 Hub 를 먼저 잡음), NOT_CONTROLLER (서버의 지금 USER lease 가 아님).
#   성공은 status SUCCEEDED · code OK.
# 데모 Hub 는 서버가 준 유효 USER lease (AgentLease · AgentUnlock.user_id) 를 Hub 조종자로 올린다 (11/28 05:09).
#   먼저 잡은 쪽이 이긴다. 실기 Hub 에는 이 다리를 놓지 않고 실행 기계가 FORBIDDEN 으로 막는다 (팀장 결정 대기).
# resume 증명: resume_token 대신 서버가 확인한 «그 로봇의 지금 USER lease 주인» (시작한 사용자이거나 lease 를
#   넘겨받은 사용자). 잠김 (latched) 중이면 에이전트가 RESUME_REJECTED.
# 폰 직결 run.* 는 그대로 남고, 서버가 죽었을 때 정지 · 끝 길이다.
# run_result.code 는 열린 문자열. request_id 는 화면이 보낸 ScreenEnvelope.id 를 그대로 쓴다.
# 실행 진행 (상태 · 지점) 은 ScreenState.run (에이전트 reported_run) 으로 본다.
RunControlOp = Literal['pause', 'resume', 'abort', 'return']
# op 'finish' (서버 → 에이전트만, 화면 · 폰은 못 보냄, 12/06 19:00 조정): 서버 예약기가 고정 시뮬 상시 걷기를 사용자 칸에
#   비켜 줄 때. 지금 지점의 도착 · 기록이 끝나면 남은 지점 없이 COMPLETED 로 닫는다. STOP · 잠금 · StopMove 없는 보통 끝.
AgentRunControlOp = Literal['pause', 'resume', 'abort', 'return', 'finish']
# RUN_DUPLICATE_INSPECTION (11/30, 설정 u9_8 dup_inspect_min): 같은 시나리오가 시뮬 여부가 같은 로봇에서 그 분 안에
#   COMPLETED 로 끝났음. reply error.detail = status 409 · last_run_id · last_ended_at · allowed_at · retry_after_s ·
#   dup_inspect_min. 화면이 사람에게 알린 뒤 confirm_duplicate=true 로 다시 보내면 시작한다. run.control · STOP 은 보지 않는다.
RunRelayRejectCode = Literal['RUN_NOT_ALLOWED', 'RUN_MOVING', 'RUN_ASSIGNMENT_INVALID', 'RUN_STOPPED', 'RUN_UNSUPPORTED',
                             'RUN_DUPLICATE_INSPECTION', 'RUN_PRECHECK_FAILED', 'RUN_SPEED_POLICY', 'RUN_ACTIVE']


class ScreenRunStart(ScreenRobot):
    t: Literal['run.start']
    lease_id: UUID
    run_id: UUID
    screen_id: UUID
    scenario_id: UUID
    scenario_version: int = Field(ge=1, strict=True)
    floor_id: UUID
    map_version_id: UUID
    assignment_id: UUID
    # 중복 점검 (u9_8): RUN_DUPLICATE_INSPECTION 을 사람이 보고 그래도 시작할 때만 true. 에이전트로는 넘기지 않는다.
    confirm_duplicate: bool = Field(default=False, strict=True)
    # 저전력 넘기기 대기가 있어도 첫 지점부터 시작하겠다는 화면의 선택.
    start_from_beginning: bool = Field(default=False, strict=True)


class ScreenRunControl(ScreenRobot):
    # 11/28 (#542 R5): pause 만 lease_id 를 빼도 된다. 쥔 쪽이 RUN (예약 실행 · 다시 붙은 run) 이면 로봇 담당
    # (O_OWN) 누구나 lease_id 없이 pause 한다 (RUN lease 를 풀고 run 은 PAUSED, 잠김은 그대로). 쥔 쪽이 USER 면
    # 그 lease 를 쥔 화면만 (lease_id 맞춤) pause 한다. 다른 화면은 STOP (누구나) 또는 lease.request.
    # resume · abort 는 lease_id 필수. 모든 pause 는 사건 RUN_PAUSE_REQUESTED (보낸 사람) 를 남긴다.
    t: Literal['run.control']
    lease_id: UUID | None = Field(default=None, json_schema_extra=lambda schema: schema.pop('default', None))
    run_id: UUID
    screen_id: UUID
    op: RunControlOp
    # 재개 지점 (팀장 11/28 19:24): resume 때만. 다시 갈 지점 순번 (0 부터). 지점 수 이하
    # (지점 수 = 남은 지점을 모두 건너뜀). 지금 지점보다 앞이면 이전 지점 (팀장 18:59 · OWNER-1859): 그 지점부터 다시
    # 한다 (사건 RUN_WAYPOINT_REVISITED). 사진 단계가 있는 지점 · 복귀 중 · 끝 자리로 가는 중에는 되돌아가지 않는다 (RESUME_REJECTED). 없으면 에이전트가 정한다: 사람이 조종하는 동안 지금 지점의 도착
    # 조건이 맞았으면 그다음 지점, 아니면 지금 지점. 건너뛴 지점은 사건 RUN_WAYPOINT_SKIPPED 로 남는다.
    resume_from: int | None = Field(default=None, ge=0, le=200, strict=True, exclude_if=lambda v: v is None)

    @model_validator(mode='after')
    def lease_unless_pause(self):
        if self.lease_id is None and self.op != 'pause':
            raise ValueError('lease_id is required except for pause')
        if self.resume_from is not None and self.op != 'resume':
            raise ValueError('resume_from is only for resume')
        return self


# 찍은 목표점으로 이동 (팀장 12/01 00:37 · 약속 판 1.1 /home/jay/data/foothold/GOAL-API-1201.md).
# 예전 앱 mobile/sim/scenario.js 의 찍은 곳 가기를 로봇 쪽 (시뮬 · 실기 에이전트) 이 그대로 한다. 화면은 점 하나를 보내고
# goal.state 한 갈래를 받는다. robot 은 robot_id 로도 받는다. id 가 없으면 goal_id 를 쓴다 (거절 reply 의 id).
# 거절 (조종권 없음 · 정지 잠김 등) 은 posture · action 과 같은 reply ok=false 꼴.
GoalFrame = Literal['map', 'odom']
GoalStateName = Literal['planning', 'moving', 'arrived', 'cancelled', 'failed']
# HAND 막대 · 키 · STOP · REMOTE 리모컨 · LEASE_LOST · REPLACED 새 목표 · CANCELLED goal.cancel · BLOCKED 앞 막힘 ·
# STALL 나아가지 못함 · ZONE 금지 구역 · NO_PATH · NO_POSE · MAP_MISMATCH 다른 판 · NO_MAP 이 층 점유판 없음 · LATCHED 정지 잠금 중 · POSTURE 먼저 세움 (거절 아님) ·
# UNSUPPORTED 이 로봇 · 모드가 아직 목표를 받지 못함 (실기 AME-2 실행기 목표 칸 전)
# BAD_GOAL_OUTPUT 목표가 낸 속도가 목표점 칸 상자 밖 · NaN: 그 목표만 버리고 섬, 잠그지 않음 (mai 01:36)
# LINK_LOST 목표 중 서버 연결 · 목표 입력이 끊김: 그 목표를 끝내고 섬, 다시 이어져도 스스로 가지 않음 (mai 01:59)
GoalReason = Literal['HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED', 'BLOCKED', 'STALL', 'ZONE',
                     'NO_PATH', 'NO_POSE', 'MAP_MISMATCH', 'NO_MAP', 'LATCHED', 'POSTURE', 'UNSUPPORTED', 'BAD_GOAL_OUTPUT',
                     'LINK_LOST', 'PERSON_LOST']
# PERSON_LOST (팀장 12/06 04:32 「따라와」): 서버 따라가기가 사람을 FOLLOW_LOST_S 넘게 못 찾아 끝냄. 에이전트는 「사람을 놓쳐서 멈췄습니다」
GoalCancelReason = Literal['HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED', 'PERSON_LOST']
GoalPolicy = Literal['factory', 'start', 'ame2']
# 판 1.5 (12/05 HiPAN 묶음): 목표 길 항법과 까닭. START 는 HiPAN, 모델 없음 · 못 읽음 · 관측 없음 · AME-2 면 격자 (nav_why).
# 에이전트는 서버 ping features 에 'goal_nav' 가 있는 연결에서만 싣는다 (옛 서버는 모르는 칸을 거절).
GoalNav = Literal['hipan', 'grid']
GoalNavWhy = Annotated[str, Field(pattern=r'^[A-Za-z0-9_]{1,48}$')]
GoalCoordinate = Annotated[float, Field(ge=-10000, le=10000, allow_inf_nan=False)]
GoalYaw = Annotated[float, Field(ge=-2 * math.pi, le=2 * math.pi, allow_inf_nan=False)]
GoalMarkState = Literal['passed', 'current', 'pending']


class GoalMark(Contract):
    """판 1.2: 찍은 점 하나와 그 차례 (지난 점 passed · 지금 가는 점 current · 남은 점 pending)."""
    x: GoalCoordinate
    y: GoalCoordinate
    yaw: GoalYaw | None
    z: GoalCoordinate | None = Field(default=None, exclude_if=lambda v: v is None)  # 판 1.4: 받은 목표 z 되돌림 (없으면 칸 없음)
    state: GoalMarkState


def _goal_screen_alias(value):
    """robot_id -> robot (둘 다 오면 같아야 함), id 가 없으면 goal_id."""
    if isinstance(value, dict):
        value = dict(value)
        if 'robot_id' in value:
            other = value.pop('robot_id')
            if 'robot' in value and str(value['robot']) != str(other):
                raise ValueError('robot and robot_id differ')
            value.setdefault('robot', other)
        if 'id' not in value and isinstance(value.get('goal_id'), str):
            value['id'] = value['goal_id']
    return value


class GoalPoint(Contract):
    goal_id: UUID
    frame: GoalFrame
    map_version_id: UUID | None = None
    floor_id: UUID | None = None
    x: GoalCoordinate
    y: GoalCoordinate
    yaw: GoalYaw | None = None
    # 판 1.4 (mai 03:06): 계단 위 · 언덕 목표의 높이 (m, 지도 좌표 위쪽). 고리 그리기 · 되돌리기만, 길 · 도착은 x · y.
    # 없으면 칸을 빼고 내보낸다 (판 1.3 서버 · 에이전트가 받던 모양 그대로)
    z: GoalCoordinate | None = Field(default=None, exclude_if=lambda v: v is None)
    # 판 1.2: true 면 가는 목록 끝에 이어 붙임 (같은 출발 설정 · goal_id 는 지금 목록 것), false 면 새 목록 (앞은 REPLACED)
    append: StrictBool = False

    @model_validator(mode='after')
    def map_needs_version(self):
        if self.frame == 'map' and (self.map_version_id is None or self.floor_id is None):
            raise ValueError('frame map needs map_version_id and floor_id')
        return self


class ScreenGoal(ScreenRobot, GoalPoint):
    t: Literal['goal']
    lease_id: UUID

    _alias = model_validator(mode='before')(_goal_screen_alias)


class ScreenGoalCancel(ScreenRobot):
    t: Literal['goal.cancel']
    goal_id: UUID
    # 팀장 12/05 19:46: Delete 한 번 = 쌓인 목표 가운데 마지막 점만 뺌 (남은 점이 지금 가는 점 하나면 목록째 취소)
    last: StrictBool = False

    _alias = model_validator(mode='before')(_goal_screen_alias)


ScreenMessage = Annotated[ScreenSub | ScreenLease | ScreenRespond | ScreenGiveList | ScreenGive | ScreenGiveRespond | ScreenCmd | ScreenUnlock | ScreenPing | ScreenPosture | ScreenAction | ScreenGait
                          | ScreenRunStart | ScreenRunControl | ScreenGoal | ScreenGoalCancel,
                          Field(discriminator='t')]


class AgentInput(Contract):
    model_config = ConfigDict(extra='ignore', allow_inf_nan=False,
                              json_schema_serialization_defaults_required=True)



class RunCopy(AgentInput):
    # Legacy Session/Core hello copy; RUNNING here is not a detailed run status.
    run_id: UUID
    status: str = Field(max_length=64)
    step: Sequence
    wait_reason: str | None = None


ExecutionCapabilityKey = Literal['wait', 'photo.rgb', 'photo.depth', 'operator_confirm',
                                 'sensor_log.rgb', 'sensor_log.depth', 'sensor_log.lidar',
                                 'sensor_log.battery', 'gait.classic', 'gait.sport', 'gait.start', 'gait.ame2',
                                 'gas.virtual']
CapabilityRevision = Annotated[int, Field(ge=1, le=2**53 - 1, strict=True)]


class ExecutionCapability(Contract):
    key: ExecutionCapabilityKey
    state: Literal['SUPPORTED', 'UNAVAILABLE', 'UNSUPPORTED']
    reason: str | None = Field(max_length=256)

    @model_validator(mode='after')
    def availability_reason(self):
        if self.state == 'SUPPORTED':
            if self.reason is not None:
                raise ValueError('supported capability has no failure reason')
        elif not self.reason or not self.reason.strip():
            raise ValueError('unavailable/unsupported capability requires reason')
        return self


class ExecutionCapabilities(Contract):
    """Revision changes on executor/source/freshness/storage readiness changes."""
    contract: Literal['scenario/2']
    revision: CapabilityRevision
    actions: list[ExecutionCapability] = Field(max_length=13)

    @model_validator(mode='after')
    def unique_actions(self):
        if len({a.key for a in self.actions}) != len(self.actions):
            raise ValueError('duplicate execution capability')
        return self

    def require(self, required: list[ExecutionCapabilityKey], revision: int) -> None:
        if revision != self.revision:
            raise ValueError('execution capability revision changed')
        supported = {a.key for a in self.actions if a.state == 'SUPPORTED'}
        if not set(required) <= supported:
            raise ValueError('required execution capability is not supported/ready')


class AgentHello(AgentInput):
    voice_reply_routing: StrictBool = omitted(exclude_if=lambda value: value is None)
    execution_capabilities: ExecutionCapabilities = omitted(exclude_if=lambda value: value is None)
    # 이 에이전트가 받는 실기 server-drive 추가 표. 'measure_vy' = server_drive.MEASURE (측정 고정 옆 속도).
    # 없으면 (옛 에이전트) 서버는 그 표의 cmd 를 총괄이 보내도 STOP + 400 으로 막는다.
    drive_features: list[Literal['measure_vy']] = omitted(max_length=4, exclude_if=lambda value: value is None)
    remote_held: StrictBool = omitted(exclude_if=lambda value: value is None)
    t: Literal['hello']
    proto: Literal['fh-agent/2']
    agent_version: str = Field(max_length=128)
    robot_model: str | None
    firmware: str | None
    devices: list[Device]

    @model_validator(mode="after")
    def unique_devices(self):
        if len({d.key for d in self.devices}) != len(self.devices):
            raise ValueError("duplicate device key")
        return self

    map_versions: list[str]
    last_floor_id: UUID | None
    latched: bool = Field(strict=True)
    stop_gen: Sequence
    lease_id: UUID | None
    run: RunCopy | None


class AgentPose(AgentInput):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('floor_context'))
    floor_context: FloorContext | None = None
    map_version_id: UUID | None = None
    floor_id: UUID | None
    x: float | None
    y: float | None
    yaw: float | None
    confidence: Annotated[float, Field(ge=0, le=1)] | None


class AgentBattery(AgentInput):
    soc: Annotated[float, Field(ge=0, le=100)] | None
    voltage: float | None = None
    minutes_left: MinutesLeft = None


class PostureState(Contract):
    # SITTING: 앉아 유지. 시뮬 Sit 뒤, 그리고 실기 go2_direct 가 뒷다리 접힘 (뒤 종아리 둘 다 -2.3 rad 이하)
    # 과 몸 기울기 |pitch| 0.35 rad 이상을 함께 잴 때 (sport mode 0 · 1 · 3 · 10). 그 밖의 순정 mode 10 은 UNKNOWN.
    state: Literal['UNKNOWN', 'LYING', 'STANDING', 'TRANSITIONING', 'SITTING']
    mode: Annotated[int, Field(ge=0, le=255, strict=True)] | None


class GaitState(Contract):
    gait: GaitName | None
    available: list[GaitName] = Field(max_length=4, description=(
        '지금 고를 수 있는 모드. 겹치지 않고 GAIT_ORDER 순서. ame2 는 로봇에 student 모델이 있고 꼴이 맞을 때만 들어 있다. '
        '없으면 골라도 GAIT_NOT_READY 로 거절되고 문구는 「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」'))

    @model_validator(mode='after')
    def ordered_unique(self):
        if list(self.available) != [g for g in GAIT_ORDER if g in self.available]:
            raise ValueError('available must be unique and in GAIT_ORDER')
        return self


class GaitResult(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('message'))
    request_id: str = Field(min_length=1, max_length=128)
    gait: GaitName
    status: Literal['RUNNING', 'SUCCEEDED', 'REJECTED', 'FAILED']
    # GaitRejectCode · 'OK' 가 정해진 값이지만, 새 코드 하나로 상태 프레임이 버려지지 않게 열어 둔다.
    code: str = Field(max_length=64)
    sdk_code: StrictInt | None
    # 사람에게 보이는 문구 (app-lx 11/30 16:32). GAIT_NOT_READY 에만 「AME-2 모델 준비 중입니다. 모델 파일이 들어오면
    # 고를 수 있습니다.」, 다른 코드는 null. 웹은 있으면 그대로 보여 준다. 에이전트는 서버 ping features 에
    # 'gait_message' 가 있는 연결에서만 싣는다 (옛 서버는 모르는 칸이 든 상태 프레임 전체를 거절한다).
    message: str | None = Field(default=None, max_length=200)


class RunCommandResult(Contract):
    request_id: str = Field(min_length=1, max_length=128)
    op: Literal['start', 'pause', 'resume', 'abort', 'return', 'finish']
    run_id: UUID
    status: Literal['SUCCEEDED', 'REJECTED']
    # 'OK' 또는 실행 기계 RunRejectCode · 서버 길 RunRelayRejectCode 거절 코드. 새 코드로 상태 프레임이 버려지지 않게 열어 둔다.
    code: str = Field(max_length=64)


class PostureResult(Contract):
    request_id: str = Field(min_length=1, max_length=128)
    action: Literal['stand_up', 'stand_down']
    status: Literal['RUNNING', 'SUCCEEDED', 'REJECTED', 'FAILED']
    code: str = Field(max_length=64)
    sdk_code: StrictInt | None


class RobotResponseHealth(Contract):
    """Display-only RPC round trips; timeouts are censored at SDK's 100 ms limit.

    Counts and samples cover the last 3 seconds, with at most 20 RPC samples.
    No field is a motion acknowledgement or physical stop evidence.
    """
    slow: bool
    timeout_count: Annotated[int, Field(ge=0, le=256)]
    last_timeout_at: UTCDateTime | None
    last_ms: Annotated[float, Field(ge=0)] | None
    last_timed_out: bool
    median_ms: Annotated[float, Field(ge=0)] | None
    median_timed_out: bool
    sample_count: Annotated[int, Field(ge=0, le=20)]


class ActionResult(Contract):
    request_id: str = Field(min_length=1, max_length=128)
    action: Go2ActionName
    status: Literal['RUNNING', 'SUCCEEDED', 'REJECTED', 'FAILED']
    code: str = Field(max_length=64)
    sdk_code: StrictInt | None
    # Only bounded read-only mode/auto-recovery data; never raw exception text.
    mode: str | None = Field(max_length=64)
    enabled: StrictBool | None


def _display_number(lo, hi):
    """보기 전용 수: 틀리면 None (거절하면 그 칸이 든 상태 프레임 전체가 버려진다)."""
    def keep(v):
        # 범위를 먼저 본다: float 로 못 바꾸는 큰 정수도 비교는 된다 · nan 은 비교가 거짓
        return float(v) if type(v) in (int, float) and lo <= v <= hi else None
    return Annotated[Annotated[float, Field(ge=lo, le=hi)] | None, BeforeValidator(keep)]


def _display_choice(*allowed):
    return Annotated[Literal[allowed] | None,
                     BeforeValidator(lambda v: v if type(v) is str and v in allowed else None)]


DisplayMs = _display_number(0, 600_000)
DisplayHz = _display_number(0, 100_000)


class LiveMetrics(Contract):
    """D6 실시간 지표, 보기 전용. 어떤 관문 (STOP · 조종권 · 잠금 풀기) 도 읽지 않는다.

    모든 칸은 선택이고, 재지 못한 값은 null 이다 (0 을 지어내지 않는다). 범위 · 형이 틀린 값도 null 로
    떨어뜨린다 (거절하지 않음): 이 칸 하나로 latched · stop_gen 이 든 상태가 버려지면 안 된다.
    rtt_ms 는 서버가 잰 왕복 (ScreenState.latency_ms 와 같은 값) 이며 에이전트가 보낸 값은 쓰지 않는다.
    에이전트는 서버 ping 의 features 에 'metrics' 가 있는 연결에서만 보낸다 (옛 서버는 모르는 칸을 거절).
    """
    model_config = ConfigDict(json_schema_extra=optional_response_fields(
        'rtt_ms', 'cam_latency_ms', 'cam_fps', 'lidar_hz', 'depth_fps', 'imu_hz', 'policy_hz',
        'gait_mode', 'link', 'body_temp_c'))
    rtt_ms: DisplayMs = None
    cam_latency_ms: DisplayMs = None
    cam_fps: DisplayHz = Field(default=None, description='앱이 받아 온 그림 횟수 (앞 카메라 GetImageSample 성공 · 초당, 지금 읽기 주기로 최대 약 5). 센서 fps 가 아니다.')
    lidar_hz: DisplayHz = None
    depth_fps: DisplayHz = Field(default=None, description='D435i 깊이 프레임 도착 주기. 지금 에이전트는 미리보기 샘플러 뒤에서만 받아 재지 않는다 (null).')
    imu_hz: DisplayHz = None
    policy_hz: DisplayHz = None
    gait_mode: _display_choice(*get_args(GaitName)) = None
    link: _display_choice('wifi', 'lte', 'wired') = None
    body_temp_c: _display_number(-40, 150) = None


class StartMapState(Contract):
    """Display only (START 실행기 --mode auto 보고): 지도 켬/끔과 D435i 깊이 연결. STOP · 임대 · 준비 판단에 쓰지 않는다."""
    policy_map: Literal['on', 'off'] = Field(description='on = map_on (복원 지도로 걷기) · off = map_off (고유수용감각만)')
    depth_link: Literal['usb3', 'usb2', 'none'] = Field(description='D435i USB 연결 (sysfs 속도). none = 장치 없음')
    depth_gap_s: float | None = Field(ge=0, le=86400, description='마지막 깊이 프레임부터 지금까지 초. 받은 적 없으면 null')
    map_hold: bool = Field(strict=True, description='좁은 지형 표시: 켬/끔 전환을 멈춤')


class PairingQrWait(Contract):
    """음성 「QR 등록」 (OWNER-1859): QR 등록 대기를 켠 상태. left_s 는 남은 초 (끝나면 칸이 null).
    QR 은 앱의 로봇 추가 화면에서 읽는다: 화면은 대기를 켰다고만 알리고 로봇 추가 화면으로 보낸다."""
    state: Literal['WAITING']
    left_s: float = Field(ge=0, le=600)


class AgentState(AgentInput):
    qr_wait: PairingQrWait | None = Field(default=None, exclude_if=lambda value: value is None)
    remote_held: StrictBool = omitted(exclude_if=lambda value: value is None)
    response_health: RobotResponseHealth | None = None
    policy_map: StartMapState | None = Field(default=None, exclude_if=lambda value: value is None)
    posture: PostureState | None = None
    posture_result: PostureResult | None = None
    gait: GaitState | None = Field(default=None, exclude_if=lambda value: value is None)
    metrics: LiveMetrics | None = Field(default=None, exclude_if=lambda value: value is None)
    gait_result: GaitResult | None = Field(default=None, exclude_if=lambda value: value is None)
    run_result: RunCommandResult | None = Field(default=None, exclude_if=lambda value: value is None)
    action_result: ActionResult | None = None
    robot_info: Go2RobotInfo | None = Field(default=None, exclude_if=lambda value: value is None)
    control: ControlMode | None = None
    controller: UUID | None = None
    controller_device: UUID | None = None
    controller_connected: bool = False
    controller_since: UTCDateTime | None = None
    reported_run: 'RunSnapshot | None' = None

    @model_validator(mode='before')
    @classmethod
    def drop_bad_metrics(cls, value):
        """보기 전용 metrics 가 틀리면 (형 · 모르는 칸 · NUL · 깊은 중첩) 그 칸만 None.
        Contract.reject_nul 의 재귀 검사보다 먼저 돌아 상태 (latched · stop_gen) 전체를 버리지 않는다.
        나머지 칸은 그대로 reject_nul · 칸 검사를 받는다."""
        if isinstance(value, dict) and value.get('metrics') is not None:
            try:
                # 검증한 객체를 그대로 넘긴다: 원래 값을 두면 바깥 재귀 검사가 한 단 더 들어가 거절한다
                metrics = LiveMetrics.model_validate(value['metrics'])
            except (ValidationError, ValueError, RecursionError):
                metrics = None
            value = {**value, 'metrics': metrics}
        return value

    t: Literal['state']
    pose: AgentPose
    speed: float | None
    battery: AgentBattery
    latched: bool = Field(strict=True)
    # Robot-supplied, untrusted: a bounded lock cause name only, never free text.
    latch_cause: str | None = Field(default=None, max_length=64, pattern=r'^[a-z][a-z0-9_]*$',
        description='지금 잠금을 처음 건 원인 이름(lock_log). 풀렸으면 null. 보고만 하며 서버가 latch_reason 으로 바꾼다.')
    safety_reason: SafetyReason | None = None
    field_gate: FieldGate | None = None
    # Robot-supplied, untrusted: a bounded gate cause name only (CLOSED 일 때). 서버가 field_gate_reason 으로 바꾼다.
    field_gate_cause: str | None = Field(default=None, max_length=64, pattern=r'^[a-z][a-z0-9_]*$',
        exclude_if=lambda value: value is None,
        description='현장 관문이 닫힌 지금 까닭 이름 (보고만). 열렸거나 옛 에이전트면 없음.')
    body_age_s: float | None = Field(default=None, ge=0, le=86400, allow_inf_nan=False,
        exclude_if=lambda value: value is None,
        description='Go2 본체 상태 (lowstate) 를 마지막으로 받은 뒤 지난 초 (보고만). 한 번도 못 받았거나 옛 에이전트면 없음.')
    unlock_refused: UnlockRefused | None = None
    stop_gen: Sequence
    stop_ref: Sequence
    applied: Vector3
    mode: str = Field(max_length=64)
    devices_changed: list[Device] | None = None

    @model_validator(mode='after')
    def unique_devices(self):
        if self.devices_changed is not None and len({d.key for d in self.devices_changed}) != len(self.devices_changed):
            raise ValueError('duplicate device key')
        return self


class AgentPing(AgentInput):
    t: Literal['ping']
    ping_id: str | None = Field(default=None, max_length=64)
    # 12/04 Codex 6차: 에이전트 왕복 측정 순번. 새 서버는 바로 AgentRttEcho 로 되돌려 준다 (옛 서버는 무시)
    probe: int | None = Field(default=None, ge=0, le=2**31 - 1)


class AgentEvent(AgentInput):
    t: Literal['event']
    code: str = Field(min_length=1, max_length=128)
    severity: Literal['INFO', 'WARN', 'ERROR', 'info', 'warn', 'error']
    robot_at: UTCDateTime | None
    data: dict[str, JsonValue]
    agent_instance_id: UUID = omitted()
    report_seq: Sequence = omitted()
    monotonic_s: float = omitted(ge=0, strict=True)

    @model_validator(mode='after')
    def storable_json(self):
        import json
        # Also checks finite numbers in recursive JsonValue leaves.
        json.dumps(self.data, ensure_ascii=False, allow_nan=False).encode('utf-8')
        if self.code == 'REMOTE_CONTROL_CHANGED' and type(self.data.get('held')) is not bool:
            raise ValueError('remote control events require a boolean held field')
        identity = {'agent_instance_id', 'report_seq', 'monotonic_s'} & self.model_fields_set
        if identity and len(identity) != 3:
            raise ValueError('report identity and monotonic time must be supplied together')
        if self.code in DEMO_INCIDENT_CODES and (len(identity) != 3 or 'run_id' not in self.data):
            raise ValueError('demo incidents require durable run identity')
        if self.code in ('RUN_STARTED', 'RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED', 'RUN_WAYPOINT_SKIPPED',
                         'RUN_WAYPOINT_REVISITED'):
            if len(identity) != 3:
                raise ValueError('run events require durable report identity')
        if self.code == 'RUN_STARTED':
            RunStarted.model_validate(self.data)
        if self.code == 'RUN_SENSOR_LOG_RECORDED':
            if len(identity) != 3:
                raise ValueError('sensor logs require durable report identity')
            RunBatteryLog.model_validate(self.data)
        if self.code == 'RUN_CONFIRMATION_REQUESTED':
            if len(identity) != 3:
                raise ValueError('confirmation requests require durable report identity')
            RunConfirmationRequest.model_validate(self.data)
        if self.code == 'RUN_CONFIRMATION_ANSWERED':
            raise ValueError('confirmation answers are issued by the server')
        if self.code == 'RUN_GAS_ALERT':
            if len(identity) != 3:
                raise ValueError('gas alerts require durable report identity')
            RunGasAlert.model_validate(self.data)
        if self.code in ('RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED', 'RUN_WAYPOINT_SKIPPED', 'RUN_WAYPOINT_REVISITED'):
            payload = {'RUN_WAYPOINT_ARRIVED': RunWaypointArrived, 'RUN_WAYPOINT_RECORDED': RunWaypointRecorded,
                       'RUN_WAYPOINT_SKIPPED': RunWaypointSkipped,
                       'RUN_WAYPOINT_REVISITED': RunWaypointRevisited}[self.code].model_validate(self.data)
            if (payload.agent_instance_id != self.agent_instance_id
                    or payload.report_seq != self.report_seq
                    or payload.monotonic_s != self.monotonic_s):
                raise ValueError('waypoint event identity must match report envelope')
        return self


class AgentRunUpdate(AgentInput):
    t: Literal['run.update']
    run_id: UUID
    # Transitional server input: existing Session producers still use these names.
    status: RunStatus | Literal['RUNNING', 'ABORTED']
    step: Sequence
    progress: Progress | None
    path_deviation_m: float | None = None
    fail_code: str | None = None
    wait_reason: RunWaitReason | None = None
    agent_instance_id: UUID = omitted()
    report_seq: Sequence = omitted()
    monotonic_s: float = omitted(ge=0, strict=True)

    @model_validator(mode='after')
    def paused_reason(self):
        identity = {'agent_instance_id', 'report_seq', 'monotonic_s'} & self.model_fields_set
        if identity and len(identity) != 3:
            raise ValueError('report identity and monotonic time must be supplied together')
        if self.wait_reason is not None and self.status != 'PAUSED':
            raise ValueError('wait_reason is only valid while PAUSED')
        if self.fail_code in ('LINK_LOST', 'STOPPED_BY_USER', 'RECORDING_UNAVAILABLE', 'SIM_SELF_STOP'):
            raise ValueError('pause reasons are not failure codes')
        return self


class RunRecorded(Contract):
    """Data receipt after DB commit; never an execution permission."""
    t: Literal['run.recorded'] = 'run.recorded'
    agent_instance_id: UUID
    report_seq: Sequence


class DurableAgentRunUpdate(AgentRunUpdate):
    """Required for every new persistent run transition; legacy input is read-only."""
    status: RunStatus
    agent_instance_id: UUID
    report_seq: Sequence
    monotonic_s: float = Field(ge=0, strict=True)


class DurableAgentEvent(AgentEvent):
    """Required for all events attached to a persistent run, including diagnostics."""
    agent_instance_id: UUID
    report_seq: Sequence
    monotonic_s: float = Field(ge=0, strict=True)

    @model_validator(mode='after')
    def proven_start(self):
        UUID(str(self.data.get('run_id')))
        if self.code == 'RUN_STARTED':
            ProvenRunStarted.model_validate(self.data)
        return self


RunReportTransientCode = Literal['RUN_REPORT_SEQUENCE', 'RUN_REPORT_STORAGE']
RunReportPermanentCode = Literal['RUN_REPORT_OWNER', 'RUN_REPORT_MAP', 'RUN_REPORT_PLAN',
                                  'RUN_REPORT_STATE', 'RUN_REPORT_STEP', 'RUN_REPORT_PROVENANCE',
                                  'RUN_REPORT_CONFLICT', 'RUN_REPORT_INSTANCE', 'RUN_REPORT_ROBOT',
                                  'RUN_REPORT_NOT_FOUND', 'RUN_REPORT_INVALID']


class RunReportRejected(Contract):
    """Data rejection, never a commit ACK or an instruction to resume execution."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    t: Literal['run.report_rejected'] = 'run.report_rejected'
    agent_instance_id: UUID
    report_seq: Sequence
    run_id: UUID | None
    disposition: Literal['RETRY', 'QUARANTINE']
    code: RunReportTransientCode | RunReportPermanentCode
    expected_report_seq: Sequence = omitted()

    @model_validator(mode='after')
    def disposition_matches_code(self):
        retry = self.code in ('RUN_REPORT_SEQUENCE', 'RUN_REPORT_STORAGE')
        if (self.disposition == 'RETRY') != retry:
            raise ValueError('transient reports retry; permanent reports quarantine')
        expected = 'expected_report_seq' in self.model_fields_set
        if expected != (self.code == 'RUN_REPORT_SEQUENCE'):
            raise ValueError('only sequence gaps require expected_report_seq')
        return self


class AgentCmdAck(AgentInput):
    t: Literal['cmd.ack']
    seq: int = Field(ge=-1, le=MAX_SAFE_INTEGER, strict=True)
    applied: Vector3
    reason: str | None = None


class AgentMedia(AgentInput):
    t: Literal['media']
    kind: Literal['photo']
    run_id: UUID | None = None
    step: Sequence | None = None
    upload_id: UUID


class PhoneRevocationItem(Contract):
    jtis: list[UUID] | None = Field(default=None, min_length=1, max_length=64)
    sub: UUID | None = None
    device: UUID | None = None
    until: Sequence

    @model_validator(mode='after')
    def selector(self):
        if (self.jtis is None) == (self.sub is None) or (self.device is not None and self.sub is None):
            raise ValueError('exactly one revocation selector required')
        return self


class AgentPhoneRevoke(Contract):
    t: Literal['phone.revoke'] = 'phone.revoke'
    seq: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)]
    items: list[PhoneRevocationItem] = Field(min_length=1, max_length=16)


class AgentPhoneRevokeAck(AgentInput):
    t: Literal['phone.revoke.ack']
    seq: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)]



class MappingStart(Contract):
    floor_id: UUID
    source: LiveMappingSource | Literal['legacy'] = Field(default='legacy',
        description='Omitted source preserves legacy four-key commands; send point_lio explicitly for the Point-LIO/GLIM pipeline.')
    name: str = Field(default='로봇이 만든 지도', min_length=1, max_length=40)

    @model_validator(mode='after')
    def live_source(self):
        if self.source != 'legacy' and mapping_adapter(self.source).role != 'live':
            raise ValueError('A mapping session starts with a live source')
        return self


class MappingAction(Contract):
    session_id: UUID


class MappingPreview(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    resolution: float = Field(ge=0.1, le=100)
    cells: list[tuple[int, int]] = Field(max_length=2000)
    robot: tuple[float, float, float] | None = None
    path: list[tuple[float, float]] = Field(max_length=256)


MAPPING_REPORT_BYTES = 65536
MAPPING_DELTA_CELLS = 2000
MAPPING_VOXEL_CELLS = 500_000
MAPPING_VOXEL_PAGE_CELLS = 512
MAPPING_VOXEL_PAGE_BYTES = 65_536
MAPPING_BUNDLE_BYTES = 50 * 1024 * 1024
MappingPhase = Literal['START_REQUESTED', 'STARTED', 'SAVE_REQUESTED', 'SLAM_SAVED', 'UNKNOWN', 'FAILED']
MappingIndex = Annotated[int, Field(strict=True, ge=-200000, le=200000)]
MappingCell = tuple[MappingIndex, MappingIndex, MappingIndex]


class MappingTimes(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    server_received_at: UTCDateTime | None = None
    start_requested_at: UTCDateTime | None = None
    save_requested_at: UTCDateTime | None = None
    command_forwarded_at: UTCDateTime | None = None
    start_forwarded_at: UTCDateTime | None = None
    save_forwarded_at: UTCDateTime | None = None
    start_ack_at: UTCDateTime | None = None
    save_ack_at: UTCDateTime | None = None
    agent_received_at: UTCDateTime | None = None
    command_published_at: UTCDateTime | None = None
    slam_ack_at: UTCDateTime | None = None
    first_data_at: UTCDateTime | None = None
    last_data_at: UTCDateTime | None = None
    saved_at: UTCDateTime | None = None


class MappingVoxels(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    """Cell lower corner = index * .05 in frame; reset replaces the revision."""
    revision: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    seq: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    reset: bool = False
    resolution: Literal[0.05] = 0.05
    frame_id: str = Field(min_length=1, max_length=80)
    added: list[MappingCell] = Field(default_factory=list, max_length=MAPPING_DELTA_CELLS)
    removed: list[MappingCell] = Field(default_factory=list, max_length=MAPPING_DELTA_CELLS)

    @model_validator(mode='after')
    def bounded(self):
        if len(self.added) + len(self.removed) > MAPPING_DELTA_CELLS:
            raise ValueError('At most 2000 changed voxel cells')
        return self


class MappingVoxelChange(Contract):
    cell: MappingCell
    seq: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)


class MappingVoxelPage(Contract):
    """Latest cell states, not an event log; since uses revision-local voxel seq."""
    session_id: UUID
    revision: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    seq: int = Field(ge=0, le=MAX_SAFE_INTEGER, strict=True)
    reset: bool
    reset_seq: int = Field(ge=0, le=MAX_SAFE_INTEGER, strict=True)
    resolution: Literal[0.05] = 0.05
    frame_id: str | None = Field(max_length=80)
    added: list[MappingVoxelChange] = Field(max_length=MAPPING_VOXEL_PAGE_CELLS)
    removed: list[MappingVoxelChange] = Field(max_length=MAPPING_VOXEL_PAGE_CELLS)
    next_cursor: str | None = Field(max_length=1024)

    @model_validator(mode='after')
    def bounded(self):
        if len(self.added) + len(self.removed) > MAPPING_VOXEL_PAGE_CELLS:
            raise ValueError('Voxel page exceeds cell limit')
        if len(self.model_dump_json().encode()) > MAPPING_VOXEL_PAGE_BYTES:
            raise ValueError('Voxel page exceeds byte limit')
        return self


# SLAM post-processing (raw upload → GLIM offline → top view · points · 3DGS), fh_server/mapping_post.py.
MappingPostState = Literal['WAITING_UPLOAD', 'QUEUED', 'RUNNING', 'DONE', 'FAILED']
MappingPostStage = Literal['GLIM', 'TOPVIEW', 'POINTS', 'SPLAT']
MappingPostStageResult = Literal['PENDING', 'DONE', 'SKIPPED', 'FAILED']
MappingPostOutput = Literal['topview.png', 'topview.json', 'points.ply', 'points.glb', 'splat.ply']
MAPPING_RAW_MAX_BYTES = 4_000_000_000
MAPPING_RAW_MAX_FILES = 4096


class MappingRawFile(Contract):
    name: str = Field(min_length=1, max_length=129, pattern=r'^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(/[A-Za-z0-9_][A-Za-z0-9_.-]{0,63})?$')
    size: int = Field(ge=0, le=MAPPING_RAW_MAX_BYTES, strict=True)
    sha256: str = Field(pattern=r'^[0-9a-fA-F]{64}$')


class MappingRawComplete(Contract):
    files: list[MappingRawFile] = Field(min_length=1, max_length=MAPPING_RAW_MAX_FILES)


class MappingRawStatus(Contract):
    session_id: UUID
    state: MappingPostState | None
    files: dict[str, int]


class MappingPostSummary(Contract):
    raw_points: int = Field(ge=0)
    points: int = Field(ge=0)
    poses: int = Field(ge=0)
    floor_z: float
    leveled_deg: float = Field(ge=0, le=90)
    grid: tuple[int, int]
    resolution: float = Field(gt=0)
    path_length_m: float = Field(ge=0)
    # Seconds cut from the start of the bag before GLIM (stand-up transient + settle); None for a GLIM dump input.
    glim_skip_s: float | None = Field(ge=0)
    glim_skip_reason: Literal['standup', 'no_standup', 'no_odom'] | None


class MappingPostSplat(Contract):
    status: Literal['DONE', 'SKIPPED', 'FAILED', '미구현']
    reason: str | None = Field(default=None, max_length=200)
    code: str | None = Field(default=None, max_length=80)
    gaussians: int | None = Field(default=None, ge=0)
    iterations: int | None = Field(default=None, ge=0)
    frames: int | None = Field(default=None, ge=0)
    train_frames: int | None = Field(default=None, ge=0)
    test_frames: int | None = Field(default=None, ge=0)
    image_size: tuple[int, int] | None = None
    psnr_train: float | None = None
    psnr_test: float | None = None
    extrinsic: Literal['configured', 'guess'] | None = None
    clock_offset_s: float | None = None
    seconds: float | None = Field(default=None, ge=0)
    gpu_peak_mib: float | None = Field(default=None, ge=0)


class MappingPostJob(Contract):
    """GET /robots/{r}/slam/{s}/post. progress = finished stages / 4; outputs maps a file name to its download path."""
    session_id: UUID
    state: MappingPostState
    stage: MappingPostStage | None
    stages: dict[MappingPostStage, MappingPostStageResult]
    input_kind: Literal['rosbag', 'glim_dump'] | None
    progress: float = Field(ge=0, le=1)
    received_bytes: int | None = Field(ge=0)
    # WAITING_UPLOAD only: the agent's whole upload size when it sends PUT ...raw?total=. null = unknown (older agent).
    expected_bytes: int | None = Field(default=None, ge=0)
    outputs: dict[MappingPostOutput, str]
    summary: MappingPostSummary | None
    splat: MappingPostSplat | None
    error_code: str | None = Field(max_length=80)
    reason: str | None = Field(max_length=200)
    attempts: int = Field(ge=0)
    # DONE and published: the floor's new approved map version (2D top view + 3D model). Open it in the map tab.
    map_version_id: UUID | None = None
    created_at: UTCDateTime
    updated_at: UTCDateTime


class MappingGrid(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    """Snapshot row-major from bottom left; 0 unknown / 1 free / 2 occupied."""
    revision: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    resolution: Literal[0.05] = 0.05
    frame_id: str = Field(min_length=1, max_length=80)
    origin: tuple[float, float, float]
    floor_z: float
    width: int = Field(ge=1, le=4096, strict=True)
    height: int = Field(ge=1, le=4096, strict=True)
    cells: list[Literal[0, 1, 2]] = Field(max_length=4_000_000)

    @model_validator(mode='after')
    def shape(self):
        if len(self.cells) != self.width * self.height or self.origin[2] != 0:
            raise ValueError('Grid length must match dimensions; world axes require zero origin yaw')
        return self


class MappingStamp(Contract):
    sec: int = Field(strict=True, ge=0, le=MAX_SAFE_INTEGER)
    nanosec: int = Field(strict=True, ge=0, le=999999999)


class MappingGridTile(Contract):
    """64x64 world-aligned cells, lower left at (x*3.2,y*3.2)."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    revision: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    tile_seq: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    x: int = Field(ge=-3125, le=3124, strict=True)
    y: int = Field(ge=-3125, le=3124, strict=True)
    resolution: Literal[0.05] = .05
    size: Literal[64] = 64
    frame_id: str = Field(min_length=1, max_length=80)
    floor_z: float
    cells: list[Literal[0, 1, 2]] = Field(min_length=4096, max_length=4096)


class MappingTilePage(Contract):
    session_id: UUID
    revision: int
    update_seq: int
    tiles: list[MappingGridTile] = Field(max_length=4)
    next_cursor: int | None


class MappingOdom(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    source: str = Field(default=DEFAULT_ODOM_SOURCE, min_length=1, max_length=160)
    provider: MappingSource = DEFAULT_MAPPING_SOURCE
    frame_id: str = Field(min_length=1, max_length=80)
    stamp: MappingStamp
    display_stamp: UTCDateTime | None = None
    x: float
    y: float
    z: float
    yaw: float


class MappingBundle(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    """Final agent-computed pair; both artifacts share revision and frame, no server projection."""
    session_id: UUID
    source: MappingSource = DEFAULT_FINAL_SOURCE
    odom: MappingOdom | None = None
    revision: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    frame_id: str = Field(min_length=1, max_length=80)
    resolution: Literal[0.05] = 0.05
    voxels: list[MappingCell] = Field(min_length=1, max_length=MAPPING_VOXEL_CELLS)
    grid: MappingGrid
    slam_save: Literal['SLAM_SAVED', 'UNKNOWN', 'FAILED']
    times: MappingTimes | None = None

    @model_validator(mode='after')
    def pair(self):
        if self.grid.revision != self.revision or self.grid.frame_id != self.frame_id:
            raise ValueError('Both maps must share revision and frame')
        if self.odom and self.odom.frame_id != self.frame_id:
            raise ValueError('Final pose must share the final map frame')
        if mapping_adapter(self.source).role != 'final' and self.slam_save == 'SLAM_SAVED':
            raise ValueError('Only the configured final provider can confirm a final save')
        return self


class MappingReportRejection(Contract):
    code: str = Field(max_length=80)
    reason: str = Field(max_length=200)
    received_at: UTCDateTime


class MappingPointLioStatus(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    active: bool | None
    fresh: bool
    pose_age_s: float | None = Field(ge=0)
    cloud_age_s: float | None = Field(ge=0)
    position_valid: bool | None
    reason_code: Literal['MISSING_DATA', 'STALE', 'POSITION_OUT_OF_RANGE', 'POSITION_JUMP',
                         'STAMP_REGRESSION', 'FRAME_MISMATCH', 'STAMP_SKEW', 'INVALID_DATA'] | None
    reason: str | None = Field(max_length=200)
    position_m: tuple[float, float, float] | None = Field(description='Native Point-LIO origin x/y/z in metres, rounded to 2 decimals; may include rejected finite coordinates.')
    pose_hz: float = Field(ge=0, le=4096, description='Pose callbacks received in the preceding 1 second, capped at 4096.')
    cloud_hz: float = Field(ge=0, le=4096, description='Cloud callbacks received in the preceding 1 second, capped at 4096.')


class MappingGlimStatus(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    stage: Literal['OFF', 'STARTING', 'RECEIVING', 'SAVING', 'UNKNOWN']
    data_age_s: float | None = Field(ge=0)
    processed_chunks: int | None = Field(ge=0, le=MAX_SAFE_INTEGER)
    gpu: bool | None = Field(description='Null when the provider exposes no verified GPU evidence.')
    reason: str | None = Field(default=None, max_length=200)


class MappingSources(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    point_lio: MappingPointLioStatus
    glim: MappingGlimStatus
    reported_at: UTCDateTime | None = None  # server receipt; GET ages grow without new reports


class MappingGlimPreview(Contract):
    """Independent coarse cumulative snapshot, never final-save evidence or Point-LIO cells."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    source: Literal['glim'] = 'glim'
    seq: int = Field(ge=1, le=MAX_SAFE_INTEGER, strict=True)
    frame_id: str = Field(min_length=1, max_length=80)
    stamp: MappingStamp
    resolution: Literal[0.25] = .25
    cells: list[tuple[Annotated[int, Field(ge=-40000, le=40000, strict=True)],
                      Annotated[int, Field(ge=-40000, le=40000, strict=True)],
                      Annotated[int, Field(ge=-40000, le=40000, strict=True)]]] = Field(max_length=1024)


class MappingProgress(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    session_id: UUID
    floor_id: UUID
    status: Literal['STARTING', 'RUNNING', 'SAVING', 'FINALIZING', 'UNKNOWN', 'SAVED', 'RECEIVED_ONLY', 'FAILED', 'CANCELLED']
    distance_m: float = Field(default=0, ge=0, le=1000000)
    point_count: int = Field(default=0, ge=0, le=5000000)
    elapsed_s: float = Field(default=0, ge=0, le=1000000000)
    error_code: str | None = Field(default=None, max_length=80)
    reason: str | None = Field(default=None, max_length=200)
    preview: MappingPreview | None = None
    sources: MappingSources | None = None
    glim_preview: MappingGlimPreview | None = None
    map_version_id: UUID | None = None
    terrain_id: str | None = Field(default=None, max_length=100)
    source: MappingSource | Literal['legacy'] | None = None
    pipeline: Literal['point_lio+glim'] | None = None
    final_source: FinalMappingSource | None = None
    name: str | None = Field(default=None, max_length=40)
    phase: MappingPhase | None = None
    command_id: UUID | None = None
    revision: int | None = Field(default=None, ge=1, le=MAX_SAFE_INTEGER)
    update_seq: int | None = Field(default=None, ge=1, le=MAX_SAFE_INTEGER)
    voxels: MappingVoxels | None = None
    grid: MappingGrid | None = None
    tiles: list[MappingGridTile] | None = Field(default=None, max_length=4)
    odom: MappingOdom | None = None
    times: MappingTimes | None = None
    slam_save: Literal['SLAM_SAVED', 'UNKNOWN', 'FAILED'] | None = None
    terrain_status: Literal['PENDING', 'READY', 'FAILED', 'SKIPPED_UNCONFIRMED_SAVE'] | None = None
    last_report_rejection: MappingReportRejection | None = None
    # Server-owned: True after POST .../slam/pause until resume/save/cancel. Points are not added while paused.
    paused: bool | None = None


class AgentMappingUpdate(MappingProgress):
    t: Literal['slam.update'] = 'slam.update'


class AgentMappingCommand(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    t: Literal['slam'] = 'slam'
    # pause/resume (A1 «잠시 멈춤»): Point-LIO pipeline only; the agent stops adding points, keeps poses and raw recording.
    op: Literal['start', 'save', 'cancel', 'pause', 'resume']
    session_id: UUID
    floor_id: UUID
    source: MappingSource | Literal['legacy'] | None = Field(default=None, exclude_if=lambda v: v is None)
    final_source: FinalMappingSource | None = Field(default=None, exclude_if=lambda v: v is None)
    pipeline: Literal['point_lio+glim'] | None = Field(default=None, exclude_if=lambda v: v is None)
    command_id: UUID | None = Field(default=None, exclude_if=lambda v: v is None)
    requested_at: UTCDateTime | None = Field(default=None, exclude_if=lambda v: v is None)
    revision: int | None = Field(default=None, ge=1, exclude_if=lambda v: v is None)
    # start 에만 (point_lio). 에이전트가 이 걸음으로 바꾼 뒤 지도 길을 켠다 (mai 12/01 03:06, 조종권 무관).
    # 옛 에이전트는 모르는 칸을 버리고 바꾸지 않은 채 스캔한다. legacy 프레임에는 넣지 않는다 (네 칸 그대로).
    gait: Literal['classic'] | None = Field(default=None, exclude_if=lambda v: v is None)

class AgentVoiceReply(AgentInput):
    t: Literal['voice.reply']
    cue: VoiceReplyCue


class AgentGoalState(AgentInput):
    """에이전트 -> 서버: 찍은 목표의 상태 (약속 판 1.1). 서버는 robot 을 붙여 ScreenGoalState 로 화면에 낸다.
    path 는 planning 끝에 한 번 (map 또는 odom 좌표 m), remaining_m 은 moving 동안 1 Hz 안팎."""
    t: Literal['goal.state']
    goal_id: UUID
    state: GoalStateName
    reason: GoalReason | None = None
    path: list[tuple[GoalCoordinate, GoalCoordinate]] | None = Field(default=None, max_length=2000)
    remaining_m: Annotated[float, Field(ge=0, le=100000, allow_inf_nan=False)] | None = None
    policy: GoalPolicy
    marks: list[GoalMark] | None = Field(default=None, max_length=200)  # 판 1.2
    index: Annotated[int, Field(ge=0, le=199)] | None = None
    nav: GoalNav | None = Field(default=None, exclude_if=lambda v: v is None)  # 판 1.5
    nav_why: GoalNavWhy | None = Field(default=None, exclude_if=lambda v: v is None)


AgentMessage = Annotated[AgentHello | AgentState | AgentPing | AgentEvent | AgentRunUpdate | AgentCmdAck | AgentMedia | AgentPhoneRevokeAck | AgentMappingUpdate | AgentVoiceReply | AgentGoalState,
                         Field(discriminator='t')]


AgentLockCause = Literal[
    'unknown', 'user_stop', 'lease_release', 'lease_expired',
    'lease_take', 'lease_transfer', 'run_takeover', 'transfer_canceled',
    'screen_hidden', 'access_revoked', 'robot_changed', 'screen_auth_revoked',
    'screen_policy_stale', 'screen_disconnected', 'agent_auth_revoked', 'agent_policy_stale',
    'agent_connected', 'agent_disconnected', 'agent_silent', 'field_approval_revoked',
    'audit_unavailable', 'run_finished', 'transfer_access_lost', 'archive_blocked',
    'drive_command_rejected', 'drive_frame_invalid', 'drive_settings_changed',
    'scheduled_run', 'run_paused', 'admin_takeover', 'remote_takeover',
]


class AgentLease(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields("cause"))
    cause: AgentLockCause | None = Field(default=None, exclude_if=lambda v: v is None)
    t: Literal['lease'] = 'lease'
    lease_id: UUID | None
    holder_type: Literal['USER'] | Annotated[str, Field(pattern=r'^RUN:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')] | None


class AgentCommand(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields("user_id", "display_name", "voice", "follow_fence"))
    # 시뮬 로봇에만 (11/29): 서버가 확인한 조종권 주인. 데모 Hub 중계기가 이 사람으로 Hub 를 잡는다 (AgentUnlock 과 같음).
    user_id: UUID | None = Field(default=None, exclude_if=lambda v: v is None)
    display_name: str | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None)
    t: Literal['cmd'] = 'cmd'
    lease_id: UUID
    seq: Sequence
    axes: ScreenCommandAxes  # the screen's value unchanged: normalized, simulation SI or the trial table
    t_server: UTCDateTime
    # 음성 이동의 출처 (따라와 8 차 막음 2): drive = 말한 이동 · follow = 따라가기 제자리 돌기 (follow_fence 함께).
    # 에이전트는 음성 주인의 비영 cmd 를 이 표시가 맞을 때만 움직인다. 사람 · 앱 cmd 에는 없다.
    voice: Literal['drive', 'follow'] | None = Field(default=None, exclude_if=lambda v: v is None)
    follow_fence: UUID | None = Field(default=None, exclude_if=lambda v: v is None)


class AgentStop(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields("cause"))
    cause: AgentLockCause | None = Field(default=None, exclude_if=lambda v: v is None)
    t: Literal['stop'] = 'stop'
    by_user_id: UUID | None
    stop_ref: StopReference


class AgentUnlock(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields("user_id", "display_name"))
    # 서버가 확인한 조종권 주인 (11/28). 데모 Hub 가 서버 lease 를 조종자로 올릴 때 이름으로 쓴다.
    user_id: UUID | None = Field(default=None, exclude_if=lambda v: v is None)
    # 그 사람의 표시 이름 (11/28 웹 시뮬 탭). PhoneState.holder_name 으로 보인다. 모르면 생략.
    display_name: str | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None)
    t: Literal['unlock'] = 'unlock'
    lease_id: UUID
    stop_gen: Sequence


class AgentFollowCapture(Contract):
    """Arm the front camera for a new acquisition under the confirmed follow lease."""
    t: Literal['follow.capture'] = 'follow.capture'
    lease_id: UUID
    fence: UUID


class AgentServerPing(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('features'))
    t: Literal['ping'] = 'ping'
    t_server: UTCDateTime
    ping_id: str | None = Field(default=None, max_length=64)
    # 이 서버가 받는 추가 칸. 'metrics' = AgentState.metrics, 'gait_message' = gait_result.message,
    # 'goal_nav' = goal.state nav · nav_why.
    # 옛 에이전트는 모르는 칸을 읽지 않는다.
    features: list[Literal['metrics', 'gait_message', 'goal_nav']] | None = Field(default=None, max_length=8, exclude_if=lambda v: v is None)


class AgentStreams(Contract):
    t: Literal['streams'] = 'streams'
    rgb: bool
    depth: bool
    lidar: bool
    map: bool


class AgentFieldApproval(Contract):
    t: Literal['field_approval'] = 'field_approval'
    expires_at: UTCDateTime | None


class AgentLimits(Contract):
    """로봇별 속도 상한 (11/29 D22). 시뮬 에이전트가 붙을 때 한 번, 로봇 설정에서 바꿀 때마다 간다.
    에이전트는 적용 출력의 |(vx, vy)| 를 이 값으로 줄인다 (방향 · wz 그대로). null = 상한 없음. 옛 에이전트는 모르는 t 를 버린다."""
    t: Literal['limits'] = 'limits'
    max_speed_mps: RobotSpeedCap | None


class AgentSimCharge(Contract):
    """Demo simulation robot on the charger (S16, 11/29): scheduler.py sends it while a BATTERY_SWAP slot covers
    now (same rule as RobotAvailability CHARGING), once per connection and on every change. on=true carries the
    slot end (until) so a missed off frame never extends charging; on=false has until null. An on for a schedule
    slot carries its id (slot, the BATTERY_SWAP row UUID; null for a dock charge). swapped is a state, not an event
    (Codex VERIFY-AME2-C5 · C6): the slot id of this robot's last battery swap the scheduler recorded as complete
    (the slot ran in the DB to the end its first on carried, not ended early or shortened; a person's or an early
    off never completes one), on every frame, also resent on reconnect. A fixed sim's child goes to 100 % once for
    that id, and only when it is the slot it charged for (apps/simagent/child.mjs). The MuJoCo agent turns it into
    the child's charge line (apps/simagent/README.md). Other agents ignore it."""
    t: Literal['sim.charge'] = 'sim.charge'
    on: StrictBool
    until: UTCDateTime | None
    slot: UUID | None = None
    swapped: UUID | None = None

    @model_validator(mode='after')
    def deadline_only_when_on(self):
        if self.on != (self.until is not None):
            raise ValueError('until required when on, null when off')
        if self.slot is not None and not self.on:
            raise ValueError('slot only on an on')
        return self


class AgentAction(Go2ActionRequest):
    t: Literal['action'] = 'action'
    request_id: str = Field(min_length=1, max_length=128)
    lease_id: UUID


class AgentPosture(Contract):
    t: Literal['posture'] = 'posture'
    request_id: str = Field(min_length=1, max_length=128)
    lease_id: UUID
    action: Literal['stand_up', 'stand_down']


class AgentGait(Contract):
    t: Literal['gait'] = 'gait'
    request_id: str = Field(min_length=1, max_length=128)
    lease_id: UUID
    gait: GaitName


class AgentRunStart(Contract):
    """ScreenRunStart 를 서버가 확인한 뒤 넘긴 꼴. user_id 는 서버가 인증한 요청자."""
    model_config = ConfigDict(json_schema_extra=optional_response_fields("start_from", "start_reason", "unattended"))
    t: Literal['run.start'] = 'run.start'
    request_id: str = Field(min_length=1, max_length=128)
    user_id: UUID
    lease_id: UUID
    run_id: UUID
    screen_id: UUID
    scenario_id: UUID
    scenario_version: int = Field(ge=1, strict=True)
    floor_id: UUID
    map_version_id: UUID
    assignment_id: UUID
    # 임무 넘기기와 경로 복구는 이 지점 (0 부터) 부터 시작한다. 앞 지점은 RUN_WAYPOINT_SKIPPED 로 남긴다.
    start_from: int | None = Field(default=None, ge=0, le=200, strict=True, exclude_if=lambda v: v is None)
    start_reason: Literal['ROUTE_RECOVERY'] | None = Field(default=None, exclude_if=lambda v: v is None)
    # 서버 예약기가 근무조 칸 (schedule_slots.duty) 을 RUN 조종권으로 시작할 때만 true: 운영자 확인 무응답을
    # 「확인 없음」 으로 넘긴다. 화면 run.start 에는 이 필드가 없다 (12/03 재검토 1 · 2).
    unattended: Literal[True] | None = Field(default=None, exclude_if=lambda v: v is None)


class AgentRunControl(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields("resume_from"))
    t: Literal['run.control'] = 'run.control'
    request_id: str = Field(min_length=1, max_length=128)
    user_id: UUID
    lease_id: UUID
    run_id: UUID
    screen_id: UUID
    op: AgentRunControlOp
    # ScreenRunControl.resume_from 그대로 (팀장 11/28 19:24 · 이전 지점 18:59): resume 때만. 다시 갈 지점 순번 (0 부터). 지점 수 이하
    # (지점 수 = 남은 지점을 모두 건너뜀). 없으면 에이전트가 정한다: 사람이 조종하는 동안 지금 지점의 도착
    # 조건이 맞았으면 그다음 지점, 아니면 지금 지점. 건너뛴 지점은 사건 RUN_WAYPOINT_SKIPPED 로 남는다.
    resume_from: int | None = Field(default=None, ge=0, le=200, strict=True, exclude_if=lambda v: v is None)

    @model_validator(mode='after')
    def resume_only(self):
        if self.resume_from is not None and self.op != 'resume':
            raise ValueError('resume_from is only for resume')
        return self


class AgentVoiceRouting(Contract):
    t: Literal['voice.routing'] = 'voice.routing'
    output: VoiceReplyOutput


class AgentVoiceWake(Contract):
    """로봇 마이크 깨움 듣기 (RobotWake). 붙을 때 한 번 · 바뀔 때마다. 꺼지면 에이전트는 정지 말만 듣는다."""
    t: Literal['voice.wake'] = 'voice.wake'
    enabled: StrictBool


class ScreenVoiceReply(Contract):
    t: Literal['voice.reply'] = 'voice.reply'
    robot: UUID
    cue: VoiceReplyCue


class MapAlignmentSet(Contract):
    """지도 위치 맞추기 (재위치 추정 1 단계, 11/30). 운영자가 로봇이 지금 서 있는 자리와 방향을 승인 지도 판 위에 찍는다.
    좌표는 map_version_id 의 틀 (m · rad, ChargePose 와 같음). 그 층의 지금 승인 판만 받는다. 실기 로봇만."""
    floor_id: UUID
    map_version_id: UUID
    x: float = Field(strict=True, allow_inf_nan=False, ge=-10000, le=10000)
    y: float = Field(strict=True, allow_inf_nan=False, ge=-10000, le=10000)
    yaw: float = Field(strict=True, allow_inf_nan=False, ge=-math.pi, le=math.pi)


class MapAlignment(MapAlignmentSet):
    """저장된 지도 위치 맞추기. 새로 찍을 때마다 alignment_id 가 바뀐다. 에이전트가 실제로 맞췄는지는
    로봇 location 의 floor_id · map_version_id 가 이 값과 같아지는지로 본다 (에이전트가 맞추지 못하면 null 로 남는다)."""
    alignment_id: UUID
    set_by: UUID
    set_at: UTCDateTime


class AgentMapRaster(Contract):
    """재위치 추정 2 단계: 그 지도 판 격자의 정체 (MapVersion 의 image_sha256 · resolution · origin · 크기).
    에이전트는 GET /api/v1/agent/map-alignment/image?map_version_id= 로 받아 sha256 을 맞춰 본 뒤 점군과 대 본다."""
    image_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    resolution: float = Field(gt=0, le=10)
    origin_x: float
    origin_y: float
    origin_yaw: float
    width: int = Field(ge=1)
    height: int = Field(ge=1)


class AgentMapAlignmentPose(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('raster'))
    # null 이거나 없으면 손으로 찍은 변환 그대로 (점군 다듬기 없음, confidence null).
    raster: AgentMapRaster | None = None
    alignment_id: UUID
    floor_id: UUID
    map_version_id: UUID
    x: float = Field(allow_inf_nan=False, ge=-10000, le=10000)
    y: float = Field(allow_inf_nan=False, ge=-10000, le=10000)
    yaw: float = Field(allow_inf_nan=False, ge=-math.pi, le=math.pi)


class AgentMapAlignment(Contract):
    """서버 → 실기 에이전트 지도 위치 맞추기. anchor=true: 운영자가 방금 찍었다 (로봇이 지금 그 자리), 에이전트는 받는 순간의
    Point-LIO odom 과 짝지어 odom → 지도 변환을 만든다. anchor=false: 다시 붙을 때 다시 보냄, 에이전트가 같은 alignment_id 를
    이미 쥐고 있을 때만 그대로 두고 아니면 지운다 (로봇이 그 사이 움직였을 수 있어 새로 짝짓지 않는다). alignment=null: 지움.
    에이전트는 odom 끊김 · 튐 · 관측 멈춤 때 스스로 지운다. 옛 에이전트는 모르는 t 를 버린다."""
    t: Literal['map.align'] = 'map.align'
    anchor: StrictBool
    alignment: AgentMapAlignmentPose | None

    @model_validator(mode='after')
    def anchor_needs_alignment(self):
        if self.anchor and self.alignment is None:
            raise ValueError('anchor requires alignment')
        return self


class AgentGoal(GoalPoint):
    """서버 -> 에이전트: 확인한 ScreenGoal (request_id = 화면 id)."""
    model_config = ConfigDict(json_schema_extra=optional_response_fields('goal_auth', 'ttl_ms', 't_server', 'follow_fence'))
    # body (12/05 음성 「2m 전진해」): 받은 순간 로봇 몸 기준 (x 앞 · y 왼쪽, m). 에이전트가 그때 자기 위치로 odom 점으로 바꾼다.
    # 화면 ScreenGoal 은 map · odom 만 (서버 음성 주인만 body 를 낸다)
    frame: Literal['map', 'odom', 'body']
    t: Literal['goal'] = 'goal'
    request_id: str = Field(min_length=1, max_length=128)
    lease_id: UUID
    # 참이면 이 서버가 목표 주행 맥박 (AgentGoalAuth) 을 보낸다: 에이전트는 받은 때부터 0.5 초 안에 맥박이 없으면
    # 목표를 0 으로 붙잡는다 (12/04). 옛 에이전트는 모르는 칸을 읽지 않는다.
    goal_auth: bool = False
    # goal_auth 일 때 최종 송신 순간의 남은 주행 권한 (ms, 최대 500) 과 서버 시각: 에이전트는 이 안에서만 맥박 없이 움직인다
    ttl_ms: int | None = Field(default=None, ge=0, le=500)
    t_server: UTCDateTime | None = None
    # 「따라와」 (12/06 04:32): 이 목표의 앞 속도 상한 (m/s). 주면 에이전트는 HiPAN 대신 격자 A* (깊이 막힘) 로 이 속도까지만.
    # 없으면 칸을 빼고 내보낸다 (옛 에이전트가 받던 모양 그대로)
    speed_max: float | None = Field(default=None, gt=0, le=1.5, exclude_if=lambda v: v is None)
    follow_fence: UUID | None = Field(default=None, exclude_if=lambda v: v is None)


class AgentGoalAuth(Contract):
    """서버 -> 에이전트: 목표 주행 맥박 (12/04 · Codex 3차). 에이전트 인증 · 쥔 화면 권한 · 현장 승인이 신선할 때만
    최종 송신 직전에 확인해 보낸다. ttl_ms = 그 순간 남은 유효 시간 (최대 500), seq = 연결마다 늘어나는 순번 (묵은 것 버림)."""
    t: Literal['goal.auth'] = 'goal.auth'
    goal_id: UUID
    seq: int = Field(ge=0)
    ttl_ms: int = Field(ge=0, le=500)
    t_server: UTCDateTime


class AgentRttEcho(Contract):
    """서버 -> 에이전트: AgentPing.probe 를 받자마자 되돌린다 (12/04 Codex 6차). 에이전트가 자기 monotonic 으로
    왕복 시간을 재어 목표 맥박의 ttl_ms 에서 뺀다. 서버 시각은 싣지 않는다."""
    t: Literal['rtt.echo'] = 'rtt.echo'
    probe: int = Field(ge=0, le=2**31 - 1)


class AgentGoalCancel(Contract):
    """서버 -> 에이전트: 목표 취소. HAND 는 막대 입력 (잠그지 않음), CANCELLED 는 화면 goal.cancel."""
    t: Literal['goal.cancel'] = 'goal.cancel'
    goal_id: UUID
    reason: GoalCancelReason
    # 화면 Delete (ScreenGoalCancel.last): 마지막 점만 뺀다. 거짓이면 칸을 빼고 내보낸다 (옛 에이전트가 받던 모양 그대로)
    last: bool = Field(default=False, exclude_if=lambda v: not v)


class ScreenGoalState(Contract):
    """서버 -> 화면 (약속 판 1.2). robot 과 robot_id 는 같은 값 (문서 이름 robot_id, 다른 서버 프레임 이름 robot)."""
    t: Literal['goal.state'] = 'goal.state'
    robot: UUID
    robot_id: UUID
    goal_id: UUID
    state: GoalStateName
    reason: GoalReason | None
    path: list[tuple[float, float]] | None
    remaining_m: float | None
    policy: GoalPolicy
    marks: list[GoalMark] | None = None
    index: int | None = None
    nav: GoalNav | None = Field(default=None, exclude_if=lambda v: v is None)  # 판 1.5 (HiPAN · 격자와 까닭)
    nav_why: str | None = Field(default=None, exclude_if=lambda v: v is None)


SimEventKind = Literal['BATTERY_DRAIN', 'OVERHEAT', 'LINK_DROP', 'FALL', 'PUSH']
SIM_EVENT_PARAM = {'BATTERY_DRAIN': 'soc_pct', 'OVERHEAT': 'temp_c', 'LINK_DROP': 'seconds', 'FALL': None, 'PUSH': None}


class AgentSimEvent(Contract):
    """현실 사건 모의 (팀장 12/02 14:52 · 04:20 「방전 · 과열 같은 사건 약 10 %」, fh_server/sim_events.py). 서버가 씨앗 고정으로
    고른 시뮬 · 데모 로봇의 순찰 도중 한 번 보낸다. 실기에는 보내지 않는다 (서버가 simulation 연결만 고른다).
    MuJoCo 에이전트가 몸으로 일으킨다: BATTERY_DRAIN 배터리가 soc_pct 로 떨어짐 (셀 이상), OVERHEAT 가장 뜨거운 관절이
    temp_c 까지 서서히 (지금보다 낮은 값이면 그 값까지 식음: 대신 맡긴 뒤 짐이 빠짐), LINK_DROP 서버 연결이 seconds 동안 끊김, FALL 몸이 옆으로 밀려 넘어짐,
    PUSH 옆에서 밀려 비틀거리다 버팀 (넘어질 뻔한 회복, 자세는 물리 그대로).
    kind 에 맞는 값 하나만 있고 나머지는 null. 다른 에이전트는 모르는 t 를 버린다."""
    t: Literal['sim.event'] = 'sim.event'
    event_id: UUID
    kind: SimEventKind
    soc_pct: float | None = Field(ge=1, le=100)
    temp_c: float | None = Field(ge=1, le=150)
    seconds: float | None = Field(ge=1, le=120)

    @model_validator(mode='after')
    def one_value_for_the_kind(self):
        want = SIM_EVENT_PARAM[self.kind]
        for name in ('soc_pct', 'temp_c', 'seconds'):
            if (getattr(self, name) is not None) != (name == want):
                raise ValueError(f'{self.kind}: {want or "no value"} only')
        return self


ServerAgentMessage = Annotated[
    AgentLease | AgentCommand | AgentStop | AgentUnlock | AgentFollowCapture | AgentServerPing | AgentStreams
    | AgentPhoneRevoke | RunRecorded | RunReportRejected | AgentFieldApproval | AgentMappingCommand | AgentPosture | AgentAction | AgentGait
    | AgentRunStart | AgentRunControl | AgentLimits | AgentSimCharge | AgentSimEvent | AgentVoiceRouting | AgentVoiceWake | AgentMapAlignment | AgentGoal | AgentGoalCancel | AgentGoalAuth | AgentRttEcho, Field(discriminator='t')]


class ScreenServerPing(Contract):
    t: Literal['ping'] = 'ping'
    t_server: UTCDateTime


class ScreenReply(Contract):
    model_config = ConfigDict(json_schema_extra=lambda schema: schema.update(
        required=[key for key in schema.get('required', []) if key not in ('error', 'delivered')]))
    t: Literal['reply'] = 'reply'
    id: str
    ok: bool
    error: ErrorBody | None = None
    # Only on a successful `stop` reply; same meaning as StopAccepted.delivered.
    delivered: bool | None = Field(default=None, exclude_if=lambda v: v is None)


class ScreenLeaseUpdate(Contract):
    model_config = ConfigDict(json_schema_extra=lambda schema: schema.update(
        required=[key for key in schema.get('required', []) if key != 'lease_id']))
    t: Literal['lease'] = 'lease'
    robot: UUID
    holder: dict[str, Any] | None
    lease_id: UUID | None = None
    since: UTCDateTime | None
    # Only on the frame sent to the holder that lost the lease to an ORG_ADMIN (11/28), to the
    # robot's assignee taking it back (owner_takeover, 11/29), to the same person's other device
    # (same_user_handover, 11/29 20:09), or when the requested period (H1 · TODAY) ended
    # (lease_period_end, A4 11/29). holder.client_kind: 'web' | 'app' (None for a RUN holder).
    # 시뮬 · 데모 로봇의 예약 칸 (팀장 12/03 04:20): 시작 60 초 전 쥔 화면에 scheduled_run_soon (조종권은 그대로),
    # 시각이 되어 서버가 거두면 scheduled_run.
    # voice_takeover (팀장 12/04 01:20): 로봇이 들은 음성 자세 명령이 잠깐 조종권을 가져감 (끝나면 돌려줌).
    cause: Literal['admin_takeover', 'owner_takeover', 'same_user_handover', 'lease_period_end',
                   'scheduled_run_soon', 'scheduled_run', 'voice_takeover'] | None = Field(default=None, exclude_if=lambda v: v is None)
    # 이 화면 사용자가 누를 조종권 단추 (11/29 D11). 서버가 받는 사람마다 넣는다.
    lease_actions: LeaseAction | None = Field(default=None, exclude_if=lambda v: v is None)


class ScreenLeaseRequested(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('assignee', 'robot_name', 'duration'))
    t: Literal['lease.requested'] = 'lease.requested'
    robot: UUID
    request_id: UUID
    # id · display_name · role (id 는 11/29 18:04 부터)
    requester: dict[str, str]
    expires_at: UTCDateTime
    # SITE: 해당 현장 책임자, ADMIN: 총괄, OWNER: 옛 담당자 프레임.
    route: Literal['OWNER', 'ADMIN', 'SITE'] = 'OWNER'
    # 총괄 알림 「운영자 A 가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다」: 요청 때 그 로봇 담당자 (없으면 null) · 로봇 이름.
    assignee: Person | None = None
    robot_name: str | None = None
    # 요청한 기간 (LeaseDuration). 고르지 않았으면 null.
    duration: LeaseDuration | None = None


class ScreenLeaseResult(Contract):
    model_config = ConfigDict(json_schema_extra=lambda schema: schema.update(
        required=[key for key in schema.get('required', []) if key not in ('error', 'route')]))
    t: Literal['lease.result'] = 'lease.result'
    robot: UUID
    request_id: UUID | None
    result: Literal['ACCEPTED', 'DECLINED', 'TIMEOUT', 'CANCELED']
    error: str | None = None
    # 누가 답했는가. SITE: 현장 책임자 · ADMIN: 총괄 · OWNER: 옛 담당자 프레임.
    # ACCEPTED · DECLINED 에만 오고 TIMEOUT · CANCELED 에는 없다.
    route: Literal['OWNER', 'ADMIN', 'SITE'] | None = None


class ScreenGivePeople(Contract):
    """lease.give.list 의 답 (쥔 연결에만): 이 로봇을 지금 보고 있는 다른 사람의 연결. client: web (PC) | app (폰)."""
    t: Literal['lease.give.people'] = 'lease.give.people'
    robot: UUID
    people: list[dict[str, str]]


class ScreenLeaseOffered(Contract):
    """받는 사람 연결에만: 쥔 사람 (giver) 이 넘겨줍니다. expires_at 까지 lease.give.respond 로 답한다 (7 초)."""
    t: Literal['lease.offered'] = 'lease.offered'
    robot: UUID
    offer_id: UUID
    giver: dict[str, str]
    robot_name: str | None = None
    expires_at: UTCDateTime


class ScreenGiveResult(Contract):
    """넘겨주기 결과 (쥔 사람 · 받는 사람 두 연결). ACCEPTED 는 넘김 시작 (그 뒤 lease 프레임 · 정지 확인 실패는 lease.result).
    PENDING: 쥔 사람에게만, 창이 열렸음 (to · expires_at)."""
    model_config = ConfigDict(json_schema_extra=optional_response_fields('to', 'expires_at'))
    t: Literal['lease.give.result'] = 'lease.give.result'
    robot: UUID
    offer_id: UUID
    result: Literal['PENDING', 'ACCEPTED', 'DECLINED', 'TIMEOUT', 'CANCELED']
    to: dict[str, str] | None = None
    expires_at: UTCDateTime | None = None


class ScreenState(Contract):
    response_health: RobotResponseHealth | None = None
    model_config = ConfigDict(json_schema_extra=optional_response_fields(
        'safety_reason', 'latch_reason', 'field_gate', 'field_gate_reason', 'body_age_s', 'stop_applied', 'phone_relay', 'unlock_refused',
        'robot_info', 'posture', 'posture_result', 'action_result', 'response_health', 'slam_pose',
        'control', 'gait', 'gait_result', 'run', 'run_result', 'metrics', 'policy_map', 'remote_held', 'qr_wait', 'real_run_ready'))
    policy_map: StartMapState | None = Field(default=None, exclude_if=lambda value: value is None)
    # 음성 QR 등록 대기 (OWNER-1859): 에이전트 AgentState.qr_wait 그대로. 대기 아니거나 연결 없음이면 null.
    qr_wait: PairingQrWait | None = None
    remote_held: StrictBool | None = None
    posture: PostureState | None = None
    posture_result: PostureResult | None = None
    gait: GaitState | None = None
    gait_result: GaitResult | None = None
    run: 'RunSnapshot | None' = None
    real_run_ready: StrictBool | None = Field(default=None, exclude_if=lambda value: value is None)
    run_result: RunCommandResult | None = None
    action_result: ActionResult | None = None
    control: ControlMode | None = None
    robot_info: Go2RobotInfo | None = None
    slam_pose: 'SlamPoseFrame | None' = Field(default=None, exclude_if=lambda v: v is None)
    phone_relay: PhoneRelayState | None = None
    t: Literal['state'] = 'state'
    robot: UUID
    connection: Literal['ONLINE', 'OFFLINE']
    status: Literal['IDLE', 'TELEOP', 'RUNNING', 'PAUSED', 'STOP_LATCHED', 'ERROR'] | None
    battery: Battery | None
    location: Location | None
    devices: list[Device]
    speed: float | None
    latency_ms: float | None = Field(description='서버가 잰 에이전트 왕복 ms. metrics.rtt_ms 와 같은 값 (옛 화면 호환으로 둔다).')
    metrics: LiveMetrics | None = None
    latched: bool | None
    safety_reason: SafetyReason | None = None
    latch_reason: LatchReason | None = Field(default=None, description='RobotSummary.latch_reason 과 같은 값.')
    field_gate: FieldGate | None = Field(default=None, description=(
        'CLOSED면 앱 정지가 로봇에 가지 않는다. latched에 applied 0만으로 정지 출력을 뜻하지 않는다. 옛 에이전트는 null.'))
    field_gate_reason: FieldGateReason | None = Field(default=None, description=(
        'field_gate 가 CLOSED 일 때 닫힌 까닭 묶음 (에이전트 field_gate_cause 를 서버가 바꾼 값). '
        '열림 · 상태 없음 · 까닭을 보내지 않는 옛 에이전트는 null (화면은 중립 문구). 표시 전용.'))
    body_age_s: float | None = Field(default=None, ge=0, description=(
        'Go2 본체 상태를 마지막으로 받은 뒤 지난 초 (에이전트 보고 + 서버가 받은 뒤 지난 시간). '
        '상태 없음 · 옛 에이전트 · 본체 상태를 한 번도 못 받음은 null. 표시 전용 (「본체 상태 없음 N 초」).'))
    stop_applied: bool | None = Field(default=None, description=(
        '에이전트가 서버의 마지막 STOP(stop_ref)을 적용했다고 보고하면 true. 관문 닫힘 등 다른 잠금이면 false. '
        '상태 없음·오래됨·이 로봇에 보낸 STOP 없음·latched 가 true 가 아님(풀린 뒤)은 null. 사람 STOP 확인은 이 값이 true일 때만.'))
    unlock_refused: UnlockRefused | None = None
    stop_gen: Sequence | None
    applied: Vector3 | None


class RobotCreate(Contract):
    name: str = Field(min_length=1, max_length=128)
    owner_user_id: UUID | None = None


class RobotPatch(Contract):
    name: str = omitted(min_length=1, max_length=128)
    owner_user_id: UUID | None = omitted(description=(
        '담당 바꾸기는 총괄만 (시뮬 · 데모 · 실기 같음, 운영자는 403 FORBIDDEN). '
        '같은 조직의 활성 운영을 지정하며 null은 허용하지 않는다. 시뮬은 띄운 몸만 (쉬는 슬롯 409 SIM_ROBOT_IDLE).'))
    demo: bool = omitted(description='총괄만, 시뮬 로봇만 바꿀 수 있다. 실기는 409 DEMO_REQUIRES_SIMULATION.')
    equipment_tier: EquipmentTier | None = omitted(description='총괄만 바꾼다 (담당 운영자는 403 FORBIDDEN). null = 정하지 않음.')
    shift_group: ShiftGroup = omitted(description='운용 조. 총괄만 바꾼다 (담당 운영자는 403 FORBIDDEN). null 은 받지 않는다.')
    shift_crew: ShiftCrew | None = omitted(description=(
        '주간 · 야간 조. 총괄만 (403 FORBIDDEN). 시뮬 로봇만 (실기는 409 SHIFT_CREW_REQUIRES_SIMULATION). null = 교대에서 뺌.'))
    default_gait: GaitName | None = omitted(description='로봇 기본 걷기 모드. 총괄 또는 담당. null = 지움.')
    max_speed_mps: RobotSpeedCap | None = omitted(description=(
        '로봇별 속도 상한 m/s, 0 초과 · 시뮬 전진 상한 이하. 시뮬 로봇만 (실기는 409 SPEED_CAP_REQUIRES_SIMULATION: '
        '실기 출력은 정해진 속도 표라 자를 수 없다). 권한은 다른 로봇 설정과 같다. null = 지움 (정책 · 조직 상한 그대로).'))
    charge_pose: ChargePose | None = omitted(description='충전 자리 (복귀가 가는 곳). 권한은 다른 로봇 설정과 같다. null = 지움.')


class ArchivedRobot(Contract):
    """보관한 로봇 (로봇 설정 「삭제」, 11/29 D22). 지우지 않고 archived_at 만 찍는다. 되살리기는 POST /robots/{id}/restore."""
    id: UUID
    name: str
    model: str
    simulation: bool
    demo: bool
    robot_serial: str | None
    owner: Person | None = Field(description='보관 때 담당. 그 사람이 잠겼거나 보관됐으면 null.')
    archived_at: UTCDateTime


class ArchivedRobotList(Contract):
    items: list[ArchivedRobot]


class RobotCreated(Contract):
    robot: RobotSummary
    agent_token: str


class OperatorCount(Contract):
    user_id: UUID
    display_name: str
    robot_count: int = Field(ge=0)


class Dashboard(Contract):
    robots_total: int = Field(ge=0)
    robots_online: int = Field(ge=0)
    robots_attention: int = Field(ge=0)
    robots_running: int = Field(ge=0)
    approvals_pending: int = Field(ge=0)
    operators: list[OperatorCount]


class ScreenSubscriptionRevoked(Contract):
    t: Literal['subscription.revoked'] = 'subscription.revoked'
    robot: UUID
    reason: Literal['ACCESS_REVOKED', 'ROBOT_DELETED']


class AgentTokenResponse(Contract):
    agent_token: str



def map_name(value):
    if any(unicodedata.category(c) in ('Cc', 'Cf') for c in value):
        raise ValueError('지도 이름에는 제어·서식 문자를 쓸 수 없습니다.')
    return value


MapNameText = Annotated[str, AfterValidator(map_name)]


class MapName(Contract):
    name: MapNameText = Field(min_length=1, max_length=128, pattern=r'\S')


# Map tab display fields (u7_1). All optional; null = not shown. /sites orders by
# sort_order ascending (null last), then name.
SiteRegion = Literal['DOMESTIC', 'OVERSEAS', 'TEST']
SiteScanPlan = Annotated[str, Field(min_length=1, max_length=64, pattern=r'\S'), AfterValidator(map_name)]
SiteSortOrder = Annotated[int, Field(strict=True, ge=0, le=100_000)]


class SiteCreate(MapName):
    purpose: SitePurpose = 'REAL'
    region: SiteRegion | None = None
    scan_plan: SiteScanPlan | None = None
    sort_order: SiteSortOrder | None = None


class SitePatch(Contract):
    # name cannot be null; region · scan_plan · sort_order take null to clear.
    name: MapNameText = omitted(min_length=1, max_length=128, pattern=r'\S')
    region: SiteRegion | None = omitted()
    scan_plan: SiteScanPlan | None = omitted()
    sort_order: SiteSortOrder | None = omitted()


TerrainNumber = Annotated[float, Field(strict=True)]
TerrainPositive = Annotated[float, Field(strict=True, gt=0)]


class TerrainPose(Contract):
    x: TerrainNumber
    y: TerrainNumber
    yaw: TerrainNumber


class TerrainBox(TerrainPose):
    kind: Literal['box']
    sx: TerrainPositive
    sy: TerrainPositive
    h: Annotated[float, Field(strict=True, gt=0, le=1)]


class TerrainStairs(TerrainPose):
    kind: Literal['stairs']
    width: TerrainPositive
    steps: Annotated[int, Field(strict=True, ge=1, le=50)]
    rise: Annotated[float, Field(strict=True, ge=0.02, le=0.25)]
    run: Annotated[float, Field(strict=True, ge=0.15)]


class TerrainRamp(TerrainPose):
    kind: Literal['ramp']
    length: TerrainPositive
    width: TerrainPositive
    h: Annotated[float, Field(strict=True, gt=0, le=1)]


class TerrainGap(TerrainPose):
    kind: Literal['gap']
    length: TerrainPositive
    width: TerrainPositive


TerrainItem = Annotated[TerrainBox | TerrainStairs | TerrainRamp | TerrainGap, Field(discriminator='kind')]


class TerrainSpec(Contract):
    # Alias preserves the browser's fh_custom_terrain/1 wire format.
    model_config = ConfigDict(serialize_by_alias=True)
    schema_: Literal['fh_custom_terrain/1'] = Field(alias='schema')
    id: str = Field(pattern=r'^[a-z0-9-]{1,32}$', min_length=1, max_length=32)
    name: MapNameText = Field(min_length=1, max_length=40, pattern=r'\S')
    size: tuple[Annotated[float, Field(strict=True, ge=4, le=30)], Annotated[float, Field(strict=True, ge=4, le=30)]]
    spawn: tuple[TerrainNumber, TerrainNumber, TerrainNumber]
    items: list[TerrainItem] = Field(max_length=60)

    @model_validator(mode='after')
    def geometry(self):
        sx, sy = self.size
        x, y, _ = self.spawn
        if abs(x) > sx / 2 - .45 or abs(y) > sy / 2 - .45:
            raise ValueError('시작 위치는 바닥 안쪽 가장자리에서 0.45 m 떨어져야 합니다')
        for o in self.items:
            length = o.sx if o.kind == 'box' else o.steps * o.run + 1 if o.kind == 'stairs' else o.length
            width = o.sy if o.kind == 'box' else o.width
            if o.kind == 'stairs' and o.steps * o.rise > 1:
                raise ValueError('계단 전체 높이는 1.0 m 이하여야 합니다')
            if o.kind == 'ramp' and math.atan2(o.h, o.length) > math.pi / 6 + 1e-9:
                raise ValueError('경사는 30° 이하여야 합니다')
            c, s = math.cos(o.yaw), math.sin(o.yaw)
            if (abs(o.x) + abs(c) * length / 2 + abs(s) * width / 2 > sx / 2 + 1e-9
                    or abs(o.y) + abs(s) * length / 2 + abs(c) * width / 2 > sy / 2 + 1e-9):
                raise ValueError('물체 전체가 바닥 안에 있어야 합니다')
            dx, dy = x - o.x, y - o.y
            u = max(0, abs(c * dx + s * dy) - length / 2)
            v = max(0, abs(-s * dx + c * dy) - width / 2)
            if math.hypot(u, v) < .45 - 1e-9:
                raise ValueError('시작 위치는 물체·틈에서 0.45 m 떨어져야 합니다')
        return self


class TerrainWrite(Contract):
    spec: TerrainSpec
    base_version: int = Field(strict=True, ge=0, le=2147483646)


class Terrain(Contract):
    spec: TerrainSpec
    version: int
    floor_id: UUID | None
    map_version_id: UUID | None
    archived_at: UTCDateTime | None
    updated_at: UTCDateTime


class TerrainList(Contract):
    items: list[Terrain]
    next_cursor: str | None = None


class TerrainSimStart(Contract):
    """POST /api/v1/terrains/{id}/simulate: 저장된 지형으로 시뮬 로봇 한 대를 띄운다 (응답 SimRobot, 세계 id terrain-<sha256 32>).
    시작 자리는 지형 spec 의 spawn. 모두 생략 가능 (본문 {} = 새 동적 시뮬 로봇)."""
    robot_id: UUID | None = Field(default=None, description='생략 = 새 동적 시뮬 로봇. 슬롯 고정 시뮬 관리자면 띄울 슬롯.')
    name: str | None = Field(default=None, min_length=1, max_length=128, exclude_if=lambda value: value is None,
        description='로봇 이름 (SimStartRequest.name 과 같은 규칙).')
    auto_name: bool = Field(default=False, exclude_if=lambda value: not value,
        description='조직의 다음 K-번호. name 과 함께 쓸 수 없다.')

    @model_validator(mode='after')
    def exclusive_name(self):
        if self.auto_name and self.name is not None:
            raise ValueError('name or auto_name, not both')
        return self


class FloorCreate(MapName):
    level: int = Field(strict=True, ge=-1000, le=1000)


class FloorPatch(Contract):
    name: MapNameText = omitted(min_length=1, max_length=128, pattern=r'\S')
    level: int = omitted(strict=True, ge=-1000, le=1000)


class VoxelMapSummary(Contract):
    """Coordinates: origin + (cell index + .5) * voxel_size, XYZ in metres."""
    map_version_id: UUID
    terrain_id: str
    voxel_size: Literal[0.1] = 0.1
    point_count: int = Field(ge=1, le=5_000_000)
    voxel_count: int = Field(ge=1, le=500_000)
    origin: tuple[float, float, float]
    source_translation: tuple[float, float, float]
    estimated_floor_z: float
    source_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    cells_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    warnings: list[str] = Field(max_length=10)


class VoxelCells(Contract):
    summary: VoxelMapSummary
    cells: list[tuple[int, int, int]] = Field(max_length=20_000)
    next_cursor: int | None
    max_page_size: Literal[20000] = 20000


class MapFloor(Contract):
    terrain_id: str | None = None
    archived_at: UTCDateTime | None = None
    model_config = ConfigDict(json_schema_extra=optional_response_fields('provenance', 'floor_z', 'archived_at', 'terrain_id'))
    provenance: Literal['HUMAN', 'SIMULATION'] = 'HUMAN'
    floor_z: float | None = None
    id: UUID
    building_id: UUID
    name: str
    level: int
    approved_version_id: UUID | None
    pending_count: int = 0


class MapBuilding(Contract):
    archived_at: UTCDateTime | None = None
    model_config = ConfigDict(json_schema_extra=optional_response_fields('sim_world_id', 'archived_at'))
    sim_world_id: str | None = None
    id: UUID
    site_id: UUID
    name: str
    floors: list[MapFloor] = Field(default_factory=list)
    demo: bool = False  # this building's sim world has a demo robot; REAL buildings stay false


class MapSite(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('archived_at', 'region', 'scan_plan', 'sort_order'))
    archived_at: UTCDateTime | None = None
    region: SiteRegion | None = None
    scan_plan: str | None = None
    sort_order: int | None = None
    id: UUID
    name: str
    purpose: SitePurpose
    buildings: list[MapBuilding] = Field(default_factory=list)
    # SIM site whose world has a demo robot (Robot.demo); REAL sites are always false.
    demo: bool = False


class SiteTree(Contract):
    items: list[MapSite]
    next_cursor: None = None


MapCoordinate = Annotated[float, Field(strict=True)]


class MapZone(Contract):
    # AREA = a named place only (location label). No movement rule, so no speed value.
    model_config = ConfigDict(json_schema_serialization_defaults_required=False, json_schema_extra={'allOf': [
        {'if': {'properties': {'type': {'const': kind}}}, 'then': {'not': {'required': ['max_speed_mps']}}}
        for kind in ('NO_GO', 'AREA')]})
    id: str = Field(min_length=1, max_length=128, pattern=r'\S')
    type: Literal['NO_GO', 'SLOW', 'AREA']
    name: str = Field(min_length=1, max_length=128, pattern=r'\S')
    polygon: list[tuple[MapCoordinate, MapCoordinate]] = Field(min_length=3, max_length=256)
    max_speed_mps: Annotated[float, Field(strict=True, ge=0.3, le=1.5)] | None = Field(
        default=None, exclude_if=lambda value: value is None)

    @model_validator(mode='after')
    def slow_speed_only(self):
        if self.type in ('NO_GO', 'AREA') and 'max_speed_mps' in self.model_fields_set:
            raise ValueError(f'{self.type} cannot specify max_speed_mps')
        return self


class MapWaypoint(Contract):
    id: str = Field(min_length=1, max_length=128, pattern=r'\S')
    name: str = Field(min_length=1, max_length=128, pattern=r'\S')
    x: MapCoordinate
    y: MapCoordinate
    yaw: MapCoordinate


class MapConnector(Contract):
    id: str = Field(min_length=1, max_length=128, pattern=r'\S')
    kind: Literal['STAIRS', 'ELEVATOR']
    pair_floor_id: UUID
    x: MapCoordinate
    y: MapCoordinate
    yaw: MapCoordinate


class MapEdit(Contract):
    id: str | None = Field(default=None, min_length=1, max_length=128, pattern=r'\S', exclude_if=lambda value: value is None)
    op: Literal['ERASE', 'WALL']
    polyline: list[tuple[MapCoordinate, MapCoordinate]] = Field(min_length=2, max_length=256)
    width: MapCoordinate = Field(gt=0, le=100)


class MapSimObject(Contract):
    """23 3D 편집 (시안 u7_5 「새 펌프 · 가로 · 세로 · 높이 · 돌림」 · 조정 12/05 00:27): 시뮬에만 있는 상자 물체.
    실기 지도 · 길찾기 · 구역에는 쓰지 않고, 이 판과 짝인 시뮬 월드를 띄울 때 바닥 위에 놓인다 (화면은 점선)."""
    id: str = Field(min_length=1, max_length=128, pattern=r'\S')
    name: MapNameText = Field(min_length=1, max_length=40, pattern=r'\S')
    x: MapCoordinate
    y: MapCoordinate
    yaw: MapCoordinate
    sx: float = Field(strict=True, gt=0, le=20)
    sy: float = Field(strict=True, gt=0, le=20)
    h: float = Field(strict=True, gt=0, le=5)


class SimPlacedObject(MapSimObject):
    """시뮬 월드에 놓는 MapSimObject: 지도 좌표 = 시뮬 월드 좌표 (start_pose 와 같은 뜻), z = 그 층 floor_z."""
    z: float = Field(strict=True, ge=-100, le=100)


class MapFeatures(Contract):
    zones: list[MapZone] = Field(max_length=256)
    waypoints: list[MapWaypoint] = Field(max_length=1000)
    connectors: list[MapConnector] = Field(max_length=256)
    edits: list[MapEdit] = Field(max_length=256)
    # 없음 = 시뮬 물체 없음 (옛 판 · 옛 클라이언트는 이 키를 보내지 않는다)
    objects: list[MapSimObject] | None = Field(default=None, max_length=64, exclude_if=lambda value: value is None)


class ZoneGridCell(Contract):
    index: int = Field(ge=0)
    no_go: bool
    slow: bool
    max_speed_mps: float | None


class ZoneGrid(Contract):
    format_version: Literal[1] = 1
    map_version_id: UUID
    origin: tuple[float, float, float]
    resolution: float
    width: int
    height: int
    row_order: Literal['TOP_TO_BOTTOM'] = 'TOP_TO_BOTTOM'
    cursor: int
    cells: list[ZoneGridCell]
    next_cursor: int | None


class MapSimulationTwin(Contract):
    map_version_id: UUID
    simulation_map_version_id: UUID
    simulation_floor_id: UUID
    terrain_id: str


class ZoneOverlapRequest(Contract):
    features: MapFeatures


class ZoneOverlapHit(Contract):
    kind: Literal['POINT', 'SEGMENT']
    element: str
    zone_id: str


class ZoneOverlapScenario(Contract):
    scenario_id: UUID
    scenario_name: str
    hits: list[ZoneOverlapHit]


class ZoneOverlaps(Contract):
    scenarios: list[ZoneOverlapScenario]


class MapUpdateReason(Contract):
    element: str
    reason: str


class ScenarioMapUpdate(Contract):
    status: Literal['CURRENT', 'AUTO_APPLICABLE', 'NEEDS_EDIT']
    reasons: list[MapUpdateReason]
    map_version_ids: list[UUID]


def approval_text(value):
    if any(unicodedata.category(c) in ('Cc', 'Cf') for c in value):
        raise ValueError('사유와 의견에는 제어·서식 문자를 쓸 수 없습니다.')
    return value


ApprovalText = Annotated[str, AfterValidator(approval_text)]


# Map version display facts (u7_1). Display only, not part of the immutable
# snapshot content: PATCH /map-versions/{id}/meta may set or clear them later.
# origin_kind: FIELD_SCAN (현장 스캔) · IMPORTED (가져온 지도) · TEST_TERRAIN (시험 지형).
MapOriginKind = Literal['FIELD_SCAN', 'IMPORTED', 'TEST_TERRAIN']
MapPointCount = Annotated[int, Field(strict=True, ge=0, le=10**12)]
MapArea = Annotated[float, Field(strict=True, gt=0, le=1e8, allow_inf_nan=False)]
MapVersionLabel = Annotated[str, Field(min_length=1, max_length=32, pattern=r'\S'), AfterValidator(map_name)]
MAP_VERSION_META = ('point_count', 'area_m2', 'origin_kind', 'label', 'captured_on')


class MapVersionCreate(Contract):
    base_version_id: UUID | None
    image: UUID
    features: MapFeatures
    reason: ApprovalText = Field(min_length=1, max_length=2000, pattern=r'\S')
    point_count: MapPointCount | None = None
    area_m2: MapArea | None = None
    origin_kind: MapOriginKind | None = None
    label: MapVersionLabel | None = None
    captured_on: date | None = None


class MapDerivedUpload(Contract):
    """23 점 정리 (12/05): 웹이 이 판 그림을 다듬어 올린 그림 업로드에 이 판의 지도 YAML(해상도 · 원점 · 반전 · 문턱)을 잇는다.
    그림 크기가 판과 같아야 한다. 돌려주는 업로드 ID 로 새 판을 저장하면 같은 틀이라 시뮬 짝 · 지나온 경로를 이어받는다."""
    image: UUID


class MapVersionMetaPatch(Contract):
    # Omitted keeps, null clears.
    point_count: MapPointCount | None = omitted()
    area_m2: MapArea | None = omitted()
    origin_kind: MapOriginKind | None = omitted()
    label: MapVersionLabel | None = omitted()
    captured_on: date | None = omitted()


class MappingBundleLink(Contract):
    """Immutable source pair; session endpoints expose later robot/terrain outcomes."""
    session_id: UUID
    source: MappingSource
    robot_id: UUID
    map_version_id: UUID
    revision: int = Field(ge=1)
    resolution: Literal[0.05] = .05
    slam_save: Literal['SLAM_SAVED', 'UNKNOWN', 'FAILED']
    completeness: Literal['RECEIVED_ONLY', 'SLAM_CONFIRMED']


class MapVersion(Contract):
    slam_bundle: MappingBundleLink | None = Field(default=None, exclude_if=lambda value: value is None)
    voxel_map: VoxelMapSummary | None = Field(default=None, exclude_if=lambda value: value is None)
    model_config = ConfigDict(json_schema_extra=optional_response_fields('provenance', 'terrain_spec', 'voxel_map', 'slam_bundle', 'model_sha256', 'model_floor_z', 'splat_sha256', 'splat_frames', *MAP_VERSION_META))
    provenance: Literal['HUMAN', 'SIMULATION'] = 'HUMAN'
    # 3DGS of a SLAM post-processing version, served by GET .../splat with ETag = this hex sha256;
    # null: no 3DGS. File = 32 B per Gaussian: float32 x,y,z (m, same map world frame as origin and
    # model_sha256, z up, no glTF axis swap) · float32 scale x,y,z (m) · uint8 r,g,b,a (a = opacity) ·
    # uint8 w,x,y,z rotation as round(q * 128 + 128). Largest-and-most-opaque first.
    splat_sha256: str | None = Field(default=None, pattern=r'^[0-9a-f]{64}$')
    # Camera colour frames the 3DGS trainer used (its splat.json `frames`); null = no 3DGS or not reported.
    splat_frames: int | None = Field(default=None, ge=0)
    # Display facts; null = unknown. See MapVersionCreate.
    point_count: int | None = None
    area_m2: float | None = None
    origin_kind: MapOriginKind | None = None
    label: str | None = None
    captured_on: date | None = None
    terrain_spec: TerrainSpec | None = Field(default=None, exclude_if=lambda value: value is None)
    # One indoor 3D model (GLB) of this version's floor, served by GET .../model
    # with ETag = this hex sha256. null: no 3D, clients show the 2D map only.
    # glTF (x,y,z) -> world (x,-z,y); world (x,y,z) is glTF (x,z,-y). Metres,
    # map world origin. See contracts README.
    model_sha256: str | None = Field(default=None, pattern=r'^[0-9a-f]{64}$')
    # World z (m) of this floor's top face for placing markers on the model;
    # null exactly when model_sha256 is null.
    model_floor_z: float | None = None
    upload_id: UUID
    id: UUID
    floor_id: UUID
    number: int
    base_version_id: UUID | None
    copied_from_id: UUID | None = None
    status: Literal['APPROVED', 'SUPERSEDED', 'PENDING', 'REJECTED', 'CANCELED']
    image_sha256: str
    width: int
    height: int
    resolution: float
    origin: tuple[float, float, float]
    features: MapFeatures
    reason: str
    source: Literal['IMPORT', 'EDIT', 'ROLLBACK', 'SLAM']
    created_by: UUID
    created_at: UTCDateTime


class MapRollback(Contract):
    base_version_id: UUID
    reason: ApprovalText = Field(min_length=1, max_length=2000, pattern=r'\S')


class MapFeatureChange(Contract):
    kind: Literal['zones', 'waypoints', 'connectors', 'edits', 'objects']
    key: str
    change: Literal['added', 'removed', 'changed']
    before: MapZone | MapWaypoint | MapConnector | MapEdit | MapSimObject | None
    after: MapZone | MapWaypoint | MapConnector | MapEdit | MapSimObject | None
    before_index: int | None = Field(default=None, ge=0, le=255)
    after_index: int | None = Field(default=None, ge=0, le=255)


class MapDiff(Contract):
    version: MapVersion
    against: MapVersion | None
    image_changed: bool
    changes: list[MapFeatureChange]


class MapTrail(Contract):
    """지나온 경로 한 줄 (LIST 24 · 시안 u7_3 「보이기 · 지나온 경로」): 그 지도 판에서 돈 실행 하나의 runs.path_actual 을
    고르게 솎은 지도 좌표 (m). 읽기 전용, 서버가 읽을 때 계산."""
    run_id: UUID
    robot_id: UUID
    robot_name: str = Field(max_length=200)
    started_at: UTCDateTime
    points: list[tuple[MapCoordinate, MapCoordinate]] = Field(max_length=400)


class MapTrailList(Contract):
    items: list[MapTrail] = Field(max_length=20)


class VoxelMapImport(Contract):
    map: MapVersion
    terrain: Terrain
    voxels: VoxelMapSummary


class MapVersionList(Contract):
    items: list[MapVersion]
    next_cursor: str | None


class MapUpload(Contract):
    upload_id: UUID
    sha256: str


class FloorConnector(Contract):
    id: UUID
    building_id: UUID
    kind: Literal['STAIRS', 'ELEVATOR']
    floor_a_id: UUID
    floor_b_id: UUID
    a_pose: dict[str, float]
    b_pose: dict[str, float] | None
    map_version_a_id: UUID
    map_version_b_id: UUID | None
    active: bool


class FloorConnectorList(Contract):
    items: list[FloorConnector]
    next_cursor: None = None

ApprovalStatus = Literal['PENDING', 'APPROVED', 'REJECTED', 'CANCELED', 'STALE']


class ApprovalRef(Contract):
    # robot: LEASE_REQUEST 의 대상 로봇 (11/29 18:04)
    type: Literal['map_version', 'assignment', 'robot'] = 'map_version'
    id: UUID | None


class Approval(Contract):
    id: UUID
    # LEASE_REQUEST (11/29 18:04): 운영자의 남의 로봇 조종권 요청을 총괄이 수락 (APPROVED) · 거절 (REJECTED) 한 기록.
    # 결정된 뒤에만 생기고 (PENDING 없음) 승인 · 반려 API 로 바꾸지 않는다. requester = 받을 사람, decider = 답한 총괄.
    kind: Literal['MAP_REVISION', 'MAP_ROLLBACK', 'SCENARIO_ASSIGNMENT', 'LEASE_REQUEST']
    status: ApprovalStatus
    requester: Person
    decider: Person | None
    reason: str
    decision_comment: str | None
    target: ApprovalRef
    base_ref: ApprovalRef | None
    emergency: bool = False
    created_at: UTCDateTime
    decided_at: UTCDateTime | None


class ApprovalMapPreview(Contract):
    floor_id: UUID | None
    floor_name: str
    target_version_number: int | None
    base_version_number: int | None


class ApprovalAssignmentPreview(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('effective_scenario_version'))
    effective_scenario_version: int | None = Field(default=None, exclude_if=lambda value: value is None)
    scenario_id: UUID | None
    scenario_name: str
    scenario_version: int | None
    robot_id: UUID
    robot_name: str


class ApprovalLeasePreview(Contract):
    robot_id: UUID
    robot_name: str
    assignee: Person | None  # 요청 때 그 로봇 담당자
    duration: str | None  # 요청 기간 (LeaseDuration 값 · 고르지 않았으면 null)


class ApprovalDetail(Approval):
    preview: ApprovalMapPreview | ApprovalAssignmentPreview | ApprovalLeasePreview


class ApprovalList(Contract):
    items: list[Approval]
    next_cursor: str | None


class ApprovalApprove(Contract):
    comment: ApprovalText | None = Field(default=None, max_length=2000)


class ApprovalReject(Contract):
    reason: ApprovalText = Field(min_length=1, max_length=2000, pattern=r'\S')


class PhotoParams(Contract):
    camera: Literal['rgb', 'depth'] = 'rgb'


class WaitParams(Contract):
    seconds: int = Field(default=30, strict=True, ge=1, le=3600)


class ConfirmParams(Contract):
    prompt: MapNameText = Field(default='계기판 이상 없음?', min_length=1, max_length=500, pattern=r'\S')


class SensorLogParams(Contract):
    device: Literal['rgb', 'depth', 'lidar', 'battery'] = 'lidar'
    seconds: int = Field(default=10, strict=True, ge=1, le=3600)


class GaitSwitchParams(Contract):
    """걷기 모드 바꾸기 노드 (임무 설계 3 차 12/02): 서서 바꾸고 다음 구간을 그 모드로 걷는다. 출발은 늘 START,
    계단 앞 START -> AME-2, 지난 뒤 AME-2 -> START. 실기 · 시뮬 모두 GaitRequest 와 같은 규칙 (서서 · 멈춤)"""
    gait: GaitName = 'ame2'


GasSpot = Literal['normal', 'wastewater', 'loading', 'underground']


class GasMeasureParams(Contract):
    """가스 측정 노드 (상위 · 가상 값, 12/02): 센서가 없어 실행기가 장소별 보통 범위로 값을 만든다.
    정지 seconds 초 1 Hz, 30 초 뒤 평균으로 판정 (산업안전보건기준 규칙 제618조 적정공기 · LEL 은 검지기 통상 설정).
    주의면 120 초 다시 재고, 위험이면 단계 실패 (임무 중단). alert_rate = 노드마다 경보 사례가 생길 확률 (가상)"""
    spot: GasSpot = 'normal'
    seconds: int = Field(default=60, strict=True, ge=30, le=300)   # 다시 재기는 두 배 (최대 600 초)
    alert_rate: float = Field(default=0.009, ge=0, le=1)


ACTION_PARAMS = {'PHOTO': PhotoParams, 'WAIT': WaitParams,
                 'OPERATOR_CONFIRM': ConfirmParams, 'SENSOR_LOG': SensorLogParams,
                 'GAIT_SWITCH': GaitSwitchParams, 'GAS_MEASURE': GasMeasureParams}
ActionKey = Literal['PHOTO', 'WAIT', 'OPERATOR_CONFIRM', 'SENSOR_LOG', 'GAIT_SWITCH', 'GAS_MEASURE']


class MissionStep(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    action: ActionKey
    params: dict[str, JsonValue] = Field(default_factory=dict)

    @model_validator(mode='after')
    def parameters(self):
        self.params = ACTION_PARAMS[self.action].model_validate(self.params).model_dump()
        return self


class ActionOption(Contract):
    param: Literal['camera', 'device', 'gait', 'spot']
    value: Literal['rgb', 'depth', 'lidar', 'battery', 'classic', 'sport', 'start', 'ame2',
                   'normal', 'wastewater', 'loading', 'underground']
    requires: list[str]
    available: bool
    why_unavailable: str | None


class Action(Contract):
    key: ActionKey
    label: str
    params: dict[str, JsonValue]
    requires: list[str]
    available: bool
    why_unavailable: str | None
    options: list[ActionOption]


class MissionWrite(MapName):
    # Empty steps mean move to the waypoint with no action to perform there.
    steps: list[MissionStep] = Field(min_length=0, max_length=100)


class Mission(MissionWrite):
    # Imported display/log labels have no executable steps (ADR-003 decision 5).
    steps: list[MissionStep] = Field(max_length=100)
    id: UUID
    number: int
    latest_version: int
    version: int
    required_devices: list[str]
    created_by: UUID
    created_at: UTCDateTime
    version_created_by: UUID
    version_created_at: UTCDateTime
    archived_at: UTCDateTime | None


class MissionList(Contract):
    items: list[Mission]
    next_cursor: str | None


class ScenarioPoint(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    floor_id: UUID
    map_version_id: UUID
    x: float = Field(strict=True)
    y: float = Field(strict=True)
    yaw: float = Field(default=0, strict=True)
    waypoint_ref: str | None = Field(default=None, min_length=1, max_length=128)


class ScenarioWaypoint(ScenarioPoint):
    mission_id: UUID
    mission_version: int = Field(strict=True, ge=1, le=2**31 - 1)
    name: Annotated[str, Field(min_length=1, max_length=60, pattern=r'\S'), AfterValidator(map_name)] | None = Field(
        default=None, exclude_if=lambda value: value is None)
    wait_s: int | None = Field(default=None, strict=True, ge=1, le=3600, exclude_if=lambda value: value is None)


class ScenarioFinish(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    mode: Literal['STAY', 'RETURN_TO_START', 'GO_TO'] = 'STAY'
    target: ScenarioPoint | None = None

    @model_validator(mode='after')
    def target_for_mode(self):
        if (self.mode == 'GO_TO') != (self.target is not None):
            raise ValueError('GO_TO requires target; other modes cannot have target')
        return self


class ScenarioWrite(MapName):
    waypoints: list[ScenarioWaypoint] = Field(min_length=1, max_length=200)
    finish: ScenarioFinish = Field(default_factory=ScenarioFinish)
    notes: str = Field(default='', max_length=4000)


class Scenario(ScenarioWrite):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('map_update'))
    map_update: ScenarioMapUpdate | None = Field(default=None, exclude_if=lambda value: value is None)
    id: UUID
    number: int
    latest_version: int
    version: int
    floor_ids: list[UUID]
    map_version_ids: list[UUID]
    required_devices: list[str]
    est_distance_m: float
    created_by: UUID
    created_at: UTCDateTime
    version_created_by: UUID
    version_created_at: UTCDateTime
    archived_at: UTCDateTime | None


class ScenarioList(Contract):
    items: list[Scenario]
    next_cursor: str | None


def mission_capabilities(steps: list[MissionStep]) -> list[ExecutionCapabilityKey]:
    keys = set()
    for step in steps:
        if step.action == 'WAIT':
            keys.add('wait')
        elif step.action == 'PHOTO':
            keys.add('photo.' + step.params['camera'])
        elif step.action == 'SENSOR_LOG':
            keys.add('sensor_log.' + step.params['device'])
        elif step.action == 'GAIT_SWITCH':
            keys.add('gait.' + step.params['gait'])
        elif step.action == 'GAS_MEASURE':
            keys.add('gas.virtual')
        else:
            keys.add('operator_confirm')
    return sorted(keys)


class AgentScenarioWaypoint(ScenarioPoint):
    # Storage-only waypoint labels/overrides must not extend the agent wire contract.
    mission_id: UUID
    mission_version: int = Field(strict=True, ge=1, le=2**31 - 1)
    mission_name: str
    # Optional only for scenario/1 read compatibility; presence is not permission.
    mission_steps: list[MissionStep] = omitted(max_length=100, exclude_if=lambda value: value is None)
    required_capabilities: list[ExecutionCapabilityKey] = omitted(max_length=8, exclude_if=lambda value: value is None)

    @model_validator(mode='after')
    def fixed_steps_requirements(self):
        supplied = {'mission_steps', 'required_capabilities'} & self.model_fields_set
        if supplied and len(supplied) != 2:
            raise ValueError('fixed steps and required capabilities must be supplied together')
        if supplied and sorted(self.required_capabilities) != mission_capabilities(self.mission_steps):
            raise ValueError('required capabilities must exactly match fixed mission steps')
        return self


class ExecutableAgentScenarioWaypoint(AgentScenarioWaypoint):
    mission_steps: list[MissionStep] = Field(max_length=100)
    required_capabilities: list[ExecutionCapabilityKey] = Field(max_length=8)


class RunMapProof(Contract):
    """Immutable map bytes/geometry; UUID is an identifier, never a content digest."""
    floor_id: UUID
    map_version_id: UUID
    image_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    source_pgm_sha256: str | None = Field(pattern=r'^[0-9a-f]{64}$')
    origin: tuple[Annotated[float, Field(strict=True)], Annotated[float, Field(strict=True)],
                  Annotated[float, Field(strict=True)]]
    resolution: float = Field(gt=0, strict=True)
    width: int = Field(gt=0, le=4096, strict=True)
    height: int = Field(gt=0, le=4096, strict=True)
    source: Literal['HUMAN', 'SIMULATION']
    # Static world/floor binding. Live episode/epoch must also be checked locally.
    world_id: str | None = Field(min_length=1, max_length=128)
    ros_floor_id: str | None = Field(min_length=1, max_length=64)

    @model_validator(mode='after')
    def simulation_binding(self):
        if self.source == 'SIMULATION':
            if not self.world_id or not self.ros_floor_id or not self.source_pgm_sha256:
                raise ValueError('simulation maps require world and floor binding')
        elif any(v is not None for v in (self.world_id, self.ros_floor_id, self.source_pgm_sha256)):
            raise ValueError('human maps use approved PNG evidence')
        return self


class AgentScenario(Contract):
    """GET /agent/scenarios/{id}?version=n: stored references, before agent validation."""
    model_config = ConfigDict(json_schema_extra=optional_response_fields('map_proofs'))
    id: UUID
    number: int = Field(ge=1, le=2**31 - 1, strict=True)
    waypoints: list[AgentScenarioWaypoint] = Field(min_length=1, max_length=200)
    finish: ScenarioFinish
    # Transitional read compatibility only; ProvenAgentScenario is the start gate.
    map_proofs: list[RunMapProof] | None = None
    # 복귀 (run.control return, 11/29) 의 끝 자리: 이 로봇의 충전 자리가 임무 지점과 같은 층 · 지도면 서버가 싣는다.
    # 없으면 에이전트는 임무 출발점 (첫 지점) 으로 간다.
    charge_target: ScenarioPoint = omitted(exclude_if=lambda value: value is None)

    @model_validator(mode='after')
    def complete_map_proofs(self):
        if self.map_proofs is not None:
            points = [*self.waypoints]
            if self.finish.target is not None:
                points.append(self.finish.target)
            if self.charge_target is not None and (self.charge_target.floor_id, self.charge_target.map_version_id) not in {
                    (p.floor_id, p.map_version_id) for p in self.waypoints}:
                raise ValueError('charge target must be on a waypoint floor/map')
            wanted = {(p.floor_id, p.map_version_id) for p in points}
            supplied = [(p.floor_id, p.map_version_id) for p in self.map_proofs]
            if len(set(supplied)) != len(supplied) or set(supplied) != wanted:
                raise ValueError('map proofs must cover every referenced floor/map exactly once')
        return self


class ProvenAgentScenario(AgentScenario):
    """New execution input: missing map evidence fails closed before motion."""
    model_config = ConfigDict(json_schema_extra=optional_response_fields())
    map_proofs: list[RunMapProof] = Field(min_length=1, max_length=201)


class RealRunAuthorization(Contract):
    """Authorization returned only by the authenticated, run-scoped plan endpoint."""
    run_id: UUID
    assignment_id: UUID
    user_id: UUID
    screen_id: UUID
    lease_id: UUID
    battery_min_pct: int = Field(ge=10, le=90, strict=True)

    max_vx: float = Field(gt=0, le=1.5, strict=True)
    max_wz: float = Field(ge=0, le=.5, strict=True)

class RehearsalSourceMap(Contract):
    floor_id: UUID
    map_version_id: UUID


class ExecutableAgentScenario(ProvenAgentScenario):
    """Explicit scenario/2 response; scenario/1 remains DISPLAY_ONLY."""
    run_contract: Literal['scenario/2']
    execution_capability_revision: CapabilityRevision
    waypoints: list[ExecutableAgentScenarioWaypoint] = Field(min_length=1, max_length=200)
    real_authorization: RealRunAuthorization = omitted(exclude_if=lambda value: value is None)
    rehearsal_source: RehearsalSourceMap = omitted(exclude_if=lambda value: value is None)


class RunStarted(Contract):
    """RUN_STARTED.data; robot/org and receive time come from the authenticated link."""
    run_contract: Literal['scenario/2'] = omitted(exclude_if=lambda value: value is None)
    execution_capability_revision: CapabilityRevision = omitted(exclude_if=lambda value: value is None)
    run_id: UUID
    scenario_id: UUID
    scenario_version: int = Field(ge=1, le=2**31 - 1, strict=True)
    floor_id: UUID
    map_version_id: UUID
    user_id: UUID
    device_id: UUID
    # 'server' = 화면 -> 서버 -> 에이전트 길 (11/28). device_id 는 로봇마다 정해진 중계 id.
    surface: Literal['phone', 'pc', 'server']
    screen_id: UUID
    simulation: bool = Field(strict=True)
    map_proof: RunMapProof = omitted()

    @model_validator(mode='after')
    def matching_map_proof(self):
        execution = {'run_contract', 'execution_capability_revision'} & self.model_fields_set
        if execution and len(execution) != 2:
            raise ValueError('scenario/2 start requires contract and capability revision together')
        if self.map_proof is not None:
            proof = self.map_proof
            if (proof.floor_id != self.floor_id or proof.map_version_id != self.map_version_id
                    or (proof.source == 'SIMULATION') != self.simulation):
                raise ValueError('start proof must match floor/map and simulation provenance')
        return self


class ProvenRunStarted(RunStarted):
    """New RUN_STARTED payload after the local map validator has succeeded."""
    map_proof: RunMapProof


class ExecutableRunStarted(ProvenRunStarted):
    run_contract: Literal['scenario/2']
    execution_capability_revision: CapabilityRevision


class RunGoal(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    mission_steps: list[MissionStep] = omitted(max_length=100, exclude_if=lambda value: value is None)
    required_capabilities: list[ExecutionCapabilityKey] = omitted(max_length=8, exclude_if=lambda value: value is None)
    idx: int = Field(ge=0, le=199, strict=True)
    waypoint_ref: str | None = Field(min_length=1, max_length=128)
    x: float = Field(strict=True)
    y: float = Field(strict=True)
    yaw: float = Field(strict=True)
    mission_id: UUID
    mission_version: int = Field(ge=1, strict=True)
    mission_name: str

    @model_validator(mode='after')
    def fixed_steps_requirements(self):
        supplied = {'mission_steps', 'required_capabilities'} & self.model_fields_set
        if supplied and len(supplied) != 2:
            raise ValueError('fixed steps and required capabilities must be supplied together')
        if supplied and sorted(self.required_capabilities) != mission_capabilities(self.mission_steps):
            raise ValueError('required capabilities must exactly match fixed mission steps')
        return self


class ExecutableRunGoal(RunGoal):
    mission_steps: list[MissionStep] = Field(max_length=100)
    required_capabilities: list[ExecutionCapabilityKey] = Field(max_length=8)


class RunSegment(Contract):
    floor_id: UUID
    map_version_id: UUID
    goals: list[RunGoal] = Field(min_length=1, max_length=200)

    @model_validator(mode='after')
    def ordered_goals(self):
        if [goal.idx for goal in self.goals] != list(range(len(self.goals))):
            raise ValueError('goals must be ordered idx=0..N-1')
        return self


class RunPlan(Contract):
    """Agent-verified snapshot, never accepted as a direct run.start body."""
    segments: list[RunSegment] = Field(min_length=1, max_length=1)


class ExecutableRunSegment(RunSegment):
    goals: list[ExecutableRunGoal] = Field(min_length=1, max_length=200)


class ExecutableRunPlan(RunPlan):
    run_contract: Literal['scenario/2']
    execution_capability_revision: CapabilityRevision
    segments: list[ExecutableRunSegment] = Field(min_length=1, max_length=1)


class RunWaypointArrived(Contract):
    run_id: UUID
    idx: int = Field(ge=0, le=199, strict=True)
    waypoint_ref: str | None = Field(min_length=1, max_length=128)
    mission_id: UUID
    mission_version: int = Field(ge=1, strict=True)
    mission_name: str
    floor_id: UUID
    map_version_id: UUID
    pose: AgentPose
    agent_instance_id: UUID
    report_seq: Sequence
    monotonic_s: float = Field(ge=0, strict=True)


class RunWaypointRevisited(Contract):
    """이전 지점 (팀장 18:59 · OWNER-1859): 화면 · 폰이 resume_from 으로 지금 지점보다 앞 지점을 골라, 이 지점을
    다시 한다. 서버는 이 지점의 RunStep 을 PENDING 으로 되돌린다 (앞 기록은 사건 표에 그대로). 사진 단계가 있는
    지점은 에이전트가 되돌아가지 않는다 (사진 자리가 실행 · 지점 · 단계에 하나뿐)."""
    run_id: UUID
    idx: int = Field(ge=0, le=199, strict=True)
    waypoint_ref: str | None = Field(min_length=1, max_length=128)
    mission_id: UUID
    mission_version: int = Field(ge=1, strict=True)
    mission_name: str
    floor_id: UUID
    map_version_id: UUID
    reason: Literal['OPERATOR_SELECTED']
    agent_instance_id: UUID
    report_seq: Sequence
    monotonic_s: float = Field(ge=0, strict=True)


class RunWaypointSkipped(Contract):
    """재개가 건너뛴 지점 (팀장 11/28 19:24). MANUAL_CONTROL: 사람이 조종하는 동안 그 지점의 도착 조건
    (같은 층 · 지도, 0.5 m 안, 신선한 위치) 이 맞았다. OPERATOR_SELECTED: 화면 · 폰이 resume_from 으로 골랐다.
    pose 는 도착 조건을 본 위치 (MANUAL_CONTROL) 이고 고른 건너뜀에는 없다. 그 지점의 임무 단계는 하지 않았다.
    OPERATOR_RETURN: 충전 자리로 (return) 가 남은 지점을 건너뜀. HANDOVER: 임무 넘기기로 받은 실행이 start_from 앞
    지점을 건너뜀 (그 지점은 넘긴 로봇이 이미 함). ROUTE_RECOVERY: 경로 복구로 새 실행의 시작 지점 앞을 건너뜀."""
    run_id: UUID
    idx: int = Field(ge=0, le=199, strict=True)
    waypoint_ref: str | None = Field(min_length=1, max_length=128)
    mission_id: UUID
    mission_version: int = Field(ge=1, strict=True)
    mission_name: str
    floor_id: UUID
    map_version_id: UUID
    # USER_SCHEDULE (12/06 19:10): 고정 시뮬 상시 걷기가 사용자 칸에 비켜 줌 (서버 finish). 남은 지점을 건너뛰고 COMPLETED.
    reason: Literal['MANUAL_CONTROL', 'OPERATOR_SELECTED', 'OPERATOR_RETURN', 'HANDOVER', 'ROUTE_RECOVERY', 'USER_SCHEDULE']
    pose: AgentPose | None
    agent_instance_id: UUID
    report_seq: Sequence
    monotonic_s: float = Field(ge=0, strict=True)


class RunDisplayResults(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    mode: Literal['DISPLAY_ONLY'] = 'DISPLAY_ONLY'


class RunPhotoReference(Contract):
    """Only server-committed JPEG references; never image bytes or arbitrary URLs."""
    photo_id: UUID
    source: Literal['rgb']
    captured_at: UTCDateTime
    sha256: str = Field(pattern=r'^[0-9a-f]{64}$')


RUN_CONFIRMATION_TIMEOUT_S = 120


class RunConfirmationRequest(Contract):
    run_id: UUID
    request_id: UUID
    waypoint_idx: int = Field(ge=0, le=199, strict=True)
    step_idx: int = Field(ge=0, le=99, strict=True)
    prompt: MapNameText = Field(min_length=1, max_length=500, pattern=r'\S')


class RunConfirmationAnswer(Contract):
    approved: StrictBool


class RunConfirmationState(Contract):
    approved: StrictBool | None


class RunBatterySample(Contract):
    elapsed_s: float = Field(ge=0, le=3600, strict=True)
    soc: float = Field(ge=0, le=100, strict=True)


def ordered_battery_samples(samples):
    times = [sample.elapsed_s for sample in samples]
    if times != sorted(set(times)):
        raise ValueError('battery samples must occur in time order')
    return samples


BatterySamples = Annotated[list[RunBatterySample], Field(min_length=1, max_length=60),
                           AfterValidator(ordered_battery_samples)]


class RunBatteryLog(Contract):
    log_id: UUID
    run_id: UUID
    waypoint_idx: int = Field(ge=0, le=199, strict=True)
    step_idx: int = Field(ge=0, le=99, strict=True)
    samples: BatterySamples


GasKey = Literal['O2', 'CO2', 'H2S', 'CO', 'LEL']


GAS_SERIES_POINTS = 20


class GasChannelReading(Contract):
    gas: GasKey
    unit: Literal['%', 'ppm', '% LEL']
    avg: float = Field(strict=True, allow_inf_nan=False)       # 판정 창 (30 초 뒤) 평균
    lo: float = Field(strict=True, allow_inf_nan=False)
    hi: float = Field(strict=True, allow_inf_nan=False)
    # 마지막 측정 창을 sample_s 초 묶음 평균으로 (최대 GAS_SERIES_POINTS 점). 판정은 1 Hz 전체로 하고, 기록은 실행기 링크 한 프레임
    # (realtime MAX_FRAME 4096 B) 안에 들게 줄인다 (격리 주행 12/02: 120 초 x 다섯 가스 1 Hz 는 4 976 B 라 링크가 1009 로 끊김).
    samples: list[float] = Field(min_length=1, max_length=GAS_SERIES_POINTS)


class GasReading(Contract):
    """GAS_MEASURE 결과. virtual 은 늘 true (상위 · 가상 값). level 은 마지막 창 판정, first_level 은 처음 창"""
    virtual: Literal[True]
    spot: GasSpot
    level: Literal['NORMAL', 'WARN', 'DANGER']
    first_level: Literal['NORMAL', 'WARN', 'DANGER']
    trigger: GasKey | None
    remeasured: StrictBool
    hz: Literal[1]                                                # 재는 빈도 (가상 1 Hz)
    window_s: int = Field(ge=30, le=600, strict=True)
    sample_s: int = Field(ge=1, le=30, strict=True)               # samples 한 점이 묶은 초
    channels: list[GasChannelReading] = Field(min_length=5, max_length=5)


class RunGasAlert(Contract):
    """RUN_GAS_ALERT 사건 (가상 값): GAS_MEASURE 판정이 주의 · 위험일 때 실행기가 바로 알림. 기록은 RUN_WAYPOINT_RECORDED 의 gas"""
    run_id: UUID
    waypoint_idx: int = Field(ge=0, le=199, strict=True)
    step_idx: int = Field(ge=0, le=99, strict=True)
    virtual: Literal[True]
    spot: GasSpot
    level: Literal['WARN', 'DANGER']
    gas: GasKey
    avg: float = Field(strict=True, allow_inf_nan=False)
    unit: Literal['%', 'ppm', '% LEL']
    remeasure: StrictBool     # true = 첫 창 주의 -> 다시 재는 중, false = 마지막 판정
    reason: str = Field(min_length=1, max_length=200)


class RunStepResult(Contract):
    step_idx: int = Field(ge=0, le=99, strict=True)
    action: ActionKey
    source: Literal['rgb', 'depth', 'lidar', 'battery'] | None
    status: Literal['SUCCEEDED', 'FAILED']
    failure_code: Literal['UNSUPPORTED', 'CAPABILITY_CHANGED', 'DEVICE_UNAVAILABLE',
                          'NO_FRESH_FRAME', 'CAPTURE_TIMEOUT', 'UPLOAD_FAILED',
                          'STORAGE_UNAVAILABLE', 'INTERRUPTED', 'ACTION_FAILED',
                          'CONFIRM_UNANSWERED'] | None   # 근무조 (일정 칸) 실행에서 운영자 확인 120 초 무응답: 다음 할 일로 넘어감
    failure_reason: str | None = Field(max_length=512)
    photo: RunPhotoReference | None
    confirmation_id: UUID = omitted(exclude_if=lambda value: value is None)
    sensor_log: BatterySamples = omitted(exclude_if=lambda value: value is None)
    sensor_log_id: UUID = omitted(exclude_if=lambda value: value is None)
    gas: GasReading = omitted(exclude_if=lambda value: value is None)
    gait: GaitName = omitted(exclude_if=lambda value: value is None)   # GAIT_SWITCH 가 바꾼 뒤 모드

    @property
    def goes_on(self) -> bool:
        """근무조 무응답 확인: 기록상 FAILED (승인 아님) 이지만 지점의 다음 단계는 이어진다."""
        return self.failure_code == 'CONFIRM_UNANSWERED'

    @model_validator(mode='after')
    def result_consistency(self):
        if self.status == 'SUCCEEDED':
            if self.failure_code is not None or self.failure_reason is not None:
                raise ValueError('success cannot carry failure fields')
        elif not self.failure_code or not self.failure_reason or not self.failure_reason.strip():
            raise ValueError('failed step requires code and reason')
        if self.action == 'PHOTO':
            if self.source not in ('rgb', 'depth'):
                raise ValueError('PHOTO requires camera source')
            if self.status == 'SUCCEEDED':
                if self.photo is None or self.photo.source != self.source:
                    raise ValueError('successful PHOTO requires committed matching photo reference')
            elif self.photo is not None:
                raise ValueError('failed PHOTO cannot claim committed success')
        elif self.photo is not None:
            raise ValueError('only PHOTO can carry a photo reference')
        if self.action in ('WAIT', 'OPERATOR_CONFIRM', 'GAIT_SWITCH', 'GAS_MEASURE') and self.source is not None:
            raise ValueError('WAIT/OPERATOR_CONFIRM/GAIT_SWITCH/GAS_MEASURE have no media source')
        if self.gas is not None and self.action != 'GAS_MEASURE':
            raise ValueError('only GAS_MEASURE carries a gas reading')
        if self.action == 'GAS_MEASURE' and self.status == 'SUCCEEDED' and (self.gas is None or self.gas.level == 'DANGER'):
            raise ValueError('successful gas measure requires a non-danger reading')
        if self.gait is not None and (self.action, self.status) != ('GAIT_SWITCH', 'SUCCEEDED'):
            raise ValueError('only a successful GAIT_SWITCH reports the new gait')
        if (self.action, self.status) == ('GAIT_SWITCH', 'SUCCEEDED') and self.gait is None:
            raise ValueError('successful GAIT_SWITCH requires the new gait')
        if self.action == 'SENSOR_LOG' and self.source is None:
            raise ValueError('SENSOR_LOG requires device source')
        if self.goes_on and (self.action, self.status) != ('OPERATOR_CONFIRM', 'FAILED'):
            raise ValueError('only an operator step can go unanswered')
        if self.confirmation_id is not None and (self.action, self.status) != ('OPERATOR_CONFIRM', 'SUCCEEDED'):
            raise ValueError('confirmation receipt requires a successful operator step')
        if self.sensor_log is not None and (self.action, self.source, self.status) != ('SENSOR_LOG', 'battery', 'SUCCEEDED'):
            raise ValueError('battery samples require a successful battery log')
        if self.sensor_log_id is not None and (self.action, self.status) != ('SENSOR_LOG', 'SUCCEEDED'):
            raise ValueError('sensor log receipt requires a successful sensor log')
        if (self.action, self.source, self.status) in (('SENSOR_LOG', 'lidar', 'SUCCEEDED'), ('SENSOR_LOG', 'rgb', 'SUCCEEDED')):
            # lidar/rgb logs are files: the server-committed receipt (SensorLogUploadReceipt.log_id) is the only success proof.
            if self.sensor_log_id is None:
                raise ValueError('successful lidar/rgb log requires a stored sensor log receipt')
        return self


class RunExecutedResults(Contract):
    mode: Literal['EXECUTED']
    run_contract: Literal['scenario/2']
    execution_capability_revision: CapabilityRevision
    steps: list[RunStepResult] = Field(max_length=100)

    @model_validator(mode='after')
    def ordered_results(self):
        if [s.step_idx for s in self.steps] != list(range(len(self.steps))):
            raise ValueError('results must be ordered step_idx=0..N-1')
        # 근무조 무응답 확인 (CONFIRM_UNANSWERED) 은 실행을 멈추는 실패가 아니다: 뒤 단계가 이어진다.
        failures = [i for i, s in enumerate(self.steps) if s.status == 'FAILED' and not s.goes_on]
        if failures and failures != [len(self.steps) - 1]:
            raise ValueError('no step may follow a failed step')
        return self

    def validate_plan(self, goal: ExecutableRunGoal, revision: int, *, simulation: bool = False) -> None:
        """Server/executor must bind results to their authenticated fixed run snapshot."""
        if self.execution_capability_revision != revision:
            raise ValueError('result capability revision differs from run snapshot')
        if len(self.steps) > len(goal.mission_steps):
            raise ValueError('too many step results')
        ended = bool(self.steps) and self.steps[-1].status == 'FAILED' and not self.steps[-1].goes_on
        if not ended and len(self.steps) != len(goal.mission_steps):
            raise ValueError('successful waypoint requires all fixed steps')
        for result, step in zip(self.steps, goal.mission_steps):
            source = step.params.get('camera') if step.action == 'PHOTO' else step.params.get('device')
            if result.action != step.action or result.source != source:
                raise ValueError('step result differs from fixed action/source')
            if step.action == 'GAIT_SWITCH' and result.gait is not None and result.gait != step.params['gait']:
                raise ValueError('gait result differs from fixed gait')
            if step.action == 'GAS_MEASURE' and result.gas is not None and (
                    result.gas.spot != step.params['spot'] or result.gas.window_s != step.params['seconds']):
                raise ValueError('gas reading differs from fixed spot/window')
            if simulation and (step.action, source, result.status) == ('SENSOR_LOG', 'battery', 'SUCCEEDED'):
                if result.sensor_log_id is None and (
                        not result.sensor_log or result.sensor_log[-1].elapsed_s > step.params['seconds']):
                    raise ValueError('successful battery log requires samples within the fixed duration')
            elif source in ('lidar', 'rgb') and step.action == 'SENSOR_LOG':
                continue  # file log: receipt checked in the model and against the stored log by the server
            elif result.sensor_log is not None or result.sensor_log_id is not None:
                raise ValueError('battery sample reports require a simulation run')


class RunWaypointRecorded(RunWaypointArrived):
    results: Annotated[RunDisplayResults | RunExecutedResults, Field(discriminator='mode')]


class PreviewPoint(Contract):
    element: str
    reachable: bool
    reasons: list[str]


class PreviewSegment(Contract):
    start: str
    end: str
    reachable: bool
    reason: str | None
    connector_id: UUID | None
    distance_m: float | None
    via: list[ScenarioPoint]


class RehearsalBlocker(Contract):
    code: Literal['FLOOR_TRANSITION_UNSUPPORTED', 'MAP_PROOF_UNAVAILABLE']
    floor_id: UUID = omitted(exclude_if=lambda value: value is None)


class ScenarioPreview(Contract):
    reachable: bool
    points: list[PreviewPoint]
    segments: list[PreviewSegment]
    floor_ids: list[UUID]
    map_version_ids: list[UUID]
    required_devices: list[str]
    est_distance_m: float
    distance_note: str = '직선과 직접 연결점 경유 거리이며 Nav2 경로가 아닙니다.'
    rehearsal_blockers: list[RehearsalBlocker] = omitted(exclude_if=lambda value: value is None)


AssignmentStatus = Literal['PENDING', 'ACTIVE', 'REJECTED', 'REMOVED']
IdempotencyKey = Annotated[str, Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9._:-]+$')]


class IdempotencyHeaders(Contract):
    idempotency_key: IdempotencyKey | None = Field(default=None, description='Idempotency-Key header; same user/key replays the first successful response for 24 hours.')


class AssignmentCreate(Contract):
    scenario_id: UUID
    scenario_version: int = Field(ge=1, le=2147483647)
    robot_id: UUID
    memo: ApprovalText = Field(default='', max_length=2000)


class Assignment(AssignmentCreate):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('effective_scenario_version'))
    effective_scenario_version: int | None = Field(default=None, exclude_if=lambda value: value is None)
    scenario_id: UUID | None
    scenario_version: int | None
    scenario_name_snapshot: str | None = None
    id: UUID
    scenario_name: str
    robot_name: str
    status: AssignmentStatus
    approval_id: UUID | None
    created_by: UUID
    created_at: UTCDateTime
    removed_at: UTCDateTime | None


class AssignmentList(Contract):
    items: list[Assignment]
    next_cursor: str | None


# 실행 전 점검 SF-12 (05 §6.5 POST /runs/precheck, 02 F-MS-06). 실기만. 시뮬은 생략 (simulation true · items 빈 목록).
# 읽기 전용: 아무것도 쓰지 않고 로봇에 아무것도 보내지 않는다. 잰 값이 없으면 measured null · ok false.
RunPrecheckKey = Literal['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES']


class RunPrecheckRequest(Contract):
    assignment_id: UUID


class RunPrecheckItem(Contract):
    key: RunPrecheckKey
    name: str
    ok: bool
    measured: float | list[str] | None = Field(
        description='잰 값. 배터리 % · 위치 확신도 0~1 · 시나리오 지도 판 id 목록 · 정상 연결된 장치 종류 목록. 없으면 null.')
    threshold: float | list[str] = Field(
        description='기준. 배터리 최소 % · 위치 확신도 최소 · 지금 승인 지도 판 id 목록 · 필요한 장치 종류 목록.')
    message: str


class RunPrecheckResult(Contract):
    ok: bool
    simulation: bool
    items: list[RunPrecheckItem]


# 일정 · 가용 · 예상 (app-design-lx 11/28 합의). 구간은 [start, end) 반열린 구간이다.
# MAINTENANCE (11/28 15:04): 정비 칸. 일정 표시뿐이라 로봇에 아무것도 보내지 않고, BATTERY_SWAP 처럼 시나리오 없이 만든다.
ScheduleKind = Literal['CONFIRMED', 'DRAFT', 'BATTERY_SWAP', 'MAINTENANCE']
SCENARIOLESS_KINDS = ('BATTERY_SWAP', 'MAINTENANCE')
# 칸 표시 이름 (가용 busy_label 로 나감). 비우면 서버 기본 이름 (배터리 교체 · 정비 · 시나리오 이름).
SlotLabel = Annotated[str, Field(min_length=1, max_length=64)]
# 예약 실행 상태. STARTING 은 서버가 칸을 잡고 시작 중 (다시 켜면 MISSED SCHEDULER_RESTARTED).
# SKIPPED 까닭: LEASE_HELD · RUN_ACTIVE · NO_ASSIGNMENT · ASSIGNMENT_INVALID ·
#   MULTI_FLOOR · STOP_LATCHED (로봇이 잠겨 있음, 사람만 푼다) · USER_STOP (시뮬 · 데모 칸: 사람이 누른 STOP 으로 잠김.
#   조종권 놓음 · 끊김 같은 자동 잠금은 예약 실행이 풀고 시작한다, 12/03) · SAFETY_STOP · CONFIRMER_NOT_ALLOWED (확정한 사람이
#   없거나 지금 그 로봇 권한이 없음) · REAL_ROBOT_SCHEDULE_DISABLED (실기는 아직 예약 실행 안 함, 설정 기본 꺼짐) ·
#   SHIFT_HANDOVER_HOLD (교대 전 shift_handover_min 분, 교대에 드는 로봇의 새 순찰 시작 보류) ·
#   BUSY_HOUR_HOLD (혼잡 시간 busy_hours 안, 교대에 드는 로봇의 정규 순찰 보류). MISSED 까닭: ROBOT_OFFLINE · WINDOW_PASSED · SCHEDULER_RESTARTED · SERVER_BUSY.
# FAILED 코드: 에이전트 run_result 거절 코드 · 실행 fail_code · START_TIMEOUT · LEASE_LOST · STOP_CONFIRM_FAILED ·
#   RUN_REPORT_LOST (end_at + 60 초 넘게 보고 없음, 늦은 보고는 SCHEDULE_RUN_LATE_REPORT 사건만).
ScheduleRunState = Literal['STARTING', 'STARTED', 'DONE', 'FAILED', 'SKIPPED', 'MISSED']
# MAINTENANCE: 정비 칸이 걸린 동안. CHARGING: 데모 로봇 (시뮬 · demo) 의 배터리 교체 칸이 걸린 동안만 (11/29).
# 실기 · 사용자 시뮬에는 내지 않는다 (배터리가 실제로 오르는 신호가 없음, 11/28 15:03).
AvailabilityState = Literal['FREE', 'BUSY', 'CHARGING', 'OFFLINE', 'MAINTENANCE']
EstimateSource = Literal['MEASURED', 'TABLE_UNMEASURED']


class ScheduleSlotCreate(Contract):
    robot_id: UUID
    scenario_id: UUID | None = None
    scenario_version: int | None = Field(default=None, ge=1, le=2147483647)
    gait: GaitName | None = None
    start: UTCDateTime
    end: UTCDateTime
    kind: ScheduleKind
    assignment_id: UUID | None = None
    memo: ApprovalText = Field(default='', max_length=2000)
    busy_label: SlotLabel | None = None

    @model_validator(mode='after')
    def slot_shape(self):
        if self.end <= self.start:
            raise ValueError('end must be after start')
        if (self.scenario_id is None) != (self.scenario_version is None):
            raise ValueError('scenario_id and scenario_version go together')
        if self.scenario_id is None and self.kind not in SCENARIOLESS_KINDS:
            raise ValueError('only BATTERY_SWAP or MAINTENANCE may omit scenario')
        return self


class ScheduleSlot(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('busy_label'))
    busy_label: str | None = None
    id: UUID
    robot_id: UUID
    scenario_id: UUID | None
    scenario_version: int | None
    gait: GaitName | None = Field(description=(
        '이 칸이 걷는 걷기 모드. 칸에 고른 값이 있으면 그 값, 없으면 지금 로봇 기본 걷기 (로봇 default_gait → 시뮬은 조직 '
        'sim_default_gait → start). 시나리오 없는 칸 (교체 · 정비) 은 null. 로봇 설정을 바꾸면 고르지 않은 칸의 값도 따라 바뀐다.'))
    gait_chosen: bool = Field(default=False, description=(
        '참 = 사람이 칸에 걷기 모드를 고름 (로봇 설정보다 이김). 거짓 = 로봇 기본 걷기를 따름 (시작할 때 그때 값으로, 팀장 12/04 04:23).'))
    start: UTCDateTime
    end: UTCDateTime
    kind: ScheduleKind
    assignment_id: UUID | None
    memo: str
    created_by: UUID
    created_at: UTCDateTime
    # 예약 실행 (11/28). null = 아직 시각 전 · 실행 대상 아님. code 는 까닭 · 실패 코드 (열린 문자열).
    run_state: ScheduleRunState | None = None
    run_id: UUID | None = None
    run_code: str | None = Field(default=None, max_length=64)
    # 칸을 CONFIRMED 로 만든 사람 (11/28 10:58). 시뮬 예약 실행은 이 사람 권한으로 잠금 해제를 미리 누른 것으로 본다.
    confirmed_by: UUID | None = None


class ScheduleSlotPatch(Contract):
    # 생략은 그대로 두고 null 은 거부한다. 시작 · 끝 순서와 시나리오 유무는 합친 값으로 서버가 다시 검사한다.
    robot_id: UUID = omitted()
    start: UTCDateTime = omitted()
    end: UTCDateTime = omitted()
    kind: ScheduleKind = omitted()
    gait: GaitName = omitted()
    busy_label: SlotLabel | None = omitted()  # null = 지움 (기본 이름으로)
    # 임무 넘기기 (X9 · 팀장 12/06): robot_id 와 함께 받는 로봇의 ACTIVE 배정 (같은 시나리오 · 같은 판). 한 거래로 옮겨 일정이 둘이 되지 않음 · 메모 · 고르지 않은 걷기는 그대로
    assignment_id: UUID = omitted()


class ScheduleDay(Contract):
    day: date
    tz: str
    slots: list[ScheduleSlot]


class RobotAvailability(Contract):
    robot_id: UUID
    robot_name: str
    state: AvailabilityState
    busy_until: UTCDateTime | None
    busy_slot_id: UUID | None
    busy_label: str | None
    battery_pct: float | None = Field(ge=0, le=100)
    demo: bool
    sim: bool
    location_label: str | None


class RobotAvailabilityList(Contract):
    items: list[RobotAvailability]


class EstimateRequest(Contract):
    scenario_id: UUID
    scenario_version: int | None = Field(default=None, ge=1, le=2147483647)
    robot_id: UUID
    gait: GaitName | None = Field(default=None, description='생략하면 로봇 default_gait, 그것도 없으면 start.')
    start: UTCDateTime | None = None
    # 이미 넣은 칸을 다시 예상할 때 그 칸 자신은 「다음 칸」 에서 뺀다.
    exclude_slot_id: UUID | None = None
    tz: str = Field(default='Asia/Seoul', min_length=1, max_length=64,
                    description='혼잡 시간 (OrgSettings.busy_hours, 현장 벽시계) 을 읽을 시간대.')


class BusyOverlap(Contract):
    """예상 [start, eta] 와 겹치는 현장 혼잡 시간 한 구간 (UTC 로 바꾼 값)."""
    label: str
    start: UTCDateTime
    end: UTCDateTime


class Estimate(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('busy_overlaps'))
    length_m: float = Field(ge=0)
    walk_s: float = Field(ge=0)
    task_s: float = Field(ge=0)
    eta: UTCDateTime
    margin_s: float | None
    end_battery_pct: float | None
    estimate_source: EstimateSource
    busy_overlaps: list[BusyOverlap] = Field(default_factory=list, description=(
        '예상 구간과 겹치는 현장 혼잡 시간 (11/29 D17). 비면 겹침 없음. 막지 않고 알리기만 한다.'))


# FH-SPEC-05 §13: phone -> robot, never routed through the control server.
PhoneRobotID = Annotated[str, Field(pattern=r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
                                    description='소문자 하이픈 UUID 표준형만 허용한다.',
                                    json_schema_extra={'format': 'uuid'})]


class PhoneEnvelope(Contract):
    id: str = Field(min_length=1, max_length=128)
    robot: PhoneRobotID
    proto: Literal['fh-phone/1'] = omitted()


class PhoneHello(PhoneEnvelope):
    t: Literal['hello']
    proto: Literal['fh-phone/1']
    ticket: str = Field(min_length=1, max_length=2048)
    device: UUID
    # 다른 화면에 보일 조종자 이름 (11/28, 선택). 표시용일 뿐 권한 판단에 쓰지 않는다.
    display_name: str = omitted(min_length=1, max_length=64)


class PhoneLease(PhoneEnvelope):
    t: Literal['lease.take', 'lease.request', 'lease.release', 'lease.cancel', 'view']


class PhoneStop(PhoneEnvelope):
    t: Literal['stop']
    request_id: UUID = omitted()


class PhoneRespond(PhoneEnvelope):
    t: Literal['lease.respond']
    request_id: UUID
    accept: bool = Field(strict=True)


class PhoneCommand(PhoneEnvelope):
    t: Literal['cmd']
    lease_id: UUID
    seq: Sequence
    vx: float = Field(strict=True, gt=-1e100, lt=1e100)
    vy: float = Field(strict=True, gt=-1e100, lt=1e100)
    wz: float = Field(strict=True, gt=-1e100, lt=1e100)


class PhoneUnlock(PhoneEnvelope):
    t: Literal['unlock']
    lease_id: UUID
    stop_gen: Sequence


class PhonePing(PhoneEnvelope):
    t: Literal['ping']
    client_time_ms: Sequence


class PhoneRunStart(PhoneEnvelope):
    t: Literal['run.start']
    lease_id: UUID
    run_id: UUID
    screen_id: UUID
    scenario_id: UUID
    scenario_version: int = Field(ge=1, strict=True)
    floor_id: UUID
    map_version_id: UUID
    assignment_id: UUID = omitted(description='시뮬은 생략, 실기는 필수. 인증된 simulation으로 실행기가 판정한다.')


class PhoneRunStartV2(PhoneEnvelope):
    t: Literal['run.start.v2']
    run_contract: Literal['scenario/2']
    execution_capability_revision: CapabilityRevision
    lease_id: UUID
    run_id: UUID
    screen_id: UUID
    scenario_id: UUID
    scenario_version: int = Field(ge=1, strict=True)
    floor_id: UUID
    map_version_id: UUID
    assignment_id: UUID = omitted()


class PhoneRunControl(PhoneEnvelope):
    t: Literal['run.control']
    run_id: UUID
    op: Literal['pause', 'resume', 'abort', 'return'] = Field(description='return: 복귀 (남은 지점 건너뛰고 끝 자리 · 출발점으로). ScreenRunControl 주석과 같음.')
    lease_id: UUID = omitted()
    screen_id: UUID = omitted()
    resume_token: str = omitted(min_length=1, repr=False,
                                description='같은 화면 재개의 비밀 증명. 에이전트는 해시만 보관하고 재바인딩 때 회전한다.')
    resume_from: int = omitted(ge=0, le=200, strict=True,
                               description='재개할 지점 순번 (ScreenRunControl.resume_from 과 같음). resume 때만.')

    @model_validator(mode='after')
    def controller_proof(self):
        if self.op in ('pause', 'resume', 'return') and (self.lease_id is None or self.screen_id is None):
            raise ValueError('pause/resume/return require lease_id and screen_id')
        if self.op == 'resume' and self.resume_token is None:
            raise ValueError('resume requires same-screen proof')
        if self.resume_from is not None and self.op != 'resume':
            raise ValueError('resume_from is only for resume')
        return self


class PhoneRunConfirm(PhoneEnvelope):
    """Reserved shape: first implementation always replies UNSUPPORTED_OPERATION."""
    t: Literal['run.confirm']
    lease_id: UUID
    run_id: UUID
    kind: Literal['FLOOR', 'OPERATOR']
    data: dict[str, JsonValue]


PhoneMessage = Annotated[PhoneHello | PhoneLease | PhoneStop | PhoneRespond | PhoneCommand | PhoneUnlock | PhonePing
                         | PhoneRunStart | PhoneRunStartV2 | PhoneRunControl | PhoneRunConfirm,
                         Field(discriminator='t')]


class PhonePolicyVelocityRange(Contract):
    """Accepted SI policy range, separate from the legacy phone input envelope."""
    vx_min_moving: float = Field(ge=0)
    vx_max: float
    vy_min: float
    vy_max: float
    wz_min: float
    wz_max: float


class PhoneLimits(Contract):
    # Additive metadata: old physical agents keep the original six bounds and
    # commands. Missing vx_mode means discrete; never infer a continuous range.
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    policy_adapter_id: str | None = Field(default=None, min_length=1, max_length=128)
    requires_forward_motion: bool = False
    policy_velocity_range: PhonePolicyVelocityRange | None = None
    vx_mode: Literal['discrete', 'continuous'] = 'discrete'
    vx_min_moving: float | None = Field(default=None, ge=0)
    experimental: list[Literal['reverse', 'lateral', 'turn_in_place']] = Field(default_factory=list)
    vx_min: float
    vx_max: float
    vy_min: float
    vy_max: float
    wz_min: float
    wz_max: float
    commands: list[Vector3]


class PhonePolicy(Contract):
    name: str = Field(min_length=1, max_length=128)
    version: str = Field(min_length=1, max_length=128)


class PhoneCapabilities(Contract):
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    run_contract: Literal['scenario/1']
    execution: ExecutionCapabilities = omitted(exclude_if=lambda value: value is None)


class PhoneMediaChannelCapability(Contract):
    available: bool = Field(strict=True)
    reason: str = Field(min_length=1, max_length=256)
    token: str | None = Field(min_length=43, max_length=43, repr=False)

    @model_validator(mode='after')
    def token_matches_availability(self):
        if self.available != (self.token is not None):
            raise ValueError('only available media channels receive a one-use token')
        return self


class PhoneMediaWelcome(Contract):
    version: Literal['media/1']
    path: Literal['/phone/media/ws']
    robot: PhoneRobotID
    epoch: Sequence
    episode_id: UUID | None
    rgb: PhoneMediaChannelCapability
    external: PhoneMediaChannelCapability
    lidar: PhoneMediaChannelCapability


class PhoneWelcome(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('capabilities', 'media'))
    media: PhoneMediaWelcome = omitted(exclude_if=lambda value: value is None)
    capabilities: PhoneCapabilities | None = None
    camera_token: str | None = Field(default=None, min_length=43, max_length=43, description='10초·1회용 영상 연결 토큰; 부모 연결에 종속')
    t: Literal['hello']
    id: str
    robot: PhoneRobotID
    proto: Literal['fh-phone/1']
    limits: PhoneLimits
    policy: PhonePolicy
    simulation: bool
    ping_interval_ms: Literal[1000]
    link_timeout_ms: Literal[3000]
    lease_timeout_ms: Literal[15000]


class PhoneMediaUpdate(Contract):
    """Authenticated parent notification after media binding changes, including revocation."""
    t: Literal['media.update']
    robot: PhoneRobotID
    media: PhoneMediaWelcome | None

    @model_validator(mode='after')
    def same_robot(self):
        if self.media is not None and self.media.robot != self.robot:
            raise ValueError('media update must belong to its parent robot')
        return self


class RunResumeDetail(Contract):
    run_id: UUID
    screen_id: UUID
    resume_token: str = Field(min_length=1, repr=False,
                              description='256 bit 이상 난수. 원래/재바인딩된 실행 연결에만 반환하며 기록·보기 연결에는 금지한다.')


PhoneHolderType = Literal['USER', 'RUN']


class PhoneReply(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('detail', 'holder_type', 'holder_name'))
    detail: RunResumeDetail | None = None
    # LEASE_HELD 거절에만 (11/28): 누가 쥐었는지. PhoneState 의 같은 두 칸과 같은 뜻.
    holder_type: PhoneHolderType | None = Field(default=None, exclude_if=lambda v: v is None)
    holder_name: str | None = Field(default=None, max_length=64, exclude_if=lambda v: v is None)
    t: Literal['reply']
    id: str
    ok: bool
    error: ErrorBody | None
    lease_id: UUID | None
    request_id: UUID | None


class PhoneRequester(Contract):
    user_id: UUID
    device_id: UUID


class PhoneLeaseRequested(Contract):
    t: Literal['lease.requested']
    robot: PhoneRobotID
    request_id: UUID
    requester: PhoneRequester
    expires_at: UTCDateTime


class PhoneLeaseResult(Contract):
    t: Literal['lease.result']
    robot: PhoneRobotID
    request_id: UUID
    result: Literal['ACCEPTED', 'DECLINED', 'TIMEOUT', 'CANCELED']
    error: str | None


class PhoneCmdAck(Contract):
    t: Literal['cmd.ack']
    id: str
    seq: Sequence
    applied: Vector3
    clipped: bool
    reason: str | None


class PhonePosture(Contract):
    z: float | None
    tilt_deg: float | None
    fallen: bool | None
    body_still: bool | None


class PhoneEcho(Contract):
    id: str
    client_time_ms: Sequence
    agent_time_ms: Sequence


class RunSnapshot(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('remaining_m'))
    run_id: UUID
    status: RunStatus
    step: Sequence
    progress: Progress
    wait_reason: RunWaitReason | None
    # Unknown future failure codes still reach the generic failure UI.
    fail_code: str | None
    remaining_m: float | None = Field(default=None, ge=0, description=(
        '남은 경로 거리 (m). 서버가 화면 상태 (ScreenState.run) 에 싣는다. 에이전트 · 서버에 계획 경로 점이 없어 '
        '지금 위치 → 다음 경유점 (progress.done 번째) → … → 끝 경유점 꺾은선 길이다 (장애물을 돌아가는 실제 길보다 짧을 수 있다). '
        '끝난 뒤 돌아가기 (finish) 는 넣지 않는다. COMPLETED 는 0. 위치를 모르거나 다른 층 · 지도판이거나 경로 · 진행이 어긋나거나 '
        'FAILED · CANCELED 면 null. 에이전트가 보낸 값은 쓰지 않는다.'))
    # 복귀 중 (조정 12/04 04:30): 서버가 화면 상태 (ScreenState.run) 에만 싣는다. 남은 지점을 복귀 (OPERATOR_RETURN) 로 넘기고
    # 충전 자리로 가는 실행이면 true 이고, 그때 progress.done 은 넘긴 지점을 세지 않는다. 아니면 칸 없음.
    returning: bool | None = Field(default=None, strict=True, exclude_if=lambda v: v is None)

    @model_validator(mode='after')
    def paused_reason(self):
        if self.wait_reason is not None and self.status != 'PAUSED':
            raise ValueError('wait_reason is only valid while PAUSED')
        if self.fail_code in ('LINK_LOST', 'STOPPED_BY_USER', 'RECORDING_UNAVAILABLE', 'SIM_SELF_STOP'):
            raise ValueError('pause reasons are not failure codes')
        return self


class PhoneRunUpdate(RunSnapshot):
    t: Literal['run.update'] = 'run.update'


class PhoneState(AgentState):
    model_config = ConfigDict(json_schema_extra=optional_response_fields(
        'run', 'controller_since', 'reported_run', 'robot_serial', 'sensor_age_ms', 'robot_info', 'field_gate'))
    robot_serial: str | None = Field(default=None, pattern=r'^(0|[1-9][0-9]{0,9})-(0|[1-9][0-9]{0,9})$',
                                    exclude_if=lambda value: value is None)
    sensor_age_ms: int | None = Field(default=None, ge=0, strict=True,
                                     exclude_if=lambda value: value is None)
    run: RunSnapshot | None = None
    robot: PhoneRobotID
    controller: UUID | None
    controller_device: UUID | None
    controller_connected: bool
    lease_id: UUID | None
    stop_requested: bool | None
    posture: PhonePosture
    velocity: tuple[float | None, float | None, float | None]
    echo: PhoneEcho | None
    wall_time_ms: Sequence
    sim_time_s: float | None
    sim_wall_delta_s: float | None
    simulation: bool
    # 누가 Hub 를 쥐었나 (11/28 웹 시뮬 탭). USER: 폰 직결 조종자 또는 서버 중계 뒤의 사람.
    # RUN: 예약 실행이 쥔 RUN lease (이름 null). null: 아무도 안 쥠. 이름은 폰 hello · 서버 unlock 이 준 것, 모르면 null.
    holder_type: PhoneHolderType | None
    holder_name: str | None = Field(max_length=64)


class PhoneStateUpload(Contract):
    """Display-only relay. Possession of an issued pass is checked with app auth."""
    t: Literal['phone.state']
    robot: UUID
    pass_token: str = Field(min_length=1, max_length=4096, repr=False)
    sequence: Sequence
    observed_at: UTCDateTime
    robot_serial: str = Field(pattern=r'^(0|[1-9][0-9]{0,9})-(0|[1-9][0-9]{0,9})$')
    sensor_age_ms: int = Field(ge=0, le=1000, strict=True)
    state: AgentState

    @model_validator(mode='after')
    def physical_display_only(self):
        if any(int(part) > 0xFFFFFFFF for part in self.robot_serial.split('-')):
            raise ValueError('DDS serial must contain uint32 values')
        if self.state.mode not in ('FREE', 'USER') or self.state.reported_run is not None:
            raise ValueError('physical manual display only')
        if self.state.speed is not None and self.state.speed < 0:
            raise ValueError('nonnegative measured speed required')
        if self.state.devices_changed is not None and len(self.state.devices_changed) > 16:
            raise ValueError('at most sixteen physical devices')
        if any(len(d.key) > 64 or len(d.label) > 128 for d in self.state.devices_changed or []):
            raise ValueError('bounded physical device descriptors required')
        if any(value is not None for value in self.state.pose.model_dump().values()):
            raise ValueError('physical relay does not accept map poses')
        return self


class PhoneTicketClaims(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('run_cancel'))
    iss: Literal['fh-control']
    aud: Literal['fh-phone/1']
    org: UUID
    robot: PhoneRobotID
    sub: UUID
    device: UUID
    purpose: Literal['control', 'view']
    surface: Literal['phone', 'pc'] = 'phone'
    run_cancel: bool = Field(default=False, strict=True,
                            description='서버 서명 PAUSED 취소 권한만. 생략=false; 조종·해제·재개 권한을 주지 않는다.')
    iat: Sequence
    exp: Sequence
    jti: UUID

    @model_validator(mode='after')
    def short_lifetime(self):
        if not 0 < self.exp - self.iat <= 600:
            raise ValueError('ticket lifetime must be 1..600 seconds')
        return self



class PhonePassRequest(Contract):
    device: UUID
    purpose: Literal['control', 'view']
    surface: Literal['phone', 'pc'] = 'phone'
    switch: bool = Field(default=False, strict=True, description='앞 로봇 반납 확인 뒤에만 명시 true')


class PhonePassResponse(Contract):
    token: str
    exp: Sequence
    kid: str


class CameraHello(Contract):
    t: Literal['camera.hello']
    robot: PhoneRobotID
    token: str = Field(min_length=43, max_length=43)


class CameraFrame(Contract):
    t: Literal['camera.frame']
    robot: PhoneRobotID
    seq: Sequence
    mime: Literal['image/jpeg']
    width: int = Field(ge=1, le=640)
    height: int = Field(ge=1, le=360)
    jpeg: str = Field(min_length=4, max_length=87384, pattern=r'^[A-Za-z0-9+/]+={0,2}$')


class CameraStatus(Contract):
    t: Literal['camera.status']
    robot: PhoneRobotID
    state: Literal['NO_VIDEO']


# media/1 is a dedicated observation socket, never AgentMessage/PhoneMessage.
MEDIA_JPEG_MAX_BYTES = 65_536
MEDIA_JPEG_MAX_HZ = 5
MEDIA_POINT_MAX_COUNT = 4_000
MEDIA_POINT_MAX_HZ = 2
MEDIA_POINT_MAX_ABS_M = 10_000
EXTERNAL_VIEW_MAX_HZ = 10
MediaChannel = Literal['rgb', 'external', 'lidar', 'depth']
MediaSource = Literal['d435i_rgb', 'go2_front', 'gazebo_external', 'l1', 'go2_depth', 'depth_anything_v2_small']


class MediaLimits(Contract):
    jpeg_max_bytes: Literal[65536] = 65536
    jpeg_max_width: Literal[640] = 640
    jpeg_max_height: Literal[360] = 360
    jpeg_max_hz: Literal[5] = 5
    point_max_count: Literal[4000] = 4000
    point_max_hz: Literal[2] = 2
    point_max_abs_m: Literal[10000] = 10000
    external_view_max_hz: Literal[10] = 10
    latest_queue_size: Literal[1] = 1


class MediaBinding(Contract):
    robot: PhoneRobotID
    epoch: Sequence
    # Required null for hardware; simulation uses the current episode UUID.
    episode_id: UUID | None


class MediaHello(MediaBinding):
    t: Literal['media.hello']
    version: Literal['media/1']
    channel: MediaChannel
    token: str = Field(min_length=43, max_length=43, repr=False)


class MediaHeader(MediaBinding):
    version: Literal['media/1']
    channel: MediaChannel
    source: MediaSource
    seq: Sequence
    captured_at: UTCDateTime
    frame: str = Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9_/-]+$')

    @model_validator(mode='after')
    def channel_source(self):
        allowed = {'rgb': ('d435i_rgb', 'go2_front'),
                   'external': ('gazebo_external',), 'lidar': ('l1',), 'depth': ('go2_depth',),
                   'depth_v2': ('depth_anything_v2_small',)}
        if self.source not in allowed[self.channel]:
            raise ValueError('source does not belong to channel')
        if self.channel == 'external' and self.episode_id is None:
            raise ValueError('external camera requires simulation episode')
        return self


class MediaDepthPoint(Contract):
    """One metric distance on the picture: u, v are 0..1 of width, height; m is metres."""
    u: float = Field(ge=0, le=1, strict=True)
    v: float = Field(ge=0, le=1, strict=True)
    m: float = Field(gt=0, le=10000, strict=True)


class MediaVideoFrame(MediaHeader):
    t: Literal['media.video']
    # depth_v2: server-made Depth Anything V2 Small picture; view only, agents never upload it. Its source picture:
    # a physical robot's front camera (from its agent), or a simulated/demo robot's front render (from the session
    # that opened that robot's depth tile). Never an episode frame. depth_points: D435i distances on hardware,
    # empty for a simulated robot (the screen measures its own 3D distance).
    channel: Literal['rgb', 'external', 'depth', 'depth_v2']
    mime: Literal['image/jpeg']
    width: int = Field(ge=1, le=640, strict=True)
    height: int = Field(ge=1, le=360, strict=True)
    jpeg: str = Field(min_length=4, max_length=87384, pattern=r'^[A-Za-z0-9+/]+={0,2}$')
    depth_min_m: float | None = Field(default=None, ge=0, le=10000, strict=True, exclude_if=lambda v: v is None)
    depth_max_m: float | None = Field(default=None, gt=0, le=10000, strict=True, exclude_if=lambda v: v is None)
    depth_points: list[MediaDepthPoint] | None = Field(default=None, max_length=64, exclude_if=lambda v: v is None)
    # Private agent uplink metadata. The relay removes it before publishing to viewers.
    follow_fence: UUID | None = Field(default=None, exclude_if=lambda v: v is None)

    model_config = ConfigDict(json_schema_extra=optional_response_fields('depth_min_m', 'depth_max_m', 'depth_points', 'follow_fence'))

    @model_validator(mode='after')
    def bounded_jpeg(self):
        if self.follow_fence is not None and (self.channel not in ('rgb', 'depth') or self.episode_id is not None):
            raise ValueError('follow capture belongs to live RGB or depth')
        if self.channel == 'depth':
            if (self.depth_min_m is None or self.depth_max_m is None
                    or self.depth_min_m >= self.depth_max_m or self.episode_id is not None):
                raise ValueError('hardware depth requires an increasing metric colour range')
        elif self.depth_min_m is not None or self.depth_max_m is not None:
            raise ValueError('metric depth range belongs only to depth')
        if self.channel == 'depth_v2':
            if self.depth_points is None or self.episode_id is not None:
                raise ValueError('depth_v2 is never an episode frame and always carries depth_points (may be empty)')
        elif self.depth_points is not None:
            raise ValueError('depth_points belong only to depth_v2')
        try:
            data = base64.b64decode(self.jpeg, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError('invalid JPEG base64') from error
        if len(data) > MEDIA_JPEG_MAX_BYTES or not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
            raise ValueError('expected JPEG markers and at most 65536 decoded bytes')
        if base64.b64encode(data).decode('ascii') != self.jpeg:
            raise ValueError('JPEG base64 must be canonical')
        return self


class MediaPose(Contract):
    x: float = Field(ge=-10000, le=10000, strict=True)
    y: float = Field(ge=-10000, le=10000, strict=True)
    z: float = Field(ge=-10000, le=10000, strict=True)
    yaw: float = Field(ge=-math.pi, le=math.pi, strict=True)


class MediaPointCloudHeader(MediaHeader):
    """One JSON header followed immediately by one binary message of count*12 bytes."""
    t: Literal['media.points']
    channel: Literal['lidar']
    source: Literal['l1']
    frame: Literal['map', 'lidar_link', 'odom']
    map_version_id: UUID | None
    pose: MediaPose | None
    count: int = Field(ge=0, le=20000, strict=True)
    truncated: bool = Field(strict=True)
    encoding: Literal['xyz_f32le']
    byte_length: int = Field(ge=0, le=240000, strict=True)
    edge_u8: str = Field(default=None, max_length=26668, strict=True,
                         exclude_if=lambda v: v is None,
                         description='Optional canonical base64 of count uint8 edge strengths, in XYZ order; 0 means no edge, 255 means edge.')

    model_config = ConfigDict(json_schema_extra=optional_response_fields('edge_u8'))

    @model_validator(mode='after')
    def point_layout(self):
        if self.edge_u8 is not None:
            try:
                edges = base64.b64decode(self.edge_u8, validate=True)
            except (ValueError, binascii.Error) as error:
                raise ValueError('invalid edge_u8 base64') from error
            if len(edges) != self.count or base64.b64encode(edges).decode('ascii') != self.edge_u8:
                raise ValueError('edge_u8 requires canonical base64 of count bytes')
        if self.byte_length != self.count * 12:
            raise ValueError('XYZ float32 LE requires byte_length = count * 12')
        if self.frame == 'map' and (self.map_version_id is None or self.pose is None):
            raise ValueError('map points require a verified map version and pose/TF')
        if self.frame == 'odom' and (self.map_version_id is not None or self.pose is None):
            raise ValueError('odom points require odometry pose and no map version')
        if self.frame == 'lidar_link' and (self.map_version_id is not None or self.pose is not None):
            raise ValueError('raw lidar points must not claim map pose/version')
        return self

    def validate_payload(self, payload: bytes) -> None:
        validate_xyz_payload(payload, self.byte_length)


def validate_xyz_payload(payload: bytes, expected_length: int) -> None:
    if not isinstance(payload, bytes) or len(payload) != expected_length:
        raise ValueError('point binary length differs from header')
    for (coordinate,) in struct.iter_unpack('<f', payload):
        if not math.isfinite(coordinate) or abs(coordinate) > MEDIA_POINT_MAX_ABS_M:
            raise ValueError('point coordinate must be finite and within 10000 m')


class SlamHeader(MediaBinding):
    version: Literal['media/1']
    episode_id: None
    captured_at: UTCDateTime
    seq: Sequence
    frame: str = Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9_/-]+$')


class SlamPointCloudHeader(SlamHeader):
    t: Literal['media.slam_points']
    channel: Literal['slam']
    source: Literal['rt/uslam/frontend/cloud_world_ds']
    count: int = Field(ge=1, le=4000, strict=True)
    truncated: bool = Field(strict=True)
    encoding: Literal['xyz_f32le']
    byte_length: int = Field(ge=12, le=48000, strict=True)

    @model_validator(mode='after')
    def point_layout(self):
        if self.byte_length != self.count * 12:
            raise ValueError('XYZ float32 LE requires byte_length = count * 12')
        return self

    def validate_payload(self, payload: bytes) -> None:
        validate_xyz_payload(payload, self.byte_length)


class SlamPoseFrame(SlamHeader):
    t: Literal['media.slam_pose']
    channel: Literal['slam_pose']
    source: Literal['rt/uslam/frontend/odom', 'rt/uslam/localization/odom']
    child_frame: str = Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9_/-]+$')
    pose: MediaPose


class SlamStatus(MediaBinding):
    t: Literal['media.status']
    version: Literal['media/1']
    episode_id: None
    channel: Literal['slam', 'slam_pose']
    state: Literal['NO_SLAM']
    reason: str = Field(min_length=1, max_length=256)


SlamMessage = Annotated[SlamPointCloudHeader | SlamPoseFrame | SlamStatus, Field(discriminator='t')]


class MediaStatus(MediaBinding):
    t: Literal['media.status']
    version: Literal['media/1']
    channel: MediaChannel
    state: Literal['NO_VIDEO', 'NO_POINTS', 'UNAVAILABLE']
    reason: str = Field(min_length=1, max_length=256)


class MediaDetectBox(Contract):
    """One detection on the front picture: x0..y1 are 0..1 of width, height; m is the D435i metres at the box (or none)."""
    label: str = Field(min_length=1, max_length=32)
    score: float = Field(ge=0, le=1, strict=True)
    x0: float = Field(ge=0, le=1, strict=True)
    y0: float = Field(ge=0, le=1, strict=True)
    x1: float = Field(ge=0, le=1, strict=True)
    y1: float = Field(ge=0, le=1, strict=True)
    m: float | None = Field(default=None, gt=0, le=100, strict=True, exclude_if=lambda v: v is None)
    # 「따라와」 (12/06 04:32): 음성 따라가기가 따라가는 사람 (화면이 다른 색으로). 거짓이면 칸을 빼고 내보낸다
    follow: bool = Field(default=False, strict=True, exclude_if=lambda v: not v)


class MediaDetectFrame(MediaBinding):
    """Server → viewer only (channel detect, detect-2216): boxes the server found on one hardware front camera picture
    (rgb seq · captured_at of that picture). Agents never upload it. ms: model time for that picture. source: the
    detector (FH_DETECT_BACKEND), with _owlv2_b when OWLv2-B also looked for one voice go_to name on that picture."""
    t: Literal['media.detect']
    version: Literal['media/1']
    channel: Literal['detect']
    source: Literal['yoloe_26s', 'rfdetr_s', 'yoloe_26s_owlv2_b', 'rfdetr_s_owlv2_b']
    seq: Sequence
    captured_at: UTCDateTime
    width: int = Field(ge=1, le=640, strict=True)
    height: int = Field(ge=1, le=360, strict=True)
    ms: float = Field(ge=0, le=10000)
    boxes: list[MediaDetectBox] = Field(max_length=32)


MediaMessage = Annotated[MediaVideoFrame | MediaPointCloudHeader | MediaStatus, Field(discriminator='t')]


class ExternalCameraViewRequest(MediaBinding):
    """Observer-only request; server fixes camera entity/service, never robot pose."""
    t: Literal['external.view']
    version: Literal['observer/1']
    episode_id: UUID
    seq: Sequence
    yaw: float = Field(ge=-math.pi, le=math.pi, strict=True, description='Orbit yaw in radians.')
    pitch: float = Field(ge=-1.2, le=1.2, strict=True, description='Orbit pitch in radians.')
    radius: float = Field(ge=0.5, le=10, strict=True, description='Orbit radius in metres.')


class PhotoUploadMetadata(Contract):
    """Agent-authenticated REST metadata; ownership is rechecked against auth/DB."""
    org_id: UUID
    robot_id: UUID
    run_id: UUID
    waypoint_idx: int = Field(ge=0, le=199, strict=True)
    step_idx: int = Field(ge=0, le=99, strict=True)
    source: Literal['rgb']
    captured_at: UTCDateTime
    mime: Literal['image/jpeg']
    byte_length: int = Field(ge=4, le=65536, strict=True)
    sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    idempotency_key: IdempotencyKey

    def validate_payload(self, payload: bytes) -> None:
        import hashlib
        if not isinstance(payload, bytes) or len(payload) != self.byte_length:
            raise ValueError('photo binary length differs from metadata')
        if not payload.startswith(b'\xff\xd8') or not payload.endswith(b'\xff\xd9'):
            raise ValueError('expected JPEG markers')
        if hashlib.sha256(payload).hexdigest() != self.sha256:
            raise ValueError('photo SHA-256 differs from metadata')


class PhotoUploadReceipt(PhotoUploadMetadata):
    """Emitted only after atomic bytes + metadata commit; ACK precedes step success."""
    photo_id: UUID
    stored_at: UTCDateTime

    @model_validator(mode='after')
    def stored_after_capture(self):
        if self.stored_at < self.captured_at:
            raise ValueError('storage receipt cannot precede capture')
        return self


SENSOR_LOG_MAX_BYTES = 4 * 1024 * 1024
SENSOR_LOG_MAX_FRAMES = 60


class SensorLogUploadMetadata(Contract):
    """Agent-authenticated REST metadata of one SENSOR_LOG lidar/rgb file (same rules as PhotoUploadMetadata)."""
    org_id: UUID
    robot_id: UUID
    run_id: UUID
    waypoint_idx: int = Field(ge=0, le=199, strict=True)
    step_idx: int = Field(ge=0, le=99, strict=True)
    device: Literal['lidar', 'rgb']
    started_at: UTCDateTime
    mime: Literal['application/json']
    frame_count: int = Field(ge=1, le=SENSOR_LOG_MAX_FRAMES, strict=True)
    byte_length: int = Field(ge=2, le=SENSOR_LOG_MAX_BYTES, strict=True)
    sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    idempotency_key: IdempotencyKey

    def validate_payload(self, payload: bytes) -> 'SensorLogDocument':
        import hashlib
        if not isinstance(payload, bytes) or len(payload) != self.byte_length:
            raise ValueError('sensor log length differs from metadata')
        if hashlib.sha256(payload).hexdigest() != self.sha256:
            raise ValueError('sensor log SHA-256 differs from metadata')
        document = SensorLogDocument.model_validate_json(payload)
        if document.device != self.device or len(document.frames) != self.frame_count:
            raise ValueError('sensor log body differs from metadata')
        if any(frame.captured_at < self.started_at for frame in document.frames):
            raise ValueError('sensor log frame precedes its start')
        return document


class SensorLogUploadReceipt(SensorLogUploadMetadata):
    """Emitted only after atomic bytes + event commit; ACK precedes step success."""
    log_id: UUID
    stored_at: UTCDateTime

    @model_validator(mode='after')
    def stored_after_start(self):
        if self.stored_at < self.started_at:
            raise ValueError('storage receipt cannot precede recording')
        return self


class SensorLogLidarFrame(Contract):
    """One L1 ring: same layout as MediaPointCloudHeader lidar_link (xyz float32 LE, body frame, no map pose)."""
    elapsed_s: float = Field(ge=0, le=3600, strict=True)
    captured_at: UTCDateTime
    frame: Literal['lidar_link']
    encoding: Literal['xyz_f32le']
    count: int = Field(ge=0, le=20000, strict=True)
    points: str = Field(max_length=320000, pattern=r'^[A-Za-z0-9+/]*={0,2}$')

    @model_validator(mode='after')
    def point_layout(self):
        try:
            data = base64.b64decode(self.points, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError('invalid point base64') from error
        validate_xyz_payload(data, self.count * 12)
        return self


class SensorLogRgbFrame(Contract):
    """One RGB still, under the photo JPEG limits."""
    elapsed_s: float = Field(ge=0, le=3600, strict=True)
    captured_at: UTCDateTime
    mime: Literal['image/jpeg']
    jpeg: str = Field(min_length=4, max_length=87384, pattern=r'^[A-Za-z0-9+/]+={0,2}$')

    @model_validator(mode='after')
    def bounded_jpeg(self):
        try:
            data = base64.b64decode(self.jpeg, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError('invalid JPEG base64') from error
        if len(data) > MEDIA_JPEG_MAX_BYTES or not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
            raise ValueError('expected JPEG markers and at most 65536 decoded bytes')
        return self


class SensorLogDocument(Contract):
    """The stored SENSOR_LOG lidar/rgb file body (application/json)."""
    format: Literal['foothold-sensor-log/1']
    device: Literal['lidar', 'rgb']
    frames: list[SensorLogLidarFrame | SensorLogRgbFrame] = Field(min_length=1, max_length=SENSOR_LOG_MAX_FRAMES)

    @model_validator(mode='after')
    def one_device(self):
        kind = SensorLogLidarFrame if self.device == 'lidar' else SensorLogRgbFrame
        if not all(isinstance(frame, kind) for frame in self.frames):
            raise ValueError('every frame must belong to the log device')
        times = [frame.elapsed_s for frame in self.frames]
        if times != sorted(set(times)):
            raise ValueError('sensor log frames must occur in time order')
        return self


class SimFailureDetail(Contract):
    """Allowlisted diagnostics; only exact resource pre-creation proof releases a slot."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    reason: Literal['resources_low', 'manager_unreachable', 'slot_busy', 'unknown', 'guard_access']
    start_not_created: bool = Field(default=False, strict=True)
    mem_available_mib: float | None = Field(default=None, ge=0, strict=True)
    load1: float | None = Field(default=None, ge=0, strict=True)
    min_mem_available_mib: float | None = Field(default=None, ge=0, strict=True)
    max_load1: float | None = Field(default=None, ge=0, strict=True)


class SimWorldFloor(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('ros_floor_id'))
    floor_id: UUID
    name: str
    floor_z: float
    map_version_id: UUID
    ros_floor_id: str | None = None


class SimWorld(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('map_id', 'floors', 'spawn_floor_ids', 'env'))
    map_id: UUID | None = None
    floors: list[SimWorldFloor] = Field(default_factory=list)
    spawn_floor_ids: list[Literal['l1', 'l2', 'l3']] = Field(default_factory=list)
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=40)
    description: str = Field(default='', max_length=200)
    env: Literal['site', 'empty', 'obstacles', 'course'] = 'site'


class SimWorldStart(Contract):
    world_id: str = Field(min_length=1, max_length=128)
    spawn_floor_id: Literal['l1', 'l2', 'l3'] | None = None

    @model_validator(mode='after')
    def normalize_building(self):
        # Connected multi-floor worlds (v5_building, plant_a) start as one world plus a spawn floor.
        world, _, floor = self.world_id.partition('/')
        floors = SIM_WORLD_FLOORS.get(world, ())
        if len(floors) > 1 and floor:
            if floor not in floors:
                raise ValueError('spawn floor does not belong to world')
            if self.spawn_floor_id is not None and self.spawn_floor_id != floor:
                raise ValueError('conflicting spawn floor alias')
            self.world_id, self.spawn_floor_id = world, floor
        floors = SIM_WORLD_FLOORS.get(self.world_id, ())
        if len(floors) > 1:
            if self.spawn_floor_id is None:
                self.spawn_floor_id = 'l1'
            elif self.spawn_floor_id not in floors:
                raise ValueError('spawn floor does not belong to world')
        elif self.spawn_floor_id is not None:
            raise ValueError('spawn floor selection requires a connected building')
        return self


class SimStartPoint(Contract):
    """시뮬 몸의 처음 자리. 띄울 층 승인 지도 판의 지점 ID 하나, 또는 그 지도 틀 (= 시뮬 월드 틀) 의 x · y (· yaw) m · rad.
    서버는 지도 밖 · 막힌 칸 · 진입 금지 구역이면 띄우지 않고 거절한다 (옮겨 맞추지 않는다)."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    waypoint_id: str | None = Field(default=None, min_length=1, max_length=128, exclude_if=lambda value: value is None)
    x: float | None = Field(default=None, strict=True, allow_inf_nan=False, exclude_if=lambda value: value is None)
    y: float | None = Field(default=None, strict=True, allow_inf_nan=False, exclude_if=lambda value: value is None)
    yaw: float | None = Field(default=None, strict=True, allow_inf_nan=False, exclude_if=lambda value: value is None)

    @model_validator(mode='after')
    def one_kind(self):
        if self.waypoint_id is not None:
            if self.x is not None or self.y is not None or self.yaw is not None:
                raise ValueError('waypoint_id or x/y/yaw, not both')
        elif self.x is None or self.y is None:
            raise ValueError('start point needs waypoint_id or both x and y')
        return self


class SimStartRequest(SimWorldStart):
    robot_id: UUID | None = Field(default=None, description="Omit to allocate a new local simulation robot.")
    demo: bool = Field(default=False, description='새로 여는 세대를 데모 로봇으로 둔다. 이미 같은 사람이 쓰는 슬롯이면 바꾸지 않는다.')
    rehearsal: bool = Field(default=False, exclude_if=lambda value: not value,
        description='임시 예행 로봇으로 띄운다 (팀장 12/03 17:27). 서버에서는 robot_id 없이 새 몸 · 목록 · 일정 · 기록에서 숨김 · 지우면 보관 · 화면 신호가 끊기면 서버가 지움. 담당자당 상한에 세지 않고 동시 실행 수에는 센다. demo 와 함께 쓸 수 없다.')
    name: str | None = Field(default=None, min_length=1, max_length=128, exclude_if=lambda value: value is None,
        description='로봇 이름 (로봇 설정 이름과 같은 규칙 · 앞뒤 공백 제거, 조직 안 같은 이름이면 409 ROBOT_NAME_TAKEN). 없으면 지금 이름 그대로.')
    auto_name: bool = Field(default=False, exclude_if=lambda value: not value,
        description='새로 시작하는 로봇에 조직의 다음 K-번호를 부여한다. name과 함께 쓸 수 없다.')
    start: SimStartPoint | None = Field(default=None, exclude_if=lambda value: value is None,
        description='처음 자리. 없으면 월드 · 슬롯 기본 자리. 관리자에게는 x · y · yaw 로만 간다.')

    @model_validator(mode='after')
    def exclusive_name(self):
        if self.auto_name and self.name is not None:
            raise ValueError('name or auto_name, not both')
        if self.rehearsal and self.demo:
            raise ValueError('rehearsal or demo, not both')
        return self


class SimOwnerChange(Contract):
    """서버 → 시뮬 관리자: 띄운 몸의 담당만 바꾼다 (몸 · 세대 · 연결 키는 그대로). 11/29 시뮬 담당 바꾸기."""
    generation: int = Field(ge=1, le=9223372036854775807)
    previous_owner_id: UUID
    owner_id: UUID


class SimRemove(Contract):
    generation: int = Field(ge=1, le=9223372036854775807)
    request_nonce: UUID


class SimMapBinding(Contract):
    """Server-verified canonical GT registration; PNG and PGM hashes are distinct."""
    world_id: Literal['v5_building', 'plant_a', 'warehouse', 'factory_site', 'sim_empty', 'sim_obstacles', 'terrain_course', 'obstacle_arena',
                      'site_factory_f2', 'site_factory_roof', 'site_tunnel_a', 'site_tunnel_b', 'site_overseas_ground', 'site_overseas_pipes',
                      'collapsed_house_v2']
    building_id: UUID
    ros_building_id: str = Field(min_length=1, max_length=64)
    ros_floor_id: Literal['l1', 'l2', 'l3', 'f1']
    ros_map_version: str = Field(min_length=1, max_length=64)
    floor_id: UUID
    map_version_id: UUID
    sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    source_pgm_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    resolution: float = Field(gt=0)
    origin: tuple[float, float, float]
    width: int = Field(gt=0, le=4096, strict=True)
    height: int = Field(gt=0, le=4096, strict=True)
    source: Literal['SIMULATION']

    @model_validator(mode='after')
    def world_floor(self):
        if self.ros_floor_id not in SIM_WORLD_FLOORS[self.world_id]:
            raise ValueError('floor does not belong to world')
        return self


class SimVitalsStart(Contract):
    """Same body restart (11/29): the server's last received state report, never invented.

    joint_temp_c is the SDK order of Go2Temperature.joints (null = not reported). rest_s is the time
    since that report; the simulator cools the joints over it with its own thermal model.
    """
    battery_soc: float | None = Field(default=None, ge=0, le=100)
    joint_temp_c: list[Annotated[int, Field(ge=1, le=150)] | None] | None = Field(
        default=None, min_length=12, max_length=12)
    rest_s: float = Field(ge=0, le=10 * 365 * 86400)


class SimDemoChange(Contract):
    """서버 → 시뮬 관리자: 띄운 몸의 데모 여부만 바꾼다. 데모 몸은 담당자당 상한에 세지 않는다 (mai 12/03 12:56)."""
    generation: int = Field(ge=1, le=9223372036854775807)
    demo: StrictBool


class SimProvision(SimStartRequest):
    robot_id: UUID
    map_bindings: list[SimMapBinding] = Field(default_factory=list, max_length=3)
    vitals: SimVitalsStart | None = Field(default=None, description='같은 몸을 다시 띄울 때 마지막 배터리 · 관절 온도. 없으면 시뮬 기본값.')
    generation: int = Field(ge=1, le=9223372036854775807)
    owner_id: UUID
    org_id: UUID
    agent_token: str = Field(min_length=32, max_length=256, repr=False)
    objects: list[SimPlacedObject] | None = Field(default=None, max_length=64, exclude_if=lambda value: value is None,
        description='23 시뮬 물체: 시작 층 승인 판의 features.objects. 없으면 보내지 않음 (옛 simmgr 은 모르는 키 거절).')


class SimCatalog(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('available_slots', 'dynamic_slots'))
    worlds: list[SimWorld]
    slots: list[UUID]
    available_slots: list[UUID] = Field(default_factory=list, description='Unclaimed start candidates with a provisioned pass key. Snapshot only.')
    dynamic_slots: bool = False
    max_robots: int = Field(ge=1, le=19)  # One reserved manager port in the local MuJoCo range
    launcher: Literal['fake', 'native-single', 'mujoco-local']
    manager_instance_id: UUID | None = None


class SimRemoval(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('deadline_clean'))
    robot_id: UUID
    generation: int = Field(ge=1, le=9223372036854775807)
    request_nonce: UUID
    manager_instance_id: UUID
    absent: bool = Field(strict=True)
    startup_clean: bool = Field(strict=True)
    deadline_clean: bool = Field(default=False, strict=True,
                                 description='The current manager confirmed cleanup at the deadline for this slot and generation.')


class SimCleanupSlot(Contract):
    robot_id: UUID
    owner_id: UUID
    generation: int = Field(ge=1, le=9223372036854775807)
    can_recover: bool


class SimRobot(Contract):
    model_config = ConfigDict(json_schema_extra=optional_response_fields('spawn_floor_id'))
    spawn_floor_id: Literal['l1', 'l2', 'l3'] | None = None
    generation: int = Field(ge=1, le=9223372036854775807)
    robot_id: UUID
    owner_id: UUID
    world_id: str
    simulation: Literal[True]
    state: Literal['STARTING', 'PREPARED', 'RUNNING', 'STOPPING', 'ERROR']
    agent_address: str
    namespace: str
    tf_prefix: str
    command_topic: str
    launcher: Literal['fake', 'native-single', 'mujoco-local']
    expires_at: UTCDateTime | None = None
    remaining_s: int | None = Field(default=None, ge=0, le=86400,
                                  description='Manager monotonic runtime remaining at this response, in seconds.')


class SimExpired(Contract):
    robot_id: UUID
    owner_id: UUID
    generation: int = Field(ge=1, le=9223372036854775807)
    reason: Literal['time_limit'] = 'time_limit'


class SimRobotList(Contract):
    items: list[SimRobot]
    expired: list[SimExpired] = Field(default_factory=list)
    cleanup: list[SimCleanupSlot] = Field(default_factory=list)
    manager_error: Literal['SIM_DISABLED', 'SIM_UNAVAILABLE'] | None = None


# Unified trash; archived=true on older lists still includes live resources.
TrashKind = Literal['site', 'building', 'floor', 'scenario']


class TrashItem(Contract):
    kind: TrashKind
    id: UUID
    name: str
    archived_at: UTCDateTime
    deleted_by: Person | None
    parent_name: str | None


class TrashList(Contract):
    items: list[TrashItem]


class RunChecks(Contract):
    """끝난 실행의 모의 실행 점검 (u6_7 · 팀장 12/03 18:28 「끝났는데 값이 없으면 계산이 안 붙은 것」).
    서버가 runs.path_actual (시각 붙은 자취) · 승인 지도 막힌 칸 · 넘어짐 사건 · 중복 기준으로 읽을 때 계산한다.
    겹침 = 같은 층 같은 시간대 다른 실행과 같은 순간 overlap_m 안 (tools/sim_daily_history SIM_ROUTE_CONFLICT 와 같은 규칙).
    충돌 = 같은 순간 몸 중심이 contact_m 안 (로봇) · 자취 점이 지도 막힌 칸 (벽 · 배관). wall_hits null = 지도를 못 읽음.
    중복 = 같은 시나리오 · 시뮬 여부가 같은 COMPLETED 실행이 이 실행 시작 전 dup_inspect_min 분 안에 끝났으면 그 끝 시각.
    물리 = 실행 시간 안 그 로봇의 ROBOT_FALL_OBSERVED 수 (+ ROBOT_FALLEN 실패). 미끄러짐 · 헛디딤은 재는 장치가 없다."""
    path_samples: int = Field(ge=0)
    # 실제 보고서 (LIST 31): 걸은 거리 = 같은 지도 판 자취 점 사이 거리 합 (점 2 개 미만 null) · 끝 배터리 = 자취 마지막 soc (안 적힌 옛 실행 null)
    walk_m: float | None = Field(ge=0)
    end_battery_pct: float | None = Field(ge=0, le=100)
    peers_checked: int = Field(ge=0)
    overlap_m: float
    contact_m: float
    closest_m: float | None
    closest_robot: str | None
    closest_at: UTCDateTime | None
    overlaps: int = Field(ge=0)
    contacts: int = Field(ge=0)
    wall_hits: int | None
    dup_inspect_min: int
    dup_last_ended_at: UTCDateTime | None
    falls: int = Field(ge=0)


class RunHistory(Contract):
    # 끝난 실행만 (ended_at 있음). 진행 중이면 빠진다.
    checks: RunChecks = omitted(exclude_if=lambda value: value is None)
    id: UUID
    scenario_version_id: UUID | None
    floor_id: UUID | None
    map_version_id: UUID | None
    scenario_name: str
    floor_name: str
    scenario_name_snapshot: str | None
    floor_name_snapshot: str | None
    status: RunStatus
    started_at: UTCDateTime
    ended_at: UTCDateTime | None


class RunDayItem(Contract):
    """하루 실제 보고서의 실행 한 줄 (GET /runs/day-report · 팀장 12/08 02:41).
    end_battery_pct · walk_m 은 RunChecks 와 같은 셈 (끝 표본 soc · 같은 지도 판 자취 점 사이 거리 합). 재지 못하면 null."""
    id: UUID
    robot_id: UUID
    robot_name: str
    scenario_id: UUID | None
    scenario_name: str
    status: RunStatus | Literal['ABORTED']
    simulation: bool
    started_at: UTCDateTime
    ended_at: UTCDateTime | None
    end_battery_pct: float | None
    walk_m: float | None
    fail_code: str | None
    path_samples: int = Field(ge=0)


class RunDayHit(Contract):
    at: UTCDateTime
    robots: list[str]
    text: str
    x: float
    y: float


class RunDayCheck(Contract):
    """count = 전체 수 · items = 앞 RUN_DAY_ITEMS 개 (시각 순)"""
    count: int = Field(ge=0)
    items: list[RunDayHit]


RUN_DAY_ITEMS = 20


class RunDayReport(Contract):
    """한 층 · 한 운영일 [from_at, to_at) 에 시작한 실행 묶음 (읽기 전용).
    층 = 실행이 돈 층 또는 그 실행 시나리오 판의 층 (같은 이름의 층이 둘이어도 시나리오 쪽으로 묶임).
    overlap · dock 는 실제 자취 (runs.path_actual) 로 웹 예행 (dayrehearse) 과 같은 규칙으로 잼:
    겹침 = near_m 안 · 둘 중 하나 움직임 · 같은 두 로봇은 300 초 안에 한 번 · 6 초 간격 표본.
    입구 몰림 = 서로 다른 로봇의 첫 · 끝 자리가 dock_m 안 · dock_s 초 안. 자취가 있는 실행이 하나도 없으면 null (재지 않음)."""
    floor_id: UUID
    from_at: UTCDateTime
    to_at: UTCDateTime
    runs: list[RunDayItem]
    trail_runs: int = Field(ge=0)
    near_m: float
    dock_m: float
    dock_s: int
    overlap: RunDayCheck | None
    dock: RunDayCheck | None


class PairingStart(Contract):
    model: Literal['unitree_go2']
    robot_serial: str = Field(pattern=r'^(0|[1-9][0-9]{0,9})-(0|[1-9][0-9]{0,9})$')

    @model_validator(mode='after')
    def valid_serial(self):
        if any(int(part) > 0xFFFFFFFF for part in self.robot_serial.split('-')):
            raise ValueError('serial components must be uint32')
        return self


class PairingStarted(Contract):
    pairing_id: UUID
    code: str = Field(pattern=r'^[0-9]{6}$')
    expires_at: UTCDateTime
    poll_secret: str = Field(min_length=43, max_length=43)


class PairingClaim(Contract):
    code: str = Field(pattern=r'^[0-9]{6}$')


class PairingClaimed(Contract):
    pairing_id: UUID
    robot_serial: str
    expires_at: UTCDateTime


class PairingConfirm(Contract):
    name: str = Field(min_length=1, max_length=100)
    floor_id: UUID | None = Field(default=None, description=(
        '로봇을 둘 층 (같은 조직의 보관되지 않은 층, 없거나 보관된 층이면 404 FLOOR_NOT_FOUND · 시뮬 장소 층이면 422 SIM_MAP_REQUIRES_SIM_ROBOT). 빼면 층을 정하지 않는다 '
        '(재연결이면 지금 층 그대로).'))
    owner_user_id: UUID | None = Field(default=None, description=(
        '담당. 빼면 새 로봇은 확인한 사람, 재연결은 지금 담당 그대로. 그와 다른 사람은 총괄만 '
        '(운영자는 403 FORBIDDEN), 같은 조직의 활성 운영만 (아니면 400 VALIDATION). RobotPatch.owner_user_id 와 같은 규칙.'))


class PairingPoll(Contract):
    poll_secret: str = Field(min_length=1, max_length=256)


class PairingWaiting(Contract):
    state: Literal['waiting', 'consumed']


class PairingPaired(Contract):
    state: Literal['paired'] = 'paired'
    robot_id: UUID
    agent_token: str
    agent_ws_url: str


class NearbyWifiNetwork(Contract):
    ssid: str
    signal: int = Field(ge=0, le=100)
    locked: bool


class NearbyWifiNetworks(Contract):
    items: list[NearbyWifiNetwork]


# u08 phone-shown QR pairing. QR text is `foothold-offer:<code>`; the phone never
# receives a poll secret or robot key. The robot claims with the code it read and
# its serial, then uses the existing poll path; the phone confirms the read serial.
PAIRING_OFFER_CODE = r'^[A-Za-z0-9_-]{24}$'
PAIRING_INSTALL_TICKET = r'^[A-Za-z0-9_-]{32}$'
PairingOfferState = Literal['WAITING', 'READ', 'PAIRED', 'EXPIRED', 'FAILED']


class PairingNetwork(Contract):
    """폰이 지금 붙은 현장 Wi-Fi 의 이름만. 비밀번호 칸은 없다 (보내면 400 VALIDATION). SSID 는 1~32 바이트, '-' 로 시작하지 않음 (nmcli 옵션으로 읽히지 않게)."""
    ssid: str = Field(min_length=1, max_length=32)

    @model_validator(mode='after')
    def ssid_bytes(self):
        if len(self.ssid.encode()) > 32 or any(ord(c) < 32 for c in self.ssid) or self.ssid.startswith('-'):
            raise ValueError('ssid must be 1..32 UTF-8 bytes, no control characters, not starting with -')
        return self


class PairingOfferRequest(Contract):
    """POST /pairing/offer 본문 (선택, wifiqr-1202). 본문이 없으면 예전처럼 foothold-offer:<code> QR 만.
    robot_id 가 있으면 「Wi-Fi 만 옮김」: 이미 등록된 그 로봇의 현장 Wi-Fi 만 바꾼다 (network 필수). 이 code 로는
    claim 이 404 이고 새 등록 · 토큰 교체가 없다. 로봇이 JOINED 를 보고하면 offer 는 PAIRED 로 닫힌다.
    로봇은 같은 조직이고, OPERATOR 는 자기 담당 로봇만 (아니면 404)."""
    network: PairingNetwork | None = None
    robot_id: UUID | None = None

    @model_validator(mode='after')
    def wifi_only_needs_network(self):
        if self.robot_id is not None and self.network is None:
            raise ValueError('robot_id (Wi-Fi only) requires network')
        return self


class PairingSetupQr(Contract):
    """QR 한 장 (Wi-Fi + 서버 등록) 에 실을 서버 몫. 폰이 여기에 자기 서버 origin 과 사용자가 친 비밀번호를 더해
    scheme + base64url(JSON {v, server, code, ssid, psk}) (패딩 없음) 로 QR 을 그린다. 평문 비밀번호는 서버를 지나지
    않는다: 입력한 기기 · QR 을 그리는 기기 · Jetson 만 평문을 보고, PC 와 폰 사이는 PairingSealed 로 봉해 중계한다 (wifilink-1202). code 는 5 분짜리 1 회용."""
    v: Literal[1] = 1
    scheme: Literal['foothold-setup:'] = 'foothold-setup:'
    code: str = Field(pattern=PAIRING_OFFER_CODE)
    ssid: str = Field(min_length=1, max_length=32)
    # 이미 등록된 로봇의 Wi-Fi 만 옮김. 폰은 QR JSON 에도 "wifi_only": true 를 싣는다. 등록된 로봇은 이 QR 만,
    # 등록 안 된 로봇은 이 QR 이 아닌 것만 받는다 (아니면 망을 건드리기 전에 QR_INVALID).
    wifi_only: Literal[True] | None = None


class PairingOffered(Contract):
    offer_id: UUID
    code: str = Field(pattern=PAIRING_OFFER_CODE)
    expires_at: UTCDateTime
    setup: PairingSetupQr | None = None


PairingWifiStage = Literal['SWITCHING', 'JOINED', 'RETURNED']
"""옮기기 진행 (wifiqr-1202): SWITCHING 옮기는 중 · JOINED 현장 망에 붙고 서버가 닿음 · RETURNED 실패해 원래 망으로 돌아옴."""
PairingWifiReason = Literal['NETWORK_NOT_FOUND', 'AUTH_FAILED', 'TIMEOUT', 'SERVER_UNREACHABLE',
                            'QR_EXPIRED', 'QR_REUSED', 'QR_INVALID', 'WIFI_TOOL_FAILED']
"""실패 까닭: 망 없음 · 인증 실패 · 시간 초과 · 붙었으나 서버 안 닿음 · QR 만료 · QR 재사용 · QR 형식 틀림 ·
로봇의 Wi-Fi 도구 (nmcli) 가 연결 목록을 못 읽음 (옮기기 전에 멈추거나, 새 연결을 지우지 못하고 원래 망으로 돌아옴).
QR_EXPIRED · QR_REUSED 는 서버가 claim/보고에서 정하고, 로봇 쪽 404 응답에는 차이를 두지 않는다."""


class PairingOfferStatus(Contract):
    """GET /pairing/offer/{offer_id}. 앱 (PC · 폰) 은 이 조회를 되풀이해 옮기기 진행을 본다 (WS 사건 없음)."""
    offer_id: UUID
    state: PairingOfferState
    expires_at: UTCDateTime
    robot_serial: str | None
    pairing_id: UUID | None
    robot_id: UUID | None
    wifi_stage: PairingWifiStage | None = None
    wifi_reason: PairingWifiReason | None = None
    wifi_only: bool = False


class PairingOfferWifi(Contract):
    """POST /pairing/offer/wifi (로봇 → 서버, 인증은 QR 의 1 회용 code 만). 204. code 를 쓰지 않으므로 claim 은 그대로
    가능하다. reason 은 RETURNED 일 때만, RETURNED 는 reason 이 꼭 있어야 한다. 모르는 · 만료된 code 는 404.
    Wi-Fi 만 옮기는 offer 는 그 로봇의 Authorization: Bearer <agent token> 이 있어야 하고, 다른 로봇이면 403 이며 offer 는
    그대로다. 서버가 적은 QR_EXPIRED · QR_REUSED 는 RETURNED 보고로 덮이지 않는다."""
    code: str = Field(pattern=PAIRING_OFFER_CODE)
    stage: PairingWifiStage
    reason: PairingWifiReason | None = None

    @model_validator(mode='after')
    def reason_with_returned(self):
        if (self.stage == 'RETURNED') != (self.reason is not None):
            raise ValueError('reason is required with RETURNED and only then')
        return self


class PairingOfferClaim(Contract):
    code: str = Field(pattern=PAIRING_OFFER_CODE)
    robot_serial: str = Field(pattern=r'^(0|[1-9][0-9]{0,9})-(0|[1-9][0-9]{0,9})$')

    @model_validator(mode='after')
    def valid_serial(self):
        if any(int(part) > 0xFFFFFFFF for part in self.robot_serial.split('-')):
            raise ValueError('serial components must be uint32')
        return self


# 임무 넘기기 (팀장 21:32 승인): 조종 끝내기의 셋째 고름. 지금 조종권을 쥔 화면이 남은 지점을 다른 로봇에 넘긴다.
# 받는 로봇: 연결됨 · 대기 (조종 · 요청 · 임무 · 잠김 · 안전 정지 없음) · 배터리 HANDOVER_MIN_BATTERY % 초과 ·
#   지금 위치가 임무의 층 · 지도 판과 같음. 받는 로봇은 예약 실행과 같은 RUN 조종권 길로 같은 시나리오 판을
#   start_from 부터 시작한다. 시작이 확인되면 서버가 넘긴 로봇에 run.control return (충전 자리로) 을 보낸다.
#   그 사건 (RUN_HANDOVER) 이 화면에 오면 화면은 return 때와 같이 lease.release 를 보낸다.
# 사진 자리 (실행 · 지점 · 단계에 하나) 는 받는 쪽이 새 실행이라 걸리지 않는다.
HANDOVER_MIN_BATTERY = 30
HandoverRejectCode = Literal['HANDOVER_SELF', 'HANDOVER_FORBIDDEN', 'HANDOVER_NOT_CONTROLLER', 'HANDOVER_NO_MISSION',
                             'HANDOVER_TARGET_OFFLINE', 'HANDOVER_TARGET_BUSY', 'HANDOVER_TARGET_BATTERY',
                             'HANDOVER_TARGET_MAP']


RouteRecoveryAction = Literal['retry', 'skip']
RouteRecoveryErrorCode = Literal[
    'AUTH_REQUIRED', 'FORBIDDEN', 'NOT_ROBOT_OWNER', 'LEASE_MISMATCH', 'RUN_NOT_ALLOWED',
    'FIELD_APPROVAL_REQUIRED', 'PHONE_DIRECT_REQUIRED', 'NOT_FOUND', 'RUN_NOT_FOUND',
    'RUN_STATE_CONFLICT', 'NO_NEXT_WAYPOINT', 'REAL_ROBOT_SCHEDULE_DISABLED',
    'RUN_STOPPED', 'RUN_MOVING', 'RUN_BATTERY_LOW', 'RUN_ASSIGNMENT_INVALID',
    'RUN_UNSUPPORTED', 'RUN_PRECHECK_FAILED', 'RUN_SPEED_POLICY',
    'FLOOR_TRANSITION_UNSUPPORTED', 'MAP_PROOF_UNAVAILABLE', 'VALIDATION',
    'ROBOT_OFFLINE', 'RUN_NOT_DELIVERED', 'SERVER_BUSY', 'POLICY_STALE',
]


class RouteRecoveryRequest(Contract):
    action: RouteRecoveryAction
    expected_step: int = Field(ge=0, le=200, strict=True)
    lease_id: UUID
    screen_id: UUID


class RouteRecoveryResponse(Contract):
    request_id: UUID
    source_run_id: UUID
    run_id: UUID
    action: RouteRecoveryAction
    start_step: int = Field(ge=0, le=199)
    status: Literal['DELIVERED'] = 'DELIVERED'


class MissionHandoverRequest(Contract):
    """POST /robots/{robot_id}/mission/handover. lease_id: 그 로봇의 지금 USER 조종권 (쥔 화면에만 오는 값).
    거절 (HTTP · code): 422 HANDOVER_SELF · 404 NOT_FOUND · 403 HANDOVER_FORBIDDEN (두 로봇의 담당 또는 총괄이 아님) ·
    409 HANDOVER_NOT_CONTROLLER · 409 HANDOVER_NO_MISSION (돌고 있는 임무 · 남은 지점 없음, 여러 층 임무,
    detail.reason HANDOVER_PENDING: 이 로봇의 넘기기가 이미 진행 중) ·
    409 HANDOVER_TARGET_OFFLINE · 409 HANDOVER_TARGET_BUSY (detail.reason: LEASE_HELD · RUN_ACTIVE · STOP_LATCHED ·
    SAFETY_STOP · REAL_ROBOT_DISABLED) · 409 HANDOVER_TARGET_BATTERY (detail.battery_pct, 모름이면 null) ·
    409 HANDOVER_TARGET_MAP (지금 층 · 지도 판이 다르거나 모름). 넘긴 로봇의 return 관문 (RUN_MOVING 등) 은 그 코드 그대로."""
    to_robot_id: UUID
    lease_id: UUID


class MissionHandover(Contract):
    """202 본문이자 사건 RUN_HANDOVER (넘긴 로봇) · RUN_HANDOVER_RECEIVED (받은 로봇) 의 data. 실패는
    RUN_HANDOVER_FAILED (넘긴 로봇) data 에 이것과 reason (받는 로봇의 시작 거절 코드). points: 넘긴 지점 수.
    RUN_HANDOVER · RUN_HANDOVER_RECEIVED data 에는 return_code 도 있다: null = 넘긴 로봇에 return 을 보냄,
    아니면 보내지 못한 까닭 (LEASE_MISMATCH · RUN_MOVING 등, 그 사이 사람이 조종권을 놓았거나 움직임)."""
    handover_id: UUID
    from_robot_id: UUID
    to_robot_id: UUID
    from_run_id: UUID
    to_run_id: UUID
    scenario_id: UUID
    scenario_version: int = Field(ge=1)
    scenario_name: str
    start_idx: int = Field(ge=0, le=199)
    points: int = Field(ge=1, le=200)
    wait_start: bool = Field(default=False, exclude_if=lambda value: not value, description=(
        '받는 로봇이 실기면 true (MS51 · 팀장 12/02 04:43): 서버는 받는 로봇을 움직이지 않고 사람이 '
        'POST .../mission/handover/{handover_id}/start 를 누를 때까지 기다린다 (상태 WAITING_START, 넘긴 로봇은 PAUSED 인 채 사람이 쥠). '
        '시뮬 · 데모 로봇이 받으면 지금처럼 바로 시작하고 이 칸은 오지 않는다.'))


class MissionHandoverStart(Contract):
    """POST /robots/{robot_id}/mission/handover/{handover_id}/start (MS51): 실기 예비 로봇이 넘겨받은 남은 임무를 사람이 「시작」.
    lease_id: 넘긴 로봇의 지금 USER 조종권 (넘기기 요청과 같은 값). 202 본문은 MissionHandover, 그 뒤는 PENDING 과 같다.
    거절: 404 HANDOVER_UNKNOWN · 403 HANDOVER_FORBIDDEN · 409 HANDOVER_NOT_WAITING (시작 대기가 아님, detail.state) ·
    409 HANDOVER_NOT_CONTROLLER · 받는 로봇 관문은 넘기기 요청과 같은 코드 (HANDOVER_TARGET_OFFLINE · _BUSY · _BATTERY · _MAP)."""
    lease_id: UUID


class MissionHandoverStatus(MissionHandover):
    """GET /robots/{robot_id}/mission/handover/{handover_id} (app-design 21:59): 사건이 오지 않았을 때 다시 묻는다. 권한은 POST
    와 같다 (403 HANDOVER_FORBIDDEN). PENDING: 받는 로봇이 아직 시작 중. DONE: 받는 로봇이 시작했고 return_code 는 사건과 같다
    (null = 넘긴 로봇에 return 을 보냄). FAILED: reason 은 받는 로봇의 시작 거절 코드. 서버는 끝난 넘기기를 10 분 동안만
    둔다. 모르는 id · 서버 재시작 · 10 분 지남 · 다른 로봇 길이면 404 HANDOVER_UNKNOWN: 웹은 「결과 모름」 으로 읽고
    조종권을 놓지 않는다. WAITING_START (MS51): 실기 받는 로봇이 사람의 「시작」 을 기다림. 10 분 안에 누르지 않으면
    FAILED reason START_TIMEOUT."""
    state: Literal['WAITING_START', 'PENDING', 'DONE', 'FAILED']
    return_code: str | None
    reason: str | None


class PairingOfferSend(Contract):
    """POST /pairing/offer/{offer_id}/send-to-phone (팀장 18:59 · OWNER-1859 「PC 에서 시작」): PC 가 만든 QR 의
    코드를 같은 사람의 다른 연결 (폰 앱) 로 보낸다. 코드는 본문으로만 (주소 기록에 남지 않게). WAITING · 만든 사람 ·
    코드 해시가 맞을 때만, 아니면 404 PAIRING_NOT_FOUND."""
    code: str = Field(pattern=PAIRING_OFFER_CODE)


class PairingOfferSent(Contract):
    """delivered: 보낸 세션이 아닌 같은 사람의 실시간 연결 (fh-rt/1) 몇 곳에 ScreenPairingQr 를 넣었나. 0 이면 폰 앱이
    열려 있지 않다 (화면은 「폰에서 앱을 열어 주세요」)."""
    delivered: int = Field(ge=0)


class ScreenPairingQr(Contract):
    """서버 → 같은 사람의 다른 화면 연결. 폰은 code 로 QR (foothold-offer:<code>) 을 그려 로봇에 보인다.
    그 뒤는 GET /pairing/offer/{offer_id} 를 PC · 폰이 함께 본다 (READ → PAIRED · robot_id)."""
    t: Literal['pairing_qr'] = 'pairing_qr'
    offer_id: UUID
    code: str = Field(pattern=PAIRING_OFFER_CODE)
    expires_at: UTCDateTime


PairingLinkSide = Literal['PC', 'PHONE']
PairingLinkStep = Literal['PICK', 'QR']
"""짝 맺기 세션 단계 (wifilink-1202): PICK 망 고르기 · 비밀번호, QR 한쪽이 입력을 마쳐 등록 QR 을 봉해 올림."""


class PairingLinkPhone(Contract):
    """세션에 합류한 폰 (같은 사람의 다른 로그인 세션). label 은 그 세션의 기기 이름."""
    label: str = Field(max_length=128)
    joined_at: UTCDateTime


class PairingSealed(Contract):
    """종단 간 봉한 덩어리 (wifilink-1202 · 조정 14:57). PC 가 만든 일회용 키 32 바이트는 앱 열기 QR 의 URL 조각
    (# 뒤) 에만 있어 서버로 가지 않는다. 입력을 마친 쪽이 JSON {code, psk} 를 그 키로 봉한다:
    키 흐름 = HMAC-SHA256(K, "fh-link-enc" ‖ nonce ‖ 카운터) XOR, 꼬리표 = HMAC-SHA256(K, "fh-link-mac" ‖ by ‖ nonce ‖ data).
    서버는 풀 수 없고 저장하지 않으며 5 분 뒤 버린다. 평문 비밀번호는 서버를 지나지 않는다."""
    by: PairingLinkSide
    nonce: str = Field(pattern=r'^[A-Za-z0-9_-]{22}$')
    data: str = Field(pattern=r'^[A-Za-z0-9_-]{1,683}$')
    mac: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$')


class PairingLink(Contract):
    """GET · PATCH /pairing/link/{link_id} (wifilink-1202): PC 실기 로봇 추가와 합류한 폰이 함께 보는 상태.
    만든 PC 세션과 합류한 폰 세션만 읽고 쓴다. 메모리에만 있고 DB · 로그에 남지 않는다. rev 는 바뀔 때마다 1 씩."""
    link_id: UUID
    expires_at: UTCDateTime
    phone: PairingLinkPhone | None = None
    networks: list[NearbyWifiNetwork] | None = None
    ssid: str | None = None
    ssid_by: PairingLinkSide | None = None
    hotspot: bool = False
    step: PairingLinkStep = 'PICK'
    offer_id: UUID | None = None
    sealed: PairingSealed | None = None
    sealed_expires_at: UTCDateTime | None = None
    robot_id: UUID | None = None
    rev: int = Field(ge=0)


class PairingLinkCreated(PairingLink):
    """POST /pairing/link: code 는 앱 열기 QR 에 싣는 24 자 1 회용 합류 코드 (원문은 이 응답에만, 서버는 해시만)."""
    code: str = Field(pattern=PAIRING_OFFER_CODE)


class PairingLinkJoin(Contract):
    """POST /pairing/link/join: 폰이 앱 열기 QR 의 code 로 합류. 만든 사람과 같은 사용자 · 다른 세션만, 아니면 404."""
    code: str = Field(pattern=PAIRING_OFFER_CODE)


class PairingLinkUpdate(Contract):
    """PATCH /pairing/link/{link_id}. 준 칸만 바꾼다. networks 는 폰만 (SSID · 신호 · 잠금 여부만, 64 개까지).
    ssid 를 바꾸면 봉한 덩어리와 offer 를 지우고 PICK 으로. sealed 는 offer_id 와 함께, 그러면 QR.
    clear = 비밀번호 다시 입력 · 다시 시작: 망은 두고 덩어리 · offer 를 지우고 PICK 으로.
    robot_id = 한쪽이 등록(confirm)을 마친 로봇. 상대는 그 id 로 GET /robots/{id} 를 읽어 (권한은 거기서) 같은 확인 화면으로 간다."""
    networks: list[NearbyWifiNetwork] | None = Field(default=None, max_length=64)
    ssid: str | None = None
    hotspot: bool | None = None
    offer_id: UUID | None = None
    sealed: PairingSealed | None = None
    clear: bool = False
    robot_id: UUID | None = None

    @model_validator(mode='after')
    def checked(self):
        if self.ssid is not None:
            PairingNetwork(ssid=self.ssid)
        if (self.sealed is None) != (self.offer_id is None):
            raise ValueError('sealed and offer_id go together')
        if self.clear and self.sealed is not None:
            raise ValueError('clear and sealed cannot go together')
        return self


class PairingInstallClaim(Contract):
    """설치 = 등록 (팀장 12/04 19:10): 「설치 명령 복사」 로 받은 설치 열쇠가 넘긴 1 회용 등록 표와 serial.
    서버가 열쇠를 낸 사람 이름으로 로봇을 등록하고, 답은 PairingOfferClaimed (poll_secret) 로 같다."""
    ticket: str = Field(pattern=PAIRING_INSTALL_TICKET)
    robot_serial: str = Field(pattern=r'^(0|[1-9][0-9]{0,9})-(0|[1-9][0-9]{0,9})$')

    @model_validator(mode='after')
    def valid_serial(self):
        if any(int(part) > 0xFFFFFFFF for part in self.robot_serial.split('-')):
            raise ValueError('serial components must be uint32')
        return self


class PairingOfferClaimed(Contract):
    pairing_id: UUID
    expires_at: UTCDateTime
    poll_secret: str = Field(min_length=43, max_length=43)


FIELD_APPROVAL_CHECKS = frozenset({'space_clear', 'emergency_stop_ready', 'robot_verified'})


class FieldApprovalRequest(Contract):
    checks: list[str] = Field(max_length=10)


class FieldApproval(Contract):
    expires_at: UTCDateTime


class RobotInstallerAvailable(Contract):
    platform: Literal['linux', 'windows']
    available: Literal[True] = True
    version: str = Field(pattern=r'^[0-9][a-zA-Z0-9.+~-]*$')
    size: int = Field(gt=0)
    sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    built_at: UTCDateTime
    commit: str = Field(pattern=r'^[0-9a-f]{40}$')
    filename: str = Field(pattern=r'^[a-zA-Z0-9][a-zA-Z0-9._+~-]*$')


class RobotInstallerUnavailable(Contract):
    platform: Literal['linux', 'windows']
    available: Literal[False] = False
    reason: Literal['not_built', 'building', 'build_failed', 'disabled',
                    'build_tools_missing', 'limit_exceeded', 'invalid_artifact', 'not_supported_yet']


class RobotInstallerInfo(Contract):
    items: list[RobotInstallerAvailable | RobotInstallerUnavailable]


# 설정 > 기록과 클립 · 서버 저장 공간 (B5 12/02). clips · bytes = 지금 기록에 보이는 클립 (보관 기간이 지나 숨긴 것은 빼고).
# due = 다음 정리 때 숨길 클립 수 (저장하지 않은 조직은 기본 30 일로 셈). free_bytes = 서버 파일 자리의 남은 공간.
class ClipStorage(Contract):
    clips: int
    bytes: int
    oldest_at: UTCDateTime | None
    free_bytes: int | None
    retention_days: int | None = Field(description='보관 기간. 저장하지 않은 조직은 기본 30 일 (12/03). 옛 서버만 null.')
    due: int
    next_sweep_at: UTCDateTime | None


# 설정 > 시스템 (B5 12/02). 앱 설치 파일은 <files_root>/apps/<kind>/ 에 둔 가장 새 파일 하나 (manifest.json 이 있으면 그 판).
# agent (12/04) = Jetson 로봇 에이전트 설치 묶음 (.tar.gz). 로그인한 사용자만 받는다 (로그인 없는 링크 없음).
AppKind = Literal['mobile', 'pc', 'agent']


class AppDownload(Contract):
    kind: AppKind
    available: bool
    version: str | None
    built_at: UTCDateTime | None
    size: int | None
    filename: str | None
    sha256: str | None = Field(default=None, description='같은 폴더 SHA256SUMS 에 적힌 이 파일의 sha256. 없으면 null.')
    guide: bool = Field(default=False, description='같은 폴더에 설치 안내 INSTALL-KO.md 가 있음 (GET /system/apps/<kind>/guide).')


class RobotVersion(Contract):
    robot_id: UUID
    name: str
    robot_model: str | None
    firmware: str | None
    agent_version: str | None
    seen_at: UTCDateTime | None = Field(description='이 서버가 켜진 뒤 로봇 연결 프로그램이 마지막으로 hello 를 보낸 때. 없으면 null.')


class SystemInfo(Contract):
    server_version: str | None
    apps: list[AppDownload]
    robots: list[RobotVersion]


class AppLink(Contract):
    url: str
    expires_at: UTCDateTime


TOP = {name: value for name, value in list(globals().items())
       if isinstance(value, type) and issubclass(value, Contract) and value is not Contract}

REQUEST_MODELS = {SiteCreate, AssignmentCreate, IdempotencyHeaders, ApprovalApprove, ApprovalReject, MapRollback, MapName, FloorCreate, FloorPatch, MapZone, MapWaypoint, MapConnector, MapEdit, MapFeatures, MapVersionCreate, LoginRequest, RefreshRequest, MePatch, PasswordChange,
                  UserCreate, UserPatch, UserPasswordReset, OrgSettingsPatch, RobotCreate, RobotPatch, NotificationsRead}
REQUEST_MODELS.update({SitePatch, MapVersionMetaPatch})
REQUEST_MODELS.update({PushSubscribe, PushUnsubscribe})
REQUEST_MODELS.add(AgentVoiceCommand)
REQUEST_MODELS.update({MappingRawComplete, MappingRawFile})
REQUEST_MODELS.update({PhonePassRequest, CameraHello, SimWorldStart, SimStartRequest, SimProvision, SimVitalsStart, SimRemove})
REQUEST_MODELS.add(TerrainSimStart)
REQUEST_MODELS.update({PhotoParams, WaitParams, ConfirmParams, SensorLogParams, GaitSwitchParams, GasMeasureParams, MissionStep,
                       MissionWrite, ScenarioPoint, ScenarioWaypoint, ScenarioFinish, ScenarioWrite})

TOP['RobotDemoErrorCode'] = Literal['DEMO_REQUIRES_SIMULATION']
TOP['MessageCode'] = Literal[tuple(MESSAGE_PARAMS)]
TOP['ScenarioTargetErrorCode'] = Literal['SIM_MAP_REQUIRES_SIM_ROBOT', 'SIM_SCENARIO_NO_ASSIGN', 'SCENARIO_MIXED_PURPOSE']
TOP.update(RunHandbackReason=RunHandbackReason)
TOP.update(RunStatus=RunStatus, RunRecordStatus=RunRecordStatus, RunWaitReason=RunWaitReason,
           RunFailCode=RunFailCode, RunRejectCode=RunRejectCode,
           RunReportTransientCode=RunReportTransientCode, RunReportPermanentCode=RunReportPermanentCode)
TOP.update(ScreenMessage=ScreenMessage, AgentMessage=AgentMessage, PhoneMessage=PhoneMessage,
           ServerAgentMessage=ServerAgentMessage)
REQUEST_MODELS.update({PhoneHello, PhoneLease, PhoneRespond, PhoneCommand, PhoneUnlock, PhonePing, PhoneMessage, PhoneEnvelope})
REQUEST_MODELS.update({PhoneRunStart, PhoneRunControl, PhoneRunConfirm})
REQUEST_MODELS.update({RunStarted, ProvenRunStarted, ExecutableRunStarted, RunWaypointArrived, RunWaypointRecorded, RunWaypointSkipped,
                       RunWaypointRevisited})
REQUEST_MODELS.update({ScreenSub, ScreenLease, ScreenRespond, ScreenCmd, ScreenUnlock, ScreenPing,
                       AgentHello, AgentState, AgentPing, AgentEvent, AgentRunUpdate, AgentCmdAck, AgentMedia, ScreenMessage, AgentMessage})
# Nested input models must have the same mode as their enclosing input union.
REQUEST_MODELS.update(T for T in TOP.values() if isinstance(T, type)
                      and issubclass(T, (AgentInput, ScreenEnvelope)))

TOP.update(VoiceCommand=VoiceCommand, VoiceErrorCode=VoiceErrorCode, VoiceBodyCommand=VoiceBodyCommand,
           VoiceAction=VoiceAction)
TOP.update(SlamMessage=SlamMessage, MediaMessage=MediaMessage, MediaChannel=MediaChannel, MediaSource=MediaSource,
           ExecutionCapabilityKey=ExecutionCapabilityKey)
REQUEST_MODELS.update({MediaHello, ExternalCameraViewRequest, PhotoUploadMetadata, SensorLogUploadMetadata, SensorLogDocument, PhoneRunStartV2})

TOP.update(StopRequest=StopRequest, StopRequestStatus=StopRequestStatus)
TOP.update(GaitName=GaitName, GaitRejectCode=GaitRejectCode)
TOP.update(ScheduleKind=ScheduleKind, AvailabilityState=AvailabilityState, EstimateSource=EstimateSource)
REQUEST_MODELS.update({ScheduleSlotCreate, ScheduleSlotPatch, EstimateRequest})
TOP.update(LowlevelAction=LowlevelAction, ControlMode=ControlMode, FactoryUnsupportedAction=FactoryUnsupportedAction, LowlevelQuery=LowlevelQuery)

REQUEST_MODELS.update({StopRequest, PhoneStop})

REQUEST_MODELS.add(StopRequestAck)
REQUEST_MODELS.add(PhoneStateUpload)
REQUEST_MODELS.update({PairingStart, PairingClaim, PairingConfirm, PairingPoll, FieldApprovalRequest})
TOP['PairingPollResult'] = PairingWaiting | PairingPaired
REQUEST_MODELS.add(PairingOfferClaim)
REQUEST_MODELS.add(PairingInstallClaim)
REQUEST_MODELS.update({PairingOfferRequest, PairingNetwork, PairingOfferWifi})
TOP.update(PairingWifiStage=PairingWifiStage, PairingWifiReason=PairingWifiReason)
TOP['PairingOfferState'] = PairingOfferState

REQUEST_MODELS.update({TerrainSpec, TerrainPose, TerrainBox, TerrainStairs, TerrainRamp, TerrainGap, TerrainWrite})

REQUEST_MODELS.add(ZoneOverlapRequest)

REQUEST_MODELS.update({MappingStart, MappingAction, AgentMappingUpdate, AgentMappingCommand})

TOP.update(ClipStatus=ClipStatus, RecordsNotBuiltCode=RecordsNotBuiltCode)
REQUEST_MODELS.add(RecordMarkRequest)

REQUEST_MODELS.update({RunPrecheckRequest, MapAlignmentSet})
REQUEST_MODELS.add(RouteRecoveryRequest)
TOP['RouteRecoveryErrorCode'] = RouteRecoveryErrorCode
TOP.update(RunPrecheckKey=RunPrecheckKey)

TOP.update(EventExportFormat=EventExportFormat, EventExportJSON=EventExportJSON)
TOP.update(EventHistorySource=EventHistorySource)
