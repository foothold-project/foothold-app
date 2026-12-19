// 로봇 탭(PC) = 시안 u4_1 DOM 그대로(robotu4.tsx). 시안 글 · 칸 순서 · 키 배치 · STOP 늘 보임 · 값 없으면 틀 그대로 글을 비우거나 「없음」.
import { keptMission } from '../screens/keep';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
/** 정지 확인 근거(stop_applied true)를 갖춘 상태가 기본(05 API 「사람 STOP 확인은 true 일 때만」 · 「다시 시작」 은 확인 뒤에만 · 조정 14:49) */
const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
import { simTune } from '../phone';
import { COMBO_BLOCK, SIDE_BLOCK, axesOf, canDrive, tokStick } from '../serverdrive';
import { deadzone, keyStick, stickVelocity, teleopCaps } from '../../../contracts/teleop';
import { keyAxes } from '../simdrive';
import { MAINT_WORD, maintNote, IDLE_MISSION, NO_MAP_HERE, forgetBoards, barChipText, checkHead, checkLooks, driveLabel, hotBub, jointTip, railOrder, sideLabel, simTok, splatFrame } from '../screens/u4/robotu4';
import { seqLines, serialReadable } from '../screens/readycheck';
import { EN } from '../lang.en';
import { en, setLang } from '../lang';
import { mountSplat } from '../screens/u4/splatview';
import { CHIEF_NO_TAKE, rt } from '../rt';
import { clearLocalBell, pushIsland } from '../proto/toasts';
import { ApiFail, api } from '../api';
import { beforeRun } from '../screens/u4/route';
import u4css from '../screens/u4/u4.css?raw';
import drivecss from '../drive.css?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u5src from '../proto/u5.tsx?raw';
import driveSrc from '../drive.tsx?raw';
import { WALK_MIN_SPEED, resetPoseTracks } from '../proto/u5';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
/** W48(팀장 11:02 「기준을 '임무전' 인 상태는 지도 탭을 뺀다로 하자. 임무 중은 지도를 쓰잖아」): 지도 보기는 임무 중에만 있다. 지도 보기 · 2 키 · 키 줄 「2 지도」 를 보는 옛 시험은 임무 중 r7 로 */
const RUN_ON = ON.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
function mount(user: string, robots: Robot[] = ON) {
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
afterEach(() => { act(() => root?.unmount()); forgetBoards(); resetPoseTracks(); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 팀장 12/06 19:38 「조종 시작」 한 번: 풀기 확인 창은 없어짐. 다른 확인 창(일어서기 · 재개)이 열려 있으면 누름 */
const goIf = () => { const b = $('[data-u4-restart-go]'); if (b) click(b); };
/** 팀장 12/03 06:44: 보기 단추 · 1~4 키 = 작은 칸만 고름 · 작은 칸을 누르면 큰 칸과 맞바꿈. 옛 시험의 「단추 = 큰 칸」 은 고른 뒤 작은 칸 누름으로 */
const toMain = (v: string) => { click($(`.views .vsel [data-view="${v}"]`) ?? $(`[data-view="${v}"]`)!); const s = v === 'rgb' ? null : $(`.views .small[data-u4-sub-view="${v}"]`); if (s) click(s); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
function serve(...ids: string[]) {
  w = rtSock(); st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const MAP_LOCK = () => $('.views .vsel [data-view="map"]')!.getAttribute('aria-disabled');   // GATE 2e4e702c: 그릴 지도(지도 판 + 위치) 없으면 4 지도 잠금
// GATE 9c919caf: 4 지도는 지도 판을 실제로 받았을 때만(받기 전 · 404 · 오류 = 잠금) → 지도를 쓰는 시험은 판 받기를 흉내
const MAP_V = { id: 'v1', floor_id: 'f1', number: 3, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
  width: 3200, height: 2000, resolution: 1 / 3.5, origin: [-25 / 3.5, -1980 / 3.5, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
  reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-25T09:00:00Z' };
const verOk = () => { const v = vi.spyOn(api, 'version').mockResolvedValue(MAP_V as never); onTestFinished(() => v.mockRestore()); return v; };
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const lastAxes = () => { const a = w.of('cmd'); return (a[a.length - 1]?.axes as number[] | undefined)?.join(); };
/** 조종 시작 → 잠금 풀린 서 있는 로봇 */
function drive() {
  act(() => { push('r7', { latched: false }); });   // 12/07: 잠긴 채 받으면 「조종 시작」 이 풀기까지 하므로 풀린 로봇을 받는다(같은 끝 상태 · unlock 0)
  click($('[data-u4-drive="take"]')!);
  tick(100);
  // 11/30 00:53: 조종권을 받으면 큰 보기(뒤 2 m)가 열림 · 이 묶음의 옛 시험은 평소 화면에서 보므로 닫고 시작(열림 자체는 u4unlockresume 「조종 큰 보기」)
  if ($('.right')?.hasAttribute('data-u4-zoom')) { act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50); }
}

describe('로봇 탭 PC = 시안 u4_1', () => {
  it('시안 틀: 최상위 .pv.u4 · 머리줄 .bar 없음 · 왼쪽 목록 = 「로봇」 제목 + 「로봇 추가」 + 줄(이름 · 작은 글 · 배터리)뿐', () => {
    mount('u-park'); serve('r7');
    const top = $('[data-u4]')!;
    expect(top.className).toBe('proto u4');
    expect(top.querySelector('.bar')).toBeNull();
    const rail = $('.pane.rail')!;
    expect(text(rail.querySelector('.ttl'))).toBe('로봇 3');   // D1: 전체 수
    expect(text(rail.querySelector('.btns.addbtn'))).toBe('로봇 추가');
    const rows = $$('.rail .rcard');
    expect(rows.map((r) => r.getAttribute('data-r'))).toEqual(['Go2-1', 'Go2-3', 'Go2-7']);   // 팀장 01:15 상태 순 · 같은 단계는 이름 순
    expect(rows.map((r) => r.className)).toEqual(['rcard ', 'rcard ', 'rcard on']);
    expect(rows.map((r) => text(r.querySelector('small')))).toEqual(['실제 · 정지 잠금', '실제 · 2층 순찰 3/5 중', '실제 · 대기']);
    expect(rows.map((r) => text(r.querySelector('.mu2')))).toEqual(['–', '82', '80']);   // W133: 값 없음 = 「–」   // D2: 아이폰식 그림 안 숫자(정수 %)
    expect(rows.map((r) => r.querySelector('.bat')?.getAttribute('aria-label') ?? null)).toEqual([null, '배터리 82 %', '배터리 80 %']);
    click(rows[1]); expect($('.rail .rcard.on')!.getAttribute('data-r')).toBe('Go2-3');
    // 옛 집계 칸 · 담당/상태 고르기 · 경보 묶음은 없다
    expect(rail.querySelector('select')).toBeNull();
    expect(rail.querySelectorAll('.rcard').length + 2).toBe(rail.querySelectorAll('.ttl, .addbtn, .rcard').length);
  });

  it('D1 상태 묶음: 관제 배지와 같은 판정으로 임무 · 충전 · 점검 · 대기 묶음, 빈 묶음은 숨김, 칩으로 골라 보기 · 칩 수 = 묶음 수', async () => {
    const av = vi.spyOn(api, 'availability').mockImplementation(() => Promise.resolve({ items: [
      { robot_id: 'r3', state: 'CHARGING', demo: false, location_label: null, busy_slot_id: null, busy_label: null },
      { robot_id: 'r7', state: 'MAINTENANCE', demo: false, location_label: null, busy_slot_id: null, busy_label: '정비' },
    ] }) as never);
    mount('u-kim'); serve('r7', 'r3');   // 총괄 = 모든 로봇 상태를 받음(남의 로봇 요약만인 운영자는 상태 모름 = 대기 묶음)
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    const grp = () => $$('.rail .rgrp').map((g) => [g.getAttribute('data-rail-group'), text(g.querySelector('.rhead')), [...g.querySelectorAll('.rcard')].map((r) => r.getAttribute('data-r'))]);
    // 전체 = 임무 중 · 근무조 · 대기조(팀장 12/02 15:20). 조 값이 없고 8 대 아래면 모두 근무조 · 끊긴 Go2-1 은 따로 셈
    const shifts = () => $$('.rail .rgrp').map((g) => [g.getAttribute('data-rail-shift'), text(g.querySelector('.rhead')), [...g.querySelectorAll('.rcard')].map((r) => r.getAttribute('data-r'))]);
    expect(shifts()).toEqual([['duty', '근무조 2 · 연결 끊김 1', ['Go2-3', 'Go2-7', 'Go2-1']]]);
    click($('[data-rail-chip="idle"]')!);
    // 끊긴 Go2-1(정지 잠금)은 관제처럼 «연결 끊김» = 넷째 묶음에 남음
    expect(grp()).toEqual([['idle', '대기 0 · 연결 끊김 1', ['Go2-1']]]);
    click($('[data-rail-chip="charge"]')!); expect(grp()).toEqual([['charge', '충전 중 1', ['Go2-3']]]);   // W181: 대기 묶음 머리는 연결된 대기 · 끊긴 로봇을 따로 셈
    expect($$('.rchips [role="tab"]').map(text)).toEqual(['전체 3', '임무 0', '충전 1', '점검 1', '대기 1']);
    click($('[data-rail-chip="maint"]')!);
    expect(grp()).toEqual([['maint', '점검 중 1', ['Go2-7']]]);
    expect($('[data-rail-chip="maint"]')!.getAttribute('aria-selected')).toBe('true');
    click($('[data-rail-chip="run"]')!);
    expect(grp()).toEqual([['run', '임무 중 0', []]]);
    expect(text($('.rail .rnone'))).toBe('이 상태인 로봇이 없습니다');
    click($('[data-rail-chip="all"]')!);
    expect($$('.rail .rcard').length).toBe(3);   // 어떤 로봇도 사라지지 않음
    av.mockRestore();
  });

  it('Rail = 머리 줄을 눌러 그 조를 펼침(팀장 12/03 12:07 「이전 방식」 52b196ab · 휠 · 위아래 단추 없음)', () => {
    const shifted = ON.map((r, i) => ({ ...r, shiftGroup: i % 2 ? 'STANDBY' as const : 'ON_DUTY' as const }));
    mount('u-kim', shifted); serve(...shifted.map((r) => r.id));
    const open = () => $$('.rail .rgrp[data-open]').map((g) => g.getAttribute('data-rail-shift'));
    expect(open()).toEqual(['duty']);
    expect($('.rail [data-rail-pager]')).toBeNull();
    click($('.rail [data-rail-shift="rest"] .rhead')!);
    expect(open()).toEqual(['rest']);
    click($('.rail [data-rail-shift="duty"] .rhead')!);
    expect(open()).toEqual(['duty']);
  });

  it('Rail 한 화면 맞춤 · 스크롤바 없음(팀장 12/03 07:25 R10 · 12/05 15:39 · 2fd9b0fa 되살림): 칸을 넘으면 접고 끝에서 「외 N」, 칩 하나만 볼 때도', () => {
    // jsdom 은 배치가 없어 줄 하나 = 100 px, 칸 = 250 px 로 흉내(줄이 셋 이상이면 넘침)
    const proto = HTMLElement.prototype, sh = Object.getOwnPropertyDescriptor(proto, 'scrollHeight'), ch = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('rlist') ? 100 * this.querySelectorAll('.rcard').length : 0; } });
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('rlist') ? 250 : 0; } });
    try {
      const shifted = ON.map((r) => ({ ...r, shiftGroup: 'ON_DUTY' as const }));
      mount('u-kim', shifted); serve(...shifted.map((r) => r.id));
      const fits = () => $('.rail .rlist')!.scrollHeight <= $('.rail .rlist')!.clientHeight;
      const names = () => [...$$('.rail .rcard').map((r) => r.getAttribute('data-r')!), ...$$('.rail .rpeek [translate="no"]').map(text)].join(' · ');
      // 고르기 전: 근무조도 접힘 → 한 화면 · 로봇은 「외 N」 줄에 남음(사라지지 않음)
      expect(fits()).toBe(true);
      for (const r of shifted) expect(names()).toContain(r.name);
      // 근무조 머리를 눌러 고른 뒤: 끝에서 한 대씩 「외 N」
      click($('.rail [data-rail-shift="duty"] .rhead')!);
      expect(fits()).toBe(true);
      expect($('.rail [data-rail-peek="duty"]')).not.toBeNull();
      // 칩 하나만 볼 때(옛: 16 줄 스크롤): 한 줄 줄 → 끝에서 「외 N」
      click($('[data-rail-chip="all"]')!);
      const chip = $$('.rchips [role="tab"]').find((x) => !/ 0$/.test(text(x)) && x.getAttribute('data-rail-chip') !== 'all')!;
      click(chip);
      expect(fits()).toBe(true);
      expect($('.rail .rgrp[data-compact]')).not.toBeNull();
    } finally {
      if (sh) Object.defineProperty(proto, 'scrollHeight', sh); else delete (proto as { scrollHeight?: number }).scrollHeight;
      if (ch) Object.defineProperty(proto, 'clientHeight', ch); else delete (proto as { clientHeight?: number }).clientHeight;
    }
    expect(u4css).not.toMatch(/\.u4 \.rlist\{[^}]*scrollbar-width:thin/);
    expect(u4css).toContain('.u4 .rlist::-webkit-scrollbar{display:none}');
  });

  it('Rail 「외 N」 줄을 누르면 접힌 로봇이 차례로 나와 고를 수 있음(Codex VERIFY-ROBOTTAB-1931 K-19) · 근무조 펼침 · 칩 하나', () => {
    const proto = HTMLElement.prototype, sh = Object.getOwnPropertyDescriptor(proto, 'scrollHeight'), ch = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('rlist') ? 100 * this.querySelectorAll('.rcard').length : 0; } });
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('rlist') ? 250 : 0; } });
    try {
      const shifted = ON.map((r) => ({ ...r, shiftGroup: 'ON_DUTY' as const }));
      mount('u-kim', shifted); serve(...shifted.map((r) => r.id));
      const cards = () => $$('.rail .rcard').map((r) => r.getAttribute('data-r')!);
      /** 「외 N」 을 눌러 가며 모든 로봇이 한 번은 카드로 나오는지 · 한 화면은 그대로 */
      const reachAll = (peek: string) => {
        const seen = new Set(cards());
        for (let i = 0; i < shifted.length && seen.size < shifted.length; i++) {
          const p = $(`.rail [data-rail-peek="${peek}"]`)!;
          expect(p.getAttribute('role')).toBe('button');
          click(p);
          expect($('.rail .rlist')!.scrollHeight).toBeLessThanOrEqual(250);
          cards().forEach((n) => seen.add(n));
        }
        expect([...seen].sort()).toEqual(shifted.map((r) => r.name).sort());
      };
      click($('.rail [data-rail-shift="duty"] .rhead')!);
      expect($('.rail [data-rail-peek="duty"]')).not.toBeNull();
      reachAll('duty');
      // 앞에 나온 접혔던 로봇을 누르면 골라짐
      const last = shifted.find((r) => cards().includes(r.name) && r.name !== cards()[0])!;
      click($(`.rail .rcard[data-r="${last.name}"]`)!);
      expect($(`.rail .rcard[data-r="${last.name}"]`)!.className).toContain('on');
      // 칩 하나만 볼 때도 같은 길
      const chip = $$('.rchips [role="tab"]').find((x) => !/ 0$/.test(text(x)) && x.getAttribute('data-rail-chip') !== 'all')!;
      const group = chip.getAttribute('data-rail-chip')!;
      click(chip);
      if ($(`.rail [data-rail-peek="${group}"]`)) {
        const before = cards();
        click($(`.rail [data-rail-peek="${group}"]`)!);
        expect(cards()).not.toEqual(before);
      }
    } finally {
      if (sh) Object.defineProperty(proto, 'scrollHeight', sh); else delete (proto as { scrollHeight?: number }).scrollHeight;
      if (ch) Object.defineProperty(proto, 'clientHeight', ch); else delete (proto as { clientHeight?: number }).clientHeight;
    }
  });

  it('머리: 이름 · 칩 넷(연결 · 모드 · 배터리 · 온도) 순서 · 조종자는 알림 섬 알약(W111) · 오른쪽 탭 조종 · 점검 · 로봇 설정', () => {
    mount('u-park'); serve('r7');
    const hdr = $('.hdr')!;
    expect(text(hdr.querySelector('[data-robot-name]'))).toBe('Go2-7');
    expect(hdr.querySelector('[data-robot-kind]')!.getAttribute('data-robot-kind')).toBe('real');   // A1: 아무도 안 쥔 로봇의 섬 한 줄(조종 가능할 때) expect(text(hdr.querySelector('[data-robot-kind]'))).toBe('실제');   // A1: 실기 「· 실제」 초록 · 시뮬 「· 시뮬」 파랑 · 데모 = 관제 데모 칩
    expect($$('.hdr .st').map((s) => s.getAttribute('data-cell'))).toEqual(['link', 'mode', 'battery', 'temp']);
    expect($$('.hdr .st small').map(text)).toEqual(['', '', '', '']);   // W124: 값이 없는 칸은 덧말 없음(왕복 없음 · 모드 모름 · 온도 없음)   // 모드 칸 둘째 줄 = 순정 · 저수준(보고 전 모름 = 비움 · 「모름 · 모드 확인 못 함」 같은 말 두 번 없음 · GUARD bf53a6ee W120)   // 왕복 ms · 남은 시간은 서버 값이 없어 비움
    expect(text($('[data-cell="mode"]'))).toMatch(/^모름/);   // 걷기 모드 보고(state.gait) 전 = 모름(W115 · 옛 「없음」)
    act(() => { push('r7', { control: 'FACTORY' } as Partial<ScreenState>); });
    expect(text($('[data-cell="mode"] small'))).toBe('');   // W124: 모드 모름 = 덧말 없음(「모름 · 순정」 두 말 없음)
    act(() => { push('r7', { control: 'LOWLEVEL', gait: { gait: 'sport', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>); });
    expect(text($('[data-cell="mode"] small'))).toBe('저수준 (START)');
    act(() => { push('r7', { gait: { gait: 'ame2', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>); });   // AME-2 전환 성공 뒤: 고른 모드 이름 하나(「AME-2 · 저수준 (START)」 아님 · Codex 16:28)
    expect(text($('[data-cell="mode"]'))).toBe('AME-2');
    expect(text($('[data-cell="mode"] small'))).toBe('');
    act(() => { push('r7', { gait: null } as unknown as Partial<ScreenState>); });
    act(() => { push('r7', { control: null } as Partial<ScreenState>); });
    expect(text($('[data-cell="mode"] small'))).toBe('');
    expect(text($('[data-cell="mode"]'))).toBe('AME-2');   // 팀장 12/03 14:53: 연결 중 보고가 비면(앉음 등) 마지막으로 알린 모드 그대로 · 처음부터 모를 때만 「모름」(위 첫 줄)
    expect($('[data-cell="mode"]')!.getAttribute('title')).toBe('Shift + 1 ~ 4');
    expect($$('[data-a23="mode"]')).toEqual([$('[data-cell="mode"]')]);   // A23 시험표 이름(모드 칩 하나)
    act(() => { push('r7', { gait: { gait: 'sport', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>); });
    expect(text($('[data-cell="mode"]'))).toMatch(/^Sports/);
    expect(text($('[data-cell="battery"]'))).toMatch(/^80/);
    expect($('[data-cell="battery"] [data-bat]')!.getAttribute('data-bat')).toBe('80');
    expect($('[data-cell="battery"] .bat')).toBeNull();   // 팀장 20:03 · 14: 머리 칸은 아이폰식 그림 말고 옆 칸처럼 글(「80 %」)
    expect($('[data-cell="holder"]')).toBeNull(); expect($('[data-u4-isle-lease]')).toBeNull();   // 아무도 안 쥠 = 조종권 알약 없음(W111)
    expect($$('.hdr .seg2 span').map(text)).toEqual(['조종', '점검', '로봇 설정']);
    act(() => { push('r7', { gait: { gait: 'start', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>); });
    expect(text($('[data-cell="mode"]'))).toMatch(/^START/);
  });

  it('관절값 없는 로봇: speed ≥ WALK_MIN_SPEED(관제 타일과 같은 문턱)면 다리를 걷기 꼴로, 0 이면 선 자세 · 관절값 · 엎드림이 이김', () => {
    mount('u-park'); serve('r7');
    const legs = () => $('.stage3d')!.getAttribute('data-u4-legs'), note = () => $('[data-u4-jointnote]')!;
    act(() => { push('r7', { speed: 0.3, posture: { state: 'STANDING' } } as unknown as Partial<ScreenState>); });
    expect(legs()).toBe('walk');
    expect([note().getAttribute('data-u4-jointnote'), text(note())]).toEqual(['walk', '관절값이 없어 걷는 속도로 걷기 꼴을 그림']);
    expect(text($('[data-u4-walk]'))).toContain('걷는 중 · 0.3 m/s');
    expect($('[data-a23="speed"]')).toBe($('[data-u4-walk]'));   // A23 실기 시험표 자리: PC 적용 속도 칸(폰 속도 칸과 같은 이름)
    act(() => { push('r7', { speed: WALK_MIN_SPEED - 0.01 }); }); expect(legs()).toBe('stand');
    act(() => { push('r7', { speed: WALK_MIN_SPEED }); }); expect(legs()).toBe('walk');
    act(() => { push('r7', { speed: 0 }); });
    expect(legs()).toBe('stand'); expect(text($('[data-u4-walk]'))).toBe('서 있음');
    act(() => { push('r7', { speed: 0.3, posture: { state: 'LYING' } } as unknown as Partial<ScreenState>); }); expect(legs()).toBe('down');
    const N = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}_joint`));
    act(() => { push('r7', { robot_info: { joints: { names: N, positions: N.map(() => 0.5), age_s: 0 } } } as unknown as Partial<ScreenState>); });
    expect(legs()).toBe('q');
    expect(u4src).not.toMatch(/sp < 0\.05/);   // 로봇 탭 안의 따로 둔 문턱은 없음
  });

  it('시뮬 줄도 보통 줄(W98 · 시안 u4_1 · R-22): 점선 없음 · 고르면 다른 줄과 같은 초록', () => {
    const flat = u4css.replace(/\s+/g, ' ');
    expect(flat).toContain('.proto .u4 .rail .rcard.rehearse:not(.on){border:0;color:inherit}');
    expect(flat).toContain('.proto .u4 .rail .rcard.on.rehearse{background:rgba(0,195,137,.10);border:1px solid rgba(0,195,137,.45);color:inherit}');
    expect(flat).not.toContain('dashed #4C9BFF}');
  });

  it('가운데 3D · 아래 알약 · 오른쪽 보기(지도 · 카메라 · 라이다 · 깊이) · 작은 칸 · 정지 Space · 키 줄 · 동작 일곱 · 글은 시안 그대로', () => {
    mount('u-park'); serve('r7');
    expect($('.stage3d canvas#go2')).not.toBeNull();
    expect($('.stage3d .hint')!.textContent).toBe('끌어서 돌려 보기');   // W98 시안 u4_1 오른쪽 위 안내(옛 W71 뺌) · 옮기면 「뒤 2 m」(RearBack)
    expect($('[data-u4-home3d]')).toBeNull();
    // 3D 칸 아래 안내는 받은 값 그대로(팀장 11-28 19:17): 관절값 없음 → 서기 · posture LYING → 자세 값 · 관절값 → 실제 관절값
    const note = () => $('[data-u4-jointnote]')!;
    expect([note().getAttribute('data-u4-jointnote'), text(note())]).toEqual(['none', '']);   // W133(mai 03:56): 빈 상태 글 대신 「–」
    act(() => { push('r7', { posture: { state: 'LYING' } } as unknown as Partial<ScreenState>); });
    expect([note().getAttribute('data-u4-jointnote'), text(note())]).toEqual(['posture', '관절값이 없어 자세 값(엎드림)으로 그림']);
    const N = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}_joint`));
    act(() => { push('r7', { robot_info: { joints: { names: N, positions: N.map(() => 0.5), age_s: 0 } } } as unknown as Partial<ScreenState>); });
    expect([note().getAttribute('data-u4-jointnote'), text(note())]).toEqual(['q', '']);   // W181: 관절값 설명(개발자 말) 뺌
    act(() => { push('r7', { posture: { state: 'STANDING' }, robot_info: {} } as unknown as Partial<ScreenState>); });
    expect(text($('[data-u4-walk]'))).toBe('서 있음');
    expect($$('.views .vsel span').map(text)).toEqual(['카메라', '라이다', '깊이', '지도']);   // 숫자 키 차례 1~4 · 지도 맨 끝 · 임무 전 4 지도는 회색 잠금(W114 팀장 23:03 · 23:05 · 옛 D10 차례 · W48 숨김 · DESIGN-RULES 기준선보다 이 결정이 이김)
    expect($('.views .vsel [data-view="map"]')!.getAttribute('aria-disabled')).toBeNull();   // 팀장 12/05 22:00: 지도 없어도 잠그지 않음(빈 3D 공간)
    // 팀장 05:24 D7: 처음 열면 앞 카메라가 큰 칸, 지도는 작은 칸(폰 u1_2 와 같은 차례)
    expect($('[data-u4-big="rgb"]')).not.toBeNull();
    expect($('.vsel [data-view].on')!.getAttribute('data-view')).toBe('lidar');   // 단추 불 = 작은 칸 보기(1~4 키 · 팀장 12/03 06:44)
    expect(text($('.views .small .cl'))).toBe('라이다');   // 실기 · 임무 없음 = 작은 칸 라이다(팀장 23:07 · 임무 중 · 시뮬은 지도)
    expect($('.views .small [data-lidar-map]')).not.toBeNull();
    expect(text($('.views .vstop'))).toBe('정지Space');
    expect($('.ctl .keys')!.textContent).toBe('WS위아래좌우이동AD돌기Space정지1~4작은 칸Shift1~4모드');   // W95 GUARD 5 「방향키」   // 임무 전도 1~4(4 지도 잠금 · W114 팀장 23:05)   // 한 줄에 맞게 짧은 말 · 긴 뜻은 title(조정 20:07)
    expect($$('.ctl .keys .khint > span').map((x) => x.title)).toEqual(['W ↑ 앞 · S ↓ 뒤 · ← → 옆걸음 · 앞과 A 또는 D 를 같이 누르면 앞으로 가며 돕니다', '제자리 돌기', '정지', '작은 칸 바꾸기 · 1 카메라 · 2 라이다 · 3 깊이 · 4 지도 · 작은 칸을 누르면 큰 칸과 맞바꿈', 'Shift + 1 ~ 4 걷기 모드']);   // 짧은 글(팀장 05:24 D10) · 긴 뜻은 title
    expect($$('.ctl .keys kbd').map(text)).toEqual(['W', 'S', '위', '아래', '좌', '우', 'A', 'D', 'Space', '1', '4', 'Shift', '1', '4']);   // 임무 전도 같은 줄(W114)
    expect($$('.deck .stick').length).toBe(2);
    expect($$('.deck .act > div').map((d) => d.childNodes[1].textContent)).toEqual(['앉기', '일어서기', '엎드리기', '기지개', '악수', '하트', '인사']);
    expect($$('.deck .act > div em').map(text)).toEqual(['R1+B', 'L2+A', 'L2+A', 'R2+A', 'R2+B', 'R2+Y', 'L1+A']);   // 팀장 12/02 15:20 일어서기 = L2+A (옛 W181: 일어서기 키는 키 표 정본(agent actions.py LOWLEVEL)에 없어 글 없음(옛 엎드리기와 같은 L2+A) · 인사 = L1+A(순정 · 저수준 막음 없음 · 팀장 12/01 00:09)
    click($$('.views .vsel span')[1]); click($('.views .small')!);   // 라이다 고름 → 작은 칸 누름 = 라이다를 크게 · 작은 칸은 앞 카메라(팀장 12/03 06:44 · 임무 전 · 지도 칸 없음 · W48 팀장 11:02)
    expect($('[data-u4-big="lidar"]')).not.toBeNull();
    expect(text($('.views .small .cl'))).toBe('앞 카메라');
  });

  it('상태 칩에 초점이 있어도 Space 는 STOP 만(칩은 Enter 로) · Codex 재검토 11-29 안전', () => {
    mount('u-park'); serve('r7'); drive();
    const chip = $('[data-rail-chip="maint"]') as HTMLElement;
    act(() => { chip.focus(); });
    act(() => { chip.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    act(() => { chip.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    expect(w.of('stop').filter((m) => m.robot === 'r7').length).toBe(1);
    expect(chip.getAttribute('aria-selected')).toBe('false');
    act(() => { chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); });
    expect(chip.getAttribute('aria-selected')).toBe('true');
  });
  it('한 자리 규칙: Space 는 어느 단추 · 칩에 초점이 있어도 STOP 만 · 그 요소의 Space 처리(React · 직접)는 받지 않음 · 입력 칸은 글자', () => {
    mount('u-park'); serve('r7'); drive();
    const host = $('.rail')!, fake = document.createElement('span'), got: string[] = [];
    fake.setAttribute('role', 'button'); fake.tabIndex = 0; fake.addEventListener('keydown', (e) => got.push(`down ${e.key}`)); fake.addEventListener('keyup', (e) => got.push(`up ${e.key}`));
    host.append(fake);
    act(() => { fake.focus(); });
    act(() => { fake.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    act(() => { fake.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    expect(w.of('stop').filter((m) => m.robot === 'r7').length).toBe(1);
    expect(got).toEqual([]);
    act(() => { fake.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); });
    expect(got).toEqual(['down Enter']);   // 다른 키는 그대로
    const inp = document.createElement('input'); host.append(inp);
    const typed = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }), seenIn: string[] = [];
    inp.addEventListener('keydown', (e) => seenIn.push(e.key));
    act(() => { inp.focus(); inp.dispatchEvent(typed); });
    expect(seenIn).toEqual([' ']); expect(typed.defaultPrevented).toBe(false);
    expect(w.of('stop').filter((m) => m.robot === 'r7').length).toBe(1);
    fake.remove(); inp.remove();
  });
  it('실시간 정보: metrics 만 바뀌어도 다시 그림(Codex 재검토 · rt onState 바뀜 검사) · W106 본체 온도 줄 없음', () => {
    mount('u-park'); serve('r7');
    const cam = () => text($('[data-metric-row="cam_fps"] td'));   // W95 GUARD 7: 칩 줄 없이 표 하나
    act(() => { push('r7', { metrics: { cam_fps: 30 } } as never); });
    expect(cam()).toMatch(/ 30 fps$/);
    act(() => { push('r7', { metrics: { cam_fps: 1 } } as never); });
    expect(cam()).toMatch(/ 1 fps$/);
    expect($('[data-metric-row="cam_fps"]')!.className).toBe('bad');
    act(() => { push('r7', { robot_info: { temperature: { body: [40] } } } as never); });
    expect($('[data-metric-row="body"]')).toBeNull();   // W106 센서 흐름만: 온도는 위 상태 줄
  });
  it('실시간 정보 비교는 그 칸이 붙은 로봇만(Codex P3 rt.ts:288): 탭을 떠나면 metrics 만 바뀐 state 로 다시 그리지 않음 · 돌아오면 IMU 만 바뀌어도 다시 그림', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { metrics: { cam_fps: 30 }, robot_info: { temperature: { body: [40] } } } as never); });   // robot_info 가 처음 생기는 것은 상세 서랍 값(shown)이라 미리 둠
    expect(text($('[data-metric-row="cam_fps"] td'))).toMatch(/ 30 fps$/);
    act(() => { location.hash = '#/settings'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect($('[data-u4-metrics]')).toBeNull();
    let n = 0; const off = rt.subscribe(() => { n++; });
    act(() => { push('r7', { metrics: { cam_fps: 1 }, robot_info: { temperature: { body: [70] } } } as never); });
    expect(n).toBe(0);                                                        // 보이는 칸이 없으면 비교도 다시 그림도 없음
    expect((rt.get('r7').state as { metrics?: { cam_fps?: number } }).metrics?.cam_fps).toBe(1);   // 날 state 는 그대로 담음
    off();
    act(() => { location.hash = '#/fleet'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(text($('[data-metric-row="cam_fps"] td'))).toMatch(/ 1 fps$/);          // 돌아오면 담아 둔 값
    act(() => { push('r7', { metrics: { cam_fps: 1, imu_hz: 500 } } as never); });
    expect(text($('[data-metric-row="imu_hz"] td'))).toBe('500 Hz');            // IMU 만 바뀌어도 다시 그림
  });
  it('실시간 정보: 보이는 글 · 색이 같으면 다시 그리지 않음(4.8 → 4.9 fps), 색만 바뀌어도 다시 그림(Codex)', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { metrics: { cam_fps: 4.8 } } as never); });
    let n = 0; const off = rt.subscribe(() => { n++; });
    act(() => { push('r7', { metrics: { cam_fps: 4.9 } } as never); });
    expect(n).toBe(0);
    expect(text($('[data-metric-row="cam_fps"] td'))).toMatch(/ 5 fps$/);
    act(() => { push('r7', { metrics: { cam_fps: 4.2 } } as never); });   // 「5」 → 「4」 글이 바뀜
    expect(n).toBeGreaterThan(0);
    expect(text($('[data-metric-row="cam_fps"] td'))).toMatch(/ 4 fps$/);
    expect($('[data-metric-row="cam_fps"]')!.className).toBe('');   // 4 초과라 색 없음
    n = 0;
    act(() => { push('r7', { metrics: { cam_fps: 3.9 } } as never); });   // 글은 「4 fps」 그대로 · 색만 주의로
    expect(n).toBeGreaterThan(0);
    expect($('[data-metric-row="cam_fps"]')!.className).toBe('warn');
    off();
  });
  it('STOP 은 늘 보인다: 조종 전 · 조종 중 · 정지 잠금 · 연결 끊김. 누르면 이 로봇 정지 요청', () => {
    mount('u-park'); serve('r7');
    expect($('.views .vstop')).not.toBeNull();
    drive();
    expect($('.views .vstop')).not.toBeNull();
    click($('.views .vstop')!);
    expect(w.of('stop').filter((m) => m.robot === 'r7').length).toBe(1);
    // 시안 u4_9 정지됨: 정지 칸 자리에 「다시 시작」 · 「Damping」, 조종 줄 · 손잡이 흐림, 위에 「정지됨」. Space 정지는 그대로 나간다
    expect($('.views .vstop')).toBeNull();
    expect(text($('[data-u4-restart]'))).toBe('힘 빼기');   // W133(mai 03:14): 한국어 = 「힘 빼기」 하나(폰과 같게)   // W95: 「정지 풀기」 없앰 · 「조종 시작」 이 풂(팀장 11/30 17:24 · GUARD 2)
    expect($('[data-u4-isle-go]')!.hasAttribute('data-u4-drive-unlock')).toBe(true); expect(text($('[data-u4-isle-go]'))).toBe('조종 시작'); expect(text($('[data-u4-drive]'))).toBe('조종 끝내기');   // W133: 풀기는 섬 「조종 시작」 · 조종 단추 자리는 「조종 놓기」
    expect(text($('[data-u4-stopped]'))).toBe('정지 잠금 중입니다.');   // W181: 옆 단추 「조종 시작」 과 겹말 없이 「정지 잠금」 만(옛 W127 LATCH_LINE) · 「한 번 더 누르면 엎드려」 는 첫 누름 때 잠깐
    expect($('.ctl')!.className).toBe('ctl dim'); expect($('.deck')!.className).toBe('deck joybig dim');
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(w.of('stop').filter((m) => m.robot === 'r7').length).toBe(2);
    // 다시 시작 = 잠금 해제 요청 → 해제 대기 → 풀리면 정지 칸이 다시
    click($('[data-u4-drive-unlock]')!);   // 12/07: 창 없이 한 번
    expect(w.of('unlock').map((m) => m.robot)).toEqual(['r7']);
    expect(text($('[data-u4-stopped]'))).toBe('정지 잠금 중입니다. 잠금을 푸는 중입니다. 로봇 확인을 기다리고 있습니다.');   // W181: 관제 타일과 같은 함수(latchLine)
    tick(3000);
    expect(text($('[data-u4-stopped]'))).toBe('정지 잠금 중입니다. 로봇이 잠금 풀림을 알려 오지 않았으니 다시 눌러 주세요.');   // W181: 옛 「로봇이 정지 확인을 못 해」 는 관제 타일 「로봇 정지 확인」 과 반대 말
    act(() => { push('r7', { latched: false }); });
    expect($('.views .vstop')).not.toBeNull(); expect($('[data-u4-stopped]')).toBeNull();
    act(() => { push('r7', { connection: 'OFFLINE' }); });
    expect($('.views .vstop')).not.toBeNull();
  });

  it('조종권을 쥔 동안은 입력이 없어도 명령(0)을 끊김 없이 보낸다 · 서버 15 초 heartbeat 안쪽', () => {
    mount('u-park'); serve('r7'); drive();
    const n0 = w.of('cmd').length;
    tick(15000);
    expect(w.of('cmd').length - n0).toBeGreaterThanOrEqual(15000 / 50 - 2);
    expect(lastAxes()).toBe('0,0,0');
  });

  // 키 배치(팀장 11-28 17:25): ↑ · W 앞 · ↓ · S 뒤 · ← → 옆걸음 · A D 돌기 · Q E 는 아무 동작 없음. 떼면 0 · 창 흐림에 0
  it('키 뜻: ↑ · W 앞으로 · ↓ · S 뒤로 · ← → 옆걸음 · A D 돌기 · Q E 없음 · 창 흐림이면 0', () => {
    mount('u-park'); serve('r7'); drive();
    expect(text($('[data-u4-drive]'))).toBe('조종 끝내기');   // W133
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    key('keyup', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'KeyW'); tick(60); expect(lastAxes()).toBe('1.5,0,0'); key('keyup', 'KeyW'); tick(60);
    key('keydown', 'KeyA'); tick(60); expect(Number(lastAxes()!.split(',')[2])).toBeGreaterThan(0); expect(lastAxes()!.split(',').slice(0, 2)).toEqual(['0', '0']); key('keyup', 'KeyA'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'KeyD'); tick(60); expect(Number(lastAxes()!.split(',')[2])).toBeLessThan(0); key('keyup', 'KeyD'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'ArrowDown'); tick(60); expect(lastAxes()).toBe('-1.5,0,0'); key('keyup', 'ArrowDown'); tick(60);
    key('keydown', 'KeyS'); tick(60); expect(lastAxes()).toBe('-1.5,0,0'); key('keyup', 'KeyS'); tick(60);
    key('keydown', 'ArrowLeft'); tick(60); expect(Number(lastAxes()!.split(',')[1])).toBeGreaterThan(0); expect(lastAxes()!.split(',')[2]).toBe('0'); key('keyup', 'ArrowLeft'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'ArrowRight'); tick(60); expect(Number(lastAxes()!.split(',')[1])).toBeLessThan(0); expect(lastAxes()!.split(',')[2]).toBe('0'); key('keyup', 'ArrowRight'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'ArrowUp'); key('keydown', 'KeyA'); tick(60); { const [x, y, z] = lastAxes()!.split(',').map(Number); expect([x, y]).toEqual([1.5, 0]); expect(z).toBeGreaterThan(0); }   // ↑+A = 앞으로 가며 돌기(키 줄 안내와 같음)
    key('keyup', 'KeyA'); key('keyup', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'KeyQ'); tick(60); expect(lastAxes()).toBe('0,0,0'); key('keyup', 'KeyQ'); tick(60);   // Q · E 는 뺌
    key('keydown', 'KeyE'); tick(60); expect(lastAxes()).toBe('0,0,0'); key('keyup', 'KeyE'); tick(60);
    key('keydown', 'ArrowRight'); tick(60); expect(Number(lastAxes()!.split(',')[1])).toBeLessThan(0);
    act(() => { window.dispatchEvent(new Event('blur')); }); tick(60); expect(lastAxes()).toBe('0,0,0');   // 창 흐림 = 0
    key('keyup', 'ArrowRight'); tick(60);
    expect(lastAxes()).toBe('0,0,0');
  });

  it('Damping 두 번 누르기: 페이지 연 직후(시계 3 초 안) 한 번 누름은 Damp 를 보내지 않고 안내만 · 3 초 안 두 번째에 하나', () => {
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    expect(performance.now()).toBeLessThan(3000);   // 페이지 시계가 막 시작된 때(옛 처음 값 0 이면 여기서 바로 Damp)
    click($('[data-u4-damp]')!);
    expect(w.of('action').filter((m) => m.action === 'Damp')).toHaveLength(0);
    expect(text($('[data-u4-why]'))).toBe('한 번 더 누르면 엎드려 힘을 뺍니다');
    tick(500);
    click($('[data-u4-damp]')!);
    expect(w.of('action').filter((m) => m.action === 'Damp')).toHaveLength(1);
  });

  it('Damping: 한 번 누른 뒤 단추가 사라졌다가(정지 풀림) 3 초 안에 다시 나타나면 첫 누름은 안내만 (검토 00:41)', () => {
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    tick(4000);
    click($('[data-u4-damp]')!);
    expect(w.of('action').filter((m) => m.action === 'Damp')).toHaveLength(0);
    act(() => { push('r7', { latched: false }); });
    expect($('[data-u4-damp]')).toBeNull();
    act(() => { push('r7', { latched: true }); });
    tick(500);
    click($('[data-u4-damp]')!);
    expect(w.of('action').filter((m) => m.action === 'Damp')).toHaveLength(0);
    click($('[data-u4-damp]')!);
    expect(w.of('action').filter((m) => m.action === 'Damp')).toHaveLength(1);
  });

  it('Damping: 한 번 누른 뒤 엎드림 · 조종권 잃음으로 단추가 사라졌다가 3 초 안에 다시 나타나도 첫 누름은 안내만 (검토 00:47)', () => {
    const damps = () => w.of('action').filter((m) => m.action === 'Damp').length;
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    tick(4000);
    click($('[data-u4-damp]')!); expect(damps()).toBe(0);
    act(() => { push('r7', { posture: { state: 'LYING' } } as unknown as Partial<ScreenState>); });
    expect($('[data-u4-damp]')).toBeNull();
    act(() => { push('r7', { posture: { state: 'STANDING' } } as unknown as Partial<ScreenState>); });
    tick(300);
    click($('[data-u4-damp]')!); expect(damps()).toBe(0);   // 엎드림으로 사라졌다 나타남 → 안내만
    act(() => { w.recv(lease('r7', null)); });
    expect($('[data-u4-damp]')).toBeNull();
    act(() => { w.recv(lease('r7', PARK, 'L-again')); });   // 정지 잠금(latched)은 그대로 · 조종권만 다시
    expect($('[data-u4-damp]')).not.toBeNull();
    click($('[data-u4-damp]')!); expect(damps()).toBe(0);   // 조종권 잃음으로 사라졌다 나타남 → 안내만
    click($('[data-u4-damp]')!); expect(damps()).toBe(1);
  });

  it('동작 단추: 조종 전이면 까닭만 · 조종 중이면 서버로 그 동작 하나 · START 중 앉은 뒤 일어서기 = RiseSit(팀장 11/30 01:12)', () => {
    mount('u-park'); serve('r7');
    click($('[data-u4-act="Sit"]')!);
    // W109(팀장 21:32): 조종권 없이 누르면 섬이 펼쳐 「조종하려면 조종권 회수」 한 곳만(아래 말풍선 「조종 시작 후 …」 는 띄우지 않음)
    expect(text($('[data-u4-alert] [data-u4-peek]'))).toBe('조종 시작을 먼저 누르세요');   // 아무도 안 쥔 로봇(GUARD d7ad3456)
    expect(text($('[data-u4-why]'))).toBe('');
    expect(w.of('action').length).toBe(0);
    drive();
    click($('[data-u4-act="Sit"]')!);
    expect(w.of('action').map((m) => m.action)).toEqual(['Sit']);
    act(() => { push('r7', { control: 'LOWLEVEL' } as Partial<ScreenState>); });
    expect($('[data-u4-act="StandUp"]')!.className).not.toBe('no');   // START 에서도 막지 않음(W116 · 팀장 12/01 00:09)
    click($('[data-u4-act="StandUp"]')!);
    expect(w.of('action').map((m) => m.action)).toEqual(['Sit', 'RiseSit']);
  });

  it('로봇 0대: 시안 틀(목록 제목 · 추가 · 머리 칩 다섯 · 칸)은 그대로, 값만 「없음」', () => {
    mount('u-park', []);
    expect($('[data-u4]')).not.toBeNull();
    expect(text($('.rail .ttl'))).toBe('로봇');
    expect(text($('.hdr .ttl'))).toBe('로봇 0 대');
    expect($$('.hdr .st').map(text)).toEqual(['연결', '모드', '배터리', '최고 관절 온도', '조종자']);
    expect($$('.hdr .st').length).toBe(5);
    expect($('.stage3d')).not.toBeNull(); expect($('.views')).not.toBeNull();
  });

  it('화면 css 는 시안 u4 <style> 값 그대로에 .u4 한 겹', () => {
    expect(u4css).toContain('.u4 .rail{left:24px;top:88px;width:250px;bottom:24px;padding:16px 10px}');
    expect(u4css).toContain('.u4 .views{position:absolute;left:0;right:0;top:0;height:600px;');
    expect(u4css).toContain('.u4 .deck{position:absolute;left:0;right:0;bottom:0;top:682px;');
  });

  it('5195 사진에서 찾은 두 가지(11/28 20:1x): 밝은 판 보기 고르기 글자(흰 글자라 안 보였음) · 라이다 높이 범례는 정지 단추 뒤가 아니라 왼쪽 위', () => {
    expect(u4css).toContain('.proto.light .u4 .views .vsel span{color:#5E6662}');
    expect(u4css).toContain('.proto.light .u4 .views .vsel span.on{background:#1F2421;color:#FFFFFF}');   // 고른 칸 = 시안 밝은 판 seg2 고른 칸(light.pv.css)과 같음
    expect(u4css).toContain('.u4 .mapv[data-u4-big="lidar"] [data-height-legend]{right:auto;bottom:auto;left:16px;top:96px}');
  });
});

describe('순서 점검(팀장 12/02 B2): 위에서부터 한 줄씩 · 처음 막힌 줄에서 멈춤', () => {
  const joints = { temperature: { joints: Array.from({ length: 12 }, (_, i) => (i === 0 ? 48.4 : 30)), age_s: 0 } };
  const live = { metrics: { link: 'wifi', gait_mode: 'start', policy_hz: 50, rtt_ms: 38, lidar_hz: 2, imu_hz: 20 }, posture: { state: 'STANDING' } };
  it('차례 = 서버 → foothold-robot → Wi-Fi → 걷기 정책 → 몸통 → 센서 → 배터리 · 관절 · 받은 값만 짧게', () => {
    const r = { id: 'r', name: 'Go2 X', online: true, status: 'IDLE', battery: 71.6024, robotInfo: joints } as unknown as Robot;
    const l = seqLines(r, true, live, false);
    expect(l.map((x) => x.key)).toEqual(['server', 'agent', 'wifi', 'policy', 'body', 'sensors', 'power']);
    expect(l.map((x) => x.value)).toEqual(['연결됨', '켜짐', 'Wi-Fi 연결',   /* 서버 줄 = 화면 ↔ 서버 왕복 · 못 쟀으면 연결됨(로봇 rtt 안 씀) */ 'START 실행 중 · 50 Hz', '서 있음', '라이다 · IMU 받는 중', '71 % · 최고 관절 온도 48 °C']);
    expect(checkHead(l, '15:42', null)).toBe('15:42 · 모두 통과');
    expect(checkLooks(l, null)).toEqual(Array(7).fill('ok'));
  });
  it('걷기 정책 줄 이름은 앱 공통 이름(Sport 아님 Sports · 요구 B2.2 12/03)', () => {
    const r = { id: 'r', name: 'Go2 X', online: true, status: 'IDLE', battery: 71.6024, robotInfo: joints } as unknown as Robot;
    expect(seqLines(r, true, { ...live, metrics: { ...live.metrics, gait_mode: 'sport' } }, false)[3].value).toBe('Sports 실행 중 · 50 Hz');
  });
  it('실제 · 데모 로봇이 끊기면 2 번째에서 멈추고 그 아래는 빈 동그라미 · 막힌 줄에 까닭과 할 일', () => {
    const r = { id: 'r', name: 'Go2 X', online: false, status: 'IDLE', battery: null } as unknown as Robot;
    const l = seqLines(r, true, null, false);
    expect(l[1]).toMatchObject({ state: 'blocked', value: '응답 없음' });
    expect(l[1].fix).toContain('로봇 전원과 현장 Wi-Fi');
    expect(checkHead(l, '15:43', null)).toBe('15:43 · 2 번째에서 멈춤');
    expect(checkLooks(l, null)).toEqual(['ok', 'bad', 'wait', 'wait', 'wait', 'wait', 'wait']);
  });
  it('시뮬 Wi-Fi 는 같은 자리 회색(재지 않음) · 재는 중이면 앞은 결과 · 지금 줄은 돎 · 뒤는 빈 동그라미', () => {
    const r = { id: 'r', name: 'K-09', sim: true, online: true, status: 'IDLE', battery: 53 } as unknown as Robot;
    const l = seqLines(r, true, live, true);
    expect([l[0].value, l[1].value]).toEqual(['연결됨', '시뮬 서버 · 켜짐']);
    expect(l[2]).toMatchObject({ state: 'skip', value: '시뮬 로봇은 재지 않음' });
    expect(checkLooks(l, 3)).toEqual(['ok', 'ok', 'off', 'run', 'wait', 'wait', 'wait']);
    expect(checkHead(l, '15:42', 3)).toBe('점검 중 · 4 / 7');
  });
  it('서버가 값을 보내지 않는 줄은 회색 「서버 값 없음」 · 멈추지 않음', () => {
    const r = { id: 'r', name: 'Go2 X', online: true, status: 'IDLE', battery: 50 } as unknown as Robot;
    const l = seqLines(r, true, { metrics: {} }, false);
    expect(l[2]).toMatchObject({ state: 'none', value: '연결됨 · 망 이름 확인 중' });   // 연결된 로봇은 로봇 설정과 같은 말(PUBLIC-GAP A3)
    expect(l[3]).toMatchObject({ state: 'none', value: '받기 전' });
    expect(checkHead(l, '09:00', null)).toMatch(/^09:00 · \d 곳 받기 전$/);
  });
});

describe('로봇 탭 보기 칸 · 지도 경로 · 시뮬 시점(서버 값만)', () => {
  const V = { id: 'v1', floor_id: 'f1', number: 3, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
    width: 3200, height: 2000, resolution: 1 / 3.5, origin: [-25 / 3.5, -1980 / 3.5, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
    reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-25T09:00:00Z' };
  const WP = (x: number, y: number, name: string, vid = 'v1') => ({ floor_id: 'f1', map_version_id: vid, x, y, mission_id: 'm', mission_version: 1, name });
  const RUN = { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null };
  const ASG = (id: string) => ({ id, status: 'ACTIVE', scenario_id: 's1', scenario_version: 2, effective_scenario_version: 2, scenario_name: '공정 순찰 A', robot_id: 'r7' });
  const spies: { mockRestore(): void }[] = [];
  const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  function board(asg: object[], wps: object[], version: typeof V & { splat_sha256?: string | null } = V) {
    spies.push(vi.spyOn(api, 'version').mockResolvedValue(version as never), vi.spyOn(api, 'assignments').mockResolvedValue(asg as never),
      vi.spyOn(api, 'plan').mockResolvedValue({ waypoints: wps } as never));
  }
  afterEach(() => { spies.splice(0).forEach((x) => x.mockRestore()); });
  const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 30, y: -60, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
  const withRun = () => ON.map((r) => (r.id === 'r7' ? { ...r, run: RUN } : r));

  it('「헤이 <이름> 듣기」 알약 없음(팀장 00:50 · 임무 카드 위에 겹쳐 뜻을 몰랐음 · 로봇 마이크가 늘 들음) · 웹 로봇 탭 · 폰 조종 둘 다 코드에서 뺌', () => {
    mount('u-park'); serve('r7');
    expect($('[data-a24="wake"]')).toBeNull();
    expect(u4src).not.toContain('WakePill');
    expect(driveSrc).not.toContain('WakePill');
  });

  it('3D 판 WebGL 맥락을 잃으면(숨긴 탭 · 맥락 수 한도 · 8830 순간 빈 칸 후보) 새 캔버스로 다시 그림(예전: 빈 판이 그대로)', () => {
    mount('u-park'); serve('r7');
    const before = $('canvas[data-robot-3d]')!;
    act(() => { before.dispatchEvent(new Event('webglcontextlost', { cancelable: true })); });
    tick(500);
    const after = $('canvas[data-robot-3d]')!;
    expect(after).not.toBe(before); expect(before.isConnected).toBe(false);
  });

  it('지도판 받기가 한 번 실패해도(서버 잠깐 끊김 · 8830 순간 빈 칸 후보) 다시 받아 지도 칸이 채워짐(예전: 다시 받지 않아 「현장 모름」 · 빈 칸이 남음)', async () => {
    board([], []);
    const ver = vi.spyOn(api, 'version').mockRejectedValueOnce(new Error('net')).mockResolvedValue(V as never);
    spies.push(ver);
    mount('u-park', withRun()); serve('r7');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
    act(() => { push('r7', { location: LOC }); });
    await flush();
    expect(MAP_LOCK()).toBeNull();   // GATE 9c919caf: 판 받기 실패 = 잠금(빈 지도를 열지 않음)
    toMain('map'); expect($('[data-u4-map]')).toBeNull(); expect($('[data-u4-map3d]')).not.toBeNull();   // 판이 없는 동안은 빈 3D 공간(팀장 12/05)
    tick(3000); await flush();
    expect(ver.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect($('.views .vsel [data-view="map"]')!.hasAttribute('aria-disabled')).toBe(false);
    toMain('map');
    expect($('[data-u4-map]')!.getAttribute('data-u4-map')).toBe('v1');
  });

  it('W61 floor_id 없는 위치(Go2 X Point-LIO · 11/30): 지도 칸 · 작은 지도에 찍지 않고 지도판도 받지 않음 · 글 「지도 위치 맞추기 전」', async () => {
    board([], []);
    const ver = vi.spyOn(api, 'version').mockResolvedValue(V as never);
    spies.push(ver);
    mount('u-park', withRun()); serve('r7');
    act(() => { push('r7', { location: { ...LOC, floor_id: null, map_version_id: null, x: 0.98, y: -0.12, yaw: -2.94 } } as never); });
    await flush();
    expect($('[data-u4-loc]')).toBeNull();   // W100: 맞출 승인 지도가 없으면 「지도 위치 맞추기 전」 글 · 단추 둘 다 없음
    expect(MAP_LOCK()).toBeNull();   // GATE 2e4e702c: 맞추기 전 위치 = 그릴 지도 없음 → 4 잠금 · 「지도 없음」 글 없음(팀장 23:05)
    expect($('[data-u4-nomap]')).toBeNull(); expect($('[data-u4-map="v1"]')).toBeNull();
    expect(ver).not.toHaveBeenCalled();
    expect($('[data-u4-stageview]')!.getAttribute('data-u4-stageview')).toBe('front');   // W100: 앞 · 뒤 한 단추는 늘(3D 는 지도 자세로 따라가지 않음 · 오돔 바닥 흐름)
    act(() => { push('r7', { location: LOC }); });
    await flush();
    expect(text($('[data-u4-loc]'))).toBe('위치 추정 켜짐');
  });

  it('A18 · 실기 · 3DGS가 게시된 판: 기본은 지금 지도 (조정 12/06 18:39) · 「실사 표면」 을 켜면 그 3DGS 를 깐 Go2 뒤 2 m 3D 보기 · 끄면 지도', async () => {
    const version = { ...V, splat_sha256: 'a'.repeat(64) };
    const bytes = new ArrayBuffer(32), get = vi.spyOn(api, 'splat').mockResolvedValue(bytes);
    spies.push(get);
    board([], [], version);
    mount('u-park', withRun()); serve('r7');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
    act(() => { push('r7', { location: LOC }); });
    await flush();
    expect($('[data-u4-splat-toggle]')).toBeNull();
    toMain('map');
    expect($('[data-u4-splat-toggle]')?.getAttribute('aria-pressed')).toBe('false');   // 기본 끔 = 지금 승인 지도
    expect($('[data-u4-map="v1"]')).not.toBeNull();
    expect(get).not.toHaveBeenCalled();
    click($('[data-u4-splat-toggle]')!);
    expect($('[data-u4-splat-toggle]')?.getAttribute('aria-pressed')).toBe('true');
    expect($('canvas[data-u4-splat]')).toBeNull();   // 실기는 따로 위에서 본 판이 아니라 3D 보기 안에 깜
    await flush();
    const [, signal] = get.mock.calls[0];
    expect(get).toHaveBeenCalledWith('v1', signal);
    expect($('[data-u4-map3d][data-u4-scansplat="1"]')).not.toBeNull();
    expect($('[data-u4-map="v1"]')).toBeNull();
    expect(mountSplat).not.toHaveBeenCalled();
    click($('[data-u4-splat-toggle]')!);   // 끄기: 지도만
    expect(signal?.aborted).toBe(true);
    expect($('[data-u4-scansplat]')).toBeNull();
    expect($('[data-u4-map="v1"]')).not.toBeNull();
    expect($('[data-u4-splat-toggle]')?.getAttribute('aria-pressed')).toBe('false');
    toMain('rgb');
    expect($('[data-u4-scansplat], [data-u4-splat-toggle]')).toBeNull();
  });

  it('A18 · splatFrame: 같은 때 오돔 자세와 지도 위치로 지도 틀 3DGS 를 오돔 장면에 맞춤', () => {
    const at = splatFrame({ x: 1, y: 2, z: .3, yaw: Math.PI / 2 }, { x: 3, y: 0, yaw: 0 }, null)!;
    const put = (x: number, y: number) => [at.x + Math.cos(at.yaw) * x - Math.sin(at.yaw) * y, at.y + Math.sin(at.yaw) * x + Math.cos(at.yaw) * y];
    const [rx, ry] = put(3, 0), [fx, fy] = put(4, 0);   // 지도 위 로봇 자리 → 오돔 로봇 자리 · 지도 +x 1 m = 로봇 앞(오돔 +y)
    expect(rx).toBeCloseTo(1); expect(ry).toBeCloseTo(2); expect(fx).toBeCloseTo(1); expect(fy).toBeCloseTo(3);
    expect(at.z).toBeCloseTo(.3);
    expect(splatFrame(null, { x: 0, y: 0, yaw: 0 }, null)).toEqual({ x: 0, y: 0, z: 0, yaw: 0 });   // 오돔 판 전 = 원점
    expect(splatFrame(null, null, null)).toBeNull();
  });

  it('A18 · 지도 위치가 없는 실기: 지도 칸 3DGS 는 기본으로 받고 「실사 표면」 으로 끈다 (X5 · 팀장 12/06 23:26)', async () => {
    const meta = vi.spyOn(api, 'liveSplatMeta').mockReturnValue(new Promise(() => {}));
    spies.push(meta);
    board([], [], { ...V, splat_sha256: 'a'.repeat(64) });
    mount('u-park', withRun()); serve('r7');
    act(() => { push('r7', { location: { ...LOC, floor_id: null, map_version_id: null } }); });
    await flush();
    expect(meta).not.toHaveBeenCalled();   // 큰 지도 칸이 아니면 묻지 않음
    toMain('map');
    await flush();
    const t = $('[data-u4-livesplat-toggle]')!;
    expect(t.getAttribute('aria-pressed')).toBe('true');
    expect(meta).toHaveBeenCalled();
    click(t);
    await flush();
    expect($('[data-u4-livesplat-toggle]')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('A18 · 3DGS가 없는 층에서는 기존 지도, 지도판도 없으면 빈 지도 표시', async () => {
    const version = { ...V, splat_sha256: null };
    const get = vi.spyOn(api, 'splat');
    spies.push(get);
    board([], [], version);
    mount('u-park', withRun()); serve('r7');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
    expect(MAP_LOCK()).toBeNull();   // GATE 2e4e702c: 지도판 없으면 4 잠금(팀장 23:05 「지도 없음」 글 없음이 옛 23:07 할 일 한 줄보다 이김)
    expect($('[data-u4-map]')).toBeNull(); expect($('[data-u4-nomap]')).toBeNull();
    expect($('[data-u4-mapname]')).toBeNull();   // W100 팀장 18:59: 지도가 없으면 「지도 없음」 표지도 없음
    expect($('.right:not([data-u4-zoom]) [data-u4-zbar] > .vsel')).not.toBeNull();
    expect(u4css).toContain('.u4 .views .zbar{position:absolute;left:16px;top:16px;z-index:2;display:flex;align-items:center;gap:8px}');
    expect(u4css).toContain('.u4 .views .zbar>.vsel,.u4 .views .zbar>.mapname{position:static}');
    act(() => { push('r7', { location: LOC }); });
    await flush();
    expect($('[data-u4-map="v1"]')).not.toBeNull();
    expect($('[data-u4-splat-toggle], canvas[data-u4-splat]')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('A18 · 3DGS 요청 실패 시 지도를 남기고 다시 시도할 수 있음', async () => {
    const get = vi.spyOn(api, 'splat').mockRejectedValue(new Error('unavailable'));
    spies.push(get);
    board([], [], { ...V, splat_sha256: 'a'.repeat(64) });
    mount('u-park', withRun()); serve('r7');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
    act(() => { push('r7', { location: LOC }); });
    await flush();
    toMain('map');
    expect(get).not.toHaveBeenCalled();   // 기본 끔
    click($('[data-u4-splat-toggle]')!);   // 켬 → 받기 실패
    await flush();
    const toggle = $('[data-u4-splat-toggle]')!;
    expect($('[data-u4-map="v1"]')).not.toBeNull();
    expect($('canvas[data-u4-splat]')).toBeNull();
    expect(text($('.u4-splat-status'))).toBe('실사 표면을 열 수 없어 지도를 표시합니다.');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    get.mockResolvedValue(new ArrayBuffer(32));
    click(toggle);
    await flush();
    expect($('[data-u4-scansplat="1"]')).not.toBeNull();
  });

  // W100(팀장 11/30 18:59): 앞 · 뒤 한 단추 · 글은 지금 보는 쪽(Front / Back · 기본 Front) · 위치가 없어도 늘 · 「뒤 2 m」 따로 단추 없음
  it('무대 시점 단추 하나: 기본 Front(지금 보는 쪽) · 누르면 Back · 다시 누르면 Front · 위치가 없어도 있음 · 「뒤 2 m」 따로 단추 없음', async () => {
    board([ASG('a1')], [WP(10, -60, '밸브 확인')]);
    mount('u-park'); serve('r7');
    const b = () => $('[data-u4-stageview]')!;
    expect(text(b())).toBe('전면 보기');
    act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
    await flush();
    expect(b().getAttribute('data-u4-stageview')).toBe('front');
    expect(text(b())).toBe('전면 보기');
    click(b());
    expect(b().getAttribute('data-u4-stageview')).toBe('follow');
    expect(b().getAttribute('aria-pressed')).toBe('true');
    expect(text(b())).toBe('뒤 보기');
    click(b());
    expect(b().getAttribute('data-u4-stageview')).toBe('front'); expect(text(b())).toBe('전면 보기');
    expect($('[data-u4-rear-back]')).toBeNull(); expect(box.textContent).not.toContain('뒤 2 m');
    expect(sideLabel(true)).toBe('전면 보기'); expect(sideLabel(false)).toBe('뒤 보기');
    expect(b().hasAttribute('title')).toBe(false); expect(b().getAttribute('aria-label')).toBe('지금 전면 보기 · 누르면 뒤 보기');   // GUARD w100-pre 2-1: 반대쪽 툴팁 없음
    expect(en('지금 뒤 보기 · 누르면 앞 보기')).toBe('Rear view · press for front view');
  });

  it('팀장 20:03 · 14: 「뒤따라 보기」 는 「끌어서 돌려 보기」 바로 왼쪽 같은 줄 · 목록 칩 다섯 한 줄 · 목록 배터리는 이름 줄 오른쪽 위 · 머리 칸 배터리는 글', async () => {
    board([ASG('a1')], [WP(10, -60, '밸브 확인')]);
    mount('u-park'); serve('r7');
    act(() => { push('r7', { location: LOC, battery: { soc: 79, minutes_left: 292 } } as unknown as Partial<ScreenState>); });
    await flush();
    const tr = $('[data-u4-stagetr]')!;
    expect([...tr.children].map((x) => text(x as HTMLElement))).toEqual(['전면 보기', '끌어서 돌려 보기']);   // W100: 지금 보는 쪽   // W98: 시안 u4_1 안내 다시 · 시점 단추는 점 없는 단추(GUARD 5d890ced 1)   // W95: 기본 앞이라 단추는 「뒤따라 보기」   // W71: 「끌어서 돌려 보기」 꼬리표 뺌(끌기가 늘 됨)
    expect(($('[data-u4-stageview]') as HTMLElement).style.position).toBe('static');
    const flat = u4css.replace(/\s+/g, ' ');
    expect(flat).toContain('.u4 .stagetr{position:absolute;right:24px;top:24px;display:flex;');
    expect(flat).toContain('.u4 .stager>.stagetr{position:static}');   // W100: 오른쪽 줄 칸 안(왼쪽 줄 칸과 같은 위)
    expect(flat).toContain('.u4 .rchips{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));');   // 다섯 칩 한 줄 · 같은 폭(줄바꿈 없음)
    expect(flat).not.toMatch(/\.u4 \.rchips\{[^}]*flex-wrap:wrap/);
    expect(flat).toContain(':root:lang(en) .u4 .rchips{grid-template-columns:repeat(3,minmax(0,1fr))}');   // A20: 영어는 세 칸 두 줄(겹침 없음)
    const card = $('.rail .rcard[data-r="Go2-7"]')!, rb = card.querySelector('[data-rail-bat]')!;
    expect(rb.classList.contains('rbat')).toBe(true); expect(rb.querySelector('.bat')).not.toBeNull();   // 목록은 아이폰식 그림 그대로
    expect(flat).toContain('.u4 .rcard .rbat{position:absolute;right:12px;top:11px;');   // 아래 줄 글이 배터리 밑으로 들어가지 않게
    expect(text($('[data-cell="battery"]'))).toBe('79 %약 292 분');
    expect($('[data-cell="battery"] .bat')).toBeNull();
  });

  it('기본 화면 글 · 읽어 주는 이름에 em dash 없음', () => {
    mount('u-park'); serve('r7');
    const top = $('[data-u4]')!;
    expect(top.textContent).not.toContain('—');
    expect([...top.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join()).not.toContain('—');
  });

  it('보기만 하는 로봇: 카메라 · 라이다 = 글 없음(W171 · 옛 W133 「… 신호 없음」 한 줄) · 깊이 = 「… 신호 없음 · 까닭」, 시뮬 시점 표지 없음', () => {
    mount('u-park'); serve('r7', 'r3');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-3')!);
    expect(text($('[data-u4-big="rgb"] [data-sd-cam]'))).toBe(''); expect($('[data-u4-big="rgb"] [data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)
    expect($('[data-u4-simtag]')).toBeNull();
    toMain('lidar');
    expect(text($('[data-u4-big="lidar"]'))).not.toContain('라이다 신호 없음');   // W171 expect(text($('[data-u4-big="lidar"]'))).not.toContain('보기만 하는 로봇');
    toMain('depth');
    expect(text($('[data-u4-big="depth"] [data-sd-depth]'))).toBe(''); expect($('[data-u4-big="depth"] [data-sd-depth]')!.getAttribute('aria-label')).toBe('깊이 카메라 신호 없음');   // W172: 깊이 칸도 흐린 카메라 꼴 · 까닭 덧줄 없음(옛: 「깊이 카메라 신호 없음 · 보기만 하는 로봇이라 영상을 받지 않습니다」)
  });

  // 팀장 23:07 (mai 중계 · 조정 23:10): 실기 로봇 탭 오른쪽 위 작은 칸 「지도」 · 「지도 없음」 이 빈 검은 칸 → 오류처럼 보임
  const inset = () => $('[data-cam-inset]')!;
  const sockOf = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/api/v1/robots/r7/drive-media/${ch}`)).pop();
  it('[23:10 ①] 실기 · 임무 없음: 작은 칸 = 라이다(먼저) · 이름 「라이다」 · 라이다 받기 켬 · 누르면 크게 라이다 · 빈 지도 칸 없음', () => {
    mount('u-park'); serve('r7');
    expect(inset().querySelector('[data-lidar-map]')).not.toBeNull();
    expect(inset().querySelector('[data-u4-map]')).toBeNull();
    expect(text(inset().querySelector('.cl'))).toBe('라이다');
    expect(sockOf('lidar')).toBeTruthy();
    click(inset());
    expect($('[data-u4-big="lidar"] [data-lidar-map]')).not.toBeNull();
  });
  it('[팀장 11:55] 작은 칸 규칙: 임무 전 큰 칸 카메라 = 작은 칸 라이다 (깊이가 와도) · 큰 칸 깊이 · 라이다 = 작은 칸 앞 카메라 (카메라 늘 보임)', () => {
    // 옛 기대(23:10 ① · 조정 23:26): 깊이 그림이 오면 작은 칸 = 깊이. 팀장 11:55 「메인 카메라 → 작은 칸 라이다 · 메인 깊이 · 라이다 → 작은 칸 카메라」 로 바뀜
    mount('u-park'); serve('r7');
    // 팀장 12/03 17:50: 고른 칸과 상관없이 깊이 · 라이다를 늘 둘 다 받음(옛: 깊이 소켓은 깊이 칸일 때만 · 큰 칸 깊이면 라이다 닫음)
    expect(sockOf('depth_v2')!.readyState).not.toBe(3); expect(sockOf('lidar')!.readyState).not.toBe(3);
    expect(text(inset().querySelector('.cl'))).toBe('라이다');
    toMain('depth');
    expect(sockOf('lidar')!.readyState).not.toBe(3);
    const d = sockOf('depth_v2')!;
    act(() => { d.open(); d.recv({ t: 'media.video', version: 'media/1', channel: 'depth_v2', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'BBBB', width: 160, height: 90 }); });
    expect($('[data-u4-big="depth"] [data-sd-depth]')).not.toBeNull();
    expect(text(inset().querySelector('.cl'))).toBe('앞 카메라');
    toMain('lidar');
    expect(text(inset().querySelector('.cl'))).toBe('앞 카메라');
    toMain('rgb');
    expect(text(inset().querySelector('.cl'))).toBe('라이다');
  });
  it('[23:39] 작은 칸 라이다는 점만(센서 잔상 · 자세 정보 없음 · 높이 범례 · 3D 안내 없음) · 이름 「라이다」 · 큰 칸 라이다는 범례 그대로 · 「자세 정보 없음」 은 없음(팀장 12/03 18:52)', () => {
    mount('u-park'); serve('r7');
    const l = sockOf('lidar')!;
    act(() => { l.open(); });
    const extras = (root: Element | null) => ['[data-l3-sensor-trail]', '[data-l3-nopose]', '[data-height-legend]', '[data-lm-no3d]'].filter((q) => root?.querySelector(q));
    expect(inset().querySelector('[data-lidar-map]')).not.toBeNull();
    expect(extras(inset())).toEqual([]);
    expect(text(inset().querySelector('.cl'))).toBe('라이다');
    toMain('lidar');
    expect($('[data-u4-big="lidar"] [data-height-legend]')).not.toBeNull(); expect($('[data-u4-big="lidar"] [data-l3-nopose]')).toBeNull();
  });
  it('[팀장 12/03 18:52] 큰 칸 라이다에 「자세 정보 없음」 글 없음 · 그 자리 맞춤 규칙도 없음(옛 실패 45)', () => {
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toContain('[data-l3-nopose]');
  });
  it('[23:10 ②] 실기 · 임무 중 · 지도 없음: 작은 칸 = 라이다 · 4 잠금 · 「지도 없음」 한 줄 없음(GATE 2e4e702c · 팀장 23:05)', () => {
    mount('u-park', withRun()); serve('r7');
    expect(inset().getAttribute('data-u4-sub-view')).toBe('lidar');
    expect(inset().querySelector('[data-u4-map]')).toBeNull();
    expect(inset().querySelector('[data-u4-nomap]')).toBeNull(); expect(MAP_LOCK()).toBeNull();
    expect(text(inset().querySelector('.cl'))).toBe('라이다');
  });
  it('[23:10 ③] 시뮬 · 임무 중 · 지도 없음: 실기와 같은 규칙(작은 칸 라이다 · 4 잠금 · 한 줄 없음) · 영어 키는 남김', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true, run: RUN } : r))); serve('r7');
    expect(inset().getAttribute('data-u4-sub-view')).toBe('lidar');
    expect(inset().querySelector('[data-u4-nomap]')).toBeNull(); expect(MAP_LOCK()).toBeNull();
    expect(EN[NO_MAP_HERE]).toBeTruthy();
  });
  it('[23:10 ②] 지도가 있으면 작은 칸은 지도 그림(임무 중)', async () => {
    board([], []);
    mount('u-park', withRun()); serve('r7');
    act(() => { push('r7', { location: LOC }); });
    await flush();
    expect(inset().querySelector('[data-u4-map="v1"]')).not.toBeNull();
    expect(inset().querySelector('[data-u4-nomap]')).toBeNull();
  });
  // 팀장 23:41 (10-hidden-run-continues.png): 시뮬 · 데모는 조종권 · 보기 전용과 상관없이 카메라 · 라이다 · 깊이 칸이 「보기만 하는 로봇이라 …」 로 비지 않음
  it('남의 시뮬(조종권 없음 · 보기만): 카메라 · 라이다 · 깊이 칸에 VIEW_ONLY 없음 · 위치가 없으면 그 까닭', () => {
    const sim = { ...ON.find((r) => r.id === 'r7')!, id: 's9', name: 'K-01', sim: true, owner: 'u-kim', ownerName: '김OO' } as Robot;
    mount('u-park', [sim, ...ON]); serve('s9', 'r7');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'K-01')!);
    expect(text($('[data-u4-big="rgb"]'))).not.toContain('보기만 하는 로봇이라');
    expect(text($('[data-u4-big="rgb"]'))).toBe(''); expect($('[data-u4-big="rgb"] [data-feed-none]')).not.toBeNull();   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
    toMain('lidar');
    expect(text($('[data-u4-big="lidar"]'))).not.toContain('보기만 하는 로봇이라');
    toMain('depth');
    expect(text($('[data-u4-big="depth"]'))).not.toContain('보기만 하는 로봇이라');
  });

  it('내 시뮬(조종 가능)도 영상 · 시뮬 시점이 없으면 일반 「영상 없음」 대신 빈 까닭(서버 위치 없음 등 · 팀장 23:41)', () => {
    const sim = { ...ON.find((r) => r.id === 'r7')!, id: 's8', name: 'K-02', sim: true, owner: 'u-park', ownerName: '박OO' } as Robot;
    mount('u-park', [sim, ...ON]); serve('s8', 'r7');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'K-02')!);
    expect(text($('[data-u4-big="rgb"]'))).toBe(''); expect($('[data-u4-big="rgb"] [data-feed-none]')).not.toBeNull();   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
  });

  it('라이다 · 깊이 보기(11/28 · 12/03): 라이다 칸 왼쪽 위 「3D · 상자 · 위에서」 단추 없음 · 깊이는 drive-media/depth_v2 하나 · 옛 주황 덮개 · 범례 · 겹쳐 보기 없음 · 큰 칸 cover', () => {
    mount('u-park'); serve('r7');
    const sock = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/api/v1/robots/r7/drive-media/${ch}`)).pop();
    toMain('lidar');
    expect(sock('lidar')).toBeTruthy();
    expect($('[data-u4-big="lidar"] [data-lidar-map]')).not.toBeNull();
    expect($('[data-u4-big="lidar"] [data-lm-view]')).toBeNull();
    toMain('depth');
    expect(sock('depth')).toBeUndefined();   // 옛 깊이 소켓 없음(팀장 12/03 04:42 「이전껀 에러 같으니 버려」)
    const d = sock('depth_v2')!;
    expect(d).toBeTruthy(); expect(sock('lidar')!.readyState).not.toBe(3);   // 팀장 12/03 17:50: 큰 칸 깊이여도 라이다는 계속 받음(옛 11:55 규칙: 닫음)
    act(() => { d.open(); d.recv({ t: 'media.video', version: 'media/1', channel: 'depth_v2', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'BBBB', width: 480, height: 270, depth_points: [{ u: 0.5, v: 0.5, m: 0.4 }] }); });
    const pic = $('[data-u4-big="depth"] [data-sd-depth]')!;
    expect(pic.tagName).toBe('IMG'); expect(pic.getAttribute('src')).toBe('data:image/jpeg;base64,BBBB');
    const wrap = $('[data-u4-big="depth"] [data-sd-depth-wrap]')!;
    expect(wrap.parentElement!.getAttribute('data-u4-big')).toBe('depth'); expect(wrap.getAttribute('data-depth-mode')).toBe('v2');
    expect($('[data-sd-depth-legend]')).toBeNull(); expect($('[data-sd-depth-mode]')).toBeNull(); expect($('[data-sd-depth-cam]')).toBeNull();
    const flat = drivecss.replace(/\/\*[\s\S]*?\*\//g, ''), u4flat = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(flat).not.toContain('data-depth-mode="over"'); expect(flat).not.toContain('.dv-depth-legend'); expect(flat).not.toContain('.dv-depth-hud');
    expect(flat).toContain('.dv-depth-frame{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(100cqw, 100cqh * var(--ar, 1.3333));aspect-ratio:var(--ar, 1.3333);overflow:hidden}');
    expect(flat).toContain('.dv-depth{position:absolute;inset:0;container-type:size;background:#000;overflow:hidden}');
    // 팀장 12/03 04:44: 큰 칸 카메라 · 깊이 같은 맞춤(cover · 빈 띠 없음 · 같은 잘림)
    expect(u4flat).toContain('.u4 .mapv[data-u4-big] :is(img,video).dv-video{object-fit:cover!important}');
    expect(u4flat).toContain('.u4 .mapv[data-u4-big] .dv-depth-frame{width:max(100cqw, 100cqh * var(--ar, 1.3333))}');
    // 팀장 12/03 04:42: 깊이 보기의 유리 칸 · 단추는 색에 묻히지 않게 어두운 유리(뒤 색 뺌)
    expect(u4flat).toContain('.u4:has(.mapv[data-u4-big="depth"]) :is(.g, .stick, .act span){backdrop-filter:blur(22px) saturate(0) brightness(.6)');
    expect(d.sent.length).toBe(0);   // 받기만
  });

  // W100(팀장 11/30 18:59 로봇 탭 사용자 흐름): 대기 로봇은 빈 「임무 없음」 칸 대신 낮은 단추 줄 「임무 추가」 · 「시뮬 돌리기」 · 「지도 없음」 표지 없음
  // W109(팀장 21:32): 임무가 없으면 그 자리에 「임무 추가」 단추 하나만(「시뮬 돌리기」 없음)
  it('임무 없음 · 위치 없음: 「임무 없음」 칸 · 「지도 없음」 표지 없음 · 단추 「임무 추가」 하나(팀장 21:32) → 그 로봇이 골라진 채 임무 탭 · 경로 없음', () => {
    mount('u-park'); serve('r7');
    expect($('[data-u4-job]')).toBeNull(); expect(box.textContent).not.toContain('임무 없음');
    expect($('[data-u4-mapname]')).toBeNull();
    expect($$('[data-u4-idle] button').map(text)).toEqual([IDLE_MISSION]);
    expect($('[data-u4-go-sim]')).toBeNull(); expect(box.textContent).not.toContain('시뮬 돌리기');
    expect(IDLE_MISSION).toBe('임무 추가');
    expect($$('[data-u4-wp]').length).toBe(0);
    let v = '', handed = '';   // 넘긴 값을 잡음(임무 탭이 열리며 곧 한 번 쓰고 비우므로)
    Object.defineProperty(keptMission, 'robot', { configurable: true, get: () => v, set: (x: string) => { v = x; if (x) handed = x; } });
    click($('[data-u4-go-mission]')!);
    expect(location.hash).toBe('#/missions');
    expect(handed).toBe('r7');   // mai 20:19: 그 로봇이 골라진 채로 임무 탭
    Object.defineProperty(keptMission, 'robot', { configurable: true, writable: true, enumerable: true, value: '' });
  });

  it('배정 하나 = 경로: 끝낸 길 · 남은 길 · 지점 번호 · 다음 지점 · 남은 직선 거리 · 지도 판 날 · 시뮬 시점 표지', async () => {
    board([ASG('a1')], [WP(10, -60, '밸브 확인'), WP(60, -60, '게이지 읽기'), WP(60, -100, '탱크'), WP(90, -100, '출구')]);
    mount('u-park', withRun()); serve('r7');
    act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
    await flush();
    expect($$('[data-u4-wp]').map((g) => `${g.getAttribute('data-u4-wp')}${g.hasAttribute('data-done') ? '+' : ''}`)).toEqual(['1+', '2', '3', '4']);
    expect($('[data-u4-route="done"]')).not.toBeNull(); expect($('[data-u4-route="left"]')).not.toBeNull();
    expect(text($('[data-u4-job] b'))).toBe('공정 순찰 A');
    expect(text($('[data-u4-job] span'))).toBe('할 일 2 / 4 · 게이지 읽기로 가는 중 · 남은 직선 약 100 m');   // 30 → 60 (30) + 40 + 30
    expect($('[data-u4-job] em')!.style.width).toBe('25%');
    expect(text($('[data-u4-mapname]'))).toBe('지도 2026-11-25');
    expect(vi.mocked(api.assignments).mock.calls.map((x) => x[0])).toEqual(['r7']);
    expect(vi.mocked(api.plan).mock.calls.map((x) => x.slice(0, 3))).toEqual([['scenarios', 's1', 2]]);
    // 앞 카메라 작은 칸: 영상이 없고 서버 위치 · 공장 좌표계 판이 있으니 시뮬 시점(시험 브라우저에는 WebGL 이 없어 까닭만) · 표지는 늘
    expect(text($('[data-u4-simtag]'))).toBe('시뮬 시점');   // 실기 로봇이라도 RGB 없이 3D 대체 그림이면 「시뮬 시점」(Codex P2-5)
    expect(text($('[data-u4-big="rgb"] [data-sd-cam]'))).toBe(''); expect($('[data-u4-big="rgb"] [data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
  });

  it('큰 무대(팀장 23:48) = 늘 정면 · 임무 중에도 현장 꼴 없음 · 진행 중 실행이 가용 충전 · 점검보다 먼저(팀장 12/04 18:43 K-15)', async () => {
    board([ASG('a1')], [WP(10, -60, '밸브 확인')]);
    vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r7', state: 'CHARGING', demo: false, location_label: null, busy_label: null, busy_slot_id: null }] } as never);
    mount('u-park', withRun()); serve('r7');
    act(() => { push('r7', { location: LOC, run: { ...RUN, status: 'MOVING' } } as unknown as Partial<ScreenState>); });
    await flush();
    const st = $('.stage3d')!;
    // 옛: 임무 중에도 가용 CHARGING 이면 충전 바닥 · 엎드림. 지금: 실행이 돌면 충전 · 점검 바닥 없음(관제 타일 facts · 서버 active_slot 과 한 규칙)
    expect(st.hasAttribute('data-u4-stage')).toBe(false); expect(st.getAttribute('data-u4-pad') ?? '').toBe('');
    expect(st.getAttribute('data-u4-legs')).not.toBe('down');
  });

  it('충전 중이면 모형 · 아래 두 글이 관제 타일과 같은 판단(proto/u5 lying)으로 엎드림 · 자세 보고가 STANDING 이어도', async () => {
    vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r7', state: 'CHARGING', demo: false, location_label: null, busy_label: null, busy_slot_id: null }] } as never);
    mount('u-park'); serve('r7');
    act(() => { push('r7', { speed: 0, posture: { state: 'STANDING' } } as unknown as Partial<ScreenState>); });
    await flush();
    const note = $('[data-u4-jointnote]')!;
    expect($('.stage3d')!.getAttribute('data-u4-legs')).toBe('down');
    expect(text($('[data-u4-walk]'))).toBe('충전 중 · 엎드림');
    expect([note.getAttribute('data-u4-jointnote'), text(note)]).toEqual(['posture', '관절값이 없어 충전 자세(엎드림)로 그림']);
    expect(u4src).toContain('tileLying({ x: r, act: actOf(r, false), charging: !!av?.charging })');
    // 관절값이 오면 모형은 그 값대로(선 자세) · 글도 «충전 중 · 서 있음»(엎드림이라 쓰지 않음)
    const N = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}_joint`));
    act(() => { push('r7', { robot_info: { joints: { names: N, positions: N.map(() => 0.5), age_s: 0 } } } as unknown as Partial<ScreenState>); });
    expect($('.stage3d')!.getAttribute('data-u4-legs')).toBe('q');
    expect(text($('[data-u4-walk]'))).toBe('충전 중 · 서 있음');
  });

  it('같은 이름 배정이 둘이면 경로를 고르지 않는다(지어내지 않음): 지점 0 · 진행과 상태만', async () => {
    board([ASG('a1'), ASG('a2')], [WP(10, -60, '밸브 확인')]);
    mount('u-park', withRun()); serve('r7');
    act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
    await flush();
    expect($$('[data-u4-wp]').length).toBe(0);
    expect(api.plan).not.toHaveBeenCalled();
    expect(text($('[data-u4-job] span'))).toBe('할 일 2 / 4 · 이동 중');
  });
});

describe('머리 연결 칸 = 시안 u11_5', () => {
  for (const [code, at] of [[1006, 'lost'], [4403, 'denied']] as const) it(`실시간 ${at}(${code}) → 「서버 연결 안 됨」 · 덧말 비움(현장 Wi-Fi 값 없음), 열려 있을 땐 「연결」`, () => {
    mount('u-park'); serve('r7');
    expect(text($('[data-cell="link"]'))).toMatch(/^연결/);
    act(() => { w.drop(code); });
    expect(rt.link().at).toBe(at);
    expect(text($('[data-cell="link"]'))).toBe(''); expect($('[data-cell="link"]')!.getAttribute('aria-label')).toBe('서버 연결 안 됨');   // W133(mai 03:56): 섬과 같은 말이라 아이콘만
    expect($('[data-cell="link"] small')!.textContent).toBe('');
  });
});

describe('D6 왕복 값은 한 원천(reviewer D6 · lead 14:31)', () => {
  it('머리 연결 칸 · 3D 칸 왕복 칩 · 펼친 표가 같은 값(state.metrics.rtt_ms · 없으면 state.latency_ms) · metrics null 이면 셋 다 「없음」', () => {
    mount('u-park'); serve('r7');
    // W95 GUARD 208d5a68 7 · mai 20:04 다시: 왕복은 머리 연결 칸 한 곳(3D 칸 칩 · 표 줄 없음 · 같은 값 되풀이 없앰)
    const head = () => $('[data-cell="link"] small')!.textContent, chip = () => $('[data-metric="rtt"]'), row = () => $('[data-metric-row="rtt"]');
    act(() => { push('r7', { metrics: { rtt_ms: 42 }, latency_ms: 9 } as unknown as Partial<ScreenState>); });
    expect([head(), chip(), row()]).toEqual(['42 ms', null, null]);
    act(() => { push('r7', { metrics: { rtt_ms: null }, latency_ms: 17 } as unknown as Partial<ScreenState>); });
    expect([head(), chip(), row()]).toEqual(['17 ms', null, null]);
    act(() => { push('r7', { metrics: null, latency_ms: 17 } as unknown as Partial<ScreenState>); });   // 서버: 낡은 상태 = 모든 칸 없음
    expect([head(), chip(), row()]).toEqual(['', null, null]);   // W124: 왕복 없음 = 덧말 비움(「연결 없음」 두 말 없음)
  });
});

describe('시뮬 로봇 = 시안 u4_8', () => {
  it('머리 칩: 연결 칸 「시뮬 · 서버 계산」, 배터리 작은 글 「시뮬」 · 아래 알약은 실기 · 데모와 같은 틀(자세 · 걷기 + 위치 = 현장 이름 · 팀장 12/03 04:55)', () => {
    const SIM = { id: 's9', name: 'K-02', owner: 'u-park', ownerName: '박OO', battery: null, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true } as Robot;
    mount('u-park', [...ON, SIM]); serve('r7', 's9');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'K-02')!);
    expect($$('.rail .rcard.on.rehearse').length).toBe(1);
    expect(text($('[data-cell="link"]'))).toBe('시뮬서버 계산');
    expect(text($('[data-cell="battery"]'))).toMatch(/시뮬$/);
    expect(text($('[data-u4-simplace]'))).toBe('현장 모름');
    expect($('[data-u4-simplace]')!.hasAttribute('data-u4-loc')).toBe(true);
    expect(text($('[data-u4-simfoot]'))).not.toContain('시뮬 로봇');
    expect($('[data-u4-walk]')).not.toBeNull();   // 옛: 시뮬만 걷기 알약 없음
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    expect(text($('[data-cell="link"]'))).toMatch(/^연결/);
    expect($('[data-u4-walk]')).not.toBeNull();
  });
});

describe('데모 = 실기 꼴 · 서버 값(11-28)', () => {
  const SIM = { id: 's9', name: 'K-02', owner: 'u-park', ownerName: '박OO', battery: 70, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true } as Robot;
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const avail = (demo: boolean) => vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 's9', robot_name: 'K-02', state: 'FREE', busy_until: null, busy_slot_id: null, busy_label: null,
    battery_pct: 70, demo, sim: true, location_label: null }] });
  const pickSim = () => click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'K-02')!);
  const again = () => { act(() => root?.unmount()); root = null; box.parentNode?.removeChild(box); };

  it('가용 demo = true 인 시뮬 로봇은 시뮬 꼴(점선 · 시뮬 칩 · 파란 알약) 없이 실기와 같고 「데모」 칩만 더함 · demo 가 아니면 시뮬 꼴 그대로', async () => {
    const a = avail(true);
    mount('u-park', [...ON, SIM]); serve('r7', 's9'); await flush();
    pickSim();
    expect($$('.rail .rcard.rehearse').length).toBe(0);
    expect($('.rail [data-demo]')).toBeNull();   // 목록 줄은 작은 글 「데모 · …」 한 줄(칩을 겹쳐 얹지 않음)
    expect(text($('.rail .rcard.on small'))).toMatch(/^데모 · /);
    expect(text($('[data-robot-head] .ttl [data-demo]'))).toBe('데모');
    expect(text($('[data-cell="link"]'))).toMatch(/^연결/);
    expect(text($('[data-cell="battery"]'))).not.toMatch(/시뮬/);
    expect($('[data-u4-simfoot]')).toBeNull(); expect($('[data-u4-walk]')).not.toBeNull();
    a.mockRestore(); again();
    const b = avail(false);
    mount('u-park', [...ON, SIM]); serve('r7', 's9'); await flush();
    pickSim();
    expect($$('.rail .rcard.on.rehearse').length).toBe(1); expect($('[data-demo]')).toBeNull(); expect($('[data-u4-simfoot]')).not.toBeNull();
    b.mockRestore();
  });

  it('D8 3D 대체 그림 표지: 데모(실기 꼴) = 「앞 카메라」 · 사용자 시뮬 = 「시뮬 시점」 (실기 RGB 없는 대체 그림은 위 시험대로 「시뮬 시점」 · lead 14:32)', async () => {
    const V = { id: 'v1', floor_id: 'f1', number: 3, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
      width: 3200, height: 2000, resolution: 1 / 3.5, origin: [-25 / 3.5, -1980 / 3.5, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
      reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-25T09:00:00Z' };
    const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 30, y: -60, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
    const sp = [vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'assignments').mockResolvedValue([] as never)];
    const tagOf = async (demo: boolean) => {
      const a = avail(demo);
      mount('u-park', [...ON, { ...SIM, run: { id: 'run9', status: 'MOVING' as const, scenario_name: '순찰', progress: { done: 0, total: 2 }, assignment_id: null, scenario_version_id: null } }]); serve('r7', 's9'); await flush();   // 2 키 지도는 임무 중에만(W48 팀장 11:02)
      pickSim();
      act(() => { push('s9', { location: LOC } as Partial<ScreenState>); });
      await flush(); await flush();
      const t = $('[data-u4-big="rgb"] [data-u4-simtag]');
      toMain('lidar');   // 라이다가 크게 · 카메라는 작은 칸(2 키 = 작은 칸만 바꿈 · 작은 칸 누름 = 맞바꿈 · 팀장 12/03 06:44)
      const u = $('.views .small [data-u4-simtag]');
      const r = [text(t), t?.classList.contains('rehearse') ?? null, text(u), u?.classList.contains('rehearse') ?? null] as const;
      a.mockRestore(); again();
      return r;
    };
    expect(await tagOf(true)).toEqual(['앞 카메라', false, '앞 카메라', false]);   // 데모: 파란 시뮬 표지 없이
    expect(await tagOf(false)).toEqual(['시뮬 시점', true, '시뮬 시점', true]);
    sp.forEach((x) => x.mockRestore());
  });

  it('배터리 작은 글 = battery.minutes_left 「약 N 분」, null · 범위 밖이면 비움(지어내지 않음)', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { battery: { soc: 66, minutes_left: 47 } } as unknown as Partial<ScreenState>); });
    expect(text($('[data-cell="battery"] small'))).toBe('약 47 분');
    act(() => { push('r7', { battery: { soc: 66, minutes_left: null } } as unknown as Partial<ScreenState>); });
    expect(text($('[data-cell="battery"] small'))).toBe('');
    act(() => { push('r7', { battery: { soc: 66, minutes_left: 2000 } } as unknown as Partial<ScreenState>); });
    expect(text($('[data-cell="battery"] small'))).toBe('');
  });

  it('gait.available 이 빈 목록이면 모드 칸은 꺼지고 까닭 · Shift+3 도 보내지 않고 까닭', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { gait: { gait: 'start', available: [] } } as Partial<ScreenState>); });
    const cell = $('[data-cell="mode"]')!;
    expect(cell.getAttribute('aria-disabled')).toBe('true');
    expect(text(cell.querySelector('small'))).toBe('바꿀 수 있는 모드 없음');
    drive();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(w.of('gait')).toHaveLength(0);
    expect(box.textContent).toContain('이 로봇은 걷기 모드를 바꿀 수 없습니다');
  });

  // 12/08 18:54 팀장 「가」: 점검 「상세」 탭을 뺌(시안 B2-robot-v2) · Detail 새 자리가 정해지면 되살린다
  it.skip('시뮬도 서버 robot_info 가 오면 상세에 자세 · 넘어짐은 서버 fallen 그대로(각도로 판단하지 않음)', () => {
    const info = (fallen: boolean) => ({ attitude: { roll: 0.9, pitch: 0 }, error_code: 0, fallen, fallen_source: 'imu_tilt_estimate' });
    mount('u-park', [...ON, SIM]); serve('r7', 's9');
    act(() => { push('s9', { robot_info: info(false) } as unknown as Partial<ScreenState>); });
    pickSim();
    click($('[data-seg="점검"]')!); click($('[data-u4-sub="detail"]')!);
    expect(text($('[data-robot-info]'))).toContain('roll');
    expect($('[data-robot-info]')!.textContent).not.toContain('넘어짐 의심');   // roll 0.9 rad 이어도 서버 fallen false
    again();
    mount('u-park', [...ON, SIM]); serve('r7', 's9');
    act(() => { push('s9', { robot_info: info(true) } as unknown as Partial<ScreenState>); });
    pickSim();
    click($('[data-seg="점검"]')!); click($('[data-u4-sub="detail"]')!);
    expect($('[data-robot-info]')!.textContent).toContain('넘어짐 의심');
  });

  it('데모가 늦게 와 시뮬 꼴 → 실기 꼴로 바뀌면 3D 는 새 캔버스(지난 렌더러가 맥락을 놓은 캔버스에 다시 붙이지 않음)', async () => {
    const a = avail(true);
    mount('u-park', [...ON, SIM]); serve('r7', 's9');
    pickSim();
    const before = $('[data-robot-3d]');
    await flush();
    expect($('[data-robot-3d]')).not.toBe(before);
    expect(before!.isConnected).toBe(false);
    a.mockRestore();
  });

  it('현장 목록 받기가 한 번 실패해도 다시 받아 지도 이름에 현장이 나옴(예전: 「현장 모름」 · 이름 없음이 남음 · 팀장 23:41)', async () => {
    const V = { id: 'v1', floor_id: 'f1', number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
      width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
      reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-28T09:00:00Z' };
    const tree = { items: [{ id: 's1', name: '공장 터', purpose: 'SIM', demo: false, buildings: [{ id: 'b1', site_id: 's1', name: '초안 마당', floors: [
      { id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v1', pending_count: 0 }] }] }], next_cursor: null };
    const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 100, y: -200, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
    const s = [vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'sites').mockRejectedValueOnce({ code: 'NETWORK', message: 'net' }).mockResolvedValue(tree as never)];
    mount('u-park'); serve('r7');
    act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
    await flush(); await flush();
    expect(text($('[data-u4-mapname]'))).not.toContain('초안 마당');
    tick(3000); await flush(); await flush();
    expect(text($('[data-u4-mapname]'))).toContain('초안 마당 1층');
    s.forEach((x) => x.mockRestore());
  });

  it('W37 영어: 층 이름 「1 층」(띄어 씀)도 「Floor 1」 · 「1 floors」 로 나오지 않음(AUDIT-tabs-0243 15행 · OWNER-0243 7)', async () => {
    const V = { id: 'v1', floor_id: 'f1', number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
      width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
      reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-28T09:00:00Z' };
    const tree = { items: [{ id: 's1', name: '공장 터', purpose: 'SIM', demo: false, buildings: [{ id: 'b1', site_id: 's1', name: '큰 공장', floors: [
      { id: 'f1', building_id: 'b1', name: '1 층', level: 1, approved_version_id: 'v1', pending_count: 0 }] }] }], next_cursor: null };
    const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 100, y: -200, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
    const s = [vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'sites').mockResolvedValue(tree as never)];
    mount('u-park'); serve('r7');
    act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
    await flush(); await flush();
    expect(text($('[data-u4-mapname]'))).toContain('큰 공장 1 층');
    act(() => { setLang('en'); });
    try {
      expect(text($('[data-u4-mapname]'))).toContain('Large Factory Floor 1');
      expect(text($('[data-u4-mapname]'))).not.toContain('floors');
    } finally { act(() => { setLang('ko'); }); s.forEach((x) => x.mockRestore()); }
  });

  it('W43 영어: 실서버 꼴 층 이름 「1층 · 마당과 배관」 = 「Floor 1 · Yard and Piping」 (한글로 남지 않음 · live-0953 · M17)', async () => {
    const V = { id: 'v1', floor_id: 'f1', number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
      width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
      reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-28T09:00:00Z' };
    const tree = { items: [{ id: 's1', name: '공장 터', purpose: 'SIM', demo: false, buildings: [{ id: 'b1', site_id: 's1', name: '큰 공장', floors: [
      { id: 'f1', building_id: 'b1', name: '1층 · 마당과 배관', level: 1, approved_version_id: 'v1', pending_count: 0 }] }] }], next_cursor: null };
    const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 100, y: -200, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
    const s = [vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'sites').mockResolvedValue(tree as never)];
    mount('u-park'); serve('r7');
    act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
    await flush(); await flush();
    expect(text($('[data-u4-mapname]'))).toContain('큰 공장 1층 · 마당과 배관');
    act(() => { setLang('en'); });
    try {
      expect(text($('[data-u4-mapname]'))).toContain('Large Factory Floor 1 · Yard and Piping');
      expect(text($('[data-u4-mapname]'))).not.toContain('1층');
    } finally { act(() => { setLang('ko'); }); s.forEach((x) => x.mockRestore()); }
  });

  // W52(팀장 11:21 「등록한 지도는 실제 지도 · 데모도 실제 로봇」): 예전 기대(데모 현장 판 = 시안 공장 그림 · 시안 변환 translate(375,720))를 뺌 · 데모 · 실기 같은 서버 판 그림 · 판 좌표
  it('지도 칸: 데모 현장(sites demo) 층의 승인 판도 실기와 같이 서버 판 그림 · 판 좌표(toPixel × 3200 / 판 폭) · 같은 자리 (W52)', async () => {
    const V = { id: 'v1', floor_id: 'f1', number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
      width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
      reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-28T09:00:00Z' };
    const tree = (demo: boolean) => ({ items: [{ id: 's1', name: '공장 터', purpose: 'SIM', demo, buildings: [{ id: 'b1', site_id: 's1', name: '초안 마당', floors: [
      { id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v1', pending_count: 0 }] }] }], next_cursor: null });
    const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 100, y: -200, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
    for (const demo of [true, false]) {
      const s = [vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'sites').mockResolvedValue(tree(demo) as never)];
      mount('u-park', RUN_ON); serve('r7');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
      act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
      toMain('map');   // 큰 칸 지도
      await flush(); await flush();
      const im = $('[data-u4-mapimg]')!;
      expect(im.getAttribute('data-u4-mapimg')).toBe('server'); expect(im.getAttribute('src')).toBe('/api/v1/map-versions/v1/image');
      // 판 px (100 / 0.5, 1120 − (−200 + 560) / 0.5) = (200, 400) × 3200 / 1800 = (355.6, 711.1) · 데모 · 실기 같음
      expect($('#me')!.getAttribute('transform')).toMatch(/^translate\(355\.6,711\.1\)/);
      expect(im.getAttribute('style')).toContain('width: 3200px'); expect(im.getAttribute('style')).toContain('height: 1991px');
      s.forEach((x) => x.mockRestore()); again();
    }
  });
});

describe('화면 맞춤 scale 아래 조이스틱', () => {
  /** 무대가 k 배로 줄었을 때(창 1920k × 1080k · stage.ts 배율 k): css 크기 150 px 손잡이 판이 화면에는 150k px 로 보인다 */
  const win = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); Object.defineProperty(window, 'innerHeight', { configurable: true, value: h }); };
  const W0 = innerWidth, H0 = innerHeight;
  afterEach(() => win(W0, H0));
  function shrink(el: HTMLElement, k: number) {
    el.getBoundingClientRect = () => ({ left: 100, top: 100, width: 150 * k, height: 150 * k, right: 100 + 150 * k, bottom: 100 + 150 * k, x: 100, y: 100, toJSON() {} }) as DOMRect;
  }
  const ptr = (el: Element, type: string, x: number, y: number) => act(() => { el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true })); });
  for (const k of [1, 0.5]) it(`scale ${k}: 손가락을 보이는 판 반지름 끝까지 밀면 손잡이는 css 로 끝까지(45 px) · 앞으로 명령`, () => {
    win(1920 * k, 1080 * k);
    mount('u-park'); serve('r7'); drive();
    expect($('[data-scale]')!.getAttribute('data-scale')).toBe(k.toFixed(4));
    const L = $('[data-u4-stick="L"]')!; shrink(L, k);
    const c = 100 + 75 * k;
    ptr(L, 'pointerdown', c, c - 45 * k);
    expect((L.querySelector('i') as HTMLElement).style.transform).toBe('translate(0px,-45px)');
    tick(60); expect(Number(lastAxes()!.split(',')[0])).toBeGreaterThan(0);
    ptr(L, 'pointerup', c, c - 45 * k);
    expect((L.querySelector('i') as HTMLElement).style.transform).toBe('translate(0px,0px)');
    tick(60); expect(lastAxes()).toBe('0,0,0');
    const R = $('[data-u4-stick="R"]')!; shrink(R, k);
    ptr(R, 'pointerdown', c + 20 * k, c);   // 반지름의 20/45 ≈ 0.44 > 0.3 → 오른쪽 돌기
    expect((R.querySelector('i') as HTMLElement).style.transform).toBe('translate(20px,0px)');
    tick(60); expect(Number(lastAxes()!.split(',')[2])).toBeLessThan(0);
    ptr(R, 'pointerup', c, c);
  });

  it('손잡이 문턱 0.3: 반지름의 0.29 는 안 나가고 0.31 은 나감(왼쪽 앞 · 오른쪽 돌기) (검토 L4)', () => {
    mount('u-park'); serve('r7'); drive();
    const L = $('[data-u4-stick="L"]')!; shrink(L, 1); const R = $('[data-u4-stick="R"]')!; shrink(R, 1);
    const c = 175, r = 150 * 0.3;   // 판 폭 150 → 반지름 45 px
    const at = (el: Element, dx: number, dy: number) => { ptr(el, 'pointerdown', c + dx, c + dy); tick(60); const a2 = lastAxes(); ptr(el, 'pointerup', c + dx, c + dy); tick(60); return a2; };
    expect(['0,0,0', undefined]).toContain(at(L, 0, -0.29 * r));
    expect(at(L, 0, -0.31 * r)).toBe('1.5,0,0');
    expect(['0,0,0', undefined]).toContain(at(R, 0.29 * r, 0));
    expect(Number(at(R, 0.31 * r, 0)!.split(',')[2])).toBeLessThan(0);
  });

  // 팀장 11-28 17:33: 손잡이도 키보드와 같게. 왼쪽 = 이동(위 · 아래 · 왼 · 오른 · 옆걸음 포함), 오른쪽 = 돌기. 대각은 큰 축 하나만. 후진 막음 글 없음
  it('왼쪽 손잡이 = 이동 네 방향(대각은 큰 축 하나) · 오른쪽 = 돌기 · 떼기 · 취소 · 창 흐림이면 0 · 후진 막음 글 없음', () => {
    mount('u-park'); serve('r7'); drive();
    const L = $('[data-u4-stick="L"]')!; shrink(L, 1); const R = $('[data-u4-stick="R"]')!; shrink(R, 1);
    const c = 175, at = (el: Element, dx: number, dy: number) => { ptr(el, 'pointerdown', c + dx, c + dy); tick(60); const a = lastAxes()!; ptr(el, 'pointerup', c + dx, c + dy); tick(60); expect(lastAxes()).toBe('0,0,0'); return a; };
    expect(at(L, 0, -40)).toBe('1.5,0,0');     // 위 = 앞
    expect(at(L, 0, 40)).toBe('-1.5,0,0');     // 아래 = 뒤
    expect(at(L, -40, 0)).toBe('0,1,0');       // 왼 = 왼쪽 옆걸음
    expect(at(L, 40, 0)).toBe('0,-1,0');       // 오른 = 오른쪽 옆걸음
    expect(at(L, 15, -40)).toBe('1.5,-1,0');   // 대각 = 앞 + 오른쪽 두 축(팀장 12/05 19:46 · 명령표 right+up)
    expect(at(L, -40, 15)).toBe('-1.5,1,0');   // 대각 = 뒤 + 왼쪽
    expect(at(L, 5, -5)).toBe('0,0,0');        // 문턱 안
    expect(text($('[data-u4-why]'))).not.toContain('후진');
    expect(Number(at(R, -40, 0).split(',')[2])).toBeGreaterThan(0);   // 오른쪽 손잡이 왼 = 왼쪽 돌기
    expect(Number(at(R, 40, 0).split(',')[2])).toBeLessThan(0);
    expect(at(R, 0, -40)).toBe('0,0,0');       // 오른쪽 손잡이 위아래는 없음
    ptr(L, 'pointerdown', c, c + 40); tick(60); expect(lastAxes()).toBe('-1.5,0,0');
    ptr(L, 'pointercancel', c, c + 40); tick(60); expect(lastAxes()).toBe('0,0,0');   // 취소 = 0
    ptr(L, 'pointerdown', c - 40, c); tick(60); expect(lastAxes()).toBe('0,1,0');
    act(() => { window.dispatchEvent(new Event('blur')); }); tick(60); expect(lastAxes()).toBe('0,0,0');   // 창 흐림 = 0
    ptr(L, 'pointerup', c - 40, c); tick(60);
    act(() => simTune({ ...ORG, real_max_vy: 0 }));   // 옆 상한 0 이면 옆걸음 0 + 까닭
    ptr(L, 'pointerdown', c - 40, c); tick(60); expect(lastAxes()).toBe('0,0,0');
    expect(document.body.textContent).toContain(SIDE_BLOCK);
    ptr(L, 'pointerup', c - 40, c); tick(60);
  });
});

describe('1 · 2 · 3 · 4 키 = 작은 칸 카메라 · 라이다 · 깊이 · 지도 · 큰 칸은 늘 카메라(팀장 12/03 06:44 · W114 지도 맨 끝)', () => {
  it('수정 키 없을 때만 · Shift+1~4 는 모드 · 입력 칸에서는 무시 · 키 줄에 「1~4 작은 칸」', async () => {
    verOk();
    mount('u-park', RUN_ON); serve('r7'); act(() => { push('r7', { location: { floor_id: 'f1', map_version_id: 'v1', x: 30, y: -60, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' } } as never); });   // 임무 중 · 그릴 지도 있음(4 = 지도 · GATE 2e4e702c)
    await settle();
    const big = () => $('[data-u4-big]')!.getAttribute('data-u4-big'), sel = () => $('.vsel [data-view].on')!.getAttribute('data-view'), sub = () => $('.views .small')!.getAttribute('data-u4-sub-view');
    expect(big()).toBe('rgb'); expect(sub()).toBe('map'); expect(sel()).toBe('map');   // 처음 = 앞 카메라 큰 칸(팀장 05:24 D7) · 임무 중 작은 칸 지도 · 단추 불 = 작은 칸 보기
    key('keydown', 'Digit1'); key('keyup', 'Digit1'); expect(big()).toBe('rgb'); expect(sub()).toBe('map');   // 1 카메라 · 2 라이다 · 3 깊이 · 4 지도(W114) = 작은 칸 · 큰 칸은 카메라 그대로
    key('keydown', 'Digit2'); key('keyup', 'Digit2'); expect([big(), sub(), sel()]).toEqual(['rgb', 'lidar', 'lidar']);
    key('keydown', 'Digit3'); key('keyup', 'Digit3'); expect([big(), sub(), sel()]).toEqual(['rgb', 'depth', 'depth']);
    key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect([big(), sub(), sel()]).toEqual(['rgb', 'map', 'map']);
    for (const m of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey']) {
      act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', [m]: true, bubbles: true, cancelable: true })); });
      expect(sub()).toBe('map');
    }
    const input = document.createElement('input'); document.body.append(input); input.focus();
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', bubbles: true, cancelable: true })); });
    expect(sub()).toBe('map'); input.remove();
    // 작은 칸 누름 = 큰 칸과 맞바꿈(모든 작은 칸 보기) · 1 = 카메라를 큰 칸으로(작은 칸은 고른 보기 그대로)
    key('keydown', 'Digit3'); key('keyup', 'Digit3'); click($('.views .small')!);
    expect(big()).toBe('depth'); expect($('[data-cam-inset]')!.getAttribute('data-u4-sub-view')).toBe('rgb'); expect(sel()).toBe('depth');   // 켜진 탭 = 큰 칸에 보이는 것(팀장 12/03 18:52 · 옛: 카메라)
    click($('[data-cam-inset][data-u4-sub-view="rgb"]')!); expect([big(), sub()]).toEqual(['rgb', 'depth']);
    click($('.views .small')!); expect(big()).toBe('depth');
    key('keydown', 'Digit1'); key('keyup', 'Digit1'); expect([big(), sub()]).toEqual(['rgb', 'depth']);
    click($('.views .small')!); key('keydown', 'Digit2'); key('keyup', 'Digit2'); expect([big(), sub()]).toEqual(['rgb', 'lidar']);   // 맞바꾼 뒤에도 키 = 카메라 큰 칸 · 작은 칸 고름
    tick(3000);   // W109: 조종권 없이 Shift+숫자 = 섬 잠깐 펼침 → 원래 키 줄로
    expect(text($('.ctl .keys'))).toContain('1~4작은 칸');
  });
});

describe('큰 보기 뒤 2 m 배경(mai 01:43 2 · 검은 빈 공간에 몸만)', () => {
  const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  const dbl = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  it('시뮬 로봇 · 데모 현장 승인 판이면 더블클릭 큰 보기 카메라 칸이 현장 배경(site) · 데모 아닌 판이면 점 바닥(dots)', async () => {
    const V = { id: 'v1', floor_id: 'f1', number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
      width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
      reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-28T09:00:00Z' };
    // 서버(maps.py site tree)는 데모 세계 건물에도 demo 를 붙임 · 판정은 건물 demo(K-10 지형 코스 12/04)
    const tree = (demo: boolean) => ({ items: [{ id: 's1', name: '공장 터', purpose: 'SIM', demo, buildings: [{ id: 'b1', site_id: 's1', name: '초안 마당', demo, floors: [
      { id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v1', pending_count: 0 }] }] }], next_cursor: null });
    const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 100, y: -200, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
    for (const demo of [true, false]) {
      const s = [vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'sites').mockResolvedValue(tree(demo) as never)];
      mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true } : r))); serve('r7');
      act(() => { push('r7', { location: LOC } as Partial<ScreenState>); });
      await flush(); await flush();
      dbl($('.right .views')!);
      expect($('.right')!.hasAttribute('data-u4-zoom')).toBe(true);
      expect($('[data-u4-rear]')?.getAttribute('data-u4-rear')).toBe(demo ? 'site' : 'dots');
      // 「카메라」(1) = 큰 칸 앞 카메라 ↔ 뒤 3D 맞바꿈(팀장 12/05 20:56 · 옛: 시뮬은 누름이 아무 일도 안 함)
      key('keydown', 'Digit1'); key('keyup', 'Digit1');
      expect($('[data-u4-rear]')).toBeNull();
      expect($('[data-u4-big="rgb"]')).toBeTruthy();
      act(() => { ($('[data-view="rgb"]') as HTMLElement).click(); });
      expect($('[data-u4-rear]')?.getAttribute('data-u4-rear')).toBe(demo ? 'site' : 'dots');
      act(() => root?.unmount()); root = null; box?.remove();
      s.forEach((x) => x.mockRestore());
    }
  });
});

describe('메인 칸 더블클릭 = 무대 안 확대(시안 밖 · 새로 그림)', () => {
  const dbl = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  it('더블클릭 · Esc · 「돌아가기」 · 다시 더블클릭으로 나감 · 확대 중에도 정지 · 손잡이 · 키 줄 · 1~4 · 조종 그대로', () => {
    mount('u-park', RUN_ON); serve('r7'); drive();   // 키 줄 「2 지도」 는 임무 중(W48 팀장 11:02)
    const views = () => $('.right .views')!, on = () => $('.right')!.hasAttribute('data-u4-zoom');
    expect(on()).toBe(false); expect($('[data-u4-zback]')).toBeNull();
    dbl(views()); expect(on()).toBe(true);
    expect($('[data-u4-zback]')!.textContent).toContain('돌아가기');
    expect($('.right .vstop[data-sd-stop="u4"]')).not.toBeNull();
    expect($$('.right [data-u4-stick]').length).toBe(2);
    expect(text($('.right .keys'))).toBe('WS위아래좌우이동AD돌기Space정지1~4작은 칸Shift1~4모드');   // 확대도 같은 글(W95 GUARD 5)
    key('keydown', 'Digit2'); key('keyup', 'Digit2'); expect($('.vsel [data-view].on')!.getAttribute('data-view')).toBe('lidar'); expect($('[data-u4-big="rgb"]')).not.toBeNull();   // 확대도 같은 규칙
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0'); key('keyup', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'Escape'); expect(on()).toBe(false);
    dbl(views()); expect(on()).toBe(true);
    click($('[data-u4-zback]')!); expect(on()).toBe(false);
    dbl(views()); dbl(views()); expect(on()).toBe(false);
    dbl($('.vsel [data-view]')!); expect(on()).toBe(false);   // 단추 위 더블클릭은 확대 아님
  });
});

describe('확대 중 창 · 탭 (검토 L1 · L2)', () => {
  const dbl = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  const on = () => $('.right')!.hasAttribute('data-u4-zoom');
  it('L1: 확대 중 걷기 모드 창의 막 · 창은 확대 화면 뒤 형제(css 로 z 8 · 9) · 막을 누르면 창만 닫히고 확대 그대로 · 막 더블클릭은 확대를 바꾸지 않음', () => {
    mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    dbl($('.right .views')!); expect(on()).toBe(true);
    click($('[data-cell="mode"]')!);
    expect($('.right[data-u4-zoom] ~ .veil')).not.toBeNull(); expect($('.right[data-u4-zoom] ~ [data-u4-mode]')).not.toBeNull();
    const flat = u4css.replace(/\s+/g, ' ');
    expect(flat).toContain('.u4 .right[data-u4-zoom] ~ .veil{z-index:8}');
    expect(flat).toContain('.u4 .right[data-u4-zoom] ~ .modal{z-index:9}');
    dbl($('.right[data-u4-zoom] ~ .veil')!); expect(on()).toBe(true);
    click($('.right[data-u4-zoom] ~ .veil')!);
    expect($('[data-u4-mode]')).toBeNull(); expect(on()).toBe(true);
  });
  it('L2: 확대 중 점검 탭으로 바꾸면 확대가 꺼지고, 조종 탭으로 돌아와도 꺼진 채', () => {
    mount('u-park'); serve('r7'); drive();
    dbl($('.right .views')!); expect(on()).toBe(true);
    click($('[data-seg="점검"]')!); expect(on()).toBe(false);
    click($('[data-seg="조종"]')!);
    expect(on()).toBe(false); expect($('[data-u4-zback]')).toBeNull();
  });
});

describe('로봇 목록 줄 순서 = 공용 fleetOrder(긴급 → 실기 → 데모 → 사용자 시뮬 → 받은 순서)', () => {
  it('시뮬 · 실기 섞인 목록: 실기가 위, 시뮬이 아래 · 정지 잠금(경고) 실기는 맨 위', () => {
    const sim = { ...ON.find((r) => r.id === 'r7')!, id: 's9', name: 'S-9', sim: true };
    mount('u-park', [sim, ...ON]); serve('r7');
    const rows = () => $$('.rail [data-robot-row]').map((e) => e.getAttribute('data-robot-row'));
    const got = rows();
    expect(got[got.length - 1]).toBe('s9');   // 사용자 시뮬은 맨 아래
    expect(new Set(got)).toEqual(new Set(['s9', ...ON.map((r) => r.id)]));
  });
});

describe('railOrder', () => {
  it('뜨거운 관절(경고) 시뮬도 맨 위 · 그다음 실기 · 데모 · 사용자 시뮬', () => {
    const base = ON.find((r) => r.id === 'r7')!, temp = (t: number) => ({ temperature: { joints: Array.from({ length: 12 }, (_, i) => (i === 0 ? t : 30)) } });
    const real = { ...base, id: 'a', sim: false, online: true, unknown: undefined, robotInfo: { ...base.robotInfo, ...temp(30) } } as Robot;
    const demo = { ...real, id: 'b', sim: true }, user = { ...real, id: 'c', sim: true }, hot = { ...user, id: 'd', robotInfo: { ...real.robotInfo, ...temp(72) } } as Robot;   // 옛: 65(경고). 60~69 는 이제 주의라 다른 주의와 같은 칸 · 맨 위는 위험(70 ~)
    expect(railOrder([user, demo, hot, real], new Set(['b'])).map((x) => x.id)).toEqual(['d', 'a', 'b', 'c']);
  });
  it('연결 끊김(한 번 붙었다 끊김)은 그 밖보다 앞 · 연결 전은 그 밖(팀장 11/28 16:14 · 11/30 00:47)', () => {
    const base = ON.find((r) => r.id === 'r7')!;
    const cool = { temperature: { joints: Array.from({ length: 12 }, () => 30) } };
    const real = { ...base, id: 'a', sim: false, online: true, unknown: undefined, status: 'IDLE', battery: 80, attention: [], robotInfo: { ...base.robotInfo, ...cool } } as unknown as Robot;
    const gone = { ...real, id: 'g', sim: true, online: false, status: 'IDLE' } as Robot, pre = { ...real, id: 'p', online: false, status: null, seenAt: '' } as unknown as Robot;
    expect(railOrder([real, pre, gone], new Set()).map((x) => x.id)).toEqual(['g', 'a', 'p']);
  });
});

describe('걷기 모드 창(시안 u4_7)', () => {
  it('조종권 없이 모드 칸을 누르면 창을 열지 않고 까닭 한 줄 · gait 0 (검토 21:25)', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    click($('[data-cell="mode"]')!);
    expect($('[data-u4-mode]')).toBeNull();
    expect(text($('[data-u4-why]'))).toBe('조종을 시작해야 걷기 모드를 바꿀 수 있습니다.');
    expect(w.of('gait')).toEqual([]);
  });

  it('모드 칸 Enter 키: 누름과 같음(조종권 없음 → 까닭 줄 · 창 없음, 조종 중 → 창) · gait 0', () => {
    const enter = (el: Element) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); });
    mount('u-park'); serve('r7');
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    enter($('[data-cell="mode"]')!);
    expect($('[data-u4-mode]')).toBeNull(); expect(text($('[data-u4-why]'))).toBe('조종을 시작해야 걷기 모드를 바꿀 수 있습니다.');
    drive();
    enter($('[data-cell="mode"]')!);
    expect($('[data-u4-mode] .ttl')!.textContent).toBe('걷기 모드를 Classic 로 바꿀까요?');
    expect(w.of('gait')).toEqual([]);
  });

  it('시안 u4_7: Shift+2 는 창 없이 보내지 않고 Sports 를 고른 확인 창 · 바꾸기를 눌러야 gait 하나 · 못 쓰는 모드 · 조종권 없음은 원래 까닭', () => {
    const key = (code: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code, shiftKey: true, bubbles: true, cancelable: true })); });
    mount('u-park'); serve('r7');
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    key('Digit2');
    expect($('[data-u4-mode]')).toBeNull(); expect(w.of('gait')).toEqual([]);
    drive();
    const n0 = w.of('gait').length;
    key('Digit2');
    expect($('[data-u4-mode] .ttl')!.textContent).toBe('걷기 모드를 Sports 로 바꿀까요?');
    expect(w.of('gait').length).toBe(n0);
    click($('[data-u4-mode-go]')!);
    expect(w.of('gait').length).toBe(n0 + 1);
    key('Digit3');
    expect($('[data-u4-mode]')).toBeNull();
  });

  // BUTTON-SWEEP-1547 F3 · Codex VERIFY-SWEEP-F3F6 3 차: 모드 「바꾸는 중」 은 섬의 따로 된 상태 줄. 경고 · 다른 안내와 겹쳐도 빠지지 않고, 조종권을 놓으면 바로 사라짐
  const isleText = () => [...box.querySelectorAll('[data-u4-alert]')].map((e) => e.textContent ?? '').join(' / ');
  // 보이는지는 실제 u4.css 를 붙여 계산된 display 로(4 차: DOM 에 있어도 .irow~.irow 가 숨겼음)
  const shown = (sel: string) => { const e = box.querySelector<HTMLElement>(`[data-u4-alert] ${sel}`); return !!e && getComputedStyle(e).display !== 'none'; };
  const withCss = () => { const st = document.createElement('style'); st.textContent = u4css; document.head.append(st); onTestFinished(() => st.remove()); };
  const askSport = () => { click($('[data-cell="mode"]')!); click($('[data-u4-gait="sport"]')!); click($('[data-u4-mode-go]')!); };
  it('F3 3 차: 3.5 초 경고가 먼저 떠 있어도 대기 줄이 요청 때 바로 생기고 경고가 끝난 뒤에도 결과까지 남는다', () => {
    withCss(); mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    act(() => { pushIsland('r7', { tone: 'warn', title: '시험 경고', ms: 3500 }); });
    askSport();
    expect(isleText()).toContain('시험 경고'); expect(isleText()).toContain('Sports 모드로 바꾸는 중');
    expect(shown('.irow[data-tone="warn"]')).toBe(true); expect(shown('[data-u4-gait-wait]')).toBe(true);
    tick(1700); expect(isleText()).toContain('시험 경고'); expect(isleText()).toContain('Sports 모드로 바꾸는 중');
    tick(2800);
    expect(isleText()).not.toContain('시험 경고'); expect(isleText()).toContain('Sports 모드로 바꾸는 중');
    const rid = String(w.of('gait').pop()!.id);
    act(() => { push('r7', { gait: { gait: 'sport', available: ['classic', 'sport'] }, gait_result: { request_id: rid, gait: 'sport', status: 'SUCCEEDED', code: null, sdk_code: null } } as never); });
    expect(isleText()).not.toContain('바꾸는 중'); expect(isleText()).toContain('Sports 모드로 바꿨습니다');
  });
  it('F3 4 차: 모드 대기 중 「인사」 접수 안내가 떠도 대기 줄이 함께 보인다(계산된 display)', () => {
    withCss(); mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    askSport();
    click($('[data-u4-act="Hello"]') ?? $('[data-u4-act]')!);
    expect(w.of('action').length + w.of('pose').length).toBeGreaterThan(0);
    expect(isleText()).toContain('서버 접수'); expect(shown('[data-u4-gait-wait]')).toBe(true);
  });
  it('F3 3 차: 6.5 초 경고 중 요청 뒤 조종권을 놓으면 대기 줄이 바로 사라지고 경고가 끝난 뒤에도 다시 나오지 않는다', () => {
    onTestFinished(clearLocalBell);   // 조종권 놓음이 남긴 종 기록을 다음 시험(W157 「연결 끊김」 한 곳)에 넘기지 않음
    mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    act(() => { pushIsland('r7', { tone: 'warn', title: '시험 경고', ms: 6500 }); });
    askSport();
    expect(isleText()).toContain('Sports 모드로 바꾸는 중');
    act(() => { w.recv(lease('r7', null)); });
    expect(isleText()).not.toContain('바꾸는 중');
    tick(7639); expect(isleText()).not.toContain('바꾸는 중');
    tick(6686); expect(isleText()).not.toContain('바꾸는 중');
  });

  it('연 뒤 조종권을 잃으면 창이 닫히고 gait 0 (검토 21:25)', () => {
    mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    const n0 = w.of('gait').length;
    click($('[data-cell="mode"]')!); click($('[data-u4-gait="sport"]')!);
    act(() => { w.recv(lease('r7', null)); });
    expect($('[data-u4-mode]')).toBeNull(); expect(w.of('gait').length).toBe(n0);
  });

  it('L3: 못 쓰는 모드는 눌러도 고르지 않고 보내지 않음', () => {
    mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    click($('[data-cell="mode"]')!);
    const n0 = w.of('gait').length;
    click($('[data-u4-gait="start"]')!);
    expect($('[data-u4-mode] .ttl')!.textContent).toBe('걷기 모드를 Classic 로 바꿀까요?');   // 못 쓰는 모드는 고르지 않음
    click($('[data-u4-gait="sport"]')!); click($('[data-u4-gait="start"]')!);
    expect($('[data-u4-mode] .ttl')!.textContent).toBe('걷기 모드를 Sports 로 바꿀까요?');
    click($('[data-u4-mode-go]')!);
    const sent = w.of('gait'); expect(sent.length).toBe(n0 + 1); expect(sent[sent.length - 1].gait).toBe('sport');
    expect(sent.some((m) => m.gait === 'start')).toBe(false);
  });

  it('창은 연 때의 stop_gen · 조종권에 묶임(다시 시작 창과 같은 useRestartAsk): stop_gen 이 바뀌거나 조종권을 잃으면 닫히고 아무것도 안 보냄', () => {
    mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] } } as Partial<ScreenState>); });
    const n0 = w.of('gait').length;
    click($('[data-cell="mode"]')!); expect($('[data-u4-mode]')).not.toBeNull();
    act(() => { push('r7', { stop_gen: (st.r7.stop_gen ?? 0) + 1 }); });
    expect($('[data-u4-mode]')).toBeNull();
    click($('[data-cell="mode"]')!); expect($('[data-u4-mode]')).not.toBeNull();
    act(() => { w.recv(lease('r7', null)); });
    expect($('[data-u4-mode]')).toBeNull();
    expect(w.of('gait').length).toBe(n0);
  });

  it('모드 칸을 누르면 창 · 고른 모드로 바꾸기는 서버 gait 하나 · 취소는 아무것도 안 보냄 · 쓸 수 있는 모드가 빈 목록이면 창 대신 까닭', () => {
    mount('u-park'); serve('r7'); drive();
    act(() => { push('r7', { gait: { gait: 'classic', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>); });
    click($('[data-cell="mode"]')!);
    expect($('[data-u4-mode] .ttl')!.textContent).toBe('걷기 모드를 Classic 로 바꿀까요?');
    click($('[data-u4-gait="start"]')!);
    expect($('[data-u4-mode] .ttl')!.textContent).toBe('걷기 모드를 START 로 바꿀까요?');
    expect($('[data-u4-mode-go]')!.textContent).toBe('START 로 바꾸기');
    const n0 = w.of('gait').length;
    click($('[data-u4-mode-cancel]')!); expect($('[data-u4-mode]')).toBeNull(); expect(w.of('gait').length).toBe(n0);
    click($('[data-cell="mode"]')!); click($('[data-u4-gait="sport"]')!); click($('[data-u4-mode-go]')!);
    expect($('[data-u4-mode]')).toBeNull();
    const sent = w.of('gait'); expect(sent.length).toBe(n0 + 1); expect(sent[sent.length - 1].gait).toBe('sport');
    act(() => { push('r7', { gait: { gait: 'classic', available: [] } } as Partial<ScreenState>); });
    expect($('[data-gait-none]')).not.toBeNull(); click($('[data-cell="mode"]')!); expect($('[data-u4-mode]')).toBeNull();
  });
});

// 시뮬 · 데모 로봇(팀장 11-28 · 서버는 시뮬이면 server_drive_allowed 를 늘 거짓으로 줌): 웹 조종은 「주인 === 나 && 연결됨」 으로 연다. 실기 규칙은 그대로
describe('로봇 탭 · 시뮬 로봇 조종 열림', () => {
  const SIM = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, serverDrive: false } : r));
  it('canDrive: 실기는 서버 허용이 있어야만 · 시뮬은 내 것 · 연결됨일 때만 · 총괄도 남의 시뮬은 막힘', () => {
    const [kim, lee, park] = USERS, r7 = ROBOTS.find((r) => r.id === 'r7')!, sim = { ...r7, sim: true, serverDrive: false };
    expect(canDrive({ user: park, phone: false }, { ...r7, serverDrive: false })).toBe(false);   // 실기 Go2 X · 서버 허용 없음 = 그대로 막힘
    expect(canDrive({ user: kim, phone: false }, { ...r7, serverDrive: false })).toBe(false);
    expect(canDrive({ user: park, phone: false }, { ...r7, serverDrive: true })).toBe(true);
    expect(canDrive({ user: kim, phone: false }, { ...r7, serverDrive: true, leaseActions: 'take' })).toBe(true);    // 총괄 · 남 담당 실기: 서버 take(아무도 안 쥠)일 때만(s20)
    expect(canDrive({ user: kim, phone: false }, { ...r7, serverDrive: true, leaseActions: 'none' })).toBe(false);   // none = 누를 것 없음(쥔 사람 있음 · 넘기는 중)
    expect(canDrive({ user: kim, phone: false }, { ...r7, serverDrive: false, leaseActions: 'take' })).toBe(false);  // take 여도 서버 경유 조종 꺼짐이면 막힘
    expect(canDrive({ user: kim, phone: false }, { ...sim, leaseActions: 'take' })).toBe(true);                     // 결정 81: 총괄 · 아무도 안 쥔 남의 시뮬
    expect(canDrive({ user: park, phone: false }, sim)).toBe(true);
    expect(canDrive({ user: park, phone: false }, { ...sim, online: false })).toBe(false);
    expect(canDrive({ user: park, phone: true }, sim)).toBe(false);
    expect(canDrive({ user: lee, phone: false }, sim)).toBe(false);
    expect(canDrive({ user: kim, phone: false }, sim)).toBe(false);
    expect(canDrive({ user: park, phone: false }, { ...sim, sim: false })).toBe(false);   // sim 값이 없으면 실기로 본다
  });
  it('총괄 · 남의 시뮬: 서버가 take 를 안 주면 「내 담당 … 만」 이 아닌 까닭 · 내 다른 기기가 쥐면 조종 시작 = take (2 단계 조정 21:18 가)', () => {
    mount('u-kim', SIM); serve('r7');
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'none' }); });
    click($('[data-robot-row="r7"]')!);
    click($('[data-u4-drive]')!);
    expect(($('[data-u4-alert]')?.textContent ?? '').split(CHIEF_NO_TAKE).length - 1).toBe(1);   // W133(mai 04:17): 까닭은 섬 한 곳(잠금 줄 꼬리면 지나가는 줄 없음)
    expect(w.of('lease.take')).toEqual([]);
    act(() => { w.recv({ ...lease('r7', { id: 'u-kim', name: '김OO' }, null), lease_actions: 'none' }); });   // 같은 계정 다른 기기가 쥠(서버는 take 를 주지 않음)
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBeNull();
    click($('[data-u4-drive]')!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);   // 서버 409 → 「가져오기」 창(u11)
  });
  it('내 시뮬 로봇: 조종 시작 → 조종권 → 키 · 손잡이 명령 · STOP 이 먼저', () => {
    mount('u-park', SIM); serve('r7');
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBeNull();
    drive();
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    click($('.views .vstop')!);
    expect(w.of('stop').filter((m) => m.robot === 'r7').length).toBe(1);
    tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp');
  });
  it('남의 시뮬 로봇: 조종 시작이 꺼지고 까닭 한 줄 · 조종권 요청 없음', () => {
    mount('u-lee', SIM); serve('r7');
    click($('[data-robot-row="r7"]')!);
    expect($('.rail .rcard.on')!.getAttribute('data-robot-row')).toBe('r7');
    const b = $('[data-u4-drive]')!;
    expect(b.getAttribute('aria-disabled')).toBe('true'); click(b); expect(($('[data-u4-alert]')?.textContent ?? '').split('내 담당 시뮬 로봇만 조종할 수 있습니다.').length - 1).toBe(1);   // W133(mai 04:17): 까닭은 섬 한 곳(잠금 줄 꼬리면 지나가는 줄 없음)
    expect(w.of('lease.take')).toEqual([]);
  });
  it('실기 Go2 X(서버 허용 없음): 내 것이어도 조종 시작이 꺼짐', () => {
    mount('u-park', ROBOTS); serve('r7');
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true');
    click($('[data-u4-drive]')!);
    expect(($('[data-u4-alert]')?.textContent ?? '').split('웹 조종 꺼짐').length - 1).toBe(1);   // W133(mai 04:17): 까닭은 섬 한 곳(잠금 줄 꼬리면 지나가는 줄 없음)
    expect(w.of('lease.take')).toEqual([]);
  });
});

// 팀장 12/07 실기 21:11 (owner-test-2101): 「조종 시작」 은 확인 창 없이 한 번에 풀기(옛 시안 u4_10 「풀고 조종 시작」 창 없앰). 정지 확인 · 세대 묶음(검토 H1)은 그대로
describe('로봇 탭 · 조종 시작 = 창 없이 풀기', () => {
  it('정지 잠금 · 「조종 시작」 한 번 = unlock 1 회 · 창 없음', () => {
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    click($('[data-u4-drive-unlock]')!);
    expect($('[data-u4-restart-ask]')).toBeNull();
    expect(w.of('unlock').map((m) => m.robot)).toEqual(['r7']);
  });

  // 검토 H1(11/28 20:25): 누른 풀기는 그때의 STOP(stop_gen) 하나에만. 기다리는 동안 다른 곳에서 풀리거나 세대가 바뀌면 보내지 않는다
  it('정지 확인 전에 누른 뒤 다른 곳에서 풀림 → 새 STOP(stop_gen +1) 이 와도 저절로 풀지 않고 unlock 0', () => {
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    act(() => push('r7', { speed: 0.4 }));   // 아직 움직임 = 풀기 대기
    click($('[data-u4-drive-unlock]')!);
    const g = st.r7.stop_gen ?? 0;
    act(() => push('r7', { latched: false, speed: 0 }));   // 다른 화면에서 풀림
    act(() => push('r7', { latched: true, stop_gen: g + 1 }));   // 누군가의 새 STOP
    tick(2000);
    expect($('[data-u4-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toEqual([]);
  });

  it('누른 뒤 정지 확인 전에 세대만 바뀌면(새 STOP) 보내지 않음 · 다시 누르면 새 세대로 1 회', () => {
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    act(() => push('r7', { speed: 0.4 }));
    click($('[data-u4-drive-unlock]')!);
    const g = st.r7.stop_gen ?? 0;
    act(() => push('r7', { latched: true, stop_gen: g + 1, speed: 0 })); tick(500);
    expect(w.of('unlock')).toEqual([]);
    click($('[data-u4-drive-unlock]')!); tick(100);
    expect(w.of('unlock').map((m) => [m.robot, m.stop_gen])).toEqual([['r7', g + 1]]);
  });

  it('정지됨 칸 Damping 은 진짜 <button type="button"> (검토 L3) · 「조종 시작」(풀기)은 키보드로 누를 수 있는 role=button', () => {
    mount('u-park'); serve('r7'); drive();
    click($('.views .vstop')!);
    expect($('[data-u4-damp]')!.tagName).toBe('BUTTON'); expect($('[data-u4-damp]')!.getAttribute('type')).toBe('button');
    expect($('[data-u4-drive-unlock]')!.tagName).toBe('BUTTON'); expect($('[data-u4-drive-unlock]')!.tabIndex).toBe(0);   // W133: 풀기 = 섬 「조종 시작」(진짜 button)
    expect(u4css).toContain(':where(.u4 .vslot) button{border:0;padding:0;font-family:inherit;cursor:pointer}');
  });
});

// 3D 칸 말풍선 안 안내(조종권 받음 · 잠금 해제 후 등)는 폰 조종 화면의 어두운 칸(.dv-note) 이 아니라 말풍선 글자 그대로(5195 사진에서 어두운 칸 위 어두운 글자)
it('로봇 탭 말풍선 안 dv-note 는 바탕 없이 말풍선 글자색', () => {
  expect(u4css).toMatch(/\.u4 \.bub \.dv-note\{[^}]*background:none[^}]*color:inherit/);
});

// 팀장 11-28 23:48: 확대(전체 화면 조종) 배치를 폰 시안 u1_2 자리로 · 입력 · 정지 동작은 그대로(보이기만)
describe('확대 조종 배치(폰과 같은 자리)', () => {
  const dbl = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  const flat = u4css.replace(/\s+/g, ' ');
  it('키 안내: 확대 중엔 「이동」 한 단어 + ↑ ↓ ← → 그림만 · 위쪽 가운데 · 평소 키 줄은 그대로', () => {
    mount('u-park', RUN_ON); serve('r7'); drive();   // 키 줄 「2 지도」 는 임무 중(W48 팀장 11:02)
    expect(text($('.right .keys'))).toContain('Space정지');
    dbl($('.right .views')!);
    const k = $('.right .keys')!;
    expect(text(k)).toBe('WS위아래좌우이동AD돌기Space정지1~4작은 칸Shift1~4모드');   // W95 GUARD 5: 평소 · 큰 보기 같은 글
    expect(k.querySelector('kbd')!.textContent).toBe('W');   // 장부 C10: 이동 칸 맨 앞 W S
    expect(flat).toContain('.u4 .right[data-u4-zoom] .ctl{position:fixed;left:16px;right:16px;top:140px;bottom:auto;justify-content:center;pointer-events:none}');   // 11/30 01:06 배열: 위 줄(돌아가기 · 보기) 아래 · transform 없음(말하기 fixed 기준이 바뀌지 않게)
  });
  it('자리: 손잡이 아래 양끝(오른쪽은 정지 왼쪽) · 정지 오른쪽 아래 · 말하기는 정지 바로 위 · 판 바탕 없음 · 임무 카드 자리 그대로 · 돌아가기 오른쪽 여백', () => {
    expect(flat).toContain('.u4 .right[data-u4-zoom] .deck{position:fixed;left:16px;right:16px;top:auto;bottom:16px;height:200px;z-index:7;background:none;border:0;backdrop-filter:none;-webkit-backdrop-filter:none;pointer-events:none}');
    expect(flat).toContain('.u4 .right[data-u4-zoom] .deck [data-u4-stick="R"]{right:172px!important}');
    // 11/30 02:48 배열: 오른쪽 아래 한 줄 칸(zdock) · 정지 · 말하기 · 조종은 그 안 흐름 · 임무 카드는 왼쪽 칸(zleft) 흐름
    expect(flat).toContain('.u4 .right[data-u4-zoom] .zdock{position:absolute;right:24px;bottom:24px;width:160px;z-index:5;display:flex;flex-direction:column');
    expect(flat).toContain('.u4 .right[data-u4-zoom] .zdock>.vstop,.u4 .right[data-u4-zoom] .zdock>.vslot{position:relative!important;');
    expect(flat).toContain('.u4 .right[data-u4-zoom] .zdock>.talk{height:72px;');
    expect(flat).not.toContain('.u4 .right[data-u4-zoom] .job{');
    expect(flat).toContain('.u4 .right[data-u4-zoom] .vsel{left:172px;top:24px}');
  });
  it('도움말 알약(시안 밖 · 새로 그림): 가는 선 · 작은 글 · 표시 붙음', () => {
    mount('u-park'); serve('r7');
    // W111: 옛 조이스틱 칸 위 도움말 알약은 없앰 · 지나가는 글은 알림 섬(위 가운데) 한 자리
    expect($('[data-u4-why]')).toBeNull(); expect($('.deck .why')).toBeNull();
    click($('[data-cell="mode"]')!);   // 조종권 없이 모드 칩 = 까닭 한 줄(say)
    expect($('[data-u4-alert] [data-u4-why]')).not.toBeNull();
    expect(flat).toContain('.u4 .isle[data-u4-alert="pill"]{padding:6px 16px 6px 6px;border-radius:999px}');
  });
});

describe('조종권 단추 · 머리 칩 글 (시안 u11_2 ~ u11_4)', () => {
  it('단추: 내 조종 = 조종 중 · 그 밖 = 조종 시작(D11 한 규칙 · 요청 · 회수는 조종권 단추에만)', () => {
    expect(driveLabel({ mine: true })).toBe('조종 끝내기');   // W133(mai 03:14): 같은 자리 「조종 놓기」
    expect(driveLabel({ mine: false })).toBe('조종 시작');
  });
  it('칩: 리모컨 우선 · 보기 전용 · 요청 중이면 지금 조종자 · 그 밖은 내 조종 로봇', () => {
    expect(barChipText({ at: 'remote', name: 'K-01', holder: null, driving: ['K-01'] })).toBe('K-01 리모컨 우선');
    expect(barChipText({ at: 'handed', name: 'K-01', holder: '운영자 A', driving: [] })).toBe('K-01 보기 전용');
    expect(barChipText({ at: 'ask', name: 'K-01', holder: '운영자 A', driving: [] })).toBe('운영자 A 조종 중');
    expect(barChipText({ at: 'ask', name: 'K-01', holder: null, driving: [] })).toBeNull();
    expect(barChipText({ at: null, name: '', holder: null, driving: ['K-01', 'K-03'] })).toBe('K-01 외 1 대 조종 중');
    expect(barChipText({ at: 'link', name: 'K-01', holder: null, driving: [] })).toBeNull();
  });
  it('리모컨 우선 덧말 둘은 시안 자리 · 모드 덧말은 걷는 동안만', () => {
    // W111: 「걷는 중 · 멈춘 뒤 바꾸기」 = 정보 한 줄(로봇 뷰 아래) · 「리모컨 조종 중」 = 알림 섬 조종권 알약
    expect(u4src).toContain("line?.at === 'remote' && moving ? <span className=\"g dk tag\" style={{ position: 'static' }} data-u4-whyb=\"mode\">");
    expect(u4src).toContain('<b data-u4-whyb="drive">{REMOTE_LINE}</b>');
    expect(u4css).toMatch(/\.u4 \.whyb\{position:absolute;z-index:3;height:30px/);
  });
});

describe('W102 큰 보기 위 조종권 줄 · 창(시안 u11_1 ~ u11_4 · mai 18:27 바탕은 큰 보기 그대로)', () => {
  const REMOTE = [{ key: 'go2-drive-input', kind: 'OTHER', label: '리모컨 조종 중', state: 'OK' }];
  /** 조종 시작 → 큰 보기 열림(닫지 않음) */
  const take = () => { click($('[data-u4-drive="take"]')!); act(() => { push('r7', { latched: false }); }); tick(100); expect($('.right')!.hasAttribute('data-u4-zoom')).toBe(true); };
  it('u11_4 리모컨 우선: 줄은 키 줄 아래 가운데 칸 하나(글은 시안) · 「리모컨 조종 중」 은 조종 단추 칸 맨 위 · 「걷는 중 · 멈춘 뒤 바꾸기」 는 걷는 동안만 임무 카드 아래', () => {
    mount('u-park'); serve('r7'); take();
    act(() => { push('r7', { devices: REMOTE as never }); });
    // W118 round 2b(팀장 01:06): 노란 위 띠 「리모컨이 우선입니다 …」 없음 · 섬 한 줄 「리모컨 조종 중」 만(큰 보기 = 키 안내 알약 자리 한 몸)
    expect($$('[data-drive-line]').length).toBe(0);
    expect(box.textContent).not.toContain('리모컨이 우선입니다');
    expect(text($('[data-u4-keys] [data-u4-whyb="drive"]'))).toBe('리모컨으로 조종 중입니다.');
    expect($$('[data-u4-whyb="drive"]').length).toBe(1);
    expect($('[data-u4-whyb="mode"]')).toBeNull();
    act(() => { push('r7', { speed: WALK_MIN_SPEED + 0.2 } as Partial<ScreenState>); });
    expect(text($('[data-u4-info] > [data-u4-whyb="mode"]'))).toBe('걷는 중 · 멈춘 뒤 바꾸기');   // W111: 정보 한 줄(큰 보기 = 동작 단추 줄 위)
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .ctl>.over{position:relative;left:auto;top:auto;transform:none;');
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zdock>.whyb{position:static!important;align-self:center}');
  });
  it('u11_1 요청 창은 큰 보기 위 그대로 · u11_3 넘긴 뒤 넘김 줄은 키 줄 아래 · 「조종하려면 조종권 회수를 누르세요」 를 키 줄에 되풀이하지 않음 · 총괄 단추는 「조종권 회수」', () => {
    mount('u-park'); serve('r7'); take();
    act(() => { w.recv({ t: 'lease.requested', robot: 'r7', request_id: 'q7', requester: { id: 'u-lee', display_name: '운영자 B', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 9000).toISOString() }); });
    expect(text($('[data-takeover-ask] [data-keep]'))).toBe('계속 조종');
    expect(text($('[data-takeover-ask] [data-give]'))).toBe('넘기기');
    act(() => { rt.respond('r7', true); });
    act(() => { w.recv({ ...lease('r7', { id: 'u-lee', name: '운영자 B' }), lease_actions: 'recall' }); });
    expect($('.right')!.hasAttribute('data-u4-zoom')).toBe(true);
    expect(text($('.right[data-u4-zoom] [data-u4-keys] [data-drive-line="handed"]'))).toBe('운영자 B 님에게 조종권 넘김');   // W118 round 2b: 섬 한 줄(키 안내 알약 자리)
    expect(text($('[data-u4-keys]'))).not.toContain('조종하려면');
    expect(text($('[data-u4-lease]'))).toBe('조종권 회수');
  });
  it('남이 쥔 로봇에서 조종권 없이 ↑ = 섬 안 회수 글은 「조종하려면 조종권 회수」 하나(GATE 12b5e5c4 · 보통 보기 · 큰 보기)', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv({ ...lease('r7', { id: 'u-lee', name: '운영자 B' }), lease_actions: 'recall' }); });
    const count = () => (text($('[data-u4-alert]')).match(/조종권 회수/g) ?? []).length;
    for (const zoomed of [false, true]) {
      if (zoomed) act(() => { box.querySelector('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
      key('keydown', 'ArrowUp'); key('keyup', 'ArrowUp');
      expect(text($('[data-u4-alert] [data-u4-peek]'))).toBe('조종하려면 조종권 회수');
      expect(count()).toBe(1);
      expect(w.of('cmd').length).toBe(0);
    }
  });
});

describe('관절 경고 말풍선 · 마우스 온도 (시안 u4_2 · u4_4)', () => {
  it('말풍선 첫 줄 조사는 받침대로 · 둘째 줄은 시안 글', () => {
    expect(hotBub('앞 오른 고관절', 61.6)).toBe('앞 오른 고관절이 온도가 높습니다 · 62 °C');
    expect(hotBub('앞 왼 종아리', 60)).toBe('앞 왼 종아리가 온도가 높습니다 · 60 °C');
    // 옛 둘째 줄 「경고 60 °C 넘음 · 걷기는 계속합니다 · 쉬게 하려면 「앉아」」 은 없앰(팀장 11/30 12:54) → 단계 글 HEAT_SAY
    expect(u4src).toContain('<small>{HEAT_SAY[heat!]}</small>');
    expect(u4src).not.toContain('걷기는 계속');
  });
  it('마우스 꼬리표: 관절 이름 + 온도 · 값 없으면 보고 없음', () => {
    expect(jointTip('FR_calf', 48.2)).toBe('오른쪽 앞다리 무릎 48 °C');
    expect(jointTip('RL_hip', null)).toBe('왼쪽 뒷다리 고관절 온도 받기 전');
    expect(u4src).toContain("temps={tab === 'check' ? temps?.joints ?? null : null}");
  });
});

describe('어두운 판 지도 (리드 사진 00:30)', () => {
  it('서버 판 그림은 어두운 판에서 밝기를 --paper ~ 벽 회색으로 옮김 · 공장 그림은 그대로 · 칸 바탕 --paper', () => {
    expect(u4src).toContain("const dark = !light() && !!src && src !== fac && src !== thumb;");
    expect(u5src).toContain('tableValues="0.2745 0.0706"');   // R: 벽 0x46 → 바탕 0x12 · 값은 proto/u5.tsx 한 곳으로 옮김(W52 · 관제 작은 지도가 같은 색을 씀)
    expect(u4src).toContain('export { PLAN_DARK };');
    expect(u4src).toContain("filter: dark ? 'url(#u4-plan-d)' : undefined");
    expect(u4css).toContain('.u4.proto:not(.light) .mapv{background:#12161d}');
  });
});

describe('조종 한 식 (contracts teleop · 팀장 11-28 23:08)', () => {
  const ORG = { sim_max_vx: 1.0, sim_max_vy: 0.4, sim_max_wz: 1.0, sim_key_vx: 0.6, stick_deadzone: 0.1 } as never;
  it('서버 경유 시뮬: 키 = keyStick 자리 → stickVelocity · 실기는 고정 명령표 그대로', () => {
    const caps = teleopCaps(ORG, true), want = (k: Parameters<typeof keyStick>[0]) => stickVelocity(keyStick(k, caps, 0.6), caps, deadzone(ORG)).map((v) => Math.round(v * 1e6) / 1e6 || 0);
    expect(axesOf(['up'], ORG, true)).toEqual(want(['forward']));
    expect(axesOf(['up'], ORG, true)[0]).toBeCloseTo(0.6, 6);   // 앞 키 = sim_key_vx
    expect(axesOf(['down'], ORG, true)[0]).toBeCloseTo(-0.6, 6);
    expect(axesOf(['left'], ORG, true)).toEqual([0, 0.4, 0]);
    expect(axesOf(['rotr', 'up'], ORG, true)).toEqual(want(['forward', 'turn_right']));
    expect(axesOf(['up', 'down'], ORG, true)).toEqual([0, 0, 0]);   // 반대 키 = 0 (keyStick)
    // 시뮬 · 데모는 표에 없는 조합도 막지 않음(팀장 결정 · 조합은 정책 몫): 옆 + 돌기 · 앞 + 옆 · 뒤 + 돌기
    expect(axesOf(['left', 'rotl'], ORG, true)).toEqual([0, 0.4, 1]);
    expect(axesOf(['up', 'right'], ORG, true)).toEqual([want(['forward'])[0], -0.4, 0]);
    expect(axesOf(['down', 'rotr'], ORG, true)[2]).toBe(-1);
    expect(axesOf(['left', 'rotl'], ORG, false)).toEqual([0, 0, 0]);   // 실기 = 표에 없는 조합 0 그대로
    expect(axesOf(['up'], ORG, false)).toEqual([1.5, 0, 0]);   // 실기 = 표 값
    // 화면 손잡이 기울기(비례): 민 축은 그 기울기 · 키보드와 같은 식
    expect(axesOf(['up'], ORG, true, [0.5, 0, 0])[0]).toBeCloseTo(0.25, 6);
    expect(tokStick(['up', 'rotl'], ORG, true)).toEqual(keyStick(['forward', 'turn_left'], caps, 0.6));
    expect(tokStick(['up', 'rotl'], ORG, false)).toEqual([1, 0, 1]);
  });
  it('표 밖 조합 옆 + 돌기(키 ← + A · 손잡이 왼 + 왼 돌기): 서버 경유 시뮬 · 데모는 COMBO_BLOCK 줄 없이 값을 보냄 · 실기는 0 + COMBO_BLOCK (fe299a01 M2 · M3 · 데모 = 시뮬 식 팀장 12/02 15:20 대각선)', () => {
    const box1 = (el: HTMLElement) => { el.getBoundingClientRect = () => ({ left: 100, top: 100, width: 150, height: 150, right: 250, bottom: 250, x: 100, y: 100, toJSON() {} }) as DOMRect; };
    const pp = (el: Element, type: string, x: number, y: number, pointerId: number) => act(() => { el.dispatchEvent(Object.assign(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }), { pointerId })); });
    for (const kind of ['real', 'sim', 'demo'] as const) {
      const r7 = ROBOTS.find((r) => r.id === 'r7')!;
      mount('u-park', ROBOTS.map((r) => (r.id === 'r7' ? { ...r7, serverDrive: true, ...(kind === 'real' ? {} : { sim: true, demo: kind === 'demo' }) } : r))); serve('r7'); drive();
      const real = kind === 'real', why = () => text($('[data-u4-why]'));   // 데모 로봇 = 시뮬 식(몸이 시뮬 · 서버가 시뮬 상한으로 봄 · 팀장 12/02 15:20)
      // 키: ← (왼 옆) + A (왼 돌기)
      key('keydown', 'ArrowLeft'); key('keydown', 'KeyA'); tick(60);
      if (real) { expect(lastAxes(), kind).toBe('0,0,0'); expect(why(), kind).toBe(COMBO_BLOCK); }
      else { const [, vy, wz] = lastAxes()!.split(',').map(Number); expect(vy, kind).toBeGreaterThan(0); expect(wz, kind).toBeGreaterThan(0); expect(why(), kind).not.toContain(COMBO_BLOCK); }
      key('keyup', 'KeyA'); key('keyup', 'ArrowLeft'); tick(60);
      // 손잡이: 왼쪽 판 왼(옆) + 오른쪽 판 왼(돌기)
      const L = $('[data-u4-stick="L"]')!, R = $('[data-u4-stick="R"]')!; box1(L); box1(R);
      pp(R, 'pointerdown', 135, 175, 2); pp(L, 'pointerdown', 135, 175, 1); tick(60);
      if (real) { expect(lastAxes(), kind).toBe('0,0,0'); expect(why(), kind).toBe(COMBO_BLOCK); }
      else { const [, vy, wz] = lastAxes()!.split(',').map(Number); expect(vy, kind).toBeGreaterThan(0); expect(wz, kind).toBeGreaterThan(0); expect(why(), kind).not.toContain(COMBO_BLOCK); }
      pp(L, 'pointerup', 135, 175, 1); pp(R, 'pointerup', 135, 175, 2); tick(60);
      // 대각선(팀장 12/02 15:20): 키 ↑ + ← · 왼쪽 손잡이 왼쪽 위 → 시뮬 · 데모는 앞 · 옆 둘 다, 실기는 표에 없어 0
      key('keydown', 'ArrowUp'); key('keydown', 'ArrowLeft'); tick(60);
      if (real) expect(lastAxes(), kind).toBe('1.5,1,0');   // 실기 = 표 대각선 left+up(팀장 12/05 19:46)
      else { const [vx, vy, wz] = lastAxes()!.split(',').map(Number); expect(vx, kind).toBeGreaterThan(0); expect(vy, kind).toBeGreaterThan(0); expect(wz, kind).toBe(0); }
      key('keyup', 'ArrowLeft'); key('keyup', 'ArrowUp'); tick(60);
      pp(L, 'pointerdown', 140, 140, 3); tick(60);   // 가운데(175, 175) 에서 왼쪽 위로
      { const [vx, vy] = lastAxes()!.split(',').map(Number); expect(vx, kind).toBeGreaterThan(0); expect(vy, kind).toBeGreaterThan(0); }   // 실기도 두 축(표 left+up)
      pp(L, 'pointerup', 140, 140, 3); tick(60);
      act(() => root!.unmount()); root = null; box.remove();
    }
  });
  it('직결 시뮬(simdrive · PC 시뮬 탭) 키 = 같은 keyStick 자리 · 실기 직결은 끝까지', () => {
    const L = { vx_mode: 'continuous', vx_min: -0.5, vx_max: 1.0, vy_min: -0.3, vy_max: 0.3, wz_min: -0.5, wz_max: 0.5, commands: [], experimental: [] };
    const w = { simulation: true, limits: L, policy: { name: 'x' } } as never;
    const [f, t, y] = keyAxes(['forward', 'turn_left', 'left'], w);
    expect(f).toBeCloseTo(Math.sqrt(0.6 / 1.0), 9); expect(t).toBe(1); expect(y).toBe(1);
    expect(keyAxes(['forward'], { ...(w as object), simulation: false } as never)[0]).toBe(1);
  });
  it('시뮬 손잡이: 방향 토큰 문턱 없이 기울기 그대로 → 문턱은 teleop 데드존 하나 (검토 00:53)', () => {
    expect(simTok([0.15, 0, 0])).toEqual(['up']); expect(simTok([0, -0.12, 0])).toEqual(['right']); expect(simTok([0, 0, 0.2])).toEqual(['rotl']); expect(simTok([0, 0, 0])).toEqual([]);
    // 0.3 아래 기울기도 나감: 전진 0.2 → 0.2·0.2 × sim_max_vx 1.0 = 0.04 · 데드존(0.1) 안 0.05 → 0
    expect(axesOf(simTok([0.2, 0, 0]), ORG, true, [0.2, 0, 0])[0]).toBeCloseTo(0.04, 6);
    expect(axesOf(simTok([0, 0, 0.2]), ORG, true, [0, 0, 0.2])[2]).toBeCloseTo(0.2, 6);
    expect(axesOf(simTok([0.05, 0, 0]), ORG, true, [0.05, 0, 0])).toEqual([0, 0, 0]);
    expect(u4src).toContain('put(e.pointerId, el, sim ? simTok(an) : stickTok(side, x, y), an);');
  });
  it('키를 누르면 로봇 탭 화면 손잡이도 그 자리로 (보내는 식과 같은 자리)', () => {
    expect(u4src).toContain("keyPos = tokStick(d.on ? (d.on.split('+') as Tok[]) : [], tune, !!d.sim)");
    expect(u4src).toContain('<Stick side="L" put={stickPut} show={[-keyPos[1], -keyPos[0]]} sim={!!d.sim} /><Stick side="R" put={stickPut} show={[-keyPos[2], 0]} sim={!!d.sim} />');
    expect(u4src).toContain('const stickPut: typeof d.stick = (p, el, t, an) => { if (!mine && t.length) peekNeed.current(); d.stick(p, el, t, an); };');   // W109: 보내기는 d.stick 그대로
  });
});


describe('확대 PC 보기 · 정지 잠금 때 말하기가 다시 시작을 가리지 않음 (Codex P2 u4.css)', () => {
  /** 마지막에 맞는 규칙 값(같은 고르개 · 뒤가 이김) */
  const val = (sel: string, prop: string) => {
    let v: string | null = null;
    for (const m of u4css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1].split(',').map((s) => s.trim()).includes(sel)) { const g = new RegExp(`(?:^|;)\\s*${prop}:([^;]+)`).exec(m[2]); if (g) v = g[1].trim(); }
    return v;
  };
  it('잠금(dim) 이면 확대 조작 칸 단추가 눌리지 않음 · 말하기는 정지 칸과 같은 한 줄 칸(zdock) 흐름이라 겹칠 수 없음', () => {
    expect(val('.u4 .right[data-u4-zoom] .ctl.dim>*:not(.isle)', 'pointer-events')).toBe('none');   // W181: 정지 잠금 섬(.isle)의 「조종 시작」 은 흐림에도 눌림(5195 큰 보기에서 안 눌렸음)
    expect(val('.u4 .right[data-u4-zoom] .zdock.dim>.btn', 'pointer-events')).toBe('none');
    expect(val('.u4 .right[data-u4-zoom] .zdock.dim>.btn.lease:not([data-u4-lease="request"])', 'pointer-events')).toBe('auto');
    expect(val('.u4 .right[data-u4-zoom] .zdock.dim>.btn[data-u4-drive="mine"]', 'pointer-events')).toBe('auto');
    expect(val('.u4 .right[data-u4-zoom] .zdock', 'flex-direction')).toBe('column');
    expect(val('.u4 .right[data-u4-zoom] .ctl.dim .talk', 'bottom')).toBeNull();   // 자리 셈 규칙 없음
  });
});

// W48(팀장 11:02 「기준을 '임무전' 인 상태는 지도 탭을 뺀다로 하자. 임무 중은 지도를 쓰잖아」): 임무 전이면 「지도」 보기 단추 · 작은 지도 칸 없음 · 모든 로봇 같은 규칙
describe('W48 임무 전 = 지도 보기 없음(PC 로봇 탭)', () => {
  const MAP_LOC = { floor_id: 'f1', map_version_id: 'v1', x: 30, y: -60, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
  const RUN1 = { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null };
  const views = () => $$('.views .vsel [data-view]').map((x) => x.getAttribute('data-view'));
  const big = () => ($('[data-cam-inset][data-u4-sub-view="rgb"]') && !$('.views [data-u4-big]') ? 'map' : $('.views [data-u4-big]')!.getAttribute('data-u4-big'));   // 큰 칸 보기(지도 큰 칸은 표지 없음 · 그때 작은 칸 = 카메라)
  const sub = () => $('[data-cam-inset]')!.getAttribute('data-u4-sub-view');   // 작은 칸 보기(1~4 키 · 단추 = 작은 칸 · 팀장 12/03 06:44)
  const kinds: [string, Partial<Robot>][] = [['실기', {}], ['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]];
  for (const [name, p] of kinds) {
    // W114(팀장 23:03 「지도를 맨 끝으로」 · 23:05 「그냥 단추도 다 똑같이 해 놔. gray 로 잠그면 되잖아」): 단추 넷 늘 같은 자리 · 임무 전 4 지도는 회색 잠금. 옛 차례 · W48 숨김 · DESIGN-RULES 기준선보다 이 결정이 이김
    it(`${name} · 임무 전: 단추 넷 · 4 지도 회색 잠금 · 작은 칸 지도 0 · 1 카메라 · 2 라이다 · 3 깊이 · 4 아무것도 · 키 줄 「1~4」(W114)`, () => {
      mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, ...p } : r))); serve('r7');
      expect(views()).toEqual(['rgb', 'lidar', 'depth', 'map']);
      const mapB = $('.views .vsel [data-view="map"]')!;
      expect(mapB.getAttribute('aria-disabled')).toBeNull(); expect(mapB.textContent).toBe('지도');
      act(() => { (mapB as HTMLElement).click(); }); expect(big()).toBe('rgb');
      expect($('[data-u4-map3d] [data-lidar-map]')).not.toBeNull(); expect($('[data-u4-nomap]')).toBeNull();   // 팀장 12/05 22:00: 지도 없음 = 빈 3D 공간(Go2 모형 · 라이다 점)
      expect($('[data-u4-lidar-side]')).toBeNull();   // 팀장 12/06 15:27: 지도 칸 「뒤보기」 단추 없음(뒤 2 m 하나)
      key('keydown', 'Digit2'); key('keyup', 'Digit2'); expect([big(), sub()]).toEqual(['rgb', 'lidar']);
      expect($('.views .small[data-u4-sub-view="lidar"] [data-lidar-map]')).not.toBeNull(); expect($('[data-u4-lidar-side]')).toBeNull();   // 라이다 작은 칸도 단추 없음
      key('keydown', 'Digit3'); key('keyup', 'Digit3'); expect([big(), sub()]).toEqual(['rgb', 'depth']);
      key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect([big(), sub()]).toEqual(['rgb', 'map']);   // 4 = 지도 칸(지도 없음 = 빈 3D 공간 · 팀장 12/05 22:00)
      key('keydown', 'Digit1'); key('keyup', 'Digit1'); expect(big()).toBe('rgb');
      expect(text($('.ctl .keys'))).toContain('1~4작은 칸');
      expect($('.ctl .keys')!.getAttribute('title')).toBe('W S 위 아래 좌 우 이동 · A D 돌기 · Space 정지 · 1~4 작은 칸 · Shift 1~4 모드');
      expect($('.ctl .keys [title="작은 칸 바꾸기 · 1 카메라 · 2 라이다 · 3 깊이 · 4 지도 · 작은 칸을 누르면 큰 칸과 맞바꿈"]')).not.toBeNull();
    });
    it(`${name} · 임무 중: 지금 그대로(지도 단추 · 작은 칸 지도 · 2 키)`, async () => {
      verOk(); mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, ...p, run: RUN1 } : r))); serve('r7');
      act(() => { push('r7', { location: MAP_LOC } as never); }); await settle();   // GATE 2e4e702c · 9c919caf: 4 지도는 받은 지도 판 + 위치가 있을 때만
      expect(views()).toEqual(['rgb', 'lidar', 'depth', 'map']);   // W114: 지도 맨 끝
      expect(sub()).toBe('map');
      // W114 팀장 23:03 「지도를 맨 끝으로」: 단추 차례 · 숫자 고정 1 카메라 · 2 라이다 · 3 깊이 · 4 지도(옛 차례 · DESIGN-RULES 기준선보다 이 결정이 이김)
      key('keydown', 'Digit2'); key('keyup', 'Digit2'); expect([big(), sub()]).toEqual(['rgb', 'lidar']);
      key('keydown', 'Digit3'); key('keyup', 'Digit3'); expect([big(), sub()]).toEqual(['rgb', 'depth']);
      key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect([big(), sub()]).toEqual(['rgb', 'map']);
      expect(text($('.ctl .keys'))).toContain('1~4작은 칸');
      expect($('.ctl .keys [title="작은 칸 바꾸기 · 1 카메라 · 2 라이다 · 3 깊이 · 4 지도 · 작은 칸을 누르면 큰 칸과 맞바꿈"]')).not.toBeNull();
      expect($('.views .vsel [data-view="map"]')!.hasAttribute('aria-disabled')).toBe(false);
    });
  }
  it('지도 보기 중 임무가 끝나도(COMPLETED) 현장 지도가 있으면 지도 그대로 · 단추 넷 자리 그대로(팀장 12/03 03:46 · 옛 W114 「임무 전 잠금」 대체)', async () => {
    verOk(); mount('u-park', RUN_ON); serve('r7'); act(() => { push('r7', { location: MAP_LOC } as never); }); await settle();
    toMain('map'); expect(big()).toBe('map');
    act(() => { push('r7', { run: { run_id: 'run1', status: 'COMPLETED', step: 4, progress: { done: 4, total: 4 }, wait_reason: null, fail_code: null } } as unknown as Partial<ScreenState>); });
    expect(big()).toBe('map'); expect(views()).toEqual(['rgb', 'lidar', 'depth', 'map']);
    expect($('.views .vsel [data-view="map"]')!.hasAttribute('aria-disabled')).toBe(false);
    expect(sub()).not.toBe('map');   // 오른쪽 위 작은 칸 지도는 임무 중에만
  });
  // GATE 2e4e702c: 일시정지 임무는 남았는데 위치 · 지도 판이 없으면 4 가 빈 지도를 열었다. 잠금 조건 = 「그릴 지도 있음」(지도 판 + 위치) · 4 단추 · 4 키 · 작은 칸 같은 조건
  it('일시정지 임무 · 위치 지도 판 없음: 4 단추 회색 잠금 · 4 키 아무것도 · 작은 칸 지도 0 · 위치가 오면 풀림(GATE 2e4e702c)', async () => {
    verOk();
    const PAUSED = ON.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'PAUSED' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
    mount('u-park', PAUSED); serve('r7');
    act(() => { push('r7', { location: null } as never); });
    const mapB = () => $('.views .vsel [data-view="map"]')!;
    expect(views()).toEqual(['rgb', 'lidar', 'depth', 'map']);
    expect(mapB().getAttribute('aria-disabled')).toBeNull();
    act(() => { (mapB() as HTMLElement).click(); }); expect(big()).toBe('rgb');
    key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect(big()).toBe('rgb');
    expect($('[data-u4-map3d] [data-lidar-map]')).not.toBeNull(); expect($('[data-u4-nomap]')).toBeNull();   // 팀장 12/05 22:00: 빈 3D 공간
    act(() => { push('r7', { location: MAP_LOC } as never); }); await settle();
    expect(mapB().hasAttribute('aria-disabled')).toBe(false);
    key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect([big(), sub()]).toEqual(['rgb', 'map']);
  });
  // GATE 9c919caf: 위치가 가리키는 지도 판을 아직 못 받았거나(불러오는 중) 404 · 오류면 4 가 빈 지도를 열었다 → 판을 실제로 받았을 때만 풀림
  it('지도 판 받기 전 · 404 = 4 잠금(단추 · 키 · 큰 보기) · 받은 뒤 풀림(GATE 9c919caf)', async () => {
    let give: (v: unknown) => void = () => {};
    const ver = vi.spyOn(api, 'version').mockImplementationOnce(() => Promise.reject(new ApiFail(404, 'NOT_FOUND', 'x')))
      .mockImplementation(() => new Promise((res) => { give = res; }) as never);
    onTestFinished(() => ver.mockRestore());
    const PAUSED = ON.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'PAUSED' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
    mount('u-park', PAUSED); serve('r7');
    const mapB = () => $('.views .vsel [data-view="map"]')!;
    act(() => { push('r7', { location: MAP_LOC } as never); }); await settle();
    expect(ver).toHaveBeenCalledTimes(1);   // 404
    expect(mapB().getAttribute('aria-disabled')).toBeNull();
    key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect(big()).toBe('rgb');
    expect($('[data-u4-map3d] [data-lidar-map]')).not.toBeNull(); expect($('[data-u4-nomap]')).toBeNull();   // 팀장 12/05 22:00: 빈 3D 공간
    tick(3000); await settle();   // 다시 받기 시작 · 아직 답 없음(불러오는 중)
    expect(ver).toHaveBeenCalledTimes(2);
    expect(mapB().getAttribute('aria-disabled')).toBeNull();
    key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect(big()).toBe('rgb');
    act(() => { give(MAP_V); }); await settle();
    expect(mapB().hasAttribute('aria-disabled')).toBe(false);
    key('keydown', 'Digit4'); key('keyup', 'Digit4'); expect([big(), sub()]).toEqual(['rgb', 'map']);
    expect($('[data-u4-map="v1"]')).not.toBeNull();
  });
  it('beforeRun: 실시간 run 만 있어도(목록이 아직 안 따라옴) 임무 중 · 끝난 상태(COMPLETED · FAILED · CANCELED · ABORTED)는 임무 전', () => {
    const r = { ...ON.find((x) => x.id === 'r7')!, run: undefined } as Robot;
    expect(beforeRun(r, null)).toBe(true);
    expect(beforeRun(r, { run_id: 'x', status: 'MOVING' } as never)).toBe(false);
    for (const s of ['COMPLETED', 'FAILED', 'CANCELED', 'ABORTED']) expect(beforeRun({ ...r, run: { ...RUN1, status: s } } as never, { run_id: 'x', status: s } as never)).toBe(true);
    expect(beforeRun({ ...r, run: RUN1 } as Robot, null)).toBe(false);
  });
});

describe('W121 끊긴 뒤 실시간 칸(팀장 12/01 01:06 · 끊긴 뒤 배터리 29 % 가 살아 있는 값처럼 보임)', () => {
  const TEMP = { temperature: { joints: [33, 35, 36, 34, 37, 38, 52, 40, 41, 39, 39, 36], battery: [30], imu: 36, body: [38], age_s: 0.2 } };
  const cells = () => ({ bat: text($('[data-cell="battery"]')), mode: text($('[data-cell="mode"]')), temp: text($('[data-cell="temp"]')), link: text($('[data-cell="link"]')),
    rail: text($('.rail .rcard[data-robot-row="r7"] [data-rail-bat]')), cam: $('[data-metric-row="cam_fps"]')?.getAttribute('data-dot') ?? null,
    remote: ($('[data-u4-isle-lease]')?.textContent ?? '').includes('리모컨으로 조종 중입니다.'), chip: document.querySelector('[data-bar-chip]')?.getAttribute('data-bar-chip') ?? null });
  const livePush = (p: Partial<ScreenState> = {}) => push('r7', { connection: 'ONLINE', battery: { soc: 29, updated_at: '2026-12-01T00:00:00Z' }, gait: { gait: 'sport', available: ['classic', 'sport', 'start', 'ame2'] },
    control: 'FACTORY', devices: [{ key: 'go2-drive-input', kind: 'OTHER', label: '리모컨 조종 중', state: 'OK' }], latency_ms: 40, metrics: { rtt_ms: 40, cam_fps: 15, lidar_hz: 10, imu_hz: 250 }, robot_info: TEMP, ...p } as unknown as Partial<ScreenState>);
  const LIVE = { bat: '29 %', mode: 'Sports순정', temp: '52 °C최고 관절 온도', link: '연결40 ms', rail: '29', remote: true, chip: '' };   // 팀장 12/06 16:00: 리모컨이 쥐면 머리줄 칩도 「리모컨 조종 중」(data-bar-chip 빈 값 = remote · 옛 W123 칩 없음)

  it('BUTTON-SWEEP F5: 한 번도 붙지 않은 로봇(seenAt 없음 · 오프라인) = 머리 연결 칸 「연결 전」(목록 줄 · 관제 배지와 같은 말 · 옛 「끊김」)', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, online: false, seenAt: undefined } : r)) as Robot[]);
    serve(); act(() => { push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); });   // 서버는 붙은 적 없는 로봇도 OFFLINE state 를 줌
    expect(text($('[data-cell="link"]'))).toBe('연결 전');
  });
  it('로봇 연결: 연결 → OFFLINE(배터리 · 모드 · 관절 · 왕복 · 목록 배터리 · 센서 점이 마지막 값 대신 「없음」 · 「모름」) → 다시 연결(값 돌아옴)', () => {
    mount('u-park'); serve('r7');
    act(() => { livePush(); });
    expect(cells()).toMatchObject(LIVE);
    expect(cells().cam).toBe('ok');
    act(() => { livePush({ connection: 'OFFLINE' }); });   // 서버는 끊긴 로봇의 마지막 state(배터리 29)를 그대로 줌
    expect(cells()).toEqual({ bat: '–', mode: '모름', temp: '–', link: '끊김', rail: '–', cam: 'none', remote: false, chip: null });   // 리모컨 우선 줄 · 머리 칩도 마지막 장치 줄로 남지 않음
    act(() => { livePush({ battery: { soc: 16, updated_at: '2026-12-01T00:01:00Z' } } as Partial<ScreenState>); });
    expect(cells()).toMatchObject({ ...LIVE, bat: '16 %', rail: '16' });
  });

  it('서버 실시간 끊김(1006): 로봇 state 는 ONLINE 그대로 남아도 칸은 「없음」 · 「모름」 · 다시 붙으면 값', () => {
    mount('u-park'); serve('r7');
    act(() => { livePush(); });
    expect(cells()).toMatchObject(LIVE);
    act(() => { w.drop(1006); });
    expect(rt.link().at).toBe('lost');
    expect(cells()).toMatchObject({ bat: '–', mode: '모름', temp: '–', link: '', rail: '–' });
    tick(1500);
    serve('r7');
    act(() => { livePush(); });
    expect(cells()).toMatchObject(LIVE);
  });
});

describe('W157 서버 끊김 중 로봇 탭 같은 뜻 한 곳(run10 「같은 뜻」 1 · 화면 규칙 「섬 한 곳」)', () => {
  const rows = () => $$('.rail .rcard').map((r) => [r.getAttribute('data-robot-row'), text(r.querySelector('small'))] as const);
  const heads = () => $$('.rail .rhead').map(text);
  const ON7 = { connection: 'ONLINE', battery: { soc: 29, updated_at: '2026-12-01T00:00:00Z' } } as unknown as Partial<ScreenState>;

  it('서버 끊김(1006): 끊김 글은 섬 「서버 연결 끊김 · 다시 연결 중」 한 곳 · 목록 묶음 머리 · 로봇 줄에 서버 탓 글 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', ON7); });
    act(() => { w.drop(1006); });
    expect(rt.link().at).toBe('lost');
    expect(text($('[data-drive-line="link"]'))).toContain('서버 연결 끊김 · 다시 연결 중');
    const r7 = rows().find(([id]) => id === 'r7')![1];
    expect(r7).not.toMatch(/다시 연결 중|연결 끊김/);
    expect(r7).toBe('실제 · 연결 중');   // 마지막 상태를 모르니 종류 · 「연결 중」 만(12-07 00:50)
    expect(heads().filter((h) => h.includes('연결 끊김'))).toEqual([]);
    // 로봇 탭 전체에서 「다시 연결 중」 · 「연결 끊김」 이 보이는 글은 섬 한 줄뿐
    const seen = box.cloneNode(true) as HTMLElement; seen.querySelectorAll('[hidden]').forEach((x) => x.remove());   // 숨긴 덧말(섬 줄과 같은 뜻 · hidden)은 보이지 않음
    expect((seen.textContent ?? '').match(/다시 연결 중|연결 끊김/g) ?? []).toEqual(['연결 끊김', '다시 연결 중']);
    // 다시 붙으면 줄 글 돌아옴
    tick(1500); serve('r7');
    act(() => { push('r7', ON7); });
    expect(rows().find(([id]) => id === 'r7')![1]).toBe('실제 · 대기');
  });

  it('[0050] 서버 끊김 중에도 목록 틀은 정상과 같음: 조 머리 · 근무조 펼침 · 대기조 접힘, 줄 상태만 「연결 중」', () => {
    const shifted = ON.map((r, i) => ({ ...r, shiftGroup: i % 2 ? 'STANDBY' as const : 'ON_DUTY' as const }));
    mount('u-kim', shifted); serve(...shifted.map((r) => r.id));
    for (const r of shifted) act(() => { push(r.id, ON7); });
    const frame = () => $$('.rail .rgrp').map((g) => [g.getAttribute('data-rail-shift'), g.hasAttribute('data-open'), text(g.querySelector('.rhead')).replace(/ · 연결 끊김 \d+$/, ''), [...g.querySelectorAll('.rcard')].map((r) => r.getAttribute('data-r'))]);
    const ok = frame();
    expect(ok.map(([k, o]) => [k, o])).toEqual([['duty', true], ['rest', false]]);
    act(() => { w.drop(1006); });
    expect(rt.link().at).toBe('lost');
    expect(frame()).toEqual(ok);   // 머리 없이 모두 펼친 옛 모양(머리 없음 · 대기조도 밖)이 아님
    expect(heads().filter((h) => h.includes('연결 끊김'))).toEqual([]);
    expect(new Set(rows().map(([, t]) => t))).toEqual(new Set(['실제 · 연결 중']));
  });

  it('로봇 자체 끊김(서버 정상)은 그대로: 묶음 「대기 · 연결 끊김」 · 줄 「실제 · 다시 연결 중」', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', ON7); });
    act(() => { push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); });
    expect(rt.link().at).toBe('open');
    expect(rows().find(([id]) => id === 'r7')![1]).toBe('실제 · 다시 연결 중');
    expect(heads().some((h) => /^(근무조|대기조) \d+ · 연결 끊김 1$/.test(h))).toBe(true);   // 12/02 세 칸 머리도 같은 셈   // W181: 묶음 머리는 연결된 대기 · 끊긴 로봇을 따로 셈
  });
});

describe('왼쪽 3D 칸 두 번 누름 = 화면 가득(팀장 12/06 04:32 · 발표에서 실기 동작을 크게)', () => {
  const dbl = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  it('두 번 누름 · Esc · 「돌아가기」 · 다시 두 번 누름으로 돌아옴 · 3D 캔버스는 그대로 · 오른쪽 큰 보기를 켜면 꺼짐 · 단추 두 번 누름은 무시', () => {
    mount('u-park'); serve('r7');
    const stage = () => $('.stage3d')!, big = () => stage().hasAttribute('data-u4-stagebig');
    const canvas = $('.stage3d canvas');
    expect(big()).toBe(false);
    expect(stage().getAttribute('title')).toBe('더블클릭하면 화면 가득 봅니다');
    dbl(stage()); expect(big()).toBe(true);
    expect($('.stage3d canvas')).toBe(canvas);   // 같은 캔버스(시점 · 3D 조작 그대로) · 다시 만들지 않음
    expect($('[data-u4-stageback]')?.textContent).toContain('돌아가기');
    key('keydown', 'Escape'); expect(big()).toBe(false);
    dbl(stage()); click($('[data-u4-stageback]')!); expect(big()).toBe(false);
    dbl(stage()); dbl(stage()); expect(big()).toBe(false);
    dbl($('[data-u4-stageview]')!); expect(big()).toBe(false);   // 시점 단추 위 두 번 누름은 단추 몫
    dbl(stage()); expect(big()).toBe(true);
    dbl($('.right .views')!); expect($('.right')!.hasAttribute('data-u4-zoom')).toBe(true); expect(big()).toBe(false);   // 큰 보기는 하나만
  });
  it('화면 가득 동안 조종 단추는 오른쪽 큰 보기 자리로 위에 뜨고(.right 확대 꼴 · 큰 보기 칸만 숨김) 시점은 보던 그대로 · 돌아와도 그대로(팀장 12/07 02:10)', () => {
    mount('u-park'); serve('r7');
    const right = () => $('.right')!, view = () => $('[data-u4-stageview]')!.getAttribute('data-u4-stageview');
    expect(view()).toBe('front');
    dbl($('.stage3d')!);
    expect(right().hasAttribute('data-u4-zoom')).toBe(true); expect(right().hasAttribute('data-u4-over')).toBe(true);
    expect(view()).toBe('front');   // 확대만 · 시점을 뒤로 돌리지 않음
    expect($('[data-u4-zback]')).toBeNull();   // 오른쪽 큰 보기 「돌아가기」 는 없음(왼쪽 것 하나)
    key('keydown', 'Escape');
    expect(right().hasAttribute('data-u4-zoom')).toBe(false); expect(right().hasAttribute('data-u4-over')).toBe(false);
    expect(view()).toBe('front');
    click($('[data-u4-stageview]')!); expect(view()).toBe('follow');   // 뒤에서 보던 중이면
    dbl($('.stage3d')!); expect(view()).toBe('follow');   // 확대해도 뒤 그대로
    dbl($('.stage3d')!); expect(view()).toBe('follow');   // 돌아와도 뒤 그대로
    expect(u4css).toMatch(/\.u4 \.right\[data-u4-over\]\{pointer-events:none\}\.u4 \.right\[data-u4-over\] \.views\{visibility:hidden\}/);
  });
  it('CSS: 화면 가득 자리는 오른쪽 큰 보기(.views)와 같음 · 머리줄 아래 1920 폭', () => {
    expect(u4css).toMatch(/\.u4 \.stage3d\[data-u4-stagebig\]\{position:fixed;left:0;top:64px;width:1920px;height:1016px/);
  });
});

describe('공개 앱 로봇 설정 · 점검 차이(PUBLIC-GAP 12/07 23:19 A1 ~ A5)', () => {
  const joints = { temperature: { joints: Array.from({ length: 12 }, () => 34), age_s: 0 } };
  const live = { metrics: { gait_mode: 'start', rtt_ms: 41, lidar_hz: 2, imu_hz: 20 }, posture: { state: 'STANDING' } };
  it('A2 · A4: 데모 로봇에 서버 데모 자료(망 이름 · 신호 · 판)가 오면 Wi-Fi 「FACTORY-5G · 신호 좋음」 · foothold-robot 「켜짐 · 판 1.4」 · 머리 「모두 통과」(시안 B2 m1)', () => {
    const r = { id: 'r', name: 'K-02', sim: true, demo: true, online: true, status: 'IDLE', battery: 53, robotInfo: joints, lastSsid: 'FACTORY-5G', wifiSignal: 'GOOD', agentVersion: '1.4' } as unknown as Robot;
    const l = seqLines(r, true, live, false, 41);
    expect([l[0].value, l[1].value]).toEqual(['응답 41 ms', '켜짐 · 판 1.4']);   // 시안 B2 m1 그대로
    expect(l[2]).toMatchObject({ state: 'ok', value: 'FACTORY-5G · 신호 좋음' });
    expect(checkHead(l, '15:42', null)).toBe('15:42 · 모두 통과');
  });
  it('서버 줄 응답 = 화면 ↔ 관제 서버 왕복(rt.link latency) · 로봇 에이전트 rtt_ms · latency_ms 는 서버 줄에 쓰지 않음(Codex 12/08)', () => {
    const r = { id: 'r', name: 'K-02', sim: true, demo: true, online: true, status: 'IDLE', battery: 53, robotInfo: joints, agentVersion: '1.4' } as unknown as Robot;
    const robotOnly = { ...live, latency_ms: 7, metrics: { ...live.metrics, rtt_ms: 999 } };
    expect(seqLines(r, true, robotOnly, false)[0].value).toBe('연결됨');   // 화면 ↔ 서버 아직 못 잼
    expect(seqLines(r, true, robotOnly, false, 23.4)[0].value).toBe('응답 23 ms');
    expect(seqLines(r, true, robotOnly, false, 23.4).map((x) => x.value).join(' ')).not.toMatch(/999|응답 7 ms/);
    expect(seqLines(r, false, robotOnly, false, 23.4)[0].value).toBe('끊김');
  });
  it('A3: 망 이름을 못 받은 연결된 실기 = 점검도 「연결됨 · 망 이름 확인 중」(설정 「연결됨」 + 「망 이름 확인 중」 과 같은 말) · 끊기면 「받기 전」', () => {
    const r = { id: 'r', name: 'Go2 X', online: true, status: 'IDLE', battery: 13 } as unknown as Robot;
    expect(seqLines(r, true, live, false)[2]).toMatchObject({ state: 'none', value: '연결됨 · 망 이름 확인 중' });
    expect(seqLines({ ...r, online: false } as Robot, true, null, false)[2]).toMatchObject({ state: 'none', value: '받기 전' });
  });
  it('A5: 기체번호 날 숫자(DDS 두 값 「4294934045-1969288585」 · 0-0)는 읽을 수 없어 null(화면 「확인 중」) · 글자 번호는 그대로', () => {
    expect(serialReadable('4294934045-1969288585')).toBeNull();
    expect(serialReadable('0-0')).toBeNull();
    expect(serialReadable(null)).toBeNull();
    expect(serialReadable('B42D40000P61')).toBe('B42D40000P61');
  });
  it('A1: 정비 칸 한 줄 = 「정비 · HH:MM 까지」(끝 시각을 못 읽으면 뺌)', () => {
    expect(maintNote({ kind: 'maint', text: '정비', until: new Date(2026, 11, 7, 15, 30).toISOString() })).toBe('정비 · 15:30 까지');
    expect(maintNote({ kind: 'maint', text: '정비', until: null })).toBe('정비');
    expect(MAINT_WORD).toBe('점검 중');
  });
  it('A1: 점검 중 로봇(GET /robots/availability MAINTENANCE)은 점검 탭 표 맨 위에 회색 「점검 중」 줄, 로봇 설정 운용 묶음 머리 줄에 「점검 중 · 정비」 · 새 단추 없음', async () => {
    const av = vi.spyOn(api, 'availability').mockImplementation(() => Promise.resolve({ items: [
      { robot_id: 'r7', state: 'MAINTENANCE', demo: false, location_label: null, busy_slot_id: null, busy_label: '정비', busy_until: null },
    ] }) as never);
    mount('u-park'); serve('r7');
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    const tab = (t: string) => click($$('.hdr .seg2 span').find((x) => text(x) === t)!);
    tab('점검');
    const row = $('[data-readycheck-list] [data-u4-maint]')!;
    expect([row.className, text(row)]).toEqual(['r maint', '점검 중정비']);
    expect($('[data-readycheck-list]')!.firstElementChild).toBe(row);
    expect(row.querySelector('button')).toBeNull();
    tab('로봇 설정');
    const set = $('[data-u4-settings] [data-u4-group="ops"]')!;   // 운용 묶음 머리 줄 오른쪽(줄을 더하지 않음)
    expect(text(set.querySelector('[data-u4-maint]'))).toBe('점검 중 · 정비');
    expect(set.querySelector('button')).toBeNull();
    expect($$('[data-u4-settings] .srow').map((x) => x.getAttribute('data-u4-row'))).not.toContain('점검 상태');
    av.mockRestore();
  });
});
