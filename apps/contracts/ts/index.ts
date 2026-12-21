// 생성물 · 수정 금지 — 정본 apps/contracts/models.py, 생성 apps/contracts/generate.py
// 타입일 뿐 런타임 검증이 아니다. 의미 정의: docs/spec/05-API-SPEC.md

export const CONTRACT_VERSION = "fh-api/1";
export const VOICE_ACTIONS = ["Stretch", "Hello", "Heart", "Greet"] as const;

export interface Action {
  key: "PHOTO" | "WAIT" | "OPERATOR_CONFIRM" | "SENSOR_LOG" | "GAIT_SWITCH" | "GAS_MEASURE";
  label: string;
  params: Record<string, JsonValue>;
  requires: string[];
  available: boolean;
  why_unavailable: string | null;
  options: ActionOption[];
}

export interface ActionOption {
  param: "camera" | "device" | "gait" | "spot";
  value: "rgb" | "depth" | "lidar" | "battery" | "classic" | "sport" | "start" | "ame2" | "normal" | "wastewater" | "loading" | "underground";
  requires: string[];
  available: boolean;
  why_unavailable: string | null;
}

export interface ActionResult {
  request_id: string;
  action: "Damp" | "BalanceStand" | "StopMove" | "StandUp" | "StandDown" | "RecoveryStand" | "Euler" | "Sit" | "RiseSit" | "SpeedLevel" | "Hello" | "Stretch" | "Content" | "Dance1" | "Dance2" | "SwitchJoystick" | "Pose" | "Scrape" | "FrontFlip" | "FrontJump" | "FrontPounce" | "Heart" | "StaticWalk" | "TrotRun" | "EconomicGait" | "LeftFlip" | "BackFlip" | "HandStand" | "FreeWalk" | "FreeBound" | "FreeJump" | "FreeAvoid" | "ClassicWalk" | "WalkUpright" | "CrossStep" | "AutoRecoverySet" | "AutoRecoveryGet" | "SwitchAvoidMode" | "CheckMode" | "SelectMode" | "Greet";
  status: "RUNNING" | "SUCCEEDED" | "REJECTED" | "FAILED";
  code: string;
  sdk_code: number | null;
  mode: string | null;
  enabled: boolean | null;
}

export interface AgentAction {
  action: "Damp" | "BalanceStand" | "StopMove" | "StandUp" | "StandDown" | "RecoveryStand" | "Euler" | "Sit" | "RiseSit" | "SpeedLevel" | "Hello" | "Stretch" | "Content" | "Dance1" | "Dance2" | "SwitchJoystick" | "Pose" | "Scrape" | "FrontFlip" | "FrontJump" | "FrontPounce" | "Heart" | "StaticWalk" | "TrotRun" | "EconomicGait" | "LeftFlip" | "BackFlip" | "HandStand" | "FreeWalk" | "FreeBound" | "FreeJump" | "FreeAvoid" | "ClassicWalk" | "WalkUpright" | "CrossStep" | "AutoRecoverySet" | "AutoRecoveryGet" | "SwitchAvoidMode" | "CheckMode" | "SelectMode" | "Greet";
  params: Go2ActionParams;
  confirmed: boolean;
  t: "action";
  request_id: string;
  lease_id: string;
}

export interface AgentBattery {
  soc: number | null;
  voltage?: number | null;
  minutes_left?: number | null;
}

export interface AgentCmdAck {
  t: "cmd.ack";
  seq: number;
  applied: number[];
  reason?: string | null;
}

export interface AgentCommand {
  user_id?: string | null;
  display_name?: string | null;
  t: "cmd";
  lease_id: string;
  seq: number;
  axes: number[] | [number, number, number] | [-1.5, -1.0, 0.0] | [-1.5, 1.0, 0.0] | [0.0, 0.0, -2.5] | [0.0, 0.0, 2.5] | [1.5, -1.0, 0.0] | [1.5, 0.0, -2.5] | [1.5, 0.0, 2.5] | [1.5, 1.0, 0.0];
  t_server: string;
  voice?: "drive" | "follow" | null;
  follow_fence?: string | null;
}

export interface AgentEvent {
  t: "event";
  code: string;
  severity: "INFO" | "WARN" | "ERROR" | "info" | "warn" | "error";
  robot_at: string | null;
  data: Record<string, JsonValue>;
  agent_instance_id?: string;
  report_seq?: number;
  monotonic_s?: number;
}

export interface AgentFieldApproval {
  t: "field_approval";
  expires_at: string | null;
}

export interface AgentFollowCapture {
  t: "follow.capture";
  lease_id: string;
  fence: string;
}

export interface AgentGait {
  t: "gait";
  request_id: string;
  lease_id: string;
  gait: "classic" | "sport" | "start" | "ame2";
}

export interface AgentGoal {
  goal_id: string;
  frame: "map" | "odom" | "body";
  map_version_id: string | null;
  floor_id: string | null;
  x: number;
  y: number;
  yaw: number | null;
  z?: number | null;
  append: boolean;
  t: "goal";
  request_id: string;
  lease_id: string;
  goal_auth?: boolean;
  ttl_ms?: number | null;
  t_server?: string | null;
  speed_max?: number | null;
  follow_fence?: string | null;
}

export interface AgentGoalAuth {
  t: "goal.auth";
  goal_id: string;
  seq: number;
  ttl_ms: number;
  t_server: string;
}

export interface AgentGoalCancel {
  t: "goal.cancel";
  goal_id: string;
  reason: "HAND" | "STOP" | "REMOTE" | "LEASE_LOST" | "REPLACED" | "CANCELLED" | "PERSON_LOST";
  last?: boolean;
}

export interface AgentGoalState {
  t: "goal.state";
  goal_id: string;
  state: "planning" | "moving" | "arrived" | "cancelled" | "failed";
  reason?: "HAND" | "STOP" | "REMOTE" | "LEASE_LOST" | "REPLACED" | "CANCELLED" | "BLOCKED" | "STALL" | "ZONE" | "NO_PATH" | "NO_POSE" | "MAP_MISMATCH" | "NO_MAP" | "LATCHED" | "POSTURE" | "UNSUPPORTED" | "BAD_GOAL_OUTPUT" | "LINK_LOST" | "PERSON_LOST" | null;
  path?: [number, number][] | null;
  remaining_m?: number | null;
  policy: "factory" | "start" | "ame2";
  marks?: GoalMark[] | null;
  index?: number | null;
  nav?: "hipan" | "grid" | null;
  nav_why?: string | null;
}

export interface AgentHello {
  voice_reply_routing?: boolean;
  execution_capabilities?: ExecutionCapabilities;
  drive_features?: "measure_vy"[];
  remote_held?: boolean;
  t: "hello";
  proto: "fh-agent/2";
  agent_version: string;
  robot_model: string | null;
  firmware: string | null;
  devices: Device[];
  map_versions: string[];
  last_floor_id: string | null;
  latched: boolean;
  stop_gen: number;
  lease_id: string | null;
  run: RunCopy | null;
}

export interface AgentInput {
}

export interface AgentLease {
  cause?: "unknown" | "user_stop" | "lease_release" | "lease_expired" | "lease_take" | "lease_transfer" | "run_takeover" | "transfer_canceled" | "screen_hidden" | "access_revoked" | "robot_changed" | "screen_auth_revoked" | "screen_policy_stale" | "screen_disconnected" | "agent_auth_revoked" | "agent_policy_stale" | "agent_connected" | "agent_disconnected" | "agent_silent" | "field_approval_revoked" | "audit_unavailable" | "run_finished" | "transfer_access_lost" | "archive_blocked" | "drive_command_rejected" | "drive_frame_invalid" | "drive_settings_changed" | "scheduled_run" | "run_paused" | "admin_takeover" | "remote_takeover" | null;
  t: "lease";
  lease_id: string | null;
  holder_type: "USER" | string | null;
}

export interface AgentLimits {
  t: "limits";
  max_speed_mps: number | null;
}

export interface AgentMapAlignment {
  t: "map.align";
  anchor: boolean;
  alignment: AgentMapAlignmentPose | null;
}

export interface AgentMapAlignmentPose {
  raster?: AgentMapRaster | null;
  alignment_id: string;
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw: number;
}

export interface AgentMapRaster {
  image_sha256: string;
  resolution: number;
  origin_x: number;
  origin_y: number;
  origin_yaw: number;
  width: number;
  height: number;
}

export interface AgentMappingCommand {
  t?: "slam";
  op: "start" | "save" | "cancel" | "pause" | "resume";
  session_id: string;
  floor_id: string;
  source?: "point_lio" | "glim" | "legacy" | null;
  final_source?: "glim" | null;
  pipeline?: "point_lio+glim" | null;
  command_id?: string | null;
  requested_at?: string | null;
  revision?: number | null;
  gait?: "classic" | null;
}

export interface AgentMappingUpdate {
  session_id: string;
  floor_id: string;
  status: "STARTING" | "RUNNING" | "SAVING" | "FINALIZING" | "UNKNOWN" | "SAVED" | "RECEIVED_ONLY" | "FAILED" | "CANCELLED";
  distance_m?: number;
  point_count?: number;
  elapsed_s?: number;
  error_code?: string | null;
  reason?: string | null;
  preview?: MappingPreview | null;
  sources?: MappingSources | null;
  glim_preview?: MappingGlimPreview | null;
  map_version_id?: string | null;
  terrain_id?: string | null;
  source?: "point_lio" | "glim" | "legacy" | null;
  pipeline?: "point_lio+glim" | null;
  final_source?: "glim" | null;
  name?: string | null;
  phase?: "START_REQUESTED" | "STARTED" | "SAVE_REQUESTED" | "SLAM_SAVED" | "UNKNOWN" | "FAILED" | null;
  command_id?: string | null;
  revision?: number | null;
  update_seq?: number | null;
  voxels?: MappingVoxels | null;
  grid?: MappingGrid | null;
  tiles?: MappingGridTile[] | null;
  odom?: MappingOdom | null;
  times?: MappingTimes | null;
  slam_save?: "SLAM_SAVED" | "UNKNOWN" | "FAILED" | null;
  terrain_status?: "PENDING" | "READY" | "FAILED" | "SKIPPED_UNCONFIRMED_SAVE" | null;
  last_report_rejection?: MappingReportRejection | null;
  paused?: boolean | null;
  t?: "slam.update";
}

export interface AgentMedia {
  t: "media";
  kind: "photo";
  run_id?: string | null;
  step?: number | null;
  upload_id: string;
}

export interface AgentPhoneRevoke {
  t: "phone.revoke";
  seq: number;
  items: PhoneRevocationItem[];
}

export interface AgentPhoneRevokeAck {
  t: "phone.revoke.ack";
  seq: number;
}

export interface AgentPing {
  t: "ping";
  ping_id?: string | null;
  probe?: number | null;
}

export interface AgentPose {
  floor_context?: FloorContext | null;
  map_version_id?: string | null;
  floor_id: string | null;
  x: number | null;
  y: number | null;
  yaw: number | null;
  confidence: number | null;
}

export interface AgentPosture {
  t: "posture";
  request_id: string;
  lease_id: string;
  action: "stand_up" | "stand_down";
}

export interface AgentRttEcho {
  t: "rtt.echo";
  probe: number;
}

export interface AgentRunControl {
  t: "run.control";
  request_id: string;
  user_id: string;
  lease_id: string;
  run_id: string;
  screen_id: string;
  op: "pause" | "resume" | "abort" | "return" | "finish";
  resume_from?: number | null;
}

export interface AgentRunStart {
  t: "run.start";
  request_id: string;
  user_id: string;
  lease_id: string;
  run_id: string;
  screen_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  assignment_id: string;
  start_from?: number | null;
  start_reason?: "ROUTE_RECOVERY" | null;
  unattended?: true | null;
}

export interface AgentRunUpdate {
  t: "run.update";
  run_id: string;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED" | "RUNNING" | "ABORTED";
  step: number;
  progress: Progress | null;
  path_deviation_m?: number | null;
  fail_code?: string | null;
  wait_reason?: "LINK_LOST" | "STOPPED_BY_USER" | "RECORDING_UNAVAILABLE" | "SIM_SELF_STOP" | null;
  agent_instance_id?: string;
  report_seq?: number;
  monotonic_s?: number;
}

export interface AgentScenario {
  id: string;
  number: number;
  waypoints: AgentScenarioWaypoint[];
  finish: ScenarioFinish;
  map_proofs?: RunMapProof[] | null;
  charge_target?: ScenarioPoint;
}

export interface AgentScenarioWaypoint {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw?: number;
  waypoint_ref?: string | null;
  mission_id: string;
  mission_version: number;
  mission_name: string;
  mission_steps?: MissionStep[];
  required_capabilities?: ("wait" | "photo.rgb" | "photo.depth" | "operator_confirm" | "sensor_log.rgb" | "sensor_log.depth" | "sensor_log.lidar" | "sensor_log.battery" | "gait.classic" | "gait.sport" | "gait.start" | "gait.ame2" | "gas.virtual")[];
}

export interface AgentServerPing {
  t: "ping";
  t_server: string;
  ping_id: string | null;
  features?: ("metrics" | "gait_message" | "goal_nav")[] | null;
}

export interface AgentSimCharge {
  t: "sim.charge";
  on: boolean;
  until: string | null;
  slot: string | null;
  swapped: string | null;
}

export interface AgentSimEvent {
  t: "sim.event";
  event_id: string;
  kind: "BATTERY_DRAIN" | "OVERHEAT" | "LINK_DROP" | "FALL" | "PUSH";
  soc_pct: number | null;
  temp_c: number | null;
  seconds: number | null;
}

export interface AgentState {
  qr_wait?: PairingQrWait | null;
  remote_held?: boolean;
  response_health?: RobotResponseHealth | null;
  policy_map?: StartMapState | null;
  posture?: PostureState | null;
  posture_result?: PostureResult | null;
  gait?: GaitState | null;
  metrics?: LiveMetrics | null;
  gait_result?: GaitResult | null;
  run_result?: RunCommandResult | null;
  action_result?: ActionResult | null;
  robot_info?: Go2RobotInfo | null;
  control?: "FACTORY" | "LOWLEVEL" | null;
  controller?: string | null;
  controller_device?: string | null;
  controller_connected?: boolean;
  controller_since?: string | null;
  reported_run?: RunSnapshot | null;
  t: "state";
  pose: AgentPose;
  speed: number | null;
  battery: AgentBattery;
  latched: boolean;
  /** 지금 잠금을 처음 건 원인 이름(lock_log). 풀렸으면 null. 보고만 하며 서버가 latch_reason 으로 바꾼다. */
  latch_cause?: string | null;
  safety_reason?: "OUTPUT_STALLED" | "NEED_NEUTRAL" | "INPUT_GAP" | null;
  field_gate?: "OPEN" | "CLOSED" | null;
  /** 현장 관문이 닫힌 지금 까닭 이름 (보고만). 열렸거나 옛 에이전트면 없음. */
  field_gate_cause?: string | null;
  /** Go2 본체 상태 (lowstate) 를 마지막으로 받은 뒤 지난 초 (보고만). 한 번도 못 받았거나 옛 에이전트면 없음. */
  body_age_s?: number | null;
  unlock_refused?: UnlockRefused | null;
  stop_gen: number;
  stop_ref: number;
  applied: number[];
  mode: string;
  devices_changed?: Device[] | null;
}

export interface AgentStop {
  cause?: "unknown" | "user_stop" | "lease_release" | "lease_expired" | "lease_take" | "lease_transfer" | "run_takeover" | "transfer_canceled" | "screen_hidden" | "access_revoked" | "robot_changed" | "screen_auth_revoked" | "screen_policy_stale" | "screen_disconnected" | "agent_auth_revoked" | "agent_policy_stale" | "agent_connected" | "agent_disconnected" | "agent_silent" | "field_approval_revoked" | "audit_unavailable" | "run_finished" | "transfer_access_lost" | "archive_blocked" | "drive_command_rejected" | "drive_frame_invalid" | "drive_settings_changed" | "scheduled_run" | "run_paused" | "admin_takeover" | "remote_takeover" | null;
  t: "stop";
  by_user_id: string | null;
  stop_ref: number;
}

export interface AgentStreams {
  t: "streams";
  rgb: boolean;
  depth: boolean;
  lidar: boolean;
  map: boolean;
}

export interface AgentTokenResponse {
  agent_token: string;
}

export interface AgentUnlock {
  user_id?: string | null;
  display_name?: string | null;
  t: "unlock";
  lease_id: string;
  stop_gen: number;
}

export interface AgentVoiceCommand {
  command: "forward" | "back" | "left" | "right" | "turn_left" | "turn_right" | "turn_around" | "resume" | "return" | "sit" | "stand" | "lie_down" | "go_to" | "follow" | "Stretch" | "Hello" | "Heart" | "Greet";
  transcript: string;
  distance_m?: number | null;
  angle_deg?: number | null;
  target?: string | null;
}

export interface AgentVoiceCommandResult {
  delivered: boolean;
  reason: "no_lease" | "latched" | "remote_active" | "voice" | "refused" | "not_seen" | "no_depth" | "many_people" | null;
}

export interface AgentVoiceReply {
  t: "voice.reply";
  cue: "wake" | "done" | "stopped" | "unknown" | "refused" | "error" | "many_people";
}

export interface AgentVoiceRouting {
  t: "voice.routing";
  output: "body" | "app";
}

export interface AgentVoiceWake {
  t: "voice.wake";
  enabled: boolean;
}

export interface ApiError {
  error: ErrorBody;
}

export interface AppDownload {
  kind: "mobile" | "pc" | "agent";
  available: boolean;
  version: string | null;
  built_at: string | null;
  size: number | null;
  filename: string | null;
  /** 같은 폴더 SHA256SUMS 에 적힌 이 파일의 sha256. 없으면 null. */
  sha256: string | null;
  /** 같은 폴더에 설치 안내 INSTALL-KO.md 가 있음 (GET /system/apps/<kind>/guide). */
  guide: boolean;
}

export interface AppLink {
  url: string;
  expires_at: string;
}

export interface Approval {
  id: string;
  kind: "MAP_REVISION" | "MAP_ROLLBACK" | "SCENARIO_ASSIGNMENT" | "LEASE_REQUEST";
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELED" | "STALE";
  requester: Person;
  decider: Person | null;
  reason: string;
  decision_comment: string | null;
  target: ApprovalRef;
  base_ref: ApprovalRef | null;
  emergency: boolean;
  created_at: string;
  decided_at: string | null;
}

export interface ApprovalApprove {
  comment?: string | null;
}

export interface ApprovalAssignmentPreview {
  effective_scenario_version?: number | null;
  scenario_id: string | null;
  scenario_name: string;
  scenario_version: number | null;
  robot_id: string;
  robot_name: string;
}

export interface ApprovalDetail {
  id: string;
  kind: "MAP_REVISION" | "MAP_ROLLBACK" | "SCENARIO_ASSIGNMENT" | "LEASE_REQUEST";
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELED" | "STALE";
  requester: Person;
  decider: Person | null;
  reason: string;
  decision_comment: string | null;
  target: ApprovalRef;
  base_ref: ApprovalRef | null;
  emergency: boolean;
  created_at: string;
  decided_at: string | null;
  preview: ApprovalMapPreview | ApprovalAssignmentPreview | ApprovalLeasePreview;
}

export interface ApprovalLeasePreview {
  robot_id: string;
  robot_name: string;
  assignee: Person | null;
  duration: string | null;
}

export interface ApprovalList {
  items: Approval[];
  next_cursor: string | null;
}

export interface ApprovalMapPreview {
  floor_id: string | null;
  floor_name: string;
  target_version_number: number | null;
  base_version_number: number | null;
}

export interface ApprovalRef {
  type: "map_version" | "assignment" | "robot";
  id: string | null;
}

export interface ApprovalReject {
  reason: string;
}

export interface ArchivedRobot {
  id: string;
  name: string;
  model: string;
  simulation: boolean;
  demo: boolean;
  robot_serial: string | null;
  /** 보관 때 담당. 그 사람이 잠겼거나 보관됐으면 null. */
  owner: Person | null;
  archived_at: string;
}

export interface ArchivedRobotList {
  items: ArchivedRobot[];
}

export interface Assignment {
  scenario_id: string | null;
  scenario_version: number | null;
  robot_id: string;
  memo: string;
  effective_scenario_version?: number | null;
  scenario_name_snapshot: string | null;
  id: string;
  scenario_name: string;
  robot_name: string;
  status: "PENDING" | "ACTIVE" | "REJECTED" | "REMOVED";
  approval_id: string | null;
  created_by: string;
  created_at: string;
  removed_at: string | null;
}

export interface AssignmentCreate {
  scenario_id: string;
  scenario_version: number;
  robot_id: string;
  memo?: string;
}

export interface AssignmentList {
  items: Assignment[];
  next_cursor: string | null;
}

export interface Battery {
  soc: number;
  updated_at: string;
  minutes_left?: number | null;
}

export interface BusyHour {
  day: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
  start: string;
  /** 같은 날 start 보다 늦은 HH:MM. 자정을 넘는 구간은 두 줄로 나눈다. */
  end: string;
  label: string;
}

export interface BusyOverlap {
  label: string;
  start: string;
  end: string;
}

export interface CameraFrame {
  t: "camera.frame";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  seq: number;
  mime: "image/jpeg";
  width: number;
  height: number;
  jpeg: string;
}

export interface CameraHello {
  t: "camera.hello";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  token: string;
}

export interface CameraStatus {
  t: "camera.status";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  state: "NO_VIDEO";
}

export interface ChargePose {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw?: number;
  /** 자리 이름 (팀장 12/07 00:07 · B2 시안 「충전소 A 앞 · 방향 0°」). 서버가 저장 때 정한다: 같은 지도 판의 시나리오 지점 가운데 이름에 「충전」 이 든 가장 가까운 곳 (CHARGE_LABEL_M 안) 의 이름. 없으면 빠진다. 보내도 서버 값으로 바뀐다. 표시 전용. */
  label?: string | null;
}

export interface ClipStorage {
  clips: number;
  bytes: number;
  oldest_at: string | null;
  free_bytes: number | null;
  /** 보관 기간. 저장하지 않은 조직은 기본 30 일 (12/03). 옛 서버만 null. */
  retention_days: number | null;
  due: number;
  next_sweep_at: string | null;
}

export interface ConfirmParams {
  prompt?: string;
}

export interface CurrentRun {
  id: string;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED" | "ABORTED";
  scenario_name: string;
  progress: Progress;
  assignment_id?: string | null;
  scenario_version_id?: string | null;
  scenario_id?: string | null;
  scenario_version?: number | null;
  returning?: boolean | null;
}

export interface Dashboard {
  robots_total: number;
  robots_online: number;
  robots_attention: number;
  robots_running: number;
  approvals_pending: number;
  operators: OperatorCount[];
}

export interface DemoInfo {
  demo: boolean;
  reset_at: string | null;
  period_s: number;
}

export interface Device {
  key: string;
  kind: "CAMERA_RGB" | "CAMERA_DEPTH" | "LIDAR" | "BATTERY" | "OTHER";
  label: string;
  state: "OK" | "MISSING" | "ERROR";
  status_code?: DeviceStatusCode | null;
}

export interface DeviceStatusCode {
  raw: number;
  level: "OK" | "ACCEPTED" | "ERROR";
  reason: "EXPLICIT_SERVER_ALLOWLIST" | "REMOTE_MOTION_STATE" | null;
}

export interface DurableAgentEvent {
  t: "event";
  code: string;
  severity: "INFO" | "WARN" | "ERROR" | "info" | "warn" | "error";
  robot_at: string | null;
  data: Record<string, JsonValue>;
  agent_instance_id: string;
  report_seq: number;
  monotonic_s: number;
}

export interface DurableAgentRunUpdate {
  t: "run.update";
  run_id: string;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED";
  step: number;
  progress: Progress | null;
  path_deviation_m?: number | null;
  fail_code?: string | null;
  wait_reason?: "LINK_LOST" | "STOPPED_BY_USER" | "RECORDING_UNAVAILABLE" | "SIM_SELF_STOP" | null;
  agent_instance_id: string;
  report_seq: number;
  monotonic_s: number;
}

export interface ErrorBody {
  code: string;
  message: string;
  detail: Record<string, unknown>;
}

export interface Estimate {
  length_m: number;
  walk_s: number;
  task_s: number;
  eta: string;
  margin_s: number | null;
  end_battery_pct: number | null;
  estimate_source: "MEASURED" | "TABLE_UNMEASURED";
  /** 예상 구간과 겹치는 현장 혼잡 시간 (11/29 D17). 비면 겹침 없음. 막지 않고 알리기만 한다. */
  busy_overlaps?: BusyOverlap[];
}

export interface EstimateRequest {
  scenario_id: string;
  scenario_version?: number | null;
  robot_id: string;
  /** 생략하면 로봇 default_gait, 그것도 없으면 start. */
  gait?: "classic" | "sport" | "start" | "ame2" | null;
  start?: string | null;
  exclude_slot_id?: string | null;
  /** 혼잡 시간 (OrgSettings.busy_hours, 현장 벽시계) 을 읽을 시간대. */
  tz?: string;
}

