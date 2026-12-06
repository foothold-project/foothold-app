// 폰 지도 스캔 본체(u14_2): 담당 운영자가 폰으로 로봇을 움직이며 층 지도를 모은다. 입구는 scanentry.tsx(붙이기 끝 · ⋯ «지도 스캔»).
// 꼴 = 시안 u14_2 (proto/screens/u14_2_phone_scan.html): 왼쪽 위 로봇 칩(.tl) · 작은 지도(.sm) · 아래 진행 줄(.sp). 마크업은 시안 그대로, 단추 span 은 button.
// 시안의 조종 판(카메라 · 조이스틱 · 동작 단추 · 걸음 · 말하기 · 정지)은 이 칸이 아니라 폰 조종 화면 몫이라 그리지 않는다(정지는 폰 머리줄 STOP 그대로).
// 조종 중 ⋯ «지도 스캔» 은 over 로 조종 화면 영상 칸 위에 얹는다(시안 배치 · 조종 화면 동작은 그대로).
// 요청은 PC 지도 탭 «지도 만들기»(mapmake.tsx)와 같은 길: 시작 · 끝내기(저장) · 취소 = api.slamDo start · save · cancel, 진행 = 1초마다 api.slam. 시작은 고른 층 + source=point_lio.
// 진행 값(스캔 시간 · 걸은 거리 · 모은 점)은 서버 MappingProgress 그대로이고 이상한 값은 칸째 뺀다. 서버에 멈춤(pause) 길이 없어 시안의 멈춤 단추는 두지 않는다.
// 위치 인식은 점 색만(글은 app-lx 기준값 대기 · mai 11/30 17:58). 이 파일은 주행 명령을 만들지 않는다.
// 시안 밖(같은 결로 새로 그림): 시작 전 칸(층 고르기 · 스캔 시작, 시안 .dlg), 오른쪽 «취소» · «닫기»(시안 .col 단추), 상태 · 오류 한 줄(u142.app.css)
// 취소 = PC 스캔 화면과 같은 확인(한 번 더 누름 「버리고 취소」 · CANCEL_LABEL · CANCEL_YES) · 같은 slam/cancel · 끝나면 같은 글 「취소함」(W148)
import { PHONE_V4 } from '../menu';
import { useEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { batPct, lost } from '../fake';
import type { MappingProgress } from '../../../contracts/ts';
import '../proto/ui.pv.css';
import '../proto/light.pv.css';
import './u142.css';
import './u142.app.css';
import { api, type ApiFail } from '../api';
import type { Robot, User } from '../fake';
import { useTheme } from '../theme';
import { ISLE_IC, TOAST_MS, useToast } from '../proto/toasts';
import type { Place } from './maps';
import { CANCELED_TEXT, CANCEL_LABEL, CANCEL_YES, CUT, LIO_RESTART, SETTLING, actFail, liveSig, clock, failText, makers, meters, notStarted, notStartedLine, plainReason, points, SCAN_POLL_MS, useLioRestart, useSettling } from './mapmake';
import { rt, useRt } from '../rt';
import { SlamGrid, addTrail, useSlamLive } from './slammap';
import type { Pose } from '../drivemedia';
import { useLang, type Lang } from '../lang';
import { placeLabel } from './u7/map-names';
import { ScanNextDlg, scanAfterOpen, scanOff } from './scanentry';
import { mapPick } from './phonev5map';

/** 조회를 이어가는 상태(그 밖 = 끝남) · 진행 화면을 여는 상태 */
const LIVE = new Set(['STARTING', 'RUNNING', 'SAVING', 'FINALIZING', 'UNKNOWN']), OPEN = new Set([...LIVE, 'FAILED']);
const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const WALK = [['elapsed_s', 'time', '스캔 시간', clock], ['distance_m', 'dist', '걸은 거리', meters], ['point_count', 'points', '모은 점', points]] as const;
/** 층 이름: 현장 · 건물 · 층을 PC 와 같은 placeLabel 로(앞 이름이 뒤 이름에 들어 있으면 한 번만 · 영어면 영어 이름) · 폰은 띄어쓰기로 잇는다 */
export const placeName = (p: Place | undefined, lang: Lang) => (p ? placeLabel(p, lang, ' ') : '다른 층');
const STATE_TEXT: Partial<Record<MappingProgress['status'], string>> = {
  STARTING: '로봇이 곧 지도를 만들기 시작합니다.', RUNNING: '로봇을 천천히 움직이세요.',
  SAVING: '지도를 저장하는 중… 마무리까지 시간이 걸릴 수 있습니다.', FINALIZING: '지도를 저장하는 중… 마무리까지 시간이 걸릴 수 있습니다.',
  SAVED: '스캔한 지도를 저장했습니다. PC 지도 탭에서 확인하세요.',
};   // 상태는 한 자리(W170): 칩 「지도 스캔 중」 = RUNNING 만 · 그때 가운데는 할 일만. 시작 · 저장 · 저장함은 칩이 「지도 스캔」 이라 가운데 글이 상태를 말함
// CANCELLED 는 상태 줄이 아니라 취소한 그 화면에 섬 「취소함」 을 TOAST_MS 동안(PC u7/scan 과 같음 · W150)
/** 고르기 칸이 떠 있는 동안 조회 간격(다른 기기가 그 로봇 스캔을 시작하면 고르기 대신 그 세션 · mai 04:44 · W150) */
const PICK_POLL_MS = 2000;
/** 4 판 저장 섬(시안 sc3): 「<층> 지도를 저장했습니다. PC 지도 탭에서 다듬을 수 있습니다.」 */
const savedLine = (floor: string) => `${floor} 지도를 저장했습니다. PC 지도 탭에서 다듬을 수 있습니다.`;
/** 받은 범위만 보관(RECEIVED_ONLY · 최종 자세 미확인): 서버는 이 판도 바로 승인해 지도 목록에 올린다(mapping_storage · 팀장 12/04 17:54) */
const receivedLine = (floor: string) => `${floor} 지도를 받은 범위만 저장했습니다. 마무리 저장은 확인되지 않았습니다.`;
/** 저장을 확인하면 이만큼 저장 섬을 보인 뒤 저절로 폰 지도 탭의 그 층으로(팀장 「스캔 한 번이면 만든 지도는 앱 지도 탭에 바로」 · Codex 12/06 17:46 막음 4) */
export const SAVED_GO_MS = 1500;
const SAVED_SET = new Set(['SAVED', 'RECEIVED_ONLY']);
export const SCAN_HINT = '시작한 뒤 조종 화면으로 로봇을 천천히 움직이고, 다 돌면 스캔 끝내기를 누릅니다.';

const Ic = ({ s, children }: { s: number; children: ReactNode }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px` }} aria-hidden="true">{children}</svg>;
const X = <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>, BACK = <path d="m15 18-6-6 6-6" />;
const DRIVE_IC = <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /></>;

/** 몰며 스캔 겹(over)이 스캔 중인 로봇(W80): 조종 화면 칩 「지도 스캔 중」(시안 u14_2) · 「지도로」 를 연다. 보이기만 · 명령 0 */
const scanning = new Map<string, MappingProgress['status']>(), scanSubs = new Set<() => void>();
const scanTell = () => scanSubs.forEach((f) => f());
const scanSub = (f: () => void) => { scanSubs.add(f); return () => { scanSubs.delete(f); }; };
export const useScanLive = (id: string) => useSyncExternalStore(scanSub, () => scanning.has(id));
/** 겹의 지금 스캔 단계(W172): 조종 화면 칩 「지도 스캔 중」 은 RUNNING 일 때만(이 파일 ScanFrame 칩과 같은 규칙 · W170) */
export const useScanRunning = (id: string) => useSyncExternalStore(scanSub, () => scanning.get(id) === 'RUNNING');

/** 화면 틀(시안 u14_2 바탕 + 왼쪽 위 로봇 칩 + 오른쪽 단추 줄). robot 이 없으면 칩 없이 */
/** over = 조종 화면 영상 칸 위 겹(시안 u14_2 그대로 조종 판 위): 바탕 · 로봇 칩 없이(칩 자리는 조종 화면 상태 줄), 제 칸만 손가락을 받는다 */
export function ScanFrame({ robot, live, side, over, children }: { robot?: Robot; live?: boolean; side?: ReactNode; over?: boolean; children?: ReactNode }) {
  const light = useTheme()[1];
  return <section className={`proto pv u142${over ? ' u142-over' : ''}${light ? ' light' : ''}`} aria-label="지도 스캔" data-scan={robot ? '' : undefined} data-scan-panel>
    {robot && !over && <div className="tl">
      <div className="g dk row" style={{ left: '12px', top: '12px', height: '44px', padding: '0 12px 0 7px', gap: '9px' }}>
        <span style={{ width: '30px', height: '30px', borderRadius: '10px', background: 'var(--pr)', position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}>
          <Ic s={17}><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></Ic>
          <span className="op"><Ic s={10}><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></Ic></span></span>
        <span className="chipnum" translate="no">{robot.name}</span>
        {ok(robot.battery) && <span className="bat" style={{ marginLeft: 0, '--soc': `${Math.min(100, robot.battery)}%` } as CSSProperties} data-scan-bat><i />{batPct(robot.battery)} %</span>}
        <span style={{ fontSize: '12px', marginLeft: '2px', fontWeight: 700, color: '#18a07e' }} data-scan-chip>{live ? '지도 스캔 중' : '지도 스캔'}</span>
      </div>
    </div>}
    {side && <div className="col">{side}</div>}
    {children}
  </section>;
}
/** 오른쪽 단추(시안 .col 의 «지도로» 결) */
export const SideBtn = ({ ic, text, ...p }: { ic: ReactNode; text: string } & ButtonHTMLAttributes<HTMLButtonElement>) =>
  <button type="button" className="g dk btn" style={{ height: '44px', borderRadius: '14px' }} {...p}><Ic s={18}>{ic}</Ic>{text}</button>;
export const CLOSE_IC = BACK;

/** 작은 지도(시안 u14_2 .sm · u7_6 결 · W74): 스캔하는 동안 쌓이는 지도를 그때그때. PC 지도 스캔 화면(W70)과 같은 받기(useSlamLive) · 같은 그리개(SlamGrid mini):
 *  본 바닥 · 벽(2D 조각) · 라이다 점(3D 칸을 위에서) · 걸은 길(받은 로봇 위치를 이은 선) · 로봇 점. 아직 받은 것이 없으면 「지도 쌓는 중」 + 가운데 로봇 점 */
export const MINI_WAIT = '지도 쌓는 중';
export function MiniMap({ robot, p, conf }: { robot: string; p: MappingProgress; conf?: number | null }) {
  const pic = useSlamLive(robot, p), [trail, setTrail] = useState<{ key: string; tr: readonly Pose[] }>({ key: '', tr: [] });
  const key = `${pic.sid ?? ''}/${pic.rev ?? 0}`;   // 세션 · 판이 바뀌면 걸은 길도 처음부터(useSlamLive 가 그림을 비우는 것과 같은 때)
  useEffect(() => setTrail((t) => { const base = t.key === key ? t.tr : []; const tr = addTrail(base, pic.pose); return tr === t.tr && t.key === key ? t : { key, tr }; }), [pic.pose, key]);
  const map = pic.patches.length > 0 || pic.n > 0, draw = map || !!pic.pose;
  return <div className="sm" data-scan-map>
    <div style={{ position: 'absolute', inset: 0 }} data-slam-view="2d">{draw && <SlamGrid pic={pic} legend={false} mini trail={trail.key === key ? trail.tr : []} />}
      {!draw && <i className="u142-dot" aria-hidden="true" data-scan-dot />}
      {!map && <p className="u142-empty" role="status" data-scan-wait>{MINI_WAIT}</p>}</div>
    {/* 위치 인식 글(수 · 「좋음」 같은 등급)은 app-lx 기준값이 정해질 때까지 숨기고 점 색만 둔다 */}
    {ok(conf) && <div className="h" data-scan-conf role="img" aria-label="위치 인식"><i style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', background: '#2fd39a' }} data-scan-conf-dot /></div>}
  </div>;
}

/** choose = 로봇 고르기 칸(연결 화면 ScanPanel · mai 04:08): 열린 세션이 없을 때 시작 칸 자리에 · 열린 세션이 있으면 건너뜀(mai 04:44).
 *  hold = 이 화면이 섬 「취소함」 을 보이는 동안(고르기 칸 섬 글은 쉼 · 알림 한 자리 W150) */
export function PhoneScan({ user, robot, places, cancel, close, choose, over }: { user: User; robot: Robot; places: Place[]; cancel?: AbortSignal; close?: () => void; choose?: (hold: boolean) => ReactNode; over?: boolean }) {
  const mine = makers(user, [robot]).length > 0, lang = useLang();
  const [prog, setProg] = useState<MappingProgress | null | undefined>(), [n, setN] = useState(0), [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(''), [ask, setAsk] = useState(false), [poll, setPoll] = useState('');   // poll = 조회 실패 한 줄(다음 조회가 되면 지움 · 동작 답 msg 와 따로)
  useRt();   // 서버 끊김 = 동작 단추 회색 · 보낸 것 0 · 알림은 앱 「서버 연결 끊김 · 다시 연결 중」 한 줄만(PC scan.tsx serverDown 과 같은 규칙 · GATE 34194de4)
  const linkAt = rt.link().at, down = linkAt === 'lost' || linkAt === 'denied';
  const dropped = useRef('');   // 취소한 «시작 안 됨» 세션(같은 CANCELLED 가 다시 와도 시작 칸으로)
  const picks = useRef(false); picks.current = !!choose;   // 고르기 칸이 있는 동안은 세션이 없어도 조회를 잇는다(W150)
  const [floor, setFloor] = useState(() => (places.find((x) => x.floor.id === robot.location?.floor_id) ?? places[0])?.floor.id ?? '');
  // 1초마다 조회(진행 중인 동안만). 언마운트는 AbortSignal 로 진행 중 요청까지 거둔다
  useEffect(() => {
    if (!mine) return;
    const ac = new AbortController(), off = () => ac.abort();
    let t: ReturnType<typeof setTimeout> | undefined;
    cancel?.addEventListener('abort', off);
    const go = async () => {
      try {
        const x = (await api.slam(robot.id, ac.signal)) ?? null;
        if (ac.signal.aborted) return;
        setProg(x); setPoll('');
        if (x && LIVE.has(x.status)) t = setTimeout(go, SCAN_POLL_MS);
        else if (picks.current) t = setTimeout(go, PICK_POLL_MS);   // 고르기 칸이 떠 있는 동안 다른 기기가 연 세션을 받으면 고르기 대신 그 세션(W150 · run7 「저절로 안 바뀜」)
      } catch (e) {
        const f = e as ApiFail;
        if (f.code === 'CANCELED' || ac.signal.aborted) return;
        setPoll(`진행 상황을 받지 못했습니다. ${f.message}`);
        if (f.status === 0 || f.status >= 500) t = setTimeout(go, 1000);
        else if (picks.current) t = setTimeout(go, PICK_POLL_MS);
      }
    };
    go();
    return () => { ac.abort(); clearTimeout(t); cancel?.removeEventListener('abort', off); };
  }, [robot.id, n, mine, cancel]);   // 세션 신호가 바뀌면 새 신호에 묶는다
  // 취소 성공 = 섬 「취소함」 을 PC 와 같은 시간(TOAST_MS)만큼(폰 띠는 저절로 사라지지 않아 여기서 거둠 · W150 run7 「폰은 취소 뒤 취소함 없음」)
  const [done, setDone] = useState(0);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(0), TOAST_MS); return () => clearTimeout(t); }, [done]);
  useToast('scan-done', done && !down ? <span data-tone="ok" data-scan-isle data-scan-done>{ISLE_IC.done}{CANCELED_TEXT}</span> : null);
  const inflight = useRef(0);   // 답을 기다리는 동작 수(취소는 끝내기와 겹칠 수 있음)
  const act = async (op: 'start' | 'save' | 'cancel', at = floor) => {
    if (down || (busy && op !== 'cancel')) return;   // 서버 끊김 = 보내지 않음 · 취소는 끝내기 답을 기다리는 중에도 보낸다(W134)
    inflight.current++; setBusy(true); setMsg(''); setAsk(false);
    try {
      const x = await api.slamDo(robot.id, op, op === 'start' ? { floor_id: at, source: 'point_lio' } : { session_id: prog!.session_id }, liveSig(cancel));
      if (op === 'cancel' && notStarted(prog)) dropped.current = prog!.session_id;
      if (op === 'cancel') setDone(Date.now());
      setProg(x);
    }
    catch (e) { const f = e as ApiFail; setMsg(f.code === 'CANCELED' ? CUT : actFail(f)); }   // 거둠도 글 한 줄
    finally { if (--inflight.current <= 0) { inflight.current = 0; setBusy(false); } setN((k) => k + 1); }
  };

  // 스캔이 시작되지 않음(서버가 시작을 막고 CANCELLED · error_code) = PC 와 같이 열린 화면 · 한 줄 「스캔이 시작되지 않음 · 할 일」 · 다시 시작 · 취소(GATE 34194de4 · mai 03:45)
  const settle = useSettling(mine ? prog : null);   // 시작 뒤 30 초 위치 맞추는 중 = 실패 글 · 빨간 줄 없음(LIST 07 · PC u7 과 같은 판정)
  const nost = mine && notStarted(prog) && prog!.session_id !== dropped.current && !settle;
  const p = mine && prog && (OPEN.has(prog.status) || nost) ? prog : null, conf = robot.location?.confidence;
  const live = !!over && !!p && !nost && LIVE.has(p.status);
  const lioSeen = useLioRestart(p);   // 아래 이른 return 앞(훅 차례)
  useEffect(() => { if (!live) return; scanning.set(robot.id, p!.status); scanTell(); return () => { scanning.delete(robot.id); scanTell(); }; }, [live, robot.id, p?.status]);
  // 세션이 있던 화면은 끝나도(취소 · 저장) 고르기로 되돌리지 않음 · 그 로봇 연결이 끊기면 다시 고르기(PC u7/scan seen · offIdle 과 같음 · W148)
  const [seen, setSeen] = useState(false); useEffect(() => { if (p) setSeen(true); }, [!!p]);   // eslint-disable-line react-hooks/exhaustive-deps
  const picking = !!choose && (!seen || scanOff(robot));
  // 이 화면이 지켜본 스캔의 저장 확인(SAVED · RECEIVED_ONLY) = 저장 섬을 잠깐 보인 뒤 저절로 지도 탭의 그 층으로(세션마다 한 번 · 「지도 보기」 는 바로 가기)
  const toMap = () => { mapPick.floor = prog?.floor_id ?? ''; location.hash = '#/map'; close?.(); };
  const goRef = useRef(toMap); goRef.current = toMap;
  const wentFor = useRef(''), autoGo = PHONE_V4.on && !!over && !p && seen && SAVED_SET.has(prog?.status ?? '') && mine ? prog!.session_id : '';
  useEffect(() => {
    if (!autoGo || wentFor.current === autoGo) return;
    const t = setTimeout(() => { wentFor.current = autoGo; goRef.current(); }, SAVED_GO_MS);
    return () => clearTimeout(t);
  }, [autoGo]);
  // 취소 단추(PC 와 같은 확인): 처음 누름 = 「버리고 취소」 로 바뀜 · 한 번 더 = slam/cancel. 서버 끊김 = 회색 · 보낸 것 0
  const cancelText = ask ? CANCEL_YES : CANCEL_LABEL, cancelProps = { 'aria-disabled': down || undefined, 'data-scan-cancel': ask ? 'yes' : '',
    onClick: () => { if (down) return; if (ask) act('cancel'); else setAsk(true); } };
  // over(조종 화면 위): 층 이름 · «스캔 중» 한 줄은 빼고(가운데 영상 안내와 겹침 · 진행 줄이 스캔 중을 보임) 다른 상태 · 오류만. 진행 줄은 시안대로 「스캔 끝내기」 만(멈춤 .p1 은 서버 길이 없어 숨김 · mai 17:22), 닫기는 시작 칸 안(오른쪽 위는 조종 화면 보기 단추 자리)
  // 연결 화면 칸(over 아님): 「몰며 스캔」 = 이 로봇 조종 화면 + 그 위 스캔 겹(같은 조종 길 · 같은 스캔 계약)
  const side = over ? null : <>{p && <SideBtn ic={X} text={cancelText} {...cancelProps} />}
    {mine && robot.online && !(picking && !p) && <SideBtn ic={DRIVE_IC} text="몰며 스캔" onClick={() => scanAfterOpen(robot.id)} data-scan-drive />}
    {close && <SideBtn ic={BACK} text="닫기" onClick={close} data-scan-close />}</>;
  // 실기가 아님 = 막는 글 대신 다음 일 단추(로봇 연결)
  if (!mine) return <ScanFrame robot={robot} side={side} over={over}><ScanNextDlg robot={robot} close={over ? close : undefined} /></ScanFrame>;
  const walk = p && !nost ? WALK.filter(([k]) => ok(p[k])) : [];
  const lioRe = lioSeen && (p!.status === 'RUNNING' || p!.status === 'UNKNOWN' || p!.status === 'STARTING');   // Point-LIO 재시작: 그 스캔이 끝날 때까지 이 한 줄(W123)
  const said = lioRe ? LIO_RESTART : settle ? `${SETTLING} · 로봇을 움직이지 마세요` : nost ? notStartedLine(prog!) : prog ? (prog.status === 'FAILED' ? failText(prog) : prog.status === 'UNKNOWN' ? plainReason(prog.reason ?? '') || '로봇 상태를 확인하지 못했습니다. 끝내거나 취소하세요.' : SAVED_SET.has(prog.status) && PHONE_V4.on ? (prog.status === 'SAVED' ? savedLine : receivedLine)(placeName(places.find((x) => x.floor.id === prog.floor_id), lang)) : STATE_TEXT[prog.status]) : null;
  const end = p && !nost && !settle && (p.status === 'RUNNING' || p.status === 'UNKNOWN' || p.status === 'FAILED');   // 위치 맞추는 중 = 저장할 것이 없음(Codex 22:37 07)
  const bad = nost || (!lioRe && !settle && !!prog && (prog.status === 'FAILED' || prog.status === 'UNKNOWN'));
  const shown = msg || (down ? '' : poll);   // 서버 끊김 중 조회 실패 글은 앱 한 줄이 말함
  // 알림 한 자리 · 한 줄(W150 · C1 · 차례 = 서버 끊김 > 로봇 연결 끊김 > 나머지): 서버 끊김 = 앱 띠 한 줄 · 상태를 받은 뒤 끊긴 로봇 = 앱 「K-01 연결이 끊겼습니다 …」 한 줄 →
  // 이 화면 글은 쉼. 그 밖에는 동작 답 · 조회 실패 > 상태 글 > 확인 중 가운데 하나만
  const quiet = down || lost(robot);
  const savedIsle = PHONE_V4.on && !!over && !p && seen && SAVED_SET.has(prog?.status ?? '') && !msg;   // 폰 4 판 sc3: 저장 문장 = 위쪽 섬(시작 칸은 숨김) · 단추 = 지도 보기(폰 5 판 지도 탭) · 닫기
  const line: [string, boolean, Record<string, string>] | null = quiet || savedIsle ? null : shown ? [shown, true, {}]
    : said && (lioRe || !(over && prog!.status === 'RUNNING')) ? [said, bad, { 'data-scan-state': '', ...(lioRe ? { 'data-lio-restart': '' } : {}), ...(nost ? { 'data-scan-notstarted': '' } : {}) }]
    : prog === undefined ? ['진행 상황을 확인하는 중…', false, {}] : null;
  return <ScanFrame robot={robot} live={!!p && !nost && p.status === 'RUNNING'} side={side} over={over}>
    {p && !nost && <MiniMap robot={robot.id} p={p} conf={conf} />}
    <div className="u142-says">
      {p && !over && <span className="u142-say" data-scan-floor-name>{placeName(places.find((x) => x.floor.id === p.floor_id), lang)}</span>}
      {line && <p className={`u142-say${line[1] ? ' bad' : ''}`} role={line[0] === shown ? 'alert' : 'status'} {...line[2]}>{line[0]}</p>}
    </div>
    {p && <div className="sp" aria-label="스캔 진행">
      {walk.map(([k, key, name, f]) => <div className="k" key={k} data-walk={key}>{f(p[k] as number)}<small>{name}</small></div>)}
      {/* 시안 .p1 = 스캔 일시정지. 서버에 멈춤 길이 없어 숨김(mai 17:22 결정 4). 서버가 멈춤(pause) 길을 더하면 .p1 멈춤 단추를 되살린다.
          조종 화면 겹의 취소 = 글 단추 「취소」(✕ 아이콘만이면 멈춤처럼 보임 · 폰에 취소 길이 없던 것 W148 · PC 와 같은 확인) */}
      <div className="bb">
        {/* 조종 화면 겹은 취소도 여기(오른쪽 단추 줄이 없음) · 시작 안 됨: 끝낼 것이 없음 → 그 자리 = 다시 시작(새 slam/start · 같은 층 · PC 와 같음) */}
        {over && <button type="button" className="p1 u142-wide" {...cancelProps}>{cancelText}</button>}
        {end && <button type="button" className="p2" id="go-end" disabled={busy} aria-disabled={down || undefined} onClick={() => act('save')}><Ic s={15}><path d="M20 6 9 17l-5-5" /></Ic>스캔 끝내기</button>}
        {nost && <button type="button" className="p2" disabled={busy || scanOff(robot)} aria-disabled={down || undefined} onClick={() => act('start', p.floor_id)} data-scan-restart><Ic s={15}><path d="M8 5v14l11-7z" /></Ic>다시 시작</button>}</div>
    </div>}
    {prog !== undefined && !p && picking && choose?.(!!done && !down)}
    {savedIsle && <div className="p4-isle ok" role="status" data-scan-saved><span className="iic"><Ic s={15}><path d="M20 6 9 17l-5-5" /></Ic></span><span className="tx">{said}</span>
      {/* 폰 5 판 지도 탭: 저장한 스캔 지도를 바로 본다(Codex 12/06 17:0x 막음 3 · 팀장 「앱 지도 탭에 바로」) */}
      <button type="button" className="ib" onClick={toMap} data-scan-view-map>지도 보기</button>
      {close && <button type="button" className="ib" onClick={close} data-scan-close>닫기</button>}</div>}
    {prog !== undefined && !p && !picking && !savedIsle && <div className="g dk dlg" aria-label="스캔 시작">{/* 유리 = 고르기 칸과 같은 .g.dk(W155) */}
      <div className="h">지도 스캔 · {robot.name}</div>
      {(!over || PHONE_V4.on) && <div className="s">{SCAN_HINT}</div>}
      {PHONE_V4.on && over ? <div className="p4-floors" role="radiogroup" aria-label="층">{/* 폰 4 판 sc1: 층 칩(시안) · 새 층 만들기는 PC 지도 탭(폰 범위 밖) */}
        {places.map((x) => <button key={x.floor.id} type="button" role="radio" aria-checked={floor === x.floor.id} className={floor === x.floor.id ? 'on' : undefined} disabled={busy} onClick={() => setFloor(x.floor.id)} data-scan-floor-chip={x.floor.id}>{placeName(x, lang)}</button>)}</div>
      : <label className="u142-field"><span>층</span>
        <select data-scan-floor value={floor} disabled={busy} onChange={(e) => setFloor(e.target.value)}>
          {places.map((x) => <option key={x.floor.id} value={x.floor.id}>{placeName(x, lang)}</option>)}</select></label>}
      {scanOff(robot) && <p className="u142-line" role="alert">로봇이 연결되어 있지 않습니다.</p>}
      <div className="bts">{over && close && <button type="button" className="dsec" onClick={close} data-scan-close>닫기</button>}
        <button type="button" className="dpri" disabled={busy || scanOff(robot) || !floor} aria-disabled={down || undefined} onClick={() => act('start')}>스캔 시작</button></div>
    </div>}
  </ScanFrame>;
}
