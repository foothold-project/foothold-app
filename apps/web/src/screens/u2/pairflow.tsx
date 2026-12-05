// 로봇 추가 > 실기 (W101 · 팀장 11/30 18:59 · 시안 4차 팀장 12/02 14:52). 사용자는 PC · 폰에 앱을 이미 깔았다: 설치 안내 없이 우리 앱 창 안에서 끝난다.
// 흐름: 연결(link-flow: 앱 열기 QR → 폰 합류 → 폰이 찾은 망 · 비밀번호 → 등록 QR → 로봇이 읽음) → 연결 점검 → 등록 정보(이름 · 담당자 · 임무) → 완료.
// 서버: 짝 맺기 = /pairing/link · QR = POST /pairing/offer {network} · 읽음 = GET /pairing/offer/{id} (READ) · 등록 = POST /pairing/{id}/confirm(제안 이름 = 다음 K-번호)
//  · 점검 = GET /robots/{id} · 이름 · 담당 = PATCH /robots/{id} · 임무 = POST /assignments.
// 6 자리(W113 · 팀장 22:38): 로봇이 QR 을 못 읽으면 로봇이 말해 주는 6 자리 → POST /pairing/claim → 제안 이름으로 confirm → 연결 점검.
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { RobotSummary, Scenario, User as ApiUser } from '../../../../contracts/ts';
import { api, ApiFail } from '../../api';
import { batPct, type User } from '../../fake';
import { ADD_FAIL, CODE_NOT_FOUND, codeFail } from '../../pairing';
export { CODE_NOT_FOUND };   // 한 줄(GUARD 5df321b4 nit · 까닭 셋 나열 뺌) · 폰 QR 화면과 같은 글
import { CODE_LAB } from '../phone-offer';
import { Pick } from '../u4/pick';
import { keptMission } from '../keep';
import { mount } from '../u4/go2view';
import { WifiStep } from './wifi-step';
import { nextName, PcLinkConnect, useLink } from './link-flow';
export { nextName };
import { newLinkKey } from '../../seal';
import './robot-add.css';

const NOT_FOUND = '등록 QR 이 맞지 않거나 시간이 지났습니다. 새 QR 로 다시 하세요.';
export const failText = (f: ApiFail) => {
  if (ADD_FAIL[f.code]) return ADD_FAIL[f.code];
  if (f.code === 'PAIRING_NOT_FOUND' || f.status === 404) return NOT_FOUND;
  if (f.code === 'ROBOT_ALREADY_PAIRED') return '다른 운영 관리자가 담당하는 로봇입니다. 담당자에게 넘겨받기를 요청하세요.';
  if (f.status === 403) return '운영 관리자 계정으로 로그인해야 로봇을 등록할 수 있습니다.';
  return f.message;
};
const CHECK_MS = 2000, LOST_MS = 10_000;
/** 로봇이 읽은 뒤 등록(confirm) 답을 LOST_MS 안에 못 받으면 끊고 까닭(옛 흐름과 같은 한도 · 글) */
async function confirmWithin(id: string, name: string, signal: AbortSignal) {
  const op = new AbortController(), stop = () => op.abort();
  let t: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', stop, { once: true });
  const late = new Promise<never>((_, no) => { t = setTimeout(() => { op.abort(); no(new ApiFail(0, 'TIMEOUT', '로봇 연결 시간이 지났습니다.')); }, LOST_MS); });
  try { return await Promise.race([api.confirmPairing(id, name, op.signal), late]); }
  finally { clearTimeout(t); signal.removeEventListener('abort', stop); }
}
const STEPS = ['연결', '연결 점검', '등록 정보'];
/** 기종 표기(mai 12/03 05:02 「내부 id 그대로 금지」): 서버 기본 model = 'unitree_go2'(pairing.py · 에이전트 hello 가 오면 바뀜) → 사람 말.
 *  모르는 값은 밑줄만 띄어 그대로. 빈 값 = '' */
