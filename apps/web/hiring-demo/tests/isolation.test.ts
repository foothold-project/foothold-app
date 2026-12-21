// 구조 격리 시험: 데모 소스가 운영 앱 코드 · 네트워크 · 로그인 상태에 닿는 길을 갖지 않는지 글자로 본다.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const src = readdirSync(join(root, 'src')).filter((f) => /\.(tsx?|css)$/.test(f)).map((f) => ({ f, text: readFileSync(join(root, 'src', f), 'utf8') }));
const code = src.filter((x) => !x.f.endsWith('.css'));
const imports = code.flatMap(({ f, text }) => [...text.matchAll(/(?:import|from)\s*['"]([^'"]+)['"]/g)].map((m) => ({ f, spec: m[1] })));

describe('데모 묶음은 운영 코드 경로를 들여오지 않는다', () => {
  it('운영 앱 src 에서는 CSS 만 가져온다', () => {
    const fromApp = imports.filter((i) => i.spec.startsWith('../../src/'));
    expect(fromApp.length).toBeGreaterThan(0);
    for (const i of fromApp) expect(i.spec, `${i.f}: ${i.spec}`).toMatch(/\.css$/);
  });
  it('계약 · 서버 · 다른 앱 폴더를 들여오지 않는다', () => {
    for (const i of imports) expect(i.spec, `${i.f}: ${i.spec}`).not.toMatch(/contracts|apps\/server|\/api|rtsock|session|phone|tunnel|localsim/);
  });
  it('바깥 패키지는 react 계열만 쓴다', () => {
    const pkgs = new Set(imports.filter((i) => !i.spec.startsWith('.')).map((i) => i.spec));
    expect([...pkgs].sort()).toEqual(['react', 'react-dom/client']);
  });
  it('네트워크 · 쿠키 · localStorage API 를 부르지 않는다', () => {
    for (const { f, text } of code) {
      expect(text, f).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource|sendBeacon|document\.cookie|localStorage|indexedDB|serviceWorker|postMessage/);
    }
  });
  it('주소는 공개 저장소(github.com)와 공개 데모 링크만 품는다', () => {
    const urls = code.flatMap(({ text }) => [...text.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => new URL(m[0]).host));
    expect(new Set(urls)).toEqual(new Set(['github.com', 'demo.foothold-project.dev']));
  });
  it('운영 주소 · 포트 · 사설 IP 를 품지 않는다', () => {
    for (const { f, text } of src) expect(text, f).not.toMatch(/(?<!https:\/\/demo\.)foothold-project\.dev|:8830|:8840|:18810|192\.168\.|10\.\d+\.\d+\.\d+|100\.\d+\.\d+\.\d+/);
  });
});

describe('브라우저 · 서버 정책', () => {
  it('HTML 은 connect-src none 과 form-action none 을 건다', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).toContain("worker-src 'none'");
  });
  it('미리보기 서버는 프록시 코드 없이 /api 와 업그레이드를 거절한다', () => {
    const serve = readFileSync(join(root, 'serve.mjs'), 'utf8');
    expect(serve).not.toMatch(/node:http['"];?[\s\S]*\brequest\s*\(|http-proxy|createProxy|fetch\(/);
    expect(serve).toContain("connect-src 'none'");
    expect(serve).toMatch(/startsWith\('\/api\/'\)/);
    expect(serve).toContain('403 Forbidden');
  });
  it('모든 화면에 「모의 기체 · 실제 로봇 미연결」 띠가 있다 (Shell 이 늘 그린다)', () => {
    const shell = readFileSync(join(root, 'src/shell.tsx'), 'utf8');
    expect(shell).toContain('모의 기체 · 실제 로봇 미연결');
    expect(shell).toMatch(/<MockBand \/>/);
  });
  it('정책 이름은 정본만 쓴다', () => {
    for (const { f, text } of code) expect(text, f).not.toMatch(/m20500/);
  });
});
