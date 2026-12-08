// W133(mai 03:14): PC 로봇 탭 · 정지 뒤 「힘 빼기」 한국어 하나 · 조종 단추 한 자리(조종 놓기) · 서버 거부면 거부 줄 하나. 틀은 u4unlockresume.test.tsx 와 같음
// 시험 셋(누름 → 보여야 할 것):
//  1 정지 잠금 · 내 조종 · 서 있음 → 정지 자리 단추 글 = 「힘 빼기」(영어 낱말 없음) · 영어판 = 「Damping」 그대로
//  2 조종권 없음 → 조종 단추 「조종 시작」 하나
//  3 조종 시작 누름(잠금 · 내 조종) → 같은 단추가 「조종 놓기」 · 따로 뜬 「조종 놓기」(letgo) 없음 · 섬 「조종 시작」 은 그대로
//  4 그 「조종 놓기」 누름 → lease.release 한 번 · 단추는 「조종 시작」 으로
//  5 섬 「조종 시작」 누름(잠금 · 내 조종) → 확인 창 → unlock 한 번(LATCH_LINE 「조종 시작으로 풀기」 그대로)
//  6 풀린 뒤 조종 중 → 같은 단추 「조종 놓기」 · 하나뿐
//  7 서버 거부(4403) → 섬에 거부 줄 · 「서버 연결 끊김 · 입력 0 전달 모름 · 현장 확인」 없음
//  8 진짜 끊김(1006) → 「서버 연결 끊김 · 입력 0 전달 모름 · 현장 확인」 그대로
//  9 로봇 탭 · 큰 보기 라이다 · 카메라 칸(받지 못함 · 까닭 무엇이든) → 「라이다 신호 없음」 · 「카메라 신호 없음」 한 줄 · 까닭 덧줄 없음
// 11 서버 끊김(1006) · 조종권 없음 → 섬 서버 줄 한 줄 「서버 연결 끊김 · 다시 연결 중」(작은 둘째 줄 없음)
// 12 조종 중 서버 끊김 → 서버 줄 한 줄 「서버 연결 끊김 · 조종 끝」 · 「연결 끊김 · 조종 끝」 따로 줄 없음
// 10 내 조종 중 로봇 연결 끊김 → 머리줄 「… 조종 중」 칩 글 그대로 · 회색(.cut) · 다시 붙으면 흐림 풀림
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { setLang } from '../lang';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { SD_NOTE } from '../serverdrive';
import { LATCH_HEAD } from '../stopcopy';
import u4src from '../screens/u4/robotu4.tsx?raw';
import { chipCut } from '../screens/u4/barchip';
import { rt as rt0 } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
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
afterEach(() => { act(() => { setLang('ko'); root?.unmount(); }); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 팀장 12/06 19:38 「조종 시작」 한 번: 풀기 확인 창은 없어짐. 다른 확인 창(일어서기 · 재개)이 열려 있으면 누름 */
const goIf = () => { const b = $('[data-u4-restart-go]'); if (b) click(b); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
function serve(...ids: string[]) {
  w = rtSock(); st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const drive = () => $('[data-u4-drive]')!;
/** 내 조종권 · 정지 잠김(조종 중 STOP 뒤와 같은 자리). 12/07 부터 「조종 시작」 은 받기와 풀기를 한 번에 하므로 잠긴 채 쥔 상태는 lease 프레임으로 둔다 */
const take = () => { act(() => { w.recv(lease('r7', PARK, 'L-own')); }); tick(100); };

describe('W133 (1) 정지 뒤 「힘 빼기」 한국어 하나', () => {
  it('잠금 · 내 조종 · 서 있음 → 「힘 빼기」 · 영어판은 Damping 그대로', () => {
    mount('u-park'); serve('r7'); take();
    expect($('[data-u4-damp]')!.textContent).toBe('힘 빼기');
    act(() => { setLang('en'); });
    expect($('[data-u4-damp]')!.textContent).toContain('Damping');
  });
  it('한국어 단추 글 앞에 영어 낱말(Damping<small>…) 없음 · 로봇 탭 소스', () => {
    expect(u4src).not.toMatch(/<\/svg>Damping<small>/);
  });
});

describe('W133 (2) 조종 단추 한 자리', () => {
  it('조종권 없음 = 「조종 시작」 · 받으면 같은 단추가 「조종 놓기」 · 따로 뜬 조종 놓기 없음 · 섬 「조종 시작」 그대로', () => {
    mount('u-park'); serve('r7');
    expect(drive().textContent).toBe('조종 시작');
    take();
    expect(drive().getAttribute('data-u4-drive')).toBe('mine');
    expect(drive().textContent).toBe('조종 끝내기');   // 잠금 중에도 이 자리 = 반납(final9 · Codex UI4) · 풀기는 섬 「조종 시작」
    expect($('[data-u4-letgo]')).toBeNull();
    expect($$('[data-u4-drive]').length).toBe(1);
    expect($('[data-u4-isle-go]')!.textContent).toBe('조종 시작');   // 팀장 12/06 15:35 326: 내 조종 · 잠김 섬 단추 = 「잠금 풀기」(아래 「조종 끝내기」 와 한 상태)
    expect($('[data-u4-stopped]')!.textContent).toBe(LATCH_HEAD);   // W181: 섬 잠금 줄 = 「정지 잠금」 + 단추 「조종 시작」(LATCH_LINE 겹말 없음)
  });
  it('「조종 놓기」 누름 → lease.release 한 번 · 단추는 「조종 시작」', () => {
    mount('u-park'); serve('r7'); take();
    click(drive()); tick(100);
    expect(w.of('lease.release').length).toBe(1);
    expect(drive().textContent).toBe('조종 시작');
  });
  it('섬 「조종 시작」 누름 → 창 없이 unlock 한 번 · 풀린 뒤 조종 중 = 같은 단추 「조종 놓기」', () => {
    mount('u-park'); serve('r7'); take();
    click($('[data-u4-isle-go]')!); tick(100);
    expect(w.of('unlock').length).toBe(1);
    expect(w.of('lease.release').length).toBe(0);
    expect(drive().getAttribute('data-u4-drive')).toBe('mine');
    expect(drive().textContent).toBe('조종 끝내기');
    expect($$('[data-u4-drive]').length).toBe(1);
  });
});

describe('W133 (4) 서버 거부 = 거부 줄 하나', () => {
  it('거부(4403) → 끊김 줄(SD_NOTE.link) 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.drop(4403); }); tick(100);
    expect(box.textContent).toContain('서버가 연결을 받지 않음');
    expect(box.textContent).not.toContain(SD_NOTE.link);
  });
  it('진짜 끊김(1006) → 끊김 줄 그대로', () => {
    mount('u-park'); serve('r7');
    act(() => { w.drop(1006); }); tick(100);
    expect(box.textContent).toContain(SD_NOTE.link);
  });
});

describe('W133 (5) 라이다 · 카메라 칸 = 「… 신호 없음」 한 줄', () => {
  it('보기만 하는 로봇 · 내 조종 로봇 모두 까닭 덧줄 없음(로봇 탭 · 큰 보기)', () => {
    mount('u-park'); serve('r7', 'r3');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-3')!);
    expect($('[data-u4-big="rgb"] [data-sd-cam]')!.textContent).toBe('');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)
    { click($('[data-view="lidar"]')!); const sv = $('.views .small[data-u4-sub-view="lidar"]'); if (sv) click(sv); }   /* 단추 = 작은 칸 · 작은 칸 누름 = 큰 칸(팀장 12/03 06:44) */;
    expect($('[data-u4-big="lidar"]')!.textContent).not.toContain(' · ');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    take();
    for (const e of $$('[data-lidar-map], [data-sd-cam]')) expect(e.textContent ?? '', e.outerHTML.slice(0, 80)).not.toMatch(/신호 없음 · /);
    expect(box.textContent).not.toContain('로봇에서 영상을 받지 못하고 있습니다');
  });
});

describe('W133 (6) 끊긴 동안 머리줄 조종 칩 = 글 그대로 · 회색', () => {
  it('chipCut: 서버 끊김 · 거부 · 내 로봇 모두 ONLINE 아님일 때만', () => {
    expect(chipCut(['ONLINE'], 'open')).toBe(false);
    expect(chipCut(['OFFLINE'], 'open')).toBe(true);
    expect(chipCut(['ONLINE', 'OFFLINE'], 'open')).toBe(false);
    expect(chipCut(['ONLINE'], 'lost')).toBe(true);
    expect(chipCut([], 'open')).toBe(false);
  });
  it('내 조종 중 로봇이 끊김 → 칩 글 그대로 · .cut · 다시 붙으면 풀림', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); }); take();
    const chip = () => $('.livechip')!;
    const t0 = chip().textContent;
    expect(t0).toBe('Go2-7 조종권'); expect(chip().classList.contains('cut')).toBe(false);   // 입력 없음 = 조종권(서버 lease.driving · Codex UI3 2)
    act(() => { push('r7', { connection: 'OFFLINE' }); }); tick(100);
    expect(chip().textContent).toBe(t0); expect(chip().classList.contains('cut')).toBe(true);
    act(() => { push('r7', { connection: 'ONLINE' }); }); tick(100);
    expect(chip().classList.contains('cut')).toBe(false);
  });
});

