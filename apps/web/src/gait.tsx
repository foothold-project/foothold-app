// 걷기 모드 넷(Classic · Sports · START · AME-2) 칸과 Shift+1~4 (u03 · 11-28, 계약 #525 ScreenGait · GaitState · GaitResult).
// PC 서버 경유 조종(serverdrive)과 폰 조종(drive «정책» 시트)이 같이 쓴다. 보내기는 rt.gait, 지금 모드 · 쓸 수 있는 모드 · 결과는 로봇이 보고한 state 로만.
// 결과 SUCCEEDED 에서만 «바꿨습니다» · 서버 접수 · RUNNING 은 «바꾸는 중». 지금 서버는 GAIT_UNSUPPORTED(501)로 거절하므로 받은 척하지 않고 까닭 한 줄.
// 움직이는 중 · 조종권 없음 · 잠금 · 바꾸는 중이면 보내지 않고 까닭. STOP 은 이 칸과 따로라 언제나 먼저(바꾸는 중에도 눌림)
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import { rt, useLive } from './rt';
import { en, langPref } from './lang';
import type { GaitName } from '../../contracts/ts';

// 스캔 중 걷기 모드 잠금(W132 · mai 03:06 · app-lx 03:08): 지도 스캔이 녹화 중 · 잠시 멈춤이면 모드 단추 회색 · 누름 = 아무것도 안 보냄 · 글 없음.
// 스캔 시작 때 Classic 은 서버가 slam/start 안에서 바꿈(화면은 걸음 바꾸기를 따로 부르지 않음). 값 = 스캔 화면 · 데모 재생이 알려 주는 것 + 조종 중이면 GET slam 3 초마다(실기)
export const SCAN_LIVE = new Set(['STARTING', 'RUNNING', 'UNKNOWN']);
const scanning = new Map<string, boolean>(), scanSubs = new Set<() => void>();
export const setScanning = (id: string, on: boolean) => { if ((scanning.get(id) ?? false) === on) return; scanning.set(id, on); scanSubs.forEach((f) => f()); };
const scanSub = (f: () => void) => { scanSubs.add(f); return () => { scanSubs.delete(f); }; };
/** 이 로봇이 지금 스캔 중(녹화 · 잠시 멈춤). poll = 서버에 직접 물음(조종 중인 실기만) */
export function useScanning(id: string, poll: boolean) {
  const on = useSyncExternalStore(scanSub, () => scanning.get(id) ?? false);
  useEffect(() => {
    if (!poll || !id) return;
    const ac = new AbortController(); let t: ReturnType<typeof setTimeout> | undefined;
    const go = async () => {
      try { const x = await api.slam(id, ac.signal); if (!ac.signal.aborted) setScanning(id, !!x && SCAN_LIVE.has(x.status)); } catch { /* 모르면 그대로(막지도 풀지도 않음) */ }
      if (!ac.signal.aborted) t = setTimeout(go, 3000);
    };
    go();
    return () => { ac.abort(); clearTimeout(t); };
  }, [id, poll]);
  return on;
}

export const GAITS = [
  { g: 'classic', name: 'Classic', n: 1 }, { g: 'sport', name: 'Sports', n: 2 }, { g: 'start', name: 'START', n: 3 }, { g: 'ame2', name: 'AME-2', n: 4 },
] as const satisfies readonly { g: GaitName; name: string; n: number }[];
const NAME = Object.fromEntries(GAITS.map((x) => [x.g, x.name])) as Record<GaitName, string>;
const BY_CODE: Record<string, GaitName> = Object.fromEntries(GAITS.map((x) => [`Digit${x.n}`, x.g]));
/** Shift+1~4(다른 수정 키 없이) → 모드. 숫자 줄 물리 키(e.code)라 자판 배열과 무관 */
export const gaitKey = (e: KeyboardEvent): GaitName | undefined => (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey ? BY_CODE[e.code] : undefined);
/** 모드 설명 한 줄(시안 u1 걷기 칸 둘째 줄 · u6 임무 칩) */
export const GAIT_NOTE: Record<string, string> = { classic: '평지 기본', sport: '빠른 걷기', start: '험지 기본', ame2: '준비 중' };
/** 지금 모드를 모름: 로봇 보고가 없음(에이전트 연결 끊김 포함). 화면이 기본값(Sports)을 지어내지 않는다(W115 · app-lx 23:57 · 에이전트가 늘 보고 · 재부팅 기본 Sports 는 에이전트 몫) */
export const GAIT_UNKNOWN = '모름';
/** 화면에 보일 지금 모드 = 연결 중(ONLINE) 로봇이 보고한 값. 연결 끊김 = null(「모름」).
 *  팀장 12/03 14:53: 앉아 있는 동안처럼 연결 중인데 보고가 비면 이 로봇이 마지막으로 알린 모드를 그대로(실제 모드가 오면 바로 그 값). 처음부터 모르면 「모름」(11/30 규칙)
 *  다리 쥔 쪽(control 순정 ↔ 저수준, 모름은 빼고)이 바뀌면 기억을 지운다: 저수준 엎드림에 옛 Sports, 순정으로 돌아온 뒤 옛 AME-2 가 남지 않게(Codex 12/03) */
