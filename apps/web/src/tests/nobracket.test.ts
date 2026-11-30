// 화면 글 규칙 C2(W147 · 12/01): 사용자에게 보이는 글에서 단추 이름을 [ ] 로 묶지 않는다(「[조종 시작]부터」 → 「조종 시작부터」).
// noguillemet.test.ts 와 같은 길: 원본(시험 밖)의 따옴표 글 · 틀 글 조각 · JSX 글을 TypeScript 로 갈라 훑고, 주석과 정규식은 빼고 본다.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { EN, EN_ACTION } from '../lang.en';

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*'], { eager: true, query: '?raw', import: 'default' });
const K = ts.SyntaxKind;
const TEXT = new Set([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail, K.JsxText]);
/** 대괄호 안이 낱말(한글 · 영문 · 띄어쓰기)뿐이고 한글 · 대문자 · 띄어쓰기가 든 것 = 이름을 묶은 괄호.
 *  CSS 속성 고르개([open] · [hidden] · [data-x])는 소문자뿐이라 걸리지 않는다 */
const BR = /\[(?=[^\]]*[가-힣A-Z ])[가-힣A-Za-z][가-힣A-Za-z ]*\]/;

function hits(): string[] {
  const out: string[] = [];
  for (const [file, src] of Object.entries(SRC)) {
    if (!BR.test(src)) continue;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const walk = (n: ts.Node) => {
      if (TEXT.has(n.kind)) { const t = n.getText(sf); if (BR.test(t)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${t}`); }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return out;
}

describe('화면 글에 [이름] 괄호 없음', () => {
  it('원본 화면 글(따옴표 · 틀 글 · JSX 글)', () => { expect(Object.keys(SRC).length).toBeGreaterThan(50); expect(hits()).toEqual([]); });
  it('영어 사전 열쇠 · 값', () => {
    const all = [...Object.entries(EN), ...Object.entries(EN_ACTION)].flat();
    expect(all.filter((s) => BR.test(s))).toEqual([]);
  });
});
