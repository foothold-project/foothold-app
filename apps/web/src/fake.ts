// 화면 자료 모양 + 아직 가짜인 묶음. USERS·ROBOTS 는 처음 비어 있고 로그인하면 서버 값(/me·/robots)으로 채운다(setServerData).
// 로봇 상태·조종권은 실시간 연결(rt.ts)이 얹는다. 폰 시나리오 카드는 아직 가짜(임무 탭 목록·편집은 /missions·/scenarios — screens/missions.tsx, 사건은 서버 /events — screens/history.tsx, 장소·지도는 /sites — screens/maps.tsx, 결재는 /approvals — screens/approvals.tsx).
import { noteTake } from './rt';
import type { ChargePose, CurrentRun, Device, Go2RobotInfo, Location, PhoneRelayState, RobotSummary, GaitName } from '../../contracts/ts';
/** 배터리 화면 표시(정수 %): 서버 값은 그대로 두고 그릴 때만. 0 초과 1 미만은 0 이 아니라 1(남아 있음을 숨기지 않음), 나머지는 반올림 */
export const batPct = (v: number) => (v > 0 && v < 1 ? 1 : Math.floor(v + 1e-6));   // 1 이상은 내림(높게 보이지 않게) · 소수 오차는 위 정수로
export type Role = 'ORG_ADMIN' | 'OPERATOR';
export type User = { id: string; name: string; role: Role; leaseSite?: 'factory' | 'tunnel' | 'overseas' | null };
/** 로봇 요약 상태(02 §4 «로봇 요약 상태와 실행 상태»). 끊긴 로봇이면 마지막 확인 값 */
export type Status = 'STOP_LATCHED' | 'ERROR' | 'TELEOP' | 'PAUSED' | 'RUNNING' | 'IDLE';
/** online = connection ONLINE. status null = 아직 상태를 받은 적 없음(연결 전). seenAt = 마지막 확인 시각. mission = current_run(끝나지 않은 실행) 이름.
 *  location·devices = 서버 요약값(구독 로봇은 실시간 state 가 덮음). null·빈 목록 = 받은 값 없음 — 화면은 지어내지 않는다.
 *  unknown = 지금 상태를 단정할 수 없음(rt.withLive): link 실시간 끊김, wait 첫 state 전, summary 구독 안 하는 로봇(목록 요약 값뿐).
 *  holder·listedAt = 목록 요약의 조종권자와 그 목록을 받은 시각(구독 안 하는 로봇의 조종권자 표시용).
 *  sim = 시뮬 로봇(서버 RobotSummary.simulation — «시뮬» 표시는 이 값만 쓴다, 05 §13.9) */
