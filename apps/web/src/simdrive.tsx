// 시뮬 로봇 띄우기 → 지도(월드) 고르기 → 직결 조종 → 끝내기(09 ADR-002 §3.2·§6). 상태·요청은 phone.ts, 이 파일은 그림만.
import { useEffect, useRef, useState, type HTMLAttributes, type PointerEvent } from 'react';
import { sx, sy, stageRect, vh, vw } from './stage';
import type { PhoneWelcome, SimProvision, SimRobot } from '../../contracts/ts';
type SpawnFloor = NonNullable<SimProvision['spawn_floor_id']>;
import { feedText, media, needsRelink, reasonText, useFeed, type Feed, type MediaChannel } from './media';
import { useOrbit, viewBlock } from './extview';
import { DEAD, HELD_RUN, RESULT, RUN_END, SAFE_NOTICE, allowed, limitCaps, runHolds, runMoving, sim, stopping, tuned, useSim, velocity, type Sim } from './phone';
import { KEYMAP, keyStick, type TeleopKey } from '../../contracts/teleop';
import { runView, startBlock, startFloor, useScenarios } from './run';
import { Sheet, Stick } from './drive';
import { RestartAskBox, useRestartAsk } from './robotact';
import { inputGen, metaCut } from './rt';
import { Chip, inApp } from './screens';
import { typing, useStopPress } from './App';
import { simName, type Tone, batPct } from './fake';
import { SimMap, useFloorMap } from './simmap';
import { SimPick } from './simstart';
import { TakeoverAsk } from './screens/takeover';
import { keyCode } from './padkeys';
import { webFloor } from './lang';

/** 키 → [축(0 전후·1 회전·2 옆), 방향]. 모든 조종 화면 한 배치(d5 · 11-28): W/↑ 전진, S/↓ 후진, ← / → 옆걸음, A / D 제자리 회전, Space 정지(App). Q · E 는 없음(11-28 17:25).
 *  실기 서버 경유(serverdrive.tsx·drive.tsx)와 같다. 옆걸음은 limits 가 vy 를 허락할 때만 나가고(phone.ts velocity), 아니면 0 + blockNote.
 *  e.code(자판 자리)라 한글 입력 상태에서도 같다 */
export const KEYS: Record<string, [0 | 1 | 2, number]> = { KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [1, 1], KeyD: [1, -1], ArrowLeft: [2, 1], ArrowRight: [2, -1] };
/** 옆걸음 키 칩이 막혔을 때 까닭(limits 의 vy 가 0) */
export const SIDE_OFF = '로봇 한계 옆 0 m/s';
/** F-TO-05 키보드 전진 기본 0.6 m/s(시뮬은 조직 값 sim_key_vx — phone.ts tuned): 연속 모드(시뮬)는 velocity 의 ramp 를 거꾸로 풀어 그 기울기, 그 밖·vx_max ≤ 키 속도면 끝까지(최종 자르기는 velocity·에이전트) */
export const KEY_VX = 0.6;
/** 누른 키 → 막대 자리 [전후, 회전, 옆](velocity 입력 순서) = 공용 식 keyStick: 전후 키는 속도 key(조직 sim_key_vx · 없으면 KEY_VX)가 되는 자리, 옆 · 돌기 키는 끝 */
/** 앞 키 하나의 막대 자리(keyAxes 의 전후) */
export const forward = (w: PhoneWelcome) => keyAxes(['forward'], w)[0];
export function keyAxes(keys: Iterable<TeleopKey>, w: PhoneWelcome): [number, number, number] {
  const { L, key = KEY_VX } = tuned(w), [f, side, turn] = w.simulation === true ? keyStick(keys, limitCaps(L), key) : keyStick(keys, { max_vx: 1, max_vx_back: 1, max_vy: 1, max_wz: 1 }, 1);   // 실기 직결 = 끝까지(옛 그대로)
  return [f, turn, side];
}
/** 지금 키 입력을 받을 수 있나 — 에이전트가 simulation 이라 알린 연결 + 조종권 + 잠금 풀림. 키 처리는 렌더 값이 아니라 저장소를 바로 본다.
 *  시뮬 정지를 보낸 뒤 에이전트가 처리했다고 알리기 전(stop_gen 이 그대로)에는 옛 latched=false 가 남아 있어도 막는다 — 처리 뒤에는 잠금(latched)이 막고, 사람이 잠금 해제해야 다시 */
export function canDrive() {
  const l = sim.get().link, st = l?.st;
  return !!l && l.welcome?.simulation === true && l.at === 'open' && !!l.lease && st?.latched === false && !stopping()
    && !runMoving(l.run);   // 시나리오가 움직이는 중이면 키 입력 0(수동 조종 거부 — 일시정지 뒤 전환)
}
export const field = (t: EventTarget | null) => typing(t) || t instanceof HTMLSelectElement;   // 글 입력칸·고르기 칸에 초점이면 조종 키 무시

/** on 인 동안 1 s 마다 다시 그림(경과·남은 시간) */
/** 폰 알림 칸(PHONE-CLUTTER 11-28 1-2 · 1-4 · 결정 (가)): 안전 글(safe = 정지 · 반납 · 출입증 · 끊김 까닭 등 등급 1 · 2)은 모두 맨 위에 두고 접지 않는다.
 *  임무 · 확인 · 힌트(rest = 등급 3~5)는 그 아래 한 칸, 나머지는 «+N» 을 눌러 펼친다. brief 에 든 글(확인)은 2 초 뒤 뺀다(사라졌다 다시 오면 처음부터) */
/** run.tsx runView 의 «화면 연결이 끊겼습니다 …» 줄(실행 안내 중 등급 2) */
const linkLost = (t: string) => t.startsWith('화면 연결이 끊겼습니다');
export function useSlot(safe: string[], rest: string[], brief: string[] = []) {
  const [gone, setGone] = useState<string[]>([]), [open, setOpen] = useState(false), timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const all = [...safe, ...rest], key = all.filter((t) => brief.includes(t)).join('\n');
  useEffect(() => {
    for (const t of all) if (brief.includes(t) && !timers.current.has(t)) timers.current.set(t, setTimeout(() => setGone((g) => [...g, t]), 2000));
    for (const [t, id] of timers.current) if (!all.includes(t) || !brief.includes(t)) { clearTimeout(id); timers.current.delete(t); setGone((g) => g.filter((x) => x !== t)); }
  }, [key]);
  useEffect(() => () => { for (const id of timers.current.values()) clearTimeout(id); }, []);
  const low = rest.filter((t) => !gone.includes(t));
  return { show: [...safe.filter((t) => !gone.includes(t)), ...(open ? low : low.slice(0, 1))], more: low.length - 1, open, toggle: () => setOpen(!open) };
}
/** 힌트(PHONE-CLUTTER 1-4 등급 5): 이 화면에서 처음 한 번 3 초. 그 뒤 같은 글은 다시 띄우지 않는다 */
export function useHint(text: string) {
  const [done, setDone] = useState<string[]>([]), started = useRef(new Set<string>());
  useEffect(() => {
    if (!text || started.current.has(text)) return;
    started.current.add(text);
    setTimeout(() => setDone((d) => [...d, text]), 3000);
  }, [text]);
  return !!text && !done.includes(text);
}
/** 화면 글에서 내부 규약명(media/1)·영문 원문 괄호를 뺀다(RV-449 ⑤) — media.ts 문구는 그대로 두고 이 화면에서만 */
export const plain = (t: string) => t.replace(/\s*\([A-Za-z][^)]*\)/g, '').replace(/media\/1\s*/g, '');
/** 에이전트가 알린 사유 한 줄(RV-454 3·RV-455 3·RV-456 2). 알려진 사유(media reasonText «한국어 (원문)»)는 한국어 쪽만,
 *  나머지는 plain 뒤 한글이 있고 영문·숫자·괄호(오류 코드 E_TIMEOUT·504·원문 괄호 등)가 하나도 없을 때만, 아니면 쉬운 말 한 줄. 빈 글만 빈 글(원문만인 사유를 빈 글로 넘기면 Video 가 원문을 낸다) */
