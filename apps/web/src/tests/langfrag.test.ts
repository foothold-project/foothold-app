// 영어 화면 조각 글 전수(Codex 재검증 06:51 「· 지도 모름」 · 「외 N」): JSX 에서 식과 붙어 따로 그려지는 한국어 글 마디가 영어 사전 · 규칙에 없으면 영어 화면에 한글이 남는다.
// 한 줄 JSX 만 본다(여러 줄 글 · 템플릿 글 안은 이 시험 밖). 주석 줄은 뺌.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { foldPeekParts } from '../screens/u4/railgroup';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'tests' || f === 'proto' ? [] : walk(p)) : p.endsWith('.tsx') ? [p] : []; });
const root = join(__dirname, '..');

describe('영어 화면 조각 글', () => {
  it('조건 조각 · 식 옆 글 마디가 모두 영어로 바뀐다', () => {
    const miss: string[] = [];
    for (const f of walk(root)) {
      readFileSync(f, 'utf8').split('\n').forEach((raw, i) => {
        const t = raw.trim(); if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
        const l = raw.replace(/\/\*.*?\*\//g, '').replace(/\/\*.*$/, '');
        const at = `${f.slice(root.length + 1)}:${i + 1}`;
        for (const m of l.matchAll(/(?<!\$)\{[^{}`]*?\?\s*'([^']*[가-힣][^']*)'\s*:\s*''\s*\}|(?<!\$)\{[^{}`]*?\?\s*''\s*:\s*'([^']*[가-힣][^']*)'\s*\}/g)) {
          const s = m[1] ?? m[2]; if (en(s) == null) miss.push(`${at} ${JSON.stringify(s)}`);
        }
        if (!l.includes('`')) for (const m of l.matchAll(/[>}]([^<>{}`'"=;]*[가-힣][^<>{}`'"=;]*)(?=[{<])/g)) {
          const s = m[1]; if (!s.trim() || /[()&|?:]/.test(s)) continue;
          if (en(s) == null) miss.push(`${at} ${JSON.stringify(s)}`);
        }
      });
    }
    expect(miss).toEqual([]);
  });
  it('06:51 표본 두 곳', () => {
    expect(en('방향 -90° · 지도 모름')).toBe('Heading -90° · map unknown');
    const [who, more] = foldPeekParts(['K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07', 'K-08']);
    expect(who).toBe('K-02 · K-03 · K-04');
    expect(en(more)).toBe(' +4');
    expect(foldPeekParts(['K-02'])).toEqual(['K-02', '']);
  });
});
