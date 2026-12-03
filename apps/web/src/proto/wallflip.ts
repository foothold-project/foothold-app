// 관제 타일 벽 교대 · 인수인계 움직임(팀장 12/04 04:23 「대기조가 근무조로 넘어가는 방향 좋다. 아래 있던 대기조 타일이 애니메이션 되면서 올라오거나 · 인수인계시도 애니메이션 되면서 타일이 변경」).
// 서버는 교대 · 인수인계 모두 shift_group(ON_DUTY ↔ STANDBY) 을 바꿔 알린다. 그 값이 바뀐 그림에서만 타일 자리를 FLIP 으로 옮긴다(앞 자리 기억 → 새 자리까지 감속).
// 같은 장 안에서 자리를 옮긴 타일은 앞 자리에서 날아오고, 다른 장(크게 = 근무조 장 · 대기조 장)에서 온 타일은 제 칸 안에서 그 조 쪽(근무조로 오면 아래, 대기조로 가면 위)에서 들어오며,
// 이 장을 떠난 타일은 떼어 낸 그 DOM 을 잠깐 잡아 같은 칸 안에서 갈 조 쪽으로 내보낸다(칸 밖은 잘림). 쪽 넘김 · 크게/작게 · 범위 · 필터가 바뀐 그림은 움직이지 않는다(자리만 다시 잼).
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
export function planFlip(prev: Map<string, Box>, now: Map<string, Box>, shiftPrev: Map<string, Shift>, shiftNow: Map<string, Shift>): FlipStep[] {
  const turned = (id: string) => shiftPrev.has(id) && shiftNow.has(id) && shiftPrev.get(id) !== shiftNow.get(id);
  if (![...shiftNow.keys()].some(turned)) return [];
  const out: FlipStep[] = [];
  for (const [id, b] of now) {
    const a = prev.get(id);
    // 조가 바뀐 타일은 같은 장에 보여도(작게 = 근무조 · 대기조 한 장) 칸을 건너 날지 않는다: 앞 칸에서 빠지고(leave) 새 칸에서 들어옴(enter) · mai 05:33
    if (a && !turned(id)) { const dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) + Math.abs(dy) > 1) out.push({ id, kind: 'move', dx, dy }); }
    // 다른 장에서 온 타일: 제 칸 안에서만 움직인다(칸 밖은 잘림 · 이웃 칸 위를 지나가지 않음). 근무조로 왔으면 칸 아래에서 올라오고, 대기조로 갔으면 칸 위에서 내려온다
    else if (turned(id)) out.push({ id, kind: 'enter', dy: shiftNow.get(id) === 'STANDBY' ? -b.height : b.height });
  }
  for (const [id, a] of prev) {
    if (!turned(id)) continue;
    out.push({ id, kind: 'leave', at: a, dy: shiftNow.get(id) === 'STANDBY' ? a.height : -a.height });
  }
  return out;
}

/** 조마다 타일 자리 차례(로봇 id). 정렬(우선순위) 차례와 따로 둔다 */
export type Lines = { duty: string[]; rest: string[] };
export type SeatMemo = { nat: Lines; show: Lines; shift?: Map<string, Shift> };
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
/** 자리 고정(mai 12/04 05:01 「인수인계 때 받은 로봇은 내준 로봇의 바로 그 자리로 · 나머지는 움직이지 않음」):
 *  조 값이 바뀐 그림이면 앞 자리 차례에서 떠난 로봇의 칸을 비우고 새로 온 로봇을 그 칸에 차례로 넣는다(남는 칸은 당기고, 넘치는 로봇은 뒤에).
 *  조가 그대로면 그 조의 정렬 차례(nat)가 앞과 같을 때만 앞 자리를 지키고, 정렬 차례가 바뀌면(경고 · 임무 시작 같은 상태 변화) 정렬 차례를 따른다(R-15) */
export function seatLines(prev: SeatMemo | null, nat: Lines, shift?: Map<string, Shift>): Lines {
  if (!prev) return nat;
  // 조가 바뀜 = 서버 조 값(shift_group)이 바뀐 로봇이 있음. 조 값이 없는 옛 서버(앞 8 대 = 근무조)는 정렬만으로 갈리므로 자리 고정 안 함
  const turned = !!shift && !!prev.shift && [...shift].some(([id, g]) => g !== undefined && prev.shift!.has(id) && prev.shift!.get(id) !== undefined && prev.shift!.get(id) !== g);
  const out: Lines = { duty: [], rest: [] };
  for (const g of ['duty', 'rest'] as const) {
    if (!turned) { out[g] = same(prev.nat[g], nat[g]) && same([...prev.show[g]].sort(), [...nat[g]].sort()) ? prev.show[g] : nat[g]; continue; }
    const here = new Set(nat[g]), seats: (string | null)[] = prev.show[g].map((id) => (here.has(id) ? id : null));
    const kept = new Set(seats), come = nat[g].filter((id) => !kept.has(id));
    out[g] = [...seats.map((id) => id ?? come.shift() ?? null).filter((id): id is string => id !== null), ...come];
  }
  return out;
}
/** 렌더마다 자리 차례를 앞 그림과 이어 붙인다(같은 입력으로 두 번 불려도 같은 값) */
export function useSeats(nat: Lines, shift: Map<string, Shift>): Lines {
  const memo = useRef<SeatMemo | null>(null);
  const show = seatLines(memo.current, nat, shift);
  memo.current = { nat, show, shift };
  return show;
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
    for (const s of planFlip(p.boxes, boxes, p.shift, shift)) {
      if (s.kind === 'leave') { ghost(el, p.nodes.get(s.id), s.at, s.dy, opt); continue; }
      const n = nodes.get(s.id); if (!n?.animate) continue;
      // 같은 장 안 자리 바꿈: 제자리 타일 위로 지나감(겹쳐도 앞뒤가 섞이지 않게). 다른 장에서 온 타일: 칸 밖으로 나간 몫을 잘라 칸 안에서만 보임
      n.style.zIndex = '2';
      const a = s.kind === 'move' ? n.animate([{ transform: `translate(${s.dx}px,${s.dy}px)` }, { transform: 'none' }], opt)
        : n.animate([{ transform: `translateY(${s.dy}px)`, clipPath: s.dy > 0 ? `inset(0 0 ${s.dy}px 0)` : `inset(${-s.dy}px 0 0 0)` }, { transform: 'none', clipPath: 'inset(0 0 0 0)' }], opt);
      a.finished.then(() => { n.style.zIndex = ''; }, () => {});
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
  // 칸(cell)은 제자리에 두고 잘라 보이며, 그 안의 타일만 칸 밖으로 밀려난다(들어오는 타일과 같은 칸에서 엇갈림 · 이웃 칸을 덮지 않음)
  Object.assign(cell.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px`, bottom: 'auto', gridTemplateColumns: '1fr', gridTemplateRows: '1fr', gap: '0', overflow: 'clip' });
  cell.appendChild(n); layer.appendChild(cell); el.appendChild(layer);
  n.animate([{ transform: 'none' }, { transform: `translateY(${dy}px)` }], { ...opt, fill: 'forwards' }).finished.then(() => layer.remove(), () => layer.remove());
}