const lastGait = new Map<string, GaitName>(), lastCtl = new Map<string, string>();
export const gaitShown = (s: { connection?: string | null; control?: string | null; gait?: { gait?: GaitName | null } | null } | null | undefined, id?: string): GaitName | null => {
  if (s?.connection !== 'ONLINE') return null;
  const g = s.gait?.gait ?? null;
  if (id == null) return g;
  const ctl = s.control ?? null;   // 모름(null)은 바뀜으로 보지 않음: 순정 ↔ 저수준 둘 사이만
  if (ctl === 'FACTORY' || ctl === 'LOWLEVEL') { if (lastCtl.has(id) && lastCtl.get(id) !== ctl) lastGait.delete(id); lastCtl.set(id, ctl); }
  if (g) { lastGait.set(id, g); return g; }
  return lastGait.get(id) ?? null;
};
/** 팀장 15:29 「START 칩 늦음」: 실행기가 이 요청의 정책 키를 받았다고 회신했고(gait_result RUNNING · RUNNER_STARTED · gait start | ame2)
 *  저수준으로 넘어가 일어서는 중(control LOWLEVEL · 자세 TRANSITIONING · 모드 보고 없음)이면 그 정책 이름으로 「START 준비 중」.
 *  정책 이름이 없는 전환(리모컨 위+Start 등)은 짐작하지 않고 그대로 「모름」(팀장 12/01 00:30 · Codex 12/03 반려) */
export const gaitEntering = (s: { connection?: string | null; control?: string | null; gait?: { gait?: GaitName | null } | null; posture?: { state?: string | null } | null; gait_result?: { gait?: GaitName | null; status?: string | null; code?: string | null } | null } | null | undefined): GaitName | null => {
  if (s?.connection !== 'ONLINE' || s.control !== 'LOWLEVEL' || s.gait?.gait || s.posture?.state !== 'TRANSITIONING') return null;
  const r = s.gait_result;
  return r?.status === 'RUNNING' && r.code === 'RUNNER_STARTED' && (r.gait === 'start' || r.gait === 'ame2') ? r.gait : null;
};
export const GAIT_ENTERING = (g: GaitName) => `${NAME[g]} 준비 중`;
/** 칩 글: 준비 중이면 「START 준비 중」, 아니면 gaitShown 의 모드 이름 · 「모름」 */
export const gaitText = (s: Parameters<typeof gaitEntering>[0], id?: string) => {
  const g = gaitShown(s, id), e = gaitEntering(s);
  return e ? GAIT_ENTERING(e) : g ? NAME[g] : GAIT_UNKNOWN;
};
/** 시험용: 기억한 마지막 모드를 지움 */
export const forgetGaits = () => { lastGait.clear(); lastCtl.clear(); };
/** 스캔 중 걷기 모드 단추 · Shift+1~4 를 누르면(보내지 않음 · W132 잠금) 보이는 까닭(LIST 03) */
export const SCAN_GAIT_LOCK = '스캔하는 동안에는 걷기 모드를 바꾸지 않습니다. 스캔을 끝낸 뒤 바꾸세요.';
export const GAIT_KEYS = 'Shift+1~4 걷기 모드 (Classic · Sports · START · AME-2)';
/** 보낸 뒤 이 시간 안에 로봇 결과가 없으면 «결과를 받지 못함». 모든 로봇 · 모드 같음: 에이전트가 30 초 뒤 FAILED GAIT_TIMEOUT 을 보내므로
 *  그 경계에서 결과를 놓치지 않게 35 초 (A7 3 판 fff42c96 25 초 → app-lx 11/30 19:15 ame2sim c4ce1c1f 30 초) */
