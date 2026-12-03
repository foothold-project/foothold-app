// 앱 열기 QR 을 폰 기본 카메라로 읽으면 Android 는 공개 https 주소(#/link/…)를 브라우저로 연다(FIX-LIST 0131 7 · MB49).
// 로그인 · 합류 전에 설치된 FOOTHOLD 앱(foothold://link 처리기 · 운영자 앱 1.3.5)으로 넘길 길을 먼저 보인다.
// 조각(코드 · 키)은 이 모듈 메모리의 초대에서만 만든다(주소 기록 · 저장 0). 「이 브라우저에서 계속」 이면 예전 흐름 그대로
import { useEffect } from 'react';
import { useTheme } from '../../theme';
import { linkInvite, type LinkInvite } from '../../linkinvite';

export const appLink = (i: LinkInvite) => `foothold://link#${i.code}.${i.key}${i.robot ? `.${i.robot}` : ''}`;
export const inBrowserAndroid = () => /Android/i.test(navigator.userAgent) && !/FootholdApp\//.test(navigator.userAgent);
/** 지금 앱으로 넘길 초대(Android 브라우저 · 초대 있음 · 아직 브라우저를 고르지 않음) */
export const handOff = (stayed: boolean) => (!stayed && inBrowserAndroid() ? linkInvite() : null);

export function OpenInApp({ invite, stay, ready }: { invite: LinkInvite; stay: () => void; ready?: () => void }) {
  useEffect(() => { ready?.(); }, [ready]);   // 첫 화면 로고(fh-splash)를 거둔다(Login · Wait 와 같게)
  const light = useTheme()[1];
  // 로그인 전이라 앱 틀(무대) 밖: 화면 전체를 덮는다(PhoneLink 와 같은 꼴 · 밝기)
  return <section className={`proto pv u2 u2-offer link-phone${light ? ' light' : ''}`} style={{ position: 'fixed', inset: 0 }} aria-label="실기 로봇 추가" data-link-open-app>
    <div className="bgcam" />
    <div className="g dk top"><b>실기 로봇 추가</b></div>
    <div className="g dk side right" data-link-right>
      <div className="stp"><i>1</i>FOOTHOLD 앱으로 이어서 하기</div>
      <p className="link-empty" role="status">앱이 설치되어 있으면 앱에서 Wi-Fi 고르기와 로봇 등록을 이어 갑니다.</p>
      <a className="prim in-panel" style={{ textDecoration: 'none', display: 'grid', placeItems: 'center' }} href={appLink(invite)} data-link-app>앱으로 열기</a>
      <button type="button" className="field2 hotspot" onClick={stay} data-link-browser>이 브라우저에서 계속</button>
    </div>
  </section>;
}
