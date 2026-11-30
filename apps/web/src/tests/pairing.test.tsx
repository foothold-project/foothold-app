// ROBOT-PAIRING C 화면(05 §3.1) — 운영 관리자 새 로봇 추가(QR·6자리 → 이름(기체번호 작게) → 끝, RB-EASY-PAIR)·내 로봇 관리, 총괄 읽기 전용 대시보드·담당 지정.
// fetch 는 가짜 서버, WebSocket 은 FakeWS. 연결 키는 화면에 오지 않는다(서버 confirm 답에도 없음).
import { act } from 'react';
import { phoneList } from './fixtures';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RobotSummary, User } from '../../../contracts/ts';
import { LIST_MS, Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { ROBOT_IN_USE, robotFail } from '../screens/settings';
import { ROBOT_409 } from '../screens/robotarchive';
import { en } from '../lang';
import { FakeWS, state } from './fakeWs';
import { pcBoard } from '../pcboard';
/** 옛 PC 관제 부품(관제 요약 · 상세 서랍 · 연결 상태 · 조종 준비)을 앱 맥락 안에서 직접 그린다 — W1 u5(관제)로 옮겨 갈 부품 */
const board = () => { beforeEach(() => { pcBoard.on = true; }); afterEach(() => { pcBoard.on = false; }); };
/** PC 로봇 탭(시안 u4)의 «로봇 설정» · «점검» 창 열기 */
const seg = async (t: '조종' | '로봇 설정' | '점검') => { act(() => { box.querySelector<HTMLElement>(`.u4 .seg2 [data-seg="${t}"]`)!.click(); }); await flush(); };
const u4Drive = () => box.querySelector<HTMLElement>('[data-u4-drive]')!;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIM: User = { id: 'a1', username: 'kim', display_name: '김총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const LEE: User = { ...KIM, id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR' };
const PARK: User = { ...KIM, id: 'o2', username: 'park', display_name: '박운영', role: 'OPERATOR' };
const robot = (id: string, name: string, owner: User | null, p: Partial<RobotSummary> = {}): RobotSummary => ({ id, name, model: 'unitree_go2',
  simulation: false, server_drive_allowed: false, owner: owner && { id: owner.id, display_name: owner.display_name }, connection: 'OFFLINE', status: null,
  battery: null, location: null, lease: null, current_run: null, devices: [], attention: [], ...p });
const SERIAL = '1234-56785678';
const RA = robot('r-a', 'Go2-A', LEE, { robot_serial: SERIAL });
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

type Reply = { status: number; body?: unknown };
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [], routes: Record<string, Reply | (() => Reply | Promise<Reply>)> = {};
function serve(r: typeof routes) {
  routes = r; calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '');
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const hit = routes[`${method} ${path.split('?')[0]}`], rep = await (typeof hit === 'function' ? hit() : hit ?? err(404, 'NOT_FOUND', '찾을 수 없습니다.'));
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
const signedIn = (me: User, robots: RobotSummary[], more: typeof routes = {}) => ({
  'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
  'GET /me': { status: 200, body: me },
  'GET /robots': { status: 200, body: { items: robots, next_cursor: null } },
  'GET /users': { status: 200, body: { items: [KIM, LEE, PARK, { ...PARK, id: 'o3', display_name: '최운영', locked: true }], next_cursor: null } },
  'GET /dashboard': { status: 200, body: { robots_total: robots.length, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
  ...Object.fromEntries(robots.map((r) => [`GET /robots/${r.id}`, { status: 200, body: r }])),
  ...more,
});
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash: string, phone: boolean) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  if (phone && hash === '#/drive') { phoneList(box); await flush(); }   // 폰 첫 화면 = 내 로봇 화면(W78) · 옛 #/drive 목록은 메뉴 「로봇 연결」 로
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });

const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = document) =>   // 로봇 추가 흐름(u2)은 body 로 띄움
  from.querySelector<T>(s);
