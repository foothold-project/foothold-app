// 로봇 붙이기 u08(U2-01 · U2-02 · U2-08 · u14_1). 웹만으로 되는 단계 막대 · 확인 칸은 지금 시험하고,
// 폰이 QR · 6 자리를 보여 주는 방향(U2-02)과 읽음 신호 · 설정 모드 자동 풀림(U2-08)은 서버 계약 전이라 WAIT(it.fails)로만 둔다.
// 계약이 오면 요청 경로 · 자료 모양(가정: 로그인한 사람이 받는 { code, expires_at }, 읽음 상태 조회)을 맞춘 뒤 WAIT 를 it 로 바꾼다.
// /pairing/start · poll_secret 은 로봇 쪽 것이라 폰이 부르지 않는다(시험이 지킨다).
import { chooseWired } from './pairing-helpers';
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';
import { CODE_NOT_FOUND, HOW, PHONE_NONE, PHONE_OFF, resetPhoneOff } from '../screens/u2/pairflow';
import { CODE_LAB } from '../screens/phone-offer';


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const SERIAL = '1234-56785678';
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string; body?: unknown }[] = [];
function serve(more: Record<string, Reply> = {}) {
  calls = [];
  const routes: Record<string, Reply> = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
    'GET /me': { status: 200, body: LEE },
    'GET /robots': { status: 200, body: { items: [], next_cursor: null } },
    'GET /dashboard': { status: 200, body: { robots_total: 0, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
    'POST /pairing/claim': { status: 200, body: { pairing_id: 'p1', robot_serial: SERIAL, expires_at: inMin(9) } },
    'POST /pairing/p1/confirm': { status: 200, body: { id: 'r-new', name: 'Go2-5678' } },
    ...more,
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0];
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const rep = routes[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.', detail: {} } } };
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(phone = true) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = document) =>   // 로봇 추가 흐름(u2)은 body 로 띄움
  from.querySelector<T>(s);
const btn = (t: string, from: ParentNode = document) => [...from.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const card = () => $('[aria-label="새 로봇 추가"]')!;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
/** 폰 첫 단계 = 폰 QR(u2_1 · aria-label 「로봇 연결」). 노트북 6 자리는 그 화면의 6 자리 칸(시안 .digits) · 다 채우면 바로 확인(claim) */
const startPair = async () => { await click($('[data-robot-connect]')); chooseWired(); await flush(); expect($('[aria-label="로봇 연결"][data-pair]')).toBeTruthy(); };
const phoneCode = async (c = '123456') => {
  const el = $<HTMLInputElement>('[data-pair-digits]')!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, c); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await flush();
};
const putCode = async (c = '123456') => {
  const el = $<HTMLInputElement>('[data-pair-code]')!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, c); el.dispatchEvent(new Event('input', { bubbles: true })); });
  act(() => { el.form!.requestSubmit(); }); await flush();
};
const steps = () => card().querySelector('[data-pair-steps]')!;

describe('단계 막대(U2-01)', () => {
  it('폰: 코드 1/3 → 이름 2/3 → 끝 3/3, 지난 칸 · 지금 칸 표시', async () => {
    serve();
    await open(true);
    await startPair();
    const at = (el: Element = card()) => { const s = el.querySelector('[data-pair-steps]')!; return { text: s.textContent, label: s.getAttribute('aria-label'), on: [...s.querySelectorAll('[data-on]')].length }; };
    expect(at($('[aria-label="로봇 연결"][data-pair]')!)).toEqual({ text: '1 / 3', label: '3 단계 중 1 단계', on: 1 });   // u2_1
    await phoneCode();
    expect(card().dataset.pair).toBe('name');
    expect(at()).toEqual({ text: '2 / 3', label: '3 단계 중 2 단계', on: 2 });
    act(() => { $<HTMLFormElement>('[aria-label="새 로봇 추가"] form')!.requestSubmit(); }); await flush();
    expect(card().dataset.pair).toBe('done');
    expect(at()).toEqual({ text: '3 / 3', label: '3 단계 중 3 단계', on: 3 });
  });
  it('2/3 확인 화면은 시안 u2_2 처럼 「처음으로」 없이 ‹(닫기) 하나', async () => {
    serve();
    await open();
    await startPair();
    await phoneCode();
    expect(card().dataset.pair).toBe('name');
    expect(btn('처음으로')).toBeUndefined();
    expect(card().querySelector('.top button.bk[aria-label="닫기"]')).toBeTruthy();
  });
});