export const say = (t: string) => {
  t = t.normalize('NFKC');   // 전각 숫자·괄호·영문(«（５０４）»)도 같은 검사로(RV-457 4)
  const k = /^(.+?) \((.+)\)$/.exec(t);
  if (k && reasonText(k[2]) === t) return k[1];
  const p = plain(t);
  return !t ? '' : /[가-힣]/.test(p) && !/[A-Za-z0-9()[\]]/.test(p) ? p : '로봇에서 영상을 받지 못하고 있습니다';
};
/** 이 화면의 영상·라이다 사유는 모두 여기를 지난다. 에이전트 글이 실리는 곳은 none(알림·사유)뿐 — 그 밖(끊김·만료·멈춤 «2초»·«10초·1회»)은 media.ts 의 앱 자체 글이라 plain 만 */
export const why = (f: Feed, ch: MediaChannel, at?: number) => { const t = feedText(f, ch, at); return f.state === 'none' ? say(t) : plain(t); };
/** 알림 칸 «+N»(접힌 등급 3~5 수) · 펼친 뒤 «접기» */
export const More = ({ n, open, toggle }: { n: number; open: boolean; toggle: () => void }) => n > 0
  ? <button type="button" className="dv-more" aria-expanded={open} aria-label={open ? '알림 접기' : `알림 ${n}개 더 보기`} data-notes-more onClick={toggle}>{open ? '접기' : `+${n} 더 보기`}</button> : null;
/** 알림 칸 줄들: 마지막 줄 오른쪽 끝에 «+N 더 보기»(같은 줄 · 카드가 한 줄 짧아짐) */
export const Notes = ({ slot }: { slot: ReturnType<typeof useSlot> }) => <>{slot.show.map((t, i) => i === slot.show.length - 1 && slot.more > 0
  ? <div key={t} className="dv-note-row" data-notes-row><p className="dv-note" role="status">{t}</p><More n={slot.more} open={slot.open} toggle={slot.toggle} /></div>
  : <p key={t} className="dv-note" role="status">{t}</p>)}</>;
export function useTick(on: boolean) {
  const [, t] = useState(0);
  useEffect(() => { if (!on) return; const i = setInterval(() => t((n) => n + 1), 1000); return () => clearInterval(i); }, [on]);
}
export function useDeadline(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => { void sim.load(); }, 2000);
    return () => clearInterval(timer);
  }, [on]);
}
export function remainingTime(until: number | null, at = performance.now()) {
  return until === null ? null : Math.max(0, Math.ceil((until - at) / 1000));
}
const minutes = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
export function timeNotice(left: number | null) {
  return left === null || left > 300 ? '' : left === 0 ? '시간이 다 되었습니다 · 정리를 확인하고 있습니다.'
    : left <= 60 ? '1분 안에 시뮬을 끝냅니다.' : '5분 안에 시뮬을 끝냅니다.';
}
export const short = (id: string) => simName(id, [id]);   // 16진 id 는 본문에 쓰지 않는다(U5)
/** 월드 이름(목록에 없으면 «월드») — 월드 내부 id 는 본문에 쓰지 않는다 */
export const worldName = (s: Sim, id: string) => s.catalog?.worlds.find((w) => w.id === id)?.name ?? '월드';
/** 화살표(100 판): 허용 안 된 방향은 흐리게(data-off) */
const ARROW = { up: 'M43 13l7-6 7 6', down: 'M43 87l7 6 7-6', left: 'M13 43l-6 7 6 7', right: 'M87 43l6 7-6 7' };
function Arrows({ on }: { on: Partial<Record<keyof typeof ARROW, boolean>> }) {
  return <svg className="dv-arrows" viewBox="0 0 100 100" aria-hidden="true">
    {(Object.keys(on) as (keyof typeof ARROW)[]).map((k) => <path key={k} d={ARROW[k]} data-arrow={k} data-off={on[k] ? undefined : ''} />)}
  </svg>;
}
/** 막힌 동작 이름(«…은 아직 지원하지 않습니다» 앞) */
const blockedNames = (a: ReturnType<typeof allowed>) => [!a.back && '후진', !(a.left || a.right) && '옆걸음', !a.spin && '제자리 회전'].filter(Boolean).join('·');
/** 막힌 방향 입력 안내(limits 가 0 으로 자른 이유 — 자르기는 phone.ts velocity). 폰 조이스틱·PC 키보드가 같이 쓴다 */
export function blockNote([f, t, y]: [number, number, number], can: ReturnType<typeof allowed>, out: { vx: number; vy: number } | null, dead = DEAD) {
  return f < -dead && !can.back ? '후진은 아직 지원하지 않습니다. 시뮬에서 아직 확인 안 됨'
    : (y > dead && !can.left) || (y < -dead && !can.right) ? '옆걸음은 아직 지원하지 않습니다. 시뮬에서 아직 확인 안 됨'
    : t !== 0 && !can.spin && (!out || (out.vx === 0 && out.vy === 0)) ? SPIN : '';
}
export const STATE: Record<SimRobot['state'], string> = { STARTING: '띄우는 중', PREPARED: '가짜 기동(연결할 로봇 없음)', RUNNING: '실행 중', STOPPING: '정리 중', ERROR: '오류' };
type Link = NonNullable<Sim['link']>;
/** 알약·작은 창 공통: 연결·잠금·조종권 한 마디 */
const lockOf = (l: Link): { tone: Tone; text: string } => l.at !== 'open' ? { tone: 'bad', text: l.at === 'connecting' ? '연결 중' : '연결 끊김' } : !l.st ? { tone: 'off', text: '상태 확인 중' }
  : l.st.latched ? { tone: 'bad', text: '정지 잠금' } : !l.lease ? { tone: 'off', text: '보는 중' } : { tone: 'ok', text: '움직일 수 있음' };
/** 끝나지 않은 시나리오 실행 한 마디(«실행 2/3»), 없으면 '' */
const runText = (l: Link) => {
  const rr = l.run && !RUN_END.includes(l.run.status) ? l.run : null, total = rr?.progress.total ?? 0;
  return !rr ? '' : rr.status === 'PAUSED' ? '실행 일시정지' : total ? `실행 ${Math.min(rr.step + 1, total)}/${total}` : '실행 준비';
};

/** STOP 결과 한 줄 — 보냈다는 것과 로봇이 알린 잠금을 나눠 쓴다(확인 안 된 «정지됨» 없음, F-COM-01) */
export function stopText({ stop: p, link: l, step, slotBusy }: Sim) {
  if (!p) return '';
  if (p.via === 'none') return '■ 로봇에 연결되지 않아 정지 명령을 보낼 길이 없습니다. 로봇은 폰 입력이 끊기면 스스로 멈춥니다(실기 미검증). 현장 비상 정지 수단을 쓰세요.';
  if (p.via === 'cleanup') return step === 'pick' ? '' : slotBusy ? '■ 로봇에 연결 전 · 명령 없음. 내 시뮬 로봇으로 확인되면 정리합니다.'
    : step === 'checking' ? '■ 로봇에 연결 전 · 명령 없음. 정리를 확인하지 못했습니다. 다시 끝내기를 누르세요.' : '■ 로봇에 연결 전 · 명령 없음, 정리 중입니다.';
  const st = l?.st;
  if (!st || l!.stAt <= p.at) return '■ 정지 요청을 직결로 로봇에 보냈습니다(서버를 거치지 않음). 로봇 확인을 기다립니다.';
  if (!st.latched) return '■ 정지 요청을 보냈지만 로봇이 아직 잠금을 알리지 않았습니다.';
  // 빈 applied = 출력 보고 없음(현장 승인 닫힘 등) · [].every 는 참이라 따로
  if (!st.applied?.length) return '▲ 정지 잠금 · 멈춤 출력은 확인되지 않았습니다 (현장 승인이 닫혀 있을 수 있음). 리모컨이나 현장에서 멈추세요.';
  return st.applied.every((v) => v === 0) ? '■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.' : '▲ 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.';
}

