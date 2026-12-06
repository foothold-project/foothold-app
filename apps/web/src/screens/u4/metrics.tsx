// 3D 칸 왼쪽 위 데이터 정보 칸(팀장 11-29 D6 · W95 표 하나 · W106 11/30 20:50 센서 흐름 다섯 줄 · 상태 점). 바탕은 위 정지 카드와 같은 유리(g dk). 받지 못한 값은 「없음」(지어내지 않음).
// 값 출처: state.metrics(S5 계약 LiveMetrics · app-lx 11-29). 왕복 = metrics.rtt_ms, 없으면 state.latency_ms(같은 값) · 본체 온도 = metrics.body_temp_c,
// 없으면 robot_info.temperature.body 최댓값. metrics 가 null 이면(서버: 3 s 넘게 낡은 상태 · 끊긴 로봇) 모든 칸 「없음」 · 칸이 없는 옛 서버(undefined)는 옛 값 그대로.
// 시뮬 · 데모(robotKind ≠ real)는 policy_hz · gait_mode · rtt_ms · imu_hz(약 20 Hz) · lidar_hz(약 2 Hz)를 채움(app-lx 34d79eb1 · 01:42) · 문턱은 SIM_RULES.
// 시뮬이 만들지 않는 줄(SIM_NOT_MADE: 카메라 · 카메라 지연 · 깊이 · 본체 온도 · 링크)은 「시뮬 없음」. 실기는 cam_latency_ms · link · policy_hz 가 null 이 정상 → 값 없는 칸은 색 없음
import { useEffect, useState } from 'react';
import { tempLevel } from '../../proto/u5';
import { GAITS } from '../../gait';
import { mountMetrics, showMetrics } from '../../rt';
import { DEPTH_V2_CH, SIM_LIDAR_RX, rxRate } from '../../drivemedia';

/** 계약 LiveMetrics(contracts/ts) 와 같은 칸 · 웹에서 읽는 데 쓰는 꼴(gait_mode · link 는 모르는 값도 그대로 보이게 넓게) */
export type Metrics = { rtt_ms?: number | null; cam_latency_ms?: number | null; cam_fps?: number | null; lidar_hz?: number | null; depth_fps?: number | null; imu_hz?: number | null;
  policy_hz?: number | null; gait_mode?: string | null; link?: string | null; body_temp_c?: number | null };
type St = { latency_ms?: number | null; metrics?: Metrics | null; gait?: { gait?: string | null } | null; robot_info?: { temperature?: { body?: (number | null)[] } | null } | null; posture?: { state?: string | null } | null } | null | undefined;
export type Tone = 'warn' | 'bad' | null;
/** 기준(가정 · 11-29 W3): 높을수록 나쁨 = hi, 낮을수록 나쁨 = lo. [주의, 나쁨].
 *  cam_fps 4 / 2 는 임시(가정): 실기 서버가 앞 카메라를 0.2 s 마다 읽어 5 Hz 안팎이 정상이라 15 / 8 이면 늘 빨강 · 팀장 결정 전 */
export const RULES = {
  rtt: { hi: [150, 300] }, cam_lat: { hi: [200, 400] }, cam_fps: { lo: [4, 2] }, lidar_hz: { lo: [8, 5] },
  depth_fps: { lo: [4, 2] },   // 임시(app-lx 11-29): S5 302e2ca9 부터 서버는 늘 null(도착을 셀 자리 없음 · null 은 「없음」 · 색 없음). 서버가 값을 주게 되면 다시 정함
  imu_hz: { lo: [200, 100] }, policy_hz: { lo: [45, 30] },
} as const satisfies Record<string, { hi?: readonly [number, number]; lo?: readonly [number, number] }>;
/** 시뮬 · 데모 문턱(app-lx 01:42 · 34d79eb1): 시뮬 에이전트가 내는 정상 값이 lidar_hz 약 2(FH_SIM_MEDIA_LIDAR_HZ 최대 2) · imu_hz 약 20 이라
 *  실기 문턱(lidar 8 / 5 · imu 200 / 100)이면 늘 빨강. 그 정상 값 아래로 떨어질 때만 색. 나머지 칸은 실기 문턱 그대로 */
