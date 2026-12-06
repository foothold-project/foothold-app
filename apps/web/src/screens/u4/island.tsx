// 알림 섬 한 틀(팀장 12/03 04:35 그림 145~152 · 04:37 그림 153~157): 로봇 탭 섬(data-u4-alert) · 큰 보기 키 안내 섬(data-u4-keys)이 같은 움직임 하나를 쓴다.
//  꼴이 바뀌면 글은 끝 크기에서 한 번만 배치하고(보간 중 다시 줄바꿈 없음), 테(껍데기 한 장)만 앞 크기 → 끝 크기로 폭 · 높이 · 모서리를 같이 보간한다.
//  섬 안 글은 그 테 모양으로 잘려 보이고(clip-path), 앞 글(ghost)은 제 크기 그대로 투명도로 사라지며 새 글은 늦게 나타난다(교차 페이드).
//  단추는 하나: 앞 그림의 단추는 지우고 지금 단추가 앞 자리에서 제자리로 옮겨 감(그림 149 「조종 시작」 두 개).
//  알약(pill) 알림은 처음 알약으로 내려와 커졌다가(ISLE_GROW_AT 뒤) ISLAND_CAUTION_MS 가 지나면 알약으로 돌아온다(다이나믹 아일랜드 · 팀장 12/07 「작게 시작 · 커졌다 돌아옴」). 글이 바뀌면 바로 펼침.
import { useLayoutEffect, useRef, useState, useEffect, type RefObject } from 'react';
import { ISLAND_CAUTION_MS, isleDrop, isleLift } from '../../proto/toasts';

/** 섬 꼴 바뀜 보간 시간 */
export const ISLAND_MORPH_MS = 520;
/** 섬 꼴 바뀜 곡선: 빠르게 출발해 길게 감속(옛 .32,.72,0,1 은 끝에서 툭 멈춤) */
export const ISLAND_EASE = 'cubic-bezier(.22,1,.36,1)';
export const reducedMotion = () => typeof matchMedia === 'function' && !!matchMedia('(prefers-reduced-motion: reduce)')?.matches;

/** 섬 한 꼴의 크기 · 모서리 · 단추 자리(섬 왼쪽 위 기준) */
export type IsleBox = { w: number; h: number; r?: string; btn?: { x: number; y: number } | null };
type Running = { animations: Animation[]; restore: () => void; shell: HTMLElement };
export const islandAnimations = new WeakMap<HTMLElement, Running>();

const isleBtn = (el: HTMLElement) => el.querySelector<HTMLElement>(':scope>.ibtn');
/** 지금 섬 꼴 재기(보간이 없을 때 · 레이아웃이 정해진 뒤) */
export function isleMeasure(el: HTMLElement): IsleBox {
  const btn = isleBtn(el), cs = getComputedStyle(el);
  // 소수까지(offsetWidth 는 정수로 깎여 앞 글 그림이 「…누르세…」 말줄임 · 판정 12/03 · 옛 12/02 A1 같은 까닭). 섬은 box-sizing border-box
  const fw = parseFloat(cs.width), fh = parseFloat(cs.height), w = el.offsetWidth ? (fw > 0 ? fw : el.offsetWidth) : 0, h = el.offsetHeight ? (fh > 0 ? fh : el.offsetHeight) : 0;
  return { w, h, r: cs.borderTopLeftRadius, btn: btn ? { x: btn.offsetLeft, y: btn.offsetTop } : null };
}
/** 보간 중이면 지금 보이는 테 크기(중간에 다시 바뀌면 그 자리에서 이어 감) */
export function islandNow(el: HTMLElement): IsleBox | null {
  const run = islandAnimations.get(el); if (!run) return null;
  const w = run.shell.offsetWidth, h = run.shell.offsetHeight;   // 배치 단위(섬 크기 isleMeasure 와 같음 · 화면 배율이 들어간 getBoundingClientRect 아님: 판정 12/03 한 표본 꺼짐)
  return w && h ? { w, h, r: getComputedStyle(run.shell).borderTopLeftRadius } : null;
}
export function clearIslandMotion(el: HTMLElement) {
  const running = islandAnimations.get(el);
  if (!running) return;
  islandAnimations.delete(el);
  running.restore();
  running.animations.forEach((animation) => animation.cancel());
  el.removeAttribute('data-morph');
}

