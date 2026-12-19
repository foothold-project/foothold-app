// 큰 보기(전체 화면) 배치 한 벌 · 상태마다 겹침 0 (팀장 11/30 02:43 29.png · 02:48 30.png 「레이아웃 이거 하나씩 다 설명해줘야하냐?」).
// jsdom 은 배치를 재지 않으므로 둘을 함께 본다: (1) 각 요소가 어느 칸(왼쪽 zleft · 위 가운데 .ctl · 오른쪽 아래 zdock · 아래 deck)에 사는지 DOM 으로,
// (2) 그 칸들의 자리 · 크기를 u4.css 값으로 무대(1920 × 1080 · 16:10 창이면 1920 × 1200) 좌표 상자로 만들어 서로 겹치지 않는지.
// zdock 안 단추 높이는 지금 DOM 에 있는 단추를 CSS 높이로 쌓아 셈(흐름이라 서로 겹칠 수 없음 · 칸 전체가 작은 지도 · 손잡이와 겹치지 않는지 봄)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import u4css from '../screens/u4/u4.css?raw';
import { FRONT_DIST, REAR_DIST } from '../proto/tileview';
import { BIG_FRONT_DIST, END_HOME, END_RESUME, RUN_NAME_WAIT, qrWaitText } from '../screens/u4/robotu4';
import { fail } from './fakeWs';
import { runSay } from '../rt';
import { HAND_GO } from '../screens/u4/handover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' }, KIM = { id: 'u-kim', name: '김OO' };
const LIST_RUN = (status: string) => ({ id: 'run1', status, scenario_name: '순찰 A', progress: { done: 1, total: 4 } }) as unknown as Robot['run'];
const R7 = (p: Partial<Robot> = {}) => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, ...p } : r));
function mount(user: string, robots: Robot[]) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
function serve(id: string, p: Partial<ScreenState> = {}) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1, speed: 0, applied: [0, 0, 0] });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); push(id, p); });
}
const begin = () => { click($('[data-u4-drive]')!); tick(100); };
const unlock = () => { act(() => { push('r7', { latched: false }); }); tick(300); };
const zoomIn = () => { if (!$('.right[data-u4-zoom]')) act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); }); };
const PAUSED = { run: { run_id: 'run1', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>;
const MOVING = { run: { run_id: 'run1', status: 'MOVING', step: 1, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>;

// ---- u4.css 값 → 무대 좌표 상자 ----
const RULES = [...u4css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sels: m[1].split(',').map((s) => s.trim()), body: m[2] }));
/** 그 고르개 하나가 들어간 규칙들에서 마지막 값(뒤가 이김) */
const val = (sel: string, prop: string) => {
  let v: string | null = null;
  for (const r of RULES) if (r.sels.includes(sel)) { const g = new RegExp(`(?:^|;)\\s*${prop}:([^;]+)`).exec(r.body); if (g) v = g[1].replace('!important', '').trim(); }
  return v;
};
const px = (sel: string, prop: string) => { const v = val(sel, prop); expect(v, `${sel} ${prop}`).toMatch(/^-?[\d.]+px$/); return parseFloat(v!); };
type Box = { name: string; x1: number; y1: number; x2: number; y2: number };
const Z = '.u4 .right[data-u4-zoom]';
const W = 1920;
/** 지금 DOM 의 단추로 오른쪽 아래 칸(zdock) 높이 · 단추 상자(아래에서 위로) */
function dockBoxes(H: number, viewsTop: number): Box[] {
  const dock = $('[data-u4-zdock]')!, gap = px(`${Z} .zdock`, 'gap'), dw = px(`${Z} .zdock`, 'width');
  const x2 = W - px(`${Z} .zdock`, 'right'), x1 = x2 - dw;
  const hOf = (el: HTMLElement): number => {
    if (el.matches('[data-u4-vgos]')) {
      const kids = [...el.children] as HTMLElement[];
      return kids.reduce((s, k) => s + (k.matches('.vfold') ? 52 : k.matches('[data-u4-run-confirm]') ? 100 : k.matches('[data-u4-run-why]') ? 20 : px(`${Z} .zdock .vgo.resume`, 'height')), 0) + px(`${Z} .zdock>.vgos`, 'gap') * (kids.length - 1) + px(`${Z} .zdock>.vgos`, 'margin-bottom');
    }
    if (el.matches('.vslot')) {
      const kids = [...el.children] as HTMLElement[];
      return kids.reduce((s, k) => s + (k.matches('.vgo.big') ? px('.u4 .vgo.big', 'height') : k.matches('.stop') ? px('.u4 .vslot .stop', 'height') : px('.u4 .vgo', 'height')), 0) + px('.u4 .vslot', 'gap') * (kids.length - 1);
    }
    if (el.matches('.vstop')) return px('.u4 .vstop', 'height');
    if (el.matches('.talk')) return px(`${Z} .zdock>.talk`, 'height');
    if (el.matches('.btn')) return px(`${Z} .zdock>.btn`, 'height');
    throw new Error(`zdock 안 모르는 칸 ${el.outerHTML.slice(0, 80)}`);
  };
  const kids = [...dock.children] as HTMLElement[];
  const out: Box[] = []; let y = H - px(`${Z} .zdock`, 'bottom');
  for (const k of kids.reverse()) { const h = hOf(k); out.push({ name: `zdock:${k.dataset.u4Drive ? 'drive' : k.dataset.u4Lease ? 'lease' : k.className}`, x1, y1: y - h, x2, y2: y }); y -= h + gap; }
  void viewsTop;
  return out;
}
/** 왼쪽 칸 높이(W67 · 팀장 12:50 로봇 카드 한 장): 카드(안쪽 틈 28 + 머리 30 + 다섯 줄 151 + 막대 · 줄 + 관절 경고 58 + 일시정지 · 취소 줄 42 + 확인 줄 44) · 실시간 정보(칩 줄 21 + 표 줄 19 씩 + 틈 6).
 *  옛: 이름 40 · 지도 이름표 26 · 임무 카드 70 + … (지도 이름표는 보기 단추 줄 오른쪽 zbar 로 감) */
function leftBox(viewsTop: number): Box {
  const gap = px(`${Z} .zleft`, 'gap'), x1 = px(`${Z} .zleft`, 'left'), top = viewsTop + px(`${Z} .zleft`, 'top'), cg = px('.u4 .zcard', 'gap');
  // W95 GUARD 208d5a68 3 · 7: 큰 보기 카드에는 일시정지 · 취소 · 확인 줄이 없음(오른쪽 아래 임무 묶음) · 실시간 정보는 칩 줄 없이 표만(값 있는 줄만)
  expect($('[data-u4-zleft] [data-u4-runctl], [data-u4-zleft] [data-u4-run-confirm]')).toBeNull();
  const card = 28 + 30 + cg + 151 + ($('[data-u4-zcard] .zc-bar') ? 4 + cg + 17 + cg : 0) + ($('[data-u4-zheat]') ? 58 + cg : 0);
  const metrics = $$('[data-metric-row]').length ? 6 + $$('[data-metric-row]').length * 19 + 2 : 0;
  return { name: 'zleft', x1, y1: top, x2: x1 + px(`${Z} .zleft`, 'width'), y2: top + card + metrics + gap };
}
function boxes(H: number): Box[] {
  const viewsTop = px(`${Z} .views`, 'top');
  const ctlTop = px(`${Z} .ctl`, 'top'), lane = px(`${Z} .ctl>.keys`, 'max-width');
  const keysH = $('[data-u4-keys]')!.classList.contains('haswhy') ? 4 + 16 + 2 + 2 * 15 + 4 : px(`${Z} .ctl .keys`, 'height');
  const keys: Box = { name: 'keys', x1: (W - lane) / 2, y1: ctlTop, x2: (W + lane) / 2, y2: ctlTop + keysH };
  const zb = px(`${Z} .zbar`, 'left'), zt = viewsTop + px(`${Z} .zbar`, 'top');
  const out: Box[] = [leftBox(viewsTop), keys, { name: 'zbar', x1: zb, y1: zt, x2: zb + 330, y2: zt + 38 }];   // 보기 단추 줄 + 지도 이름표(넉넉히 330)
  // W111 알림 섬(옛 ztoast 자리): 펼침 = 위아래 12 + 테 2 + 줄마다 아이콘 36 · 줄 사이 10 (넉넉히 글 두 줄)
  const isleRows = $$('[data-u4-alert] .irow').length;
  if (isleRows) out.push({ name: 'toast', x1: (W - lane) / 2, y1: keys.y2 + px(`${Z} .ctl`, 'gap'), x2: (W + lane) / 2, y2: keys.y2 + px(`${Z} .ctl`, 'gap') + 26 + isleRows * 44 + (isleRows - 1) * 10 });
  const mx2 = W - px(`${Z} .small`, 'right'), my1 = viewsTop + px(`${Z} .small`, 'top');
  out.push({ name: 'minimap', x1: mx2 - px(`${Z} .small`, 'width'), y1: my1, x2: mx2, y2: my1 + px(`${Z} .small`, 'height') });
  // 아래 칸(deck): 판 위 끝 ~ 아래 끝 전체를 손잡이 · 동작 줄 높이로 봄(넉넉히)
  const dy2 = H - px(`${Z} .deck`, 'bottom'), dy1 = dy2 - px(`${Z} .deck`, 'height'), dl = px(`${Z} .deck`, 'left'), js = px('.u4 .deck', '--js');
  const sl = dl + px(`${Z} .deck [data-u4-stick="L"]`, 'left'), sr = W - px(`${Z} .deck`, 'right') - px(`${Z} .deck [data-u4-stick="R"]`, 'right');
  out.push({ name: 'stickL', x1: sl, y1: dy1, x2: sl + js, y2: dy2 }, { name: 'stickR', x1: sr - js, y1: dy1, x2: sr, y2: dy2 });
  const acts = $$('.deck .act > div').length, aw = acts * 64 + (acts - 1) * px(`${Z} .deck .act`, 'gap');
  out.push({ name: 'actdock', x1: W / 2 - aw / 2, y1: dy1, x2: W / 2 + aw / 2, y2: dy2 });
  out.push(...dockBoxes(H, viewsTop));
  if ($('[data-u4-splat-toggle]')) { const r = W - px(`${Z} .u4-splat-toggle`, 'right'); out.push({ name: 'splat', x1: r - 64, y1: viewsTop + 24, x2: r, y2: viewsTop + 24 + 36 }); }
  return out;
}
const hit = (a: Box, b: Box) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
function noOverlap(label: string) {
  for (const H of [1080, 1200]) {
    const bs = boxes(H);
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(hit(bs[i], bs[j]), `${label} · ${H} · ${bs[i].name} × ${bs[j].name} ${JSON.stringify([bs[i], bs[j]])}`).toBe(false);
    for (const b of bs) { expect(b.x1, `${label} ${b.name} 왼쪽`).toBeGreaterThanOrEqual(0); expect(b.x2, `${label} ${b.name} 오른쪽`).toBeLessThanOrEqual(W); expect(b.y1, `${label} ${b.name} 위`).toBeGreaterThanOrEqual(64); expect(b.y2, `${label} ${b.name} 아래`).toBeLessThanOrEqual(H); }
  }
}
/** 칸 자리(DOM): 알림은 위 가운데 한 칸 · 왼쪽 칸 차례 · 오른쪽 아래 단추는 한 줄 칸 안 차례 */
function placed(label: string) {
  expect($('.right[data-u4-zoom]'), label).not.toBeNull();
  expect($('[data-u4-leftcol]'), `${label}: 큰 보기에는 3D 칸 줄 칸 없음`).toBeNull();
  const left = $('[data-u4-zleft]')!;
  expect(left, label).not.toBeNull();
  expect([...left.children].map((x) => (x as HTMLElement).matches('[data-u4-zname]') ? 'name' : x.matches('[data-u4-mapname]') ? 'map' : x.matches('[data-u4-job]') ? 'job' : x.matches('[data-u4-metrics]') ? 'metrics' : x.className), label).toEqual($('[data-metric-row]') ? ['job', 'metrics'] : ['job']);   // W95 GUARD 7: 값 있는 줄이 없으면 표도 없음   // 옛: ['name', 'map', 'job', 'metrics'] · 이름은 카드 안 · 지도 이름표는 zbar
  expect(left.querySelector('[data-u4-zcard] [data-u4-zname]'), label).not.toBeNull();
  for (const m of $$('[data-u4-mapname]')) expect(m.closest('[data-u4-zbar]'), label).not.toBeNull();   // W100: 지도가 없으면 지도 이름표 자체가 없음 · 있으면 zbar 안
  // 알림 줄(정지 확인 · 잠금 · 풀 길 · 재개 거절 · 끊김)은 위 가운데 알림 칸 안에만 · 그 칸은 키 줄 바로 다음
  for (const n of $$('[data-sd-stop-phase],[data-u4-stopped],[data-u4-lock-how],[data-u4-resume-why],[data-u4-held-gap],[data-u4-offline]')) expect(n.closest('[data-u4-alert]'), `${label}: ${n.textContent}`).not.toBeNull();
  const toast = $('[data-u4-alert]');
  if (toast) { expect(toast.parentElement!.matches('.ctl'), label).toBe(true); expect(toast.matches('[data-u4-keys]') || !!toast.previousElementSibling?.matches('[data-u4-keys],[data-drive-line]'), label).toBe(true); }   // W118 round 2: 큰 보기 알림 = 키 안내 알약 자체(한 몸)
  // 오른쪽 아래 단추: 모두 zdock 안 · 차례 = 멈춘 임무 묶음 → 조종 → 조종권(넘겨주기 62f9d5187 포함) → 말하기 → 정지 칸(재개 · 복귀 · Damping / 정지)
  const dock = $('[data-u4-zdock]')!;
  for (const b of $$('[data-u4-drive],[data-u4-lease],[data-a23="talk"],.vstop,[data-u4-drive-unlock]:not([data-u4-isle-go]),[data-u4-damp],[data-u4-return],[data-u4-abort],[data-u4-vgos-folded]')) expect(dock.contains(b), `${label}: ${b.textContent}`).toBe(true);
  expect($('[data-u4-run-pause]'), label).toBeNull();   // W100 팀장 18:59: 일시정지 단추 없음
  for (const b of $$('[data-u4-resume]')) expect(!!b.closest('[data-u4-zcard] [data-u4-flow]'), `${label}: ${b.textContent}`).toBe(true);   // W100: 이어 하기 = 임무 카드 흐름 줄 재생(이전 · 재생 · 다음)
  const order = [...dock.children].map((x) => (x as HTMLElement).matches('[data-u4-vgos]') ? 'mission' : x.matches('[data-u4-drive]') ? 'drive' : x.matches('[data-u4-lease],[data-u4-give]') ? 'lease' : x.matches('.talk,.talkhelp,.micsw') ? 'talk' : x.matches('.vslot,.vstop') ? 'stop' : x.className);
  const rank = ['mission', 'drive', 'lease', 'talk', 'stop'];
  expect(order.map((x) => rank.indexOf(x)), `${label} ${order}`).toEqual([...order.map((x) => rank.indexOf(x))].sort((a, b) => a - b));
  expect(order[order.length - 1], label).toBe('stop'); expect(order, label).toContain('drive');
  // 다른 칸은 그 칸 밖
  for (const s of ['.views .small', '[data-u4-keys]', '.deck .act', '[data-u4-stick="R"]']) { const el = $(s)!; expect(el, s).not.toBeNull(); expect(dock.contains(el) || left.contains(el), `${label} ${s}`).toBe(false); }
}
const check = (label: string) => { placed(label); noOverlap(label); };

describe('큰 보기 배치: 상태마다 왼쪽 칸 · 알림 · 작은 지도 · 키 줄 · 오른쪽 아래 단추 · 동작 줄 겹침 0', () => {
  it('CSS: 세 칸 흐름(자리 셈 규칙 없음) · 알림은 한 줄', () => {
    expect(val(`${Z} .zleft`, 'flex-direction')).toBe('column');
    expect(val(`${Z} .zdock`, 'flex-direction')).toBe('column');
    expect(val(`${Z} .ctl`, 'flex-direction')).toBe('column');
    expect(val(`${Z} .ztoast`, 'white-space')).toBe('nowrap');
    expect(val(`${Z} .ztoast`, 'position')).toBe('relative');   // 흐름 안(키 줄 아래) · 다른 규칙의 absolute 가 키 줄 위에 얹었음(실측 1920 · 03:2x)
    expect(val(`${Z} .zleft>*`, 'position')).toBe('static');
    expect(val(`${Z} .zdock>.vstop`, 'position')).toBe('relative');
    for (const gone of [`${Z} .ctl .talk`, `${Z} .ctl.dim .talk`, `${Z} .vgos`, `${Z} .job`, `${Z} .mapname`, `${Z} .ctl .btn.lease`]) expect(val(gone, 'bottom') ?? val(gone, 'top'), gone).toBeNull();
  });
  it('조종 안 쥠(남의 로봇 보기) · 큰 보기', () => {
    mount('u-park', R7()); serve('r7', { latched: false });
    zoomIn(); check('조종 안 쥠');
  });
  it('조종 중(키 누름 · 걷는 중)', () => {
    mount('u-park', R7()); serve('r7');
    begin(); unlock(); zoomIn();
    key('keydown', 'ArrowUp'); tick(60); act(() => { push('r7', { speed: 0.6, applied: [0.6, 0, 0] }); });
    check('조종 중'); key('keyup', 'ArrowUp');
  });
  it('조종 중 STOP → 정지 확인 · 정지됨(29.png) · 멈춘 임무도 있음 = 알림 두 줄이 한 칸 · 재개 · 복귀 · Damping 이 말하기를 가리지 않음', () => {
    mount('u-park', R7({ run: LIST_RUN('PAUSED') })); serve('r7');
    begin(); unlock(); zoomIn();
    act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300);
    click($('.vstop')!); tick(100);
    expect($('[data-u4-alert] [data-u4-stopped] .ihead')!.textContent).toBe('정지 잠금 중입니다.'); expect($('[data-u4-alert] [data-u4-isle-go]')!.textContent).toBe('조종 시작');   // W181: 잠금 줄 「정지 잠금」 + 옆 단추 「조종 시작」(옛 W127 LATCH_LINE 은 단추 말 되풀이)
    expect($('[data-u4-damp]')).not.toBeNull(); expect($('[data-u4-return]')).not.toBeNull();
    check('STOP 뒤');
  });
  it('정지 잠금(정지 확인 전 · 속도 남음)', () => {
    mount('u-park', R7()); serve('r7');
    begin(); zoomIn();
    act(() => { push('r7', { latched: true, speed: 0.4, stop_applied: null } as Partial<ScreenState>); });
    check('정지 잠금');
  });
  it('멈춘 임무(풀림 · 내 조종권) = 임무 재개 · 충전 자리로 복귀 · 임무 취소 묶음은 맨 위', () => {
    mount('u-park', R7({ run: LIST_RUN('PAUSED') })); serve('r7');
    begin(); unlock(); zoomIn();
    act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300);
    expect($$('[data-u4-vgos] button').map((b) => b.textContent)).toEqual(['임무 취소']);   // W100: 이어 하기는 카드 재생 · 충전 자리로는 조종 끝내기 고르기 창
    expect($('[data-u4-zcard] [data-u4-flow] [data-u4-resume]')!.getAttribute('aria-disabled')).toBeNull();
    check('멈춘 임무');
    expect($('[data-u4-run-abort]')).toBeNull();   // 임무 카드에 「취소」 를 또 두지 않음(W37 · 같은 일 한 자리 · SCREEN-SPEC R08)
    click($('[data-u4-abort]')!); check('멈춘 임무 · 취소 확인 줄');
  });
  it('[GUARD 5d890ced 3] 내 조종권으로 도는 임무(MOVING) 큰 보기 = 일시정지 · 임무 취소 · 충전 자리로 복귀 한 묶음 · 복귀는 run.control op return', () => {
    mount('u-park', R7({ run: LIST_RUN('RUNNING'), status: 'RUNNING' })); serve('r7');
    begin(); unlock(); zoomIn();
    act(() => { push('r7', { ...MOVING, latched: false }); }); tick(100);
    expect($$('[data-u4-vgos] button').map((b) => b.textContent)).toEqual(['임무 취소']);   // W100: 일시정지 없음 · 충전 자리로는 조종 끝내기 고르기 창
    check('도는 임무 · 내 조종권');
    const n0 = w.sent.length;
    click($('[data-u4-drive="mine"]')!); expect($('[data-u4-end-ask]')).not.toBeNull();
    click($('[data-u4-end="return"]')!);
    const m = w.sent.slice(n0).map((x) => (typeof x === 'string' ? JSON.parse(x) : x) as { t: string; op?: string; run_id?: string }).find((x) => x.t === 'run.control');
    expect(m?.op).toBe('return'); expect(m?.run_id).toBe('run1');
  });
  it('[GATE 5d890ced 2] 실기 큰 보기 카메라 = 받은 영상 · 끌어 돌리기 칸과 「뒤 2 m」 없음 · 시뮬 큰 보기는 3D(끌기 · 「뒤 2 m」 있음)', () => {
    mount('u-park', R7()); serve('r7');
    begin(); unlock(); zoomIn();
    expect($('.mapv[data-u4-big="rgb"]')).not.toBeNull();
    expect($('[data-u4-rear]')).toBeNull(); expect($('[data-u4-rear-back]')).toBeNull();
  });
  it('[GATE 5d890ced 2] 시뮬 큰 보기 카메라 = 3D(끌어 돌리기 칸 · 「뒤 2 m」 있음)', () => {
    mount('u-park', R7({ sim: true })); serve('r7');
    begin(); unlock(); zoomIn();
    expect($('[data-u4-rear]')).not.toBeNull(); expect($('[data-u4-rear-back]')).not.toBeNull();
    // W100(mai 20:04 · 팀장 00:53 R-31): 큰 보기 3D 는 기본 Back(뒤 2 m) · 누르면 Front · 글 = 지금 보는 쪽 · 로봇 탭 왼쪽 3D 는 기본 Front(robotu4 시험)
    const side = $('[data-u4-rear-back]')!;
    expect(side.getAttribute('data-u4-side')).toBe('back'); expect(side.textContent).toBe('뒤 보기');
    expect(BIG_FRONT_DIST).toBe(REAR_DIST); expect(FRONT_DIST).toBe(1.25);   // app-design 19:50: 큰 보기 Front 는 Back 과 같은 2 m · 관제 정면 거리는 그대로
    click(side); expect($('[data-u4-rear-back]')!.getAttribute('data-u4-side')).toBe('front'); expect($('[data-u4-rear-back]')!.textContent).toBe('전면 보기');
  });
  it('임무 중(예약 임무가 쥠 · 걷는 중)', () => {
    mount('u-park', R7({ run: LIST_RUN('RUNNING'), status: 'RUNNING' })); serve('r7', { latched: false, ...MOVING, speed: 0.5 });
    act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); });
    zoomIn(); check('임무 중');
  });
  it('회수 뒤(내 조종권을 총괄이 가져감 · 정지 잠금)', () => {
    mount('u-park', R7()); serve('r7');
    begin(); unlock(); zoomIn();
    act(() => { w.recv(lease('r7', KIM, 'Lkim')); push('r7', { latched: true, stop_gen: 5 }); }); tick(100);
    check('회수 뒤');
  });
  it('30.png: 시뮬 · 임무 없음(목록 · 실시간 모두) · 조종 중 · STOP 뒤 → 카드 「임무 없음」 · 멈춘 임무 단추 · 카드 「취소」 · 복귀 없음', () => {
    mount('u-park', R7({ sim: true, run: null })); serve('r7');
    begin(); unlock(); zoomIn();
    key('keydown', 'ArrowUp'); tick(60);
    expect($('[data-u4-job]')!.textContent).not.toContain('임무 없음');   // W100: 임무가 없으면 「임무 없음」 글 없음
    expect($('[data-u4-vgos]')).toBeNull(); expect($('[data-u4-runctl]')).toBeNull(); expect($('[data-u4-resume]')).toBeNull();
    check('30.png 조종 중'); key('keyup', 'ArrowUp'); tick(100);
    click($('.vstop')!); tick(100);
    expect($('[data-u4-return]')).toBeNull(); expect($('[data-u4-vgos]')).toBeNull();
    check('30.png STOP 뒤');
  });
  it('목록이 아직 안 따라옴(실시간 run PAUSED · 목록 current_run 없음) → 카드가 실시간 임무를 보이고 멈춘 임무 단추도 있음(카드와 단추가 같은 판단)', () => {
    mount('u-park', R7({ sim: true, run: null })); serve('r7');
    begin(); unlock(); zoomIn();
    act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300);
    expect($('[data-u4-job]')!.textContent).toContain(RUN_NAME_WAIT);
    expect($$('[data-u4-vgos] button').map((b) => b.textContent)).toEqual(['임무 취소']);   // W100
    expect($('[data-u4-flow] [data-u4-resume]')).not.toBeNull();
    check('목록 늦음 · 멈춘 임무');
  });
});

