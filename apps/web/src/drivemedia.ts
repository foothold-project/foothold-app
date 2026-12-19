// 서버 경유 실기 시험의 카메라·라이다·뎁스(10-30 SERVER-DRIVE-ADD1 B · 11-12 RB-DEPTH): 서버 WS /api/v1/robots/{id}/drive-media/{rgb|lidar|depth} — 로그인 쿠키·Origin, 받기만(hello·토큰 없음).
// 내용은 media/1 그대로(media.video · media.points 머리 + 바로 뒤 binary xyz_f32le · media.status). robot·channel 이 다르거나 순서가 어긋나면 그 연결을 닫는다.
// 라이다 frame 'odom'은 그 판의 pose와 짝이다. 3D 표시에서만 같은 스트림의 최근 판을 짧게 남긴다.
// epoch 가 바뀌면 그림을 비우고 순번을 새로 센다(서버가 붙자마자 보내는 epoch 0 «최근 자료 없음» 상태는 새 시작이 아님).
// 11-20 RB-FEED-HOLD-LAST: 한 번 받은 그림은 잠깐 끊겨도(오래됨·연결 끊김·로봇이 못 보냄·탭 숨김) 남겨 두고 «마지막 그림 · N초 전» 을 띄운다 —
// 로봇 바뀜·화면 나감·epoch 바뀜·약속 위반(남의 로봇 자료 등)·기체 확인 영구 오류(RV-435 ①)면 버린다. 관측 전용 — 조종·STOP·조종권과 무관. 끊기면 2 s 뒤 다시(화면이 보이고 칸이 떠 있는 동안만)
import { useEffect, useRef, useState } from 'react';
import { STALE_MS, pointsBody, pointsEdge, pointsHeader, reasonText, type Feed } from './media';
import type { Device, MediaPointCloudHeader } from '../../contracts/ts';
import { useLive } from './rt';
import { ROBOTS } from './fake';

export type DriveCh = 'rgb' | 'lidar' | 'depth';
/** 뎁스: 색 범위(m) — 가까움 빨강 min · 멀리 파랑 max. 다른 채널은 null */
export type Pose = { x: number; y: number; z: number; yaw: number };
/** pose = frame 'odom' 판의 로봇 위치(그 밖은 null) */
/** body = 시뮬 라이다 판: 머리는 frame lidar_link 지만 점은 이미 몸 좌표(agent mujoco_bridge/media.py scan · x 앞 y 왼쪽 z 0 · 지도 격자 고리).
 *  실기 L1 장착 회전(lidarmount inBase)을 씌우지 않는다(팀장 01:06 「시뮬 라이다 제대로 들어오는 거 맞아?」) */
export type DriveFeed = Feed & { range: [number, number] | null; pose: Pose | null; lidarStream?: string; body?: boolean;
  /** 누적 판(lidaracc)이 쌓은 흐름 · 선틀 epoch 비교에만 씀(꼬리 겹침은 lidarStream 이 없어야 꺼짐) */
  accStream?: string;
  /** v2 = depth_v2 판(이미 색칠된 그림 · 다시 칠하지 않음) · pts = 그 판의 거리 점(D435i · m) */ v2?: boolean; pts?: DepthPt[] };
/** 실기 새 깊이 그림(W122 · mai 01:13 · 팀장 승인 · 시안 #s2): Depth Anything V2 Small · 약 10 장/초 · Spectral_r 색(서버 app-lx).
 *  채널 · 메타 이름은 잠정 — app-lx 최종 이름이 오면 여기 한 곳만 바꾼다. 거리 숫자는 D435i(m) · 보정 전에는 그림 가운데 한 점만 */
