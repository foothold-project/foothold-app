// 실기 로봇 추가 · 폰 Wi-Fi (시안 4차 /home/jay/data/foothold/sian-1202/wifi-phone/index-v4.html · 팀장 14:52 확인 · 조정 14:57).
// PC 와 폰이 짝 맺기 세션(서버 /pairing/link · 가지 vfxpedia/pairing-link-server)으로 같은 상태를 1 초마다 본다.
//  PC: 앱 열기 QR(https://<공개 주소>/#/link/<코드>.<키> · linkinvite PUBLIC_APP) → 폰 합류 「폰 연결됨」 → 폰이 찾은 망 · 고른 망 반영 → 입력 완료 → 등록 QR → 연결 점검(pairflow)
//  폰: 앱 열기 QR 로 합류 → 망 목록(Android 찾기) · 이 폰 핫스팟 쓰기 → 입력 완료 → 등록 QR 을 로봇 얼굴에 비추기 → 확인(phonepair)
// 비밀번호: 입력한 기기만 평문을 들고, 상대에게는 앱 열기 QR 조각의 일회용 키로 봉해(seal.ts) 서버가 5 분 중계한다. 서버 · 로그에 평문 0.
// 이 파일은 로봇에 몸 명령을 보내지 않는다(서버 짝 맺기 · offer · 등록 요청만).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RobotSummary } from '../../../../contracts/ts';
import { api, ApiFail, type NearbyWifiNetwork, type PairingLink, type PairingOfferStatus, type PairingSide } from '../../api';
import { linkFromQr } from '../../linkinvite';
import { codeFail } from '../../pairing';
import { seal, unseal } from '../../seal';
import { ConnectArt, Digits } from '../phone-offer';
import { BACK } from '../phonepair';
import { useTheme } from '../../theme';
import { FAIL, qrGraphic, setupQr } from './wifi-step';

const POLL_MS = 1000;
/** QR 을 띄운 뒤 이만큼 읽히지 않으면 「로봇이 QR을 읽지 못했어요」(시안 장면 「로봇이 QR을 읽지 못했을 때」 2:59 남음 = 2 분) */
export const UNREAD_MS = 120_000;
const SCAN_EVERY_MS = 20_000;
/** 로봇이 「옮기는 중 · 붙음」 을 알린 뒤 이만큼 다음 소식(붙음 · 읽음 · 돌아옴)이 없으면 멈춘 것으로 본다(register-1205).
 *  에이전트는 nmcli 12 s + 서버 확인 5 s + 되돌리기 19 s 안에 알린다. 켜진 Wi-Fi 가 없는 Jetson(유선)은 옮기지 않고 알림 없이 그만둔다 */
export const MOVE_STUCK_MS = 60_000;
export const PSK_OK = (v: string) => /^[\x20-\x7e]{8,63}$/.test(v) || /^[0-9a-fA-F]{64}$/.test(v);
/** 비밀번호 칸이 찬 것으로 볼지: 폰이 「열림」 으로 찾은 망(networks locked:false)은 빈 칸도 됨(FIX-LIST 0131 12 · MB48). 목록에 없는 망(핫스팟 · 직접 입력)은 잠김으로 본다 */
export const pskReady = (psk: string, ssid: string, networks?: readonly { ssid: string; locked: boolean }[] | null) =>
  PSK_OK(psk) || (psk === '' && !!networks?.some((n) => n.ssid === ssid.trim() && n.locked === false));
export const SSID_OK = (v: string) => !!v && !v.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(v) && new TextEncoder().encode(v).length <= 32;

