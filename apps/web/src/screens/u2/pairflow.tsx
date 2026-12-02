// 로봇 추가 > 실기 (W101 · 팀장 11/30 18:59). 사용자는 PC · 폰에 앱을 이미 깔았다: 설치 안내 없이 우리 앱 창(로봇 추가 고르기와 같은 밝은 유리 창) 안에서 끝난다.
// 흐름: 연결(PC 가 등록 QR 을 만듦 · 「폰으로 보내기」 · 로봇이 읽음) → 연결 점검 → (바로 쓸 로봇이면) 등록 정보(이름 · 임무 · 지역 · 담당자) → 완료.
// 서버: QR = POST /pairing/offer · 읽음 = GET /pairing/offer/{id} (READ) · 등록 = POST /pairing/{id}/confirm · 점검 = GET /robots/{id} · 이름 · 담당 = PATCH /robots/{id} · 임무 = POST /assignments.
// 6 자리(W113 · 팀장 22:38): 로봇이 QR 을 못 읽으면 로봇이 말해 주는 6 자리를 칸에 넣는다 → POST /pairing/claim(옛 새 로봇 추가 카드의 claim 길 · 문구 pairFail) → 기본 이름으로 confirm → 연결 점검.
// 폰으로 보내기 = POST /pairing/offer/{offer_id}/send-to-phone 본문 {code} → {delivered}(OWNER-1859 · /home/jay/data/foothold/BUTTONS-SERVER-1130.md).
//  delivered 0 = 폰 앱이 열려 있지 않음(안내 한 줄). 그 길이 없는 옛 서버(404 NOT_FOUND · 501)면 그 단추만 끄고 까닭 한 줄
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { RobotSummary, Scenario, User as ApiUser } from '../../../../contracts/ts';
import { api, notBuilt, type ApiFail, type PairingOffered } from '../../api';
import { batPct, type User } from '../../fake';
import { useLang } from '../../lang';
import { EN_PAIR_STATUS } from '../../lang.en';
import { ADD_FAIL, CODE_NOT_FOUND, codeFail } from '../../pairing';
export { CODE_NOT_FOUND };   // 한 줄(GUARD 5df321b4 nit · 까닭 셋 나열 뺌) · 폰 QR 화면과 같은 글
import { CODE_LAB, ConnectArt, qr } from '../phone-offer';
import { Pick } from '../u4/pick';
import { ConnectWifi, setupGraphic, WIFI_FAIL, WifiStep, type WifiCredentials } from './wifi-step';
import './robot-add.css';

const NOT_FOUND = '등록 QR 이 맞지 않거나 시간이 지났습니다. 새 QR 로 다시 하세요.';
export const failText = (f: ApiFail) => {
  if (ADD_FAIL[f.code]) return ADD_FAIL[f.code];
  if (f.code === 'PAIRING_NOT_FOUND' || f.status === 404) return NOT_FOUND;
  if (f.code === 'ROBOT_ALREADY_PAIRED') return '다른 운영 관리자가 담당하는 로봇입니다. 담당자에게 넘겨받기를 요청하세요.';
  if (f.status === 403) return '운영 관리자 계정으로 로그인해야 로봇을 등록할 수 있습니다.';
  return f.message;
};
const POLL_MS = 1000, LOST_MS = 10_000, CHECK_MS = 2000;
const SENT_MS = 2800, READ_MS = 600, LINK_MIN_MS = 900, LINK_DONE_MS = 600;
export const PHONE_OFF = '아직 폰으로 보낼 수 없습니다. 이 화면을 로봇 카메라에 비춰 주세요.';
/** 보냈으나 받은 폰 연결이 없음(delivered 0) */
export const PHONE_NONE = '폰에서 앱을 열어 주세요';
/** 연결 안내 한 문장(같은 뜻 두 번 쓰지 않음 · mai 20:04 · 글은 승인 시안 proposal-1130 s3 1 · W177) */
export const HOW = '폰 앱에 QR 이 뜹니다. 이 화면을 그대로 비춰도 됩니다.';
const STEPS = ['연결', '연결 점검', '등록 정보'];
const ROBOT_ART = `${import.meta.env.BASE_URL}art/pair/go2_app.webp`;
const QR_CODE = /^[\w-]{8,64}$/;
const clockTime = (t: Date) => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
/** 등록 정보 임무 칩(시안 .fl): 이 수보다 많으면 칩 줄이 넘쳐 고르기 칸(Pick) 하나로 */
const CHIP_MAX = 4;
/** 폰으로 보내기가 서버에 없음(404 · 501)을 한 번 알면 이 탭이 닫힐 때까지 단추를 꺼 둔다 */
let phoneOff = false;
export const resetPhoneOff = () => { phoneOff = false; };

type At =
  | { at: 'u2_connect' }
  | { at: 'u2_check'; robot: RobotSummary }
  | { at: 'u2_info'; robot: RobotSummary }
  | { at: 'u2_3_done'; robot: RobotSummary; mission: string }
  | { at: 'u2_4_check_blocked' };