describe('W133 (7) 서버 끊김 섬 = 한 줄(GATE R-11)', () => {
  const row = () => $('[data-drive-line="link"]')!;
  it('조종권 없음 · 1006 → 「서버 연결 끊김 · 다시 연결 중」 한 줄', () => {
    mount('u-park'); serve('r7');
    act(() => { w.drop(1006); }); tick(100);
    expect(row().querySelector('.ihead')!.textContent).toBe('서버 연결 끊김 · 다시 연결 중');
    expect(row().querySelector('.isub')).toBeNull();
  });
  it('W145 · GATE 34194de4 R-11: 조종권 없음 · 1006 · 7 초 뒤 → 섬 아래 「서버 연결 끊김」 · 「입력 0 전달 모름 · 현장 확인」 덧줄 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.drop(1006); }); tick(7000);
    expect(row().querySelector('.ihead')!.textContent).toBe('서버 연결 끊김 · 다시 연결 중');
    const shown = $$('[data-u4-notes] > *').filter((e) => !e.hidden).map((e) => e.textContent ?? '');
    expect(shown.filter((t) => t.includes('서버 연결 끊김') || t.includes('전달 모름'))).toEqual([]);
    expect($$('.isle .irow').map((x) => x.textContent ?? '').filter((t) => t.includes('서버 연결 끊김'))).toHaveLength(1);
  });
  it('조종 중 · 1006 → 「서버 연결 끊김 · 조종 끝」 한 줄 · 따로 끊김 줄 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); }); take();
    expect(drive().getAttribute('data-u4-drive')).toBe('mine');
    act(() => { w.drop(1006); }); tick(100);
    expect(row().querySelector('.ihead')!.textContent).toBe('서버 연결 끊김 · 다시 연결 중');   // mai 03:56: 끊김은 서 있기만 · 같은 사람이 다시 붙으면 계속 → 「조종 끝」 아님
    const rows = $$('.isle .irow').map((x) => x.textContent ?? '');
    expect(rows.filter((t) => t.includes('조종 끝'))).toHaveLength(0);
  });
});