const MODEL_LABEL: Record<string, string> = { unitree_go2: 'Unitree Go2', unitree_go2x: 'Go2 X', go2x: 'Go2 X', go2_x: 'Go2 X', unitree_go2_edu: 'Go2 EDU' };
export const modelLabel = (m?: string | null) => { const k = (m ?? '').trim(); return MODEL_LABEL[k.toLowerCase()] ?? k.replace(/_/g, ' '); };
/** 등록 완료 왼쪽 그림 = 로봇 탭 실기 · 데모 무대와 같은 회색 Go2 3D 모형 · 같은 조명(mount pin · glow · cyber 없음 · mai 05:02 「파란 몸은 시뮬 표시」).
 *  WebGL 이 없으면 캔버스를 숨겨 어두운 칸만(로봇 탭과 같은 처리) */
function Go2Still() {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (typeof WebGLRenderingContext === 'undefined' || !cv.current) return;
    const a = mount(cv.current, { pin: true, glow: true });
    if (a.fallback) cv.current.style.visibility = 'hidden';
    return () => a.dispose();
  }, []);
  return <canvas ref={cv} className="addf-done-3d" aria-hidden="true" data-u2-robot-3d />;
}
/** 로봇 탭 임무 칸 단추와 같은 글(robotu4 IDLE_MISSION · 서로 가져오면 고리가 생겨 글만 같게) */
const IDLE_MISSION = '임무 추가';
const ROBOT_ART = `${import.meta.env.BASE_URL}art/pair/go2_app.webp`;
const clockTime = (t: Date) => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
/** 등록 정보 임무 칩(시안 .fl): 이 수보다 많으면 칩 줄이 넘쳐 고르기 칸(Pick) 하나로 */
const CHIP_MAX = 4;

type At =
  | { at: 'u2_connect' }
  | { at: 'u2_check'; robot: RobotSummary }
  | { at: 'u2_info'; robot: RobotSummary }
  | { at: 'u2_3_done'; robot: RobotSummary; mission: string };

type Props = { user: User; mine: string[]; /** 지금 보이는 로봇 이름(이름 제안 · 다음 K-번호) */ names?: string[]; close: () => void; done: (id: string) => void; cancel?: AbortSignal };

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

/** 연결(시안 4차 PC 장면 · 팀장 14:52 · 조정 14:57): 짝 맺기 세션 · 앱 열기 QR · 폰이 찾은 망 · 등록 QR · 6 자리 = link-flow.
 *  로봇이 QR 을 읽으면(READ) 제안 이름(다음 K-번호)으로 등록(confirm)하고 연결 점검으로. 6 자리도 같은 이름 */
