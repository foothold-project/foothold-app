/** 폰 4 판 조종 화면 조각(팀장 12/03 07:48 · 시안 d1~d3): 작은 칸 고르개(숫자 · 키 안내 없음) · START 세로 목록.
 *  고르개는 작은 칸 보기만 고르고(큰 칸은 카메라로 돌아옴), 목록은 고르면 기존 모드 바꾸기 길(drive gaitRef = 확인 창)을 그대로 부른다 */
import { GAITS, GAIT_NOTE } from '../gait';
import type { GaitName } from '../../../contracts/ts';
import './phonev4.css';

export type P4Sub = 'lidar' | 'depth' | 'map' | '3d';
export const P4_SUBS: Record<P4Sub, string> = { lidar: '라이다', depth: '깊이', map: '지도', '3d': '3D' };

/** 작은 칸 아래 고르개(시안 .vsel). has = 지금 쓸 수 있는 보기만 */
export function SubPick({ cur, has, pick, light }: { cur: P4Sub; has: P4Sub[]; pick: (v: P4Sub) => void; light: boolean }) {
  if (has.length < 2) return null;
  return <div className={`g${light ? '' : ' dk'} p4-vsel`} role="group" aria-label="작은 칸 보기" data-u1-subpick>
    {has.map((v) => <button key={v} type="button" aria-pressed={v === cur} className={v === cur ? 'on' : undefined} onClick={() => pick(v)} data-u1-sub={v}>{P4_SUBS[v]}</button>)}
  </div>;
}

/** START 단추 왼쪽으로 펼치는 세로 목록(시안 d3 .mlist): 맨 위 지금 모드, 아래 다른 모드. 로봇이 못 쓰는 모드는 흐리고 못 고름(확인 창과 같은 규칙) */
export function ModeList({ cur, avail, pick, close, light }: { cur: GaitName | null; avail?: readonly string[] | null; pick: (g: GaitName) => void; close: () => void; light: boolean }) {
  const now = GAITS.find((x) => x.g === cur), rest = [...GAITS].filter((x) => x.g !== cur).sort((a, b) => ORDER.indexOf(a.g) - ORDER.indexOf(b.g));
  return <div className={`g${light ? '' : ' dk'} p4-mlist`} role="menu" aria-label="걷기 모드" data-u1-modelist onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
    {now && <><div className="cap">지금 모드</div>
      <button type="button" role="menuitemradio" aria-checked className="m cur" onClick={close} data-u1-gait-cur={now.g}><b>{now.name}</b><span>{GAIT_NOTE[now.g]}</span>
        <svg className="p4-ic" viewBox="0 0 24 24" style={{ width: 16, height: 16 }} aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></button>
      <div className="sep" /></>}
    <div className="cap">{now ? '다른 모드' : '걷기 모드'}</div>
    {rest.map((x) => { const off = !!avail && !avail.includes(x.g);
      return <button key={x.g} type="button" role="menuitemradio" aria-checked={false} aria-disabled={off || undefined} className={`m${off ? ' off' : ''}`} data-u1-gait-pick={x.g}
        onClick={() => { if (!off) { close(); pick(x.g); } }}><b>{x.name}</b><span>{GAIT_NOTE[x.g]}</span></button>; })}
  </div>;
}
/** 목록 차례(시안 d3: START 다음 AME-2 · Classic · Sports) */
const ORDER: GaitName[] = ['start', 'ame2', 'classic', 'sport'];
