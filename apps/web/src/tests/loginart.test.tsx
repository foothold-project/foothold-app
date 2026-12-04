// W64 생성 그림(app-gen-claude 11/29 · ART-PLAN-1129): 로그인 바탕 테마별 한 장 · 빈 화면 그림 7 종 테마별 · 영어 글.
// 그림 파일이 public/art 에 실제로 있고, 테마마다 맞는 파일 이름을 고르는지 본다.
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmptyArt, emptyArtSrc, loginArtSrc, loginArtUrl, type ArtKind } from '../emptyart';
import { en } from '../lang';
import { Root } from '../session';
import { setThemePref } from '../theme';
import '../App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const PUB = path.resolve(__dirname, '../../public');
const KINDS: ArtKind[] = ['alerts', 'archive', 'map', 'mission', 'records', 'robot', 'schedule'];
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); localStorage.clear(); setThemePref('dark'); vi.unstubAllGlobals(); });

describe('그림 파일 고르기', () => {
  it('빈 화면 7 종 x 밝음 · 어둠 = /art/empty/<종>_<테마>.webp, 파일이 실제로 있음(웹 크기 · 80 KB 아래)', () => {
    for (const k of KINDS) for (const t of ['light', 'dark'] as const) {
      expect(emptyArtSrc(k, t)).toBe(`/art/empty/${k}_${t}.webp`);
      const f = path.join(PUB, emptyArtSrc(k, t));
      expect(fs.existsSync(f), f).toBe(true);
      expect(fs.statSync(f).size).toBeLessThan(80_000);
    }
  });
  it('로그인(W110 · 팀장 21:32) = 어둠 점토 공장 · 밝음 점토 지형, PC 와 폰 같음 · 파일이 실제로 있고 웹 크기(500 KB 안팎 아래)', () => {
    expect(loginArtSrc('pc', 'dark')).toBe('/art/login/pc_plant_dark.webp');
    expect(loginArtSrc('pc', 'light')).toBe('/art/login/pc_terrain_light.webp');
    expect(loginArtSrc('phone', 'dark')).toBe('/art/login/phone_plant_dark_land.webp');
    expect(loginArtSrc('phone', 'light')).toBe('/art/login/phone_terrain_light_land.webp');
    for (const p of ['pc', 'phone'] as const) for (const t of ['light', 'dark'] as const) {
      const f = path.join(PUB, loginArtSrc(p, t));
      expect(fs.existsSync(f), f).toBe(true);
      expect(fs.statSync(f).size).toBeLessThan(500_000);
    }
    // 더 안 쓰는 어두운 지형 그림은 지웠다(공장으로 바뀜)
    for (const f of ['pc_terrain_dark.webp', 'phone_terrain_dark_land.webp']) expect(fs.existsSync(path.join(PUB, 'art/login', f))).toBe(false);
  });
  it('CSS 변수에 넣는 로그인 그림은 문서 주소 기준 절대 주소(빌드 base ./ 에서 /assets/art 로 풀려 404 나던 것 · 12:44)', () => {
    for (const p of ['pc', 'phone'] as const) for (const t of ['light', 'dark'] as const) {
      const u = loginArtUrl(p, t);
      expect(u).toMatch(/^https?:\/\//);
      expect(new URL(u).pathname).toBe(new URL(loginArtSrc(p, t), document.baseURI).pathname);
      expect(new URL(u).pathname).not.toContain('/assets/');
    }
    // 빌드와 같은 상대 base 를 흉내: './art/...' 도 문서 자리 기준으로 풀린다
    expect(new URL('./art/login/pc_terrain_dark.webp', 'http://h/app/index.html').href).toBe('http://h/app/art/login/pc_terrain_dark.webp');
  });
  it('EmptyArt 는 화면 테마를 따라 _dark · _light 하나만 받고, 꾸밈이라 읽기 도구에서 숨김', () => {
    box = document.createElement('div'); document.body.append(box);
    setThemePref('dark');
    act(() => { root = createRoot(box); root.render(<EmptyArt kind="mission" />); });
    let img = box.querySelector('img')!;
    expect([img.getAttribute('src'), img.getAttribute('alt'), img.getAttribute('aria-hidden'), img.getAttribute('width'), img.getAttribute('height')]).toEqual(['/art/empty/mission_dark.webp', '', 'true', '240', '160']);
    act(() => setThemePref('light'));
    img = box.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/art/empty/mission_light.webp');
    expect(box.querySelectorAll('img')).toHaveLength(1);
  });
});

describe('로그인 바탕(PC)', () => {
  const open = async (theme: 'dark' | 'light') => {
    setThemePref(theme);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.', detail: {} } }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('innerWidth', 1440); vi.stubGlobal('innerHeight', 900);
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    return box.querySelector<HTMLElement>('.fh.lg[data-scale]')!;
  };
  it('어둠 = pc_plant_dark 그림(점토 공장)', async () => {
    const lg = await open('dark');
    expect(lg.style.getPropertyValue('--lg-image')).toBe(`url(${new URL('/art/login/pc_plant_dark.webp', document.baseURI).href})`);
    expect(lg.classList.contains('light')).toBe(false);
  });
  it('밝음 = pc_terrain_light 그림 · 단추 글에 「…」 없음', async () => {
    const lg = await open('light');
    expect(lg.style.getPropertyValue('--lg-image')).toBe(`url(${new URL('/art/login/pc_terrain_light.webp', document.baseURI).href})`);
    expect(lg.classList.contains('light')).toBe(true);
    expect(lg.querySelector('button[type="submit"]')!.textContent).toBe('로그인');
  });
  it('폰 불러오는 중(무대 없음)도 폰 로그인과 같은 phone_*_land 그림(W117 · 유리 카드 뒤가 빈 그러데이션이 아니게)', async () => {
    setThemePref('dark');
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    const lg = box.querySelector<HTMLElement>('.fh.lg:not([data-scale])')!;
    expect(lg.querySelector('.lg-card[data-wait]')).not.toBeNull();
    expect(lg.style.getPropertyValue('--lg-image')).toBe(`url(${new URL('/art/login/phone_plant_dark_land.webp', document.baseURI).href})`);
  });
});

describe('영어 글(W64 에서 바꾼 빈 화면 · 로그인 단추)', () => {
  it('짧은 한국어 글마다 자연스러운 영어', () => {
    expect([
      '임무가 없습니다', '새 임무를 눌러 만드세요', '빈 곳을 누르거나 임무를 끌어 놓아 일정 넣기', '임무를 실행하거나 알림이 생기면 여기에 시간 순서로 남습니다.', '폰에 뜬 QR 을 로봇 카메라에 보여 주세요', '폰에 뜬 QR 을 로봇 앞 카메라에 보여 주면 연결됩니다. 연결하면 여기에 보입니다.',
      '실기를 연결하거나 시뮬을 띄우면 여기에 보입니다', '연결 코드로 실기를 등록하거나 총괄에게 담당을 요청하세요', '로그인 중', '바꾸는 중',
      '알림이 없습니다.', '휴지통이 비었습니다.', '보관한 로봇이 없습니다.',
    ].map((k) => en(k))).toEqual([
      'No missions yet', 'Press New mission to make one', 'Tap an empty slot or drop a mission to schedule', 'Missions you run and alerts that occur appear here in time order.', 'Show the QR on your phone to the robot camera', 'Show the QR on your phone to the robot front camera to connect. Connected robots show up here.',
      'Connect a robot or start a sim to see it here', 'Pair a robot with a code, or ask an Admin to assign one', 'Logging in', 'Changing',
      'No alerts.', 'The trash is empty.', 'No archived robots.',
    ]);
  });
});