/** driving = 서버 목록 · 상세의 lease.driving(조종권을 가진 사람이 0 아닌 입력을 보낸 지 2 초 안). 화면 WS lease 알림에는 없음 */
export type Holder = { type: 'USER' | 'RUN'; id: string | null; name: string; driving?: boolean; /** 쥔 기기(서버 client_kind · 넘겨받기) */ kind?: 'web' | 'app' | 'phone' | 'none' };
export type Robot = { id: string; name: string; owner: string; ownerName?: string;
  leaseSupervisor?: boolean;
  /** 이름을 앱이 붙임(서버 기본 이름 「시뮬 <id 8>」 → simName) · 사람이 붙인 이름은 없음. 영어판에서 이 이름만 옮김(Codex 31e82e66 P3) */ autoName?: true;
  /** 서버 RobotSummary.default_gait(일정 · 임무에서 걷기 모드를 안 고르면 쓰는 값) · 옛 서버면 칸 없음 = undefined */ defaultGait?: GaitName | null;
  /** 서버 RobotSummary.shift_group(운용 조 · 12/02): ON_DUTY 근무조 · STANDBY 대기조 · 옛 서버면 칸 없음 = undefined(관제는 근무조로) */ shiftGroup?: 'ON_DUTY' | 'STANDBY';
  /** 서버 RobotSummary.max_speed_mps(로봇별 속도 상한 m/s · S19) · null = 기본 · 옛 서버면 칸 없음 = undefined */ maxSpeed?: number | null;
  /** 서버 RobotSummary.charge_pose(충전 자리 · 복귀가 가는 곳) · null = 정하지 않음 · 옛 서버면 칸 없음 = undefined */ chargePose?: ChargePose | null;
  /** 서버 RobotSummary.disconnected_at(시뮬 · 데모 「연결 끊기」 뒤 · 서버 f3b7e8c4) · 끊지 않았으면 null · 옛 서버면 undefined */ disconnectedAt?: string | null;
  /** 서버 목록 RobotSummary.lease_actions(받는 사람마다 · D11). lease 프레임 전 첫 값 — 검사는 rt leaseAction */
  leaseActions?: string | null;
  /** 서버 RobotSummary.measure_vy(선택 · 9d65e3ca): 붙은 에이전트가 hello drive_features 에 measure_vy 를 알림. 없으면 false */
  measureVy?: boolean;
  /** 서버 RobotSummary.agent_version · agent_seen_at · last_ssid(B2.3 로봇 설정 「연결」 · 실기만 · 서버 fix/b23-robot-link-1203). 받지 못하면 null · 옛 서버면 칸 없음 = null */
  agentVersion?: string | null; agentSeenAt?: string | null; lastSsid?: string | null;
  /** 서버 RobotSummary.wifi_signal(실기 · 데모 · 서버 fix/public-settings-check-srv-2327). 받지 못하면 null */ wifiSignal?: 'GOOD' | 'FAIR' | 'WEAK' | null;
  battery: number | null; online: boolean; seenAt: string; status: Status | null; mission?: string;
  /** 서버 요약 current_run 그대로(임무 이름 · 진행) · 없으면 null */
  run?: CurrentRun | null;
  /** 서버 status_since(그 status 를 서버가 처음 받은 시각 · ISO)와 그 값이 붙은 status. 서버가 안 주면(null · 칸 없음) null */
  statusSince?: { status: Status | null; at: string } | null;
  /** 서버 latch_reason(잠금 까닭 코드 · 잠기지 않으면 null). 서버가 안 주면 null */
  latchReason?: string | null;
  /** 서버 목록의 demo(데모 로봇 = 실기처럼 다룸 · 정지 대상). 서버가 안 주면 undefined = 모름 → 정지 쪽으로 */
  demo?: boolean;
  /** 서버 목록의 rehearsal(임시 예행 로봇 · 팀장 12/03 17:27): 시뮬 보기만 쓰고 목록 · 관제 · 근무조에는 안 넣음(toRobots 가 REHEARSAL 로 뗌) */
  rehearsal?: boolean;
  unknown?: 'link' | 'wait' | 'summary'; holder?: Holder | null; listedAt?: string; location?: Location | null; devices?: Device[]; sim?: boolean;
  phoneRelay?: PhoneRelayState | null; phoneRelayAt?: number;
  /** 실기 Go2 직접 값(서버 robot_info — 자세·상태 번호·넘어짐 추정, 표시만). 구독 로봇은 실시간 state 가 덮음 */
  robotInfo?: Go2RobotInfo | null;
  /** 서버가 이 실기 로봇의 웹 서버 경유 시험 조종을 켰음(10-30 SERVER-DRIVE — serverdrive.tsx). 서버가 true 로 줄 때만 */
  serverDrive?: boolean;
  /** 표시 전용: 누락·null 은 옛 서버 응답. 조종 허용 판단에는 쓰지 않음 */
  serverDriveBlocked?: RobotSummary['server_drive_blocked'];
  /** 호환용 옛 현장 승인 값(화면·관문에 쓰지 않음) · 기체번호 · 서버 주의 코드(목록 값) */
  approvalUntil?: string | null; serial?: string | null; attention?: string[] };