/** 섬 꼴 바뀜 보간: 앞 꼴 a → 지금 꼴 b(el 은 이미 b 로 배치됨). grow = 펼침(새 글을 늦게 보임) · ghost = 바뀌기 전 섬 그림(교차 페이드) */
export function islandMorph(el: HTMLElement, a: IsleBox, b: IsleBox, grow: boolean, ghost?: HTMLElement | null) {
  clearIslandMotion(el);
  const body = el.firstElementChild as HTMLElement | null, btn = isleBtn(el);
  const cs = getComputedStyle(el), bt = parseFloat(cs.borderTopWidth) || 0;
  const ra = a.r || cs.borderTopLeftRadius || '0px', rb = b.r || cs.borderTopLeftRadius || '0px';
  // 테 한 장: 섬의 배경 · 테 · 그림자를 옮겨 그리고 이것만 크기를 보간. 섬 몸은 그동안 투명(글 배치는 끝 크기 그대로)
  const shell = document.createElement('i');
  shell.setAttribute('data-isle-shell', ''); shell.setAttribute('aria-hidden', 'true');
  Object.assign(shell.style, { position: 'absolute', top: `${-bt}px`, left: '50%', translate: '-50% 0', boxSizing: 'border-box', width: `${a.w}px`, height: `${a.h}px`, borderRadius: ra,
    background: cs.backgroundColor, border: `${cs.borderTopWidth} ${cs.borderTopStyle || 'solid'} ${cs.borderTopColor}`, boxShadow: cs.boxShadow, backdropFilter: cs.backdropFilter, zIndex: '-1', pointerEvents: 'none' });
  const keep = { background: el.style.background, borderColor: el.style.borderColor, boxShadow: el.style.boxShadow, backdropFilter: el.style.backdropFilter, overflow: el.style.overflow };
  el.prepend(shell);
  Object.assign(el.style, { background: 'transparent', borderColor: 'transparent', boxShadow: 'none', backdropFilter: 'none', overflow: 'visible' });
  el.setAttribute('data-morph', '');
  const opt = { duration: ISLAND_MORPH_MS, easing: ISLAND_EASE };
  // 섬 안(글 · 앞 그림 · 단추)은 테와 같은 모양으로 잘림: 위 가운데 기준(섬 자리 = 위 가운데)
  const dx = (b.w - a.w) / 2, dy = b.h - a.h;
  const m = el.animate([{ clipPath: `inset(0px ${dx}px ${dy}px ${dx}px round ${ra})` }, { clipPath: `inset(0px 0px 0px 0px round ${rb})` }], opt);
  const grown = shell.animate?.([{ width: `${a.w}px`, height: `${a.h}px`, borderRadius: ra }, { width: `${b.w}px`, height: `${b.h}px`, borderRadius: rb }], opt);
  let out: Animation | undefined;
  if (ghost) {
    // 단추는 하나(그림 149): 지금 섬에 단추가 있으면 앞 그림의 단추는 지움(지금 단추가 앞 자리에서 옮겨 감)
    ghost.querySelectorAll(':scope>[data-isle-ghost],:scope>[data-isle-shell]').forEach((g) => g.remove());
    ghost.querySelectorAll(':scope>.ibtn').forEach((g) => g.remove());   // 앞 단추는 늘 지움(줄어드는 테에 잘려 보이지 않게 · 판정 12/03 33306 ms)
    ghost.removeAttribute('data-morph');
    ghost.setAttribute('aria-hidden', 'true'); ghost.setAttribute('inert', ''); ghost.setAttribute('data-isle-ghost', '');
    for (const x of ['role', 'aria-live', 'id']) ghost.removeAttribute(x);
    ghost.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    Object.assign(ghost.style, { position: 'absolute', left: '50%', top: `${-bt}px`, margin: '0', translate: '-50% 0', width: `${a.w}px`, height: `${a.h}px`, maxWidth: 'none',
      background: 'none', borderColor: 'transparent', boxShadow: 'none', backdropFilter: 'none', pointerEvents: 'none', animation: 'none', clipPath: 'none' });
    el.append(ghost);
    // 줄 때 앞 글은 테와 같은 비율로(가로세로 같은 배율 · 위 가운데 기준) 같이 줄어 늘 테 안(잘린 글 조각이 테 가장자리에 남지 않게 · 판정 12/03 33306 · 33668 ms)
    const k = Math.min(1, b.w / a.w, b.h / a.h);
    ghost.style.transformOrigin = '50% 0';
    out = ghost.animate(k < 1 ? [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, offset: 0.45 }, { opacity: 0, transform: `scale(${k})` }] : [{ opacity: 1 }, { opacity: 0 }],
      k < 1 ? { ...opt, fill: 'forwards' } : { duration: ISLAND_MORPH_MS * 0.45, easing: 'ease-out', fill: 'forwards' });
  }
  // 새 글: 펼칠 때는 테가 거의 다 커진 뒤(좁은 테에 잘려 보이지 않게) · 줄 때는 새 글이 처음부터 테 안에 들어가므로 일찍(빈 테만 보이는 동안 없게 · 판정 12/03 큰 보기 잠금 풀림)
  const fade = grow || ghost ? body?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ISLAND_MORPH_MS * (grow ? 0.6 : 0.5), delay: ISLAND_MORPH_MS * (grow ? 0.4 : 0.1), easing: 'ease-out', fill: 'backwards' }) : undefined;
  // 단추: 앞 꼴에 단추가 있었으면 그 자리에서 제자리로(가운데 기준 좌표) · 없었으면 새 글과 같이 늦게 나타남
  let move: Animation | undefined;
  if (btn) {
    const nx = btn.offsetLeft, ny = btn.offsetTop;
    if (a.btn) {
      const mx = (a.btn.x - a.w / 2) - (nx - b.w / 2), my = a.btn.y - ny;
      if (mx || my) move = btn.animate?.([{ transform: `translate(${mx}px,${my}px)` }, { transform: 'none' }], opt);
    } else move = btn.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ISLAND_MORPH_MS * 0.4, delay: ISLAND_MORPH_MS * 0.6, easing: 'ease-out', fill: 'backwards' });   // 테가 거의 다 커진 뒤(오른쪽 끝 단추가 테에 잘려 보이지 않게)
  }
  const animations = [m, ...[grown, fade, out, move].filter((x): x is Animation => !!x)];
  let done = false;
  const restore = () => {
    if (done) return; done = true;
    ghost?.remove(); shell.remove();
    Object.assign(el.style, keep);
  };
  islandAnimations.set(el, { animations, restore, shell });
  const end = () => {
    if (islandAnimations.get(el)?.animations !== animations) { restore(); return; }
    restore();
    islandAnimations.delete(el);
    el.removeAttribute('data-morph');
  };
  m.onfinish = end; m.oncancel = end;
  // 끝 알림이 오지 않아도(보간이 멈춘 채 · 팀장 12/06 16:25 그림 330: 테만 앞 크기로 글 쪽에 떠 있고 섬 몸은 투명) 정해진 시간 뒤 끝 꼴로 되돌림
  window.setTimeout(() => { if (islandAnimations.get(el)?.animations === animations) clearIslandMotion(el); }, ISLAND_MORPH_MS + 300);
}

