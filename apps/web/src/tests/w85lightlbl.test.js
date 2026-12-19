// @vitest-environment node
// W85 가로 폰 조종 밝은 판: 동작 이름(앉기 … 인사 · 순정 확인 전)은 영상 위에 바로 놓인다. 진한 글에 그림자를 없애면 어두운 영상 위에서 안 읽혔다(W83 drive-932-ko-light)
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(__dirname, '../screens/u1.app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const decl = (sel) => { const m = css.match(new RegExp(`(?:^|\\})\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`)); return m ? m[1] : null; };

it('밝은 판 동작 이름 = 진한 글 + 흰 테(그림자 none 아님) · 흐림은 동그라미만 .42 · 글은 --mu 로 덜 진하게', () => {
  const on = decl('.proto.light.u1d .act button');
  expect(on).toMatch(/color:var\(--ink\)/);
  expect(on).toMatch(/text-shadow:0 0 1px #fff/);
  expect(on).not.toMatch(/text-shadow:none/);
  expect(decl('.proto.light.u1d .act button.na')).toMatch(/opacity:1;filter:none;color:var\(--mu\)/);
  expect(decl('.proto.light.u1d .act button.na span')).toMatch(/opacity:\.42/);
  expect(decl('.proto.light.u1d .act button.na em')).toMatch(/opacity:1/);
  // 어두운 판 값(시안 .act div: 흰 글 + 검은 그림자)은 그대로
  expect(decl('.u1d .act button')).toMatch(/color:#fff;[^}]*text-shadow:0 1px 3px rgba\(0,0,0,\.6\)/);
});
