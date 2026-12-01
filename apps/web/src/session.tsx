// 로그인·세션(05 API §2). 열 때 GET /auth/session 으로 CSRF 를 다시 받아 세션을 잇고, 401 이면 로그인 화면.
// 로그인되면 역할은 /me, 로봇 목록은 /robots?scope=<listScope>(모두 all · D11 lead 11/29 09:14: 운영 관리자도 남의 로봇을 보고 조종권 요청) → App.
import { Component, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { User as ApiUser } from '../../contracts/ts';
import { STAGE_W, usePhone, useStage } from './stage';
import './login.css';
import { api, onAuthLost, type ApiFail } from './api';
import { clearServerData, listScope, setServerData, toRobots, type Robot, type User } from './fake';
import { now } from './rt';
import { useTheme } from './theme';
import { allActions, appDown, heldActions, ownChunkFail, reloadHeld, reloadSafely, reloading } from './chunkreload';
import { LoginFields, LoginFoot, PW_DONE, type LoginBad } from './loginform';
import { loginArtUrl, useLoginArtReady } from './emptyart';
import { LoginGlow } from './loginGlow';
import { BrandLogo } from './BrandLogo';
import { RotateHint } from './screens/rotatehint';
import { keptMission } from './screens/keep';

// 앱 틀(App · 관제 · 지도 · three.js)은 따로 받는다(11-29 가볍게): 로그인 화면은 그것 없이 먼저 그리고, 세션 확인과 함께 바로 받기 시작.
// 받는 동안은 «불러오는 중» 화면(Wait) 그대로
type Mod = typeof import('./App');
let mod: Mod | null = null, failed: unknown = null, wait: Promise<unknown> | null = null, retried = false;
/** 앱 틀 받기(한 번). 시험은 session 바로 뒤에 App 을 가져와 둔다.
 *  글 맵시 차례: 한 묶음이던 때는 앱 틀 css 가 먼저, 그 뒤에 이 첫 묶음 css(login · frame · brand · shell)였다. 받은 앱 틀 css 를
 *  그때 있던 첫 묶음 css 앞으로 옮겨 그 차례를 지킨다(같은 선택자 겹침의 이김이 바뀌지 않게) */
/** 새로 붙은 맵시(all 중 first 에 없는 것)를 그전에 있던 첫 맵시 앞으로 옮긴다 */
export function sheetsFirst(first: Element[], all: Element[]) {
  const at = first.find((e) => e.isConnected);
  if (at) for (const e of all) if (!first.includes(e)) at.before(e);
}
export const loadApp = () => (wait ??= (() => {
  const sheets = () => [...document.head.querySelectorAll('link[rel="stylesheet"], style')];
  const first = sheets();
  return import('./App').then((m: Mod | undefined): unknown => {
    if (reloading(m)) return new Promise(() => {});   // 조각을 못 받아 새로 고치는 중(chunkreload) — «불러오는 중» 그대로
    sheetsFirst(first, sheets());
    mod = m;
  }, (e) => { wait = null; if (ownChunkFail(e, true)) return (wait = new Promise(() => {})); failed = e; });   // 조각 실패면 새로 고치는 중 · 기다림
})());
/** 받았으면 바로 그리고, 받는 중이면 Suspense(«불러오는 중»)에 맡긴다. 못 받았으면 오류를 던져 AppGuard 안내(다시 시도) */
function need(): Mod {
  if (mod) return mod;
  // 앞서 (로그인 화면 뒤에서) 못 받았으면 그림에서 한 번만 다시 받는다. 그것도 못 받으면 오류를 남겨 두고 던진다
  // (지우면 React 가 오류 뒤 한 번 더 그릴 때 또 받기 → 실패 → 고리 · 그 뒤는 AppGuard 의 다시 시도 = 새로 고침)
  if (failed) { if (retried) throw failed; retried = true; failed = null; }
  throw loadApp();
}
function App({ ready, ...p }: Parameters<Mod['App']>[0] & { ready?: () => void }) {
  useEffect(() => { ready?.(); }, [ready]);
  const { App: A } = need();
  return <A {...p} />;
}
/** 폰 로그인(시안 u13_1)은 앱 틀 묶음에 함께 있다(그 css 가 앱 틀 화면들과 같은 파일이라 차례를 한 곳에) */
function PhoneLogin(p: Parameters<Mod['PhoneLogin']>[0]) { const { PhoneLogin: P } = need(); return <P {...p} />; }
/** 로그인 화면이 되면 비울 것(남겨 둔 지도 · 임무 편집 등) — 그 화면 모듈을 실은 App 이 넣는다. 아직 안 실렸으면 비울 것도 없다 */
export const loginResets: (() => void)[] = [];

const ENDED = '로그인이 끝났습니다. 다시 로그인하세요.';

// HTML이 먼저 그린 스플래시를 첫 화면 위에서 한 번만 걷는다(W31).
export function connectBoot() {
  const splash = document.getElementById('fh-splash');
  const progress = splash?.querySelector<HTMLElement>('.boot-progress');
  if (!splash || !progress) return;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let shownAt: number | undefined;
  let ready = false;
  return {
    active: () => splash.isConnected,
    startSession: () => {
      const timer = window.setTimeout(() => {
        shownAt = performance.now();
        progress.hidden = false;
      }, 180);
      return () => clearTimeout(timer);
    },
    screenReady: () => {
      if (ready) return;
      ready = true;
      const exit = () => {
        if (motion.matches) return splash.remove();
        const done = (event: Event) => { if (event.target === splash) splash.remove(); };
        splash.addEventListener('animationend', done);
        splash.addEventListener('animationcancel', done);
        splash.dataset.exit = '';
      };
      if (motion.matches) return exit();
      // 뒤의 화면을 한 프레임 그린 후 페이드를 시작한다.
      const afterPaint = () => requestAnimationFrame(() => requestAnimationFrame(exit));
      const hold = shownAt === undefined ? 0 : shownAt + 150 - performance.now();
      if (hold > 0) setTimeout(afterPaint, hold);
      else afterPaint();
    },
  };
}

/** 처음 세션 확인이 서버 글 없이 실패했을 때 다시 묻기 전 쉼(W22) */
export const SESSION_RETRY_MS = 400;
/** 운영 관리자의 로봇 목록(새로 배정된 로봇·목록 요약)을 다시 받는 간격 */
export const LIST_MS = 10_000;

const toUser = (u: ApiUser): User => ({ id: u.id, name: u.display_name, role: u.role });

/** cancel = 이 로그인 세션에 묶인 취소 신호(화면 요청에 넘김) — 세션이 끝나면 거둬, 늦게 온 답(앞 세션의 401 등)이 다음 세션의 인증을 건드리지 않게.
 *  fresh = 지금 robots 를 요청한 시각(now()) — 더 늦게 요청한 목록만 덮어쓴다. stale = 마지막 다시 받기가 실패(다시 성공하면 거둠 — 폰 홈 STOP 숨김을 막는다) */
type State = { at: 'wait' } | { at: 'login'; note?: string } | { at: 'app'; user: User; robots: Robot[]; fresh: number; n: number; cancel: AbortSignal; note?: string; stale?: boolean };

export function Root({ boot }: { boot?: ReturnType<typeof connectBoot> } = {}) {
  const [st, setSt] = useState<State>({ at: 'wait' });   // 로그인 전 화면(Wait · Login)도 고른 테마를 각자 읽는다
  const live = useRef<AbortController | null>(null);   // 지금 로그인 세션의 취소 신호
  const [failed, setFailed] = useState(false);   // 로그인 화면의 글이 안내(세션 끝남)가 아니라 실패(서버 연결 · 500)인가
  const toLogin = (note?: string, fail = false) => { live.current?.abort(); live.current = null; setSt({ at: 'login', note }); setFailed(fail); };
  // 로그인 화면이 되면(로그아웃·401·세션 없음) 이전 사용자·로봇을 비운다. 실시간 연결·조종권은 App 이 내려가며 돌려주고 닫는다.
  // 조직 기준값은 설정 화면 상태라 App 이 내려가며 같이 사라진다
  useEffect(() => { if (st.at === 'login') { clearServerData(); keptMission.robot = ''; loginResets.forEach((f) => f()); } }, [st.at]);   // 남겨 둔 지도·임무 편집·저장 요청도 · 임무 탭에 고른 로봇(다음 사람에게 앞 사람 로봇이 골라져 있지 않게 · W105)
  const enter = async () => {
    const me = toUser(await api.me());
    const fresh = now(), robots = toRobots(await api.robots(listScope(me)));
    setServerData(me, robots);
    live.current?.abort();
    const g = live.current = new AbortController();
    setSt((s) => ({ at: 'app', user: me, robots, fresh, n: (s.at === 'app' ? s.n : 0) + 1, cancel: g.signal }));
  };
  /** 목록 다시 받기 — 이 로그인 세션(사용자·n)에 묶는다: 세션이 바뀌었거나 더 늦게 요청한 목록이 이미 왔으면 버린다 */
  const reload = (user: User, session: string, cancel: AbortSignal) => {
    const fresh = now();
    return api.robots(listScope(user), cancel).then((rs) => {
      const robots = toRobots(rs);
      setSt((s) => {
        if (s.at !== 'app' || `${s.user.id}-${s.n}` !== session || fresh <= s.fresh) return s;
        setServerData(s.user, robots);
        return { ...s, robots, fresh, stale: false };
      });
    }, (e) => {
      setSt((s) => (s.at !== 'app' || `${s.user.id}-${s.n}` !== session || fresh <= s.fresh ? s : { ...s, stale: true }));
      throw e;
    });
  };
  // 운영 관리자는 새로 배정된 로봇을 실시간으로 알 수 없어 목록을 주기적으로 다시 받는다. 실패하면 이전 값 + 받은 시각 그대로(401 은 로그인 화면).
  // 갱신은 이 로그인 세션(사용자·n)에 묶는다: 세션이 바뀌면 진행 중인 요청을 거두고 늦은 답은 버린다. 앞 요청이 안 끝났으면 다음은 건너뜀
  const session = st.at === 'app' && st.user.role !== 'ORG_ADMIN' ? `${st.user.id}-${st.n}` : '';
  useEffect(() => {
    const user = st.at === 'app' ? st.user : null;
    if (!session || !user) return;
    const gone = new AbortController();
    let busy = false;
    const i = setInterval(() => {
      if (busy) return;
      busy = true;
      reload(user, session, gone.signal).catch(() => {}).finally(() => { busy = false; });
    }, LIST_MS);
    return () => { clearInterval(i); gone.abort(); };
  }, [session]);
  useEffect(() => {
    void loadApp();   // 세션 확인과 함께 받기 시작 · 못 받으면 App 을 그릴 때 다시
    onAuthLost((why) => toLogin(why ?? ENDED));
    // 401 밖(연결 실패 · 500)은 오류 띠. 다만 서버 글 없는 실패(연결 실패 · 본문 없는 5xx = 개발 프록시가 쉬던 연결을 다시 쓰다 끊김 등 순간 오류)는
    // 한 번만 잠시 뒤 다시 묻는다(W22): 서버가 정말 꺼졌으면 다시도 실패 → 띠 그대로. 떠나는 중(새로 고침 · 닫기)에 끊긴 요청은 띠로 보이지 않는다
    let leaving = false;
    const away = () => { leaving = true; }, back = () => { leaving = false; };
    addEventListener('pagehide', away); addEventListener('pageshow', back);
    const fail = (e: ApiFail) => { if (!leaving) toLogin(e.status === 401 ? undefined : e.message, e.status !== 401); };
    const brief = (e: ApiFail) => e.status !== 401 && !e.said && (e.status === 0 || e.status >= 500);
    const stopProgressTimer = boot?.startSession();
    api.session().catch((e: ApiFail) => (leaving || !brief(e) ? Promise.reject(e) : new Promise((r) => { setTimeout(r, SESSION_RETRY_MS); }).then(() => (leaving ? Promise.reject(e) : api.session()))))
      .finally(stopProgressTimer)
      .then(enter).catch(fail);
    return () => { stopProgressTimer?.(); removeEventListener('pagehide', away); removeEventListener('pageshow', back); };
  }, []);
  const logout = () => api.logout().then(() => toLogin(),
    (e: ApiFail) => (e.status === 401 ? toLogin() : setSt((s) => (s.at === 'app' ? { ...s, note: `로그아웃하지 못했습니다. ${e.message}` } : s))));

  const starting = boot?.active() ? boot : undefined, ready = starting?.screenReady;
  const waiting = starting ? null : <Wait />;
  if (st.at === 'wait') return waiting;
  if (st.at === 'login') return <Login note={st.note} failed={failed} enter={enter} ready={ready} waiting={waiting} />;
  // 내 이름이 바뀌면(설정 탭) 머리줄·이름 찾기도 새 값으로 — 같은 사용자라 App 은 그대로
  const setMe = (u: ApiUser) => setSt((s) => { if (s.at !== 'app' || s.user.id !== u.id) return s; const user = toUser(u); setServerData(user, s.robots); return { ...s, user }; });
  // 로봇을 등록·바꿈·지움, 구독 회수 → 바로 목록 다시 받기(실패하면 이전 목록 그대로, 401 은 로그인 화면)
  const refresh = () => { reload(st.user, `${st.user.id}-${st.n}`, st.cancel).catch(() => {}); };
  return <AppGuard robots={st.robots} ready={ready}><Suspense fallback={waiting}><App key={`${st.user.id}-${st.n}`} user={st.user} robots={st.robots} fresh={st.fresh} refresh={refresh} stale={st.stale} logout={logout} setMe={setMe} cancel={st.cancel} note={st.note} ready={ready} /></Suspense></AppGuard>;
}

function Login({ note, failed, enter, ready, waiting }: { note?: string; failed?: boolean; enter: () => Promise<void>; ready?: () => void; waiting: ReactNode }) {
  const [msg, setMsg] = useState(note), [busy, setBusy] = useState(false), [changed, setChanged] = useState(false), fh = useTheme()[1] ? 'fh light' : 'fh', [bad, setBad] = useState<LoginBad>(null), [tick, setTick] = useState(0);
  const phone = usePhone();
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget), id = String(f.get('username')).trim(), pw = String(f.get('password'));
    setTick((n) => n + 1);
    if (!id || !pw) { setBad(!id ? 'username' : 'password'); return setMsg('계정과 비밀번호를 입력하세요.'); }
    setBusy(true); setMsg(undefined); setBad(null); setChanged(false);
    try { await api.login(id, pw); await enter(); }
    catch (err) { setBad((err as ApiFail).status === 401 ? (phone ? 'both' : 'password') : null); setMsg((err as ApiFail).message); setBusy(false); }   // 서버 401 은 계정 · 비밀번호를 가르지 않는다(api.py login). PC 는 시안 u10_3 처럼 다시 칠 칸(비밀번호)만 빨간 테, 폰(u13 · 이 일 범위 밖)은 두 칸 그대로 · 글은 서버 말 그대로
  };
  // 폰 폭(PHONE_Q) = 시안 u13_1 폰 로그인. 제출 · 칸 표시 · 글은 아래 PC 카드와 같은 값
  if (phone) return <AppGuard ready={ready}><Suspense fallback={waiting}><RotateHint /><PhoneLogin msg={msg} bad={bad} tick={tick} busy={busy} note={tick === 0 && !failed} light={fh !== 'fh'} submit={submit} done={() => { setMsg(undefined); setBad(null); }} ready={ready} /></Suspense></AppGuard>;
  // 시안 로그인 카드(u10_1 · u10_3): 유리 카드 · FOOTHOLD 로고(W110 공식 primary 로고 · 빛 받은 면) · 제목 · 「총괄 · 운영자 계정」(시안 s6_login · W117). 칸 · 오류 · 비밀번호 바꾸기 안내는 loginform 그대로
  return <LgStage fh={fh} label="로그인" ready={ready} glow>
    <form className="lg-card" data-login-glow-card onSubmit={submit} noValidate>
      <div className="lg-logo"><BrandLogo kind="primary" h={33} lit /></div>{/* W120: 시안 s6 로고 폭 153 · 높이 23(1440) */}
      <h2>로그인</h2>
      <p className="lg-sub">총괄 · 운영자 계정</p>
      <div className="lg-fields">{changed && !msg && <p className="lg-ok" role="status" data-pw-changed><svg className="ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></svg>{PW_DONE}</p>}
        <LoginFields msg={msg} bad={bad} tick={tick} busy={busy} note={tick === 0 && !failed} /></div>
      <LoginFoot done={() => { setMsg(undefined); setBad(null); setChanged(true); }} />
    </form>
  </LgStage>;
}

