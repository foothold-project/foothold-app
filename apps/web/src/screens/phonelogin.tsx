/** 폰 로그인 = 시안 u13_1 (proto/screens/u13_1_login.html) → 폰 가로는 시안 s6_login_ph_*_bevel(W120 · mai 00:55): 로고 · 칸 둘 · 로그인 단추만.
 *  칸 이름(아이디 · 비밀번호)은 칸 안 자리표시 글 · 읽기 프로그램에는 aria-label 로 같은 이름. 「로그인」 제목 · 계정 안내 줄은 시안에 없어 뺌.
 *  「비밀번호 바꾸기」 는 있던 기능이라 단추 아래 초록 한 줄로 남김(mai 01:23 · PC 와 같은 글 · 색) → 누르면 시안 u13_2 창(PhonePw).
 *  제출 · 로그인 요청 · 세션 처리 · 어느 칸이 틀렸는지는 session.tsx Login 그대로. 시안에 없는 오류 · 안내 한 줄은 시안의 .msg 결로 그렸다(u13.app.css).
 *  로고(W110 · 팀장 21:32) = 공식 primary 로고 · 「빛 받은 면」. 이 화면엔 .fh 가 없어 html data-theme 가 늘 밝음이라 tone 을 직접 준다.
 *  PC 로그인 카드는 session.tsx 몫 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u13.css';
import './u13.app.css';
import { usePwChange, type LoginBad } from '../loginform';
import { loginArtUrl, useLoginArtReady } from '../emptyart';
import { LoginGlow } from '../loginGlow';
import { BrandLogo } from '../BrandLogo';
import { DemoStart, demoMarker } from '../demo';

const OK = <path d="M20 6 9 17l-5-5" />;
const X = <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>;
/** 시안 u13_3 위 알림 글(시안 그대로) */
export const PW_DONE_PHONE = '바꿨습니다. 새 비밀번호로 로그인하세요';
const WARN = <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>;

/** note = 제출 전 받은 안내(로그인이 끝났습니다 등)라 오류 빨강이 아닌 중립 줄 */
export function PhoneLogin({ msg, bad, tick, busy, note, light, submit, done, ready }: { done?: () => void; msg?: string; bad: LoginBad; tick: number; busy: boolean; note?: boolean; light: boolean; submit: (e: FormEvent<HTMLFormElement>) => void; ready?: () => void }) {
  const user = useRef<HTMLInputElement>(null), pass = useRef<HTMLInputElement>(null), [foc, setFoc] = useState(''), [open, setOpen] = useState(false), [changed, setChanged] = useState(false), link = useRef<HTMLButtonElement>(null);
  const art = loginArtUrl('phone', light ? 'light' : 'dark');
  useLoginArtReady(art, ready);
  useEffect(() => { (bad === 'username' || bad === 'both' ? user : bad === 'password' ? pass : null)?.current?.focus(); }, [bad, tick]);
  const cls = (k: 'username' | 'password') => `inp${foc === k ? ' foc' : ''}${bad === k || bad === 'both' ? ' bad' : ''}`;
  const on = (k: string) => ({ onFocus: () => setFoc(k), onBlur: () => setFoc('') });
  // 칸 자리 · 크기 = 시안 s6_login_ph(844 × 390)에서 잰 값: 카드 338 폭 · 오른쪽 28 · 위아래 가운데 · 로고 높이 18 · 칸 46 · 사이 10 · 단추 46(u13.app.css) + 비밀번호 바꾸기 한 줄
  return <main className={`proto pv u13${light ? ' light' : ''}`} aria-label="로그인" data-u13="login">
    <div className="bg" style={{ ['--u13-art' as string]: `url(${art})` }} />
    <LoginGlow place="phone" tone={light ? 'light' : 'dark'} />
    <form className="g" data-login-glow-card onSubmit={submit} noValidate style={{ left: '50%', top: 'calc(50% + 16px)', transform: 'translate(-50%,-50%)', width: '338px', padding: '25px 25px 24px', borderRadius: '22px' }}>
      <div className="row"><span className="u13-logo"><BrandLogo kind="primary" h={18} lit tone={light ? 'light' : 'dark'} /></span></div>
      {msg && note && <p className="msg u13-note" role="alert" data-login-note style={{ marginTop: '12px' }}>{msg}</p>}
      {msg && !note && <p className="msg err" role="alert" data-login-err style={{ marginTop: '12px' }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true">{WARN}</svg>{msg}</p>}
      <div className="u13-fields" style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '23px' }}>
        <input id="u13-user" ref={user} className={cls('username')} name="username" autoComplete="username" placeholder="아이디" aria-label="아이디"
          aria-invalid={bad === 'username' || bad === 'both' || undefined} {...on('username')} />
        <input id="u13-pass" ref={pass} className={cls('password')} name="password" type="password" autoComplete="current-password" placeholder="비밀번호" aria-label="비밀번호"
          aria-invalid={bad === 'password' || bad === 'both' || undefined} {...on('password')} />
      </div>
      <button type="submit" className="prim" style={{ marginTop: '15px' }} id="go-login" disabled={busy}>{busy ? '로그인 중' : '로그인'}</button>
      <button ref={link} type="button" className="link u13-pw" id="go-pw" data-pw-link aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>비밀번호 바꾸기</button>
      {/* 채용 데모 게이트웨이가 넣은 표지가 있을 때만 · 운영 화면은 그대로 */}
      {demoMarker() && <DemoStart phone />}
    </form>
    {changed && !msg && <p className="msg ok" role="status" data-pw-changed style={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', top: '10px', zIndex: 3, whiteSpace: 'nowrap',
      ...(light ? {} : { color: '#8af5cd', backgroundColor: '#172d29' }) }}>
      <svg className="ic" viewBox="0 0 24 24" style={{ width: '15px', height: '15px' }} aria-hidden="true">{OK}</svg>{PW_DONE_PHONE}</p>}
    {/* 시안 u13_3: 바꾼 뒤 로그인 카드의 아이디 칸은 방금 바꾼 아이디로 채우고 비밀번호 칸으로(비밀번호는 채우지 않음) */}
    {open && <PhonePw light={light} close={() => { setOpen(false); link.current?.focus(); }} done={(id) => {
      setOpen(false);
      setChanged(true);
      done?.();
      if (user.current && id) user.current.value = id;
      if (pass.current) {
        pass.current.value = '';
        pass.current.focus();
      }
    }} />}
  </main>;
}

