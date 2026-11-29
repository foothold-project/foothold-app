// 3D 칸 왼쪽 위 실시간 정보(팀장 11-29 05:24 · 05:31 D6): 평소 칩 한 줄(왕복 지연 ms · 카메라 fps · LiDAR Hz), 기준을 넘은 값만 색,
// 표는 처음부터 펼침(팀장 01:14) · 줄을 누르면 접고 그 선택을 기억. 글 크기 · 투명 바탕은 관제 타일 칩(.u5 .chip) 값. 받지 못한 값은 「없음」(지어내지 않음).
// 값 출처: state.metrics(S5 계약 LiveMetrics · app-lx 11-29). 왕복 = metrics.rtt_ms, 없으면 state.latency_ms(같은 값) · 본체 온도 = metrics.body_temp_c,
// 없으면 robot_info.temperature.body 최댓값. metrics 가 null 이면(서버: 3 s 넘게 낡은 상태 · 끊긴 로봇) 모든 칸 「없음」 · 칸이 없는 옛 서버(undefined)는 옛 값 그대로.
// 시뮬 · 데모는 policy_hz · gait_mode · rtt_ms 만, 실기는 cam_latency_ms · link · policy_hz 가 null 이 정상 → 값 없는 칸은 색 없음
import { useEffect, useState } from 'react';
import { tempLevel } from '../../proto/u5';
import { GAITS } from '../../gait';
import { mountMetrics, showMetrics } from '../../rt';

/** 계약 LiveMetrics(contracts/ts) 와 같은 칸 · 웹에서 읽는 데 쓰는 꼴(gait_mode · link 는 모르는 값도 그대로 보이게 넓게) */
export type Metrics = { rtt_ms?: number | null; cam_latency_ms?: number | null; cam_fps?: number | null; lidar_hz?: number | null; depth_fps?: number | null; imu_hz?: number | null;
  policy_hz?: number | null; gait_mode?: string | null; link?: string | null; body_temp_c?: number | null };
type St = { latency_ms?: number | null; metrics?: Metrics | null; gait?: { gait?: string | null } | null; robot_info?: { temperature?: { body?: (number | null)[] } | null } | null } | null | undefined;
export type Tone = 'warn' | 'bad' | null;
/** 기준(가정 · 11-29 W3): 높을수록 나쁨 = hi, 낮을수록 나쁨 = lo. [주의, 나쁨].
 *  cam_fps 4 / 2 는 임시(가정): 실기 서버가 앞 카메라를 0.2 s 마다 읽어 5 Hz 안팎이 정상이라 15 / 8 이면 늘 빨강 · 팀장 결정 전 */