export const SIM_RULES = { ...RULES, lidar_hz: { lo: [1.5, 1] }, imu_hz: { lo: [15, 10] } } as const;
/** 시뮬이 만들지 않는 줄(app-lx 01:42): 값이 비면 「없음」 대신 까닭이 보이는 SIM_NONE */
export const SIM_NOT_MADE = new Set(['cam_fps', 'cam_lat', 'depth_fps', 'body', 'link']);
export const SIM_NONE = '실기에서만';
/** 정책 주기(app-lx 03:29 · 03:30): MuJoCo 다리만 policy_hz 를 냄. 시뮬 · 데모는 멈춰 서기 · 앉음 · 엎드림(PD 붙잡기)에서 1 s 넘게 정책이 안 돌면 null = 「정책 쉼」(색 없음).
 *  실기 에이전트는 policy_hz 를 내지 않음(늘 null) = 「실기 값 없음」. metrics 자체가 없으면(낡은 상태) 「없음」 */
export const POLICY_REST = '정책 쉼', REAL_NONE = '시뮬에서만';
export function tone(k: keyof typeof RULES, v: number | null | undefined, sim = false): Tone {
  if (v == null || !Number.isFinite(v)) return null;
  const r: { hi?: readonly number[]; lo?: readonly number[] } = (sim ? SIM_RULES : RULES)[k];
  if (r.hi) return v >= r.hi[1] ? 'bad' : v >= r.hi[0] ? 'warn' : null;
  return v <= r.lo![1] ? 'bad' : v <= r.lo![0] ? 'warn' : null;
}
export const LINK: Record<string, string> = { wifi: 'Wi-Fi', lte: 'LTE', ethernet: '유선', wired: '유선' };
/** 걷기 모드 글: metrics.gait_mode, 없으면 rt 에 이미 오는 state.gait.gait(시뮬 · 데모도 보냄 · 팀장 01:14) */
const gaitName = (g: string | null | undefined) => (g ? GAITS.find((x) => x.g === g)?.name ?? g : null);
export type Row = { k: string; name: string; v: string | null; unit: string; tone: Tone; /** 값이 비면 「시뮬 없음」(시뮬이 만들지 않는 줄) */ simNone?: boolean; /** 값이 비면 보일 까닭 글(정책 쉼 · 실기 값 없음) */ note?: string;
  /** W49: 받은 주기 줄(카메라 · LiDAR · 깊이)에서 로봇이 보낸 값. 표는 v(화면이 받은 값) 뒤에 「로봇 쪽 …」 으로 작게 · 칩은 받은 값이 없을 때만 이 값 */ side?: string | null; /** mai 13:01: 화면이 그 영상을 안 받는 중이라 v 가 로봇 값 (표에 「화면 안 받음」 작게) */ idle?: boolean };
