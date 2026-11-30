import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { ROBOTS, USERS, phoneList, type Robot } from './fixtures';
import { fleetNames, fleetRow } from './fleetRow';
import { PC_BOTTOM, PC_TABS, PHONE_SHEETS, PHONE_TABS, labelOf, tabFromHash, tabsFor } from '../menu';
import { FakeWS, state } from './fakeWs';
import { ACTS } from '../robotact';
import SIM_MAPS from '../../../../mobile/sim/maps.json';
// 옛 PC 관제 부품(관제 요약 · 상세 서랍 · 연결 상태 · 조종 준비) 시험: PC 로봇 탭은 시안 u4 라 부품을 앱 맥락 안에 직접 그린다 → W1 u5
beforeEach(() => { pcBoard.on = true; });
afterEach(() => { pcBoard.on = false; });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
// matchMedia 모의: 폭 변경 이벤트까지 흉내(resize(true/false) 로 768px 경계를 넘김)
let isPhone = false, listeners = new Set<() => void>();
/** robots = 서버 /robots 응답(기본 = 가짜 3대 전부 — 실서버는 운영자에게 scope=mine 으로 내 로봇만, ADR-003 결정 2) */
function mount(phone: boolean, user = 'u-kim', hash = '', robots: Robot[] = ROBOTS) {
  isPhone = phone; listeners = new Set();
  window.matchMedia = ((q: string) => ({ get matches() { return isPhone; }, media: q,
    addEventListener(_e: string, f: () => void) { listeners.add(f); }, removeEventListener(_e: string, f: () => void) { listeners.delete(f); } })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
  if (phone && hash === '#/drive') phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
}
/** 실시간 연결을 열고 목록 값과 같은 첫 state 를 보냄(서버는 에이전트 없는 로봇도 OFFLINE state 를 보낸다) */
const feed = (robots: Robot[] = ROBOTS) => act(() => {
  FakeWS.last.open();
  for (const r of robots) FakeWS.last.recv(r.online ? state(r.id, { status: r.status, battery: r.battery == null ? null : { soc: r.battery, updated_at: '' } })
    : state(r.id, { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null }));
});
const resize = (phone: boolean) => act(() => { isPhone = phone; listeners.forEach((f) => f()); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); localStorage.clear(); });

const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s)!;
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
/** 메뉴에 보이는 탭(결재 탭은 10-27 숨김 — 주소로는 열림) */
const shown = () => tabsFor(false).filter((t) => !t.hidden);
const navLabels = () => $$('[aria-label="주 메뉴"] [data-href]').map((a) => a.textContent);   // PC 시안 머리줄 .tabs (글만)
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const robotRow = (name: string) => fleetRow(box, name);
/** 다른 사람으로 로그인한 것처럼 같은 틀을 다시 그림(가짜 역할 전환 고르개는 없앰 — 역할은 서버 /me) */
const pickUser = (id: string) => act(() => { root!.render(<App user={USERS.find((u) => u.id === id)} robots={ROBOTS} />); });
const remount = (phone: boolean, user: string, hash: string) => { act(() => root?.unmount()); box.remove(); mount(phone, user, hash); };
/** 폰 화면 전부: 로봇 연결, 내 첫 로봇 조종 화면, 그 화면의 시트 4개, 기록 */
// 총괄(김OO)은 실기 조종 화면이 없다(10-25) — 로봇 연결·기록만
const PHONE_FIRST: Record<string, string> = { 'u-lee': 'r3', 'u-park': 'r7' };
function eachPhoneScreen(user: string, f: (where: string) => void) {
  for (const h of ['#/drive', ...(PHONE_FIRST[user] ? [`#/drive/${PHONE_FIRST[user]}`] : []), '#/history']) {
    remount(true, user, h); f(h);
    if (h === '#/drive') continue;
    if (h === '#/history') continue;
    for (const s of PHONE_SHEETS) { click($$('[aria-label="조종 메뉴"] button').find((b) => b.textContent === s.label)!); f(`${h} 시트 ${s.label}`); }
  }
}
const cardNames = () => $$('.dv-card b').map((b) => b.textContent);

