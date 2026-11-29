// 팀장 01:14 「내가 이건 계속 띄워 놓으랬지?」(근거 11/28 「로봇 지연율 · 카메라 지연율 · 라이다 주기 · D435i … 실시간으로 좌측 상단에 표기」):
// 로봇 탭 왼쪽 위 실시간 정보 표는 처음부터 펼침 · 로봇을 바꿔도 · 다시 들어와도 펼침. 접기는 사용자가 누를 때만 · 그 선택은 localStorage 로 기억(막혀도 펼침).
// 시뮬 · 데모는 rt 에 이미 오는 값(state.metrics · state.gait)으로 채우고, 값이 정말 없을 때만 「없음」(웹에서 숫자를 만들지 않음)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveMetrics, METRICS_OPEN_KEY, SIM_NONE } from '../screens/u4/metrics';
import { en } from '../lang';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const ON = { connection: 'ONLINE' };
beforeEach(() => { try { localStorage.clear(); } catch { /* */ } });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); try { localStorage.clear(); } catch { /* */ } });
const show = (s: object | null, robot = 'r7') => {
  if (!root) { box = document.createElement('div'); document.body.append(box); root = createRoot(box); }
  act(() => { root!.render(<div className="u4"><LiveMetrics s={s as never} robot={robot} /></div>); });
};
const $ = (q: string) => box.querySelector<HTMLElement>(q);
const open = () => !!$('.lmx-tab');
const td = (k: string) => $(`[data-metric-row="${k}"] td`)?.textContent?.replace(/\s+/g, ' ').trim();

describe('실시간 정보 표 기본 펼침(팀장 01:14)', () => {
  it('처음부터 펼침 · 로봇을 바꿔도 펼침 · 다시 들어와도 펼침', () => {
    show(ON);
    expect(open()).toBe(true); expect($('[data-u4-metrics]')!.hasAttribute('data-open')).toBe(true);
    expect($('.lmx-row')!.getAttribute('aria-expanded')).toBe('true');
    show(ON, 'r8'); expect(open()).toBe(true);
    act(() => root!.unmount()); root = null; box.remove();
    show(ON); expect(open()).toBe(true);
  });
  it('접기는 누를 때만 · 그 선택을 기억(다시 들어와도 · 로봇을 바꿔도 접힘) · 다시 누르면 펼침도 기억', () => {
    show(ON);
    act(() => { $('.lmx-row')!.click(); });
    expect(open()).toBe(false); expect(localStorage.getItem(METRICS_OPEN_KEY)).toBe('0');
    act(() => root!.unmount()); root = null; box.remove();
    show(ON, 'r8'); expect(open()).toBe(false);
    act(() => { $('.lmx-row')!.click(); });
    expect(open()).toBe(true); expect(localStorage.getItem(METRICS_OPEN_KEY)).toBe('1');
  });
  it('저장소가 막혀도(읽기 · 쓰기 throw) 펼침으로 시작하고 누르면 접힘', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    show(ON); expect(open()).toBe(true);
    act(() => { $('.lmx-row')!.click(); }); expect(open()).toBe(false);
  });
});

describe('시뮬 · 데모 값 채움(rt 에 이미 오는 것만)', () => {
  it('시뮬: metrics 의 정책 주기 · 서버가 주는 센서 주기를 그대로 · 걷기 모드는 metrics 가 없으면 state.gait', () => {
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: { policy_hz: 50, cam_fps: 10, lidar_hz: 10, imu_hz: 500, rtt_ms: 12 } });
    expect(td('policy_hz')).toBe('50 Hz'); expect(td('cam_fps')).toBe('10 fps'); expect(td('lidar_hz')).toBe('10.0 Hz');
    expect(td('imu_hz')).toBe('500 Hz'); expect(td('rtt')).toBe('12 ms');
    expect(td('gait')).toBe('START');
  });
  it('값이 정말 없으면 「없음」(웹에서 숫자를 만들지 않음) · metrics null(낡은 상태)이면 걷기 모드도 없음', () => {
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: { policy_hz: 50 } });
    for (const k of ['cam_fps', 'lidar_hz', 'cam_lat', 'depth_fps', 'imu_hz', 'body', 'link']) expect(td(k), k).toBe('없음');
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: null });
    expect(td('gait')).toBe('없음'); expect(td('policy_hz')).toBe('없음');
  });
});