/** 시안 문구(4차 그대로). 폰 비밀번호 오류만 줄바꿈(팀장 14:52 「비밀번호가<줄바꿈>맞지 않아요.」) */
export const T = {
  openApp: '폰 앱을 열어 주세요', openQr: '앱 열기 QR', openFirst: '폰 앱을 열면 계속할 수 있어요.',
  pickHint: 'Wi-Fi 를 고르면 QR 이 나옵니다', pickFirst: 'Wi-Fi를 먼저 골라 주세요.', pskFirst: '비밀번호를 입력해 주세요.', openNet: '열린 망이라 비밀번호 없이 입력 완료를 누르세요.',
  hotspotPc: '폰에서 핫스팟 설정을 확인해 주세요.', hotspotPhone: '설정에서 핫스팟 이름과 비밀번호를 확인하세요.',
  waiting: '인식 기다리는 중', next: '읽히면 다음으로',
  unread: '로봇이 QR을 읽지 못했어요.', wrong: '비밀번호가 맞지 않아요.', wrongPhone: '비밀번호가\n맞지 않아요.', expired: '등록 시간이 지났어요.',
  done: '입력 완료', phoneFirst: '폰에서 QR 을 열어 주세요', sent: '폰에 전해졌어요', again: '다시 비추기', repass: '비밀번호 다시 입력', restart: '다시 시작',
  pick: '망을 선택하세요', psk: '비밀번호 입력', hotspot: '이 폰 핫스팟 쓰기', settings: 'Android 설정 열기',
  switching: '로봇이 새 망으로 옮기는 중', joined: '새 망에 붙음 · 서버 확인 중', moveNext: '못 붙으면 1 분 안에 옛 망으로 돌아옵니다', wifiQr: 'Wi-Fi QR',
  noScan: '이 폰에서는 주변 망을 읽지 못했어요. 망 이름을 직접 입력하세요.', closed: 'PC 에서 로봇 추가 창을 닫았어요.',
  badKey: '등록 QR 을 풀지 못했어요. PC 의 앱 열기 QR 을 다시 읽어 주세요.', noSetup: '이 서버는 아직 Wi-Fi QR 을 받지 않습니다.',
  noLink: '이 서버는 아직 폰 Wi-Fi 연결을 지원하지 않아요. 서버를 새 판으로 올린 뒤 다시 열어 주세요.',
  stuck: '로봇이 Wi-Fi 를 옮기지 못했어요. 로봇이 말해 주는 6 자리를 넣어 주세요.', stuckMove: '로봇이 Wi-Fi 를 옮기지 못했어요. 로봇을 다시 켠 뒤 다시 시작하세요.',
};
/** 이름 제안(팀장 14:52 「시뮬 로봇 추가처럼 다음 번호 기본」): 지금 보이는 이름 가운데 가장 큰 K-번호 다음. 등록 정보 칸에서 바꿀 수 있다 */
export const nextName = (names: string[]) => `K-${String(Math.max(0, ...names.map((n) => Number(/^K-(\d+)$/.exec(n.trim())?.[1] ?? 0))) + 1).padStart(2, '0')}`;
/** 실기 로봇 추가 순서(12/04 16:24 팀장): 설치 한 줄 → 로봇이 말함 → 폰 QR 비추기 */
export const ORDER = '처음 로봇: Jetson 에 설치 한 줄 (설정 › 시스템) → 로봇이 「QR\u00a0코드를\u00a0보여\u00a0주세요」 → 폰 QR 비추기';
/** 등록된 로봇의 「QR 읽기 켜기」(12/04 16:31 팀장): 서버 → 에이전트, 5 분 동안 앞 카메라로 Wi-Fi QR 을 읽고 1 분마다 말함. 다시 누르면 끔. 몸 명령 없음 */
function QrRead({ robot }: { robot: string }) {
  const [left, setLeft] = useState(0), [busy, setBusy] = useState(false), [why, setWhy] = useState('');
  useEffect(() => {
    if (left <= 0) return;
    const t = window.setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => window.clearTimeout(t);
  }, [left]);
  const flip = async () => {
    setBusy(true); setWhy('');
    try { setLeft((await api.qrRead(robot, left <= 0)).seconds_left); }
    catch (e) {   // 알림은 단추 자리에 잠깐(팀장 12/02 「알림을 단추 자리에」) · 옆 글을 밀지 않게
      setWhy(e instanceof ApiFail && e.status === 409 ? '로봇 연결 안 됨' : '다시 눌러 주세요');
      window.setTimeout(() => setWhy(''), 4000);
    }
    setBusy(false);
  };
  return <button type="button" className="addf-rowbtn" style={{ whiteSpace: 'nowrap', flex: 'none', marginLeft: 'auto' }} disabled={busy} onClick={() => void flip()}
      data-qr-read={why ? 'why' : left > 0 ? 'on' : 'off'} role={why ? 'alert' : undefined}>
      {why ? why : left > 0 ? `QR 읽기 끄기 · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'QR 읽기 켜기'}</button>;
}
const left = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} 남음 · 한 번만 씀`;

export type LinkFault = { kind: 'unread' | 'wrong' | 'expired' } | { kind: 'failed'; text: string } | null;

type Opts = {
  side: PairingSide; keyText: string; cancel?: AbortSignal; name: string;
  open: (signal: AbortSignal) => Promise<PairingLink & { code?: string }>;
  /** 로봇이 QR 을 읽음(READ). PC 만: 등록(confirm)하고 로봇을 돌려준다 */
  read?: (s: PairingOfferStatus, signal: AbortSignal) => Promise<RobotSummary>;
  paired: (robot: RobotSummary | string, via: 'QR' | '6 자리', serial?: string) => void;
  /** 등록된 로봇의 「Wi-Fi 바꾸기」(B2 · 조정 17:10): 새 망만 담은 QR(wifi_only) · 등록 안 함 · 로봇이 새 망에 붙으면(PAIRED) 끝.
   *  못 붙으면 에이전트가 1 분 안에 옛 망으로 돌아가 RETURNED 를 알린다(에이전트 ff36ebd3 join_wifi) → 까닭 글 */
  robotId?: string;
};

/** 짝 맺기 세션 한 판의 상태 · 동작(PC · 폰 같이 씀) */
export function useLink({ side, keyText, cancel, name, open, read, paired, robotId }: Opts) {
  const [link, setLink] = useState<PairingLink | null>(null), [code, setCode] = useState('');
  const [psk, setPsk] = useState(''), [draft, setDraft] = useState<string | null>(null);
  const [fault, setFault] = useState<LinkFault>(null), [why, setWhy] = useState(''), [gone, setGone] = useState('');
  const [stage, setStage] = useState<'SWITCHING' | 'JOINED' | null>(null);
  const [busy, setBusy] = useState(false), [offerExp, setOfferExp] = useState<number | null>(null), [clock, setClock] = useState(Date.now);
  const linkRef = useRef<PairingLink | null>(null), shown = useRef<{ offer: string; at: number } | null>(null), moving = useRef<{ key: string; at: number } | null>(null);
  const done = useRef(false), confirming = useRef(false), claiming = useRef(false), halt = useRef(false), cb = useRef({ read, paired, name });
  cb.current = { read, paired, name };

  const apply = (l: PairingLink) => {
    const before = linkRef.current;
    if (before && l.ssid !== before.ssid && l.ssid_by !== side) { setPsk(''); setDraft(null); }
    if (before?.step === 'QR' && l.step !== 'QR') { setFault(null); setOfferExp(null); halt.current = false; }   // 어느 쪽이든 다시 시작(clear · 망 바꿈)
    else if (before && l.offer_id && l.offer_id !== before.offer_id) { setFault(null); halt.current = false; }   // 상대가 새 QR 을 봉해 올림
    linkRef.current = l; setLink(l);
  };
  const finish = (robot: RobotSummary | string, via: 'QR' | '6 자리', serial?: string) => {
    if (done.current) return;
    done.current = true;
    const id = typeof robot === 'string' ? robot : robot.id, l = linkRef.current;
    if (l && l.robot_id !== id) void api.updatePairingLink(l.link_id, { robot_id: id }, cancel).catch(() => {});
    cb.current.paired(robot, via, serial);
  };

  useEffect(() => {
    const op = new AbortController(), abort = () => op.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offer = async (l: PairingLink) => {
      if (halt.current) return;   // 등록이 실패하면 「다시 시작」 까지 다시 부르지 않는다
      const s = await api.pairingOffer(l.offer_id!, op.signal);
      if (op.signal.aborted) return;
      const exp = Date.parse(s.expires_at);
      setOfferExp(Number.isFinite(exp) ? exp : null);
      // 로봇이 알린 Wi-Fi 진행(옮기는 중 · 붙음)은 등록 QR 에서도 보인다(register-1205: 등록은 이것 없이 「인식 기다리는 중」 만 5 분 보였다)
      setStage(s.wifi_stage === 'SWITCHING' || s.wifi_stage === 'JOINED' ? s.wifi_stage : null);
      if (robotId) {   // Wi-Fi 바꾸기: 등록(READ → confirm)은 없다. 새 망에 붙어 서버에 다시 오면 PAIRED
        if (s.wifi_only === true && s.state === 'PAIRED') { finish(robotId, 'QR'); return; }
      } else if (s.state === 'PAIRED' && s.robot_id) { finish(s.robot_id, 'QR', s.robot_serial ?? undefined); return; }
      if (!robotId && s.state === 'READ' && s.pairing_id && s.robot_serial) {
        if (cb.current.read && !confirming.current && !claiming.current) {   // 6 자리 등록 중이면 QR 쪽은 기다린다(두 길로 두 번 등록 금지)
          confirming.current = true;
          try { finish(await cb.current.read(s, op.signal), 'QR', s.robot_serial); }
          catch (e) { if (!op.signal.aborted) { halt.current = true; setFault({ kind: 'failed', text: (e as ApiFail).message || FAIL.QR_INVALID }); } }
          finally { confirming.current = false; }
        }
        return;
      }
      const reason = s.wifi_reason ?? null;
      if (s.wifi_stage === 'RETURNED' || s.state === 'FAILED' || s.state === 'EXPIRED' || (s.state === 'WAITING' && exp <= Date.now())) {
        setFault(reason === 'AUTH_FAILED' ? { kind: 'wrong' } : reason === 'QR_EXPIRED' || s.state === 'EXPIRED' || exp <= Date.now() ? { kind: 'expired' }
          : { kind: 'failed', text: (reason && FAIL[reason]) || FAIL.QR_INVALID });
        return;
      }
      if (s.wifi_stage) {   // 로봇이 읽고 망을 옮기는 중: 「읽지 못했어요」 시계 대신 같은 단계에 머문 시간을 센다
        const key = `${l.offer_id}:${s.wifi_stage}`;
        if (moving.current?.key !== key) moving.current = { key, at: Date.now() };
        else if (Date.now() - moving.current.at >= MOVE_STUCK_MS) setFault((f) => f ?? { kind: 'failed', text: robotId ? T.stuckMove : T.stuck });
        return;
      }
      if (shown.current?.offer !== l.offer_id) shown.current = { offer: l.offer_id!, at: Date.now() };
      else if (shown.current && Date.now() - shown.current.at >= UNREAD_MS) setFault((f) => f ?? { kind: 'unread' });
    };
    const loop = async () => {
      if (op.signal.aborted || done.current) return;
      try {
        const id = linkRef.current?.link_id;
        const l = id ? await api.pairingLink(id, op.signal) : await open(op.signal);
        if (op.signal.aborted) return;
        if (!id && 'code' in l && typeof l.code === 'string') setCode(l.code);
        apply(l);
        if (l.robot_id && (!robotId || l.robot_id === robotId)) { finish(l.robot_id, 'QR'); return; }
        if (l.step === 'QR' && l.offer_id) await offer(l);
        setGone(''); setClock(Date.now());
      } catch (e) {
        const f = e as ApiFail;
        if (op.signal.aborted || f.code === 'CANCELED') return;
        // 짝 맺기 길이 없는 옛 서버(라우트 없음 = 일반 NOT_FOUND · 세션 없음은 PAIRING_NOT_FOUND)는 「찾을 수 없습니다」 대신 그 까닭 안내
        if (f.status === 404) { setGone(linkRef.current ? T.closed : f.code === 'NOT_FOUND' ? T.noLink : (f.message || FAIL.QR_INVALID)); return; }
        if (f.status && f.status !== 429 && !linkRef.current) { setGone(f.message); return; }
      }
      timer = setTimeout(() => void loop(), POLL_MS);
    };
    void loop();
    return () => {
      abort(); clearTimeout(timer); cancel?.removeEventListener('abort', abort);
      const l = linkRef.current;
      // 등록이 끝나면 닫지 않는다: 상대가 robot_id 를 읽고 넘어가야 하고, 덩어리는 서버가 이미 버렸다(세션은 30 분 뒤 · 다음 세션이 닫음)
      if (side === 'PC' && l && !done.current) void api.closePairingLink(l.link_id).catch(() => {});
    };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps -- 한 판에 한 번(세션은 창이 닫힐 때 닫는다)

  const plain = useMemo(() => (link?.sealed ? unseal(keyText, link.sealed) : null), [link?.sealed?.mac, keyText]);   // eslint-disable-line react-hooks/exhaustive-deps
  const qr = useMemo(() => (plain && link?.ssid ? setupQr(plain.code, link.ssid, plain.psk, !!robotId) : null), [plain, link?.ssid]);
  const badKey = !!link?.sealed && !plain;
  const secs = offerExp ? Math.max(0, Math.ceil((offerExp - clock) / 1000)) : 0;
  const ssid = draft ?? link?.ssid ?? '';
  const live = link?.step === 'QR' && !!qr && fault?.kind !== 'wrong' && fault?.kind !== 'expired' && fault?.kind !== 'failed';

  const patch = async (p: Parameters<typeof api.updatePairingLink>[1]) => {
    const l = linkRef.current;
    if (!l) return;
    try { apply(await api.updatePairingLink(l.link_id, p, cancel)); setWhy(''); }
    catch (e) { const f = e as ApiFail; if (f.code !== 'CANCELED') setWhy(f.message); }
  };
  const pick = (v: string) => { setDraft(null); setPsk(''); setWhy(''); void patch({ ssid: v, ...(side === 'PHONE' ? { hotspot: false } : {}) }); };
  const submit = async () => {
    const l = linkRef.current, net = ssid.trim();
    if (!l || busy || !SSID_OK(net) || !pskReady(psk, net, l.networks)) return;
    let secret = psk;
    setBusy(true); setWhy(''); setFault(null); halt.current = false;
    try {
      if (net !== l.ssid) apply(await api.updatePairingLink(l.link_id, { ssid: net }, cancel));
      const o = await api.newPairingOffer(cancel, { network: { ssid: net }, ...(robotId && { robot_id: robotId }) });
      if (!o.setup) { setFault({ kind: 'failed', text: T.noSetup }); return; }
      const box = seal(keyText, side, { code: o.code, psk: secret });
      secret = '';
      setPsk(''); setDraft(null);
      shown.current = { offer: o.offer_id, at: Date.now() };
      setOfferExp(Date.parse(o.expires_at));
      apply(await api.updatePairingLink(l.link_id, { offer_id: o.offer_id, sealed: box }, cancel));
    } catch (e) { const f = e as ApiFail; if (f.code !== 'CANCELED') setWhy(f.message || 'QR을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.'); }
    finally { secret = ''; setBusy(false); }
  };
  const retry = () => { halt.current = false; setFault(null); setStage(null); setPsk(''); shown.current = null; void patch({ clear: true }); };
  const again = () => { if (shown.current) shown.current = { ...shown.current, at: Date.now() }; setFault(null); };
  /** 6 자리(로봇이 말해 주는 숫자) → claim → 등록. 실패면 까닭 글 */
  const claim = async (digits: string) => {
    if (confirming.current || done.current) return '';
    claiming.current = true;
    try {
      const p = await api.claimPairing(digits, cancel);
      const robot = await api.confirmPairing(p.pairing_id, cb.current.name, cancel);
      finish(robot, '6 자리', p.robot_serial);
      return '';
    } catch (e) { return (e as ApiFail).code === 'CANCELED' ? '' : codeFail(e); }
    finally { claiming.current = false; }
  };
  const hotspot = (on: boolean) => { setPsk(''); setDraft(on ? '' : null); void patch(on ? { hotspot: true } : { hotspot: false }); };
  return { link, code, psk, setPsk, ssid, setDraft, pick, submit, retry, again, claim, hotspot, patch, busy, fault: badKey ? { kind: 'failed' as const, text: T.badKey } : fault, why, gone, qr, live, secs, robotId, stage };
}
export type LinkState = ReturnType<typeof useLink>;

/** QR 그림(여백 2 칸 · 시안 4차 「QR(여백 2칸)을 칸 폭의 88 %」). qrGraphic 은 둘레 4 칸이라 viewBox 로 2 칸씩 잘라 보인다 */
export function LinkQr({ art, label }: { art: { size: number; path: string }; label: string }) {
  return <svg className="link-qr-code" role="img" aria-label={label} viewBox={`2 2 ${art.size - 4} ${art.size - 4}`} shapeRendering="crispEdges">
    <rect width={art.size} height={art.size} fill="white" /><path d={art.path} fill="#1f2421" /></svg>;
}
/** QR 이 아직 없을 때 같은 크기 빈 칸(시안 .qr-slot · 흐린 QR 꼴) */
const Blank = () => <span className="link-qr-blank" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h3v3h3v3h-6v-3m6-6v3m-9 6v-9H3m9-9v6m3 3h3" /></svg></span>;
const PHONE_IC = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2m3 16h2" /></svg>;
/** 보낸 뒤 확인 칸 아이콘 = 앱 공통 확인 아이콘(연결 점검 줄 pairflow OK 와 같은 원 + 체크) */
const SENT_IC = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.6 2.6L16 9.5" /></svg>;
const WIFI_IC = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8.8a15 15 0 0 1 20 0M5 12.9a10 10 0 0 1 14 0M8.5 16.4a5 5 0 0 1 7 0M12 20h.01" /></svg>;
export const netNote = (n: NearbyWifiNetwork) => `${n.signal}% · ${n.locked ? '잠금' : '열림'}`;

/** 시안 .camera 칸: 승인 s12 그림 + 오른쪽 글(굵게 · 작게). 오류는 붉은 글(.warn) */
function Camera({ live, text, small, warn }: { live: boolean; text: string; small?: string; warn?: boolean }) {
  return <div className={`link-camera${live ? ' live' : ''}${warn ? ' warn' : ''}`} data-link-camera>
    <ConnectArt still={!live} />
    <div className="link-camera-copy" role="status">{live && <span className="addf-spin" aria-hidden="true" />}<div><b>{text}</b>{small && <small>{small}</small>}</div></div>
  </div>;
}
const faultText = (f: LinkFault, phone: boolean) => !f ? '' : f.kind === 'failed' ? f.text : f.kind === 'unread' ? T.unread : f.kind === 'wrong' ? (phone ? T.wrongPhone : T.wrong) : T.expired;

/** PC 실기 로봇 추가 「연결」 두 칸(시안 4차 PC 장면 그대로). code = 6 자리 칸(pairflow 의 Code) */
export function PcLinkConnect({ s, keyText, code }: { s: LinkState; keyText: string; code: ReactNode }) {
  const { link } = s, phone = !!link?.phone, [open, setOpen] = useState(false), field = useRef<HTMLDivElement>(null);
  const nets = link?.networks ?? [];
  const openArt = useMemo(() => (s.code ? qrGraphic(linkFromQr(s.code, keyText, s.robotId)) : null), [s.code, keyText, s.robotId]);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!field.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', off);
    return () => removeEventListener('pointerdown', off);
  }, [open]);
  const f = s.fault, warn = !!f, qrStep = link?.step === 'QR';
  const status = s.gone ? s.gone : !phone ? T.openFirst : f ? faultText(f, false) : s.stage ? (s.stage === 'SWITCHING' ? T.switching : T.joined) : s.live ? T.waiting
    : link?.hotspot ? T.hotspotPc : !s.ssid ? T.pickFirst : !qrStep && !s.psk && pskReady('', s.ssid, link?.networks) ? T.openNet : !PSK_OK(s.psk) && !qrStep ? T.pskFirst : s.busy ? 'QR 을 만드는 중' : T.pskFirst;
  const showQr = s.live || f?.kind === 'unread';
  const button = f?.kind === 'wrong' ? [T.repass, s.retry] as const : f?.kind === 'unread' ? [T.again, s.again] as const
    : f ? [T.restart, s.retry] as const : !qrStep ? [T.done, () => void s.submit()] as const : null;
  const ready = phone && !s.busy && SSID_OK(s.ssid.trim()) && pskReady(s.psk, s.ssid, link?.networks);
  // 팀장 12/02 「폰으로 보내기 뒤 보냈다는 알림을 단추 자리에」 · 시안 4차 단추 이름 「입력 완료」 그대로(조정 12/03).
  // 봉한 등록 QR 이 세션에 올라가 폰이 받는 판(QR 단계 · 오류 없음)이면 단추 자리에 확인 칸을 사라지지 않게 둔다. 폰 합류 전 단추는 회색 잠금 + 할 일
  const sent = phone && qrStep && !!link?.sealed && !f;
  const label = button && button[0] === T.done && !phone ? T.phoneFirst : button?.[0];
  return <>
    <section className="addf-card link-qr" data-link-qr={!phone ? 'open' : showQr ? 'setup' : 'blank'}>
      <div className="link-qr-slot">{!phone ? openArt ? <LinkQr art={openArt} label={T.openQr} /> : <Blank />
        : showQr && s.qr ? <LinkQr art={s.qr} label={s.robotId ? T.wifiQr : '로봇 등록 QR'} /> : <Blank />}</div>
      <p className="addf-small" data-u2-left={showQr || undefined}>{!phone ? T.openQr : showQr ? left(s.secs) : T.pickHint}</p>
      {!s.robotId && <p className="addf-small" style={{ textAlign: 'center', marginTop: 8 }} data-link-order>{ORDER}</p>}
    </section>
    <section className="addf-card link-side" data-link-step={link?.step ?? 'PICK'}>
      <div className="link-presence" data-link-phone={phone || undefined}>{PHONE_IC}{phone ? <span>폰 연결됨 · <span translate="no">{link!.phone!.label}</span></span> : T.openApp}{s.robotId && <QrRead robot={s.robotId} />}</div>
      <div className="link-area"><div className="link-stp"><b>1</b>현장 Wi-Fi</div>
        <div className="link-fields" ref={field}>
          <div><span id="link-ssid-lab">망 이름</span>
            <div className="link-net" data-open={open || undefined}>{WIFI_IC}
              <input className="link-net-in" aria-labelledby="link-ssid-lab" role="combobox" aria-expanded={open} aria-controls="link-nets" autoComplete="off" spellCheck={false}
                placeholder={T.pick} value={s.ssid} disabled={!phone || qrStep || s.busy} data-wifi-ssid
                onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
                onChange={(e) => { s.setDraft(e.target.value); s.setPsk(''); }}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== link?.ssid && SSID_OK(v)) s.pick(v); }}
                onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }} />
              <i aria-hidden="true">⌄</i></div></div>
          <div className={open && nets.length ? 'link-hide' : undefined}><span id="link-psk-lab">비밀번호</span>
            <input className="link-net link-psk" type="password" aria-labelledby="link-psk-lab" autoComplete="off" spellCheck={false} maxLength={64} data-wifi-psk
              placeholder={qrStep && link?.sealed && !f ? '•••••••••••••' : T.psk} value={s.psk} disabled={!phone || qrStep || s.busy || !s.ssid}
              onChange={(e) => s.setPsk(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && ready) void s.submit(); }} /></div>
          {open && phone && !qrStep && nets.length > 0 && <div className="link-nets" id="link-nets" role="listbox" aria-label="폰이 찾은 Wi-Fi">
            {nets.map((n) => <div key={n.ssid} role="option" aria-selected={n.ssid === s.ssid} tabIndex={-1} data-link-net={n.ssid}
              onMouseDown={(e) => e.preventDefault()} onClick={() => { s.pick(n.ssid); setOpen(false); }}>
              <b translate="no">{n.ssid}</b><small>{netNote(n)}</small></div>)}</div>}
        </div></div>
      <div className="link-area"><div className="link-stp"><b>2</b>폰 화면을 로봇 얼굴 카메라에 비추기</div>
        <Camera live={s.live && !f} text={status} small={s.live && !f ? (s.robotId || s.stage ? T.moveNext : T.next) : undefined} warn={warn || !!s.gone} /></div>
      {/* 6 자리 입력은 늘 둔다 (팀장 12/03 13:30 「원래 있던 아래 6 자리 코드 입력」 · 앱 열기 QR 단계에도 로봇이 말해 주는 숫자로 바로 등록) */}
      <span className="addf-fill" />
      {code && <div className="link-code" data-link-code>{code}</div>}
      {s.why && <p className="addf-msg" role="alert">{s.why}</p>}
      {button && <button type="button" className={`addf-big link-big${button[0] === T.done && !ready ? ' inactive' : ''}`} data-link-btn={label}
        disabled={button[0] === T.done ? !ready : s.busy} onClick={button[1]}>{label}</button>}
      {!button && sent && <div className="link-sent" role="status" data-link-sent>{SENT_IC}<b>{T.sent}</b><span>·</span><span translate="no">{link!.phone!.label}</span></div>}
    </section>
  </>;
}

