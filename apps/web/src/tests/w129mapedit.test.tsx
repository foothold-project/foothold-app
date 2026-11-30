// W129 (팀장 02:5x 미리보기 사진): 지도 탭 「이름 · 메모 고치기」 창이 투명해 뒤 목록 글과 겹쳐 보임.
// 원인: 창이 .pane 을 그대로 써서 어둠 판 바탕이 rgba(255,255,255,.06→.03) 유리(거의 투명) · 가림막 .45 만으로는 뒤 글이 비침.
// 같은 원인: 지도 편집 「저장 확인」 칸([data-save-pane] · 지도 위에 뜬 .pane). 둘 다 불투명 판(어둠 #12171C = frame.css --panel · 밝음 #FFFFFF = light.pv.css .pane).
// 동작(저장 · 취소 · Esc · 가림막)은 그대로인지 같이 본다. 실제 계산된 alpha 는 브라우저 사진 틀에서 잰다(jsdom 은 겹친 규칙 · var 를 풀지 못함).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapVersion } from '../../../contracts/ts';
import { api } from '../api';
import { MetaSheet } from '../screens/u7/vermeta';
import u7css from '../screens/u7/u7.css?raw';
import mapedit from '../screens/mapedit.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const V: MapVersion = { id: 'v2', floor_id: 'f1', number: 2, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: 'a1', created_at: '2026-10-20T05:00:00Z', label: '옛 이름' } as MapVersion;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
function sheet() {
  const close = vi.fn(), saved = vi.fn();
  box = document.createElement('div'); box.className = 'proto u7'; document.body.append(box);
  root = createRoot(box); act(() => root!.render(<MetaSheet v={V} where="본동 · 1층 · v2" close={close} saved={saved} />));
  return { close, saved };
}
/** 한 선택자의 규칙 몸통(여러 선택자 묶음 안에 있어도) */
const rule = (css: string, sel: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter((r) => r.split('{')[0].split(',').map((x) => x.trim()).includes(sel)).map((r) => r.split('{')[1] ?? '');
const solid = (body: string[]) => body.some((b) => /background(-color)?:\s*#[0-9A-Fa-f]{6}\b/.test(b));

describe('W129 이름 · 메모 고치기 창 불투명', () => {
  it('어둠 판: 창 표면이 불투명 판(#RRGGBB · alpha 1) · 유리 .pane 바탕을 덮음', () => {
    const b = rule(u7css, '.proto .pane.u7-meta');
    expect(solid(b), b.join('|')).toBe(true);
    expect(b.join('')).toContain('#12171C');   // frame.css .fh --panel(어둠) 값 그대로
  });
  it('밝은 판: 창 표면 #FFFFFF(light.pv.css .pane 값) · 어둠 규칙보다 셈', () => {
    const b = rule(u7css, '.proto.light .pane.u7-meta');
    expect(b.join('')).toContain('#FFFFFF');
  });
  it('가림막: 창은 가림막(.u7-meta-scrim) 안 · 가림막 규칙은 어둠 · 밝음 둘 다', () => {
    sheet();
    expect($('[data-meta-scrim] > [data-meta-sheet]')).not.toBeNull();
    expect(rule(u7css, '.u7 .u7-meta-scrim').join('')).toMatch(/inset:0/);
    expect(rule(u7css, '.proto.light .u7 .u7-meta-scrim').join('')).toMatch(/background:/);
  });
  it('취소 → close 한 번 · 요청 없음', async () => {
    const send = vi.spyOn(api, 'versionMeta');
    const { close } = sheet();
    act(() => $('[data-meta-cancel]')!.click());
    expect(close).toHaveBeenCalledTimes(1); expect(send).not.toHaveBeenCalled();
  });
  it('Esc → close (창 밖에 손이 있어도)', () => {
    const { close } = sheet();
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('저장 → PATCH { label } → saved(받은 판)', async () => {
    const send = vi.spyOn(api, 'versionMeta').mockResolvedValue({ ...V, label: '새 이름' });
    const { saved, close } = sheet();
    const inp = $('[data-meta-sheet] input') as HTMLInputElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inp, ' 새 이름 '); inp.dispatchEvent(new Event('input', { bubbles: true })); });
    act(() => $('[data-meta-save]')!.click()); await flush();
    expect(send.mock.calls[0].slice(0, 2)).toEqual(['v2', { label: '새 이름' }]);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: 'v2', label: '새 이름' })); expect(close).not.toHaveBeenCalled();
  });
});

describe('W129 같은 원인: 지도 편집 저장 확인 칸', () => {
  it('[data-save-pane] 은 지도 위에 뜬 .pane → 같은 불투명 규칙(어둠 · 밝음)', () => {
    expect(mapedit).toMatch(/className="pane u7-meta-solid"[^>]*data-save-pane/);
    expect(solid(rule(u7css, '.proto .pane.u7-meta-solid'))).toBe(true);
    expect(rule(u7css, '.proto.light .pane.u7-meta-solid').join('')).toContain('#FFFFFF');
  });
});
