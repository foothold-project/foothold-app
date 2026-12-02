// 알림 한 자리(W126 · mai 01:48 R35): PC 는 모든 탭에서 섬 하나. 로봇 탭 = 로봇 화면 섬(robotu4 · App 이 useIslandFeed 로 넣음), 다른 탭 = 머리줄 아래 가운데 작은 섬(같은 .isle · .irow).
// 한 알림 = 섬 한 줄. 지나가는 줄은 위에서 내려와 덮고 TOAST_MS(4 초) 뒤 머리줄 종으로 들어가 종 목록에 남는다(DESIGN-RULES 2 절 11/27 18:37 「좋다」 · 11/29 02:41).
// 겹치면 등급(정지 · 경고 · 주의 · 끝남 · 안내) 높은 쪽 한 장만 섬에 남고 나머지는 종으로(R-11). 같은 등급이면 새것이 덮는다. 마우스를 올린 동안은 시간을 멈춘다.
// 움직임 줄이기(prefers-reduced-motion)면 내려오기 · 올라가기 없이 나타나기 · 사라지기만.
// 정지 확인 같은 «상태» 는 알림이 아니라 로봇 상태 칸 · 배지에 남긴다(그 칸은 이 파일 밖). 여기 카드는 모두 같은 자리 · 같은 움직임.
// 글 · 단추 · 정지 동작은 App.tsx 와 화면들이 만든 그대로 넣고, 여기서는 보이는 방식만 정한다.
// 남길 카드는 넣는 쪽이 단 data-persist 로 정하고, 지나가는 알림은 먼저 온 것부터(정지 결과 한 장은 맨 앞). 화면 안 알림(임무 · 기록 탭 등)은 useToast 로 같은 자리에 넣는다(흩어진 .toast 를 한 곳으로).
import { Children, cloneElement, createElement, isValidElement, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { en, useLang } from '../lang';

/** 카드 한 장이 머무는 시간(마우스 올림 동안은 멈춤) */
export const TOAST_MS = 4000;
/** 종으로 들어가거나(때 지남 · 덮임) 올라가 사라지는(닫기) 움직임 시간(움직임 줄이기면 0) */
export const TOAST_LEAVE_MS = 400;

type Card = { key: string; sig: string; tone: 'info' | 'warn' | 'safe' | 'ok'; el: ReactElement };

/** 카드 글(같은 열쇠여도 글이 바뀌면 새 알림: 「▲ 출력이 아직…」 → 「■ 잠금과 멈춤 출력을 알렸습니다」) */
function textOf(n: ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textOf).join('');
  if (isValidElement(n)) return textOf((n.props as { children?: ReactNode }).children);
  return '';
}

/** 단추 밖 글(W189): ▲ ■ 와 단추(「닫기」 등)만 있고 글이 빈 줄은 섬에 넣지 않음(빈 상태 · 아이콘과 「닫기」 만 남은 섬) */
function bodyOf(n: ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(bodyOf).join('');
  if (!isValidElement(n) || n.type === 'button') return '';
  const c = (n.props as { children?: ReactNode }).children;
  return c == null && typeof n.type !== 'string' ? '\u0001' : bodyOf(c);   // 글을 속에서 짓는 부품(NoteText · Ago)은 글이 있는 것으로
}
export const blankLine = (el: ReactElement) => !bodyOf(el).replace(/[■▲\s]/g, '');
function toCards(items: ReactNode): Card[] {
  const out: Card[] = [];
  Children.forEach(items, (el) => {
    if (!isValidElement(el) || blankLine(el)) return;
    const key = String(el.key ?? out.length);
    const t = (el.props as Record<string, unknown>)['data-tone'];
    out.push({ key, sig: `${key}\u0000${textOf(el)}`, tone: t === 'info' || t === 'warn' || t === 'ok' ? t : 'safe', el });
  });
  return out;
}

// ── 알림 글 = 제목 한 줄 + 설명(팀장 23:41) ─────────────────
/** 첫 문장(「. 」) 또는 첫 「 · 」 중 앞선 곳까지 제목, 나머지는 설명. ■ ▲ 은 아이콘 자리. 글자는 버리지 않는다(이어 붙이면 원문) */
export function splitNote(t: string): { mark: string; title: string; sep: string; body: string } {
  const mark = /^[■▲]\s?/.exec(t)?.[0] ?? '', s = t.slice(mark.length);
  const dot = s.search(/[.!?]\s/), mid = s.indexOf(' · ');
  const cut = [dot >= 0 ? [dot + 1, 1] : null, mid >= 0 ? [mid, 3] : null].filter((x): x is number[] => !!x).sort((a, b) => a[0] - b[0])[0];
  if (!cut) return { mark, title: s, sep: '', body: '' };
  return { mark, title: s.slice(0, cut[0]), sep: s.slice(cut[0], cut[0] + cut[1]), body: s.slice(cut[0] + cut[1]) };
}
const NOTE_IC = { warn: <svg viewBox="0 0 24 24"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>,
  info: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg> };
/** 알림 글 한 장: 아이콘 · 제목(굵게 한 줄) · 설명(한두 줄). 나눈 자리 글은 .ap-note-x 로 숨김(읽기 · 시험 · 사전은 원문 그대로).
 *  영어판: 나누기 전에 마디마다(예전 글 마디와 같은 단위) 사전으로 옮기고 translate="no"(나눈 조각을 사전이 다시 찾지 않게) */
