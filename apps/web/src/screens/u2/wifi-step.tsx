import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { create } from 'qrcode';
import { api, type ApiFail, type PairingOffered, type PairingOfferStatus, type PairingWifiReason } from '../../api';
import './wifi.css';
import { ConnectArt, QrPane, ShowPane } from '../phone-offer';

export const FAIL: Record<PairingWifiReason, string> = {
  NETWORK_NOT_FOUND: '망을 찾지 못했습니다. 로봇을 공유기 가까이 옮겨 다시 시도하세요.',
  AUTH_FAILED: '비밀번호가 맞지 않습니다. 비밀번호를 확인하고 새 QR을 만드세요.',
  TIMEOUT: '연결 시간이 지났습니다. 공유기 가까이에서 새 QR을 만드세요.',
  SERVER_UNREACHABLE: '서버에 닿지 않습니다. 현장 망의 인터넷 연결을 확인하세요.',
  QR_EXPIRED: 'QR 시간이 지났습니다. 새 QR을 만드세요.',
  QR_REUSED: '이미 사용한 QR입니다. 새 QR을 만드세요.',
  QR_INVALID: '이 QR을 읽을 수 없습니다. 앱에서 새 QR을 만드세요.',
  WIFI_TOOL_FAILED: '로봇이 망 설정을 읽지 못해 옮기지 않았습니다. 로봇을 다시 켠 뒤 새 QR 을 만드세요.',
};
const UNKNOWN = 'QR 연결을 마치지 못했습니다. 새 QR을 만드세요.';
const POLL_MS = 1000;
const ROBOT_ART = `${import.meta.env.BASE_URL}art/pair/go2_app.webp`;

export function qrGraphic(value: string) {
  const { modules } = create(value, { errorCorrectionLevel: 'M' });
  const path = [];
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (modules.get(y, x)) path.push(`M${x + 4} ${y + 4}h1v1h-1z`);
    }
  }
  return { size: modules.size + 8, path: path.join('') };
}

function setupGraphic({ setup }: PairingOffered, ssid: string, psk: string, moving: boolean) {
  if (!setup || setup.v !== 1 || setup.scheme !== 'foothold-setup:'
    || setup.ssid !== ssid || !/^[\w-]{24}$/.test(setup.code)
    || (setup.wifi_only === true) !== moving) return null;
  return setupQr(setup.code, setup.ssid, psk, setup.wifi_only === true);
}

/** 설치 QR 한 장(계약 PairingSetupQr): foothold-setup: + base64url(JSON {v, server, code, ssid, psk}). 짝 맺기 세션에서 상대가 봉해 보낸 code · psk 로도 같은 그림 */
export function setupQr(code: string, ssid: string, psk: string, wifiOnly = false) {
  const payload = { v: 1, server: window.location.origin, code, ssid, psk, ...(wifiOnly ? { wifi_only: true } : {}) };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const data = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return qrGraphic('foothold-setup:' + data);
}

type Graphic = ReturnType<typeof qrGraphic>;
type View =
  | { phase: 'form' | 'issuing' }
  | { phase: 'waiting' | 'switching' | 'joined'; ssid: string; expires: number; art: Graphic | null }
  | { phase: 'failed'; message: string }
  | { phase: 'unsupported' }
  | { phase: 'done'; ssid: string };

type Props = {
  cancel?: AbortSignal;
  robotId?: string;
  phone?: boolean;
  skip?: () => void;
  finish?: () => void;
  linked?: (status: PairingOfferStatus, signal: AbortSignal, ssid: string) => void | Promise<void>;
  /** 폰 4 판 등록 화면 「순서」 줄이 지금 단계를 알도록(form · issuing · waiting …) */
  onPhase?: (phase: View['phase']) => void;
  /** 폰 5 판 두 판(mai 14:08 1번 · 승인 모바일 판 show): QR 을 기다리는 동안 6 자리 칸(로봇이 말해 주는 코드)도 같은 화면에 */
  claim?: (code: string) => Promise<string>;
};