export const GAIT_WAIT_MS = 35000;
/** 시뮬 · 데모: 바꾼 뒤 손 뗌 한 번이 있어야 움직임(에이전트가 바꾸는 1 초 동안 입력을 버림 · 정지 잠금은 걸지 않음) */
export const GAIT_RELEASE_NOTE = '막대를 한 번 뗀 뒤 움직입니다';
/** 시뮬 · 데모 모드 칸 설명(A7 · 시뮬에는 Unitree 순정 걸음이 없음) */
export const SIM_GAIT_NOTE = '시뮬은 두 모드 모두 같은 정본 ONNX 로 걷는다';
/** 바꾸는 중(RUNNING) 단계 글: 실기 순정 → START */
// RUNNER_SENT 는 고른 모드 이름으로(조정 15:51 · Jetson AME-2 대조: AME-2 로 갈 때도 「START 를 보냄」 이 나왔음). 이름 없는 모드는 「실행기에 보냄」
const RUNNER_SENT: Record<string, string> = { start: '실행기에 START 를 보냄', ame2: '실행기에 AME-2 를 보냄' };
const STEP: Record<string, string> = { RUNNER_SENT: '실행기에 보냄', RUNNER_STARTED: '실행기 시작 · 정책 확인 중',   // A7 3 판: SENT → STARTED → SUCCEEDED (3~5 초)
  GAIT_LOADING: '정책 불러오는 중', GAIT_WAITING_POSTURE: '자세 잡기를 기다리는 중' };   // 시뮬 AME-2 (app-lx 19:15 · c4ce1c1f)
/** 로봇이 보낸 쓸 수 있는 모드가 빈 목록(시뮬 등) = 바꾸기 단추 꺼짐 · 까닭 */
/** 다리를 쥔 쪽(로봇 보고 state.control · 계약 ControlMode). 보고가 없으면 짐작하지 않고 「모드 확인 못 함」(A7 · lead 16:55) */
export const CONTROL_NONE = '모드 확인 못 함';
/** 저수준 실행기는 START · AME-2 둘 다 돈다: 지금 걷기 모드가 AME-2 면 그 이름(Codex 16:28 검증 · AME-2 성공 뒤 「저수준 (START)」 가 남음) */
export const controlText = (c?: string | null, g?: GaitName | null) => (c === 'FACTORY' ? '순정' : c === 'LOWLEVEL' ? (g === 'ame2' ? '저수준 (AME-2)' : '저수준 (START)') : CONTROL_NONE);
export const NO_GAIT = '이 로봇은 걷기 모드를 바꿀 수 없습니다 (로봇이 보낸 쓸 수 있는 모드 없음).';
/** 거절 · 실패 코드(계약 GaitRejectCode, 열린 문자열) → 다음 할 일 한 줄 */
const WHY: Record<string, string> = {
  GAIT_MOVING: '로봇이 움직이고 있습니다. 멈춘 뒤 바꿀 수 있습니다.',
  GAIT_NOT_STANDING: '로봇이 서 있지 않습니다. 일어서기 뒤 바꿀 수 있습니다.',
  GAIT_NOT_READY: '로봇이 아직 모드를 바꿀 준비가 안 됐습니다. 잠시 뒤 다시 고르세요.',
  GAIT_LATCHED: '정지 잠금 중입니다. 잠금을 푼 뒤 바꿀 수 있습니다.',   // 안전 글(langsafe) 그대로
  GAIT_BUSY: '리모컨을 쓰는 중이거나 다른 전환 · 임무 시작이 진행 중입니다. 끝난 뒤 다시 고르세요.',
  GAIT_UNSUPPORTED: '걷기 모드 바꾸기는 아직 준비 중이라 서버가 받지 않았습니다. 모드는 그대로입니다.',
  GAIT_CANCELLED: '정지 요청으로 모드 바꾸기를 멈췄습니다. 현장에서 로봇을 확인하세요.',   // 안전 글(langsafe) 그대로 · 에이전트는 STOP · 에피소드 바뀜 · 넘어짐을 모두 이 코드로
  GAIT_LEASE_LOST: '바꾸는 중에 조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.',
  GAIT_TIMEOUT: '30 초 안에 바뀌지 않아 이전 모드로 걷습니다.',   // 서버: 실패면 이전 모드 그대로 (app-lx 19:15) · 시뮬 마감 30 초(mujoco_bridge/gait.py CHILD_WAIT_S)
  GAIT_SDK_ERROR: '로봇이 모드 바꾸기를 받지 않았습니다. 잠시 뒤 다시 고르세요.',
  GAIT_SCANNING: '스캔 중이라 걸음을 바꾸지 않았습니다.',   // 서버: 스캔 중 걸음 요청은 무시하고 이 코드로 답함(app-lx 03:48) · 화면은 스캔 중 보내지 않으므로 다른 길에서 온 것만 한 줄
};
/** GAIT_NOT_READY(AME-2 모델 준비 전 등)는 서버 · 에이전트가 보낸 글을 그대로 보인다(lead 16:10 · W87). 글이 없으면 위 한 줄.
 *  영어 화면에서 사전에 없는 한국어 글이면 한글이 남지 않게 위 한 줄(사전에 있음)로 */
