// 팀장 01:14 「내가 이건 계속 띄워 놓으랬지?」(근거 11/28 「로봇 지연율 · 카메라 지연율 · 라이다 주기 · D435i … 실시간으로 좌측 상단에 표기」):
// 로봇 탭 왼쪽 위 실시간 정보 표는 처음부터 펼침 · 로봇을 바꿔도 · 다시 들어와도 펼침. 접기는 사용자가 누를 때만 · 그 선택은 localStorage 로 기억(막혀도 펼침).
// 시뮬 · 데모는 rt 에 이미 오는 값(state.metrics · state.gait)으로 채우고, 값이 정말 없을 때만 「없음」(웹에서 숫자를 만들지 않음)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveMetrics, METRICS_OPEN_KEY, POLICY_REST, REAL_NONE, SIM_NONE, metricRows, tableShown } from '../screens/u4/metrics';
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
/** W100(app-design 19:46 · 팀장 11/29 05:31 「지저분하지 않게」): 값이 없는 줄은 표에서 숨김 · 왕복 · 걷기 모드는 늘. 빈 값 까닭 글은 행 계산(metricRows)과 칩에 남음 */
const why = (s: object | null, k: string, sim = false) => { const { chips, rest } = metricRows(s as never, sim); const r = [...chips, ...rest].find((x) => x.k === k)!; return r.v ?? r.note ?? (r.simNone ? SIM_NONE : '없음'); };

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
    expect(td('policy_hz')).toBe('50 Hz'); expect(td('cam_fps')).toBe('10 fps화면 안 받음'); expect(td('lidar_hz')).toBe('10.0 Hz화면 안 받음');   // mai 13:01: 받은 판이 없으면 로봇 값 + 「화면 안 받음」 (옛 W49: '없음로봇 쪽 10 fps')
    expect(td('imu_hz')).toBe('500 Hz'); expect(td('rtt')).toBe('12 ms');
    expect(td('gait')).toBe('START');
  });
  it('값이 정말 없으면 「없음」(웹에서 숫자를 만들지 않음) · metrics null(낡은 상태)이면 걷기 모드도 없음', () => {
    const S1 = { ...ON, gait: { gait: 'start', available: ['start'] }, metrics: { policy_hz: 50 } };
    show(S1);
    for (const k of ['cam_fps', 'lidar_hz', 'cam_lat', 'imu_hz', 'body', 'link']) { expect(why(S1, k), k).toBe('없음'); expect(td(k), k).toBeUndefined(); }   // W100: 빈 줄은 표에서 숨김
    expect($('[data-metric="cam_fps"]')!.textContent).toBe('카메라 없음');   // 칩 줄은 그대로
    expect(why(S1, 'depth_fps')).toBe('재지 않음');   // mai 13:01 · app-lx 12:59: 서버가 depth_fps 를 재지 않음 (옛: '없음')
    expect(td('policy_hz')).toBe('50 Hz'); expect(td('rtt')).toBe('없음'); expect(td('gait')).toBe('START');
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: null });
    expect(td('gait')).toBe('없음'); expect(td('policy_hz')).toBeUndefined();   // 걷기 모드 · 왕복 줄은 비어도 둠
    expect(tableShown({ k: 'rtt', v: null })).toBe(true); expect(tableShown({ k: 'gait', v: null })).toBe(true); expect(tableShown({ k: 'imu_hz', v: null })).toBe(false);
  });
});

describe('큰 보기(전체 화면)에서도 같은 왼쪽 위 칸 · 같은 펼침(css)', () => {
  it('큰 보기면 실시간 정보는 보기 칸 왼쪽 칸(zleft · 이름 → 지도 이름 → 임무 카드 → 실시간 정보) 흐름 맨 아래(팀장 11/30 02:48)', () => {
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft>*{position:static!important;');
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
    for (const k of ['cam_fps', 'cam_lat', 'depth_fps', 'body', 'link']) { expect(why(S, k, true), k).toBe(SIM_NONE); expect($(`[data-metric-row="${k}"]`), k).toBeNull(); }   // W100: 빈 줄은 표에서 숨김
    expect($('[data-metric="cam_fps"]')!.textContent).toBe(`카메라 ${SIM_NONE}`);
    expect(td('lidar_hz')).toBe('2.0 Hz화면 안 받음');   // mai 13:01 (옛: '없음로봇 쪽 2.0 Hz') expect(td('rtt')).toBe('없음');   // W49: 받은 판 없음 + 로봇 쪽   // 시뮬도 내는 줄이 비면 그냥 「없음」
    act(() => { root!.render(<div className="u4"><LiveMetrics s={S as never} robot="r7" /></div>); });
    expect(why(S, 'cam_fps')).toBe('없음'); expect($('[data-metric="cam_fps"]')!.textContent).toBe('카메라 없음');
    expect(SIM_NONE).toBe('시뮬 없음'); expect(en(SIM_NONE)).toBe('Not in sim');
  });
  it('로봇 탭은 시뮬 · 데모(robotKind ≠ real)를 sim 으로 넘김', () => {
    expect(u4src).toMatch(/<LiveMetrics s=\{online \? s : null\} robot=\{r\.id\} sim=\{robotKind\(r\) !== 'real'\} \/>/);
  });
});

// app-lx 03:29 · 03:30: policy_hz 는 MuJoCo 다리만 냄. 시뮬 · 데모는 멈춰 선 · 앉은 · 엎드린 동안 null = 「정책 쉼」, 실기는 늘 null = 「실기 값 없음」, metrics 자체가 없으면 「없음」
describe('정책 줄 빈 값의 까닭(app-lx 03:30)', () => {
  const mk = (sim: boolean, st: object) => { act(() => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); root.render(<div className="u4"><LiveMetrics s={st as never} robot="r7" sim={sim} /></div>); }); };
  it('시뮬 · 서 있음 · policy null = 정책 쉼(색 없음) · 걸으면 숫자 · 자세 바꾸는 중이면 없음', () => {
    const S0 = { ...ON, posture: { state: 'STANDING' }, metrics: { lidar_hz: 2, imu_hz: 20, policy_hz: null } };
    mk(true, S0);
    expect(why(S0, 'policy_hz', true)).toBe(POLICY_REST); expect($('[data-metric-row="policy_hz"]')).toBeNull();   // W100: 정책 쉼 줄은 표에서 숨김
    act(() => { root!.render(<div className="u4"><LiveMetrics s={{ ...ON, posture: { state: 'STANDING' }, metrics: { policy_hz: 50 } } as never} robot="r7" sim /></div>); });
    expect(td('policy_hz')).toBe('50 Hz');
    expect(why({ ...ON, posture: { state: 'TRANSITIONING' }, metrics: { lidar_hz: 2 } }, 'policy_hz', true)).toBe('없음');
  });
  it('실기 · policy null = 실기 값 없음 · metrics null(낡은 상태) = 없음 · 영어판', () => {
    expect(why({ ...ON, posture: { state: 'STANDING' }, metrics: { lidar_hz: 10 } }, 'policy_hz')).toBe(REAL_NONE);
    expect(why({ ...ON, metrics: null }, 'policy_hz')).toBe('없음');
    expect(en(POLICY_REST)).toBe('Policy idle'); expect(en(REAL_NONE)).toBe('Not reported by robot');
  });
});