export function NoteText({ t }: { t: string | (string | number)[] }) {
  const l = useLang(), parts = (Array.isArray(t) ? t : [t]).map(String);
  const all = parts.map((x) => (l === 'en' ? en(x) ?? x : x)).join('');
  const { mark, title, sep, body } = splitNote(all), tone = mark.startsWith('▲') ? 'warn' : 'info';
  return <span className="ap-note" data-note data-note-tone={tone} translate={l === 'en' ? 'no' : undefined}><i className="ap-note-ic" data-note-ic aria-hidden="true">{NOTE_IC[tone]}</i>
    {mark && <span className="ap-note-x">{mark}</span>}<b className="ap-note-t" data-note-title>{title}</b>
    {body && <><span className="ap-note-x" data-sep>{sep}</span><span className="ap-note-b" data-note-body>{body}</span></>}</span>;
}
// ── 섬 줄 부품(W126 · mai 01:48 R35 「알림은 한 자리」): 로봇 탭 섬(robotu4)과 다른 탭 작은 섬이 같이 씀 ──
const ISLE_RANK: IslandTone[] = ['stop', 'warn', 'caution', 'done', 'lease'];
/** 여러 줄 중 가장 높은 단계 */
export const isleTop = (t: (IslandTone | null)[]) => ISLE_RANK.find((x) => t.includes(x)) ?? 'caution';
/** 크기 · 선 꼴은 svg 자체에도(17 · 1.9 = 폰 스캔 섬 값): 크기 규칙이 없는 자리(가로 폰 로봇 연결 화면 띠)에서 900 px 로 커지던 것(W159 · GATE 9e80e0c7). 자리마다 CSS(u4 섬 18 · PC 작은 섬 16 …)가 이 값을 덮는다 */
const isleIc = (p: ReactNode) => <i className="iic" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{p}</svg></i>;
/** 단계별 섬 아이콘(승인 그림 s7_alert_kinds: 정지 = 네모 · 경고 = 세모 · 주의 = 느낌표 · 조종권 = 손잡이 · 끝남 = 체크) */
export const ISLE_IC: Record<IslandTone, ReactNode> = {
  stop: isleIc(<rect x="7" y="7" width="10" height="10" rx="2" />),
  warn: isleIc(<><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>),
  caution: isleIc(<><circle cx="12" cy="12" r="9" /><path d="M12 8v4" /><path d="M12 16h.01" /></>),
  lease: isleIc(<><rect x="2" y="6" width="20" height="12" rx="6" /><path d="M6 12h4" /><path d="M8 10v4" /><path d="M15 12h.01" /><path d="M18 11h.01" /></>),
  done: isleIc(<path d="M20 6 9 17l-5-5" />),
};
/** 알리는 쪽이 단 단계(data-tone) · 글 앞 ▲ 를 섬 단계로: ▲ · warn = 경고, ok = 끝남, info = 안내(섬 기본 색), 정지 줄 = 정지 */
export function lineTone(el: ReactElement): IslandTone | 'info' {
  const p = el.props as Record<string, unknown>, t = p['data-tone'];
  if (t === 'warn') return 'warn';
  if (t === 'ok') return 'done';
  if (t === 'info') return 'info';
  if (/^\s*▲/.test(textOf(el))) return 'warn';
  if (p['data-stop-band'] !== undefined || p['data-sim-stop-band'] !== undefined || p['data-latch-note'] !== undefined) return 'stop';   // 정지 잠금 알림(W184 · 종 history.tsx)도 정지 단계
  return 'caution';
}
const INFO_IC = isleIc(<><circle cx="12" cy="12" r="9" /><path d="M12 16v-4" /><path d="M12 8h.01" /></>);
export const lineIcon = (t: IslandTone | 'info') => (t === 'info' ? INFO_IC : ISLE_IC[t]);
/** 알림 한 줄을 섬 줄 꼴로: 글 앞 ▲ ■ 는 아이콘이 말하므로 숨김(글은 그대로 · 읽기 · 시험), 단추는 섬 단추(.ibtn). 넣는 쪽 표지(data-*) · role 은 그대로 */
export function isleLine(el: ReactElement): ReactElement {
  const ch = (el.props as { children?: ReactNode }).children, parts = Array.isArray(ch) ? ch : [ch];
  if (parts.length && parts.every((x) => typeof x === 'string' || typeof x === 'number')) return cloneElement(el, { 'data-isle-line': '' } as Record<string, unknown>, <NoteText t={parts as (string | number)[]} />);
  let first = true;
  /** 첫 글 조각(속 요소 안 포함 · StopNote 등)의 앞 ▲ ■ 만 숨김 */
  const strip = (x: ReactNode): ReactNode => {
    if (!first) return x;
    if (typeof x === 'string') { if (!x.trim()) return x; first = false; const m = /^\s*[■▲]\s?/.exec(x)?.[0]; return m ? <><span className="ap-note-x">{m}</span>{x.slice(m.length)}</> : x; }
    if (typeof x === 'number') { first = false; return x; }
    if (isValidElement(x) && typeof x.type === 'string' && x.type !== 'button') { const c = (x.props as { children?: ReactNode }).children; return c == null ? x : cloneElement(x, undefined, ...(Array.isArray(c) ? c : [c]).map(strip)); }
    // 글 하나를 받는 부품(StopNote): 「■ 」 만 밖으로(「▲ … 확인 안 됨」 은 부품이 글 전체로 카드를 고르므로 그대로)
    if (isValidElement(x)) { const c = (x.props as { children?: ReactNode }).children; if (typeof c === 'string' && c.trim()) { first = false; return c.startsWith('■ ') ? <><span className="ap-note-x">■ </span>{cloneElement(x, undefined, c.slice(2))}</> : x; } }
    return x;
  };
  // 글 조각(단추 · 핫스팟 안내 밖)은 한 칸(.itxt)으로 묶음: 머리줄 섬에서 글만 말줄임 · 단추는 늘 보임(W128)
  const out: ReactNode[] = []; let run: ReactNode[] = [];
  const flush = () => { if (run.some((x) => typeof x !== 'string' || x.trim())) out.push(createElement('span', { key: `t${out.length}`, className: 'itxt' }, ...run)); else out.push(...run); run = []; };
  Children.toArray(ch).forEach((x0) => {
    const x = strip(x0);
    if (isValidElement(x) && x.type === 'button') { flush(); const c = String((x.props as { className?: string }).className ?? ''); out.push(cloneElement(x as ReactElement<{ className?: string }>, { className: `${c.replace(/\bbtn\b/, '').trim()} ibtn`.trim() })); return; }
    if (isValidElement(x) && (x.props as { className?: string }).className === 'ihot') { flush(); out.push(x); return; }
    run.push(x);
  });
  flush();
  return cloneElement(el, { 'data-isle-line': '' } as Record<string, unknown>, ...out);
}

