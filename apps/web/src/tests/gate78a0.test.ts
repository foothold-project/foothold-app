// GATE 78a07f21 R04: 폰 세로(360 · 390)에서 SITTING 칩 「앉아 있음」 글 폭이 0px(상태 글부터 줄이는 규칙) · 영어 폰 기록 aria 「클립과 관절 재현 보기」 미번역
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import css from '../screens/u1.app.css?raw';
import drive from '../drive.tsx?raw';

describe('GATE 78a07f21', () => {
  it('R04: 앉아 있음 칩은 줄이지 않음(data-keep · flex:none) · 이름이 대신 줄어듦', () => {
    expect(drive).toContain("text: '앉아 있음', keep: true");
    expect(drive).toContain("data-keep={chipNow.keep ? '' : undefined}");
    expect(css).toContain('.u1d .u1-chip .u1-st[data-keep]{flex:none}');
    expect(css.indexOf('.u1-st[data-keep]{flex:none}')).toBeGreaterThan(css.indexOf('.u1d .u1-chip .u1-st{flex:1 1 0'));
  });
  it('폰 기록 aria 영어', () => { expect(en('클립과 관절 재현 보기')).toBe('View clip and joint replay'); });
  it('R04 (GATE d279366c): 세로에서 앉아 있으면 시뮬 표 · 배터리를 칩에서 빼고 틈 6px · 가로는 그대로', () => {
    const m = /@media \(orientation:portrait\)\{\n\.u1d \.u1-chip:has\(\.u1-st\[data-keep\]\)\{gap:6px!important\}\n\}/.exec(css);   // 여러 줄 꼴(phoneproto 의 portrait() 가 「\n}」 로 블록을 끊음)
    expect(m, 'portrait keep rule').not.toBeNull();
    // W36: 빼는 것은 화면에서만(읽기 프로그램 이름에는 남김) · 시뮬 표는 세로 내내 숨김 글 + 아이콘
    const p = /@media \(orientation:portrait\)\{\n\.u1d \.u1-chip \.tag\{position:absolute;[^\n]*clip:rect\(0 0 0 0\)[^\n]*\n[\s\S]*?\n\.u1d \.u1-chip:has\(\.u1-st\[data-keep\]\) \.bat\{[^\n]*position:absolute;[^\n]*clip:rect\(0 0 0 0\)\}\n\}/.exec(css);
    expect(p, 'portrait clip rules').not.toBeNull();
    expect(css).not.toMatch(/data-keep\]\) \.(tag|bat)[^{]*\{display:none\}/);
  });
});