type Props = { user: User; mine: string[]; close: () => void; done: (id: string) => void; cancel?: AbortSignal };

const X = <svg className="ic" viewBox="0 0 24 24" style={{ width: '22px', height: '22px' }} aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>;
const BACK = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>;
const PHONE = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></svg>;
const OK = <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.6 2.6L16 9.5" /></>;
const BAD = <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.2v.01" /></>;
const WAIT = <circle cx="12" cy="12" r="9" />;
type Row = { key: string; name: string; state: 'ok' | 'bad' | 'wait'; value: ReactNode };
const Rows = ({ rows }: { rows: Row[] }) => <ul className="addf-rows" data-u2-kv>
  {rows.map((r) => <li key={r.key} data-row={r.key} data-state={r.state}>
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">{r.state === 'ok' ? OK : r.state === 'bad' ? BAD : WAIT}</svg>
    <span>{r.name}</span><b>{r.value}</b></li>)}</ul>;

/** 로봇 추가 창(실기 · 시뮬 같은 판): 로봇 탭 「로봇 추가」 고르기 창과 같은 자리 · 같은 밝은 유리(.g.modal) · 머리 줄 · 닫기 X · 아래 넓은 단추 둘.
 *  두 칸 · 아래 단추 줄이 같은 두 칸 격자에 맞는다. cls = 창에 더할 class(시뮬 = addf-sim · 왼쪽 칸 520) */
export function AddModal({ at, title, steps, close, back, backDisabled, children, foot, cls }: { at: string; title: string; steps?: ReactNode; close: () => void; back?: () => void; backDisabled?: boolean; children: ReactNode; foot?: ReactNode; cls?: string }) {
  const heading = useRef<HTMLSpanElement>(null);
  useEffect(() => { heading.current?.focus(); }, [at]);
  return <><div className="veil" onClick={close} /><div className={`g modal addf${back ? ' addf-r' : ''}${cls ? ` ${cls}` : ''}`} role="dialog" aria-labelledby="addf-title" data-u2={at}>
    <div className="addf-head">{back && <button type="button" className="addf-back" aria-label="뒤로" onClick={back} disabled={backDisabled} data-u2-back>{BACK}</button>}
      <span className="ttl" id="addf-title" tabIndex={-1} ref={heading}>{title}</span>
      {steps ?? <span />}
      <button type="button" className="xclose" aria-label="닫기" onClick={close} data-u2-close data-u2-back={back ? undefined : ''}>{X}</button></div>
    <div className="addf-cols">{children}</div>
    {foot && <div className="addf-foot">{foot}</div>}
  </div></>;
}

export function WifiMove({ robotId, close, done, cancel }: { robotId: string; close: () => void; done: () => void; cancel?: AbortSignal }) {
  return <AddModal at="u4_wifi_move" title="현장 Wi-Fi로 옮기기" close={close} cls="addf-r addf-wifi-move">
    <WifiStep robotId={robotId} cancel={cancel} finish={done} />
  </AddModal>;
}

/** 실기 창(승인 시안 proposal-1130 s3 · W177): 머리 = 뒤로 · 제목 · 단계 막대 셋(.pg) · 지금 단계 이름(.pgn) · 닫기. 단추는 오른쪽 칸 안 큰 단추(.big) */
function Frame({ at, step, close, back, backDisabled, children }: { at: string; step: number; close: () => void; back?: () => void; backDisabled?: boolean; children: ReactNode }) {
  return <AddModal at={at} title="실기 로봇 추가" close={close} back={back ?? close} backDisabled={backDisabled}
    steps={<span className="addf-pg"><ol className="addf-steps" aria-label="실기 등록 단계">{STEPS.map((s, i) => <li key={s} aria-label={s} aria-current={i === step ? 'step' : undefined} data-complete={i < step || undefined} />)}</ol>
      <span className="addf-pgn" data-u2-pgn>{STEPS[Math.min(step, 2)]}</span></span>}>
    {children}</AddModal>;
}

const EMPTY = ['', '', '', '', '', ''];
/** 6 자리 넣는 칸: 빈 칸으로 시작 · 숫자만 · 넣으면 다음 칸 · 지우기는 앞 칸 · 붙여넣기는 한 번에. 6 칸이 차면 send 한 번. clear 가 바뀌면 비우고 첫 칸에 초점.
 *  틀린 까닭은 칸 바로 아래 상태 줄(.addf-state)에 한 줄로(칸 높이 340 그대로) */