// ── 화면 안 알림을 같은 자리로 ──────────────────────────────
const extra = new Map<string, ReactElement>();
const subs = new Set<() => void>();
let snap: ReactElement[] = [];
const bump = () => { snap = [...extra.values()]; subs.forEach((f) => f()); };
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** 화면이 알림 한 장을 머리줄 가운데 자리에 넣는다. el 이 null 이면 뺌. 화면이 사라져도 뺌 */
export function useToast(key: string, el: ReactElement | null) {
  const sig = el ? textOf(el) : '';
  useEffect(() => {
    if (!el) return;
    extra.set(key, { ...el, key } as ReactElement); bump();
    return () => { extra.delete(key); bump(); };
  }, [key, !!el, sig]);   // eslint-disable-line react-hooks/exhaustive-deps
}
const useExtra = () => useSyncExternalStore(sub, () => snap);

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ── 폰 알림처럼 위에서 내려오고 위로 사라짐(팀장 11/29 02:41 · 14:33 · R35 · W180) ──
/** 내려오는 움직임 시간 */
export const ISLE_DROP_MS = 320;
const ISLE_DROP_PAD = 8;
/** 알림 섬이 제 칸 위 밖(자기 위치 + 높이)에서 제자리로 내려옴. 움직임 줄이기 · animate 없음이면 그냥 나타남 */
export function isleDrop(el: HTMLElement) {
  if (typeof el.animate !== 'function' || calm()) return null;
  const d = el.offsetTop + el.offsetHeight + ISLE_DROP_PAD;
  return el.animate([{ transform: `translateY(${-d}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: ISLE_DROP_MS, easing: 'cubic-bezier(.32,.72,0,1)' });
}
/** 알림이 빠진 뒤 위로 사라짐: 빠지기 전 그림(ghost)을 같은 자리에 두고 위 밖으로 올린 뒤 지움.
 *  그림은 읽지 않음(aria-hidden) · 누르지 않음(inert) · role · id 없음(진짜 섬과 겹치지 않게). 움직임 줄이기면 그림 없이 바로 사라짐 */
export function isleLift(ghost: HTMLElement | null, parent: Element | null, before: Node | null) {
  if (!ghost || !parent || typeof ghost.animate !== 'function' || calm()) return null;
  ghost.setAttribute('aria-hidden', 'true'); ghost.setAttribute('inert', ''); ghost.setAttribute('data-isle-ghost', '');
  for (const a of ['role', 'aria-live', 'id', 'data-band', 'data-morph']) ghost.removeAttribute(a);
  ghost.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
  ghost.style.pointerEvents = 'none';
  parent.insertBefore(ghost, before);
  const d = ghost.offsetTop + ghost.offsetHeight + ISLE_DROP_PAD;
  const a = ghost.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-d}px)`, opacity: 0 }], { duration: TOAST_LEAVE_MS, easing: 'ease-in', fill: 'forwards' });
  const rm = () => ghost.remove(); a.onfinish = rm; a.oncancel = rm;
  return a;
}

export function Toasts({ pc, children }: { pc: boolean; children: ReactNode }) {
  const more = useExtra();
  // 정지 잠금 알림(W184 · data-latch-note = 로봇 이름)이 떠 있는 동안 같은 로봇의 잠금 한 줄(App data-u1-latch · LATCH_LINE)은 뺌: 「조종 시작으로 풀기」 한 곳
  const latch: unknown[] = more.map((e) => (e.props as Record<string, unknown>)['data-latch-note']).filter((x) => x !== undefined);
  // Children.toArray 는 열쇠를 바꿔(.$…) 다른 줄까지 새 알림으로 다시 들어오게 했다(잠금 알림이 뜨고 질 때 데모 사건이 섬 · 종에 두 번 · motion-1203). forEach 는 열쇠 그대로
  if (latch.length) { const keep: ReactNode[] = []; Children.forEach(children, (c) => { if (!isValidElement(c) || !latch.includes((c.props as Record<string, unknown>)['data-u1-latch'])) keep.push(c); }); children = keep; }
  if (!pc) return <PhoneBand>{children}{more}</PhoneBand>;
  return <PcToasts>{children}{more}</PcToasts>;
}

/** 폰 띠(자리 · 꼴은 예전 그대로 · u1.app.css): 들어올 때 내려옴은 CSS(frame.css fh-band-drop), 비면 마지막 그림이 위로 올라가 사라짐(isleLift) */
function PhoneBand({ children }: { children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null), last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const b = el.current; if (!b) return;
    if (b.firstChild) { last.current = b.cloneNode(true) as HTMLElement; return; }
    const g = last.current; last.current = null;
    if (g) { g.setAttribute('data-band-ghost', ''); if (!isleLift(g, b.parentElement, b.nextSibling)) g.removeAttribute('data-band-ghost'); }
  });
  // W187: 가로 폰 조종 화면은 이 띠가 위 가운데에 떠 있어 아래 띠 줄(.u1-says · 「서버 접수 · 결과를 기다리고」)을 덮었다(사진 42-k09-sit-932 「니다.」).
  // 띠 높이를 --fh-band-h 로 알려 위 줄 칸(.u1-topban)이 그만큼 자리를 차지 → 아래 줄은 띠 밑으로 쌓임(u1.app.css)
  useLayoutEffect(() => {
    const b = el.current, root = document.documentElement; if (!b) return;
    const put = () => { const h = b.firstChild ? b.getBoundingClientRect().height : 0; root.style.setProperty('--fh-band-h', `${Math.ceil(h)}px`); };
    put();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(put) : null; ro?.observe(b);
    return () => { ro?.disconnect(); root.style.removeProperty('--fh-band-h'); };
  }, []);
  return <div ref={el} className="fh-band" role="status" data-band>{children}</div>;
}

/** 정지 결과 줄(App 의 data-stop-band · 시뮬 정지 data-sim-stop-band): 로봇마다 카드가 아니라 «정지 결과» 한 장에 로봇마다 한 줄 */
const isStopLine = (el: ReactElement) => { const p = el.props as Record<string, unknown>; return p['data-stop-band'] !== undefined || p['data-sim-stop-band'] !== undefined; };
/** 풀릴 때까지 남는 경고(팀장 · lead 14:40 · 14:48 · 14:52): 넣는 쪽(App)이 data-persist 를 단 카드. 글 첫 글자로 정하지 않는다.
 *  정지 실패 · 닿지 않음 · 상태 모름 · 서버 연결 끊김 · 「로봇에 닿을 길 없음」 · 로봇마다 연결 끊김 · 조종권 회수.
 *  같은 자리 · 같은 움직임, 닫기 가능 */