/** 바뀌기 전 그림(보간 흔적 없이) */
function isleShot(el: HTMLElement) {
  const shot = el.cloneNode(true) as HTMLElement;
  shot.querySelectorAll(':scope>[data-isle-ghost],:scope>[data-isle-shell]').forEach((g) => g.remove());
  shot.removeAttribute('data-morph');
  return shot;
}

type MorphMemo = { box: (IsleBox & { k: string }) | null; shot: HTMLElement | null; sig: string; /** 떨어진 시각(1 초 안에 다시 붙을 때만 이어 감 · 다른 화면에 다녀오면 새로 내려옴) */ gone?: number };
/** 섬 기억(로봇마다): 조종 ↔ 보기 조각이 바뀌어 섬이 다시 붙어도(연결 끊김 · 다시 연결 · 조종권) 앞 꼴에서 이어 감(판정 12/03: 끊김 · 다시 연결이 컷) */
const memos = new Map<string, MorphMemo>();
/** 섬 하나의 꼴 바뀜(로봇 탭 알림 섬 · 큰 보기 키 안내 섬 같은 규칙). k = 꼴 열쇠(바뀌면 보간) · on = 움직임 켬 · drop = 나타남 / 사라짐을 위에서 내려오고 위로 올라감(로봇 탭 섬)
 *  keep = 다시 붙어도 이어 갈 기억 이름(로봇 id 등). 열쇠가 같아도 섬 크기가 바뀌면(줄이 더해지거나 빠짐) 같은 보간(판정 12/03: 리모컨 줄 · 끊김 줄이 컷) */
