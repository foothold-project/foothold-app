// 서버 REST 클라이언트 하나(05 API §1·§2·§3·§8). 웹은 쿠키 fh_s(HttpOnly) + 변경 요청마다 X-FH-CSRF.
// CSRF 값은 로그인 응답 또는 새로고침 뒤 GET /auth/session 에서 받는다(apps/server/README). 타입은 계약 생성물만 쓴다.
import type { MapAlignment, MapAlignmentSet, MappingPostJob, RobotWake } from '../../contracts/ts';
import type { Action, Assignment, AssignmentCreate, ApiError, Approval, ApprovalDetail, ApprovalList, Dashboard, Event, EventList, ExternalCameraViewRequest, FloorCreate, FloorPatch, LoginResponse, MapBuilding, MapDiff, MapFeatures, MapFloor, MapRollback, MapSite, MapUpload, MapVersion, MapVersionCreate, MapVersionMetaPatch, Me, MePatch, Mission, MissionWrite, NotificationList, NotificationsRead, OrgSettings, OrgSettingsPatch, PairingClaimed, PasswordChange, RobotInstallerInfo, PhonePassRequest, PhonePassResponse, RobotOwnerCandidate, RobotPatch, RobotSummary, RunHistory, RunPrecheckResult, Scenario, ScenarioPreview, ScenarioWrite, Session, SessionInfo, SimCatalog, SimRobot, SimRobotList, SimStartRequest, SiteTree, Terrain, TerrainWrite, TrashItem, TrashList, User, UserCreate, UserListItem, UserPasswordReset, UserPatch, VoxelCells, VoxelMapImport, MappingProgress, MappingStart, MappingTilePage, MappingVoxelPage, MappingBundleLink, MappingGrid, MappingOdom, MapTrailList } from '../../contracts/ts';

// 구역 지키기 1차(RB-ZONE-WEB 11-12) — 타입은 계약 생성물 그대로(정본 apps/server/ZONES.md)
export type { ScenarioMapUpdate as MapUpdate, ZoneGrid, MapSimulationTwin as SimTwin, ZoneOverlaps } from '../../contracts/ts';
import type { ZoneGrid, MapSimulationTwin as SimTwin, ZoneOverlaps } from '../../contracts/ts';
import type { MissionReportList, MissionReportRecord, MissionReportWrite } from '../../contracts/ts';
import type { GaitName } from '../../contracts/ts';
/** GET /robots/archived 한 줄(계약 ts 에 아직 없음 · W4 계약 메모 그대로) */
export type ArchivedRobot = { id: string; name: string; model: string; simulation: boolean; demo: boolean; robot_serial: string | null; owner: { id: string; display_name: string } | null; archived_at: string };
/** 현장 네트워크 한 줄 = 계약 SiteNetwork(통합 가지 계약에 들어옴 · OrgSettings.networks). 비밀번호 칸은 없다.
 *  WIFI 만 ssid · LTE 만 apn(다른 종류는 null) · priority 1~99(작을수록 먼저) · note 64 자 이하 · 최대 32 줄 · 같은 망 두 번 불가 */
import type { SiteNetwork } from '../../contracts/ts';
import type { VoiceResult } from '../../contracts/ts';
import type { AppDownload, AppLink, ClipStorage, SystemInfo } from '../../contracts/ts';
export type AppKind = AppDownload['kind'];
export type RunPrecheck = { ok: boolean; simulation: boolean; items: { key: string; name: string; ok: boolean; message: string }[] };
export type { SiteNetwork };
export type OrgNet = OrgSettings;
import type { Estimate, EstimateRequest, RobotAvailabilityList, ScheduleDay, ScheduleSlot, ScheduleSlotCreate, ScheduleSlotPatch } from '../../contracts/ts';
type AccountPreferences = User & Partial<Pick<Me, 'notify_prefs'>>;

/** 저장된 지도 묶음 설명(서버 mapping_storage.py manifest — 계약 생성 타입 없음, 웹이 쓰는 칸만) */
export type SlamManifest = Pick<MappingBundleLink, 'session_id' | 'source' | 'revision' | 'slam_save' | 'completeness'> & {
  voxel_count: number; floor_z: number; grid: Omit<MappingGrid, 'cells'>; odom: MappingOdom | null };

const BASE = '/api/v1';
type PairingOfferWire = import('../../contracts/ts').PairingOffered;
type PairingStatusWire = import('../../contracts/ts').PairingOfferStatus;
// Wi-Fi QR 계약(PairingSetupQr · wifi_stage …)은 계약 생성물 그대로. 서버가 None 칸을 빼고 보낼 수 있어(exclude_none) 그 칸만 선택 칸으로 읽는다.
export type PairingSetup = Omit<import('../../contracts/ts').PairingSetupQr, 'wifi_only'> & { wifi_only?: true | null };
export type PairingOffered = Omit<PairingOfferWire, 'setup'> & { setup?: PairingSetup | null };
export type PairingWifiReason = NonNullable<PairingStatusWire['wifi_reason']>;
export type PairingOfferStatus = Omit<PairingStatusWire, 'wifi_stage' | 'wifi_reason' | 'wifi_only'> & {
  wifi_stage?: PairingStatusWire['wifi_stage'];
  wifi_reason?: PairingWifiReason | null;
  wifi_only?: boolean;
};
type PairingWifiRequest = { network: { ssid: string }; robot_id?: string };
// PC · 폰 짝 맺기 세션(wifilink-1202 · 서버 가지 vfxpedia/pairing-link-server). 계약 생성물이 웹 기준 가지에 합쳐지기 전까지 쓰는 REST 필드.
// 서버는 없는 칸을 빼고 보낸다(exclude_none) → 모두 선택 칸으로 읽는다.
export type NearbyWifiNetwork = { ssid: string; signal: number; locked: boolean };
export type PairingSide = 'PC' | 'PHONE';
export type PairingSealed = { by: PairingSide; nonce: string; data: string; mac: string };
export type PairingLink = {
  link_id: string; expires_at: string; rev: number; step?: 'PICK' | 'QR';
  phone?: { label: string; joined_at: string } | null; networks?: NearbyWifiNetwork[] | null;
  ssid?: string | null; ssid_by?: PairingSide | null; hotspot?: boolean;
  offer_id?: string | null; sealed?: PairingSealed | null; sealed_expires_at?: string | null; robot_id?: string | null;
};
export type PairingLinkUpdate = { networks?: NearbyWifiNetwork[]; ssid?: string; hotspot?: boolean; offer_id?: string; sealed?: PairingSealed; clear?: true; robot_id?: string };
/** 오류 본문이 없을 때(중간 프록시 오류 등)만 쓰는 문구. 서버 message 가 있으면 그것을 그대로 보인다(§1.4) */
/** 서버 글이 없을 때 채우는 글(이 글이면 서버 글 없음) */
export const fallbackText = (status: number) => FALLBACK[status] ?? '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요.';
const FALLBACK: Record<number, string> = {
  401: '로그인이 필요합니다. 다시 로그인하세요.',
  403: '권한이 없습니다. 총괄 운영 관리자에게 문의하세요.',
  429: '요청이 많습니다. 잠시 뒤 다시 시도하세요.',
};
const NETWORK = '서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.';
const SLOW = '서버가 제시간에 답하지 않았습니다.';
const BROKEN = '서버 응답을 끝까지 읽지 못했습니다. 처리됐을 수 있으니 목록을 다시 확인하세요.';
/** 알림 한 번 받기 제한시간 — 다음 폴링은 이 요청이 끝난 뒤(screens/history.tsx Bell) */
export const NOTE_MS = 10_000;
/** 지도 읽기 / 지도 파일 보내기·판 저장 제한시간. 쓰기는 서버 수신 마감(30 s, 넘으면 408)과 변환 시간보다 길게 — 서버 답이 먼저 오게 */
export const MAP_READ_MS = 20_000, MAP_WRITE_MS = 60_000;
/** 3D 지도 파일 올리기 — 서버 수신 마감(60 s) + 지도·지형 변환보다 길게 */
export const VOXEL_WRITE_MS = 180_000;
/** 시뮬 띄우기·정리 제한시간 — 서버의 관리자 중계 쓰기 한도(180 s, 05 §13.9)보다 길게, 서버 답이 먼저 오게 */
export const SIM_WRITE_MS = 200_000;
/** 결재 목록 한 쪽 — 항목마다 상세(층·판 번호)를 따로 받으므로 작게 */
export const APPROVAL_PAGE = 20;
/** 임무·시나리오 목록 한 쪽 */
export const PLAN_PAGE = 50;

/** 화면에 그대로 보여도 되는 오류. status 0 = 서버에 닿지 못했거나 성공 답을 끝까지 못 읽음(처리됐을 수 있음), said = 서버가 계약 오류 본문(error.code)으로 답함.
 *  detail = 서버 오류 본문의 detail(지도 요소 오류의 element·elements 등) */
