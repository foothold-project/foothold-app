// W166 · FLOW-TEST-1201-run15 보류 둘.
// 1) 폰 기록: 전체 2 건(위험 1 · 정보 1)을 받아 둔 채 서버 끊김 → 「위험」 고름 = 탭은 「위험 1」 인데 목록 칸이 빔(등급 칸이 서버에 새로 묻고 끊김이라 결과 없음).
//    고침: 끊긴 동안 등급 칸은 받아 둔 전체 목록에서 그 등급만 걸러 보임 · 복귀하면 그 칸을 서버로 다시 받음 · 서버가 살아 있을 때는 그대로.
// 2) PC 스캔 단계 글 「로봇이 지도 기능을 켜는 중 · 켬」 의 「기능」 = 개발자 말 → 사용자 말(같은 글 쓰는 폰 스캔 · 영어 사전도).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { App } from '../App';
import { api, ApiFail } from '../api';
import { rt } from '../rt';
import { PHONE_HOME } from '../menu';
import { ROBOTS, USERS } from './fixtures';
import scanSrc from '../screens/u7/scan.tsx?raw';
import phoneScanSrc from '../screens/phonescan.tsx?raw';
import { en } from '../lang';
import mapmakeSrc from '../screens/mapmake.tsx?raw';
import { PARTIAL_SAVE_LINE, SLOW_TEXT, plainReason } from '../screens/mapmake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {}
    render() {}
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

const EV: Ev = { id: 'e1', at: '2026-12-01T01:00:00Z', robot_at: null, category: 'ROUTE', code: 'ROUTE_LOST', severity: 'WARN',
  message: '길을 못 찾았습니다.', robot_id: 'r7', user_id: null, run_id: null, data: {} } as Ev;
const EV2: Ev = { ...EV, id: 'e2', severity: 'ERROR', message: '넘어졌습니다.' } as Ev;
const fail = () => new ApiFail(0, 'NETWORK', '서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.');
const page = (items: Ev[]) => ({ items, next_cursor: null }) as never;

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const link = (at: string) => { vi.spyOn(rt, 'link').mockReturnValue({ at } as ReturnType<typeof rt.link>); };
const PARK = USERS.find((u) => u.id === 'u-park')!;
const draw = () => <App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />;
/** 가로 폰 · 박OO(r7 담당 = 로봇 있음 · 공통 화면 Body 길) 기록 화면 */
async function phoneHistory() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/history';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(draw()); });
  await flush(); await flush();
}
const again = async () => { act(() => { root!.render(draw()); }); await flush(); await flush(); };
const list = () => box.querySelector('.u33 .list')!;
const seg = (name: string) => [...box.querySelectorAll<HTMLButtonElement>('.u33 .seg button')].find((b) => b.textContent?.startsWith(name))!;

let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
  vi.spyOn(api, 'notifications').mockResolvedValue({ items: [], unread_count: 0, next_cursor: null } as never);
  vi.spyOn(api, 'historyRobots').mockResolvedValue([] as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); location.hash = '';
});

const INFO: Ev = { ...EV, id: 'e3', severity: 'INFO', category: 'SAFETY', code: 'GAIT_CHANGED', message: '걷기 모드를 바꿨습니다.' } as Ev;