/** W49 화면이 실제로 받은 주기(drivemedia rxRate). 주지 않으면(rt 비교 · 로봇 모름) 옛 꼴 그대로 로봇 값만 */
export type Rx = { cam_fps?: number | null; lidar_hz?: number | null; depth_fps?: number | null };
/** 로봇 왕복 지연(ms) 한 원천: 머리 연결 칸 · 왕복 칩 · 펼친 표가 같이 씀(D6). metrics.rtt_ms, 없으면 state.latency_ms(같은 값) · metrics null(낡은 상태)이면 없음 */
export const rttOf = (s: St): number | null => { const v = s?.metrics === null ? null : s?.metrics?.rtt_ms ?? s?.latency_ms; return v == null || !Number.isFinite(v) ? null : v; };
export const RX_IDLE = '안 받음';
export function metricRows(s: St, sim = false, rx?: Rx): { chips: Row[]; rest: Row[] } {
  const gone = s?.metrics === null, m: Metrics = s?.metrics ?? {}, n = (x: number | null | undefined, d = 0) => (x == null || !Number.isFinite(x) ? null : x.toFixed(d));
  const body = gone ? [] : (s?.robot_info?.temperature?.body ?? []).filter((x): x is number => typeof x === 'number');
  const bt = m.body_temp_c ?? (body.length ? Math.max(...body) : null), bl = tempLevel(bt);
  const rtt = rttOf(s);
  const chips: Row[] = [
    { k: 'rtt', name: '왕복', v: n(rtt), unit: 'ms', tone: tone('rtt', rtt, sim) },
    { k: 'cam_fps', name: '카메라', v: n(m.cam_fps), unit: 'fps', tone: tone('cam_fps', m.cam_fps, sim) },
    { k: 'lidar_hz', name: 'LiDAR', v: n(m.lidar_hz, 1), unit: 'Hz', tone: tone('lidar_hz', m.lidar_hz, sim) },
  ];
  const rest: Row[] = [
    { k: 'cam_lat', name: '앞 카메라 지연', v: n(m.cam_latency_ms), unit: 'ms', tone: tone('cam_lat', m.cam_latency_ms, sim) },
    { k: 'depth_fps', name: 'D435i 깊이', v: n(m.depth_fps), unit: 'fps', tone: tone('depth_fps', m.depth_fps, sim) },
    { k: 'imu_hz', name: 'IMU', v: n(m.imu_hz), unit: 'Hz', tone: tone('imu_hz', m.imu_hz, sim) },
    { k: 'policy_hz', name: '정책', v: n(m.policy_hz), unit: 'Hz', tone: tone('policy_hz', m.policy_hz, sim) },
    { k: 'gait', name: '걷기 모드', v: gaitName(gone ? null : m.gait_mode ?? s?.gait?.gait), unit: '', tone: null },
    { k: 'body', name: '본체 온도', v: n(bt), unit: '°C', tone: bl === 'crit' || bl === 'bad' ? 'bad' : bl === 'warn' ? 'warn' : null },
    { k: 'link', name: '링크', v: m.link ? LINK[m.link.toLowerCase()] ?? m.link : null, unit: '', tone: null },
  ];
  // W49(mai 11:10): 받은 값을 앞에, 로봇이 보낸 값은 side. 색은 지금처럼 로봇 값 문턱(받은 주기는 서버 중계 간격이라 문턱이 따로 없음)
  if (rx) for (const r of [...chips, ...rest]) if (r.k === 'cam_fps' || r.k === 'lidar_hz' || r.k === 'depth_fps') { r.side = r.v; r.v = n(rx[r.k], 1); }
  // mai 13:01 · app-lx 12:59: 화면이 그 영상을 안 받는 중(칸을 안 열어 소켓 닫힘)이면 「없음」 대신 로봇 값을 앞에 (옛: 받은 값 없음 → 「없음 · 로봇 쪽 15.4 Hz」)
  for (const r of [...chips, ...rest]) if (r.v == null && r.side != null) { r.v = r.side; r.side = null; r.idle = true; }
  // depth_fps: 서버가 재지 않아 늘 null (app-lx 12:59). 화면이 깊이를 받으면 받은 주기(실기 = depth_v2 판 · 10 초 창 · 시뮬 = 화면이 그린 주기), 아니면 다른 줄 · 시뮬과 같이 줄표 하나(팀장 12/03 04:35 「시뮬도 값」 · 실기만 「재지 않음」 글이던 것)
  if (sim) for (const r of [...chips, ...rest]) if (r.v == null && r.side == null && SIM_NOT_MADE.has(r.k)) r.simNone = true;
  const pol = rest.find((r) => r.k === 'policy_hz')!;
  if (pol.v == null && !gone && s?.metrics) pol.note = !sim ? REAL_NONE : s?.posture?.state === 'TRANSITIONING' ? undefined : POLICY_REST;
  return { chips, rest };
}
// rt 는 이 칸이 보일 글 · 색이 바뀔 때만 다시 그림(날 값 비교는 10 Hz 잡음까지 앱 전체를 다시 그림 · Codex)
showMetrics((s) => JSON.stringify([sensorRows(s as St), rttOf(s as St) == null]));   // W106: 칸에 보이는 네 줄 · 머리 연결 칸 왕복(D6 한 원천 · metrics null 이면 왕복도 빔 · 옛 깊이 「재지 않음」 글이 바뀌며 우연히 다시 그리던 것)
/** W106 데이터 정보 칸 = 센서 흐름 네 줄(팀장 11/30 20:50 승인 · 제안 v8 「데이터 정보 칸」 · mai 21:21). 연결 지연 · 배터리 · 관절 온도 · 조종자 · 걷기 모드는 위 상태 줄에 있어 뺌.
 *  정책 · 앞 카메라 지연 · 본체 온도 · 링크도 센서 흐름이 아니라 뺌. 줄은 값이 없어도 늘 넷(회색 점 = 안 옴) */