/** 잠금 사유 OUTPUT_STALLED(에이전트 출력 지연 → 0·STOP·잠금) 안내. 해제 판정은 에이전트 몫이라 단추 동작은 그대로 */
export const STALLED = '출력이 늦어져 로봇을 멈췄습니다 · 다시 잠금 해제하면 이어집니다.';

/** MuJoCo 시뮬(mobile/sim) 열기 주소. 앱 안 = 앱 번들(앱 시작 화면과 같은 출처, from=server 면 «집» = 뒤로),
 *  웹 = 같은 출처 /sim/(배포가 싣는다, from=web 면 «집» = 웹 «시뮬» 화면) */
export const simUrl = (map: string) => `${inApp() ? 'https://localhost/sim/index.html?from=server' : '/sim/index.html?from=web'}&map=${map}`;
/** PC 웹 «시뮬» 탭에서 고른 계산 방식 기억(10-29 사용자) — 없거나 깨지면 MuJoCo */
type Engine = 'mujoco' | 'gazebo';
const ENGINE_KEY = 'fh.simEngine';
const savedEngine = (): Engine => { try { return localStorage.getItem(ENGINE_KEY) === 'gazebo' ? 'gazebo' : 'mujoco'; } catch { return 'mujoco'; } };
/** 로봇 연결 화면 아래 칸: 월드 고르기·띄우기·진행·확인 중. view = PC «시뮬» 탭(조종 없이 보기만 — 단추 이름만 다름).
 *  PC 웹(view, 10-29 사용자): «MuJoCo»(이 기기에서 계산 — 시뮬 열기) / «Gazebo»(서버에서 계산 — 띄우기) 중 고르기, 서버 월드 목록이 없으면 Gazebo «준비 중».
 *  폰(앱 안·폰 브라우저 — 폰 틀의 로봇 연결 화면, view 없음) = MuJoCo 만. 이미 떠 있는 내 Gazebo 시뮬 로봇·정리 칸은 둘 다 그대로 */