const holds = (el: ReactElement) => (el.props as Record<string, unknown>)['data-persist'] !== undefined && (el.props as Record<string, unknown>)['data-persist'] !== false;

/** 남은 시간 표(인스턴스마다)를 모아 셈 · 시험용(빠진 알림의 남은 시간이 쌓이지 않는지 · Codex 46ae926e P3) */
const lefts = new Set<Map<string, number>>();
export const savedToastTimers = () => [...lefts].reduce((n, m) => n + m.size, 0);
const overs = new Set<Set<string>>();
/** 닫은 카드 열쇠 표 크기(시험용 · 빠진 알림 열쇠가 남지 않는지) */
export const savedToastOvers = () => [...overs].reduce((n, m) => n + m.size, 0);

/** 머리줄 메뉴와 상태 칸 사이 틈(양쪽 BAR_GAP_PAD 띄움). 무대(.proto) 좌표 · 못 재면(그리기 전 · jsdom) null */
export const BAR_GAP_PAD = 24;
export function barGap(band: HTMLElement | null): { left: number; width: number } | null {
  const bar = band?.closest('.proto')?.querySelector<HTMLElement>(':scope > .bar');
  if (!bar || !bar.offsetWidth) return null;
  const b = bar.getBoundingClientRect(), k = b.width / bar.offsetWidth;
  const box = (q: string) => Array.from(bar.querySelectorAll<HTMLElement>(q)).map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0);
  const tabs = box('.tabs > *'), rt = box('.rt > *');
  if (!k || !tabs.length || !rt.length) return null;
  const left = Math.ceil((Math.max(...tabs.map((r) => r.right)) - b.left) / k) + BAR_GAP_PAD, right = Math.floor((Math.min(...rt.map((r) => r.left)) - b.left) / k) - BAR_GAP_PAD;
  return { left, width: Math.max(0, right - left) };
}

/** 섬이 머리줄 아래로 내려온 자리(무대 좌표 · 남는 경고 + 지나가는 줄 두 줄 이상일 때). 머리줄 안이면 · 못 재면 null.
 *  폰 띠가 --fh-band-h 로 자리를 알리듯(PhoneBand), PC 는 --ap-isle-left · --ap-isle-right 로 알려 머리줄 바로 아래 띠(임무 탭 모의 실행 띠 등)가 그 가로 자리를 비킴 */
export function isleHang(band: HTMLElement | null): { left: number; right: number; bottom: number } | null {
  const isle = band?.querySelector<HTMLElement>(':scope > .isle'), bar = band?.closest('.proto')?.querySelector<HTMLElement>(':scope > .bar');
  if (!band || !isle || !bar || !bar.offsetWidth || !isle.offsetWidth) return null;
  // 섬 크기 · 자리는 offset(내려오기 움직임 transform 을 빼고 멈춘 자리) · 띠 자리만 화면 좌표를 무대 배율로
  const b = bar.getBoundingClientRect(), k = b.width / bar.offsetWidth, d = band.getBoundingClientRect();
  if (!k) return null;
  const left = (d.left - b.left) / k + isle.offsetLeft, bottom = (d.top - b.top) / k + isle.offsetTop + isle.offsetHeight;
  if (bottom <= bar.offsetHeight + 1) return null;
  return { left: Math.floor(left), right: Math.ceil(left + isle.offsetWidth), bottom: Math.ceil(bottom) };
}

/** 겹칠 때 섬에 남길 차례(앞이 높음 · R-11): 정지 · 경고 · 주의 · 끝남 · 조종권 · 안내 */
const TOAST_RANK: (IslandTone | 'info')[] = ['stop', 'warn', 'caution', 'done', 'lease', 'info'];
/** 같은 글은 이 시간 안에 종에 한 번만(띠에서 잠깐 빠졌다 다시 들어온 사건 · 다시 그려진 띠가 같은 알림을 또 적지 않게 · 데모 사건 창 5 분과 같음) */
export const BELL_SAME_MS = 5 * 60_000;
const bellSeen = new Map<string, number>();
/** 종에 남겨도 되는가(같은 글을 BELL_SAME_MS 안에 이미 남겼으면 아님) · 남기면 그 시각을 적음 */
function bellOnce(sig: string) {
  const now = Date.now(), at = bellSeen.get(sig);
  if (at != null && now - at < BELL_SAME_MS) return false;
  for (const [k, t] of bellSeen) if (now - t >= BELL_SAME_MS) bellSeen.delete(k);
  bellSeen.set(sig, now); return true;
}
/** 종이 이미 서버 목록으로 가진 줄(정지 잠금 알림 W184 · data-latch-note)은 종에 다시 적지 않음 */
const serverBell = (el: ReactElement) => (el.props as Record<string, unknown>)['data-latch-note'] !== undefined;
/** 머리줄 종(.bar 의 [data-bell] summary) 가운데까지의 거리(무대 px · 섬 · 줄 가운데에서). 종이 없거나 못 재면(그리기 전 · jsdom) null */
export function bellOffset(el: HTMLElement | null): { x: number; y: number } | null {
  const bell = el?.closest('.proto')?.querySelector<HTMLElement>(':scope > .bar [data-bell] > summary');
  if (!el || !bell || !el.offsetWidth) return null;
  const a = el.getBoundingClientRect(), b = bell.getBoundingClientRect(), k = a.width / el.offsetWidth;
  if (!k || !b.width) return null;
  return { x: Math.round((b.left + b.width / 2 - (a.left + a.width / 2)) / k), y: Math.round((b.top + b.height / 2 - (a.top + a.height / 2)) / k) };
}
/** 종으로 들어가는 꼴: 종 가운데로 줄며 옅어짐(CSS ap-isle-bell 이 --ap-bell-x · --ap-bell-y 를 씀). 종을 못 재면 위로(ap-isle-away · up) */
function aimBell(el: HTMLElement | null) {
  const o = bellOffset(el); if (!el) return false;
  if (!o) { el.style.removeProperty('--ap-bell-x'); el.style.removeProperty('--ap-bell-y'); return false; }
  el.style.setProperty('--ap-bell-x', `${o.x}px`); el.style.setProperty('--ap-bell-y', `${o.y}px`); return true;
}
type RowShot = { sig: string; node: HTMLElement; left: number; top: number; width: number; o: { x: number; y: number } };
/** 지금 섬(알약째)의 그림 · 자리(띠 기준 무대 px) · 종까지 거리. 덮일 때 그 줄은 이미 빠져 있으므로 그리기마다 미리 떠 둠. 못 재면 null.
 *  줄만 뜨면 섬 유리 바탕(.u4 .isle)이 없어 회색 덩어리로 날아갔다(motion-1203 프레임) → 섬째 뜬다 */
