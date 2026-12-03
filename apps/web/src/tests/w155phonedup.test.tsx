// W155 · 흐름 시험 아홉째 판(FLOW-TEST-1201-run9 「같은 뜻 알림」 3 · 4 · 「남는 점」 2) 가로 폰 스캔 다듬기 넷:
// (1) 스캔 겹(서버 정상 · 로봇 연결 안 됨): 머리 칩 「상태 모름」 글 없음 · 글 알림은 겹의 한 줄 하나(W150 차례 그대로)
// (2) 로봇 고르기 칸이 떠 있는 동안: 머리 칩 「상태 모름」 글 없음(흐린 줄 · 섬 한 줄은 mai 04:08 그대로)
// (3) 로봇 고르기 칸 = PC 고르기 칸과 같은 유리(.g.dk): 어둠 판은 어두운 유리 · 밝은 판은 .proto.light .g.dk 밝은 유리
// (4) 폰 스캔 섬 한 줄(「로봇 연결 안 됨」 · 「취소함」) = 서버 끊김 띠(.ban.amb)와 같은 꼴: 아이콘 · 가운데 · 알약
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapBuilding, MapSite, MappingProgress, ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { ScanNextDlg, ScanOver, ScanPickDlg } from '../screens/scanentry';
import { PhoneScan, ScanFrame } from '../screens/phonescan';
import { Toasts } from '../proto/toasts';
import { setThemePref } from '../theme';
import type { Robot, User } from '../fake';
import u142AppCss from '../screens/u142.app.css?raw';
import u142Css from '../screens/u142.css?raw';
import u1AppCss from '../screens/u1.app.css?raw';
import u1dCss from '../screens/u1d.css?raw';
import lightCss from '../proto/light.pv.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {}
    render() {}
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

const PARK = { id: 'u-park', name: '박OO' };
const ROBOTS_SD = ROBOTS.map((r) => ({ ...r, serverDrive: true }));
const SID = '11111111-1111-4111-8111-111111111111';
const LINK_SAY = '연결이 끊겼습니다. 다시 연결한 뒤 저장하거나 취소해 주세요.';
const prog = (status: MappingProgress['status'], p: Partial<MappingProgress> = {}): MappingProgress => ({ session_id: SID, floor_id: 'f1', status, revision: 1, update_seq: 1, ...p } as MappingProgress);
const site = { id: 's1', name: '본관', purpose: 'REAL' } as unknown as MapSite, b = { id: 'b1', site_id: 's1', name: '본동' } as unknown as MapBuilding;
const TREE = { items: [{ ...site, buildings: [{ ...b, floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: null, pending_count: 0 }] }] }], next_cursor: null };

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });

/** 폰 가로 · 박OO(r7 담당) 조종 화면 */
async function phone(hash = '#/drive/r7', who = 'u-park') {
  vi.spyOn(api, 'sites').mockResolvedValue(TREE as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === who)!} robots={ROBOTS_SD} />); });
  w = FakeWS.last; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); });
  push('r7', { latched: false });
  await flush(); await flush();
}
const menuScan = async () => {
  act(() => { box.querySelector<HTMLElement>('details.fh-more > summary')!.click(); });
  await click([...box.querySelectorAll('details.fh-more .card button')].find((x) => x.textContent === '지도 스캔')!);
  await flush();
};
const chipText = () => $('.u1-chip')!.textContent ?? '';

let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true; setThemePref('dark');
  location.hash = '';
});