export function SimLaunch({ me, view }: { me: string; view?: boolean; admin?: boolean }) {
  const only = !view || inApp(), title = !only ? '시뮬 로봇 띄우기' : inApp() ? '시뮬(앱 안)' : '시뮬';
  const [engine, setEngine] = useState(savedEngine);
  const pickEngine = (e: Engine) => { try { localStorage.setItem(ENGINE_KEY, e); setEngine(e); } catch { setEngine('mujoco'); } };   // 저장 실패 = MuJoCo
  const s = useSim(), [pick, setPick] = useState(''), [spawn, setSpawn] = useState<SpawnFloor>('l1');
  useDeadline(!!s.robot?.expires_at);
  useEffect(() => { if (s.step === 'pick') sim.load(); }, []);
  useTick(s.step === 'starting');
  const worlds = s.catalog?.worlds ?? [], world = worlds.some((w) => w.id === pick) ? pick : worlds[0]?.id ?? '';
  // Gazebo 는 서버 월드 목록이 있고 지금 조회·관리자가 성공일 때만(옛 catalog 는 조회 실패 때도 남음 → worldsOk 로 가림). 기억은 그대로 두고 지금만 MuJoCo
  const gz = worlds.length > 0 && s.worldsOk && !s.managerError, app = only || engine === 'mujoco' || !gz;
  // 시작 층: 고른 월드가 두 층 이상에서 띄울 수 있을 때만(하나뿐이면 표시·전송 0)
  const w0 = worlds.find((w) => w.id === world), spawns = w0?.spawn_floor_ids ?? [], from = spawns.length > 1 ? spawns.includes(spawn) ? spawn : spawns[0] : undefined;
  const floorName = (f: SpawnFloor) => w0?.floors?.find((x) => x.ros_floor_id === f)?.name ?? webFloor(f === 'l1' ? '1층' : f === 'l2' ? '2층' : '3층');
  const l = s.link, wait = Math.max(0, Math.ceil((s.retryAt - performance.now()) / 1000));
  useTick(!!wait);
  const msg = s.err && <p className="fh-why" role="status" data-sim-msg style={{ wordBreak: 'keep-all' }}>{s.err}</p>;
  const stop = stopText(s);
  const cleanup = s.cleanup.filter((r) => r.owner_id === me);
  // 새로고침·나가기 뒤 다시 들어가기 — 새 연결이라 조종권·잠금 해제는 처음부터(자동 재개 없음)
  const resume = s.mine.find((r) => r.state === 'RUNNING' && r.owner_id === me);
  let body;
  if (s.step === 'starting') body = <p className="lv-note" role="status" data-sim="starting">시뮬 로봇을 띄우는 중입니다 · {worldName(s, s.robot?.world_id ?? world)} ({Math.floor((performance.now() - s.since) / 1000)}초). 실제 시뮬은 2분 넘게 걸릴 수 있습니다.</p>;
  else if (s.step === 'unsure') body = <><p className="fh-why" role="status" data-sim="unsure">확인 중 · {s.err} {s.slotBusy ? '남의 로봇일 수 있어 내 것으로 확인되기 전에는 정리하지 않습니다.' : '서버에는 «띄우는 중»으로 남았을 수 있습니다. 목록을 다시 확인하거나 정리하세요.'}</p>
    <div className="fh-row"><button type="button" className="btn" onClick={() => sim.recheck()}>다시 확인</button>{!s.slotBusy && <button type="button" className="btn" onClick={() => sim.end()}>정리</button>}</div></>;
  else if (s.step === 'linking') body = l?.at === 'closed'
    ? <><p className="fh-why" role="status" data-sim="link-fail">{l.why}</p>
        <div className="fh-row">{l.code !== 403 && <button type="button" className="btn pri" disabled={!!wait} onClick={() => sim.connect()}>{wait ? `다시 연결(${wait}초 뒤)` : '다시 연결'}</button>}<button type="button" className="btn" onClick={() => sim.end()}>끝내기</button></div></>
    : <p className="lv-note" role="status" data-sim="linking">출입증을 받아 {s.robot && short(s.robot.robot_id)} 에 직접 연결하는 중입니다…</p>;
  else if (s.step === 'drive') body = <p className="lv-note" role="status" data-sim="small">시뮬이 작은 창에 떠 있습니다 · 작은 창의 «크게 보기»로 조종 화면에 돌아갑니다.</p>;   // 나가기 뒤 작은 창(App SimPip)
  else if (s.step === 'ending') body = <p className="lv-note" role="status" data-sim="ending">조종권을 반납하고 시뮬 로봇을 정리하는 중입니다…</p>;
  else if (s.step === 'checking') body = <><p className="fh-why" role="status" data-sim="checking">확인 중 · {s.err} {s.listed && s.robot && (s.mine.some((r) => r.robot_id === s.robot!.robot_id) ? '목록에 아직 있습니다.' : '목록에는 없지만 정리됐다고 단정할 수 없습니다.')}</p>
    <div className="fh-row"><button type="button" className="btn pri" onClick={() => sim.end()}>다시 끝내기</button><button type="button" className="btn" onClick={() => sim.load()}>다시 확인</button><button type="button" className="btn" onClick={() => sim.reset()}>처음으로</button></div></>;
  else body = <>
    {resume && <button type="button" className="btn pri dv-resume" data-sim-resume onClick={() => sim.attach(resume)}>{view ? '보기 화면 띄우기' : '조종 화면 띄우기'}</button>}
    {cleanup.length > 0 && <ul className="dv-cards" aria-label="정리할 내 시뮬 자리">{cleanup.map((r) => <li key={r.robot_id} className="card dv-card">
      <b>{short(r.robot_id)}</b><p className="fh-why">{s.managerError ? '관리자가 내 시뮬 자리를 확인하지 못했습니다.' : '이전 시뮬이 정리되지 않았습니다.'}</p>
      {!r.can_recover && <p className="fh-why">이 시뮬 자리는 자동 정리할 수 없습니다 · 관리자에게 문의하세요.</p>}
      <button type="button" className="btn" onClick={() => sim.cleanupSlot(r)}>정리</button></li>)}</ul>}
    {s.mine.length > 0 && <ul className="dv-cards" aria-label="내 시뮬 로봇">{s.mine.map((r) => <li key={r.robot_id} className="card dv-card">
      <div className="fh-row"><b>{short(r.robot_id)}</b><Chip tone="off" text="시뮬" /><span className="lbl">{worldName(s, r.world_id)} · {STATE[r.state]}</span></div>
      <div className="fh-row">{r !== resume && <button type="button" className="btn pri" onClick={() => sim.attach(r)}>{view ? '보기' : '직접 연결'}</button>}<button type="button" className="btn" onClick={() => sim.end(r)}>{r.state === 'ERROR' ? '정리' : '끝내기'}</button></div></li>)}</ul>}
    {!only && <fieldset className="fh-field" style={{ border: 0, padding: 0, margin: 0 }} data-sim-engine><legend>시뮬</legend>
      <ul className="fh-list" aria-label="시뮬 고르기">{([['mujoco', 'MuJoCo', '이 기기에서 계산'], ['gazebo', 'Gazebo', gz ? '서버에서 계산' : `서버에서 계산 · ${!s.worldsOk ? '월드 목록을 받지 못해' : s.managerError ? '시뮬 관리자에 닿지 않아' : '서버에 띄울 월드가 없어'} 지금 고를 수 없음`]] as const).map(([id, name, note]) =>
        <li key={id}><label className="fh-row">
          <input type="radio" name="sim-engine" value={id} checked={(app ? 'mujoco' : 'gazebo') === id} disabled={id === 'gazebo' && !gz} onChange={() => pickEngine(id)} />
          <span><b>{name}</b><br /><small className="lbl">{note}</small></span></label></li>)}</ul></fieldset>}
    {app ? only ? <><SimPick /><p className="lv-note">폰 안에서 도는 시뮬, 서버 필요 없음</p></>
      : <p className="lv-note" data-sim-mujoco>MuJoCo 는 위 지도 고르기에서 지도를 연 뒤 «시뮬 열기»로 이 브라우저에서 엽니다.</p> : <>
    {s.catalog && (worlds.length ? <fieldset className="fh-field" style={{ border: 0, padding: 0, margin: 0 }}><legend>지도(월드)</legend>
      <ul className="fh-list" aria-label="월드 목록">{worlds.map((w) => <li key={w.id}><label className="fh-row">
        <input type="radio" name="sim-world" value={w.id} checked={w.id === world} onChange={() => setPick(w.id)} />
        <span><b>{w.name}</b>{w.description && <><br /><small className="lbl">{w.description}</small></>}</span></label></li>)}</ul></fieldset>
      : <p className="lv-note">고를 수 있는 월드가 없습니다.</p>)}
    {from && <fieldset className="fh-field" style={{ border: 0, padding: 0, margin: 0 }} data-sim-spawn><legend>시작 층</legend>
      <div className="fh-row">{spawns.map((f) => <label key={f} className="fh-row dv-spawn">
        <input type="radio" name="sim-spawn" value={f} checked={f === from} onChange={() => setSpawn(f)} /><span>{floorName(f)}</span></label>)}</div></fieldset>}
    <button type="button" className="btn pri" disabled={!world || s.mine.length > 0 || cleanup.length > 0} aria-describedby={s.mine.length ? 'sim-one' : undefined} onClick={() => sim.start(world, me, from)}>띄우기</button>
    {s.mine.length > 0 && <span id="sim-one" className="fh-why">시뮬 로봇은 한 사람에 한 대입니다. 위 로봇에 연결하거나 끝낸 뒤 띄우세요.</span>}</>}</>;
  if (s.real) return null;   // 실기 연결 중(주변 찾기 카드가 보인다) — 시뮬 띄우기·정리 단추를 내지 않는다(1폰 1대)
  return <section className="lv-card" style={{ flexBasis: '100%' }} aria-label={title}>
    <h2>{title}</h2>
    {body}
    {s.step !== 'unsure' && s.step !== 'checking' && msg}
    {stop && <p className="fh-why" role="status" data-sim-stop>{stop}</p>}
  </section>;
}

export const CAM = { wait: '영상 기다리는 중', none: '영상 없음 · 로봇이 영상을 보내지 않습니다', lost: '영상 연결이 끊겼습니다. 조종·STOP 에는 영향이 없습니다', off: '이 로봇은 영상을 보내지 않습니다', frame: '' };
export type Cam = 'rgb' | 'external';
const CAM_NAME: Record<Cam, string> = { rgb: 'RGB 영상', external: '외부 카메라 영상' };
/** 영상 한 칸: RGB 는 로봇이 media/1 로 알리면 그것, 아니면 옛 카메라 경로(§13.8). 외부 카메라는 media/1 만 — 없으면 이유 글(RGB 로 바꿔 끼우지 않음).
 *  보이는 동안만 그 채널을 받는다. 받는 중·새것이 아니면 그림 대신 이유(지난 그림을 지금 것처럼 두지 않음). quiet = 이유 글 숨김(안내 줄과 겹칠 때·작은 칸).
 *  clean = 폰 조종 화면: 실기와 같은 거르기(why · 내부 규약명 media/1 · 영문 원문 괄호를 뺌, 11-28). PC 시뮬 탭은 그대로 */
export function Video({ ch, fit = 'contain', quiet, clean, ...rest }: { ch: Cam; fit?: 'contain' | 'cover'; quiet?: boolean; clean?: boolean } & HTMLAttributes<HTMLElement>) {
  const l = useSim().link, f = useFeed(ch), old = ch === 'rgb' && !media.has('rgb');
  const text = old ? CAM[l?.cam ?? 'wait'] : clean ? why(f, ch) : feedText(f, ch), img = old ? (l?.cam === 'frame' ? l.img : '') : text ? '' : f.img;
  return img ? <img className="dv-video" draggable={false} src={img} alt={CAM_NAME[ch]} style={{ width: '100%', height: '100%', objectFit: fit }} data-cam={ch} {...rest} />
    : <div className="dv-video" role="img" aria-label={CAM_NAME[ch]} data-cam={ch} {...rest}>{!quiet && <span>{text}</span>}</div>;
}
/** 지금 칸이 «영상 다시 받기»(부모 연결 새로)를 필요로 하나 — 옛 카메라 경로 RGB 는 해당 없음 */
export const relink = (ch: Cam) => (ch === 'rgb' && !media.has('rgb') ? false : needsRelink(media.get()[ch]));

