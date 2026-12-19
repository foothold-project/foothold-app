// 글꼴 · 맵시는 로컬 번들만(11-28 결정 1 · 11-29): 앱 css 어디에도 바깥 주소(@import · url(http…))가 없다
import { describe, expect, it } from 'vitest';

const CSS = import.meta.glob<string>('../**/*.css', { query: '?raw', import: 'default', eager: true });
describe('바깥 글꼴 요청 0', () => {
  it('css 에 http(s) 주소 없음', () => {
    expect(Object.keys(CSS).length).toBeGreaterThan(10);
    const bad = Object.entries(CSS).filter(([, s]) => /@import\s+(url\()?['"]?https?:|url\(\s*['"]?https?:/i.test(s)).map(([k]) => k);
    expect(bad).toEqual([]);
  });
  it('시안이 쓰는 한글 굵기(400 · 500 · 700 · 900)를 로컬 @font-face 로', () => {
    const shell = CSS['../shell.css'];
    for (const w of [400, 500, 700, 900]) expect(shell).toContain(`noto-sans-kr-korean-${w}-normal.woff2`);
  });
});
