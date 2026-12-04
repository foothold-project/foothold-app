// 빈 화면(U11-04 · u11_6 로봇 · u11_7 지도 · u11_8 기록): 그림 하나 · 한 줄 까닭 · 다음 할 일 단추 하나.
// 로봇 · 기록 = 생성 그림(emptyart · W64 · 팀장 12:28 「쓰려고 만든 것 왜 안 쓰나」), 지도 · 층 = 선 아이콘(지도 탭 W60 몫)
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RobotSummary, SiteTree, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { FakeWS } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIM: User = { id: 'a1', username: 'kim', display_name: '김총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const LEE: User = { ...KIM, id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', robot_ids: [] };
const RA: RobotSummary = { id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: false,
  connection: 'OFFLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] };
const tree = (floors: boolean) => ({ items: floors ? [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동',
  floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: null, pending_count: 0 }] }] }] : [], next_cursor: null }) as unknown as SiteTree;
const ok = (body: unknown) => ({ status: 200, body });
const page = (items: unknown[]) => ok({ items, next_cursor: null });

function serve(me: User, robots: RobotSummary[], more: Record<string, { status: number; body?: unknown }> = {}) {
  const routes: Record<string, { status: number; body?: unknown }> = {
    'GET /auth/session': ok({ client: 'web', csrf_token: 'csrf-1' }), 'GET /me': ok(me), 'GET /robots': page(robots),
    'GET /dashboard': ok({ robots_total: robots.length, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] }),
    'GET /notifications': ok({ items: [], next_cursor: null, unread_count: 0 }), 'GET /events': page([]), 'GET /approvals': page([]),
    'GET /users': page([KIM, LEE]), 'GET /sites': ok(tree(true)), 'GET /floors/f1/map-versions': page([]), ...more,
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const [path] = url.replace(/^\/api\/v1/, '').split('?');
    const rep = routes[`${init.method ?? 'GET'} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.', detail: {} } } };
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash: string, phone = false) {
  if (phone) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) FootholdApp/1.2.5-dev');
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal('WebSocket', FakeWS);
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const ART: Record<string, string> = { robots: 'robot', records: 'records' };
/** 빈 칸 하나: 그림 하나(로봇 · 기록 = 생성 그림 img, 그 밖 = 선 아이콘 svg) · 제목 · 한 줄 까닭(p 하나) · 다음 할 일(단추 · 링크) */
function empty(kind: string, art = !!ART[kind]) {   // art = false: 폰 기록(phonehistory · W64 범위 밖)은 선 아이콘 그대로
  const e = $(`[data-empty="${kind}"]`);
  expect(e, kind).toBeTruthy();
  // 합침(integ): W64 = 로봇 · 기록 빈 칸 생성 그림(src 고정) · W60 = 지도 탭 빈 칸(map · pick-floor) 그림 하나 · 그 밖 선 아이콘
  if (art) {
    expect([...e!.querySelectorAll('img[data-empty-art]')].map((x) => x.getAttribute('src'))).toEqual([`/art/empty/${ART[kind]}_dark.webp`]);
    expect(e!.querySelector('svg[data-empty-icon], canvas')).toBeNull();
  } else if (/^(map|pick-floor)$/.test(kind)) {
    expect(e!.querySelectorAll('img[data-empty-art]')).toHaveLength(1);
    expect(e!.querySelector('svg[data-empty-icon], canvas')).toBeNull();
  } else {
    expect(e!.querySelectorAll('svg[data-empty-icon]')).toHaveLength(1);
    expect(e!.querySelector('img, canvas')).toBeNull();
  }
  const why = e!.querySelectorAll('p');
  if (kind === 'pick-floor') {   // W171: 지도 없는 층 칸 = 그림 + 할 일 단추만(제목 · 까닭 줄 없음 · 읽기 도구에는 aria-label)
    expect(why).toHaveLength(0); expect(e!.querySelector('h2')).toBeNull();
    return { e: e!, title: e!.getAttribute('aria-label'), why: '', acts: [...e!.querySelectorAll<HTMLElement>('a, button, [role="button"]')].map((x) => x.textContent) };
  }
  expect(why).toHaveLength(kind === 'records' ? 0 : 1);   // 폰 기록 0 건 칸 = 아이콘 · 할 일 단추만(빈 상태 글 금지 · W169)
  expect(why[0]?.textContent ?? '').not.toMatch(/—/);
  return { e: e!, title: e!.querySelector('h2')?.textContent ?? null, why: why[0]?.textContent ?? null, acts: [...e!.querySelectorAll<HTMLElement>('a, button, [role="button"]')].map((x) => x.textContent) };
}

describe('로봇 0대', () => {
  it('총괄: 아이콘 · 한 줄 까닭 · 시뮬 탭 열기 하나', async () => {
    serve(KIM, []); await open('#/fleet');
    const r = empty('robots');
    expect(r.title).toBe('등록된 로봇이 없습니다');
    expect(r.acts).toEqual(['시뮬 탭 열기']);
    expect(r.why).toBe('실기를 연결하거나 시뮬을 띄우면 여기에 보입니다');   // 메뉴에 없는 «시뮬» 탭을 가리키지 않음(#542 U0-01 · #559 N2)
    expect(($('[data-empty="robots"] a') as HTMLAnchorElement).getAttribute('href')).toBe('#/sim');
  });
  it('운영자: 아이콘 · 한 줄 까닭 · 칠한 주 행동은 + 새 로봇 추가 하나 + 칠하지 않은 보조 링크 시뮬 탭 열기(#542 U0-01 · #559 N2 · 08:27)', async () => {
    serve(LEE, []); await open('#/fleet');
    const r = empty('robots');
    expect(r.title).toBe('담당 로봇이 없습니다');
    expect(r.acts).toEqual(['+ 새 로봇 추가', '시뮬 탭 열기']);
    expect([...r.e.querySelectorAll('.btn.pri')].map((x) => x.textContent)).toEqual(['+ 새 로봇 추가']);   // 칠한 단추 하나
    const sim = r.e.querySelector<HTMLAnchorElement>('a[href="#/sim"]')!;
    expect(sim.textContent).toBe('시뮬 탭 열기');
    expect(sim.className).toBe('btn');
    expect(r.why).toBe('연결 코드로 실기를 등록하거나 총괄에게 담당을 요청하세요');
    expect($('[data-pair-start]')).toBeTruthy();
  });
});

describe('지도 없음', () => {
  it('지도(장소)가 하나도 없으면(D13): 스캔 결 그림 · 제목 · 글 · 칠한 「새 현장 등록」 하나(MAP c7d6da0b)', async () => {
    serve(KIM, [RA], { 'GET /sites': ok(tree(false)) }); await open('#/map');
    const r = empty('map');
    expect(r.title).toBe('아직 지도가 없습니다');
    expect(r.why).toBe('현장과 층을 먼저 등록한 뒤 로봇으로 걸으며 스캔합니다.');
    expect(r.acts).toEqual(['새 현장 등록']);
    expect(r.e.querySelector('[data-empty-add]')!.className).toBe('btnp');
    expect(r.e.querySelector('img.art[data-empty-art]')!.getAttribute('src')).toMatch(/art\/empty\/map_(dark|light)\.webp$/);
  });
  // 칠한 단추는 STOP 말고 하나(검수 07:47) · D13 뒤 머리 「새 지도 만들기」 없음
  const filled = () => [...box.querySelectorAll<HTMLElement>('main .btn.pri, [data-u7] .btnp')].map((b) => b.textContent);
  it('지도 0 개: 칠한 단추는 빈 칸 「새 현장 등록」 하나 · 머리 단추 없음', async () => {
    for (const me of [KIM, { ...LEE, robot_ids: ['r-a'] }]) {
      serve(me, [RA], { 'GET /sites': ok(tree(false)) }); await open('#/map');
      expect($('[data-make-file]')).toBeNull(); expect($('[data-make-robot]')).toBeNull();
      expect(filled()).toEqual(['새 현장 등록']);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('지도 1 개 이상 · 처음 층에 판 없음: 칠한 단추는 미리 보기 「지도 스캔」 하나 · 빈 칸 없음', async () => {
    serve(KIM, [RA]); await open('#/map');
    expect($('[data-empty="map"]')).toBeNull(); expect($('[data-make-robot]')).toBeNull();
    expect(filled()).toEqual(['지도 스캔']);
    expect($('[data-open-map]')).toBeNull();
  });
  it('고른 층에 지도가 없으면: 그림(글 없음 · W171 · 읽기 도구 「지도 없음」) · 칠한 「지도 스캔」 + 보조 「3D 지도 올리기」(총괄) · 「파일 올리기」(MAP c7d6da0b)', async () => {
    serve(KIM, [RA]); await open('#/map');
    const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]');
    if (b) { act(() => b.click()); await flush(); }
    const r = empty('pick-floor');
    expect(r.title).toBe('지도 없음');
    // 옛 기대(W60 전): acts = ['지도 스캔', '3D 지도 올리기', '파일 올리기'] · 보조 [data-empty-act]
    // W60(팀장 12:28 · 13:04): 같은 칸이 끌어 놓는 곳 · 올리기 단추는 「지도 올리기」 하나(형식은 스스로 알아봄)
    expect(r.acts).toEqual(['지도 스캔', '지도 올리기']);
    expect(r.e.querySelector('.btnp')!.textContent).toBe('지도 스캔'); expect(r.e.querySelector('[data-flow-pick]')!.className).toBe('btns');
    expect($('[data-open-map]')).toBeNull(); expect($('[data-open-history]')).toBeNull();
    expect($('[data-empty="map"]')).toBeNull();
  });

});

describe('기록 없음', () => {
  it('PC 거른 조건 없이 0 건: 시안 u11_8 빈 기록(그림 · 제목 · 한 줄 까닭, 단추 없음 · 옛 Empty 아님)', async () => {
    serve(LEE, [RA]); await open('#/history');
    const e = $('[data-empty="log"]')!;
    expect(e.classList.contains('pane')).toBe(true);
    expect(e.querySelector('h2')!.textContent).toBe('아직 기록이 없습니다');
    expect(e.querySelectorAll('p')).toHaveLength(1);
    expect([...e.querySelectorAll('img.art')].map((x) => x.getAttribute('src'))).toEqual(['/art/empty/records_dark.webp']);
    expect(e.querySelector('svg, canvas, a, button')).toBeNull();
    expect($('[data-empty="records"]')).toBeNull();
  });
  it('폰(담당 로봇 0대): 지도 탭이 없어 다음 할 일은 조종 화면으로 하나', async () => {
    serve(LEE, []); await open('#/history', true);
    const r = empty('records', false);
    expect(r.acts).toEqual(['조종 화면으로']);
    expect(($('[data-empty="records"] a') as HTMLAnchorElement).getAttribute('href')).toBe('#/drive');
  });
});
