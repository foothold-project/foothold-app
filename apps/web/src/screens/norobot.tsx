/** 폰 로봇 없음 = 시안 u13_4 (proto/screens/u13_4_no_robot.html). 화면 마크업은 시안 body 를 옮긴 것(태그 · class · 순서 · 글 그대로), 단추 div 는 button.
 *  앱 머리줄은 시안에 없어 이 화면에서 숨긴다(u13.app.css). 「로봇 연결」은 로봇 연결 화면의 «+ 로봇 연결하기»와 같은 길(drive.tsx Connect: 앱 밖 = 새 로봇 추가 pairing.tsx, 앱 안 = 고르기).
 *  설명 글은 시안 그대로(노트북 6자리 코드는 다음 화면 u2_1 의 6 자리 칸). 제목만 앱 사실에 맞췄다: 운영자는 담당 로봇만 보므로 「담당 로봇이 없습니다」.
 *  시안에 없는 「시뮬 로봇 띄우기」 단추는 뺐다(sim 은 부르는 쪽이 아직 넘겨 받기만 함).
 *  조종권을 요청할 남의 로봇이 있으면 카드 아래 한 줄(시안 .link 결 · 시안 밖)로 옛 목록 화면(요청 목록 · 시뮬)을 연다(u13_4 재검 W25).
 *  머리줄을 숨기므로 오른쪽 위에 작은 ⋯ 하나(시안 밖 · mai 17:22 결정 5): 안에는 「로그아웃」 만. 시안 결을 해치지 않게 작고 조용하게(u13.app.css .u134-more) */
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u13.css';
import './u13.app.css';
import { loginArtUrl } from '../emptyart';
import type { Role } from '../fake';

export const NO_ROBOT_WHY = '폰에 뜬 QR 을 로봇 앞 카메라에 보여 주면 연결됩니다. 처음 한 번만 합니다.';
export const noRobotTitle = (role: Role) => (role === 'ORG_ADMIN' ? '등록된 로봇이 없습니다' : '담당 로봇이 없습니다');

export function NoRobot({ role, light, add, borrow, logout, demoMap }: { role: Role; light: boolean; add?: () => void; demoMap?: () => void; sim?: () => void; borrow?: { n: number; open: () => void }; logout?: () => void }) {
  return <div className={`proto pv u13 u134${light ? ' light' : ''}`} aria-label="로봇 없음" data-u13="no-robot">
    <div className="bg" style={demoMap ? { backgroundImage: 'url(' + loginArtUrl('phone', light ? 'light' : 'dark') + ')' } : undefined} />
    {logout && <details className="u134-more" data-u134-more>
      <summary aria-label="더 보기"><svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }} aria-hidden="true"><circle cx="5" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="19" cy="12" r="1.2" fill="currentColor" /></svg></summary>
      <div className="u134-menu">{demoMap && <button type="button" onClick={demoMap}>지도</button>}<button type="button" onClick={logout} data-u134-logout>로그아웃</button></div></details>}
    <div className="g" style={{ left: '50%', top: '50%', transform: 'translate(-50%,-50%)', width: '360px', padding: '22px', borderRadius: '22px', textAlign: 'center' }}>
      <div style={{ width: '56px', height: '56px', margin: '0 auto', borderRadius: '18px', background: 'var(--pr)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 8px 18px rgba(14,127,99,.35)' }}>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '28px', height: '28px' }} aria-hidden="true"><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></svg></div>
      <h2 style={{ fontSize: '18px', fontWeight: 800, marginTop: '12px' }}>{noRobotTitle(role)}</h2>
      <div className="u134-why" style={{ fontSize: '12.5px', fontWeight: 600, color: '#5e6662', marginTop: '6px', lineHeight: 1.5 }}>{demoMap ? '공개 데모에서 로봇 연결과 조종은 제공하지 않습니다.' : NO_ROBOT_WHY}</div>
      {add && <button type="button" className="prim" style={{ marginTop: '14px' }} id="go-add" onClick={add} data-robot-connect>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true"><path d="M5 12h14" /><path d="M12 5v14" /></svg>로봇 연결</button>}
      {borrow && <button type="button" className="link u134-borrow" onClick={borrow.open} data-borrow-open>조종권을 요청할 수 있는 로봇 <b>{borrow.n}</b></button>}
    </div>
  </div>;
}