export type Tone = 'off' | 'ok' | 'warn' | 'bad';

export const ROLE_NAME: Record<Role, string> = { ORG_ADMIN: '총괄', OPERATOR: '운영 관리자' };
export const STATUS_NAME: Record<Status, string> = { STOP_LATCHED: '정지 잠금', ERROR: '오류', TELEOP: '사람 조종', PAUSED: '일시정지', RUNNING: '임무 중', IDLE: '대기' };

export const USERS: User[] = [];

export const ROBOTS: Robot[] = [];

export const userName = (id: string) => USERS.find((u) => u.id === id)?.name ?? ROBOTS.find((r) => r.owner === id)?.ownerName ?? '알 수 없음';
/** 담당자 이름(담당 없음이면 그렇게) */
export const ownerName = (r: Robot) => (r.owner ? r.ownerName ?? userName(r.owner) : '담당 없음');

/** 연결 끊김 문구: 끊긴 동안 상태를 단정하지 않고 «마지막 확인 + 미확인»(02 F-COM-02) */
export const lostText = (r: Robot) => `${r.name} 연결이 끊겼습니다. 마지막 확인: ${r.status ? STATUS_NAME[r.status] : '없음'}(${r.seenAt}). 지금 상태는 알 수 없습니다.`;
/** 띠에 올릴 끊김: 한 번이라도 상태를 받은 로봇만(받은 적 없으면 «연결 전» — 끊김 경보가 아님) */
export const lost = (r: Robot) => !r.online && !r.unknown && r.status != null;

/** 배터리 두 단계 문턱(mai 11/30 21:05): 서버 조직 설정 battery_low_pct(주의) · battery_critical_pct(경고). 받기 전 · 칸 없는 옛 서버는 서버 기본 20 · 10.
 *  경고 문턱이 주의 이상으로 저장돼 있으면 주의 문턱까지만(서버 robots.attention 과 같은 규칙) */
const BAT_DEFAULT = { low: 20, critical: 10 };
let bat = BAT_DEFAULT;
/** 임무 넘기기 받을 로봇의 배터리 문턱(W108 · mai 21:44): 조직 설정 run_min_battery_pct(실행 시작 최소 배터리) 초과만. 받기 전 · 칸 없는 옛 서버는 30(서버 넘기기 거절 값과 같음) */
const HANDOVER_MIN_DEFAULT = 30;
let handoverMin = HANDOVER_MIN_DEFAULT;
export const handoverMinBat = () => handoverMin;
export function setBatteryLevels(s: { battery_low_pct?: number; battery_critical_pct?: number; run_min_battery_pct?: number } | null) {
  const low = s?.battery_low_pct ?? BAT_DEFAULT.low;
  bat = { low, critical: Math.min(s?.battery_critical_pct ?? BAT_DEFAULT.critical, low) };
  handoverMin = s?.run_min_battery_pct ?? HANDOVER_MIN_DEFAULT;
}
/** 상태 표시 하나(03 UX §4): 회색 = 꺼짐, 주황 = 나빠짐, 빨강 = 잠금·끊김 */
export function robotStatus(r: Robot): { tone: Tone; text: string } {
  if (r.unknown === 'summary') return { tone: 'off', text: '확인 안 됨' };
  if (r.unknown === 'wait') return { tone: 'off', text: '상태 확인 중' };
  if (r.unknown) return { tone: 'bad', text: '상태 모름' };
  if (!r.online) return r.status ? { tone: 'bad', text: '끊김' } : { tone: 'off', text: '연결 전' };
  if (!r.status) return { tone: 'off', text: '상태 확인 중' };
  if (r.status === 'STOP_LATCHED' || r.status === 'ERROR') return { tone: 'bad', text: STATUS_NAME[r.status] };
  if (r.battery != null && r.battery < bat.critical) return { tone: 'bad', text: '배터리 매우 낮음' };
  if (r.battery != null && r.battery < bat.low) return { tone: 'warn', text: '배터리 낮음' };
  if (r.status === 'PAUSED') return { tone: 'warn', text: STATUS_NAME[r.status] };
  return { tone: r.status === 'IDLE' ? 'off' : 'ok', text: STATUS_NAME[r.status] };
}