// W100(팀장 11/30 18:59 조종 중 임무 흐름) · W104 서버 계약(BUTTONS-SERVER-1130): 이전 · 다음 = 조종권을 쥔 채 run.control resume + resume_from(run.step ∓ 1) ·
// 조종 끝내기 = 임무가 있으면 고르기 창(이어 하기 resume · 충전 자리로 return) → 서버 답 ok 뒤 lease.release · 재생 · 좌우는 같은 크기
describe('W100 조종 중 임무 흐름 · 조종 끝내기 고르기', () => {
  type Sent = { t: string; id: string; op?: string; resume_from?: number; lease_id?: string };
  const sentOf = (n0: number) => w.sent.slice(n0).map((x) => (typeof x === 'string' ? JSON.parse(x) : x) as Sent);
  const ready = () => { mount('u-park', R7({ run: LIST_RUN('PAUSED') })); serve('r7'); begin(); unlock(); zoomIn(); act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300); };
  const at = (step: number) => act(() => { push('r7', { run: { ...(PAUSED.run as object), step } } as unknown as Partial<ScreenState>); });
  /** 보낸 run.control 의 로봇 결과 SUCCEEDED(보내는 중 풀림) */
  const done = (m: Sent) => act(() => { push('r7', { run_result: { request_id: m.id, op: 'resume', run_id: 'run1', status: 'SUCCEEDED', code: null } } as unknown as Partial<ScreenState>); });
  it('이전 · 다음 = run.control resume + resume_from(지금 지점 run.step ∓ 1) · 조종권 그대로 · 처음에서는 이전 꺼짐 · 마지막에서 다음 = total(끝 자리)', () => {
    ready(); at(1);
    let n0 = w.sent.length;
    click($('[data-u4-flow] [data-u4-goto="next"]')!);
    const a = sentOf(n0).filter((m) => m.t === 'run.control');
    expect(a.map((m) => [m.op, m.resume_from, !!m.lease_id])).toEqual([['resume', 2, true]]);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);   // 이전 · 다음은 조종권을 놓지 않음
    done(a[0]); n0 = w.sent.length;
    click($('[data-u4-flow] [data-u4-goto="prev"]')!);
    const b = sentOf(n0).filter((m) => m.t === 'run.control');
    expect(b.map((m) => [m.op, m.resume_from])).toEqual([['resume', 0]]);
    done(b[0]); at(0); n0 = w.sent.length;
    expect($('[data-u4-goto="prev"]')!.getAttribute('aria-disabled')).toBe('true');
    click($('[data-u4-goto="prev"]')!); expect(sentOf(n0).filter((m) => m.t === 'run.control')).toEqual([]);
    at(3); click($('[data-u4-goto="next"]')!);
    expect(sentOf(n0).filter((m) => m.t === 'run.control').map((m) => m.resume_from)).toEqual([4]);   // total 4 · 마지막 지점의 다음 = 끝 자리
    at(4); expect($('[data-u4-goto="next"]')!.getAttribute('aria-disabled')).toBe('true');
  });
  it('이전 지점 거절(RESUME_REJECTED · 사진 지점) = 사람 말 거절 줄 · 조종권 그대로', () => {
    ready(); at(2);
    const ok = w.auto!; w.auto = (m) => (m.t === 'run.control' ? fail('RESUME_REJECTED') : ok(m));
    const n0 = w.sent.length;
    click($('[data-u4-goto="prev"]')!);
    expect($('[data-u4-resume-why]')!.textContent).toBe(runSay('RESUME_REJECTED', ROBOTS.find((r) => r.id === 'r7')!.name));
    expect($('[data-u4-resume-why]')!.textContent).not.toMatch(/RESUME_REJECTED/);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
  });
  it('조종권 없이 임무 중 로봇을 열어도 흐름 줄(이전 · 다음)이 보임 · 재생 없음 · 누르면 보내지 않고 조종권 까닭(시안 s1_A_before · 팀장 12/03 23:50)', () => {
    mount('u-park', R7({ run: LIST_RUN('PAUSED') })); serve('r7'); zoomIn(); act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300);
    expect($$('[data-u4-zcard] [data-u4-flow] button').map((b) => b.getAttribute('data-u4-goto'))).toEqual(['prev', 'next', 'handover']);   // 장부 C14: 줄 끝 넘기기
    expect($('[data-u4-flow] [data-u4-play]')).toBeNull();
    at(1); const n0 = w.sent.length;
    click($('[data-u4-flow] [data-u4-goto="next"]')!);
    expect(sentOf(n0).filter((m) => m.t === 'run.control')).toEqual([]);
  });
  it('흐름 줄: 일시정지 없음 · 이전 · 재생 · 다음 세 단추 같은 크기(css 한 규칙)', () => {
    ready();
    expect($$('[data-u4-flow] button').map((b) => b.className)).toEqual(['jfb', 'jfb play', 'jfb', 'jfb']);   // 장부 C14: 넘기기도 같은 둥근 단추
    expect($('[data-u4-run-pause]')).toBeNull(); expect($$('.right button, .right [role="button"]').filter((b) => b.textContent!.includes('일시정지'))).toEqual([]);   // 상태 글 「일시정지」 는 남음 · 단추만 없음
    expect(val('.u4 .jfb', 'width')).toBe('36px'); expect(val('.u4 .jfb', 'height')).toBe('36px');
    expect(val('.u4 .jfb.play', 'width')).toBeNull();
    expect(px(`${Z} .zbar`, 'left') + px(`${Z} .vsel`, 'width')).toBe(px(`${Z} .zleft`, 'left') + px(`${Z} .zleft`, 'width'));
  });
  it('조종 끝내기: 임무가 있으면 고르기 창(그냥 세워 두기 없음) · 「계속 조종」 = 닫기만 · 「임무 이어 하기」 = resume · 큰 보기 닫힘', () => {
    ready();
    const n0 = w.sent.length;
    click($('[data-u4-drive="mine"]')!);
    // 팀장 20:18 (3): 고름 단추는 이어 하기 · 충전 자리로 둘(임무 취소 없음 · 「계속 조종」 은 닫기 X 로 · 조종 그대로)
    expect($$('[data-u4-end-ask] .endopts button').map((b) => b.textContent)).toEqual([END_RESUME, END_HOME, HAND_GO]);   // W108: 셋째 = 임무 넘기기(팀장 21:32)
    expect($$('[data-u4-end-ask] button, [data-u4-end-ask] [role="button"]').filter((b) => /취소/.test(b.textContent ?? ''))).toEqual([]);
    // W176: 「계속 조종」 고름 없음(승인 시안 s5 는 둘) · X 는 창 닫기(조종 그대로)
    expect($('[data-u4-end="close"]')!.classList.contains('xclose')).toBe(true); expect($('[data-u4-end="close"]')!.getAttribute('aria-label')).toBe('닫기'); expect($('[data-u4-end="close"]')!.textContent).toBe('');
    click($('[data-u4-end="close"]')!);
    expect($('[data-u4-end-ask]')).toBeNull(); expect(sentOf(n0).filter((m) => m.t === 'lease.release' || m.t === 'run.control')).toEqual([]);
    click($('[data-u4-drive="mine"]')!); click($('[data-u4-end="resume"]')!); tick(400);
    expect(sentOf(n0).filter((m) => m.t === 'run.control').map((m) => [m.op, m.resume_from])).toEqual([['resume', undefined]]);   // 이어 하기 = resume_from 없음
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(true);   // 서버 답 ok 뒤 바로 놓음(임무가 같은 lease 를 다시 쥠)
    expect($('.right[data-u4-zoom]')).toBeNull();
  });
  it('조종 끝내기 → 충전 자리로 = run.control return → 답 ok 뒤 lease.release · 거절이면 놓지 않음', () => {
    ready();
    let n0 = w.sent.length;
    click($('[data-u4-drive="mine"]')!); click($('[data-u4-end="return"]')!); tick(400);
    expect(sentOf(n0).filter((m) => m.t === 'run.control').map((m) => m.op)).toEqual(['return']);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(true);
    act(() => root?.unmount()); root = null; box.remove();
    ready();
    const ok = w.auto!; w.auto = (m) => (m.t === 'run.control' ? fail('RESUME_REJECTED') : ok(m));
    n0 = w.sent.length;
    click($('[data-u4-drive="mine"]')!); click($('[data-u4-end="return"]')!); tick(400);
    expect(sentOf(n0).filter((m) => m.t === 'run.control').map((m) => m.op)).toEqual(['return']);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    expect($('.right[data-u4-zoom]')).not.toBeNull();
  });
  it('음성 「QR 등록」 뒤 state.qr_wait = 「QR 등록 대기 남은 초 · 앱의 로봇 추가 화면」 (app-lx 21:16 · 로봇이 QR 을 읽지 않음) · null 이면 없음', () => {
    mount('u-park', R7()); serve('r7');
    act(() => { push('r7', { latched: false, qr_wait: { state: 'WAITING', left_s: 87.2 } } as unknown as Partial<ScreenState>); });
    expect($('[data-u4-qr-wait]')!.textContent).toBe(qrWaitText(88));
    act(() => { push('r7', { qr_wait: null } as unknown as Partial<ScreenState>); });
    expect($('[data-u4-qr-wait]')).toBeNull();
  });
  it('조종 끝내기: 임무가 없으면 창 없이 바로 놓음', () => {
    mount('u-park', R7()); serve('r7');
    begin(); unlock(); zoomIn();
    const n0 = w.sent.length;
    click($('[data-u4-drive="mine"]')!);
    expect($('[data-u4-end-ask]')).toBeNull();
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(true);
  });
});
