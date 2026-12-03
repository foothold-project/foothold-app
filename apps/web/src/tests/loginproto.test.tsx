// 시안 로그인 카드(proto screens/u10_1 · u10_3): 유리 카드 · FOOTHOLD 글자 · 「로그인」 · 「총괄 · 운영자 계정」(W117 시안 s6) · 바탕.
// 칸 · 오류 띠 · 초점 · 보기 단추 · 비밀번호 바꾸기 안내의 동작은 loginerr · pwlink 시험이 본다(그대로 통과해야 한다).
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ASK } from '../loginform';
import { Root } from '../session';
import { syncTheme } from '../theme';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  box?.remove();
  document.getElementById('fh-lit-defs')?.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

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
    // W110: FOOTHOLD 글자 → 공식 primary 로고(원본 SVG · 재색칠 없음) + 「빛 받은 면」 필터
    const logo = card.querySelector('.lg-logo [data-brand-box][data-brand-lit]')!;
    expect([...logo.querySelectorAll('img')].map((i) => [i.getAttribute('alt'), i.getAttribute('src'), i.style.height])).toEqual([
      ['FOOTHOLD', '/brand/assets/logo/v1/foothold-lockup-primary-dark.svg', '33px'], ['FOOTHOLD', '/brand/assets/logo/v1/foothold-lockup-primary-light.svg', '33px']]);   // W120: 시안 s6 로고 폭 153(1440)
    expect(document.querySelectorAll('#fh-lit-defs filter#fh-lit-d, #fh-lit-defs filter#fh-lit-l')).toHaveLength(2);
    expect(card.querySelector('h2')!.textContent).toBe('로그인');
    expect(card.querySelector('.lg-sub')!.textContent).toBe('총괄 · 운영자 계정');
    const fields = card.querySelector('.lg-fields')!;
    expect(fields.querySelector('input[name="username"]')).not.toBeNull();
    expect(fields.querySelector('input[name="password"]')).not.toBeNull();
    expect(fields.querySelector('button[type="submit"]')!.textContent).toBe('로그인');
    expect(card.querySelector('[data-pw-link]')!.textContent).toBe('비밀번호 바꾸기');
    expect(card.querySelector('[data-pw-link] svg')).toBeNull();   // W120 · GUARD bf53a6ee: 시안 s6 처럼 앞 열쇠 아이콘 없음
    expect(card.querySelector('[data-account-ask]')!.textContent).toBe(ACCOUNT_ASK);
    expect(card.querySelector('[data-pw-eye]')).not.toBeNull();   // 비밀번호 보기 단추는 그대로(팀장 결정 전)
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
  // FIX-LIST 다듬기 42 · app-lx 88 · 89 (webgap 70475218 의 theme 부분): 폰 로그인 어둠 판이면 루트 data-theme 도 dark. 비밀번호 창도 그 토큰을 쓴다
  it.each([['dark', false], ['light', true]] as const)('폰 로그인 %s 판이면 루트 data-theme 이 따라간다', async (theme, light) => {
    localStorage.setItem('fh.theme', theme);
    document.documentElement.dataset.theme = light ? 'dark' : 'light';   // 반대 값에서 시작
    syncTheme();
    await open(844, 390, true);
    const login = box.querySelector<HTMLElement>('main[data-u13="login"]')!;
    expect(login.classList.contains('light')).toBe(light);
    await flush();
    expect(document.documentElement.dataset.theme).toBe(theme);
  });
  // 2bed71bc N4 (reviewer 통과) 를 지금 판(W110 · W120)에 맞춰 옮김: 폰 로그인 로고는 tone 을 직접 받아 html data-theme 없이도 테마별 필터를 고른다
  it.each([
    ['dark', 'fh-lit-d'],
    ['light', 'fh-lit-l'],
  ] as const)('N4 폰 로그인 %s 판 로고에 테마별 필터와 빛 세기를 적용한다', async (theme, filterId) => {
    const strength = String(LIT[theme].k3);   // 밝은 판 세기는 5a16e657 에서 .45 → .35 로 낮춤 · 값은 BrandLogo 정본을 따름
    const style = document.createElement('style');
    style.textContent = brandCss.replace(/^@import[^;]+;/m, '');
    document.head.append(style);
    localStorage.setItem('fh.theme', theme);
    try {
      await open(844, 390, true);
      const logo = box.querySelector('main[data-u13="login"] .u13-logo [data-brand-box]')!;
      expect(getComputedStyle(logo).filter).toBe(`url(#${filterId})`);
      expect(document.querySelector(`#${filterId} feComposite[result="lit"]`)?.getAttribute('k3')).toBe(strength);
    } finally {
      style.remove();
    }
  });
});