/** 쉬는 시뮬 슬롯: 서버는 끝낸(IDLE) 슬롯을 담당을 비운 채 /robots 에 남긴다(설계). 화면의 로봇(PC·폰 목록, 그래서 STOP 후보도)에서 뺀다. 담당 없는 실기는 그대로(총괄이 봐야 함) */
export { eunNeun, iGa, eulReul } from './josa';
/** 끝난 run 상태(서버 TERMINAL_RUNS 와 같음 · ABORTED 는 계약 열거 밖이지만 서버가 씀) */
export const RUN_END = new Set<string>(['COMPLETED', 'FAILED', 'CANCELED', 'ABORTED']);
/** 임무 중 = 받은 state 가 있으면 그 run, 없으면(요약만 · 첫 state 전) 목록 current_run. 끝난 상태만 임무 없음(PAUSED 는 임무 중).
 *  관제 걷기(D1) · 정지 대상 · 끝낸 시뮬 슬롯이 같은 판정을 쓴다(서버 스케줄러는 담당 없는 로봇으로도 임무를 돌린다 · app-lx 22:06) */
/** 복귀 중 = 서버가 준 returning(인계 · 복귀로 남은 지점을 넘기고 충전 자리로 가는 실행 · 조정 12/04 04:30 · 04:36).
 *  받은 state.run 이 있으면 그것(목록 갱신을 기다리지 않음), 없으면 목록 current_run. 같은 실행의 목록 표시도 함께 본다 */
export const returningOf = (r: Pick<Robot, 'run'>, s?: { run?: { run_id: string; status: string; returning?: boolean | null } | null } | null) => {
  const live = s?.run ?? null;
  if (live) return !RUN_END.has(live.status) && (live.returning === true || (r.run?.returning === true && r.run.id === live.run_id));
  return r.run?.returning === true && !RUN_END.has(r.run.status);
};
export const runOn = (r: Pick<Robot, 'run'>, s?: { run?: { status: string } | null } | null) => { const rs = s ? s.run ?? null : r.run ?? null; return !!rs && !RUN_END.has(rs.status); };
/** 끝낸 시뮬 슬롯 = 담당 없는 사용자 시뮬 · 데모 아님 · 임무 없음. s = 받은 state(있으면) */
export const idleSim = (r: Pick<Robot, 'sim' | 'owner' | 'demo' | 'run'>, s?: { run?: { status: string } | null } | null) => !!r.sim && !r.owner && !r.demo && !runOn(r, s);

/** 조종할 수 없으면 이유(02 기능 §10: 운영자는 남의 로봇 조종 ×, 총괄은 모든 로봇 · 11/28). 할 수 있으면 null. 서버 관문(스위치 · 연결 확인 · 조종권)은 서버가 답한다 */
export function driveBlock(u: User, r: Robot): string | null {
  if (u.role !== 'ORG_ADMIN' && r.owner !== u.id) return `${r.owner ? `${ownerName(r)}님의 로봇입니다` : '담당자가 없는 로봇입니다'}. 내 로봇만 조종할 수 있습니다.`;
  if (r.unknown === 'link') return '서버 연결이 끊겨 조종할 수 없습니다. 네트워크를 확인하세요.';
  if (r.unknown) return '로봇 상태를 확인하는 중입니다. 잠시 뒤 다시 누르세요.';
  if (!r.online) return r.status ? '연결이 끊겨 조종할 수 없습니다. 현장에서 로봇 전원을 확인하세요.' : '로봇이 아직 연결되지 않아 조종할 수 없습니다. 현장에서 로봇 전원을 확인하세요.';
  return null;
}

