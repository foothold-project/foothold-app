// W175 팀장 승인 시안 반영(APPROVED-SIAN-1201 8 · 10 · 13 줄).
// 8: 폰 가로 로봇 연결 2 번 그림 새 판 = proposal-1130/img/s12_connect.html (30 cm 띠 없음 · 폰이 다가옴 · 빛줄이 QR 을 위에서 아래로 · 앱 라이팅 로봇 · 눈 자리 129.1,22.7)
// 13: 스플래시 = 공식 로고만 · 어둠 #0b0e11 / 밝음 #edefea (시안 index.html .pv .bgc · s4_logo_*.svg = 공식 lockup-primary)
// jsdom 은 SMIL 을 돌리지 않고 배치를 재지 않는다: DOM · 값 · css 글만 본다(브라우저 미확인)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { PhonePairOffer } from '../screens/phone-offer';
import css from '../screens/phone-offer.css?raw';
import html from '../../index.html?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const draw = async () => {
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'o', code: 'q'.repeat(24), expires_at: inMin(5) });
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({ offer_id: 'o', state: 'WAITING', expires_at: inMin(5), robot_serial: null, pairing_id: null, robot_id: null });
  vi.spyOn(api, 'settings').mockResolvedValue({ networks: [] } as never);
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
  await act(async () => root!.render(<PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />));
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
  return box.querySelector<HTMLElement>('[data-pair="waiting"] .howto')!;
};
const reduce = (on: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }));

describe('W175 · 8 로봇 연결 2 번 그림 새 판(s12_connect)', () => {
  it('30 cm 띠 · 옛 SVG 폰 · 평면 사진 없음 · 시안 svg 한 장(236 × 98)', async () => {
    const h = await draw();
    expect(h.textContent).not.toContain('30 cm');
    expect(h.querySelector('.beam')).toBeNull();
    expect(h.querySelector('.bot')).toBeNull();
    const s = h.querySelector('svg.s[data-pair-art]')!;
    expect(s.getAttribute('viewBox')).toBe('0 0 236 98');
  });
  it('앱 라이팅 로봇 그림(public/art/pair) · 시안 자리 126,12.25 · 101 × 73.5', async () => {
    const im = (await draw()).querySelector('svg.s image')!;
    expect(im.getAttribute('href')).toMatch(/art\/pair\/go2_app\.webp$/);
    expect([im.getAttribute('x'), im.getAttribute('y'), im.getAttribute('width'), im.getAttribute('height')]).toEqual(['126', '12.25', '101', '73.5']);
    const fs = await import(/* @vite-ignore */ 'node:fs' as string) as { statSync: (p: string) => { size: number } };
    expect(fs.statSync(`${process.cwd()}/public/art/pair/go2_app.webp`).size).toBeLessThan(60_000);   // 시험은 apps/web 에서 돈다
  });
  it('폰이 로봇 쪽으로 다가감 · 빛줄이 QR 을 위(30)에서 아래(54)로 · 눈 자리 = 빛 출발점(129.1,22.7)', async () => {
    const s = (await draw()).querySelector('svg.s')!;
    const move = s.querySelector('g[data-art-phone] animateTransform')!;
    expect(move.getAttribute('values')).toBe('0 0;12 0;12 0;0 0');
    const line = s.querySelector('line[data-art-scan]')!;
    expect(line.querySelector('animate[attributeName="y1"]')!.getAttribute('values')).toBe('30;30;54;54');
    expect(line.querySelector('animate[attributeName="y2"]')!.getAttribute('values')).toBe('30;30;54;54');
    const eye = s.querySelector('circle[data-art-eye]')!;
    expect([eye.getAttribute('cx'), eye.getAttribute('cy')]).toEqual(['129.1', '22.7']);
    expect(s.querySelector('polygon[data-art-fan]')!.getAttribute('points')!.startsWith('129.1,22.7')).toBe(true);
  });
  it('움직임 줄이기 = 멈춘 한 장(빛줄이 QR 가운데에 닿은 때)', async () => {
    reduce(true);
    const pause = vi.fn(), at = vi.fn();
    Object.assign(SVGSVGElement.prototype, { pauseAnimations: pause, setCurrentTime: at });
    await draw();
    expect(pause).toHaveBeenCalled();
    expect(at).toHaveBeenCalledWith(1.9);
    delete (SVGSVGElement.prototype as Partial<SVGSVGElement>).pauseAnimations;
    delete (SVGSVGElement.prototype as Partial<SVGSVGElement>).setCurrentTime;
  });
  it('칸 값 = 시안 .cbox(#161b21) · 밝은 판 따로 · 기다림 글 자리 = 시안 .wait(246,28)', () => {
    expect(css).toMatch(/\.u2 \.howto\.u2-connect-art\{[^}]*background:#161b21/);
    expect(css).toMatch(/\.proto\.pv\.u2\.light \.u2-connect-art\{/);
    expect(css).toMatch(/\.u2 \.howto\.u2-connect-art \.wait\{[^}]*left:246px;[^}]*top:28px/);
  });
});

describe('W175 · 13 스플래시(공식 로고)', () => {
  const doc = () => new DOMParser().parseFromString(html, 'text/html');
  it('index.html 첫 그림 = 공식 lockup-primary 어둠 · 밝음 · 글 없음 · 누름 막지 않음', () => {
    const sp = doc().querySelector('#fh-splash')!;
    expect(sp).not.toBeNull();
    const logo = sp.querySelector('img')!;
    expect(sp.querySelectorAll('img')).toHaveLength(1);
    expect([logo.getAttribute('src'), logo.dataset.light]).toEqual([
      './brand/assets/logo/v1/foothold-lockup-primary-dark.svg', './brand/assets/logo/v1/foothold-lockup-primary-light.svg']);
    expect(sp.textContent!.trim()).toBe('');
    expect(sp.getAttribute('aria-hidden')).toBe('true');
    expect(html).toMatch(/#fh-splash\{[^}]*pointer-events:none/);
    expect(html).toMatch(/#fh-splash\{[^}]*background:#0b0e11/);
    expect(html).toMatch(/#fh-splash\[data-t="light"\]\{[^}]*background:#edefea/);
    expect(html).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[^@]*#fh-splash/);
  });
  it('바탕 = 이 기기에 고른 화면 밝기(fh.theme · 기본 어둠) · 첫 화면 준비 신호까지 유지', () => {
    const run = (pref: string | null, sysLight = false) => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: sysLight && q.includes('light') }));
      if (pref) localStorage.setItem('fh.theme', pref); else localStorage.removeItem('fh.theme');
      const d = doc(), sp = d.querySelector('#fh-splash')!;
      document.body.append(sp);
      const code = [...d.querySelectorAll('script:not([src])')].map((s) => s.textContent).join('\n');
      new Function(code)();
      const t = sp.getAttribute('data-t');
      sp.dispatchEvent(new Event('animationend'));
      const held = sp.isConnected;
      sp.remove();
      return [t, held];
    };
    expect(run(null)).toEqual(['dark', true]);
    expect(run('light')).toEqual(['light', true]);
    expect(run('system', true)).toEqual(['light', true]);
    expect(run('system', false)).toEqual(['dark', true]);
    localStorage.removeItem('fh.theme');
  });
});