describe('확인 칸(U2-01 · u2_2): 받은 값만', () => {
  it('기체번호 = claim 이 준 robot_serial, 담당 = 나(등록하는 사람). 기종은 claim 답에 없어 시안 줄에 「미확인」', async () => {
    serve();
    await open();
    await startPair();
    await phoneCode();
    const rows = [...card().querySelectorAll('[data-pair-check] > div')].map((d) => [d.querySelector('dt')!.textContent, d.querySelector('dd')!.textContent]);
    expect(rows).toEqual([['기종', '미확인'], ['기체번호', SERIAL], ['담당', '나 (등록하는 사람)']]);
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
    expect(card().textContent).toContain('로봇 몸통 아래 기체번호와 같은지 보세요');
  });
  it('폰은 /pairing/start 를 부르지 않는다(poll_secret 은 로봇 쪽 것)', async () => {
    serve();
    await open();
    await startPair();
    await phoneCode();
    expect(card().dataset.pair).toBe('name');
    expect(calls.filter((c) => c.path === '/pairing/start' || /\/poll$/.test(c.path))).toEqual([]);
  });
});

/** 계약이 오기 전에는 실패해야 하는 시험. 계약과 구현이 들어오면 it 로 바꾼다 */
const WAIT = it.fails;
const OFFER = { 'POST /pairing/offer': { status: 200, body: { code: '482913', expires_at: inMin(10) } } };

describe('계약 기다림: 폰이 QR · 6 자리를 보여 줌(U2-02 · u14_1)', () => {
  WAIT('QR 표시 + 남은 시간 m:ss 후 만료 · 1 회용', async () => {
    serve(OFFER);
    await open();
    await startPair();
    expect($('[data-pair-qr] svg, [data-pair-qr] canvas, [data-pair-qr] img')).toBeTruthy();
    expect($('[data-pair-left]')!.textContent).toMatch(/^\d{1,2}:\d\d 후 만료 · 1 회용$/);
  });
  // 구현됨(phone-offer · 서버 /pairing/offer · W90): 1회용 24 자 코드 QR, 만료 = QR 지움 · 「새 QR 받기」 = 새 offer
  it('만료되면 QR 을 지우고 새 QR 받기 → 코드를 다시 받음', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve({ 'POST /pairing/offer': { status: 200, body: { offer_id: 'o1', code: 'abcdefghijklmnopqrstuvwx', expires_at: inMin(10) } },
      'GET /pairing/offer/o1': { status: 200, body: { offer_id: 'o1', state: 'WAITING', expires_at: inMin(10), robot_serial: null, pairing_id: null, robot_id: null } } });
    await open();
    await startPair();
    expect($('svg[aria-label="로봇 연결 QR"]')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(10 * 60_000 + 1000); });
    await flush();
    expect($('svg[aria-label="로봇 연결 QR"]')).toBeNull();
    const before = calls.filter((c) => c.path === '/pairing/offer').length;
    await click(btn('새 QR 받기'));
    expect(calls.filter((c) => c.path === '/pairing/offer').length).toBe(before + 1);
    vi.useRealTimers();
  });
  WAIT('폰 화면에 6 자리 코드도 크게(인식이 안 되면 이 6 자리)', async () => {
    serve(OFFER);
    await open();
    await startPair();
    expect($('[data-pair-show-code]')!.textContent!.replace(/\D/g, '')).toBe('482913');
  });
  WAIT('읽음 신호 전에는 성공 표시 없이 로봇이 읽었는지는 아직 알 수 없음 · 로봇 화면에서 확인', async () => {
    serve(OFFER);
    await open();
    await startPair();
    expect(card().textContent).toContain('로봇이 읽었는지는 아직 알 수 없음 · 로봇 화면에서 확인');
    expect(card().textContent).not.toContain('읽었습니다');
  });
});

