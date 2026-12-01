// 로봇 추가 > 실기 (W101 · 팀장 11/30 18:59). 사용자는 PC · 폰에 앱을 이미 깔았다: 설치 안내 없이 우리 앱 창(로봇 추가 고르기와 같은 밝은 유리 창) 안에서 끝난다.
// 흐름: 연결(PC 가 등록 QR 을 만듦 · 「폰으로 보내기」 · 로봇이 읽음) → 연결 점검 → (바로 쓸 로봇이면) 등록 정보(이름 · 임무 · 지역 · 담당자) → 완료.
// 서버: QR = POST /pairing/offer · 읽음 = GET /pairing/offer/{id} (READ) · 등록 = POST /pairing/{id}/confirm · 점검 = GET /robots/{id} · 이름 · 담당 = PATCH /robots/{id} · 임무 = POST /assignments.
// 6 자리(W113 · 팀장 22:38): 로봇이 QR 을 못 읽으면 로봇이 말해 주는 6 자리를 칸에 넣는다 → POST /pairing/claim(옛 새 로봇 추가 카드의 claim 길 · 문구 pairFail) → 기본 이름으로 confirm → 연결 점검.
// 폰으로 보내기 = POST /pairing/offer/{offer_id}/send-to-phone 본문 {code} → {delivered}(OWNER-1859 · /home/jay/data/foothold/BUTTONS-SERVER-1130.md).
//  delivered 0 = 폰 앱이 열려 있지 않음(안내 한 줄). 그 길이 없는 옛 서버(404 NOT_FOUND · 501)면 그 단추만 끄고 까닭 한 줄
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { PairingOffered, RobotSummary, Scenario, User as ApiUser } from '../../../../contracts/ts';
import { api, notBuilt, type ApiFail } from '../../api';
import { batPct, type User } from '../../fake';
import { ADD_FAIL, CODE_NOT_FOUND, codeFail } from '../../pairing';
export { CODE_NOT_FOUND };   // 한 줄(GUARD 5df321b4 nit · 까닭 셋 나열 뺌) · 폰 QR 화면과 같은 글
import { CODE_LAB, qr } from '../phone-offer';
import { Pick } from '../u4/pick';
import { WifiStep } from './wifi-step';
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
export const PHONE_OFF = '아직 폰으로 보낼 수 없습니다. 이 화면을 로봇 카메라에 비춰 주세요.';
/** 보냈으나 받은 폰 연결이 없음(delivered 0) */
export const PHONE_NONE = '폰에서 앱을 열어 주세요';
/** 연결 안내 한 문장(같은 뜻 두 번 쓰지 않음 · mai 20:04 · 글은 승인 시안 proposal-1130 s3 1 · W177) */
export const HOW = '폰 앱에 QR 이 뜹니다. 이 화면을 그대로 비춰도 됩니다.';
const STEPS = ['연결', '연결 점검', '등록 정보'];
const ROBOT_ART = `${import.meta.env.BASE_URL}art/pair/go2_app.webp`;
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
export function AddModal({ at, title, steps, close, back, children, foot, cls }: { at: string; title: string; steps?: ReactNode; close: () => void; back?: () => void; children: ReactNode; foot?: ReactNode; cls?: string }) {
  const heading = useRef<HTMLSpanElement>(null);
  useEffect(() => { heading.current?.focus(); }, [at]);
  return <><div className="veil" onClick={close} /><div className={`g modal addf${back ? ' addf-r' : ''}${cls ? ` ${cls}` : ''}`} role="dialog" aria-labelledby="addf-title" data-u2={at}>
    <div className="addf-head">{back && <button type="button" className="addf-back" aria-label="뒤로" onClick={back} data-u2-back>{BACK}</button>}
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
function Frame({ at, step, close, back, children }: { at: string; step: number; close: () => void; back?: () => void; children: ReactNode }) {
  return <AddModal at={at} title="실기 로봇 추가" close={close} back={back ?? close}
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

/** 연결(시안 s3 1): 왼쪽 = 밝은 칸 QR · 남은 시간, 오른쪽 = 폰으로 보내기 큰 단추 · 안내 한 줄 · 6 자리 · 상태 한 줄(아래 붙음).
 *  QR 이 끝나면(만료 · 실패) 그 자리에 「새 QR」 하나(살아 있는 동안은 없음) */
function Connect({ offer, left, ended, waiting, busy, sent, phoneOk, send, renew, code, why, bad }: {
  offer: PairingOffered | null; left: number; ended: boolean; waiting: boolean; busy: boolean; sent: boolean; phoneOk: boolean; send: () => void; renew: () => void; code: ReactNode; why: ReactNode; bad: boolean;
}) {
  // 시안의 예시 그림과 같은 자리에 서버가 발급한 코드의 QR을 그린다.
  const art = useMemo(() => offer && /^[\w-]{8,64}$/.test(offer.code) ? qr(offer.code) : null, [offer?.code]);
  const live = !!art && left > 0 && !ended;
  return <>
    <section className="addf-card addf-qr" data-u2-qr>
      {art && live ? <svg className="addf-qr-code" role="img" aria-label="로봇 등록 QR" viewBox={`0 0 ${art.size} ${art.size}`} shapeRendering="crispEdges">
        <rect width={art.size} height={art.size} fill="white" /><path d={art.path} fill="#1f2421" /></svg>
        : <div className="addf-qr-code addf-qr-none" role="status">{offer || ended ? '' : 'QR 을 만드는 중'}</div>}
      <p className="addf-small" data-u2-left>{live ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 남음 · 한 번만 씀` : offer ? 'QR 시간이 지났습니다' : ''}</p>
      {(offer || ended) && !live && <button type="button" className="addf-ghost" disabled={busy} data-u2-new onClick={renew}>새 QR</button>}
    </section>
    <section className="addf-card">
      <h3 className="addf-stp">폰으로 보내서 로봇 얼굴에 비추기</h3>
      <button type="button" className="addf-pri" data-u2-phone disabled={busy || !live || !phoneOk} onClick={send}>{PHONE}{sent ? '폰으로 다시 보내기' : '폰으로 보내기'}</button>
      <p className="addf-how" data-u2-how>{HOW}</p>
      {code}
      <div className="addf-state" role="status" data-u2-wait={waiting || undefined} data-bad={bad ? '' : undefined}>
        {why ?? (waiting ? <><span className="addf-spin" aria-hidden="true" /><span>로봇이 읽기를 기다리는 중</span></> : busy ? <span>확인하는 중</span> : null)}
      </div>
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
  const [wired, setWired] = useState(false);
  const [offer, setOffer] = useState<PairingOffered | null>(null), [gen, setGen] = useState(0), [clock, setClock] = useState(Date.now);
  const [ended, setEnded] = useState(false), [sent, setSent] = useState(false), [phoneWhy, setPhoneWhy] = useState(phoneOff ? PHONE_OFF : '');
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
    const t = new Date();
    setRead(`${via} · ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`); setMs(null);
    setName(robot.name);
    setState({ at: 'u2_check', robot: !robot.robot_serial && serial ? { ...robot, robot_serial: serial } : robot });
  };
  const left = offer ? Math.max(0, Math.ceil((Date.parse(offer.expires_at) - clock) / 1000)) : 0;

  // 연결: QR 받기 → 1 초마다 읽음 확인. 읽히면 기본 이름으로 등록(confirm)하고 연결 점검으로. 10 초 동안 답이 없으면 서버 무응답 화면
  useEffect(() => {
    if (state.at !== 'u2_connect' || !wired) return;
    const op = new AbortController(), abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined, heard = Date.now();
    const tick = setInterval(() => setClock(Date.now()), POLL_MS);
    const lost = (e: unknown) => (e as ApiFail).status === 0 && Date.now() - heard >= LOST_MS;
    const read = async (o: PairingOffered) => {
      if (op.signal.aborted || linked.current) return;
      const retry = () => { timer = setTimeout(() => void read(o), POLL_MS); };
      let confirming = false;
      try {
        const s = await api.pairingOffer(o.offer_id, op.signal);
        if (op.signal.aborted || linked.current) return;
        heard = Date.now();
        // QR 자동 확인과 6 자리 확인이 동시에 등록하지 않도록 같은 잠금을 쓴다.
        if (working.current) { retry(); return; }
        if (s.state === 'READ' && s.pairing_id && s.robot_serial) {
          confirming = true;
          start();
          const robot = await api.confirmPairing(s.pairing_id, `Go2-${s.robot_serial.replace(/\D/g, '').slice(-4)}`, op.signal);
          if (!op.signal.aborted) finishLink(robot, 'QR', s.robot_serial);
          return;
        }
        if (s.state === 'PAIRED' && s.robot_id) {
          confirming = true;
          start();
          const robot = await api.robot(s.robot_id, op.signal);
          if (!op.signal.aborted) finishLink(robot, 'QR');
          return;
        }
        if (s.state !== 'WAITING') { setEnded(true); return; }
      } catch (e) {
        const f = e as ApiFail;
        if (op.signal.aborted || linked.current || f.code === 'CANCELED') return;
        if (working.current && !confirming) { retry(); return; }
        if (lost(e)) { setState({ at: 'u2_4_check_blocked' }); return; }
        if (f.status) { setMessage(failText(f)); setEnded(true); return; }
      } finally { if (confirming) settled(); }
      retry();
    };
    setOffer(null); setEnded(false); setSent(false); setMessage('');
    api.newPairingOffer(op.signal).then((o) => {
      if (op.signal.aborted) return;
      heard = Date.now(); setClock(heard); setOffer(o);
      timer = setTimeout(() => void read(o), POLL_MS);
    }, (e: ApiFail) => {
      if (op.signal.aborted || e.code === 'CANCELED') return;
      if (e.status === 0) setState({ at: 'u2_4_check_blocked' }); else { setMessage(failText(e)); setEnded(true); }
    });
    return () => { abort(); clearTimeout(timer); clearInterval(tick); cancel?.removeEventListener('abort', abort); };
  }, [state.at, gen, cancel, wired]);

  const sendToPhone = async () => {
    if (working.current || !offer || phoneWhy) return;
    start();
    try { const { delivered } = await api.sendPairingToPhone(offer.offer_id, offer.code, cancel); if (delivered > 0) { setSent(true); setMessage(''); } else setMessage(PHONE_NONE); }
    catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      if (notBuilt(f)) { phoneOff = true; setPhoneWhy(PHONE_OFF); } else setMessage(failText(f));
    } finally { settled(); }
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

  if (state.at === 'u2_connect' && !wired) return <Frame at={state.at} step={0} close={close}>
    <WifiStep cancel={cancel} skip={() => setWired(true)} linked={async (status, signal) => {
      if (status.state === 'READ' && status.pairing_id && status.robot_serial) {
        const robot = await api.confirmPairing(status.pairing_id, `Go2-${status.robot_serial.replace(/\D/g, '').slice(-4)}`, signal);
        if (!signal.aborted) finishLink(robot, 'QR', status.robot_serial);
      } else if (status.state === 'PAIRED' && status.robot_id) {
        const robot = await api.robot(status.robot_id, signal);
        if (!signal.aborted) finishLink(robot, 'QR');
      }
    }} />
  </Frame>;

  if (state.at === 'u2_connect') return <Frame at={state.at} step={0} close={close} back={() => setWired(false)}>
    <Connect offer={offer} left={left} ended={ended} waiting={!!offer && !ended && left > 0} busy={busy} sent={sent} phoneOk={!phoneWhy}
      send={() => void sendToPhone()} renew={() => setGen((n) => n + 1)}
      bad={!!(codeWhy || message)}
      why={codeWhy ? <span role="alert" data-u2-code-why>{codeWhy}</span> : message ? <span role="alert">{message}</span> : phoneWhy ? <span data-u2-phone-why>{phoneWhy}</span> : null}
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
