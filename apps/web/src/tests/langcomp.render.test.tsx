// 영어판 로봇 탭 · 폰 조종(11/29): 그린 화면에 남는 한글은 이름 · 지도 이름 · 서버 값뿐(조종 · 과열 · 정지 잠금 · 끊김 상태까지)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { Control } from '../screens/control';
import { Fix } from '../screens/missionsu6';
import { Hint, KEY_HINT, KEY_HINT_ZOOM, One, VIEWS } from '../screens/u4/robotu4';
import { ROBOTS, USERS, phoneList, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { setLang, syncLang } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {}, stop: (() => void) | null = null;
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let sm: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  sm = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); sm.mockRestore(); simTune(null); root = null; box?.remove(); stop?.(); stop = null; act(() => setLang('ko')); vi.useRealTimers(); });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function mount(user: string, robots: Robot[], hash: string, phone = false) {
  window.matchMedia = ((q: string) => ({ matches: phone && /max-width|pointer: coarse|hover: none/.test(q), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  stop = syncLang(box); act(() => setLang('en'));
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
  if (phone && hash === '#/drive') phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 옛 #/drive 목록은 메뉴 「로봇 연결」 로
}
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const seen = new Set<string>();
/** 남아도 되는 한글: 사람 · 지도 · 층 이름(시험 자료)과 그것이 섞인 글 */
const NAMES = /박OO|김OO|창고|공장|공정동|지형|코스|순찰| · draft$/;
async function dump(_tag: string) {
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  const left: string[] = [], tw = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) if (/[가-힣]/.test(n.nodeValue!) && !n.parentElement!.closest('[translate="no"]')) left.push(n.nodeValue!.trim());
  box.querySelectorAll('[aria-label],[title],[placeholder]').forEach((e) => { for (const a of ['aria-label', 'title', 'placeholder']) { const v = e.getAttribute(a); if (v && /[가-힣]/.test(v) && !e.closest('[translate="no"]')) left.push('@' + v); } });
  for (const x of left) seen.add(x);
}
const HOT = (t: number) => ({ temperature: [40, 41, 42, 43, t, 44, 45, 46, 47, 48, 49, 50] });

describe('영어판 화면에 남는 한글', () => {
  it('로봇 탭(대기 · 조종 · 과열 · 정지 잠금 · 끊김 · 단추)', async () => {
    seen.clear();
    const robots = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)).concat([{ id: 's9', name: 'K-09', owner: 'u-park', ownerName: '박OO', battery: 70, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true, serverDrive: true } as Robot]);
    mount('u-park', robots, '#/fleet'); serve('r7', 'r3', 's9');
    tick(500); await dump('u4-idle');
    click($('[data-u4-drive="take"]')!); act(() => { push('r7', { latched: false }); }); tick(300); await dump('u4-drive');
    act(() => push('r7', { robot_info: HOT(63) } as never)); tick(300); await dump('u4-hot');
    act(() => push('r7', { latched: true } as never)); tick(300); await dump('u4-latched');
    act(() => push('r7', { connection: 'OFFLINE' } as never)); tick(300); await dump('u4-off');
    for (const r of [...box.querySelectorAll<HTMLElement>('.rail .rcard')]) { click(r); tick(400); await dump('u4-pick'); }
    for (const b of [...box.querySelectorAll<HTMLElement>('button, [role="button"]')].slice(0, 80)) { try { click(b); tick(200); await dump('u4-btn'); } catch { /* */ } }
    expect([...seen].filter((x) => !NAMES.test(x))).toEqual([]);
  });
  it('로봇 이름은 사전 글과 같아도 그대로(이름 칸 · 레일 · 머리 · Codex P2)', async () => {
    const robots = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, name: '지도 스캔', serverDrive: true } : r));
    mount('u-park', robots, '#/fleet'); serve('r7', 'r3');
    tick(500); await dump('u4');
    click(box.querySelector<HTMLElement>('[data-robot-row="r7"]')!); tick(400); await dump('u4');
    expect(box.querySelector('[data-robot-row="r7"]')!.textContent).toContain('지도 스캔');
    expect(box.querySelector('[data-robot-head="r7"]')!.textContent).toContain('지도 스캔');
  });
  it('로봇 이름이 사전 글(「전체 정지」 · 「지도 스캔」)과 같아도 모든 자리에서 그대로(Codex 2 차 · 정지 고르기 · 관제 · 로봇 탭 · 폰)', async () => {
    const robots = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, name: '전체 정지', serverDrive: true } : r.id === 'r3' ? { ...r, name: '지도 스캔', owner: 'u-park', ownerName: '박OO' } : r));
    const has = (sel: string, name: string) => { const e = box.querySelector(sel); expect(e, sel).not.toBeNull(); expect(e!.textContent, sel).toContain(name); };
    mount('u-park', robots, '#/control'); serve('r7', 'r3', 'r1'); tick(800); await dump('ctl');
    has('[data-robot="r7"]', '전체 정지'); has('[data-robot="r3"]', '지도 스캔');
    click(box.querySelector<HTMLElement>('[data-stop]')!); tick(200); await dump('pick');
    const opts = [...box.querySelectorAll<HTMLOptionElement>('select[aria-label] option')].map((o) => o.textContent!);
    expect(opts.some((o) => o.startsWith('전체 정지'))).toBe(true);   // r7 줄은 이름 그대로(Stop everything 으로 바뀌지 않음)
    act(() => { location.hash = '#/fleet'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(600); await dump('u4');
    has('[data-robot-row="r7"]', '전체 정지'); has('[data-robot-row="r3"]', '지도 스캔');
    act(() => root?.unmount()); root = null; box.remove(); stop?.(); stop = null;
    mount('u-park', robots, '#/drive', true); serve('r7', 'r3'); tick(500); await dump('ph');
    const names = [...box.querySelectorAll('.dv-card .fh-row b, .fh-row b')].map((e) => e.textContent);
    expect(names).toContain('전체 정지');
  });
  it('관제 타일 이름 단추 글은 로봇 이름 그대로 · 정지 고르기의 서버 경유 꺼짐 안내는 이름만 남고 영어로(reviewer 05:34)', async () => {
    const robots = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, name: '전체 정지', serverDrive: true } : r.id === 'r3' ? { ...r, name: '지도 스캔', owner: 'u-park', ownerName: '박OO' } : r));
    box = document.createElement('div'); document.body.append(box); stop = syncLang(box); act(() => setLang('en'));
    const user = USERS.find((u) => u.id === 'u-park')!;
    act(() => { root = createRoot(box); root.render(<Control {...({ user, robot: robots[1], robots, pick() {}, go() {}, open: false, phone: false, setMe() {}, refresh() {} } as unknown as Parameters<typeof Control>[0])} />); });
    tick(300); await act(async () => {});
    const names = [...box.querySelectorAll('.ct-name')].map((e) => e.textContent);
    expect(names).toContain('전체 정지');
    expect(names).toContain('지도 스캔');
    act(() => root?.unmount()); root = null; box.remove(); stop?.(); stop = null;
    mount('u-park', robots, '#/control'); serve('r7', 'r3'); tick(500);
    click(box.querySelector<HTMLElement>('[data-stop]')!); tick(200); await act(async () => {});
    const line = box.querySelector('[data-stop-noserver="r3"]');
    expect(line).not.toBeNull();
    expect(line!.textContent).toBe('Real robot 지도 스캔 may have server-routed driving off · the stop is still sent and the result shows in the band below. If it does not reach the robot, stop it from the site phone or on site');
  });
  it('남은 일 다시 배정: 「고르지 않음」 이라는 로봇 이름은 그대로 · 빈 선택지만 None selected(Codex 3 차 P2)', async () => {
    box = document.createElement('div'); document.body.append(box); stop = syncLang(box); act(() => setLang('en'));
    const bad = { ...ROBOTS[0], id: 'r9', name: 'K-09', status: 'ERROR' } as Robot, end = new Date(Date.now() + 3600e3).toISOString();
    const f = { bad: [bad], busy: false, msg: null, pick() {}, items: [{ slot: { id: 's1', robot_id: 'r9', scenario_id: 'sc1', start: new Date().toISOString(), end, gait: null }, free: [{ robot_id: 'r3', robot_name: '고르지 않음' }], to: 'r3', battery: null }] };
    act(() => { root = createRoot(box); root.render(<Fix {...({ f, close() {}, names: () => undefined, rehearse() {} } as unknown as Parameters<typeof Fix>[0])} />); });
    await act(async () => {});
    expect(box.querySelector('[data-fix-to]')!.textContent).toBe('고르지 않음');
    click(box.querySelector<HTMLElement>('[data-fix-hand]')!); await act(async () => {});
    click(box.querySelector<HTMLElement>('[data-fix-picker] [data-pick-open]')!); await act(async () => {});   // 받을 로봇은 Pick 목록(AUDIT 6edddd09): 열어야 선택지가 있음
    expect([...box.querySelectorAll('[data-fix-picker] [role="option"]')].map((o) => o.textContent)).toEqual(['None selected', '고르지 않음']);
  });
  it('조종 칸 단축키 줄(D8): 낱말마다 영어 · 확대 칸 「2 지도」 는 한 칸 표지라 Map(lead 06:12)', async () => {
    box = document.createElement('div'); document.body.append(box); stop = syncLang(box); act(() => setLang('en'));
    act(() => { root = createRoot(box); root.render(<><p data-k="s"><Hint h={KEY_HINT} /></p><p data-k="z"><Hint h={KEY_HINT_ZOOM} /></p></>); });
    await act(async () => {});
    expect(box.querySelector('[data-k="s"]')!.textContent).toBe('WSUpDownLeftRightMoveADTurnSpaceStop1~4Small viewShift1~4Mode');
    expect(box.querySelector('[data-k="z"]')!.textContent).toBe('WSUpDownLeftRightMoveADTurnSpaceStop1~4Small viewShift1~4Mode');   // W95 GUARD 5: 큰 보기도 같은 글
  });
  it('조종 칸 보기 고르개 · 작은 칸 이름: 「지도」 단추도 한 칸 표지라 Map(W2 점검 06:57)', async () => {
    box = document.createElement('div'); document.body.append(box); stop = syncLang(box); act(() => setLang('en'));
    act(() => { root = createRoot(box); root.render(<p data-k="v">{VIEWS.map(([k, t]) => <span key={k}><One t={t} /></span>)}</p>); });
    await act(async () => {});
    expect([...box.querySelectorAll('[data-k="v"] > span')].map((e) => e.textContent)).toEqual(['Camera', 'LiDAR', 'Depth', 'Map']);   // W114 팀장 23:03 지도 맨 끝(옛 차례보다 이 결정이 이김)
  });
  it('폰 조종(조종 · 과열 · 임무 멈춤 · 정지 잠금 · 단추)', async () => {
    seen.clear();
    const robots = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
    mount('u-park', robots, '#/drive/r7', true); serve('r7');
    tick(500); await dump('ph-0');
    // 조종권 없이 보는 중: 임무 멈춤(PAUSED) 칩 · 카드가 영어로 그려지는지 먼저(Codex P2 · drive.tsx 는 !mine 일 때만 임무 칸)
    act(() => push('r7', { latched: false, run: { run_id: 'r', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as never)); tick(300); await dump('ph-run');
    expect($('.u1-st')!.textContent).toBe('Paused');
    act(() => push('r7', { run: null } as never)); tick(300);
    const b = [...box.querySelectorAll<HTMLElement>('button')].find((x) => /^Start driving$|^Drive$/.test(x.textContent!.trim()));
    expect(b).toBeTruthy(); click(b!);
    act(() => push('r7', { latched: false })); tick(500); await dump('ph-drive');
    act(() => push('r7', { robot_info: HOT(63) } as never)); tick(300); await dump('ph-hot');
    act(() => push('r7', { latched: true } as never)); tick(300); await dump('ph-latched');
    for (const x of [...box.querySelectorAll<HTMLElement>('button')].slice(0, 60)) { try { click(x); tick(200); await dump('ph-btn'); } catch { /* */ } }
    expect([...seen].filter((x) => !NAMES.test(x))).toEqual([]);
  });
});