export const SENSOR_ROWS = ['cam_fps', 'lidar_hz', 'depth_fps', 'imu_hz'] as const;
type SensorKey = (typeof SENSOR_ROWS)[number];
const SENSOR_NAME: Record<SensorKey, string> = { cam_fps: '앞 카메라', lidar_hz: '라이다', depth_fps: '깊이', imu_hz: 'IMU' };
/** 받는 값 / 로봇 값 두 칸 꼴인 줄(화면이 그 영상을 받음). IMU 는 화면이 받지 않아 로봇 값 하나 */
const STREAM = new Set<SensorKey>(['cam_fps', 'lidar_hz', 'depth_fps']);
/** 점: ok 초록 = 정상 · slow 노랑 = 느림(RULES · SIM_RULES 문턱의 주의 · 나쁨 둘 다) · none 회색 = 안 옴(서버 3 s 낡음 = metrics null, 화면 받은 주기도 STALE_MS 지나면 null) */
export type Dot = 'ok' | 'slow' | 'none';
/** rec = 화면이 받는 값 · rob = 로봇 값(글). recMiss · robMiss = 그 칸이 비었을 때 글. pair = 두 칸 꼴 */
export type SensorRow = Row & { dot: Dot; pair: boolean; rec: string | null; rob: string | null; recMiss: string; robMiss: string;
  /** 시뮬 · 데모 앞 카메라 · 깊이(12/03 조정 04:14 · 실기 = 데모 = 시뮬): 이 화면이 현장 3D 에서 직접 만드는 센서라 로봇 값 칸이 없고 받는 값 하나(옛: 「실기에서만」) */ own: boolean };