describe('큰 보기(전체 화면)에서도 같은 왼쪽 위 칸 · 같은 펼침(css)', () => {
  it('큰 보기면 왼쪽 위 줄 칸을 무대 위 고정 자리로 올림(보기 칸 z 6 위 · 머리줄 아래)', () => {
    expect(u4css).toContain('.u4:has(.right[data-u4-zoom]) .stage3d [data-u4-leftcol]{position:fixed!important;left:24px!important;top:306px!important;width:560px!important;z-index:7!important}');   // 인라인 zIndex 3 을 이겨야 함(mai 01:43 3)
  });
});

// app-lx 01:42(34d79eb1): 시뮬 · 데모는 imu_hz 약 20 Hz · lidar_hz 약 2 Hz 를 채움. 실기 문턱(lidar 8 / 5 · imu 200 / 100)이면 늘 빨강 → 시뮬 · 데모는 시뮬 문턱.
// 시뮬이 만들지 않는 줄(카메라 · 카메라 지연 · 깊이 · 본체 온도 · 링크)은 「없음」 대신 까닭이 보이는 「시뮬 없음」
describe('시뮬 · 데모 문턱과 「시뮬 없음」(app-lx 01:42)', () => {
  const S = { ...ON, metrics: { lidar_hz: 2, imu_hz: 20, policy_hz: 50 } };
  const cls = (k: string) => $(`[data-metric-row="${k}"]`)!.className;
  it('시뮬 2 Hz 라이다 · 20 Hz IMU = 보통(색 없음) · 실기 2 Hz = 나쁨', () => {
    act(() => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); root.render(<div className="u4"><LiveMetrics s={S as never} robot="r7" sim /></div>); });
    expect(cls('lidar_hz')).toBe(''); expect(cls('imu_hz')).toBe('');
    expect($('[data-metric="lidar_hz"]')!.className).toBe('lchip');
    act(() => { root!.render(<div className="u4"><LiveMetrics s={{ ...ON, metrics: { lidar_hz: 1.2, imu_hz: 12 } } as never} robot="r7" sim /></div>); });
    expect(cls('lidar_hz')).toBe('warn'); expect(cls('imu_hz')).toBe('warn');
    act(() => { root!.render(<div className="u4"><LiveMetrics s={{ ...ON, metrics: { lidar_hz: 0.8, imu_hz: 8 } } as never} robot="r7" sim /></div>); });
    expect(cls('lidar_hz')).toBe('bad'); expect(cls('imu_hz')).toBe('bad');
    act(() => { root!.render(<div className="u4"><LiveMetrics s={S as never} robot="r7" /></div>); });
    expect(cls('lidar_hz')).toBe('bad'); expect(cls('imu_hz')).toBe('bad');
  });
  it('시뮬 카메라 · 카메라 지연 · 깊이 · 본체 온도 · 링크 줄은 「시뮬 없음」 · 실기는 「없음」 · 영어판 글', () => {
    act(() => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); root.render(<div className="u4"><LiveMetrics s={S as never} robot="r7" sim /></div>); });
    for (const k of ['cam_fps', 'cam_lat', 'depth_fps', 'body', 'link']) { expect(td(k), k).toBe(SIM_NONE); expect($(`[data-metric-row="${k}"] td .none`), k).not.toBeNull(); }
    expect($('[data-metric="cam_fps"]')!.textContent).toBe(`카메라 ${SIM_NONE}`);
    expect(td('lidar_hz')).toBe('2.0 Hz'); expect(td('rtt')).toBe('없음');   // 시뮬도 내는 줄이 비면 그냥 「없음」
    act(() => { root!.render(<div className="u4"><LiveMetrics s={S as never} robot="r7" /></div>); });
    expect(td('cam_fps')).toBe('없음');
    expect(SIM_NONE).toBe('시뮬 없음'); expect(en(SIM_NONE)).toBe('Not in sim');
  });
  it('로봇 탭은 시뮬 · 데모(robotKind ≠ real)를 sim 으로 넘김', () => {
    expect(u4src).toMatch(/<LiveMetrics s=\{online \? s : null\} robot=\{r\.id\} sim=\{robotKind\(r\) !== 'real'\} \/>/);
  });
});
