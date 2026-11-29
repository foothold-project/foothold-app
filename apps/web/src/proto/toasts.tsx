// 알림 한 자리(팀장 11-29 14:33): PC 는 머리줄 가운데(메뉴와 「로봇 n 대 연결」 사이 빈 자리)에서 위에서 아래로 내려오고,
// TOAST_MS 뒤 위로 올라가 사라진다. 여러 장이면 쌓지 않고 먼저 온 것부터 한 장씩 차례로. 마우스를 올린 동안은 시간을 멈춘다.
// 움직임 줄이기(prefers-reduced-motion)면 내려오기 · 올라가기 없이 나타나기 · 사라지기만.
// 정지 확인 같은 «상태» 는 알림이 아니라 로봇 상태 칸 · 배지에 남긴다(그 칸은 이 파일 밖). 여기 카드는 모두 같은 자리 · 같은 움직임.
// 글 · 단추 · 정지 동작은 App.tsx 와 화면들이 만든 그대로 넣고, 여기서는 보이는 방식만 정한다.
// 차례는 경고(▲) 먼저. 화면 안 알림(임무 · 기록 탭 등)은 useToast 로 같은 자리에 넣는다(흩어진 .toast 를 한 곳으로).
import { Children, isValidElement, useEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';

/** 카드 한 장이 머무는 시간(마우스 올림 동안은 멈춤) */
export const TOAST_MS = 6000;
/** 올라가 사라지는 움직임 시간(움직임 줄이기면 0) */
export const TOAST_LEAVE_MS = 280;

type Card = { key: string; sig: string; tone: 'info' | 'warn' | 'safe'; el: ReactElement };

/** 카드 글(같은 열쇠여도 글이 바뀌면 새 알림: 「▲ 출력이 아직…」 → 「■ 잠금과 멈춤 출력을 알렸습니다」) */
function textOf(n: ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textOf).join('');
  if (isValidElement(n)) return textOf((n.props as { children?: ReactNode }).children);
  return '';
}

function toCards(items: ReactNode): Card[] {
  const out: Card[] = [];
  Children.forEach(items, (el) => {
    if (!isValidElement(el)) return;
    const key = String(el.key ?? out.length);
    const t = (el.props as Record<string, unknown>)['data-tone'];
    out.push({ key, sig: `${key}\u0000${textOf(el)}`, tone: t === 'info' || t === 'warn' ? t : 'safe', el });
  });
  return out;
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

export function Toasts({ pc, children }: { pc: boolean; children: ReactNode }) {
  const more = useExtra();
  if (!pc) return <div className="fh-band" role="status" data-band>{children}{more}</div>;   // 폰은 예전 띠 그대로
  return <PcToasts>{children}{more}</PcToasts>;
}

function PcToasts({ children }: { children: ReactNode }) {
  const cards = toCards(children), sigs = cards.map((c) => c.sig);
  const born = useRef(new Map<string, number>());   // 알림(열쇠 + 글) → 처음 보인 차례
  const [done, setDone] = useState<string[]>([]);   // 보여 주고 사라진 알림 · 닫은 알림
  const [leaving, setLeaving] = useState(''), [hover, setHover] = useState(false);
  let n = born.current.size ? Math.max(...born.current.values()) : 0;
  for (const s of sigs) if (!born.current.has(s)) born.current.set(s, ++n);
  for (const s of [...born.current.keys()]) if (!sigs.includes(s)) born.current.delete(s);   // 풀렸다 다시 생기면 새 알림
  useEffect(() => { setDone((d) => { const k = d.filter((s) => sigs.includes(s)); return k.length === d.length ? d : k; }); }, [sigs.join('|')]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 차례: 먼저 온 것부터 한 장
  // 차례: 경고(▲ · 보내지 못함 · 닿지 않음 등)가 먼저, 같은 무게면 먼저 온 것부터 한 장(모두 정지 열 장 뒤에 실패 한 장이 기다리지 않게)
  const rank = (c: Card) => (c.tone === 'warn' || /^\s*▲/.test(textOf(c.el)) ? 0 : 1);
  const queue = cards.filter((c) => !done.includes(c.sig)).sort((a, b) => rank(a) - rank(b) || born.current.get(a.sig)! - born.current.get(b.sig)!);
  const cur = queue[0];
  const end = (s: string) => { setLeaving(''); setDone((d) => (d.includes(s) ? d : [...d, s])); };
  const leave = (s: string) => { const ms = calm() ? 0 : TOAST_LEAVE_MS; if (!ms) { end(s); return; } setLeaving(s); };
  // 머무는 시간: 마우스를 올린 동안은 멈추고, 떼면 남은 시간부터
  const left = useRef(new Map<string, number>());
  useEffect(() => {
    if (!cur || hover || leaving === cur.sig) return;
    const s = cur.sig, ms = left.current.get(s) ?? TOAST_MS, at = Date.now(); let fired = false;
    const t = setTimeout(() => { fired = true; left.current.delete(s); leave(s); }, ms);
    return () => { clearTimeout(t); if (!fired) left.current.set(s, Math.max(0, ms - (Date.now() - at))); };
  }, [cur?.sig, hover, leaving]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => end(leaving), TOAST_LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!cur) setHover(false); }, [cur]);
  return <div className="fh-band" role="status" data-band data-at="top-center" data-wait={queue.length > 1 ? queue.length - 1 : undefined}>
    {cur && <div key={cur.sig} className="ap-toast" data-toast={cur.tone} data-leave={leaving === cur.sig || undefined} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>{cur.el}
      {/* 카드가 제 「닫기」 를 가졌으면(권한 회수 · 놓친 요청 등) 하나만 */}
      {!/닫기/.test(textOf(cur.el)) && <button type="button" className="btn ap-toast-x" aria-label="알림 닫기" onClick={() => { left.current.delete(cur.sig); leave(cur.sig); }}>닫기</button>}</div>}
  </div>;
}