export const notReady = (message?: string | null) => {
  const m = message?.trim();
  if (!m) return WHY.GAIT_NOT_READY;
  return langPref() === 'en' && /[가-힣]/.test(m) && en(m) == null ? WHY.GAIT_NOT_READY : m;
};
/** 실기 마감 20 초(go2_direct/gait.py DEADLINE_S · 조정 15:51 Jetson AME-2 대조) */
export const REAL_GAIT_TIMEOUT = '20 초 안에 바뀌지 않아 이전 모드로 걷습니다.';
export const gaitWhy = (code?: string | null, real = false) => (real && code === 'GAIT_TIMEOUT' ? REAL_GAIT_TIMEOUT : WHY[code ?? '']) ?? `로봇이 모드를 바꾸지 못했습니다 (${code || '까닭 모름'}). 현장에서 로봇을 확인하세요.`;
const LOST = '로봇에서 결과를 받지 못했습니다. 모드가 바뀌었는지 현장에서 확인하세요.';

/** moving = 지금 입력이 0 이 아님(누른 키 · 단추 · 스틱, 로봇이 적용 중인 명령). 돌려주는 press 는 단추 · 단축키가 같이 쓴다.
 *  confirm = 칸 단추를 누르면 바로 보내지 않고 부르는 쪽 확인 창을 연다(폰 조종 시안 u1_14 · 확인 뒤 press). 없으면 바로 press(PC) */
