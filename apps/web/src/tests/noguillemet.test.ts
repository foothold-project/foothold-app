// 화면 글 규칙 C2(W143 · 12/01): 사용자에게 보이는 글에 « » 괄호를 쓰지 않는다(이름 · 단추 이름을 묶던 괄호).
// 원본(시험 밖)의 따옴표 글 · 틀 글 조각 · JSX 글을 TypeScript 로 갈라 훑는다. 주석은 화면에 나가지 않으므로 빼고 본다.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { EN, EN_ACTION } from '../lang.en';

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*'], { eager: true, query: '?raw', import: 'default' });
const K = ts.SyntaxKind;
const TEXT = new Set([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail, K.JsxText]);

/** 파일:줄 글 — 따옴표 글 · 틀 글 · JSX 글 가운데 « 나 » 가 든 것 */
function hits(): string[] {
  const out: string[] = [];
  for (const [file, src] of Object.entries(SRC)) {
    if (!/[«»]/.test(src)) continue;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const walk = (n: ts.Node) => {
      if (TEXT.has(n.kind)) { const t = n.getText(sf); if (/[«»]/.test(t)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${t}`); }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return out;
}

describe('화면 글에 « » 없음', () => {
  it('원본 화면 글(따옴표 · 틀 글 · JSX 글)', () => { expect(Object.keys(SRC).length).toBeGreaterThan(50); expect(hits()).toEqual([]); });
  it('영어 사전 열쇠 · 값', () => {
    const all = [...Object.entries(EN), ...Object.entries(EN_ACTION)].flat();
    expect(all.filter((s) => /[«»]/.test(s))).toEqual([]);
  });
});