describe('메뉴 정의(한 곳)', () => {
  it('PC 메뉴 6개 관제·로봇·지도·임무·기록·설정(U0-01: 실기 조종 탭 없음, 시뮬·결재 탭 숨김), 폰은 조종·기록 화면 + 시트 3개', () => {
    expect([...PC_TABS, PC_BOTTOM].filter((t) => !t.hidden).map((t) => labelOf(t, 'ORG_ADMIN'))).toEqual(['관제', '로봇', '지도', '임무', '기록', '설정']);
    expect(tabFromHash('#/sim', false)).toBe('sim');   // 시뮬 탭은 메뉴에서만 숨김, 주소로는 그대로
    expect(tabFromHash('#/approval', false)).toBe('approval');   // 옛 결재·알림 링크는 주소로 그대로
    expect(PHONE_TABS.map((t) => labelOf(t, 'OPERATOR'))).toEqual(['조종', '기록']);
    expect(PHONE_SHEETS.map((t) => t.label)).toEqual(['시나리오', '지도·목표', '정책']);   // 「자세」 는 조종 화면 동작 일곱이 대신
  });
  it('운영자는 결재 탭 이름이 «내 요청»', () => {
    expect(labelOf(PC_TABS.find((t) => t.id === 'approval')!, 'OPERATOR')).toBe('내 요청');
  });
  it('주소의 탭이 이 틀에 없으면 첫 탭(PC 첫 화면 = 관제, 옛 #/drive → 로봇, 옛 #/mission → 임무 탭)', () => {
    expect(tabFromHash('#/map', false)).toBe('map');
    expect(tabFromHash('#/map', true)).toBe('drive');
    expect(tabFromHash('', false)).toBe('control');
    expect(tabFromHash('#/nope', false)).toBe('control');
    expect(tabFromHash('#/missions', false)).toBe('missions');   // 임무 탭(W2)
    expect(tabFromHash('#/mission', false)).toBe('missions');   // 옛 시나리오 주소도 임무 탭
    expect(tabFromHash('#/control', true)).toBe('drive');
    expect(tabFromHash('#/drive', false)).toBe('fleet');
    expect(tabFromHash('#/drive/r7', false)).toBe('fleet');
  });
});

