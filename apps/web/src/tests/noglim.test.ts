// 화면 글 규칙 C2(W151 · 12/01): 개발자 말 GLIM · Point-LIO · 3DGS · GPU 를 화면 글에 쓰지 않는다(「GLIM 후처리」 → 「지도 다듬기」 · 「Point-LIO」 → 「실시간 지도」 · 「(3DGS)」 → 「실사 표면」 만 · GPU 칸 뺌).
// noguillemet · nobracket 과 같은 길: 원본(시험 밖)의 따옴표 글 · 틀 글 조각 · JSX 글을 TypeScript 로 갈라 훑고, 주석과 정규식은 빼고 본다.
// 내부 코드 값('GLIM' · 'GLIM_FINAL_UNCONFIRMED' 처럼 대문자 · 밑줄뿐인 따옴표 글)은 화면 글이 아니라 뺀다. 다만 JSX 글과 JSX 속성(data-* · key 밖)은 그대로 화면에 나가므로 센다.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { EN, EN_ACTION } from '../lang.en';

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*'], { eager: true, query: '?raw', import: 'default' });
const K = ts.SyntaxKind;
const TEXT = new Set([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail, K.JsxText]);
const DEV = /GLIM|Point-LIO|3DGS|GPU/;
const CODE = /^[`'"}]?[A-Z0-9_]+[`'"${]*$/;   // 대문자 · 밑줄뿐 = 내부 코드 값

function shown(n: ts.Node, sf: ts.SourceFile): boolean {
  if (n.kind === K.JsxText) return true;
  const a = n.parent;
  if (a && a.kind === K.JsxAttribute) { const nm = (a as ts.JsxAttribute).name.getText(sf); return !/^(data-|key$|k$|className$|id$)/.test(nm); }
  return !CODE.test(n.getText(sf));
}

function hits(): string[] {
  const out: string[] = [];
  for (const [file, src] of Object.entries(SRC)) {
    if (!DEV.test(src)) continue;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const walk = (n: ts.Node) => {
      if (TEXT.has(n.kind)) { const t = n.getText(sf); if (DEV.test(t) && shown(n, sf)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${t}`); }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return out;
}

describe('화면 글에 개발자 말(GLIM · Point-LIO · 3DGS · GPU) 없음', () => {
  it('원본 화면 글(따옴표 · 틀 글 · JSX 글 · JSX 속성)', () => { expect(Object.keys(SRC).length).toBeGreaterThan(50); expect(hits()).toEqual([]); });
  it('영어 사전 열쇠 · 값', () => {
    const all = [...Object.entries(EN), ...Object.entries(EN_ACTION)].flat();
    expect(all.filter((s) => DEV.test(s))).toEqual([]);
  });
});
