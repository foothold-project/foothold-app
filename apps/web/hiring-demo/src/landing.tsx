// 첫 화면: 두 갈래(체험 · 영상)와 90 초 흐름 안내.
import { DEMO_URL, EVIDENCE } from './media';

const FLOW = [
  { at: '0~20 초', what: '관제', body: '시뮬 로봇 여러 대의 배터리 · 상태 · 임무를 한 화면에서 비교합니다.' },
  { at: '20~45 초', what: '로봇', body: '지도와 라이다 · 관절 상태를 보고, 조종권과 정지 우선 규칙을 확인합니다.' },
  { at: '45~70 초', what: '임무 · 예행', body: '임무를 시간표에 넣고 하루 모의 실행을 돌려, 보고서에서 걸린 지점과 까닭을 봅니다.' },
  { at: '70~90 초', what: '기록', body: '지난 사건을 기록에서 다시 봅니다. 30 분 뒤 체험 전체가 처음 상태로 돌아갑니다.' },
];

export function Landing() {
  return <section className="hd-page hd-landing" aria-labelledby="hd-home-t">
    <div className="hd-hero">
      <p className="hd-kicker">FOOTHOLD · 사족보행 로봇 관제 · 임무 플랫폼</p>
      <h1 id="hd-home-t">여러 대의 로봇에게 임무를 맡기고, 미리 돌려 보고, 다시 확인하는 흐름을 90 초 안에 봅니다.</h1>
      <p>「채용 데모 체험」 은 운영 앱과 같은 화면을 데모 전용 서버에서 엽니다. 계정 없이 단추 한 번으로 들어가고, 모의 기체와 그 기록만 있으며 실제 로봇과 운영 서버에는 연결하지 않습니다.</p>
      <div className="hd-cta">
        <a className="btn pri hd-big" href={DEMO_URL} data-cta="try">채용 데모 체험</a>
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
