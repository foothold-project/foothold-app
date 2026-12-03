// W130 이어서(mai 03:29 사진 돌려보냄): 우클릭 할 일 창(둥근 차림 · 2D · 3D 같은 Radial)의 단추가 유리(반투명)라 뒤 경로선 · 번호가 비쳐 글이 안 읽힘.
// 시험 셋(누름 → 보여야 할 것)
//  1 우클릭 → 창 단추 다섯 = 불투명 판(어둠 #12171C · 밝음 #FFFFFF · W129 뜬 창과 같은 값) · 흐림(backdrop) 없음
//  2 꺼진 단추(임무 없음)도 판은 불투명(opacity 1) · 글 · 그림만 흐림
//  3 창은 경로 번호 · 선(지도 칸 겹)보다 위(z-index 5 이상)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import css from '../screens/missionsu6.app.css?raw';
import { KINDS, Radial } from '../screens/missionsu6edit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const rule = (sel: string) => { const i = css.indexOf(`${sel}{`); return i < 0 ? '' : css.slice(i + sel.length + 1, css.indexOf('}', i)); };

describe('W130 우클릭 할 일 창 불투명', () => {
  it('1 · 2 css: 어둠 #12171C · 밝음 #FFFFFF · 흐림 없음 · 꺼져도 판은 opacity 1', () => {
    expect(rule('.proto.u6 [data-radial] .u6-radial-k')).toMatch(/background:#12171C/);
    expect(rule('.proto.u6 [data-radial] .u6-radial-k')).toMatch(/backdrop-filter:none/);
    expect(rule('.proto.light.u6 [data-radial] .u6-radial-k')).toMatch(/background:#FFFFFF/);
    expect(rule('.u6 [data-radial] .u6-radial-k[aria-disabled="true"]')).toMatch(/opacity:1/);
    expect(rule('.u6 [data-radial] .u6-radial-k[aria-disabled="true"]>*')).toMatch(/opacity:\.45/);
  });
  it('1 · 3 그림: 단추 다섯 모두 u6-radial-k · 창은 z-index 5 이상', () => {
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    // 종류마다 임무 하나(MS9: 임무가 있는 종류만 둘레에 나옴)
    const jobs = KINDS.map((k, i) => ({ id: `m${i}`, name: k.label, version: 1, steps: k.k === 'MOVE' ? [] : [{ action: k.k }] })) as never;
    act(() => root.render(<Radial at={[400, 300]} jobs={jobs} pick={() => {}} close={() => {}} />));
    const r = box.querySelector<HTMLElement>('[data-radial]')!;
    expect(Number(r.style.zIndex)).toBeGreaterThanOrEqual(5);
    const ks = [...r.querySelectorAll('[data-radial-kind]')];
    expect(ks).toHaveLength(6);   // 다섯 + 가스 측정(상위 · 팀장 12/02 14:52)
    for (const k of ks) expect(k.classList.contains('u6-radial-k')).toBe(true);
    act(() => root.unmount()); box.remove();
  });
  it('MS9 · FIX-LIST 다듬기 18: 임무가 없는 종류는 아예 없음 · 하나도 없으면 한 줄 안내', () => {
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    act(() => root.render(<Radial at={[400, 300]} jobs={[{ id: 'p', name: '사진', version: 1, steps: [{ action: 'PHOTO' }] }] as never} pick={() => {}} close={() => {}} />));
    expect([...box.querySelectorAll<HTMLElement>('[data-radial-kind]')].map((b) => b.dataset.radialKind)).toEqual(['PHOTO']);
    act(() => root.render(<Radial at={[400, 300]} jobs={[]} pick={() => {}} close={() => {}} />));
    expect(box.querySelectorAll('[data-radial-kind]')).toHaveLength(0);
    expect(box.querySelector('[data-radial-none]')!.textContent).toContain('고를 수 있는 할 일이 없습니다');
    act(() => root.unmount()); box.remove();
  });
});
