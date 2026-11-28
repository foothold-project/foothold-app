// 영어판 규칙 순서(reviewer · Codex 4 차): 화면 원본의 한글 글(틀 글은 보기 값으로 채움)을 모든 규칙에 대 보고,
// 둘 이상이 맞으면서 결과가 다르면 실패한다. 먼저 맞는 규칙이 쓰이므로, 구체 규칙이 일반 규칙에 가려지는 일을 막는다.
// 결과가 달라도 의도한 겹침(뒤 규칙이 넓은 뒷받침)은 BROAD 에 그 규칙 글로 적는다.
import { describe, expect, it } from 'vitest';
import { EN, EN_RULES } from '../lang.en';
import SAFE from './langsafe.fixture.json';
import GEN from './langgen.fixture.json';
import TWO from './lang2.fixture.json';

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*', '!../lang.en.ts', '!../lang.tsx'], { eager: true, query: '?raw', import: 'default' });
const SAMPLES = ['3', 'K-01', '박OO'];

/** 화면 원본의 한글 글 후보: 따옴표 글 · 틀 글(보기 값으로 채움) · JSX 글 */
function texts(): Set<string> {
  const out = new Set<string>();
  const add = (t: string) => { const k = t.trim(); if (k && /[가-힣]/.test(k)) out.add(k); };
  for (const src of Object.values(SRC)) {
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, ' ').split('\n').map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');
    for (const m of clean.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) add((m[1] ?? m[2]).replace(/\\'/g, "'"));
    for (const m of clean.matchAll(/`((?:[^`\\]|\\.)*)`/g)) for (const v of SAMPLES) add(m[1].replace(/\$\{[^}]*\}/g, v));
    for (const m of clean.matchAll(/>([^<>{}]*[가-힣][^<>{}]*)(?=[<{])/g)) add(m[1]);
  }
  for (const k of [...SAFE.ex, ...GEN.ex, ...TWO.ex]) add(k);   // 하위 훑기가 원본에서 펼친 완성 글 보기
  return out;
}

const ko = (o: string) => (o.match(/[가-힣]/g) ?? []).length;
const norm = (o: string) => o.replace(/\s+/g, ' ').trim();
/** 둘 이상 맞는 글: shadow = 앞 규칙이 뒤 규칙보다 한글을 더 남김(구체 규칙이 가려짐) · wording = 둘 다 영어로 다 바뀌었는데 말이 다름(같은 뜻 다른 낱말) */
export function overlaps() {
  const rules = EN_RULES.slice(0, -1);   // 마지막 JOIN 은 모두 받는 뒷받침이라 뺀다
  const shadow: string[] = [], wording: string[] = [];
  for (const t of texts()) {
    if (EN[t] != null) continue;   // 사전이 먼저
    const hits: [number, string][] = [];
    rules.forEach(([re, f], i) => { re.lastIndex = 0; const m = re.exec(t); if (m) { let o: string | null = null; try { o = f(m); } catch { o = '!throw'; } if (o != null) hits.push([i, o]); } });
    if (hits.length < 2) continue;
    const [i0, o0] = hits[0];
    const best = Math.min(...hits.map(([, o]) => ko(o)));
    if (ko(o0) > best) { shadow.push(`${t}\t#${i0} → ${hits.find(([, o]) => ko(o) === best)![1]}\t(지금 ${o0})`); continue; }
    const fine = hits.filter(([i, o]) => ko(o) === ko(o0) && norm(o).toLowerCase() !== norm(o0).toLowerCase() && !BROAD.has(EN_RULES[i][0].source));
    if (fine.length) wording.push(`${t}\t${o0} | ${fine.map(([, o]) => o).join(' | ')}\t${[hits[0], ...fine].map(([i]) => EN_RULES[i][0].source).join('  ||  ')}`);
  }
  return { shadow, wording };
}

/** 의도한 넓은 뒷받침 규칙: 구체 규칙이 먼저 맞고, 이 규칙은 구체 규칙이 없는 글만 받는다(결과 말이 달라도 됨) */
const BROAD = new Set<string>([
  String.raw`^시나리오 ([^·]+?)(?: · 지점 (\d+)\/(\d+))?$`,   // 시나리오 이름(「시나리오 3」 수 규칙이 먼저)
  String.raw`^([\d.,]+) (억|만)( 점)?$`,   // 점 수 · 큰 수(짧은 「300M」 규칙이 먼저)
  String.raw`^(\d+)번 지점 (.+)$`,   // 번호 지점 + 아무 글(지우기 · 편집 · 할 일 규칙이 먼저)
  String.raw`^(.+)와 (.+) 비교$`,   // 지도 판 비교(「빈 지도와 …」 가 먼저)
  String.raw`^(.+) 할 일$`,   // 이름 + 할 일 목록 aria(「3번 지점 할 일」 규칙이 먼저)
]);

describe('영어판 규칙 순서', () => {
  it('앞 규칙이 뒤 규칙보다 한글을 더 남기면 실패(구체 규칙이 일반 규칙에 가려짐)', () => { expect(overlaps().shadow).toEqual([]); });
  it('둘 다 영어로 바뀌는데 결과가 다르면 실패(같은 뜻 다른 낱말 · 의도한 겹침만 허용)', () => {
    expect(overlaps().wording).toEqual([]);
  });
});