function LinkConnect({ name, cancel, linked }: { name: string; cancel?: AbortSignal; linked: (robot: RobotSummary, via: 'QR' | '6 자리', serial?: string) => void }) {
  const keyText = useMemo(newLinkKey, []);
  const [busy, setBusy] = useState(false), [clear, setClear] = useState(0), [why, setWhy] = useState('');
  const s = useLink({ side: 'PC', keyText, cancel, name,
    open: (signal) => api.newPairingLink(signal),
    read: (st, signal) => confirmWithin(st.pairing_id!, name, signal),
    paired: (robot, via, serial) => {
      if (typeof robot !== 'string') { linked(robot, via, serial); return; }
      void api.robot(robot, cancel).then((r) => linked(r, via, serial), () => setWhy('등록한 로봇을 읽지 못했습니다. 로봇 목록을 다시 확인하세요.'));
    } });
  const send = async (c: string) => {
    setBusy(true); setWhy('');
    const fail = await s.claim(c);
    if (fail) { setWhy(fail); setClear((n) => n + 1); }
    setBusy(false);
  };
  return <PcLinkConnect s={s} keyText={keyText} code={<>
    <Code busy={busy} clear={clear} send={(c) => void send(c)} />
    {why && <p className="addf-msg" role="alert" data-u2-code-why>{why}</p>}</>} />;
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

export function PairFlow({ user, mine: mineNow, names = [], close, done, cancel }: Props) {
  const mine = useMemo(() => mineNow, []);   // eslint-disable-line react-hooks/exhaustive-deps -- 창을 연 때의 내 로봇(등록 뒤 목록이 새로 와도 새 로봇을 「다시 연결」 로 읽지 않게)
  const [state, setState] = useState<At>({ at: 'u2_connect' });
  const [name, setName] = useState(''), [owner, setOwner] = useState(''), [mission, setMission] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const working = useRef(false), key = useRef('');
  const proposed = useMemo(() => nextName(names), []);   // eslint-disable-line react-hooks/exhaustive-deps -- 창을 연 때의 목록으로 한 번
  // 연결 점검 「읽은 곳」(시안 s3 2 「폰 · 11:52」): 어떻게 읽혔나(QR · 6 자리) · 그 시각. 「서버와 연결」 = 점검 받기 한 번의 왕복 ms
  const [read, setRead] = useState(''), [ms, setMs] = useState<number | null>(null);
  const start = () => { working.current = true; setBusy(true); setMessage(''); };
  const settled = () => { working.current = false; setBusy(false); };
  const finishLink = (robot: RobotSummary, via: 'QR' | '6 자리', serial?: string) => {
    setRead(`${via} · ${clockTime(new Date())}`); setMs(null);
    setName(robot.name);
    setState({ at: 'u2_check', robot: !robot.robot_serial && serial ? { ...robot, robot_serial: serial } : robot });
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
      // 등록 정보 저장: 이름이 다른 로봇과 겹치면 서버가 등록 확인과 같은 꼬리 -xxxx 를 붙인다 (막지 않음 · 12/05)
      if (Object.keys(patch).length) r = await api.saveRobot(robot.id, patch, cancel, true);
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

  if (state.at === 'u2_connect') return <Frame at={state.at} step={0} close={close}>
    <LinkConnect name={proposed} cancel={cancel} linked={finishLink} />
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
        <div><h3>{modelLabel(robot.model) ? `${modelLabel(robot.model)} 를 찾았습니다` : '로봇을 찾았습니다'}</h3><p>{again ? '이미 등록한 로봇에 다시 연결했습니다.' : '몸통 아래 번호와 같은지 보세요.'}</p></div></div>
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

  // 완료: 연결 완료 화면(팀장 11/27 「좋았어」 · 시안 u2_3 결). 왼쪽 = 초록 확인 · 제목 + 등록한 로봇 그림(로봇 탭과 같은 회색 3D 모형 · 크게) · 이름 · 기종 · 기체번호,
  // 오른쪽 = 「등록 정보」 머리(연결 점검 칸과 같은 틀) · 받은 값 줄 · 「로봇 보기」. 임무를 안 정했으면 그 줄 끝 = 「임무 추가」(빈 상태 글 금지 · mai 12/03 04:49) → 임무 탭 이 로봇 배정
  const goMission = () => { keptMission.robot = robot.id; keptMission.setupRobot = { user: user.id, id: robot.id }; done(robot.id); location.hash = '#/missions'; };
  const missionRow: Row = { key: 'mission', name: '임무', state: state.mission ? 'ok' : 'wait',
    value: state.mission ? <span translate="no">{state.mission}</span> : <button type="button" className="addf-rowbtn" onClick={goMission} data-u2-go-mission>{IDLE_MISSION}</button> };
  return <Frame at={state.at} step={3} close={exit}>
    <section className="addf-card addf-donecard" role="status" data-pair-done>
      <span className="addf-ok" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><path d="M6 12.5l4 4L18 8" /></svg></span>
      <h3><span translate="no">{robot.name}</span> 등록 완료</h3>
      <p>폰 앱과 관제 화면 로봇 목록에도 보입니다.</p>
      <span className="addf-done-art"><Go2Still /></span>
      <dl className="addf-kv2"><dt>이름</dt><dd translate="no" data-pair-name>{robot.name}</dd><dt>기종</dt><dd translate="no" data-pair-model>{modelLabel(robot.model) || '확인 안 됨'}</dd><dt>기체번호</dt><dd className="mono" data-pair-serial>{robot.robot_serial ?? '확인 안 됨'}</dd></dl>
    </section>
    <section className="addf-card"><h3>등록 정보</h3><Rows rows={[...rows, ownerRow, missionRow]} />
      {big('로봇 보기', { type: 'button', 'data-u2-mine': '', onClick: () => done(robot.id) })}</section>
  </Frame>;
}
