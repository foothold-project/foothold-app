// W177 (팀장 승인 시안 6 줄 · /home/jay/data/foothold/APPROVED-SIAN-1201.md): 로봇 추가 실기 PC 흐름을 시안 proposal-1130 s3 (.mdl 어두운 유리) 결로.
// 머리 = 뒤로 · 제목 · 단계 막대 셋 + 지금 단계 이름 · 닫기. 아래 단추 줄 없이 오른쪽 칸 안 큰 단추(시안 .big). 연결 → 연결 점검 → 등록 정보.
import { fakeLink, pcWifi, withSetup } from './pairing-helpers';
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../../contracts/ts';
import { Root } from '../session';
import { keptMission } from '../screens/keep';
import { modelLabel } from '../screens/u2/pairflow';
import '../App';
import addCss from '../screens/u2/robot-add.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const SERIAL = '1234-56785678';
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string; body?: unknown }[] = [];
let st = 'WAITING', offerFail = 0;
function serve() {
  calls = [];
  const routes: Record<string, Reply> = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
    'GET /me': { status: 200, body: LEE },
    'GET /robots': { status: 200, body: { items: [], next_cursor: null } },
    'GET /dashboard': { status: 200, body: { robots_total: 0, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
    'POST /pairing/offer': { status: 200, body: withSetup({ offer_id: 'of1', code: 'ABCDEFGHIJKLMNOPQRSTUVWX', expires_at: inMin(5) }) },
    'POST /pairing/p1/confirm': { status: 200, body: { id: 'r-new', name: 'Go2-5678', robot_serial: SERIAL, connection: 'ONLINE', battery: { soc: 0.8, updated_at: inMin(0) }, owner: { id: LEE.id, display_name: LEE.display_name }, devices: [] } },
    'GET /scenarios': { status: 200, body: { items: [{ id: 'sc1', name: '공정 순찰 A', version: 3 }], next_cursor: null } },
    'GET /scenarios/sc1': { status: 200, body: { id: 'sc1', name: '공정 순찰 A', version: 3 } },
    'POST /assignments': { status: 200, body: { id: 'as1', status: 'ACTIVE' } },
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0];
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'POST' && path === '/pairing/offer' && offerFail > 0) { offerFail--; return new Response(JSON.stringify({ error: { code: 'UNAVAILABLE', message: '잠시 뒤 다시 하세요.', detail: {} } }), { status: 503, headers: { 'Content-Type': 'application/json' } }); }
    const rep = path === '/pairing/offer/of1' && method === 'GET'
      ? { status: 200, body: { offer_id: 'of1', state: st, expires_at: inMin(5), robot_serial: st === 'READ' ? SERIAL : null, pairing_id: st === 'READ' ? 'p1' : null, robot_id: null } }
      : routes[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.', detail: {} } } };
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const tick = async (ms = 2600) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const scr = () => $('[data-u2]')?.dataset.u2;
async function start(wifi = true, link: Record<string, unknown> = {}) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  serve(); fakeLink(link);
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  await click($('[data-u4-add]')); await click($('[data-u4-next]'));
  if (wifi) await pcWifi(flush);
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); st = 'WAITING'; offerFail = 0; });