/** 로그인 무대(시안 u10_1 바탕 · 카드 자리). PC = 1920 × 1080 을 창에 맞춤(팀장 «어떤 모니터도 fit» · 앱 틀과 같은 useStage). 폰은 기존 흐름 그대로 */
function LgStage({ fh, label, children, ready, glow }: { fh: string; label: string; children: ReactNode; ready?: () => void; glow?: boolean }) {
  const phone = usePhone(), stage = useStage(), tone = fh.includes('light') ? 'light' : 'dark';
  const art = loginArtUrl(phone ? 'phone' : 'pc', tone);
  useLoginArtReady(art, ready);
  // 폰(불러오는 중 · 화면 오류)도 폰 로그인과 같은 그림(W64 폰 가로 그림) · 유리 카드 뒤가 빈 그러데이션이 아니게(W117)
  const page = <div className={`${fh} lg`} data-scale={phone ? undefined : stage.s.toFixed(4)}
    style={phone ? { ['--lg-image' as string]: `url(${art})` } : { position: 'absolute', left: 0, top: 0, width: STAGE_W, height: stage.h, minHeight: 0, transformOrigin: '0 0', transform: `translate(${stage.x}px,${stage.y}px) scale(${stage.s})`,
      ['--lg-image' as string]: `url(${art})` }}>
    <div className="lg-bg" aria-hidden="true" />{glow && <LoginGlow place="pc" tone={tone} />}<main className="fh-login" aria-label={label}>{children}</main></div>;
  return phone ? page : <div className="fit" data-fit style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: fh.includes('light') ? '#F6F7F6' : '#000000' }}>{page}</div>;
}

