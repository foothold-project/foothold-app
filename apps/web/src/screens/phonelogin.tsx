/** 폰 로그인 = 시안 u13_1 (proto/screens/u13_1_login.html) → 폰 가로는 시안 s6_login_ph_*_bevel(W120 · mai 00:55): 로고 · 칸 둘 · 로그인 단추만.
 *  칸 이름(아이디 · 비밀번호)은 칸 안 자리표시 글 · 읽기 프로그램에는 aria-label 로 같은 이름. 「로그인」 제목 · 아래 줄(비밀번호 바꾸기 · 계정 안내)은 시안에 없어 뺌.
 *  제출 · 로그인 요청 · 세션 처리 · 어느 칸이 틀렸는지는 session.tsx Login 그대로. 시안에 없는 오류 · 안내 한 줄은 시안의 .msg 결로 그렸다(u13.app.css).
 *  로고(W110 · 팀장 21:32) = 공식 primary 로고 · 「빛 받은 면」. 이 화면엔 .fh 가 없어 html data-theme 가 늘 밝음이라 tone 을 직접 준다.
 *  PC 로그인 카드는 session.tsx 몫 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u13.css';
import './u13.app.css';
import type { LoginBad } from '../loginform';
import { loginArtUrl } from '../emptyart';
import { BrandLogo } from '../BrandLogo';

const WARN = <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>;

/** note = 제출 전 받은 안내(로그인이 끝났습니다 등)라 오류 빨강이 아닌 중립 줄 */
export function PhoneLogin({ msg, bad, tick, busy, note, light, submit }: { msg?: string; bad: LoginBad; tick: number; busy: boolean; note?: boolean; light: boolean; submit: (e: FormEvent<HTMLFormElement>) => void }) {
  const user = useRef<HTMLInputElement>(null), pass = useRef<HTMLInputElement>(null), [foc, setFoc] = useState('');
  useEffect(() => { (bad === 'username' || bad === 'both' ? user : bad === 'password' ? pass : null)?.current?.focus(); }, [bad, tick]);
  const cls = (k: 'username' | 'password') => `inp${foc === k ? ' foc' : ''}${bad === k || bad === 'both' ? ' bad' : ''}`;
  const on = (k: string) => ({ onFocus: () => setFoc(k), onBlur: () => setFoc('') });
  // 칸 자리 · 크기 = 시안 s6_login_ph(844 × 390)에서 잰 값: 카드 338 × 256 · 오른쪽 28 · 위아래 가운데 · 로고 높이 18 · 칸 46 · 사이 10 · 단추 46(u13.app.css)
  return <main className={`proto pv u13${light ? ' light' : ''}`} aria-label="로그인" data-u13="login">
    <div className="bg" style={{ ['--u13-art' as string]: `url(${loginArtUrl('phone', light ? 'light' : 'dark')})` }} />
    <form className="g" onSubmit={submit} noValidate style={{ left: '50%', top: 'calc(50% + 16px)', transform: 'translate(-50%,-50%)', width: '338px', padding: '25px 25px 24px', borderRadius: '22px' }}>
      <div className="row"><span className="u13-logo"><BrandLogo kind="primary" h={18} lit tone={light ? 'light' : 'dark'} /></span></div>
      {msg && note && <p className="msg u13-note" role="alert" data-login-note style={{ marginTop: '12px' }}>{msg}</p>}
      {msg && !note && <p className="msg err" role="alert" data-login-err style={{ marginTop: '12px' }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true">{WARN}</svg>{msg}</p>}
      <div className="u13-fields" style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '23px' }}>
        <input id="u13-user" ref={user} className={cls('username')} name="username" autoComplete="username" autoFocus placeholder="아이디" aria-label="아이디"
          aria-invalid={bad === 'username' || bad === 'both' || undefined} {...on('username')} />
        <input id="u13-pass" ref={pass} className={cls('password')} name="password" type="password" autoComplete="current-password" placeholder="비밀번호" aria-label="비밀번호"
          aria-invalid={bad === 'password' || bad === 'both' || undefined} {...on('password')} />
      </div>
      <button type="submit" className="prim" style={{ marginTop: '15px' }} id="go-login" disabled={busy}>{busy ? '로그인 중' : '로그인'}</button>
    </form>
  </main>;
}