describe('탭 전환', () => {
  it('PC: 메뉴를 누르면 제목·본문·현재 표시가 그 탭으로', () => {
    mount(false);
    expect(navLabels()).toEqual(['관제', '로봇', '지도', '임무', '기록', '설정']);
    expect($('h1').textContent).toBe('관제');   // PC 첫 화면(U5-02)
    expect($('[aria-label="주 메뉴"] [data-href="#/drive"]')).toBeNull();
    expect($('[aria-label="주 메뉴"] [data-href="#/approval"]')).toBeNull();
    expect($('[aria-label="주 메뉴"] [data-href="#/sim"]')).toBeNull();
    for (const t of shown()) {
      click($(`[aria-label="주 메뉴"] [data-href="#/${t.id}"]`));
      const to = t;   // 임무 = 임무 탭(W2)
      const l = labelOf(to, 'ORG_ADMIN');
      expect($('h1').textContent).toBe(l);
      expect($('main').getAttribute('aria-label')).toBe(l);
      expect($$('[aria-label="주 메뉴"] [aria-current="page"]').map((a) => a.getAttribute('data-href'))).toEqual([`#/${to.id}`]);
    }
  });
  for (const h of ['#/drive', '#/drive/r7']) it(`PC 옛 주소 ${h} → 로봇 탭(조종 화면 없음)`, () => {
    mount(false, 'u-kim', h);
    expect($('h1').textContent).toBe('로봇');
    expect(location.hash).toBe('#/fleet');
    expect($('[aria-label="조종"]')).toBeNull();
    expect($('[aria-label="주 메뉴"] [aria-current="page"]').getAttribute('data-href')).toBe('#/fleet');
  });
  it('PC 로봇 목록: 행마다 «마지막 수신» 시각, 상세에 조종 단추 없음', () => {
    mount(false, 'u-kim', '#/fleet'); feed();
    expect($$('[aria-label="로봇 목록"] [data-seen]').map((e) => e.textContent)).toEqual(expect.arrayContaining(['마지막 수신 13:40:05']));
    expect($$('[aria-label="로봇 목록"] [data-seen]')).toHaveLength(3);
    expect($$('main button').filter((b) => /조종/.test(b.textContent!))).toEqual([]);
  });
  it('폰 브라우저: 아래 탭 줄 없음, 처음은 내 로봇 화면(W78) · 메뉴 «로봇 연결»(내 로봇 + MuJoCo «시뮬 열기» 만 · 같은 출처 /sim/, from=web)', () => {
    mount(true, 'u-lee');
    expect($('nav')).toBeNull();
    expect(location.hash).toBe('#/drive/r3');   // 폰 첫 화면 = 내 로봇 화면(W78 · 옛: 로봇 연결)
    expect($('[data-u1d]')).not.toBeNull();
    phoneList(box);
    expect($('nav')).toBeNull();
    expect($('main').getAttribute('aria-label')).toBe('로봇 연결');
    expect(cardNames()).toEqual(['Go2-3', 'Go2-1']);
    const card = $('[aria-label="시뮬"]');
    expect($('[aria-label="시뮬 로봇 띄우기"]')).toBeNull();
    expect(card.querySelector('[data-sim-engine]')).toBeNull();   // 폰은 고르는 칸 없음(10-29)
    expect([...card.querySelectorAll('button')].filter((b) => b.textContent === '띄우기')).toEqual([]);
    expect($<HTMLAnchorElement>('[data-sim-app]').getAttribute('href')).toBe('/sim/index.html?from=web&map=warehouse');
  });
  it('폰 앱(UA FootholdApp/): Gazebo 띄우기 대신 «시뮬 열기» → 앱 번들 시뮬(서버 화면에서 왔다고 표시)', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) Chrome/140 Mobile Safari/537.36 FootholdApp/1.2.1-dev');
    mount(true, 'u-lee');
    phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
    expect($('[aria-label="시뮬 로봇 띄우기"]')).toBeNull();
    const card = $('[aria-label="시뮬(앱 안)"]'), open = $<HTMLAnchorElement>('[data-sim-app]');
    expect(card.querySelector('h2')!.textContent).toBe('시뮬(앱 안)');
    expect(open.textContent).toBe('시뮬 열기');
    expect(open.getAttribute('href')).toBe('https://localhost/sim/index.html?from=server&map=warehouse');
    expect(card.textContent).toContain('폰 안에서 도는 시뮬, 서버 필요 없음');
    expect([...card.querySelectorAll('button')].filter((b) => b.textContent === '띄우기')).toEqual([]);
    expect(card.querySelector('[aria-label="월드 목록"]')).toBeNull();
    expect(cardNames()).toEqual(['Go2-3', 'Go2-1']);   // 내 로봇 목록은 그대로
  });
  it.each(['factory-zone-f1', 'factory-zone-f2'])('옛 공장 저장값 %s 는 한 월드로 이동', (old) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) FootholdApp/1.2.2-dev');
    localStorage.setItem('fh.simMap', old);
    mount(true, 'u-lee');
    phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
    expect($('[data-sim-card][aria-pressed="true"]').dataset.simCard).toBe('factory-zone');
    expect($<HTMLAnchorElement>('[data-sim-app]').getAttribute('href')).toBe('https://localhost/sim/index.html?from=server&map=factory-zone&floor=f1');   // 옛 f2 값이어도 첫 층
    expect($('[data-sim-top] image').getAttribute('href')).toContain('/factory-zone/top-f1.png');
  });
  it('폰 앱 시뮬 지도(11-03 카드): 카드 = mobile/sim/maps.json, 고른 지도의 위에서 본 사진, 열기 주소에 ?map=, 기억(없는 값·저장 실패면 첫 지도)', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) FootholdApp/1.2.2-dev');
    localStorage.setItem('fh.simMap', 'nope');
    mount(true, 'u-lee');
    phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
    const cards = $$('[data-sim-card]');
    expect(cards.map((c) => [c.dataset.simCard, c.textContent])).toEqual(SIM_MAPS.map((m) => [m.id, m.name]));
    expect($('[data-sim-card][aria-pressed="true"]').dataset.simCard).toBe('warehouse');
    expect($('[data-sim-top] image').getAttribute('href')).toMatch(/mobile\/sim\/assets\/warehouse\/top\.png/);
    expect($('[data-sim-top]').getAttribute('aria-label')).toBe('창고 위에서 본 모습 · 눌러 시작 위치 고르기');
    click(cards[0]);
    expect(localStorage.getItem('fh.simMap')).toBe('warehouse');
    expect($<HTMLAnchorElement>('[data-sim-app]').getAttribute('href')).toBe('https://localhost/sim/index.html?from=server&map=warehouse');
    act(() => root?.unmount()); root = null; box.remove();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('막힘'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('막힘'); });
    mount(true, 'u-lee');
    phoneList(box);
    expect($('[data-sim-card][aria-pressed="true"]').dataset.simCard).toBe('warehouse');
    click($('[data-sim-card="element-course"]'));
    expect($('[data-sim-card][aria-pressed="true"]').dataset.simCard).toBe('element-course');
    expect($('[data-sim-app]')).not.toBeNull();
  });
});