/** 서버에 그 길이 아직 없음 (라우트 404 · 501). 서버가 알고 낸 404(code 있음)는 아님 */
export const notBuilt = (f: { status: number; code: string }) => f.status === 501 || (f.status === 404 && (f.code === 'NOT_FOUND' || f.code === 'INTERNAL_ERROR'));
export class ApiFail extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly said = false, readonly detail?: Record<string, unknown>) { super(message); }
}

let csrf: string | null = null;
/** 서버가 말하기(POST /robots/{id}/voice)를 지원하는가: 계약 SessionInfo.features.voice (SessionFeatures · threadfin 25846c07) 가 true 일 때만.
 *  옛 서버(칸 없음)는 false (lead 17:51 (가)). 로그인 답(LoginResponse)에는 칸이 없어 로그인 뒤 GET /auth/session 을 한 번 더 읽는다.
 *  보낸 뒤 404 NOT_FOUND 이면 이 세션 동안 끔(안전망 (나)) */
let voiceOn = false;
const voiceSubs = new Set<() => void>();
const setVoiceOn = (v: boolean) => { if (v !== voiceOn) { voiceOn = v; voiceSubs.forEach((f) => f()); } };
/** 고정 속도 측정(서버 measure-vy): SessionInfo.features.measure_vy 가 true 일 때만 측정 단추를 연다(조정 19:18 · 계약 생성물에 칸이 오기 전에도 읽음). 없으면 실기 · 시뮬 · 데모 모두 잠금 */
let measureOn = false;
const measureSubs = new Set<() => void>();
export const measureFeature = { get: () => measureOn, sub: (f: () => void) => { measureSubs.add(f); return () => { measureSubs.delete(f); }; } };
/** 세션 기능 칸을 읽는다(로그인 뒤 GET /auth/session · 실패 = 모두 끔) */
export const featuresOf = (r: Partial<Pick<SessionInfo, 'features'>> | null | undefined) => {
  setVoiceOn(r?.features?.voice === true);
  const m = (r?.features as { measure_vy?: boolean } | undefined)?.measure_vy === true;   // 계약 칸(선택 · 없으면 false) · 생성물에 오기 전
  if (m !== measureOn) { measureOn = m; measureSubs.forEach((f) => f()); }
  const d = (r?.features as { demo?: boolean } | undefined)?.demo === true;
  if (d !== demoOn) { demoOn = d; demoSubs.forEach((f) => f()); }
};
/** 채용 데모 서버: SessionInfo.features.demo 가 true 일 때만 (운영 서버는 칸을 싣지 않음 · demo.tsx) */
let demoOn = false;
const demoSubs = new Set<() => void>();
export const demoFeature = { get: () => demoOn, sub: (f: () => void) => { demoSubs.add(f); return () => { demoSubs.delete(f); }; } };
export const voiceFeature = { get: () => voiceOn, sub: (f: () => void) => { voiceSubs.add(f); return () => { voiceSubs.delete(f); }; }, off: () => setVoiceOn(false) };
let authLost = (_why?: string) => {};
/** 로그인·세션 확인 밖의 요청이 401 이면 부른다 — 화면은 로그인으로. why = 로그인 화면에 보일 이유(없으면 기본 문구) */
export const onAuthLost = (f: (why?: string) => void) => { authLost = f; };
let restOk = () => {};
/** REST 가 2xx 로 답할 때마다 부른다(W142 · mai 05:48 가): 실시간 연결이 끊긴 채 기다리면 rt 가 한 번 앞당겨 다시 잇는다. api 는 rt 를 가져오지 않는다(순환 없음) */
export const onRestOk = (f: () => void) => { restOk = f; };
/** 로그인이 끝났다(401·실시간 4401·비밀번호 변경) — CSRF 를 버리고 화면은 로그인으로 */
const ended = new Set<() => void>();
/** 로그인 세션이 끝날 때(만료 · 로그아웃) 비울 것(받아 둔 3D 모형 등) */
export const onAuthEnd = (f: () => void) => { ended.add(f); };
const endAuth = () => { csrf = null; featuresOf(null); ended.forEach((f) => f()); };   // 로그아웃 · 만료 = 세션 기능 칸 모두 끔(말하기 · 측정)
export const expireAuth = (why?: string) => { endAuth(); authLost(why); };
/** 지금 로그인 세션 표식(CSRF 값) — 늦게 온 답이 같은 로그인 세션의 것인지 견줄 때만. 화면·로그에 내지 않는다 */
export const authMark = () => csrf;

/** ms = 답을 기다리는 한도(넘으면 끊고 TIMEOUT), cancel = 부른 쪽이 거둠(세션이 끝남 등 — CANCELED, 401 이어도 로그인 정리 안 함).
 *  file = 성공 본문을 JSON 대신 Blob 으로(CSV 내려받기 — 실패 본문은 그대로 오류 JSON). raw = 본문을 JSON 대신 이 Content-Type 의 원시 바이트로(지도 올리기) */
type Opt = { ms?: number; cancel?: AbortSignal; file?: boolean; bin?: boolean; raw?: string; match?: number; key?: string };   // bin = 성공 본문을 ArrayBuffer 로(3D 모형 GLB)   // match = If-Match 판(임무·시나리오 PUT, §1.3), key = Idempotency-Key(같은 시도 재전송엔 같은 키)
async function call<T>(method: string, path: string, body?: unknown, { ms, cancel, file, bin, raw, match, key }: Opt = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = raw ?? 'application/json';
  if (match !== undefined) headers['If-Match'] = `"${match}"`;
  if (key) headers['Idempotency-Key'] = key;
  if (method !== 'GET' && csrf) headers['X-FH-CSRF'] = csrf;
  if (cancel?.aborted) throw new ApiFail(0, 'CANCELED', NETWORK);
  const stop = new AbortController(), timer = ms ? setTimeout(() => stop.abort(), ms) : undefined, off = () => stop.abort();
  cancel?.addEventListener('abort', off);
  let res: Response, data: unknown;
  try {
    const lost = () => (cancel?.aborted ? new ApiFail(0, 'CANCELED', NETWORK) : stop.signal.aborted ? new ApiFail(0, 'TIMEOUT', SLOW) : new ApiFail(0, 'NETWORK', NETWORK));
    try {
      res = await fetch(BASE + path, { method, headers, credentials: 'same-origin', cache: 'no-store', signal: stop.signal, body: body === undefined ? undefined : raw ? body as Blob : JSON.stringify(body) });
    } catch { throw lost(); }
    seenDate(res.headers?.get?.('Date'));
    // 성공 본문을 받다 끊기거나(헤더 뒤 단절·받는 중 마감) 깨졌으면 실패(null 성공으로 넘기지 않음 — 쓰기면 처리됐을 수 있다).
    // 빈 성공 본문은 null 그대로, 실패 응답의 본문은 못 읽어도 상태 코드로. 204 도 아래 취소 검사를 거친다(늦게 끝난 쓰기)
    if (file && res.ok) data = await res.blob().catch(() => { throw lost(); });
    else if (bin && res.ok) data = await res.arrayBuffer().catch(() => { throw lost(); });
    else if (res.status !== 204) {
      const text = await res.text().catch(() => { if (res.ok) throw lost(); return ''; });
      try { data = text ? JSON.parse(text) : null; } catch { if (res.ok) throw new ApiFail(0, 'BAD_BODY', BROKEN); data = null; }
    }
  } finally { clearTimeout(timer); cancel?.removeEventListener('abort', off); }
  if (cancel?.aborted) throw new ApiFail(0, 'CANCELED', NETWORK);   // 거둔 뒤 온 답(앞 세션의 401 등)은 반영하지 않는다
  if (res.ok) { restOk(); return data as T; }
  const e = (data as Partial<ApiError> | null)?.error;
  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/session') expireAuth();
  throw new ApiFail(res.status, e?.code ?? 'INTERNAL_ERROR', e?.message || fallbackText(res.status), typeof e?.code === 'string', e?.detail ?? undefined);
}

