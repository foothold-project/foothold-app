// 시안 로그인 카드(proto screens/u10_1 · u10_3): 유리 카드 · FOOTHOLD 글자 · 「로그인」 · 「총괄 · 운영자 계정으로 로그인합니다」 · 바탕.
// 칸 · 오류 띠 · 초점 · 보기 단추 · 비밀번호 바꾸기 안내의 동작은 loginerr · pwlink 시험이 본다(그대로 통과해야 한다).
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ASK } from '../loginform';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });

describe('시안 로그인 카드 (u10_1)', () => {
  it('카드 안에 시안 글자 · 칸 · 로그인 단추 · 비밀번호 바꾸기 · 계정 요청 한 줄, 바탕 층이 있다', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.', detail: {} } }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    const card = box.querySelector('main[aria-label="로그인"] form.lg-card')!;
    expect(card).not.toBeNull();
    expect(box.querySelector('.fh.lg > .lg-bg')).not.toBeNull();
    expect(card.querySelector('.lg-logo')!.textContent).toBe('FOOTHOLD');
    expect(card.querySelector('h2')!.textContent).toBe('로그인');
    expect(card.querySelector('.lg-sub')!.textContent).toBe('총괄 · 운영자 계정으로 로그인합니다');
    const fields = card.querySelector('.lg-fields')!;
    expect(fields.querySelector('input[name="username"]')).not.toBeNull();
    expect(fields.querySelector('input[name="password"]')).not.toBeNull();
    expect(fields.querySelector('button[type="submit"]')!.textContent).toBe('로그인');
    expect(card.querySelector('[data-pw-link]')!.textContent).toBe('비밀번호 바꾸기');
    expect(card.querySelector('[data-account-ask]')!.textContent).toBe(ACCOUNT_ASK);
    // 순서: 제목 → 칸 → 비밀번호 바꾸기 줄 (시안 배치)
    const order = [card.querySelector('h2')!, fields, card.querySelector('[data-pw-link]')!];
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  const open = async (w: number, h: number, phone: boolean) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.', detail: {} } }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('innerWidth', w); vi.stubGlobal('innerHeight', h);
    window.matchMedia = ((q: string) => ({ matches: phone && q.includes('max-width'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    return box.querySelector<HTMLElement>('.fh.lg')!;
  };
  it('PC = 앱 틀과 같은 무대 배율(1600 × 900 → 0.8333): 1920 × 1080 판을 창에 맞추고 스크롤 없음', async () => {
    const lg = await open(1600, 900, false);
    expect(lg.closest('[data-fit]')).not.toBeNull();
    expect([lg.dataset.scale, lg.style.width, lg.style.height]).toEqual(['0.8333', '1920px', '1080px']);
    expect(lg.style.transform).toContain('scale(0.8333');
  });
  it('폰은 무대 배율 없이 시안 u13_1 폰 로그인(PC 카드 · 무대 없음)', async () => {
    await open(390, 844, true);
    expect(box.querySelector('main[data-u13="login"]')).not.toBeNull();
    expect([box.querySelector('.fh.lg'), box.querySelector('[data-fit]'), box.querySelector('form.lg-card')]).toEqual([null, null, null]);
  });
});

// 팀장 11-28 23:53: 로그인 바탕 그림은 저장소 밖(/proto-assets) 이 아니라 앱 public 우리 자리(/login/)에서 · 자리는 시안 u10_1 · u13_1 그대로
import loginCss from '../login.css?raw';
import u13AppCss from '../screens/u13.app.css?raw';
/** 앱 public/login 에 실제로 있는 파일(빌드가 내보내는 주소 /login/…) */
const PUBLIC_LOGIN = Object.keys(import.meta.glob('../../public/login/*', { query: '?url', eager: true })).map((k) => k.replace('../../public', ''));
describe('로그인 바탕 그림 · 자리 (시안 u10_1 · u13_1)', () => {
  // Codex P2(11-29): public/login 에 그림이 아직 없다(시안 그림 · 넣을지 팀장 결정 대기). 없는 그림을 부르지 않고 지금 있는 바탕 · 색으로
  it('로그인 CSS 가 부르는 /login/ 그림은 앱 public 에 있는 것만 · /proto-assets 안 씀', () => {
    for (const css of [loginCss, u13AppCss]) {
      expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain('/proto-assets/');
      for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/url\((\/login\/[^)]+)\)/g)) expect(PUBLIC_LOGIN, m[1]).toContain(m[1]);
    }
  });
  it('그림이 없는 동안: PC 는 어둠 그러데이션 + 바탕색 · 밝은 판은 #F6F7F6 · 폰은 시안 u13 바탕색(그림 끔)', () => {
    expect(loginCss).toContain('radial-gradient(900px 600px at 72% 46%, #2a3a36, #121820 70%)');
    expect(loginCss).toMatch(/\.fh\.lg\.light \.lg-bg \{ background: linear-gradient\([^;]*\), #F6F7F6; \}/);
    expect(u13AppCss).toContain('.u13 .bg{background-image:none}');
  });
  it('PC 카드: 시안 u10_1 의 빈 줄 자리(18 + 48) 를 지킴 · 오류 · 안내 줄이 있으면 그 자리에 들어감(u10_3)', () => {
    expect(loginCss).toContain('.fh.lg .lg-fields { display: flex; flex-direction: column; gap: 16px; margin-top: 90px; }');
    expect(loginCss).toContain('.fh.lg .lg-fields:has(> [data-login-err], > [data-login-note], > [data-pw-changed]) { margin-top: 18px; }');
  });
  it('PC 「비밀번호 바꾸기」 줄 높이 = 시안 글 높이(누르는 곳 44 는 음수 바깥 여백으로 지킴) · 카드 아래 끝이 시안과 같게', () => {
    expect(loginCss).toContain('.fh.lg [data-pw-link] { margin: -12px 0; }');
  });
});