describe('W166 1 · 끊긴 동안 등급 칸 = 받아 둔 전체에서 거름', () => {
  it('전체 2 건(위험 1 · 정보 1) · 끊김 → 「위험」 = 받아 둔 위험 1 건 · 서버 요청 기다리지 않음 · 복귀하면 위험 칸 다시 받음', async () => {
    link('open');
    const get = vi.spyOn(api, 'events').mockResolvedValue(page([EV2, INFO]));
    await phoneHistory();
    expect(list().textContent).toContain('넘어졌습니다');
    expect(list().textContent).toContain('걷기 모드를 바꿨습니다');
    link('lost'); await again();
    get.mockImplementation(() => new Promise(() => {}));   // 끊김: 답이 오지 않음
    act(() => { seg('위험').click(); }); await flush();
    expect(seg('위험').textContent).toBe('위험1');
    expect(list().querySelectorAll('[data-tile]').length).toBe(1);
    expect(list().textContent).toContain('넘어졌습니다');
    expect(list().textContent).not.toContain('걷기 모드를 바꿨습니다');
    expect(list().textContent).not.toContain('불러오는 중');
    expect(list().textContent).not.toContain('기록이 없습니다');
    expect(list().querySelector('[role="alert"]')).toBeNull();
    act(() => { seg('정보').click(); }); await flush();
    expect(list().textContent).toContain('걷기 모드를 바꿨습니다');
    expect(list().textContent).not.toContain('넘어졌습니다');
    act(() => { seg('주의').click(); }); await flush();
    expect(list().querySelectorAll('[data-tile]').length).toBe(0);
    expect(list().textContent).toBe('');   // 받아 둔 것이 없으면 빈 칸 · 글 없음
    act(() => { seg('위험').click(); }); await flush();
    const ERR2 = { ...EV2, id: 'e9', message: '다시 넘어졌습니다.' } as Ev;
    get.mockImplementation(async (q: URLSearchParams) => (q.get('severity') === 'ERROR' ? page([ERR2]) : page([EV2, INFO])));
    const n = get.mock.calls.length;
    link('open'); await again();
    expect(get.mock.calls.slice(n).map((c) => (c[0] as URLSearchParams).get('severity'))).toContain('ERROR');
    expect(list().textContent).toContain('다시 넘어졌습니다');   // 복귀 = 서버가 준 위험 칸
    expect(list().textContent).not.toContain('걷기 모드를 바꿨습니다');
  });
  it('서버가 살아 있으면 등급 칸은 서버에 묻고, 실패하면 오류 글 그대로', async () => {
    link('open');
    const get = vi.spyOn(api, 'events').mockResolvedValue(page([EV2, INFO]));
    await phoneHistory();
    get.mockRejectedValue(fail());
    act(() => { seg('위험').click(); }); await flush();
    expect(get.mock.calls.some((c) => (c[0] as URLSearchParams).get('severity') === 'ERROR')).toBe(true);
    expect(list().textContent).toContain('기록을 받지 못했습니다');
    expect(list().textContent).toContain('다시 시도');
    expect(list().textContent).not.toContain('넘어졌습니다');
  });
});

describe('W166 2 · 스캔 단계 글에 「기능」 없음', () => {
  const NOW = '로봇이 지도 만들 준비를 하는 중', DONE = '로봇이 지도 만들기를 시작함', NOTE = '로봇이 곧 지도를 만들기 시작합니다.';
  it('PC 스캔 · 폰 스캔 글에 「지도 기능」 없음 · 새 글', () => {
    for (const s of [scanSrc, phoneScanSrc]) { expect(s).not.toContain('지도 기능을 켜'); expect(s).not.toContain('지도 기능을 켬'); }
    expect(scanSrc).toContain(`'${NOW}'`); expect(scanSrc).toContain(`'${DONE}'`); expect(scanSrc).not.toContain(`'${NOTE}'`);   // W170: PC 는 단계가 말함(시작 안내 줄 뺌)
    expect(phoneScanSrc).toContain(`'${NOTE}'`);
  });
  it('단계 글과 안내 글이 같은 말 두 번이 아님 · 영어 사전에 있음', () => {
    expect(NOTE).not.toContain(NOW); expect(NOTE).not.toContain(DONE);
    for (const k of [NOW, DONE, NOTE]) { const v = en(k); expect(v, k).toBeTruthy(); expect(v!, k).not.toMatch(/[가-힣]/); expect(v!, k).not.toMatch(/function/i); }
  });
});

describe('W166 3 · 조정 12:04 · 지도 만들기 글에 「지도 기능」 없음 · 안내 글 머리 「시작하는 중…」 없음', () => {
  const SLOW = '로봇 프로그램이 오래되어 지도를 만들지 못할 수 있습니다. 로봇 프로그램을 업데이트하세요.', CHECK = '현장에서 로봇이 지도를 만들 수 있는지 확인';
  it('SLOW_TEXT · 원본 녹화 꼬리 · 일부 저장 줄 = 새 글(동작은 그대로)', () => {
    expect(mapmakeSrc).not.toMatch(/'[^'\n]*지도 기능[^'\n]*'/);
    expect(SLOW_TEXT).toBe(SLOW);
    expect(plainReason('원본 녹화 건너뜀 (services_not_owned, 0 bytes)')).toBe(`원본 녹화 건너뜀 · ${CHECK}`);
    expect(plainReason('원본 녹화 건너뜀 (services_unavailable, 0 bytes)')).toBe(`원본 녹화 건너뜀 · ${CHECK}`);
    expect(PARTIAL_SAVE_LINE).toBe(`지도 일부만 저장됨 · ${CHECK}`);
    for (const k of [SLOW, PARTIAL_SAVE_LINE]) { const v = en(k); expect(v, k).toBeTruthy(); expect(v!, k).not.toMatch(/[가-힣]/); expect(v!, k).not.toMatch(/function|feature/i); }
  });
  it('스캔 안내 글은 칩 「시작하는 중」 과 겹치지 않게 머리 없이(PC · 폰)', () => {
    for (const s of [scanSrc, phoneScanSrc]) expect(s).not.toContain('시작하는 중… 로봇이');
  });
});