/** 목록 쪽 넘김(§1.5)을 끝까지 */
async function pages<T>(path: string, cancel?: AbortSignal, ms?: number) {
  const all: T[] = [];
  for (let cursor: string | null = ''; cursor != null;) {
    const r: { items: T[]; next_cursor: string | null } = await call('GET', `${path}${path.includes('?') ? '&' : '?'}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, { cancel, ms });
    all.push(...r.items); cursor = r.next_cursor;
  }
  return all;
}

export type Plan = 'missions' | 'scenarios';
type PlanOf = { missions: Mission; scenarios: Scenario };
type WriteOf = { missions: MissionWrite; scenarios: ScenarioWrite };
/** 서버 시계(마지막 응답의 Date 헤더 · 초 단위) + 그 뒤 흐른 시간(단조 시계). 브라우저 시계와 서버 시각을 견주지 않을 때 씀(재검토 C) */
let serverClock: { at: number; mono: number } | null = null;
const seenDate = (h: string | null | undefined) => { const at = h ? Date.parse(h) : NaN; if (Number.isFinite(at)) serverClock = { at, mono: performance.now() }; };
/** 휴대폰 브라우저인가: userAgentData.mobile 이 있으면 그 값, 없으면 UA 의 Mobi · Android · iPhone (조정 23:53) */
const phoneUa = () => { const m = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile; return typeof m === 'boolean' ? m : /Mobi|Android|iPhone/.test(navigator.userAgent); };
/** 지도 판 승인 뒤 알림(W72 · 서버 reloc 5e39ed05): 새 판이 승인되면 서버가 그 층에 맞춘 실기 로봇의 맞춤을 지우고 ROBOT_UPDATED 를 보내지 않는다.
 *  이 앱에서 승인 · 승인 판 저장 · 되돌리기 · 3D 지도 올리기가 성공하면 듣는 화면(로봇 탭)이 맞춤을 다시 읽는다. 판 상태는 따지지 않음(다시 읽기는 가벼움) */
const approvedFns = new Set<() => void>();
export const onMapApproved = (f: () => void) => { approvedFns.add(f); return () => { approvedFns.delete(f); }; };
export const tellMapApproved = () => { approvedFns.forEach((f) => f()); };
const told = <T,>(x: T) => { tellMapApproved(); return x; };
export const api = {
  /** 지금 서버 시각 추정(ms) · Date 헤더를 아직 못 받았으면 null */
  serverNow: (): number | null => (serverClock ? serverClock.at + performance.now() - serverClock.mono : null),
  /** 앱(WebView, UA FootholdApp/<판> — screens inApp)도 쿠키 세션이라 client 는 'web'(서버 'app' = Bearer 토큰). 기기 이름만 «FOOTHOLD 앱 <판>»으로 나눈다 */
  async login(username: string, password: string) {
    const app = /\bFootholdApp\/(\S+)/.exec(navigator.userAgent)?.[1];
    const r = await call<LoginResponse>('POST', '/auth/login', { username, password, client: 'web', device_label: app ? `FOOTHOLD 앱 ${app}`.slice(0, 128) : phoneUa() ? '휴대폰 브라우저' : 'PC 브라우저' });   // 화면에 보이는 기기 이름(실패 목록 11 · 조정 23:53 · 계약 값 client 는 'web' 그대로)
    csrf = r.csrf_token;
    void call<SessionInfo>('GET', '/auth/session').then(featuresOf, () => featuresOf(null));   // 기능 칸만(실패하면 말하기 숨김)
    return r;
  },
  /** 새로고침·새 탭: 쿠키로 CSRF 다시 받기. 401 = 로그인 안 됨 */
  async session() { const r = await call<SessionInfo>('GET', '/auth/session'); csrf = r.csrf_token; featuresOf(r); return r; },
  async logout() { await call<void>('POST', '/auth/logout'); endAuth(); },
  me: (cancel?: AbortSignal) => call<AccountPreferences>('GET', '/me', undefined, { cancel }),
  /** 화면은 listScope(fake.ts): 모두 all(D11 lead 11/29 09:14 · 남의 로봇은 보기 + lease_actions 단추만) */
  robots: (scope: 'mine' | 'all', cancel?: AbortSignal) => pages<RobotSummary>(`/robots?scope=${scope}`, cancel),
  historyRobots: (cancel?: AbortSignal) => pages<RobotSummary>('/robots/history', cancel),
  /** 한 대(05 §3). 담당 밖 운영 관리자에게는 요약만(실시간 값 null·UNKNOWN) */
  robot: (id: string, cancel?: AbortSignal) => call<RobotSummary>('GET', `/robots/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 관제 요약(05 §4) — 총괄 조직 전체, 운영 관리자는 담당 범위 */
  dashboard: (cancel?: AbortSignal) => call<Dashboard>('GET', '/dashboard', undefined, { cancel }),
  // 로봇 바꾸기·지우기(05 §3): 실기는 담당 운영(총괄은 담당 없는 실기의 owner_user_id 지정만), 시뮬 이름은 총괄. 실기 직접 등록·토큰 발급은 서버가 막았다(PAIRING_REQUIRED)
  /** default_gait: 서버 local/robot-admin-1129 의 새 칸(계약 ts 에 아직 없음 · W4 계약 메모) */
  saveRobot: (id: string, p: RobotPatch & { default_gait?: GaitName | null }, cancel?: AbortSignal, registration = false) => call<RobotSummary>('PATCH', `/robots/${encodeURIComponent(id)}${registration ? '?registration=true' : ''}`, p, { cancel }),
  /** 담당 넘기기 대상(담당 운영, 실기): 같은 조직의 잠기지 않은 다른 운영 관리자, 이름순(05 §3) */
  ownerCandidates: (id: string, cancel?: AbortSignal) => pages<RobotOwnerCandidate>(`/robots/${encodeURIComponent(id)}/owner-candidates`, cancel),
  /** 보관한 로봇(지운 로봇 · archived_at) · 서버 local/robot-admin-1129 새 길(W4 계약 메모) */
  archivedRobots: (cancel?: AbortSignal) => call<{ items: ArchivedRobot[] }>('GET', '/robots/archived', undefined, { cancel }),
  /** 되살리기 · 409 ROBOT_NAME_TAKEN · ROBOT_SERIAL_TAKEN */
  restoreRobot: (id: string, cancel?: AbortSignal) => call<RobotSummary>('POST', `/robots/${encodeURIComponent(id)}/restore`, undefined, { cancel }),
  deleteRobot: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/robots/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 지도 위치 맞추기(재위치 추정 11/30 · RELOC-WEB-NOTE): 담당 · 총괄 · 실기만 · 그 층의 지금 승인 판만(409 MAP_VERSION_NOT_APPROVED · MAP_ALIGNMENT_REAL_ONLY). 좌표 = 판 틀 m · rad */
  alignment: (id: string, cancel?: AbortSignal) => call<MapAlignment | null>('GET', `/robots/${encodeURIComponent(id)}/map-alignment`, undefined, { cancel }),
  setAlignment: (id: string, p: MapAlignmentSet, cancel?: AbortSignal) => call<MapAlignment>('PUT', `/robots/${encodeURIComponent(id)}/map-alignment`, p, { cancel }),
  clearAlignment: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/robots/${encodeURIComponent(id)}/map-alignment`, undefined, { cancel }),
  // 실기 연결(05 §3.1, 운영만). claim = 노트북 화면의 6자리 코드 → 기체번호, confirm = 이름 → 로봇(연결 키는 노트북 연결 프로그램만 받는다)
  newPairingOffer: (cancel?: AbortSignal, wifi?: PairingWifiRequest) => call<PairingOffered>('POST', '/pairing/offer',
    wifi && { network: { ssid: wifi.network.ssid }, ...(wifi.robot_id && { robot_id: wifi.robot_id }) }, { cancel, ms: 10000 }),
  pairingOffer: (id: string, cancel?: AbortSignal) => call<PairingOfferStatus>('GET', `/pairing/offer/${encodeURIComponent(id)}`, undefined, { cancel, ms: 10000 }),
  claimPairing: (code: string, cancel?: AbortSignal) => call<PairingClaimed>('POST', '/pairing/claim', { code }, { cancel }),
  confirmPairing: (id: string, name: string, cancel?: AbortSignal) => call<RobotSummary>('POST', `/pairing/${encodeURIComponent(id)}/confirm`, { name }, { cancel }),
  /** PC 에서 만든 등록 QR 을 같은 사람의 다른 로그인(폰 앱) 실시간 연결에 넣어 달라고 서버에 부탁한다 (OWNER-1859 · BUTTONS-SERVER-1130).
   *  코드는 주소가 아니라 본문에(접속 기록에 남지 않게). delivered = 받은 연결 수(0 = 폰 앱이 열려 있지 않음). 틀린 코드 · 시간 지남 = 404 PAIRING_NOT_FOUND */
  newPairingLink: (cancel?: AbortSignal) => call<PairingLink & { code: string }>('POST', '/pairing/link', undefined, { cancel, ms: 10000 }),
  joinPairingLink: (code: string, cancel?: AbortSignal) => call<PairingLink>('POST', '/pairing/link/join', { code }, { cancel, ms: 10000 }),
  pairingLink: (id: string, cancel?: AbortSignal) => call<PairingLink>('GET', `/pairing/link/${encodeURIComponent(id)}`, undefined, { cancel, ms: 10000 }),
  updatePairingLink: (id: string, p: PairingLinkUpdate, cancel?: AbortSignal) => call<PairingLink>('PATCH', `/pairing/link/${encodeURIComponent(id)}`, p, { cancel, ms: 10000 }),
  closePairingLink: (id: string) => call<void>('DELETE', `/pairing/link/${encodeURIComponent(id)}`, undefined, { ms: 5000 }),
  nearbyWifi: (cancel: AbortSignal) => call<{ items: NearbyWifiNetwork[] }>('GET', '/pairing/wifi-networks', undefined, { cancel, ms: 17_000 }),
  sendPairingToPhone: (offerId: string, code: string, cancel?: AbortSignal) => call<{ delivered: number }>('POST', `/pairing/offer/${encodeURIComponent(offerId)}/send-to-phone`, { code }, { cancel, ms: 10000 }),
  /** 노트북 연결 프로그램 설치 파일 상태(운영체제별). 받기는 링크 GET /robot-installer/{linux|windows}(로그인 쿠키) — apps/server/ROBOT-INSTALLER.md */
  installerInfo: (cancel?: AbortSignal) => call<RobotInstallerInfo>('GET', '/robot-installer/info', undefined, { cancel, ms: 15_000 }),
  /** 연결 끊기: 연결 키·폰 출입증 폐기, 진행 중 조종 STOP·잠금(204) */
  disconnectRobot: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/robots/${encodeURIComponent(id)}/connection`, undefined, { cancel }),
  /** 다시 연결(시뮬 · 데모만 · 204, 서버 f3b7e8c4). 실기는 409 PAIRING_REQUIRED(연결 코드로) */
  reconnectRobot: (id: string, cancel?: AbortSignal) => call<void>('POST', `/robots/${encodeURIComponent(id)}/connection`, undefined, { cancel }),
  /** 임무 넘기기(W108 · 팀장 21:32): 이 로봇(조종권 쥔 lease_id)의 지금 임무를 대기 로봇에 넘기고 이 로봇은 충전 자리로. 서버 계약 app-lx 21:37(서버 구현 전 · 경로는 웹 임시 이름을 그대로 씀).
   *  202 = MissionHandover(받음 · screens/u4/handover.tsx) · 끝은 사건 또는 handoverState(app-lx 21:59) */
  handover: (id: string, p: { to_robot_id: string; lease_id: string | null }, ms: number, cancel?: AbortSignal) => call<unknown>('POST', `/robots/${encodeURIComponent(id)}/mission/handover`, p, { ms, cancel }),
  /** 넘기기 상태 묻기(PENDING · DONE · FAILED · 서버가 다시 켜졌으면 404 HANDOVER_UNKNOWN) */
  /** 실기 받는 로봇이 시작을 기다림(WAITING_START · 서버 0293ef60d MS51) → 사람의 「시작」. 202 = MissionHandover(그 뒤 PENDING 과 같음) */
  handoverStart: (id: string, hid: string, p: { lease_id: string | null }, cancel?: AbortSignal) => call<unknown>('POST', `/robots/${encodeURIComponent(id)}/mission/handover/${encodeURIComponent(hid)}/start`, p, { cancel }),
  handoverState: (id: string, hid: string, cancel?: AbortSignal) => call<unknown>('GET', `/robots/${encodeURIComponent(id)}/mission/handover/${encodeURIComponent(hid)}`, undefined, { cancel }),
  // 설정 탭 요청은 cancel(로그인 세션의 취소 신호)을 받는다 — 세션이 끝난 뒤 온 답은 CANCELED 로 버려 다음 세션의 인증을 건드리지 않음
  /** 내 이름(05 §2 PATCH /me) */
  saveMe: (p: MePatch, cancel?: AbortSignal) => call<AccountPreferences>('PATCH', '/me', p, { cancel }),
  pushConfig: (cancel?: AbortSignal) => call<{ public_key: string | null; registered?: boolean }>('GET', '/push/config', undefined, { cancel }),
  registerPush: (p: PushSubscriptionJSON, cancel?: AbortSignal) => call<void>('POST', '/push/subscribe', p, { cancel }),
  removePush: (endpoint: string, cancel?: AbortSignal) => call<void>('DELETE', '/push/subscribe', { endpoint }, { cancel }),
  /** 성공(204)하면 서버가 이 사용자의 모든 세션(지금 기기 포함)을 끝낸다 — 부른 쪽이 로그인 화면으로 */
  password: (p: PasswordChange, cancel?: AbortSignal) => call<void>('POST', '/me/password', p, { cancel }),
  // 계정 관리(총괄, 05 §2)
  /** last_seen_at: 새 서버만 싣는다(12/02 A4). 옛 서버 응답에는 칸이 없다 */
  users: (cancel?: AbortSignal) => pages<User & Partial<Pick<UserListItem, 'last_seen_at'>>>('/users', cancel),
  createUser: (p: UserCreate, cancel?: AbortSignal) => call<User>('POST', '/users', p, { cancel }),
  saveUser: (id: string, p: UserPatch, cancel?: AbortSignal) => call<User>('PATCH', `/users/${encodeURIComponent(id)}`, p, { cancel }),
  /** 임시 비밀번호 다시 정하기(서버 단위 4 cf56cf89 · 총괄만 · 204). 비밀번호는 응답 · 사건에 없다 */
  resetPassword: (id: string, temp_password: string, cancel?: AbortSignal) => call<void>('POST', `/users/${encodeURIComponent(id)}/password`, { temp_password } satisfies UserPasswordReset, { cancel }),
  deleteUser: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/users/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** live = 살아 있는 세션만(서버 active=true · N7 12/06). 옛 서버는 모르는 값을 무시하고 전부 주므로 받는 쪽이 한 번 더 거른다 */
  sessions: (id: string, cancel?: AbortSignal, live = false) => pages<Session>(`/users/${encodeURIComponent(id)}/sessions${live ? '?active=true' : ''}`, cancel),
  endSession: (id: string, sid: string, cancel?: AbortSignal) => call<void>('DELETE', `/users/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sid)}`, undefined, { cancel }),
  settings: (cancel?: AbortSignal) => call<OrgNet>('GET', '/org/settings', undefined, { cancel }),
  saveSettings: (p: OrgSettingsPatch & { networks?: SiteNetwork[] }, cancel?: AbortSignal) => call<OrgNet>('PATCH', '/org/settings', p, { cancel }),
  /** 설정 > 기록과 클립 · 서버 저장 공간(B5 · 지금 기록에 보이는 클립만 · 서버 4290977e 위 feature/b5-settings-server) */
  clipStorage: (cancel?: AbortSignal) => call<ClipStorage>('GET', '/org/clip-storage', undefined, { cancel }),
  /** 설정 > 시스템: 서버 판 · 앱 설치 파일 · 실기 로봇 판(B5) */
  systemInfo: (cancel?: AbortSignal) => call<SystemInfo>('GET', '/system/info', undefined, { cancel }),
  /** 폰 QR 용 10 분짜리 내려받기 링크(로그인 없이 받음) */
  appLink: (kind: AppKind, cancel?: AbortSignal) => call<AppLink>('POST', `/system/apps/${kind}/link`, undefined, { cancel }),
  /** 로봇 에이전트 설치 한 줄(12/04): 10 분 · 한 번용 열쇠가 든 설치 스크립트 주소 */
  agentInstall: (cancel?: AbortSignal) => call<AppLink>('POST', '/system/apps/agent/install', undefined, { cancel }),
  /** 등록된 실기 로봇의 「QR 읽기 켜기」(12/04 16:31): Wi-Fi 바꾸기 QR 을 앞 카메라로 5 분 읽음 */
  qrRead: (id: string, on: boolean, cancel?: AbortSignal) => call<{ on: boolean; seconds_left: number }>('POST', `/robots/${encodeURIComponent(id)}/qr-read`, { on }, { cancel }),
  // 기록·알림(05 §8). q = 필터 매개변수(category·robot_id·from·to·cursor·limit) — 범위는 서버가 정한다(운영 관리자는 내 로봇 + 내 행동)
  events: (q: URLSearchParams, cancel?: AbortSignal) => call<EventList>('GET', `/events?${q}`, undefined, { cancel }),
  /** 알림이 가리키는 사건 하나. 범위 밖·없음 = 404 */
  event: (id: string, cancel?: AbortSignal) => call<Event>('GET', `/events/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 같은 필터 그대로 CSV(10,000행 넘으면 400 EXPORT_LIMIT — 잘린 파일은 오지 않는다) */
  exportEvents: (q: URLSearchParams, cancel?: AbortSignal) => call<Blob>('GET', `/events/export.csv?${q}`, undefined, { cancel, file: true }),
  /** 내 알림 최신 20개 + 안 읽은 수(페이지와 무관한 전체 수) */
  notifications: (cancel?: AbortSignal) => call<NotificationList>('GET', '/notifications?limit=20', undefined, { cancel, ms: NOTE_MS }),
  /** {ids} 또는 {all:true} — 204. 남의·없는 id 가 섞이면 404(하나도 읽음 처리 안 됨) */
  readNotifications: (p: NotificationsRead, cancel?: AbortSignal) => call<void>('POST', '/notifications/read', p, { cancel }),
  // 장소·층·지도 판(05 §5, S3a). 만들기·이름 바꾸기·지우기는 총괄만(운영 관리자는 서버가 403). kind = 경로 앞부분
  terrains: (cancel?: AbortSignal) => pages<Terrain>('/terrains?archived=true', cancel),
  terrain: (id: string, cancel?: AbortSignal) => call<Terrain>('GET', `/terrains/${encodeURIComponent(id)}`, undefined, { cancel }),
  saveTerrain: (p: TerrainWrite, cancel?: AbortSignal) => call<Terrain>('PUT', `/terrains/${encodeURIComponent(p.spec.id)}`, p, { cancel, ms: MAP_WRITE_MS }),
  deleteTerrain: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/terrains/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 만든 지형으로 시뮬 서버 로봇 한 대 (공개 모의 실행 · fix-1207/unit4-sim-terrain 서버 계약). 뒤는 /simulation/robots 길 그대로 */
  simTerrain: (id: string, cancel?: AbortSignal) => call<SimRobot>('POST', `/terrains/${encodeURIComponent(id)}/simulate`, { auto_name: true }, { cancel, ms: SIM_WRITE_MS }),
  restoreTerrain: (id: string, cancel?: AbortSignal) => call<Terrain>('POST', `/terrains/${encodeURIComponent(id)}/restore`, undefined, { cancel }),
  sites: (cancel?: AbortSignal) => call<SiteTree>('GET', '/sites', undefined, { cancel, ms: MAP_READ_MS }),
  createSite: (name: string, purpose: 'SIM' | 'REAL', cancel?: AbortSignal) => call<MapSite>('POST', '/sites', { name, purpose }, { cancel }),   // purpose = 지도 탭 REAL·시뮬 탭 SIM(SIM-REAL-SPLIT)
  createBuilding: (site: string, name: string, cancel?: AbortSignal) => call<MapBuilding>('POST', `/sites/${encodeURIComponent(site)}/buildings`, { name }, { cancel }),
  createFloor: (building: string, p: FloorCreate, cancel?: AbortSignal) => call<MapFloor>('POST', `/buildings/${encodeURIComponent(building)}/floors`, p, { cancel }),
  /** 현장 «층 추가» 한 번(A1 · MAPPING.md): 현장의 첫 건물에 · 건물이 없으면 현장 이름으로 만듦. 같은 층 번호 409 FLOOR_LEVEL_EXISTS */
  createSiteFloor: (site: string, p: FloorCreate, cancel?: AbortSignal) => call<MapFloor>('POST', `/sites/${encodeURIComponent(site)}/floors`, p, { cancel }),
  savePlace: (kind: 'sites' | 'buildings' | 'floors', id: string, p: FloorPatch, cancel?: AbortSignal) => call<unknown>('PATCH', `/${kind}/${encodeURIComponent(id)}`, p, { cancel }),
  /** 휴지통으로 옮기기(204, §5.1 — 이미 휴지통이어도 204). 휴지통 밖 하위 건물·층이 있거나 로봇·시뮬·실행·배정이 쓰는 층이면 409 RESOURCE_IN_USE */
  deletePlace: (kind: 'sites' | 'buildings' | 'floors', id: string, cancel?: AbortSignal) => call<void>('DELETE', `/${kind}/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 찍은 사진 주소(PHOTO_STORED 사건의 photo_id) — <img> 가 사용자 세션 쿠키로 받는다(서버가 매번 로봇 읽기 권한 검사, 공개 주소 없음). thumb = 작은 보기용 */
  photoUrl: (id: string, thumb = false) => `${BASE}/photos/${encodeURIComponent(id)}${thumb ? '/thumbnail' : ''}`,
  /** 라이다 · RGB 기록 파일 주소(SENSOR_LOG_STORED 사건의 log_id) — 사진처럼 사용자 세션 쿠키 · 서버가 로봇 읽기 권한 검사 */
  sensorLogUrl: (id: string) => `${BASE}/sensor-logs/${encodeURIComponent(id)}`,
  /** 층의 판 목록(최신 번호 먼저, 지도 요소 포함) */
  versions: (floor: string, cancel?: AbortSignal) => pages<MapVersion>(`/floors/${encodeURIComponent(floor)}/map-versions`, cancel, MAP_READ_MS),
  version: (id: string, cancel?: AbortSignal) => call<MapVersion>('GET', `/map-versions/${encodeURIComponent(id)}`, undefined, { cancel, ms: MAP_READ_MS }),
  /** 판 표시 값(이름 label 등)만 고침 · 그림 · 요소는 그대로. 데모(SIM) 현장 판도 이 길은 열림(screens/u7/vermeta.tsx) */
  versionMeta: (id: string, p: MapVersionMetaPatch, cancel?: AbortSignal) => call<MapVersion>('PATCH', `/map-versions/${encodeURIComponent(id)}/meta`, p, { cancel }),
  /** 판 그림(png) 주소 — <image> 가 쿠키로 바로 받는다(큰 그림을 JS 메모리로 옮기지 않음) */
  imageUrl: (id: string) => `${BASE}/map-versions/${encodeURIComponent(id)}/image`,
  mapThumbUrl: (id: string, model: string) => `${BASE}/map-versions/${encodeURIComponent(id)}/thumbnail?model=${encodeURIComponent(model)}`,
  /** 판 3D 모형(model/gltf-binary · ETag = model_sha256). 없으면 404 MODEL_NOT_FOUND */
  modelUrl: (id: string) => `${BASE}/map-versions/${encodeURIComponent(id)}/model`,
  /** 판 3D 모형 바이트. call 의 401(로그인 정리)·시간 한도·거둠을 그대로 */
  model: (id: string, cancel?: AbortSignal) => call<ArrayBuffer>('GET', `/map-versions/${encodeURIComponent(id)}/model`, undefined, { cancel, bin: true, ms: MAP_READ_MS }),
  /** 지도 없는 실기의 카메라 3DGS 배경(서버 live_splat.py): 판만 묻기 · 판이 바뀌면 본문(32 B 가우시안) */
  liveSplatMeta: (robot: string, cancel?: AbortSignal) => call<{ version: string; gaussians: number; frame: 'odom'; updated_at: string | null }>('GET', `/robots/${encodeURIComponent(robot)}/live-splat/meta`, undefined, { cancel, ms: MAP_READ_MS }),
  liveSplat: (robot: string, cancel?: AbortSignal) => call<ArrayBuffer>('GET', `/robots/${encodeURIComponent(robot)}/live-splat`, undefined, { cancel, bin: true, ms: MAP_READ_MS }),
  liveMeshMeta: (robot: string, cancel?: AbortSignal) => call<{ version: string; vertices: number; lines: number; faces: number | null; frame: 'odom'; updated_at: string | null; epoch?: number | null }>('GET', `/robots/${encodeURIComponent(robot)}/live-mesh/meta`, undefined, { cancel, ms: MAP_READ_MS }),
  liveMesh: (robot: string, cancel?: AbortSignal) => call<ArrayBuffer>('GET', `/robots/${encodeURIComponent(robot)}/live-mesh`, undefined, { cancel, bin: true, ms: MAP_READ_MS }),
  splat: (id: string, cancel?: AbortSignal) => call<ArrayBuffer>('GET', `/map-versions/${encodeURIComponent(id)}/splat`, undefined, { cancel, bin: true, ms: MAP_READ_MS }),
  /** 원시 본문 올리기 두 단계: 그림(type = image/png·image/x-portable-graymap) → 그 ID 로 yaml(text/yaml). 둘째 응답 ID 가 판 저장의 image */
  /** 점 정리(23): 다듬은 그림 업로드에 이 판의 지도 YAML 을 이음 → 새 판에 쓸 업로드 */
  derivedUpload: (version: string, image: string, cancel?: AbortSignal) => call<MapUpload>('POST', `/map-versions/${encodeURIComponent(version)}/derived-upload`, { image }, { cancel, ms: MAP_WRITE_MS }),
  upload: (body: Blob, type: string, image?: string, cancel?: AbortSignal) => call<MapUpload>('POST', `/uploads${image ? `?image=${encodeURIComponent(image)}` : ''}`, body, { cancel, raw: type, ms: MAP_WRITE_MS }),
  /** 3D 지도 파일(.pcd·.ply) 하나 → 승인 지도 판 + 연결된 시뮬 지형(총괄, REAL 장소 HUMAN 층 — apps/server/VOXEL-MAPS.md). 본문 = 파일 바이트(이름·경로는 보내지 않음).
   *  base = 지금 승인 판(새 층이면 null — 다르면 409 STALE) */
  voxelUpload: (floor: string, body: Blob, q: { name: string; format: 'pcd' | 'ply'; base: string | null }, cancel?: AbortSignal) =>
    call<VoxelMapImport>('POST', `/floors/${encodeURIComponent(floor)}/voxel-maps?${new URLSearchParams({ name: q.name, format: q.format, ...(q.base ? { base_version_id: q.base } : {}) })}`, body,
      { cancel, raw: 'application/octet-stream', ms: VOXEL_WRITE_MS }).then(told),
  /** 3D 칸 한 묶음(최대 20,000칸). next_cursor null = 끝, 칸 자료 없는 판 = 404 */
  voxels: (id: string, cursor: number, cancel?: AbortSignal) => call<VoxelCells>('GET', `/map-versions/${encodeURIComponent(id)}/voxels?limit=20000&cursor=${cursor}`, undefined, { cancel, ms: MAP_READ_MS }),
  /** 구역 칸 한 묶음(최대 20,000칸) — next_cursor null = 끝 */
  zoneGrid: (id: string, cursor: number, cancel?: AbortSignal) => call<ZoneGrid>('GET', `/map-versions/${encodeURIComponent(id)}/zone-grid?cursor=${cursor}&limit=20000`, undefined, { cancel, ms: MAP_READ_MS }),
  /** 실기 3D 지도 판 → 그 지도에서 나온 시뮬 쪽 판 */
  simTwin: (id: string, cancel?: AbortSignal) => call<SimTwin>('GET', `/map-versions/${encodeURIComponent(id)}/simulation-twin`, undefined, { cancel, ms: 10_000 }),
  /** 로봇으로 지도 만들기(apps/server/MAPPING.md) — 총괄 · 운영자, 실기 어느 것이나(연결 · 임무 없음 · 다른 스캔 없음, 아니면 409). 진행은 1초마다 slam() 으로(없으면 null) */
  slam: (robot: string, cancel?: AbortSignal) => call<MappingProgress | null>('GET', `/robots/${encodeURIComponent(robot)}/slam`, undefined, { cancel, ms: 10_000 }),
  slamDo: (robot: string, op: 'start' | 'save' | 'cancel' | 'pause' | 'resume', body: MappingStart | { session_id: string }, cancel?: AbortSignal) =>
    call<MappingProgress>('POST', `/robots/${encodeURIComponent(robot)}/slam/${op}`, body, { cancel, ms: 20_000 }),
  /** 진행 중 2D 조각(apps/server/SLAM-CONTRACT.md tiles) — 한 쪽 4조각, next_cursor null = 끝. 판(revision)이 바뀌었으면 409 */
  /** 저장 뒤 서버 후처리(GLIM → 2D · 3D · 3DGS · A1 MAPPING.md). 일이 없으면 null */
  slamPost: (robot: string, session: string, cancel?: AbortSignal) =>
    call<MappingPostJob | null>('GET', `/robots/${encodeURIComponent(robot)}/slam/${encodeURIComponent(session)}/post`, undefined, { cancel, ms: 10_000 }),
  slamPostRetry: (robot: string, session: string, cancel?: AbortSignal) =>
    call<MappingPostJob>('POST', `/robots/${encodeURIComponent(robot)}/slam/${encodeURIComponent(session)}/post/retry`, {}, { cancel, ms: 20_000 }),
  slamTiles: (robot: string, session: string, revision: number, cursor: number, since: number, cancel?: AbortSignal) =>
    call<MappingTilePage>('GET', `/robots/${encodeURIComponent(robot)}/slam/${encodeURIComponent(session)}/tiles?revision=${revision}&cursor=${cursor}&since=${since}`, undefined, { cancel, ms: 10_000 }),
  /** 진행 중 3D 칸(SLAM-CONTRACT.md voxels) — 그 판에서 since(판 안 voxel seq) 뒤로 바뀐 칸, 한 쪽 최대 512. cursor 는 받은 그대로(첫 쪽은 없음), next_cursor null = 끝 */
  slamVoxels: (robot: string, session: string, revision: number, since: number, cursor: string | null, cancel?: AbortSignal) =>
    call<MappingVoxelPage>('GET', `/robots/${encodeURIComponent(robot)}/slam/${encodeURIComponent(session)}/voxels?revision=${revision}&since=${since}${cursor == null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`, undefined, { cancel, ms: 10_000 }),
  /** 저장된 지도 묶음 설명(manifest) · 3D 칸(int32 LE x·y·z) · 2D 격자(칸마다 1바이트) — 담당 운영자만 */
  slamBundle: (robot: string, session: string, cancel?: AbortSignal) =>
    call<{ bundle: SlamManifest; map_version_id: string; terrain_id: string | null }>('GET', `/robots/${encodeURIComponent(robot)}/slam/${encodeURIComponent(session)}/bundle`, undefined, { cancel, ms: MAP_READ_MS }),
  slamBundleFile: (robot: string, session: string, kind: 'voxels' | 'grid', cancel?: AbortSignal) =>
    call<Blob>('GET', `/robots/${encodeURIComponent(robot)}/slam/${encodeURIComponent(session)}/bundle/${kind}`, undefined, { cancel, file: true, ms: MAP_READ_MS }),
  /** 이 구역들로 저장하면 동선이 겹치는 시나리오(읽기 전용 — 저장하지 않음) */
  zoneOverlaps: (floor: string, features: MapFeatures, cancel?: AbortSignal) => call<ZoneOverlaps>('POST', `/floors/${encodeURIComponent(floor)}/zone-overlaps`, { features }, { cancel, ms: MAP_READ_MS }),
  /** 시나리오를 최신 지도 판으로(본문 없음). 이미 최신이면 새 저장 없이 그대로, 사람이 고쳐야 하면 409 + detail.map_update */
  applyLatestMap: (id: string, cancel?: AbortSignal) => call<Scenario>('POST', `/scenarios/${encodeURIComponent(id)}/apply-latest-map`, undefined, { cancel }),
  /** 총괄 = 바로 승인 판, 운영 관리자 = PENDING 판 + 지도 수정 결재(S4a — 승인 판은 그대로). base_version_id 가 지금 승인 판과 다르면 409 STALE */
  saveVersion: (floor: string, p: MapVersionCreate, cancel?: AbortSignal) => call<MapVersion>('POST', `/floors/${encodeURIComponent(floor)}/map-versions`, p, { cancel, ms: MAP_WRITE_MS }).then(told),
  /** 두 판 차이(S3b). against 없으면 그 판의 기준 판(첫 판이면 빈 지도)과. 방향은 against → id. 그림 비교는 화면이 두 /image 를 겹쳐 그린다 */
  /** 지나온 경로(LIST 24): 이 지도 판에서 최근 24 시간 실행의 자취(runs.path_actual 솎음) */
  trails: (id: string, cancel?: AbortSignal) => call<MapTrailList>('GET', `/map-versions/${encodeURIComponent(id)}/trails`, undefined, { cancel, ms: MAP_READ_MS }),
  diff: (id: string, against: string | null, cancel?: AbortSignal) => call<MapDiff>('GET', `/map-versions/${encodeURIComponent(id)}/diff${against ? `?against=${encodeURIComponent(against)}` : ''}`, undefined, { cancel, ms: MAP_READ_MS }),
  /** 한때 승인된 판(SUPERSEDED)을 복사한 새 판. 총괄 = 바로 승인 판, 운영 관리자 = PENDING 판 + 지도 되돌리기 결재(S4a). base_version_id 가 지금 승인 판과 다르면 409 STALE */
  rollback: (id: string, p: MapRollback, cancel?: AbortSignal) => call<MapVersion>('POST', `/map-versions/${encodeURIComponent(id)}/rollback`, p, { cancel, ms: MAP_WRITE_MS }).then(told),
  // 결재(05 §7, S4a). 범위는 서버가 정한다: 총괄 = 조직 전체, 운영 관리자 = 내 요청만(범위 밖·없음 = 404). 오래된 것 먼저
  /** status 없음 = 모든 상태. cursor = 앞 쪽의 next_cursor */
  approvals: (status: Approval['status'] | null, cursor: string | null, cancel?: AbortSignal) =>
    call<ApprovalList>('GET', `/approvals?limit=${APPROVAL_PAGE}${status ? `&status=${status}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, { cancel }),
  /** 상세 + preview(층 이름·대상/기준 판 번호) */
  approval: (id: string, cancel?: AbortSignal) => call<ApprovalDetail>('GET', `/approvals/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 총괄만, 자기 요청은 403. 기준 판이 지금 승인 판과 다르면 서버가 STALE 로 끝내고(커밋) 409 APPROVAL_STALE, 끝난 요청은 409 ALREADY_DECIDED */
  approve: (id: string, comment: string | null, cancel?: AbortSignal) => call<Approval>('POST', `/approvals/${encodeURIComponent(id)}/approve`, comment ? { comment } : {}, { cancel }).then(told),
  reject: (id: string, reason: string, cancel?: AbortSignal) => call<Approval>('POST', `/approvals/${encodeURIComponent(id)}/reject`, { reason }, { cancel }),
  /** 요청자만(본문 없음) */
  cancelApproval: (id: string, cancel?: AbortSignal) => call<Approval>('POST', `/approvals/${encodeURIComponent(id)}/cancel`, undefined, { cancel }),
  // 작업 카탈로그·임무·시나리오(05 §6.1~6.3, S5a). 읽기는 로그인한 누구나, 고치기·보관은 만든 사람과 총괄(남의 것 403). 목록은 오래된 것 먼저
  /** robot 을 주면 그 로봇 장치로 할 수 있는지(선택지별 available·why_unavailable). 담당 밖 로봇은 404 */
  actions: (robot: string | null, cancel?: AbortSignal) => call<Action[]>('GET', `/actions${robot ? `?robot_id=${encodeURIComponent(robot)}` : ''}`, undefined, { cancel }),
  /** archived = 보관된 것도. cursor = 앞 쪽의 next_cursor. only = 시나리오 거르기(mine = 내가 만든 것, floor = 최신 판이 그 층을 지남 — 서버 mine·floor_id) */
  plans: <K extends Plan>(kind: K, archived: boolean, cursor: string | null, cancel?: AbortSignal, only?: { mine: boolean; floor: string }) =>
    call<{ items: PlanOf[K][]; next_cursor: string | null }>('GET', `/${kind}?limit=${PLAN_PAGE}${archived ? '&archived=true' : ''}${only?.mine ? '&mine=true' : ''}${only?.floor ? `&floor_id=${encodeURIComponent(only.floor)}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, { cancel }),
  /** 보관 포함 전부(저장 응답이 끊겼을 때 대조·시나리오의 임무 고르기) */
  allPlans: <K extends Plan>(kind: K, cancel?: AbortSignal, ms?: number) => pages<PlanOf[K]>(`/${kind}?archived=true`, cancel, ms),
  /** version 없음 = 최신 판(본체 version 이 If-Match 값), 있음 = 그 판(읽기 전용) */
  plan: <K extends Plan>(kind: K, id: string, version: number | null, cancel?: AbortSignal) => call<PlanOf[K]>('GET', `/${kind}/${encodeURIComponent(id)}${version ? `?version=${version}` : ''}`, undefined, { cancel }),
  /** 판 1 */
  createPlan: <K extends Plan>(kind: K, p: WriteOf[K], cancel?: AbortSignal) => call<PlanOf[K]>('POST', `/${kind}`, p, { cancel }),
  /** 새 판. match = 받은 본체 version — 없으면 428, 다르면 409 VERSION_CONFLICT. 시나리오는 지도가 바뀌면 409 STALE, 갈 수 없는 지점이면 422 */
  savePlan: <K extends Plan>(kind: K, id: string, match: number, p: WriteOf[K], cancel?: AbortSignal) => call<PlanOf[K]>('PUT', `/${kind}/${encodeURIComponent(id)}`, p, { cancel, match }),
  /** 임무 = 보관(204, 되돌리는 API 없음), 시나리오 = 휴지통으로 옮기기(204, §5.1 — 실행·배정이 쓰면 409 RESOURCE_IN_USE). 옛 판은 계속 읽힌다 */
  /** release = 임무의 ACTIVE · PENDING 배정을 같은 거래에서 풀고 휴지통으로(시나리오만 · 하나라도 풀 권한이 없으면 403 · 아무것도 안 바뀜 · img14) */
  archivePlan: (kind: Plan, id: string, cancel?: AbortSignal, release = false) => call<void>('DELETE', `/${kind}/${encodeURIComponent(id)}${release ? '?release_assignments=true' : ''}`, undefined, { cancel }),
  // 휴지통(05 §5.1, 11-02). 총괄·운영 같은 권한. 복원 = 장소→건물→층 순(상위가 휴지통이면 409 PARENT_ARCHIVED),
  // 완전 삭제 = 시나리오→층→건물→장소 순(409 NOT_IN_TRASH·RESOURCE_IN_USE·HAS_CHILDREN·HAS_REFERENCES), 끝난 실행·배정·결재 기록은 이름만 남는다
  trash: (cancel?: AbortSignal) => call<TrashList>('GET', '/trash', undefined, { cancel }),
  restore: (kind: TrashItem['kind'], id: string, cancel?: AbortSignal) => call<void>('POST', `/trash/${kind}/${encodeURIComponent(id)}/restore`, undefined, { cancel }),
  purge: (kind: TrashItem['kind'], id: string, cancel?: AbortSignal) => call<void>('DELETE', `/trash/${kind}/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** 끝난 실행 한 건(지워진 시나리오·층은 id null + «삭제된 …: 이름»). 웹에 실행 상세 화면이 생기면 쓴다 */
  runPrecheck: (assignment_id: string, cancel?: AbortSignal) =>
    call<RunPrecheckResult>('POST', '/runs/precheck', { assignment_id }, { cancel, ms: 3000 }),
  runHistory: (id: string, cancel?: AbortSignal) => call<RunHistory>('GET', `/runs/${encodeURIComponent(id)}/history`, undefined, { cancel }),
  recoverRoute: (id: string, body: import('../../contracts/ts').RouteRecoveryRequest, cancel?: AbortSignal) =>
    call<import('../../contracts/ts').RouteRecoveryResponse>('POST', `/runs/${encodeURIComponent(id)}/route-recovery`, body, { cancel, ms: 10_000 }),
  /** 저장 없이 경로 미리보기(지점별 갈 수 있음·이유, 층 연결점, 직선 거리) */
  preview: (p: ScenarioWrite, cancel?: AbortSignal) => call<ScenarioPreview>('POST', '/scenarios/preview', p, { cancel }),
  // 임무 탭 일정(#531): 하루 일정 · 일정 칸 만들기/지우기 · 기간 가용 · 예상. 같은 로봇 일정과 겹치면 409 SCHEDULE_CONFLICT(detail.slot_ids)
  schedule: (day: string, tz: string, cancel?: AbortSignal) => call<ScheduleDay>('GET', `/schedule?day=${encodeURIComponent(day)}&tz=${encodeURIComponent(tz)}`, undefined, { cancel }),
  addSlot: (p: ScheduleSlotCreate, key: string, cancel?: AbortSignal) => call<ScheduleSlot>('POST', '/schedule/slots', p, { cancel, key }),
  /** 일정 칸 바꾸기 · 옮기기(PATCH). 임무 넘기기(X9)는 robot_id + 받는 로봇 배정 assignment_id 를 한 번에 = 한 거래(칸이 둘이 되지 않음) */
  moveSlot: (id: string, p: ScheduleSlotPatch, cancel?: AbortSignal) => call<ScheduleSlot>('PATCH', `/schedule/slots/${encodeURIComponent(id)}`, p, { cancel }),
  dropSlot: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/schedule/slots/${encodeURIComponent(id)}`, undefined, { cancel }),
  // floor = 임무 층: 그 지도를 돌릴 수 없는 다른 세계 시뮬 로봇은 서버가 뺀다(팀장 12/06 img3 MAP_PROOF_UNAVAILABLE)
  availability: (start: string, end: string, cancel?: AbortSignal, floor?: string) => call<RobotAvailabilityList>('GET', `/robots/availability?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}${floor ? `&floor_id=${encodeURIComponent(floor)}` : ''}`, undefined, { cancel }),
  estimate: (p: EstimateRequest, cancel?: AbortSignal) => call<Estimate>('POST', '/estimates', p, { cancel }),
  /** 예행 · 실제 임무 보고서(fh.mission-report/1). 같은 id 다시 = 409 MISSION_REPORT_EXISTS. 옛 서버(칸 없음)는 404 → 부른 쪽이 이 브라우저에만 둠 */
  missionReports: (q: URLSearchParams, cancel?: AbortSignal) => call<MissionReportList>('GET', `/mission-reports?${q}`, undefined, { cancel }),
  /** 하루 실제 보고서(GET /runs/day-report · 읽기 전용): 한 층 · 운영일 [from, to) 에 시작한 실행 묶음 + 실제 자취로 잰 겹침 · 입구 몰림. 하루 자취를 서버가 세므로 길게 기다림 */
  runDay: (floor: string, from: string, to: string, cancel?: AbortSignal) =>
    call<import('../../contracts/ts').RunDayReport>('GET', `/runs/day-report?${new URLSearchParams({ floor_id: floor, from, to })}`, undefined, { cancel, ms: 30_000 }),
  saveMissionReport: (p: MissionReportWrite, cancel?: AbortSignal) => call<MissionReportRecord>('POST', '/mission-reports', p, { cancel }),
  // 배정(05 §6.4, S5b). 총괄 = 바로 ACTIVE, 운영 관리자 = PENDING + 시나리오 배정 결재. 남의 로봇 403, 없음 404, 같은 로봇·판이 ACTIVE·PENDING 이면 409 ASSIGNMENT_EXISTS, 보관 시나리오 422
  /** robot 없음 = 조직 전체(서버에 시나리오 거르기가 없어 부른 쪽이 scenario_id 로 거른다). archived = 휴지통·삭제된 시나리오의 배정 이력까지(§5.1 — scenario_id·판 null) */
  assignments: (robot: string | null, cancel?: AbortSignal, archived = false) => pages<Assignment>(`/assignments?${robot ? `robot_id=${encodeURIComponent(robot)}&` : ''}${archived ? 'archived=true' : ''}`.replace(/[?&]$/, ''), cancel),
  /** key = 이 시도의 Idempotency-Key — 답을 못 받아 다시 보낼 때 같은 키면 서버가 첫 결과를 돌려준다(두 번 배정 안 됨) */
  assign: (p: AssignmentCreate, key: string, cancel?: AbortSignal) => call<Assignment>('POST', '/assignments', p, { cancel, key }),
  /** 실행 전 점검(POST /runs/precheck · 읽기 전용). 이 줄은 경로 구역(ROUTE_ZONES) 항목만 쓴다. 시뮬 로봇 · 이전 서버는 그 항목이 없다 */
  precheck: (assignment_id: string, cancel?: AbortSignal) => call<RunPrecheck>('POST', '/runs/precheck', { assignment_id }, { cancel }),
  /** 폰 출발 전 점검 「나중에」(P7 · 06:18 승인): 막힌 단계를 건너뛴 사실을 사건으로 남긴다. 로봇 명령 없음 */
  precheckSkip: (robot_id: string, blocked: string) => call<null>('POST', `/robots/${robot_id}/precheck/skip`, { blocked }, { ms: 5_000 }),
  /** 204(이미 해제여도 204). PENDING 이면 서버가 결재도 취소한다 */
  unassign: (id: string, cancel?: AbortSignal) => call<void>('DELETE', `/assignments/${encodeURIComponent(id)}`, undefined, { cancel }),
  /** STOP 대체 경로(§3, 실시간 연결이 끊겼을 때). 202 = 서버 접수일 뿐 로봇 정지 확인이 아니다 */
  stop: (robot: string, opt?: Opt) => call<unknown>('POST', `/robots/${encodeURIComponent(robot)}/stop`, undefined, opt),
  /** 말하기(A6): 녹음 조각 그대로(webm · ogg · wav · mp4 · 512 KB · 10 초) → 들린 글 · 명령. CSRF · 권한은 HTTP STOP 과 같음 */
  voice: (robot: string, audio: Blob, cancel?: AbortSignal) => call<VoiceResult>('POST', `/robots/${encodeURIComponent(robot)}/voice`, audio, { raw: audio.type || 'audio/webm', ms: 30_000, cancel }),
  /** A24 「헤이 <로봇 이름>」: 앱이 끊은 말 한 토막 (wav) → 서버가 이름 판정 (계약 VoiceWake · handfish 8c3438dc) */
  voiceWake: (robot: string, audio: Blob, cancel?: AbortSignal) => call<{ woke: boolean; result: VoiceResult | null }>('POST', `/robots/${encodeURIComponent(robot)}/voice/wake`, audio, { raw: 'audio/wav', ms: 30_000, cancel }),
  /** 로봇 마이크 「헤이 <이름>」 깨움 듣기 (팀장 12/07 13:07 · 기본 꺼짐). 꺼져도 로봇 마이크 정지 말 · 앱 STOP 은 늘 먹는다 */
  robotWake: (robot: string, cancel?: AbortSignal) => call<RobotWake>('GET', `/robots/${encodeURIComponent(robot)}/voice/robot-wake`, undefined, { cancel, ms: 5_000 }),
  setRobotWake: (robot: string, enabled: boolean) => call<RobotWake>('PUT', `/robots/${encodeURIComponent(robot)}/voice/robot-wake`, { enabled }, { ms: 5_000 }),
  // 시뮬 로봇(05 §13.9) — 서버가 시뮬 관리자에 중계한다. 조종·STOP·영상은 이 경로가 아니라 폰 ↔ 에이전트 직결(phone.ts)
  simWorlds: (cancel?: AbortSignal) => call<SimCatalog>('GET', '/simulation/worlds', undefined, { cancel, ms: 10_000 }),
  /** 내 시뮬 로봇(총괄은 조직 전체). 빈 목록만으로 «정리됨(IDLE)»이라고 단정하지 않는다 */
  simRobots: (cancel?: AbortSignal) => call<SimRobotList>('GET', '/simulation/robots', undefined, { cancel, ms: 10_000 }),
  /** 201 = 서버 ACTIVE. 답을 못 받음(status 0)·5xx = 서버에 STARTING 이 남았을 수 있음 — 같은 권한 DELETE 로 정리 */
  simStart: (p: SimStartRequest, cancel?: AbortSignal) => call<SimRobot>('POST', '/simulation/robots', p, { cancel, ms: SIM_WRITE_MS }),
  /** 204 = 서버 IDLE(이미 IDLE 이어도 204) */
  simEnd: (robot: string, cancel?: AbortSignal) => call<void>('DELETE', `/simulation/robots/${encodeURIComponent(robot)}`, undefined, { cancel, ms: SIM_WRITE_MS }),
  /** 출입증(05 §13.7) — 토큰은 응답 본문에만. 저장·로그 금지(부른 쪽이 hello 에만 싣고 버린다). surface = 'pc'(PC «시뮬» 탭, ADR-003 §6.2) */
  phonePass: (robot: string, p: PhonePassRequest, cancel?: AbortSignal) => call<PhonePassResponse>('POST', `/robots/${encodeURIComponent(robot)}/phone-pass`, p, { cancel, ms: 10_000 }),
  /** 시뮬 외부 카메라 공유 시점(apps/server/fh_server/EXTERNAL-CAMERA.md): 서버가 사용자·보기 권한을 매번 확인하고 seq 를 덮어써 simmgr 로 넘긴다 —
   *  브라우저는 simmgr 를 직접 부르지 않는다. 본문은 계약 그대로(추가 필드는 서버가 거절). 200 = 대기열 접수일 뿐 화면 반영·Gazebo 실행 확인이 아니다 */
  externalView: (robot: string, op: 'view' | 'reset' | 'cancel', b: ExternalCameraViewRequest) =>
    call<{ accepted: boolean; shared: boolean; seq: number; operation: string }>('POST', `/robots/${encodeURIComponent(robot)}/external-camera/${op}`, b, { ms: 1000 }),
};
/** 서버 외부 카메라 시점 중계가 있나 — 없으면 화면은 시점 끌기를 막고 이유를 보인다 */
export const EXT_VIEW_RELAY = true;

// 기록 · 클립 · 관절 재현(05 §8.1, 계약 RecordMark · EventClip · JointLogReplay). 보기 권한(ROBOT_READ), 못 보는 로봇은 404.
// 시뮬 이력은 서버가 보관한 클립과 관절 기록을 조회한다. 다른 사건은 501을 받을 수 있다.
import type { EventClip, EventClipList, JointLogReplay, RecordMarkRequest, RecordMarkResult } from '../../contracts/ts';   // 이 덩어리만 쓰는 형(위 import 줄과 따로 둠)
const robotPath = (robot: string) => `/robots/${encodeURIComponent(robot)}/records`;
export const records = {
  /** 201 = 사건 한 줄(RUN · RECORD_MARKED) + 클립(INFO · clip:false 면 null). clip 은 WARN 만 고를 수 있다(위험 · 정보는 빼고 보냄, 어긋나면 400) */
  markNow: (robot: string, b: RecordMarkRequest, cancel?: AbortSignal) => call<RecordMarkResult>('POST', `${robotPath(robot)}/mark-now`, b, { cancel }),
  clips: (robot: string, cancel?: AbortSignal, event?: string) =>
    call<EventClipList>('GET', `${robotPath(robot)}/clips${event ? `?event_id=${encodeURIComponent(event)}` : ''}`, undefined, { cancel }),
  clip: (robot: string, id: string, cancel?: AbortSignal) => call<EventClip>('GET', `${robotPath(robot)}/clips/${encodeURIComponent(id)}`, undefined, { cancel }),
  jointLog: (robot: string, event: string, cancel?: AbortSignal) => call<JointLogReplay>('GET', `${robotPath(robot)}/events/${encodeURIComponent(event)}/joint-log`, undefined, { cancel }),
};