/** 로봇 목록 범위(ADR-003 결정 2, 확정 10-25): 운영자는 내게 배정된 로봇만(scope=mine), 총괄은 전체(scope=all). 로그인·새로고침·목록 다시 받기 모두 이 값 */
/** 목록 범위: 모두 all(D11 lead 11/29 09:14 · 비담당 운영자도 남의 로봇에 조종권 요청). 남의 로봇은 보기 + 서버 lease_actions 단추만, 구독은 담당 로봇만(App mine) */
export const listScope = (_u: Pick<User, 'role'>): 'mine' | 'all' => 'all';
/** PC 관제 고르기(02 기능 §1.1): 받은 목록 그대로. 운영자 목록은 서버가 내 로봇만 주지만, 담당이 바뀌는 사이 남은 남의 로봇은 뒤로(보는 중) */
export const robotsFor = (u: User, list = ROBOTS) => (u.role === 'ORG_ADMIN' ? list : [...myRobots(u, list), ...list.filter((r) => r.owner !== u.id)]);
/** 폰·내 로봇 범위(02 기능 §1.2): 운영자는 담당 로봇만, 총괄은 전체(실기 포함 · 11/28) */
export const myRobots = (u: User, list = ROBOTS) => (u.role === 'ORG_ADMIN' ? list : list.filter((r) => r.owner === u.id));
const clock = (at?: string) => (at ? new Date(at).toTimeString().slice(0, 8) : '');   // 13:40:05(브라우저마다 같은 꼴)
/** 시뮬 로봇 화면 이름 «시뮬 로봇 N» — 서버 기본 이름 «시뮬 <id 앞 8자리>»의 16진 id 는 본문에 쓰지 않는다(U5). id = 로봇 id 또는 그 앞 8자리.
 *  N = 아는 시뮬 로봇(목록 ROBOTS + extra) id 순번. ponytail: 서버 요약에 슬롯 번호·월드가 없어 id 순 — 쓴 적 없는 슬롯이 앞이면 폰·PC 번호가 어긋날 수 있다, 서버가 슬롯 번호를 주면 그 값으로 */