export function WifiStep({ cancel, robotId, phone, skip, finish, linked, onPhase, claim }: Props) {
  const [view, setView] = useState<View>({ phase: 'form' });
  const phaseOut = useRef(onPhase);
  phaseOut.current = onPhase;
  useEffect(() => { phaseOut.current?.(view.phase); }, [view.phase]);
  const [wired, setWired] = useState(false), [show, setShow] = useState(false);
  const [invalid, setInvalid] = useState<'ssid' | 'psk' | null>(null), [clock, setClock] = useState(Date.now);
  const fieldId = useId();
  const current = useRef<AbortController>();
  const onLinked = useRef(linked);
  onLinked.current = linked;
  useEffect(() => {
    const abort = () => current.current?.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    return () => { abort(); cancel?.removeEventListener('abort', abort); };
  }, [cancel]);

  const expires = 'expires' in view ? view.expires : null;
  const remaining = expires == null ? 0 : Math.max(0, Math.ceil((expires - clock) / 1000));
  useEffect(() => {
    if (expires == null) return;
    const timer = setInterval(() => setClock(Date.now()), POLL_MS);
    return () => clearInterval(timer);
  }, [expires]);

  const issue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (current.current || cancel?.aborted) return;
    if (wired && skip) { skip(); return; }
    const data = new FormData(event.currentTarget);
    const ssid = String(data.get('ssid') ?? '');
    let psk = String(data.get('wifi-password') ?? '');
    if (ssid.startsWith('-') || /[\u0000-\u001f\u007f]/.test(ssid) || !ssid.length || new TextEncoder().encode(ssid).length > 32) {
      setInvalid('ssid'); return;
    }
    if (!/^[\x20-\x7e]{8,63}$/.test(psk) && !/^[0-9a-fA-F]{64}$/.test(psk)) {
      setInvalid('psk'); return;
    }
    // 입력 칸을 비우고, 서버 응답을 기다리는 동안의 지역 변수만 비밀번호를 가진다.
    event.currentTarget.reset();
    data.delete('wifi-password');
    setShow(false);
    const op = new AbortController(), { signal } = op;
    current.current = op;
    setView({ phase: 'issuing' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    signal.addEventListener('abort', () => { clearTimeout(timer); psk = ''; }, { once: true });
    const fail = (message: string) => {
      setView({ phase: 'failed', message });
      op.abort();
    };
    try {
      const offer = await api.newPairingOffer(signal, { network: { ssid }, ...(robotId && { robot_id: robotId }) });
      if (signal.aborted) return;
      if (!offer.setup) {
        setView({ phase: 'unsupported' });
        op.abort();
        return;
      }
      const art = setupGraphic(offer, ssid, psk, !!robotId);
      psk = '';
      if (!art) { fail(FAIL.QR_INVALID); return; }
      const deadline = Date.parse(offer.expires_at);
      if (!Number.isFinite(deadline) || deadline <= Date.now()) { fail(FAIL.QR_EXPIRED); return; }
      setClock(Date.now());
      setView({ phase: 'waiting', art, ssid, expires: deadline });
      let lastResponse = Date.now(), phase: 'waiting' | 'switching' | 'joined' = 'waiting';
      const poll = async () => {
        try {
          const state = await api.pairingOffer(offer.offer_id, signal);
          if (signal.aborted) return;
          lastResponse = Date.now();
          if (state.wifi_stage === 'RETURNED' || state.state === 'FAILED' || state.state === 'EXPIRED') {
            fail((state.wifi_reason && FAIL[state.wifi_reason]) || (state.state === 'EXPIRED' ? FAIL.QR_EXPIRED : UNKNOWN));
            return;
          }
          if (robotId && state.wifi_only === true && state.state === 'PAIRED') {
            setView({ phase: 'done', ssid });
            op.abort();
            return;
          }
          const read = state.state === 'READ' && !!state.pairing_id && !!state.robot_serial;
          if (!robotId && (read || (state.state === 'PAIRED' && state.robot_id)) && onLinked.current) {
            setView({ phase: 'joined', ssid, expires: deadline, art: null });
            try { await onLinked.current(state, signal, ssid); }
            catch { if (!signal.aborted) fail(UNKNOWN); }
            return;
          }
          if (Date.now() >= deadline) { fail(FAIL.QR_EXPIRED); return; }
          const next = state.wifi_stage === 'SWITCHING' ? 'switching' : state.wifi_stage === 'JOINED' ? 'joined' : phase;
          if (next !== phase) {
            phase = next;
            setView({ phase, ssid, expires: deadline, art: null });
          }
        } catch (error) {
          if (signal.aborted) return;
          const status = (error as ApiFail).status;
          if (status || Date.now() >= deadline || Date.now() - lastResponse >= 10_000) {
            fail(Date.now() >= deadline ? FAIL.QR_EXPIRED : status ? UNKNOWN : FAIL.SERVER_UNREACHABLE);
            return;
          }
        }
        if (!signal.aborted) timer = setTimeout(() => void poll(), POLL_MS);
      };
      timer = setTimeout(() => void poll(), POLL_MS);
    } catch (error) {
      if (signal.aborted) return;
      const status = (error as ApiFail).status;
      fail(robotId && status === 404 ? '이 로봇을 찾을 수 없습니다. 로봇 목록을 다시 확인하세요.'
        : status === 0 ? FAIL.SERVER_UNREACHABLE : 'QR을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.');
    } finally {
      psk = '';
    }
  };

  const reset = () => {
    current.current?.abort();
    current.current = undefined;
    setInvalid(null);
    setView({ phase: 'form' });
  };
  const art = view.phase === 'waiting' && remaining ? view.art : null;
  // 폰 5 판(claim 을 받은 폰 등록): QR 을 기다리는 동안 = 승인 모바일 판 show 두 판(코드 없는 등록 QR 과 같은 QrPane · ShowPane · 같은 6 자리)
  if (phone && claim && art && view.phase === 'waiting') return <>
    <QrPane art={art} label="로봇 연결 QR" left={`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} 남음 · 한 번만 씀 · QR에 현장 Wi-Fi를 담았습니다`} />
    <ShowPane ssid={view.ssid} live status="인식 기다리는 중" detail="읽히면 다음으로" claim={claim} />
  </>;
  return <>
    {(!robotId || art) && <section className="addf-card addf-qr wifi-qr">
      {art ? <>
        <svg className="addf-qr-code" role="img" aria-label="로봇 연결 QR" data-wifi-qr viewBox={`0 0 ${art.size} ${art.size}`} shapeRendering="crispEdges">
          <rect width={art.size} height={art.size} fill="white" /><path d={art.path} fill="#1f2421" />
        </svg>
        <p className="addf-small" data-u2-left>{`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} 남음 · 한 번만 씀`}</p>
        <p className="addf-small">QR에 현장 Wi-Fi를 담았습니다.</p>
      </> : <>
        <svg className="wifi-placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h3v3h3v3h-6v-3m6-6v3m-9 6v-9H3m9-9v6m3 3h3" />
        </svg>
        {view.phase === 'form' && <><h3>로봇 연결 QR</h3><p>만든 뒤 로봇 얼굴 카메라에 비추세요.</p></>}
      </>}
    </section>}
    <section className="addf-card wifi-form" data-wifi-phase={view.phase}>
      {view.phase === 'form' ? <>
        {!robotId && <h3>현장 Wi-Fi</h3>}
        <form noValidate onSubmit={(event) => void issue(event)}>
          <fieldset className="wifi-fields" disabled={wired} onChange={() => setInvalid(null)}>
            <div className="addf-field"><label className="addf-lab" htmlFor={fieldId + '-ssid'}>망 이름</label>
              <span className="wifi-input wifi-ssid">
                <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.86a10 10 0 0 1 14 0M8.5 16.43a5 5 0 0 1 7 0" /></svg>
                <input className="addf-inp" id={fieldId + '-ssid'} name="ssid" data-wifi-ssid autoComplete="off" autoCapitalize="none" spellCheck={false}
                  aria-invalid={invalid === 'ssid' || undefined} aria-describedby={invalid === 'ssid' ? fieldId + '-error' : undefined} required />
              </span>
            </div>
            <div className="addf-field"><label className="addf-lab" htmlFor={fieldId + '-psk'}>비밀번호</label>
              <span className="wifi-input"><input className="addf-inp" id={fieldId + '-psk'} type={show ? 'text' : 'password'} name="wifi-password"
                data-wifi-psk autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={64}
                aria-invalid={invalid === 'psk' || undefined} aria-describedby={invalid === 'psk' ? fieldId + '-error' : undefined} required />
                <button type="button" className="wifi-eye" aria-label="비밀번호 보기" aria-pressed={show} onClick={() => setShow(!show)}>
                  <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6Z" /><circle cx="12" cy="12" r="2.5" />{show && <path d="m4 4 16 16" />}</svg>
                </button>
              </span>
            </div>
          </fieldset>
          {skip && <label className="wifi-skip"><input type="checkbox" data-wifi-skip checked={wired} onChange={(event) => {
            setWired(event.currentTarget.checked); setInvalid(null); setShow(false);
          }} />Wi-Fi 없이 (유선 · 이미 연결)</label>}
          {invalid && <p className="wifi-notice" id={fieldId + '-error'} role="alert">{invalid === 'ssid' ? '망 이름을 확인하세요.'
            : '비밀번호는 8~63자의 영문·숫자·기호 또는 64자의 16진수로 입력하세요.'}</p>}
          <button className="addf-pri wifi-primary" type="submit" data-wifi-make>QR 만들기</button>
        </form>
        {!phone && !robotId && !wired && <p>폰 화면을 쓰려면 폰 앱에서 로봇 연결을 여세요.</p>}
      </> : view.phase === 'issuing' ? <p className="wifi-notice" role="status">QR 을 만드는 중</p>
        : view.phase === 'unsupported' ? <>
          <div className="wifi-fallback">
            {!phone && !robotId && <h3>현장 Wi-Fi</h3>}
            <p className="wifi-notice" role="alert">{skip
              ? '이 서버는 아직 Wi-Fi QR 을 받지 않습니다. 유선 · 이미 연결로 만드세요'
              : '이 서버는 아직 Wi-Fi QR 을 받지 않습니다.'}</p>
            <button className="addf-pri wifi-primary" type="button" onClick={() => {
              setWired(!!skip);
              reset();
            }}>{skip ? '유선 · 이미 연결 선택' : '새 QR'}</button>
          </div>
        </>
        : view.phase === 'failed' ? <>
          <p className="wifi-notice" role="alert">{view.message}</p>
          <button className="addf-pri wifi-primary" type="button" onClick={reset}>새 QR</button>
        </> : view.phase === 'done' ? <>
          <h3 role="status">옮김 끝</h3>
          <p>로봇과 서버의 연결을 확인했습니다.</p>
          <p translate="no">{view.ssid}</p>
          <button className="addf-pri wifi-primary" type="button" onClick={finish}>확인</button>
        </> : <>
          <h3>{art ? '로봇 얼굴 카메라에 비추기' : view.phase === 'switching' ? 'Wi-Fi를 옮기는 중' : '현장 Wi-Fi'}</h3>
          {'ssid' in view && (phone && art ? <div className="wifi-phone-guide">
            <img src={ROBOT_ART} alt="" />
            <div><strong translate="no">{view.ssid}</strong><p>QR이 카메라를 향하도록 폰을 들어 주세요.</p></div>
            <div className="p5-field" data-p5-ssid><span translate="no">{view.ssid}</span></div>
            <div className="p5-cam" data-p5-code-art><ConnectArt /></div>
          </div> : <dl className="wifi-network"><dt>망 이름</dt><dd translate="no">{view.ssid}</dd></dl>)}
          <p className="wifi-notice" role="status">{remaining > 0 && view.phase !== 'joined' && <i className="wifi-spin" aria-hidden="true" />}{view.phase === 'joined' ? '현장 Wi-Fi에 연결했습니다.'
            : view.phase === 'switching' ? '로봇과 서버가 다시 연결되기를 기다리는 중'
              : remaining ? '로봇이 QR을 읽기를 기다리는 중' : FAIL.QR_EXPIRED}</p>
        </>}
    </section>
  </>;
}