/** 시안 u13_2 아래 안내 글(시안 그대로). 스페이스 금지는 보낼 때 막고 그 칸 아래 오류로 알린다(loginform usePwChange) */
export const PW_NOTE_PHONE = '8 자 이상 입력하세요. 바꾸면 모든 기기에서 로그아웃됩니다.';
/** 시안 u13_2 비밀번호 바꾸기 창(가림 .veil · 560 폭 .g · 두 줄 두 칸). 값 확인 · 요청은 PC 창과 같은 usePwChange.
 *  시안 밖: 오류 한 줄(.msg.err 결). 아래 안내 글 = 시안 그대로(서버 /me/password 가 그 사용자의 모든 세션을 끊음 · revoke_user_sessions) */
function PhonePw({ close, done, light }: { close: () => void; done: (id: string) => void; light: boolean }) {
  const idOf = useRef<() => string>(() => '');
  const { err, bad, busy, refs, submit } = usePwChange(() => done(idOf.current())), title = useId();
  idOf.current = () => refs.id.current?.value.trim() ?? '';
  const helpColor = light ? '#5e6662' : '#c9d2db';
  const field = (k: 'id' | 'cur' | 'new' | 'again', label: string, name: string, type: string, auto: string) => <div><label className="lab" htmlFor={`u132-${k}`} style={{ color: helpColor }}>{label}</label>
    <input id={`u132-${k}`} ref={refs[k]} className={`inp${bad === k || (bad === 'both' && (k === 'id' || k === 'cur')) ? ' bad' : ''}`} name={name} type={type} autoComplete={auto} autoFocus={k === 'id'}
      aria-invalid={bad === k || (bad === 'both' && (k === 'id' || k === 'cur')) || undefined} /></div>;
  return <>
    <div className="veil" onClick={() => !busy && close()} />
    <div className={`g${light ? '' : ' dk'}`} role="dialog" aria-modal="true" aria-labelledby={title} data-u13="password" onKeyDown={(e) => { if (e.key === 'Escape' && !busy) close(); }}
      style={{ left: '50%', top: '50%', transform: 'translate(-50%,-50%)', width: '560px', maxWidth: 'calc(100% - 24px)', maxHeight: 'calc(100% - 24px)', overflowY: 'auto', padding: '18px 20px', borderRadius: '22px', zIndex: 6 }}>
      <form onSubmit={submit} noValidate>
        <div className="row" style={{ justifyContent: 'space-between' }}><span style={{ fontSize: '17px', fontWeight: 800 }} id={title}>비밀번호 바꾸기</span>
          <button type="button" className="link" id="go-x" aria-label="닫기" onClick={close} disabled={busy}><svg className="ic" viewBox="0 0 24 24" style={{ width: '20px', height: '20px' }} aria-hidden="true">{X}</svg></button></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '9px 12px', marginTop: '12px' }}>
          {field('id', '아이디', 'pw-id', 'text', 'username')}
          {field('cur', '현재 비밀번호', 'pw-cur', 'password', 'current-password')}
          {field('new', '새 비밀번호', 'pw-new', 'password', 'new-password')}
          {field('again', '새 비밀번호 확인', 'pw-again', 'password', 'new-password')}
        </div>
        {err && <p className="msg err" role="alert" data-pw-err style={{ marginTop: '10px' }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true">{WARN}</svg>{err}</p>}
        <p style={{ fontSize: '11.5px', fontWeight: 600, color: helpColor, marginTop: '10px' }} data-pw-rule>{PW_NOTE_PHONE}</p>
        <div style={{ display: 'flex', gap: '10px', marginTop: '12px' }}><button type="button" className="sec" style={{ flex: 1, color: '#1f2421' }} id="go-cancel" onClick={close} disabled={busy}>취소</button>
          <button type="submit" className="prim" style={{ flex: 1 }} id="go-change" disabled={busy}>{busy ? '바꾸는 중' : '바꾸기'}</button></div>
      </form>
    </div>
  </>;
}
