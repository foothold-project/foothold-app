import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PairingClaimed, RobotSummary, User as ApiUser } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { batPct, type User } from '../../fake';
import { ADD_FAIL, MAKING, OS_NAME, Scan, WHY, myOs, useInstallers } from '../../pairing';
import { useTheme } from '../../theme';
import { KindIcon } from '../u4/kindicon';
import { Pick } from '../u4/pick';
import './robot-add.css';

const NOT_FOUND = '코드가 맞지 않거나, 10분이 지났거나, 이미 쓴 코드입니다. 노트북 화면의 새 코드로 다시 하세요.';
export const failText = (f: ApiFail) => {
  if (ADD_FAIL[f.code]) return ADD_FAIL[f.code];
  if (f.code === 'PAIRING_NOT_FOUND' || f.status === 404) return NOT_FOUND;
  if (f.code === 'ROBOT_ALREADY_PAIRED') return '다른 운영 관리자가 담당하는 로봇입니다. 담당자에게 넘겨받기를 요청하세요.';
  if (f.status === 403) return '운영 관리자 계정으로 로그인해야 로봇을 연결할 수 있습니다.';
  return f.message;
};
const lost = (f: ApiFail) => f.status === 0 && (f.code === 'NETWORK' || f.code === 'TIMEOUT');
const STEPS = ['로봇 연결', '등록 정보', '연결 점검', '완료'];

type At =
  | { at: 'u2_1_scan' }
  | { at: 'u2_2_confirm'; pairing: PairingClaimed }
  | { at: 'u2_check'; robot: RobotSummary }
  | { at: 'u2_3_done'; robot: RobotSummary }
  | { at: 'u2_4_check_blocked' };

type Props = { user: User; mine: string[]; close: () => void; done: (id: string) => void; cancel?: AbortSignal };

export function AddFrame({ at, title, step, close, children }: {
  at: string; title: string; step?: number; close: () => void; children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [, light] = useTheme();
  useEffect(() => { heading.current?.focus(); }, [at]);
  return createPortal(<div className={`fh robot-add-overlay${light ? ' light' : ''}`} data-u2-veil>
    <section className="robot-add" role="dialog" aria-labelledby="robot-add-title" data-u2={at}>
      <header className="robot-add-header">
        <h2 id="robot-add-title" tabIndex={-1} ref={heading}>{title}</h2>
        <button type="button" className="btn" onClick={close} data-u2-back>닫기</button>
      </header>
      {step != null && <ol className="robot-add-steps" aria-label="실기 등록 단계">
        {STEPS.map((label, i) => <li key={label} aria-current={i === step ? 'step' : undefined} data-complete={i < step || undefined}>
          <span aria-hidden="true">{i + 1}</span>{label}</li>)}
      </ol>}
      {children}
    </section>
  </div>, document.body);
}

function Installer({ cancel }: { cancel?: AbortSignal }) {
  const { items, fail } = useInstallers(cancel), os = myOs();
  const rows = [...(items ?? [])].sort((a, b) => Number(b.platform === os) - Number(a.platform === os));
  return <section className="robot-add-pane" data-installer>
    <h3>노트북에 연결 프로그램이 없나요?</h3>
    {fail ? <p role="status" data-installer-fail>{fail}</p>
      : !items ? <p role="status">설치 파일을 확인하는 중</p>
      : rows.map((item) => <div className="robot-add-download" key={item.platform} data-os={item.platform} data-mine={item.platform === os || undefined}>
        <div><b>{OS_NAME[item.platform]}{item.platform === os ? ' (이 노트북)' : ''}</b>
          {item.available && item.platform === 'windows' && <small>처음 실행 때 「Windows의 PC 보호」 가 뜨면 「추가 정보 → 실행」</small>}</div>
        {item.available
          ? <a className="btn" href={`/api/v1/robot-installer/${item.platform}`} download={item.filename}>받기 ({(item.size / 1048576).toFixed(1)} MB)</a>
          : <small data-why>{MAKING.has(item.reason) ? '만드는 중 · 잠시 뒤 다시' : WHY[item.reason] ?? '아직 받을 수 없습니다.'}</small>}
      </div>)}
    <ol data-installer-steps>
      <li>받은 파일을 더블클릭해 설치</li><li>랜선을 로봇에 꽂기</li><li>노트북 화면의 6 자리 코드를 오른쪽 칸에 넣기</li>
    </ol>
    <div data-agent-open><a className="btn" href="foothold-robot://open">노트북 연결 프로그램 열기</a></div>
  </section>;
}

function RegistrationFields({ user, name, setName, owner, setOwner, busy, cancel }: {
  user: User; name: string; setName: (v: string) => void; owner: string; setOwner: (v: string) => void; busy: boolean; cancel?: AbortSignal;
}) {
  const [people, setPeople] = useState<ApiUser[]>([]), [ownerError, setOwnerError] = useState('');
  const admin = user.role === 'ORG_ADMIN';
  useEffect(() => {
    if (!admin) return;
    let live = true;
    api.users(cancel).then((rows) => {
      if (live) setPeople(rows.filter((u) => u.role === 'OPERATOR' && !u.locked));
    }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setOwnerError('담당자 목록을 받지 못했습니다.'); });
    return () => { live = false; };
  }, [admin, cancel]);
  return <>
    <label className="fh-field"><span>로봇 이름</span>
      <input className="inp" name="name" value={name} maxLength={100} autoComplete="off" required disabled={busy} onChange={(e) => setName(e.target.value)} />
    </label>
    <div className="robot-add-fields">
      <div className="fh-field"><span>현장</span><Pick label="현장" disabled value="" items={[{ value: '', label: '등록 후 위치 확인' }]} onChange={() => {}} /></div>
      <div className="fh-field"><span>층</span><Pick label="층" disabled value="" items={[{ value: '', label: '등록 후 위치 확인' }]} onChange={() => {}} /></div>
    </div>
    <p className="lv-note">등록할 때는 현장과 층을 저장할 수 없습니다.</p>
    <div className="fh-field"><span>담당자</span>
      {admin
        ? <Pick label="담당자" value={owner} items={[{ value: '', label: '기존 담당 유지 · 새 로봇은 나' }, ...people.map((p) => ({ value: p.id, label: p.display_name }))]} disabled={busy || !people.length} onChange={setOwner} />
        : <b translate="no">{user.name}</b>}
    </div>
    {ownerError && <p className="lv-note" role="status">{ownerError}</p>}
  </>;
}

