// 로봇 탭 알림 섬 「잠깐 펼쳐 보이기」(W108 임무 넘기기 끝 알림 · W109 「조종하려면 조종권 회수」 도 같은 장치).
// peekIsland(글) 를 부르면 머리 줄 가운데 작은 섬이 크게 펼쳐 글을 보인 뒤 원래 크기로 접혀 사라진다(애니메이션 · 컷 전환 없음 · u4.css .ipeek).
// 큰 보기에서도 같은 자리(키 줄 위). 움직임 줄이기 설정이면 접고 펴는 움직임 없이 같은 시간 동안 글만 보인다.
import { useEffect, useSyncExternalStore } from 'react';

/** 펼침 한 번의 길이(접힌 섬 → 펼침 → 머묾 → 접힘). u4.css @keyframes ipeek 와 같은 값 */
export const PEEK_MS = 3600;
type Peek = { text: string; n: number };
let cur: Peek | null = null, seq = 0;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

/** 섬을 한 번 펼쳐 글을 보임. 펼친 동안 다시 부르면 새 글로 처음부터 */
export function peekIsland(text: string) { cur = { text, n: ++seq }; tell(); }
/** 지금 펼친 글(없으면 null) · 시험용 */
export const islandPeek = () => cur?.text ?? null;

export function IslandPeek() {
  const p = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => cur);
  useEffect(() => {
    if (!p) return undefined;
    const t = window.setTimeout(() => { if (cur?.n === p.n) { cur = null; tell(); } }, PEEK_MS);
    return () => clearTimeout(t);
  }, [p]);
  return p ? <div key={p.n} className="ipeek" role="status" data-island-peek><span>{p.text}</span></div> : null;
}