describe('계약 기다림: 읽음 신호 · 설정 모드 자동 풀림(U2-08)', () => {
  WAIT('로봇이 읽으면 로봇이 QR 을 읽었습니다 → 확인 단계(2/3)로', async () => {
    serve({ ...OFFER, 'GET /pairing/offer/state': { status: 200, body: { state: 'read', pairing_id: 'p1', robot_serial: SERIAL } } });
    await open();
    await startPair();
    await act(async () => { await new Promise((r) => setTimeout(r, 2100)); });
    await flush();
    expect(card().textContent).toContain('로봇이 QR 을 읽었습니다');
    expect(card().dataset.pair).toBe('name');
  });
  WAIT('읽고 나면 QR 은 한 번 쓰고 사라지고, 로봇 설정 모드가 풀렸다고 표시', async () => {
    serve({ ...OFFER, 'GET /pairing/offer/state': { status: 200, body: { state: 'read', pairing_id: 'p1', robot_serial: SERIAL, setup_mode: false } } });
    await open();
    await startPair();
    await act(async () => { await new Promise((r) => setTimeout(r, 2100)); });
    await flush();
    expect($('[data-pair-qr]')).toBeNull();
    expect($('[data-pair-setup-off]')).toBeTruthy();
  });
});

// 로봇 탭 「로봇 추가」 > 실기 (W101 · 팀장 11/30 18:59): 연결(PC QR · 폰으로 보내기) → 연결 점검 → 등록 정보 → 완료. 짝 맺기 API 는 기존 offer · confirm
describe('PC 로봇 추가 흐름 (W101)', () => {
  const OFFER = { offer_id: 'of1', code: 'ABCDEFGHIJKLMNOPQRSTUVWX', expires_at: inMin(5) };
  let st = 'WAITING';
  const status: Reply = { status: 200, get body() { return { offer_id: 'of1', state: st, expires_at: inMin(5), robot_serial: st === 'READ' ? SERIAL : null, pairing_id: st === 'READ' ? 'p1' : null, robot_id: null }; } };
  const base = (more: Record<string, Reply> = {}) => serve({
    'POST /pairing/offer': { status: 200, body: OFFER }, 'GET /pairing/offer/of1': status,
    'POST /pairing/p1/confirm': { status: 200, body: { id: 'r-new', name: 'Go2-5678', robot_serial: SERIAL, connection: 'ONLINE', battery: { soc: 0.8, updated_at: inMin(0) }, owner: { id: LEE.id, display_name: LEE.display_name } } },
    'GET /scenarios': { status: 200, body: { items: [{ id: 'sc1', name: '공정 순찰 A', version: 3 }], next_cursor: null } },
    'GET /scenarios/sc1': { status: 200, body: { id: 'sc1', name: '공정 순찰 A', version: 3 } },
    'POST /assignments': { status: 200, body: { id: 'as1', status: 'ACTIVE' } },
    'PATCH /robots/r-new': { status: 200, body: { id: 'r-new', name: 'K-09', robot_serial: SERIAL, connection: 'ONLINE', owner: { id: LEE.id, display_name: LEE.display_name } } },
    ...more,
  });
  const start = async () => { await open(false); location.hash = '#/fleet'; await flush(); await click($('[data-u4-add]')); await click($('[data-u4-next]')); chooseWired(); await flush(); };
  const scr = () => $('[data-u2]')?.dataset.u2;
  const tick = async (ms = 2600) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
  const step = () => { const l = $('.addf-steps')!; return { active: [...l.children].indexOf(l.querySelector('[aria-current="step"]')!), complete: l.querySelectorAll('[data-complete]').length }; };
  afterEach(() => { vi.useRealTimers(); st = 'WAITING'; });

  it('PC QR → 폰으로 보내기 → 로봇이 읽음 → 기본 이름으로 등록 → 연결 점검 → 바로 쓰기 → 이름 · 임무 저장 → 완료 → 로봇 보기', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    base({ 'POST /pairing/offer/of1/send-to-phone': { status: 200, body: { delivered: 1 } } });
    await start();
    expect(scr()).toBe('u2_connect');
    expect(step()).toEqual({ active: 0, complete: 0 });
    expect($('[data-u2] [aria-label="로봇 등록 QR"]')).toBeTruthy();
    expect($('[data-u2-voice]')).toBeNull();   // W177: 승인 시안 s3 1 에 음성 줄 없음(말로 시작은 흐름 그림에만)
    expect($('[data-installer]')).toBeNull();
    await click($('[data-u2-phone]'));
    // OWNER-1859 계약: offer_id 는 주소 · 코드는 본문(주소에 넣지 않음 · 접속 기록에 남지 않게)
    expect(calls.filter((c) => c.path.endsWith('/send-to-phone')).map((c) => [c.method, c.path, c.body])).toEqual([['POST', '/pairing/offer/of1/send-to-phone', { code: OFFER.code }]]);
    expect(calls.some((c) => c.path.includes(OFFER.code))).toBe(false);
    expect($('[data-u2-how]')!.textContent).toBe(HOW);   // 한 문장(같은 뜻 두 번 없음 · mai 20:04)
    expect($('[data-u2-scan] [data-u2-wait] strong')!.textContent).toBe('인식 기다리는 중');
    expect($('[data-u2-scan] [data-u2-wait] small')!.textContent).toBe('읽히면 다음으로');
    expect($('[data-u2-qr] [data-u2-left]')!.textContent).toMatch(/^\d:\d\d 남음 · 한 번만 씀$/);
    expect($('[data-u2-phone]')!.textContent).toMatch(/^폰에 보냄 · \d\d:\d\d$/);
    st = 'READ';
    await tick();
    expect(calls.filter((c) => c.path === '/pairing/p1/confirm').map((c) => c.body)).toEqual([{ name: 'Go2-5678' }]);
    expect(scr()).toBe('u2_check');
    expect(step()).toEqual({ active: 1, complete: 1 });
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
    expect($('[data-row="agent"]')!.textContent).toContain('켜짐');   // W26 시안 s3 2 「로봇 프로그램 켜짐」
    await click($('[data-pair-finish]'));
    expect(scr()).toBe('u2_info');
    expect(step()).toEqual({ active: 2, complete: 2 });
    expect($('[data-u2] [aria-label="지역"]')!.hasAttribute('disabled')).toBe(true);
    expect($('[data-u2]')!.textContent).toContain(LEE.display_name);
    const name = $<HTMLInputElement>('[data-u2] input[name="name"]')!;
    expect(name.value).toBe('Go2-5678');
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'K-09'); name.dispatchEvent(new Event('input', { bubbles: true })); });
    await click([...document.querySelectorAll('[data-u2-mission-chip]')].find((o) => o.textContent === '공정 순찰 A'));   // W177: 임무 칩(시안 .fl)
    act(() => { $<HTMLFormElement>('form.addf-form')!.requestSubmit(); }); await flush();
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ name: 'K-09' }]);
    expect(calls.filter((c) => c.path === '/assignments').map((c) => c.body)).toEqual([{ scenario_id: 'sc1', scenario_version: 3, robot_id: 'r-new' }]);
    expect(scr()).toBe('u2_3_done');
    expect($('[data-pair-done]')!.textContent).toContain('K-09 등록 완료');
    expect($('[data-row="mission"]')!.textContent).toContain('공정 순찰 A');
    const before = calls.filter((c) => c.path === '/robots').length;
    await click($('[data-u2-mine]'));
    expect(scr()).toBeUndefined();
    expect(calls.filter((c) => c.path === '/robots').length).toBeGreaterThan(before);
  });
  it('폰으로 보내기가 서버에 없으면(404 · 501) 그 단추만 꺼지고 짧은 까닭 · QR 은 그대로 기다림', async () => {
    for (const rep of [{ status: 404, body: { error: { code: 'NOT_FOUND', message: 'x', detail: {} } } }, { status: 501, body: {} }]) {
      resetPhoneOff();
      base({ 'POST /pairing/offer/of1/send-to-phone': rep });
      await start();
      await click($('[data-u2-phone]'));
      expect($<HTMLButtonElement>('[data-u2-phone]')!.disabled).toBe(true);
      expect($('[data-u2-phone-why]')!.textContent).toBe(PHONE_OFF);
      expect($('[data-u2] [aria-label="로봇 등록 QR"]')).toBeTruthy();
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('받은 폰 연결이 없으면(delivered 0) 「폰에서 앱을 열어 주세요」 · 단추는 그대로 「폰으로 보내기」', async () => {
    resetPhoneOff();
    base({ 'POST /pairing/offer/of1/send-to-phone': { status: 200, body: { delivered: 0 } } });
    await start();
    await click($('[data-u2-phone]'));
    expect($('[data-u2] [role="alert"]')!.textContent).toBe(PHONE_NONE);
    expect($('[data-u2-phone]')!.textContent).toBe('폰으로 보내기');
    expect($<HTMLButtonElement>('[data-u2-phone]')!.disabled).toBe(false);
  });
  it('나중에 = 등록 정보 그대로 「등록」 이면 완료 (이름 · 담당 · 임무 요청 없음 · W177: 「나중에 쓰기」 단추 대신 시안 s3 3 「나중에」 칩)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    base();
    await start();
    st = 'READ';
    await tick();
    await click($('[data-pair-finish]'));
    act(() => { $<HTMLFormElement>('form.addf-form')!.requestSubmit(); }); await flush();
    expect(scr()).toBe('u2_3_done');
    expect(calls.some((c) => c.method === 'PATCH' || c.path === '/assignments')).toBe(false);
    expect($('[data-row="mission"]')!.textContent).toContain('정하지 않음');
  });
  // W113 6 자리 넣는 칸(팀장 22:38): 로봇이 말해 주는 6 자리 → POST /pairing/claim → 기본 이름 confirm → 연결 점검
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>('[data-u2-code]')];
  const typeIn = (el: HTMLInputElement, v: string) => act(() => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
  const claims = () => calls.filter((c) => c.path === '/pairing/claim').map((c) => c.body);
  it('6 자리: 빈 칸으로 시작 · 숫자만 · 한 칸 넣으면 다음 칸 · 지우기는 앞 칸 · 6 칸 차면 claim 한 번 → 연결 점검', async () => {
    base({ 'POST /pairing/claim': { status: 200, body: { pairing_id: 'p1', robot_serial: SERIAL, expires_at: inMin(9) } } });
    await start();
    expect($('.addf-code-lab')!.textContent).toBe(CODE_LAB);
    expect(boxes().map((b) => b.value)).toEqual(['', '', '', '', '', '']);
    typeIn(boxes()[0], 'a'); await flush();
    expect(boxes()[0].value).toBe('');
    typeIn(boxes()[0], '1'); await flush();
    expect(document.activeElement).toBe(boxes()[1]);
    typeIn(boxes()[1], '2'); await flush();
    act(() => { boxes()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })); }); await flush();
    expect(boxes().map((b) => b.value)).toEqual(['1', '', '', '', '', '']);
    expect(document.activeElement).toBe(boxes()[1]);
    for (const [i, v] of [[1, '2'], [2, '3'], [3, '4'], [4, '5']] as const) { typeIn(boxes()[i], v); await flush(); }
    expect(claims()).toEqual([]);
    typeIn(boxes()[5], '6'); await flush();
    expect(claims()).toEqual([{ code: '123456' }]);
    expect(calls.filter((c) => c.path === '/pairing/p1/confirm').map((c) => c.body)).toEqual([{ name: 'Go2-5678' }]);
    expect(scr()).toBe('u2_check');
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
  });
  it('6 자리: 붙여넣기 6 자리는 한 번에 채우고 claim 한 번', async () => {
    base();
    await start();
    act(() => {
      const e = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
      e.clipboardData = { getData: () => '12 34 56' };
      boxes()[2].dispatchEvent(e);
    });
    await flush();
    expect(claims()).toEqual([{ code: '123456' }]);
    expect(scr()).toBe('u2_check');
  });
  it('6 자리: 틀리면 칸 아래 까닭 한 줄(옛 카드 문구) · 칸 비우고 첫 칸에 초점 · QR 화면 그대로', async () => {
    base({ 'POST /pairing/claim': { status: 404, body: { error: { code: 'PAIRING_NOT_FOUND', message: 'x', detail: {} } } } });
    await start();
    for (const [i, v] of ['9', '9', '9', '9', '9', '9'].entries()) { typeIn(boxes()[i], v); await flush(); }
    expect(claims()).toEqual([{ code: '999999' }]);
    expect(scr()).toBe('u2_connect');
    expect($('[data-u2-code-why]')!.textContent).toBe(CODE_NOT_FOUND); expect(CODE_NOT_FOUND).not.toContain('노트북');
    expect(boxes().map((b) => b.value)).toEqual(['', '', '', '', '', '']);
    expect(document.activeElement).toBe(boxes()[0]);
    expect($('[data-u2] [aria-label="로봇 등록 QR"]')).toBeTruthy();
  });
  it('QR 을 받지 못하면(네트워크) 「서버가 응답하지 않습니다」 · 「다시 점검」 = 새 QR', async () => {
    base();
    const real = globalThis.fetch;
    let down = true;
    vi.stubGlobal('fetch', (u: string, i?: RequestInit) => (down && u.endsWith('/pairing/offer') ? Promise.reject(new TypeError('x')) : real(u, i)));
    await start();
    expect(scr()).toBe('u2_4_check_blocked');
    expect($('[data-u2]')!.textContent).toContain('서버가 응답하지 않습니다');
    down = false;
    await click($('[data-u2-retry]'));
    expect(scr()).toBe('u2_connect');
    expect($('[data-u2] [aria-label="로봇 등록 QR"]')).toBeTruthy();
  });
});