describe('역할 전환', () => {
  it('운영자로 바꿔도 결재·«내 요청» 탭은 메뉴에 없고 남의 로봇은 보는 중, 폰에는 내 로봇만', () => {
    mount(false, 'u-kim', '#/fleet'); feed();
    pickUser('u-lee');
    expect(navLabels()).not.toContain('내 요청');
    expect(navLabels()).not.toContain('결재');
    expect(fleetNames(box)).toEqual(['Go2-3', 'Go2-1', 'Go2-7']);   // 담당이 바뀌는 사이 목록에 남은 남의 로봇: 내 로봇 고르기 뒤 접힌 «다른 로봇» + 보는 중
    expect($('[aria-label="다른 로봇"] summary').textContent).toContain('다른 로봇 1대');
    expect(robotRow('Go2-7').textContent).toContain('보는 중');
    resize(true);
    phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
    expect(cardNames()).toEqual(['Go2-3', 'Go2-1']);
  });
  it('운영자 결재 탭 = «내 요청»(목록은 서버가 본인 것만 — tests/approvals.test.tsx)', () => {
    mount(false, 'u-lee', '#/approval');
    expect($('h1').textContent).toBe('내 요청');
    expect($('main section[aria-label="내 요청"]')).not.toBeNull();
  });
});

// 11/28: 총괄도 실기 STOP(서버 #544) · 모든 역할 모든 탭에 STOP 1개 + 상태 띠(예전 «총괄·실기만 0개» 예외 없음)
describe('STOP 상시 표시', () => {
  const one = (phone: boolean, where: string) => {
    const s = $$('[data-stop]');
    expect(s, where).toHaveLength(1);
    expect(s[0].closest('header, .bar'), where).not.toBeNull();   // 폰 머리줄 · PC 시안 머리줄
    expect($('header, .bar .rt').lastElementChild, where).toBe(s[0]);
    expect(s[0].closest('[data-sheet]'), where).toBeNull();
    expect(parseInt(s[0].style.minHeight), where).toBeGreaterThanOrEqual(phone ? 64 : 44);
    expect($('[data-band][role="status"]'), where).not.toBeNull();
  };
  for (const u of USERS) it(`PC · ${u.name}: 모든 탭에 STOP 1개 + 상태 띠 자리`, () => {
    mount(false, u.id);
    for (const t of shown()) { click($(`[aria-label="주 메뉴"] [data-href="#/${t.id}"]`)); one(false, t.id); }
  });
  for (const u of USERS) it(`폰 · ${u.name}: 로봇 연결·조종·시트 3개·기록에 STOP 1개(64px) + 상태 띠 자리`, () => {
    mount(true, u.id);
    eachPhoneScreen(u.id, (where) => one(true, where));
  });
  it('STOP 을 누르면 실시간 연결로 보내고, 서버가 받으면 띠에 «정지 요청됨»', () => {
    mount(false, 'u-lee', '#/fleet');   // 로봇 탭 = 고른 로봇이 STOP 대상(관제 탭은 다른 탭처럼 고르기)
    act(() => FakeWS.last.open());
    click($('[data-stop]'));
    expect(FakeWS.last.of('stop')).toMatchObject([{ robot: 'r3' }]);
    expect($('[data-band]').textContent).toContain('Go2-3 정지 요청됨');
  });
});