/** 폰 「실기 로봇 추가」 연결(시안 4차 폰 · 가로 장면). 망 목록은 Android 찾기(data-wifi-network-scan → fh-wifi-networks)를 세션에 올린다 */
export function PhoneLink({ s, close }: { s: LinkState; close: () => void }) {
  const light = useTheme()[1], { link } = s;
  const [scan, setScan] = useState<string>(), [tether, setTether] = useState<string>(), [scanned, setScanned] = useState(false);
  const [relist, setRelist] = useState(false), [manual, setManual] = useState(false);
  const native = /Android/i.test(navigator.userAgent) && /FootholdApp\//.test(navigator.userAgent);
  const qrStep = link?.step === 'QR', hot = !!link?.hotspot, picking = !qrStep && !hot && !manual && (!link?.ssid || relist);
  useEffect(() => {
    if (!native || !link || qrStep) return;
    const go = () => setScan(Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));
    go();
    const id = setInterval(go, SCAN_EVERY_MS);
    // 찾기 기능이 없는 앱 판(운영자 앱 1.3.x · 결과 이벤트 없음)이 「찾는 중」 에 멈추지 않게: 12 초 안에 결과가 없으면 직접 입력 안내(FIX-LIST 0131 7 · 12)
    const quiet = setTimeout(() => setScanned(true), 12_000);
    return () => { clearInterval(id); clearTimeout(quiet); };
  }, [native, !!link, qrStep]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const got = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.seq !== scan || !Array.isArray(d.items)) return;
      setScanned(true);
      const items = (d.items as NearbyWifiNetwork[]).filter((n) => typeof n?.ssid === 'string' && SSID_OK(n.ssid) && Number.isInteger(n.signal) && n.signal >= 0 && n.signal <= 100 && typeof n.locked === 'boolean').slice(0, 64);
      void s.patch({ networks: items });
    };
    addEventListener('fh-wifi-networks', got);
    return () => removeEventListener('fh-wifi-networks', got);
  }, [scan]);   // eslint-disable-line react-hooks/exhaustive-deps
  const f = s.fault, nets = link?.networks ?? [], picked = nets.find((n) => n.ssid === s.ssid);
  const showQr = (s.live || f?.kind === 'unread') && !!s.qr, qrSide = showQr || qrStep || !!f;
  const status = s.gone ? s.gone : f ? faultText(f, true) : s.stage ? (s.stage === 'SWITCHING' ? T.switching : T.joined) : s.live ? T.waiting : hot ? T.hotspotPhone : !s.ssid ? T.pickFirst : !s.psk && pskReady('', s.ssid, nets) ? T.openNet : T.pskFirst;
  const button = f?.kind === 'wrong' ? [T.repass, s.retry] as const : f?.kind === 'unread' ? [T.again, s.again] as const
    : f ? [T.restart, s.retry] as const : !qrStep && !picking ? [T.done, () => void s.submit()] as const : null;
  const ready = !s.busy && SSID_OK(s.ssid.trim()) && pskReady(s.psk, s.ssid, nets);
  const stp = (n: number, t: string, cls = '') => <div className={`stp${cls}`}><i>{n}</i>{t}</div>;
  const camera = <div className={`camera scan-live${s.live && !f ? '' : ' scan-idle'}${f || s.gone ? ' warn' : ''}`} data-link-camera>
    <ConnectArt still={!(s.live && !f)} />
    <div className="scan-copy" role="status"><b>{status}</b>{s.live && !f && <small>{s.robotId || s.stage ? T.moveNext : T.next}</small>}</div></div>;
  return <section className={`proto pv u2 u2-offer link-phone${light ? ' light' : ''}`} aria-label="실기 로봇 추가" data-pair="link" data-link-step={link?.step ?? 'PICK'}>
    <div className="bgcam" />
    <div className="g dk top"><button className="bk" type="button" aria-label="닫기" onClick={close}>{BACK}</button><b>실기 로봇 추가</b>
      <span className="steps" aria-label="3 단계 중 1 단계" role="img"><i className="on" /><i /><i /></span><span className="stage-label">연결</span></div>
    {scan && <i hidden data-wifi-network-scan={scan} />}
    {tether && <i hidden data-open-tether={tether} />}
    {qrSide ? <div className="g side left" data-link-qr={showQr ? 'setup' : 'blank'}><div className="ph-qr-center">
      <div className="ph-qr">{showQr ? <LinkQr art={s.qr!} label={s.robotId ? T.wifiQr : '로봇 등록 QR'} /> : <Blank />}</div>
      {showQr && <p className="qr-timer" data-u2-left>{left(s.secs)}</p>}</div></div>
    : <div className="g dk side left" data-link-left={picking ? 'list' : 'fields'}>
      {stp(1, hot ? T.hotspot : picking ? '현장 Wi-Fi 고르기' : '현장 Wi-Fi')}
      {picking ? <>
        {nets.length > 0 ? <div className="network-list" role="listbox" aria-label="이 폰이 찾은 Wi-Fi">{nets.map((n) => <button key={n.ssid} type="button" role="option" aria-selected={false} data-link-net={n.ssid}
          onClick={() => { setRelist(false); s.pick(n.ssid); }}><b translate="no">{n.ssid}</b><small>{netNote(n)}</small></button>)}</div>
          : <p className="link-empty" role="status">{native && !scanned ? '주변 Wi-Fi를 찾는 중' : T.noScan}</p>}
        <button type="button" className="field2 hotspot" data-link-hotspot onClick={() => { setRelist(false); s.hotspot(true); }}>{T.hotspot}</button>
        {!nets.length && <button type="button" className="field2 hotspot" data-link-manual onClick={() => { setRelist(false); setManual(true); s.setDraft(''); }}>망 이름 직접 입력</button>}
      </> : <>
        <label className="lab" htmlFor="link-ph-ssid">망 이름</label>
        <input id="link-ph-ssid" className="field2" value={s.ssid} readOnly={!hot && !manual} autoComplete="off" spellCheck={false} data-wifi-ssid placeholder="망 이름"
          onChange={(e) => { s.setDraft(e.target.value); s.setPsk(''); }}
          onClick={() => { if (!hot && !manual) setRelist(true); }}
          onBlur={(e) => { const v = e.target.value.trim(); if ((hot || manual) && v && v !== link?.ssid && SSID_OK(v)) void s.patch({ ssid: v }).then(() => s.setDraft(null)); }} />
        <label className="lab" htmlFor="link-ph-psk">비밀번호</label>
        <input id="link-ph-psk" className="field2" type="password" value={s.psk} maxLength={64} autoComplete="off" spellCheck={false} data-wifi-psk placeholder={T.psk}
          onChange={(e) => s.setPsk(e.target.value)} />
      </>}
    </div>}
    <div className="g dk side right" data-link-right>
      {qrSide && <>{stp(1, showQr ? '현장 Wi-Fi 고르기' : '현장 Wi-Fi')}
        <div className="field2">{showQr && WIFI_IC}<span translate="no">{s.ssid}</span>{showQr && picked && <small>{picked.signal >= 70 ? '신호 좋음' : `${picked.signal}%`}</small>}</div></>}
      {stp(2, '폰 화면을 로봇 얼굴 카메라에 비추기', qrSide ? ' scan-stp' : '')}
      {camera}
      {showQr && !s.robotId && <div className="ph-code"><Digits claim={s.claim} /></div>}
      {hot && !qrSide && <button type="button" className="field2 hotspot-settings" data-link-settings onClick={() => setTether(Date.now().toString(36))}>{T.settings}</button>}
      {s.why && <p className="u2-code-why" role="alert">{s.why}</p>}
      {button && <button type="button" className={`prim in-panel${button[0] === T.done && !ready ? ' inactive' : ''}`} data-link-btn={button[0]}
        disabled={button[0] === T.done ? !ready : s.busy} onClick={button[1]}>{button[0]}</button>}
    </div>
  </section>;
}

/** 폰: 앱 열기 QR 초대로 합류한 한 판. 등록(PC 가 READ 에서 · 또는 6 자리)이 끝나면 그 로봇으로 paired */
export function PhoneLinkStage({ invite, names, cancel, close, paired }: { invite: { code: string; key: string; robot?: string }; names: string[]; cancel?: AbortSignal; close: () => void; paired: (r: RobotSummary) => void }) {
  const name = useMemo(() => nextName(names), []);   // eslint-disable-line react-hooks/exhaustive-deps
  const [why, setWhy] = useState('');
  const s = useLink({ side: 'PHONE', keyText: invite.key, cancel, name, robotId: invite.robot,
    open: (signal) => api.joinPairingLink(invite.code, signal),
    paired: (robot) => {
      if (typeof robot !== 'string') { paired(robot); return; }
      void api.robot(robot, cancel).then(paired, () => setWhy('등록한 로봇을 읽지 못했습니다.'));
    } });
  return <PhoneLink s={why ? { ...s, why } : s} close={close} />;
}
