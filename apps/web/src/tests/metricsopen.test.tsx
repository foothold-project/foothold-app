// 팀장 01:14 「내가 이건 계속 띄워 놓으랬지?」(근거 11/28 「로봇 지연율 · 카메라 지연율 · 라이다 주기 · D435i … 실시간으로 좌측 상단에 표기」):
// 로봇 탭 왼쪽 위 실시간 정보 표는 처음부터 펼침 · 로봇을 바꿔도 · 다시 들어와도 펼침. 접기는 사용자가 누를 때만 · 그 선택은 localStorage 로 기억(막혀도 펼침).
// 시뮬 · 데모는 rt 에 이미 오는 값(state.metrics · state.gait)으로 채우고, 값이 정말 없을 때만 「없음」(웹에서 숫자를 만들지 않음)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveMetrics, METRICS_OPEN_KEY } from '../screens/u4/metrics';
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
    expect(u4css).toContain('.u4:has(.right[data-u4-zoom]) .stage3d [data-u4-leftcol]{position:fixed!important;left:24px!important;top:224px!important;width:560px!important;z-index:7}');
  });
});