function Code({ busy, clear, send }: { busy: boolean; clear: number; send: (code: string) => void }) {
  const [d, setD] = useState(EMPTY);
  const box = useRef<(HTMLInputElement | null)[]>([]);
  const go = (i: number) => box.current[Math.max(0, Math.min(5, i))]?.focus();
  useEffect(() => { if (clear) { setD(EMPTY); go(0); } }, [clear]);
  const put = (i: number, text: string) => {
    const got = text.replace(/\D/g, '');
    if (!got) return;
    const from = got.length >= 6 ? 0 : i, next = [...d];
    for (let k = 0; k < got.length && from + k < 6; k++) next[from + k] = got[k];
    setD(next);
    const code = next.join('');
    if (code.length === 6) send(code); else go(from + got.length);
  };
  const key = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !d[i] && i > 0) { e.preventDefault(); setD(d.map((x, k) => (k === i - 1 ? '' : x))); go(i - 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(i + 1); }
  };
  const paste = (i: number, e: ClipboardEvent<HTMLInputElement>) => { e.preventDefault(); put(i, e.clipboardData.getData('text')); };
  return <div className="addf-code" role="group" aria-labelledby="addf-code-lab">
    <span className="addf-code-lab" id="addf-code-lab">{CODE_LAB}</span>
    <div className="addf-code-row">{d.map((x, i) => <input key={i} ref={(el) => { box.current[i] = el; }} className="addf-code-box mono" value={x} readOnly={busy}
      inputMode="numeric" autoComplete={i ? 'off' : 'one-time-code'} maxLength={i ? 1 : 6} aria-labelledby="addf-code-lab" data-u2-code={i}
      onChange={(e) => {
        let v = e.target.value.replace(/\D/g, '');
        if (v.length === 2 && d[i]) v = v.startsWith(d[i]) ? v.slice(1) : v.slice(0, 1);   // 찬 칸에 덧쳐 넣음 = 새 숫자로 바꿈
        if (v) put(i, v); else setD(d.map((y, k) => (k === i ? '' : y)));
      }}
      onKeyDown={(e) => key(i, e)} onPaste={(e) => paste(i, e)} onFocus={(e) => e.target.select()} />)}</div>
  </div>;
}

type QrPhase = 'read' | 'linking' | 'done';
type ActiveQr = { offer: PairingOffered; art: ReturnType<typeof qr>; wifi: boolean };

function Connect({ active, left, ended, expired, phase, busy, refreshing, wifiSwitching, wifi, sent, sending, phoneWhy, send, renew, code, why, bad }: {
  active: ActiveQr | null; left: number; ended: boolean; expired: boolean; phase: QrPhase | null; busy: boolean;
  refreshing: boolean; wifiSwitching: boolean; wifi: ReactNode;
  sent: { at: string; fresh: boolean } | null; sending: boolean; phoneWhy: string;
  send: () => void; renew: () => void; code: ReactNode; why: ReactNode; bad: boolean;
}) {
  const lang = useLang();
  const art = active?.art;
  const live = !!art && !refreshing && !expired && !ended && !phase && !wifiSwitching;
  const waiting = live && !busy && !sending;
  const retry = !refreshing && !phase && (expired || ended);
  const counter = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const status = phase === 'read' ? '로봇이 읽음' : phase === 'linking' ? '연결 중' : phase === 'done' ? '끝'
    : sending ? '폰으로 보내는 중' : busy ? '확인하는 중' : expired ? '만료된 QR 은 보낼 수 없습니다'
    : ended ? 'QR 을 사용할 수 없습니다'
    : wifiSwitching ? '현장 Wi-Fi에 연결 중' : art ? '인식 기다리는 중' : 'QR 을 만드는 중';
  const warning = why || phoneWhy;
  return <>
    <section className="addf-card addf-qr" data-u2-qr>
      <div className="addf-qr-stage">
        {art ? <svg className="addf-qr-code" role={live ? 'img' : undefined} aria-label={live ? '로봇 등록 QR' : undefined}
          data-wifi-qr={active?.wifi && live ? '' : undefined} aria-hidden={live ? undefined : true} viewBox={`0 0 ${art.size} ${art.size}`} shapeRendering="crispEdges">
          <rect width={art.size} height={art.size} fill="white" /><path d={art.path} fill="#1f2421" /></svg> : <div className="addf-qr-code" aria-hidden="true" />}
        {retry && <div className="addf-qr-overlay">
          {expired && <strong role="status" data-u2-qr-state>QR 시간이 지났습니다</strong>}
          <button type="button" className="addf-pri" disabled={busy} data-u2-new onClick={renew}>새 QR 만들기</button>
        </div>}
      </div>
      <p className="addf-small" role="timer" data-u2-left>{live && `${counter} 남음 · 한 번만 씀`}</p>
      <p className="addf-small" aria-live="polite">{refreshing && art ? (lang === 'en' ? 'Updating QR' : 'QR 바꾸는 중')
        : live && active?.wifi ? 'QR에 현장 Wi-Fi를 담았습니다.' : ''}</p>
    </section>
    <section className="addf-card addf-connect-side">
      {wifi}
      <h3 className="addf-stp addf-scan-heading"><span aria-hidden="true">2</span>폰 화면을 로봇 얼굴 카메라에 비추기</h3>
      <div className="addf-scan" data-u2-scan>
        <ConnectArt />
        <div id="addf-connect-state" className="addf-scan-state" role="status" data-u2-qr-state data-u2-wait={waiting || undefined}>
          {(waiting || wifiSwitching || phase === 'linking') && <span className="addf-spin" aria-hidden="true" />}
          <div><strong>{lang === 'en' ? (wifiSwitching && !expired && !ended && !phase ? 'Connecting to site Wi-Fi' : EN_PAIR_STATUS[status] ?? status) : status}</strong>
            {waiting && <small>읽히면 다음으로</small>}
          </div>
        </div>
      </div>
      <button type="button" className={`addf-pri${sent && !sent.fresh ? ' addf-secondary' : ''}`} data-u2-phone
          title={!active?.wifi && !sent?.fresh ? '폰으로 보내서 로봇 얼굴에 비추기' : undefined}
          disabled={busy || !live || !!phoneWhy} aria-disabled={sent?.fresh || undefined}
          aria-describedby={warning ? 'addf-connect-state addf-connect-warning' : 'addf-connect-state'}
          onClick={send}>{PHONE}<span aria-live="polite">{sent?.fresh ? `폰에 보냄 · ${sent.at}` : sent ? '다시 보내기' : '폰으로 보내기'}</span></button>
      <p className="addf-how" data-u2-how>{!active?.wifi && HOW}</p>
      {code}
      {warning && <div id="addf-connect-warning" className="addf-state addf-connect-warning" data-bad={bad ? '' : undefined}>
        {why ?? <span data-u2-phone-why>{phoneWhy}</span>}
      </div>}
    </section>
  </>;
}

