/** 폰 로봇 연결 첫 단계 = 시안 u2_1 · u14_1 · u2_4 · u2_5 (proto/screens/u2_1_scan.html · u14_1_qr_fail.html · u2_4_check_blocked.html · u2_5_net_blocked.html).
 *  마크업은 시안 body 를 옮긴 것(태그 · class · 순서 · 인라인 style 그대로), 단추 div 는 button. 앱 머리줄은 이 화면에서 숨긴다(u2.app.css).
 *  Wi-Fi 설정은 입력 기기에서 직접 QR 로 조립한다. Wi-Fi 없이 연결할 때는 기존 QR 과 6 자리 흐름을 쓴다.
 *  30 초 안내(u14_1) = 오른쪽 칸 자리를 바꾼다. 서버 무응답 10 초 = u2_4 꼴(폰은 연결 표시 · 서버 응답 없음), 폰 오프라인 = u2_5 꼴 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PairingClaimed, RobotSummary } from '../../../contracts/ts';
import { api, ApiFail, type PairingOffered } from '../api';
import { useTheme } from '../theme';
import { BACK, CheckScreen, Chk, Steps, type ChkRow } from './phonepair';
import { qrGraphic, WifiStep } from './u2/wifi-step';
import './phone-offer.css';
import { PHONE_V4 } from '../menu';
import { RegBlocked, RegFrame } from './phonev4reg';

const RETRY_MS = 1000;
/** 음성 안내 한 줄(W101 · 팀장 11/30 18:59): 로봇이 이 말을 들으면 QR 읽기 대기로 간다 */
export const VOICE_SHORT = '로봇이 QR 을 기다리지 않으면 「Hey Foothold, QR 등록」 이라고 말하세요.';
/** 6 자리 칸 위 글(W113 · 팀장 22:38) · PC 실기 로봇 추가도 같은 글 */
export const CODE_LAB = '로봇이 못 읽으면: 로봇이 말해 주는 6 자리를 여기에';
const READ_WAIT_MS = 30000;
const NETWORK_WAIT_MS = 10000;
type Stage = 'start' | 'waiting' | 'network' | 'check' | 'expired' | 'failed';
/** 등록 QR 그림(foothold-offer:<코드>) · PC 등록 화면 · 폰이 받은 QR 도 같이 쓴다 */
export function qr(code: string) {
  return qrGraphic(`foothold-offer:${code}`);
}