export const RULES = {
  rtt: { hi: [150, 300] }, cam_lat: { hi: [200, 400] }, cam_fps: { lo: [4, 2] }, lidar_hz: { lo: [8, 5] },
  depth_fps: { lo: [4, 2] },   // 임시(app-lx 11-29): S5 302e2ca9 부터 서버는 늘 null(도착을 셀 자리 없음 · null 은 「없음」 · 색 없음). 서버가 값을 주게 되면 다시 정함
  imu_hz: { lo: [200, 100] }, policy_hz: { lo: [45, 30] },
} as const satisfies Record<string, { hi?: readonly [number, number]; lo?: readonly [number, number] }>;
export function tone(k: keyof typeof RULES, v: number | null | undefined): Tone {
  if (v == null || !Number.isFinite(v)) return null;
  const r: { hi?: readonly number[]; lo?: readonly number[] } = RULES[k];
  if (r.hi) return v >= r.hi[1] ? 'bad' : v >= r.hi[0] ? 'warn' : null;
  return v <= r.lo![1] ? 'bad' : v <= r.lo![0] ? 'warn' : null;
}
export const LINK: Record<string, string> = { wifi: 'Wi-Fi', lte: 'LTE', ethernet: '유선', wired: '유선' };
/** 걷기 모드 글: metrics.gait_mode, 없으면 rt 에 이미 오는 state.gait.gait(시뮬 · 데모도 보냄 · 팀장 01:14) */
const gaitName = (g: string | null | undefined) => (g ? GAITS.find((x) => x.g === g)?.name ?? g : null);
export type Row = { k: string; name: string; v: string | null; unit: string; tone: Tone };
/** 로봇 왕복 지연(ms) 한 원천: 머리 연결 칸 · 왕복 칩 · 펼친 표가 같이 씀(D6). metrics.rtt_ms, 없으면 state.latency_ms(같은 값) · metrics null(낡은 상태)이면 없음 */
export const rttOf = (s: St): number | null => { const v = s?.metrics === null ? null : s?.metrics?.rtt_ms ?? s?.latency_ms; return v == null || !Number.isFinite(v) ? null : v; };
export function metricRows(s: St): { chips: Row[]; rest: Row[] } {
  const gone = s?.metrics === null, m: Metrics = s?.metrics ?? {}, n = (x: number | null | undefined, d = 0) => (x == null || !Number.isFinite(x) ? null : x.toFixed(d));
  const body = gone ? [] : (s?.robot_info?.temperature?.body ?? []).filter((x): x is number => typeof x === 'number');
  const bt = m.body_temp_c ?? (body.length ? Math.max(...body) : null), bl = tempLevel(bt);
  const rtt = rttOf(s);
  const chips: Row[] = [
    { k: 'rtt', name: '왕복', v: n(rtt), unit: 'ms', tone: tone('rtt', rtt) },
    { k: 'cam_fps', name: '카메라', v: n(m.cam_fps), unit: 'fps', tone: tone('cam_fps', m.cam_fps) },
    { k: 'lidar_hz', name: 'LiDAR', v: n(m.lidar_hz, 1), unit: 'Hz', tone: tone('lidar_hz', m.lidar_hz) },
  ];
  const rest: Row[] = [
    { k: 'cam_lat', name: '앞 카메라 지연', v: n(m.cam_latency_ms), unit: 'ms', tone: tone('cam_lat', m.cam_latency_ms) },
    { k: 'depth_fps', name: 'D435i 깊이', v: n(m.depth_fps), unit: 'fps', tone: tone('depth_fps', m.depth_fps) },
    { k: 'imu_hz', name: 'IMU', v: n(m.imu_hz), unit: 'Hz', tone: tone('imu_hz', m.imu_hz) },
    { k: 'policy_hz', name: '정책', v: n(m.policy_hz), unit: 'Hz', tone: tone('policy_hz', m.policy_hz) },
    { k: 'gait', name: '걷기 모드', v: gaitName(gone ? null : m.gait_mode ?? s?.gait?.gait), unit: '', tone: null },
    { k: 'body', name: '본체 온도', v: n(bt), unit: '°C', tone: bl === 'crit' || bl === 'bad' ? 'bad' : bl === 'warn' ? 'warn' : null },
    { k: 'link', name: '링크', v: m.link ? LINK[m.link.toLowerCase()] ?? m.link : null, unit: '', tone: null },
  ];
  return { chips, rest };
}
// rt 는 이 칸이 보일 글 · 색이 바뀔 때만 다시 그림(날 값 비교는 10 Hz 잡음까지 앱 전체를 다시 그림 · Codex)
showMetrics((s) => JSON.stringify(metricRows(s as St)));
/** 펼침 기억(팀장 01:14 「계속 띄워 놓으랬지」): 기본 펼침 · 사용자가 접었을 때만 '0'. 로봇 · 화면 공통 한 값. 저장소가 막혀도 펼침 */
export const METRICS_OPEN_KEY = 'fh.u4.metrics.open';
const readOpen = () => { try { return localStorage.getItem(METRICS_OPEN_KEY) !== '0'; } catch { return true; } };
const saveOpen = (on: boolean) => { try { localStorage.setItem(METRICS_OPEN_KEY, on ? '1' : '0'); } catch { /* 기억만 못 함 */ } };
const Val = ({ r }: { r: Row }) => (r.v == null ? <b className="none">없음</b> : <><b>{r.v}</b>{r.unit && <small>{` ${r.unit}`}</small>}</>);
/** 3D 칸 왼쪽 위 칩 줄 · 누르면 표 */
/** top 이 없으면 감싼 칸의 흐름을 따름(로봇 탭 왼쪽 위 줄 칸 · STOP 줄이 몇 줄이든 그 아래) */
export function LiveMetrics({ s, top, robot }: { s: St; top?: number; robot?: string }) {
  const [open, setOpen] = useState(readOpen), { chips, rest } = metricRows(s);
  useEffect(() => (robot ? mountMetrics(robot) : undefined), [robot]);   // 이 칸이 붙은 동안만 rt 가 이 로봇의 칸 글을 비교
  return <div className="lmx" style={top == null ? { position: 'static' } : { top: `${top}px` }} data-u4-metrics data-open={open || undefined}>
    <button type="button" className="lmx-row" aria-expanded={open} aria-label="실시간 정보" title={open ? '실시간 정보 · 누르면 접힘' : '실시간 정보 · 누르면 펼침'} onClick={() => { saveOpen(!open); setOpen(!open); }}>
      {chips.map((r) => <span key={r.k} className={`lchip${r.tone ? ` ${r.tone}` : ''}`} data-metric={r.k}><span>{r.name}</span>{' '}<Val r={r} /></span>)}
    </button>
    {open && <table className="lmx-tab"><tbody>{[...chips, ...rest].map((r) => <tr key={r.k} data-metric-row={r.k} className={r.tone ?? undefined}><th>{r.k === 'rtt' ? '로봇 왕복 지연' : r.k === 'cam_fps' ? '앞 카메라 fps' : r.k === 'lidar_hz' ? 'LiDAR 주기' : r.name}</th><td><Val r={r} /></td></tr>)}</tbody></table>}
  </div>;
}