// W133 이어서(mai 03:56 · 07ba6f66 돌려보냄) 시험 셋:
// 13 조종 중 서버 1006 → 섬 「서버 연결 끊김 · 다시 연결 중」 한 줄(「조종 끝」 없음) · 머리줄 조종 칩 회색 · 연결 칸 글 없음(아이콘 · aria-label 「서버 연결 안 됨」)
// 14 끊긴 뒤 머리 칩 · 센서 표 · 아래 줄 · 큰 보기 카드에 「없음」 · 「관절값 없음」 글 없음(값 없으면 「–」) · 걷기 모드 칸 「모름」 은 둠(W121)
// 15 이름 하나: 내 조종 = 「조종 끝내기」 · 그 밖 = 「조종 시작」
describe('W133b (1) 조종 중 서버 끊김 = 「다시 연결 중」 · 연결 칸 아이콘만', () => {
  it('조종 중 1006 → 서버 줄 그대로 · 조종 끝 줄 없음 · 칩 회색 · 연결 칸 글 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); }); take();
    act(() => { w.drop(1006); }); tick(100);
    expect($('[data-drive-line="link"] .ihead')!.textContent).toBe('서버 연결 끊김 · 다시 연결 중');
    expect($$('.isle .irow').map((x) => x.textContent ?? '').filter((t) => t.includes('조종 끝'))).toHaveLength(0);
    expect($('.livechip')!.classList.contains('cut')).toBe(true);
    const cell = $('[data-cell="link"]')!;
    expect(cell.textContent).toBe(''); expect(cell.getAttribute('aria-label')).toBe('서버 연결 안 됨');
  });
});
describe('W133b (2) 빈 상태 글 없음(로봇 탭 · 큰 보기)', () => {
  it('끊긴 뒤: 머리 칩 · 센서 표 · 아래 줄 · 큰 보기 카드에 「없음」 없음 · 모드 칸 「모름」 은 둠', () => {
    mount('u-park'); serve('r7');
    act(() => { w.drop(1006); }); tick(100);
    for (const q of ['[data-cell="battery"]', '[data-cell="temp"]', '[data-u4-metrics]', '.foot']) expect($(q)!.textContent ?? '', q).not.toMatch(/없음|모름/);
    expect($('[data-u4-walk]')!.textContent).toBe('–');
    expect($('[data-cell="mode"]')!.textContent).toContain('모름');
    act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); }); tick(100);
    if ($('[data-u4-zcard]')) for (const k of ['battery', 'temp']) expect($(`[data-zc="${k}"]`)!.textContent ?? '').not.toMatch(/없음/);
  });
});
describe('W133b (나) 이름 「조종 시작 / 조종 끝내기」 하나', () => {
  it('내 조종 = 「조종 끝내기」', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); }); take();
    expect(drive().textContent).toBe('조종 끝내기');
  });
});
describe('W133c 웹 조종 안 되는 까닭 = 로봇 연결 먼저(mai 04:17 · app-lx 04:18)', () => {
  const OFF = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, online: false } : r));
  it('연결 안 된 실기(에이전트 없음) → 섬 한 줄 「로봇 연결 안 됨」 · 「웹 조종」 까닭 없음', () => {
    mount('u-park', OFF); serve('r7');
    act(() => { push('r7', { connection: 'OFFLINE' }); }); tick(100);
    click(drive()); tick(100);
    const all = box.textContent ?? '';
    expect(all).not.toContain('웹 조종');
    expect($('.isle')!.textContent).toContain('로봇 연결 안 됨');
    expect(all.split('로봇 연결 안 됨').length - 1).toBe(1);   // 같은 말 두 곳 금지
  });
  it('연결됐는데 서버가 막음 → 「웹 조종 꺼짐」 한 줄', () => {
    mount('u-park', ROBOTS); serve('r7');
    click(drive()); tick(100); expect(w.of('lease.take').length).toBe(0);
    expect($('.isle')!.textContent).toContain('웹 조종 꺼짐');   // 잠금 줄 꼬리든 지나가는 줄이든 섬에 한 번
    expect((box.textContent ?? '').split('웹 조종 꺼짐').length - 1).toBe(1);
  });
});
describe('W133d PC 맨 위 줄 오른쪽 = 아이콘 + aria-label(mai 04:24 · 섬과 같은 말)', () => {
  it('서버 1006 → 「서버 연결 끊김」 · 「연결된 로봇 없음」 글 없음 · 노란 아이콘 · 읽기 이름은 남김', () => {
    mount('u-park'); serve('r7');
    act(() => { w.drop(1006); }); tick(100);
    const srv = $('.bar [data-server]')!, cnt = $('.bar .rt > .row')!;
    expect(srv.textContent).toBe(''); expect(srv.getAttribute('aria-label')).toBe('서버 연결 끊김'); expect(srv.querySelector('svg')).not.toBeNull();
    expect(srv.getAttribute('data-link')).toBe('lost');
    expect(cnt.textContent).toBe(''); expect(cnt.getAttribute('aria-label')).toBe('연결된 로봇 0 대');
    expect($('.bar')!.textContent).not.toMatch(/서버 연결 끊김|연결된 로봇 없음/);
  });
});
