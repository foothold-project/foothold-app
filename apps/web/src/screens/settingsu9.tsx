/** 설정 탭 = 시안 u9 (proto/screens/u9_1 ~ u9_9). 화면 마크업은 시안 body 를 기계적으로 옮긴 것(태그 · class · 순서 · 글 그대로),
 *  시안 머리줄(.bar)은 앱 머리줄 몫이라 뺐다. 고정 글 자리만 서버 값으로 바꾸고, 서버에 값이 없는 자리는 비우거나 까닭 한 줄(W183: 빈 상태 글 · 「서버에 값 없음」 없음) */
import { KindIcon } from './u4/kindicon';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import '../proto/ui.pv.css';
import '../proto/pc.pv.css';
import '../proto/dark.pv.css';
import '../proto/light.pv.css';
import './settingsu9.css';
import './settingsu9.app.css';
import { api, expireAuth, voiceFeature, type ApiFail } from '../api';
import type { Event as FhEvent, Session, User as ApiUser } from '../../../contracts/ts';
import type { User } from '../fake';
import type { Ctx } from '../screens';
import { Account as AccountDetail, failText, OrgPage, PW_DONE, TAKEN, tempPassword } from './settings';
import { PushSettings } from './pushSettings';
import { NotificationPreferences } from './notification-preferences';
import { setThemePref, useTheme, type ThemePref } from '../theme';
import { setLang, useLang, type Lang } from '../lang';
import { usePad } from '../gamepad';
import { VoiceGuide, VOICE_DIRECT } from './voice-guide';
import { useMicTest, useVoicePref, voicePref, VOICE_NO_SERVER } from '../voice';
import { Crowd, Network, System, ONLY_ADMIN, LOG_LOADING, Pager, Why, accountEvents, grow, md, more, useLoad, useOrgSettings, when } from './field-settings';
import { perWith } from './pageturn';

export { NO, netCheck, when } from './field-settings';

export type Page = 'account' | 'users' | 'network' | 'crowd' | 'robot' | 'safety' | 'alerts' | 'clip' | 'controls' | 'display' | 'voice' | 'demo' | 'system';

