/** 시안 u13_4. 설치형 앱은 로봇 연결을 누르면 폰에서 발급한 QR을 바로 연다. */
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u13.css';
import './u13.app.css';
import type { Role } from '../fake';

export const NO_ROBOT_WHY = '노트북 화면의 QR 또는 6자리 코드로 로봇을 연결합니다. 처음 한 번만 합니다.';
export const noRobotTitle = (role: Role) => (role === 'ORG_ADMIN' ? '등록된 로봇이 없습니다' : '담당 로봇이 없습니다');

export function NoRobot({ role, light, add, sim, native }: { role: Role; light: boolean; add: () => void; sim?: () => void; native?: boolean }) {
  return <div className={`proto pv u13 u134${light ? ' light' : ''}`} aria-label="로봇 없음" data-u13="no-robot" data-native-phone={native || undefined}>
    <div className="bg" />
    <div className="g" style={{ left: '50%', top: '50%', transform: 'translate(-50%,-50%)', width: '360px', padding: '22px', borderRadius: '22px', textAlign: 'center' }}>
      <div style={{ width: '56px', height: '56px', margin: '0 auto', borderRadius: '18px', background: 'var(--pr)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 8px 18px rgba(14,127,99,.35)' }}>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '28px', height: '28px' }} aria-hidden="true"><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></svg></div>
      <h2 style={{ fontSize: '18px', fontWeight: 800, marginTop: '12px' }}>{native ? '등록된 로봇이 없습니다' : noRobotTitle(role)}</h2>
      <div style={{ fontSize: '12.5px', fontWeight: 600, color: '#5e6662', marginTop: '6px', lineHeight: 1.5 }}>{native ? '폰에 뜬 QR 을 로봇 앞 카메라에 보여 주면 연결됩니다. 처음 한 번만 합니다.' : NO_ROBOT_WHY}</div>
      <div className="u134-btns" style={{ marginTop: '14px' }}><button type="button" className="prim" id="go-add" onClick={add} data-robot-connect>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true"><path d="M5 12h14" /><path d="M12 5v14" /></svg>로봇 연결</button>
        {sim && <button type="button" className="sec" onClick={sim} data-sim-open>시뮬 로봇 띄우기</button>}</div>
    </div>
  </div>;
}