describe('W177 로봇 추가 실기 PC = 시안 s3 (연결 → 연결 점검 → 등록 정보)', () => {
  it('연결: 머리 뒤로 · 단계 막대 · 지금 단계 이름 · 아래 단추 줄 없음 · 시안 4차 두 칸(QR · 폰 연결 · Wi-Fi · 카메라) · 큰 단추는 오른쪽 칸 안', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await start(false);
    expect(scr()).toBe('u2_connect');
    const m = $('[data-u2]')!;
    expect(m.classList.contains('addf-r')).toBe(true);
    expect(m.querySelector('.addf-head [data-u2-back]')).not.toBeNull();
    expect(m.querySelector('.addf-head [data-u2-close]')).not.toBeNull();
    expect(m.querySelectorAll('.addf-steps li')).toHaveLength(3);
    expect(m.querySelector('[data-u2-pgn]')!.textContent).toBe('연결');
    expect(m.querySelector('.addf-foot')).toBeNull();
    expect(m.querySelector('[data-u2-voice]')).toBeNull();
    expect($('[data-u2-phone]')).toBeNull();   // 「폰으로 보내기」 없음(폰 앱이 세션에 합류)
    expect($('.link-qr[data-link-qr="blank"] .addf-small')!.textContent).toBe('Wi-Fi 를 고르면 QR 이 나옵니다');
    expect([...m.querySelectorAll('.link-stp')].map((e) => e.textContent)).toEqual(['1현장 Wi-Fi', '2폰 화면을 로봇 얼굴 카메라에 비추기']);
    expect($('[data-link-camera]')!.textContent).toBe('Wi-Fi를 먼저 골라 주세요.');
    const big = $<HTMLButtonElement>('[data-link-btn="입력 완료"]')!;
    expect(big.closest('.addf-card')).not.toBeNull();
    expect(big.disabled).toBe(true);
    await pcWifi(flush);
    expect($('[data-u2-left]')!.textContent).toMatch(/^\d:\d\d 남음 · 한 번만 씀$/);
    expect($('[data-link-camera] [data-pair-art], [data-link-camera] svg')).not.toBeNull();
    expect($('[data-link-btn]')).toBeNull();   // QR 이 살아 있는 동안 큰 단추 없음
  });
  it('연결 점검: 로봇 그림 · 「로봇을 찾았습니다」 · 기체번호 · 점검 줄 · 「다음」 큰 단추 하나(나중에 쓰기 · 다시 점검 없음)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await start();
    st = 'READ';
    await tick();
    expect(scr()).toBe('u2_check');
    expect($('[data-u2-pgn]')!.textContent).toBe('연결 점검');
    expect($('[data-u2-robot-art]')).not.toBeNull();
    expect($('[data-u2]')!.textContent).toContain('로봇을 찾았습니다');
    expect($('[data-pair-serial]')!.textContent).toBe(SERIAL);
    expect($('[data-row="agent"]')!.textContent).toContain('켜짐');   // W26 시안 s3 2 「로봇 프로그램 켜짐」
    expect($('[data-pair-later]')).toBeNull();
    expect($('[data-u2-recheck]')).toBeNull();
    expect($('[data-pair-finish]')!.textContent).toBe('다음');
    expect($('[data-pair-finish]')!.closest('.addf-card')).not.toBeNull();
  });
  it('등록 정보: 임무 · 지역 칩(시안 .fl) · 「나중에」 가 처음 · 뒤로 = 연결 점검 · 「등록」 큰 단추로 배정', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await start();
    st = 'READ';
    await tick();
    await click($('[data-pair-finish]'));
    expect(scr()).toBe('u2_info');
    expect($('[data-u2-pgn]')!.textContent).toBe('등록 정보');
    const chips = () => [...document.querySelectorAll<HTMLButtonElement>('[data-u2-mission-chip]')];
    expect(chips().map((c) => c.textContent)).toEqual(['공정 순찰 A', '나중에']);
    expect(chips().find((c) => c.textContent === '나중에')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[aria-label="지역"]')!.hasAttribute('disabled')).toBe(true);
    await click($('[data-u2-back]'));
    expect(scr()).toBe('u2_check');
    await click($('[data-pair-finish]'));
    await click(chips().find((c) => c.textContent === '공정 순찰 A'));
    expect(chips().find((c) => c.textContent === '공정 순찰 A')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-u2-save]')!.textContent).toBe('등록');
    expect($('[data-u2-save]')!.closest('.addf-card')).not.toBeNull();
    act(() => { $<HTMLFormElement>('form.addf-form')!.requestSubmit(); }); await flush();
    expect(calls.filter((c) => c.path === '/assignments').map((c) => c.body)).toEqual([{ scenario_id: 'sc1', scenario_version: 3, robot_id: 'r-new' }]);
    expect(scr()).toBe('u2_3_done');
  });
  it('어두운 판 = 시안 .mdl 값 그대로(1100 × 600 · 유리 · 칸 · 큰 단추) · 밝은 판은 밝은 유리', () => {
    expect(addCss).toContain('width:1100px');
    expect(addCss).toContain('height:600px');
    expect(addCss).toContain('linear-gradient(180deg,rgba(34,38,46,.78),rgba(20,23,29,.72))');
    expect(addCss).toContain('grid-template-columns:420px 1fr');
    expect(addCss).toContain('linear-gradient(180deg,#25c793,#12a87a)');
    expect(addCss).toMatch(/\.u4\.light \.modal\.addf\{/);
  });

  it('완료(mai 12/03 04:49): 왼쪽 칸 = 로봇 그림 · 이름 · 기종 · 기체번호, 오른쪽 = 「등록 정보」 머리, 임무 안 정하면 줄 끝 「임무 추가」 → 임무 탭 이 로봇 배정', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await start();
    st = 'READ';
    await tick();
    await click($('[data-pair-finish]'));
    act(() => { $<HTMLFormElement>('form.addf-form')!.requestSubmit(); }); await flush();
    expect(scr()).toBe('u2_3_done');
    const left = $('[data-pair-done]')!;
    expect(left.querySelector('canvas[data-u2-robot-3d]')).not.toBeNull();   // 로봇 탭과 같은 회색 3D 모형(파란 시뮬 그림 아님)
    expect(left.querySelector('[data-u2-robot-art]')).toBeNull();
    expect(left.querySelector('[data-pair-serial]')!.textContent).toBe(SERIAL);
    expect(left.querySelector('[data-pair-name]')!.textContent).toBe('Go2-5678');
    const right = document.querySelectorAll('[data-u2="u2_3_done"] .addf-card')[1]!;
    expect(right.querySelector('h3')!.textContent).toBe('등록 정보');
    expect(right.textContent).not.toContain('정하지 않음');
    const go = right.querySelector<HTMLButtonElement>('[data-row="mission"] [data-u2-go-mission]')!;
    expect(go.textContent).toBe('임무 추가');
    await click(go);
    expect(keptMission.setupRobot).toEqual({ user: LEE.id, id: 'r-new' });
    expect(keptMission.robot).toBe('r-new');
    expect(location.hash).toBe('#/missions');
    keptMission.setupRobot = null; keptMission.robot = '';
  });
  it('기종 표기(mai 05:02): 서버 기본 id unitree_go2 를 그대로 보이지 않음', () => {
    expect(modelLabel('unitree_go2')).toBe('Unitree Go2');
    expect(modelLabel(' go2x ')).toBe('Go2 X');
    expect(modelLabel('some_new_model')).toBe('some new model');
    expect(modelLabel(null)).toBe('');
  });
  it('팀장 12/02 · 조정 12/03: 「입력 완료」 뒤 같은 단추 자리에 「폰에 전해졌어요 · <폰 이름>」 확인 칸(사라지지 않음) · 폰 합류 전 단추는 회색 잠금 + 「폰에서 QR 을 열어 주세요」', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await start(false, { phone: null });
    const lock = $<HTMLButtonElement>('.link-side .link-big')!;
    expect(lock.textContent).toBe('폰에서 QR 을 열어 주세요');
    expect(lock.disabled).toBe(true);
    expect(lock.classList.contains('inactive')).toBe(true);
    expect($('[data-link-sent]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove();
    await start();
    const sent = $('[data-link-sent]')!;
    expect(sent.textContent).toBe('폰에 전해졌어요·Galaxy S24');
    expect(sent.closest('.link-side')).not.toBeNull();
    expect(sent.querySelector('svg circle')).not.toBeNull();   // 글자 ✓ 아닌 앱 공통 확인 아이콘
    expect($('[data-link-btn]')).toBeNull();
    await tick(30_000);
    expect($('[data-link-sent]')).not.toBeNull();   // 시간이 지나도 사라지지 않음
  });
  it('GATE-3e7ffc55: 첫 QR 만들기가 503 이면 「QR 을 만드는 중」 을 거두고 까닭 · 「입력 완료」 다시 → QR 을 보임', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    offerFail = 1;
    await start();
    expect(scr()).toBe('u2_connect');
    expect($('[data-u2]')!.textContent).not.toContain('QR 을 만드는 중');
    expect($('.link-side [role="alert"]')!.textContent).toBe('잠시 뒤 다시 하세요.');
    await click($('[data-link-btn="입력 완료"]'));
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/pairing/offer')).toHaveLength(2);
    expect($('[data-u2-left]')!.textContent).toMatch(/^\d:\d\d 남음 · 한 번만 씀$/);
    expect($('[data-link-btn]')).toBeNull();
  });
});