// 03 UX §2 운영 화면 금지어
const BANNED = [/정지·잠금 상태입니다/, /관문/, /링크/, /명령 0/, /deadman/i, /Gazebo/i, /GT/, /v2/, /rad\/s/, /HTTP\s*\d/, /\b[0-9a-f]{7,}\b/i, /미제공/, /원값/, /리허설/, /배치안/, /SLAM/, /Nav2/];
describe('금지어 0', () => {
  const none = (where: string) => {
    // PC «시뮬» 탭의 «MuJoCo / Gazebo» 고르는 칸은 사용자가 정한 이름(10-29) — 그 칸만 빼고 본다
    const c = box.cloneNode(true) as HTMLElement; c.querySelectorAll('[data-sim-engine]').forEach((e) => e.remove());
    const text = c.textContent + ' ' + $$('[aria-label]').map((e) => e.getAttribute('aria-label')).join(' ');
    for (const b of BANNED) expect(text, `${where}: ${b}`).not.toMatch(b);
  };
  for (const u of USERS) it(`PC · ${u.name}`, () => {
    mount(false, u.id);
    for (const t of shown()) { click($(`[aria-label="주 메뉴"] [data-href="#/${t.id}"]`)); none(t.id); }
  });
  for (const u of USERS) it(`폰 · ${u.name}`, () => {
    mount(true, u.id);
    eachPhoneScreen(u.id, none);
  });
});

// 디자인 원본을 값 그대로 옮겼는지: apps/web/public/brand 가 ui/public/brand 와 바이트 단위로 같음
describe('브랜드 원본 사본', () => {
  it('토큰·로고·정책 파일이 원본과 같다', () => {
    const mine = import.meta.glob('../../public/brand/**/*', { query: '?raw', import: 'default', eager: true });
    const orig = import.meta.glob('../../../../ui/public/brand/**/*', { query: '?raw', import: 'default', eager: true });
    const key = (p: string) => p.slice(p.indexOf('public/brand/'));
    const a = Object.fromEntries(Object.entries(mine).map(([p, v]) => [key(p), v]));
    const b = Object.fromEntries(Object.entries(orig).map(([p, v]) => [key(p), v]));
    expect(Object.keys(a).length).toBeGreaterThan(5);
    expect(a).toEqual(b);
  });
});

// ── PR #5 검토(Codex) 막는 것 B1~B4 회귀. 검토자 재현 5개(runs/review-pr5-probe.test.tsx)를 옮기고 범위를 넓힘
describe('B1 폭 전환', () => {
  it('[재현] PC 관제에서 폰 폭으로 바뀌어도 STOP을 유지한다', () => {
    mount(false, 'u-lee', '#/fleet');
    expect(() => resize(true)).not.toThrow();
    expect($('[data-stop]')).not.toBeNull();
  });
  it('[재현] 폰 조종 화면에서 PC 폭으로 바뀌어도 STOP을 유지한다', () => {
    mount(true, 'u-lee', '#/drive/r3');
    expect(() => resize(false)).not.toThrow();
    expect($('[data-stop]')).not.toBeNull();
  });
  it('양방향 전환: 본문·제목·현재 표시·주소가 지금 틀의 유효한 탭', () => {
    mount(false, 'u-lee', '#/map');
    resize(true);
    expect($('[data-u1d]')).not.toBeNull();   // 폰에 없는 지도 탭 → 폰 첫 화면 = 내 로봇 화면(W78 · 옛: 로봇 연결 #/drive)
    expect($('nav')).toBeNull();
    expect(location.hash).toBe('#/drive/r3');
    resize(false);   // 폰에 없던 지도 탭은 기억해 뒀다가 PC 로 돌아오면 되돌린다(11-28 조정 결정)
    expect($('h1').textContent).toBe('지도');
    expect(location.hash).toBe('#/map');
    expect($('[aria-label="주 메뉴"] [aria-current="page"]').getAttribute('data-href')).toBe('#/map');
  });
});