export const DEPTH_V2_CH = 'depth_v2' as const;
export type DepthV2Ch = typeof DEPTH_V2_CH;
/** 시뮬 · 데모 로봇 탭이 화면에서 잰 라이다 판(simsense useSimLidar)을 세는 칸. 센서 흐름 「라이다 받는 값」 은 이 칸이 있으면 이것(실제로 그리는 점군 갱신 · 장부 R30 Codex 막음 2), 없으면 서버 lidar 칸 */
export const SIM_LIDAR_RX = 'lidar_sim' as const;
export type SimLidarRx = typeof SIM_LIDAR_RX;
/** depth_points: [{u, v, m}] 의 이름들 */
export const DEPTH_V2_META = { points: 'depth_points', u: 'u', v: 'v', m: 'm' } as const;
/** u · v 단위: 'frac' = 그림 크기에 대한 0..1(왼쪽 위 0,0 · 오른쪽 아래 1,1 · app-lx 01:21 확정) · 'px' = 받은 그림 픽셀 */
export const DEPTH_V2_UV: 'frac' | 'px' = 'frac';
export type DepthPt = { u: number; v: number; m: number };
const PT_MAX = 64;
/** 메타의 거리 점 — 모양이 틀린 점은 버린다(잠정 이름이라 판 전체를 거절하지 않음) */
export function depthPts(meta: Record<string, unknown>): DepthPt[] {
  const a = meta[DEPTH_V2_META.points], K = DEPTH_V2_META;
  if (!Array.isArray(a)) return [];
  const out: DepthPt[] = [];
  for (const x of a.slice(0, PT_MAX)) {
    const o = x as Record<string, unknown> | null, u = o?.[K.u], v = o?.[K.v], m = o?.[K.m];
    if (typeof u !== 'number' || typeof v !== 'number' || typeof m !== 'number' || ![u, v, m].every(Number.isFinite) || !(m > 0) || u < 0 || v < 0) continue;
    if (DEPTH_V2_UV === 'frac' && (u > 1 || v > 1)) continue;
    out.push({ u, v, m });
  }
  return out;
}
/** 점의 그림 안 자리(0..1). 'px' 면 받은 그림 크기(w · h)로 나눔 · 그림 밖이면 null */
export function depthPtAt(p: DepthPt, w: number, h: number): [number, number] | null {
  const x = DEPTH_V2_UV === 'px' ? (w > 0 ? p.u / w : NaN) : p.u, y = DEPTH_V2_UV === 'px' ? (h > 0 ? p.v / h : NaN) : p.v;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
}
type Raw = DriveFeed;
/** 5 cm 칸(3D «상자» 한 변 — lidar3d.tsx) · 로봇보다 이만큼 높은 점(천장)은 위에서 본 그림(lidarmap.tsx)에서만 숨긴다 */
export const CELL_M = 0.05, CEIL_M = 1.2;
const poseOf = (p: unknown): Pose | null => {
  const q = p as Pose | null;
  return q && [q.x, q.y, q.z, q.yaw].every((v) => typeof v === 'number' && Number.isFinite(v)) ? { x: q.x, y: q.y, z: q.z, yaw: q.yaw } : null;
};
export const RETRY_MS = 2000;
export const DEPTH_HINT = '깊이 카메라 영상이 아직 오지 않습니다. 로봇 컴퓨터의 깊이 카메라 프로그램이 켜져 있는지 확인하세요';
export const NO_SIGNAL: Record<DriveCh, string> = { rgb: '카메라 신호 없음', lidar: '라이다 신호 없음', depth: '깊이 카메라 신호 없음' };
const blank = (state: Feed['state'] = 'wait', why = ''): Raw => ({ state, why, at: 0, seq: -1, img: '', xyz: new Float32Array(0), n: 0, frame: '', truncated: false, ver: 0, range: null, pose: null });
/** 계약 depth_min_m·depth_max_m: 유한·0≤min<max≤10000 — 아니면 null(RGB 를 뎁스로 보여 주지 않음) */
const depthRange = (m: Record<string, unknown>): [number, number] | null => {
  const a = m.depth_min_m, b = m.depth_max_m;
  return m.source === 'go2_depth' && typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) && a >= 0 && a < b && b <= 10_000 ? [a, b] : null;
};
/** 에이전트 장치 go2-identity 의 영구 오류 문구(setup/runtime.py identity.fault — 랜선이 바뀌어 다른 몸일 수 있음, 프로그램을 다시 켜야 풀림).
 *  장치 표에 오는 낱말은 key·kind·label·state 뿐이라 «로봇 확인 잠시 안 됨»(잠깐 — 그림 남김)과는 label 로만 가른다 */
/** BODY_FAULT 섬 · 띠 한 줄(W133 결정 가 · PC 로봇 탭 · 폰 조종 화면 같은 상수) */
export const MEDIA_FAULT = '영상 못 받음 · 랜선 확인 뒤 로봇 프로그램 다시 실행';
/** 칸 글은 「… 신호 없음」 한 줄(mai 03:28 · 04:24): 받지 않을 때의 까닭은 칸에 쓰지 않음(할 일 있는 것만 섬 · 띠) */
export const quietFeed = <F extends { state: string; why?: string }>(f: F): F => (f.state !== 'live' && f.why ? { ...f, why: '' } : f);
export const IDENTITY_FAULT_LABEL = '로봇 연결 정보 변경 · 이동 잠김';
export const BODY_FAULT = '로봇 연결 정보가 바뀌어 받지 않습니다. 랜선을 확인한 뒤 로봇 프로그램을 다시 실행하세요';
export const bodyFault = (devices: readonly Device[] | null | undefined) =>
  !!devices?.some((d) => d.key === 'go2-identity' && d.state !== 'OK' && d.label === IDENTITY_FAULT_LABEL);   // MISSING 이어도 문구가 남으면 영구 오류(link/session.py — 오래되면 state 만 MISSING)
