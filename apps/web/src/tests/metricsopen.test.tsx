// 로봇 탭 왼쪽 위 실시간 정보(W95 · GUARD 208d5a68 7 · 팀장 11/30 17:24 9): 칩 줄과 표가 같은 값을 되풀이하던 것을 표 하나로(늘 펼침 · 접기 없음).
// 머리 · 큰 보기 카드에 이미 있는 값(왕복 지연 · 걷기 모드)은 표에서 빼고, 값이 없는 줄(없음 · 시뮬 없음 · 정책 쉼 · 실기 값 없음 · 재지 않음)은 줄째 숨긴다.
// 빈 줄의 까닭 글은 metricRows 가 그대로 셈(다른 화면 · 시험이 씀). 시뮬 · 데모 문턱은 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveMetrics, POLICY_REST, REAL_NONE, SHOWN_ELSEWHERE, SIM_NONE, metricRows, shownRows } from '../screens/u4/metrics';
import { en } from '../lang';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const ON = { connection: 'ONLINE' };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); });
const show = (s: object | null, sim = false) => {
  if (!root) { box = document.createElement('div'); document.body.append(box); root = createRoot(box); }
  act(() => { root!.render(<div className="u4"><LiveMetrics s={s as never} robot="r7" sim={sim} /></div>); });
};
const $ = (q: string) => box.querySelector<HTMLElement>(q);
const rows = () => [...box.querySelectorAll('[data-metric-row]')].map((x) => x.getAttribute('data-metric-row'));
const td = (k: string) => $(`[data-metric-row="${k}"] td`)?.textContent?.replace(/\s+/g, ' ').trim();

describe('실시간 정보 = 표 하나(GUARD 7 · W95)', () => {
  it('칩 줄 · 접기 단추 없음 · 표는 늘 보임', () => {
    show({ ...ON, metrics: { imu_hz: 500 } });
    expect($('.lmx-row')).toBeNull(); expect($('.lchip')).toBeNull();
    expect($('.lmx-tab')).not.toBeNull();
  });
  it('머리 · 카드에 있는 왕복 지연 · 걷기 모드는 표에 없음', () => {
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: { policy_hz: 50, imu_hz: 500, rtt_ms: 12, gait_mode: 'start' } });
    expect(rows()).toEqual(['imu_hz', 'policy_hz']);
    expect([...SHOWN_ELSEWHERE]).toEqual(['rtt', 'gait']);
  });
  it('값이 없는 줄은 줄째 숨김 · 모두 없으면 칸 자체가 없음', () => {
    show({ ...ON, metrics: { policy_hz: 50 } });
    expect(rows()).toEqual(['policy_hz']); expect(td('policy_hz')).toBe('50 Hz');
    show({ ...ON, metrics: null });
    expect($('[data-u4-metrics]')).toBeNull();
  });
  it('받은 판이 없으면 로봇 값 + 「화면 안 받음」(mai 13:01 그대로)', () => {
    show({ ...ON, metrics: { cam_fps: 10, lidar_hz: 10 } });
    expect(td('cam_fps')).toBe('10 fps화면 안 받음'); expect(td('lidar_hz')).toBe('10.0 Hz화면 안 받음');
  });
});

describe('빈 줄 까닭 글은 metricRows 가 그대로 셈(표에는 숨김)', () => {
  const all = (s: object, sim = false) => { const { chips, rest } = metricRows(s as never, sim); return [...chips, ...rest]; };
  const row = (l: ReturnType<typeof all>, k: string) => l.find((r) => r.k === k)!;
  it('시뮬 카메라 = 시뮬 없음 · 정책 쉼 · 실기 정책 = 실기 값 없음 · 영어', () => {
    const s = all({ ...ON, posture: { state: 'STANDING' }, metrics: { lidar_hz: 2, imu_hz: 20, policy_hz: null } }, true);
    expect(row(s, 'cam_fps').simNone).toBe(true); expect(row(s, 'policy_hz').note).toBe(POLICY_REST);
    expect(row(all({ ...ON, metrics: { lidar_hz: 10 } }), 'policy_hz').note).toBe(REAL_NONE);
    expect(shownRows(s).map((r) => r.k)).toEqual(['lidar_hz', 'imu_hz']);
    expect(en(SIM_NONE)).toBe('Not in sim'); expect(en(POLICY_REST)).toBe('Policy idle'); expect(en(REAL_NONE)).toBe('Not reported by robot');
  });
});

describe('시뮬 · 데모 문턱(app-lx 01:42 그대로)', () => {
  const cls = (k: string) => $(`[data-metric-row="${k}"]`)!.className;
  it('시뮬 2 Hz 라이다 · 20 Hz IMU = 보통 · 실기 2 Hz = 나쁨', () => {
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } }, true);
    expect(cls('lidar_hz')).toBe(''); expect(cls('imu_hz')).toBe('');
    show({ ...ON, metrics: { lidar_hz: 0.8, imu_hz: 8 } }, true);
    expect(cls('lidar_hz')).toBe('bad'); expect(cls('imu_hz')).toBe('bad');
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } });
    expect(cls('lidar_hz')).toBe('bad'); expect(cls('imu_hz')).toBe('bad');
  });
  it('로봇 탭은 시뮬 · 데모(robotKind ≠ real)를 sim 으로 넘김 · 큰 보기 카드와 표는 같은 폭', () => {
    expect(u4src).toMatch(/<LiveMetrics s=\{online \? s : null\} robot=\{r\.id\} sim=\{robotKind\(r\) !== 'real'\} \/>/);
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft>.lmx{width:100%}');
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft .lmx-tab{width:100%}');
  });
});
