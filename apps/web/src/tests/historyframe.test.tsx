// PC 기록 탭 틀(u8_1 시안 그대로 옮김): 왼쪽 거르기 판(묶음 · 등급 세 칸 · 실제/모의 실행 · 로봇 · 클립 있는 것만 · 보관 안내) + 오른쪽 사건 판(찾기 · 오늘/7 일/30 일 · 지금 장면 저장 · 내보내기 · 필터 줄 · 날짜별 96 px 줄). 폰은 타일 그대로.
// 지어내지 않음: 묶음별 개수 · 클립 길이 · 보관 기간은 서버 값이 없어 비워 두고, 서버에 없는 거르기 · 찾기는 자리만(잠금 + 까닭 한 줄).
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev, RobotSummary, User } from '../../../contracts/ts';
import { Root } from '../session';
import { setLang, syncLang } from '../lang';
import { CLIPS_EMPTY, CLIPS_EMPTY_LOADED, perPage, sceneOf } from '../screens/historyu8';
import { Clip } from '../screens/records';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
const RA: RobotSummary = { id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: false,
  connection: 'OFFLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] };
const AT = new Date(2026, 10, 28, 14, 20).toISOString();
const ev = (id: string, p: Partial<Ev> = {}): Ev => ({ id, at: AT, robot_at: null, category: 'SAFETY', code: 'FALL', severity: 'ERROR',
  message: `사건 ${id} 문장`, robot_id: 'r-a', user_id: null, run_id: null, data: {}, ...p });
const ITEMS = [
  ev('1', { data: { clip: true } }),
  ev('2', { category: 'ROUTE', code: 'ROUTE_LOST', severity: 'WARN', message: '14:12 길을 못 찾았습니다.', data: { clip: false } }),
  ev('3', { category: 'LINK', code: 'STOP_CONFIRM_FAILED', severity: 'INFO', user_id: 'o1', robot_at: new Date(2026, 10, 28, 13, 5).toISOString() }),
  ev('4', { category: 'RUN', code: 'RUN_DONE', severity: 'INFO', run_id: 'run-1' }),
  ev('5', { at: new Date(2026, 10, 27, 9, 0).toISOString(), category: 'ACCOUNT', code: 'LOGIN', severity: 'INFO', robot_id: null }),
];
const HIST = { id: 'run-1', scenario_version_id: 'sv1', floor_id: 'f1', map_version_id: 'm1', scenario_name: '공정 순찰 A', floor_name: '1층', scenario_name_snapshot: null, floor_name_snapshot: null,
  status: 'COMPLETED', started_at: AT, ended_at: AT };

let NOCLIP = false, ACCT = false, VIDEO = false;
// VIDEO: bundle5g 시뮬 이력 꼴. 재생 가능 = data.joint_log.video.id 가 있음(서버 has_clip 과 같은 표지). v1 은 data.clip 없이 영상만, v2 는 clip 참인데 영상 없음(요청만)
const VIDEO_EV = [ev('v1', { data: { sim_history: { source: 'sim_history' }, joint_log: { video: { id: 'c-v1', start_at: AT, end_at: new Date(Date.parse(AT) + 12_000).toISOString() } } } }), ev('v2', { data: { clip: true } }), ev('v3', { data: { clip: false } })];
let asked: URLSearchParams[] = [], more = false, ITEMS_OFF = false, MANY = false, S8 = false;
// PAGED: 서버 offset 쪽 받기 + total(조정 12/03 19:15). 같은 날 20 건 · 4 건마다 주의(WARN) · 등급 거르기는 서버가 함
const PAGED_EV = Array.from({ length: 20 }, (_, i) => ev(`p${i}`, { at: new Date(2026, 10, 28, 14, 59 - i).toISOString(), category: 'ROUTE', code: 'ROUTE_LOST', severity: i % 4 ? 'INFO' : 'WARN' }));
let PAGED = false, MODEDAY = false, MODE42 = false;
// MODEDAY: 같은 로봇 그날 모드 전환 3 건 사이에 다른 사건 20 건(Codex 19:37 재현). 그날 사건(robot_id · limit 20)에는 첫 전환만 들고, 모드 전환(code)으로 물으면 3 건
const mv = (id: string, h: number, from: string, to: string) => ev(id, { at: new Date(2026, 10, 27, h).toISOString(), category: 'RUN', code: 'MODE_CHANGED', severity: 'INFO', data: { source: 'robot', from, to } });
const MOVES = [mv('m1', 11, 'START', 'CLASSIC'), mv('m2', 10, 'CLASSIC', 'START'), mv('m3', 9, 'START', 'CLASSIC')];
// MODE42: 그날 전환 42 건(Codex 19:45) · 최신이 m41 · 서버 순서(최신 먼저)
const MOVES42 = Array.from({ length: 42 }, (_, i) => ev(`m${41 - i}`, { at: new Date(2026, 10, 27, 20, 41 - i).toISOString(), category: 'RUN', code: 'MODE_CHANGED', severity: 'INFO', data: { source: 'robot', from: i % 2 ? 'CLASSIC' : 'START', to: i % 2 ? 'START' : 'CLASSIC' } }));
function modeDay(q: URLSearchParams) {
  if (MODE42) return q.getAll('code').includes('MODE_CHANGED') ? { items: MOVES42, next_cursor: null, total: 42 } : { items: [MOVES42[0]], next_cursor: null, total: 1 };
  if (q.getAll('code').includes('MODE_CHANGED')) return { items: MOVES, next_cursor: null, total: 3 };
  if (q.get('robot_id')) return { items: [MOVES[0], ...Array.from({ length: 19 }, (_, i) => ev(`n${i}`, { at: new Date(2026, 10, 27, 10, 59 - i).toISOString() }))], next_cursor: 'c2', total: 23 };
  return { items: [MOVES[0]], next_cursor: null, total: 1 };
}
function paged(q: URLSearchParams) {
  const all = PAGED_EV.filter((e) => !q.get('severity') || e.severity === q.get('severity')), lim = Number(q.get('limit')), off = Number(q.get('offset') ?? 0);
  return { items: all.slice(off, off + lim), next_cursor: off + lim < all.length ? 'c2' : null, total: all.length };
}
// S8: 서버 한국어 문장 + message_code/params · 0046 이전 행(코드 없음)
const S8EV = [ev('s1', { category: 'RUN', code: 'RUN_PAUSE_REQUESTED', severity: 'INFO', message: '14:20 이운영님이 Go2-A 임무를 일시정지했습니다.',
  message_code: 'RUN_PAUSE_REQUESTED', message_params: { time: '14:20', person: '이운영', robot: 'Go2-A' } }),
  ev('s2', { category: 'SAFETY', code: 'STOP_PRESSED', message: '14:20 이운영님이 Go2-A STOP 을 눌렀습니다.', message_code: null, message_params: null })];
function serve(next = false) {
  asked = []; more = next;
  const routes: Record<string, unknown> = {
    'GET /auth/session': { client: 'web', csrf_token: 'csrf-1' }, 'GET /me': LEE, 'GET /robots': { items: [RA], next_cursor: null }, 'GET /robots/r-a': RA,
    'GET /notifications': { items: [], next_cursor: null, unread_count: 0 }, 'GET /runs/run-1/history': HIST,
    'GET /org/settings': { clip_retention_days: 30 },
    'GET /robots/r-a/records/events/1/joint-log': { event_id: '1', robot_id: 'r-a', start_at: AT, rate_hz: 10,
      joint_names: ['FR', 'FL', 'RR', 'RL'].flatMap((leg) => ['hip', 'thigh', 'calf'].map((part) => `${leg}_${part}_joint`)),
      frames: [0, 1].map((t) => ({ t, q: Array(12).fill(t / 10), base: { xyz: [0, 0, 0.3], wxyz: [1, 0, 0, 0] } })) },
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?'), key = `${init.method ?? 'GET'} ${path}`;
    if (path === '/events') asked.push(new URLSearchParams(qs));
    const body = path === '/events' && MODEDAY ? modeDay(new URLSearchParams(qs)) : path === '/events' && PAGED ? paged(new URLSearchParams(qs)) : path === '/events' ? { items: new URLSearchParams(qs).get('run_id') || new URLSearchParams(qs).get('cursor') || ITEMS_OFF ? [] : S8 ? S8EV : VIDEO ? VIDEO_EV : ACCT ? [ev('a1', { category: 'ACCOUNT', code: 'LOGIN', severity: 'INFO', robot_id: null, user_id: 'o1' })] : NOCLIP ? ITEMS.map((x) => ({ ...x, data: {} })) : MANY ? [...ITEMS, ...ITEMS.map((x) => ({ ...x, id: `${x.id}b` }))] : ITEMS, next_cursor: more ? 'c2' : null } : routes[key];
    return new Response(JSON.stringify(body ?? { error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: body ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
  });
}
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(phone: boolean) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/history';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
/** 시안 무대 16:9(1920 × 1080)에서 · jsdom 기본 1024 × 768(4:3)은 무대가 1440 으로 늘어 한 쪽 줄이 늘어남(stage.ts · pageRows) */
const win = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { value: w, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: h, configurable: true }); };
const WIN0 = [innerWidth, innerHeight] as const;
beforeEach(() => win(1920, 1080));
afterEach(() => win(...WIN0));
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); ITEMS_OFF = false; MANY = false; PAGED = false; MODEDAY = false; MODE42 = false; S8 = false; NOCLIP = false; ACCT = false; VIDEO = false; });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const tiles = () => [...box.querySelectorAll<HTMLElement>('[aria-label="사건"] [data-tile]')];
const btn = (t: string, from: ParentNode = box) => [...from.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;

describe('PC 기록 틀 = 왼쪽 거르기 판 + 오른쪽 사건 판 (u8_1)', () => {
  it('[#19] 폰 기록 영어: 사람이 있는 계정 사건 「이름 · 계정」 에서 「계정」 이 Account 로 · 한국어 「계정」 이 남지 않음', async () => {
    ACCT = true; serve(); await open(true);
    expect($('[data-tile-sub]')!.textContent).toBe('이운영');   // 시안 u3_3 둘째 줄 = 로봇 · 사람(· 모드) · 분류 이름은 오른쪽 칸 줄에
    expect($('.u33 .det')!.textContent).toContain('계정');
    const off = syncLang(box); act(() => setLang('en')); await flush();
    try {
      expect(box.textContent).toContain('Account');
      expect(box.textContent).not.toContain('계정');
    } finally { act(() => setLang('ko')); off(); }
  });
  it('[#26] 「재생 가능한 클립만」: has_clip=true 를 보내고, 서버가 몰라 전부 돌려줘도 영상 없는 사건(clip 참 = 요청만 포함)은 빼고 빈 글', async () => {
    serve(); await open(false);
    await act(async () => { ($('[role="switch"][aria-checked="false"]') as HTMLButtonElement).click(); }); await flush();
    expect(asked[asked.length - 1].get('has_clip')).toBe('true');
    expect(box.querySelectorAll('[data-rows] .ev').length).toBe(0);
    expect($('[data-empty-rows="clips"]')!.textContent).toBe(CLIPS_EMPTY);
  });
  it('[#26 · 22:21] 「재생 가능한 클립만」 = 영상이 있는 사건(data.joint_log.video.id · 서버 has_clip 과 같은 표지) · 요청만 한 clip 참은 빠짐 · 영상만 있는 사건도 클립 칸으로 열림', async () => {
    VIDEO = true; serve(); await open(false);
    const ids = () => [...box.querySelectorAll<HTMLElement>('[data-rows] .ev')].map((r) => r.getAttribute('data-ev'));
    expect(ids()).toEqual(['v1', 'v2', 'v3']);
    await act(async () => { ($('[role="switch"][aria-checked="false"]') as HTMLButtonElement).click(); }); await flush();
    expect(ids()).toEqual(['v1']);
    await act(async () => { $('[data-ev="v1"]')!.click(); }); await flush();
    expect($('[data-clip-pane]')).not.toBeNull();   // 영상만 있는 사건도 클립 칸(ClipView)
    expect($('[data-empty-rows]')).toBeNull();
  });
  it('[조정 22:33] 같은 클립 표지(clipEvent) · 폰 기록: 영상만 있는 사건(v1) · 요청만(v2)은 클립 칸, clip 거짓(v3)은 없음 · 기록 표 Clip 도 같음', async () => {
    VIDEO = true; serve(); await open(true);
    const boxOf = async (id: string) => {
      const t = tiles().find((x) => x.getAttribute('data-tile') === id || x.textContent?.includes(`사건 ${id} 문장`))!;
      await act(async () => { t.click(); }); await flush();
      return !!$('[data-clip-box]:not([data-clip-box="none"])');   // 영상 없는 사건은 시안 영상 자리에 「이 알림에는 영상이 없습니다」(data-clip-box="none")
    };
    expect([await boxOf('v1'), await boxOf('v2'), await boxOf('v3')]).toEqual([true, true, false]);
    const one = document.createElement('div'); document.body.append(one);
    const r = createRoot(one);
    try {
      for (const [e, want] of [[VIDEO_EV[0], 'btn'], [VIDEO_EV[1], 'btn'], [VIDEO_EV[2], 'only']] as const) {
        act(() => { r.render(<Clip e={e} />); });
        expect(one.querySelector('[data-clip]') ? 'btn' : one.querySelector('.rc-none') ? 'only' : 'none').toBe(want);
      }
      act(() => { r.render(<Clip e={ev('n', { data: {} })} />); });
      expect(one.innerHTML).toBe('');
    } finally { act(() => r.unmount()); one.remove(); }
  });
  it('[#26] 「재생 가능한 클립만」 인데 클립을 남긴 사건이 없으면 「재생할 수 있는 클립이 없습니다」', async () => {
    NOCLIP = true; serve(); await open(false);
    await act(async () => { ($('[role="switch"][aria-checked="false"]') as HTMLButtonElement).click(); }); await flush();
    expect(box.querySelectorAll('[data-rows] .ev').length).toBe(0);
    expect($('[data-empty-rows="clips"]')!.textContent).toBe(CLIPS_EMPTY);
  });

  it('[검토 stage 3 · 4] 클립만 · 받은 쪽에 클립이 없는데 다음 쪽이 남음 = 「불러온 기록 중에는」 글 + 다음 묶음 › (「클립이 없습니다」 를 단정하지 않음)', async () => {
    NOCLIP = true; serve(true); await open(false);
    await act(async () => { ($('[role="switch"][aria-checked="false"]') as HTMLButtonElement).click(); }); await flush();
    expect(box.querySelectorAll('[data-rows] .ev').length).toBe(0);
    expect(btn('›')!.disabled).toBe(false);
    expect($('[data-empty-rows="clips"]')!.textContent).toBe(CLIPS_EMPTY_LOADED);
    expect(box.textContent).not.toContain(CLIPS_EMPTY);
  });

  it('맨 위 = .proto.pv.u8, 왼쪽 판에 묶음 · 등급 · 실제/모의 실행 · 로봇, 오른쪽 판에 찾기 · 기간 · 지금 장면 저장 · 내보내기 · 표 머리 (판이 먼저)', async () => {
    serve(); await open(false);
    const frame = $('[data-hs-frame]')!;
    expect([...frame.classList]).toEqual(expect.arrayContaining(['proto', 'pv', 'u8']));
    const side = $('[aria-label="기록"] [data-hs-side]')!, main = $('[aria-label="기록"] [data-hs-main]')!;
    expect(side.tagName).toBe('ASIDE'); expect(side.getAttribute('aria-label')).toBe('기록 거르기');
    expect([...side.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['묶음', '등급', '실제 · 모의 실행', '로봇']);
    for (const g of ['묶음', '등급', '실제 · 모의 실행']) expect(side.querySelector(`[role="group"][aria-label="${g}"]`)).not.toBeNull();
    expect(side.querySelector('button[aria-label="로봇"][aria-haspopup="listbox"]')).not.toBeNull();
    expect([...main.querySelectorAll('[aria-label="기간"] button')].map((b) => b.textContent)).toEqual(['오늘', '7 일', '30 일']);   // 시안 u8_1 셋(14 일 없음)
    expect([...side.querySelectorAll('[aria-label="실제 · 모의 실행"] button')].map((b) => b.textContent)).toEqual(['모두', '실제', '모의 실행']);
    expect([...main.querySelector('.thd')!.children].map((x) => x.textContent)).toEqual(['등급', '클립', '사건', '묶음', '로봇', '시각', '클립 길이']);
    expect(main.querySelector('table')).toBeNull();   // 옛 표 모양 없음
    expect(btn('내보내기', main)).toBeDefined(); expect(btn('지금 장면 저장', main)).toBeDefined();
    expect(btn('내보내기', side)).toBeUndefined();
    expect(side.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box.querySelector('.lv-card, .fh-wide')).toBeNull();   // 옛 앱 카드 없음
  });
  it('로봇 거르기를 키보드로 골라 API에 robot_id를 보내고 닫으면 단추로 돌아간다', async () => {
    serve(); await open(false);
    const trigger = $('[data-history-robot] [data-pick-open]')!;
    const key = (target: Element, k: string) => act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    });
    trigger.focus();
    await key(trigger, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-pick')).toBe('');
    await key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-pick')).toBe(RA.id);
    await key(document.activeElement!, 'Enter');
    await flush();
    expect(asked[asked.length - 1]?.get('robot_id')).toBe(RA.id);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
  it('묶음은 세로 목록(시안 6 + 조종권 · 결재), 개수 없이 선택 가능 · 등급은 안 고르면 셋 다 켜짐 · 고른 칸만 · 다시 누르면 풀림', async () => {
    serve(); await open(false);
    const side = $('[data-hs-side]')!, kinds = [...side.querySelectorAll<HTMLElement>('[aria-label="묶음"] .cat')];
    expect(kinds.map((b) => b.textContent)).toEqual(['전체', '안전', '임무', '모드 전환', '연결 · 시스템', '지도', '사용자 작업', '조종권', '결재']);
    expect(kinds.some((b) => /\d/.test(b.textContent!))).toBe(false);
    expect(kinds[0].getAttribute('aria-pressed')).toBe('true');
    expect(kinds.every((b) => b.tagName === 'BUTTON')).toBe(true);
    const lv = () => [...side.querySelectorAll<HTMLButtonElement>('[aria-label="등급"] button')];
    expect(lv().map((b) => [b.className.replace(' on', ''), b.textContent, b.classList.contains('on')])).toEqual([['lvt r', '위험', true], ['lvt w', '주의', true], ['lvt i', '정보', true]]);
    act(() => { lv()[0].click(); }); await flush();
    expect(asked[asked.length - 1].get('severity')).toBe('ERROR');
    expect(lv().map((b) => b.classList.contains('on'))).toEqual([true, false, false]);
    act(() => { lv()[0].click(); }); await flush();
    expect(asked[asked.length - 1].has('severity')).toBe(false);
    expect(lv().every((b) => b.classList.contains('on') && b.getAttribute('aria-pressed') === 'false')).toBe(true);
  });
  it('검색, 실기 범위, 재생 가능한 클립을 쿼리로 보내고 보관 설정을 읽는다', async () => {
    serve(); await open(false);
    const side = $('[data-hs-side]')!, main = $('[data-hs-main]')!;
    const search = main.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '  Go2-A  ');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { main.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    expect(asked[asked.length - 1].get('q')).toBe('Go2-A');
    expect(btn('모두', side)!.getAttribute('aria-pressed')).toBe('true');
    expect(side.querySelector('[data-sim-history]')).toBeNull();   // 저장된 시뮬 이력 스위치는 「모의 실행」 을 고를 때만
    act(() => { btn('실제', side)!.click(); }); await flush();
    expect(asked[asked.length - 1].get('simulation')).toBe('false');
    const clips = side.querySelector<HTMLButtonElement>('[role="switch"]')!;
    act(() => { clips.click(); }); await flush();
    expect(asked[asked.length - 1].get('has_clip')).toBe('true');
    expect(side.textContent).not.toContain('서버가 주지 않습니다');   // 개발 글 없음 · 건수 칸은 비움
    expect(side.querySelector('[data-keep]')!.textContent).toContain('30일');
  });
  it('날짜마다 머리 한 줄(.day data-day) 뒤에 그날 줄 · 줄 = 등급 · 클립 · 사건 · 묶음 · 로봇 · 시각 · 클립 길이', async () => {
    serve(); await open(false);
    const list = $('[data-rows]')!;
    expect([...list.querySelectorAll('.day')].map((b) => b.getAttribute('data-day'))).toEqual([expect.stringMatching(/11월 28일$/), expect.stringMatching(/11월 27일$/)]);
    const kids = [...list.children].filter((x) => x.matches('.day, .ev')).map((x) => (x.classList.contains('day') ? 'D' : 'E')).join('');
    expect(kids).toBe('DEEEEDE');
    const [one, two, , , five] = [...list.querySelectorAll<HTMLElement>('.ev')];
    expect(one.querySelector('[data-clip-cell]')!.textContent).toBe('클립 요청됨');
    expect(one.querySelector('[data-len]')!.textContent).toBe('영상 미생성');
    expect(two.querySelector('[data-clip-cell]')!.textContent).toBe('골라서 · 안 남김');   // 주의 + clip false = 사람이 끈 것
    expect(five.querySelector('[data-clip-cell]')!.textContent).toBe('기록만');   // 정보 등급 = 등급 칸 「정보」 와 같은 말 안 씀(W182)
    expect(one.querySelector('.tm')!.textContent).toBe('14:20:00');
    expect(one.querySelector('.rt2')!.textContent).toBe('실제');
    expect(five.querySelector('.rb')!.textContent).toBe('서버');
  });
  it('표 위 한 줄: 필터 없음 · 받은 사건 n 건 → 고르면 고른 필터 칩 (요청은 서버 매개변수 그대로)', async () => {
    serve(); await open(false);
    const line = () => $('[data-hs-main] [data-hs-sum]')!.textContent;
    expect(line()).toContain('전체'); expect(line()).toContain('사건 5 건');
    act(() => { btn('안전', $('[data-hs-side]')!)!.click(); }); await flush();
    act(() => { btn('주의', $('[data-hs-side] [aria-label="등급"]')!)!.click(); }); await flush();
    expect(asked[asked.length - 1].get('category')).toBe('SAFETY');
    expect(asked[asked.length - 1].get('severity')).toBe('WARN');
    expect(line()).not.toContain('전체');
    expect(line()).toContain('안전'); expect(line()).toContain('주의'); expect(line()).toContain('필터 모두 풀기');
  });
  it('서버가 더 있다고 하면(next_cursor) 받은 수 뒤에 이상 · 지어낸 전체 수 없음', async () => {
    serve(true); await open(false);
    expect($('[data-hs-sum]')!.textContent).toContain('사건 5 건 이상');
  });
  it('한 쪽 줄이 모자라고 서버가 더 있다고 하면 cursor 로 이어 받음 · 쪽 offset 은 다시 붙이지 않음 (H2 · 다듬기 34)', async () => {
    serve(true); await open(false);
    const more = asked.filter((q) => q.get('cursor'));
    expect(more.length).toBe(1);
    expect(more[0].get('offset')).toBeNull();
  });
  it('필터 없이 0 건이면 u11_8 빈 기록 하나만(거르기 판 · 표 없음)', async () => {
    serve(); ITEMS_OFF = true; await open(false);
    expect($('[data-empty="log"]')!.textContent).toBe('아직 기록이 없습니다임무를 실행하거나 알림이 생기면 여기에 시간 순서로 남습니다.');
    expect(btn('시뮬 이력')).toBeUndefined();   // 시안 u11_8 에 없는 단추 없음
    expect($('[data-u8]')!.getAttribute('data-u8')).toBe('empty');
    expect($('[data-hs-side]')).toBeNull();
    expect($('[data-rows]')).toBeNull();
    ITEMS_OFF = false;
  });
  it('폰은 거르기 칸 없이 타일 그대로', async () => {
    serve(); await open(true);
    expect($('[data-hs-side]')).toBeNull();
    expect(tiles()).toHaveLength(5);
  });
  it('폰 알림(시안 u3_3)은 「기록 범위」 고르개가 없고 시뮬 이력을 요청하지 않음 · 시뮬 이력은 PC 기록 탭(u8)', async () => {
    serve(); ITEMS_OFF = true; await open(true);
    expect($('.u33-history-filter, .u33 select')).toBeNull();
    expect(asked.every((q) => q.get('source') !== 'sim_history')).toBe(true);
  });
  it('시뮬 이력(「모의 실행」 아래 스위치)은 시작 전날까지 30일을 요청하고 빈 결과에서도 날짜를 바꿀 수 있다', async () => {
    serve(); await open(false);
    ITEMS_OFF = true;
    act(() => { btn('모의 실행', $('[data-hs-side]')!)!.click(); }); await flush();
    expect(asked[asked.length - 1].get('simulation')).toBe('true');
    act(() => { ($('[data-sim-history]') as HTMLButtonElement).click(); }); await flush();
    expect($('[data-sim-history]')!.getAttribute('aria-checked')).toBe('true');
    expect(btn('모의 실행', $('[data-hs-side]')!)!.getAttribute('aria-pressed')).toBe('true');
    const q = asked[asked.length - 1];
    expect(q.get('source')).toBe('sim_history');
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const midnight = Date.parse(`${today}T00:00:00+09:00`);
    expect(Date.parse(q.get('from')!)).toBe(midnight - 30 * 86400_000);
    expect(Date.parse(q.get('to')!)).toBe(midnight - 1);
    expect(box.textContent).toContain('이 기간에 시뮬 이력이 없습니다.');
    act(() => { btn('7 일')!.click(); }); await flush();
    expect(Date.parse(asked[asked.length - 1].get('from')!)).toBe(midnight - 7 * 86400_000);
    act(() => { btn('모두')!.click(); }); await flush();
    expect(asked[asked.length - 1].has('source')).toBe(false);
    ITEMS_OFF = false;
  });
  it('서버에서 관절 기록을 받으면 3D 재현이 아래 재생 막대 하나(시안 u8_2)를 따른다', async () => {
    serve(); await open(false);
    act(() => { $('[data-ev="1"]')!.click(); }); await flush();
    await vi.waitFor(() => expect($('[data-joint-replay] [data-joint-stage]')).not.toBeNull());
    expect($('[aria-label="관절 재현 시각"]')).toBeNull();   // 따로 도는 재생 막대 없음
    expect($('[data-joint-pane]')!.textContent).toContain('10 Hz');
    expect($('[data-joint-tilt]')!.textContent).toContain('0°');
    expect($('#tl[data-seek]')).not.toBeNull();
    // 영상이 없으면 같은 막대가 관절 기록을 재생: 막대 끝을 누르면 재현이 그 시각(1 초) 자세로
    act(() => { $('#tl')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 900, buttons: 1 })); });
    expect($('[data-joint-replay]')!.getAttribute('data-joint-t')).toBe('1.00');
    expect(($('#pp') as HTMLButtonElement).disabled).toBe(false);
  });
  it('실시간 사건에 서버가 남긴 클립(data.retained_video)은 ▶ 칸 · 길이 · 그 사건 클립 조회 · 출처 이름', async () => {
    const KV = { id: 'c-k1', start_at: new Date(Date.parse(AT) - 10_000).toISOString(), end_at: new Date(Date.parse(AT) + 5_000).toISOString(), source: 'joint_replay' };
    const K = ev('k1', { severity: 'WARN', code: 'SIM_JOINT_HOT', data: { retained_clip: true, retained_video: KV } });
    serve();
    const clipsAsked: string[] = [];
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?');
      if (path === '/events') return new Response(JSON.stringify({ items: [K], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/robots/r-a/records/clips') { clipsAsked.push(qs); return new Response(JSON.stringify({ items: [{ clip_id: 'c-k1', event_id: 'k1', robot_id: 'r-a', start_at: KV.start_at, end_at: KV.end_at, status: 'READY', url: '/api/v1/robots/r-a/records/clips/c-k1/media', reason: null, source: 'joint_replay' }], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
      return base(url, init);
    });
    await open(false);
    expect($('[data-ev="k1"] [data-len]')!.textContent).toBe('15.0 초');
    act(() => { $('[data-ev="k1"]')!.click(); }); await flush();
    await vi.waitFor(() => expect($('[data-clip-pane] video')).not.toBeNull());
    expect(clipsAsked).toEqual(['event_id=k1']);
    expect($('[data-clip-pane]')!.textContent).toContain('로봇 시점 재현');
    expect(document.body.textContent).toContain('카메라 없음 · 관절 기록으로 그림');
  });
});

describe('표 쪽 넘김(1920x1080 스크롤 0 · 시안 밖 · 새로 그림)', () => {
  it('한 쪽 = 줄 칸에 드는 줄(재지 못하면 7 - 1 = 6 줄 · 받기는 서버 한도 100 건) · 쪽수 = 남은 사건 ÷ 6 · › 는 쓴 사건 뒤 offset · 판 맨 아래 고정 (팀장 22:30 그림 242 · 조정 12/03 19:15)', async () => {
    PAGED = true; serve(); await open(false);
    const rows = () => box.querySelectorAll('[data-rows] .ev').length, page = () => $('[data-page]')!.textContent, pager = () => $('[data-pager]')!;
    expect(rows()).toBe(6); expect(page()).toBe('1 / 4');
    expect(asked[asked.length - 1].get('limit')).toBe('100'); expect(asked[asked.length - 1].get('offset')).toBeNull();
    expect($('[data-hs-sum]')!.textContent).toContain('사건 20 건'); expect($('[data-hs-sum]')!.textContent).not.toContain('이상');
    expect(pager().parentElement).toBe($('[data-hs-main]'));            // 줄 칸(data-rows) 안이 아님 = 줄 수에 따라 움직이지 않음
    expect(pager().previousElementSibling).toBe($('[data-rows]'));
    expect(box.textContent).not.toContain('받은 사건');
    await act(async () => { ($('[aria-label="다음 쪽"]') as HTMLButtonElement).click(); }); await flush();
    expect(asked[asked.length - 1].get('offset')).toBe('6'); expect(page()).toBe('2 / 4'); expect(rows()).toBe(6);
    for (let i = 0; i < 2; i++) { await act(async () => { ($('[aria-label="다음 쪽"]') as HTMLButtonElement).click(); }); await flush(); }
    expect(asked[asked.length - 1].get('offset')).toBe('18'); expect(page()).toBe('4 / 4'); expect(rows()).toBe(2);
    expect(($('[aria-label="다음 쪽"]') as HTMLButtonElement).disabled).toBe(true);
    expect($('[data-hs-sum]')!.textContent).toContain('사건 20 건');
  });
  it('한 쪽 사건 수 = 줄마다 날짜 줄이 끼어도 줄 칸 안(마지막 줄이 쪽 넘김에 가리지 않음 · Codex 19:37 날짜 6 개 80 px 가림)', () => {
    expect(perPage(7)).toBe(5);
    for (let r = 2; r <= 14; r++) { const per = perPage(r); expect(per * (96 + 40)).toBeLessThanOrEqual(r * 96 + 40); expect(per).toBeGreaterThanOrEqual(1); }
  });
  it('모드 전환 자세히 「그날 모드 바뀜」 = 모드 전환만 따로 받음: 그날 다른 사건 20 건 사이에 있어도 셋 다 (Codex 19:37)', async () => {
    MODEDAY = true; serve(); await open(false);
    await act(async () => { (box.querySelector('[data-rows] .ev') as HTMLElement).click(); }); await flush();
    expect(asked.some((q) => q.getAll('code').includes('MODE_CHANGED') && q.get('robot_id') === 'r-a')).toBe(true);
    expect([...box.querySelectorAll('[data-mode-day-item]')].map((x) => x.getAttribute('data-mode-day-item'))).toEqual(['m3', 'm2', 'm1']);
    expect($('[data-mode-day-item="m1"]')!.getAttribute('aria-current')).toBe('true');
  });
  it('그날 전환 42 건 = 한 줄에 4 개만 · 고른 최신 전환이 보임 · ‹ › 로 넘김(가로 스크롤 · 줄바꿈 없음 · Codex 19:45)', async () => {
    MODEDAY = true; MODE42 = true; serve(); await open(false);
    await act(async () => { (box.querySelector('[data-rows] .ev') as HTMLElement).click(); }); await flush();
    const ids = () => [...box.querySelectorAll('[data-mode-day-item]')].map((x) => x.getAttribute('data-mode-day-item'));
    expect(ids()).toEqual(['m38', 'm39', 'm40', 'm41']);
    expect($('[data-mode-day-item="m41"]')!.getAttribute('aria-current')).toBe('true');
    expect($('[data-mode-day-num]')!.textContent).toBe('39–42 / 42');
    const prev = $('[aria-label="그날 모드 바뀜 앞"]') as HTMLButtonElement, next = $('[aria-label="그날 모드 바뀜 뒤"]') as HTMLButtonElement;
    expect(next.disabled).toBe(true); expect(prev.disabled).toBe(false);
    await act(async () => { prev.click(); }); await flush();
    expect(ids()).toEqual(['m34', 'm35', 'm36', 'm37']); expect($('[data-mode-day-num]')!.textContent).toBe('35–38 / 42');
    for (let i = 0; i < 12; i++) await act(async () => { prev.click(); });
    expect(ids()).toEqual(['m0', 'm1', 'm2', 'm3']); expect(prev.disabled).toBe(true);
  });
  it('필터를 걸면 수와 쪽수가 같이 바뀌고 첫 쪽부터 (주의 5 건 = 1 / 1 · 쪽 넘김 없음)', async () => {
    PAGED = true; serve(); await open(false);
    await act(async () => { ($('[aria-label="다음 쪽"]') as HTMLButtonElement).click(); }); await flush();
    act(() => { btn('주의', $('[data-hs-side] [aria-label="등급"]')!)!.click(); }); await flush();
    expect(asked[asked.length - 1].get('severity')).toBe('WARN'); expect(asked[asked.length - 1].get('offset')).toBeNull();
    expect($('[data-hs-sum]')!.textContent).toContain('사건 5 건'); expect(box.querySelectorAll('[data-rows] .ev').length).toBe(5); expect($('[data-pager]')).toBeNull();
  });
  it('[A20 · S8] 영어 기록 줄 = message_code + params 로 지은 영어 글 · 한국어는 서버 문장 · 코드 없는 옛 행은 서버 문장 그대로', async () => {
    S8 = true; serve(); await open(false);
    const said = () => [...box.querySelectorAll<HTMLElement>('[data-hs-main] [data-ev] .t2')].map((x) => x.firstChild!.textContent);
    expect(said()).toEqual(['이운영님이 Go2-A 임무를 일시정지했습니다.', '이운영님이 Go2-A STOP 을 눌렀습니다.']);
    const off = syncLang(box); act(() => setLang('en')); await flush();
    try {
      expect(said()[0]).toBe('이운영 paused the Go2-A mission.');
      expect(said()[1]).toBe('이운영님이 Go2-A STOP 을 눌렀습니다.');   // 코드 없음 = 서버 문장(지어내지 않음)
    } finally { act(() => setLang('ko')); off(); }
    await flush();
    expect(said()[0]).toBe('이운영님이 Go2-A 임무를 일시정지했습니다.');
  });
  it('[변이 · S8 폰] 폰 기록 줄도 영어 = 코드로 지은 글 · 코드 없는 행 = 서버 문장', async () => {
    S8 = true; serve(); await open(true);
    const off = syncLang(box); act(() => setLang('en')); await flush();
    try {
      const t = box.textContent ?? '';
      expect(t).toContain('이운영 paused the Go2-A mission.');
      expect(t).not.toContain('이운영님이 Go2-A 임무를 일시정지했습니다.');
      expect(t).toContain('이운영님이 Go2-A STOP 을 눌렀습니다.');
    } finally { act(() => setLang('ko')); off(); }
  });
});


describe('사건 그때 값(단위 5 3 차 · data.scene)', () => {
  const ev = (data: Record<string, unknown>) => ({ id: '1', at: '2026-12-03T05:00:00Z', category: 'SAFETY', code: 'X', severity: 'WARN', message: '', data }) as never;
  it('서버 data.scene 의 모드 · 좌표 · 층 · 속도 · 알린 사람 수를 그대로', () => {
    expect(sceneOf(ev({ scene: { gait: 'start', position_m: [1, 2], floor_name: '1 층', prior_speed_mps: .4, notified_users: 2 } })))
      .toEqual({ gait: 'start', pos: [1, 2], floor: '1 층', speed: .4, notified: 2, assigned: false, floorId: null });
  });
  it('넘어짐은 data.fall 로 채우고, 값이 없거나 틀리면 null', () => {
    expect(sceneOf(ev({ fall: { position_m: [3, 4], floor_name: null, prior_speed_mps: .2, notification_recipients: ['a'] } })))
      .toEqual({ gait: null, pos: [3, 4], floor: null, speed: .2, notified: 1, assigned: false, floorId: null });
    expect(sceneOf(ev({ scene: { measured: false, position_m: ['x', 1], notified_users: 0 } })))
      .toEqual({ gait: null, pos: null, floor: null, speed: null, notified: 0, assigned: false, floorId: null });
  });
});