export function simName(id: string, extra: string[] = []) {
  const ids = [...new Set([...ROBOTS.filter((r) => r.sim).map((r) => r.id), ...extra])].sort(), i = ids.findIndex((x) => x.startsWith(id.slice(0, 8)));
  return i < 0 ? '시뮬 로봇' : `시뮬 로봇 ${i + 1}`;
}
/** 화면에 쓸 로봇 이름: 기본 이름 그대로인 시뮬 로봇만 simName, 사람이 붙인 이름은 그대로 */
export const robotName = (r: Pick<RobotSummary, 'id' | 'name' | 'simulation'>, sims: string[] = []) => (r.simulation && r.name === `시뮬 ${r.id.slice(0, 8)}` ? simName(r.id, sims) : r.name);
/** 서버 로봇 요약(05 §3) → 화면 값. 층은 이름을 줄 서버 자료가 아직 없어 쓰지 않는다. sims = 같은 목록의 시뮬 로봇 id(번호 매김) */
export const toRobot = (r: RobotSummary, sims: string[] = []): Robot => ({
  id: r.id, name: robotName(r, sims), ...(robotName(r, sims) !== r.name ? { autoName: true as const } : {}), owner: r.owner?.id ?? '', ownerName: r.owner?.display_name,
  defaultGait: (r as { default_gait?: GaitName | null }).default_gait,
  maxSpeed: r.max_speed_mps,
  shiftGroup: r.shift_group,
  chargePose: r.charge_pose,
  disconnectedAt: r.disconnected_at,
  battery: r.battery?.soc ?? null, online: r.connection === 'ONLINE', seenAt: clock(r.location?.updated_at ?? r.battery?.updated_at), status: r.status,
  mission: r.current_run && !r.current_run.returning ? `${r.current_run.scenario_name} ${r.current_run.progress.done}/${r.current_run.progress.total}` : undefined, run: r.current_run ?? null,   // 복귀 실행(returning)은 임무 진척이 아님(조정 12/04 04:30)
  holder: r.lease && { type: r.lease.holder_type === 'RUN' ? 'RUN' : 'USER', id: r.lease.user?.id ?? null, name: r.lease.user?.display_name ?? '', driving: (r.lease as { driving?: boolean }).driving === true },   // driving: 계약 생성물에 오기 전이라 선택 칸으로 읽음
  listedAt: clock(new Date().toISOString()), location: r.location, devices: r.devices, sim: r.simulation,
  phoneRelay: r.phone_relay ?? null, phoneRelayAt: performance.now(), robotInfo: r.robot_info ?? null,
  serverDrive: r.server_drive_allowed === true,
  serverDriveBlocked: r.server_drive_blocked,
  approvalUntil: r.field_approval_expires_at ?? null, serial: r.robot_serial ?? null, attention: r.attention,
  statusSince: sinceOf(r), latchReason: (r as RobotSummary & { latch_reason?: string | null }).latch_reason ?? null,
  demo: (r as RobotSummary & { demo?: boolean }).demo,
  rehearsal: (r as { rehearsal?: boolean }).rehearsal === true || undefined,
  measureVy: (r as { measure_vy?: boolean }).measure_vy === true,
  ...linkOf(r),   // 계약 생성물에 칸이 오기 전 · 없으면 false
  leaseActions: ((x) => (noteTake(x), x ?? null))((r as RobotSummary & { lease_actions?: string | null }).lease_actions),   // noteTake = s20 서버(take) 알아 둠   // 계약 생성물에 오기 전이라 선택 칸으로 읽음(D11)
  leaseSupervisor: r.lease_supervisor === true,
});
// B2.3 실기 연결 정보(계약 생성물에 오기 전이라 선택 칸으로 읽음 · 글자가 아니거나 비면 null)
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const SIGNALS = ['GOOD', 'FAIR', 'WEAK'] as const;
const linkOf = (r: RobotSummary) => { const x = r as { agent_version?: unknown; agent_seen_at?: unknown; last_ssid?: unknown; wifi_signal?: unknown };
  return { agentVersion: str(x.agent_version), agentSeenAt: str(x.agent_seen_at), lastSsid: str(x.last_ssid),
    wifiSignal: SIGNALS.find((v) => v === x.wifi_signal) ?? null }; };
// status_since: 서버 RobotSummary 의 선택 칸(계약 생성물에 오기 전이라 여기서 선택 칸으로 읽음)
const sinceOf = (r: RobotSummary & { status_since?: string | null }) => (typeof r.status_since === 'string' && r.status_since ? { status: r.status, at: r.status_since } : null);
/** 임시 예행 로봇(내 것만 서버가 줌): 목록 · 관제 · 근무조 · 로봇 탭에 넣지 않고 시뮬 보기만 이 배열을 씀 */
export const REHEARSAL: Robot[] = [];
export const toRobots = (l: RobotSummary[]) => {
  const sims = l.filter((r) => r.simulation).map((r) => r.id), all = l.map((r) => toRobot(r, sims));
  REHEARSAL.splice(0, REHEARSAL.length, ...all.filter((r) => r.rehearsal));
  return all.filter((r) => !r.rehearsal);
};

/** 로그인 뒤 서버 값으로 바꿔 끼움 */
export function setServerData(me: User, robots: Robot[]) {
  USERS.splice(0, USERS.length, me);
  ROBOTS.splice(0, ROBOTS.length, ...robots);
}
/** 세션이 끝나면(로그아웃·401) 이전 사용자·로봇을 메모리에서 지움 — 다음 사람에게 남지 않게 */
export const clearServerData = () => { USERS.length = 0; ROBOTS.length = 0; REHEARSAL.length = 0; };
