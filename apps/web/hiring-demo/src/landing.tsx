// 첫 화면: 두 갈래(체험 · 영상)와 90 초 흐름 안내.
import { EVIDENCE } from './media';

const FLOW = [
  { at: '0~20 초', what: '관제', body: '모의 기체 여러 대의 배터리 · 상태 · 임무를 비교하고 한 대를 고릅니다.' },
  { at: '20~45 초', what: '로봇', body: '지도와 Depth · LiDAR · RGB · 관절 상태를 열고, 조종권과 정지 우선 규칙을 가상 입력으로 확인합니다.' },
  { at: '45~70 초', what: '임무 · 예행', body: '샘플 임무를 시간표에 넣고 예행을 돌려, 보고서에서 걸린 지점과 까닭을 봅니다.' },
  { at: '70~90 초', what: '기록', body: '그 시점의 화면과 상태를 기록에서 다시 보고, 첫 장면으로 되돌립니다.' },
];

export function Landing({ tryReady }: { tryReady: boolean }) {
  return <section className="hd-page hd-landing" aria-labelledby="hd-home-t">
    <div className="hd-hero">
      <p className="hd-kicker">FOOTHOLD · 사족보행 로봇 관제 · 임무 플랫폼</p>
      <h1 id="hd-home-t">여러 대의 로봇에게 임무를 맡기고, 미리 돌려 보고, 다시 확인하는 흐름을 90 초 안에 봅니다.</h1>
      <p>계정 없이 이 브라우저에서 바로 열립니다. 실제 로봇과 운영 서버에는 연결하지 않으며, 모의 기체와 샘플 상태만 움직입니다.</p>
      <div className="hd-cta">
        {tryReady
          ? <a className="btn pri hd-big" href="#/try" data-cta="try">채용 데모 체험</a>
          : <span className="btn hd-big" aria-disabled="true" data-cta="try" title="체험 화면은 아직 이 판에 없습니다">채용 데모 체험 · 준비 중</span>}
        <a className="btn hd-big" href="#/video" data-cta="video">영상으로 보기</a>
      </div>
    </div>
    <div className="hd-flow lv-card" aria-label="90 초 흐름">
      {FLOW.map((f) => <div key={f.at} className="hd-flow-row"><span className="hd-mu">{f.at}</span><b>{f.what}</b><p>{f.body}</p></div>)}
    </div>
    <footer className="hd-foot">
      <span className="hd-mu">근거</span>
      {EVIDENCE.map((e) => <a key={e.href} href={e.href} target="_blank" rel="noopener noreferrer">{e.label}</a>)}
    </footer>
  </section>;
}