/** 앱 틀 조각을 끝내 못 받으면(자동 새로 고침 한 번 뒤 · 저장소 못 씀) 빈 화면 대신 안내 + 다시 시도(Codex P2-7 · 11-29).
 *  첫 묶음(이 파일)에 있어 App 을 못 받아도 그린다. App 통째를 감싸 조종 화면의 그림 오류도 여기로 온다:
 *  조종 중(reloadHeld)이면 단추 대신 멈추라는 안내 · 새로 고침은 조종이 끝난 뒤 한 번(chunkreload 미룸). STOP 은 여기서 새로 만들지 않는다 */
export class AppGuard extends Component<{ children: ReactNode; robots?: Robot[]; ready?: () => void }, { broken: boolean }> {
  static reload = () => location.reload();
  state = { broken: false };
  // 조종 중이면 App 이 내려가기 전에 표시: App 의 정리가 직결 연결을 닫지 않게(안내 화면의 STOP · 나가기가 그 연결을 씀 · Codex P1). 누른 입력은 조종 화면이 내려가며 0
  static getDerivedStateFromError() { if (!appDown.on) for (const a of allActions()) a.freeze?.(); appDown.on = reloadHeld(); return { broken: true }; }   // freeze = 조종 화면 정리(자동 반납)가 돌기 전에 대상을 적음(Codex gate-dialog P1 · reviewer 13:41)
  // 깨진 것이 확정된 뒤(commit): 직결 실행은 지켜볼 화면이 없으니 일시정지(예전엔 연결이 닫혀 LINK_LOST 로 멈췄음 · Codex)
  componentDidCatch() { if (appDown.on) for (const w of heldActions()) w.crashed?.(); }
  // 안내 화면이 내려가면(로그인 끝 · 화면 내림) 남겨 둔 연결도 닫고 비운다 · 다음 로그인에 옛 사람의 연결이 남지 않게(Codex P1)
  componentWillUnmount() { if (this.state.broken && appDown.on) { appDown.on = false; for (const w of allActions()) w.end?.(); } }
  render() { return this.state.broken ? <Broken robots={this.props.robots} ready={this.props.ready} /> : this.props.children; }
}
function Broken({ robots, ready }: { robots?: Robot[]; ready?: () => void }) {
  const fh = useTheme()[1] ? 'fh light' : 'fh', [held] = useState(reloadHeld);
  useEffect(() => { if (held) reloadSafely(AppGuard.reload); }, [held]);
  return <LgStage fh={fh} label="화면 오류" ready={ready}>
    <div className="lg-card" data-screen-error role="alert"><div className="lg-logo"><BrandLogo kind="primary" h={44} lit /></div>
      <p className="lg-sub" style={{ marginTop: 26 }}>화면을 불러오지 못했습니다</p>
      <p className="lg-sub">망 연결을 확인한 뒤 다시 시도하세요.</p>
      {held ? <><p className="lg-sub" data-retry-held>조종 중 · 리모컨이나 현장에서 로봇을 멈추세요 · 조종이 끝나면 다시 엽니다</p><HeldWays robots={robots} /></>
        : <div className="lg-mbtns"><button type="button" className="mbtn pri" data-retry onClick={() => reloadSafely(AppGuard.reload)}>다시 시도</button></div>}</div>
  </LgStage>;
}

