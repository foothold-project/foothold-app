// W173 · 흐름 시험 run17(b096ed48) 보류 셋.
// 1 PC 종(시안 머리줄 PcBar): 서버 끊김 동안 「모두 읽음」 · 낱 알림이 살아 있고 칸 안 오류 · 「다시 시도」 가 섬과 함께 나옴 → PcBar 종에도 down.
//   App 이 그리는 종 세 곳(PC 시안 머리줄 · 폰 조종 u1 · 옛 PC 머리줄)이 모두 같은 down 을 받는지도 센다.
// 2 폰 정지 결과(끊긴 동안 누른 STOP)가 서버 복귀 뒤 「…접수를 확인하지 못했습니다. 요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요. 현장에서…」 세 줄로 남음
//   → 한 줄 한 뜻 「<로봇> 정지 접수 확인 못 함 · 현장에서 직접 멈추세요」(서버 일반 오류 글을 덧붙이지 않음 · 현장 정지 안내는 남김) · 띠 높이 = 끊김 띠(단추 44 px)와 같게.
// 3 폰 스캔 칩: 서버 진행 응답이 RUNNING 이면 로봇이 연결 전(offline)이어도 「지도 스캔 중」 · UNKNOWN(LINK_LOST) 이면 「지도 스캔」.
//   run17 의 G1 은 지도 에이전트가 붙지 않아 서버 GET /slam 이 RUNNING 행을 UNKNOWN · LINK_LOST 로 바꿔 줌(apps/server/fh_server/mapping.py get) → 고치지 않음(아래 시험은 규칙 고정)
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MappingProgress } from '../../../contracts/ts';
import { App } from '../App';
import { ApiFail, api, fallbackText } from '../api';
import { rt } from '../rt';
import { stopText } from '../drive';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { STOP_UNSURE_UP } from '../proto/u11';
import { PhoneScan } from '../screens/phonescan';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';
import appSrc from '../App.tsx?raw';
import frameCss from '../frame.css?raw';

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

let root: ReactRoot | null = null, box: HTMLDivElement, w: FakeWS;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };
const PARK = USERS.find((u) => u.id === 'u-park')!;
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const SERVER_500 = fallbackText(500);   // 「요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요.」(서버 꺼짐 프록시 500 · run17)

beforeEach(() => { PHONE_HOME.on = true; vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never); });
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); simTune(null); PHONE_HOME.on = true; localStorage.clear(); location.hash = '';
});

describe('W173 1 · PC 시안 머리줄 종: 서버 끊김 동안 모두 읽음 · 낱 알림 비활성 · 칸 안 오류 없음', () => {
  const NOTE = { id: 'n1', title: '경로 이탈', body: 'K-01 이 경로를 벗어났습니다', link: '#/history', read_at: null, created_at: '2026-12-01T09:00:00Z' };
  async function pc(at: string) {
    vi.spyOn(rt, 'link').mockReturnValue({ at } as ReturnType<typeof rt.link>);
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/fleet';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
    await flush(); await flush();
  }
  const pop = () => $('.proto .bar details[data-bell] [aria-label="알림 목록"]')!;
  const all = () => [...pop().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '모두 읽음')!;
  const item = () => pop().querySelector<HTMLButtonElement>('ul.fh-list:not([data-bell-local]) li > button')!;

  it('끊김(lost): 모두 읽음 · 낱 알림 disabled · 눌러도 읽음 POST 0', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    const post = vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    await pc('lost');
    expect($('.proto .bar details[data-bell]')).not.toBeNull();
    expect(all().disabled).toBe(true);
    expect(item().disabled).toBe(true);
    act(() => { all().click(); item().click(); }); await flush();
    expect(post).not.toHaveBeenCalled();
  });
  it('거부(denied)도 같음 · 서버가 열려 있으면(open) 살아 있음', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    await pc('denied');
    expect(all().disabled).toBe(true);
    act(() => root!.unmount()); root = null; box.remove(); vi.mocked(rt.link).mockRestore();
    await pc('open');
    expect(all().disabled).toBe(false);
    expect(item().disabled).toBe(false);
  });
  it('끊긴 동안 받기 실패: 칸 안 「알림을 받지 못했습니다」 · 「다시 시도」 없음(섬 한 곳)', async () => {
    vi.spyOn(api, 'notifications').mockRejectedValue(new ApiFail(500, 'HTTP_500', SERVER_500));
    await pc('lost');
    expect(pop().textContent).not.toContain('알림을 받지 못했습니다');
    expect(pop().textContent).not.toContain('다시 시도');
  });
  it('App 이 그리는 종은 모두 down(net lost · denied)을 받음', () => {
    const bells = appSrc.match(/<Bell\b[\s\S]*?\/><\/Guard>/g) ?? [];   // 종 하나 = <Bell … /></Guard>(안의 <BellFace … /> 에서 끊지 않게)
    expect(bells.length).toBe(3);
    for (const b of bells) expect(b).toMatch(/down=\{net\.at === 'lost' \|\| net\.at === 'denied'\}/);
  });
});