// 시안 u10_1 · u13_1 의 서로 다른 공장 그림과 위치를 지킨다.
import loginCss from '../login.css?raw';
import u13AppCss from '../screens/u13.app.css?raw';
import u13Css from '../screens/u13.css?raw';
describe('로그인 바탕 그림 · 자리 (시안 u10_1 · u13_1)', () => {
  it('PC 무대(W117 · 시안 s6_login_pc_*_bevel): 그림이 화면 전체(어둠 · 밝음 둘 다 50% 50% cover · 마스크 · 오른쪽 칸 자름 없음) · 카드는 시안 크기 · 자리(가운데 75.5 %)', () => {
    expect(loginCss).not.toContain('map_large_factory_iso.jpg');
    expect([...loginCss.matchAll(/\.fh\.lg(\.light)?\[data-scale\] \.lg-bg \{[^}]*var\(--lg-image, none\) 50% 50% \/ cover/g)]).toHaveLength(2);
    expect(loginCss).not.toMatch(/\[data-scale\] \.lg-bg \{[^}]*(right: 45%|mask-image)/);
    expect(loginCss).toMatch(/\.fh\.lg\[data-scale\] \.fh-login \{[^}]*left: 51\.1%; right: 0;[^}]*justify-content: center;/);
    expect(loginCss).toContain('.fh.lg[data-scale] .lg-card { width: 480px; zoom: 1.2222; }');   // 1440 에서 폭 440 · 가운데 75.5 %
  });
  it('폰 가로 불러오는 중 · 화면 오류 = 폰 로그인과 같은 그림 전체 · 같은 자리(오른쪽 28 · 위아래 가운데 · 폭 330)', () => {
    expect(loginCss).toMatch(/@media \(orientation: landscape\) \{\n  \.fh\.lg:not\(\[data-scale\]\) \.lg-bg \{\n    background: #0B0E11 var\(--lg-image, none\) 50% 50% \/ cover;/);
    expect(loginCss).toMatch(/\.fh\.lg:not\(\[data-scale\]\) \.lg-card:is\(\[data-wait\], \[data-screen-error\]\) \{\n    position: absolute;\n    right: 28px;\n    top: 50%;\n    transform: translateY\(-50%\);\n    width: 330px;/);
  });
  it('폰 세로는 u13_1 시점 그림과 40% 50% 위치를 그대로 쓰고(가로만 W64 생성 그림), 그림을 못 받아도 바탕색을 쓴다', () => {
    expect(u13Css).toContain('background:#d9d3d0 url(/proto-assets/shared/map_large_factory_k01.jpg) 40% 50%/cover');
    expect(u13AppCss).toMatch(/@media \(orientation: landscape\) \{\n  \.u13\[data-u13="login"\] \.bg \{\n    background: #0B0E11 var\(--u13-art, none\) 50% 50% \/ cover;/);
    expect(u13AppCss).not.toMatch(/\.u13 \.bg\s*\{[^}]*background-image\s*:\s*none/);
  });
  it('폰 로그인 카드와 비밀번호 창은 좁은 화면에서도 양쪽 여백을 둔다', () => {
    expect(u13AppCss).toMatch(/\.u13 form\.g\s*\{[^}]*max-width:\s*calc\(100% - 24px\)/);
  });
  it('그림이 없어도 PC 어둠 · 밝음에 기존 바탕을 그린다', () => {
    expect(loginCss).toMatch(/\/ cover,\s*radial-gradient\(900px 600px at 72% 46%, #2a3a36, #121820 70%\)/);
    expect(loginCss).toMatch(/\.fh\.lg\.light \.lg-bg\s*\{[^}]*\/ cover,\s*#F6F7F6;/);
  });
  it('PC 카드: 시안 u10_1 의 빈 줄 자리(18 + 48) 를 지킴 · 오류 · 안내 줄이 있으면 그 자리에 들어감(u10_3)', () => {
    expect(loginCss).toContain('.fh.lg .lg-fields { display: flex; flex-direction: column; gap: 16px; margin-top: 90px; }');
    expect(loginCss).toContain('.fh.lg .lg-fields:has(> [data-login-err], > [data-login-note], > [data-pw-changed]) { margin-top: 18px; }');
  });
  it('PC 「비밀번호 바꾸기」 줄 높이 = 시안 글 높이(누르는 곳 44 는 음수 바깥 여백으로 지킴) · 카드 아래 끝이 시안과 같게', () => {
    expect(loginCss).toContain('.fh.lg [data-pw-link] { margin: -12px 0; }');
  });
});

describe('밝은 판 틀린 칸 빨간 테 (GATE cc2e06e9)', () => {
  it('밝은 판 입력 규칙 뒤에 밝은 판 aria-invalid 규칙이 있어 회색으로 덮이지 않는다', () => {
    const base = loginCss.indexOf('.fh.lg.light .lg-fields .inp {');
    const bad = loginCss.indexOf('.fh.lg.light .lg-fields .inp[aria-invalid="true"] { border-color: #E04A2F;');
    expect(base).toBeGreaterThan(-1);
    expect(bad).toBeGreaterThan(base);
  });
});

// W110 (팀장 21:32): 로그인 「빛 받은 면」 · FOOTHOLD 글씨 빛. 밝은 판은 시안보다 빛을 줄여(검정 글씨가 회색으로 뜨지 않게) 모든 FOOTHOLD 에 같은 규칙
import brandCss from '../brand.css?raw';
import { LIT } from '../BrandLogo';
describe('FOOTHOLD 글씨 · 로고 빛 받은 면 (W110)', () => {
  it('밝은 판 빛(k3) 이 시안(.75) 보다 약하고, 어둠은 시안 그대로', () => {
    expect(LIT.dark.k3).toBe(0.75);
    expect(LIT.light.k3).toBeLessThan(0.75);
  });
  it('로그인과 PC 머리줄의 공식 로고는 테마에 맞는 조명 필터를 적용한다', () => {
    expect(brandCss).toContain('[data-brand-lit] { filter: url(#fh-lit-d); }');
    expect(brandCss).toContain(':root[data-theme="light"] [data-brand-lit]:not([data-tone="dark"]), [data-brand-lit][data-tone="light"] { filter: url(#fh-lit-l); }');
  });
  it('폰 가로 로그인 카드: 시안처럼 오른쪽(28) · 위아래 가운데 · 유리 값', () => {
    expect(u13AppCss).toMatch(/\.u13\[data-u13="login"\] form\.g \{\n    left: auto !important;\n    right: 28px;\n    transform: translateY\(-50%\) !important;/);
  });
  it('PC 카드 유리 = 시안 s6 의 고른 유리(W120 · GUARD bf53a6ee: 흐림 48 · 바탕 색 층 = 시안 카드 안 색 · 큰 얼룩 없음) · 테 · 빛은 fig2.css .glass', () => {
    expect(loginCss).toContain('background: linear-gradient(160deg, rgba(52,64,76,.66), rgba(24,32,41,.72) 50%, rgba(30,39,47,.7)); border: 1px solid rgba(255,255,255,.28);');
    expect(loginCss).toContain('backdrop-filter: blur(48px); -webkit-backdrop-filter: blur(48px); }');
    expect(loginCss).not.toContain('blur(18px) saturate(1.8) brightness(1.05)');
    expect(loginCss).toContain('.fh.lg.light .lg-card { color: #1F2421; background: linear-gradient(160deg, rgba(255,255,255,.84), rgba(246,247,246,.8) 50%, rgba(255,255,255,.82));');
  });
  it('로그인 단추 = 시안 s6 위아래 그라데이션 + 초록 빛 번짐(두 판 같은 색 · 납작한 한 색 아님 · W120)', () => {
    expect(loginCss).toContain('background: linear-gradient(180deg, #26CE9A, #0E9E73); color: #1f2421; box-shadow: 0 8px 26px rgba(24,192,142,.42)');
    expect(loginCss).not.toMatch(/\.fh\.lg\.light \.lg-fields \.btn\.pri \{[^}]*background:/);   // 밝은 판도 같은 그라데이션(덮지 않음)
    expect(u13AppCss).toMatch(/\.u13\[data-u13="login"\] form\.g \.prim \{\n    height: 46px;\n    background: linear-gradient\(180deg, #26CE9A, #0E9E73\);/);
  });
  it('카드 안 배치 = 시안 s6 을 1440 에서 잰 값(부제 → 아이디 사이 등 · W120 · mai 00:55)', () => {
    expect(loginCss).toContain('.fh.lg[data-scale] form.lg-card { width: 440px; zoom: 1.3333; padding: 42px 40px 36px; }');
    expect(loginCss).toContain('.fh.lg[data-scale] form.lg-card .lg-fields:not(:has(> [data-login-err], > [data-login-note], > [data-pw-changed])) { margin-top: 27px; }');
    expect(loginCss).toContain('.fh.lg[data-scale] form.lg-card .lg-fields { gap: 26px; }');
    expect(loginCss).toContain('.fh.lg[data-scale] .lg-card { width: 480px; zoom: 1.2222; }');   // 불러오는 중 · 화면 오류 카드는 그대로
  });
  it('밝은 판 초점 규칙을 더해도 틀린 칸 빨간 테 규칙이 그 뒤', () => {
    expect(loginCss.indexOf('.fh.lg.light .lg-fields .inp[aria-invalid="true"]')).toBeGreaterThan(loginCss.indexOf('.fh.lg.light .lg-fields .inp:focus'));
    expect(loginCss.indexOf('.fh.lg .lg-fields .inp[aria-invalid="true"]')).toBeGreaterThan(loginCss.indexOf('.fh.lg .lg-fields .inp:focus'));
  });
});
