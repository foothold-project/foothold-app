// 팀장 12/08 19:25 스캔 화면 뷰어 조작: 3D 칸 = 왼쪽 끌기 돌리기 · 휠 확대 · 오른쪽 · Shift 끌기 옮기기(OrbitControls 와 같은 손).
// 옮기기 받기가 없는 칸(오른쪽 클릭 목표가 있는 라이다 칸 · 로봇 탭)은 지금 그대로 오른쪽 끌기도 돌리기
import { describe, expect, it } from 'vitest';
import { ORBIT0, dragOrbit } from '../orbit3';

const ptr = (type: string, x: number, o: { button?: number; shift?: boolean } = {}) =>
  Object.assign(new MouseEvent(type, { button: o.button ?? 0, shiftKey: !!o.shift, clientX: x, clientY: 100, bubbles: true, cancelable: true }), { pointerId: 1, pointerType: 'mouse' });

function rig(withPan: boolean) {
  const el = document.createElement('div'); el.setPointerCapture = () => {};
  let u = ORBIT0; const moved: [number, number][] = [];
  const h = dragOrbit(el, () => u, (x) => { u = { ...u, ...x }; }, withPan ? (dx, dy) => moved.push([dx, dy]) : undefined);
  return { el, h, get u() { return u; }, moved };
}

describe('스캔 화면 3D 칸 조작(OrbitControls 식)', () => {
  it('오른쪽 끌기 = 옮기기 · 돌리지 않음 · 브라우저 메뉴 없음', () => {
    const r = rig(true);
    r.el.dispatchEvent(ptr('pointerdown', 100, { button: 2 })); r.el.dispatchEvent(ptr('pointermove', 140)); r.el.dispatchEvent(ptr('pointerup', 140));
    expect(r.moved).toEqual([[40, 0]]); expect(r.u).toBe(ORBIT0);
    const menu = new MouseEvent('contextmenu', { cancelable: true }); r.el.dispatchEvent(menu); expect(menu.defaultPrevented).toBe(true);
    r.h.dispose();
  });
  it('Shift + 왼쪽 끌기 = 옮기기, 그냥 왼쪽 끌기 = 돌리기', () => {
    const r = rig(true);
    r.el.dispatchEvent(ptr('pointerdown', 100, { shift: true })); r.el.dispatchEvent(ptr('pointermove', 90)); r.el.dispatchEvent(ptr('pointerup', 90));
    expect(r.moved).toEqual([[-10, 0]]);
    r.el.dispatchEvent(ptr('pointerdown', 100)); r.el.dispatchEvent(ptr('pointermove', 150)); r.el.dispatchEvent(ptr('pointerup', 150));
    expect(r.moved.length).toBe(1); expect(r.u.az).not.toBe(0);
    r.h.dispose();
  });
  it('옮기기 받기가 없으면 오른쪽 끌기도 지금처럼 돌리기 · 메뉴는 막지 않음(오른쪽 클릭 목표 칸)', () => {
    const r = rig(false);
    r.el.dispatchEvent(ptr('pointerdown', 100, { button: 2 })); r.el.dispatchEvent(ptr('pointermove', 140)); r.el.dispatchEvent(ptr('pointerup', 140));
    expect(r.u.az).not.toBe(0);
    const menu = new MouseEvent('contextmenu', { cancelable: true }); r.el.dispatchEvent(menu); expect(menu.defaultPrevented).toBe(false);
    r.h.dispose();
  });
});
