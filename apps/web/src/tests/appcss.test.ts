import { describe, expect, it } from 'vitest';
import { en } from '../lang';

// 길별 쪼개기(11-29) 뒤에도 글 맵시 차례가 한 묶음이던 때와 같게: 화면 css 는 appcss.ts 가 그 차례로 앱 틀 css 에 싣는다.
// 화면 파일에 새 css 를 붙이면 appcss.ts 에도 그 자리에 넣어야 한다(나중 조각 css 는 앱 틀 css 뒤에 붙어 겹침 이김이 바뀜)
const src = import.meta.glob(['../**/*.{ts,tsx}', '!../tests/**'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const FIRST = ['frame.css', 'brand.css', 'shell.css', 'login.css'];   // 첫 묶음(main · session)
const LATE = ['screens/terrain3d.css', 'public-demo.css'];                                  // 원래도 3D 를 열 때 따로 받던 것

describe('appcss', () => {
  it('화면이 가져오는 css 는 모두 appcss.ts 에(첫 묶음 · 원래 따로 받던 것 빼고)', () => {
    const list = new Set([...src['../appcss.ts'].matchAll(/^import '(?:\.\/)?([^']+)';/gm)].map((m) => m[1]));
    const miss: string[] = [];
    for (const [f, t] of Object.entries(src)) {
      if (f === '../appcss.ts') continue;
      const dir = f.slice(3).split('/').slice(0, -1);
      for (const m of t.matchAll(/^import '([^']+\.css)';/gm)) {
        let p = m[1];
        if (p.startsWith('.')) { const parts = [...dir]; for (const x of p.split('/')) { if (x === '..') parts.pop(); else if (x !== '.') parts.push(x); } p = parts.join('/'); }
        if (!list.has(p) && !FIRST.includes(p) && !LATE.includes(p)) miss.push(`${f.slice(3)} → ${p}`);
      }
    }
    expect(miss).toEqual([]);
  });
  it('공개 데모 CSS는 전용 화면이 가져오며 전용 범위에만 적용된다', () => {
    const css = import.meta.glob('../public-demo.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(src['../PublicDemo.tsx']).toContain("import './public-demo.css';");
    expect(src['../appcss.ts']).not.toContain('public-demo.css');
    const selectors = css['../public-demo.css'].split('\n').filter((line) => line.trim()).map((line) => line.split('{', 1)[0].trim());
    expect(selectors.length).toBeGreaterThan(1);
    expect(selectors.every((selector) => selector.startsWith('.public-demo'))).toBe(true);
  });
  it('공개 데모 안내는 화면 번역 사전을 사용한다', () => {
    expect(en('공개 데모에서 로봇 연결과 조종은 제공하지 않습니다.')).toBe('Robot connection and control are unavailable in the public demo.');
    expect(en('데모 계정으로 로그인하세요')).toBe('Sign in with your demo account');
    expect(en('공개 시뮬 지형을 읽기 전용으로 볼 수 있습니다.')).toBe('View the public simulation terrain in read-only mode.');
  });
  it('App.tsx 가 appcss 를 맨 먼저 가져온다(css 차례가 그 줄 차례)', () => {
    expect(src['../App.tsx'].match(/^import .*$/m)?.[0]).toMatch(/^import '\.\/appcss';/);
  });
});