export function useIslandMorph(ref: RefObject<HTMLElement | null>, k: string, o: { on: boolean; drop?: boolean; keep?: string }) {
  const own = useRef<MorphMemo>({ box: null, shot: null, sig: '' });
  const memo = () => { if (!o.keep) return own.current; let m = memos.get(o.keep); if (!m) { m = { box: null, shot: null, sig: '' }; memos.set(o.keep, m); } return m; };
  useLayoutEffect(() => {
    const el = ref.current, s = memo();
    if (!el) { if (!o.keep) s.box = null; return; }
    if (s.gone) { if (performance.now() - s.gone > 1000) Object.assign(s, { box: null, shot: null, sig: '' }); s.gone = 0; }
    const moving = islandAnimations.has(el), can = o.on && typeof el.animate === 'function' && !reducedMotion();
    if (s.box && s.box.k === k) {   // 같은 꼴
      if (moving) return;
      const m = { ...isleMeasure(el), k }, a = s.box, before = s.shot;
      s.box = m;
      const sig = el.textContent ?? '';
      if (m.w && sig !== s.sig) { s.sig = sig; s.shot = isleShot(el); }
      // 줄이 더해지거나 빠져 크기가 바뀜 = 꼴 바뀜과 같은 보간(글만 바뀐 같은 크기는 그대로)
      if (can && a.w && m.w && (Math.abs(m.w - a.w) > 1 || Math.abs(m.h - a.h) > 1)) islandMorph(el, a, m, m.w * m.h > a.w * a.h, before?.cloneNode(true) as HTMLElement | undefined);
      return;
    }
    const now = islandNow(el);
    clearIslandMotion(el);
    const a = s.box, b = { ...isleMeasure(el), k }, before = s.shot;
    s.box = b;
    if (b.w) { s.shot = isleShot(el); s.sig = el.textContent ?? ''; }
    if (!a || !can) return;
    // 폰 알림처럼(팀장 11/29 02:41 · 14:33 · R35 · W180): 나타남 = 위 밖에서 내려옴 · 사라짐 = 마지막 그림이 위로 올라감
    if (!a.w && b.w) { if (o.drop) isleDrop(el); return; }
    if (a.w && !b.w) { if (o.drop) { isleLift(before, el.parentElement, el.nextSibling); s.shot = null; } return; }
    if (!b.w) return;
    const from = now ?? a;
    // 보간 중에 다시 바뀜(알림 여럿이 잇달아 · 팀장 18:47 N3 img17): 앞 그림(before)은 끝난 꼴의 글이라 지금 테(중간 크기)에 넣으면
    //  좁은 폭에서 다시 줄바꿈돼 세 줄이 테 밖으로 넘치고 잘림 → 이때는 앞 그림 없이 테만 지금 자리에서 이어 감(새 글은 늦게 나타남)
    islandMorph(el, from, b, b.w * b.h > from.w * from.h, now ? undefined : before?.cloneNode(true) as HTMLElement | undefined);
  });
  // 떨어질 때(조각이 바뀜) 보간 중이면 지금 보이는 크기를 기억(다시 붙은 섬이 그 자리에서 이어 감)
  useLayoutEffect(() => { const el = ref.current; return () => { const s = memo(), now = el && islandNow(el); if (now && s.box) s.box = { ...s.box, ...now, btn: s.box.btn }; s.gone = performance.now(); }; }, []);   // eslint-disable-line react-hooks/exhaustive-deps
}

/** 다이나믹 아일랜드(팀장 11/30 21:32 · 12/07 「작게 시작 · 커졌다 돌아옴」): 알약으로 쉬는 섬은 처음 나타날 때 알약 꼴로 내려온 뒤(ISLE_GROW_AT)
 *  펼친 꼴로 커지고, ms 가 지나면 알약으로 돌아온다. 글이 바뀌면(이미 떠 있음) 바로 펼친 꼴. sig = 알약이 말하는 것(꼴 빼고) · 빈 글이면 섬 없음 */
export const ISLE_GROW_AT = 600;
export function useIslandExpand<F extends string>(form: F | 'pill', sig: string, ms = ISLAND_CAUTION_MS): F | 'pill' | 'full' {
  // fresh = 바뀌기 직전 섬이 펼친 꼴이 아니었음(없음 · 알약 · 다른 로봇에서 옴) → 알약으로 먼저 보인 뒤 커짐
  const st = useRef({ sig: '', at: 0, fresh: false, shown: 'none' as string }), [, bump] = useState(0);
  const now = Date.now();
  if (sig !== st.current.sig) st.current = { ...st.current, sig, at: now, fresh: st.current.shown !== 'full' };
  const { at, fresh } = st.current, age = now - at;
  const grow = !!sig && fresh && age < ISLE_GROW_AT, left = sig ? ms - age : 0;
  const next = grow ? ISLE_GROW_AT - age : left;
  useEffect(() => { if (next <= 0) return undefined; const t = window.setTimeout(() => bump((x) => x + 1), next + 5); return () => clearTimeout(t); }, [sig, grow, left > 0]);   // eslint-disable-line react-hooks/exhaustive-deps
  const out = form === 'pill' && !grow && left > 0 ? 'full' : form;
  st.current.shown = sig ? out : 'none';
  return out;
}