export interface Event {
  id: string;
  at: string;
  robot_at: string | null;
  category: "RUN" | "ROUTE" | "LINK" | "LEASE" | "APPROVAL" | "SAFETY" | "ACCOUNT";
  code: string;
  severity: "INFO" | "WARN" | "ERROR";
  message: string;
  robot_id: string | null;
  user_id: string | null;
  run_id: string | null;
  data: Record<string, unknown>;
  /** S8: message 글의 고정 코드 (apps/contracts/messages.py, MessageCode). 화면은 이것과 message_params 로 언어별 글을 만든다. 0046 이전 행은 null, 그때는 message 를 그대로 쓴다. 사건 code 와 다를 수 있다. */
  message_code?: string | null;
  /** S8: message 에 들어간 값 (평평한 JSON, MessageParamsByCode[message_code]). 0046 이전 행은 null. */
  message_params?: Record<string, string | number | boolean | null> | null;
}

export interface EventClip {
  /** 만든 영상 번호. 만들기 전(NOT_BUILT)에는 null */
  clip_id: string | null;
  event_id: string;
  robot_id: string;
  /** 사건 10 초 전 */
  start_at: string;
  /** 사건 5 초 뒤. 넘어짐은 다시 설 때까지라 서기 전에는 null */
  end_at: string | null;
  status: "PENDING" | "READY" | "FAILED" | "NOT_BUILT";
  /** READY 일 때만 값 */
  url: string | null;
  /** NOT_BUILT · FAILED 의 까닭 코드 (예: CLIP_PIPELINE_NOT_BUILT) */
  reason: string | null;
  source?: "go2_front" | "simulation_camera" | "joint_replay" | null;
  recovered_at?: string | null;
}

export interface EventClipList {
  items: EventClip[];
  next_cursor: string | null;
}

export interface EventList {
  items: Event[];
  next_cursor: string | null;
  /** 첫 쪽(cursor 없음)에만: 이 필터에 맞는 사건 전체 수. 다음 쪽은 없음 */
  total?: number | null;
}

export interface ExecutableAgentScenario {
  id: string;
  number: number;
  waypoints: ExecutableAgentScenarioWaypoint[];
  finish: ScenarioFinish;
  map_proofs: RunMapProof[];
  charge_target?: ScenarioPoint;
  run_contract: "scenario/2";
  execution_capability_revision: number;
  real_authorization?: RealRunAuthorization;
  rehearsal_source?: RehearsalSourceMap;
}

export interface ExecutableAgentScenarioWaypoint {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw?: number;
  waypoint_ref?: string | null;
  mission_id: string;
  mission_version: number;
  mission_name: string;
  mission_steps: MissionStep[];
  required_capabilities: ("wait" | "photo.rgb" | "photo.depth" | "operator_confirm" | "sensor_log.rgb" | "sensor_log.depth" | "sensor_log.lidar" | "sensor_log.battery" | "gait.classic" | "gait.sport" | "gait.start" | "gait.ame2" | "gas.virtual")[];
}

export interface ExecutableRunGoal {
  mission_steps: MissionStep[];
  required_capabilities: ("wait" | "photo.rgb" | "photo.depth" | "operator_confirm" | "sensor_log.rgb" | "sensor_log.depth" | "sensor_log.lidar" | "sensor_log.battery" | "gait.classic" | "gait.sport" | "gait.start" | "gait.ame2" | "gas.virtual")[];
  idx: number;
  waypoint_ref: string | null;
  x: number;
  y: number;
  yaw: number;
  mission_id: string;
  mission_version: number;
  mission_name: string;
}

export interface ExecutableRunPlan {
  segments: ExecutableRunSegment[];
  run_contract: "scenario/2";
  execution_capability_revision: number;
}

export interface ExecutableRunSegment {
  floor_id: string;
  map_version_id: string;
  goals: ExecutableRunGoal[];
}

export interface ExecutableRunStarted {
  run_contract: "scenario/2";
  execution_capability_revision: number;
  run_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  user_id: string;
  device_id: string;
  surface: "phone" | "pc" | "server";
  screen_id: string;
  simulation: boolean;
  map_proof: RunMapProof;
}

export interface ExecutionCapabilities {
  contract: "scenario/2";
  revision: number;
  actions: ExecutionCapability[];
}

export interface ExecutionCapability {
  key: "wait" | "photo.rgb" | "photo.depth" | "operator_confirm" | "sensor_log.rgb" | "sensor_log.depth" | "sensor_log.lidar" | "sensor_log.battery" | "gait.classic" | "gait.sport" | "gait.start" | "gait.ame2" | "gas.virtual";
  state: "SUPPORTED" | "UNAVAILABLE" | "UNSUPPORTED";
  reason: string | null;
}

export interface ExternalCameraViewRequest {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string;
  t: "external.view";
  version: "observer/1";
  seq: number;
  /** Orbit yaw in radians. */
  yaw: number;
  /** Orbit pitch in radians. */
  pitch: number;
  /** Orbit radius in metres. */
  radius: number;
}

export interface FieldApproval {
  expires_at: string;
}

export interface FieldApprovalRequest {
  checks: string[];
}

export interface FloorConnector {
  id: string;
  building_id: string;
  kind: "STAIRS" | "ELEVATOR";
  floor_a_id: string;
  floor_b_id: string;
  a_pose: Record<string, number>;
  b_pose: Record<string, number> | null;
  map_version_a_id: string;
  map_version_b_id: string | null;
  active: boolean;
}

export interface FloorConnectorList {
  items: FloorConnector[];
  next_cursor: null;
}

export interface FloorContext {
  robot_id: string;
  generation: number;
  run_id: string;
  epoch: number;
  floor_rev: number;
  world_id: "v5_building" | "plant_a" | "warehouse" | "factory_site" | "sim_empty" | "sim_obstacles" | "terrain_course" | "obstacle_arena" | "site_factory_f2" | "site_factory_roof" | "site_tunnel_a" | "site_tunnel_b" | "site_overseas_ground" | "site_overseas_pipes" | "collapsed_house_v2";
  building_id: string;
  spawn_floor_id: "l1" | "l2" | "l3" | "f1";
  current_floor_id: "l1" | "l2" | "l3" | "f1" | null;
  floor_id: string | null;
  map_version_id: string | null;
  sha256: string | null;
  source_pgm_sha256: string | null;
  source: "gt_geometry";
  floor_state: "on_floor" | "transit" | "unknown";
  reason: string;
  confirmed_sim_t: number | null;
}

export interface FloorCreate {
  name: string;
  level: number;
}

export interface FloorPatch {
  name?: string;
  level?: number;
}

export interface GaitResult {
  request_id: string;
  gait: "classic" | "sport" | "start" | "ame2";
  status: "RUNNING" | "SUCCEEDED" | "REJECTED" | "FAILED";
  code: string;
  sdk_code: number | null;
  message?: string | null;
}

export interface GaitState {
  gait: "classic" | "sport" | "start" | "ame2" | null;
  /** 지금 고를 수 있는 모드. 겹치지 않고 GAIT_ORDER 순서. ame2 는 로봇에 student 모델이 있고 꼴이 맞을 때만 들어 있다. 없으면 골라도 GAIT_NOT_READY 로 거절되고 문구는 「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」 */
  available: ("classic" | "sport" | "start" | "ame2")[];
}

export interface GaitSwitchParams {
  gait?: "classic" | "sport" | "start" | "ame2";
}

export interface GasChannelReading {
  gas: "O2" | "CO2" | "H2S" | "CO" | "LEL";
  unit: "%" | "ppm" | "% LEL";
  avg: number;
  lo: number;
  hi: number;
  samples: number[];
}

export interface GasMeasureParams {
  spot?: "normal" | "wastewater" | "loading" | "underground";
  seconds?: number;
  alert_rate?: number;
}

export interface GasReading {
  virtual: true;
  spot: "normal" | "wastewater" | "loading" | "underground";
  level: "NORMAL" | "WARN" | "DANGER";
  first_level: "NORMAL" | "WARN" | "DANGER";
  trigger: "O2" | "CO2" | "H2S" | "CO" | "LEL" | null;
  remeasured: boolean;
  hz: 1;
  window_s: number;
  sample_s: number;
  channels: GasChannelReading[];
}

export interface Go2ActionParams {
  roll?: number | null;
  pitch?: number | null;
  yaw?: number | null;
  level?: number | null;
  enabled?: boolean | null;
  mode?: string | null;
}

export interface Go2ActionRequest {
  action: "Damp" | "BalanceStand" | "StopMove" | "StandUp" | "StandDown" | "RecoveryStand" | "Euler" | "Sit" | "RiseSit" | "SpeedLevel" | "Hello" | "Stretch" | "Content" | "Dance1" | "Dance2" | "SwitchJoystick" | "Pose" | "Scrape" | "FrontFlip" | "FrontJump" | "FrontPounce" | "Heart" | "StaticWalk" | "TrotRun" | "EconomicGait" | "LeftFlip" | "BackFlip" | "HandStand" | "FreeWalk" | "FreeBound" | "FreeJump" | "FreeAvoid" | "ClassicWalk" | "WalkUpright" | "CrossStep" | "AutoRecoverySet" | "AutoRecoveryGet" | "SwitchAvoidMode" | "CheckMode" | "SelectMode" | "Greet";
  params: Go2ActionParams;
  confirmed: boolean;
}

export interface Go2Attitude {
  roll: number | null;
  pitch: number | null;
}

export interface Go2Joints {
  received_at: string;
  age_s: number;
  names: ("FR_hip_joint" | "FR_thigh_joint" | "FR_calf_joint" | "FL_hip_joint" | "FL_thigh_joint" | "FL_calf_joint" | "RR_hip_joint" | "RR_thigh_joint" | "RR_calf_joint" | "RL_hip_joint" | "RL_thigh_joint" | "RL_calf_joint")[];
  positions: number[];
}

export interface Go2Position {
  received_at: string;
  age_s: number;
  xyz: number[];
  origin: "BOOT_ORIGIN_UNVERIFIED";
}

export interface Go2Quaternion {
  received_at: string;
  age_s: number;
  wxyz: number[];
}

export interface Go2RobotInfo {
  source: "GO2_DDS";
  attitude: Go2Attitude;
  /** SportModeState raw uint32; firmware may use motion-state numbers (100=Agile in V2). */
  error_code: number | null;
  fallen: boolean | null;
  fallen_source: "imu_tilt_estimate";
  joints?: Go2Joints | null;
  quaternion?: Go2Quaternion | null;
  position?: Go2Position | null;
  temperature?: Go2Temperature | null;
  sim_body_height_m?: number | null;
  sim_heat_rest?: boolean | null;
}

export interface Go2Temperature {
  joints: (number | null)[];
  battery: (number | null)[];
  imu: number | null;
  body: (number | null)[];
  age_s: number;
}

export interface GoalMark {
  x: number;
  y: number;
  yaw: number | null;
  z?: number | null;
  state: "passed" | "current" | "pending";
}

export interface GoalPoint {
  goal_id: string;
  frame: "map" | "odom";
  map_version_id: string | null;
  floor_id: string | null;
  x: number;
  y: number;
  yaw: number | null;
  z?: number | null;
  append: boolean;
}

export interface IdempotencyHeaders {
  /** Idempotency-Key header; same user/key replays the first successful response for 24 hours. */
  idempotency_key?: string | null;
}

export interface JointLogBase {
  /** 몸통 위치 m (기록 좌표) */
  xyz: number[];
  /** 몸통 자세 사원수 */
  wxyz: number[];
}

export interface JointLogFrame {
  /** JointLogReplay.start_at 부터 초 */
  t: number;
  /** 관절 각 rad, joint_names 순서 */
  q: number[];
  base: JointLogBase;
  /** 걷기 모드 이름 (classic · sport · start · ame2 등, 열린 문자열). 모르면 null */
  gait: string | null;
  /** 그때 관절 온도 °C, joint_names 순서 (재지 못한 관절은 null). 온도를 받지 못한 기록은 없음 */
  temps?: (number | null)[] | null;
}

export interface JointLogReplay {
  event_id: string;
  robot_id: string;
  start_at: string;
  joint_names: ("FR_hip_joint" | "FR_thigh_joint" | "FR_calf_joint" | "FL_hip_joint" | "FL_thigh_joint" | "FL_calf_joint" | "RR_hip_joint" | "RR_thigh_joint" | "RR_calf_joint" | "RL_hip_joint" | "RL_thigh_joint" | "RL_calf_joint")[];
  rate_hz: number;
  frames: JointLogFrame[];
}

export type JsonValue = unknown;

export interface Lease {
  holder_type: "USER" | "RUN";
  user: Person | null;
  since: string;
  /** 조종권 보유자의 움직이는 조종 입력 (0 이 아닌 cmd) 이 2 초 안에 서버를 지났으면 true. 조종권만 쥔 채 입력이 없거나 0 입력뿐이면 false. 폰 직결처럼 서버를 지나지 않는 조종은 늘 false */
  driving: boolean;
}

export interface LiveMetrics {
  rtt_ms?: number | null;
  cam_latency_ms?: number | null;
  /** 앱이 받아 온 그림 횟수 (앞 카메라 GetImageSample 성공 · 초당, 지금 읽기 주기로 최대 약 5). 센서 fps 가 아니다. */
  cam_fps?: number | null;
  lidar_hz?: number | null;
  /** D435i 깊이 프레임 도착 주기. 지금 에이전트는 미리보기 샘플러 뒤에서만 받아 재지 않는다 (null). */
  depth_fps?: number | null;
  imu_hz?: number | null;
  policy_hz?: number | null;
  gait_mode?: "classic" | "sport" | "start" | "ame2" | null;
  link?: "wifi" | "lte" | "wired" | null;
  body_temp_c?: number | null;
}

export interface Location {
  floor_context?: FloorContext | null;
  floor_id: string | null;
  map_version_id: string | null;
  x: number | null;
  y: number | null;
  yaw: number | null;
  confidence: number | null;
  updated_at: string;
}

export interface LoginRequest {
  username: string;
  password: string;
  client?: "web" | "app";
  device_label?: string;
}

export interface LoginResponse {
  id: string;
  username: string;
  display_name: string;
  role: "ORG_ADMIN" | "OPERATOR";
  lease_site?: "factory" | "tunnel" | "overseas" | null;
  locked: boolean;
  robot_ids: string[];
  created_at: string;
  csrf_token: string | null;
  access_token: string | null;
  refresh_token: string | null;
}

export interface MapAlignment {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw: number;
  alignment_id: string;
  set_by: string;
  set_at: string;
}

export interface MapAlignmentSet {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw: number;
}

export interface MapBuilding {
  archived_at?: string | null;
  sim_world_id?: string | null;
  id: string;
  site_id: string;
  name: string;
  floors: MapFloor[];
  demo: boolean;
}

export interface MapConnector {
  id: string;
  kind: "STAIRS" | "ELEVATOR";
  pair_floor_id: string;
  x: number;
  y: number;
  yaw: number;
}

export interface MapDerivedUpload {
  image: string;
}

export interface MapDiff {
  version: MapVersion;
  against: MapVersion | null;
  image_changed: boolean;
  changes: MapFeatureChange[];
}

export interface MapEdit {
  id?: string | null;
  op: "ERASE" | "WALL";
  polyline: [number, number][];
  width: number;
}

export interface MapFeatureChange {
  kind: "zones" | "waypoints" | "connectors" | "edits" | "objects";
  key: string;
  change: "added" | "removed" | "changed";
  before: MapZone | MapWaypoint | MapConnector | MapEdit | MapSimObject | null;
  after: MapZone | MapWaypoint | MapConnector | MapEdit | MapSimObject | null;
  before_index: number | null;
  after_index: number | null;
}

export interface MapFeatures {
  zones: MapZone[];
  waypoints: MapWaypoint[];
  connectors: MapConnector[];
  edits: MapEdit[];
  objects?: MapSimObject[] | null;
}

export interface MapFloor {
  terrain_id?: string | null;
  archived_at?: string | null;
  provenance?: "HUMAN" | "SIMULATION";
  floor_z?: number | null;
  id: string;
  building_id: string;
  name: string;
  level: number;
  approved_version_id: string | null;
  pending_count: number;
}

export interface MapName {
  name: string;
}

export interface MapRollback {
  base_version_id: string;
  reason: string;
}

export interface MapSimObject {
  id: string;
  name: string;
  x: number;
  y: number;
  yaw: number;
  sx: number;
  sy: number;
  h: number;
}

export interface MapSimulationTwin {
  map_version_id: string;
  simulation_map_version_id: string;
  simulation_floor_id: string;
  terrain_id: string;
}

export interface MapSite {
  archived_at?: string | null;
  region?: "DOMESTIC" | "OVERSEAS" | "TEST" | null;
  scan_plan?: string | null;
  sort_order?: number | null;
  id: string;
  name: string;
  purpose: "SIM" | "REAL";
  buildings: MapBuilding[];
  demo: boolean;
}

export interface MapTrail {
  run_id: string;
  robot_id: string;
  robot_name: string;
  started_at: string;
  points: [number, number][];
}

export interface MapTrailList {
  items: MapTrail[];
}

export interface MapUpdateReason {
  element: string;
  reason: string;
}

export interface MapUpload {
  upload_id: string;
  sha256: string;
}

export interface MapVersion {
  slam_bundle?: MappingBundleLink | null;
  voxel_map?: VoxelMapSummary | null;
  provenance?: "HUMAN" | "SIMULATION";
  splat_sha256?: string | null;
  splat_frames?: number | null;
  point_count?: number | null;
  area_m2?: number | null;
  origin_kind?: "FIELD_SCAN" | "IMPORTED" | "TEST_TERRAIN" | null;
  label?: string | null;
  captured_on?: string | null;
  terrain_spec?: TerrainSpec | null;
  model_sha256?: string | null;
  model_floor_z?: number | null;
  upload_id: string;
  id: string;
  floor_id: string;
  number: number;
  base_version_id: string | null;
  copied_from_id: string | null;
  status: "APPROVED" | "SUPERSEDED" | "PENDING" | "REJECTED" | "CANCELED";
  image_sha256: string;
  width: number;
  height: number;
  resolution: number;
  origin: [number, number, number];
  features: MapFeatures;
  reason: string;
  source: "IMPORT" | "EDIT" | "ROLLBACK" | "SLAM";
  created_by: string;
  created_at: string;
}

export interface MapVersionCreate {
  base_version_id: string | null;
  image: string;
  features: MapFeatures;
  reason: string;
  point_count?: number | null;
  area_m2?: number | null;
  origin_kind?: "FIELD_SCAN" | "IMPORTED" | "TEST_TERRAIN" | null;
  label?: string | null;
  captured_on?: string | null;
}

export interface MapVersionList {
  items: MapVersion[];
  next_cursor: string | null;
}

export interface MapVersionMetaPatch {
  point_count?: number | null;
  area_m2?: number | null;
  origin_kind?: "FIELD_SCAN" | "IMPORTED" | "TEST_TERRAIN" | null;
  label?: string | null;
  captured_on?: string | null;
}

export interface MapWaypoint {
  id: string;
  name: string;
  x: number;
  y: number;
  yaw: number;
}

export interface MapZone {
  id: string;
  type: "NO_GO" | "SLOW" | "AREA";
  name: string;
  polygon: [number, number][];
  max_speed_mps?: number | null;
}

export interface MappingAction {
  session_id: string;
}

export interface MappingBundle {
  session_id: string;
  source?: "point_lio" | "glim";
  odom?: MappingOdom | null;
  revision: number;
  frame_id: string;
  resolution?: 0.05;
  voxels: [number, number, number][];
  grid: MappingGrid;
  slam_save: "SLAM_SAVED" | "UNKNOWN" | "FAILED";
  times?: MappingTimes | null;
}

export interface MappingBundleLink {
  session_id: string;
  source: "point_lio" | "glim";
  robot_id: string;
  map_version_id: string;
  revision: number;
  resolution: 0.05;
  slam_save: "SLAM_SAVED" | "UNKNOWN" | "FAILED";
  completeness: "RECEIVED_ONLY" | "SLAM_CONFIRMED";
}

export interface MappingGlimPreview {
  source?: "glim";
  seq: number;
  frame_id: string;
  stamp: MappingStamp;
  resolution?: 0.25;
  cells: [number, number, number][];
}

export interface MappingGlimStatus {
  stage: "OFF" | "STARTING" | "RECEIVING" | "SAVING" | "UNKNOWN";
  data_age_s: number | null;
  processed_chunks: number | null;
  /** Null when the provider exposes no verified GPU evidence. */
  gpu: boolean | null;
  reason?: string | null;
}

export interface MappingGrid {
  revision: number;
  resolution?: 0.05;
  frame_id: string;
  origin: [number, number, number];
  floor_z: number;
  width: number;
  height: number;
  cells: (0 | 1 | 2)[];
}

export interface MappingGridTile {
  revision: number;
  tile_seq: number;
  x: number;
  y: number;
  resolution?: 0.05;
  size?: 64;
  frame_id: string;
  floor_z: number;
  cells: (0 | 1 | 2)[];
}

