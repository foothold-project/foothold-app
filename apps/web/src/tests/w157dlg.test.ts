// W157 · 흐름 시험 열째 판(FLOW-TEST-1201-run10 「남는 점」 4): 폰 걷기 모드 확인 칸이 반투명 유리라 뒤의 호박색 끊김 띠가 칸 위쪽으로 비침(어둠 · 밝음).
// 폰 대화 칸 여섯(고르기 · 스캔 시작 · ScanNextDlg · 걷기 모드 · 다시 시작 · 시나리오 일시정지 dv-ask) = 모두 g dk dlg, 바탕은 PC 대화 칸(.dv-ask)의 불투명 var(--panel).
// CSS 는 규칙을 읽는 시험(jsdom 은 겹침 · 비침을 그리지 않음).
import { describe, expect, it } from 'vitest';
import u1AppCss from '../screens/u1.app.css?raw';
import uiCss from '../proto/ui.pv.css?raw';
import lightCss from '../proto/light.pv.css?raw';
import driveCss from '../drive.css?raw';
import driveSrc from '../drive.tsx?raw';
import scanEntrySrc from '../screens/scanentry.tsx?raw';
import phoneScanSrc from '../screens/phonescan.tsx?raw';

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** 선택자 목록에 sel 이 든 규칙의 몸(첫 하나) */
const body = (css: string, sel: string) => {
  for (const m of strip(css).matchAll(/([^{}]+)\{([^}]*)\}/g)) if (m[1].split(',').map((s) => s.trim()).includes(sel)) return m[2];
  return '';
};
const prop = (b: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]+)`).exec(b)?.[1]?.trim() ?? '';
/** 바탕 값에 반투명 색(rgba · 알파 < 1)이 있는가 */
const seeThrough = (v: string) => [...v.matchAll(/rgba\([^)]*,\s*([\d.]+)\)/g)].some((m) => Number(m[1]) < 1);

describe('W157 폰 대화 칸 바탕 = 뒤가 비치지 않음', () => {
  it('옛 유리(.proto .g.dk · .proto.light .g.dk)는 반투명이라 대화 칸만 따로 덮음', () => {
    expect(seeThrough(prop(body(uiCss, '.proto .g.dk'), 'background'))).toBe(true);
    expect(seeThrough(prop(body(lightCss, '.proto.light .g.dk'), 'background'))).toBe(true);
  });

  it('어둠 · 밝음 대화 칸(.g.dk.dlg) 바탕 = PC 대화 칸 .dv-ask 의 불투명 var(--panel) · 옛 유리보다 앞섬', () => {
    const pc = prop(body(driveCss, '.dv-ask'), 'background');
    expect(pc).toBe('var(--panel)');
    const dark = prop(body(u1AppCss, '.proto .g.dk.dlg'), 'background'), light = prop(body(u1AppCss, '.proto.light .g.dk.dlg'), 'background');
    expect(dark).toBe(pc);
    expect(light).toBe(pc);
    expect(seeThrough(dark) || seeThrough(light)).toBe(false);
  });

  it('dv-ask 가 어둠 판이면 글은 어둠 유리 흰 글: .proto.u1d .dlg.dv-ask 가 글 색(var(--ink) 검정)을 덮지 않음', () => {
    expect(prop(body(u1AppCss, '.proto.u1d .dlg.dv-ask'), 'color')).toBe('');
  });

  it('여섯 칸 모두 class g dk dlg(시나리오 일시정지 dv-ask 포함 · 옛 g dlg dv-ask 없음)', () => {
    expect(driveSrc).toContain('className="g dk dlg dv-ask"');
    expect(driveSrc).not.toContain('className="g dlg dv-ask"');
    expect(driveSrc.match(/className="g dk dlg"/g)).toHaveLength(2);   // 걷기 모드 · 다시 시작
    expect(scanEntrySrc.match(/className="g dk dlg"/g)).toHaveLength(3);   // ScanNextDlg · 고르기 · 스캔 시작
    expect(phoneScanSrc.match(/className="g dk dlg"/g)).toHaveLength(1);   // 스캔 시작(겹)
  });
});