/** CSS 규칙 하나의 몸통(고른 이 그대로) */
const rule = (css: string, sel: string) => { const i = css.indexOf(`${sel}{`); return i < 0 ? '' : css.slice(i + sel.length + 1, css.indexOf('}', i)); };
/** 몸통에서 한 속성 값 */
const prop = (body: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]+)`).exec(body)?.[1]?.trim() ?? '';

describe('W155 (1) 스캔 겹 · 로봇 연결 안 됨 = 글 알림 한 곳', () => {
  it('겹 전 = 머리 칩 「상태 모름」 그대로 · 겹이 뜨면 칩 글 없음 · 글 알림은 한 곳', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(prog('UNKNOWN', { error_code: 'LINK_LOST', reason: LINK_SAY, times: { start_ack_at: '2026-12-01T08:49:30Z' } } as Partial<MappingProgress>) as never);
    await phone();
    push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); await flush();
    expect(chipText()).toContain('상태 모름');   // 겹 없음 = 지금 동작 그대로
    await menuScan();
    expect($('.u142-over .sp')).not.toBeNull();
    expect(chipText()).not.toContain('상태 모름');
    expect($('.u1-chip .u1-st')).toBeNull();
    expect($('.u1-chip')!.textContent).toContain('Go2-7');   // 칩(로봇 이름 · 아이콘)은 그대로
    // 글 알림 = 한 곳(W150 차례): 상태를 받은 뒤 끊긴 로봇은 앱 띠 「Go2-7 연결이 끊겼습니다 …」 하나 · 겹 한 줄은 쉼
    const lines = [...box.querySelectorAll('.u142-says > p, [data-band] > *')].map((x) => x.textContent);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Go2-7 연결이 끊겼습니다');
    expect(box.textContent!.split('상태 모름').length - 1).toBe(0);
  });
});

describe('W155 (2) 로봇 고르기 칸 동안 머리 칩 「상태 모름」 글 없음', () => {
  it('고르기 칸이 뜨면 칩 글 없음 · 칸을 닫으면 다시', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); await flush();
    expect(chipText()).toContain('상태 모름');
    await menuScan();
    expect($('[data-scan-pick]')).not.toBeNull();
    expect(chipText()).not.toContain('상태 모름');
    await click($('[data-scan-pick] [data-scan-close]'));
    expect($('[data-scan-pick]')).toBeNull();
    expect(chipText()).toContain('상태 모름');
  });
});

const LEE = { id: 'o1', name: '이운영', role: 'OPERATOR' } as unknown as User;
const G1 = { id: 'r-g', name: 'G1', owner: 'o1', battery: 71, online: false, seenAt: '', status: undefined } as unknown as Robot;
async function drawPick() {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<><Toasts pc={false}>{[]}</Toasts><ScanFrame over><ScanPickDlg user={LEE} pool={[G1]} pick={() => {}} close={() => {}} shut={() => {}} /></ScanFrame></>); });
  await flush();
}

describe('W155 (3) 로봇 고르기 칸 = PC 고르기 칸과 같은 유리', () => {
  it('칸 class = g dk dlg(PC .g.dk.u7-scanpick 와 같은 유리) · 어둠 판 안 단추 · 줄은 어두운 유리 위 꼴', async () => {
    await drawPick();
    const dlg = $('[data-scan-pick]')!;
    expect(dlg.classList.contains('g')).toBe(true);
    expect(dlg.classList.contains('dk')).toBe(true);
    expect(dlg.classList.contains('dlg')).toBe(true);
    expect($('.u142')!.classList.contains('light')).toBe(false);
    // 어둠 판: 「닫기」 · 로봇 줄(.dsec) = 스캔 진행 줄 회색 단추(.u142 .sp .p1)와 같은 판 · 흰 글
    const p1 = rule(u142Css, '.u142 .sp .p1');
    const dsec = rule(u142AppCss, '.proto.pv.u142:not(.light) .dlg.dk .dsec');
    expect(prop(dsec, 'background')).toBe(prop(p1, 'background'));
    expect(prop(dsec, 'border')).toBe(prop(p1, 'border'));
    expect(prop(dsec, 'color')).toBe('#fff');
    expect(prop(rule(u142AppCss, '.proto.pv.u142:not(.light) .dlg.dk .u142-row'), 'color')).toBe('#fff');
  });

  it('밝은 판 = .proto.light .g.dk 밝은 유리(시안 .g 값) · 어둠 판 규칙은 :not(.light) 에만', async () => {
    setThemePref('light');
    await drawPick();
    expect($('.u142')!.classList.contains('light')).toBe(true);
    expect($('[data-scan-pick]')!.classList.contains('dk')).toBe(true);
    expect(prop(rule(lightCss, '.proto.light .g.dk'), 'background')).toContain('rgba(255,255,255,.72)');
    expect(u142AppCss).not.toMatch(/\.proto\.pv\.u142 \.dlg\.dk/);   // 어둠 판 덮어쓰기가 밝은 판에 새지 않음
  });
});

describe('W155 (4) 폰 스캔 섬 한 줄 = 서버 끊김 띠(.ban.amb) 꼴', () => {
  it('「로봇 연결 안 됨」 섬 줄에 아이콘(경고 세모) · 글은 그대로', async () => {
    await drawPick();
    await click($('[data-scan-robot="r-g"]'));
    const isle = $('[data-band] [data-scan-isle]')!;
    expect(isle.textContent).toBe('로봇 연결 안 됨');
    expect(isle.querySelector('svg.ic')).not.toBeNull();
  });

  it('섬 줄 하나뿐인 띠 = 알약(높이 40 · 둥근 999 · 가운데) · 색은 .ban.amb 와 같은 값 · 취소함은 .ban.u1-info 값', () => {
    const SEL = '.fh.phone:has(.fh-head[data-u1]) .fh-band:has(>[data-scan-isle]:only-child)';
    const band = rule(u1AppCss, SEL), amb = rule(u1dCss, '.u1d .ban.amb');
    expect(band).not.toBe('');
    expect(prop(band, 'height')).toBe('40px');
    expect(prop(band, 'border-radius')).toBe('999px');
    expect(prop(band, 'justify-content')).toBe('center');
    expect(prop(band, 'background')).toBe(prop(amb, 'background'));
    expect(prop(band, 'color')).toBe(prop(amb, 'color'));
    const done = rule(u1AppCss, '.fh.phone:has(.fh-head[data-u1]) .fh-band:has(>[data-scan-done]:only-child)');
    const info = rule(u1AppCss, '.u1d .u1-says .ban.u1-info,.u1d .u1-says .ban.u1-who');
    expect(prop(done, 'background')).toBe(prop(info, 'background'));
    expect(prop(done, 'color')).toBe(prop(info, 'color'));
    expect(prop(rule(u1AppCss, '.fh.phone:has(.fh-head[data-u1]) [data-scan-isle]'), 'display')).toBe('flex');
  });
});

// ── W155 이어서(조정 09:05): 어둠에서도 밝은 판이던 폰 대화 칸 넷 = 고르기 칸과 같은 방식(g dk dlg + 어둠 단추 꼴) · 밝음은 그대로 ──
const isDk = (el: Element | null) => !!el && el.classList.contains('g') && el.classList.contains('dk') && el.classList.contains('dlg');
const NO_TREE = () => vi.spyOn(api, 'sites').mockReturnValue(new Promise(() => {}) as never);

describe('W155 (5) 폰 스캔 대화 칸(스캔 시작 · ScanNextDlg) = g dk dlg', () => {
  it('ScanNextDlg(다음 일 칸) 어둠 = g dk dlg', async () => {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<ScanFrame><ScanNextDlg robot={null} close={() => {}} /></ScanFrame>); });
    await flush();
    expect(isDk($('[data-scan-next]'))).toBe(true);
  });

  it('스캔 시작 칸(층 고르기) 어둠 = g dk dlg · 밝음도 같은 class(밝은 유리는 .proto.light .g.dk)', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    const site1 = { site, building: b, floor: { id: 'f1', building_id: 'b1', name: '1층' } } as never;
    const K = { id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE' } as unknown as Robot;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<PhoneScan user={LEE} robot={K} places={[site1]} over close={() => {}} />); });
    await flush(); await flush();
    expect(isDk($('[aria-label="스캔 시작"]'))).toBe(true);
  });

  it('겹 층 목록 받는 중 칸 = g dk dlg', async () => {
    NO_TREE();
    const K = { id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE' } as unknown as Robot;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<ScanOver user={LEE} robot={K} close={() => {}} />); });
    await flush();
    expect($('[aria-label="스캔 시작"]')!.textContent).toContain('층 목록을 받는 중');
    expect(isDk($('[aria-label="스캔 시작"]'))).toBe(true);
  });

  it('어둠 판 규칙: 안내 글 · 층 이름 · 까닭 줄을 어두운 유리 위 꼴로(:not(.light) 에만)', () => {
    expect(prop(rule(u142AppCss, '.proto.pv.u142:not(.light) .dlg.dk .s'), 'color')).toBe('rgba(255,255,255,.6)');
    expect(prop(rule(u142AppCss, '.proto.pv.u142:not(.light) .dlg.dk .u142-field'), 'color')).toBe('rgba(255,255,255,.6)');
    expect(prop(rule(u142AppCss, '.proto.pv.u142:not(.light) .dlg.dk .u142-line'), 'color')).toBe('#f2575a');
  });
});

describe('W155 (6) 조종 화면 확인 창(걷기 모드 · 다시 시작) = g dk dlg', () => {
  it('걷기 모드 확인 창 어둠 = g dk dlg', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    await click($('.u1-col .u1-mode'));
    expect($('[data-u1-mode-ask]')).not.toBeNull();
    expect(isDk($('[data-u1-mode-ask]'))).toBe(true);
  });

  it('다시 시작 확인 창 어둠 = g dk dlg', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    await click([...box.querySelectorAll('button')].find((x) => x.textContent === '조종')!);   // 조종권 받기(drive.test R-11 과 같은 길)
    push('r7', { latched: true, posture: { state: 'LYING' } } as Partial<ScreenState>); await flush();
    await click($('[data-u1-rise]'));   // 엎드림(u1_5) 큰 초록 「다시 시작」
    expect($('[data-restart-ask]')).not.toBeNull();
    expect(isDk($('[data-restart-ask]'))).toBe(true);
  });

  it('어둠 판 규칙(u1.app.css): 「취소」 · 모드 단추(.dsec) = 진행 줄 회색 단추 값 · 흰 글 · 안내 글 흐린 흰색 · 밝음 규칙 없음', () => {
    const p1 = rule(u142Css, '.u142 .sp .p1'), dsec = rule(u1AppCss, '.proto.u1d:not(.light) .dlg.dk .dsec');
    expect(prop(dsec, 'background')).toBe(prop(p1, 'background'));
    expect(prop(dsec, 'border')).toBe(prop(p1, 'border'));
    expect(prop(dsec, 'color')).toBe('#fff');
    expect(prop(rule(u1AppCss, '.proto.u1d:not(.light) .dlg.dk .s'), 'color')).toBe('rgba(255,255,255,.6)');
    expect(u1AppCss).not.toMatch(/\.proto\.light\.u1d \.dlg\.dk/);
  });
});

describe('실기 17 (P3 · P64) 폰 조종 화면 = 다른 로봇 끊김은 한 줄로 묶음', () => {
  it('총괄 폰 · r7 조종 중: 끊긴 다른 로봇(r1 · r3)은 로봇마다 긴 줄 대신 「로봇 2대 연결 끊김 · 이름」 한 줄', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone('#/drive/r7', 'u-kim');
    push('r3', { connection: 'OFFLINE' } as Partial<ScreenState>); await flush();
    // 통합 1204b: 같은 고침이 fix/sec-settings-mobile-1204 (App.tsx lostLines · data-lost / data-lost-many) 로 먼저 들어와 그 표지로 본다
    expect(box.querySelectorAll('[data-lost]')).toHaveLength(0);   // 조종 중 r7 은 끊기지 않음 · 끊긴 둘 이상은 낱 긴 줄 없음
    const rest = $('[data-lost-many]');
    expect(rest?.textContent).toMatch(/Go2-3 연결 끊김/);
    expect(box.textContent).not.toMatch(/Go2-1 연결이 끊겼습니다/);
    expect(box.querySelectorAll('[data-lost-many]')).toHaveLength(1);
  });
});
