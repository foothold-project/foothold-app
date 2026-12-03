// 관제 타일 벽 교대 · 인수인계 움직임(팀장 12/04 04:23 「대기조가 근무조로 넘어가는 방향 좋다. 아래 있던 대기조 타일이 애니메이션 되면서 올라오거나 · 인수인계시도 애니메이션 되면서 타일이 변경」).
// 서버는 교대 · 인수인계 모두 shift_group(ON_DUTY ↔ STANDBY) 을 바꿔 알린다. 그 값이 바뀐 그림에서만 타일 자리를 FLIP 으로 옮긴다(앞 자리 기억 → 새 자리까지 감속).
// 같은 장 안에서 자리를 옮긴 타일은 앞 자리에서 날아오고, 다른 장(크게 = 근무조 장 · 대기조 장)에서 온 타일은 그 조 쪽(근무조로 오면 아래, 대기조로 가면 위)에서 들어오며,
// 이 장을 떠난 타일은 떼어 낸 그 DOM 을 잠깐 잡아 두고 갈 조 쪽으로 내보낸다. 쪽 넘김 · 크게/작게 · 범위 · 필터가 바뀐 그림은 움직이지 않는다(자리만 다시 잼).
import { useLayoutEffect, useRef, type RefObject } from 'react';

export type Box = { left: number; top: number; width: number; height: number };
export type Shift = 'ON_DUTY' | 'STANDBY' | undefined;
export type FlipStep =
  | { id: string; kind: 'move'; dx: number; dy: number }
  | { id: string; kind: 'enter'; dy: number }
  | { id: string; kind: 'leave'; dy: number; at: Box };

/** 페이지 넘김 판(.wall-layer)과 같은 길이 · 곡선(u5.css .wall-layer.entering) */
export const FLIP_MS = 490, FLIP_EASE = 'cubic-bezier(.26,.78,.22,1)';

/** 앞 · 뒤 자리(벽 창 기준 좌표, 무대 배율을 나눈 값)와 조 값으로 움직임을 정한다. 조가 바뀐 로봇이 하나도 없으면 빈 줄 */
export function planFlip(prev: Map<string, Box>, now: Map<string, Box>, shiftPrev: Map<string, Shift>, shiftNow: Map<string, Shift>, winH: number): FlipStep[] {
  const turned = (id: string) => shiftPrev.has(id) && shiftNow.has(id) && shiftPrev.get(id) !== shiftNow.get(id);
  if (![...shiftNow.keys()].some(turned)) return [];
  const out: FlipStep[] = [];
  for (const [id, b] of now) {
    const a = prev.get(id);
    if (a) { const dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) + Math.abs(dy) > 1) out.push({ id, kind: 'move', dx, dy }); }
    // 다른 장에서 온 타일: 근무조로 왔으면 창 아래 끝 밖에서 올라오고, 대기조로 갔으면 창 위 끝 밖에서 내려온다
    else if (turned(id)) out.push({ id, kind: 'enter', dy: shiftNow.get(id) === 'STANDBY' ? -(b.top + b.height) : winH - b.top });
  }
  for (const [id, a] of prev) {
    if (now.has(id) || !turned(id)) continue;
    out.push({ id, kind: 'leave', at: a, dy: shiftNow.get(id) === 'STANDBY' ? winH - a.top : -(a.top + a.height) });
  }
  return out;
}

type Snap = { sig: string; boxes: Map<string, Box>; nodes: Map<string, HTMLElement>; shift: Map<string, Shift> };

/** win = 타일 벽 창(.wall-window). sig = 장 · 크게/작게 · 범위 · 필터(바뀌면 움직이지 않음). shift = 타일 벽 모든 로봇(모든 장) id → 조 값. still = 쪽 넘김 중이면 false */
export function useWallFlip(win: RefObject<HTMLElement | null>, sig: string, shift: Map<string, Shift>, still: boolean) {
  const last = useRef<Snap | null>(null);
  useLayoutEffect(() => {
    const el = win.current;
    if (!el) { last.current = null; return; }
    const w = el.getBoundingClientRect(), k = el.offsetWidth ? w.width / el.offsetWidth : 1;   // 무대(1920×1080)를 창에 맞춰 줄인 배율
    const boxes = new Map<string, Box>(), nodes = new Map<string, HTMLElement>();
    el.querySelectorAll<HTMLElement>('.wall-layer:not(.leaving):not(.flip-ghost) [data-robot]').forEach((n) => {
      const id = n.dataset.robot!; if (boxes.has(id)) return;
      // 움직이는 중인 타일도 다시 그려진다(실시간 값 · 매초): 움직임을 끊지 않고, 지금 옮겨 그린 만큼(translate)을 빼서 제자리를 잰다
      const r = n.getBoundingClientRect(), t = getComputedStyle(n).transform, m = t && t !== 'none' ? new DOMMatrixReadOnly(t) : null;
      boxes.set(id, { left: (r.left - w.left) / k - (m?.m41 ?? 0), top: (r.top - w.top) / k - (m?.m42 ?? 0), width: r.width / k, height: r.height / k }); nodes.set(id, n);
    });
    const p = last.current;
    last.current = { sig, boxes, nodes, shift };
    if (!p || p.sig !== sig || !still || typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const opt = { duration: FLIP_MS, easing: FLIP_EASE, id: 'wallflip' };
    for (const s of planFlip(p.boxes, boxes, p.shift, shift, el.offsetHeight)) {
      if (s.kind === 'leave') { ghost(el, p.nodes.get(s.id), s.at, s.dy, opt); continue; }
      const n = nodes.get(s.id); if (!n?.animate) continue;
      const from = s.kind === 'move' ? `translate(${s.dx}px,${s.dy}px)` : `translateY(${s.dy}px)`;
      n.animate([{ transform: from }, { transform: 'none' }], opt);
    }
  });
}

/** 이 장을 떠난 타일: React 가 떼어 낸 그 DOM(카메라 그림 그대로)을 앞 자리에 잠깐 붙이고 갈 조 쪽으로 밀어낸 뒤 버린다. 누를 수 없고 화면 읽기에서 숨김 */
function ghost(el: HTMLElement, n: HTMLElement | undefined, at: Box, dy: number, opt: KeyframeAnimationOptions) {
  if (!n || n.isConnected || !n.animate) return;
  const layer = document.createElement('div'), cell = document.createElement('div');
  layer.className = 'wall-layer flip-ghost'; layer.setAttribute('aria-hidden', 'true'); layer.inert = true;
  // 타일 꼴은 .wall-layer .wall 아래 규칙을 따르므로 같은 꼴 한 칸짜리 판을 만든다(앞 자리 · 크기 그대로)
  cell.className = n.classList.contains('cp') ? 'wall small' : 'wall';
  Object.assign(cell.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px`, bottom: 'auto', gridTemplateColumns: '1fr', gridTemplateRows: '1fr', gap: '0' });
  cell.appendChild(n); layer.appendChild(cell); el.appendChild(layer);
  cell.animate([{ transform: 'none' }, { transform: `translateY(${dy}px)` }], { ...opt, fill: 'forwards' }).finished.then(() => layer.remove(), () => layer.remove());
}
