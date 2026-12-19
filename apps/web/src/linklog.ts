/** 이 기기가 겪은 서버 실시간 연결 끊김 기록(설정 > 현장 연결 「최근 끊김」 · B5 12/02). rt.ts setLink 이 열림 ↔ 끊김 바뀜마다 부른다.
 *  서버에는 이 기록이 없어 이 브라우저에만 둔다(localStorage · 20 줄). 끊긴 동안은 열린 줄 하나(end 없음) */
import type { Link } from './rt';

export type LinkCut = { start: number; end?: number; why?: string; denied?: boolean };
const KEY = 'fh.linkcuts', MAX = 20;
export const linkCuts = (): LinkCut[] => {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x?.start === 'number') : []; }
  catch { return []; }
};
const put = (list: LinkCut[]) => { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* 저장 공간이 없으면 기록만 못 함 */ } };
const cut = (at: Link['at']) => at === 'lost' || at === 'denied';
/** prev → next. 열림에서 끊김으로 = 새 줄, 끊김에서 열림으로 = 열린 줄 닫기 */
export function noteLink(prev: Link, next: Link, now = Date.now()) {
  if (prev.at === 'open' && cut(next.at)) put([{ start: now, why: next.short ?? next.why, denied: next.at === 'denied' }, ...linkCuts()]);
  else if (cut(prev.at) && next.at === 'open') {
    const [top, ...rest] = linkCuts();
    if (top && top.end == null) put([{ ...top, end: now }, ...rest]);
  }
}