// 창 줄였다 넓히기(태블릿 돌리기 · 창 나누기): 새 배치에 없는 탭은 첫 탭을 보이되 고른 탭을 기억해 돌아온다. 그 사이 직접 고르면 그 고름이 이김
describe('폭 전환 뒤 고른 탭 기억', () => {
  it('운영 관리자: 폰 폭과 PC 폭에서 설정을 계속 볼 수 있다', () => {
    mount(false, 'u-lee', '#/settings');
    resize(true);
    expect(location.hash).toBe('#/settings');
    expect($('main').getAttribute('aria-label')).toBe('설정');
    resize(false);
    expect(location.hash).toBe('#/settings');
    expect($('main').getAttribute('aria-label')).toBe('설정');
    expect($('[aria-label="주 메뉴"] [aria-current="page"]').getAttribute('data-href')).toBe('#/settings');
  });
  it('운영 관리자: 지도 → 폰 폭 → PC 폭이면 지도, 두 번 오가도 그대로', () => {
    mount(false, 'u-lee', '#/map');
    resize(true); resize(false);
    expect(location.hash).toBe('#/map');
    resize(true); resize(false);
    expect($('main').getAttribute('aria-label')).toBe('지도');
  });
  it('폰 폭에서 조종을 직접 고르면 PC 폭은 기본 탭(설정으로 안 감)', () => {
    mount(false, 'u-lee', '#/settings');
    resize(true);
    click($$('header button').find((button) => button.textContent === '로봇 연결')!);
    click($$('.dv-card button')[0]);
    expect(location.hash).toBe('#/drive/r3');
    resize(false);
    expect(location.hash).toBe('#/fleet');
    expect($('main').getAttribute('aria-label')).toBe('로봇');
  });
  it('폰 폭에서 주소로 기록을 고르면 PC 폭은 기록(기억한 설정보다 고름이 이김)', () => {
    mount(false, 'u-lee', '#/settings');
    resize(true);
    act(() => { location.hash = '#/history'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    resize(false);
    expect(location.hash).toBe('#/history');
    expect($('main').getAttribute('aria-label')).toBe('기록');
  });
  it('PC 메뉴로 기록을 고르면 폰 폭은 기록(기억한 폰 조종 주소보다 고름이 이김)', () => {
    mount(true, 'u-lee', '#/drive/r3');
    resize(false);
    expect(location.hash).toBe('#/fleet');
    click($('[aria-label="주 메뉴"] [data-href="#/history"]'));
    resize(true);
    expect($('main').getAttribute('aria-label')).toBe('기록');   // jsdom 은 a 누름의 주소 이동을 하지 않아 본문으로 본다
  });
  it('총괄(터치 아닌 PC)은 좁아져도 PC 배치 그대로 — 설정 유지', () => {
    mount(false, 'u-kim', '#/settings');
    const mm = window.matchMedia;   // 폭만 좁아지고 터치는 아님
    window.matchMedia = ((q: string) => q === '(pointer: coarse)' ? { matches: false, media: q, addEventListener() {}, removeEventListener() {} } : mm(q)) as typeof window.matchMedia;
    resize(true);
    expect(location.hash).toBe('#/settings');
    resize(false);
    expect(location.hash).toBe('#/settings');
  });
});

describe('B2 연결 끊김 문구', () => {
  it('[재현] 연결 끊김 띠는 마지막 확인과 현재 미확인을 표시한다', () => {
    mount(false, 'u-lee', '#/fleet'); feed();
    const text = $('[data-band]').textContent!;
    expect(text).toContain('마지막 확인: 정지 잠금(13:40:05)');
    expect(text).toContain('지금 상태는 알 수 없습니다');
    expect(text).not.toContain('로봇은 정지·잠금 상태입니다');
  });
});

// 기록 범위·문장(B3·F-LG-02)은 이제 서버가 정한다 — events.test.tsx 가 가짜 서버로 본다(화면은 받은 것만 그린다)

// 목록에 남의 로봇이 섞여 와도 폰은 내 로봇만(02 §1.2)
describe('B4 폰 로봇 범위', () => {
  it('[재현] 폰 운영자 로봇 연결에는 담당 로봇만 나온다', () => {
    mount(true, 'u-park', '#/drive');
    expect(cardNames()).toEqual(['Go2-7']);
  });
  it('PC 에서 남의 로봇을 고른 채 폰으로 바뀌면 내 로봇만, 남의 시나리오·기록 0', () => {
    mount(false, 'u-park', '#/fleet');
    click(robotRow('Go2-3'));
    resize(true);
    phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
    expect(cardNames()).toEqual(['Go2-7']);
    click($$('.dv-card button')[0]);
    expect(location.hash).toBe('#/drive/r7');
    click($$('[aria-label="조종 메뉴"] button').find((b) => b.textContent === '시나리오')!);
    expect($('[data-sheet]').textContent).toContain('시나리오 고르기');   // 이 로봇(r7)이 있는 층 것만 — scenpick.test
    expect($('main').textContent).not.toContain('2층 순찰');
    click($$('header details button').find((b) => b.textContent === '기록')!);
    expect(location.hash).toBe('#/history');
    expect($('main').textContent).not.toContain('Go2-3');
  });
  it('끊김 띠도 폰에서는 내 로봇만', () => {
    mount(true, 'u-park', '#/drive');
    expect($('[data-band]').textContent).not.toContain('Go2-1');
  });
});

describe('R2·R3 보강', () => {
  it('STOP 은 머리줄 맨 오른쪽(마지막) 요소 — PC·폰', () => {
    for (const phone of [false, true]) {
      mount(phone, 'u-lee', '#/history');
      expect($('header, .bar .rt').lastElementChild).toBe($('[data-stop]'));
      act(() => root?.unmount()); box.remove();
    }
    mount(false);
  });
  it('탭마다 그 탭 본문 고유 내용이 보인다', () => {
    const MARK: Record<string, string> = { fleet: '주의 필요', approval: '결재함', history: '내보내기', map: '층마다 지도를 따로 등록합니다.', settings: '내 계정' };   // 지도 = 시안 u7_1 · 설정 탭 처음 화면 = 시안 u9 계정(u9_1)
    mount(false);
    for (const [id, m] of Object.entries(MARK)) {
      act(() => { location.hash = `#/${id}`; window.dispatchEvent(new HashChangeEvent('hashchange')); });   // 결재 탭은 메뉴에 없어 주소로
      const text = $('main').textContent!;
      expect(text, id).toContain(m);
      for (const [o, om] of Object.entries(MARK)) if (o !== id) expect(text, `${id} 에 ${o} 내용`).not.toContain(om);
    }
  });
  it('화면 밝기(11-02 · 시안 틀 11-28): PC 는 머리줄 나 칸 차림 안 단추(누를 때마다 바뀜·설정 탭 본문엔 없음), 폰은 ⋯ 안 고르는 칸', () => {
    mount(false, 'u-kim', '#/settings');
    expect($('[data-theme-pick]')).toBeNull();   // 차림은 접혀 있음
    click($('.bar .who'));
    const b = $('.bar [role="menu"] [data-theme-pick]');
    expect($('main [data-theme-pick]')).toBeNull();
    const seen = [b.getAttribute('aria-label')];
    for (let i = 0; i < 3; i++) { click(b); seen.push(b.getAttribute('aria-label')); }
    expect(seen).toEqual(['화면 밝기 어두움', '화면 밝기 밝음', '화면 밝기 기기 설정 따름', '화면 밝기 어두움']);
    click(b);
    expect([$('.fh').classList.contains('light'), localStorage.getItem('fh.theme')]).toEqual([true, 'light']);
    expect($('.proto').classList.contains('light')).toBe(true);   // 시안 틀 밝은 판 = 같은 DOM 위 .proto.light
    resize(true);
    expect($('[aria-label="주 메뉴"]')).toBeNull();
    expect($('.fh-more select[data-theme-pick]')).not.toBeNull();
  });
  it('폰 조종 화면: 동작 일곱(시안 u1 .act)이 자세 시트를 대신 · 「준비 중」 서기 단추 없음', () => {
    mount(true, 'u-lee', '#/drive/r3');
    expect($$('main button').find((x) => x.textContent === '자세')).toBeUndefined();
    expect($$('main button').find((x) => x.textContent === '서기')).toBeUndefined();
    expect($$('main .u1d .act button[data-act]').map((b) => (b as HTMLElement).dataset.act)).toEqual(ACTS.map(([n]) => n));
  });
});