const btn = (t: string, from: ParentNode = document) => [...from.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const card = (label: string) => $(`[aria-label="${label}"]`)!;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const setVal = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = async (form: Element) => { act(() => { (form as HTMLFormElement).requestSubmit(); }); await flush(); };
/** 실시간 연결을 열고 r-a 를 ONLINE 으로 */
const online = (id = 'r-a') => act(() => { FakeWS.last.open(); FakeWS.last.recv(state(id)); });
const unfold = async (label: string) => {
  const d = [...box.querySelectorAll('details.dv-fold')].find((x) => x.querySelector('summary')!.textContent === label) as HTMLDetailsElement;
  act(() => { d.open = true; d.dispatchEvent(new Event('toggle')); }); await flush();
};
/** 브라우저(앱 밖)는 고를 것이 «새 로봇 추가»뿐이라 «+ 로봇 연결하기» 한 번에 바로 새 로봇 추가 화면(RB-EASY-PAIR) */
// 로봇 0대 폰은 시안 u13_4 화면의 «로봇 연결»(같은 data-robot-connect · 같은 길)
// 폰 첫 단계 = 시안 u2_1 폰 QR(로봇 연결). 노트북 6자리 코드는 그 화면의 6 자리 칸(시안 .digits) · 다 채우면 옛 코드 단계로 넘어가 바로 확인(claim)
const pairCode = async (code: string) => { await click($('[data-robot-connect]')); setVal($<HTMLInputElement>('[data-pair-digits]')!, code); await flush(); };
/** 옛 코드 단계(설치 파일 · QR 스캔 · 6자리 입력) 열기: 첫 화면 6 자리를 거절(404)시켜 그 단계로. 그 요청은 기록에서 뺀다 */
const startPair = async () => {
  const keep = routes['POST /pairing/claim'];
  routes['POST /pairing/claim'] = err(404, 'PAIRING_NOT_FOUND', 'x');
  await pairCode('000000');
  if (keep) routes['POST /pairing/claim'] = keep; else delete routes['POST /pairing/claim'];
  calls = calls.filter((c) => c.path !== '/pairing/claim');
  expect(card('새 로봇 추가').dataset.pair).toBe('code');
};

describe('폰 운영 관리자 — 새 로봇 추가', () => {
  it('6자리 → claim → 바로 이름 단계(기체번호 작게, 확인 단계 없음) → 기본 이름 Go2-끝4자리 → confirm → 목록 다시 받기, 연결 키는 어디에도 없음', async () => {
    serve(signedIn(LEE, [], {
      'POST /pairing/claim': { status: 200, body: { pairing_id: 'p1', robot_serial: SERIAL, expires_at: inMin(9) } },
      'POST /pairing/p1/confirm': { status: 200, body: RA },
    }));
    await open('#/drive', true);
    expect($('[data-u13="no-robot"] [data-robot-connect]')!.className).toBe('prim');   // 로봇 0대 → 시안 u13_4 의 칠한 큰 단추
    await click($('[data-robot-connect]'));
    const code = $<HTMLInputElement>('[data-pair-digits]')!;   // 시안 u2_1 6 자리 칸
    setVal(code, '12a34');
    expect(code.value).toBe('1234');   // 숫자만
    expect(sent('POST', '/pairing/claim')).toHaveLength(0);   // 여섯째 숫자 전에는 보내지 않음
    setVal(code, '123456');
    await flush();
    expect(sent('POST', '/pairing/claim')[0].body).toEqual({ code: '123456' });
    expect(card('새 로봇 추가').dataset.pair).toBe('name');
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
    expect(btn('이 로봇 맞음')).toBeUndefined();
    const name = $<HTMLInputElement>('[aria-label="새 로봇 추가"] input[name="name"]')!;
    expect(name.value).toBe('Go2-5678');
    const lists = calls.filter((c) => c.path.startsWith('/robots?')).length;
    routes['GET /robots'] = { status: 200, body: { items: [RA], next_cursor: null } };
    await submit(name.form!);
    expect(sent('POST', '/pairing/p1/confirm')[0].body).toEqual({ name: 'Go2-5678' });
    expect($('[data-pair-done]')!.textContent).toContain('Go2-A를 연결했습니다');   // 시안 u2_3 제목
    expect($('[data-pair-done]')!.textContent).toContain('조종권을 잡으세요');
    expect(calls.filter((c) => c.path.startsWith('/robots?')).length).toBe(lists);   // 안내가 보이는 동안은 안 바꿈
    await click(btn('내 로봇 보기'));   // 폰 끝 화면 = 시안 u2_3 «내 로봇 보기»(옛 «내 로봇으로», 같은 동작)
    expect(calls.filter((c) => c.path.startsWith('/robots?')).length).toBeGreaterThan(lists);
    // 폰 첫 화면(W78): 「내 로봇 보기」 = 새로 붙인 내 로봇 화면(옛: 로봇 연결 목록의 「내 로봇」 칸)
    expect(location.hash).toBe('#/drive/r-a');
    expect($('.u1-chip')!.textContent).toContain('Go2-A');
    expect(box.innerHTML).not.toMatch(/agent_token|poll_secret/);
  });

  it('오류 문구: 코드 404(만료·틀림·사용됨) · 429 서버 문장 · 다른 담당 409 · confirm 404 는 처음으로', async () => {
    let claim: Reply = err(404, 'PAIRING_NOT_FOUND', '연결 코드를 확인하거나 새로 발급하세요.'), confirm: Reply = err(409, 'ROBOT_ALREADY_PAIRED', '담당 운영에게 넘겨받기 또는 삭제를 요청하세요.');
    serve(signedIn(LEE, [], { 'POST /pairing/claim': () => claim, 'POST /pairing/p1/confirm': () => confirm }));
    await open('#/drive', true);
    await startPair();
    const go = async () => { setVal($<HTMLInputElement>('[data-pair-code]')!, '654321'); await submit($<HTMLInputElement>('[data-pair-code]')!.form!); };
    const alert = () => $('[aria-label="새 로봇 추가"] [role="alert"]')!.textContent;
    await go();
    expect(alert()).toContain('10분이 지났거나, 이미 쓴 코드');
    claim = err(429, 'PAIRING_RATE_LIMIT', '연결 시도가 많습니다. 잠시 뒤 다시 시도하세요.');
    await go();
    expect(alert()).toBe('연결 시도가 많습니다. 잠시 뒤 다시 시도하세요.');
    claim = { status: 200, body: { pairing_id: 'p1', robot_serial: SERIAL, expires_at: inMin(9) } };
    await go();
    await submit($('[aria-label="새 로봇 추가"] form')!);
    expect(alert()).toContain('다른 운영 관리자가 담당');
    expect(alert()).toContain('넘겨받기 또는 삭제');
    confirm = err(404, 'PAIRING_NOT_FOUND', 'x');
    await submit($('[aria-label="새 로봇 추가"] form')!);
    expect(card('새 로봇 추가').dataset.pair).toBe('code');
    expect(alert()).toContain('새 코드로 다시');
  });

  it('재연결: confirm 이 내 기존 로봇 id 를 주면 «기존 로봇에 다시 연결 · 옛 연결 키 폐기» 안내', async () => {
    serve(signedIn(LEE, [RA], {
      'POST /pairing/claim': { status: 200, body: { pairing_id: 'p2', robot_serial: SERIAL, expires_at: inMin(9) } },
      'POST /pairing/p2/confirm': { status: 200, body: RA },
    }));
    await open('#/drive', true);
    await pairCode('111222');
    await submit($('[aria-label="새 로봇 추가"] form')!);
    expect($('[data-pair-done] .h')!.textContent).toContain('기존 로봇에 다시 연결했습니다.');   // 폰 = 시안 u2_3 제목 · 아래 줄
    expect($('[data-pair-done] .sub')!.textContent).toContain('옛 연결 키는 폐기');
  });

  it('QR 스캔: 내장 BarcodeDetector 가 foothold-pair:<6자리> 를 읽으면 그 코드로 claim 하고 카메라를 끈다. 다른 QR 은 무시', async () => {
    const stop = vi.fn(), reads = [[{ rawValue: 'https://evil.example/' }], [{ rawValue: 'foothold-pair:987654' }]];
    vi.stubGlobal('BarcodeDetector', class { detect = async () => reads.shift() ?? []; });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
    HTMLMediaElement.prototype.play = async () => {};
    serve(signedIn(LEE, [], { 'POST /pairing/claim': { status: 200, body: { pairing_id: 'p3', robot_serial: SERIAL, expires_at: inMin(9) } } }));
    await open('#/drive', true);
    await startPair();
    await click(btn('QR 스캔'));
    expect($('video[aria-label="QR 카메라"]')).not.toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });
    await flush();
    expect(sent('POST', '/pairing/claim').map((c) => c.body)).toEqual([{ code: '987654' }]);
    expect(stop).toHaveBeenCalled();
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  it('지연 응답(Codex 검토 91c168d): 코드 A 확인 중엔 입력·QR 잠금, 그래도 입력이 B 로 바뀌면 A 의 늦은 답은 버리고 B 로만 등록', async () => {
    const replies: Record<string, (r: Reply) => void> = {};
    serve(signedIn(LEE, [], {
      'POST /pairing/claim': () => new Promise<Reply>((res) => { replies[(calls[calls.length - 1].body as { code: string }).code] = res; }),
      'POST /pairing/pair-b/confirm': { status: 200, body: RA },
    }));
    await open('#/drive', true);
    await startPair();
    const input = () => $<HTMLInputElement>('[data-pair-code]')!;
    setVal(input(), '111111');
    await submit(input().form!);
    expect(input().disabled).toBe(true);   // 확인 중 잠금
    expect(btn('QR 스캔')!.disabled).toBe(true);
    setVal(input(), '222222');   // 잠금을 넘어 바뀐 경우(방어)
    replies['111111']({ status: 200, body: { pairing_id: 'pair-a', robot_serial: '9999-00001111', expires_at: inMin(9) } });
    await flush();
    expect(card('새 로봇 추가').dataset.pair).toBe('code');   // 옛 답으로 이름 단계에 가지 않음
    expect(input().disabled).toBe(false);
    await submit(input().form!);
    replies['222222']({ status: 200, body: { pairing_id: 'pair-b', robot_serial: SERIAL, expires_at: inMin(9) } });
    await flush();
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
    await submit($('[aria-label="새 로봇 추가"] form')!);
    expect(calls.filter((c) => c.path.endsWith('/confirm')).map((c) => c.path)).toEqual(['/pairing/pair-b/confirm']);
  });

  it('지연 응답: 확인 중 화면을 닫았다 다시 열면 옛 답은 버림(새 화면은 코드 단계 그대로)', async () => {
    let late: (r: Reply) => void = () => {};
    serve(signedIn(LEE, [], { 'POST /pairing/claim': () => new Promise<Reply>((res) => { late = res; }) }));
    await open('#/drive', true);
    await startPair();
    setVal($<HTMLInputElement>('[data-pair-code]')!, '111111');
    await submit($<HTMLInputElement>('[data-pair-code]')!.form!);
    await click(btn('닫기', card('새 로봇 추가')));
    await startPair();
    late({ status: 200, body: { pairing_id: 'pair-a', robot_serial: SERIAL, expires_at: inMin(9) } });
    await flush();
    expect(card('새 로봇 추가').dataset.pair).toBe('code');
    expect($<HTMLInputElement>('[data-pair-code]')!.value).toBe('000000');   // 새 화면에서 넣은 코드 그대로(옛 답 111111 로 바뀌지 않음)
  });

  it('QR 읽기를 못 하는 브라우저 → 이유 + 6자리 입력은 그대로', async () => {
    serve(signedIn(LEE, []));
    await open('#/drive', true);
    await startPair();
    await click(btn('QR 스캔'));
    expect($('[data-scan-why]')!.textContent).toContain('6자리 코드를 아래에');
    expect($('[data-pair-code]')).not.toBeNull();
  });

  it('총괄 폰: «새 로봇 추가» 있음(11/28 · 서버 #544 총괄도 붙임)', async () => {
    serve(signedIn(KIM, [RA]));
    await open('#/drive', true);
    await click(btn('+ 로봇 연결하기'));
    expect($('[aria-label="로봇 연결"][data-pair]')).not.toBeNull();
  });

  it('폰 브라우저(앱 밖)도 첫 단계 = 시안 u2_1: 폰이 연결 QR(foothold-offer)을 띄움 · 노트북 6 자리는 그 화면 6 자리 칸(시안 .digits) → 옛 코드 단계(설치 파일 · 6자리 입력)', async () => {
    serve(signedIn(LEE, [], {
      'POST /pairing/offer': { status: 200, body: { offer_id: 'o1', code: 'abcdefghijklmnopqrstuvwx', expires_at: inMin(5) } },
      'GET /pairing/offer/o1': { status: 200, body: { offer_id: 'o1', state: 'WAITING', expires_at: inMin(5), robot_serial: null, pairing_id: null, robot_id: null } },
    }));
    await open('#/drive', true);
    await click($('[data-robot-connect]'));
    const s = $('[aria-label="로봇 연결"][data-pair]')!;
    expect(s.dataset.pair).toBe('waiting');
    expect(s.querySelector('svg[aria-label="로봇 연결 QR"]')).not.toBeNull();
    expect(s.textContent).toMatch(/\d:\d\d 후 만료 · 1 회용/);
    expect(sent('POST', '/pairing/offer')).toHaveLength(1);
    expect($('[data-installer]')).toBeNull();   // 첫 화면에 설치 파일 안내 없음
    setVal($<HTMLInputElement>('[data-pair-digits]')!, '424242');   // 노트북 6 자리(시안 .digits) → 옛 코드 단계로 넘어가 확인(이 서버는 404)
    await flush();
    expect(sent('POST', '/pairing/claim')[0].body).toEqual({ code: '424242' });
    expect(card('새 로봇 추가').dataset.pair).toBe('code');
    expect($('[data-installer]')).not.toBeNull();
    expect($('[data-pair-code]')).not.toBeNull();
  });
});

describe('사람 현장 승인 제거', () => {
  for (const phone of [true, false]) it(`${phone ? '폰' : 'PC'}: 확인 칸·세 체크·승인 칩·API 호출 없이 관리 가능`, async () => {
    serve(signedIn(LEE, [{ ...RA, server_drive_allowed: true, field_approval_expires_at: inMin(-61) }]));
    await open(phone ? '#/drive' : '#/fleet', phone);
    online();
    expect($('[data-field-check]')).toBeNull();
    expect($('[data-approval]')).toBeNull();
    expect(box.textContent).not.toContain('현장 확인 필요');
    expect(box.textContent).not.toContain('현장 안전 확인');
    expect(box.querySelector('input[name="space_clear"]')).toBeNull();
    expect(calls.filter((c) => c.path.includes('field-approval'))).toEqual([]);
    if (!phone) expect($('[data-u4-can]')).not.toBeNull();   // PC 로봇 탭(시안 u4)에 조종이 붙음
  });
});

describe('폰 운영 관리자 — 내 로봇 관리', () => {
  it('이름 바꾸기 PATCH {name}, 연결 끊기 = 확인 뒤 DELETE connection, 지우기 409 = 조종·실행 중 문구, 담당 넘기기는 접힘', async () => {
    serve(signedIn(LEE, [RA], {
      'PATCH /robots/r-a': { status: 200, body: { ...RA, name: 'Go2-새' } },
      'DELETE /robots/r-a/connection': { status: 204 },
      'DELETE /robots/r-a': err(409, 'VERSION_CONFLICT', '실행·조종을 끝낸 뒤 해제하세요.'),
    }));
    await open('#/drive', true);
    await unfold('관리');
    const g = card('내 로봇 관리');
    expect(g.textContent).toContain(SERIAL);
    expect(g.querySelector('select')).toBeNull();
    expect(g.querySelector('[data-transfer]')).toBeNull();   // 폰 카드 관리(drive.tsx) · 운영자 = 담당 넘기기 없음(A9 · 서버 owner-candidates 403)
    setVal($<HTMLInputElement>('input[name="name"]', g)!, ' Go2-새 ');
    await submit(g.querySelector('form')!);
    expect(sent('PATCH', '/robots/r-a')[0].body).toEqual({ name: 'Go2-새' });
    await click(btn('연결 끊기', g));
    expect(card('확인').textContent).toContain('연결 키가 폐기되고 진행 중인 조종은 정지·잠금');
    expect(sent('DELETE', '/robots/r-a/connection')).toHaveLength(0);
    await click(btn('연결 끊기', card('확인')));
    expect(sent('DELETE', '/robots/r-a/connection')).toHaveLength(1);
    expect(g.textContent).toContain('연결을 끊었습니다');
    await click(btn('로봇 지우기', g));
    await click(btn('지우기', card('확인')));
    expect(g.querySelector('[role="alert"]')!.textContent).toBe(ROBOT_IN_USE);
  });
});

describe('PC 총괄 · 로봇 탭 대시보드(남 담당 실기 관리는 2 차) · 부품 → W1 u5', () => {
  board();
  const RB = robot('r-b', 'Go2-B', null, { robot_serial: '9-1', attention: ['OFFLINE'] });   // status 없어도(다시 로그인 등) 서버 OFFLINE 경보는 «연결 끊김» 그대로(#327 검토 P1 회귀)
  const RAX = { ...RA, field_approval_expires_at: inMin(20), attention: ['BATTERY_LOW'], battery: { soc: 12, updated_at: '2026-11-02T00:00:00Z' } };
  it('목록: 담당·연결·주의. 상세: 남 담당 실기는 기체번호 읽기 · 관리는 2 차 까닭 한 줄, 현장 확인 화면 없음 · 새 로봇 추가 · STOP 있음(11/28)', async () => {
    serve(signedIn(KIM, [RAX, RB]));
    await open('#/fleet', false);
    expect($('[aria-label="로봇 상세"]')).toBeNull();   // 총괄 상세는 행을 눌러 여는 서랍(#216)
    const list = card('로봇 목록').textContent!;
    expect(list).toMatch(/Go2-A.*이운영/);
    expect(list).not.toContain('현장 승인');
    expect(list).toContain('배터리 낮음');
    expect(list).toMatch(/Go2-B.*담당 없음.*▲ 연결 끊김/);
    await click([...card('로봇 목록').querySelectorAll('button')].find((b) => b.textContent!.includes('Go2-A')));
    const d = card('로봇 상세');
    expect(d.textContent).toContain(SERIAL);
    expect($('[data-field-check]')).toBeNull();
    expect($('[data-manage]')).not.toBeNull();   // 총괄 = 남 담당 실기도 관리(A9 · 서버 ROBOT_WRITE)
    expect($('[data-assign-owner]')).toBeNull();   // 담당 있는 실기는 지정 없음
    expect(d.querySelector('[data-admin-later]')).toBeNull();
    expect(btn('+ 새 로봇 추가')).not.toBeUndefined();   // 총괄도 붙임(11/28)
    expect($('[data-stop]')).not.toBeNull();   // 총괄도 실기 STOP(11/28)
  });

  it('담당 없는 실기만 «담당 지정»: 잠기지 않은 운영 관리자 → 확인 → PATCH {owner_user_id} 한 필드', async () => {
    serve(signedIn(KIM, [RA, RB], { 'PATCH /robots/r-b': { status: 200, body: { ...RB, owner: { id: 'o2', display_name: '박운영' } } } }));
    await open('#/fleet', false);
    await click([...card('로봇 목록').querySelectorAll('button')].find((b) => b.textContent!.includes('Go2-B')));
    const g = card('담당 지정');
    await click(g.querySelector('[data-pick-open]'));
    expect([...g.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['담당 없음', '이운영', '박운영']);
    expect(btn('담당 지정', g)!.disabled).toBe(true);
    await click(g.querySelector('[data-pick="o2"]'));
    await click(btn('담당 지정', g));
    expect(card('확인').textContent).toContain('Go2-B 담당을 박운영(으)로 지정할까요?');
    await click(btn('지정', card('확인')));
    expect(sent('PATCH', '/robots/r-b')[0].body).toEqual({ owner_user_id: 'o2' });
    expect(g.textContent).toContain('담당을 박운영(으)로 지정했습니다.');
  });
});

describe('PC 웹 운영 관리자', () => {
  it('내 실기 상세에 내 로봇 관리, 현장 확인 없음, 목록 위 «+ 새 로봇 추가» → 같은 추가 화면', async () => {
    serve(signedIn(LEE, [RA]));
    await open('#/fleet', false);
    expect($('[data-field-check]')).toBeNull();
    expect($('[aria-label="로봇 설정"]')).toBeNull();
    await seg('로봇 설정');
    expect($('[aria-label="로봇 설정"] [data-manage]')).not.toBeNull();   // 내 로봇 관리는 «로봇 설정» 창(시안 u4_5)
    expect($('[aria-label="로봇 설정"]')!.textContent).toContain(SERIAL);
    await seg('조종');   // 로봇 설정은 오른쪽 칸(팀장 20:03 · 16) · 닫기 대신 다른 탭
    expect($('[aria-label="로봇 설정"]')).toBeNull();
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음 → u2_1
    expect($('[data-u2]')!.dataset.u2).toBe('u2_1_scan');
    expect($('[aria-label="새 로봇 추가"]')).toBeNull();   // 옛 추가 창 0
    await click($('[data-u2-back]'));   // 시안 머리 「뒤로」 = 닫기
    expect($('[data-u2]')).toBeNull();
    expect($('[data-u4]')).not.toBeNull();
  });
});

describe('PC 자동 관문은 서버 목록의 연결·설정 판정을 따른다', () => {
  const reasons: NonNullable<RobotSummary['server_drive_blocked']> = ['SWITCH_OFF', 'NO_OWNER', 'NO_SERIAL', 'AGENT_OFFLINE'];
  const messages = ['서버에서 실기 조종이 꺼져 있습니다(관리자만 켤 수 있음)', '담당자가 없습니다',
    '로봇 기체번호가 등록되지 않았습니다', '로봇 쪽 노트북 프로그램이 연결되지 않았습니다'];
  it.each(reasons.map((reason, i) => [reason, messages[i]] as const))('%s 이유를 쉬운 말로 표시하고 조종 패널은 열지 않음', async (reason, message) => {
    // 이 화면에서 한 번도 허용된 적 없는 로봇(앞 시험이 r-a 를 허용 로봇으로 기억 — RB-PC-DRIVE-OFFLINE keepDrive, 새로 고침 전까지)
    serve(signedIn(LEE, [{ ...robot('r-gate', 'Go2-A', LEE, { robot_serial: SERIAL }), server_drive_blocked: [reason] }]));
    await open('#/fleet', false); online('r-gate'); await seg('점검');
    const step = card('조종 준비').querySelector('[data-step="3"]')!;
    expect(step.querySelector('[data-drive-block]')!.textContent).toBe(message);
    expect(step.textContent).not.toMatch(/serial|agent|lease|SLAM|SWITCH_OFF|NO_OWNER|NO_SERIAL|AGENT_OFFLINE/);
    await seg('조종'); expect(u4Drive().getAttribute('aria-disabled')).toBe('true');   // 점검 칸은 오른쪽 칸을 바꿔 그림 → 조종으로 돌아와 확인
    expect($('[data-u4-can]')).toBeNull();
  });
  it('연결 전에도 여러 이유를 각각 한 줄로 표시함', async () => {
    serve(signedIn(LEE, [{ ...RA, server_drive_blocked: reasons }]));
    await open('#/fleet', false); await seg('점검');
    const step = card('조종 준비').querySelector('[data-step="3"]')!;
    expect([...step.querySelectorAll('[data-drive-block]')].map((x) => x.textContent)).toEqual(messages);
    expect(step.querySelectorAll('br')).toHaveLength(3);
  });
  it.each([undefined, null, []])('이유가 %s 이면 기존 안내, 빈 목록만으로 조종을 허용하지 않음', async (blocked) => {
    serve(signedIn(LEE, [{ ...RA, server_drive_blocked: blocked }]));
    await open('#/fleet', false); online(); await seg('점검');
    expect(card('조종 준비').querySelector('[data-step="3"]')!.textContent).toContain('서버가 아직 조종을 허용하지 않았습니다');
    expect($('[data-drive-block]')).toBeNull();
    await seg('조종'); expect(u4Drive().getAttribute('aria-disabled')).toBe('true');   // 점검 칸은 오른쪽 칸을 바꿔 그림 → 조종으로 돌아와 확인
    expect($('[data-u4-can]')).toBeNull();
  });
  it.each<{ blocked: NonNullable<RobotSummary['server_drive_blocked']> }>([{ blocked: [] }, { blocked: ['SWITCH_OFF'] }])('서버 허용이면 이유 $blocked 와 무관하게 기존 패널 표시', async ({ blocked }) => {
    serve(signedIn(LEE, [{ ...RA, server_drive_allowed: true, server_drive_blocked: blocked }]));
    await open('#/fleet', false); online();
    expect($('[data-u4-can]')).not.toBeNull();   // 로봇 탭(시안 u4)에 조종이 붙음
    await seg('점검');                           // 점검 창 → 조종 준비 단계
    expect(card('조종 준비').querySelector('[data-step="3"]')!.classList.contains('done')).toBe(true);
    expect($('[data-drive-block]')).toBeNull();
  });
  it('허용되면 승인 API 없이 패널 표시, 목록 허용이 사라지면 패널 닫힘', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      serve(signedIn(LEE, [{ ...RA, server_drive_allowed: true }]));
      await open('#/fleet', false); online();
      expect($('[data-u4-can]')).not.toBeNull();
      routes['GET /robots'] = { status: 200, body: { items: [RA], next_cursor: null } };
      act(() => { vi.advanceTimersByTime(LIST_MS); });
      await flush();
      expect($('[data-u4-can]')).toBeNull();
      expect(calls.filter((c) => c.path.includes('field-approval'))).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe('PC 운영 관리자 실기 상세 — 11-11 시안 배치(연결 전·연결됨·끊김, 현장 승인 없음) · 부품 → W1 u5', () => {
  board();
  const title = () => card('로봇 연결 상태').querySelector('h3')!.textContent;
  const steps = () => [...card('조종 준비').querySelectorAll('[data-step]')].map((x) => x.classList.contains('done') ? 'done' : x.classList.contains('cur') ? 'cur' : 'todo');
  const drive = () => $<HTMLButtonElement>('[data-open-drive]')!;
  it('세 상태 문구·조종 준비 단계는 서버 값만, «조종 화면 열기»는 server_drive_allowed 일 때만 서버 경유 조종 화면을 연다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      serve(signedIn(LEE, [RA]));
      await open('#/fleet', false);
      act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null, latched: null })); });
      expect(title()).toBe('로봇 연결을 기다리고 있습니다');
      expect(steps()).toEqual(['done', 'cur', 'todo']);
      expect(drive().disabled).toBe(true);
      expect(drive().getAttribute('aria-describedby')).toBe('fl-step-drive');
      expect(box.textContent).not.toMatch(/현장 승인|현장 안전 확인|예시|가상/);
      online();
      expect(title()).toBe('로봇이 연결되었습니다');
      expect(steps()).toEqual(['done', 'done', 'cur']);
      expect(drive().disabled).toBe(true);   // 서버가 아직 허용 안 함(목록 server_drive_allowed=false) — 웹이 추측하지 않음
      expect($('[data-server-drive]')).toBeNull();
      routes['GET /robots'] = { status: 200, body: { items: [{ ...RA, connection: 'ONLINE', server_drive_allowed: true }], next_cursor: null } };
      act(() => { vi.advanceTimersByTime(LIST_MS); });
      await flush();
      // 허용되면 조종 준비 완료 · «조종 화면 열기» 켜짐(조종 화면 자체는 PC 로봇 탭 시안 u4 — robotu4drive 시험)
      expect(steps()).toEqual(['done', 'done', 'done']);
      expect(drive().disabled).toBe(false);
      expect($('[data-sd-full]')).toBeNull();
      const main = FakeWS.all.find((w) => w.url.endsWith('/ws'))!;   // 조종 화면이 영상 소켓을 열어 last 는 영상 소켓
      act(() => main.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null, latched: null })));
      expect(title()).toBe('로봇과의 연결이 끊겼습니다');
      expect(card('로봇 연결 상태').textContent).toContain('연결이 돌아와도 조종 입력을 자동으로 다시 보내지 않습니다');
      expect($('[data-lost-note]')!.textContent).toContain('아래 값은 마지막으로 받은 정보입니다');
      expect(card('로봇 상태').querySelector('[data-tele="battery"]')!.textContent).toBe('배터리80%마지막 수신값');
      expect(steps()).toEqual(['done', 'cur', 'todo']);   // 목록의 서버 허용 값이 남아 있어도 끊긴 동안 «조종 가능» 완료로 안 보임
      expect(card('조종 준비').textContent).toContain('재연결 필요');
      expect($('[data-stop]')).not.toBeNull();   // 머리줄 STOP 은 그대로
    } finally { vi.useRealTimers(); }
  });
  it('«로봇 설정»·«연결 방법»은 화면 위 창 — 머리줄 STOP 을 막지 않고, Esc·닫기로 닫으면 연 단추로 초점', async () => {
    serve(signedIn(LEE, [RA]));
    await open('#/fleet', false); online();
    const set = card('로봇 설정');
    expect(set.hidden).toBe(true);
    const opener = $<HTMLButtonElement>('[data-open-settings]')!;
    act(() => opener.focus());
    await click(opener);
    expect(set.hidden).toBe(false);
    expect(document.activeElement).toBe(set);
    expect(set.querySelector('[data-manage]')).not.toBeNull();   // 이름·연결 끊기·지우기 = 기존 내 로봇 관리 그대로
    expect(set.querySelector('[data-transfer]')).toBeNull();   // 운영자 로봇 설정 창(fleet.tsx) = 담당 넘기기 없음(A9)
    const stop = $<HTMLButtonElement>('[data-stop]')!;
    expect(stop.disabled).toBe(false); expect(stop.closest('[inert]')).toBeNull();
    act(() => { set.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(set.hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
    await click($('[data-open-guide]'));
    expect(card('로봇 연결 방법').hidden).toBe(false);
    expect(card('로봇 연결 방법').textContent).toContain(SERIAL);
    await click(btn('닫기', card('로봇 연결 방법')));
    expect(card('로봇 연결 방법').hidden).toBe(true);
  });
});

describe('r1 — 총괄 실기 상세에는 «배정» 없음(시뮬은 로봇 탭에 없음 — TAB-SPLIT) · 부품 → W1 u5', () => {
  board();
  it('실기 상세 «배정» 숨김, 시뮬 행은 목록에 없음', async () => {
    const SIM = robot('s-1', '창고 시뮬', LEE, { simulation: true });
    serve(signedIn(KIM, [RA, SIM]));
    await open('#/fleet', false);
    await click([...card('로봇 목록').querySelectorAll('button')].find((b) => b.textContent!.includes('Go2-A')));
    expect(card('로봇 상세').textContent).toContain('Go2-A');
    expect($('[aria-label="로봇 상세"] [data-assign-robot]')).toBeNull();
    expect(card('로봇 목록').textContent).not.toContain('창고 시뮬');
  });
});

describe('PC 총괄 — 담당 넘기기(A9 · 운영자 화면에는 없음)', () => {
  const CAND = 'GET /robots/r-a/owner-candidates';
  const cands = (items: { user_id: string; display_name: string }[]) => ({ status: 200, body: { items, next_cursor: null } });
  const transfer = () => $('[data-u4-settings] [data-transfer]') as HTMLElement;   // 총괄이 보는 남 담당 실기 설정 창(A9)
  const candidates = () => [...transfer().querySelectorAll<HTMLElement>('[role="option"]:not([data-pick=""])')];
  const pick = (name: string) => act(() => { candidates().find((option) => option.textContent === name)!.click(); });

  it('[48] 후보에 지금 담당자가 와도 목록에서 뺌(자기에게 넘기기 없음)', async () => {
    serve(signedIn(KIM, [RA], { [CAND]: cands([{ user_id: RA.owner!.id, display_name: RA.owner!.display_name }, { user_id: 'o2', display_name: '박운영' }]) }));
    await open('#/fleet', false); await seg('로봇 설정');
    await click(btn('담당 넘기기', transfer())!);
    expect(candidates().map((x) => x.textContent)).toEqual(['박운영']);
  });
  it('펼치면 후보 드롭다운 → 고르기 → 같은 화면 확인(포커스 이동·취소) → 넘기기 PATCH {owner_user_id} 한 번', async () => {
    let moved = false;
    serve(signedIn(KIM, [RA], {
      [CAND]: cands([{ user_id: 'o2', display_name: '박운영' }, { user_id: 'o4', display_name: '정운영' }]),
      'PATCH /robots/r-a': () => { moved = true; return { status: 200, body: { ...RA, owner: { id: 'o2', display_name: '박운영' } } }; },
      'GET /robots': () => ({ status: 200, body: { items: [moved ? { ...RA, owner: { id: 'o2', display_name: '박운영' } } : RA], next_cursor: null } }),
    }));
    await open('#/fleet', false); await seg('로봇 설정');
    expect(sent('GET', '/robots/r-a/owner-candidates?limit=100')).toHaveLength(0);   // 펼치기 전엔 부르지 않음
    const open1 = btn('담당 넘기기', transfer())!;
    expect(open1.getAttribute('aria-expanded')).toBe('false');
    await click(open1);
    expect(open1.getAttribute('aria-expanded')).toBe('true');
    expect(sent('GET', '/robots/r-a/owner-candidates?limit=100')).toHaveLength(1);
    expect(candidates().map((x) => x.textContent)).toEqual(['박운영', '정운영']);
    expect(transfer().querySelector('legend')!.textContent).toBe('넘겨받을 운영 관리자');
    expect(btn('넘기기…', transfer())!.disabled).toBe(true);
    pick('박운영'); await flush();
    await click(btn('넘기기…', transfer()));
    const ask = card('담당 넘기기 확인');
    expect(document.activeElement).toBe(ask);
    expect(ask.textContent).toContain('Go2-A 담당을 박운영(으)로 넘길까요?');
    expect(ask.textContent).toContain('넘기면 이 로봇의 폰 출입증과 조종권이 회수되고 로봇은 정지·잠금됩니다. 조종·배정은 새 담당만 할 수 있습니다');
    await click(btn('취소', ask));
    expect($('[aria-label="담당 넘기기 확인"]')).toBeNull();
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(0);
    await click(btn('넘기기…', transfer()));
    const go = btn('넘기기', card('담당 넘기기 확인'))!;
    const before = sent('GET', '/robots?scope=all&limit=100').length;
    act(() => { go.click(); go.click(); });   // 같은 틱 두 번 누름
    await flush();
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(1);
    expect(sent('PATCH', '/robots/r-a')[0].body).toEqual({ owner_user_id: 'o2' });
    expect(sent('GET', '/robots?scope=all&limit=100').length).toBeGreaterThan(before);   // refresh
    expect($('[data-u4-owner]')!.textContent).toContain('박운영');   // 새 담당. 총괄 화면이라 넘기기는 그대로 남음(A9)
    expect($('[data-transfer]')).not.toBeNull();
  });

  it('후보가 많아도(20명) 목록은 칸 안 상자에서 스크롤(아래로 쏟아지지 않음 · 팀장 20:03 · 16) · 로봇 설정 오른쪽 칸 안에서 · 고르고 넘기기는 그대로', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ user_id: `o${i + 10}`, display_name: `운영${i + 1}` }));
    serve(signedIn(KIM, [RA], { [CAND]: cands(many), 'PATCH /robots/r-a': { status: 200, body: { ...RA, owner: { id: 'o12', display_name: '운영3' } } } }));
    await open('#/fleet', false); await seg('로봇 설정');
    expect(transfer().closest('[data-u4-tab="settings"]')!.closest('.right')).not.toBeNull();
    await click(btn('담당 넘기기', transfer()));
    const lst = transfer().querySelector<HTMLElement>('[data-transfer-list]')!;
    expect(candidates()).toHaveLength(20);
    expect(lst.querySelector('[role="listbox"].pick-list')).not.toBeNull();
    expect(btn('넘기기…', transfer())!.closest('[data-transfer-list]')).toBeNull();   // 넘기기 단추는 스크롤 상자 밖(늘 보임)
    pick('운영3'); await flush();
    await click(btn('넘기기…', transfer()));
    await click(btn('넘기기', card('담당 넘기기 확인')));
    expect(sent('PATCH', '/robots/r-a').map((c) => c.body)).toEqual([{ owner_user_id: 'o12' }]);
  });
  it('[A20 · reviewer b89d7c74 낮음] 담당 넘기기는 「담당」 줄 바로 아래(삭제 단추 밑이 아님) · 「담당자 바꾸기」 줄은 Enter 로도 펼침', async () => {
    serve(signedIn(KIM, [RA], { [CAND]: cands([{ user_id: 'o2', display_name: '박운영' }]) }));
    await open('#/fleet', false); await seg('로봇 설정');
    const row = $('[data-u4-owner]')!, at = transfer().closest('[data-u4-transfer-row]')!;
    expect(at).not.toBeNull();
    expect(at.previousElementSibling?.previousElementSibling).toBe(row);   // 담당 줄(이름칸 · 값칸) 바로 다음 칸
    expect(at.compareDocumentPosition($('[data-u4-delete]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 변이 46d37007 P8 · 09115b96 U1: 이 칸에서는 펼침이 「담당」 줄 몫 · 넘기기 단추 줄은 인라인 display none(hidden 속성은 .fh-row display 에 짐)
    expect(btn('담당 넘기기', at)!.closest<HTMLElement>('.fh-row')!.style.display).toBe('none');
    act(() => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await flush();
    expect(sent('GET', '/robots/r-a/owner-candidates?limit=100')).toHaveLength(1);
    expect(candidates()).toHaveLength(1);
  });
  it('후보 0명 = 안내, 목록 실패 = 서버 문구 + 다시 불러오기, 넘기기 실패 = 서버 문구 그대로', async () => {
    let list: Reply = cands([]);
    serve(signedIn(KIM, [RA], {
      [CAND]: () => list,
      'PATCH /robots/r-a': err(409, 'VERSION_CONFLICT', '조종 중인 로봇은 담당을 넘길 수 없습니다.'),
    }));
    await open('#/fleet', false); await seg('로봇 설정');
    await click(btn('담당 넘기기', transfer()));
    expect(transfer().textContent).toContain('넘길 수 있는 운영 관리자가 없습니다');
    expect(transfer().querySelector('input[type="radio"]')).toBeNull();
    await click(btn('담당 넘기기', transfer()));   // 접기
    list = err(403, 'NOT_ROBOT_OWNER', '담당 로봇만 바꿀 수 있습니다.');
    await click(btn('담당 넘기기', transfer()));
    expect(transfer().querySelector('[role="alert"]')!.textContent).toBe('넘길 수 있는 운영 관리자 목록을 받지 못했습니다. 담당 로봇만 바꿀 수 있습니다.');
    list = cands([{ user_id: 'o2', display_name: '박운영' }]);
    await click(btn('다시 불러오기', transfer()));
    expect(transfer().querySelector('[role="alert"]')).toBeNull();
    pick('박운영'); await flush();
    await click(btn('넘기기…', transfer()));
    await click(btn('넘기기', card('담당 넘기기 확인')));
    expect(transfer().querySelector('[role="alert"]')!.textContent).toBe('조종 중인 로봇은 담당을 넘길 수 없습니다.');   // robotFail 의 지우기 문구로 바꾸지 않음
    expect(btn('넘기기', card('담당 넘기기 확인'))!.disabled).toBe(false);   // 다시 누를 수 있음
  });

  it('넘기기 응답 대기 중 내 로봇 A→B→A 로 다시 들어와도 «넘기는 중» 잠금 — 같은 로봇 두 번째 PATCH 0, 끝나면 풀림', async () => {
    const RB = robot('r-b', 'Go2-B', LEE);
    let answer = (_: Reply) => {};
    serve(signedIn(KIM, [RA, RB], {
      [CAND]: cands([{ user_id: 'o2', display_name: '박운영' }, { user_id: 'o4', display_name: '정운영' }]),
      'PATCH /robots/r-a': () => new Promise<Reply>((res) => { answer = res; }),
    }));
    await open('#/fleet', false);
    const pickRobot = async (n: string) => { await click($(`.u4 .rail .rcard[data-r="${n}"]`)); await seg('로봇 설정'); };   // 다른 로봇 = 조종 화면이 새로 그려져 창이 닫힘
    await pickRobot('Go2-A');
    await click(btn('담당 넘기기', transfer()));
    pick('박운영'); await flush();
    await click(btn('넘기기…', transfer()));
    await click(btn('넘기기', card('담당 넘기기 확인')));
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(1);
    await pickRobot('Go2-B');
    expect($('[data-robot-head]')!.textContent).toContain('Go2-B');
    expect($('[data-transferring]')).toBeNull();   // 다른 로봇은 잠그지 않음
    expect(btn('담당 넘기기', transfer())!.disabled).toBe(false);
    await pickRobot('Go2-A');
    expect($('[data-transferring]')!.textContent).toBe('담당을 넘기는 중…');
    expect(btn('담당 넘기기', transfer())!.disabled).toBe(true);
    act(() => btn('담당 넘기기', transfer())!.click()); await flush();   // 꺼진 단추 — 아무 일 없음
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(1);
    answer({ status: 409, body: { error: { code: 'VERSION_CONFLICT', message: '조종 중인 로봇은 담당을 넘길 수 없습니다.', detail: {} } } }); await flush();
    expect($('[data-transferring]')).toBeNull();
    expect(btn('담당 넘기기', transfer())!.disabled).toBe(false);
    await click(btn('담당 넘기기', transfer()));
    pick('정운영'); await flush();
    await click(btn('넘기기…', transfer()));
    await click(btn('넘기기', card('담당 넘기기 확인')));
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(2);   // 앞 요청이 끝난 뒤엔 다시 넘길 수 있음
    answer({ status: 409, body: { error: { code: 'VERSION_CONFLICT', message: '-', detail: {} } } }); await flush();
  });

  it('쉬는 시뮬 자리 담당 넘기기 409 SIM_ROBOT_IDLE = 한국어 한 줄 · 그 밖 409 는 서버 글 그대로', async () => {
    const SIM = robot('s-1', '창고 시뮬', LEE, { simulation: true });
    serve(signedIn(KIM, [SIM], {
      'GET /robots/s-1/owner-candidates': cands([{ user_id: 'o2', display_name: '박운영' }]),
      'PATCH /robots/s-1': err(409, 'SIM_ROBOT_IDLE', 'simulation slot is idle'),
    }));
    await open('#/fleet', false);
    await click($('.u4 .rail .rcard[data-r="창고 시뮬"]')); await seg('로봇 설정');
    const tr = () => $('[data-u4-settings] [data-transfer]') as HTMLElement;
    await click(btn('담당 넘기기', tr()));
    act(() => { tr().querySelector<HTMLElement>('[role="option"]:not([data-pick=""])')!.click(); }); await flush();
    await click(btn('넘기기…', tr())); await click(btn('넘기기', card('담당 넘기기 확인')));
    expect(sent('PATCH', '/robots/s-1')[0].body).toEqual({ owner_user_id: 'o2' });
    expect(tr().textContent).toContain(ROBOT_409.SIM_ROBOT_IDLE);
    expect(tr().textContent).not.toContain('simulation slot is idle');
  });
  it('데모 표시 409 DEMO_REQUIRES_SIMULATION = 한국어 한 줄 · 영어 글도 있음', () => {
    const t = robotFail({ status: 409, code: 'DEMO_REQUIRES_SIMULATION', message: 'demo requires simulation' });
    expect(t).toBe('데모 표시는 시뮬 로봇에만 켤 수 있습니다. 실기는 데모로 바꿀 수 없습니다.');
    expect(en(t)).not.toBeNull();
    expect(en(ROBOT_409.SIM_ROBOT_IDLE)).not.toBeNull();
  });
  it('담당 넘기기는 총괄만(A9): 운영자는 내 시뮬 · 내 실기 · 남의 실기 모두 없음 · 총괄은 남 담당 실기에 있음', async () => {
    const SIM = robot('s-1', '창고 시뮬', LEE, { simulation: true }), RP = robot('r-p', 'Go2-P', PARK);
    serve(signedIn(LEE, [SIM, RP, RA]));
    await open('#/fleet', false);
    for (const n of ['창고 시뮬', 'Go2-P', 'Go2-A']) {
      const row = $(`.u4 .rail .rcard[data-r="${n}"]`);
      if (row) { await click(row); await seg('로봇 설정'); }
      expect($('[data-transfer]')).toBeNull();
      expect(btn('담당 넘기기')).toBeUndefined();
    }
    act(() => root?.unmount()); box.remove();
    serve(signedIn(KIM, [RA]));
    await open('#/fleet', false);
    await click($('.u4 .rail .rcard[data-r="Go2-A"]')); await seg('로봇 설정');
    expect($('[data-robot-head]')!.textContent).toContain('Go2-A');
    expect($('[aria-label="로봇 설정"] [data-admin-later]')).toBeNull();   // 옛 「2 차」 까닭 줄 없음
    expect($('[data-transfer]')).not.toBeNull();
    expect(btn('담당 넘기기')).not.toBeUndefined();
    expect(calls.some((c) => c.path.includes('owner-candidates'))).toBe(false);   // 펼치기 전엔 부르지 않음
  });
});

describe('새 로봇 추가 — 설치 파일 받기(RB-INSTALL-DL-WEB)', () => {
  const LINUX = { platform: 'linux', available: true, version: '0.3.0', size: 12_897_485, sha256: 'a'.repeat(64), built_at: '2026-11-12T00:00:00Z', commit: 'c'.repeat(40), filename: 'foothold-robot_0.3.0_amd64.deb' };
  const WIN = { platform: 'windows', available: false, reason: 'not_supported_yet' };
  const info = (...items: unknown[]): Reply => ({ status: 200, body: { items } });
  const ua = (s: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(s);
  const UBUNTU = 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64) Chrome/130', WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130';
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-installer] [data-os]')];
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('PC Ubuntu: 내 운영체제 줄 위·강조, 받기 = 로그인 쿠키 링크(크기 MB), 윈도우 준비 중, 받은 뒤 세 줄, 개발자 용어 없음', async () => {
    ua(UBUNTU);
    serve(signedIn(LEE, [RA], { 'GET /robot-installer/info': info(WIN, LINUX) }));
    await open('#/fleet', false);
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    const box2 = $('[data-installer]')!;
    expect(box2.closest('[data-u2="u2_1_scan"]')).not.toBeNull();   // 시안 u2_1 의 QR 자리(offer 전)
    expect(box2.textContent).toContain('노트북에 연결 프로그램이 없나요?');
    expect(rows().map((r) => r.dataset.os)).toEqual(['linux', 'windows']);
    expect(rows()[0].dataset.mine).toBe('true');
    expect(rows()[0].textContent).toContain('Ubuntu 노트북 (이 노트북)');
    const a = $<HTMLAnchorElement>('[data-os="linux"] a')!;
    expect(a.getAttribute('href')).toBe('/api/v1/robot-installer/linux');
    expect(a.getAttribute('download')).toBe('foothold-robot_0.3.0_amd64.deb');
    expect(a.textContent).toBe('받기 (12.3 MB)');
    expect($('[data-os="windows"] a')).toBeNull();
    expect($('[data-os="windows"]')!.textContent).toContain('준비 중입니다');
    expect([...box2.querySelectorAll('[data-installer-steps] li')].map((l) => l.textContent)).toEqual(['받은 파일을 더블클릭해 설치', '랜선을 로봇에 꽂기', '노트북 화면의 6 자리 코드를 오른쪽 칸에 넣기']);
    expect(box2.textContent).not.toMatch(/sha|commit|platform|deb|0\.3\.0/i);
    expect($('[data-installer-phone]')).toBeNull();
    // 시안 u2_1: 왼쪽 = 설치(QR 자리) · 오른쪽 = 6 자리 코드 칸(주 동작)
    expect($('[data-u2="u2_1_scan"] [data-u2-digits]')).not.toBeNull();
    expect($('[data-u2="u2_1_scan"] [data-pair-code]')).not.toBeNull();
    expect($('[data-agent-open] a')!.getAttribute('href')).toBe('foothold-robot://open');   // 노트북 연결 프로그램 열기(PC 만)
    expect($('[data-agent-open] a')!.textContent).toBe('노트북 연결 프로그램 열기');
  });

  it('윈도우 브라우저: 윈도우 줄이 위·강조, 받을 수 있으면 «PC 보호 → 추가 정보 → 실행» 안내', async () => {
    ua(WINDOWS);
    serve(signedIn(LEE, [RA], { 'GET /robot-installer/info': info(LINUX, { ...LINUX, platform: 'windows', filename: 'foothold-robot-setup.exe' }) }));
    await open('#/fleet', false);
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    expect(rows().map((r) => r.dataset.os)).toEqual(['windows', 'linux']);
    expect(rows()[0].dataset.mine).toBe('true');
    expect(rows()[1].dataset.mine).toBeUndefined();
    expect(rows()[0].textContent).toContain('「Windows의 PC 보호」 가 뜨면 「추가 정보 → 실행」');
  });

  it('만드는 중: «만드는 중… 잠시 뒤 다시», 10초마다 다시 묻다가 준비되면 받기, 닫으면 멈춤 / 없는 이유는 쉬운 말', async () => {
    ua(UBUNTU);
    let now: Reply = info({ platform: 'linux', available: false, reason: 'building' }, { ...WIN, reason: 'build_tools_missing' });
    serve(signedIn(LEE, [RA], { 'GET /robot-installer/info': () => now }));
    vi.useFakeTimers({ shouldAdvanceTime: true });   // 10초 다시 묻기 타이머가 가짜 시계에 걸리게 — flush 의 0ms 는 실제 시간으로 흐름
    await open('#/fleet', false);
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    expect($('[data-os="linux"]')!.textContent).toContain('만드는 중 · 잠시 뒤 다시');
    expect($('[data-os="windows"]')!.textContent).toContain('이 서버에서는 설치 파일을 만들 수 없습니다');
    expect(sent('GET', '/robot-installer/info')).toHaveLength(1);
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 10; i++) await Promise.resolve(); });
    await wait(9_000);
    expect(sent('GET', '/robot-installer/info')).toHaveLength(1);
    await wait(1_000);
    expect(sent('GET', '/robot-installer/info')).toHaveLength(2);
    now = info(LINUX, WIN);
    await wait(10_000);
    expect(sent('GET', '/robot-installer/info')).toHaveLength(3);
    expect($('[data-os="linux"] a')!.textContent).toBe('받기 (12.3 MB)');
    await wait(30_000);
    expect(sent('GET', '/robot-installer/info')).toHaveLength(3);   // 준비됨 → 더 묻지 않음
    // 다시 만드는 중으로 열었다가 닫으면 멈춤
    now = info({ platform: 'linux', available: false, reason: 'not_built' }, WIN);
    act(() => $('[data-u2-back]')!.click()); await wait(0);
    act(() => $('[data-u4-add]')!.click()); await wait(0); act(() => $('[data-u4-next]')!.click()); await wait(0);
    expect(sent('GET', '/robot-installer/info')).toHaveLength(4);
    act(() => $('[data-u2-back]')!.click()); await wait(0);
    await wait(30_000);
    expect(sent('GET', '/robot-installer/info')).toHaveLength(4);
  });

  it('응답 대기 중 닫으면 그 조회를 끊는다(다시 열어도 옛·새 요청이 겹치지 않음), 조회에 제한시간', async () => {
    ua(UBUNTU);
    serve(signedIn(LEE, [RA]));
    const fake = globalThis.fetch, sigs: AbortSignal[] = [];
    vi.stubGlobal('fetch', (u: string, i: RequestInit = {}) => {   // 설치 정보는 답 없이 대기 — 끊으면(abort) 실제 fetch 처럼 거절
      if (!u.includes('robot-installer')) return fake(u, i);
      sigs.push(i.signal!);
      return new Promise((_, no) => i.signal!.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))));
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open('#/fleet', false);
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    expect(sigs).toHaveLength(1);
    await click($('[data-u2-back]'));
    expect(sigs[0].aborted).toBe(true);   // 닫으면 끊김
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    expect(sigs).toHaveLength(2);
    expect(sigs[1].aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(sigs[1].aborted).toBe(true);   // 제한시간
    expect($('[data-installer-fail]')!.textContent).toContain('설치 파일 정보를 받지 못했습니다');
    expect($<HTMLInputElement>('[data-pair-code]')!.disabled).toBe(false);
  });

  it('정보 실패(403·네트워크)는 카드 안 한 줄, 6자리 코드 입력·claim 은 그대로', async () => {
    ua(UBUNTU);
    serve(signedIn(LEE, [RA], {
      'GET /robot-installer/info': err(403, 'FORBIDDEN', '권한이 없습니다.'),
      'POST /pairing/claim': { status: 200, body: { pairing_id: 'p1', robot_serial: SERIAL, expires_at: inMin(9) } },
    }));
    await open('#/fleet', false);
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    expect($('[data-installer-fail]')!.textContent).toBe('설치 파일 정보를 받지 못했습니다. 권한이 없습니다.');
    expect(rows()).toHaveLength(0);
    expect($('[data-u2] [role="alert"]')).toBeNull();
    setVal($<HTMLInputElement>('[data-pair-code]')!, '123456');   // 여섯째 숫자에서 바로 claim
    await flush();
    expect($('[data-u2]')!.dataset.u2).toBe('u2_2_confirm');
    expect($('[data-installer]')).toBeNull();   // 이름 단계엔 카드 없음
  });

  it('네트워크 실패도 한 줄', async () => {
    ua(UBUNTU);
    serve(signedIn(LEE, [RA]));
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (u: string, i?: RequestInit) => (u.includes('robot-installer') ? Promise.reject(new TypeError('x')) : real(u, i)));
    await open('#/fleet', false);
    await click($('[data-u4-add]')); await click($('[data-u4-next]'));   // 시안 u4_6: 실제 고르고 다음
    expect($('[data-installer-fail]')!.textContent).toContain('서버에 연결하지 못했습니다');
    expect($<HTMLInputElement>('[data-pair-code]')!.disabled).toBe(false);
  });

  it('폰: 노트북 브라우저에서 받으라는 안내, 받기 링크는 작게', async () => {
    ua(UBUNTU);
    serve(signedIn(LEE, [], { 'GET /robot-installer/info': info(LINUX, WIN) }));
    await open('#/drive', true);
    await startPair();
    expect($('[data-installer-phone]')!.textContent).toBe('노트북 브라우저에서 이 사이트에 로그인해 «+ 로봇 연결하기 → 새 로봇 추가» 에서 받으세요.');
    expect($<HTMLAnchorElement>('[data-os="linux"] a')!.className).toBe('lbl');
  });
});
