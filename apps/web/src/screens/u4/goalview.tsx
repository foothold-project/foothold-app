// 로봇 탭 목표점 화면 조각(W119): 우클릭 · 길게 누름 받기, 지도 칸 표지, 섬 한 줄 시계. 규칙은 goalpick.ts · 보내기는 goal.ts.
import { useEffect, useState } from 'react';
import { LONG_MS, createPress } from '../../goalpick';
import { GOAL_END_MS, drawMarks, type Goal } from '../../goal';

/** 이 칸에서 우클릭(PC) · 길게 누름(폰)을 받아 at(칸 안 css px x · y, 칸 크기)을 부른다. 끌기 · 두 손가락은 목표 없음(goalpick createPress).
 *  돌려준 함수 = 떼기. 우클릭 메뉴는 이 칸에서만 막는다 */
export function bindGoalPress(el: HTMLElement, at: (x: number, y: number, w: number, h: number) => void) {
  const p = createPress();
  let timer = 0;
  const fire = (cx: number, cy: number) => { const r = el.getBoundingClientRect(); at(cx - r.left, cy - r.top, r.width, r.height); };
  const down = (e: PointerEvent) => {
    clearTimeout(timer);
    if (p.down(e)) { const id = e.pointerId, x = e.clientX, y = e.clientY; timer = window.setTimeout(() => { if (p.fire(id)) fire(x, y); }, LONG_MS); }
  };
  const move = (e: PointerEvent) => p.move(e);
  const up = (e: PointerEvent) => { clearTimeout(timer); const q = p.up(e); if (q) fire(q.x, q.y); };
  const cancel = () => { clearTimeout(timer); p.cancel(); };
  const menu = (e: Event) => e.preventDefault();
  el.addEventListener('pointerdown', down, true); el.addEventListener('pointermove', move, true);
  el.addEventListener('pointerup', up, true); el.addEventListener('pointercancel', cancel, true);
  el.addEventListener('contextmenu', menu);
  return () => {
    clearTimeout(timer);
    el.removeEventListener('pointerdown', down, true); el.removeEventListener('pointermove', move, true);
    el.removeEventListener('pointerup', up, true); el.removeEventListener('pointercancel', cancel, true);
    el.removeEventListener('contextmenu', menu);
  };
}

/** 그릴 목표(가는 중 · 길 찾는 중 · 막 도착한 것 GOAL_END_MS 동안) */
export const shownGoal = (g: Goal | null, now = performance.now()) =>
  !g ? null : g.state === 'sent' || g.state === 'planning' || g.state === 'moving' || (g.state === 'arrived' && now - g.at < GOAL_END_MS) ? g : null;

/** 끝난 목표 글 · 표지가 GOAL_END_MS 뒤 사라지게 한 번 다시 그림 */
export function useGoalClock(g: Goal | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!g || g.state === 'sent' || g.state === 'planning' || g.state === 'moving') return undefined;
    const t = window.setTimeout(() => tick((x) => x + 1), Math.max(0, GOAL_END_MS - (performance.now() - g.at)) + 20);
    return () => clearTimeout(t);
  }, [g]);
}

/** 경로를 로봇 자리에서 시작하게 자름(판 그림 px): 로봇에서 가장 가까운 선분 위 점 뒤만 · 지난 몫은 그리지 않음 */
export function trimFrom(pts: readonly (readonly [number, number])[], from: readonly [number, number] | null | undefined): (readonly [number, number])[] {
  if (!from || pts.length < 2) return pts.slice();
  let best = 0, bd = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((from[0] - ax) * dx + (from[1] - ay) * dy) / L)) : 0, d = Math.hypot(ax + dx * t - from[0], ay + dy * t - from[1]);
    if (d < bd) { bd = d; best = i; }
  }
  return [from, ...pts.slice(best + 1)];
}

/** 지도 칸(판 그림 px) 위 목표점들 · 받은 경로. 색 · 굵기 = 지금 지도 칸 그대로(내 위치 초록 #00c389 테 5 · 남은 길 굵기 4 둥근 점선) + 파란 바깥 테.
 *  지난 점 = 흐리게 · 지금 점 = 고리 · 기다리는 점 = 작은 고리(차례대로 · 경로가 지남) · 도착 = 가운데 체크. from = 로봇 자리(경로 시작) */
export function GoalMarks({ g, at, from }: { g: Goal; at: (x: number, y: number) => readonly [number, number]; from?: readonly [number, number] | null }) {
  const path = trimFrom((g.path ?? []).map(([x, y]) => at(x, y)), from);
  const done = g.state === 'arrived';
  return <g data-u4-goal={g.state}>
    {path.length > 1 && !done && <polyline points={path.map((q) => `${q[0].toFixed(0)},${q[1].toFixed(0)}`).join(' ')} fill="none" stroke="#00c389" strokeWidth="4" strokeDasharray="2 12" strokeLinecap="round" data-u4-goal-path />}
    {drawMarks(g).map((m, i) => { const p = at(m.x, m.y), k = m.state === 'pending' ? 0.62 : 1;
      return <g key={i} transform={`translate(${p[0].toFixed(1)},${p[1].toFixed(1)}) scale(${k})`} opacity={m.state === 'passed' ? 0.4 : 1} data-u4-goal-mark={m.state}>
        <circle r="21" fill="none" stroke="#4c9bff" strokeWidth="2" />
        <circle r="15" fill="rgba(0,195,137,.16)" stroke="#00c389" strokeWidth="5" />
        {m.state === 'arrived' ? <path d="M-6 0l4 4 8-8" fill="none" stroke="#00c389" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /> : <circle r="4" fill="#00c389" />}
      </g>; })}
  </g>;
}
