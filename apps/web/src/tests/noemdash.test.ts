// 화면 글에 em dash(—) 없음 (팀장 규칙 · 05:39 조정): 앱 원본(시험 제외)의 문자열 · 템플릿 · JSX 글과 영어 사전에 — 가 없어야 한다. 주석은 보지 않는다
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** 앱 원본 전부(시험 · 타입 선언 제외) */
const SRC = import.meta.glob(['../**/*.ts', '../**/*.tsx', '!../tests/**', '!../**/*.test.*', '!../**/*.d.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const TEXT = new Set([ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail, ts.SyntaxKind.JsxText]);

describe('화면 글에 — 없음', () => {
  it('앱 원본의 글(문자열 · 템플릿 · JSX)과 영어 사전에 em dash 가 없다', () => {
    const hits: string[] = [];
    expect(Object.keys(SRC).length).toBeGreaterThan(50);
    for (const [p, src] of Object.entries(SRC)) {
      if (!src.includes('—')) continue;
      const sf = ts.createSourceFile(p, src, ts.ScriptTarget.Latest, true, p.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const v = (n: ts.Node) => {
        if (TEXT.has(n.kind) && n.getText(sf).includes('—')) hits.push(`${p}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
        ts.forEachChild(n, v);
      };
      v(sf);
    }
    expect(hits).toEqual([]);
  });
});
