import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'qrcode';
import type { PairingClaimed, PairingOffered } from '../../../contracts/ts';
import { api, ApiFail } from '../api';
import { useTheme } from '../theme';

const RETRY_MS = 1000;
const READ_WAIT_MS = 30000;
const NETWORK_WAIT_MS = 10000;
type Stage = 'start' | 'waiting' | 'network' | 'check' | 'expired' | 'failed';
const ROBOT_CHECKS = ['foothold-robot', '걷기 정책', '몸통', '센서', '배터리 · 관절'];

function Checks({ checks }: { checks: { label: string; value: string; state?: 'ok' | 'bad' }[] }) {
  return <dl className="offer-checks">{checks.map(({ label, value, state }) => <div key={label} data-st={state}>
    <dt><span aria-hidden="true">{state === 'ok' ? '✓' : state === 'bad' ? '!' : '○'}</span>{label}</dt><dd>{value}</dd>
  </div>)}</dl>;
}

function qr(code: string) {
  const { modules } = create(`foothold-offer:${code}`, { errorCorrectionLevel: 'M' });
  const path = [];
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (modules.get(y, x)) path.push(`M${x + 4} ${y + 4}h1v1h-1z`);
    }
  }
  return { size: modules.size + 8, path: path.join('') };
}

export function PhonePairOffer({ close, legacy, ready, cancel }: {
  close: () => void; legacy: () => void; ready: (claim: PairingClaimed) => void; cancel?: AbortSignal;
}) {
  const light = useTheme()[1];
  const [generation, setGeneration] = useState(0);
  const [offer, setOffer] = useState<PairingOffered | null>(null);
  const [phase, setStage] = useState<Stage>('start');
  const [elapsed, setElapsed] = useState(false);
  const [message, setMessage] = useState('');
  const [clock, setClock] = useState(Date.now);
  const notify = useRef(ready);
  notify.current = ready;
  const code = offer?.code;
  const graphic = useMemo(() => code && /^[\w-]{24}$/.test(code) ? qr(code) : null, [code]);
  const remaining = offer ? Math.max(0, Math.ceil((Date.parse(offer.expires_at) - clock) / 1000)) : 0;
  const stage = phase === 'waiting' && remaining === 0 ? 'expired' : phase;
  const retry = () => {
    setOffer(null); setStage('start'); setElapsed(false); setMessage(''); setGeneration((n) => n + 1);
  };

  useEffect(() => {
    const op = new AbortController();
    const abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    if (cancel?.aborted) abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let reminder: ReturnType<typeof setTimeout> | undefined;
    const tick = setInterval(() => setClock(Date.now()), RETRY_MS);
    const watch = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => {
        if (!op.signal.aborted) setStage(navigator.onLine ? 'check' : 'network');
      }, NETWORK_WAIT_MS);
    };

    async function poll(id: string) {
      if (op.signal.aborted) return;
      try {
        const result = await api.pairingOffer(id, op.signal);
        if (op.signal.aborted) return;
        clearTimeout(deadline);
        if (result.state === 'READ' && result.pairing_id && result.robot_serial) {
          notify.current({ pairing_id: result.pairing_id, robot_serial: result.robot_serial, expires_at: result.expires_at });
          return;
        }
        if (result.state !== 'WAITING') {
          setStage(result.state === 'EXPIRED' ? 'expired' : 'failed');
          return;
        }
        watch();
        setStage('waiting');
      } catch (error) {
        if (op.signal.aborted) return;
        if (error instanceof ApiFail && error.status !== 0) {
          clearTimeout(deadline); setMessage(error.message); setStage('failed'); return;
        }
      }
      timer = setTimeout(() => void poll(id), RETRY_MS);
    }

    async function issue() {
      try {
        const result = await api.newPairingOffer(op.signal);
        if (op.signal.aborted) return;
        watch();
        setClock(Date.now()); setOffer(result); setStage('waiting');
        reminder = setTimeout(() => { if (!op.signal.aborted) setElapsed(true); }, READ_WAIT_MS);
        timer = setTimeout(() => void poll(result.offer_id), RETRY_MS);
      } catch (error) {
        if (op.signal.aborted) return;
        if (!(error instanceof ApiFail && error.status === 0)) {
          clearTimeout(deadline);
          setMessage(error instanceof Error ? error.message : 'QR 발급 응답을 확인하지 못했습니다.');
          setStage('failed');
        }
      }
    }

    watch();
    void issue();
    return () => { abort(); clearTimeout(timer); clearTimeout(deadline); clearTimeout(reminder); clearInterval(tick); cancel?.removeEventListener('abort', abort); };
  }, [generation, cancel]);

  const waiting = stage === 'waiting' && graphic;
  return <section className={`proto pv u2 u2-offer${light ? ' light' : ''}`} aria-label="로봇 연결" data-pair={stage}>
    <div className={stage === 'check' ? 'bgmap' : 'bgcam'} />
    <div className={stage === 'check' ? 'g top' : 'g dk top'}><button className="bk" type="button" aria-label="닫기" onClick={close}>‹</button><b>{stage === 'check' ? '순서 점검' : '로봇 연결'}</b>{stage !== 'check' && <><span className="u2-offer-progress" aria-hidden="true"><i /><i /><i /></span><span>1 / 3</span></>}</div>
    <div className="u2-offer-grid">
      <div className="g u2-offer-code">
        {waiting && <><svg role="img" aria-label="로봇 연결 QR" viewBox={`0 0 ${waiting.size} ${waiting.size}`} shapeRendering="crispEdges">
          <rect width={waiting.size} height={waiting.size} fill="white" /><path d={waiting.path} fill="black" />
        </svg><strong>{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')} 후 만료 · 1회용</strong><small>Wi-Fi 비밀번호가 담겨 있지 않습니다.</small></>}
        {stage === 'start' && <p role="status">연결 QR을 받는 중…</p>}
        {stage === 'expired' && <p role="status">연결 QR이 만료됐습니다.</p>}
        {stage === 'failed' && <p role="alert">{message || '이 QR의 연결이 끝났습니다.'}</p>}
        {(stage === 'network' || stage === 'check') && <><div className="offer-warning"><span aria-hidden="true">!</span><div>
          <h2>{stage === 'network' ? '폰의 네트워크 연결을 확인하세요' : '서버가 응답하지 않습니다'}</h2>
          <p>{stage === 'network' ? '폰의 Wi-Fi 설정에서 로그인 안내를 확인하거나 핫스팟으로 바꿔 주세요.' : '현장 공유기의 인터넷 연결을 확인하세요. 그동안 앱으로 조종할 수 없습니다.'}</p>
        </div></div></>}
        {stage === 'network' && <Checks checks={[{ label: '폰 네트워크', value: '연결 없음', state: 'bad' }, { label: 'Wi-Fi 로그인', value: '확인 못 함' }, { label: '서버', value: '확인 못 함' }]} />}
        {(stage === 'expired' || stage === 'failed' || stage === 'network' || stage === 'check') && <button type="button" className="btn pri" onClick={retry}>{stage === 'network' || stage === 'check' ? '다시 점검' : '새 QR 받기'}</button>}
      </div>
      {stage === 'check' ? <div className="g u2-offer-steps">
        <Checks checks={[{ label: 'Wi-Fi (Jetson)', value: '확인 못 함' }, { label: '서버', value: '응답 없음', state: 'bad' },
          ...ROBOT_CHECKS.map(label => ({ label, value: '확인 못 함' }))]} />
      </div> : stage === 'network' ? null : waiting && elapsed ? <section className="g dk u2-offer-reminder" role="dialog" aria-label="연결 QR 읽기 안내">
        <h2>QR을 30초 동안 읽지 못했습니다</h2>
        <ol><li>폰을 로봇 머리 앞 30 cm에 똑바로 대 주세요.</li><li>폰 화면 밝기를 최대로 올려 주세요.</li><li>로봇이 연결 대기인지 확인해 주세요.</li></ol>
        <div><button type="button" className="btn pri" onClick={retry}>새 QR 받기</button><button type="button" className="btn" onClick={() => setElapsed(false)}>계속 기다리기</button></div>
      </section> : <div className="g dk u2-offer-steps">
        <h2><i>1</i> 현장 Wi-Fi 고르기</h2><p className="offer-wifi">폰의 Wi-Fi 설정에서 현장망을 고르세요.</p>
        <h2><i>2</i> 폰 화면을 로봇 얼굴 카메라에 비추기</h2>
        <div className="offer-how">
          <span className="offer-phone" aria-hidden="true">▦</span><span className="offer-beam" aria-hidden="true"><b>약 30 cm</b></span>
          <img src="/proto-assets/assets/real/go2_34_tight.png" alt="" />
          {waiting && <span role="status"><b>인식 기다리는 중</b><small>읽히면 다음으로</small></span>}
        </div>
        <button type="button" className="btn" onClick={legacy}>노트북에서 받은 6자리 코드 입력</button>
      </div>}
    </div>
  </section>;
}