export function SettingsU9(c: Pick<Ctx, 'user' | 'setMe' | 'refresh' | 'cancel'> & { logout?: () => void; initial?: Page; pw?: boolean; /** 현장 연결 「로봇이 서버에 붙음」 = 머리줄 연결 수 / 그 목록 수(App pool) */ online?: number; total?: number }) {
  const admin = c.user.role === 'ORG_ADMIN', [page, setPage] = useState<Page>(c.initial ?? 'account'), [pw, setPw] = useState(!!c.pw), light = useTheme()[1];
  const at = page === 'demo' ? 'display' : page;
  // 고른 항목 = page(데모 로봇 표시는 표시 화면을 같이 쓰지만 항목은 따로 고른 것으로 보인다).
  // 음성 명령은 왼쪽 항목이 없고 조작 › 음성 카드의 「음성 명령」 으로 들어간다(W54 · 팀장 11:32) → 그동안 조작을 고른 것으로
  const on = page === 'voice' ? 'controls' : page;
  const ni = (id: string) => ({ className: on === id ? 'ni on' : 'ni', id: `nav-${id}`, role: 'tab', 'aria-selected': on === id, tabIndex: on === id ? 0 : -1,
    hidden: id === 'users' && !admin, onClick: () => setPage(id as Page) });
  // 고른 항목을 보이는 곳으로(좁은 창). 처음 열 때는 밀지 않는다
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } document.getElementById(`nav-${page}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [page]);
  // 항목 목록 키(WAI-ARIA tabs): 화살표 앞뒤(끝에서 돌아감) · Home · End, 고르면서 초점도 옮긴다. 운영자는 «총괄만» 항목을 건너뛴다(누르면 열리기는 함)
  const key = (e: KeyboardEvent) => {
    const keys = PAGES.filter((id) => admin || !ADMIN_ONLY.includes(id)), p = PAGES.indexOf(on);
    const after = keys.filter((id) => PAGES.indexOf(id) > p), before = keys.filter((id) => PAGES.indexOf(id) < p);
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? after[0] ?? keys[0] : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? before[before.length - 1] ?? keys[keys.length - 1]
      : e.key === 'Home' ? keys[0] : e.key === 'End' ? keys[keys.length - 1] : null;
    if (!to) return;
    e.preventDefault(); setPage(to); document.getElementById(`nav-${to}`)?.focus();
  };
  return <div className={`proto u9${light ? ' light' : ''}`} data-u9={at}>
    <Nav ni={ni} onKey={key} />
    {at === 'account' && <Account user={c.user} admin={admin} cancel={c.cancel} logout={c.logout} openPw={() => setPw(true)} setMe={c.setMe} />}
    {at === 'users' && admin && <Users me={c.user} cancel={c.cancel} />}
    {at === 'network' && <Network admin={admin} cancel={c.cancel} online={c.online} total={c.total} />}
    {at === 'alerts' && <Alerts admin={admin} cancel={c.cancel} />}
    {at === 'display' && <Display admin={admin} cancel={c.cancel} />}
    {(at === 'controls' || at === 'voice') && <Controls admin={admin} cancel={c.cancel} openVoiceGuide={() => setPage('voice')} />}
    {at === 'voice' && <VoiceModal close={() => { setPage('controls'); requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-open-voice-guide]')?.focus()); }} />}
    {at === 'crowd' && <Crowd admin={admin} cancel={c.cancel} />}
    {(at === 'robot' || at === 'safety' || at === 'clip') && <OrgPage key={at} page={at} user={c.user} refresh={c.refresh} cancel={c.cancel} />}
    {at === 'system' && <System cancel={c.cancel} />}
    {pw && <PwModal close={() => setPw(false)} cancel={c.cancel} />}
  </div>;
}

const ACT_PER = () => more(6, 52), DEV_PER = () => more(8, 76), LOG_PER = () => more(3, 48);   // 줄 높이 = 각 줄 minHeight(최근 활동 52 · 로그인 기기 76 · 바꾼 기록 48)
const ROLE: Record<string, string> = { ORG_ADMIN: '총괄', OPERATOR: '운영자' };
/** 내 최근 활동에 보이는 계정 사건(서버 event code) */
const ACT: Record<string, string> = { LOGIN: '로그인', LOGOUT: '로그아웃', PASSWORD_CHANGED: '비밀번호 바꿈' };
/** 머리글자: 마지막 낱말의 첫 글자(시안 「운영자 A」 → A, 「나」 → 나) */
const initial = (name: string) => [...(name.trim().split(/\s+/).pop() ?? '')][0] ?? '';
/** 사용자 표 「마지막 접속」: 2 분 안 = 지금, 오늘 = HH:MM, 어제 = 어제, 그 밖 = M/D */
const ago = (iso: string, now = new Date()) => { const w = when(iso, false, now); return now.getTime() - Date.parse(iso) < 120000 ? '지금' : w.includes(' ') ? w.split(' ')[0] : w; };
/** 바꾼 기록에 보이는 계정 사건(서버 event code). 로그인 · 토큰 갱신은 뺀다 */
const CHANGE = ['USER_CREATED', 'USER_UPDATED', 'USER_ARCHIVED', 'PASSWORD_CHANGED', 'SESSION_REVOKED'];
/** 사용자 바꾼 기록이 받은 기록에 없을 때 한 줄(빈 칸 금지) */
/** 바꾼 기록 한 줄 글(mai 08:36): 서버 문장은 앞에 시각이 붙고(왼쪽 칸과 겹침) 대상 계정이 없어 다섯 줄이 같아 보였음.
 *  대상 이름(지금 목록에 있는 계정) · 하는 일만 · 같은 사람 · 같은 분 · 같은 글은 한 줄로 묶어 수를 씀(보관한 계정은 서버 목록에 없어 이름을 모름) */
export function changeText(e: Pick<FhEvent, 'code' | 'data' | 'message'>, who: Record<string, string>): string {
  const id = typeof e.data?.user_id === 'string' ? e.data.user_id : '', name = id ? who[id] ?? '' : '', acc = name ? `${name} 계정` : '계정';
  if (e.code === 'USER_ARCHIVED') return `${acc}을 보관했습니다.`;
  if (e.code === 'USER_CREATED') return `${acc}을 만들었습니다.`;
  if (e.code === 'USER_UPDATED') return e.data?.password_reset ? `${acc}에 임시 비밀번호를 다시 냈습니다.` : id ? `${acc}의 정보 · 권한을 바꿨습니다.` : '내 정보를 바꿨습니다.';
  if (e.code === 'PASSWORD_CHANGED') return '비밀번호를 바꿨습니다.';
  return e.message.replace(/^\d{1,2}:\d{2}\s+/, '').replace(/^\S+님이\s+/, '');
}
export function changeRows(l: readonly FhEvent[], who: Record<string, string>) {
  const out: (FhEvent & { text: string; n: number; text0: string })[] = [];
  for (const e of l) {
    const text = changeText(e, who), last = out[out.length - 1];
    if (last && last.user_id === e.user_id && last.at.slice(0, 16) === e.at.slice(0, 16) && last.text0 === text) { last.n += 1; last.text = text.replace(/^계정(을|에|의)/, (_, j: string) => `계정 ${last.n} 개${j === '을' ? '를' : j}`); continue; }
    out.push({ ...e, text, text0: text, n: 1 });
  }
  return out;
}
export const USERS_LOG_ZERO = '사용자를 추가하거나 이름 · 역할 · 담당 로봇을 고치면 누가 언제 바꿨는지 여기 남습니다.';
/** 로그인 기기를 받는 동안(세션 기록이 많으면 몇 초) · 살아 있는 기기가 없을 때 */
export const DEV_LOADING = '로그인 기기 목록을 받는 중입니다.';
export const DEV_ZERO = '로그인한 기기 0 대 · 기기에서 로그인하면 여기 보이고 끊을 수 있습니다.';
const FIXED_SETTING = <span className="mu2">설정에서 변경할 수 없음</span>;
/** 임시 비밀번호 다시 발급(서버 단위 4 cf56cf89, 배포 전): 거절 → 읽을 글. 경로가 없는 옛 서버(봉투 없는 404 · 405)는 기능 없음 */
export const PW_NO_SERVER = '서버가 아직 이 기능을 주지 않습니다';
export const PW_RESET_DONE = '임시 비밀번호를 다시 정했습니다. 그 사용자는 새 임시 비밀번호로 다시 로그인해야 합니다.';
export const resetFail = (f: ApiFail) => (f.status === 404 || f.status === 405) && !f.said ? PW_NO_SERVER
  : f.code === 'SELF_PASSWORD_RESET' ? '내 계정은 여기서 바꿀 수 없습니다. 계정 화면의 비밀번호 바꾸기를 쓰세요.'
  : f.status === 403 ? '총괄만 임시 비밀번호를 다시 발급할 수 있습니다.'
  : f.status === 404 ? '이 사용자를 찾을 수 없습니다. 목록을 새로 받은 뒤 다시 하세요.'
  : f.status === 400 ? '임시 비밀번호는 1 ~ 1024 자로 넣으세요.' : f.message;
/** 왼쪽 항목 순서(키 옮기기). 음성 명령은 항목이 없다(조작 › 음성 카드에서 들어감 · W54) */
// 데모 로봇 표시는 「표시」 화면 아래 칸에 있어 왼쪽 항목에서 뺐다(12/02 A4). page 'demo' 로 열면 표시 화면
const PAGES: Page[] = ['account', 'users', 'network', 'crowd', 'robot', 'safety', 'alerts', 'clip', 'controls', 'display', 'system'], ADMIN_ONLY: Page[] = ['users'];
export const Nav = ({ ni, onKey }: { ni: (id: string) => object; onKey?: (e: KeyboardEvent) => void }) => <div className="pane nav" onKeyDown={onKey}><h5>나</h5>
  <div {...ni('account')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></svg>계정</div><h5>현장</h5>
  <div {...ni('users')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><path d="M16 3.128a4 4 0 0 1 0 7.744" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><circle cx="9" cy="7" r="4" /></svg>사용자와 권한<span className="only">총괄만</span></div>
  <div {...ni('network')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M12 20h.01" /><path d="M2 8.82a15 15 0 0 1 20 0" /><path d="M5 12.859a10 10 0 0 1 14 0" /><path d="M8.5 16.429a5 5 0 0 1 7 0" /></svg>현장 연결</div>
  <div {...ni('crowd')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>현장 혼잡 시간</div><h5>로봇과 안전</h5>
  <div {...ni('robot')}><svg className="ic" viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
    <rect x="4" y="8" width="16" height="9" rx="2" /><path d="M8 17v3m8-3v3M8 8V5h8v3M4 12H2m18 0h2m-13 0h6" />
  </svg>로봇</div>
  <div {...ni('safety')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /></svg>안전</div>
  <div {...ni('alerts')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /></svg>알림</div>
  <div {...ni('clip')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M7 3v18" /><path d="M3 7.5h4" /><path d="M3 12h18" /><path d="M3 16.5h4" /><path d="M17 3v18" /><path d="M17 7.5h4" /><path d="M17 16.5h4" /></svg>기록과 클립</div><h5>화면과 조작</h5>
  <div {...ni('controls')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M10 5H3" /><path d="M12 19H3" /><path d="M14 3v4" /><path d="M16 17v4" /><path d="M21 12h-9" /><path d="M21 19h-5" /><path d="M21 5h-7" /><path d="M8 10v4" /><path d="M8 12H3" /></svg>조작</div>
  <div {...ni('display')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><rect width="20" height="14" x="2" y="3" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" /></svg>표시</div>
  <h5>기기</h5>
  <div {...ni('system')}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" /><circle cx="12" cy="12" r="3" /></svg>시스템</div></div>;

function Account({ user, admin, cancel, logout, openPw, setMe }: { user: User; admin: boolean; cancel?: AbortSignal; logout?: () => void; openPw: () => void; setMe: (u: ApiUser) => void }) {
  const [naming, setNaming] = useState(false);
  const me = useLoad(() => api.me(cancel), [user.id]);
  const evs = useLoad(() => api.events(new URLSearchParams({ user_id: user.id, category: 'ACCOUNT', limit: '100' }), cancel), [user.id]);
  const mine = (evs.v?.items ?? []).filter((e) => e.code in ACT);
  const login = mine.find((e) => e.code === 'LOGIN'), pwAt = mine.find((e) => e.code === 'PASSWORD_CHANGED');
  const [actPage, setActPage] = useState(0), acts = mine.slice(actPage * ACT_PER(), actPage * ACT_PER() + ACT_PER());
  return <>
  <div className="hd"><span className="ttl">계정</span>
    <p>내 계정과 비밀번호. 로그인한 기기 목록은 총괄만 볼 수 있습니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"860px",height:"410px"}} aria-label="내 계정">
    <div className="ph"><span className="ttl">내 계정</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div className="row" style={{gap:"18px",paddingBottom:"22px"}}><span style={{width:"72px",height:"72px",borderRadius:"22px",background:"linear-gradient(180deg,#34404f,#222a35)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:"24px",fontWeight:800,boxShadow:"inset 0 1px 0 rgba(255,255,255,.15),0 8px 20px rgba(0,0,0,.3)"}} data-u9-av translate="no">{initial(user.name)}</span>
      <div>
        <div className="row" style={{gap:"10px",fontSize:"22px",fontWeight:800}}><span translate="no">{user.name}</span><span className={admin ? 'rp lead' : 'rp'}>{ROLE[user.role]}</span></div>
        <div className="mu2" style={{fontSize:"14px",fontWeight:600,marginTop:"6px"}} data-u9-me>{me.v?.username && <>아이디 {me.v.username}</>}{me.v?.username && login && ' '}{login && <>{me.v?.username ? '· 마지막 로그인' : '마지막 로그인'} {when(login.at, true)}</>}</div></div></div>
    <div className="rw"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
      <div>비밀번호<small data-u9-pw-at>{pwAt ? `${md(pwAt.at)} 에 바꿈` : ''}</small>{/* 값이 없으면 비움 · 글 없음(W179 · 5195 흐름 「서버에 값 없음」) */}</div>
      <div className="r"><button type="button" className="btns sb" id="go-pw" onClick={openPw}><svg className="ic" viewBox="0 0 24 24" style={{width:"16px",height:"16px"}}><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></svg>비밀번호 바꾸기</button></div></div>
    <div className="rw"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></svg>
      <div>이름 표시<small>다른 사람 화면에는 「<span translate="no">{user.name}</span>」 로 보입니다</small></div>
      <div className="r"><button type="button" className="btns sb" id="go-name" onClick={() => setNaming(true)}>이름 바꾸기</button></div></div>
    <div className="rw"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /></svg>
      <div>로그아웃<small>이 PC 에서만 로그아웃됩니다</small></div>
      <div className="r"><button type="button" className="btns sb" id="go-logout" onClick={logout} disabled={!logout}>로그아웃</button></div></div></div>
  <div className="pane" style={{left:"368px",top:"594px",width:"860px",height:grow(462)}} aria-label="최근 활동">
    <div className="ph"><span className="ttl">최근 활동</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><Pager n={mine.length} per={ACT_PER()} at={actPage} go={setActPage} /></span></div>
    {evs.err && <Why>{evs.err}</Why>}
    {acts.map((e) => <div key={e.id} className="rw" style={{minHeight:"52px",fontSize:"14px"}} data-u9-act><span className="mu2" style={{width:"120px",fontWeight:600}}>{when(e.at, true, undefined, false)}</span>{ACT[e.code]}<span className="mu2" style={{marginLeft:"auto",fontWeight:600,fontSize:"13.5px"}}>{e.code === 'PASSWORD_CHANGED' ? '모든 기기에서 로그아웃됨' : ''}</span></div>)}</div>
  {naming && <Rename user={user} setMe={setMe} cancel={cancel} close={() => setNaming(false)} />}
  {admin && <Devices cancel={cancel} pc={<><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z" /><path d="M20.054 15.987H3.946" /></svg></>} phone={<><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><rect width="14" height="20" x="5" y="2" rx="2" ry="2" /><path d="M12 18h.01" /></svg></>} />}
  </>;
}

type DevRow = { u: ApiUser; x: Session };
/** 로그인 기기(총괄만): 모든 사용자의 살아 있는 세션. 서버가 지금 이 기기의 세션 id 를 주지 않아 「이 기기」 표는 달지 않는다 */
function Devices({ cancel, pc, phone }: { cancel?: AbortSignal; pc: ReactNode; phone: ReactNode }) {
  const [n, setN] = useState(0), [at, setAt] = useState(0), [msg, setMsg] = useState('');
  // 사람마다 받은 대로 바로 그림(팀장 12/03 07:25 그림 177: 세션 기록이 수천 건인 계정을 다 받을 때까지 칸이 비어 있었음). 다 받으면 done
  const [rows, setRows] = useState<{ v?: DevRow[]; err?: string; done?: boolean }>({});
  useEffect(() => {
    let live = true; const got: DevRow[][] = [];
    const show = (done: boolean) => live && setRows({ v: got.flat().sort((p, q) => Date.parse(q.x.last_seen_at) - Date.parse(p.x.last_seen_at)), done });
    api.users(cancel).then(async (users) => {
      const now = Date.now();
      await Promise.all(users.map(async (u, i) => { got[i] = (await api.sessions(u.id, cancel)).filter((x) => !x.revoked_at && Date.parse(x.expires_at) > now).map((x) => ({ u, x })); show(false); }));
      show(true);
    }).catch((e) => live && setRows({ err: (e as ApiFail).message ?? String(e) }));
    return () => { live = false; };
  }, [n]);   // eslint-disable-line react-hooks/exhaustive-deps
  const cut = async (uid: string, sid: string) => {
    setMsg('');
    try { await api.endSession(uid, sid, cancel); setN(n + 1); } catch (e) { setMsg((e as ApiFail).message); }
  };
  const list = rows.v ?? [];
  return <div className="pane" style={{left:"1252px",top:"160px",width:"644px",height:grow(896)}} aria-label="로그인 기기">
    <div className="ph"><span className="ttl">로그인 기기</span><span className="only">총괄만</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><Pager n={list.length} per={DEV_PER()} at={at} go={setAt} /></span></div>
    {rows.err ? <Why>{rows.err}</Why> : !list.length && <Why>{rows.done ? DEV_ZERO : DEV_LOADING}</Why>}
    {list.slice(at * DEV_PER(), at * DEV_PER() + DEV_PER()).map(({ u, x }) => <div key={x.id} className="rw" style={{minHeight:"76px"}} data-u9-dev><span className="av2">{x.client === 'web' ? pc : phone}</span>
      <div>{x.client === 'web' ? 'PC' : '폰'} · <span translate="no">{u.display_name}</span><small>{when(x.last_seen_at)}</small></div>
      <div className="r"><button type="button" className="btns sb" onClick={() => cut(u.id, x.id)}>끊기</button></div></div>)}
    {msg && <Why alert>{msg}</Why>}
    <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"16px",lineHeight:1.6}}>끊은 기기는 다시 로그인해야 쓸 수 있습니다. 조종 중인 기기를 끊으면 그 로봇은 그 자리에 멈춥니다.</p></div>;
}

/** 잠긴 계정 펼침(W57): 안내 · 풀기 결과 글 */
export const LOCKED_NOTE = '잠긴 계정은 로그인할 수 없습니다. 잠금을 풀면 다시 사용자 표에 보입니다.';
export const UNLOCK_DONE = (name: string) => `${name} 계정의 잠금을 풀었습니다.`;
export const UNLOCK_FAIL = '잠금을 풀지 못했습니다. 잠시 뒤 다시 하세요.';
function Users({ me, cancel }: { me: User; cancel?: AbortSignal }) {
  const [n, setN] = useState(0), [at, setAt] = useState(0), [logAt, setLogAt] = useState(0), [adding, setAdding] = useState(false), [why, setWhy] = useState(''), [sel, setSel] = useState(''), [made, setMade] = useState(''), [reset, setReset] = useState<ApiUser | null>(null);   // made = 방금 만든 계정, 창을 닫으면 바로 고친다(지금 판처럼 만든 계정을 고름)
  // 표는 사용자 · 로봇 두 목록만 기다린다(12/02 A4: 사람마다 세션 목록을 다 받은 뒤에야 표가 떠 5 초). 마지막 접속은 서버 목록의 last_seen_at
  const data = useLoad(async () => {
    const [users, robots] = await Promise.all([api.users(cancel), api.robots('all', cancel)]);
    return { users, names: Object.fromEntries(robots.map((r) => [r.id, r.name])) };
  }, [n]);
  const seen = useOldSeen(data.v?.users, cancel);
  // 바꾼 기록 = 계정 사건(CHANGE)만 쪽을 넘겨 찾음(로그인 · 토큰 갱신이 수천 건이라 첫 100 건에는 없곤 함 · 팀장 12/03 07:25 그림 176)
  const log = useLoad(() => accountEvents(CHANGE, (e) => CHANGE.includes(e.code), 60, cancel), [n]);
  // 표에는 잠기지 않은 계정만(W54 · 팀장 11:32): 판정은 서버 User.locked 하나(이름 목록 없음). 숨긴 계정은 서버에 그대로 · 고치기 창 · 바꾼 기록 이름은 전체에서 찾는다
  // 잠긴 계정(W57): 표 아래 접힌 줄 「잠긴 계정 N」(총괄만 · 처음엔 접힘 = 다섯만). 펼치면 표가 잠긴 계정으로 바뀌고 줄마다 잠금 풀기(PATCH locked false) · 임시 비밀번호 다시 발급
  const [lockOpen, setLockOpen] = useState(false), [unlocking, setUnlocking] = useState('');
  const all = data.v?.users ?? [], locked = all.filter((u) => u.locked), live = all.filter((u) => !u.locked), hidden = locked.length, who = Object.fromEntries(all.map((u) => [u.id, u.display_name]));
  const showLocked = lockOpen && hidden > 0 && me.role === 'ORG_ADMIN', users = showLocked ? locked : live;
  const unlock = async (u: ApiUser) => {
    if (unlocking) return;
    setUnlocking(u.id); setWhy('');
    try { await api.saveUser(u.id, { locked: false }, cancel); setWhy(UNLOCK_DONE(u.display_name)); setN(n + 1); }
    catch (err) { setWhy((err as ApiFail).message || UNLOCK_FAIL); }
    finally { setUnlocking(''); }
  };
  const changes = changeRows(log.v ?? [], who);
  const logPer = perWith(changes.length, LOG_PER());   // 넘길 것이 있으면 두 줄 + 셋째 줄 자리에 쪽 넘김(pageturn.tsx)
  return <>
  <div className="hd"><span className="ttl">사용자와 권한</span><span className="only" style={{height:"26px",fontSize:"12.5px"}}>총괄만</span></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"940px",height:"640px"}} aria-label="사용자">
    <div className="ph"><span className="ttl">{showLocked ? '잠긴 계정' : '사용자'}</span>{hidden > 0 && !showLocked && <span className="mu2" style={{fontSize:"13px",fontWeight:600}} data-u9-locked-hidden>{`잠긴 계정 ${hidden} 개 숨김`}</span>}<span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><Pager n={users.length} per={6} at={at} go={setAt} /><button type="button" className="btnp sb" onClick={() => setAdding(true)}><svg className="ic" viewBox="0 0 24 24" style={{width:"16px",height:"16px"}}><path d="M5 12h14" /><path d="M12 5v14" /></svg>사용자 추가</button></span></div>
    {data.err && <Why alert>{data.err}</Why>}
    <table className="tbl"><tbody>
      <tr><th>이름</th><th>역할</th><th>아이디</th><th>담당 로봇</th><th>마지막 접속</th><th /></tr>
      {users.slice(at * 6, at * 6 + 6).map((u) => { const last = u.last_seen_at ?? seen[u.id]; return <tr key={u.id} data-u9-user aria-current={u.id === me.id || undefined}>
        <td><button type="button" className="row" style={{gap:"12px"}} aria-label={`${u.display_name} 고치기`} onClick={() => { setSel(u.id); setWhy(''); }}><span className="av2" translate="no">{initial(u.display_name)}</span><span translate="no">{u.display_name}</span></button></td><td><span className={u.role === 'ORG_ADMIN' ? 'rp lead' : 'rp'}>{ROLE[u.role]}</span></td><td className="m">{u.username}</td>
        <td className="m">{u.robot_ids.length ? <span translate="no">{u.robot_ids.map((r) => data.v!.names[r] ?? r).join(' · ')}</span> : '0 대'}</td><td className="m">{last ? ago(last) : ''}</td>
        <td style={{textAlign:"right"}}>{showLocked && <button type="button" className="btns sb" style={{display:"inline-flex",marginRight:"8px"}} disabled={!!unlocking} onClick={() => void unlock(u)} data-u9-unlock={u.id}><svg className="ic" viewBox="0 0 24 24" style={{width:"15px",height:"15px"}} aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 9.9-1" /></svg>잠금 풀기</button>}{u.id !== me.id && <button type="button" className="btns sb" style={{display:"inline-flex"}} onClick={() => { setWhy(''); setReset(u); }} data-u9-reset={u.id}><svg className="ic" viewBox="0 0 24 24" style={{width:"15px",height:"15px"}}><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /><circle cx="16.5" cy="7.5" r=".5" fill="currentColor" /></svg>임시 비밀번호 다시 발급</button>}</td></tr>; })}</tbody></table>
    {why ? <Why alert>{why}</Why>
    : <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"18px",lineHeight:1.6}}>{showLocked ? LOCKED_NOTE : '임시 비밀번호는 12 자로 만들어 한 번만 보여 줍니다. 받은 사람은 처음 로그인할 때 바꿔야 합니다.'}</p>}
    {hidden > 0 && me.role === 'ORG_ADMIN' && <button type="button" className="u9-locked-row" aria-expanded={showLocked} onClick={() => { setLockOpen(!showLocked); setAt(0); setWhy(''); }} data-u9-locked-row>
      <svg className="ic" viewBox="0 0 24 24" style={{width:"16px",height:"16px"}} aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
      <span>{`잠긴 계정 ${hidden}`}</span><span className="mu2" style={{marginLeft:"auto",fontWeight:600}}>{showLocked ? '접기' : '펼치기'}</span>
      <svg className="ic" viewBox="0 0 24 24" style={{width:"16px",height:"16px",transform:showLocked ? "rotate(180deg)" : undefined}} aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button>}</div>
  <div className="pane" style={{left:"1332px",top:"160px",width:"564px",height:"640px"}} aria-label="권한">
    <div className="ph"><span className="ttl">권한</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <table className="tbl pt"><thead>
      <tr><th>할 수 있는 일</th><th style={{textAlign:"center",width:"90px"}}>총괄</th><th style={{textAlign:"center",width:"90px"}}>운영자</th></tr></thead><tbody>
      <tr><td>로봇 연결</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td></tr>
      <tr><td>조종 · 동작</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td></tr>
      <tr><td>정지 (어느 로봇이든)</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td></tr>
      <tr><td>임무 만들기 · 모의 실행</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td></tr>
      <tr><td>지도 만들기</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td></tr>
      <tr><td>사용자와 권한</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="no"><span style={{display:"inline-block",width:"14px",height:"2px",borderRadius:"1px",background:"#4a5260",verticalAlign:"middle"}} /></td></tr>
      <tr><td>로그인 기기 보기 · 끊기</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="no"><span style={{display:"inline-block",width:"14px",height:"2px",borderRadius:"1px",background:"#4a5260",verticalAlign:"middle"}} /></td></tr>
      <tr><td>데모 로봇 표시 끄기</td><td style={{textAlign:"center"}} className="yes"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M20 6 9 17l-5-5" /></svg></td><td style={{textAlign:"center"}} className="no"><span style={{display:"inline-block",width:"14px",height:"2px",borderRadius:"1px",background:"#4a5260",verticalAlign:"middle"}} /></td></tr></tbody></table>
    <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"18px",lineHeight:1.6}}>총괄은 운영자가 하는 일을 모두 합니다. 남이 담당한 로봇의 조종권은 뺏지 않고 요청합니다.</p></div>
  <div className="pane" style={{left:"368px",top:"824px",width:"1528px",height:grow(232)}} aria-label="바꾼 기록">
    <div className="ph"><span className="ttl">바꾼 기록</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><Pager n={changes.length} per={logPer} at={logAt} go={setLogAt} /></span></div>
    {log.err ? <Why alert>{log.err}</Why> : !changes.length && <Why>{log.v ? USERS_LOG_ZERO : LOG_LOADING}</Why>}
    {changes.slice(logAt * logPer, logAt * logPer + logPer).map((e) => <div key={e.id} className="rw" style={{minHeight:"48px",fontSize:"14px"}} data-u9-change><span className="mu2" style={{width:"130px",fontWeight:600}}>{when(e.at, false, undefined, false)}</span><span style={{width:"112px",flex:"none",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}} title={(e.user_id && who[e.user_id]) || undefined} translate="no">{(e.user_id && who[e.user_id]) ?? ''}</span><span style={{fontWeight:600}}>{e.text}</span></div>)}</div>
  {reset && reset.id !== me.id && <ResetPassword u={reset} cancel={cancel} close={() => setReset(null)} done={() => { setReset(null); setWhy(PW_RESET_DONE); }} />}
  {adding && <AddUser cancel={cancel} close={() => { setAdding(false); if (made) setSel(made); setMade(''); }} done={(id) => { setMade(id); setN(n + 1); }} />}
  {sel && all.some((u) => u.id === sel) && <EditUser u={all.find((u) => u.id === sel)!} self={sel === me.id} cancel={cancel} close={() => setSel('')}
    put={() => setN(n + 1)} gone={(t) => { setSel(''); setWhy(t); setN(n + 1); }} />}
  </>;
}

/** 옛 서버(목록에 last_seen_at 칸이 없음)만: 사람마다 세션을 따로 받아 마지막 접속을 나중에 채운다. 표는 기다리지 않는다 */
function useOldSeen(users: (ApiUser & { last_seen_at?: string | null })[] | undefined, cancel?: AbortSignal) {
  const [seen, setSeen] = useState<Record<string, string>>({});
  useEffect(() => {
    const old = (users ?? []).filter((u) => !('last_seen_at' in u));
    let live = true;
    for (const u of old) api.sessions(u.id, cancel).then((list) => {
      if (live) setSeen((m) => ({ ...m, [u.id]: list.reduce((top, x) => (x.last_seen_at > top ? x.last_seen_at : top), '') }));
    }, () => {});
    return () => { live = false; };
  }, [users]);   // eslint-disable-line react-hooks/exhaustive-deps
  return seen;
}

/** 임시 비밀번호 다시 발급 창(u9_2 창 꼴): 총괄이 남의 임시 비밀번호를 직접 넣는다. 칸은 password 꼴 · 보낸 뒤 · 닫으면 비움 · 어디에도 적지 않음.
 *  창이 사라지면(닫기 · 성공) 값도 함께 사라진다(상태가 이 창 안에만 있음) */
function ResetPassword({ u, close, done, cancel }: { u: ApiUser; close: () => void; done: () => void; cancel?: AbortSignal }) {
  const [pw, setPw] = useState(''), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const shut = () => { setPw(''); close(); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!pw || pw.length > 1024) return setMsg('임시 비밀번호는 1 ~ 1024 자로 넣으세요.');
    setBusy(true); setMsg('');
    try { await api.resetPassword(u.id, pw, cancel); setPw(''); done(); }
    catch (err) { setPw(''); setMsg(resetFail(err as ApiFail)); }
    finally { setBusy(false); }
  };
  return <>
  <div className="scrim" onClick={shut} />
  <form className="g modal" style={{width:"560px"}} role="dialog" aria-modal="true" aria-label="임시 비밀번호 다시 발급" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') shut(); }} noValidate data-u9-reset-form>
    <div className="row" style={{justifyContent:"space-between"}}><span className="ttl">임시 비밀번호 다시 발급</span><span className="mu2" translate="no">{u.display_name}</span></div>
    <p style={{fontSize:"14px",fontWeight:700,marginTop:"18px",lineHeight:1.6}} data-u9-reset-warn>이 사용자의 로그인이 모두 끝납니다(휴대폰 출입증 포함). 잠긴 계정은 잠긴 채로 둡니다.</p>
    <label style={{display:"block",marginTop:"18px"}}><div className="lab">새 임시 비밀번호</div><div className="inp"><input type="password" name="temp_password" autoComplete="new-password" maxLength={1024} value={pw} autoFocus onChange={(e) => setPw(e.target.value)} /></div></label>
    {msg ? <p role="alert" style={{fontSize:"13px",color:"#b8361f",fontWeight:700,marginTop:"14px"}}>{msg}</p>
    : <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"14px",lineHeight:1.6}}>보낸 뒤에는 다시 보이지 않습니다. 본인에게 전할 방법을 먼저 정하세요.</p>}
    <div style={{display:"flex",gap:"10px",marginTop:"22px"}}>
      <button type="button" className="mbtn sec" style={{flex:1}} onClick={shut}>취소</button>
      <button type="submit" className="btnp mbtn" style={{flex:1}} disabled={busy}>다시 발급</button></div></form>
  </>;
}

/** 내 이름 바꾸기(시안 u9_1 「이름 표시」 줄에 단추만 더함, 창은 u9_2 꼴). PATCH /me 의 display_name 만 */
function Rename({ user, setMe, close, cancel }: { user: User; setMe: (u: ApiUser) => void; close: () => void; cancel?: AbortSignal }) {
  const [name, setName] = useState(user.name), [msg, setMsg] = useState<{ text: string; ok?: boolean } | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = name.trim();
    if (busy) return;
    if (!v) return setMsg({ text: '이름을 입력하세요.' });
    if (v === user.name) return setMsg({ text: '바뀐 값이 없습니다.', ok: true });
    setBusy(true);
    try { const u = await api.saveMe({ display_name: v }, cancel); setMe(u); setName(u.display_name); setMsg({ text: '이름을 바꿨습니다.', ok: true }); }
    catch (err) { setMsg({ text: (err as ApiFail).message }); }
    finally { setBusy(false); }
  };
  return <>
  <div className="scrim" onClick={close} />
  <form className="g modal" style={{width:"560px"}} role="dialog" aria-modal="true" aria-label="이름 바꾸기" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} noValidate>
    <div className="row" style={{justifyContent:"space-between"}}><span className="ttl">이름 바꾸기</span></div>
    <label style={{display:"block",marginTop:"22px"}}><div className="lab">내 이름</div><div className="inp"><input name="display_name" maxLength={128} value={name} autoFocus onChange={(e) => setName(e.target.value)} /></div></label>
    {msg && <p role={msg.ok ? 'status' : 'alert'} style={{fontSize:"13px",color:msg.ok ? "#0e7f63" : "#b8361f",fontWeight:700,marginTop:"14px"}}>{msg.text}</p>}
    <div style={{display:"flex",gap:"10px",marginTop:"22px"}}>
      <button type="button" className="mbtn sec" style={{flex:1}} onClick={close}>닫기</button>
      <button type="submit" className="btnp mbtn" style={{flex:1}} disabled={busy}>이름 저장</button></div></form>
  </>;
}

/** 사용자 고치기(시안에 자리가 없어 u9_2 창 꼴): 지금 판 계정 상세(이름 · 역할 · 잠그기 · 지우기 · 기기)를 그대로 넣는다 */
function EditUser({ u, self, close, put, gone, cancel }: { u: ApiUser; self: boolean; close: () => void; put: () => void; gone: (t: string) => void; cancel?: AbortSignal }) {
  return <>
  <div className="scrim" onClick={close} />
  <div className="g modal u9-edit" style={{width:"640px"}} role="dialog" aria-modal="true" aria-label="사용자 고치기" onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
    <div className="row" style={{justifyContent:"space-between",marginBottom:"14px"}}><span className="ttl">사용자 고치기</span><button type="button" aria-label="닫기" onClick={close}>닫기</button></div>
    <AccountDetail key={u.id} u={u} self={self} put={put} gone={gone} cancel={cancel} /></div>
  </>;
}

/** 사용자 추가(시안에 창 그림이 없어 u9_2 비밀번호 창과 같은 꼴). 임시 비밀번호 12 자는 여기서 만들어 서버에 보내고 한 번만 보인다 */
function AddUser({ close, done, cancel }: { close: () => void; done: (id: string) => void; cancel?: AbortSignal }) {
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false), [role, setRole] = useState<'OPERATOR' | 'ORG_ADMIN'>('OPERATOR'), [made, setMade] = useState<{ name: string; pw: string } | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget), username = String(f.get('username')).trim(), display_name = String(f.get('display_name')).trim();
    if (!username || !display_name) return setMsg('아이디와 이름을 입력하세요.');
    const pw = tempPassword();
    setBusy(true);
    try { const u = await api.createUser({ username, display_name, role, temp_password: pw }, cancel); setMade({ name: `${u.display_name}(${u.username})`, pw }); done(u.id); }
    catch (err) { setMsg(failText(err, TAKEN)); }
    finally { setBusy(false); }
  };
  return <>
  <div className="scrim" onClick={close} />
  <form className="g modal" style={{width:"560px"}} role="dialog" aria-modal="true" aria-label="사용자 추가" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} noValidate>
    <div className="row" style={{justifyContent:"space-between"}}><span className="ttl">사용자 추가</span></div>
    {made ? <div style={{display:"flex",flexDirection:"column",gap:"16px",marginTop:"22px"}}>
      <p className="lab" style={{lineHeight:1.6}}><span translate="no">{made.name}</span> 계정을 만들었습니다. 임시 비밀번호를 본인에게 전하세요. 이 창을 닫으면 다시 볼 수 없습니다.</p>
      <div className="inp"><input aria-label="임시 비밀번호" readOnly value={made.pw} onFocus={(e) => e.currentTarget.select()} /></div>
      <div style={{display:"flex",gap:"10px"}}><button type="button" className="btnp mbtn" style={{flex:1}} onClick={close}>닫기</button></div></div>
    : <><div style={{display:"flex",flexDirection:"column",gap:"16px",marginTop:"22px"}}>
      <label><div className="lab">이름</div><div className="inp"><input name="display_name" autoComplete="off" maxLength={128} autoFocus /></div></label>
      <label><div className="lab">아이디</div><div className="inp"><input name="username" autoComplete="off" maxLength={128} /></div></label>
      <div><div className="lab">역할</div><div className="seg2" role="radiogroup" aria-label="역할" style={{display:"inline-flex"}}>{(['OPERATOR', 'ORG_ADMIN'] as const).map((r) => <span key={r} role="radio" tabIndex={0} aria-checked={role === r} className={role === r ? 'on' : ''} onClick={() => setRole(r)}>{ROLE[r]}</span>)}</div></div></div>
    {msg ? <p role="alert" style={{fontSize:"13px",color:"#b8361f",fontWeight:700,marginTop:"14px"}}>{msg}</p>
    : <p style={{fontSize:"13px",color:"#5e6662",fontWeight:600,marginTop:"14px",lineHeight:1.6}}>임시 비밀번호는 12 자로 만들어 한 번만 보여 줍니다. 받은 사람은 처음 로그인할 때 바꿔야 합니다.</p>}
    <div style={{display:"flex",gap:"10px",marginTop:"22px"}}>
      <button type="button" className="mbtn sec" style={{flex:1}} onClick={close}>취소</button>
      <button type="submit" className="btnp mbtn" style={{flex:1}} disabled={busy}>만들기</button></div></>}</form>
  </>;
}

type Temp = 'joint_temp_caution_c' | 'joint_temp_warning_c' | 'joint_temp_danger_c';
/** 관절 온도 세 칸: 계약 이름 · 시안 눈금 자리(px) · 위 끝 · 화면 이름(서버 ed292210: 주의 · 경고 30~100, 위험 30~110 정수) */
const TEMPS: { k: Temp; x: number; max: number; label: string; design: number }[] = [
  { k: 'joint_temp_caution_c', x: 558, max: 100, label: '주의 시작 온도', design: 50 },
  { k: 'joint_temp_warning_c', x: 838, max: 100, label: '경고 시작 온도', design: 60 },
  { k: 'joint_temp_danger_c', x: 1118, max: 110, label: '위험 시작 온도', design: 70 },
];
export const TEMP_ORDER = '주의 < 경고 < 위험 순으로 넣으세요.';
export const TEMP_ORDER_422 = '저장된 다른 기준과 순서가 맞지 않아 저장하지 않았습니다. 주의 < 경고 < 위험 순으로 고치세요.';
export const TEMP_RANGE_400 = '범위 밖 값이라 저장하지 않았습니다. 주의 · 경고는 30 ~ 100, 위험은 30 ~ 110 °C 정수입니다.';
/** 관절 온도 한계(서버 ed292210 · app-lx): 화면에 그대로 밝힌다 */
export const TEMP_LIMITS = '시뮬은 50 · 60 °C 를 넘을 때만 보고해 50 °C 아래 기준은 아직 효과가 없습니다. 위험 단계는 화면 표시만 합니다. 실기는 서버 온도 알림이 아직 없습니다.';
/** 관절 온도 기준을 고칠 수 있나(app-lx reviewer 조건 11/30): 시뮬 데모 에이전트는 50 · 60 °C 를 처음 넘을 때만 보고해 기준을 올리면 알림이 빠진다.
 *  시뮬 보고를 고친 판이 배포되면 live = true 로 연다(값 보이기 · 화면 검사 코드는 그대로 둠). 시험은 이 값을 바꿔 열린 판을 본다 */
export const TEMP_EDIT = { live: false };
/** 잠긴 동안 한 줄(TEMP_LIMITS 와 겹치던 50 · 60 을 한 번만): 올리면 알림 빠짐 · 50 아래는 효과 없음 · 위험은 표시만 · 실기 알림 없음 */
export const TEMP_LOCKED = '시뮬은 50 · 60 °C 를 처음 넘을 때만 알려, 기준을 올리면 알림이 빠지고 50 °C 아래로 내려도 효과가 없어 시뮬 보고를 고친 뒤 엽니다. 위험 단계는 화면 표시만 하고, 실기의 주의 · 경고 온도 알림은 아직 없습니다(급상승 · 한 관절만 알림은 서버가 감지).';
/** 다시 알림 준비(app-lx reviewer): 한 번 알린 뒤 온도가 48 °C 아래로 내려가야 다시 알린다. 48 은 고정 값 */
export const TEMP_REARM = '한 번 알린 뒤에는 온도가 48 °C 아래로 내려가야 다시 알립니다(48 °C 는 고정 값).';
export const TEMP_NO_SERVER = '관절 온도 기준을 저장하는 서버 기능이 아직 없습니다(시안 기본 50 · 60 · 70 °C).';
/** 소리 스위치(alert_sound): 값은 저장되지만 소리를 내는 곳이 아직 없다(서버 ed292210) → 스위치는 열고 「저장만」 을 밝힌다 */
export const SOUND_STORED = '저장만 됩니다. 아직 소리를 내는 곳이 없습니다.';
/** 이상 감지 두 스위치(서버 45295c76 · app-lx): 서버가 실제로 감지해 알림(JOINT_TEMP_SPIKE · JOINT_TEMP_OUTLIER)을 낸다 → 「저장만」 글 없음.
 *  문턱(°C · 창 초)은 시안에 입력 칸 자리가 없어 작은 글로 서버 값만 보인다(값이 없으면 서버 기본 10 °C · 120 초 · 15 °C). 조건은 서버와 같게 「이상」 */
type Anom = 'joint_temp_spike_alert' | 'joint_temp_outlier_alert';
export const spikeText = (c: number, s: number) => `${s % 60 === 0 ? `${s / 60} 분` : `${s} 초`} 안에 ${c} °C 이상 오르면`;
export const outlierText = (c: number) => `같은 다리 다른 관절보다 ${c} °C 이상 높으면`;
export const ANOM_400 = '서버가 값을 받지 않아 저장하지 않았습니다.';
/** 한 칸 검사: 정수 · 범위, 그리고 서버가 합쳐 볼 저장값(stored)과 순서. 맞으면 '' */
export function tempCheck(stored: Record<Temp, number>, k: Temp, raw: string): string {
  const t = TEMPS.find((x) => x.k === k)!, n = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(n) || n < 30 || n > t.max) return t.max === 110 ? '위험은 30 ~ 110 °C 정수로 넣으세요.' : '30 ~ 100 °C 정수로 넣으세요.';
  const v = { ...stored, [k]: n };
  return v.joint_temp_caution_c < v.joint_temp_warning_c && v.joint_temp_warning_c < v.joint_temp_danger_c ? '' : TEMP_ORDER;
}
/** PATCH /org/settings 거절 → 읽을 글: 422 = 순서(저장값과 합쳐 본 것) · 400 = 범위 · 형식 · 403 = 총괄만 */
export const alertFail = (f: ApiFail) => f.status === 422 ? TEMP_ORDER_422 : f.status === 400 ? TEMP_RANGE_400 : f.status === 403 ? ONLY_ADMIN : f.message;

/** 알림(u9_5). 관절 온도 단계 = 조직 설정 joint_temp_*_c(총괄만 바꿈 · 옛 서버면 시안 값 50 · 60 · 70 + 까닭). 이상 감지 기준 · 배터리 위험 10 % 는 시안 경보 값 그대로(서버 값 없음, 시안 결정).
 *  배터리 주의 = 조직 설정 battery_low_pct. 소리 = alert_sound(저장만 · 소리 내는 곳 없음을 밝힘) */
function Alerts({ admin, cancel }: { admin: boolean; cancel?: AbortSignal }) {
  const flipping = useRef<Anom | null>(null);   // 이상 감지 스위치 저장 중이면 400 을 온도 범위 글이 아닌 스위치 글로
  const org = useOrgSettings(cancel, (f) => flipping.current && f.status === 400 ? ANOM_400 : alertFail(f));
  const low = org.v?.battery_low_pct, sound = org.v?.alert_sound;
  const c = org.v?.joint_temp_caution_c, w = org.v?.joint_temp_warning_c, d = org.v?.joint_temp_danger_c;
  const temps = c != null && w != null && d != null ? { joint_temp_caution_c: c, joint_temp_warning_c: w, joint_temp_danger_c: d } : null;
  const [draft, setDraft] = useState<Partial<Record<Temp, string>>>({}), [bad, setBad] = useState<{ k: Temp | 'alert_sound' | Anom; why: string } | null>(null);
  const edit = TEMP_EDIT.live && admin && !!temps;
  const commit = async (k: Temp) => {
    const raw = draft[k];
    if (!temps || raw == null || org.busy) return;
    if (raw.trim() === String(temps[k])) { setDraft(({ [k]: _, ...x }) => x); setBad(null); return; }
    const why = tempCheck(temps, k, raw);
    if (why) { setBad({ k, why }); return; }
    setBad(null);
    if (await org.save({ [k]: Number(raw.trim()) })) setDraft(({ [k]: _, ...x }) => x); else setBad({ k, why: '' });   // why '' = 서버 글(org.err)
  };
  const flip = async () => { if (admin && sound != null && !org.busy) { setBad(null); if (!await org.save({ alert_sound: !sound })) setBad({ k: 'alert_sound', why: '' }); } };
  const anom = (k: Anom) => org.v?.[k];
  const flipAnom = async (k: Anom) => {
    const on = anom(k);
    if (!admin || on == null || org.busy) return;
    setBad(null); flipping.current = k;
    const ok = await org.save({ [k]: !on });
    flipping.current = null;
    if (!ok) setBad({ k, why: '' });
  };
  const why = (k: Temp | 'alert_sound' | Anom) => bad?.k === k ? bad.why || org.err : '';
  const tempWhy = TEMPS.find((t) => why(t.k));
  return <>
  <div className="hd"><span className="ttl">알림</span>
    <p>언제 알릴지 정합니다. 단계마다 숫자와 글을 함께 보여 줍니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"1528px",height:"280px"}}>
    <div className="ph"><span className="ttl">관절 온도</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><span className="mu2" style={{fontSize:"13.5px",fontWeight:600}}>최고 관절 온도 기준</span></span></div>
    <div style={{position:"relative",height:"100px",marginTop:"4px"}}>
      <div style={{position:"absolute",left:"0.0px",width:"556.0px",top:"44px",height:"44px",borderRadius:"10px",background:"#00c389",opacity:0.55,boxShadow:"inset 0 1px 0 rgba(255,255,255,.3)"}} />
      <div style={{position:"absolute",left:"14.0px",top:"55px",fontSize:"15px",fontWeight:800,color:"#fff",textShadow:"0 1px 2px rgba(0,0,0,.3)"}}>보통</div>
      <div style={{position:"absolute",left:"560.0px",width:"276.0px",top:"44px",height:"44px",borderRadius:"10px",background:"#f2b705",opacity:0.65,boxShadow:"inset 0 1px 0 rgba(255,255,255,.3)"}} />
      <div style={{position:"absolute",left:"574.0px",top:"55px",fontSize:"15px",fontWeight:800,color:"#fff",textShadow:"0 1px 2px rgba(0,0,0,.3)"}}>주의</div>
      <div style={{position:"absolute",left:"840.0px",width:"276.0px",top:"44px",height:"44px",borderRadius:"10px",background:"#ff4d4f",opacity:0.55,boxShadow:"inset 0 1px 0 rgba(255,255,255,.3)"}} />
      <div style={{position:"absolute",left:"854.0px",top:"55px",fontSize:"15px",fontWeight:800,color:"#fff",textShadow:"0 1px 2px rgba(0,0,0,.3)"}}>경고</div>
      <div style={{position:"absolute",left:"1120.0px",width:"276.0px",top:"44px",height:"44px",borderRadius:"10px",background:"#ff4d4f",opacity:0.95,boxShadow:"inset 0 1px 0 rgba(255,255,255,.3)"}} />
      <div style={{position:"absolute",left:"1134.0px",top:"55px",fontSize:"15px",fontWeight:800,color:"#fff",textShadow:"0 1px 2px rgba(0,0,0,.3)"}}>위험</div>
      {TEMPS.map((t) => <div key={t.k}>
        {edit ? <div className={why(t.k) ? 'inp bad' : 'inp'} style={{position:"absolute",left:`${t.x}px`,top:"-6px",transform:"translateX(-50%)",height:"38px",width:"112px",padding:"0 10px",gap:"4px"}}>
          <input type="number" min={30} max={t.max} step={1} inputMode="numeric" aria-label={t.label} aria-invalid={!!why(t.k) || undefined} aria-describedby={why(t.k) ? 'u9-temp-why' : undefined}
            value={draft[t.k] ?? String(temps![t.k])} readOnly={org.busy} onChange={(e) => { const v = e.target.value; setDraft((x) => ({ ...x, [t.k]: v })); }}
            onBlur={() => commit(t.k)} onKeyDown={(e) => { if (e.key === 'Enter') commit(t.k); }} data-u9-temp={t.k}
            style={{width:"58px",background:"transparent",border:0,color:"inherit",font:"inherit",fontSize:"20px",fontWeight:800,textAlign:"right",outline:"none"}} /><span style={{fontSize:"16px",fontWeight:800}}>°C</span></div>
        : <div style={{position:"absolute",left:`${t.x}px`,top:"0",fontSize:"22px",fontWeight:800,transform:"translateX(-50%)"}} data-u9-temp={t.k}>{temps?.[t.k] ?? t.design} °C</div>}
        <div style={{position:"absolute",left:`${t.x}px`,top:"34px",width:"2px",height:"64px",background:"rgba(255,255,255,.55)"}} /></div>)}
      {tempWhy && <div id="u9-temp-why" role="alert" className="why" style={{position:"absolute",left:`${tempWhy.x - 56}px`,top:"100px",margin:0,whiteSpace:"nowrap",color:"#ff4d4f",fontSize:"12.5px"}} data-why>{why(tempWhy.k)}</div>}</div>
    <div className="row" style={{gap:"28px",marginTop:"22px",fontSize:"14.5px",fontWeight:700}}><span className="row" style={{gap:"8px"}}><svg className="ic" viewBox="0 0 24 24" style={{width:"18px",height:"18px"}}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>모터 보호 기능이 작동하면 온도와 상관없이 위험</span><span className="row mu2" style={{gap:"8px",fontWeight:600}}><svg className="ic" viewBox="0 0 24 24" style={{width:"18px",height:"18px"}}><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg>알림은 로봇을 세우지 않고, 멈출지 물어봅니다.</span></div>
    {org.v && temps && !edit && <div className="why" style={{marginTop:"12px",color:"#f2b705"}} data-u9-temp-admin>{TEMP_EDIT.live ? ONLY_ADMIN : TEMP_LOCKED}</div>}
    {org.v && temps && TEMP_EDIT.live && <p className="why" style={{marginTop:!edit ? "4px" : "12px",fontSize:"12.5px"}} data-u9-temp-note data-why>{TEMP_LIMITS}</p>}
    {org.v && <p className="why" style={{marginTop:temps ? "4px" : "12px",fontSize:"12.5px"}} data-u9-temp-rearm={temps ? '' : undefined} data-u9-temp-note={temps ? undefined : ''} data-why>{temps ? TEMP_REARM : TEMP_NO_SERVER}</p>}</div>
  <div className="pane" style={{left:"368px",top:"464px",width:"560px",height:"300px"}}>
    <div className="ph"><span className="ttl">이상 감지</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    {([['joint_temp_spike_alert', '급상승', '급상승 알림', spikeText(org.v?.joint_temp_spike_c ?? 10, org.v?.joint_temp_spike_window_s ?? 120)],
      ['joint_temp_outlier_alert', '한 관절만 뜨거움', '한 관절만 뜨거움 알림', outlierText(org.v?.joint_temp_outlier_c ?? 15)]] as const).map(([k, name, label, rule]) => {
      const on = anom(k), note = on == null ? '' : !admin ? ONLY_ADMIN : why(k);
      return <div key={k} className="rw" style={{minHeight:"76px"}}>{k === 'joint_temp_spike_alert'
        ? <svg className="ic" viewBox="0 0 24 24" style={{width:"22px",height:"22px"}}><path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" /></svg> : <KindIcon kind="real" size={22} />}
        <div>{name}{on != null && <small data-u9-anom-rule={k}>{rule}</small>}{note && <small role={admin ? 'alert' : undefined} style={admin ? {color:"#ff4d4f"} : undefined} data-u9-anom-note={k}>{note}</small>}</div>
        <div className="r">{on == null ? FIXED_SETTING : <span className={`sw${on ? ' on' : ''}${admin ? '' : ' lock'}`} role="switch" tabIndex={admin ? 0 : -1} aria-checked={on} aria-disabled={!admin || undefined} aria-label={label}
          onClick={() => flipAnom(k)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); flipAnom(k); } }} data-u9-anom={k} />}</div></div>;
    })}</div>
  <div className="pane" style={{left:"952px",top:"464px",width:"500px",height:"300px"}}>
    <div className="ph"><span className="ttl">배터리</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div className="row" style={{gap:"16px",minHeight:"76px",borderTop:"1px solid var(--line)"}}><span style={{position:"relative",width:"58px",height:"28px",border:"2px solid #c9ced6",borderRadius:"7px",padding:"3px"}}><i style={{display:"block",height:"100%",width:`${low ?? 0}%`,borderRadius:"3px",background:"#f2b705"}} /></span><i style={{width:"4px",height:"8px",borderRadius:"2px",background:"#c9ced6",marginLeft:"-14px"}} />
      <div style={{fontSize:"24px",fontWeight:800}} data-u9-low>{low != null ? `${low} %` : ''}</div>
      <div style={{fontSize:"15px",fontWeight:700}}>주의 · 반복 알림</div></div>
    <div className="row" style={{gap:"16px",minHeight:"76px",borderTop:"1px solid var(--line)"}}><span style={{position:"relative",width:"58px",height:"28px",border:"2px solid #c9ced6",borderRadius:"7px",padding:"3px"}}><i style={{display:"block",height:"100%",width:"10%",borderRadius:"3px",background:"#ff4d4f"}} /></span><i style={{width:"4px",height:"8px",borderRadius:"2px",background:"#c9ced6",marginLeft:"-14px"}} />
      <div style={{fontSize:"24px",fontWeight:800}}>10 %</div>
      <div style={{fontSize:"15px",fontWeight:700}}>위험 · 반복 알림</div></div></div>
  <div className="pane" style={{left:"1476px",top:"464px",width:"420px",height:"300px"}}>
    <div className="ph"><span className="ttl">받는 곳</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div className="rw"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z" /><path d="M20.054 15.987H3.946" /></svg>
      <div>PC 위쪽 알림 종<small>아래에서 받을 알림을 선택하세요.</small></div>
      <div className="r"><span className="mu2">항상 표시</span></div></div>
    <PushSettings cancel={cancel} />
    <div className="rw"><svg className="ic" viewBox="0 0 24 24" style={{width:"20px",height:"20px"}}><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /></svg>
      <div>소리{sound != null && <small data-u9-sound-note>{!admin ? ONLY_ADMIN : why('alert_sound') || SOUND_STORED}</small>}</div>
      <div className="r">{sound == null ? FIXED_SETTING : <span className={`sw${sound ? ' on' : ''}${admin ? '' : ' lock'}`} role="switch" tabIndex={admin ? 0 : -1} aria-checked={sound} aria-disabled={!admin || undefined} aria-label="경고 · 위험 알림 소리"
        onClick={flip} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } }} data-u9-sound />}</div></div></div>
  <AlertExamples caution={c ?? TEMPS[0].design} warning={w ?? TEMPS[1].design} danger={d ?? TEMPS[2].design} />
  <div className="pane" style={{left: 1432, top: 788, width: 464, height: grow(268)}} aria-label="받을 알림">
    <div className="ph"><span className="ttl">받을 알림</span></div>
    <NotificationPreferences cancel={cancel} />
  </div>
  </>;
}


/** 시안 u9_5 「이렇게 알립니다」: 지금 기준값으로 만든 예시 카드 셋(실제 로봇 · 사건 아님). 주의 = 주의 기준 + 2 °C, 경고 = 경고 기준 + 3 °C(다음 단계 아래로),
 *  위험 = 배터리 위험 10 % 아래. 「멈춤」 은 모양만(예시라 누를 수 없음) */
export const ALERT_EXAMPLE = '예시 · 실제 로봇이 아닙니다 · 정지는 권하기만 합니다';
function AlertExamples({ caution, warning, danger }: { caution: number; warning: number; danger: number }) {
  const cards: { lv: string; tone: string; fill: string; who: string; what: string; val: string; note: string }[] = [
    { lv: '주의', tone: '#f2b705', fill: 'rgba(242,183,5,.08)', who: 'K-02', what: '오른쪽 앞다리 무릎', val: `${Math.min(caution + 2, warning - 1)} °C`, note: '계속 걷는 중' },
    { lv: '경고', tone: '#ff4d4f', fill: 'rgba(255,77,79,.08)', who: 'K-03', what: '왼쪽 뒷다리 무릎', val: `${Math.min(warning + 3, danger - 1)} °C`, note: '같은 다리 다른 관절보다 16 °C 높음' },
    { lv: '위험', tone: '#ff4d4f', fill: 'rgba(255,77,79,.16)', who: 'K-05', what: '배터리', val: '9 %', note: '반복 알림 중' },
  ];
  return <div className="pane" style={{left:"368px",top:"788px",width:"1040px",height:grow(268)}} aria-label="이렇게 알립니다">
    <div className="ph"><span className="ttl">이렇게 알립니다</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}><span className="mu2" style={{fontSize:"13.5px",fontWeight:600}}>{ALERT_EXAMPLE}</span></span></div>
    <div className="row" style={{gap:"20px",alignItems:"stretch",marginTop:"20px"}}>
      {cards.map((k) => <div key={k.lv} className="u9-ex" style={{position:"relative",flex:1,minWidth:0,padding:"22px 18px 18px",borderRadius:"16px",background:k.fill,border:`1px solid ${k.tone}`,boxShadow:"inset 0 1px 0 rgba(255,255,255,.08)"}} data-u9-example={k.lv}>
        <span style={{position:"absolute",left:"16px",top:"-12px",height:"24px",padding:"0 10px",borderRadius:"8px",background:k.tone,color:"#fff",fontSize:"12px",fontWeight:800,display:"flex",alignItems:"center"}}>{k.lv}</span>
        <div className="row" style={{gap:"10px"}}><b style={{fontSize:"17px",color:k.lv === '주의' ? undefined : k.tone}}>{k.who}</b><span className="mu2" style={{fontSize:"13.5px",fontWeight:600,whiteSpace:"nowrap"}}>{k.what}</span><b style={{marginLeft:"auto",fontSize:"26px",color:k.lv === '주의' ? undefined : k.tone}} data-u9-example-val>{k.val}</b></div>
        <div className="row" style={{gap:"10px",marginTop:"14px"}}><span className="mu2" style={{fontSize:"13px",fontWeight:600}}>{k.note}</span><span className="btns" aria-hidden="true" style={{marginLeft:"auto",height:"36px",padding:"0 14px",fontSize:"13px"}}>멈춤</span></div></div>)}</div></div>;
}

/** 영어로 바뀌는 범위(사전 lang.en.ts). 서버 글까지 바뀌면(서버 locale) 이 줄을 뺀다 */
export const LANG_SCOPE = '영어로 바뀌는 곳: 앱 글 전부. 서버가 보낸 글(이름 · 사건 · 알림)은 그대로입니다.';
/** 표시(u9_6 총괄 · u9_9 운영자). 화면 밝기 = 머리 메뉴 밝기와 같은 값(theme.tsx). 언어 = 이 기기 값(lang.tsx), 데모 표시는 서버 값이 없어 잠금 */
function Display({ admin, cancel }: { admin: boolean; cancel?: AbortSignal }) {
  const org = useOrgSettings(cancel), demo = org.v?.show_demo_label;   // 데모 표시 = 조직 설정 show_demo_label(총괄만 PATCH)
  const flip = () => { if (admin && demo != null && !org.busy) org.save({ show_demo_label: !demo }); };
  const [pref] = useTheme();
  const pick = (t: ThemePref) => ({ role: 'radio', tabIndex: 0, 'aria-checked': pref === t, onClick: () => setThemePref(t), onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') setThemePref(t); } });
  const lang = useLang(), say = (l: Lang) => ({ role: 'radio', tabIndex: 0, 'aria-checked': lang === l, onClick: () => setLang(l), onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter') setLang(l); } });
  return <>
  <div className="hd"><span className="ttl">표시</span>
    <p>화면 밝기 · 언어 · 데모 표시. 여기서만 바꿉니다.</p></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"1040px",height:"560px"}}>
    <div className="ph"><span className="ttl">화면 밝기</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div style={{display:"flex",gap:"16px"}} role="radiogroup" aria-label="화면 밝기">
      <div className={pref === 'light' ? 'pv on' : 'pv'} {...pick('light')} aria-label="밝게">
        <div className="pvs"><div style={{position:"absolute",inset:"0",background:"rgba(246,247,246,.25)"}} /><div className="tb" style={{background:"rgba(255,255,255,.85)"}}><i style={{width:"40px",background:"#1f2421",opacity:".7"}} /><i style={{width:"22px",background:"#1f2421",opacity:".35"}} /><i style={{width:"22px",background:"#1f2421",opacity:".35"}} /></div><div className="cd" style={{background:"linear-gradient(180deg,rgba(255,255,255,.8),rgba(255,255,255,.55))",boxShadow:"0 4px 10px rgba(0,0,0,.2)"}} /><div className="st2" /></div>
        <div className="row" style={{gap:"10px",marginTop:"14px",fontSize:"15px",fontWeight:800}}><span className={pref === 'light' ? 'radio on' : 'radio'} />밝게<span className="mu2" style={{fontSize:"13px",fontWeight:600,marginLeft:"auto"}}>현장 폰 기본</span></div></div>
      <div className={pref === 'dark' ? 'pv on' : 'pv'} {...pick('dark')} aria-label="어둡게">
        <div className="pvs"><div style={{position:"absolute",inset:"0",background:"rgba(12,15,20,.62)"}} /><div className="tb" style={{background:"rgba(12,15,20,.85)"}}><i style={{width:"40px",background:"#ffffff",opacity:".7"}} /><i style={{width:"22px",background:"#ffffff",opacity:".35"}} /><i style={{width:"22px",background:"#ffffff",opacity:".35"}} /></div><div className="cd" style={{background:"linear-gradient(180deg,rgba(28,32,40,.8),rgba(18,20,26,.6))",boxShadow:"0 4px 10px rgba(0,0,0,.2)"}} /><div className="st2" /></div>
        <div className="row" style={{gap:"10px",marginTop:"14px",fontSize:"15px",fontWeight:800}}><span className={pref === 'dark' ? 'radio on' : 'radio'} />어둡게<span className="mu2" style={{fontSize:"13px",fontWeight:600,marginLeft:"auto"}}>관제 PC 기본</span></div></div>
      <div className={pref === 'system' ? 'pv on' : 'pv'} {...pick('system')} aria-label="기기 설정 따르기">
        <div className="pvs"><div style={{position:"absolute",inset:"0",background:"linear-gradient(115deg,rgba(246,247,246,.25) 50%,rgba(12,15,20,.62) 50%)"}} /><div className="tb" style={{background:"linear-gradient(90deg,rgba(255,255,255,.85) 50%,rgba(12,15,20,.85) 50%)"}}><i style={{width:"40px",background:"#1f2421",opacity:".7"}} /><i style={{width:"22px",background:"#1f2421",opacity:".35"}} /><i style={{width:"22px",background:"#1f2421",opacity:".35"}} /></div><div className="cd" style={{background:"linear-gradient(180deg,rgba(255,255,255,.8),rgba(255,255,255,.55))",boxShadow:"0 4px 10px rgba(0,0,0,.2)"}} /><div className="st2" /></div>
        <div className="row" style={{gap:"10px",marginTop:"14px",fontSize:"15px",fontWeight:800}}><span className={pref === 'system' ? 'radio on' : 'radio'} />기기 설정 따르기<span className="mu2" style={{fontSize:"13px",fontWeight:600,marginLeft:"auto"}}>기기 설정대로</span></div></div></div>
    <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"18px"}}>바꾸면 모든 화면에 바로 적용됩니다.</p></div>
  <div className="pane" style={{left:"1432px",top:"160px",width:"464px",height:"560px"}}>
    <div className="ph"><span className="ttl">언어</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div style={{display:"flex",flexDirection:"column",gap:"12px"}} role="radiogroup" aria-label="언어">
      <div className={lang === 'ko' ? 'pv on' : 'pv'} style={{padding:"20px",flex:"none"}} {...say('ko')} aria-label="한국어">
        <div className="row" style={{gap:"14px",fontSize:"17px",fontWeight:800}}><span className={lang === 'ko' ? 'radio on' : 'radio'} />한국어{lang === 'ko' && <span className="mu2" style={{marginLeft:"auto",fontSize:"13px",fontWeight:600}}>지금</span>}</div>
        <div translate="no" className="row" style={{gap:"10px",marginTop:"16px",height:"52px",padding:"0 14px",borderRadius:"12px",background:"linear-gradient(180deg,rgba(255,77,79,.22),rgba(255,77,79,.12))",border:"1px solid rgba(255,77,79,.45)",fontSize:"14px",fontWeight:800}}><svg className="ic" viewBox="0 0 24 24" style={{width:"17px",height:"17px"}}><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></svg>정지 잠금<span style={{fontSize:"12.5px",fontWeight:600,opacity:".75"}}>로봇이 멈췄습니다</span></div></div>
      <div className={lang === 'en' ? 'pv on' : 'pv'} style={{padding:"20px",flex:"none"}} {...say('en')} aria-label="English">
        <div className="row" style={{gap:"14px",fontSize:"17px",fontWeight:800}}><span className={lang === 'en' ? 'radio on' : 'radio'} />English{lang === 'en' && <span className="mu2" style={{marginLeft:"auto",fontSize:"13px",fontWeight:600}}>지금</span>}</div>
        <div translate="no" className="row" style={{gap:"10px",marginTop:"16px",height:"52px",padding:"0 14px",borderRadius:"12px",background:"linear-gradient(180deg,rgba(255,77,79,.22),rgba(255,77,79,.12))",border:"1px solid rgba(255,77,79,.45)",fontSize:"14px",fontWeight:800}}><svg className="ic" viewBox="0 0 24 24" style={{width:"17px",height:"17px"}}><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></svg>Stop latched<span style={{fontSize:"12.5px",fontWeight:600,opacity:".75"}}>The robot has stopped</span></div></div></div>
    <p className="mu2" style={{fontSize:"13px",fontWeight:600,marginTop:"16px"}}>위 두 카드는 언어별 알림 예시입니다.</p>
    {/* 시안 밖 · 새로 그림: 사전이 아직 모든 탭을 덮지 못한 동안만 범위를 밝힌다(lang.en.ts) */}
    <p className="mu2" style={{fontSize:"12.5px",fontWeight:600,marginTop:"8px",opacity:.8}} data-why>{LANG_SCOPE}</p></div>
  <div className="pane" style={{left:"368px",top:"744px",width:"1528px",height:grow(312)}} aria-label="데모 로봇 표시">
    <div className="ph"><span className="ttl">데모 로봇 표시</span><span className="only">총괄만</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}} /></div>
    <div className="row" style={{gap:"28px",alignItems:"center"}}>
      <div style={{width:"560px",fontSize:"15px",fontWeight:700}}>데모 로봇에 「데모」 표시
        <div className="mu2" style={{fontSize:"13.5px",fontWeight:600,marginTop:"8px",lineHeight:1.6}}>발표할 때는 끄세요. 끄면 표시만 사라지고 데모 로봇은 실제 로봇과 같은 모양으로 보입니다.</div>
        {!admin ? <div className="why" style={{marginTop:"10px",color:"#f2b705"}}>{ONLY_ADMIN}</div> : org.err ? <div className="why" style={{marginTop:"10px"}} role="alert" data-why>{org.err}</div>
          : demo == null && org.v && <div className="why" style={{marginTop:"10px"}} data-why>켜고 끄는 값을 저장하는 서버 기능이 아직 없습니다.</div>}</div>
      {/* 켬 · 끔 그림: 시안 pc_route.jpg 는 공개 판 관문(gateway.mjs)이 내주지 않아 운영에서 빈 칸이었다 → 관문 목록 안의 관제 공장 지도 그림(12/02 A4) */}
      <div className="row" style={{gap:"14px",flex:1}}>
        <div style={{flex:1}}><div className="lab">켬</div><div style={{flex:1,height:"170px",borderRadius:"14px",position:"relative",overflow:"hidden",background:"#d9d3d0 url(/proto-assets/shared/map_large_factory_k01.jpg) 40% 50%/cover",boxShadow:"0 8px 20px rgba(0,0,0,.3)"}}><div className="g dk" style={{left:"10px",bottom:"10px",height:"36px",padding:"0 10px",borderRadius:"11px",display:"flex",alignItems:"center",gap:"8px",fontSize:"13px",fontWeight:800}}>K-07<span style={{height:"20px",padding:"0 7px",borderRadius:"6px",fontSize:"11px",fontWeight:800,background:"rgba(242,183,5,.9)",color:"#1d1406",display:"flex",alignItems:"center"}}>데모</span><span style={{fontSize:"11.5px",fontWeight:600,opacity:".75"}}>순찰 중</span></div></div></div>
        <div style={{flex:1}}><div className="lab">끔</div><div style={{flex:1,height:"170px",borderRadius:"14px",position:"relative",overflow:"hidden",background:"#d9d3d0 url(/proto-assets/shared/map_large_factory_k01.jpg) 40% 50%/cover",boxShadow:"0 8px 20px rgba(0,0,0,.3)"}}><div className="g dk" style={{left:"10px",bottom:"10px",height:"36px",padding:"0 10px",borderRadius:"11px",display:"flex",alignItems:"center",gap:"8px",fontSize:"13px",fontWeight:800}}>K-07<span style={{fontSize:"11.5px",fontWeight:600,opacity:".75"}}>순찰 중</span></div></div></div></div><span className={`sw${demo !== false ? ' on' : ''}${!admin || demo == null ? ' lock' : ''}`} role="switch" tabIndex={admin && demo != null ? 0 : -1} aria-checked={demo !== false} aria-disabled={!admin || demo == null || undefined} aria-label="데모 로봇에 「데모」 표시"
        onClick={flip} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } }} data-u9-demo /></div></div>
  </>;
}

/** 조작(u9_7). 키 목록은 실제 키 배치(contracts/teleop KEYMAP)대로 · 줄 꼴은 시안 그대로(키 동작은 로봇 탭 몫, 여기서 바꾸지 않음). 켜고 끄는 값 · 조이스틱 · 음성은 앱 · 서버에 아직 없어 잠금 + 까닭 */
/** 조작 입력 끄기(W54 · 팀장 11:43). 서버 조직 설정 칸(app-lx 830a41f2 · INPUT-SWITCH-NOTE: 키보드 · 조이스틱 · 모바일 셋 · 기본 true = 그 입력을 받음)의 이름(W57).
 *  응답에 칸이 없으면(옛 서버) 그 스위치는 잠금 + 까닭 그대로 · 있으면 열린다(값 true = 받음 · 스위치 켬 = 끔) · PATCH 는 총괄만 */
export const INPUT_ON_KEY: Record<'keyboard' | 'joystick' | 'touch', 'input_keyboard_enabled' | 'input_joystick_enabled' | 'input_mobile_enabled' | null> = { keyboard: 'input_keyboard_enabled', joystick: 'input_joystick_enabled', touch: 'input_mobile_enabled' };
export const INPUT_STOP_LINE = '입력을 꺼도 정지 (STOP · Space) 는 늘 됩니다';
export const INPUT_NO_SERVER = '서버에 저장 칸이 아직 없습니다';
/** 끈 입력 안내 한 줄(조종 화면의 거절 글은 장치마다 rt INPUT_OFF_NOTICE · W57) */
export const INPUT_OFF_REFUSED = '이 입력은 설정에서 꺼져 있습니다 · 정지는 늘 됩니다';
/** 카드 머리 줄의 「이 입력 끄기」 스위치. 서버 칸이 없으면 잠금(aria-disabled) · 운영자는 총괄만 */
function InputOff({ kind, org, admin }: { kind: keyof typeof INPUT_ON_KEY; org: ReturnType<typeof useOrgSettings>; admin: boolean }) {
  const key = INPUT_ON_KEY[kind], v = key ? (org.v as Record<string, unknown> | null)?.[key] : undefined, live = typeof v === 'boolean';
  const off = live && v === false, can = live && admin;
  const flip = () => { if (can && !org.busy) void org.save({ [key!]: !v } as Parameters<typeof org.save>[0]); };
  return <span className="row" style={{gap:"8px"}}><span className="mu2" style={{fontSize:"13px",fontWeight:600}}>이 입력 끄기</span>
    <span className={`sw${off ? ' on' : ''}${can ? '' : ' lock'}`} role="switch" tabIndex={can ? 0 : -1} aria-checked={off} aria-disabled={!can || undefined} aria-label="이 입력 끄기"
      title={!live ? INPUT_NO_SERVER : !admin ? ONLY_ADMIN : undefined} data-u9-input-off={kind}
      onClick={flip} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); flip(); } }} /></span>;
}
/** 「설정에서 변경할 수 없음」 은 그 카드의 끄기 스위치가 서버 칸으로 살아 있지 않을 때만(살아 있으면 바로 옆 스위치와 말이 어긋남 · W57) */
const inputFixed = (kind: keyof typeof INPUT_ON_KEY, org: ReturnType<typeof useOrgSettings>) => { const key = INPUT_ON_KEY[kind]; return key && typeof (org.v as Record<string, unknown> | null)?.[key] === 'boolean' ? null : FIXED_SETTING; };
/** 조작 화면에 한 줄(「입력이 겹치면」 칸 안): 정지는 늘 · 운영자면 총괄만 · 저장 실패 까닭. 칸마다 같은 글을 되풀이하지 않는다(R-01 · 팀장 11/30 17:24).
 *  서버 칸이 없는 입력은 그 칸 머리에 「설정에서 변경할 수 없음」 이 이미 있어 여기 다시 적지 않는다 */
const inputLine = (org: ReturnType<typeof useOrgSettings>, admin: boolean) => {
  const live = Object.values(INPUT_ON_KEY).some((key) => !!key && typeof (org.v as Record<string, unknown> | null)?.[key] === 'boolean');
  const why = !live ? '' : !admin ? ONLY_ADMIN : org.err;
  return <div className="why" style={{marginTop:"8px",fontSize:"12.5px"}} data-u9-input-line>{INPUT_STOP_LINE}{why && <> · <span role={admin ? 'alert' : undefined}>{why}</span></>}</div>;
};
function Controls({ openVoiceGuide, admin, cancel }: { openVoiceGuide: () => void; admin: boolean; cancel?: AbortSignal }) {
  const pad = usePad(), org = useOrgSettings(cancel);
  return <>
  <div className="hd"><span className="ttl">조작</span></div>
  <div className="pane" style={{left:"368px",top:"160px",width:"840px",height:grow(896)}} aria-label="키보드">
    <div className="kb">
      <div className="ph"><span className="ttl">키보드</span><span style={{marginLeft:"auto",display:"flex",gap:"14px",alignItems:"center"}}>{inputFixed('keyboard', org)}<InputOff kind="keyboard" org={org} admin={admin} /></span></div>
      {/* 실제 키 배치(contracts/teleop KEYMAP · 로봇 탭 · 시뮬 · 폰 같은 배치, 팀장 11-28 17:25): 시안 글(←→ 돌기 · ↓ 막힘)과 달라 실제대로 적는다.
          이동은 방향키만 적는다(R15 · mai 12/01: 로봇 탭 키 안내 「방향키 이동」 과 같게 · W · S 는 표에서 뺌) */}
      <div className="rw" data-keys="ArrowUp"><span className="keys"><kbd>↑</kbd></span>
        <div>앞으로<small>누르는 동안 걷습니다</small></div></div>
      <div className="rw" data-keys="ArrowDown"><span className="keys"><kbd>↓</kbd></span>
        <div>뒤로<small>누르는 동안 · 조직 속도 상한까지</small></div></div>
      <div className="rw" data-keys="ArrowLeft ArrowRight"><span className="keys"><kbd>←</kbd><kbd>→</kbd></span>
        <div>옆걸음<small>왼쪽 · 오른쪽</small></div></div>
      <div className="rw" data-keys="KeyA KeyD"><span className="keys"><kbd>A</kbd><kbd>D</kbd></span>
        <div>돌기<small>그 자리에서 왼쪽 · 오른쪽 · ↑ 와 함께 누르면 돌며 앞으로</small></div></div>
      <div className="rw"><span className="keys"><kbd>Space</kbd></span>
        <div>정지<small>어느 화면에서나 · 이동 입력보다 먼저</small></div></div>
      <div className="rw"><span className="keys"><kbd>Shift</kbd><kbd>1</kbd></span>
        <div>Classic Mode<small>멈춰 있을 때만 · 한 번 확인</small></div></div>
      <div className="rw"><span className="keys"><kbd>Shift</kbd><kbd>2</kbd></span>
        <div>Sports Mode<small>멈춰 있을 때만 · 한 번 확인</small></div></div>
      <div className="rw"><span className="keys"><kbd>Shift</kbd><kbd>3</kbd></span>
        <div>START Mode<small>멈춰 있을 때만 · 한 번 확인</small></div></div>
      <div className="rw"><span className="keys"><kbd>Shift</kbd><kbd>4</kbd></span>
        <div>AME-2 Mode<small>멈춰 있을 때만 · 한 번 확인</small></div></div>
      <div style={{marginTop:"12px",padding:"12px 20px",borderRadius:"14px",background:"rgba(255,255,255,.04)",border:"1px solid var(--line)"}} data-u9-clash>{/* D23: 키 줄 아홉 + 이 칸이 키보드 칸(896) 밖으로 9 px 넘치던 것 · 위 여백 · 안 여백을 줄임 */}
        <div className="row" style={{gap:"10px",fontSize:"15px",fontWeight:800}}><svg className="ic" viewBox="0 0 24 24" style={{width:"19px",height:"19px"}}><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg>입력이 겹치면</div>
        <div className="mu2" style={{fontSize:"13.5px",fontWeight:600,marginTop:"8px",lineHeight:1.7}}>정지가 이동보다 우선합니다. 리모컨이 앱보다 우선합니다. 한 로봇은 한 번에 입력 하나만 받습니다.</div>
        {inputLine(org, admin)}</div></div></div>
  <div className="pane" style={{left:"1232px",top:"160px",width:"664px",height:"282px"}} aria-label="조이스틱">
    <div className="ph"><span className="ttl">조이스틱</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>{pad ? <span className="okb" data-pad="on">연결됨 · 1 순위</span> : <span className="mu2" style={{fontSize:"13px",fontWeight:600}} data-pad="off">연결 안 됨</span>}{inputFixed('joystick', org)}<InputOff kind="joystick" org={org} admin={admin} /></span></div>
    <div className="row" style={{gap:"20px",alignItems:"center"}}>
      <div style={{flex:1}}>
        <div className="row" style={{gap:"14px",fontSize:"15px",fontWeight:700}}><span className="av2" style={{width:"48px",height:"48px"}}><svg className="ic" viewBox="0 0 24 24" style={{width:"24px",height:"24px"}}><line x1="6" x2="10" y1="11" y2="11" /><line x1="8" x2="8" y1="9" y2="13" /><line x1="15" x2="15.01" y1="12" y2="12" /><line x1="18" x2="18.01" y1="10" y2="10" /><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z" /></svg></span>왼쪽 스틱 이동 · 오른쪽 스틱 돌기</div>
        {/* 시안 밖 · 새로 그림: 시안 「모드 변경도 조이스틱 입력이 우선합니다」 는 아직 아님(스틱 이동 · 돌기만) → 연결된 조이스틱 이름 또는 연결 방법 */}
        <div className="mu2" style={{fontSize:"13.5px",fontWeight:600,marginTop:"12px",lineHeight:1.6}} data-pad-note>{pad ? pad.id.slice(0, 60) : '조이스틱을 꽂고 단추를 한 번 누르면 연결됩니다. 조종 화면에서 키보드와 같은 규칙으로 움직입니다.'}</div>
        </div><svg viewBox="0 0 220 130" style={{width:"220px",height:"130px"}}><path d="M50 20h120a42 42 0 0 1 42 42v8a40 40 0 0 1-72 24l-6-8H86l-6 8a40 40 0 0 1-72-24v-8a42 42 0 0 1 42-42z" fill="rgba(255,255,255,.05)" stroke="rgba(255,255,255,.3)" strokeWidth="1.6" /><circle cx="62" cy="60" r="20" fill="rgba(0,195,137,.18)" stroke="#00c389" strokeWidth="1.6" /><circle cx="62" cy="60" r="7" fill="#00c389" /><circle cx="152" cy="74" r="16" fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.4)" strokeWidth="1.6" /><circle cx="152" cy="74" r="6" fill="rgba(255,255,255,.5)" /></svg></div></div>
  <div className="pane" style={{left:"1232px",top:"467px",width:"664px",height:"282px"}} aria-label="음성">
    <VoicePane openVoiceGuide={openVoiceGuide} />
  </div>
  <div className="pane" style={{left:"1232px",top:"774px",width:"664px",height:grow(282)}}>
    <div className="ph"><span className="ttl">모바일 (폰 터치)</span><span style={{marginLeft:"auto",display:"flex",gap:"14px",alignItems:"center"}}>{inputFixed('touch', org)}<InputOff kind="touch" org={org} admin={admin} /></span></div>
    <div className="row" style={{gap:"20px",alignItems:"center"}}>
      <div style={{flex:1}}>
        <div className="row" style={{gap:"14px",fontSize:"15px",fontWeight:700}}><span className="av2" style={{width:"48px",height:"48px"}}><svg className="ic" viewBox="0 0 24 24" style={{width:"24px",height:"24px"}}><rect width="14" height="20" x="5" y="2" rx="2" ry="2" /><path d="M12 18h.01" /></svg></span>왼쪽 스틱 이동 · 동작 단추</div>
        <div className="mu2" style={{fontSize:"13.5px",fontWeight:600,marginTop:"12px",lineHeight:1.6}}>정지 버튼은 늘 오른쪽 아래에 있습니다.</div>
        </div><svg viewBox="0 0 220 120" style={{width:"220px",height:"120px"}}><rect x="6" y="10" width="208" height="100" rx="18" fill="rgba(255,255,255,.05)" stroke="rgba(255,255,255,.3)" strokeWidth="1.6" /><circle cx="48" cy="76" r="22" fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.35)" strokeWidth="1.4" /><circle cx="48" cy="76" r="9" fill="rgba(255,255,255,.7)" /><rect x="166" y="74" width="38" height="28" rx="7" fill="#ff4d4f" /><rect x="166" y="20" width="38" height="46" rx="7" fill="rgba(255,255,255,.08)" stroke="rgba(255,255,255,.25)" /></svg></div></div>
  </>;
}

/** 조작 · 음성(u9_7 「누르는 동안 듣기」). 스위치 = 이 기기에서 로봇 탭 · 폰 조종의 말하기 단추를 보일지(voicePref · fh.voice).
 *  단추를 누르는 동안만 마이크를 열어 파형을 보이고 떼면 끈다(로봇이 정해지지 않은 화면이라 서버로 보내지 않음). Space 는 정지 키라 묶지 않고 Enter 만 */
function VoicePane({ openVoiceGuide }: { openVoiceGuide: () => void }) {
  const on = useVoicePref(), server = useSyncExternalStore(voiceFeature.sub, voiceFeature.get), mic = useMicTest();
  const flip = () => { if (on) mic.up(); voicePref.set(!on); };
  // 카드 꼴은 옆 조이스틱 · 폰 터치 칸과 같게(W54 · 팀장 11:32): 머리 줄 오른쪽 = 「음성 명령」 쪽으로 가는 단추 + 스위치, 몸 = 왼쪽 글 · 오른쪽 220 px 그림(파형)
  return <>
    <div className="ph"><span className="ttl">음성</span><span style={{marginLeft:"auto",display:"flex",gap:"10px",alignItems:"center"}}>
      <button type="button" className="btns sb" data-open-voice-guide onClick={openVoiceGuide}>음성 명령 보기</button>
      <span className={`sw${on ? ' on' : ''}`} role="switch" tabIndex={0} aria-checked={on} aria-label="이 기기에서 음성 쓰기" data-u9-voice-sw
        onClick={flip} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); flip(); } }} /></span></div>
    {/* 몸 = 옆 조이스틱 · 폰 터치 칸과 같은 꼴: 왼쪽 아이콘 · 글, 오른쪽 220 px 그림 자리 = 파형 + 「누르는 동안 듣기」(12/02 A4 · 팀장 「오른쪽」) */}
    <div className="row" style={{gap:"20px",alignItems:"center"}}>
      <div style={{flex:1,minWidth:0}}>
        <div className="row" style={{gap:"14px",fontSize:"15px",fontWeight:700}}><span className="av2" style={{width:"48px",height:"48px"}}><svg className="ic" viewBox="0 0 24 24" style={{width:"24px",height:"24px"}}><path d="M12 19v3m7-12v2a7 7 0 0 1-14 0v-2" /><rect x="9" y="2" width="6" height="13" rx="3" /></svg></span>로봇을 부른 뒤 말로 명령</div>
        <div className="mu2" style={{fontSize:"13.5px",fontWeight:600,marginTop:"12px",lineHeight:1.6}}>{VOICE_DIRECT}</div>
        <div className="why" role={mic.why ? 'alert' : undefined} style={{marginTop:"6px",fontSize:"12.5px",color:mic.why ? '#ff4d4f' : undefined}} data-u9-voice-why>{mic.why || (!on ? '꺼 두면 로봇 탭 · 폰 조종에 말하기 단추가 보이지 않습니다.' : !server ? VOICE_NO_SERVER : '여기서는 마이크 소리만 확인합니다. 로봇에 보내지 않습니다.')}</div></div>
      <div className="u9-voice-side">
        <div className="row u9-wave" aria-hidden="true" data-u9-wave>
          {mic.bars.map((v, i) => <i key={i} style={{width:"7px",height:`${Math.round(8 + v * 44)}px`,borderRadius:"4px",background:"#00c389",opacity:mic.on ? 0.5 + v * 0.45 : 0.3}} />)}</div>
        <button type="button" className="btns u9-ptt" disabled={!on} aria-pressed={mic.on} data-u9-ptt={mic.on ? 'listen' : 'idle'}
          onPointerDown={(e) => { e.preventDefault(); void mic.down(); }} onPointerUp={mic.up} onPointerLeave={mic.up} onPointerCancel={mic.up}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) void mic.down(); }} onKeyUp={(e) => { if (e.key === 'Enter') mic.up(); }} onBlur={mic.up}>
          <svg className="ic" viewBox="0 0 24 24" style={{width:"22px",height:"22px"}}><path d="M12 19v3m7-12v2a7 7 0 0 1-14 0v-2" /><rect x="9" y="2" width="6" height="13" rx="3" /></svg>{mic.on ? '듣는 중 · 떼면 멈춤' : '누르는 동안 듣기'}</button></div></div>
  </>;
}

/** 음성 명령 보기 창: 조작 화면 위에 앱의 다른 창(혼잡 시간 추가 · 걷기 모드 바꾸기)과 같은 꼴(가림막 + 밝은 유리 .g.modal · 아래 .mbtn).
 *  옛 판은 설정 화면 자리를 바꿔 「조작으로 돌아가기」 를 띄웠다(12/02 A4 검증 부분 통과). 닫기 = 단추 · Esc · 가림막 */
function VoiceModal({ close }: { close: () => void }) {
  return <>
    <div className="scrim u9-voice-scrim" onClick={close} />
    <div className="g modal u9-voice-modal" style={{ width: '1280px' }} role="dialog" aria-modal="true" aria-label="음성 명령"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }} data-u9-voice-modal>
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">음성 명령</span></div>
      <div style={{ marginTop: '18px' }}><VoiceGuide /></div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '20px' }}>
        <button type="button" className="mbtn sec" style={{ width: 'calc(50% - 5px)' }} autoFocus data-close-voice-guide onClick={close}>닫기</button></div>
    </div>
  </>;
}

/** 비밀번호 바꾸기 창(u9_2). 성공하면 서버가 모든 세션을 끝내므로 바로 로그인 화면(PW_DONE). 시안 글 「8 자 이상」 을 여기서 지킨다(서버는 1 자부터 받음) */
function PwModal({ close, cancel }: { close: () => void; cancel?: AbortSignal }) {
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false), [foc, setFoc] = useState('current'), [bad, setBad] = useState('');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget), cur = String(f.get('current')), next = String(f.get('next'));
    if (!cur) { setBad('current'); return setMsg('지금 비밀번호를 입력하세요.'); }
    if (next.length < 8) { setBad('next'); return setMsg('새 비밀번호는 8 자 이상이어야 합니다.'); }
    // 로그인 화면 창(loginform.tsx)과 같은 검사: 스페이스(정지 키) · 지금과 같은 값은 막음
    if (/\s/.test(next)) { setBad('next'); return setMsg('스페이스는 정지 키라서 비밀번호에 쓸 수 없습니다.'); }
    if (next === cur) { setBad('next'); return setMsg('지금 비밀번호와 다른 값을 입력하세요.'); }
    if (next !== String(f.get('again'))) { setBad('again'); return setMsg('새 비밀번호 두 칸이 서로 다릅니다.'); }
    setBusy(true); setMsg(''); setBad('');
    try { await api.password({ current_password: cur, new_password: next }, cancel); expireAuth(PW_DONE); }
    catch (err) { setMsg((err as ApiFail).message); setBusy(false); }
  };
  const inp = (name: string, ac: string) => <div className={`inp ${foc === name ? 'foc' : ''}${bad === name ? ' bad' : ''}`}><input className="dots" name={name} type="password" autoComplete={ac} maxLength={1024} autoFocus={name === 'current'} onFocus={() => setFoc(name)} onBlur={() => setFoc('')} /></div>;
  return <>
  <div className="scrim" onClick={close} />
  <form className="g modal" style={{width:"560px"}} role="dialog" aria-modal="true" aria-label="비밀번호 바꾸기" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} noValidate>
    <div className="row" style={{justifyContent:"space-between"}}><span className="ttl">비밀번호 바꾸기</span><button type="button" id="go-x" aria-label="닫기" onClick={close}><svg className="ic" viewBox="0 0 24 24" style={{width:"22px",height:"22px"}}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></button></div>
    <div style={{display:"flex",flexDirection:"column",gap:"16px",marginTop:"22px"}}>
      <label>
        <div className="lab">지금 비밀번호</div>
        {inp('current', 'current-password')}</label>
      <label>
        <div className="lab">새 비밀번호</div>
        {inp('next', 'new-password')}</label>
      <label>
        <div className="lab">새 비밀번호 다시</div>
        {inp('again', 'new-password')}</label></div>
    {msg ? <p role="alert" style={{fontSize:"13px",color:"#b8361f",fontWeight:700,marginTop:"14px",lineHeight:1.6}}>{msg}</p>
    : <p style={{fontSize:"13px",color:"#5e6662",fontWeight:600,marginTop:"14px",lineHeight:1.6}}>8 자 이상 입력하세요. 스페이스는 정지 키라서 쓸 수 없습니다.<br />바꾸면 모든 기기에서 로그아웃됩니다. 새 비밀번호로 다시 들어오세요.</p>}
    <div style={{display:"flex",gap:"10px",marginTop:"22px"}}>
      <button type="button" className="mbtn sec" style={{flex:1}} id="go-cancel" onClick={close}>취소</button>
      <button type="submit" className="btnp mbtn" style={{flex:1}} id="go-change" disabled={busy}>바꾸기</button></div></form>
  </>;
}