export const NONE = '–';   // W133(mai 03:56): 빈 상태 글 없음 · 값 없으면 줄표 하나
export function sensorRows(s: St, sim = false, rx?: Rx): SensorRow[] {
  const { chips, rest } = metricRows(s, sim, rx), all = [...chips, ...rest];
  return SENSOR_ROWS.map((k) => {
    const r = all.find((x) => x.k === k)!, pair = STREAM.has(k);
    // metricRows 가 rx 로 바꿔 둔 글을 두 칸으로 되돌림: idle = 받는 값 없음(v 가 로봇 값) · 아니면 v = 받는 값, side = 로봇 값
    const rec = pair && rx && !r.idle ? r.v : null, rob = !pair ? r.v : rx ? (r.idle ? r.v : r.side ?? null) : r.v;
    const raw = rec != null ? rx![k as 'cam_fps'] : null;
    // 점(mai 21:21): 받는 값이 있으면 그 값에 문턱, 없으면(안 받음 포함) 로봇 값에 문턱(metricRows 의 tone 은 로봇 값으로 셈)
    const t = rec != null && raw != null ? tone(k, raw, sim) : rob != null ? r.tone : null;
    return { ...r, name: SENSOR_NAME[k], tone: t, dot: rec == null && rob == null ? 'none' : t ? 'slow' : 'ok', pair, rec, rob,
      recMiss: rx ? RX_IDLE : NONE, robMiss: sim && SIM_NOT_MADE.has(k) ? SIM_NONE : NONE, own: sim && SIM_NOT_MADE.has(k) };
  });
}
/** 값 칸: 둘 다 없으면 까닭 글 하나. 두 칸 줄은 「받는 값 / 로봇 값 단위」, 한쪽이 비면 그 자리에 「안 받음」 · 「없음」 · 「시뮬 없음」. 단위는 마지막 숫자 뒤 */
const Val = ({ r }: { r: SensorRow }) => {
  const unit = r.unit ? <small>{` ${r.unit}`}</small> : null;
  if (r.own) return r.rec != null ? <><b>{r.rec}</b>{unit}</> : <span className="none">{NONE}</span>;   // 시뮬 앞 카메라 · 깊이: 받는 값 하나 · 못 만들면(WebGL · 현장 3D 없음) 줄표
  if (r.rec == null && r.rob == null) return <span className="none">{r.note ?? (r.simNone ? SIM_NONE : NONE)}</span>;
  if (!r.pair) return <><b>{r.rob}</b>{unit}</>;
  return <>{r.rec != null ? <><b>{r.rec}</b>{r.rob == null && unit}</> : <small className="side">{r.recMiss}</small>}<small className="side">{' / '}</small>
    {r.rob != null ? <><small className="side">{r.rob}</small>{unit}</> : <small className="side">{r.robMiss}</small>}</>;
};
/** 3D 칸 왼쪽 위(큰 보기는 카드 아래) 센서 흐름 칸. 줄마다 점 · 이름 · 받는 값 / 로봇 값. top 이 없으면 감싼 칸의 흐름을 따름
 *  sim = 시뮬 · 데모 로봇(robotKind ≠ real): 시뮬 문턱 */
export function LiveMetrics({ s, top, robot, sim = false }: { s: St; top?: number; robot?: string; sim?: boolean }) {
  const [, tick] = useState(0);
  const rows = sensorRows(s, sim, robot ? { cam_fps: rxRate(robot, 'rgb'), lidar_hz: rxRate(robot, SIM_LIDAR_RX) ?? rxRate(robot, 'lidar'), depth_fps: rxRate(robot, DEPTH_V2_CH, undefined, true) ?? rxRate(robot, 'depth') } : undefined);
  useEffect(() => (robot ? mountMetrics(robot) : undefined), [robot]);
  useEffect(() => { if (!robot) return; const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, [robot]);   // 받은 주기는 rt 밖 값이라 1 s 마다 다시 셈   // 이 칸이 붙은 동안만 rt 가 이 로봇의 칸 글을 비교
  return <div className="g dk lmx" style={top == null ? { position: 'static' } : { top: `${top}px` }} data-u4-metrics aria-label="센서 흐름">
    <table className="lmx-tab"><thead><tr><th>센서 흐름</th><td>받는 값 / 로봇 값</td></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.k} data-metric-row={r.k} data-dot={r.dot} className={r.tone ?? undefined}><th><i className="lmx-dot" aria-hidden="true" />{r.name}</th><td><Val r={r} /></td></tr>)}</tbody>
      {/* 점 색 · 줄표 뜻(팀장 12/03 21:19 RB23 「노란색 · '-' 뜻」 · FIX-LIST 다듬기 14): 표 아래 한 줄 */}
      <tfoot data-u4-metrics-legend><tr><td colSpan={2}><span data-dot="ok"><i className="lmx-dot" aria-hidden="true" />정상</span><span data-dot="slow"><i className="lmx-dot" aria-hidden="true" />느림</span><span data-dot="none"><i className="lmx-dot" aria-hidden="true" />안 옴</span><span>– 받기 전</span></td></tr></tfoot></table>
  </div>;
}
