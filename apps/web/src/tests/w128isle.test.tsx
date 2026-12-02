// W128(mai 02:43): 섬 줄에 짧은 까닭 · 사람 STOP 뒤 이름 「정지 잠금」 하나 · STOP 직후 섬 한 줄 · 다른 탭 섬은 머리줄 가운데 빈 자리 · 폰 「힘 빼기」
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { DENIED_SHORT, HIDDEN_RUN_SHORT, HIDDEN_STOP, HIDDEN_RUN_WHY } from '../rt';
import { serverDenied, SERVER_DENIED } from '../proto/u11';
import { BAR_GAP_PAD, barGap, isleHang, bellNote, clearLocalBell, pushIsland, useLocalBell } from '../proto/toasts';
import { STOP_CONFIRMING, STOP_LATCH_WAIT_MS, STOP_NOT_LATCHED, stopIsle } from '../screens/u4/robotu4';
import { en } from '../lang';
import frameCss from '../proto/frame.pv.css?raw';
import robotSrc from '../screens/u4/robotu4.tsx?raw';
import appSrc from '../App.tsx?raw';

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*', '!../lang.en.ts'], { eager: true, query: '?raw', import: 'default' });
const bell = () => { let b: ReturnType<typeof useLocalBell> = []; const P = () => { b = useLocalBell(); return null; }; const r = createRoot(document.createElement('div')); act(() => r.render(<P />)); act(() => r.unmount()); return b; };
afterEach(() => { clearLocalBell(); document.body.innerHTML = ''; });

describe('(가) 섬 줄에 짧은 까닭 · 긴 글은 종에만', () => {
  it('화면 벗어남: 직접 조종 = 「K 세움 · 화면 벗어남」, 임무 쪽 = 끝에 「재개로 이어 가기」 · 영어 규칙', () => {
    expect(HIDDEN_STOP('Go2 X')).toBe('Go2 X 세움 · 화면 벗어남');
    expect(HIDDEN_STOP('Go2 X', true)).toBe(`Go2 X 세움 · 화면 벗어남 · ${HIDDEN_RUN_SHORT}`);
    expect(en(HIDDEN_STOP('Go2 X', true))).toBe('Go2 X stopped · left the screen · resume to continue');
  });
  it('서버 거부: 「서버가 연결을 받지 않음 · 권한 없음」 한 줄 · 영어', () => {
    expect(serverDenied(DENIED_SHORT[403])).toBe('서버가 연결을 받지 않음 · 권한 없음');
    expect(serverDenied()).toBe(SERVER_DENIED);
    for (const s of Object.values(DENIED_SHORT)) expect(en(serverDenied(s))).toBeTruthy();
  });
  it('줄에 title 로 숨긴 까닭 없음(App) · 긴 글은 종 · 같은 일은 종에 한 번(열쇠)', () => {
    expect(appSrc).not.toMatch(/title=\{run \? HIDDEN_RUN_WHY : HIDDEN_WHY\}/);
    expect(appSrc).not.toMatch(/data-link-band data-persist title=/);
    pushIsland('r7', { tone: 'warn', title: HIDDEN_STOP('Go2 X', true), bell: true, bellSub: HIDDEN_RUN_WHY, bellKey: 'left-r7-1' });
    bellNote('r7', HIDDEN_STOP('Go2 X', true), HIDDEN_RUN_WHY, 'left-r7-1');
    expect(bell()).toHaveLength(1);
    expect(bell()[0]).toMatchObject({ title: HIDDEN_STOP('Go2 X', true), sub: HIDDEN_RUN_WHY });
  });
});