const I = (d: JSX.Element) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">{d}</svg>;
const ICON = {
  set: I(<path d="M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4" />),
  info: I(<><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7v1" /></>),
  back: I(<path strokeLinecap="round" strokeLinejoin="round" d="M15 5l-7 7 7 7" />),
  route: I(<><circle cx="6" cy="18" r="2" /><circle cx="18" cy="6" r="2" /><path d="M8 18h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6" /></>),
  flag: I(<path strokeLinejoin="round" d="M6 21V4M6 4h11l-2.5 4 2.5 4H6" />),
  grid: I(<><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>),
  map: I(<path strokeLinejoin="round" d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14" />),
  close: I(<path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />),
  end: I(<><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 9l6 6M15 9l-6 6" /></>),
};

/** 아래 단추 하나 → 가로 띠: 이 시뮬 월드에 묶인 지도(world.map_id 의 층)를 지나는 시나리오. «실행»은 에이전트가 실행 능력을 알리고 시작 조건이 맞을 때만(run.tsx startBlock) */
function ScenarioBar({ s, r, started }: { s: Sim; r: SimRobot; started: () => void }) {
  const world = s.catalog?.worlds.find((w) => w.id === r.world_id), floors = world?.floors ?? [];
  const { list, retry } = useScenarios(floors, !!world?.map_id), [pick, setPick] = useState('');
  const picked = Array.isArray(list) ? list.find((x) => x.id === pick) : undefined, block = startBlock(s, picked, floors);
  const note = !world?.map_id ? '이 월드에 묶인 지도가 없어 시나리오가 없습니다.' : list === 'wait' ? '시나리오를 불러오는 중…'
    : list === 'fail' ? '시나리오 목록을 받지 못했습니다.' : !list.length ? '이 지도에 시나리오가 없습니다.' : picked ? block || '«실행»을 누르면 고른 시나리오를 시작합니다.' : '실행할 시나리오를 고르세요.';
  return <div className="dv-strip" role="group" aria-label="시나리오 목록" data-sim-scn>
    <p className="dv-note" id="sim-scn-note" role="status">{note}</p>
    {(Array.isArray(list) && list.length > 0 || list === 'fail') && <div className="dv-strip-row">
      {list === 'fail' ? <button type="button" className="btn" onClick={retry}>다시</button> : <>
        <ul>{list.map((x) => <li key={x.id}><button type="button" className="btn" aria-pressed={x.id === pick} onClick={() => setPick(x.id)}>
          {ICON.flag}<span>{x.name}</span>{x.id === pick && <b>고름</b>}</button></li>)}</ul>
        {picked && <button type="button" className="btn pri" disabled={!!block || s.link?.busy === 'run'} aria-describedby="sim-scn-note"
          onClick={() => { sim.runStart(picked, startFloor(picked, floors)); started(); }}>실행</button>}</>}
    </div>}
  </div>;
}

export const EXP = '시뮬 시험용 · 후진·옆걸음·제자리 회전은 넘어질 수 있습니다';
const SPIN = '제자리 회전 · 시뮬에서 아직 확인 안 됨. 앞으로 밀면서 돌리세요.';
/** 직결 조종 화면(10-26 사용자 «쓸데없는 거 다 빼줘» — 참고 Unitree 앱 구도): 영상이 화면 전체(cover). 영상 위에는 왼쪽 위 «<»(나가기), 위 가운데 상태 알약 하나,
 *  오른쪽 위 STOP(App 머리줄 — 시뮬 조종 중에는 STOP 만 남아 영상 위에 뜬다, 메뉴·띠·시트가 덮지 못함), 아래 두 구석 조이스틱, 왼쪽 조이스틱 옆 메뉴 단추 하나
 *  (시나리오 띠·작은 지도 켜고 끄기(기본 꺼짐)·설정·정보·시뮬 끝내기·시험용 안내), 안내·단추는 카드 한 장(첫 줄 = 사유, 실행 다음 행동 줄은 그 아래 — 닫으면 글이 사라지고 단추는 남음).
 *  메뉴·띠가 열려 있거나 나가는 중이면 입력 0 */
export function SimDrive({ shrink = () => sim.reset() }: { shrink?: (cam: Cam) => void }) {
  const s = useSim(), l = s.link!, r = s.robot!, st = l.st, w = l.welcome;
  useDeadline(!!r.expires_at);
  const open = l.at === 'open', mine = !!l.lease, ready = open && mine && st?.latched === false;
  const restart = useRestartAsk(() => { const k = sim.get().link; return { mine: k?.at === 'open' && !!k.lease, latched: k?.st?.latched, gen: k?.st?.stop_gen, lease: k?.lease }; });   // 「다시 시작」 확인 창(u4_10 · reviewer H1 묶음)
  const input = useRef<[number, number, number]>([0, 0, 0]);   // [전후, 회전, 옆]
  // 입력 세대(rt inputGen — 실기 drive.tsx 와 같은 규칙): 키(e.code)·스틱 손가락마다 누른 순간의 세대. 잠김·해제·조종권·stop_gen·연결·STOP·숨김·live 가 바뀌거나 blur 면 +1.
  // 앞 세대 입력이 아직 눌려 있으면 명령 전체 0 — 떼었다가 다시 눌러야 한다. sg = 스틱마다 잡은 손가락의 세대(없으면 null)
  const [gen] = useState(inputGen), sg = useRef<(number | null)[]>([null, null]), held = useRef(new Map<string, number>());
  const [unsupported, setUnsupported] = useState(''), [vx, setVx] = useState(0);
  const [menu, setMenu] = useState<'' | 'menu' | 'set' | 'info'>(''), [bar, setBar] = useState(false), [leaving, setLeaving] = useState<'' | 'wait' | 'fail'>('');
  // 작은 지도(메뉴에서 켬, 기본 꺼짐 — 오른쪽 위 STOP 아래): 누르면 지도 크게 ↔ 영상 크게(실기 화면 dv-mini 와 같음 — 입력·조이스틱은 그대로)
  const floors = s.catalog?.worlds.find((x) => x.id === r.world_id)?.floors ?? [], fm = useFloorMap(st, r, floors);
  const [big, setBig] = useState(false), [mini, setMini] = useState(false), [shut, setShut] = useState<string[]>([]), hasMap = floors.length > 0 || !!fm.ctx;
  // 큰 화면 = 외부 카메라(10-26 사용자), 단추로 RGB. 두 채널 모두 이 화면이 떠 있는 동안 받는다(토큰이 10초·1회라 바꿀 때마다 다시 연결하지 않게)
  const [cam, setCam] = useState<Cam>('external'), ext = useFeed('external');
  useFeed('rgb');
  const orbitWhy = viewBlock(ext), { pad: drag, note: orbitNote } = useOrbit(r.robot_id, cam !== 'external' || !!orbitWhy || (big && hasMap && mini));
  const run = runView(s), moving = runMoving(l.run);   // 실행이 움직이는 중이면 조이스틱 입력 0(수동 조종 거부 — 일시정지 뒤 전환)
  const live = ready && !menu && !bar && !leaving && !moving;
  const smooth = w?.limits.vx_mode === 'continuous', can = allowed(w), blocked = blockedNames(can);
  useTick(true);
  // 명령 범위 조정: 새로 잘릴 때 3 s 만 한 줄로(계속 잘려도 영상 가운데를 덮어 두지 않음). 범위 숫자는 설정 시트
  const [clipUntil, setClipUntil] = useState(0), clipNote = l.clipped && performance.now() < clipUntil;
  useEffect(() => { if (l.clipped) setClipUntil(performance.now() + 3000); }, [l.clipped]);
  useEffect(() => () => sim.axes([0, 0]), []);
  useEffect(() => { held.current.clear(); input.current = [0, 0, 0]; sim.axes([0, 0]); setUnsupported(''); setVx(0); }, [live]);   // 움직일 수 없게 되면 누른 키도 버린다(다시 눌러야)
  /** 왼쪽 = 전후·옆, 오른쪽 = 회전. 막힌 방향은 limits 가 0 으로 자르고(phone.ts) 여기서는 이유만 안내 */
  /** 지금 세대 — 시뮬 값은 저장소에서 바로(rt 로봇이 아니므로 id '' = 빈 항목, 숨김은 inputGen 이 본다) */
  const sync = () => { const g = sim.get(), k = g.link; return gen.sync('', [keyRef.current.live, canDrive(), k?.lease, k?.st?.latched, k?.st?.stop_gen, k?.welcome, g.stop]); };
  const keyF = useRef(false);   // 전후 축이 키에서 왔나(데드존 없이 · Codex P2-4)
  const put = (i: 0 | 1 | 2, v: number, key = false) => { input.current[i] = v; if (i === 0) keyF.current = key && v !== 0; push(); };
  /** 지금 세대 입력만 보낸다. 앞 세대 키·손가락이 남아 있으면 0 */
  const push = () => {
    const n = sync(), old = [...held.current.values(), ...sg.current].some((x) => x != null && x !== n);
    const [f, t, y] = old ? [0, 0, 0] : input.current, out = w && velocity([f, t, y], w, keyF.current);
    setUnsupported(blockNote([f, t, y], can, out, w ? tuned(w).dead : DEAD));
    if (out) setVx(out.vx);
    sim.axes([f, t, y], keyF.current);
  };
  // 컴퓨터 키(PC 는 조이스틱을 숨김 — drive.css): PC «시뮬» 탭(SimView)과 같은 키 표·규칙. 움직일 수 있을 때만 받고 반복 keydown 은 무시,
  // 뗌·창 초점 잃음·탭 숨김 = 0. 수정키 조합·입력칸은 조종 아님. Space = STOP 은 App 공통 층
  const keyRef = useRef({ live, put, push, sync }); keyRef.current = { live, put, push, sync };
  useEffect(() => {
    const apply = () => {
      if (!keyRef.current.live || !canDrive()) held.current.clear();
      const k = sim.get().link?.welcome, on: TeleopKey[] = [];
      held.current.forEach((_, c) => { const t = KEYMAP[keyCode(c)]; if (t) on.push(t); });
      const a = k ? keyAxes(on, k) : [0, 0, 0];
      input.current[1] = a[1]; input.current[2] = a[2]; keyRef.current.put(0, a[0], true);
    };
    const down = (e: KeyboardEvent) => {
      if (held.current.size && (metaCut(e) || e.key === 'Control' || e.key === 'Alt')) return zero();   // 단축키 시작 — macOS 는 Cmd 뒤 keyup 이 안 올 수 있음(RV-429 ③)
      if (!(keyCode(e.code) in KEYS) || e.repeat || e.ctrlKey || e.metaKey || e.altKey || field(e.target) || !keyRef.current.live || !canDrive()) return;
      e.preventDefault(); held.current.set(e.code, keyRef.current.sync()); apply();
    };
    const up = (e: KeyboardEvent) => { if (metaCut(e) && held.current.size) zero(); else if (held.current.delete(e.code)) apply(); };
    const zero = () => { held.current.clear(); gen.bump(); apply(); };   // 창 밖에서 뗀 키·손가락은 알 수 없다 — 세대 +1, 누르던 스틱도 다시 눌러야
    const hide = () => { if (document.visibilityState === 'hidden') zero(); };
    addEventListener('keydown', down); addEventListener('keyup', up); addEventListener('blur', zero); document.addEventListener('visibilitychange', hide);
    const off = sim.subscribe(() => keyRef.current.push());   // 잠김·해제·stop_gen·STOP 이 오면 손을 대지 않아도 그 자리에서 세대를 맞춰 0
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); removeEventListener('blur', zero); document.removeEventListener('visibilitychange', hide); off(); };
  }, []);
  /** 나가기: 0 → 조종권 반납(답 2 s 까지) → 확인된 반납만 작은 창으로(shrink — 연결·영상은 그대로, RB-SIM-PIP 11-11). 시뮬은 켠 채.
   *  거절·무응답이면 조종 화면에 남는다(연결·STOP 대상 보존, 입력 0, «다시 반납») */
  const leave = async () => {
    setMenu(''); setBar(false); setLeaving('wait');
    // «조종 시작» 답을 기다리는 중이면 그 답까지(2 s) 기다린다 — 축소 뒤 늦게 온 취득이 조종권을 남기지 않게(#329 검토)
    if (sim.get().link?.busy === 'take') await new Promise<void>((f) => {
      const t = setTimeout(() => { off(); f(); }, 2000), off = sim.subscribe(() => { if (sim.get().link?.busy !== 'take') { clearTimeout(t); off(); f(); } });
    });
    const k = sim.get().link;
    const ok = k?.lease ? await Promise.race([sim.release(), new Promise<boolean>((f) => setTimeout(() => f(false), 2000))])
      : !k?.st?.lease_id && k?.busy !== 'release' && k?.busy !== 'take';   // 조종권 없음 = 반납할 것 없음. 서버가 아직 내 것이라 알리거나 반납·취득 답을 기다리는 중이면 확인 못 함
    if (sim.get().robot?.robot_id !== r.robot_id || sim.get().step !== 'drive') return;
    if (ok) shrink(cam); else setLeaving('fail');
  };
  const left = l.exp ? Math.floor(l.exp - Date.now() / 1000) : Infinity;
  const runtimeLeft = remainingTime(s.runtimeUntil);
  const lock = lockOf(l);
  const who = !st || !open ? '' : st.lease_id ? '조종 중(나)' : !st.controller ? '조종하는 사람 없음' : st.controller_connected ? '다른 사람이 조종 중' : '조종자 연결 끊김(자리 예약 중)';
  const soc = st?.battery?.soc, wait = Math.max(0, Math.ceil((s.retryAt - performance.now()) / 1000)), stop = stopText(s);
  // OUTPUT_STALLED·시나리오 실행 안내가 뜰 때는 영상 자리 문구를 숨긴다(아래 안내 칸과 겹침). 실제 영상 장애(lost·none)는 안내 줄 아래로 옮겨 계속 보인다
  const stalled = open && !!st?.latched && st.safety_reason === 'OUTPUT_STALLED', hideCam = stalled || run.notes.length > 0;
  const safe = [   // 카드 첫 줄 = 맨 앞(안전·연결 먼저 · 등급 1 · 2 는 모두)
    stop,
    stalled && STALLED,
    leaving === 'wait' && '조종권을 반납하고 나가는 중입니다…',
    leaving === 'fail' && '조종권 반납을 확인하지 못했습니다 · 입력은 0 입니다. 다시 반납하거나 STOP 을 누르세요.',
    l.at === 'closed' && l.why,
    open && left < 60 && (moving ? `출입증 ${Math.max(0, left)}초 남음 · 만료되면 실행이 일시정지됩니다. 다시 연결한 뒤 이 화면에서 «이어서»를 누르세요.`
      : `출입증 ${Math.max(0, left)}초 남음 · 만료되면 로봇이 멈추고 조종권이 비워집니다. 새 출입증으로 다시 연결하세요.`),
    // 영상 자리 글을 안내 줄로 옮긴 것(알림 아님) · 영상 칸처럼 늘 보임
    hideCam && (cam === 'rgb' && !media.has('rgb') ? (l.cam === 'lost' || l.cam === 'none') && CAM[l.cam] : relink(cam) && why(media.get()[cam], cam)),
    ...run.notes.filter(linkLost),   // 실행 중 화면 연결 끊김(등급 2 · 다시 연결하는 동안 끊겼다는 유일한 안내 · 검수 #548 R1)
    SAFE_NOTICE.includes(l.notice) && l.notice,
  ].filter(Boolean) as string[];
  const rest = [   // 임무 · 확인 · 힌트(등급 3~5) = 한 칸
    ...run.notes.filter((t) => !linkLost(t)),
    timeNotice(runtimeLeft),
    !SAFE_NOTICE.includes(l.notice) && l.notice,
    unsupported,
    fm.notice,
    !unsupported && mine && clipNote && `명령 범위 조정 · 허용 범위로 잘랐습니다.${smooth || !can.spin ? '' : ' 끝까지 밀어야 움직입니다.'}`,
  ].filter(Boolean) as string[];
  const notes = [...safe, ...rest];
  const said = notes.length > 0 && notes.every((t) => shut.includes(t));   // 닫을 때 보이던 안내뿐이면 숨김(새 안내가 하나라도 생기면 다시 보임)
  const slot = useSlot(safe, rest, Object.values(RESULT).includes(l.notice) ? [l.notice] : []);   // 조종권 넘김 결과 = 확인 2 초
  const hint = useHint(cam === 'external' ? orbitWhy || orbitNote : '');
  const acts = leaving ? leaving === 'fail' && [
    <button key="rel" type="button" className="btn pri" onClick={leave}>다시 반납</button>,
    l.at === 'closed' && <button key="re" type="button" className="btn" disabled={!!wait} onClick={() => sim.connect()}>{wait ? `다시 연결(${wait}초 뒤)` : '다시 연결'}</button>,
  ].filter(Boolean) : [
    open && !mine && <button key="take" type="button" className="btn pri" disabled={l.busy === 'take' || runHolds(l)} onClick={() => sim.take()}>조종</button>,
    open && mine && st?.latched !== false && <button key="unlock" type="button" className="btn pri" disabled={l.busy === 'unlock'} onClick={restart.open}>다시 시작</button>,
    l.at === 'closed' && <button key="re" type="button" className="btn pri" disabled={!!wait} onClick={() => sim.connect()}>{wait ? `다시 연결(${wait}초 뒤)` : '다시 연결'}</button>,
    open && left < 60 && <button key="pass" type="button" className="btn" onClick={() => sim.connect()}>{moving ? '새 출입증으로 다시 연결(실행 일시정지)' : '새 출입증으로 다시 연결'}</button>,
    open && !mine && !(left < 60) && relink(cam) && <button key="media" type="button" className="btn" data-media-again onClick={() => sim.connect()}>영상 다시 받기</button>,   // 조종 중이면 다시 연결이 조종을 끊으므로 내지 않음
    ...run.acts,
  ].filter(Boolean);
  const lim = w && tuned(w).L;   // 시뮬은 조직 값으로 좁힌 범위
  const range = lim && `로봇 허용 범위(앞 ${lim.vx_max.toFixed(2)} m/s${can.back ? `, 뒤 ${(-lim.vx_min).toFixed(2)} m/s` : ''}${can.left || can.right ? `, 옆 ±${lim.vy_max} m/s` : ''}, 회전 ±${lim.wz_max} rad/s) 밖은 잘라 보냅니다.${!can.spin ? ' 제자리 회전은 앞으로 밀면서 돌리세요.' : ''}`;
  // 알약 하나: 정상이면 «시뮬 · 속도», 잠금·연결·보기는 그 말, 시나리오 실행 중이면 «실행 2/3»(잠금·끊김이 먼저)
  const state = r.state !== 'RUNNING' ? STATE[r.state] : lock.tone !== 'ok' ? lock.text : runText(l);
  const toggle = () => { if (menu || bar) { setMenu(''); setBar(false); } else setMenu('menu'); };
  // 큰 화면 끌기 = 외부 카메라 시점(드래그 yaw·pitch, 핀치 거리) — 조이스틱은 다른 요소라 그 누름은 여기 오지 않고, 이 끌기는 sim.axes 를 부르지 않는다
  const video = (small: boolean) => small ? <Video ch={cam} quiet /> : <Video ch={cam} fit="cover" clean quiet={hideCam} {...drag} data-orbit={orbitWhy ? undefined : ''} />;
  return <section className="dv ph" style={{ flexBasis: '100%' }} aria-label="조종" data-sim-drive onContextMenu={(e) => e.preventDefault()}>
    <div className="dv-body"><div className="dv-stage rgb">
      {big && hasMap && mini ? <SimMap m={fm} big /> : video(false)}
      <div className="dv-safe">
      {hasMap && mini && <button type="button" className="dv-mini" aria-label={big ? '영상 크게' : '지도 크게'} data-sim-mini onClick={() => setBig(!big)}>{big ? video(true) : <SimMap m={fm} />}</button>}
      <button type="button" className="dv-gear dv-leave" aria-label="나가기" disabled={leaving === 'wait'} data-sim-leave onClick={leave}>{ICON.back}</button>
      <div className="dv-cams" role="group" aria-label="영상 고르기">
        {(['external', 'rgb'] as const).map((c) => <button key={c} type="button" aria-pressed={cam === c} data-cam-pick={c} onClick={() => setCam(c)}>{c === 'external' ? '외부' : 'RGB'}</button>)}
      </div>
      {cam === 'external' && (orbitWhy || orbitNote) && hint && !hideCam && !(big && hasMap && mini) && <p className="dv-orbit-why" data-orbit-why>{orbitWhy || orbitNote}</p>}
      <div className="dv-top" aria-label="상태" data-tone={r.state === 'RUNNING' ? lock.tone : 'off'} data-sim-pill>
        시뮬 · {state && <>{state} · </>}<span className="mono" data-sim-vx>{(live ? vx : 0).toFixed(2)} m/s</span>
      </div>
      <button type="button" className="dv-menu-btn" aria-label="메뉴" aria-expanded={!!menu || bar} data-sim-menu onClick={toggle}>{ICON.grid}</button>
      {menu === 'menu' && <div className="dv-menu" role="group" aria-label="메뉴 항목">
        {can.experimental && <p className="dv-exp" role="note" aria-label={EXP} data-sim-exp>시험용 · 넘어질 수 있음</p>}
        <button type="button" className="btn" aria-label="시나리오" data-sim-scn-btn onClick={() => { setMenu(''); setBar(true); }}>{ICON.route}<span>시나리오</span></button>
        {hasMap && <button type="button" className="btn" aria-pressed={mini} data-sim-map-toggle onClick={() => { setMenu(''); setMini(!mini); setBig(false); }}>{ICON.map}<span>{mini ? '지도 끄기' : '지도 보기'}</span></button>}
        <button type="button" className="btn" onClick={() => setMenu('set')}>{ICON.set}<span>설정</span></button>
        <button type="button" className="btn" onClick={() => setMenu('info')}>{ICON.info}<span>정보</span></button>
        <button type="button" className="btn" data-sim-end onClick={() => { setMenu(''); sim.end(); }}>{ICON.end}<span>시뮬 끝내기</span></button>
      </div>}
      {bar && <ScenarioBar s={s} r={r} started={() => setBar(false)} />}
      {menu === 'set' && <Sheet title="설정" close={() => setMenu('')}>
        {smooth ? <p className="dv-note">시뮬 전용 · 멈출 때 가끔 넘어질 수 있음(측정 34회 중 3회){blocked && ` · ${blocked}은 아직 지원하지 않습니다`}</p> : <>
        <div className="fh-row" role="group" aria-label="속도 단계" aria-describedby="sim-speed-note">
          <button type="button" className="btn" disabled aria-pressed={false}>느림</button>
          <button type="button" className="btn pri" aria-pressed={true}>보통 · 0.6 m/s</button>
          <button type="button" className="btn" disabled aria-pressed={false}>빠름</button>
        </div>
        <p id="sim-speed-note" className="dv-note">느림·빠름{blocked && `·${blocked}`}: 시뮬에서 아직 확인 안 됨</p></>}
        {can.experimental && <p className="dv-note">{EXP}</p>}
        {range && <p className="dv-note" data-sim-range>{range}</p>}
        {open && mine && <div className="fh-row"><button type="button" className="btn" disabled={l.busy === 'release'} onClick={() => sim.release()}>조종권 반납</button><span className="lbl">보기 연결은 남습니다.</span></div>}
      </Sheet>}
      {menu === 'info' && <Sheet title="정보" close={() => setMenu('')}>
        <div className="fh-row dv-line" style={{ flexWrap: 'wrap' }} data-sim-info>
          <h2>{short(r.robot_id)}</h2><Chip tone="off" text="시뮬" /><span className="lbl">{worldName(s, r.world_id)}</span>
          {runtimeLeft !== null && <span className="mono">남은 시간 {minutes(runtimeLeft)}</span>}
          {who && <span>{who}</span>}
          {soc != null && <span className="mono">{batPct(soc)}%</span>}
          {l.rtt != null && open && <span className="mono">지연 {l.rtt} ms</span>}
          {w && <span className="lbl">정책 {w.policy.name} {w.policy.version}</span>}
          {st?.sim_wall_delta_s != null && <span className="lbl" title="참고용">시뮬 시계 차 {st.sim_wall_delta_s.toFixed(1)} s</span>}
          <Chip {...lock} />
        </div>
        {run.dev}
      </Sheet>}
      {(notes.length > 0 && !said || !!acts && acts.length > 0) && <div className="dv-act" data-sim-card data-bare={said || notes.length === 0 || undefined}>
        {notes.length > 0 && !said && <div className="dv-act-head"><div className="dv-act-t"><Notes slot={slot} /></div>
          <button type="button" className="dv-x" aria-label="안내 닫기" data-sim-card-close onClick={() => setShut(notes)}>{ICON.close}</button></div>}
        {acts && acts.length > 0 && <div className="fh-row">{acts}</div>}
        <HeldRun />
      </div>}
      {restart.live && <RestartAskBox name={short(r.robot_id)} cancel={restart.close} go={() => restart.go(() => sim.unlock())} />}
      {l.ask && mine && <TakeoverAsk id="sim-ask-t" title="다른 사람이 이 시뮬 로봇의 조종권을 요청했습니다" give={() => sim.respond(true)} keep={() => sim.respond(false)} />}
      {mine && open && <><Stick label="전후" both on={live} epoch={+live} gen={gen} press={sync} grip={(o) => { sg.current[0] = o; }} lift={push} set={(v, y) => { put(2, y); put(0, v); }}>
          <Arrows on={{ up: true, down: can.back, left: can.left, right: can.right }} /></Stick>
        <Stick label="회전" on={live} epoch={+live} gen={gen} press={sync} grip={(o) => { sg.current[1] = o; }} lift={push} set={(v) => put(1, v)}><Arrows on={{ left: true, right: true }} /></Stick>
        <p className="dv-keys" data-sim-keys>W/↑ S/↓ 앞뒤 · A D 회전 · <span data-key-off={can.left || can.right ? undefined : ''} style={can.left || can.right ? undefined : { opacity: .55 }}
          title={can.left || can.right ? undefined : SIDE_OFF}>← → 옆{can.left || can.right ? '' : '(막힘)'}</span></p></>}
      </div>
    </div></div>
  </section>;
}

/** 작은 창(RB-SIM-PIP 11-11 현민님): 나가기(반납 확인) 뒤 시뮬 연결·영상을 끊지 않고 화면 구석에 띄운다 — 아래 화면(로봇 연결·서버 경유 실기 조종·기록)은 그대로 쓴다.
 *  조종권이 없어 입력 0(키·조이스틱은 여기 오지 않음). 크게 보기 = 조종 화면(조종권은 «조종 시작»부터, 자동 재개 없음 — held 면 막음: 실기 조종 화면을 끝낸 뒤),
 *  시뮬 정지 = 머리줄 STOP 과 같은 sim.stop(조종권 없이 됨), 닫기 = 예전 나가기 끝(연결 닫고 띄우기 카드). 상태 줄을 끌어 옮긴다 */
export function SimPip({ cam, big, held }: { cam: Cam; big: () => void; held?: boolean }) {
  const s = useSim(), l = s.link, r = s.robot, [at, setAt] = useState<[number, number] | null>(null), grab = useRef<[number, number] | null>(null);
  useTick(true);
  const stopPress = useStopPress(() => sim.stop());   // pointerdown 즉시 — 실기 스틱을 쥔 채 눌러도(RV-456 1)
  if (!l || !r) return null;
  const lock = lockOf(l), text = r.state !== 'RUNNING' ? STATE[r.state] : lock.tone === 'bad' || !l.st ? lock.text : runText(l) || lock.text;
  const down = (e: PointerEvent<HTMLElement>) => { const b = stageRect(e.currentTarget.parentElement!); grab.current = [sx(e) - b.left, sy(e) - b.top]; e.currentTarget.setPointerCapture?.(e.pointerId); };
  const move = (e: PointerEvent<HTMLElement>) => {
    const g = grab.current, w = e.currentTarget.parentElement!; if (!g) return;
    setAt([Math.max(0, Math.min(vw() - w.offsetWidth, sx(e) - g[0])), Math.max(0, Math.min(vh() - w.offsetHeight, sy(e) - g[1]))]);
  };
  return <aside className="dv-pip" aria-label="시뮬 작은 창" data-sim-pip style={at ? { left: at[0], top: at[1], bottom: 'auto' } : undefined}>
    <div className="dv-pip-v"><Video ch={cam} /></div>
    <p className="dv-pip-t" role="status" data-tone={r.state === 'RUNNING' ? lock.tone : 'off'} data-sim-pip-state title="끌어서 옮기기"
      onPointerDown={down} onPointerMove={move} onPointerUp={() => { grab.current = null; }} onPointerCancel={() => { grab.current = null; }}>시뮬 · {text}</p>
    {held && <p className="dv-pip-t" data-sim-pip-held>실기 조종을 끝내면 크게 볼 수 있습니다</p>}
    <div className="dv-pip-row">
      <button type="button" className="btn" disabled={held} data-sim-pip-big onClick={big}>크게 보기</button>
      <button type="button" className="btn" data-sim-pip-stop {...stopPress}>시뮬 정지</button>
      <button type="button" className="btn" data-sim-pip-close onClick={() => sim.reset()}>닫기</button>
    </div>
  </aside>;
}

/** 예약 임무(RUN)가 Hub 를 쥐어 «조종 시작» 이 회색인 까닭 한 줄(08:14). 일시정지를 못 하는 것은 실행 칸(runView) 한 곳에만 쓴다.
 *  LEASE_HELD + RUN 답이 같은 말을 이미 띄웠거나 이 화면이 건 실행이면 없음. 주인 일시정지 계약(app-lx)이 오면 시험 먼저 쓰고 실행 칸에서 켠다 */
export function HeldRun() {
  const l = useSim().link;
  if (!l || !runHolds(l) || l.notice === HELD_RUN || sim.runMine(l.run)) return null;
  return <p className="lv-note" role="status" data-held-run data-run-say>{HELD_RUN}</p>;
}