describe('W173 2 · 폰 끊긴 동안 누른 정지: 복귀 뒤에도 한 줄 한 뜻 · 현장 정지 안내 · 서버 일반 오류 글 없음', () => {
  async function phone(hash: string) {
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [], next_cursor: null } as never);
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = hash;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
    w = FakeWS.last;
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      const r = m.robot as string;
      if (m.t === 'lease.take') { w.recv(lease(r, { id: PARK.id, name: PARK.name }, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    };
    act(() => { w.open(); });
    act(() => { w.recv(state('r7', { latched: false } as never)); });
    await flush(); await flush();
  }
  /** 서버 꺼짐: 끊긴 뒤 HTTP 대체 경로가 프록시 500(본문 없음 · fallbackText) */
  const http500 = () => vi.spyOn(api, 'stop').mockRejectedValue(new ApiFail(500, 'HTTP_500', SERVER_500));
  const back = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 1100)); }); act(() => FakeWS.last.open()); await flush(); await flush(); };
  const check = () => {
    const lines = [...document.querySelectorAll<HTMLElement>('[data-stop-band]')];
    expect(lines).toHaveLength(1);
    const t = lines[0].textContent ?? '';
    expect(t).toBe(`▲ Go2-7 ${STOP_UNSURE_UP}`);
    expect(t).toContain('현장에서 직접 멈추세요');   // 안전 정보는 남김
    expect(document.body.textContent).not.toContain(SERVER_500);
    expect(document.body.textContent).not.toContain('요청을 처리하지 못했습니다');
    expect(document.body.textContent).not.toContain('서버 접수를 확인하지 못했습니다');
    expect($('[data-link-band]')).toBeNull();
    return lines[0];
  };

  it('로봇 연결 화면(머리 STOP · 끊긴 동안 누름): 복귀 뒤 한 줄', async () => {
    PHONE_HOME.on = false;
    await phone('#/drive');
    act(() => w.drop(1006)); await flush();
    const ask = http500();
    await click($('.fh-head [data-stop]')); await flush();
    expect(ask).toHaveBeenCalled();
    await back();
    check();
  });
  it('조종 화면(u1 · 조종 위 스캔 자리): 복귀 뒤 한 줄', async () => {
    await phone('#/drive/r7');
    act(() => w.drop(1006)); await flush();
    const ask = http500();
    await click($('[data-stop][data-place="screen"]')); await flush();
    expect(ask).toHaveBeenCalled();
    await back();
    check();
  });
  it('띠 높이: 정지 결과 한 줄도 끊김 띠(「다시 연결」 단추 44 px)와 같은 최소 높이 · 한 줄로 가운데', () => {
    const body = /\.fh\.phone \.fh-band>\[data-stop-group="unsure"\]\{([^}]*)\}/.exec(frameCss)?.[1] ?? '';
    expect(body).toContain('min-height:44px');
    expect(body).toContain('align-items:center');
    expect(/\.fh \.btn\{[^}]*min-height:44px/.test(frameCss)).toBe(true);   // 끊김 띠 단추 높이(같은 값)
  });
  it('PC · 그 밖 화면 정지 줄(stopText)도 접수 확인 못 함 뒤에 서버 일반 오류 글을 붙이지 않음 · 현장 안내는 남김', () => {
    const r = ROBOTS.find((x) => x.id === 'r7')!;
    const t = stopText(r, { stop: { phase: 'unsure', why: SERVER_500, at: 1, n: 1, g0: 0, conn: 0, rev: 0 } } as never);
    expect(t).not.toContain(SERVER_500);
    expect(t).toContain('현장에서 로봇을 직접 멈추세요');
  });
});

describe('W173 3 · 폰 스캔 칩: 서버 진행 응답대로(로봇 연결 여부와 상관없음)', () => {
  const G1 = { ...ROBOTS.find((x) => x.id === 'r7')!, id: 'g1', name: '가짜 실기 G1', online: false, serverDrive: true };
  const prog = (status: MappingProgress['status'], extra: Partial<MappingProgress> = {}) => ({ session_id: 's1', floor_id: 'f1', status, revision: 1, source: 'point_lio', ...extra }) as unknown as MappingProgress;
  async function scan(p: MappingProgress) {
    vi.spyOn(api, 'slam').mockResolvedValue(p as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<PhoneScan user={USERS.find((u) => u.id === 'u-park')!} robot={G1} places={[]} />); });
    await flush(); await flush();
  }
  it('연결 전 로봇 · RUNNING = 「지도 스캔 중」', async () => {
    await scan(prog('RUNNING'));
    expect($('[data-scan-chip]')!.textContent).toBe('지도 스캔 중');
  });
  it('연결 전 로봇 · 서버가 바꿔 준 UNKNOWN(LINK_LOST) = 「지도 스캔」(run17 G1 의 실제 응답)', async () => {
    await scan(prog('UNKNOWN', { error_code: 'LINK_LOST', reason: '연결이 끊겼습니다. 다시 연결한 뒤 저장하거나 취소해 주세요.' } as never));
    expect($('[data-scan-chip]')!.textContent).toBe('지도 스캔');
  });
});