/** 등록 정보(시안 s3 3): 왼쪽 = 이름 · 담당자, 오른쪽 = 지역 · 임무 칩(.fl · 「나중에」 포함) · 아래 「등록」 큰 단추(foot).
 *  지역은 서버에 정하는 길이 없어(RobotPatch 에 칸 없음) 「나중에」 하나만 · 칩 줄은 꺼 둠(첫 지도 위치로 정해짐) */
function Info({ user, robot, name, setName, owner, setOwner, mission, setMission, busy, cancel, foot }: {
  user: User; robot: RobotSummary; name: string; setName: (v: string) => void; owner: string; setOwner: (v: string) => void; mission: string; setMission: (v: string) => void; busy: boolean; cancel?: AbortSignal; foot: ReactNode;
}) {
  const [people, setPeople] = useState<ApiUser[]>([]), [plans, setPlans] = useState<Scenario[] | null>(null), [why, setWhy] = useState('');
  const admin = user.role === 'ORG_ADMIN';
  useEffect(() => {
    let live = true;
    if (admin) api.users(cancel).then((rows) => { if (live) setPeople(rows.filter((u) => u.role === 'OPERATOR' && !u.locked)); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setWhy('담당자 목록을 받지 못했습니다.'); });
    api.plans('scenarios', false, null, cancel).then((r) => { if (live) setPlans(r.items); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') { setPlans([]); setWhy('임무 목록을 받지 못했습니다.'); } });
    return () => { live = false; };
  }, [admin, cancel]);
  const chip = (value: string, label: ReactNode, key: string) => <button key={key} type="button" className="addf-chip" aria-pressed={mission === value} disabled={busy} data-u2-mission-chip onClick={() => setMission(value)}>{label}</button>;
  return <>
    <section className="addf-card">
      <label className="addf-field"><span className="addf-lab">이름</span>
        <input className="addf-inp addf-name" name="name" value={name} maxLength={128} autoComplete="off" required disabled={busy} onChange={(e) => setName(e.target.value)} /></label>
      <div className="addf-field"><span className="addf-lab">담당자</span>
        {admin
          ? <Pick label="담당자" value={owner} disabled={busy || !people.length}
            items={[{ value: '', label: robot.owner ? `${robot.owner.display_name} (지금 담당)` : '나' }, ...people.filter((p) => p.id !== robot.owner?.id).map((p) => ({ value: p.id, label: <span translate="no">{p.display_name}</span>, text: p.display_name }))]} onChange={setOwner} />
          : <b className="addf-plain" translate="no">{user.name}</b>}
      </div>
      {why && <p className="addf-small" role="status">{why}</p>}
    </section>
    <section className="addf-card">
      <div className="addf-field"><span className="addf-lab">지역</span>
        <fieldset className="addf-fl" aria-label="지역" disabled title="첫 지도 위치로 정해집니다"><span className="addf-chip" aria-pressed="true">나중에</span></fieldset></div>
      <div className="addf-field"><span className="addf-lab">임무</span>
        {plans && plans.length > CHIP_MAX
          ? <Pick label="임무" value={mission} disabled={busy}
            items={[{ value: '', label: '나중에' }, ...plans.map((p) => ({ value: p.id, label: <span translate="no">{p.name}</span>, text: p.name }))]} onChange={setMission} />
          : <div className="addf-fl" role="group" aria-label="임무">{(plans ?? []).map((p) => chip(p.id, <span translate="no">{p.name}</span>, p.id))}{chip('', '나중에', 'later')}</div>}
      </div>
      {foot}
    </section>
  </>;
}

export function PairFlow({ user, mine, close, done, cancel }: Props) {
  const [state, setState] = useState<At>({ at: 'u2_connect' });
  const [active, setActive] = useState<ActiveQr | null>(null), [gen, setGen] = useState(0), [clock, setClock] = useState(Date.now);
  const [refreshing, setRefreshing] = useState(true), [wifiBlocked, setWifiBlocked] = useState(false);
  const [wifiSwitching, setWifiSwitching] = useState(false);
  const wifi = useRef<WifiCredentials | null>(null);
  const issueLifetime = useRef<AbortController>();
  const issuing = useRef<Promise<PairingOffered | null>>();
  const offer = active?.offer;
  const [ended, setEnded] = useState(false), [phase, setPhase] = useState<QrPhase | null>(null);
  const [sent, setSent] = useState<{ at: string; fresh: boolean } | null>(null), [sending, setSending] = useState(false);
  const [phoneWhy, setPhoneWhy] = useState(phoneOff ? PHONE_OFF : '');
  const showPhoneSend = state.at === 'u2_connect';
  const [name, setName] = useState(''), [owner, setOwner] = useState(''), [mission, setMission] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const working = useRef(false), linked = useRef(false), key = useRef('');
  const [codeWhy, setCodeWhy] = useState(''), [clear, setClear] = useState(0);
  // 연결 점검 「읽은 곳」(시안 s3 2 「폰 · 11:52」): 어떻게 읽혔나(QR · 6 자리) · 그 시각. 「서버와 연결」 = 점검 받기 한 번의 왕복 ms
  const [read, setRead] = useState(''), [ms, setMs] = useState<number | null>(null);
  const start = () => { working.current = true; setBusy(true); setMessage(''); };
  const settled = () => { working.current = false; setBusy(false); };
  const finishLink = (robot: RobotSummary, via: 'QR' | '6 자리', serial?: string) => {
    linked.current = true;
    setRead(`${via} · ${clockTime(new Date())}`); setMs(null);
    setName(robot.name);
    setState({ at: 'u2_check', robot: !robot.robot_serial && serial ? { ...robot, robot_serial: serial } : robot });
  };
  const left = offer ? Math.max(0, Math.ceil((Date.parse(offer.expires_at) - clock) / 1000)) : 0;
  const expired = !!offer && left === 0;
  const renew = () => { setRefreshing(true); setGen((n) => n + 1); };
  useEffect(() => {
    if (showPhoneSend) return;
    wifi.current = null;
    setActive(null);
  }, [showPhoneSend]);
  const changeWifi = (next: WifiCredentials | null) => {
    if (working.current || wifiBlocked || (wifi.current?.ssid === next?.ssid && wifi.current?.psk === next?.psk)) return;
    wifi.current = next;
    renew();
  };
  useEffect(() => {
    if (!sent?.fresh || !showPhoneSend) return;
    const timer = setTimeout(() => setSent({ ...sent, fresh: false }), SENT_MS);
    return () => clearTimeout(timer);
  }, [sent, showPhoneSend]);

  useEffect(() => {
    const lifetime = new AbortController(), abort = () => lifetime.abort();
    issueLifetime.current = lifetime;
    cancel?.addEventListener('abort', abort, { once: true });
    return () => { abort(); cancel?.removeEventListener('abort', abort); };
  }, [cancel]);

  // 연결: QR 받기 → 1 초마다 읽음 확인. 읽히면 기본 이름으로 등록(confirm)하고 연결 점검으로. 10 초 동안 답이 없으면 서버 무응답 화면
  useEffect(() => {
    if (state.at !== 'u2_connect' || cancel?.aborted) return;
    const op = new AbortController(), abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    let poll: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined, notice: ReturnType<typeof setTimeout> | undefined;
    let complete: ReturnType<typeof setTimeout> | undefined;
    let linkTimeout: ReturnType<typeof setTimeout> | undefined, heard = Date.now();
    const stopClock = () => { clearInterval(tick); clearTimeout(expiry); };
    const lost = (e: unknown) => (e as ApiFail).status === 0 && Date.now() - heard >= LOST_MS;
    const read = async (o: PairingOffered, deadline: number) => {
      if (op.signal.aborted || linked.current || Date.now() >= deadline) return;
      const retry = () => { if (Date.now() + POLL_MS < deadline) poll = setTimeout(() => void read(o, deadline), POLL_MS); };
      let confirming = false, succeeded = false;
      try {
        const s = await api.pairingOffer(o.offer_id, op.signal);
        if (op.signal.aborted || linked.current) return;
        heard = Date.now();
        // QR 자동 확인과 6 자리 확인이 동시에 등록하지 않도록 같은 잠금을 쓴다.
        if (working.current) { retry(); return; }
        const pairing = s.state === 'READ' && s.robot_serial ? s.pairing_id : null;
        const pairedRobot = s.state === 'PAIRED' ? s.robot_id : null;
        if (pairing || pairedRobot) {
          confirming = true;
          start();
          setPhase('read');
          notice = setTimeout(() => setPhase('linking'), READ_MS);
          linkTimeout = setTimeout(() => {
            abort();
            clearTimeout(notice);
            stopClock();
            setPhase(null);
            setEnded(true);
            setMessage('로봇 연결 시간이 지났습니다.');
            settled();
          }, LOST_MS);
          // 서버 등록은 읽음 표시와 동시에 보낸다. QR 만료 가까이 읽혀도 표시 시간 때문에 늦어지지 않는다.
          const serial = s.robot_serial ?? '';
          const robot = pairing ? await api.confirmPairing(pairing, `Go2-${serial.replace(/\D/g, '').slice(-4)}`, op.signal)
            : await api.robot(pairedRobot!, op.signal);
          if (op.signal.aborted) return;
          succeeded = true;
          stopClock();
          setCodeWhy('');
          const done = () => {
            setPhase('done');
            notice = setTimeout(() => { finishLink(robot, 'QR', serial || undefined); settled(); }, LINK_DONE_MS);
          };
          const remaining = LINK_MIN_MS - (Date.now() - heard);
          if (remaining > 0) {
            // 읽음 표시가 먼저 지나갈 수 있도록 완료 전환에 별도 타이머를 쓴다.
            complete = setTimeout(done, remaining);
          } else done();
          return;
        }
        if (s.wifi_stage === 'RETURNED' || s.state !== 'WAITING') {
          stopClock();
          if (s.state === 'EXPIRED') setClock(deadline);
          if (s.wifi_reason) setMessage(WIFI_FAIL[s.wifi_reason]);
          setWifiSwitching(false);
          setEnded(true);
          return;
        }
        setWifiSwitching(s.wifi_stage === 'SWITCHING');
      } catch (e) {
        const f = e as ApiFail;
        if (op.signal.aborted || linked.current || f.code === 'CANCELED') return;
        if (confirming) {
          clearTimeout(notice);
          stopClock();
          setPhase(null);
          setMessage(failText(f));
          setEnded(true);
          return;
        }
        if (working.current) { retry(); return; }
        if (Date.now() >= deadline) return;
        if (lost(e)) { setState({ at: 'u2_4_check_blocked' }); return; }
        if (f.status) { stopClock(); setMessage(failText(f)); setEnded(true); return; }
      } finally {
        if (confirming) {
          clearTimeout(linkTimeout);
          if (!succeeded && !op.signal.aborted) settled();
        }
      }
      retry();
    };
    setRefreshing(true); setEnded(false); setPhase(null); setWifiSwitching(false); setSent(null); setCodeWhy(''); setMessage('');
    const credentials = wifi.current, issueSignal = issueLifetime.current!.signal;
    // 새 발급은 앞 QR을 폐기한다. 변경 중이던 요청이 서버에서 늦게 끝나도 새 요청과 순서가 뒤집히지 않게 한다.
    const previous = issuing.current;
    const request = async () => {
      await previous?.catch(() => {});
      if (op.signal.aborted) return null;
      return credentials
        ? api.newPairingOffer(issueSignal, { network: { ssid: credentials.ssid } })
        : api.newPairingOffer(issueSignal);
    };
    const issued = request();
    issuing.current = issued;
    void issued.then((o) => {
      if (!o || op.signal.aborted) return;
      setRefreshing(false);
      const deadline = Date.parse(o.expires_at);
      if (!Number.isFinite(deadline) || !QR_CODE.test(o.code)) { setEnded(true); return; }
      if (credentials && !o.setup) {
        setWifiBlocked(true);
        wifi.current = null;
      }
      const wifiArt = credentials && o.setup ? setupGraphic(o, credentials.ssid, credentials.psk, false) : null;
      if (credentials && o.setup && !wifiArt) { setMessage(WIFI_FAIL.QR_INVALID); setEnded(true); return; }
      heard = Date.now();
      setClock(heard);
      setActive({ offer: o, art: wifiArt ?? qr(o.code), wifi: !!wifiArt });
      const updateClock = () => {
        const now = Date.now();
        setClock(now);
        if (now >= deadline) { stopClock(); clearTimeout(poll); }
      };
      tick = setInterval(updateClock, POLL_MS);
      expiry = setTimeout(updateClock, Math.max(0, deadline - heard));
      if (heard + POLL_MS < deadline) poll = setTimeout(() => void read(o, deadline), POLL_MS);
    }).catch((e: ApiFail) => {
      if (op.signal.aborted || e.code === 'CANCELED') return;
      setRefreshing(false);
      if (e.status === 0) setState({ at: 'u2_4_check_blocked' }); else { setMessage(failText(e)); setEnded(true); }
    });
    return () => {
      abort(); clearTimeout(poll); stopClock(); clearTimeout(notice); clearTimeout(complete); clearTimeout(linkTimeout);
      cancel?.removeEventListener('abort', abort);
    };
  }, [state.at, gen, cancel]);

  const sendToPhone = async () => {
    if (!showPhoneSend || working.current || refreshing || wifiSwitching || !offer || ended || Date.now() >= Date.parse(offer.expires_at) || phoneWhy || sent?.fresh) return;
    start(); setSending(true); setCodeWhy('');
    try {
      const { delivered } = await api.sendPairingToPhone(offer.offer_id, offer.code, cancel);
      if (delivered > 0) setSent({ at: clockTime(new Date()), fresh: true });
      else setMessage(PHONE_NONE);
    }
    catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      if (notBuilt(f)) { phoneOff = true; setPhoneWhy(PHONE_OFF); } else setMessage(failText(f));
    } finally { setSending(false); settled(); }
  };

  // 6 자리 → claim(옛 카드와 같은 요청 · 문구) → 기본 이름으로 등록 → 연결 점검. 실패면 칸 아래 까닭 한 줄 · 칸 비우고 첫 칸
  const claim = async (code: string) => {
    if (working.current || linked.current) return;
    start(); setCodeWhy('');
    try {
      const p = await api.claimPairing(code, cancel);
      const robot = await api.confirmPairing(p.pairing_id, `Go2-${p.robot_serial.replace(/\D/g, '').slice(-4)}`, cancel);
      finishLink(robot, '6 자리', p.robot_serial);
    } catch (e) {
      if ((e as ApiFail).code === 'CANCELED') return;
      setCodeWhy(codeFail(e)); setClear((n) => n + 1);
    } finally { settled(); }
  };

  // 연결 점검 줄은 바로 한 번 · 그 뒤 2 초마다 다시 받음(시안 s3 2 · 「다시 점검」 단추 없음). 받은 왕복 시간 = 「서버와 연결」 ms. 못 받으면 앞 값 그대로(점검 줄이 지워지지 않게)
  const checking = state.at === 'u2_check' ? state.robot.id : '';
  useEffect(() => {
    if (!checking) return;
    const op = new AbortController(), abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    const once = () => {
      const t0 = performance.now();
      api.robot(checking, op.signal).then((r) => {
        if (op.signal.aborted) return;
        setMs(Math.max(1, Math.round(performance.now() - t0)));
        setState((s) => (s.at === 'u2_check' && s.robot.id === r.id ? { at: 'u2_check', robot: { ...r, robot_serial: r.robot_serial ?? s.robot.robot_serial } } : s));
      }, () => {});
    };
    once();
    const id = setInterval(once, CHECK_MS);
    return () => { clearInterval(id); abort(); cancel?.removeEventListener('abort', abort); };
  }, [checking, cancel]);

  // 등록 정보 저장: 이름 · 담당(PATCH) → 임무 배정(POST /assignments). 배정 다시 보내기는 같은 key(두 번 배정 안 됨)
  const save = async (e: FormEvent, robot: RobotSummary) => {
    e.preventDefault();
    if (working.current || !name.trim()) return;
    start();
    let r = robot;
    try {
      const patch = { ...(name.trim() !== robot.name ? { name: name.trim() } : {}), ...(owner && owner !== robot.owner?.id ? { owner_user_id: owner } : {}) };
      if (Object.keys(patch).length) r = await api.saveRobot(robot.id, patch, cancel);
      let label = '';
      if (mission) {
        const plan = await api.plan('scenarios', mission, null, cancel);
        key.current ||= crypto.randomUUID();
        const a = await api.assign({ scenario_id: plan.id, scenario_version: plan.version, robot_id: robot.id }, key.current, cancel);
        label = a.status === 'PENDING' ? `${plan.name} (결재 대기)` : plan.name;
      }
      setState({ at: 'u2_3_done', robot: r, mission: label });
    } catch (err) {
      const f = err as ApiFail;
      if (f.code !== 'CANCELED') { setMessage(ADD_FAIL[f.code] ?? f.message); if (r !== robot) setState({ at: 'u2_info', robot: r }); }
    } finally { settled(); }
  };

  const exit = () => {
    if (state.at === 'u2_check' || state.at === 'u2_info' || state.at === 'u2_3_done') done(state.robot.id); else close();
  };
  const msg = message && <p className="addf-msg" role="alert">{message}</p>;
  const big = (label: ReactNode, p: Record<string, unknown>) => <><span className="addf-fill" />{msg}<button className="addf-big" {...p}>{label}</button></>;

  if (state.at === 'u2_4_check_blocked') return <Frame at={state.at} step={0} close={close}>
    <section className="addf-card"><h3>서버가 응답하지 않습니다</h3><p>이 컴퓨터의 네트워크 연결을 확인하고 다시 점검하세요.</p></section>
    <section className="addf-card"><h3>연결 점검</h3><Rows rows={[{ key: 'pc', name: '이 컴퓨터', state: 'ok', value: '연결 표시' }, { key: 'server', name: '서버', state: 'bad', value: '응답 없음' }]} />
      {big('다시 점검', { type: 'button', disabled: busy, 'data-u2-retry': '', onClick: () => { setState({ at: 'u2_connect' }); setGen((n) => n + 1); } })}</section>
  </Frame>;

  if (state.at === 'u2_connect') return <Frame at={state.at} step={0} close={close} backDisabled={busy}>
    <Connect active={active} left={left} ended={ended} expired={expired} phase={phase} busy={busy} refreshing={refreshing}
      wifiSwitching={wifiSwitching} wifi={<ConnectWifi blocked={wifiBlocked} busy={busy || wifiSwitching} change={changeWifi} />}
      sent={sent} sending={sending} phoneWhy={phoneWhy} send={() => void sendToPhone()} renew={renew}
      bad={!!(codeWhy || message)}
      why={codeWhy ? <span role="alert" data-u2-code-why>{codeWhy}</span> : message ? <span role="alert">{message}</span> : null}
      code={<Code busy={busy} clear={clear} send={(c) => void claim(c)} />} />
  </Frame>;

  const robot = state.robot, online = robot.connection === 'ONLINE', again = mine.includes(robot.id);
  const soc = robot.battery?.soc;
  const sensors = (robot.devices ?? []).filter((d) => d.kind === 'CAMERA_RGB' || d.kind === 'CAMERA_DEPTH' || d.kind === 'LIDAR');
  const down = sensors.filter((d) => d.state !== 'OK');
  // 점검 줄 = 시안 s3 2 넷 그대로(서버와 연결 · 로봇 프로그램 · 카메라 · 라이다 · 배터리). 담당자는 등록 정보 · 완료 줄에만
  const rows: Row[] = [
    { key: 'server', name: '서버와 연결', state: ms != null ? 'ok' : 'wait', value: ms != null ? `${ms} ms` : '확인 중' },
    { key: 'agent', name: '로봇 프로그램', state: online ? 'ok' : 'wait', value: online ? '켜짐' : '켜지기를 기다리는 중' },
    { key: 'sensor', name: '카메라 · 라이다', state: !sensors.length ? 'wait' : down.length ? 'bad' : 'ok', value: !sensors.length ? '확인 중' : down.length ? '끊김' : '받는 중' },
    { key: 'battery', name: '배터리', state: soc != null ? 'ok' : 'wait', value: soc != null ? `${batPct(soc)} %` : '확인 안 됨' },
  ];
  const ownerRow: Row = { key: 'owner', name: '담당자', state: robot.owner ? 'ok' : 'wait', value: robot.owner ? <span translate="no">{robot.owner.display_name}</span> : '확인 안 됨' };

  // 연결 점검(시안 s3 2): 왼쪽 = 로봇 그림 · 「<기종> 를 찾았습니다」 · 기체번호 · 읽은 곳, 오른쪽 = 점검 줄(2 초마다 다시 받음) · 「다음」
  if (state.at === 'u2_check') return <Frame at={state.at} step={1} close={exit}>
    <section className="addf-card">
      <div className="addf-found"><span className="addf-art"><img src={ROBOT_ART} alt="" data-u2-robot-art /></span>
        <div><h3>{robot.model?.trim() ? `${robot.model.trim()} 를 찾았습니다` : '로봇을 찾았습니다'}</h3><p>{again ? '이미 등록한 로봇에 다시 연결했습니다.' : '몸통 아래 번호와 같은지 보세요.'}</p></div></div>
      <dl className="addf-kv2"><dt>기체번호</dt><dd className="mono" data-pair-serial>{robot.robot_serial ?? '확인 안 됨'}</dd><dt>읽은 곳</dt><dd data-pair-read>{read || '확인 안 됨'}</dd></dl>
    </section>
    <section className="addf-card">
      <h3>연결 점검</h3>
      <Rows rows={rows} />
      {down.length > 0 && <p className="addf-msg" role="status" data-u2-sensor-why><span translate="no">{down.map((d) => d.label).join(' · ')}</span> <span>신호를 받지 못했습니다. 케이블과 전원을 확인하세요.</span></p>}
      {big('다음', { type: 'button', disabled: busy, 'data-pair-finish': '', onClick: () => { setMessage(''); setState({ at: 'u2_info', robot }); } })}
    </section>
  </Frame>;

  if (state.at === 'u2_info') return <form className="addf-form" noValidate onSubmit={(e) => void save(e, robot)}><Frame at={state.at} step={2} close={exit} back={() => setState({ at: 'u2_check', robot })}>
    <Info user={user} robot={robot} name={name} setName={setName} owner={owner} setOwner={setOwner} mission={mission} setMission={setMission} busy={busy} cancel={cancel}
      foot={big(busy ? '저장하는 중' : '등록', { type: 'submit', disabled: busy || !name.trim(), 'data-u2-save': '' })} />
  </Frame></form>;

  // 완료: 연결 완료 화면(팀장 11/27 「좋았어」 · 시안 u2_3 결) 왼쪽 초록 확인 · 오른쪽 받은 값 줄 · 「로봇 보기」
  return <Frame at={state.at} step={3} close={exit}>
    <section className="addf-card" role="status" data-pair-done>
      <span className="addf-ok" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><path d="M6 12.5l4 4L18 8" /></svg></span>
      <h3><span translate="no">{robot.name}</span> 등록 완료</h3>
      <p>폰 앱과 관제 화면 로봇 목록에도 보입니다.</p>
    </section>
    <section className="addf-card"><Rows rows={[...rows, ownerRow, { key: 'mission', name: '임무', state: state.mission ? 'ok' : 'wait', value: state.mission ? <span translate="no">{state.mission}</span> : '정하지 않음' }]} />
      {big('로봇 보기', { type: 'button', 'data-u2-mine': '', onClick: () => done(robot.id) })}</section>
  </Frame>;
}