function shotRow(sig: string, row: HTMLElement | null, band: HTMLElement | null): RowShot | null {
  if (!row || !band || !row.isConnected || typeof row.animate !== 'function') return null;
  const o = bellOffset(row); if (!o) return null;
  const k = band.getBoundingClientRect().width / (band.offsetWidth || 1), r = row.getBoundingClientRect(), d = band.getBoundingClientRect();
  if (!k) return null;
  return { sig, node: row.cloneNode(true) as HTMLElement, left: (r.left - d.left) / k, top: (r.top - d.top) / k, width: r.width / k, o };
}
/** 덮인 줄: 빠지기 전 그림(ghost)을 같은 자리에 띄워 종으로 날린 뒤 지움(읽지 않음 · 누르지 않음). 움직임 줄이기 · 못 잰 줄이면 그림 없이 */
function flyGhost(shot: RowShot | null, band: HTMLElement | null) {
  if (!shot || !band || calm()) return null;
  const g = shot.node, o = shot.o;
  g.setAttribute('aria-hidden', 'true'); g.setAttribute('inert', ''); g.setAttribute('data-isle-ghost', '');
  for (const a of ['data-leave', 'data-drop', 'role', 'aria-live', 'data-app-isle']) g.removeAttribute(a);
  g.querySelectorAll('[data-leave],[data-drop]').forEach((x) => { x.removeAttribute('data-leave'); x.removeAttribute('data-drop'); });
  g.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
  Object.assign(g.style, { position: 'absolute', left: `${shot.left}px`, top: `${shot.top}px`, width: `${shot.width}px`, margin: '0', pointerEvents: 'none', boxSizing: 'border-box', animation: 'none', zIndex: '1' });
  band.appendChild(g);
  const a = g.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${o.x}px, ${o.y}px) scale(.12)`, opacity: 0 }], { duration: TOAST_LEAVE_MS, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' });
  const rm = () => g.remove(); a.onfinish = rm; a.oncancel = rm;
  return a;
}

function PcToasts({ children }: { children: ReactNode }) {
  const all = toCards(children);
  // 정지 결과를 한 장으로 묶음(모두 정지 열 대 = 한 장 열 줄 · 경고가 차례를 기다리지 않음)
  const lines = all.filter((c) => isStopLine(c.el)), rest = all.filter((c) => !isStopLine(c.el));
  const stopCard: Card | null = lines.length ? { key: 'stops', sig: `stops\u0000${lines.map((c) => c.sig).join('\u0001')}`, tone: 'safe',
    el: <div key="stops">{lines.map((c) => c.el)}</div> } : null;   // 그리는 것은 row(섬 정지 줄) · 이것은 글 견주기용
  const cards = stopCard ? [stopCard, ...rest] : rest;
  const hold = (c: Card) => (c === stopCard ? lines.some((l) => holds(l.el)) : holds(c.el));
  const sigs = cards.map((c) => c.sig);
  const born = useRef(new Map<string, number>());   // 알림(열쇠 + 글) → 처음 보인 차례
  // 머무는 시간: 마우스를 올린 동안은 멈추고, 떼면 남은 시간부터
  const left = useRef(new Map<string, number>());
  const over = useRef(new Set<string>());   // 사라진(닫은) 카드의 열쇠 · effect 정리가 남은 시간을 다시 적지 않게(Codex a58b14f9 P3)
  useEffect(() => { const m = left.current, o = over.current; lefts.add(m); overs.add(o); return () => { lefts.delete(m); overs.delete(o); }; }, []);
  const [done, setDone] = useState<string[]>([]);   // 보여 주고 사라진 알림 · 닫은 알림
  const [leaving, setLeaving] = useState(''), [hover, setHover] = useState(false), [open, setOpen] = useState(false);
  const [how, setHow] = useState<'bell' | 'up'>('bell');   // 사라지는 꼴: 때 지남 = 종으로 · 닫기 = 위로
  // 차례 번호는 늘기만(빠진 뒤 다시 들어온 같은 알림도 새 번호 · 남은 시간 열쇠가 겹치지 않게 · Codex P3)
  const seq = useRef(0);
  for (const s of sigs) if (!born.current.has(s)) born.current.set(s, ++seq.current);
  // 풀렸다 다시 생기면 새 알림 · 그 알림의 남은 시간도 함께 지움(일찍 빠진 알림이 표에 쌓이지 않게 · Codex 46ae926e P3)
  for (const s of [...born.current.keys()]) if (!sigs.includes(s)) { const k = `${s}\u0002${born.current.get(s)}`; left.current.delete(k); over.current.delete(k); born.current.delete(s); }
  useEffect(() => { setDone((d) => { const k = d.filter((s) => sigs.includes(s)); return k.length === d.length ? d : k; }); }, [sigs.join('|')]);   // eslint-disable-line react-hooks/exhaustive-deps
  const live = cards.filter((c) => !done.includes(c.sig));
  // 남는 경고: 한 장 위에 「경고 N」 · 펼치기(머리줄 오른쪽 상태 칸을 덮지 않게 한 자리)
  const held = live.filter(hold);
  // 지나가는 알림: 섬에는 한 장(R-11). 등급 높은 것 · 같은 등급이면 새것(위에서 내려와 덮음). 나머지는 종으로(아래 effect)
  // 정지 결과 한 장은 늘 맨 앞(보내는 중 · 잠금 확인이 끊김 알림 뒤에서 기다리지 않게)
  const toneOf = (c: Card): IslandTone | 'info' => (c === stopCard ? 'stop' : c.tone === 'safe' ? lineTone(c.el) : c.tone === 'ok' ? 'done' : c.tone);
  const rank = (c: Card) => TOAST_RANK.indexOf(toneOf(c));
  const queue = live.filter((c) => !hold(c)).sort((a, b) => rank(a) - rank(b) || born.current.get(b.sig)! - born.current.get(a.sig)!);
  const cur = queue[0];
  /** 종 목록에 남김(한 번 나온 알림마다 한 번 · 정지 결과 · 서버가 이미 가진 알림은 빼고) */
  const toBell = (c: Card) => {
    if (c === stopCard || serverBell(c.el) || !bellOnce(c.sig)) return;
    const { title, body } = splitNote(textOf(c.el).replace(/닫기\s*$/, '').trim());
    bellNote('', title, body);
  };
  // 사라진(닫은) 카드의 남은 시간은 지움: 남은 시간은 그 카드가 보이는 동안만(Codex 91f86314 P3)
  // 이미 빠진 알림(born 없음)은 열쇠를 적지 않음: `s\u0002undefined` 가 표에 남지 않게 (Codex P3)
  const end = (s: string) => { if (born.current.has(s)) { const k = `${s}\u0002${born.current.get(s)}`; left.current.delete(k); over.current.add(k); } setLeaving(''); setDone((d) => (d.includes(s) ? d : [...d, s])); };
  /** 사라짐: bell = 때 지남(종 목록에 남기고 종으로 들어감) · up = 닫기(남기지 않고 위로) */
  const leave = (s: string, to: 'bell' | 'up' = 'bell') => {
    const c = cards.find((x) => x.sig === s);
    if (to === 'bell' && c) toBell(c);
    const ms = calm() ? 0 : TOAST_LEAVE_MS; if (!ms) { end(s); return; } setHow(to); setLeaving(s);
  };
  // 덮이거나(같은 · 높은 등급이 새로 옴) 등급이 낮아 섬에 못 선 지나가는 알림은 바로 종으로(R-11). 덮인 줄은 그림이 종으로 날아감
  const bandEl = useRef<HTMLDivElement>(null), curRow = useRef<HTMLDivElement | null>(null), lastCur = useRef<RowShot | { sig: string; node?: undefined } | null>(null);
  const [drop, setDrop] = useState('');   // 덮으며 들어온 줄(그 줄만 위에서 내려옴 · 섬은 그대로)
  const others = queue.slice(1).map((c) => c.sig).join('\u0001');
  useLayoutEffect(() => {
    const prev = lastCur.current;
    if (prev && cur && prev.sig !== cur.sig && queue.some((c) => c.sig === prev.sig)) { if (prev.node) flyGhost(prev, bandEl.current); setDrop(cur.sig); }
    // 남는 경고가 같은 섬에 있으면 섬째 날리지 않음(그 경고까지 날아가 보임) · 줄만 바뀜
    const isle = bandEl.current?.querySelector<HTMLElement>(':scope > .isle') ?? null;
    lastCur.current = cur ? (isle?.querySelector('.iheld') ? null : shotRow(cur.sig, isle, bandEl.current)) ?? { sig: cur.sig } : null;
  });
  useEffect(() => {
    const rest = queue.slice(1);
    if (!rest.length) return;
    rest.forEach(toBell);
    if (leaving && rest.some((c) => c.sig === leaving)) setLeaving('');
    setDone((d) => [...d, ...rest.map((c) => c.sig).filter((s) => !d.includes(s))]);
  }, [others]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!cur || hover || leaving === cur.sig) return;
    // 남은 시간은 「이번에 나온 그 알림」 것만(열쇠 = 글 + 처음 보인 차례). 넣는 쪽이 뺐다가 다시 넣으면 새 차례라 TOAST_MS 를 다 씀(Codex P3)
    const s = cur.sig, n = born.current.get(s), k = `${s}\u0002${n}`, ms = left.current.get(k) ?? TOAST_MS, at = Date.now(); let fired = false;
    const t = setTimeout(() => { fired = true; left.current.delete(k); leave(s); }, ms);
    // 넣는 쪽이 이미 뺀 알림(차례 번호가 지워짐)은 남은 시간을 다시 적지 않음
    return () => { clearTimeout(t); if (!fired && born.current.get(s) === n && !over.current.has(k)) left.current.set(k, Math.max(0, ms - (Date.now() - at))); };
  }, [cur?.sig, hover, leaving]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => end(leaving), TOAST_LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 마우스를 올린 카드가 mouseleave 없이 빠지면(넣는 쪽이 뺌 · 닫기) 멈춤도 푼다 · 다음 카드가 영영 머물지 않게(Codex P2)
  useEffect(() => { setHover(false); }, [cur?.sig]);
  useEffect(() => { if (held.length < 2) setOpen(false); }, [held.length]);
  // 섬 한 자리(W126 · mai 01:48 R35): 카드 상자 대신 머리줄 아래 가운데 작은 섬(로봇 탭 섬과 같은 .isle · .irow · 아이콘). 한 알림 = 한 줄
  const row = (c: Card, extra: ReactNode = null, i?: number) => { const t = toneOf(c), me = c === cur;
    return <div key={c.sig} ref={me ? curRow : undefined} className="irow" data-tone={t} data-isle-row={c.tone} data-hold={hold(c) || undefined} data-i={i}
      data-drop={(me && drop === c.sig) || undefined} data-leave={leaving === c.sig ? how : undefined} onMouseEnter={hold(c) ? undefined : () => setHover(true)} onMouseLeave={hold(c) ? undefined : () => setHover(false)}>{lineIcon(t)}
      <div className="itx">{c === stopCard ? <div data-isle-stops>{lines.map((l) => <div key={l.key} className="ifeed">{isleLine(l.el)}</div>)}</div> : isleLine(c.el)}</div>
      {extra}
      {/* 줄이 제 「닫기」 를 가졌으면(권한 회수 · 놓친 요청 등) 하나만 */}
      {!/닫기/.test(textOf(c.el)) && <button type="button" className="ibtn" data-isle-x aria-label="알림 닫기" onClick={() => { if (hold(c)) end(c.sig); else leave(c.sig, 'up'); }}>닫기</button>}</div>; };
  // 머리줄 가운데 빈 자리(W128 · mai 02:43): 메뉴 끝 ~ 상태 칸 앞을 재어(무대 좌표) 그 안에 섬. 머리줄 칩 · 재개 · 돌려주기로 상태 칸이 늘어도 겹치지 않음
  const [gap, setGap] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const g = barGap(bandEl.current);
    if (g && (g.left !== gap?.left || g.width !== gap?.width)) setGap(g);
  });
  // 혼자 서는 줄(넣는 쪽이 단 data-solo · 스캔 「취소함」): 그 줄이 떠 있는 동안 남는 경고는 쉼 → 그 줄이 빠지면 다시(섬 한 줄 · 차례로 · W160 GATE 9e80e0c7). 정지 줄 · 「로봇에 닿을 길 없음」 은 쉬지 않음
  const solo = !!cur && (cur.el.props as Record<string, unknown>)['data-solo'] !== undefined;
  const heldOn = solo ? held.filter((c) => c === stopCard || (c.el.props as Record<string, unknown>)['data-stop-none'] !== undefined) : held;
  const shown = [...heldOn, ...(cur ? [cur] : [])];
  // 섬이 머리줄 밑으로 내려오면 그 가로 자리를 무대에 알림(머리줄 바로 아래 띠가 비킴 · 12/02 b96284f3 m08 「모의 실행 끝」 띠 가림). 섬 크기 바뀜도 따라감
  const putHang = () => {
    const band = bandEl.current, root = band?.closest<HTMLElement>('.proto'); if (!root) return;
    const h = isleHang(band);
    if (h) { root.style.setProperty('--ap-isle-left', `${h.left}px`); root.style.setProperty('--ap-isle-right', `${h.right}px`); }
    else { root.style.removeProperty('--ap-isle-left'); root.style.removeProperty('--ap-isle-right'); }
  };
  useLayoutEffect(putHang);   // 섬 글 · 줄 · 펼치기는 모두 이 칸을 다시 그리므로 그릴 때마다 잼(감시자 없음)
  useLayoutEffect(() => () => { const root = bandEl.current?.closest<HTMLElement>('.proto'); root?.style.removeProperty('--ap-isle-left'); root?.style.removeProperty('--ap-isle-right'); }, []);
  const tone = shown.length ? isleTop(shown.map((c) => { const t = toneOf(c); return t === 'info' ? null : t; })) : 'caution';
  // 남은 줄이 다 올라가는 중이면 섬째 위로(폰 알림처럼 · W180) · 남는 경고가 있으면 그 줄만
  const lifting = !!shown.length && shown.every((c) => leaving === c.sig);
  // 종으로 들어갈 때 섬(섬째) · 줄(남는 경고 아래 줄)에서 종 가운데까지를 잼(그리기 전 · 움직임이 시작되기 전에)
  useLayoutEffect(() => {
    if (!leaving || how !== 'bell') return;
    const el = lifting ? bandEl.current?.querySelector<HTMLElement>(':scope > .isle') ?? null : curRow.current;
    if (!aimBell(el)) el?.setAttribute('data-leave', 'up');
  }, [leaving, how, lifting]);
  return <div ref={bandEl} className="fh-band u4" role="status" data-band data-at="top-center" style={gap ? { left: `${gap.left}px`, width: `${gap.width}px` } : undefined}>
    {!!shown.length && <div className="isle" data-u4-alert="full" data-u4-alert-tone={tone} data-app-isle data-leave={lifting ? how : undefined}><div className="ibody"><div className="irows">
      {!!heldOn.length && <div className="iheld" data-held={heldOn.length} data-open={open || undefined}>
        {heldOn.map((c, i) => row(c, i === 0 && heldOn.length > 1 ? <button type="button" className="ibtn" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-held-toggle>{`경고 ${heldOn.length} · ${open ? '접기' : '펼치기'}`}</button> : null, i))}
      </div>}
      {cur && row(cur)}
    </div></div></div>}
  </div>;
}

// ── 섬 알림(W111 · 팀장 21:52 승인안): 로봇 뷰 위 가운데 다이나믹 아일랜드 한 자리 ──
// 단계: 정지 · 경고 = 풀릴 때까지 펼친 채, 주의 = 몇 초 펼친 뒤 알약, 조종권 = 알약, 넘기기 완료(done) = ISLAND_DONE_MS 펼친 뒤 접히고 종에 남음.
// 정보는 섬을 쓰지 않음(로봇 뷰 아래 한 줄 · robotu4). 지나가는 알림은 pushIsland 하나로 넣는다(로봇 조종 화면이 열려 있으면 섬, 늘 종에 남김 여부는 bell).
export type IslandTone = 'stop' | 'warn' | 'caution' | 'lease' | 'done';
/** 섬 알림 한 장: 단계 · 제목 · 설명 · 머무는 시간(ms · 없으면 단계 기본) · 종에 남김(없으면 done 만 남김) */
export type IslandNote = { tone: IslandTone; title: string; sub?: string; ms?: number; bell?: boolean;
  /** 종에만 남길 긴 설명(섬 줄에는 안 보임 · W128 「긴 설명은 종 안에만」) */ bellSub?: string; /** 같은 일을 종에 두 번 남기지 않는 열쇠(App 다른 탭 섬과 로봇 탭 섬이 같은 일을 알릴 때) */ bellKey?: string };
/** 넘기기 완료 같은 끝난 일 알림이 펼친 채 머무는 시간(승인 그림 s7_alert_kinds 「4 초 펼친 뒤 사라짐」) */
export const ISLAND_DONE_MS = 4000;
/** 한 번 일어난 경고(넘기기 실패 · 결과 모름 등 풀릴 상태가 없는 것)가 펼친 채 머무는 시간 · 종에도 남김 */
export const ISLAND_WARN_MS = 8000;
/** 주의가 펼친 채 머무는 시간 · 그 뒤 알약(승인 그림 「6 초 펼친 뒤 알약으로 줄어 남음」) */
export const ISLAND_CAUTION_MS = 6000;
type IslePush = IslandNote & { robots: string[] };
const isleSubs = new Set<(p: IslePush) => void>();
/** 종에 남긴 섬 알림(서버 알림과 따로 · 이 브라우저에서만 · 새로 고치면 사라짐) */
export type LocalBell = { id: string; robot: string; title: string; sub: string; at: number; read: boolean };
let bellLocal: LocalBell[] = [], bellSeq = 0;
const bellSubs = new Set<() => void>();
const bellBump = () => bellSubs.forEach((f) => f());
/** 섬 알림 넣기(한 곳): 그 로봇(들 · 넘기기는 넘긴 · 받은 두 로봇) 조종 화면이 열려 있으면 섬이 ms 동안 펼침 뒤 접힘, bell 이면 종에도 남김.
 *  넘기기 완료(W108): pushIsland(robotId, { tone: 'done', title: 'K-05 가 가스 점검을 이어 받았습니다', sub: 'K-03 은 충전 자리로' }) */
export function pushIsland(robot: string | string[], note0: IslandNote) {
  if (!note0.title) return;
  const note = sameNote(note0.sub ?? '', note0.title) ? { ...note0, sub: undefined } : note0;   // 설명이 제목과 같으면 제목 한 줄만(W118 · 같은 글 두 번 금지)
  const robots = typeof robot === 'string' ? [robot] : robot;
  isleSubs.forEach((f) => f({ ...note, robots }));
  if (note.bell ?? note.tone === 'done') bellNote(robots[0], note.title, note.bellSub ?? note.sub ?? '', note.bellKey);
}
const bellKeys = new Set<string>();
/** 종에만 남김(섬 줄 없음): 섬 줄은 짧은 글, 긴 까닭은 여기(W128). key 가 같으면 한 번만 */
export function bellNote(robot: string, title: string, sub = '', key?: string) {
  if (!title || (key && bellKeys.has(key))) return;
  if (key) bellKeys.add(key);
  bellLocal = [{ id: `isle-${++bellSeq}`, robot, title, sub, at: Date.now(), read: false }, ...bellLocal].slice(0, 20);
  bellBump();
}
/** 섬 글 견주기: 앞 ■ ▲ · 끝 마침표 · 띄어쓰기 차이는 같은 글로 본다 */
export const noteKey = (t: string) => t.replace(/^[■▲]\s*/, '').replace(/\s+/g, ' ').trim().replace(/[.。]$/, '');
/** 두 글이 같은 말인가(빈 글은 아님) */
export const sameNote = (a: string, b: string) => !!noteKey(a) && noteKey(a) === noteKey(b);
/** 섬을 그리는 로봇(그 로봇 조종 화면이 열림 · W118). App 은 이 로봇의 알림을 머리줄 상자 대신 섬으로 보낸다 */
const isleOpen = new Map<string, number>();
let isleOpenSnap: string[] = [];
const isleOpenSubs = new Set<() => void>();
const isleOpenBump = () => { isleOpenSnap = [...isleOpen.keys()]; isleOpenSubs.forEach((f) => f()); };
const isleOpenSub = (f: () => void) => { isleOpenSubs.add(f); return () => { isleOpenSubs.delete(f); }; };
/** 섬이 열린 로봇 id 목록 */
export const useIslandRobots = () => useSyncExternalStore(isleOpenSub, () => isleOpenSnap);
/** 섬이 열린 화면에서 머리줄 카드 대신 섬에 넣는 줄(W118 · mai 00:56: 로봇 탭의 STOP · 모두 정지 결과). 열쇠마다 줄 묶음 · null 이면 뺌 */
const feed = new Map<string, ReactElement[]>();
let feedSnap: ReactElement[] = [];
const feedSubs = new Set<() => void>();
const feedBump = () => { feedSnap = [...feed.values()].flat(); feedSubs.forEach((f) => f()); };
const feedSub = (f: () => void) => { feedSubs.add(f); return () => { feedSubs.delete(f); }; };
export function useIslandFeed(key: string, els0: ReactElement[] | null) {
  const els = els0 && els0.filter((e) => !blankLine(e));
  const sig = els ? els.map((e) => `${String(e.key)}\u0000${textOf(e)}\u0000${(e.props as Record<string, unknown>)['data-persist'] ? 1 : 0}`).join('\u0001') : '';
  useEffect(() => {
    if (!els?.length) return undefined;
    feed.set(key, els); feedBump();
    return () => { feed.delete(key); feedBump(); };
  }, [key, sig]);   // eslint-disable-line react-hooks/exhaustive-deps
}
/** 섬에 넣은 줄(섬 쪽이 읽음) */
export const useIslandFeedLines = () => useSyncExternalStore(feedSub, () => feedSnap);
/** 풀릴 때까지 남길 줄인가(data-persist) */
export const holdsLine = holds;
/** 줄 글(같은 열쇠여도 글이 바뀌면 새 알림) */
export const lineText = textOf;
/** 그 로봇에 넣은 섬 알림을 받는다(조종 화면 Body) · 받는 동안 그 로봇은 「섬이 열림」 */
export function useIslandPush(robot: string, f: (n: IslandNote) => void) {
  const cb = useRef(f); cb.current = f;
  useEffect(() => {
    const on = (p: IslePush) => { if (p.robots.includes(robot)) cb.current(p); };
    isleSubs.add(on); isleOpen.set(robot, (isleOpen.get(robot) ?? 0) + 1); isleOpenBump();
    return () => { isleSubs.delete(on); const n = (isleOpen.get(robot) ?? 1) - 1; if (n > 0) isleOpen.set(robot, n); else isleOpen.delete(robot); isleOpenBump(); };
  }, [robot]);
}
const bellSub = (f: () => void) => { bellSubs.add(f); return () => { bellSubs.delete(f); }; };
/** 종에 남긴 섬 알림 목록(최근 것이 앞) */
export const useLocalBell = () => useSyncExternalStore(bellSub, () => bellLocal);
/** 종에 남긴 섬 알림을 모두 읽음으로 */
export function readLocalBell() { if (bellLocal.some((x) => !x.read)) { bellLocal = bellLocal.map((x) => ({ ...x, read: true })); bellBump(); } }
/** 시험용: 종에 남긴 섬 알림 비우기 */
export function clearLocalBell() { bellLocal = []; bellKeys.clear(); bellSeen.clear(); bellBump(); }