/** 기체번호가 MAC 자리표시 범위(앞 수 0xFFFF0000~0xFFFFFFFF, agent setup/storage.py mac_serial · server pairing.py)인 실기 = MAC 으로 몸을 확인하는 로봇일 수 있음 —
 *  그런 에이전트는 비어 있지 않은 장치 표마다 go2-identity 를 넣는다(setup/runtime.py: mac_identity 가 있을 때만). 같은 범위의 DDS 기체번호(4294967295-17 등, contracts 허용)·시뮬은 go2-identity 가 원래 없다(RV-448 ②).
 *  ponytail: 목록(ROBOTS)에 없는 로봇은 확인할 수 없어 예전처럼 ONLINE 표면 연다 — 조종 화면은 목록에서 고른 로봇만 띄운다 */
export const macBody = (robot: string) => {
  const r = ROBOTS.find((x) => x.id === robot), hi = Number(r?.serial?.split('-')[0]);
  return !!r && !r.sim && hi >= 0xffff0000 && hi <= 0xffffffff;
};
/** 그 로봇의 장치 표를 이번 상태 연결에서 받기 전(새로고침·상태 소켓 다시 붙음 = rt state 비어 있음)·로봇 끊김(OFFLINE 의 장치 표는 빈 것) 동안의 까닭 —
 *  에이전트는 영구 오류를 다시 켤 때까지 장치 표로 계속 보내므로(setup/runtime.py), 화면이 따로 기억하지 않고 표를 다시 받아 본다(RV-442) */
export const BODY_CHECK = '로봇 상태를 확인하는 중입니다';
type Gate = 'ok' | 'wait' | 'fault';
/** 자리표시 범위 실기(mac)는 빈 표(에이전트 첫 상태 전·3 s 넘게 상태 없음, server robots.py live_state)·go2-identity MISSING 이면 «아직 모름»(RV-445 ①).
 *  비어 있지 않은 표에 go2-identity 가 아예 없으면 MAC 에이전트가 아님(DDS 기체) — ok(RV-448 ②). «로봇 확인 잠시 안 됨»(ERROR, 영구 오류 문구 아님)은 ok — 그림·소켓을 남긴다 */
const gateOf = (s: { connection?: string; devices?: readonly Device[] } | null | undefined, mac: boolean): Gate =>
  !s || s.connection !== 'ONLINE' ? 'wait' : bodyFault(s.devices) ? 'fault'
    : mac && (!s.devices?.length || s.devices.some((d) => d.key === 'go2-identity' && d.state === 'MISSING')) ? 'wait' : 'ok';