describe('(나) 사람 STOP 뒤 상태 이름 「정지 잠금」 하나', () => {
  it('화면 코드에 「정지됨」 상태 글이 없음(일시정지됨 · 주석 제외)', () => {
    const hits = Object.entries(SRC).flatMap(([f, s]) => s.split('\n').map((l) => l.replace(/\/\/.*$|\/\*.*?\*\/|\{\/\*.*?\*\/\}/g, '')).filter((l) => /['"`>]정지됨/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 80)}`));
    expect(hits).toEqual([]);
  });
});

describe('(다) STOP 직후 섬 한 줄', () => {
  const stop = (phase: 'sending' | 'sent' | 'failed', at = 1000) => ({ phase, at, n: 1, g0: 0, conn: 0, rev: 0 }) as never;
  const st = (latched: boolean) => ({ connection: 'ONLINE', latched }) as never;
  it('보내는 중 · 접수 뒤 확인 대기 = 「정지 확인 중」 → 확인(ok)이면 정지 줄은 빠지고 잠금 줄 하나', () => {
    expect(stopIsle({ tone: 'warn', text: '입력 0 보냄 · 정지 요청 보내는 중' }, { stop: stop('sending'), state: null, stateAt: 0 }, false, 1100)).toEqual({ tone: 'warn', text: STOP_CONFIRMING });
    expect(stopIsle({ tone: 'warn', text: '정지 요청 접수 · 로봇 정지 확인 대기' }, { stop: stop('sent'), state: st(true), stateAt: 1200 }, false, 1300)!.text).toBe(STOP_CONFIRMING);
    expect(stopIsle({ tone: 'ok', text: '로봇 정지 확인 · 잠금·출력 0·수평 속도 0' }, { stop: stop('sent'), state: st(true), stateAt: 1200 }, true, 1300)).toBeNull();
  });
  it('안전 결과는 짧은 한 줄로 남김: 로봇이 아직 잠금을 알리지 않음(1 초 뒤) · 실패 · 미확인 그대로', () => {
    expect(stopIsle({ tone: 'warn', text: '정지 요청 접수 · 로봇 정지 확인 대기' }, { stop: stop('sent'), state: st(false), stateAt: 1200 }, false, 1000 + STOP_LATCH_WAIT_MS + 1)!.text).toBe(STOP_NOT_LATCHED);
    expect(stopIsle({ tone: 'warn', text: '정지 요청 접수 · 로봇 정지 확인 대기' }, { stop: stop('sent'), state: st(false), stateAt: 1200 }, false, 1500)!.text).toBe(STOP_CONFIRMING);   // 바로 뒤 한 틀은 깜빡이지 않음
    const bad = { tone: 'bad' as const, text: '정지 요청 실패 · 현장 확인' };
    expect(stopIsle(bad, { stop: stop('failed'), state: null, stateAt: 0 }, true, 5000)).toBe(bad);
    const unk = { tone: 'warn' as const, text: '정지 요청 받음 · 로봇 정지 미확인 (서버 보고 없음)' };
    expect(stopIsle(unk, { stop: stop('sent'), state: st(true), stateAt: 1200 }, false, 5000)).toBe(unk);
    for (const t of [STOP_CONFIRMING, STOP_NOT_LATCHED]) expect(en(t)).toBeTruthy();
  });
  it('섬이 자기를 가리키는 설명 글(「위 가운데 알림에서 …」) 없음', () => {
    expect(robotSrc).not.toContain('위 가운데 알림에서');
  });
});

describe('(라) 다른 탭 섬 = 머리줄 가운데 빈 자리 · 한 줄 말줄임', () => {
  const rect = (el: HTMLElement, left: number, width: number) => { el.getBoundingClientRect = () => ({ left, right: left + width, width, top: 0, bottom: 64, height: 64, x: left, y: 0, toJSON() {} }); };
  it('메뉴 끝과 상태 칸 앞 사이를 무대 좌표로 잼(배율 .75 도 같은 값)', () => {
    for (const k of [1, 0.75]) {
      document.body.innerHTML = '<div class="proto"><div class="bar"><div class="tabs"><span>a</span><span>b</span></div><div class="rt"><span>c</span><span>d</span></div></div><div class="fh ap-top"><div data-band></div></div></div>';
      const $ = (q: string) => document.querySelector<HTMLElement>(q)!;
      Object.defineProperty($('.bar'), 'offsetWidth', { value: 1920 });
      rect($('.bar'), 0, 1920 * k);
      const [t1, t2] = document.querySelectorAll<HTMLElement>('.tabs > span'), [r1, r2] = document.querySelectorAll<HTMLElement>('.rt > span');
      rect(t1, 150 * k, 60 * k); rect(t2, 470 * k, 60 * k); rect(r1, 1400 * k, 120 * k); rect(r2, 1540 * k, 100 * k);
      expect(barGap($('[data-band]'))).toEqual({ left: 530 + BAR_GAP_PAD, width: 1400 - BAR_GAP_PAD - (530 + BAR_GAP_PAD) });
    }
    expect(barGap(null)).toBeNull();
  });
  it('섬이 머리줄 밑으로 내려오면 그 가로 자리를 무대 좌표로(배율 .75 도 같은 값) · 머리줄 안이면 null(b96284f3 m08 모의 실행 띠 가림)', () => {
    for (const k of [1, 0.75]) {
      document.body.innerHTML = '<div class="proto"><div class="bar"></div><div class="fh ap-top"><div data-band><div class="isle"></div></div></div></div>';
      const $ = (q: string) => document.querySelector<HTMLElement>(q)!;
      Object.defineProperty($('.bar'), 'offsetWidth', { value: 1920 });
      Object.defineProperty($('.bar'), 'offsetHeight', { value: 64 });
      $('.bar').getBoundingClientRect = () => ({ left: 0, right: 1920 * k, width: 1920 * k, top: 0, bottom: 64 * k, height: 64 * k, x: 0, y: 0, toJSON() {} });
      $('[data-band]').getBoundingClientRect = () => ({ left: 580 * k, right: 1340 * k, width: 760 * k, top: 10 * k, bottom: 10 * k, height: 0, x: 580 * k, y: 10 * k, toJSON() {} });
      const isle = $('.isle'), set = (h: number) => { for (const [n, v] of [['offsetLeft', 140], ['offsetTop', 0], ['offsetWidth', 300], ['offsetHeight', h]] as const) Object.defineProperty(isle, n, { value: v, configurable: true }); };
      set(88); expect(isleHang($('[data-band]'))).toEqual({ left: 720, right: 1020, bottom: 98 });   // 두 줄 = 머리줄(64) 밑으로 34
      set(46); expect(isleHang($('[data-band]'))).toBeNull();   // 한 줄 = 머리줄 안
    }
    expect(isleHang(null)).toBeNull();
  });
  it('자리 · 꼴: 머리줄(64) 안(top 10) · 글만 말줄임 한 줄 · 단추는 늘 보임 · 움직임 줄이기 @media 여러 줄 그대로', () => {
    const rule = (sel: string) => frameCss.split('\n').find((l) => l.startsWith(sel + '{'))!;
    expect(rule('.proto>.fh.ap-top>.fh-band')).toContain('top:10px');
    expect(rule('.proto>.fh.ap-top>.fh-band>.isle')).toContain('max-width:100%');
    expect(frameCss).toMatch(/\.fh-band \.itxt,\n\.proto>\.fh\.ap-top>\.fh-band \.ifeed,\n\.proto>\.fh\.ap-top>\.fh-band \.ap-note\{\n {2}display:block;[\s\S]*?text-overflow:ellipsis;\n {2}white-space:nowrap;/);
    expect(frameCss).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\n/);
  });
});
