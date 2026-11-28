// 아이폰식 배터리(팀장 11-29 05:24 D2): 전지 그림 안에 정수 % 숫자 + 남은 만큼 게이지. 20 % 아래 빨강, 충전 중이면 번개와 초록 게이지.
// % 규칙은 fake.ts batPct(0 초과 1 미만 = 1, 나머지 내림) 하나. 값이 없으면 그림을 그리지 않고 부르는 쪽이 「없음」 을 적는다
import { batPct } from '../../fake';

export const BAT_LOW = 20;
const BOLT = <svg className="bat-bolt" viewBox="0 0 10 14" aria-hidden="true"><path d="M6 0 0 8h4l-1 6 6-8H5z" /></svg>;
export function Battery({ v, charging = false }: { v: number; charging?: boolean }) {
  const p = batPct(v), low = p < BAT_LOW;
  return <span className={`bat${low ? ' low' : ''}${charging ? ' chg' : ''}`} role="img" aria-label={`배터리 ${p} %${charging ? ' · 충전 중' : ''}`} data-bat={p} data-charging={charging || undefined}>
    <span className="bat-body"><span className="bat-fill" style={{ width: `${Math.min(100, Math.max(0, p))}%` }} /><span className="bat-n">{charging && BOLT}{p}</span></span><span className="bat-nub" /></span>;
}