export interface MappingOdom {
  source?: string;
  provider?: "point_lio" | "glim";
  frame_id: string;
  stamp: MappingStamp;
  display_stamp?: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface MappingPointLioStatus {
  active: boolean | null;
  fresh: boolean;
  pose_age_s: number | null;
  cloud_age_s: number | null;
  position_valid: boolean | null;
  reason_code: "MISSING_DATA" | "STALE" | "POSITION_OUT_OF_RANGE" | "POSITION_JUMP" | "STAMP_REGRESSION" | "FRAME_MISMATCH" | "STAMP_SKEW" | "INVALID_DATA" | null;
  reason: string | null;
  /** Native Point-LIO origin x/y/z in metres, rounded to 2 decimals; may include rejected finite coordinates. */
  position_m: [number, number, number] | null;
  /** Pose callbacks received in the preceding 1 second, capped at 4096. */
  pose_hz: number;
  /** Cloud callbacks received in the preceding 1 second, capped at 4096. */
  cloud_hz: number;
}

export interface MappingPostJob {
  session_id: string;
  state: "WAITING_UPLOAD" | "QUEUED" | "RUNNING" | "DONE" | "FAILED";
  stage: "GLIM" | "TOPVIEW" | "POINTS" | "SPLAT" | null;
  stages: Record<string, "PENDING" | "DONE" | "SKIPPED" | "FAILED">;
  input_kind: "rosbag" | "glim_dump" | null;
  progress: number;
  received_bytes: number | null;
  expected_bytes: number | null;
  outputs: Record<string, string>;
  summary: MappingPostSummary | null;
  splat: MappingPostSplat | null;
  error_code: string | null;
  reason: string | null;
  attempts: number;
  map_version_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MappingPostSplat {
  status: "DONE" | "SKIPPED" | "FAILED" | "미구현";
  reason: string | null;
  code: string | null;
  gaussians: number | null;
  iterations: number | null;
  frames: number | null;
  train_frames: number | null;
  test_frames: number | null;
  image_size: [number, number] | null;
  psnr_train: number | null;
  psnr_test: number | null;
  extrinsic: "configured" | "guess" | null;
  clock_offset_s: number | null;
  seconds: number | null;
  gpu_peak_mib: number | null;
}

export interface MappingPostSummary {
  raw_points: number;
  points: number;
  poses: number;
  floor_z: number;
  leveled_deg: number;
  grid: [number, number];
  resolution: number;
  path_length_m: number;
  glim_skip_s: number | null;
  glim_skip_reason: "standup" | "no_standup" | "no_odom" | null;
}

export interface MappingPreview {
  resolution: number;
  cells: [number, number][];
  robot?: [number, number, number] | null;
  path: [number, number][];
}

export interface MappingProgress {
  session_id: string;
  floor_id: string;
  status: "STARTING" | "RUNNING" | "SAVING" | "FINALIZING" | "UNKNOWN" | "SAVED" | "RECEIVED_ONLY" | "FAILED" | "CANCELLED";
  distance_m?: number;
  point_count?: number;
  elapsed_s?: number;
  error_code?: string | null;
  reason?: string | null;
  preview?: MappingPreview | null;
  sources?: MappingSources | null;
  glim_preview?: MappingGlimPreview | null;
  map_version_id?: string | null;
  terrain_id?: string | null;
  source?: "point_lio" | "glim" | "legacy" | null;
  pipeline?: "point_lio+glim" | null;
  final_source?: "glim" | null;
  name?: string | null;
  phase?: "START_REQUESTED" | "STARTED" | "SAVE_REQUESTED" | "SLAM_SAVED" | "UNKNOWN" | "FAILED" | null;
  command_id?: string | null;
  revision?: number | null;
  update_seq?: number | null;
  voxels?: MappingVoxels | null;
  grid?: MappingGrid | null;
  tiles?: MappingGridTile[] | null;
  odom?: MappingOdom | null;
  times?: MappingTimes | null;
  slam_save?: "SLAM_SAVED" | "UNKNOWN" | "FAILED" | null;
  terrain_status?: "PENDING" | "READY" | "FAILED" | "SKIPPED_UNCONFIRMED_SAVE" | null;
  last_report_rejection?: MappingReportRejection | null;
  paused?: boolean | null;
}

export interface MappingRawComplete {
  files: MappingRawFile[];
}

export interface MappingRawFile {
  name: string;
  size: number;
  sha256: string;
}

export interface MappingRawStatus {
  session_id: string;
  state: "WAITING_UPLOAD" | "QUEUED" | "RUNNING" | "DONE" | "FAILED" | null;
  files: Record<string, number>;
}

export interface MappingReportRejection {
  code: string;
  reason: string;
  received_at: string;
}

export interface MappingSources {
  point_lio: MappingPointLioStatus;
  glim: MappingGlimStatus;
  reported_at?: string | null;
}

export interface MappingStamp {
  sec: number;
  nanosec: number;
}

export interface MappingStart {
  floor_id: string;
  /** Omitted source preserves legacy four-key commands; send point_lio explicitly for the Point-LIO/GLIM pipeline. */
  source?: "point_lio" | "legacy";
  name?: string;
}

export interface MappingTilePage {
  session_id: string;
  revision: number;
  update_seq: number;
  tiles: MappingGridTile[];
  next_cursor: number | null;
}

export interface MappingTimes {
  server_received_at?: string | null;
  start_requested_at?: string | null;
  save_requested_at?: string | null;
  command_forwarded_at?: string | null;
  start_forwarded_at?: string | null;
  save_forwarded_at?: string | null;
  start_ack_at?: string | null;
  save_ack_at?: string | null;
  agent_received_at?: string | null;
  command_published_at?: string | null;
  slam_ack_at?: string | null;
  first_data_at?: string | null;
  last_data_at?: string | null;
  saved_at?: string | null;
}

export interface MappingVoxelChange {
  cell: [number, number, number];
  seq: number;
}

export interface MappingVoxelPage {
  session_id: string;
  revision: number;
  seq: number;
  reset: boolean;
  reset_seq: number;
  resolution: 0.05;
  frame_id: string | null;
  added: MappingVoxelChange[];
  removed: MappingVoxelChange[];
  next_cursor: string | null;
}

export interface MappingVoxels {
  revision: number;
  seq: number;
  reset?: boolean;
  resolution?: 0.05;
  frame_id: string;
  added?: [number, number, number][];
  removed?: [number, number, number][];
}

export interface Me {
  id: string;
  username: string;
  display_name: string;
  role: "ORG_ADMIN" | "OPERATOR";
  lease_site?: "factory" | "tunnel" | "overseas" | null;
  locked: boolean;
  robot_ids: string[];
  created_at: string;
  notify_prefs: Record<string, boolean>;
}

export interface MePatch {
  display_name?: string;
  notify_prefs?: Record<string, boolean>;
}

export interface MediaBinding {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
}

export interface MediaDepthPoint {
  u: number;
  v: number;
  m: number;
}

export interface MediaDetectBox {
  label: string;
  score: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  m?: number | null;
  follow?: boolean;
}

export interface MediaDetectFrame {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  t: "media.detect";
  version: "media/1";
  channel: "detect";
  source: "yoloe_26s" | "rfdetr_s" | "yoloe_26s_owlv2_b" | "rfdetr_s_owlv2_b";
  seq: number;
  captured_at: string;
  width: number;
  height: number;
  ms: number;
  boxes: MediaDetectBox[];
}

export interface MediaHeader {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  version: "media/1";
  channel: "rgb" | "external" | "lidar" | "depth";
  source: "d435i_rgb" | "go2_front" | "gazebo_external" | "l1" | "go2_depth" | "depth_anything_v2_small";
  seq: number;
  captured_at: string;
  frame: string;
}

export interface MediaHello {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  t: "media.hello";
  version: "media/1";
  channel: "rgb" | "external" | "lidar" | "depth";
  token: string;
}

export interface MediaLimits {
  jpeg_max_bytes: 65536;
  jpeg_max_width: 640;
  jpeg_max_height: 360;
  jpeg_max_hz: 5;
  point_max_count: 4000;
  point_max_hz: 2;
  point_max_abs_m: 10000;
  external_view_max_hz: 10;
  latest_queue_size: 1;
}

export interface MediaPointCloudHeader {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  version: "media/1";
  channel: "lidar";
  source: "l1";
  seq: number;
  captured_at: string;
  frame: "map" | "lidar_link" | "odom";
  t: "media.points";
  map_version_id: string | null;
  pose: MediaPose | null;
  count: number;
  truncated: boolean;
  encoding: "xyz_f32le";
  byte_length: number;
  /** Optional canonical base64 of count uint8 edge strengths, in XYZ order; 0 means no edge, 255 means edge. */
  edge_u8?: string;
}

export interface MediaPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface MediaStatus {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  t: "media.status";
  version: "media/1";
  channel: "rgb" | "external" | "lidar" | "depth";
  state: "NO_VIDEO" | "NO_POINTS" | "UNAVAILABLE";
  reason: string;
}

export interface MediaVideoFrame {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  version: "media/1";
  channel: "rgb" | "external" | "depth" | "depth_v2";
  source: "d435i_rgb" | "go2_front" | "gazebo_external" | "l1" | "go2_depth" | "depth_anything_v2_small";
  seq: number;
  captured_at: string;
  frame: string;
  t: "media.video";
  mime: "image/jpeg";
  width: number;
  height: number;
  jpeg: string;
  depth_min_m?: number | null;
  depth_max_m?: number | null;
  depth_points?: MediaDepthPoint[] | null;
  follow_fence?: string | null;
}

export interface MessageParamsAccept {
  time: string;
  other: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsActionMoving {
  time: string;
  robot: string | null;
}

export interface MessageParamsActionNotAllowed {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentBacklogOverflow {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentConnected {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentDisconnected {
  time: string;
  robot: string | null;
  status: string | null;
}

export interface MessageParamsAgentEvent {
  time: string;
  code: string | null;
  robot: string | null;
}

export interface MessageParamsAgentHistoryStorageBlocked {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentInvalidFrame {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentInvalidHello {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentInventoryFailed {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentProtocolMismatch {
  time: string;
  robot: string | null;
}

export interface MessageParamsAgentRelinkKept {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsAgentTokenRotated {
  time: string;
  person: string | null;
}

export interface MessageParamsApprovalCanceled {
  time: string;
  approval_kind: "MAP_REVISION" | "MAP_ROLLBACK" | "SCENARIO_ASSIGNMENT" | "LEASE_REQUEST" | null;
  kind: string | null;
  number: number | null;
  number_text: string | null;
  person: string | null;
}

export interface MessageParamsApprovalDecided {
  time: string;
  approval_kind: "MAP_REVISION" | "MAP_ROLLBACK" | "SCENARIO_ASSIGNMENT" | "LEASE_REQUEST" | null;
  approved: boolean | null;
  kind: string | null;
  other: string | null;
  person: string | null;
}

export interface MessageParamsApprovalLeaseAuto {
  time: string;
  other: string | null;
  robot: string | null;
}

export interface MessageParamsApprovalRequested {
  time: string;
  approval_kind: "MAP_REVISION" | "MAP_ROLLBACK" | "SCENARIO_ASSIGNMENT" | "LEASE_REQUEST" | null;
  kind: string | null;
  number: number | null;
  number_text: string | null;
  person: string | null;
  reason: string | null;
}

export interface MessageParamsApprovalStale {
  time: string;
  approval_kind: "MAP_REVISION" | "MAP_ROLLBACK" | "SCENARIO_ASSIGNMENT" | "LEASE_REQUEST" | null;
  kind: string | null;
  number: number | null;
  number_text: string | null;
  other: string | null;
}

export interface MessageParamsApprovalStaleAssignment {
  time: string;
  number: number | null;
  number_text: string | null;
  other: string | null;
}

export interface MessageParamsAssignmentCreated {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  robot: string | null;
  scenario: string | null;
}

export interface MessageParamsAssignmentRemoved {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  robot: string | null;
  scenario: string | null;
}

export interface MessageParamsAuditDropped {
  time: string;
  count: number | null;
  count_text: string | null;
  robot: string | null;
}

export interface MessageParamsAuditQuarantined {
  time: string;
  robot: string | null;
}

export interface MessageParamsBatteryLow {
  time: string;
  battery: number | null;
  battery_text: string | null;
  robot: string | null;
}

export interface MessageParamsBridgeStateInvalid {
  time: string;
  robot: string | null;
}

export interface MessageParamsBuildingCreated {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsBuildingDeleted {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsBuildingPurged {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsBuildingRestored {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsBuildingUpdated {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsByCode {
  DEMO_TEMP_CAUTION: MessageParamsDemoTempCaution;
  DEMO_TEMP_WARNING: MessageParamsDemoTempWarning;
  DEMO_PERSON_STOP: MessageParamsDemoPersonStop;
  JOINT_TEMP_SPIKE: MessageParamsJointTempSpike;
  JOINT_TEMP_OUTLIER: MessageParamsJointTempOutlier;
  REMOTE_HELD: MessageParamsRemoteHeld;
  REMOTE_CONTROL_CHANGED: MessageParamsRemoteControlChanged;
  GO2_ACTION: MessageParamsGo2Action;
  ACTION_NOT_ALLOWED: MessageParamsActionNotAllowed;
  SIM_ACTION_UNSUPPORTED: MessageParamsSimActionUnsupported;
  ACTION_MOVING: MessageParamsActionMoving;
  POSTURE_NOT_ALLOWED: MessageParamsPostureNotAllowed;
  POSTURE_MOVING: MessageParamsPostureMoving;
  GOAL_NOT_ALLOWED: MessageParamsGoalNotAllowed;
  GOAL_LATCHED: MessageParamsGoalLatched;
  GOAL_MAP_MISMATCH: MessageParamsGoalMapMismatch;
  FACTORY_UNSUPPORTED: MessageParamsFactoryUnsupported;
  GAIT_UNSUPPORTED: MessageParamsGaitUnsupported;
  RUN_NOT_ALLOWED: MessageParamsRunNotAllowed;
  RUN_MOVING: MessageParamsRunMoving;
  RUN_ASSIGNMENT_INVALID: MessageParamsRunAssignmentInvalid;
  RUN_PAUSE_REQUESTED: MessageParamsRunPauseRequested;
  RUN_STOPPED: MessageParamsRunStopped;
  RUN_ACTIVE: MessageParamsRunActive;
  GO2_GAIT: MessageParamsGo2Gait;
  GAIT_NOT_ALLOWED: MessageParamsGaitNotAllowed;
  GAIT_LATCHED: MessageParamsGaitLatched;
  GAIT_MOVING: MessageParamsGaitMoving;
  LOWLEVEL_UNSUPPORTED: MessageParamsLowlevelUnsupported;
  TERRAIN_ARCHIVED: MessageParamsTerrainArchived;
  TERRAIN_RESTORED: MessageParamsTerrainRestored;
  SITE_RESTORED: MessageParamsSiteRestored;
  SITE_PURGED: MessageParamsSitePurged;
  BUILDING_RESTORED: MessageParamsBuildingRestored;
  BUILDING_PURGED: MessageParamsBuildingPurged;
  FLOOR_RESTORED: MessageParamsFloorRestored;
  FLOOR_PURGED: MessageParamsFloorPurged;
  SCENARIO_RESTORED: MessageParamsScenarioRestored;
  SCENARIO_PURGED: MessageParamsScenarioPurged;
  FIELD_APPROVAL_GRANTED: MessageParamsFieldApprovalGranted;
  FIELD_APPROVAL_REVOKED: MessageParamsFieldApprovalRevoked;
  FIELD_APPROVAL_EXPIRED: MessageParamsFieldApprovalExpired;
  ROBOT_DISCONNECTED: MessageParamsRobotDisconnected;
  ROBOT_RECONNECTED: MessageParamsRobotReconnected;
  ROBOT_REPAIRED: MessageParamsRobotRepaired;
  FIELD_APPROVAL_REQUIRED: MessageParamsFieldApprovalRequired;
  STOP_REQUEST_RECEIVED: MessageParamsStopRequestReceived;
  STOP_REQUEST_ACKNOWLEDGED: MessageParamsStopRequestAcknowledged;
  STOP_REQUESTED: MessageParamsStopRequested;
  STOP_REQUEST_CONFIRMED: MessageParamsStopRequestConfirmed;
  RECORD_MARKED: MessageParamsRecordMarked;
  ROBOT_FALL_OBSERVED: MessageParamsRobotFallObserved;
  JOINT_HEAT_GUARD_DOWN: MessageParamsJointHeatGuardDown;
  ROBOT_FALL_RECOVERED: MessageParamsRobotFallRecovered;
  GAIT_CHANGED: MessageParamsGaitChanged;
  MODE_CHANGED: MessageParamsModeChanged;
  CLIP_EXPIRED: MessageParamsClipExpired;
  CLIP_EXPIRE_REFUSED: MessageParamsClipExpireRefused;
  PHOTO_STORED: MessageParamsPhotoStored;
  PHOTO_STORE_FAILED: MessageParamsPhotoStoreFailed;
  SENSOR_LOG_STORED: MessageParamsSensorLogStored;
  ASSIGNMENT_CREATED: MessageParamsAssignmentCreated;
  ASSIGNMENT_REMOVED: MessageParamsAssignmentRemoved;
  SCHEDULE_SLOT_CREATED: MessageParamsScheduleSlotCreated;
  SCHEDULE_DUTY_SLOT_CREATED: MessageParamsScheduleDutySlotCreated;
  SCHEDULE_SLOT_UPDATED: MessageParamsScheduleSlotUpdated;
  SCHEDULE_SLOT_DELETED: MessageParamsScheduleSlotDeleted;
  SCHEDULE_RUN_STARTED: MessageParamsScheduleRunStarted;
  SCHEDULE_RUN_DONE: MessageParamsScheduleRunDone;
  SCHEDULE_RUN_FAILED: MessageParamsScheduleRunFailed;
  SCHEDULE_RUN_SKIPPED: MessageParamsScheduleRunSkipped;
  SCHEDULE_RUN_MISSED: MessageParamsScheduleRunMissed;
  SCHEDULE_RUN_DUPLICATE: MessageParamsScheduleRunDuplicate;
  SCHEDULE_RUN_DUPLICATE_BUSY: MessageParamsScheduleRunDuplicateBusy;
  PRECHECK_SKIPPED: MessageParamsPrecheckSkipped;
  SCHEDULE_BATTERY_SWAP_NEXT: MessageParamsScheduleBatterySwapNext;
  SCHEDULE_PRE_UNLOCK: MessageParamsSchedulePreUnlock;
  SCHEDULE_RUN_LATE_REPORT: MessageParamsScheduleRunLateReport;
  SHIFT_CHANGED: MessageParamsShiftChanged;
  SHIFT_HANDOVER: MessageParamsShiftHandover;
  SHIFT_SUBSTITUTED: MessageParamsShiftSubstituted;
  SHIFT_SUBSTITUTE_FAILED: MessageParamsShiftSubstituteFailed;
  SHIFT_SUBSTITUTE_NONE: MessageParamsShiftSubstituteNone;
  SHIFT_SENT_HOME: MessageParamsShiftSentHome;
  SHIFT_CHARGE_STARTED: MessageParamsShiftChargeStarted;
  SHIFT_RESTING: MessageParamsShiftResting;
  SHIFT_SOURCE_STILL_MOVING: MessageParamsShiftSourceStillMoving;
  SIM_EVENT_INJECTED: MessageParamsSimEventInjected;
  SIM_EVENT_LINK_RESTORED: MessageParamsSimEventLinkRestored;
  SIM_EVENT_FORCE_EXPIRED: MessageParamsSimEventForceExpired;
  SIM_ROBOT_START_STALE: MessageParamsSimRobotStartStale;
  SIM_ROBOT_START_REJECTED: MessageParamsSimRobotStartRejected;
  SIM_ROBOT_REMOVE_STALE: MessageParamsSimRobotRemoveStale;
  SIM_ROBOT_REMOVE_FAILED: MessageParamsSimRobotRemoveFailed;
  SIM_ROBOT_REQUESTED: MessageParamsSimRobotRequested;
  SIM_ROBOT_REGISTERED: MessageParamsSimRobotRegistered;
  SIM_ROBOT_RESUMED: MessageParamsSimRobotResumed;
  SIM_ROBOT_REMOVED: MessageParamsSimRobotRemoved;
  SIM_VITALS_ADJUSTED: MessageParamsSimVitalsAdjusted;
  PHONE_PASS_ISSUED: MessageParamsPhonePassIssued;
  PHONE_PASS_DENIED: MessageParamsPhonePassDenied;
  MISSION_CREATED: MessageParamsMissionCreated;
  MISSION_VERSION_CREATED: MessageParamsMissionVersionCreated;
  MISSION_ARCHIVED: MessageParamsMissionArchived;
  SCENARIO_CREATED: MessageParamsScenarioCreated;
  SCENARIO_VERSION_CREATED: MessageParamsScenarioVersionCreated;
  SCENARIO_ARCHIVED: MessageParamsScenarioArchived;
  APPROVAL_REQUESTED: MessageParamsApprovalRequested;
  APPROVAL_CANCELED: MessageParamsApprovalCanceled;
  APPROVAL_STALE: MessageParamsApprovalStale;
  SITE_CREATED: MessageParamsSiteCreated;
  SITE_UPDATED: MessageParamsSiteUpdated;
  SITE_DELETED: MessageParamsSiteDeleted;
  BUILDING_CREATED: MessageParamsBuildingCreated;
  BUILDING_UPDATED: MessageParamsBuildingUpdated;
  BUILDING_DELETED: MessageParamsBuildingDeleted;
  FLOOR_CREATED: MessageParamsFloorCreated;
  FLOOR_UPDATED: MessageParamsFloorUpdated;
  FLOOR_DELETED: MessageParamsFloorDeleted;
  MAP_VERSION_ROLLED_BACK: MessageParamsMapVersionRolledBack;
  MAP_VERSION_APPROVED: MessageParamsMapVersionApproved;
  MAP_VERSION_UPDATED: MessageParamsMapVersionUpdated;
  MAP_VERSION_MODEL_ATTACHED: MessageParamsMapVersionModelAttached;
  LOGIN: MessageParamsLogin;
  LOGIN_FAILED: MessageParamsLoginFailed;
  LOGOUT: MessageParamsLogout;
  TOKEN_REFRESHED: MessageParamsTokenRefreshed;
  SESSION_REVOKED: MessageParamsSessionRevoked;
  PASSWORD_CHANGE_FAILED: MessageParamsPasswordChangeFailed;
  PASSWORD_CHANGED: MessageParamsPasswordChanged;
  LOGIN_RATE_LIMITED: MessageParamsLoginRateLimited;
  PASSWORD_CHANGE_RATE_LIMITED: MessageParamsPasswordChangeRateLimited;
  USER_CREATED: MessageParamsUserCreated;
  USER_UPDATED: MessageParamsUserUpdated;
  USER_ARCHIVED: MessageParamsUserArchived;
  ORG_SETTINGS_UPDATED: MessageParamsOrgSettingsUpdated;
  ROBOT_CREATED: MessageParamsRobotCreated;
  ROBOT_UPDATED: MessageParamsRobotUpdated;
  ROBOT_ARCHIVED: MessageParamsRobotArchived;
  ROBOT_RESTORED: MessageParamsRobotRestored;
  AGENT_TOKEN_ROTATED: MessageParamsAgentTokenRotated;
  TAKE: MessageParamsTake;
  RELEASE: MessageParamsRelease;
  REQUEST: MessageParamsRequest;
  ACCEPT: MessageParamsAccept;
  DECLINE: MessageParamsDecline;
  TIMEOUT: MessageParamsTimeout;
  EXPIRE: MessageParamsExpire;
  LEASE_PERIOD_END: MessageParamsLeasePeriodEnd;
  LEASE_OWNER_CHANGED: MessageParamsLeaseOwnerChanged;
  RUN_TAKE: MessageParamsRunTake;
  RUN_PAUSE_TAKEOVER: MessageParamsRunPauseTakeover;
  RUN_HANDBACK: MessageParamsRunHandback;
  GIVE_OFFER: MessageParamsGiveOffer;
  GIVE_ACCEPTED: MessageParamsGiveAccepted;
  GIVE_DECLINED: MessageParamsGiveDeclined;
  GIVE_TIMEOUT: MessageParamsGiveTimeout;
  GIVE_CANCELED: MessageParamsGiveCanceled;
  RUN_HANDOVER: MessageParamsRunHandover;
  RUN_HANDOVER_RECEIVED: MessageParamsRunHandoverReceived;
  RUN_HANDOVER_FAILED: MessageParamsRunHandoverFailed;
  STOP: MessageParamsStop;
  STOP_CONFIRM_FAILED: MessageParamsStopConfirmFailed;
  AUDIT_DROPPED: MessageParamsAuditDropped;
  AUDIT_QUARANTINED: MessageParamsAuditQuarantined;
  HISTORY_STORAGE_BLOCKED: MessageParamsHistoryStorageBlocked;
  AGENT_HISTORY_STORAGE_BLOCKED: MessageParamsAgentHistoryStorageBlocked;
  AGENT_INVENTORY_FAILED: MessageParamsAgentInventoryFailed;
  AGENT_INVALID_HELLO: MessageParamsAgentInvalidHello;
  AGENT_CONNECTED: MessageParamsAgentConnected;
  AGENT_RELINK_KEPT: MessageParamsAgentRelinkKept;
  AGENT_DISCONNECTED: MessageParamsAgentDisconnected;
  AGENT_PROTOCOL_MISMATCH: MessageParamsAgentProtocolMismatch;
  AGENT_INVALID_FRAME: MessageParamsAgentInvalidFrame;
  AGENT_BACKLOG_OVERFLOW: MessageParamsAgentBacklogOverflow;
  AGENT_EVENT: MessageParamsAgentEvent;
  LEASE_MISMATCH: MessageParamsLeaseMismatch;
  LEASE_REQUEST_STALE: MessageParamsLeaseRequestStale;
  LEASE_HELD: MessageParamsLeaseHeld;
  LEASE_REQUEST_COOLDOWN: MessageParamsLeaseRequestCooldown;
  LEASE_FREE: MessageParamsLeaseFree;
  LEASE_REQUEST_PENDING: MessageParamsLeaseRequestPending;
  LEASE_REQUEST_REQUIRED: MessageParamsLeaseRequestRequired;
  LEASE_NOT_APPROVER: MessageParamsLeaseNotApprover;
  LEASE_NO_APPROVER: MessageParamsLeaseNoApprover;
  LEASE_ADMIN_ONLY: MessageParamsLeaseAdminOnly;
  LEASE_NOT_RECALLED: MessageParamsLeaseNotRecalled;
  NOT_FOUND: MessageParamsNotFound;
  POLICY_STALE: MessageParamsPolicyStale;
  ROBOT_ARCHIVE_BUSY: MessageParamsRobotArchiveBusy;
  ROBOT_AUTH_PENDING: MessageParamsRobotAuthPending;
  ROBOT_OFFLINE: MessageParamsRobotOffline;
  SERVER_BUSY: MessageParamsServerBusy;
  SUBSCRIPTION_REQUIRED: MessageParamsSubscriptionRequired;
  CMD_SEQ: MessageParamsCmdSeq;
  CMD_RATE_LIMIT: MessageParamsCmdRateLimit;
  CMD_DROPPED: MessageParamsCmdDropped;
  SERVER_DRIVE_COMMAND: MessageParamsServerDriveCommand;
  INPUT_SOURCE_DISABLED: MessageParamsInputSourceDisabled;
  STOP_GEN_MISMATCH: MessageParamsStopGenMismatch;
  SERVER_LINK_LOST: MessageParamsServerLinkLost;
  LINK_LOSS_TIMEOUT: MessageParamsLinkLossTimeout;
  EXECUTOR_STALLED: MessageParamsExecutorStalled;
  PROTOCOL_MISMATCH: MessageParamsProtocolMismatch;
  TRANSPORT_BACKPRESSURE: MessageParamsTransportBackpressure;
  STOP_GEN_EXHAUSTED: MessageParamsStopGenExhausted;
  LEASE_INVALID: MessageParamsLeaseInvalid;
  BRIDGE_STATE_INVALID: MessageParamsBridgeStateInvalid;
  LINK_BUFFER_DROPPED: MessageParamsLinkBufferDropped;
  SERVER_CLOSED: MessageParamsServerClosed;
  SERVER_RETRY: MessageParamsServerRetry;
  RUN_SENSOR_LOG_RECORDED: MessageParamsRunSensorLogRecorded;
  RUN_CONFIRMATION_REQUESTED: MessageParamsRunConfirmationRequested;
  RUN_GAS_ALERT: MessageParamsRunGasAlert;
  RUN_CONFIRMATION_ANSWERED: MessageParamsRunConfirmationAnswered;
  RUN_CONFIRMATION_UNANSWERED: MessageParamsRunConfirmationUnanswered;
  RUN_SERVER_CMD_IGNORED: MessageParamsRunServerCmdIgnored;
  VOICE_COMMAND: MessageParamsVoiceCommand;
  VOICE_SOURCE: MessageParamsVoiceSource;
  RUN_COMPLETED: MessageParamsRunCompleted;
  RUN_FAILED: MessageParamsRunFailed;
  ROUTE_DEVIATION: MessageParamsRouteDeviation;
  LINK_LOST: MessageParamsLinkLost;
  OPERATOR_DISCONNECTED: MessageParamsOperatorDisconnected;
  LEASE_HANDOVER: MessageParamsLeaseHandover;
  STOP_PRESSED: MessageParamsStopPressed;
  APPROVAL_DECIDED: MessageParamsApprovalDecided;
  EMERGENCY_RUN: MessageParamsEmergencyRun;
  BATTERY_LOW: MessageParamsBatteryLow;
  SIM_JOINT_HOT: MessageParamsSimJointHot;
  SIM_ROUTE_CONFLICT: MessageParamsSimRouteConflict;
  SCENARIO_VERSION_AUTO_MAP: MessageParamsScenarioVersionAutoMap;
  APPROVAL_STALE_ASSIGNMENT: MessageParamsApprovalStaleAssignment;
  ROBOT_DISCONNECTED_SIM: MessageParamsRobotDisconnectedSim;
  RUN_HANDBACK_AUTO: MessageParamsRunHandbackAuto;
  RUN_HANDBACK_PERIOD_END: MessageParamsRunHandbackPeriodEnd;
  APPROVAL_LEASE_AUTO: MessageParamsApprovalLeaseAuto;
  SIM_PAIR_REPAIRED: MessageParamsSimPairRepaired;
  SIM_MAP_REGISTERED: MessageParamsSimMapRegistered;
  SIM_MODEL_REJECTED: MessageParamsSimModelRejected;
  SIM_MODEL_REJECTED_DETACHED: MessageParamsSimModelRejectedDetached;
  SIM_LOW_BATTERY_RETURN: MessageParamsSimLowBatteryReturn;
  SIM_LOW_BATTERY_HANDOVER: MessageParamsSimLowBatteryHandover;
  LOW_BATTERY_RETURN_REQUIRED: MessageParamsLowBatteryReturnRequired;
  LOW_BATTERY_HANDOVER_WAITING: MessageParamsLowBatteryHandoverWaiting;
  SIM_LOW_BATTERY_HANDOVER_STARTED: MessageParamsSimLowBatteryHandoverStarted;
  SIM_LOW_BATTERY_HANDOVER_FAILED: MessageParamsSimLowBatteryHandoverFailed;
  STOP_LATCHED: MessageParamsStopLatched;
  NOTICE_DEMO_TEMP_CAUTION: MessageParamsNoticeDemoTempCaution;
  NOTICE_DEMO_TEMP_WARNING: MessageParamsNoticeDemoTempWarning;
  NOTICE_DEMO_PERSON_STOP: MessageParamsNoticeDemoPersonStop;
  NOTICE_JOINT_TEMP_SPIKE: MessageParamsNoticeJointTempSpike;
  NOTICE_JOINT_TEMP_OUTLIER: MessageParamsNoticeJointTempOutlier;
  NOTICE_STOP_REQUESTED: MessageParamsNoticeStopRequested;
  NOTICE_STOP_CONFIRMED: MessageParamsNoticeStopConfirmed;
  NOTICE_STOP_LATCHED: MessageParamsNoticeStopLatched;
  NOTICE_APPROVAL_REQUESTED: MessageParamsNoticeApprovalRequested;
  NOTICE_APPROVAL_DECIDED: MessageParamsNoticeApprovalDecided;
  NOTICE_APPROVAL_CANCELED: MessageParamsNoticeApprovalCanceled;
  NOTICE_APPROVAL_STALE: MessageParamsNoticeApprovalStale;
  NOTICE_ASSIGNMENT_STALE: MessageParamsNoticeAssignmentStale;
  NOTICE_LEASE_REQUESTED: MessageParamsNoticeLeaseRequested;
  NOTICE_LEASE_PERIOD_END: MessageParamsNoticeLeasePeriodEnd;
  NOTICE_LEASE_OWNER_CHANGED: MessageParamsNoticeLeaseOwnerChanged;
  NOTICE_LINK_LOST: MessageParamsNoticeLinkLost;
  NOTICE_BATTERY_LOW: MessageParamsNoticeBatteryLow;
  NOTICE_ROUTE_DEVIATION: MessageParamsNoticeRouteDeviation;
  NOTICE_RUN_FAILED: MessageParamsNoticeRunFailed;
  NOTICE_RUN_COMPLETED: MessageParamsNoticeRunCompleted;
  NOTICE_ROBOT_FALL_OBSERVED: MessageParamsNoticeRobotFallObserved;
}

export interface MessageParamsClipExpireRefused {
  time: string;
  count: number | null;
  count_text: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsClipExpired {
  time: string;
  count: number | null;
  count_text: string | null;
  robot: string | null;
}

export interface MessageParamsCmdDropped {
  time: string;
  robot: string | null;
}

export interface MessageParamsCmdRateLimit {
  time: string;
  robot: string | null;
}

export interface MessageParamsCmdSeq {
  time: string;
  robot: string | null;
}

export interface MessageParamsDecline {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsDemoPersonStop {
  time: string;
  robot: string | null;
}

export interface MessageParamsDemoTempCaution {
  time: string;
  robot: string | null;
  temperature: number | null;
  temperature_text: string | null;
}

export interface MessageParamsDemoTempWarning {
  time: string;
  robot: string | null;
  temperature: number | null;
  temperature_text: string | null;
}

export interface MessageParamsEmergencyRun {
  time: string;
  person: string | null;
  reason: string | null;
  scenario: string | null;
}

export interface MessageParamsExecutorStalled {
  time: string;
  robot: string | null;
}

export interface MessageParamsExpire {
  time: string;
  robot: string | null;
}

export interface MessageParamsFactoryUnsupported {
  time: string;
  robot: string | null;
}

export interface MessageParamsFieldApprovalExpired {
  time: string;
  robot: string | null;
}

export interface MessageParamsFieldApprovalGranted {
  time: string;
  robot: string | null;
}

export interface MessageParamsFieldApprovalRequired {
  time: string;
  robot: string | null;
}

export interface MessageParamsFieldApprovalRevoked {
  time: string;
  robot: string | null;
}

export interface MessageParamsFloorCreated {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsFloorDeleted {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsFloorPurged {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsFloorRestored {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsFloorUpdated {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsGaitChanged {
  time: string;
  person: string | null;
  robot: string | null;
  action: string | null;
}

export interface MessageParamsGaitLatched {
  time: string;
  robot: string | null;
}

export interface MessageParamsGaitMoving {
  time: string;
  robot: string | null;
}

export interface MessageParamsGaitNotAllowed {
  time: string;
  robot: string | null;
}

export interface MessageParamsGaitUnsupported {
  time: string;
  robot: string | null;
}

export interface MessageParamsGiveAccepted {
  time: string;
  other: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsGiveCanceled {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsGiveDeclined {
  time: string;
  other: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsGiveOffer {
  time: string;
  other: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsGiveTimeout {
  time: string;
  other: string | null;
  robot: string | null;
}

export interface MessageParamsGo2Action {
  time: string;
  action: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsGo2Gait {
  time: string;
  action: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsGoalLatched {
  time: string;
  robot: string | null;
}

export interface MessageParamsGoalMapMismatch {
  time: string;
  robot: string | null;
}

export interface MessageParamsGoalNotAllowed {
  time: string;
  robot: string | null;
}

export interface MessageParamsHistoryStorageBlocked {
  time: string;
  robot: string | null;
}

export interface MessageParamsInputSourceDisabled {
  time: string;
  robot: string | null;
}

export interface MessageParamsJointHeatGuardDown {
  time: string;
  robot: string | null;
  temperature: number | null;
  temperature_text: string | null;
}

export interface MessageParamsJointTempOutlier {
  time: string;
  robot: string | null;
  joint: string | null;
  temperature: number | null;
  temperature_text: string | null;
  delta: number | null;
  delta_text: string | null;
}

export interface MessageParamsJointTempSpike {
  time: string;
  robot: string | null;
  joint: string | null;
  seconds: number | null;
  seconds_text: string | null;
  delta: number | null;
  delta_text: string | null;
  temperature: number | null;
  temperature_text: string | null;
}

export interface MessageParamsLeaseAdminOnly {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseFree {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseHandover {
  time: string;
  other: string | null;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsLeaseHeld {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseInvalid {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseMismatch {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseNoApprover {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseNotApprover {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseNotRecalled {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseOwnerChanged {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsLeasePeriodEnd {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseRequestCooldown {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseRequestPending {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseRequestRequired {
  time: string;
  robot: string | null;
}

export interface MessageParamsLeaseRequestStale {
  time: string;
  robot: string | null;
}

export interface MessageParamsLinkBufferDropped {
  time: string;
  count: number | null;
  count_text: string | null;
  robot: string | null;
}

export interface MessageParamsLinkLossTimeout {
  time: string;
  robot: string | null;
}

export interface MessageParamsLinkLost {
  time: string;
  robot: string | null;
  status: string | null;
}

export interface MessageParamsLogin {
  time: string;
  person: string | null;
}

export interface MessageParamsLoginFailed {
  time: string;
}

export interface MessageParamsLoginRateLimited {
  time: string;
  count: number | null;
  count_text: string | null;
}

export interface MessageParamsLogout {
  time: string;
  person: string | null;
}

export interface MessageParamsLowBatteryHandoverWaiting {
  time: string;
  robot: string | null;
}

export interface MessageParamsLowBatteryReturnRequired {
  time: string;
  robot: string | null;
}

export interface MessageParamsLowlevelUnsupported {
  time: string;
  robot: string | null;
}

export interface MessageParamsMapVersionApproved {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
}

export interface MessageParamsMapVersionModelAttached {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
}

export interface MessageParamsMapVersionRolledBack {
  time: string;
  copied_from_number: number | null;
  copied_from_number_text: string | null;
  number: number | null;
  number_text: string | null;
  person: string | null;
  reason: string | null;
}

export interface MessageParamsMapVersionUpdated {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
}

export interface MessageParamsMissionArchived {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsMissionCreated {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  place: string | null;
}

export interface MessageParamsMissionVersionCreated {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  place: string | null;
}

export interface MessageParamsModeChanged {
  time: string;
  robot: string | null;
  action: string | null;
}

export interface MessageParamsNotFound {
  time: string;
  robot: string | null;
}

export interface MessageParamsNoticeApprovalCanceled {
}

export interface MessageParamsNoticeApprovalDecided {
}

export interface MessageParamsNoticeApprovalRequested {
}

export interface MessageParamsNoticeApprovalStale {
}

export interface MessageParamsNoticeAssignmentStale {
}

export interface MessageParamsNoticeBatteryLow {
}

export interface MessageParamsNoticeDemoPersonStop {
}

export interface MessageParamsNoticeDemoTempCaution {
}

export interface MessageParamsNoticeDemoTempWarning {
}

export interface MessageParamsNoticeJointTempOutlier {
}

export interface MessageParamsNoticeJointTempSpike {
}

export interface MessageParamsNoticeLeaseOwnerChanged {
}

export interface MessageParamsNoticeLeasePeriodEnd {
}

export interface MessageParamsNoticeLeaseRequested {
}

export interface MessageParamsNoticeLinkLost {
}

export interface MessageParamsNoticeRobotFallObserved {
}

export interface MessageParamsNoticeRouteDeviation {
}

export interface MessageParamsNoticeRunCompleted {
}

export interface MessageParamsNoticeRunFailed {
}

export interface MessageParamsNoticeStopConfirmed {
}

export interface MessageParamsNoticeStopLatched {
}

export interface MessageParamsNoticeStopRequested {
}

export interface MessageParamsOperatorDisconnected {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsOrgSettingsUpdated {
  time: string;
  person: string | null;
}

export interface MessageParamsPasswordChangeFailed {
  time: string;
}

export interface MessageParamsPasswordChangeRateLimited {
  time: string;
  count: number | null;
  count_text: string | null;
}

export interface MessageParamsPasswordChanged {
  time: string;
}

export interface MessageParamsPhonePassDenied {
  time: string;
}

export interface MessageParamsPhonePassIssued {
  time: string;
  person: string | null;
}

export interface MessageParamsPhotoStoreFailed {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsPhotoStored {
  time: string;
  robot: string | null;
}

export interface MessageParamsPolicyStale {
  time: string;
  robot: string | null;
}

export interface MessageParamsPostureMoving {
  time: string;
  robot: string | null;
}

export interface MessageParamsPostureNotAllowed {
  time: string;
  robot: string | null;
}

export interface MessageParamsPrecheckSkipped {
  time: string;
  person: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsProtocolMismatch {
  time: string;
  robot: string | null;
}

export interface MessageParamsRecordMarked {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRelease {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRemoteControlChanged {
  time: string;
  robot: string | null;
}

export interface MessageParamsRemoteHeld {
  time: string;
  robot: string | null;
}

export interface MessageParamsRequest {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRobotArchiveBusy {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotArchived {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRobotAuthPending {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotCreated {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRobotDisconnected {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotDisconnectedSim {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotFallObserved {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotFallRecovered {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotOffline {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotReconnected {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRobotRepaired {
  time: string;
  robot: string | null;
}

export interface MessageParamsRobotRestored {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRobotUpdated {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRouteDeviation {
  time: string;
  distance: number | null;
  distance_text: string | null;
  robot: string | null;
}

export interface MessageParamsRunActive {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunAssignmentInvalid {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunCompleted {
  time: string;
  minutes: number | null;
  minutes_text: string | null;
  points: number | null;
  points_text: string | null;
  robot: string | null;
  scenario: string | null;
}

export interface MessageParamsRunConfirmationAnswered {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRunConfirmationRequested {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunConfirmationUnanswered {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunFailed {
  time: string;
  reason: string | null;
  robot: string | null;
  scenario: string | null;
  step: number | null;
  step_text: string | null;
}

export interface MessageParamsRunGasAlert {
  time: string;
  robot: string | null;
  reason: string | null;
}

export interface MessageParamsRunHandback {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRunHandbackAuto {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunHandbackPeriodEnd {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunHandover {
  time: string;
  person: string | null;
  points: number | null;
  points_text: string | null;
  robot: string | null;
  scenario: string | null;
}

export interface MessageParamsRunHandoverFailed {
  time: string;
  reason: string | null;
  robot: string | null;
  scenario: string | null;
}

export interface MessageParamsRunHandoverReceived {
  time: string;
  points: number | null;
  points_text: string | null;
  robot: string | null;
  scenario: string | null;
}

export interface MessageParamsRunMoving {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunNotAllowed {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunPauseRequested {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRunPauseTakeover {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsRunSensorLogRecorded {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunServerCmdIgnored {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunStopped {
  time: string;
  robot: string | null;
}

export interface MessageParamsRunTake {
  time: string;
  robot: string | null;
}

export interface MessageParamsScenarioArchived {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsScenarioCreated {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  place: string | null;
}

export interface MessageParamsScenarioPurged {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsScenarioRestored {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsScenarioVersionAutoMap {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  place: string | null;
}

export interface MessageParamsScenarioVersionCreated {
  time: string;
  number: number | null;
  number_text: string | null;
  person: string | null;
  place: string | null;
}

export interface MessageParamsScheduleBatterySwapNext {
  time: string;
  robot: string | null;
}

export interface MessageParamsScheduleDutySlotCreated {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsSchedulePreUnlock {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunDone {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunDuplicate {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunDuplicateBusy {
  time: string;
  person: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunFailed {
  time: string;
  person: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunLateReport {
  time: string;
  person: string | null;
  reason: string | null;
}

export interface MessageParamsScheduleRunMissed {
  time: string;
  person: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunSkipped {
  time: string;
  person: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleRunStarted {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleSlotCreated {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleSlotDeleted {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsScheduleSlotUpdated {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsSensorLogStored {
  time: string;
  robot: string | null;
  action: string | null;
}

export interface MessageParamsServerBusy {
  time: string;
  robot: string | null;
}

export interface MessageParamsServerClosed {
  time: string;
  robot: string | null;
}

export interface MessageParamsServerDriveCommand {
  time: string;
  robot: string | null;
}

export interface MessageParamsServerLinkLost {
  time: string;
  robot: string | null;
}

export interface MessageParamsServerRetry {
  time: string;
  robot: string | null;
}

export interface MessageParamsSessionRevoked {
  time: string;
}

export interface MessageParamsShiftChanged {
  time: string;
  action: string | null;
  count: number | null;
  count_text: string | null;
}

export interface MessageParamsShiftChargeStarted {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsShiftHandover {
  time: string;
  action: string | null;
  count: number | null;
  count_text: string | null;
  minutes: number | null;
  minutes_text: string | null;
}

export interface MessageParamsShiftResting {
  time: string;
  minutes: number | null;
  minutes_text: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsShiftSentHome {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsShiftSourceStillMoving {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsShiftSubstituteFailed {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsShiftSubstituteNone {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsShiftSubstituted {
  time: string;
  action: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsSimActionUnsupported {
  time: string;
  robot: string | null;
}

export interface MessageParamsSimEventForceExpired {
  time: string;
  action: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsSimEventInjected {
  time: string;
  action: string | null;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsSimEventLinkRestored {
  time: string;
  robot: string | null;
  seconds: number | null;
  seconds_text: string | null;
}

export interface MessageParamsSimJointHot {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsSimLowBatteryHandover {
}

export interface MessageParamsSimLowBatteryHandoverFailed {
  time: string;
  reason: string | null;
  robot: string | null;
}

export interface MessageParamsSimLowBatteryHandoverStarted {
  time: string;
}

export interface MessageParamsSimLowBatteryReturn {
}

export interface MessageParamsSimMapRegistered {
}

export interface MessageParamsSimModelRejected {
}

export interface MessageParamsSimModelRejectedDetached {
}

export interface MessageParamsSimPairRepaired {
}

export interface MessageParamsSimRobotRegistered {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotRemoveFailed {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotRemoveStale {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotRemoved {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotRequested {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotResumed {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotStartRejected {
  time: string;
  person: string | null;
}

export interface MessageParamsSimRobotStartStale {
  time: string;
  compensation: "NOT_CREATED" | "REMOVED_OR_ABSENT" | null;
  person: string | null;
}

export interface MessageParamsSimRouteConflict {
  time: string;
  distance: number | null;
  distance_text: string | null;
  robot: string | null;
}

export interface MessageParamsSimVitalsAdjusted {
  time: string;
  robot: string | null;
}

export interface MessageParamsSiteCreated {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsSiteDeleted {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsSitePurged {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsSiteRestored {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsSiteUpdated {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsStop {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsStopConfirmFailed {
  time: string;
  robot: string | null;
}

export interface MessageParamsStopGenExhausted {
  time: string;
  robot: string | null;
}

export interface MessageParamsStopGenMismatch {
  time: string;
  robot: string | null;
}

export interface MessageParamsStopLatched {
  robot: string | null;
  actor: string | null;
}

export interface MessageParamsStopPressed {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsStopRequestAcknowledged {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsStopRequestConfirmed {
  time: string;
  robot: string | null;
}

export interface MessageParamsStopRequestReceived {
  time: string;
  robot: string | null;
}

export interface MessageParamsStopRequested {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsSubscriptionRequired {
  time: string;
  robot: string | null;
}

export interface MessageParamsTake {
  time: string;
  person: string | null;
  robot: string | null;
}

export interface MessageParamsTerrainArchived {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsTerrainRestored {
  time: string;
  person: string | null;
  place: string | null;
}

export interface MessageParamsTimeout {
  time: string;
  robot: string | null;
}

export interface MessageParamsTokenRefreshed {
  time: string;
}

export interface MessageParamsTransportBackpressure {
  time: string;
  robot: string | null;
}

export interface MessageParamsUserArchived {
  time: string;
  person: string | null;
}

export interface MessageParamsUserCreated {
  time: string;
  person: string | null;
}

export interface MessageParamsUserUpdated {
  time: string;
  person: string | null;
}

export interface MessageParamsVoiceCommand {
  time: string;
  robot: string | null;
  reason: string | null;
}

export interface MessageParamsVoiceSource {
  time: string;
  robot: string | null;
  reason: string | null;
}

export interface Mission {
  name: string;
  steps: MissionStep[];
  id: string;
  number: number;
  latest_version: number;
  version: number;
  required_devices: string[];
  created_by: string;
  created_at: string;
  version_created_by: string;
  version_created_at: string;
  archived_at: string | null;
}

export interface MissionHandover {
  handover_id: string;
  from_robot_id: string;
  to_robot_id: string;
  from_run_id: string;
  to_run_id: string;
  scenario_id: string;
  scenario_version: number;
  scenario_name: string;
  start_idx: number;
  points: number;
  /** 받는 로봇이 실기면 true (MS51 · 팀장 12/02 04:43): 서버는 받는 로봇을 움직이지 않고 사람이 POST .../mission/handover/{handover_id}/start 를 누를 때까지 기다린다 (상태 WAITING_START, 넘긴 로봇은 PAUSED 인 채 사람이 쥠). 시뮬 · 데모 로봇이 받으면 지금처럼 바로 시작하고 이 칸은 오지 않는다. */
  wait_start?: boolean;
}

export interface MissionHandoverRequest {
  to_robot_id: string;
  lease_id: string;
}

export interface MissionHandoverStart {
  lease_id: string;
}

export interface MissionHandoverStatus {
  handover_id: string;
  from_robot_id: string;
  to_robot_id: string;
  from_run_id: string;
  to_run_id: string;
  scenario_id: string;
  scenario_version: number;
  scenario_name: string;
  start_idx: number;
  points: number;
  /** 받는 로봇이 실기면 true (MS51 · 팀장 12/02 04:43): 서버는 받는 로봇을 움직이지 않고 사람이 POST .../mission/handover/{handover_id}/start 를 누를 때까지 기다린다 (상태 WAITING_START, 넘긴 로봇은 PAUSED 인 채 사람이 쥠). 시뮬 · 데모 로봇이 받으면 지금처럼 바로 시작하고 이 칸은 오지 않는다. */
  wait_start?: boolean;
  state: "WAITING_START" | "PENDING" | "DONE" | "FAILED";
  return_code: string | null;
  reason: string | null;
}

export interface MissionList {
  items: Mission[];
  next_cursor: string | null;
}

export interface MissionReportList {
  items: MissionReportRecord[];
}

export interface MissionReportRecord {
  id: string;
  kind: "REHEARSAL" | "ACTUAL";
  day: string;
  floor_id: string | null;
  run_id: string | null;
  made_by: string;
  made_at: string;
  body: Record<string, JsonValue>;
}

export interface MissionReportWrite {
  id: string;
  kind: "REHEARSAL" | "ACTUAL";
  day: string;
  floor_id: string | null;
  run_id: string | null;
  body: Record<string, JsonValue>;
}

export interface MissionStep {
  action: "PHOTO" | "WAIT" | "OPERATOR_CONFIRM" | "SENSOR_LOG" | "GAIT_SWITCH" | "GAS_MEASURE";
  params?: Record<string, JsonValue>;
}

export interface MissionWrite {
  name: string;
  steps: MissionStep[];
}

export interface NearbyWifiNetwork {
  ssid: string;
  signal: number;
  locked: boolean;
}

export interface NearbyWifiNetworks {
  items: NearbyWifiNetwork[];
}

export interface Notification {
  id: string;
  event_id: string | null;
  kind: string;
  title: string;
  body: string;
  link: string;
  read_at: string | null;
  created_at: string;
  /** S8: title 의 고정 코드 (NOTICE_*, 값 없음). 0046 이전 행은 null, 그때는 title 을 쓴다. */
  title_code?: string | null;
  /** S8: body 의 고정 코드 (사건 message_code 와 같음). 0046 이전 행은 null. */
  message_code?: string | null;
  /** S8: body 에 들어간 값. 0046 이전 행은 null. */
  message_params?: Record<string, string | number | boolean | null> | null;
}

export interface NotificationList {
  items: Notification[];
  next_cursor: string | null;
  unread_count: number;
}

export interface NotificationsRead {
  ids?: string[];
  all?: true;
}

export interface OperatorCount {
  user_id: string;
  display_name: string;
  robot_count: number;
}

export interface OrgSettings {
  battery_low_pct: number;
  /** 배터리 경고 문턱 %, 기본 10. 주의 (battery_low_pct) 보다 아래만 뜻이 있다. */
  battery_critical_pct?: number;
  run_min_battery_pct: number;
  deviation_m: number;
  lease_request_timeout_s: number;
  link_loss_wait_s: number;
  sim_max_vx?: number;
  sim_min_vx?: number;
  /** 시뮬 옆 상한 0~0.5 m/s, 기본 0.5. 실기 한도와 별개. */
  sim_max_vy?: number;
  /** 시뮬 회전 상한 0~1.2 rad/s, 기본 1.2. 모드 상한 안에서만 적용. */
  sim_max_wz?: number;
  sim_key_vx?: number;
  stick_deadzone?: number;
  sim_runner_vx?: number;
  sim_runner_wz?: number;
  lidar_view_m?: number;
  real_max_vx?: number;
  real_max_vx_back?: number;
  real_max_vy?: number;
  real_max_wz?: number;
  real_no_fast_server_drive?: boolean;
  model_overrides?: Record<string, Record<string, number | boolean>>;
  /** 데모 로봇에 「데모」 표시. 끄면 표시만 숨긴다. */
  show_demo_label?: boolean;
  /** 현장 혼잡 시간. PATCH 는 목록 전체를 바꾼다. 저장한 적 없으면 교대 · 출하 기본값. */
  busy_hours?: BusyHour[];
  /** 현장 네트워크 (Wi-Fi · LTE · 유선). PATCH 는 목록 전체를 바꾼다. 비밀번호 없음. */
  networks?: SiteNetwork[];
  /** 같은 지점을 이 분 안에 다시 점검하면 겹침으로 알린다. */
  dup_inspect_min?: number;
  /** 클립을 보이는 날 수 1~365. 10 분마다 사건 시각이 이보다 오래된 영상을 기록에서 지운 것으로 표시한다 (사건 기록은 남음). 서버 파일은 지우지 않는다 (clip_retention.DELETE_FILES 꺼 둠, 12/02). 값을 저장하지 않은 조직도 기본 30 일로 표시한다 (12/03). */
  clip_retention_days?: number;
  /** 시뮬 기본 보행 정책 (기본 start, 팀장 12/02 기본 운행 모드 START). 시뮬 로봇에 기본 걷기가 없고 임무가 걷기를 비우면 이 값으로 걷는다. 실기 로봇에는 쓰지 않고 START 로 걷는다. */
  sim_default_gait?: "classic" | "sport" | "start" | "ame2";
  voice_reply_output?: "body" | "app";
  /** 최고 관절 온도 주의 단계 시작 °C. 주의 < 경고 < 위험. */
  joint_temp_caution_c?: number;
  /** 최고 관절 온도 경고 단계 시작 °C. */
  joint_temp_warning_c?: number;
  /** 최고 관절 온도 위험 단계 시작 °C. 서버 알림은 아직 주의 · 경고 두 단계만 낸다. */
  joint_temp_danger_c?: number;
  /** 경고 · 위험 알림에 소리. 지금은 값만 두고 소리를 내는 곳은 없다. */
  alert_sound?: boolean;
  /** 관절 온도 급상승 알림 (JOINT_TEMP_SPIKE). */
  joint_temp_spike_alert?: boolean;
  /** 급상승: 창 안 최솟값보다 이 °C 이상 오르면 알림 3~50. */
  joint_temp_spike_c?: number;
  /** 급상승을 보는 창 30~600 초. */
  joint_temp_spike_window_s?: number;
  /** 한 관절만 뜨거움 알림 (JOINT_TEMP_OUTLIER). */
  joint_temp_outlier_alert?: boolean;
  /** 한 관절만: 같은 다리 나머지 둘 중 높은 값보다 이 °C 이상 높으면 알림 5~50. */
  joint_temp_outlier_c?: number;
  /** 웹 키보드 조종 입력 허용. */
  input_keyboard_enabled?: boolean;
  /** 웹 조이스틱 (게임패드) 조종 입력 허용. */
  input_joystick_enabled?: boolean;
  /** 모바일 앱 (폰) 조종 입력 허용. 서버를 지나는 조종만 막는다. */
  input_mobile_enabled?: boolean;
  /** 조 교대 시각 (현장 벽시계 HH:MM, 매일). 첫 시각부터 둘째 시각 전까지가 주간 (DAY 가 근무조), 나머지가 야간. 빈 목록이면 교대하지 않는다. 기본 07:00 · 19:00 (승인 시나리오 SCENARIO-MISSIONS-1202). */
  shift_change_times?: string[];
  /** 교대 시각 전 이 분 동안 교대에 드는 로봇의 새 예약 순찰 시작을 보류하고 (칸 SKIPPED SHIFT_HANDOVER_HOLD), 그 시작에 인계 사건 SHIFT_HANDOVER (나가는 근무조의 배터리 · 도는 임무 남은 지점) 를 남긴다. 0 = 보류 없음. 기본 30. */
  shift_handover_min?: number;
}

export interface OrgSettingsPatch {
  voice_reply_output?: "body" | "app";
  battery_low_pct?: number;
  battery_critical_pct?: number;
  run_min_battery_pct?: number;
  deviation_m?: number;
  lease_request_timeout_s?: number;
  link_loss_wait_s?: number;
  sim_max_vx?: number;
  sim_min_vx?: number;
  sim_max_vy?: number;
  sim_max_wz?: number;
  sim_key_vx?: number;
  stick_deadzone?: number;
  sim_runner_vx?: number;
  sim_runner_wz?: number;
  lidar_view_m?: number;
  real_max_vx?: number;
  real_max_vx_back?: number;
  real_max_vy?: number;
  real_max_wz?: number;
  real_no_fast_server_drive?: boolean;
  model_overrides?: Record<string, Record<string, number | boolean | null>>;
  show_demo_label?: boolean;
  busy_hours?: BusyHour[];
  networks?: SiteNetwork[];
  dup_inspect_min?: number;
  clip_retention_days?: number;
  sim_default_gait?: "classic" | "sport" | "start" | "ame2";
  joint_temp_caution_c?: number;
  joint_temp_warning_c?: number;
  joint_temp_danger_c?: number;
  alert_sound?: boolean;
  joint_temp_spike_alert?: boolean;
  joint_temp_spike_c?: number;
  joint_temp_spike_window_s?: number;
  joint_temp_outlier_alert?: boolean;
  joint_temp_outlier_c?: number;
  input_keyboard_enabled?: boolean;
  input_joystick_enabled?: boolean;
  input_mobile_enabled?: boolean;
  shift_change_times?: string[];
  shift_handover_min?: number;
}

export interface PairingClaim {
  code: string;
}

export interface PairingClaimed {
  pairing_id: string;
  robot_serial: string;
  expires_at: string;
}

export interface PairingConfirm {
  name: string;
  /** 로봇을 둘 층 (같은 조직의 보관되지 않은 층, 없거나 보관된 층이면 404 FLOOR_NOT_FOUND · 시뮬 장소 층이면 422 SIM_MAP_REQUIRES_SIM_ROBOT). 빼면 층을 정하지 않는다 (재연결이면 지금 층 그대로). */
  floor_id?: string | null;
  /** 담당. 빼면 새 로봇은 확인한 사람, 재연결은 지금 담당 그대로. 그와 다른 사람은 총괄만 (운영자는 403 FORBIDDEN), 같은 조직의 활성 운영만 (아니면 400 VALIDATION). RobotPatch.owner_user_id 와 같은 규칙. */
  owner_user_id?: string | null;
}

export interface PairingInstallClaim {
  ticket: string;
  robot_serial: string;
}

export interface PairingLink {
  link_id: string;
  expires_at: string;
  phone: PairingLinkPhone | null;
  networks: NearbyWifiNetwork[] | null;
  ssid: string | null;
  ssid_by: "PC" | "PHONE" | null;
  hotspot: boolean;
  step: "PICK" | "QR";
  offer_id: string | null;
  sealed: PairingSealed | null;
  sealed_expires_at: string | null;
  robot_id: string | null;
  rev: number;
}

export interface PairingLinkCreated {
  link_id: string;
  expires_at: string;
  phone: PairingLinkPhone | null;
  networks: NearbyWifiNetwork[] | null;
  ssid: string | null;
  ssid_by: "PC" | "PHONE" | null;
  hotspot: boolean;
  step: "PICK" | "QR";
  offer_id: string | null;
  sealed: PairingSealed | null;
  sealed_expires_at: string | null;
  robot_id: string | null;
  rev: number;
  code: string;
}

export interface PairingLinkJoin {
  code: string;
}

export interface PairingLinkPhone {
  label: string;
  joined_at: string;
}

export interface PairingLinkUpdate {
  networks: NearbyWifiNetwork[] | null;
  ssid: string | null;
  hotspot: boolean | null;
  offer_id: string | null;
  sealed: PairingSealed | null;
  clear: boolean;
  robot_id: string | null;
}

export interface PairingNetwork {
  ssid: string;
}

export interface PairingOfferClaim {
  code: string;
  robot_serial: string;
}

export interface PairingOfferClaimed {
  pairing_id: string;
  expires_at: string;
  poll_secret: string;
}

export interface PairingOfferRequest {
  network?: PairingNetwork | null;
  robot_id?: string | null;
}

export interface PairingOfferSend {
  code: string;
}

export interface PairingOfferSent {
  delivered: number;
}

export interface PairingOfferStatus {
  offer_id: string;
  state: "WAITING" | "READ" | "PAIRED" | "EXPIRED" | "FAILED";
  expires_at: string;
  robot_serial: string | null;
  pairing_id: string | null;
  robot_id: string | null;
  wifi_stage: "SWITCHING" | "JOINED" | "RETURNED" | null;
  wifi_reason: "NETWORK_NOT_FOUND" | "AUTH_FAILED" | "TIMEOUT" | "SERVER_UNREACHABLE" | "QR_EXPIRED" | "QR_REUSED" | "QR_INVALID" | "WIFI_TOOL_FAILED" | null;
  wifi_only: boolean;
}

export interface PairingOfferWifi {
  code: string;
  stage: "SWITCHING" | "JOINED" | "RETURNED";
  reason?: "NETWORK_NOT_FOUND" | "AUTH_FAILED" | "TIMEOUT" | "SERVER_UNREACHABLE" | "QR_EXPIRED" | "QR_REUSED" | "QR_INVALID" | "WIFI_TOOL_FAILED" | null;
}

export interface PairingOffered {
  offer_id: string;
  code: string;
  expires_at: string;
  setup: PairingSetupQr | null;
}

export interface PairingPaired {
  state: "paired";
  robot_id: string;
  agent_token: string;
  agent_ws_url: string;
}

export interface PairingPoll {
  poll_secret: string;
}

export interface PairingQrWait {
  state: "WAITING";
  left_s: number;
}

export interface PairingSealed {
  by: "PC" | "PHONE";
  nonce: string;
  data: string;
  mac: string;
}

export interface PairingSetupQr {
  v: 1;
  scheme: "foothold-setup:";
  code: string;
  ssid: string;
  wifi_only: true | null;
}

export interface PairingStart {
  model: "unitree_go2";
  robot_serial: string;
}

export interface PairingStarted {
  pairing_id: string;
  code: string;
  expires_at: string;
  poll_secret: string;
}

export interface PairingWaiting {
  state: "waiting" | "consumed";
}

export interface PasswordChange {
  current_password: string;
  new_password: string;
}

export interface Person {
  id: string;
  display_name: string;
}

export interface PhoneCapabilities {
  run_contract: "scenario/1";
  execution?: ExecutionCapabilities;
}

export interface PhoneCmdAck {
  t: "cmd.ack";
  id: string;
  seq: number;
  applied: number[];
  clipped: boolean;
  reason: string | null;
}

export interface PhoneCommand {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "cmd";
  lease_id: string;
  seq: number;
  vx: number;
  vy: number;
  wz: number;
}

export interface PhoneEcho {
  id: string;
  client_time_ms: number;
  agent_time_ms: number;
}

export interface PhoneEnvelope {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
}

export interface PhoneHello {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto: "fh-phone/1";
  t: "hello";
  ticket: string;
  device: string;
  display_name?: string;
}

export interface PhoneLease {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "lease.take" | "lease.request" | "lease.release" | "lease.cancel" | "view";
}

export interface PhoneLeaseRequested {
  t: "lease.requested";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  request_id: string;
  requester: PhoneRequester;
  expires_at: string;
}

export interface PhoneLeaseResult {
  t: "lease.result";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  request_id: string;
  result: "ACCEPTED" | "DECLINED" | "TIMEOUT" | "CANCELED";
  error: string | null;
}

export interface PhoneLimits {
  policy_adapter_id?: string | null;
  requires_forward_motion?: boolean;
  policy_velocity_range?: PhonePolicyVelocityRange | null;
  vx_mode?: "discrete" | "continuous";
  vx_min_moving?: number | null;
  experimental?: ("reverse" | "lateral" | "turn_in_place")[];
  vx_min: number;
  vx_max: number;
  vy_min: number;
  vy_max: number;
  wz_min: number;
  wz_max: number;
  commands: number[][];
}

export interface PhoneMediaChannelCapability {
  available: boolean;
  reason: string;
  token: string | null;
}

export interface PhoneMediaUpdate {
  t: "media.update";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  media: PhoneMediaWelcome | null;
}

export interface PhoneMediaWelcome {
  version: "media/1";
  path: "/phone/media/ws";
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: string | null;
  rgb: PhoneMediaChannelCapability;
  external: PhoneMediaChannelCapability;
  lidar: PhoneMediaChannelCapability;
}

export interface PhonePassRequest {
  device: string;
  purpose: "control" | "view";
  surface?: "phone" | "pc";
  /** 앞 로봇 반납 확인 뒤에만 명시 true */
  switch?: boolean;
}

export interface PhonePassResponse {
  token: string;
  exp: number;
  kid: string;
}

export interface PhonePing {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "ping";
  client_time_ms: number;
}

export interface PhonePolicy {
  name: string;
  version: string;
}

export interface PhonePolicyVelocityRange {
  vx_min_moving: number;
  vx_max: number;
  vy_min: number;
  vy_max: number;
  wz_min: number;
  wz_max: number;
}

export interface PhonePosture {
  z: number | null;
  tilt_deg: number | null;
  fallen: boolean | null;
  body_still: boolean | null;
}

export interface PhoneRelayState {
  robot_info?: Go2RobotInfo | null;
  source: "PHONE";
  battery: Battery | null;
  speed: number | null;
  devices: Device[];
  age_s: number;
  valid_for_s: number;
}

export interface PhoneReply {
  detail?: RunResumeDetail | null;
  holder_type?: "USER" | "RUN" | null;
  holder_name?: string | null;
  t: "reply";
  id: string;
  ok: boolean;
  error: ErrorBody | null;
  lease_id: string | null;
  request_id: string | null;
}

export interface PhoneRequester {
  user_id: string;
  device_id: string;
}

export interface PhoneRespond {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "lease.respond";
  request_id: string;
  accept: boolean;
}

export interface PhoneRevocationItem {
  jtis: string[] | null;
  sub: string | null;
  device: string | null;
  until: number;
}

export interface PhoneRunConfirm {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "run.confirm";
  lease_id: string;
  run_id: string;
  kind: "FLOOR" | "OPERATOR";
  data: Record<string, JsonValue>;
}

export interface PhoneRunControl {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "run.control";
  run_id: string;
  /** return: 복귀 (남은 지점 건너뛰고 끝 자리 · 출발점으로). ScreenRunControl 주석과 같음. */
  op: "pause" | "resume" | "abort" | "return";
  lease_id?: string;
  screen_id?: string;
  /** 같은 화면 재개의 비밀 증명. 에이전트는 해시만 보관하고 재바인딩 때 회전한다. */
  resume_token?: string;
  /** 재개할 지점 순번 (ScreenRunControl.resume_from 과 같음). resume 때만. */
  resume_from?: number;
}

export interface PhoneRunStart {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "run.start";
  lease_id: string;
  run_id: string;
  screen_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  /** 시뮬은 생략, 실기는 필수. 인증된 simulation으로 실행기가 판정한다. */
  assignment_id?: string;
}

export interface PhoneRunStartV2 {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "run.start.v2";
  run_contract: "scenario/2";
  execution_capability_revision: number;
  lease_id: string;
  run_id: string;
  screen_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  assignment_id?: string;
}

export interface PhoneRunUpdate {
  run_id: string;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED";
  step: number;
  progress: Progress;
  wait_reason: "LINK_LOST" | "STOPPED_BY_USER" | "RECORDING_UNAVAILABLE" | "SIM_SELF_STOP" | null;
  fail_code: string | null;
  /** 남은 경로 거리 (m). 서버가 화면 상태 (ScreenState.run) 에 싣는다. 에이전트 · 서버에 계획 경로 점이 없어 지금 위치 → 다음 경유점 (progress.done 번째) → … → 끝 경유점 꺾은선 길이다 (장애물을 돌아가는 실제 길보다 짧을 수 있다). 끝난 뒤 돌아가기 (finish) 는 넣지 않는다. COMPLETED 는 0. 위치를 모르거나 다른 층 · 지도판이거나 경로 · 진행이 어긋나거나 FAILED · CANCELED 면 null. 에이전트가 보낸 값은 쓰지 않는다. */
  remaining_m?: number | null;
  returning?: boolean | null;
  t: "run.update";
}

export interface PhoneState {
  qr_wait?: PairingQrWait | null;
  remote_held?: boolean;
  response_health?: RobotResponseHealth | null;
  policy_map?: StartMapState | null;
  posture: PhonePosture;
  posture_result?: PostureResult | null;
  gait?: GaitState | null;
  metrics?: LiveMetrics | null;
  gait_result?: GaitResult | null;
  run_result?: RunCommandResult | null;
  action_result?: ActionResult | null;
  robot_info?: Go2RobotInfo | null;
  control?: "FACTORY" | "LOWLEVEL" | null;
  controller: string | null;
  controller_device: string | null;
  controller_connected: boolean;
  controller_since?: string | null;
  reported_run?: RunSnapshot | null;
  t: "state";
  pose: AgentPose;
  speed: number | null;
  battery: AgentBattery;
  latched: boolean;
  /** 지금 잠금을 처음 건 원인 이름(lock_log). 풀렸으면 null. 보고만 하며 서버가 latch_reason 으로 바꾼다. */
  latch_cause?: string | null;
  safety_reason?: "OUTPUT_STALLED" | "NEED_NEUTRAL" | "INPUT_GAP" | null;
  field_gate?: "OPEN" | "CLOSED" | null;
  /** 현장 관문이 닫힌 지금 까닭 이름 (보고만). 열렸거나 옛 에이전트면 없음. */
  field_gate_cause?: string | null;
  /** Go2 본체 상태 (lowstate) 를 마지막으로 받은 뒤 지난 초 (보고만). 한 번도 못 받았거나 옛 에이전트면 없음. */
  body_age_s?: number | null;
  unlock_refused?: UnlockRefused | null;
  stop_gen: number;
  stop_ref: number;
  applied: number[];
  mode: string;
  devices_changed?: Device[] | null;
  robot_serial?: string | null;
  sensor_age_ms?: number | null;
  run?: RunSnapshot | null;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  lease_id: string | null;
  stop_requested: boolean | null;
  velocity: [number | null, number | null, number | null];
  echo: PhoneEcho | null;
  wall_time_ms: number;
  sim_time_s: number | null;
  sim_wall_delta_s: number | null;
  simulation: boolean;
  holder_type: "USER" | "RUN" | null;
  holder_name: string | null;
}

export interface PhoneStateUpload {
  t: "phone.state";
  robot: string;
  pass_token: string;
  sequence: number;
  observed_at: string;
  robot_serial: string;
  sensor_age_ms: number;
  state: AgentState;
}

export interface PhoneStop {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "stop";
  request_id?: string;
}

export interface PhoneTicketClaims {
  iss: "fh-control";
  aud: "fh-phone/1";
  org: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  sub: string;
  device: string;
  purpose: "control" | "view";
  surface: "phone" | "pc";
  /** 서버 서명 PAUSED 취소 권한만. 생략=false; 조종·해제·재개 권한을 주지 않는다. */
  run_cancel?: boolean;
  iat: number;
  exp: number;
  jti: string;
}

export interface PhoneUnlock {
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto?: "fh-phone/1";
  t: "unlock";
  lease_id: string;
  stop_gen: number;
}

export interface PhoneWelcome {
  media?: PhoneMediaWelcome;
  capabilities?: PhoneCapabilities | null;
  /** 10초·1회용 영상 연결 토큰; 부모 연결에 종속 */
  camera_token: string | null;
  t: "hello";
  id: string;
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  proto: "fh-phone/1";
  limits: PhoneLimits;
  policy: PhonePolicy;
  simulation: boolean;
  ping_interval_ms: 1000;
  link_timeout_ms: 3000;
  lease_timeout_ms: 15000;
}

export interface PhotoParams {
  camera?: "rgb" | "depth";
}

export interface PhotoUploadMetadata {
  org_id: string;
  robot_id: string;
  run_id: string;
  waypoint_idx: number;
  step_idx: number;
  source: "rgb";
  captured_at: string;
  mime: "image/jpeg";
  byte_length: number;
  sha256: string;
  idempotency_key: string;
}

export interface PhotoUploadReceipt {
  org_id: string;
  robot_id: string;
  run_id: string;
  waypoint_idx: number;
  step_idx: number;
  source: "rgb";
  captured_at: string;
  mime: "image/jpeg";
  byte_length: number;
  sha256: string;
  idempotency_key: string;
  photo_id: string;
  stored_at: string;
}

export interface PostureResult {
  request_id: string;
  action: "stand_up" | "stand_down";
  status: "RUNNING" | "SUCCEEDED" | "REJECTED" | "FAILED";
  code: string;
  sdk_code: number | null;
}

export interface PostureState {
  state: "UNKNOWN" | "LYING" | "STANDING" | "TRANSITIONING" | "SITTING";
  mode: number | null;
}

export interface PreviewPoint {
  element: string;
  reachable: boolean;
  reasons: string[];
}

export interface PreviewSegment {
  start: string;
  end: string;
  reachable: boolean;
  reason: string | null;
  connector_id: string | null;
  distance_m: number | null;
  via: ScenarioPoint[];
}

export interface Progress {
  done: number;
  total: number;
}

export interface ProvenAgentScenario {
  id: string;
  number: number;
  waypoints: AgentScenarioWaypoint[];
  finish: ScenarioFinish;
  map_proofs: RunMapProof[];
  charge_target?: ScenarioPoint;
}

export interface ProvenRunStarted {
  run_contract?: "scenario/2";
  execution_capability_revision?: number;
  run_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  user_id: string;
  device_id: string;
  surface: "phone" | "pc" | "server";
  screen_id: string;
  simulation: boolean;
  map_proof: RunMapProof;
}

export interface PushConfig {
  public_key: string | null;
}

export interface PushSubscribe {
  endpoint: string;
  keys: PushSubscriptionKeys;
  expirationTime?: number | null;
}

export interface PushSubscriptionKeys {
  auth: string;
  p256dh: string;
}

export interface PushUnsubscribe {
  endpoint: string;
}

export interface RealRunAuthorization {
  run_id: string;
  assignment_id: string;
  user_id: string;
  screen_id: string;
  lease_id: string;
  battery_min_pct: number;
  max_vx: number;
  max_wz: number;
}

export interface RecordFallFacts {
  floor_name: string | null;
  position_m: [number, number] | null;
  peak_tilt_deg: number | null;
  prior_speed_mps: number | null;
  notification_recipients: string[] | null;
}

export interface RecordMarkRequest {
  severity?: "INFO" | "WARN" | "ERROR";
  note?: string | null;
  /** WARN 만 고를 수 있다. null 이면 규칙 기본값 */
  clip?: boolean | null;
}

export interface RecordMarkResult {
  event: Event;
  /** 영상을 남기지 않는 사건(INFO 등)은 null */
  clip: EventClip | null;
}

export interface RecordMarkSource {
  event_id: string;
  at: string;
}

export interface RecordModeChange {
  stages: RecordModeStage[];
  screen: "web_robot" | "app_robot" | null;
  elapsed_ms: number;
}

export interface RecordModeStage {
  step: "STOPPED" | "SELECTED" | "SAT" | "STOOD";
  at: string;
}

export interface RefreshRequest {
  refresh_token: string;
}

export interface RehearsalBlocker {
  code: "FLOOR_TRANSITION_UNSUPPORTED" | "MAP_PROOF_UNAVAILABLE";
  floor_id?: string;
}

export interface RehearsalSourceMap {
  floor_id: string;
  map_version_id: string;
}

export interface RobotAvailability {
  robot_id: string;
  robot_name: string;
  state: "FREE" | "BUSY" | "CHARGING" | "OFFLINE" | "MAINTENANCE";
  busy_until: string | null;
  busy_slot_id: string | null;
  busy_label: string | null;
  battery_pct: number | null;
  demo: boolean;
  sim: boolean;
  location_label: string | null;
}

export interface RobotAvailabilityList {
  items: RobotAvailability[];
}

export interface RobotCreate {
  name: string;
  owner_user_id?: string | null;
}

export interface RobotCreated {
  robot: RobotSummary;
  agent_token: string;
}

export interface RobotInstallerAvailable {
  platform: "linux" | "windows";
  available: true;
  version: string;
  size: number;
  sha256: string;
  built_at: string;
  commit: string;
  filename: string;
}

export interface RobotInstallerInfo {
  items: (RobotInstallerAvailable | RobotInstallerUnavailable)[];
}

export interface RobotInstallerUnavailable {
  platform: "linux" | "windows";
  available: false;
  reason: "not_built" | "building" | "build_failed" | "disabled" | "build_tools_missing" | "limit_exceeded" | "invalid_artifact" | "not_supported_yet";
}

export interface RobotList {
  items: RobotSummary[];
  next_cursor: string | null;
}

export interface RobotOwnerCandidate {
  user_id: string;
  display_name: string;
}

export interface RobotOwnerCandidateList {
  items: RobotOwnerCandidate[];
  next_cursor: string | null;
}

export interface RobotPatch {
  name?: string;
  /** 담당 바꾸기는 총괄만 (시뮬 · 데모 · 실기 같음, 운영자는 403 FORBIDDEN). 같은 조직의 활성 운영을 지정하며 null은 허용하지 않는다. 시뮬은 띄운 몸만 (쉬는 슬롯 409 SIM_ROBOT_IDLE). */
  owner_user_id?: string | null;
  /** 총괄만, 시뮬 로봇만 바꿀 수 있다. 실기는 409 DEMO_REQUIRES_SIMULATION. */
  demo?: boolean;
  /** 총괄만 바꾼다 (담당 운영자는 403 FORBIDDEN). null = 정하지 않음. */
  equipment_tier?: "STANDARD" | "UPPER" | null;
  /** 운용 조. 총괄만 바꾼다 (담당 운영자는 403 FORBIDDEN). null 은 받지 않는다. */
  shift_group?: "ON_DUTY" | "STANDBY";
  /** 주간 · 야간 조. 총괄만 (403 FORBIDDEN). 시뮬 로봇만 (실기는 409 SHIFT_CREW_REQUIRES_SIMULATION). null = 교대에서 뺌. */
  shift_crew?: "DAY" | "NIGHT" | null;
  /** 로봇 기본 걷기 모드. 총괄 또는 담당. null = 지움. */
  default_gait?: "classic" | "sport" | "start" | "ame2" | null;
  /** 로봇별 속도 상한 m/s, 0 초과 · 시뮬 전진 상한 이하. 시뮬 로봇만 (실기는 409 SPEED_CAP_REQUIRES_SIMULATION: 실기 출력은 정해진 속도 표라 자를 수 없다). 권한은 다른 로봇 설정과 같다. null = 지움 (정책 · 조직 상한 그대로). */
  max_speed_mps?: number | null;
  /** 충전 자리 (복귀가 가는 곳). 권한은 다른 로봇 설정과 같다. null = 지움. */
  charge_pose?: ChargePose | null;
}

export interface RobotResponseHealth {
  slow: boolean;
  timeout_count: number;
  last_timeout_at: string | null;
  last_ms: number | null;
  last_timed_out: boolean;
  median_ms: number | null;
  median_timed_out: boolean;
  sample_count: number;
}

export interface RobotSummary {
  robot_info?: Go2RobotInfo | null;
  /** 실기 로봇 연결 프로그램 (foothold-robot 에이전트) 이 이 서버가 켜진 뒤 마지막 hello 에 알린 판 (B2.3 로봇 설정 「연결」). GET /system/info robots[].agent_version 과 같은 값. 데모 로봇은 hello 가 없으면 서버 데모 자료 (demo_org.DEMO_LINK). 서버가 다시 켜진 뒤 아직 hello 가 없거나, 순수 시뮬 · 전체 보기가 아니면 null. 표시 전용. */
  agent_version?: string | null;
  /** 실기 로봇 연결 프로그램이 마지막으로 연결 (hello) 한 UTC (B2.3 「마지막 연결」). 이 서버가 켜진 뒤 hello 시각, 없으면 저장된 robots.last_seen_at (장치 목록을 마지막으로 저장한 때). 한 번도 연결하지 않았거나 시뮬 · 전체 보기가 아니면 null. 표시 전용. */
  agent_seen_at?: string | null;
  /** 실기 로봇이 마지막으로 붙은 Wi-Fi 이름 (B2.3 「현장 Wi-Fi」). 지금 에이전트는 SSID 를 보내지 않아 실기는 늘 null, 데모 로봇은 서버 데모 자료 (demo_org.DEMO_LINK) (LiveMetrics.link 는 wifi · lte · wired 종류만). 에이전트가 보내기 시작하면 채운다. 표시 전용. */
  last_ssid?: string | null;
  /** 현장 Wi-Fi 신호 세기 (B2 시안 m1 점검 「FACTORY-5G · 신호 좋음」). 실기 에이전트는 아직 보내지 않아 null. 데모 로봇만 서버 데모 자료 (fh_server.demo_org.DEMO_LINK) 로 채운다 (PUBLIC-GAP 12/07 A2). 표시 전용. */
  wifi_signal?: "GOOD" | "FAIR" | "WEAK" | null;
  phone_relay?: PhoneRelayState | null;
  last_state_received_at?: string | null;
  /** 서버가 지금 status 값을 이 연결에서 처음 받은 UTC. 같은 status 동안 그대로, 바뀌면 그 시각. 재연결 뒤에는 새로 센다. state가 신선하지 않거나 가려지면 null. 로봇 시계는 쓰지 않는다. */
  status_since?: string | null;
  /** 정지 잠금을 처음 건 까닭(에이전트 latch_cause 를 서버가 고정 목록으로 바꾼 값). 모르는 이름은 OTHER. 잠기지 않았거나 옛 에이전트·state가 신선하지 않거나 가려지면 null. 표시 전용. */
  latch_reason?: "BOOT" | "USER_STOP" | "FALL" | "LINK_LOST" | "DEVICE_FAULT" | "POLICY" | "LEASE_END" | "OTHER" | null;
  /** ScreenState.field_gate_reason 과 같은 값 (server_drive_blocked 의 FIELD_GATE_CLOSED 까닭). 표시 전용. */
  field_gate_reason?: "BODY_LINK" | "IDENTITY" | "APPROVAL_OFF" | "APPROVAL_EXPIRED" | "APPROVAL_PENDING" | "PREFLIGHT" | "NIC" | "SESSION" | "OTHER" | null;
  state_stale?: boolean | null;
  controller?: Person | null;
  controller_device?: string | null;
  controller_connected?: boolean | null;
  simulation: boolean;
  /** 하루 일과를 계속 도는 시연 로봇. 시뮬 로봇만 true 일 수 있고 실기는 늘 false. */
  demo?: boolean;
  /** 임시 예행 로봇 (팀장 12/03 17:27). 시뮬 보기에서만 쓰고 나가면 지운다. 목록 응답에는 띄운 사람 본인 것만 오고 이 값이 true. */
  rehearsal?: boolean;
  /** 장비 등급 (11/28 15:04). 정하지 않으면 null. */
  equipment_tier?: "STANDARD" | "UPPER" | null;
  /** 운용 조 (12/02). ON_DUTY = 근무조, STANDBY = 대기조. 관제 조 넘기기의 1/2 · 2/2 가 이 값을 따른다. 새 로봇은 ON_DUTY. 예비 인계 때 저절로 바뀌지 않는다. shift_crew 가 있는 시뮬 로봇은 조 교대 시각마다 서버가 바꾼다. */
  shift_group?: "ON_DUTY" | "STANDBY";
  /** 주간 · 야간 조 (12/03). DAY 는 주간 시간에, NIGHT 는 야간 시간에 근무조. 조직 설정 shift_change_times 의 시각에 서버가 shift_group 을 바꾸고 사건 SHIFT_CHANGED 를 남긴다. null = 교대에 들지 않음 (실기는 늘 null 취급). */
  shift_crew?: "DAY" | "NIGHT" | null;
  /** 로봇 기본 걷기 모드 (로봇 설정, 11/29 D22). 일정 칸 · 예상에서 gait 를 생략하면 이 값. 지금 걷는 모드를 바꾸지 않는다 (그것은 조종 화면 gait 명령). 정하지 않으면 null (그때 일정 칸 · 예상은 start, 팀장 12/02). */
  default_gait?: "classic" | "sport" | "start" | "ame2" | null;
  /** 로봇의 충전 자리 (로봇 설정, 11/29 A6 복귀). 복귀 (run.control return) 가 같은 층이면 여기로 간다. 정하지 않으면 null (복귀는 임무 출발점으로). */
  charge_pose?: ChargePose | null;
  /** 로봇별 속도 상한 m/s (로봇 설정 「속도 상한」, 11/29 D22). 에이전트가 적용 출력의 몸통 평면 속도 |(vx, vy)| 를 이 값으로 줄인다 (방향 그대로, 돌기 wz 는 그대로). 시뮬 로봇만. null = 정책 · 조직 상한 그대로. */
  max_speed_mps?: number | null;
  /** 시뮬 · 데모 로봇을 「연결 끊기」 한 시각 (11/29). 이 동안 서버가 그 몸의 에이전트 연결을 받지 않는다. POST /robots/{id}/connection 으로 다시 연결하면 null. 실기는 연결 키 폐기라 늘 null. */
  disconnected_at?: string | null;
  server_drive_allowed: boolean;
  /** 지금 연결된 이 로봇의 에이전트가 hello drive_features 에 measure_vy 를 알렸다 (측정 고정 옆 속도 server_drive.MEASURE 를 받는다). 연결이 없거나 옛 에이전트 · 전체 보기가 아니면 false. 표시 전용: 서버 cmd 관문은 총괄 여부와 연결된 에이전트를 따로 본다. */
  measure_vy?: boolean;
  /** 표시용 조종 불가 이유. 전체 보기 가능한 실기만 목록, 허용이면 빈 목록, 그 외 null. 허용 판단에는 쓰지 않는다. FIELD_GATE_CLOSED: 서버 쪽 이유가 없는데 에이전트 현장 승인 관문이 닫혀 앱 정지가 로봇에 가지 않는다(허용 값과 함께 올 수 있음). */
  server_drive_blocked?: ("SWITCH_OFF" | "NO_OWNER" | "NO_SERIAL" | "AGENT_OFFLINE" | "FIELD_GATE_CLOSED")[] | null;
  robot_serial?: string | null;
  /** 폐기된 사람 현장 승인 호환 필드. 항상 null이며 자동 연결 관문은 server_drive_allowed를 쓴다. */
  field_approval_expires_at?: string | null;
  id: string;
  name: string;
  model: string;
  owner: Person | null;
  connection: "ONLINE" | "OFFLINE" | "UNKNOWN";
  status: "IDLE" | "TELEOP" | "RUNNING" | "PAUSED" | "STOP_LATCHED" | "ERROR" | null;
  battery: Battery | null;
  location: Location | null;
  lease: Lease | null;
  lease_supervisor?: true | null;
  /** 이 요청자가 누를 조종권 단추 (11/29 D11). none · take (총괄 · 아무도 안 잡은 로봇, 결정 81 · 같은 사람이 다른 기기에서 쥠: 확인 뒤 lease.take handover) · request · cancel · recall · return. 화면은 이 값으로만 단추를 켠다. take 여도 실기는 구동 관문 (server_drive_allowed) 이 따로 막는다. */
  lease_actions?: "none" | "take" | "request" | "cancel" | "recall" | "return";
  current_run: CurrentRun | null;
  devices: Device[];
  attention: string[];
}

export interface RobotVersion {
  robot_id: string;
  name: string;
  robot_model: string | null;
  firmware: string | null;
  agent_version: string | null;
  /** 이 서버가 켜진 뒤 로봇 연결 프로그램이 마지막으로 hello 를 보낸 때. 없으면 null. */
  seen_at: string | null;
}

export interface RobotWake {
  enabled: boolean;
  available: boolean;
}

export interface RobotWakeSet {
  enabled: boolean;
}

export interface RouteRecoveryRequest {
  action: "retry" | "skip";
  expected_step: number;
  lease_id: string;
  screen_id: string;
}

export interface RouteRecoveryResponse {
  request_id: string;
  source_run_id: string;
  run_id: string;
  action: "retry" | "skip";
  start_step: number;
  status: "DELIVERED";
}

export interface RunBatteryLog {
  log_id: string;
  run_id: string;
  waypoint_idx: number;
  step_idx: number;
  samples: RunBatterySample[];
}

export interface RunBatterySample {
  elapsed_s: number;
  soc: number;
}

export interface RunChecks {
  path_samples: number;
  walk_m: number | null;
  end_battery_pct: number | null;
  peers_checked: number;
  overlap_m: number;
  contact_m: number;
  closest_m: number | null;
  closest_robot: string | null;
  closest_at: string | null;
  overlaps: number;
  contacts: number;
  wall_hits: number | null;
  dup_inspect_min: number;
  dup_last_ended_at: string | null;
  falls: number;
}

export interface RunCommandResult {
  request_id: string;
  op: "start" | "pause" | "resume" | "abort" | "return" | "finish";
  run_id: string;
  status: "SUCCEEDED" | "REJECTED";
  code: string;
}

export interface RunConfirmationAnswer {
  approved: boolean;
}

export interface RunConfirmationRequest {
  run_id: string;
  request_id: string;
  waypoint_idx: number;
  step_idx: number;
  prompt: string;
}

export interface RunConfirmationState {
  approved: boolean | null;
}

export interface RunCopy {
  run_id: string;
  status: string;
  step: number;
  wait_reason?: string | null;
}

export interface RunDayCheck {
  count: number;
  items: RunDayHit[];
}

export interface RunDayHit {
  at: string;
  robots: string[];
  text: string;
  x: number;
  y: number;
}

export interface RunDayItem {
  id: string;
  robot_id: string;
  robot_name: string;
  scenario_id: string | null;
  scenario_name: string;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED" | "ABORTED";
  simulation: boolean;
  started_at: string;
  ended_at: string | null;
  end_battery_pct: number | null;
  walk_m: number | null;
  fail_code: string | null;
  path_samples: number;
}

export interface RunDayReport {
  floor_id: string;
  from_at: string;
  to_at: string;
  runs: RunDayItem[];
  trail_runs: number;
  near_m: number;
  dock_m: number;
  dock_s: number;
  overlap: RunDayCheck | null;
  dock: RunDayCheck | null;
}

export interface RunDisplayResults {
  mode?: "DISPLAY_ONLY";
}

export interface RunExecutedResults {
  mode: "EXECUTED";
  run_contract: "scenario/2";
  execution_capability_revision: number;
  steps: RunStepResult[];
}

export interface RunGasAlert {
  run_id: string;
  waypoint_idx: number;
  step_idx: number;
  virtual: true;
  spot: "normal" | "wastewater" | "loading" | "underground";
  level: "WARN" | "DANGER";
  gas: "O2" | "CO2" | "H2S" | "CO" | "LEL";
  avg: number;
  unit: "%" | "ppm" | "% LEL";
  remeasure: boolean;
  reason: string;
}

export interface RunGoal {
  mission_steps?: MissionStep[];
  required_capabilities?: ("wait" | "photo.rgb" | "photo.depth" | "operator_confirm" | "sensor_log.rgb" | "sensor_log.depth" | "sensor_log.lidar" | "sensor_log.battery" | "gait.classic" | "gait.sport" | "gait.start" | "gait.ame2" | "gas.virtual")[];
  idx: number;
  waypoint_ref: string | null;
  x: number;
  y: number;
  yaw: number;
  mission_id: string;
  mission_version: number;
  mission_name: string;
}

export interface RunHistory {
  checks?: RunChecks;
  id: string;
  scenario_version_id: string | null;
  floor_id: string | null;
  map_version_id: string | null;
  scenario_name: string;
  floor_name: string;
  scenario_name_snapshot: string | null;
  floor_name_snapshot: string | null;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED";
  started_at: string;
  ended_at: string | null;
}

export interface RunMapProof {
  floor_id: string;
  map_version_id: string;
  image_sha256: string;
  source_pgm_sha256: string | null;
  origin: [number, number, number];
  resolution: number;
  width: number;
  height: number;
  source: "HUMAN" | "SIMULATION";
  world_id: string | null;
  ros_floor_id: string | null;
}

export interface RunPhotoReference {
  photo_id: string;
  source: "rgb";
  captured_at: string;
  sha256: string;
}

export interface RunPlan {
  segments: RunSegment[];
}

export interface RunPrecheckItem {
  key: "BATTERY" | "LOCALIZATION" | "MAP_VERSION" | "DEVICES";
  name: string;
  ok: boolean;
  /** 잰 값. 배터리 % · 위치 확신도 0~1 · 시나리오 지도 판 id 목록 · 정상 연결된 장치 종류 목록. 없으면 null. */
  measured: number | string[] | null;
  /** 기준. 배터리 최소 % · 위치 확신도 최소 · 지금 승인 지도 판 id 목록 · 필요한 장치 종류 목록. */
  threshold: number | string[];
  message: string;
}

export interface RunPrecheckRequest {
  assignment_id: string;
}

export interface RunPrecheckResult {
  ok: boolean;
  simulation: boolean;
  items: RunPrecheckItem[];
}

export interface RunRecorded {
  t: "run.recorded";
  agent_instance_id: string;
  report_seq: number;
}

export interface RunReportRejected {
  t?: "run.report_rejected";
  agent_instance_id: string;
  report_seq: number;
  run_id: string | null;
  disposition: "RETRY" | "QUARANTINE";
  code: "RUN_REPORT_SEQUENCE" | "RUN_REPORT_STORAGE" | "RUN_REPORT_OWNER" | "RUN_REPORT_MAP" | "RUN_REPORT_PLAN" | "RUN_REPORT_STATE" | "RUN_REPORT_STEP" | "RUN_REPORT_PROVENANCE" | "RUN_REPORT_CONFLICT" | "RUN_REPORT_INSTANCE" | "RUN_REPORT_ROBOT" | "RUN_REPORT_NOT_FOUND" | "RUN_REPORT_INVALID";
  expected_report_seq?: number;
}

export interface RunResumeDetail {
  run_id: string;
  screen_id: string;
  /** 256 bit 이상 난수. 원래/재바인딩된 실행 연결에만 반환하며 기록·보기 연결에는 금지한다. */
  resume_token: string;
}

export interface RunSegment {
  floor_id: string;
  map_version_id: string;
  goals: RunGoal[];
}

export interface RunSnapshot {
  run_id: string;
  status: "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED";
  step: number;
  progress: Progress;
  wait_reason: "LINK_LOST" | "STOPPED_BY_USER" | "RECORDING_UNAVAILABLE" | "SIM_SELF_STOP" | null;
  fail_code: string | null;
  /** 남은 경로 거리 (m). 서버가 화면 상태 (ScreenState.run) 에 싣는다. 에이전트 · 서버에 계획 경로 점이 없어 지금 위치 → 다음 경유점 (progress.done 번째) → … → 끝 경유점 꺾은선 길이다 (장애물을 돌아가는 실제 길보다 짧을 수 있다). 끝난 뒤 돌아가기 (finish) 는 넣지 않는다. COMPLETED 는 0. 위치를 모르거나 다른 층 · 지도판이거나 경로 · 진행이 어긋나거나 FAILED · CANCELED 면 null. 에이전트가 보낸 값은 쓰지 않는다. */
  remaining_m?: number | null;
  returning?: boolean | null;
}

export interface RunStarted {
  run_contract?: "scenario/2";
  execution_capability_revision?: number;
  run_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  user_id: string;
  device_id: string;
  surface: "phone" | "pc" | "server";
  screen_id: string;
  simulation: boolean;
  map_proof?: RunMapProof;
}

export interface RunStepResult {
  step_idx: number;
  action: "PHOTO" | "WAIT" | "OPERATOR_CONFIRM" | "SENSOR_LOG" | "GAIT_SWITCH" | "GAS_MEASURE";
  source: "rgb" | "depth" | "lidar" | "battery" | null;
  status: "SUCCEEDED" | "FAILED";
  failure_code: "UNSUPPORTED" | "CAPABILITY_CHANGED" | "DEVICE_UNAVAILABLE" | "NO_FRESH_FRAME" | "CAPTURE_TIMEOUT" | "UPLOAD_FAILED" | "STORAGE_UNAVAILABLE" | "INTERRUPTED" | "ACTION_FAILED" | "CONFIRM_UNANSWERED" | null;
  failure_reason: string | null;
  photo: RunPhotoReference | null;
  confirmation_id?: string;
  sensor_log?: RunBatterySample[];
  sensor_log_id?: string;
  gas?: GasReading;
  gait?: "classic" | "sport" | "start" | "ame2";
}

export interface RunWaypointArrived {
  run_id: string;
  idx: number;
  waypoint_ref: string | null;
  mission_id: string;
  mission_version: number;
  mission_name: string;
  floor_id: string;
  map_version_id: string;
  pose: AgentPose;
  agent_instance_id: string;
  report_seq: number;
  monotonic_s: number;
}

export interface RunWaypointRecorded {
  run_id: string;
  idx: number;
  waypoint_ref: string | null;
  mission_id: string;
  mission_version: number;
  mission_name: string;
  floor_id: string;
  map_version_id: string;
  pose: AgentPose;
  agent_instance_id: string;
  report_seq: number;
  monotonic_s: number;
  results: RunDisplayResults | RunExecutedResults;
}

export interface RunWaypointRevisited {
  run_id: string;
  idx: number;
  waypoint_ref: string | null;
  mission_id: string;
  mission_version: number;
  mission_name: string;
  floor_id: string;
  map_version_id: string;
  reason: "OPERATOR_SELECTED";
  agent_instance_id: string;
  report_seq: number;
  monotonic_s: number;
}

export interface RunWaypointSkipped {
  run_id: string;
  idx: number;
  waypoint_ref: string | null;
  mission_id: string;
  mission_version: number;
  mission_name: string;
  floor_id: string;
  map_version_id: string;
  reason: "MANUAL_CONTROL" | "OPERATOR_SELECTED" | "OPERATOR_RETURN" | "HANDOVER" | "ROUTE_RECOVERY" | "USER_SCHEDULE";
  pose: AgentPose | null;
  agent_instance_id: string;
  report_seq: number;
  monotonic_s: number;
}

export interface Scenario {
  name: string;
  waypoints: ScenarioWaypoint[];
  finish: ScenarioFinish;
  notes: string;
  map_update?: ScenarioMapUpdate | null;
  id: string;
  number: number;
  latest_version: number;
  version: number;
  floor_ids: string[];
  map_version_ids: string[];
  required_devices: string[];
  est_distance_m: number;
  created_by: string;
  created_at: string;
  version_created_by: string;
  version_created_at: string;
  archived_at: string | null;
}

export interface ScenarioFinish {
  mode?: "STAY" | "RETURN_TO_START" | "GO_TO";
  target?: ScenarioPoint | null;
}

export interface ScenarioList {
  items: Scenario[];
  next_cursor: string | null;
}

export interface ScenarioMapUpdate {
  status: "CURRENT" | "AUTO_APPLICABLE" | "NEEDS_EDIT";
  reasons: MapUpdateReason[];
  map_version_ids: string[];
}

export interface ScenarioPoint {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw?: number;
  waypoint_ref?: string | null;
}

export interface ScenarioPreview {
  reachable: boolean;
  points: PreviewPoint[];
  segments: PreviewSegment[];
  floor_ids: string[];
  map_version_ids: string[];
  required_devices: string[];
  est_distance_m: number;
  distance_note: string;
  rehearsal_blockers?: RehearsalBlocker[];
}

export interface ScenarioWaypoint {
  floor_id: string;
  map_version_id: string;
  x: number;
  y: number;
  yaw?: number;
  waypoint_ref?: string | null;
  mission_id: string;
  mission_version: number;
  name?: string | null;
  wait_s?: number | null;
}

export interface ScenarioWrite {
  name: string;
  waypoints: ScenarioWaypoint[];
  finish?: ScenarioFinish;
  notes?: string;
}

export interface ScheduleDay {
  day: string;
  tz: string;
  slots: ScheduleSlot[];
}

export interface ScheduleSlot {
  busy_label?: string | null;
  id: string;
  robot_id: string;
  scenario_id: string | null;
  scenario_version: number | null;
  /** 이 칸이 걷는 걷기 모드. 칸에 고른 값이 있으면 그 값, 없으면 지금 로봇 기본 걷기 (로봇 default_gait → 시뮬은 조직 sim_default_gait → start). 시나리오 없는 칸 (교체 · 정비) 은 null. 로봇 설정을 바꾸면 고르지 않은 칸의 값도 따라 바뀐다. */
  gait: "classic" | "sport" | "start" | "ame2" | null;
  /** 참 = 사람이 칸에 걷기 모드를 고름 (로봇 설정보다 이김). 거짓 = 로봇 기본 걷기를 따름 (시작할 때 그때 값으로, 팀장 12/04 04:23). */
  gait_chosen: boolean;
  start: string;
  end: string;
  kind: "CONFIRMED" | "DRAFT" | "BATTERY_SWAP" | "MAINTENANCE";
  assignment_id: string | null;
  memo: string;
  created_by: string;
  created_at: string;
  run_state: "STARTING" | "STARTED" | "DONE" | "FAILED" | "SKIPPED" | "MISSED" | null;
  run_id: string | null;
  run_code: string | null;
  confirmed_by: string | null;
}

export interface ScheduleSlotCreate {
  robot_id: string;
  scenario_id?: string | null;
  scenario_version?: number | null;
  gait?: "classic" | "sport" | "start" | "ame2" | null;
  start: string;
  end: string;
  kind: "CONFIRMED" | "DRAFT" | "BATTERY_SWAP" | "MAINTENANCE";
  assignment_id?: string | null;
  memo?: string;
  busy_label?: string | null;
}

export interface ScheduleSlotPatch {
  robot_id?: string;
  start?: string;
  end?: string;
  kind?: "CONFIRMED" | "DRAFT" | "BATTERY_SWAP" | "MAINTENANCE";
  gait?: "classic" | "sport" | "start" | "ame2";
  busy_label?: string | null;
  assignment_id?: string;
}

export interface ScreenAction {
  action: "Damp" | "BalanceStand" | "StopMove" | "StandUp" | "StandDown" | "RecoveryStand" | "Euler" | "Sit" | "RiseSit" | "SpeedLevel" | "Hello" | "Stretch" | "Content" | "Dance1" | "Dance2" | "SwitchJoystick" | "Pose" | "Scrape" | "FrontFlip" | "FrontJump" | "FrontPounce" | "Heart" | "StaticWalk" | "TrotRun" | "EconomicGait" | "LeftFlip" | "BackFlip" | "HandStand" | "FreeWalk" | "FreeBound" | "FreeJump" | "FreeAvoid" | "ClassicWalk" | "WalkUpright" | "CrossStep" | "AutoRecoverySet" | "AutoRecoveryGet" | "SwitchAvoidMode" | "CheckMode" | "SelectMode" | "Greet";
  params?: Go2ActionParams;
  confirmed?: boolean;
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "action";
  lease_id: string;
}

export interface ScreenCmd {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "cmd";
  lease_id: string;
  seq: number;
  axes: number[] | [number, number, number] | [-1.5, -1.0, 0.0] | [-1.5, 1.0, 0.0] | [0.0, 0.0, -2.5] | [0.0, 0.0, 2.5] | [1.5, -1.0, 0.0] | [1.5, 0.0, -2.5] | [1.5, 0.0, 2.5] | [1.5, 1.0, 0.0];
  source?: "keyboard" | "joystick" | "mobile" | null;
}

export interface ScreenEnvelope {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
}

export interface ScreenGait {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "gait";
  lease_id: string;
  gait: "classic" | "sport" | "start" | "ame2";
}

export interface ScreenGive {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "lease.give";
  to_user: string;
  to_client?: "web" | "app" | null;
}

export interface ScreenGiveList {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "lease.give.list";
}

export interface ScreenGivePeople {
  t: "lease.give.people";
  robot: string;
  people: Record<string, string>[];
}

export interface ScreenGiveRespond {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "lease.give.respond";
  offer_id: string;
  accept: boolean;
}

export interface ScreenGiveResult {
  t: "lease.give.result";
  robot: string;
  offer_id: string;
  result: "PENDING" | "ACCEPTED" | "DECLINED" | "TIMEOUT" | "CANCELED";
  to?: Record<string, string> | null;
  expires_at?: string | null;
}

export interface ScreenGoal {
  goal_id: string;
  frame: "map" | "odom";
  map_version_id?: string | null;
  floor_id?: string | null;
  x: number;
  y: number;
  yaw?: number | null;
  z?: number | null;
  append?: boolean;
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "goal";
  lease_id: string;
}

export interface ScreenGoalCancel {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "goal.cancel";
  goal_id: string;
  last?: boolean;
}

export interface ScreenGoalState {
  t: "goal.state";
  robot: string;
  robot_id: string;
  goal_id: string;
  state: "planning" | "moving" | "arrived" | "cancelled" | "failed";
  reason: "HAND" | "STOP" | "REMOTE" | "LEASE_LOST" | "REPLACED" | "CANCELLED" | "BLOCKED" | "STALL" | "ZONE" | "NO_PATH" | "NO_POSE" | "MAP_MISMATCH" | "NO_MAP" | "LATCHED" | "POSTURE" | "UNSUPPORTED" | "BAD_GOAL_OUTPUT" | "LINK_LOST" | "PERSON_LOST" | null;
  path: [number, number][] | null;
  remaining_m: number | null;
  policy: "factory" | "start" | "ame2";
  marks: GoalMark[] | null;
  index: number | null;
  nav?: "hipan" | "grid" | null;
  nav_why?: string | null;
}

export interface ScreenLease {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "lease.take" | "lease.request" | "lease.release" | "lease.cancel" | "hidden" | "stop" | "lease.recall" | "lease.return";
  duration?: "URGENT" | "H1" | "TODAY" | "PERMANENT" | null;
  handover?: boolean;
}

export interface ScreenLeaseOffered {
  t: "lease.offered";
  robot: string;
  offer_id: string;
  giver: Record<string, string>;
  robot_name: string | null;
  expires_at: string;
}

export interface ScreenLeaseRequested {
  t: "lease.requested";
  robot: string;
  request_id: string;
  requester: Record<string, string>;
  expires_at: string;
  route: "OWNER" | "ADMIN" | "SITE";
  assignee?: Person | null;
  robot_name?: string | null;
  duration?: "URGENT" | "H1" | "TODAY" | "PERMANENT" | null;
}

export interface ScreenLeaseResult {
  t: "lease.result";
  robot: string;
  request_id: string | null;
  result: "ACCEPTED" | "DECLINED" | "TIMEOUT" | "CANCELED";
  error?: string | null;
  route?: "OWNER" | "ADMIN" | "SITE" | null;
}

export interface ScreenLeaseUpdate {
  t: "lease";
  robot: string;
  holder: Record<string, unknown> | null;
  lease_id?: string | null;
  since: string | null;
  cause?: "admin_takeover" | "owner_takeover" | "same_user_handover" | "lease_period_end" | "scheduled_run_soon" | "scheduled_run" | "voice_takeover" | null;
  lease_actions?: "none" | "take" | "request" | "cancel" | "recall" | "return" | null;
}

export interface ScreenPairingQr {
  t: "pairing_qr";
  offer_id: string;
  code: string;
  expires_at: string;
}

export interface ScreenPing {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  t: "ping";
}

export interface ScreenPosture {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "posture";
  lease_id: string;
  action: "stand_up" | "stand_down";
}

export interface ScreenReply {
  t: "reply";
  id: string;
  ok: boolean;
  error?: ErrorBody | null;
  delivered?: boolean | null;
}

export interface ScreenRespond {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "lease.respond";
  request_id: string;
  accept: boolean;
}

export interface ScreenRobot {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
}

export interface ScreenRunControl {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "run.control";
  lease_id?: string | null;
  run_id: string;
  screen_id: string;
  op: "pause" | "resume" | "abort" | "return";
  resume_from?: number | null;
}

export interface ScreenRunStart {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "run.start";
  lease_id: string;
  run_id: string;
  screen_id: string;
  scenario_id: string;
  scenario_version: number;
  floor_id: string;
  map_version_id: string;
  assignment_id: string;
  confirm_duplicate?: boolean;
  start_from_beginning?: boolean;
}

export interface ScreenServerPing {
  t: "ping";
  t_server: string;
}

export interface ScreenState {
  response_health?: RobotResponseHealth | null;
  policy_map?: StartMapState | null;
  qr_wait?: PairingQrWait | null;
  remote_held?: boolean | null;
  posture?: PostureState | null;
  posture_result?: PostureResult | null;
  gait?: GaitState | null;
  gait_result?: GaitResult | null;
  run?: RunSnapshot | null;
  real_run_ready?: boolean | null;
  run_result?: RunCommandResult | null;
  action_result?: ActionResult | null;
  control?: "FACTORY" | "LOWLEVEL" | null;
  robot_info?: Go2RobotInfo | null;
  slam_pose?: SlamPoseFrame | null;
  phone_relay?: PhoneRelayState | null;
  t: "state";
  robot: string;
  connection: "ONLINE" | "OFFLINE";
  status: "IDLE" | "TELEOP" | "RUNNING" | "PAUSED" | "STOP_LATCHED" | "ERROR" | null;
  battery: Battery | null;
  location: Location | null;
  devices: Device[];
  speed: number | null;
  /** 서버가 잰 에이전트 왕복 ms. metrics.rtt_ms 와 같은 값 (옛 화면 호환으로 둔다). */
  latency_ms: number | null;
  metrics?: LiveMetrics | null;
  latched: boolean | null;
  safety_reason?: "OUTPUT_STALLED" | "NEED_NEUTRAL" | "INPUT_GAP" | null;
  /** RobotSummary.latch_reason 과 같은 값. */
  latch_reason?: "BOOT" | "USER_STOP" | "FALL" | "LINK_LOST" | "DEVICE_FAULT" | "POLICY" | "LEASE_END" | "OTHER" | null;
  /** CLOSED면 앱 정지가 로봇에 가지 않는다. latched에 applied 0만으로 정지 출력을 뜻하지 않는다. 옛 에이전트는 null. */
  field_gate?: "OPEN" | "CLOSED" | null;
  /** field_gate 가 CLOSED 일 때 닫힌 까닭 묶음 (에이전트 field_gate_cause 를 서버가 바꾼 값). 열림 · 상태 없음 · 까닭을 보내지 않는 옛 에이전트는 null (화면은 중립 문구). 표시 전용. */
  field_gate_reason?: "BODY_LINK" | "IDENTITY" | "APPROVAL_OFF" | "APPROVAL_EXPIRED" | "APPROVAL_PENDING" | "PREFLIGHT" | "NIC" | "SESSION" | "OTHER" | null;
  /** Go2 본체 상태를 마지막으로 받은 뒤 지난 초 (에이전트 보고 + 서버가 받은 뒤 지난 시간). 상태 없음 · 옛 에이전트 · 본체 상태를 한 번도 못 받음은 null. 표시 전용 (「본체 상태 없음 N 초」). */
  body_age_s?: number | null;
  /** 에이전트가 서버의 마지막 STOP(stop_ref)을 적용했다고 보고하면 true. 관문 닫힘 등 다른 잠금이면 false. 상태 없음·오래됨·이 로봇에 보낸 STOP 없음·latched 가 true 가 아님(풀린 뒤)은 null. 사람 STOP 확인은 이 값이 true일 때만. */
  stop_applied?: boolean | null;
  unlock_refused?: UnlockRefused | null;
  stop_gen: number | null;
  applied: number[] | null;
}

export interface ScreenSub {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  t: "sub";
  robots: string[];
  streams: ("state" | "rgb" | "depth" | "lidar" | "map")[];
}

export interface ScreenSubscriptionRevoked {
  t: "subscription.revoked";
  robot: string;
  reason: "ACCESS_REVOKED" | "ROBOT_DELETED";
}

export interface ScreenUnlock {
  id: string;
  /** 첫 메시지는 필수, 후속은 생략 가능; null은 거부한다. */
  proto?: "fh-rt/1";
  robot: string;
  t: "unlock";
  lease_id: string;
  stop_gen: number;
}

export interface ScreenVoiceCommand {
  t: "voice_command";
  robot: string;
  lease_id: string;
  result: VoiceResult;
}

export interface ScreenVoiceReply {
  t: "voice.reply";
  robot: string;
  cue: "wake" | "done" | "stopped" | "unknown" | "refused" | "error" | "many_people";
}

export interface SensorLogDocument {
  format: "foothold-sensor-log/1";
  device: "lidar" | "rgb";
  frames: (SensorLogLidarFrame | SensorLogRgbFrame)[];
}

export interface SensorLogLidarFrame {
  elapsed_s: number;
  captured_at: string;
  frame: "lidar_link";
  encoding: "xyz_f32le";
  count: number;
  points: string;
}

export interface SensorLogParams {
  device?: "rgb" | "depth" | "lidar" | "battery";
  seconds?: number;
}

export interface SensorLogRgbFrame {
  elapsed_s: number;
  captured_at: string;
  mime: "image/jpeg";
  jpeg: string;
}

export interface SensorLogUploadMetadata {
  org_id: string;
  robot_id: string;
  run_id: string;
  waypoint_idx: number;
  step_idx: number;
  device: "lidar" | "rgb";
  started_at: string;
  mime: "application/json";
  frame_count: number;
  byte_length: number;
  sha256: string;
  idempotency_key: string;
}

export interface SensorLogUploadReceipt {
  org_id: string;
  robot_id: string;
  run_id: string;
  waypoint_idx: number;
  step_idx: number;
  device: "lidar" | "rgb";
  started_at: string;
  mime: "application/json";
  frame_count: number;
  byte_length: number;
  sha256: string;
  idempotency_key: string;
  log_id: string;
  stored_at: string;
}

export interface Session {
  id: string;
  client: "web" | "app";
  device_label: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface SessionFeatures {
  voice: boolean;
  measure_vy?: boolean;
  demo?: boolean;
}

export interface SessionInfo {
  client: "web" | "app";
  csrf_token: string | null;
  features: SessionFeatures;
}

export interface SessionList {
  items: Session[];
  next_cursor: string | null;
}

export interface SimCatalog {
  worlds: SimWorld[];
  slots: string[];
  /** Unclaimed start candidates with a provisioned pass key. Snapshot only. */
  available_slots?: string[];
  dynamic_slots?: boolean;
  max_robots: number;
  launcher: "fake" | "native-single" | "mujoco-local";
  manager_instance_id: string | null;
}

export interface SimCleanupSlot {
  robot_id: string;
  owner_id: string;
  generation: number;
  can_recover: boolean;
}

export interface SimDemoChange {
  generation: number;
  demo: boolean;
}

export interface SimExpired {
  robot_id: string;
  owner_id: string;
  generation: number;
  reason: "time_limit";
}

export interface SimFailureDetail {
  reason: "resources_low" | "manager_unreachable" | "slot_busy" | "unknown" | "guard_access";
  start_not_created?: boolean;
  mem_available_mib?: number | null;
  load1?: number | null;
  min_mem_available_mib?: number | null;
  max_load1?: number | null;
}

export interface SimMapBinding {
  world_id: "v5_building" | "plant_a" | "warehouse" | "factory_site" | "sim_empty" | "sim_obstacles" | "terrain_course" | "obstacle_arena" | "site_factory_f2" | "site_factory_roof" | "site_tunnel_a" | "site_tunnel_b" | "site_overseas_ground" | "site_overseas_pipes" | "collapsed_house_v2";
  building_id: string;
  ros_building_id: string;
  ros_floor_id: "l1" | "l2" | "l3" | "f1";
  ros_map_version: string;
  floor_id: string;
  map_version_id: string;
  sha256: string;
  source_pgm_sha256: string;
  resolution: number;
  origin: [number, number, number];
  width: number;
  height: number;
  source: "SIMULATION";
}

export interface SimOwnerChange {
  generation: number;
  previous_owner_id: string;
  owner_id: string;
}

export interface SimPlacedObject {
  id: string;
  name: string;
  x: number;
  y: number;
  yaw: number;
  sx: number;
  sy: number;
  h: number;
  z: number;
}

export interface SimProvision {
  world_id: string;
  spawn_floor_id?: "l1" | "l2" | "l3" | null;
  robot_id: string;
  /** 새로 여는 세대를 데모 로봇으로 둔다. 이미 같은 사람이 쓰는 슬롯이면 바꾸지 않는다. */
  demo?: boolean;
  /** 임시 예행 로봇으로 띄운다 (팀장 12/03 17:27). 서버에서는 robot_id 없이 새 몸 · 목록 · 일정 · 기록에서 숨김 · 지우면 보관 · 화면 신호가 끊기면 서버가 지움. 담당자당 상한에 세지 않고 동시 실행 수에는 센다. demo 와 함께 쓸 수 없다. */
  rehearsal?: boolean;
  /** 로봇 이름 (로봇 설정 이름과 같은 규칙 · 앞뒤 공백 제거, 조직 안 같은 이름이면 409 ROBOT_NAME_TAKEN). 없으면 지금 이름 그대로. */
  name?: string | null;
  /** 새로 시작하는 로봇에 조직의 다음 K-번호를 부여한다. name과 함께 쓸 수 없다. */
  auto_name?: boolean;
  /** 처음 자리. 없으면 월드 · 슬롯 기본 자리. 관리자에게는 x · y · yaw 로만 간다. */
  start?: SimStartPoint | null;
  map_bindings?: SimMapBinding[];
  /** 같은 몸을 다시 띄울 때 마지막 배터리 · 관절 온도. 없으면 시뮬 기본값. */
  vitals?: SimVitalsStart | null;
  generation: number;
  owner_id: string;
  org_id: string;
  agent_token: string;
  /** 23 시뮬 물체: 시작 층 승인 판의 features.objects. 없으면 보내지 않음 (옛 simmgr 은 모르는 키 거절). */
  objects?: SimPlacedObject[] | null;
}

export interface SimRemoval {
  robot_id: string;
  generation: number;
  request_nonce: string;
  manager_instance_id: string;
  absent: boolean;
  startup_clean: boolean;
  /** The current manager confirmed cleanup at the deadline for this slot and generation. */
  deadline_clean?: boolean;
}

export interface SimRemove {
  generation: number;
  request_nonce: string;
}

export interface SimRobot {
  spawn_floor_id?: "l1" | "l2" | "l3" | null;
  generation: number;
  robot_id: string;
  owner_id: string;
  world_id: string;
  simulation: true;
  state: "STARTING" | "PREPARED" | "RUNNING" | "STOPPING" | "ERROR";
  agent_address: string;
  namespace: string;
  tf_prefix: string;
  command_topic: string;
  launcher: "fake" | "native-single" | "mujoco-local";
  expires_at: string | null;
  /** Manager monotonic runtime remaining at this response, in seconds. */
  remaining_s: number | null;
}

export interface SimRobotList {
  items: SimRobot[];
  expired: SimExpired[];
  cleanup: SimCleanupSlot[];
  manager_error: "SIM_DISABLED" | "SIM_UNAVAILABLE" | null;
}

export interface SimStartPoint {
  waypoint_id?: string | null;
  x?: number | null;
  y?: number | null;
  yaw?: number | null;
}

export interface SimStartRequest {
  world_id: string;
  spawn_floor_id?: "l1" | "l2" | "l3" | null;
  /** Omit to allocate a new local simulation robot. */
  robot_id?: string | null;
  /** 새로 여는 세대를 데모 로봇으로 둔다. 이미 같은 사람이 쓰는 슬롯이면 바꾸지 않는다. */
  demo?: boolean;
  /** 임시 예행 로봇으로 띄운다 (팀장 12/03 17:27). 서버에서는 robot_id 없이 새 몸 · 목록 · 일정 · 기록에서 숨김 · 지우면 보관 · 화면 신호가 끊기면 서버가 지움. 담당자당 상한에 세지 않고 동시 실행 수에는 센다. demo 와 함께 쓸 수 없다. */
  rehearsal?: boolean;
  /** 로봇 이름 (로봇 설정 이름과 같은 규칙 · 앞뒤 공백 제거, 조직 안 같은 이름이면 409 ROBOT_NAME_TAKEN). 없으면 지금 이름 그대로. */
  name?: string | null;
  /** 새로 시작하는 로봇에 조직의 다음 K-번호를 부여한다. name과 함께 쓸 수 없다. */
  auto_name?: boolean;
  /** 처음 자리. 없으면 월드 · 슬롯 기본 자리. 관리자에게는 x · y · yaw 로만 간다. */
  start?: SimStartPoint | null;
}

export interface SimVitalsStart {
  battery_soc?: number | null;
  joint_temp_c?: (number | null)[] | null;
  rest_s: number;
}

export interface SimWorld {
  map_id?: string | null;
  floors?: SimWorldFloor[];
  spawn_floor_ids?: ("l1" | "l2" | "l3")[];
  id: string;
  name: string;
  description: string;
  env?: "site" | "empty" | "obstacles" | "course";
}

export interface SimWorldFloor {
  floor_id: string;
  name: string;
  floor_z: number;
  map_version_id: string;
  ros_floor_id?: string | null;
}

export interface SimWorldStart {
  world_id: string;
  spawn_floor_id?: "l1" | "l2" | "l3" | null;
}

export interface SiteCreate {
  name: string;
  purpose?: "SIM" | "REAL";
  region?: "DOMESTIC" | "OVERSEAS" | "TEST" | null;
  scan_plan?: string | null;
  sort_order?: number | null;
}

export interface SiteNetwork {
  kind: "WIFI" | "LTE" | "ETHERNET";
  /** WIFI 만 값, 다른 종류는 null. 칸은 늘 보낸다. */
  ssid: string | null;
  /** LTE 만 값, 다른 종류는 null. 칸은 늘 보낸다. */
  apn: string | null;
  /** 작을수록 먼저. */
  priority: number;
  note: string;
}

export interface SitePatch {
  name?: string;
  region?: "DOMESTIC" | "OVERSEAS" | "TEST" | null;
  scan_plan?: string | null;
  sort_order?: number | null;
}

export interface SiteTree {
  items: MapSite[];
  next_cursor: null;
}

export interface SlamHeader {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: null;
  version: "media/1";
  captured_at: string;
  seq: number;
  frame: string;
}

export interface SlamPointCloudHeader {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: null;
  version: "media/1";
  captured_at: string;
  seq: number;
  frame: string;
  t: "media.slam_points";
  channel: "slam";
  source: "rt/uslam/frontend/cloud_world_ds";
  count: number;
  truncated: boolean;
  encoding: "xyz_f32le";
  byte_length: number;
}

export interface SlamPoseFrame {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: null;
  version: "media/1";
  captured_at: string;
  seq: number;
  frame: string;
  t: "media.slam_pose";
  channel: "slam_pose";
  source: "rt/uslam/frontend/odom" | "rt/uslam/localization/odom";
  child_frame: string;
  pose: MediaPose;
}

export interface SlamStatus {
  /** 소문자 하이픈 UUID 표준형만 허용한다. */
  robot: string;
  epoch: number;
  episode_id: null;
  t: "media.status";
  version: "media/1";
  channel: "slam" | "slam_pose";
  state: "NO_SLAM";
  reason: string;
}

export interface StartMapState {
  /** on = map_on (복원 지도로 걷기) · off = map_off (고유수용감각만) */
  policy_map: "on" | "off";
  /** D435i USB 연결 (sysfs 속도). none = 장치 없음 */
  depth_link: "usb3" | "usb2" | "none";
  /** 마지막 깊이 프레임부터 지금까지 초. 받은 적 없으면 null */
  depth_gap_s: number | null;
  /** 좁은 지형 표시: 켬/끔 전환을 멈춤 */
  map_hold: boolean;
}

export interface StopAccepted {
  requested: true;
  delivered: boolean;
}

export interface StopRequest {
  request_id: string;
}

export interface StopRequestAck {
  stage: "PHONE_RECEIVED" | "HUMAN_CONFIRMED";
}

export interface StopRequestStatus {
  request_id: string;
  robot_id: string;
  status: "REQUESTED" | "PHONE_RECEIVED" | "HUMAN_CONFIRMED" | "STOP_CONFIRMED";
  message: string;
}

export interface SystemInfo {
  server_version: string | null;
  apps: AppDownload[];
  robots: RobotVersion[];
}

export interface Terrain {
  spec: TerrainSpec;
  version: number;
  floor_id: string | null;
  map_version_id: string | null;
  archived_at: string | null;
  updated_at: string;
}

export interface TerrainBox {
  x: number;
  y: number;
  yaw: number;
  kind: "box";
  sx: number;
  sy: number;
  h: number;
}

export interface TerrainGap {
  x: number;
  y: number;
  yaw: number;
  kind: "gap";
  length: number;
  width: number;
}

export interface TerrainList {
  items: Terrain[];
  next_cursor: string | null;
}

export interface TerrainPose {
  x: number;
  y: number;
  yaw: number;
}

export interface TerrainRamp {
  x: number;
  y: number;
  yaw: number;
  kind: "ramp";
  length: number;
  width: number;
  h: number;
}

export interface TerrainSimStart {
  /** 생략 = 새 동적 시뮬 로봇. 슬롯 고정 시뮬 관리자면 띄울 슬롯. */
  robot_id?: string | null;
  /** 로봇 이름 (SimStartRequest.name 과 같은 규칙). */
  name?: string | null;
  /** 조직의 다음 K-번호. name 과 함께 쓸 수 없다. */
  auto_name?: boolean;
}

export interface TerrainSpec {
  schema: "fh_custom_terrain/1";
  id: string;
  name: string;
  size: [number, number];
  spawn: [number, number, number];
  items: (TerrainBox | TerrainStairs | TerrainRamp | TerrainGap)[];
}

export interface TerrainStairs {
  x: number;
  y: number;
  yaw: number;
  kind: "stairs";
  width: number;
  steps: number;
  rise: number;
  run: number;
}

export interface TerrainWrite {
  spec: TerrainSpec;
  base_version: number;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
}

export interface TrashItem {
  kind: "site" | "building" | "floor" | "scenario";
  id: string;
  name: string;
  archived_at: string;
  deleted_by: Person | null;
  parent_name: string | null;
}

export interface TrashList {
  items: TrashItem[];
}

export interface UnlockAxis {
  axis: "vx" | "vy" | "vz" | "wz" | "gyro_x" | "gyro_y" | "gyro_z" | "joint_0" | "joint_1" | "joint_2" | "joint_3" | "joint_4" | "joint_5" | "joint_6" | "joint_7" | "joint_8" | "joint_9" | "joint_10" | "joint_11";
  value: number;
  limit: number;
  unit: "m/s" | "rad/s";
}

export interface UnlockRefused {
  reason: "LEASE_UNCONFIRMED" | "LEASE_MISMATCH" | "INVALID_GENERATION" | "OUTPUT_HELD" | "NO_CONTROLLER" | "NOT_LATCHED" | "GENERATION_MISMATCH" | "RESET_PENDING" | "RESUME_PENDING" | "STOP_UNCONFIRMED" | "STATE_UNSEEN" | "STATE_STALE" | "STATE_RESETTING" | "POLICY_NOT_RUNNING" | "SIM_BUSY" | "STILL_MOVING";
  at: string;
  axes: UnlockAxis[];
}

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: "ORG_ADMIN" | "OPERATOR";
  lease_site?: "factory" | "tunnel" | "overseas" | null;
  locked: boolean;
  robot_ids: string[];
  created_at: string;
}

export interface UserCreate {
  username: string;
  display_name: string;
  role: "ORG_ADMIN" | "OPERATOR";
  temp_password: string;
}

export interface UserList {
  items: UserListItem[];
  next_cursor: string | null;
}

export interface UserListItem {
  id: string;
  username: string;
  display_name: string;
  role: "ORG_ADMIN" | "OPERATOR";
  lease_site?: "factory" | "tunnel" | "overseas" | null;
  locked: boolean;
  robot_ids: string[];
  created_at: string;
  /** 그 사람 세션 가운데 가장 늦은 last_seen_at (끝난 세션 포함, 없으면 null). */
  last_seen_at: string | null;
}

export interface UserPasswordReset {
  temp_password: string;
}

export interface UserPatch {
  display_name?: string;
  role?: "ORG_ADMIN" | "OPERATOR";
  locked?: boolean;
}

export interface VoiceDrive {
  axes: number[];
  duration_s: number;
}

export interface VoiceResult {
  transcript: string;
  command: "forward" | "back" | "left" | "right" | "turn_left" | "turn_right" | "turn_around" | "resume" | "return" | "sit" | "stand" | "lie_down" | "go_to" | "follow" | "Stretch" | "Hello" | "Heart" | "Greet" | "stop" | "status" | "pair_qr" | null;
  stop_delivered: boolean | null;
  drive: VoiceDrive | null;
  run_op: "resume" | "return" | null;
  posture: "stand_up" | "stand_down" | null;
  action?: "Stretch" | "Hello" | "Heart" | "Greet" | null;
  distance_m?: number | null;
  angle_deg?: number | null;
  target?: string | null;
}

export interface VoiceWake {
  woke: boolean;
  result: VoiceResult | null;
}

export interface VoxelCells {
  summary: VoxelMapSummary;
  cells: [number, number, number][];
  next_cursor: number | null;
  max_page_size: 20000;
}

export interface VoxelMapImport {
  map: MapVersion;
  terrain: Terrain;
  voxels: VoxelMapSummary;
}

export interface VoxelMapSummary {
  map_version_id: string;
  terrain_id: string;
  voxel_size: 0.1;
  point_count: number;
  voxel_count: number;
  origin: [number, number, number];
  source_translation: [number, number, number];
  estimated_floor_z: number;
  source_sha256: string;
  cells_sha256: string;
  warnings: string[];
}

export interface WaitParams {
  seconds?: number;
}

export interface ZoneGrid {
  format_version: 1;
  map_version_id: string;
  origin: [number, number, number];
  resolution: number;
  width: number;
  height: number;
  row_order: "TOP_TO_BOTTOM";
  cursor: number;
  cells: ZoneGridCell[];
  next_cursor: number | null;
}

export interface ZoneGridCell {
  index: number;
  no_go: boolean;
  slow: boolean;
  max_speed_mps: number | null;
}

export interface ZoneOverlapHit {
  kind: "POINT" | "SEGMENT";
  element: string;
  zone_id: string;
}

export interface ZoneOverlapRequest {
  features: MapFeatures;
}

export interface ZoneOverlapScenario {
  scenario_id: string;
  scenario_name: string;
  hits: ZoneOverlapHit[];
}

export interface ZoneOverlaps {
  scenarios: ZoneOverlapScenario[];
}

export type RobotDemoErrorCode = "DEMO_REQUIRES_SIMULATION";
export type MessageCode = "DEMO_TEMP_CAUTION" | "DEMO_TEMP_WARNING" | "DEMO_PERSON_STOP" | "JOINT_TEMP_SPIKE" | "JOINT_TEMP_OUTLIER" | "REMOTE_HELD" | "REMOTE_CONTROL_CHANGED" | "GO2_ACTION" | "ACTION_NOT_ALLOWED" | "SIM_ACTION_UNSUPPORTED" | "ACTION_MOVING" | "POSTURE_NOT_ALLOWED" | "POSTURE_MOVING" | "GOAL_NOT_ALLOWED" | "GOAL_LATCHED" | "GOAL_MAP_MISMATCH" | "FACTORY_UNSUPPORTED" | "GAIT_UNSUPPORTED" | "RUN_NOT_ALLOWED" | "RUN_MOVING" | "RUN_ASSIGNMENT_INVALID" | "RUN_PAUSE_REQUESTED" | "RUN_STOPPED" | "RUN_ACTIVE" | "GO2_GAIT" | "GAIT_NOT_ALLOWED" | "GAIT_LATCHED" | "GAIT_MOVING" | "LOWLEVEL_UNSUPPORTED" | "TERRAIN_ARCHIVED" | "TERRAIN_RESTORED" | "SITE_RESTORED" | "SITE_PURGED" | "BUILDING_RESTORED" | "BUILDING_PURGED" | "FLOOR_RESTORED" | "FLOOR_PURGED" | "SCENARIO_RESTORED" | "SCENARIO_PURGED" | "FIELD_APPROVAL_GRANTED" | "FIELD_APPROVAL_REVOKED" | "FIELD_APPROVAL_EXPIRED" | "ROBOT_DISCONNECTED" | "ROBOT_RECONNECTED" | "ROBOT_REPAIRED" | "FIELD_APPROVAL_REQUIRED" | "STOP_REQUEST_RECEIVED" | "STOP_REQUEST_ACKNOWLEDGED" | "STOP_REQUESTED" | "STOP_REQUEST_CONFIRMED" | "RECORD_MARKED" | "ROBOT_FALL_OBSERVED" | "JOINT_HEAT_GUARD_DOWN" | "ROBOT_FALL_RECOVERED" | "GAIT_CHANGED" | "MODE_CHANGED" | "CLIP_EXPIRED" | "CLIP_EXPIRE_REFUSED" | "PHOTO_STORED" | "PHOTO_STORE_FAILED" | "SENSOR_LOG_STORED" | "ASSIGNMENT_CREATED" | "ASSIGNMENT_REMOVED" | "SCHEDULE_SLOT_CREATED" | "SCHEDULE_DUTY_SLOT_CREATED" | "SCHEDULE_SLOT_UPDATED" | "SCHEDULE_SLOT_DELETED" | "SCHEDULE_RUN_STARTED" | "SCHEDULE_RUN_DONE" | "SCHEDULE_RUN_FAILED" | "SCHEDULE_RUN_SKIPPED" | "SCHEDULE_RUN_MISSED" | "SCHEDULE_RUN_DUPLICATE" | "SCHEDULE_RUN_DUPLICATE_BUSY" | "PRECHECK_SKIPPED" | "SCHEDULE_BATTERY_SWAP_NEXT" | "SCHEDULE_PRE_UNLOCK" | "SCHEDULE_RUN_LATE_REPORT" | "SHIFT_CHANGED" | "SHIFT_HANDOVER" | "SHIFT_SUBSTITUTED" | "SHIFT_SUBSTITUTE_FAILED" | "SHIFT_SUBSTITUTE_NONE" | "SHIFT_SENT_HOME" | "SHIFT_CHARGE_STARTED" | "SHIFT_RESTING" | "SHIFT_SOURCE_STILL_MOVING" | "SIM_EVENT_INJECTED" | "SIM_EVENT_LINK_RESTORED" | "SIM_EVENT_FORCE_EXPIRED" | "SIM_ROBOT_START_STALE" | "SIM_ROBOT_START_REJECTED" | "SIM_ROBOT_REMOVE_STALE" | "SIM_ROBOT_REMOVE_FAILED" | "SIM_ROBOT_REQUESTED" | "SIM_ROBOT_REGISTERED" | "SIM_ROBOT_RESUMED" | "SIM_ROBOT_REMOVED" | "SIM_VITALS_ADJUSTED" | "PHONE_PASS_ISSUED" | "PHONE_PASS_DENIED" | "MISSION_CREATED" | "MISSION_VERSION_CREATED" | "MISSION_ARCHIVED" | "SCENARIO_CREATED" | "SCENARIO_VERSION_CREATED" | "SCENARIO_ARCHIVED" | "APPROVAL_REQUESTED" | "APPROVAL_CANCELED" | "APPROVAL_STALE" | "SITE_CREATED" | "SITE_UPDATED" | "SITE_DELETED" | "BUILDING_CREATED" | "BUILDING_UPDATED" | "BUILDING_DELETED" | "FLOOR_CREATED" | "FLOOR_UPDATED" | "FLOOR_DELETED" | "MAP_VERSION_ROLLED_BACK" | "MAP_VERSION_APPROVED" | "MAP_VERSION_UPDATED" | "MAP_VERSION_MODEL_ATTACHED" | "LOGIN" | "LOGIN_FAILED" | "LOGOUT" | "TOKEN_REFRESHED" | "SESSION_REVOKED" | "PASSWORD_CHANGE_FAILED" | "PASSWORD_CHANGED" | "LOGIN_RATE_LIMITED" | "PASSWORD_CHANGE_RATE_LIMITED" | "USER_CREATED" | "USER_UPDATED" | "USER_ARCHIVED" | "ORG_SETTINGS_UPDATED" | "ROBOT_CREATED" | "ROBOT_UPDATED" | "ROBOT_ARCHIVED" | "ROBOT_RESTORED" | "AGENT_TOKEN_ROTATED" | "TAKE" | "RELEASE" | "REQUEST" | "ACCEPT" | "DECLINE" | "TIMEOUT" | "EXPIRE" | "LEASE_PERIOD_END" | "LEASE_OWNER_CHANGED" | "RUN_TAKE" | "RUN_PAUSE_TAKEOVER" | "RUN_HANDBACK" | "GIVE_OFFER" | "GIVE_ACCEPTED" | "GIVE_DECLINED" | "GIVE_TIMEOUT" | "GIVE_CANCELED" | "RUN_HANDOVER" | "RUN_HANDOVER_RECEIVED" | "RUN_HANDOVER_FAILED" | "STOP" | "STOP_CONFIRM_FAILED" | "AUDIT_DROPPED" | "AUDIT_QUARANTINED" | "HISTORY_STORAGE_BLOCKED" | "AGENT_HISTORY_STORAGE_BLOCKED" | "AGENT_INVENTORY_FAILED" | "AGENT_INVALID_HELLO" | "AGENT_CONNECTED" | "AGENT_RELINK_KEPT" | "AGENT_DISCONNECTED" | "AGENT_PROTOCOL_MISMATCH" | "AGENT_INVALID_FRAME" | "AGENT_BACKLOG_OVERFLOW" | "AGENT_EVENT" | "LEASE_MISMATCH" | "LEASE_REQUEST_STALE" | "LEASE_HELD" | "LEASE_REQUEST_COOLDOWN" | "LEASE_FREE" | "LEASE_REQUEST_PENDING" | "LEASE_REQUEST_REQUIRED" | "LEASE_NOT_APPROVER" | "LEASE_NO_APPROVER" | "LEASE_ADMIN_ONLY" | "LEASE_NOT_RECALLED" | "NOT_FOUND" | "POLICY_STALE" | "ROBOT_ARCHIVE_BUSY" | "ROBOT_AUTH_PENDING" | "ROBOT_OFFLINE" | "SERVER_BUSY" | "SUBSCRIPTION_REQUIRED" | "CMD_SEQ" | "CMD_RATE_LIMIT" | "CMD_DROPPED" | "SERVER_DRIVE_COMMAND" | "INPUT_SOURCE_DISABLED" | "STOP_GEN_MISMATCH" | "SERVER_LINK_LOST" | "LINK_LOSS_TIMEOUT" | "EXECUTOR_STALLED" | "PROTOCOL_MISMATCH" | "TRANSPORT_BACKPRESSURE" | "STOP_GEN_EXHAUSTED" | "LEASE_INVALID" | "BRIDGE_STATE_INVALID" | "LINK_BUFFER_DROPPED" | "SERVER_CLOSED" | "SERVER_RETRY" | "RUN_SENSOR_LOG_RECORDED" | "RUN_CONFIRMATION_REQUESTED" | "RUN_GAS_ALERT" | "RUN_CONFIRMATION_ANSWERED" | "RUN_CONFIRMATION_UNANSWERED" | "RUN_SERVER_CMD_IGNORED" | "VOICE_COMMAND" | "VOICE_SOURCE" | "RUN_COMPLETED" | "RUN_FAILED" | "ROUTE_DEVIATION" | "LINK_LOST" | "OPERATOR_DISCONNECTED" | "LEASE_HANDOVER" | "STOP_PRESSED" | "APPROVAL_DECIDED" | "EMERGENCY_RUN" | "BATTERY_LOW" | "SIM_JOINT_HOT" | "SIM_ROUTE_CONFLICT" | "SCENARIO_VERSION_AUTO_MAP" | "APPROVAL_STALE_ASSIGNMENT" | "ROBOT_DISCONNECTED_SIM" | "RUN_HANDBACK_AUTO" | "RUN_HANDBACK_PERIOD_END" | "APPROVAL_LEASE_AUTO" | "SIM_PAIR_REPAIRED" | "SIM_MAP_REGISTERED" | "SIM_MODEL_REJECTED" | "SIM_MODEL_REJECTED_DETACHED" | "SIM_LOW_BATTERY_RETURN" | "SIM_LOW_BATTERY_HANDOVER" | "LOW_BATTERY_RETURN_REQUIRED" | "LOW_BATTERY_HANDOVER_WAITING" | "SIM_LOW_BATTERY_HANDOVER_STARTED" | "SIM_LOW_BATTERY_HANDOVER_FAILED" | "STOP_LATCHED" | "NOTICE_DEMO_TEMP_CAUTION" | "NOTICE_DEMO_TEMP_WARNING" | "NOTICE_DEMO_PERSON_STOP" | "NOTICE_JOINT_TEMP_SPIKE" | "NOTICE_JOINT_TEMP_OUTLIER" | "NOTICE_STOP_REQUESTED" | "NOTICE_STOP_CONFIRMED" | "NOTICE_STOP_LATCHED" | "NOTICE_APPROVAL_REQUESTED" | "NOTICE_APPROVAL_DECIDED" | "NOTICE_APPROVAL_CANCELED" | "NOTICE_APPROVAL_STALE" | "NOTICE_ASSIGNMENT_STALE" | "NOTICE_LEASE_REQUESTED" | "NOTICE_LEASE_PERIOD_END" | "NOTICE_LEASE_OWNER_CHANGED" | "NOTICE_LINK_LOST" | "NOTICE_BATTERY_LOW" | "NOTICE_ROUTE_DEVIATION" | "NOTICE_RUN_FAILED" | "NOTICE_RUN_COMPLETED" | "NOTICE_ROBOT_FALL_OBSERVED";
export type ScenarioTargetErrorCode = "SIM_MAP_REQUIRES_SIM_ROBOT" | "SIM_SCENARIO_NO_ASSIGN" | "SCENARIO_MIXED_PURPOSE";
export type RunHandbackReason = "manual" | "hidden" | "disconnect" | "heartbeat" | "period_end";
export type RunStatus = "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED";
export type RunRecordStatus = "QUEUED" | "PREPARING" | "MOVING" | "AT_WAYPOINT" | "PERFORMING" | "WAIT_CONFIRM" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELED" | "ABORTED";
export type RunWaitReason = "LINK_LOST" | "STOPPED_BY_USER" | "RECORDING_UNAVAILABLE" | "SIM_SELF_STOP";
export type RunFailCode = "NAV_GOAL_REJECTED" | "NAV_ROUTE_FAILED" | "NAV_TIMEOUT" | "LOCALIZATION_LOST" | "BATTERY_LOW" | "DEVICE_MISSING" | "OPERATOR_ABORT" | "PAUSE_TIMEOUT" | "FLOOR_TRANSITION_FAILED" | "NAV_UNAVAILABLE" | "MAP_VERSION_MISMATCH" | "FLOOR_TRANSITION_UNSUPPORTED" | "PLAN_UNAVAILABLE" | "RECORDING_REJECTED" | "OPERATOR_RETURN";
export type RunRejectCode = "NOT_CONTROLLER" | "FORBIDDEN" | "RUN_ACTIVE" | "RUN_CONFLICT" | "RUN_NOT_FOUND" | "RUN_STATE_CONFLICT" | "RUN_OWNER_MISMATCH" | "RESUME_REJECTED" | "UNSUPPORTED_OPERATION" | "RECORDING_UNAVAILABLE" | "NAV_UNAVAILABLE" | "MAP_VERSION_MISMATCH" | "FLOOR_TRANSITION_UNSUPPORTED" | "PLAN_UNAVAILABLE";
export type RunReportTransientCode = "RUN_REPORT_SEQUENCE" | "RUN_REPORT_STORAGE";
export type RunReportPermanentCode = "RUN_REPORT_OWNER" | "RUN_REPORT_MAP" | "RUN_REPORT_PLAN" | "RUN_REPORT_STATE" | "RUN_REPORT_STEP" | "RUN_REPORT_PROVENANCE" | "RUN_REPORT_CONFLICT" | "RUN_REPORT_INSTANCE" | "RUN_REPORT_ROBOT" | "RUN_REPORT_NOT_FOUND" | "RUN_REPORT_INVALID";
export type ScreenMessage = ScreenSub | ScreenLease | ScreenRespond | ScreenGiveList | ScreenGive | ScreenGiveRespond | ScreenCmd | ScreenUnlock | ScreenPing | ScreenPosture | ScreenAction | ScreenGait | ScreenRunStart | ScreenRunControl | ScreenGoal | ScreenGoalCancel;
export type AgentMessage = AgentHello | AgentState | AgentPing | AgentEvent | AgentRunUpdate | AgentCmdAck | AgentMedia | AgentPhoneRevokeAck | AgentMappingUpdate | AgentVoiceReply | AgentGoalState;
export type PhoneMessage = PhoneHello | PhoneLease | PhoneStop | PhoneRespond | PhoneCommand | PhoneUnlock | PhonePing | PhoneRunStart | PhoneRunStartV2 | PhoneRunControl | PhoneRunConfirm;
export type ServerAgentMessage = AgentLease | AgentCommand | AgentStop | AgentUnlock | AgentFollowCapture | AgentServerPing | AgentStreams | AgentPhoneRevoke | RunRecorded | RunReportRejected | AgentFieldApproval | AgentMappingCommand | AgentPosture | AgentAction | AgentGait | AgentRunStart | AgentRunControl | AgentLimits | AgentSimCharge | AgentSimEvent | AgentVoiceRouting | AgentVoiceWake | AgentMapAlignment | AgentGoal | AgentGoalCancel | AgentGoalAuth | AgentRttEcho;
export type VoiceCommand = "forward" | "back" | "left" | "right" | "turn_left" | "turn_right" | "turn_around" | "resume" | "return" | "sit" | "stand" | "lie_down" | "go_to" | "follow" | "Stretch" | "Hello" | "Heart" | "Greet" | "stop" | "status" | "pair_qr";
export type VoiceErrorCode = "VOICE_AUDIO_INVALID" | "VOICE_UNAVAILABLE" | "VOICE_BUSY";
export type VoiceBodyCommand = "forward" | "back" | "left" | "right" | "turn_left" | "turn_right" | "turn_around" | "resume" | "return" | "sit" | "stand" | "lie_down" | "go_to" | "follow" | "Stretch" | "Hello" | "Heart" | "Greet";
export type VoiceAction = "Stretch" | "Hello" | "Heart" | "Greet";
export type SlamMessage = SlamPointCloudHeader | SlamPoseFrame | SlamStatus;
export type MediaMessage = MediaVideoFrame | MediaPointCloudHeader | MediaStatus;
export type MediaChannel = "rgb" | "external" | "lidar" | "depth";
export type MediaSource = "d435i_rgb" | "go2_front" | "gazebo_external" | "l1" | "go2_depth" | "depth_anything_v2_small";
export type ExecutionCapabilityKey = "wait" | "photo.rgb" | "photo.depth" | "operator_confirm" | "sensor_log.rgb" | "sensor_log.depth" | "sensor_log.lidar" | "sensor_log.battery" | "gait.classic" | "gait.sport" | "gait.start" | "gait.ame2" | "gas.virtual";
export type GaitName = "classic" | "sport" | "start" | "ame2";
export type GaitRejectCode = "GAIT_MOVING" | "GAIT_NOT_STANDING" | "GAIT_NOT_READY" | "GAIT_LATCHED" | "GAIT_BUSY" | "GAIT_UNSUPPORTED" | "GAIT_CANCELLED" | "GAIT_LEASE_LOST" | "GAIT_TIMEOUT" | "GAIT_SDK_ERROR" | "GAIT_NOT_ALLOWED" | "GAIT_SCANNING";
export type ScheduleKind = "CONFIRMED" | "DRAFT" | "BATTERY_SWAP" | "MAINTENANCE";
export type AvailabilityState = "FREE" | "BUSY" | "CHARGING" | "OFFLINE" | "MAINTENANCE";
export type EstimateSource = "MEASURED" | "TABLE_UNMEASURED";
export type LowlevelAction = "Sit" | "RiseSit" | "StandUp" | "StandDown" | "Stretch" | "Hello" | "Heart" | "Greet" | "Damp";
export type ControlMode = "FACTORY" | "LOWLEVEL";
export type FactoryUnsupportedAction = "Greet";
export type LowlevelQuery = "CheckMode" | "AutoRecoveryGet";
export type PairingPollResult = PairingWaiting | PairingPaired;
export type PairingWifiStage = "SWITCHING" | "JOINED" | "RETURNED";
export type PairingWifiReason = "NETWORK_NOT_FOUND" | "AUTH_FAILED" | "TIMEOUT" | "SERVER_UNREACHABLE" | "QR_EXPIRED" | "QR_REUSED" | "QR_INVALID" | "WIFI_TOOL_FAILED";
export type PairingOfferState = "WAITING" | "READ" | "PAIRED" | "EXPIRED" | "FAILED";
export type ClipStatus = "PENDING" | "READY" | "FAILED" | "NOT_BUILT";
export type RecordsNotBuiltCode = "CLIP_PIPELINE_NOT_BUILT" | "JOINT_LOG_NOT_BUILT";
export type RouteRecoveryErrorCode = "AUTH_REQUIRED" | "FORBIDDEN" | "NOT_ROBOT_OWNER" | "LEASE_MISMATCH" | "RUN_NOT_ALLOWED" | "FIELD_APPROVAL_REQUIRED" | "PHONE_DIRECT_REQUIRED" | "NOT_FOUND" | "RUN_NOT_FOUND" | "RUN_STATE_CONFLICT" | "NO_NEXT_WAYPOINT" | "REAL_ROBOT_SCHEDULE_DISABLED" | "RUN_STOPPED" | "RUN_MOVING" | "RUN_BATTERY_LOW" | "RUN_ASSIGNMENT_INVALID" | "RUN_UNSUPPORTED" | "RUN_PRECHECK_FAILED" | "RUN_SPEED_POLICY" | "FLOOR_TRANSITION_UNSUPPORTED" | "MAP_PROOF_UNAVAILABLE" | "VALIDATION" | "ROBOT_OFFLINE" | "RUN_NOT_DELIVERED" | "SERVER_BUSY" | "POLICY_STALE";
export type RunPrecheckKey = "BATTERY" | "LOCALIZATION" | "MAP_VERSION" | "DEVICES";
export type EventExportFormat = "csv" | "json";
export type EventExportJSON = Event[];
export type EventHistorySource = "sim_history";
