// @vitest-environment node
// 실패 54: 설정 u9 안의 옛 칸(Settings 「저장」 · 이 기기 알림 「알림 켜기」)은 frame .btn 을 쓰는데 .proto .btn(시안 아이콘 단추: 세로 · 10.5px)이 덮어
// 테두리 없는 작은 글처럼 보였다 → u9 안에서는 시안 .btns · .btnp 와 같은 값(어둠 = pc.pv.css · 밝음 = light.pv.css)
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(__dirname, '../screens/settingsu9.app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const find = (part, light) => rules.filter((r) => r.sel.split(',').some((s) => s.includes(part) && s.includes('.light') === light && !s.includes('.pri'))).map((r) => r.body).join(';');
const findPri = (part, light) => rules.filter((r) => r.sel.split(',').some((s) => s.includes(part) && s.includes('.pri') && s.includes('.light') === light)).map((r) => r.body).join(';');

describe('[54] 설정 u9 옛 칸 단추 = 시안 단추 결', () => {
  for (const part of ['.u9-legacy .btn', '.fh-push-settings .btn']) {
    it(`${part}: 가로 · 높이 40 · 테두리 · 둥근 14`, () => {
      const b = find(part, false);
      expect(b).toMatch(/flex-direction:row/); expect(b).toMatch(/height:40px/); expect(b).toMatch(/border:1px solid rgba\(255,255,255,\.12\)/); expect(b).toMatch(/border-radius:14px/); expect(b).toMatch(/font-size:13\.5px/);
      expect(find(part, true)).toMatch(/border-color:#DCE0DE/);
    });
  }
  it('옛 칸 주 단추(.btn.pri 「저장」) = .btnp 색(어둠 #00c389 · 밝음 #18A07E)', () => {
    expect(findPri('.u9-legacy .btn', false)).toMatch(/background:#00c389/);
    expect(findPri('.u9-legacy .btn', true)).toMatch(/background:#18A07E/);
  });
});
