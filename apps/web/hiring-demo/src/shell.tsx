// 데모 머리줄과 전 화면 띠. 운영 앱 머리줄(shell.css .fh-head · .fh-tabs)과 같은 자리 · 같은 모양을 쓰되,
// 계정 · 연결 표시 자리에는 「모의 기체 · 실제 로봇 미연결」 을 둔다.
import type { ReactNode } from 'react';
import { logoDark } from './media';

export type Route = 'home' | 'video' | 'try';
export const go = (r: Route) => { location.hash = r === 'home' ? '#/' : `#/${r}`; };

export function Shell({ route, children, right }: { route: Route; children: ReactNode; right?: ReactNode }) {
  return <div className="fh hd" data-layout="pc">
    <div className="hd-top">
    <header className="fh-head hd-head">
      <a href="#/" className="hd-logo" aria-label="FOOTHOLD 채용 데모 첫 화면"><img src={logoDark} alt="FOOTHOLD" height={18} /></a>
      <nav className="fh-tabs hd-nav" aria-label="데모 화면">
        <a className={`tab${route === 'home' ? ' cur' : ''}`} href="#/">처음</a>
        <a className={`tab${route === 'try' ? ' cur' : ''}`} href="#/try">채용 데모 체험</a>
        <a className={`tab${route === 'video' ? ' cur' : ''}`} href="#/video">영상으로 보기</a>
      </nav>
      <div className="fh-rt hd-rt">{right}</div>
    </header>
    <MockBand />
    </div>
    <main className="hd-main">{children}</main>
  </div>;
}

/** 전 화면 띠. 어느 화면에서도 빠지지 않는다 (시험이 본다) */
export function MockBand() {
  return <div className="hd-band" role="note" data-mock-band>
    <span className="hd-band-dot" aria-hidden />
    <b>모의 기체 · 실제 로봇 미연결</b>
    <span>이 쪽은 운영 서버 · 로봇 · 카메라에 연결하지 않습니다. 바꾸는 값은 이 브라우저 탭 안에만 남습니다.</span>
  </div>;
}

export function SourceTag({ kind, label }: { kind: 'synthetic' | 'recording' | 'sim'; label: string }) {
  return <span className="hd-src" data-src={kind}>{label}</span>;
}