export function useGait(id: string, moving: () => boolean, real: boolean, confirm?: (g: GaitName) => void) {
  const l = useLive(id), s = l.state, link = rt.link().at, mine = !!l.lease, scan = useScanning(id, mine && real);
  const cur = s?.gait?.gait ?? null, avail = s?.gait?.available ?? null, res = s?.gait_result ?? null;
  // ask = 내가 보낸 바꾸기(결과까지), rid = 보낸 메시지 id(결과 gait_result.request_id 와 짝)
  const [ask, setAsk] = useState<{ g: GaitName; rid: string } | null>(null), [msg, setMsg] = useState('');
  const off = (g: GaitName) => !!avail && !avail.includes(g);
  /** 보내지 않을 까닭(없으면 '') */
  const block = (g: GaitName) => !mine ? '조종 시작 뒤 바꿀 수 있습니다.'
    : avail && !avail.length ? NO_GAIT
    : link !== 'open' ? '서버 연결이 끊겨 바꿀 수 없습니다.'
    : s?.connection !== 'ONLINE' ? '로봇 연결이 끊겨 바꿀 수 없습니다.'
    : s.latched !== false ? WHY.GAIT_LATCHED
    // 이 화면이 STOP 을 보낸 뒤 로봇 잠금 보고(새 stop_gen)가 오기 전 틈도 막는다. 조종권이 바뀌면(rev) 그 STOP 은 지난 것
    : l.stop && !l.stop.latched && l.stop.rev === l.rev && (s.stop_gen ?? -1) <= l.stop.g0 ? '정지 요청을 처리하는 중입니다. 로봇이 멈춘 것을 확인한 뒤 바꾸세요.'
    : ask ? '모드를 바꾸는 중입니다. 끝난 뒤 다시 고르세요.'   // 이 화면이 보낸 바꾸기가 아직 끝나지 않음(에이전트 GAIT_BUSY 와 다름)
    : moving() ? WHY.GAIT_MOVING
    : off(g) ? `${NAME[g]}: 이 로봇에서 지금 쓸 수 없는 모드입니다.`
    : cur === g ? `이미 ${NAME[g]} 모드입니다.` : '';
  const press = (g: GaitName) => {
    if (scan) return setMsg(SCAN_GAIT_LOCK);   // 스캔 중 = 아무것도 안 보냄 · 까닭 한 줄(LIST 03 · 조용히 버리던 것)
    const no = block(g);
    if (no) return setMsg(no);
    setMsg('');
    let failed = false;
    const rid = rt.gait(id, g, (bad, code, said) => { if (bad) { failed = true; setAsk(null); setMsg(code === 'GAIT_NOT_READY' ? notReady(said) : code && WHY[code] ? WHY[code] : bad); } });
    if (rid && !failed) setAsk({ g, rid });
  };
  useEffect(() => {
    if (!ask || !res || res.request_id !== ask.rid || res.status === 'RUNNING') return;
    setAsk(null); setMsg(res.status === 'SUCCEEDED' ? `${NAME[res.gait]} 모드로 바꿨습니다.${real ? '' : ` ${GAIT_RELEASE_NOTE}`}` : res.code === 'GAIT_NOT_READY' ? notReady((res as { message?: string | null }).message) : gaitWhy(res.code, real));
  }, [ask, res?.request_id, res?.status]);
  useEffect(() => { if (!ask) return; const t = setTimeout(() => { setAsk(null); setMsg(LOST); }, GAIT_WAIT_MS); return () => clearTimeout(t); }, [ask]);
  useEffect(() => { if (!mine) { setAsk(null); setMsg(''); } }, [mine]);
  // STOP(머리줄 · Space · 패널 단추)은 이 칸을 기다리지 않는다. 바꾸는 중이었으면 대기를 끝내고 결과는 로봇 보고로
  useEffect(() => { if (l.stop && ask) { setAsk(null); setMsg('정지 요청을 먼저 보냈습니다. 모드가 바뀌었는지는 로봇 보고로 확인하세요.'); } }, [l.stop?.n]);   // eslint-disable-line react-hooks/exhaustive-deps

  const step = ask && res && res.request_id === ask.rid && res.status === 'RUNNING' ? (res.code === 'RUNNER_SENT' ? RUNNER_SENT[ask.g] ?? STEP.RUNNER_SENT : STEP[res.code ?? '']) : undefined;
  const busy = ask ? `${NAME[ask.g]} 모드로 바꾸는 중…${step ? ` ${step}` : ''}` : '';
  const offs = avail ? GAITS.filter((x) => off(x.g)).map((x) => x.name) : [];
  const row = mine && <div className="fh-row gait-row" role="group" aria-label="걷기 모드" data-gait-row>
    <span className="lbl">걷기 모드 · 지금 {gaitText(s, id)}</span>
    {GAITS.map((x) => <button key={x.g} type="button" className="btn" data-gait={x.g} aria-pressed={cur === x.g} aria-disabled={off(x.g) || !!ask || scan}
      onClick={() => (scan ? setMsg(SCAN_GAIT_LOCK) : confirm ? confirm(x.g) : press(x.g))}>{x.name}<small className="mono">Shift+{x.n}</small></button>)}
    {offs.length > 0 && <span className="lbl" data-gait-off style={{ flexBasis: '100%' }}>{offs.join(' · ')}: 이 로봇에서 지금 쓸 수 없음</span>}
    {(ask || msg) && <span role="status" className="lbl" style={{ flexBasis: '100%' }} data-gait-msg>{ask ? busy : msg}</span>}
  </div>;
  return { row, press, cur, avail, scan, msg: ask ? busy : msg, busy: !!ask };   // busy = 결과를 기다리는 중(화면이 「바꾸는 중」 을 결과까지 남김 · BUTTON-SWEEP-1547 F3)
}