/** 앱이 깨진 채 조종이 잡혀 있을 때(폰 직결은 모듈 값이라 저절로 안 풀림 · reviewer 11-29): 그 조종의 정지(머리줄 STOP 과 같은 함수) · 나가기.
 *  나가기가 반납을 확인하면 새로 고침, 못 하면 남고 안내(입력 0) */
function HeldWays({ robots = [] }: { robots?: Robot[] }) {
  const [ways] = useState(heldActions), [st, setSt] = useState<'' | 'wait' | 'fail'>(''), [, tick] = useState(0), [pressed, setPressed] = useState(false);
  const stop = () => { setPressed(true); ways.forEach((w) => w.stop()); };
  // 정지 결과가 바뀌면 다시 그림(보냄 → 로봇이 잠금을 알림 · Codex P2)
  useEffect(() => { const offs = ways.map((w) => w.watch?.(() => tick((n) => n + 1))); return () => offs.forEach((f) => f?.()); }, [ways]);
  // 앱의 Space = STOP 이 이 화면에서도(포커스가 어디든 · 단추를 누르지 않음 · Codex P2). Space 는 STOP 만
  useEffect(() => {
    if (!ways.length) return;
    const down = (e: KeyboardEvent) => { if (e.code !== 'Space') return; e.preventDefault(); e.stopPropagation(); if (!e.repeat) stop(); };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); } };
    addEventListener('keydown', down, true); addEventListener('keyup', up, true);
    return () => { removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); };
  }, [ways]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!ways.length) return null;
  // 로봇마다 그 이름과 결과(여러 로봇이면 어느 로봇이 아직 확인 전인지 · Codex r2 P1). 이름이 없으면 id 앞 8 자
  const lines = ways.flatMap((w) => w.stopLines?.() ?? []), named = (id: string) => robots.find((r) => r.id === id)?.name || id.slice(0, 8);
  const said = ways.map((w) => w.stopText?.() ?? '').filter(Boolean).join(' · ') || (pressed && !lines.length ? '정지를 보낼 연결이 없습니다 · 현장에서 로봇을 멈추세요' : '');
  const leave = async () => { setSt('wait'); const ok = (await Promise.all(ways.map((w) => w.leave()))).every(Boolean); if (ok) AppGuard.reload(); else setSt('fail'); };
  const note = ways.map((w) => w.note?.() ?? '').filter(Boolean).join(' · ');
  return <>{note && <p className="lg-sub" role="status" data-held-note>{note}</p>}{st === 'fail' && <p className="lg-sub" role="status">조종권 반납을 확인하지 못했습니다 · 입력은 0 입니다. 다시 반납하거나 STOP 단추를 누르세요.</p>}
    {(said || lines.length > 0) && <div className="lg-sub" role="status" data-held-stop-state>{said && <p>{said}</p>}
      {lines.map((x) => <p key={x.id} data-held-stop-line={x.id}><b translate="no" data-robot-name>{named(x.id)}</b>{' · '}<span data-stop-text>{x.text}</span></p>)}</div>}
    <div className="lg-mbtns"><button type="button" className="mbtn pri" data-held-stop onClick={stop}>STOP</button>
      <button type="button" className="mbtn sec" data-held-leave disabled={st === 'wait'} onClick={() => { void leave(); }}>나가기</button></div></>;
}

function Wait() {
  const fh = useTheme()[1] ? 'fh light' : 'fh';
  return <LgStage fh={fh} label="불러오는 중">
    <div className="lg-card" data-wait><div className="lg-logo"><BrandLogo kind="primary" h={44} lit /></div>
      <p className="lg-sub" role="status" style={{ marginTop: 26 }}>불러오는 중…</p>
      <div className="lg-wait" aria-hidden="true"><i /></div></div>
  </LgStage>;
}