const Ic = ({ s, children, style }: { s: number; children: JSX.Element; style?: React.CSSProperties }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px`, ...style }} aria-hidden="true">{children}</svg>;
const WIFI = <path d="M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.859a10 10 0 0 1 14 0M8.5 16.429a5 5 0 0 1 7 0" />;

/** 시안 .digits · 로봇이 말해 주는 6 자리. 칸 위 투명 input 하나로 받는다(키보드 · 붙여넣기 · 자동 채움) */
/** 여섯째 자리가 차면 claim 한 번(W113 후속 · mai 23:07): 채운 여섯 칸을 그대로 둔 채 기다리고, 실패면 칸 아래 까닭 한 줄 · 칸 비우고 첫 칸 초점. 옛 카드로 넘기지 않는다 */
export function Digits({ claim }: { claim: (code: string) => Promise<string> }) {
  const [v, setV] = useState(''), [busy, setBusy] = useState(false), [why, setWhy] = useState('');
  const box = useRef<HTMLInputElement>(null);
  const send = async (c: string) => {
    setBusy(true); setWhy('');
    const fail = await claim(c);
    if (!fail) return;   // 성공 = 다음 단계로 바뀌어 이 칸은 사라짐
    setBusy(false); setWhy(fail); setV('');
    setTimeout(() => box.current?.focus(), 0);
  };
  return <div className="u2-code-entry">
    <div className="lab" style={{ marginTop: 0 }} id="u2-digits-lab">{CODE_LAB}</div>
    <div className="u2-code-box">
      <div className="digits" aria-hidden="true">{[0, 1, 2, 3, 4, 5].map((i) => <span key={i} style={{ display: 'contents' }}>{i === 3 && <i />}<b className={i === v.length ? 'cur' : undefined}>{v[i] ?? ''}</b></span>)}</div>
      <input ref={box} className="u2-digits-in" aria-labelledby="u2-digits-lab" aria-describedby={why ? 'u2-digits-why' : undefined} aria-invalid={!!why || undefined}
        inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={v} readOnly={busy} data-pair-digits
        onChange={(e) => { const c = e.target.value.replace(/\D/g, '').slice(0, 6); setV(c); setWhy(''); if (c.length === 6) void send(c); }} />
    </div>
    {why && <p className="u2-code-why" id="u2-digits-why" role="alert" data-pair-digits-why>{why}</p>}
  </div>;
}

/** 2 번 그림 = 승인 시안 proposal-1130/img/s12_connect.html svg.s (팀장 11/30 22:53 「ok」 · W175). 값 · 순서 그대로, SVG id 는 화면마다 고유하게 둔다.
 *  로봇 = 앱 로봇 탭 조명으로 그린 glb 그림(s12_go2_app.png → public/art/pair/go2_app.webp). 눈 점 129.1,22.7 = URDF 앞 카메라를 그 그림에 투영한 자리.
 *  폰이 12 다가간 뒤 빛줄이 QR 위(30)에서 아래(54)로 · 3 초 반복. 움직임 줄이기면 멈춘 한 장(1.9 초 = 빛줄이 QR 가운데) */
const PAIR_ROBOT = `${import.meta.env.BASE_URL}art/pair/go2_app.webp`;
const T3 = { dur: '3s', repeatCount: 'indefinite' } as const;
export function ConnectArt({ still = false }: { still?: boolean }) {
  const id = useId();
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const m = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null, s = ref.current;
    const set = () => { if (!s) return; if (still || m?.matches) { s.pauseAnimations?.(); s.setCurrentTime?.(1.9); } else s.unpauseAnimations?.(); };
    set(); m?.addEventListener?.('change', set);
    return () => m?.removeEventListener?.('change', set);
  }, [still]);
  return <svg ref={ref} className="s" viewBox="0 0 236 98" aria-hidden="true" data-pair-art><defs>
    <radialGradient id={`u2c-${id}-bgv`} cx=".62" cy=".5" r=".7"><stop className="u2c-bg0" offset="0" stopColor="#1d2630" /><stop className="u2c-bg1" offset="1" stopColor="#161b21" /></radialGradient>
    <linearGradient id={`u2c-${id}-fan`} gradientUnits="userSpaceOnUse" x1="134" y1="0" x2="30" y2="0"><stop className="u2c-f" offset="0" stopColor="#5fe0b6" stopOpacity=".5" /><stop className="u2c-f" offset=".6" stopColor="#5fe0b6" stopOpacity=".16" /><stop className="u2c-f" offset="1" stopColor="#5fe0b6" stopOpacity=".04" /></linearGradient>
    <linearGradient id={`u2c-${id}-beam`} gradientUnits="userSpaceOnUse" x1="134" y1="0" x2="30" y2="0"><stop className="u2c-b0" offset="0" stopColor="#c8fff0" stopOpacity=".9" /><stop className="u2c-b1" offset=".75" stopColor="#7ff0c8" stopOpacity=".45" /><stop className="u2c-b1" offset="1" stopColor="#7ff0c8" stopOpacity=".1" /></linearGradient>
    <filter id={`u2c-${id}-soft`} x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="2.4" /></filter>
    <filter id={`u2c-${id}-soft2`} x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="1.1" /></filter>
    <filter id={`u2c-${id}-gl`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6" /></filter></defs>
    <rect width="236" height="98" fill={`url(#u2c-${id}-bgv)`} />
    <image href={PAIR_ROBOT} x="126" y="12.25" width="101" height="73.5" />
    <g data-art-phone><animateTransform attributeName="transform" type="translate" values="0 0;12 0;12 0;0 0" keyTimes="0;.3;.92;1" {...T3} />
      <rect x="8" y="25" width="48" height="34" rx="6" fill="#0b0d10" stroke="#5a6472" strokeWidth="1.5" />
      <rect x="20" y="30" width="24" height="24" fill="#fff" />
      <path fill="#111" d="M21 31h7v7h-7zM36 31h7v7h-7zM21 46h7v7h-7zM31 40h3v3h-3zM37 44h3v3h-3zM33 48h3v3h-3zM40 50h3v3h-3z" />
      <path fill="#fff" d="M23 33h3v3h-3zM38 33h3v3h-3zM23 48h3v3h-3z" /></g>
    <g opacity="0"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="0;.3;.36;.92;1" {...T3} />
      <polygon data-art-fan points="129.1,22.7 30,24 30,60" fill={`url(#u2c-${id}-fan)`} filter={`url(#u2c-${id}-soft)`} />
      <polygon points="129.1,22.7 30,27 30,33" fill={`url(#u2c-${id}-beam)`} filter={`url(#u2c-${id}-soft2)`}><animate attributeName="points" values="129.1,22.7 30,27 30,33;129.1,22.7 30,27 30,33;129.1,22.7 30,51 30,57;129.1,22.7 30,51 30,57" keyTimes="0;.36;.92;1" {...T3} /></polygon>
      <rect className="u2c-glow" x="31" y="28.5" width="26" height="3" fill="#5fe0b6" opacity=".55" filter={`url(#u2c-${id}-gl)`}><animate attributeName="y" values="28.5;28.5;52.5;52.5" keyTimes="0;.36;.92;1" {...T3} /></rect>
      <line data-art-scan x1="32" x2="56" y1="30" y2="30" stroke="#c8fff0" strokeWidth="1" opacity=".9"><animate attributeName="y1" values="30;30;54;54" keyTimes="0;.36;.92;1" {...T3} /><animate attributeName="y2" values="30;30;54;54" keyTimes="0;.36;.92;1" {...T3} /></line>
    </g>
    <circle className="u2c-glow" cx="129.1" cy="22.7" r="4.5" fill="#5fe0b6" opacity=".3" filter={`url(#u2c-${id}-gl)`} /><circle data-art-eye cx="129.1" cy="22.7" r="1.4" fill="#d6fff2" />
  </svg>;
}

function ConnectHint({ status, detail, still }: { status?: string; detail?: string; still?: boolean }) {
  return <div className="howto u2-connect-art">
    <ConnectArt still={still} />
    {status && <div className="wait" role="status">
      <span className="u2-spin u2-connect-spinner" aria-hidden="true" />
      <span>{status}{detail && <small>{detail}</small>}</span>
    </div>}
  </div>;
}

/** 시안 u2_1 오른쪽 칸(폰 → 로봇 그림 · 6 자리) */
function Howto({ waiting, claim }: { waiting: boolean; claim: (code: string) => Promise<string> }) {
  return <div className="g dk u2-howto" data-pair-steps-card style={{ left: '428px', right: '12px', top: '68px', bottom: '12px', padding: '16px 18px', borderRadius: '22px' }}>
    <div className="stp u2-connect-step"><i>2</i>폰 화면을 로봇 얼굴 카메라에 비추기</div>
    <ConnectHint status={waiting ? '인식 기다리는 중' : undefined} detail="읽히면 다음으로" />
    <p className="u2-voice" data-u2-voice>{VOICE_SHORT}</p>
    <Digits claim={claim} />
  </div>;
}

/** 5 판 등록 2 단계 = 승인 모바일 판 show(sian-1202/wifi-phone index-v4 · 팀장 12/02 14:52 확인 · 12/03 13:30 5 · 8번 「QR 크게 · 승인 시안 그대로」).
 *  왼쪽 = 흰 유리 판 가운데 큰 QR · 남은 시간, 오른쪽 = ① 현장 Wi-Fi · ② 비추기 그림(ConnectArt) + 기다림 글 · 6 자리. PC 실기 로봇 추가(link-flow)와 같은 칸 · 같은 글 */
export function QrPane({ art, label, left, children }: { art: { size: number; path: string } | null; label: string; left?: string; children?: ReactNode }) {
  return <div className="p5-pane p5-qrpane u2-qr" data-p5-qr>
    {art && <><div className="p5-qr"><svg className="u2-qr-code" role="img" aria-label={label} viewBox={`0 0 ${art.size} ${art.size}`} shapeRendering="crispEdges">
      <rect width={art.size} height={art.size} fill="white" /><path d={art.path} fill="#1f2421" /></svg></div>
      {left && <p className="p5-qrt" data-u2-left>{left}</p>}</>}
    {children}
  </div>;
}
export const NO_WIFI = 'Wi-Fi 없이 (유선 · 이미 연결)';
export function ShowPane({ ssid, status, detail, live, claim, head }: { ssid?: string | null; status: string; detail?: string; live: boolean; claim?: (code: string) => Promise<string>; head?: string }) {
  return <div className="p5-pane p5-showpane" data-pair-steps-card>
    {head && <div className="p5-panehead">{head}</div>}
    {ssid !== undefined && <><div className="p5-stp"><i>1</i>현장 Wi-Fi</div>
      <div className="p5-field"><Ic s={17}>{WIFI}</Ic><span translate="no">{ssid ?? NO_WIFI}</span></div></>}
    <div className={`p5-stp${ssid !== undefined ? ' p5-stp2' : ''}`}><i>{ssid !== undefined ? 2 : 1}</i>폰 화면을 로봇 얼굴 카메라에 비추기</div>
    {/* 승인 시안 sian-1202 show: 「인식 기다리는 중」 은 한 줄 · 앞에 도는 표시 없음(기다림은 그림의 훑는 빛이 보임 · 도는 표시가 글 칸을 줄여 「중」 이 다음 줄로 꺾이던 것) */}
    <div className={`p5-cam${live ? '' : ' idle'}`} data-p5-code-art><ConnectArt still={!live} />
      <div className="p5-camt" role="status" data-live={live ? '' : undefined}><span><b>{status}</b>{detail && <small>{detail}</small>}</span></div></div>
    {claim && <div className="p5-code"><Digits claim={claim} /></div>}
  </div>;
}
const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')} 남음 · 한 번만 씀`;

/** 시안 u14_1 .qf: 30 초 동안 못 읽음 · 오른쪽 칸 자리 */
function QrFail({ again, wait }: { again: () => void; wait: () => void }) {
  return <section className="qf" role="dialog" aria-label="연결 QR 읽기 안내" data-qr-fail>
    <div className="t"><span><Ic s={19}><><circle cx="12" cy="12" r="10" /><path d="M12 8v4" /><path d="M12 16h.01" /></></Ic></span><h2>QR 을 30 초 동안 읽지 못했습니다</h2></div>
    <ul>
      <li><i><Ic s={15}><><path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z" /><path d="m14.5 12.5 2-2M11.5 9.5l2-2M8.5 6.5l2-2M17.5 15.5l2-2" /></></Ic></i>폰을 로봇 머리 앞 30 cm 에 똑바로 대 주세요</li>
      <li><i><Ic s={15}><><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></></Ic></i>폰 화면 밝기를 최대로 올려 주세요</li>
      <li><i><Ic s={15}><><path d="M12 2v10" /><path d="M18.4 6.6a9 9 0 1 1-12.77.04" /></></Ic></i>로봇이 연결 대기인지 확인해 주세요 (처음 켠 로봇은 저절로 · 이미 연결한 로봇은 리모컨 키 조합 3 초)</li>
    </ul>
    <div className="ft"><button type="button" className="b1" id="go-new" onClick={again}><Ic s={17}><><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" /></></Ic>새 QR 받기</button>
      <button type="button" className="b2" id="go-retry" onClick={wait}>계속 기다리기</button></div>
  </section>;
}

/** 시안 u2_5: 폰 오프라인 · 한 칸 창. 핫스팟은 폰 설정에서만 켤 수 있어 단추는 안내를 열고 «다시 점검» 으로 바뀐다 */
function NetBlocked({ again, back }: { again: () => void; back: () => void }) {
  const light = useTheme()[1], [hot, setHot] = useState(false);
  const rows: ChkRow[] = [{ key: 'phone', name: '폰 네트워크', state: 'bad', note: '연결 없음' }, { key: 'login', name: 'Wi-Fi 로그인', state: 'wait', note: '확인 못 함' }, { key: 'server', name: '서버', state: 'wait', note: '확인 못 함' }];
  if (PHONE_V4.on) return <RegFrame at={0} back={back} label="로봇 연결" pair="network">
    <RegBlocked head="폰의 네트워크 연결을 확인하세요" sub={hot ? '폰 설정에서 개인용 핫스팟을 켠 뒤 다시 점검을 누르세요.' : '폰이 네트워크에 연결되어 있지 않아 서버에 닿지 않습니다.'} rows={rows}
      action={<button type="button" className="p4-btnp" onClick={hot ? again : () => setHot(true)} data-hotspot={hot ? 'again' : 'show'}>{hot ? '다시 점검' : '핫스팟으로 바꾸기'}</button>} />
  </RegFrame>;
  return <section className={`proto pv u2 u2-offer u25${light ? ' light' : ''}`} aria-label="로봇 연결" data-pair="network">
    <div className="bgcam" />
    <div className="g dk top"><button type="button" className="bk" aria-label="닫기" onClick={back}>{BACK}</button><b>로봇 연결</b><Steps n={1} /></div>
    <div className="g u25-card" style={{ left: '50%', top: '84px', height: '270px', width: '520px', transform: 'translateX(-50%)', padding: '22px 24px', borderRadius: '22px' }}>
      <div className="row" style={{ gap: '12px' }}><span style={{ width: '42px', height: '42px', borderRadius: '50%', background: 'rgba(217,162,31,.16)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d9a21f', flex: 'none' }}><Ic s={22}>{WIFI}</Ic></span>
        <div><div className="h" style={{ fontSize: '17px' }} role="alert">폰의 네트워크 연결을 확인하세요</div>
          <div className="sub" style={{ marginTop: '2px' }}>{hot ? '폰 설정에서 개인용 핫스팟을 켠 뒤 다시 점검을 누르세요.' : '폰이 네트워크에 연결되어 있지 않아 서버에 닿지 않습니다.'}</div></div></div>
      <Chk rows={rows} style={{ marginTop: '16px' }} />
      <button type="button" className="prim" style={{ left: '24px', right: '24px', bottom: '22px', height: '52px' }} onClick={hot ? again : () => setHot(true)} data-hotspot={hot ? 'again' : 'show'}>
        {hot ? '다시 점검' : <><Ic s={18}><path d="M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4" /></Ic>핫스팟으로 바꾸기</>}</button>
    </div>
  </section>;
}

export function PhonePairOffer({ close, claim, ready, cancel }: {
  close: () => void; claim: (code: string) => Promise<string>; ready: (claim: PairingClaimed, ssid?: string) => void; cancel?: AbortSignal;
}) {
  const light = useTheme()[1];
  const [generation, setGeneration] = useState(0);
  const [offer, setOffer] = useState<PairingOffered | null>(null);
  const [phase, setStage] = useState<Stage>('start');
  const [elapsed, setElapsed] = useState(false);
  const [message, setMessage] = useState('');
  const [clock, setClock] = useState(Date.now);
  const [wired, setWired] = useState(false);
  const [wifiPhase, setWifiPhase] = useState('form');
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
    if (!wired) return;
    const op = new AbortController();
    const abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    if (cancel?.aborted) abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastResponse = Date.now();
    let issued = 0;
    let showReminder = true;
    const tick = setInterval(() => setClock(Date.now()), RETRY_MS);

    async function poll(id: string) {
      if (op.signal.aborted) return;
      try {
        const result = await api.pairingOffer(id, op.signal);
        if (op.signal.aborted) return;
        lastResponse = Date.now();
        if (result.state === 'READ' && result.pairing_id && result.robot_serial) {
          notify.current({ pairing_id: result.pairing_id, robot_serial: result.robot_serial, expires_at: result.expires_at });
          return;
        }
        if (result.state !== 'WAITING') {
          setStage(result.state === 'EXPIRED' ? 'expired' : 'failed');
          return;
        }
        setStage('waiting');
      } catch (error) {
        if (op.signal.aborted) return;
        if (error instanceof ApiFail && error.status !== 0) {
          setMessage(error.message); setStage('failed'); return;
        }
        if (Date.now() - lastResponse >= NETWORK_WAIT_MS) setStage(navigator.onLine ? 'check' : 'network');
      }
      if (showReminder && Date.now() - issued >= READ_WAIT_MS) {
        setElapsed(true); showReminder = false;
      }
      timer = setTimeout(() => void poll(id), RETRY_MS);
    }

    async function issue() {
      try {
        const result = await api.newPairingOffer(op.signal);
        if (op.signal.aborted) return;
        issued = lastResponse = Date.now();
        setClock(issued); setOffer(result); setStage('waiting');
        timer = setTimeout(() => void poll(result.offer_id), RETRY_MS);
      } catch (error) {
        if (op.signal.aborted) return;
        if (error instanceof ApiFail && error.status === 0) {
          setStage(navigator.onLine ? 'check' : 'network');
        } else {
          setMessage(error instanceof Error ? error.message : 'QR 발급 응답을 확인하지 못했습니다.');
          setStage('failed');
        }
      }
    }

    void issue();
    return () => { abort(); clearTimeout(timer); clearInterval(tick); cancel?.removeEventListener('abort', abort); };
  }, [generation, cancel, wired]);

  const wifi = <WifiStep phone claim={PHONE_V4.on ? claim : undefined} cancel={cancel} skip={() => setWired(true)} onPhase={setWifiPhase} linked={(status, _signal, ssid) => {
    if (!status.pairing_id || !status.robot_serial) throw new Error();
    notify.current({ pairing_id: status.pairing_id, robot_serial: status.robot_serial, expires_at: status.expires_at }, ssid);
  }} />;
  if (!wired && PHONE_V4.on) return <RegFrame at={['waiting', 'switching', 'joined'].includes(wifiPhase) ? 1 : 0} back={close} label="로봇 연결" pair="wifi" two>
    <div className="p4-rwifi">{wifi}</div></RegFrame>;
  if (!wired) return <section className={`proto pv u2 u2-offer${light ? ' light' : ''}`} aria-label="로봇 연결" data-pair="wifi">
    <div className="bgcam" />
    <div className="g dk top"><button className="bk" type="button" aria-label="닫기" onClick={close}>{BACK}</button><b>로봇 연결</b><Steps n={1} /></div>
    <div className="wifi-phone">{wifi}</div>
  </section>;

  if (stage === 'network') return <NetBlocked again={retry} back={close} />;
  // u2_4: 폰은 연결 표시인데 서버가 답하지 않음. 로봇 쪽 단계는 서버를 거쳐야 알 수 있어 흐림(확인 전)
  if (stage === 'check') return <CheckScreen title="로봇 연결" steps={1} back={close} again={retry} head="서버가 응답하지 않습니다"
    sub="폰은 네트워크에 연결돼 있지만 서버가 답하지 않습니다. 현장 공유기가 인터넷에 연결되는지 확인하세요. 필요하면 핫스팟으로 바꾼 뒤 다시 점검하세요."
    rows={[{ key: 'phone', name: '폰 네트워크', state: 'ok', note: '연결 표시' }, { key: 'server', name: '서버', state: 'bad', note: '응답 없음' },
      ...['에이전트', '걷기 정책', '몸통', '센서', '배터리 · 관절'].map((name): ChkRow => ({ key: name, name, state: 'wait' }))]} />;
  const waiting = stage === 'waiting' && graphic;
  const left = (end: boolean) => <>
    {stage === 'start' && <p className="u2-say" role="status">연결 QR을 받는 중…</p>}
    {stage === 'expired' && <p className="u2-say" role="status">연결 QR이 만료됐습니다.</p>}
    {stage === 'failed' && <p className="u2-say" role="alert">{message || '이 QR의 연결이 끝났습니다.'}</p>}
    {end && <button type="button" className="u2-again" onClick={retry}>새 QR 받기</button>}</>;
  if (PHONE_V4.on) return <RegFrame at={1} back={close} label="로봇 연결" pair={stage} two>
    <QrPane art={waiting || null} label="로봇 연결 QR" left={waiting ? mmss(remaining) : undefined}>{left(stage === 'expired' || stage === 'failed')}</QrPane>
    {waiting && elapsed ? <div className="p5-pane"><QrFail again={retry} wait={() => setElapsed(false)} /></div>
      : <ShowPane ssid={null} live={!!waiting} status={waiting ? '인식 기다리는 중' : stage === 'start' ? '연결 QR 을 받는 중' : '새 QR 을 받은 뒤 비춥니다'} detail={waiting ? '읽히면 다음으로' : undefined} claim={waiting ? claim : undefined} />}
  </RegFrame>;
  return <section className={`proto pv u2 u2-offer${light ? ' light' : ''}`} aria-label="로봇 연결" data-pair={stage}>
    <div className="bgcam" />
    <div className="g dk top"><button className="bk" type="button" aria-label="닫기" onClick={close}>{BACK}</button><b>로봇 연결</b><Steps n={1} /></div>
    <div className="g u2-qr" style={{ left: '12px', top: '68px', bottom: '12px', width: '404px', borderRadius: '22px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
      {waiting && <>
        <div style={{ background: '#fff', borderRadius: '14px', padding: 0, boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.05)' }}>
          <svg className="u2-qr-code" role="img" aria-label="로봇 연결 QR" viewBox={`0 0 ${waiting.size} ${waiting.size}`} shapeRendering="crispEdges">
            <rect width={waiting.size} height={waiting.size} fill="white" /><path d={waiting.path} fill="#1f2421" /></svg></div>
        <div className="row" style={{ gap: '6px', justifyContent: 'center', fontSize: '11.5px', fontWeight: 700, color: 'var(--mu)', marginTop: '14px' }}>
          <Ic s={14}><><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></></Ic><strong>{`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} 후 만료 · 1 회용`}</strong></div>
        <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--mu)', marginTop: '4px' }} data-qr-keep>한 번만 쓰는 연결 코드가 담겨 있으니 사진으로 남기지 마세요</div></>}
      {stage === 'start' && <p className="u2-say" role="status">연결 QR을 받는 중…</p>}
      {stage === 'expired' && <p className="u2-say" role="status">연결 QR이 만료됐습니다.</p>}
      {stage === 'failed' && <p className="u2-say" role="alert">{message || '이 QR의 연결이 끝났습니다.'}</p>}
      {(stage === 'expired' || stage === 'failed') && <button type="button" className="u2-again" onClick={retry}>새 QR 받기</button>}
    </div>
    {waiting && elapsed ? <QrFail again={retry} wait={() => setElapsed(false)} /> : <Howto waiting={!!waiting} claim={claim} />}
  </section>;
}

/** PC 가 보낸 등록 QR (W101 · 팀장 11/30 18:59 「PC 에서 시작」): PC 가 만든 QR 을 폰 화면에 그대로 띄우고, 로봇이 읽어 PC 가 등록을 마치면 같이 완료로 간다.
 *  받은 값만: QR = 서버가 폰에 건넨 offer(code · expires_at), 상태 = GET /pairing/offer/{id}. 폰은 등록(confirm)을 하지 않는다(PC 가 한다). 가로 화면(시안 u2_1 틀) */
export function PhoneSentQr({ offer, close, paired, cancel }: { offer: PairingOffered; close: () => void; paired: (r: RobotSummary) => void; cancel?: AbortSignal }) {
  const light = useTheme()[1];
  const [state, setState] = useState<'WAITING' | 'READ' | 'ENDED'>('WAITING'), [clock, setClock] = useState(Date.now);
  const done = useRef(paired);
  done.current = paired;
  const art = useMemo(() => /^[\w-]{8,64}$/.test(offer.code) ? qr(offer.code) : null, [offer.code]);
  const remaining = Math.max(0, Math.ceil((Date.parse(offer.expires_at) - clock) / 1000));
  useEffect(() => {
    const op = new AbortController(), abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = setInterval(() => setClock(Date.now()), RETRY_MS);
    const poll = async () => {
      try {
        const s = await api.pairingOffer(offer.offer_id, op.signal);
        if (op.signal.aborted) return;
        if (s.state === 'PAIRED' && s.robot_id) { const r = await api.robot(s.robot_id, op.signal); if (!op.signal.aborted) done.current(r); return; }
        if (s.state === 'EXPIRED' || s.state === 'FAILED') { setState('ENDED'); return; }
        setState(s.state === 'READ' ? 'READ' : 'WAITING');
      } catch (e) { if (op.signal.aborted || (e as ApiFail).code === 'CANCELED') return; }
      timer = setTimeout(() => void poll(), RETRY_MS);
    };
    timer = setTimeout(() => void poll(), RETRY_MS);
    return () => { abort(); clearTimeout(timer); clearInterval(tick); cancel?.removeEventListener('abort', abort); };
  }, [offer.offer_id, cancel]);
  const ended = state === 'ENDED' || remaining === 0;
  if (PHONE_V4.on) return <RegFrame at={1} back={close} label="로봇 연결" pair="sent" attrs={{ 'data-sent-state': ended ? 'ended' : state.toLowerCase() }} two>
    <QrPane art={art && !ended ? art : null} label="로봇 등록 QR" left={art && !ended ? mmss(remaining) : undefined}>
      {(!art || ended) && <p className="u2-say" role="status">QR 시간이 지났습니다. PC 에서 새 QR 을 보내 주세요.</p>}</QrPane>
    <ShowPane head="PC 에서 보낸 등록 QR" live={!ended && state !== 'READ'} status={ended ? 'QR 시간이 지났습니다' : state === 'READ' ? '로봇이 읽었습니다' : '로봇이 읽기를 기다리는 중'}
      detail={state === 'READ' && !ended ? 'PC 에서 등록을 마치는 중' : undefined} />
  </RegFrame>;
  return <section className={`proto pv u2 u2-offer${light ? ' light' : ''}`} aria-label="로봇 연결" data-pair="sent" data-sent-state={ended ? 'ended' : state.toLowerCase()}>
    <div className="bgcam" />
    <div className="g dk top"><button className="bk" type="button" aria-label="닫기" onClick={close}>{BACK}</button><b>로봇 연결</b><Steps n={1} /></div>
    <div className="g u2-qr" style={{ left: '12px', top: '68px', bottom: '12px', width: '404px', borderRadius: '22px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
      {art && !ended ? <><div style={{ background: '#fff', borderRadius: '14px' }}>
        <svg className="u2-qr-code" role="img" aria-label="로봇 등록 QR" viewBox={`0 0 ${art.size} ${art.size}`} shapeRendering="crispEdges"><rect width={art.size} height={art.size} fill="white" /><path d={art.path} fill="#1f2421" /></svg></div>
        <div className="row" style={{ gap: '6px', justifyContent: 'center', fontSize: '11.5px', fontWeight: 700, color: 'var(--mu)', marginTop: '14px' }}>
          <Ic s={14}><><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></></Ic><strong>{`${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} 뒤 만료 · 한 번만 씁니다`}</strong></div></>
        : <p className="u2-say" role="status">QR 시간이 지났습니다. PC 에서 새 QR 을 보내 주세요.</p>}
    </div>
    <div className="g dk u2-howto u2-sent" style={{ left: '428px', right: '12px', top: '68px', bottom: '12px', padding: '16px 18px', borderRadius: '22px' }}>
      <div className="u2-sent-h">PC 에서 보낸 등록 QR</div>
      <div className="stp u2-connect-step">폰 화면을 로봇 얼굴 카메라에 비추기</div>
      {!ended && <ConnectHint still={state === 'READ'} status={state === 'READ'
        ? '로봇이 읽었습니다. PC 에서 등록을 마치는 중' : '로봇이 읽기를 기다리는 중'} />}
      <p className="u2-voice" data-u2-voice>{VOICE_SHORT}</p>
    </div>
  </section>;
}