export const driveMediaGate = (robot: string, state: Parameters<typeof gateOf>[0]) => gateOf(state, macBody(robot));
export const driveMediaUrl = (robot: string, ch: DriveCh | DepthV2Ch) =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/robots/${encodeURIComponent(robot)}/drive-media/${ch}`;

/** 로봇·채널별 지금·지난 epoch 기록 — 칸을 숨겼다 열어도(on, 카메라·뎁스 칸은 내려갔다 다시 붙음) 이어간다: 다시 구독할 때 늦은 지난 epoch 판을 새 시작으로 받지 않게(RV-450 ② · RV-452).
 *  그 로봇을 받는 훅이 하나도 없으면(화면 나감) 버린다 */
type Eps = { epoch: number | null; gone: Set<number> };

/** captureMs estimates capture to relay enqueue. It uses the sender and server clocks.
 *  queueMs uses the server's monotonic clock. deliveryMs still requires synchronized server and browser clocks. */
export function driveMediaTiming(header: Record<string, unknown>, received = Date.now()) {
  const queueMs = header.relay_queue_ms;
  if (typeof queueMs !== 'number' || !Number.isFinite(queueMs) || queueMs < 0) return null;
  const timestamp = (value: unknown) => typeof value === 'string' ? Date.parse(value) : NaN;
  const elapsed = (delta: number) => Number.isFinite(delta) && delta >= 0 ? delta : null;
  const sent = timestamp(header.relay_sent_at);
  return { captureMs: elapsed(sent - timestamp(header.captured_at) - queueMs), deliveryMs: elapsed(received - sent), queueMs };
}
const EPS = new Map<string, { users: number; ch: Partial<Record<DriveCh | DepthV2Ch, Eps>> }>();
const epsRobot = (robot: string) => { let r = EPS.get(robot); if (!r) EPS.set(robot, (r = { users: 0, ch: {} })); return r; };

/** 이 칸이 떠 있는 동안(on) 그 채널을 받는다 — on=false 면 열지 않고, 꺼지면 닫고 비운다.
 *  그 로봇의 장치 표를 이번 상태 연결에서 받고 go2-identity 가 영구 오류가 아닐 때만 연다. 영구 오류면 구독을 놓고 남은 그림을 버린 채 «신호 없음 — 까닭» */
/** 시뮬 로봇 drive-media 스위치 한 곳. 서버 S9 · S9b(app-lx 다음 묶음 67eded21)부터 시뮬도 보내므로 켬(true). 끄면 시뮬은 소켓을 열지 않고 SIM_NO_MEDIA.
 *  S9 · S9b 시뮬은 라이다만 보낸다(2 Hz · lidar_link · rgb 없음 · slam_pose null · app-lx 10:46) → 시뮬은 SIM_CH 채널만 열고, 나머지 칸은 SIM_CAM_NONE */
export const simMedia = { on: true };
const SIM_CH: readonly DriveCh[] = ['lidar'];
/** 시뮬 · 데모 깊이 칸: 서버(S9)가 깊이를 보내지 않음 — «신호 없음»(고장처럼 읽힘) 대신 이름 붙은 빈칸(D7) */
export const SIM_DEPTH_NONE = '깊이 · 서버가 아직 보내지 않음';
/** 데모 로봇(서버 시뮬 몸 · 화면은 실기와 같게 · 메모리 「데모 = 실기」): 「시뮬」 이라 말하지 않고 사실만(실서버 live-0953 폰 K-04) */
export const DEMO_NO_MEDIA = '아직 영상 없음', DEMO_CAM_NONE = '카메라 영상 없음 · 라이다만';
export const SIM_NO_MEDIA = '시뮬 로봇은 아직 영상 없음', SIM_CAM_NONE = '시뮬 로봇은 카메라 영상 없음 · 라이다만', MEDIA_DENIED = '영상 연결을 서버가 거절했습니다 (권한 또는 접속 주소)';
/** 서버 drive-media 닫힘 코드(S17 · 실기 · 시뮬 같은 규칙) → 다시 붙지 않을 때의 글. null = 1013(서버 잠시 못 받음) · 1006(끊김 · 코드 없음) · 1001(서버 나감) · 1012(서버 다시 켬)만 2 초 뒤 다시 */
export const closedText = (code: number | undefined): string | null =>
  code === undefined || code === 1006 || code === 1001 || code === 1012 || code === 1013 ? null
  : code === 4401 ? '로그인이 끝나 영상을 받지 않습니다 · 다시 로그인한 뒤 여세요'
  : code === 4403 ? MEDIA_DENIED   // 권한 없음 · 로봇 자격 잃음 · 접속 주소(Origin) 거부 — 서버(S17)가 reason 을 싣지 않아 가를 수 없어 두 까닭을 다 말함
  : code === 1008 ? '서버가 이 영상 채널을 받지 않습니다'
  : code === 4404 ? DEPTH_V2_OFF   // depth_v2 만: 서버에 V2 일꾼이 없음(설정 없음 · GPU 없음 · 일꾼 실패) — 이번 서버 실행 동안 그대로
  : `서버가 영상 연결을 닫았습니다 (코드 ${code})`;
/** 화면이 실제로 받은 주기(W49 · mai 11:10 실서버 Go2 X: 로봇이 보낸 LiDAR 15.4 Hz 인데 브라우저는 1.9 Hz).
 *  로봇 · 채널마다 그린 새 판의 받은 시각을 최근 RX_WINDOW_MS 만 둔다. 같은 판(epoch · 순번)을 두 칸의 소켓이 함께 받아도 한 번만 센다 */
export const RX_WINDOW_MS = 5000;
/** 느린 깊이 그림(실기 V2 0.4 ~ 2 장/초 · 판 사이 3 초 넘김도 흔함)의 창 · 멈춤 문턱: 5 초 창이면 판이 둘 아래로 떨어져 「재지 않음」 과 값 사이를 오갔다(팀장 12/03 04:42) */
export const RX_SLOW_MS = 10_000;
const RX = new Map<string, { t: number; k: string }[]>();
export function noteRx(robot: string, ch: DriveCh | DepthV2Ch | SimLidarRx, k: string, t = performance.now()) {
  const key = `${robot}\n${ch}`, a = RX.get(key) ?? [];
  if (a.some((x) => x.k === k)) return;
  a.push({ t, k });
  while (a.length && t - a[0].t > RX_SLOW_MS) a.shift();
  RX.set(key, a);
}
/** 받은 주기(Hz · fps) = 창 안 판 수 - 1 / 첫 판 ~ 끝 판 시간. 판이 둘 미만이거나, 끝 판 뒤로 평소 간격 두 배(최소 STALE_MS)가 지나면 null(「없음」).
 *  slow = 느린 깊이 그림: 창 RX_SLOW_MS · 끝 판 뒤 RX_SLOW_MS 까지 값을 유지(그림도 그동안 마지막 판을 그대로 둠) */
export function rxRate(robot: string, ch: DriveCh | DepthV2Ch | SimLidarRx, at = performance.now(), slow = false): number | null {
  const win = slow ? RX_SLOW_MS : RX_WINDOW_MS, a = (RX.get(`${robot}\n${ch}`) ?? []).filter((x) => at - x.t <= win && x.t <= at);
  if (a.length < 2) return null;
  const span = a[a.length - 1].t - a[0].t;
  if (!(span > 0)) return null;
  if (at - a[a.length - 1].t > (slow ? RX_SLOW_MS : Math.max(STALE_MS, (2 * span) / (a.length - 1)))) return null;
  return ((a.length - 1) * 1000) / span;
}
/** sim = 이 로봇이 시뮬(simMedia.on 이면 SIM_CH 만 열음) · demo = 데모 로봇(같은 채널 규칙 · 빈칸 글만 DEMO_*). 닫힘 코드 규칙은 실기와 같음(closedText) */
export function useDriveFeed(robot: string, ch: DriveCh | DepthV2Ch, on = true, sim = false, demo = false): DriveFeed {
  const simOff = sim && (!simMedia.on || !SIM_CH.includes(ch as DriveCh));
  const [feed, setFeed] = useState<Raw>(blank), hold = useRef((_g: Gate) => {});
  useEffect(() => {
    const r = epsRobot(robot);
    r.users++;
    return () => { if (!--r.users && EPS.get(robot) === r) EPS.delete(robot); };
  }, [robot]);
  const gate = driveMediaGate(robot, useLive(robot).state), now = useRef(gate);
  now.current = gate;
  useEffect(() => {
    if (!on || simOff) return;
    // denied = 다시 붙지 않는 닫힘(closedText · 4401 · 4403 · 1008 등)을 받음: 이 구독(로봇 · 채널 · 켬)이 바뀌기 전엔 다시 열지 않고 거절 글을 그대로 둠(탭 숨김 · 로봇 끊김에도 · Codex 4e5342bd P2)
    let ws: WebSocket | null = null, retry: ReturnType<typeof setTimeout> | undefined, alive = true, denied = false;
    const ep = (epsRobot(robot).ch[ch] ??= { epoch: null, gone: new Set() });
    let top = -1, pending: MediaPointCloudHeader | null = null, skip = false, ver = 0;   // skip = pending 의 본문은 읽기만 하고 쓰지 않음 — 이미 본 판·지난 epoch 판(RV-443 ④)
    const gone = ep.gone;   // 지난 epoch(에이전트가 켤 때마다 52비트 무작위라 다시 쓰지 않음)
    const timingEnabled = new URLSearchParams(location.search).has('mediaTiming');
    let timingHeader: Record<string, unknown> | null = null;
    const reportTiming = (header: Record<string, unknown> | null) => {
      if (!timingEnabled || !header) return;
      const timing = driveMediaTiming(header);
      if (timing) window.dispatchEvent(new CustomEvent('foothold:media-timing', { detail: { robot, channel: ch, ...timing } }));
    };
    const put = (p: Partial<Raw>) => setFeed((f) => ({ ...f, ...p }));
    /** drop = 그림까지 버림, 아니면 받은 그림이 있으면 남기고 상태·까닭만 바꾼다 */
    const clear = (state: Feed['state'], why = '', drop = false) => { pending = timingHeader = null; setFeed((f) => (drop || !hasPicture(f) ? { ...blank(state, why), ver: ++ver } : { ...f, state, why })); };
    const close = () => { if (ws) { ws.onmessage = ws.onclose = null; ws.close(1000); ws = null; } clearTimeout(retry); };
    const again = (state: Feed['state'], why = '') => { close(); clear(state, why, state === 'bad'); if (alive && document.visibilityState !== 'hidden') retry = setTimeout(open, RETRY_MS); };
    const frame = (data: unknown) => {
      if (typeof data !== 'string') {   // 점군 바이너리: 바로 앞 media.points 머리와 짝일 때만
        const h = pending, dup = skip; pending = null; skip = false;
        const timing = timingHeader; timingHeader = null;
        const xyz = ch === 'lidar' && h && data instanceof ArrayBuffer ? pointsBody(data, h) : null;
        // 재전송이어도 모양 검사가 먼저 — odom 판에 필수 pose 가 없으면 약속 위반(RV-448 ③)
        if (!xyz || !h || ((h.frame as string) === 'odom' && !poseOf(h.pose))) return again('bad', '받은 자료가 media/1 약속과 다릅니다');
        if (h.epoch === ep.epoch) top = h.seq;   // 본문까지 받아야 그 순번을 본 것(RV-448 ①) — 지난 epoch 판은 지금 순번을 바꾸지 않음
        if (dup) return;   // 이미 그린 판·버린 판
        reportTiming(timing);
        noteRx(robot, ch, `${h.epoch}:${h.seq}`);
        const lidarStream = ROBOTS.find((r) => r.id === robot)?.sim ? undefined : `${robot}/${h.epoch}`;
        return put({ state: 'live', why: '', at: performance.now(), seq: h.seq, frame: h.frame, truncated: h.truncated, xyz, n: h.count, edge: pointsEdge(h), pose: (h.frame as string) === 'odom' ? poseOf(h.pose) : null, lidarStream, body: sim && h.frame === 'lidar_link', ver: ++ver });
      }
      let m: Record<string, unknown>;
      try { m = JSON.parse(data); } catch { return again('bad', '받은 자료를 읽지 못했습니다'); }
      if (pending || m.version !== 'media/1' || m.channel !== ch || m.robot !== robot || !Number.isInteger(m.epoch)) return again('bad', '받은 자료가 media/1 약속과 다릅니다');
      const now0 = m.t === 'media.status' && m.epoch === 0;   // 서버가 붙자마자 보내는 «최근 자료 없음» — 새 시작 아님
      if (!now0 && gone.has(m.epoch as number)) {   // 늦게 온 지난 epoch 판 — 버린다(점군이면 뒤따르는 본문까지, 연결은 그대로 · RV-443 ④)
        if (m.t !== 'media.points' || ch !== 'lidar') return;
        if (!(pending = pointsHeader(m, true))) return again('bad', '받은 자료가 media/1 약속과 다릅니다');
        skip = true; return;
      }
      if (m.epoch !== ep.epoch && !now0) { if (ep.epoch !== null) gone.add(ep.epoch); ep.epoch = m.epoch as number; top = -1; clear('wait', '', true); }   // 로봇 쪽이 새로 시작함 — 지난 그림을 버린다
      if (m.t === 'media.status') return clear('none', reasonText(String(m.reason ?? '')));
      // 같은 epoch 의 같은 순번 = 이미 본 판: 새 소켓이 붙으면 서버가 1초 안의 마지막 판을 다시 보낸다(server drive_media.py viewer — 짧은 OFFLINE 뒤 등).
      // 모양은 그대로 따지고 그림만 바꾸지 않는다(RV-445 ②). 순번이 되돌아감은 약속 위반 — 서버의 마지막 판은 늘 본 것 중 가장 새것이다
      if (!Number.isInteger(m.seq) || (m.seq as number) < Math.max(top, 0)) return again('bad', '순번이 어긋났습니다');
      const seen = m.seq === top;
      // 라이다 머리는 순번을 아직 확정하지 않는다 — 머리만 받고 끊긴 판을 다시 붙어 같은 순번으로 받으면 그린다(RV-448 ①, 중계기는 머리·본문을 따로 보냄)
      if (m.t === 'media.points' && ch === 'lidar' && (pending = pointsHeader(m, true))) { timingHeader = m; skip = seen; return; }
      top = m.seq as number;
      if (m.t === 'media.video' && ch === 'rgb' && m.mime === 'image/jpeg' && typeof m.jpeg === 'string' && m.jpeg) {
        if (!seen) { reportTiming(m); noteRx(robot, ch, `${m.epoch}:${top}`); }
        return seen ? undefined : put({ state: 'live', why: '', at: performance.now(), seq: top, img: `data:image/jpeg;base64,${m.jpeg}` });
      }
      if (m.t === 'media.video' && ch === DEPTH_V2_CH && m.mime === 'image/jpeg' && typeof m.jpeg === 'string' && m.jpeg) {   // 새 깊이(W122): 범위 · source 를 따지지 않음(이미 색칠됨)
        if (!seen) { reportTiming(m); noteRx(robot, ch, `${m.epoch}:${top}`); }
        return seen ? undefined : put({ state: 'live', why: '', at: performance.now(), seq: top, img: `data:image/jpeg;base64,${m.jpeg}`, v2: true, pts: depthPts(m) });
      }
      const range = m.t === 'media.video' && ch === 'depth' ? depthRange(m) : null;
      if (range && m.mime === 'image/jpeg' && typeof m.jpeg === 'string' && m.jpeg) {
        if (!seen) { reportTiming(m); noteRx(robot, ch, `${m.epoch}:${top}`); }
        return seen ? undefined : put({ state: 'live', why: '', at: performance.now(), seq: top, img: `data:image/jpeg;base64,${m.jpeg}`, range });
      }
      again('bad', '받은 자료가 media/1 약속과 다릅니다');
    };
    function open() {
      clearTimeout(retry);
      if (!alive || ws || now.current !== 'ok' || document.visibilityState === 'hidden') return;
      const w = ws = new WebSocket(driveMediaUrl(robot, ch) + (timingEnabled ? '?timing=1' : ''));
      w.binaryType = 'arraybuffer';
      w.onmessage = (e: { data?: unknown }) => { if (ws === w) frame(e.data); };
      w.onclose = (e?: { code?: number }) => { if (ws !== w) return; ws = null; const why = closedText(e?.code); if (why) { alive = false; denied = true; return clear('none', why, true); } again('lost', '연결이 끊겼습니다'); };   // 거절(4401 · 4403 · 1008 등)은 다시 붙지 않음 · 1001 · 1006 · 1012 · 1013 만 다시 시도
    }
    const vis = () => { if (denied) return; if (document.visibilityState === 'hidden') { close(); clear('off'); } else open(); };
    // 장치 표 확인 전·로봇 끊김이면 닫고 받은 그림은 남긴다(«마지막 그림»), 영구 오류면 닫고 그림을 버린다
    hold.current = (g) => { if (denied) return; if (g === 'ok') { if (!ws) clear('wait'); return open(); } close(); if (g === 'fault') clear('none', BODY_FAULT, true); else clear('wait', BODY_CHECK); };
    document.addEventListener('visibilitychange', vis);
    hold.current(now.current);
    return () => { alive = false; hold.current = () => {}; close(); document.removeEventListener('visibilitychange', vis); setFeed(blank()); };
  }, [robot, ch, on, simOff, sim]);
  useEffect(() => hold.current(gate), [gate]);
  return simOff ? blank('none', simMedia.on ? (demo ? DEMO_CAM_NONE : SIM_CAM_NONE) : demo ? DEMO_NO_MEDIA : SIM_NO_MEDIA) : gate === 'fault' ? blank('none', BODY_FAULT) : feed;
}

/** 신선도 시계: 켜진 동안 0.25 s 마다 다시 그림 — 소켓이 열린 채 판이 멈춰도 2 초(STALE_MS) 뒤 «마지막 그림» · «신호 없음» 으로 바꾼다.
 *  PC 서버 경유 조종(serverdrive)과 폰 조종 화면(drive)이 같이 쓴다(새 판 · 상태 메시지에 기대지 않음) */
export function useFeedClock(on = true) {
  const [, tick] = useState(0);
  useEffect(() => { if (!on) return; const i = setInterval(() => tick((n) => n + 1), 250); return () => clearInterval(i); }, [on]);
}

/** 깊이 칸(W122 · 팀장 12/03 04:42 「이전껀 에러 같으니 버려」): 실기는 depth_v2 하나만 받는다. 옛 깊이(depth · 주황 덮개)로 돌아가지 않음.
 *  V2 판이 늦으면 받아 둔 마지막 판을 그대로 둔다(흐림 · 깜박임 없음 · 늦음은 섬 한 줄). 서버 V2 꺼짐(4404)은 그림 없는 같은 칸 + 섬 한 줄(DEPTH_V2_OFF).
 *  시뮬 · 데모는 이 소켓을 열지 않음(robotu4 useSimDepth 가 같은 꼴 DriveFeed 를 만든다) */
export function useDepthFeed(robot: string, on: boolean, sim = false, demo = false): DriveFeed {
  const real = !sim && !demo, f = useDriveFeed(robot, DEPTH_V2_CH, on && real, sim, demo);
  useFeedClock(on && real);
  return f;
}
export const DEPTH_V2_OFF = '서버의 깊이 그림이 꺼져 있습니다';
/** 깊이 그림이 늦음(마지막 판 그대로 · 섬 한 줄): 점이 노랑 · 회색(feedTone)인데 그림이 있을 때 */
export const DEPTH_LATE = '깊이 그림 늦음 · 마지막 그림';
/** 깊이 칸 섬 한 줄: 서버 V2 꺼짐 · 늦음. 받는 중이거나 그림도 까닭도 없으면 '' */
export function depthIsle(f: Feed, at = performance.now()) {
  if (f.why === DEPTH_V2_OFF) return DEPTH_V2_OFF;
  return hasPicture(f) && at - f.at > LATE_MS ? DEPTH_LATE : '';   // 판 사이 1 초마다 오는 「새 자료 없음」 상태(state none)로는 늦음이라 하지 않음 — 받은 지 LATE_MS 넘을 때만
}

/** 지금 그림이 아닌 까닭 — 받는 중이고 새것이면 null */
const whyNot = (f: Feed, at: number) => (f.state !== 'live' ? f.why : at - f.at <= STALE_MS ? null : '2초 넘게 새 자료가 없습니다');
/** 받아 둔 그림(카메라·뎁스 사진 또는 라이다 점)이 있다 */
export const hasPicture = (f: Feed) => f.img !== '' || f.n > 0;

/** 칸에 쓸 한 줄 — 받는 중이고 새것이면 '', 아니면 «카메라/라이다/뎁스 카메라 신호 없음» + 까닭 */
export function driveFeedText(f: Feed, ch: DriveCh, at = performance.now()) {
  const why = whyNot(f, at);
  return why == null ? '' : why ? `${NO_SIGNAL[ch]} · ${why}` : NO_SIGNAL[ch];
}

/** 남겨 둔 마지막 그림 위 표시 «마지막 그림 · N초 전»(+ 까닭 한 줄) — 지금 그림이거나 받은 그림이 없으면 '' */
export function driveFeedHeld(f: Feed, at = performance.now()) {
  const why = whyNot(f, at);
  return why == null || !hasPicture(f) ? '' : `마지막 그림 · ${Math.max(0, Math.floor((at - f.at) / 1000))}초 전${why ? `\n${why}` : ''}`;
}

/** 깊이 칸 글(W58 · 팀장 11/30 12:01): 그림이 없을 때 빈 칸 한 줄. 새 자료 없음이면 개발자 글 대신 «깊이 영상이 잠시 멈췄습니다». 그 밖의 까닭(거절 · 로그인 등)은 그대로.
 *  그림이 있을 때 멈춤 글(옛 depthFeedHeld «… · N초 전 그림»)은 없앰 — 보기 단추 옆 점(feedTone · feedTip · 팀장 13:02) */
export const DEPTH_PAUSED = '깊이 영상이 잠시 멈췄습니다';
const NO_FRESH = reasonText('No fresh source sample within 1 second');
/** 보기 단추 옆 작은 점 색(팀장 11/30 13:02): live = 받는 중(초록) · late = 연결은 있고 새 판이 늦음(노랑) · off = 끊김 · 아직 없음(회색) */
export type FeedTone = 'live' | 'late' | 'off';
/** 점 · 흐림 문턱(app-lx 13:31 실기 깊이 0.54 장/초 · 라이다 1.95 Hz): 판 사이가 2 초 가까워도 깜박이지 않게 마지막 판에서 3 초까지 받는 중,
 *  10 초까지 늦음, 그 뒤 끊김. 연결이 닫히거나 로봇이 «새 자료 없음» 을 알리면(state 가 live 아님) 바로 끊김. 주기 · 크기(160 × 120 · 320 × 240 · 10 장/초)에 매이지 않음 */
export const LATE_MS = 3000, OFF_MS = 10_000;
export function feedTone(f: Feed, at = performance.now()): FeedTone {
  // 깊이 V2 판(v2): 판 사이에 오는 「새 자료 없음」 · 끊김 상태로 바로 회색이 되지 않음 — 받은 뒤 시간만으로(느린 V2 에서 점이 깜박였음 · 팀장 12/03 04:42)
  if (!hasPicture(f) || (f.state !== 'live' && !(f as DriveFeed).v2)) return 'off';
  const age = at - f.at;
  return age <= LATE_MS ? 'live' : age <= OFF_MS ? 'late' : 'off';
}
/** 점에 마우스를 올리면 나오는 한 줄: 받는 중 · «3초 전 그림» · 그림이 없으면 빈 칸 글(한국어만) */
export function feedTip(f: Feed, ch: DriveCh, at = performance.now()) {
  const tone = feedTone(f, at);
  if (tone === 'live') return '받는 중';
  if (hasPicture(f)) return `${Math.max(0, Math.floor((at - f.at) / 1000))}초 전 그림`;
  return (ch === 'depth' ? depthFeedText(f, at) : driveFeedText(f, ch, at)) || NO_SIGNAL[ch];
}
export function depthFeedText(f: Feed, at = performance.now()) {
  const t = driveFeedText(f, 'depth', at);
  return t && (f.state === 'live' || f.why === NO_FRESH) ? `${NO_SIGNAL.depth} · ${DEPTH_PAUSED}` : t;
}