export function PairFlow({ user, mine, close, done, cancel }: Props) {
  const [state, setState] = useState<At>({ at: 'u2_1_scan' });
  const [code, setCode] = useState(''), [name, setName] = useState(''), [owner, setOwner] = useState('');
  const [scan, setScan] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const claimWanted = useRef(''), working = useRef(false);
  useEffect(() => () => { claimWanted.current = ''; }, []);
  const start = () => { working.current = true; setBusy(true); setMessage(''); };
  const settled = () => { working.current = false; setBusy(false); };

  const claim = async (digits: string) => {
    if (working.current || !/^\d{6}$/.test(digits)) return;
    claimWanted.current = digits;
    setScan(false);
    start();
    try {
      const pairing = await api.claimPairing(digits, cancel);
      if (claimWanted.current !== digits) return;
      setName(`Go2-${pairing.robot_serial.replace(/\D/g, '').slice(-4)}`);
      setState({ at: 'u2_2_confirm', pairing });
    } catch (e) {
      const f = e as ApiFail;
      if (claimWanted.current !== digits || f.code === 'CANCELED') return;
      if (lost(f)) setState({ at: 'u2_4_check_blocked' }); else setMessage(failText(f));
    } finally { settled(); }
  };

  const reset = () => {
    setCode(''); setOwner(''); setMessage(''); setState({ at: 'u2_1_scan' });
  };

  const register = async (e: FormEvent, pairing: PairingClaimed) => {
    e.preventDefault();
    if (working.current || !name.trim()) return;
    start();
    try {
      const robot = await api.confirmPairing(pairing.pairing_id, name.trim(), cancel);
      setState({ at: 'u2_check', robot });
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      if (f.status === 404 && f.code !== 'FLOOR_NOT_FOUND') reset();
      setMessage(failText(f));
    } finally { settled(); }
  };

  const check = async (robot: RobotSummary) => {
    if (working.current) return;
    start();
    try {
      const updated = await api.robot(robot.id, cancel);
      setState({ at: 'u2_check', robot: updated });
    } catch (e) {
      const f = e as ApiFail;
      if (f.code !== 'CANCELED') setMessage(f.message);
    } finally { settled(); }
  };

  const finish = async (robot: RobotSummary) => {
    if (working.current) return;
    start();
    try {
      // Set the owner only after the link check so operators can connect using the new credentials.
      const updated = owner && owner !== robot.owner?.id
        ? await api.saveRobot(robot.id, { owner_user_id: owner }, cancel) : robot;
      setState({ at: 'u2_3_done', robot: updated });
    } catch (e) {
      const f = e as ApiFail;
      if (f.code !== 'CANCELED') setMessage(f.message);
    } finally { settled(); }
  };

  const disconnect = () => {
    if (working.current && state.at !== 'u2_1_scan') return;
    if (state.at === 'u2_check' || state.at === 'u2_3_done') done(state.robot.id);
    else close();
  };

  if (state.at === 'u2_1_scan') return <AddFrame at={state.at} title="실기 로봇 추가" step={0} close={disconnect}>
    <div className="robot-add-columns">
      <section className="robot-add-pane">
        <h3>QR 또는 6 자리 코드로 연결</h3>
        <p>노트북에서 로봇 연결 프로그램을 열고 화면에 표시된 QR 또는 코드를 사용하세요. 코드는 10분 동안 한 번 쓸 수 있습니다.</p>
        {scan ? <Scan found={(digits) => { setCode(digits); void claim(digits); }} close={() => setScan(false)} at="아래에" />
          : <button className="btn" type="button" disabled={busy} onClick={() => setScan(true)}>QR 스캔</button>}
        <form className="fh-form" onSubmit={(e) => { e.preventDefault(); void claim(code); }}>
          <label className="fh-field"><span>6 자리 코드</span>
            <input className="inp mono" data-u2-digits data-pair-code value={code} disabled={busy} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000"
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                claimWanted.current = ''; setMessage(''); setCode(digits);
                if (digits.length === 6) void claim(digits);
              }} />
          </label>
          <button type="submit" className="btn pri" disabled={busy || code.length !== 6}>{busy ? '확인 중…' : '코드 확인'}</button>
        </form>
        {message && <p className="fh-msg" role="alert">{message}</p>}
      </section>
      <Installer cancel={cancel} />
    </div>
  </AddFrame>;

  if (state.at === 'u2_4_check_blocked') return <AddFrame at={state.at} title="로봇 연결 순서 점검" step={0} close={close}>
    <section className="robot-add-pane">
      <h3>서버가 응답하지 않습니다</h3>
      <p>이 컴퓨터의 네트워크 연결을 확인하고 다시 점검하세요.</p>
      <button className="btn pri" type="button" disabled={busy} data-u2-retry onClick={() => void claim(code)}>다시 점검</button>
    </section>
  </AddFrame>;

  if (state.at === 'u2_2_confirm') return <AddFrame at={state.at} title="실기 로봇 추가" step={1} close={disconnect}>
    <div className="robot-add-columns">
      <section className="robot-add-pane">
        <KindIcon kind="real" size={34} />
        <h3>이 로봇이 맞나요?</h3>
        <p>로봇 몸통 아래 기체번호와 같은지 확인하세요.</p>
        <dl data-pair-check><dt>기체번호</dt><dd className="mono" data-pair-serial>{state.pairing.robot_serial}</dd></dl>
      </section>
      <form className="robot-add-pane fh-form" onSubmit={(e) => void register(e, state.pairing)}>
        <RegistrationFields user={user} name={name} setName={setName} owner={owner} setOwner={setOwner} busy={busy} cancel={cancel} />
        {message && <p className="fh-msg" role="alert">{message}</p>}
        <footer className="robot-add-actions">
          <button type="button" className="btn" disabled={busy} onClick={reset}>이전</button>
          <button type="submit" className="btn pri" data-u2-connect disabled={busy || !name.trim()}>{busy ? '등록 중…' : '등록하고 점검'}</button>
        </footer>
      </form>
    </div>
  </AddFrame>;

  const robot = state.robot, online = robot.connection === 'ONLINE', finished = state.at === 'u2_3_done';
  return <AddFrame at={state.at} title="실기 로봇 추가" step={finished ? 3 : 2} close={disconnect}>
    <div className="robot-add-columns">
      <section className="robot-add-pane">
        <KindIcon kind="real" size={34} />
        <h3 data-pair-done={finished || undefined}>{finished ? '실기 등록 완료' : '로봇 연결 순서 점검'}</h3>
        <p translate="no">{robot.name}</p>
        {finished && mine.includes(robot.id) && <p>같은 로봇에 다시 연결했습니다.</p>}
        {!online && <p>노트북 화면에 「연결됨」이 뜨면 다시 점검하거나 로봇 목록에서 연결 상태를 확인하세요.</p>}
      </section>
      <section className="robot-add-pane" data-u2-kv>
        <dl className="robot-add-summary">
          <div><dt>연결 코드</dt><dd>확인됨</dd></div>
          <div><dt>로봇 프로그램</dt><dd>{online ? '연결됨' : '로봇 프로그램 연결 기다리는 중'}</dd></div>
          <div><dt>배터리</dt><dd>{robot.battery?.soc != null ? `${batPct(robot.battery.soc)} %` : '확인 안 됨'}</dd></div>
          <div><dt>담당자</dt><dd>{robot.owner ? <span translate="no">{robot.owner.display_name}</span> : '확인 안 됨'}</dd></div>
        </dl>
        {message && <p className="fh-msg" role="alert">{message}</p>}
        <footer className="robot-add-actions">
          {finished ? <button type="button" className="btn pri" data-u2-mine onClick={() => done(robot.id)}>로봇 보기</button> : <>
            <button type="button" className="btn" disabled={busy} onClick={() => void check(robot)}>다시 점검</button>
            <button type="button" className="btn pri" disabled={busy} data-pair-finish onClick={() => void finish(robot)}>{online ? '완료' : '등록 마치기'}</button>
          </>}
        </footer>
      </section>
    </div>
  </AddFrame>;
}
