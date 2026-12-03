// 폰 임무 공용 부품(시안 u1_1 · u1_11 · u1_15 · app-lead 11-28 22:40 · 22:45): state.run 하나로 판정 · 칩 글 · 진행 막대 · 카드 이름 · 바탕 2D 지도 · 경로 · 다음 일. 단추 없음
// (서버 로봇의 일시정지 · 이어 가기는 app-lx 총괄 take 계약 뒤 · 내 시뮬은 simdrive 의 sim.runControl 그대로).
// 카드 이름 · 「오늘 n / m」 · 「예상 끝」(시안 u1_1 · 팀장 원문 · GUARD 208d5a68 8 번) = 오늘 일정(GET /schedule)에서 이 로봇의 run_id 같은 칸 + 그 시나리오 판.
// 할 일 말은 지점의 임무(GET /missions/{id}) 첫 단계 종류를 따른다. 이동이거나 종류를 모르면 표시하지 않는다.
// 남은 거리(W89 · 시안 「48 m 남음」 · 「48 m 전에」) = 받은 로봇 위치 → 남은 지점을 이은 곧은 거리(같은 판일 때만 · 서버 경로 거리 값이 없어 직선 합 · 못 재면 그리지 않음).
// 지도 판은 id 를 박지 않고 그 시나리오의 map_version_ids 에서 받는다(app-lx 가 새 판을 등록 중)
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import type { Location, MapVersion, Mission as Job, RunSnapshot, Scenario, ScenarioWaypoint, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { routeOf } from './u4/route';
import { MissionSite3D, siteBoard, type PhoneGoalRay } from './u1site3d';
import { judgePick } from '../goalpick';
import { goalBusy, sendGoal } from '../goal';
import type { Tone } from '../fake';
import { MapImage } from '../mapframe';
import { rt, useLive } from '../rt';
import { langPref, useLang } from '../lang';
import { EN } from '../lang.en';
import { kindLabel, kindOf, type Kind } from './missionkinds';

const DONE: RunSnapshot['status'][] = ['COMPLETED', 'FAILED', 'CANCELED'];
/** 끝나지 않은 실행이 있으면 임무 화면 */
export const missionOn = (r: RunSnapshot | null | undefined): r is RunSnapshot => !!r && !DONE.includes(r.status);
/** 로봇 칩 글(시안 u1_1 「순찰 중」 · u1_11 「일시정지됨」) */
export const missionChip = (r: RunSnapshot): { tone: Tone; text: string } =>
  r.status === 'PAUSED' ? { tone: 'warn', text: '일시정지됨' }
    : r.status === 'WAIT_CONFIRM' ? { tone: 'warn', text: '확인 기다림' }
    : r.status === 'QUEUED' || r.status === 'PREPARING' ? { tone: 'ok', text: '준비 중' }
    : { tone: 'ok', text: '순찰 중' };

/** 시안 u3_1(길 막힘 · W177): 에이전트가 길을 못 찾아 실행을 멈추면 서버 상태 run 이 FAILED · fail_code NAV_GOAL_REJECTED 로 온다(agent scenario_run _halt).
 *  그 값이 올 때만 칩 「길 막힘」 · 위 줄 띠. 「다시 시도 · 건너뛰기」 는 끝난 실행을 잇는 서버 길이 없고 폰은 임무 단추를 두지 않아(폰 범위 11/30) 「닫기」 하나 */
export const ROUTE_FAIL = 'NAV_GOAL_REJECTED';
export const routeBlocked = (r: RunSnapshot | null | undefined): r is RunSnapshot => !!r && r.status === 'FAILED' && r.fail_code === ROUTE_FAIL;
export const ROUTE_TITLE = '길을 못 찾았습니다';
/** 띠 아래 줄(시안 u3_1 「게이지 앞 통로 막힘 · 14:12」): 가던 지점 이름(없으면 번호 · step 은 0 부터) · 막힘을 처음 받은 시각(서버 실행 값에 시각이 없어 이 화면이 받은 때).
 *  지점 이름은 서버 값이라 사전에 없어 영어는 여기서 만든다(R41) */
export const routeWhere = (r: RunSnapshot, m?: Mission | null, at?: string) => {
  const nm = m?.wps[r.step]?.name, en = langPref() === 'en';
  const where = en ? (nm ? `Path to ${nm} blocked` : `Path to point ${r.step + 1} blocked`) : `${nm || `${r.step + 1} 번 지점`} 가는 길 막힘`;
  return at ? `${where} · ${at}` : where;
};
/** 막힌 실행을 처음 받은 시각(HH:MM) · 실행이 바뀌면 다시 잼 */
export function useRouteAt(r: RunSnapshot | null | undefined) {
  const id = routeBlocked(r) ? r.run_id : '', [at, setAt] = useState<{ id: string; t: string }>({ id: '', t: '' });
  useEffect(() => { if (id && at.id !== id) setAt({ id, t: hhmm(new Date().toISOString()) }); }, [id]);   // eslint-disable-line react-hooks/exhaustive-deps
  return id && at.id === id ? at.t : '';
}
/** 시안 u1_4(계단에서 멈춤 · W177): 정지 잠금 중 몸이 이만큼 기울면(롤 · 피치 큰 쪽, 도) 엎드려 힘 빼기를 막는다. 값 = 서버 상태 robot_info.attitude(라디안) */
export const TILT_NO_DAMP_DEG = 15;
export const tiltDeg = (att: { roll: number | null; pitch: number | null } | null | undefined) => {
  const v = [att?.roll, att?.pitch].filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length ? Math.round(Math.max(...v.map(Math.abs)) * 180 / Math.PI) : null;
};
/** 기울어 힘 빼기를 막을 때 위 줄 빨간 띠 글(시안 「계단 위 · 기울기 24° · 엎드리지 않습니다」: 계단인지는 서버 값이 없어 「경사 위」) */
export const tiltText = (deg: number) => (langPref() === 'en' ? `On a slope · tilt ${deg}° · will not lie down` : `경사 위 · 기울기 ${deg}° · 엎드리지 않습니다`);   // 숫자가 든 글이라 사전 대신 여기서(R41)

const two = (n: number) => String(n).padStart(2, '0');
const day = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const hhmm = (iso: string) => { const d = new Date(iso); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
/** 지도 m → 판 그림 px(screens/maps.tsx toPixel 과 같은 식 · 그 파일은 지도 탭 전체를 끌어와 폰 조종 화면에 넣지 않는다) */
const px = (v: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, x: number, y: number) => {
  const [ox, oy, yaw] = v.origin, dx = x - ox, dy = y - oy, c = Math.cos(yaw), s = Math.sin(yaw);
  return [(c * dx + s * dy) / v.resolution, v.height - (-s * dx + c * dy) / v.resolution].map((n) => Math.round(n * 10) / 10);
};

/** slot = 오늘 일정 칸(없으면 null · 일정 밖 실행은 실행 기록의 판 · 이름만 · n/of 0) */
export type Mission = { n: number; of: number; slot: ScheduleSlot | null; name: string; wps: ScenarioWaypoint[]; mv: string | null; /** 지점의 임무(mission_id → 임무 · 못 받은 것은 없음) */ jobs?: Record<string, Job> };

/** 지점들의 임무를 받는다(같은 id 는 한 번 · 못 받거나 꼴이 아니면 뺌) */
async function jobsOf(wps: readonly ScenarioWaypoint[], signal: AbortSignal): Promise<Record<string, Job>> {
  const ids = [...new Map(wps.filter((w) => w.mission_id).map((w) => [w.mission_id, w.mission_version] as const)).entries()];
  const got = await Promise.allSettled(ids.map(([id, ver]) => api.plan('missions', id, ver ?? null, signal)));
  const out: Record<string, Job> = {};
  got.forEach((g, i) => { if (g.status === 'fulfilled' && g.value && Array.isArray((g.value as Job).steps)) out[ids[i][0]] = g.value as Job; });
  return out;
}
type JobKind = Exclude<Kind, 'MOVE' | 'UNKNOWN'>;
export const jobKind = (w: ScenarioWaypoint | undefined, jobs: Record<string, Job> | undefined): JobKind | null => {
  if (!w || !jobs) return null;
  const k = kindOf(w, jobs);
  return k === 'MOVE' || k === 'UNKNOWN' ? null : k;
};
/** 기록 탭(History)과 구분해 임무 카드의 기록은 log로 표시한다. */
const jobLabelEn = (k: JobKind) => {
  if (k === 'SENSOR_LOG') return 'log';
  const label = EN[kindLabel(k)];
  return k === 'PHOTO' || k === 'WAIT' ? label.toLowerCase() : label;
};
/** 남은 거리 m(W89): 로봇 위치 → 지금 지점(next) · 그 뒤 남은 지점까지 이은 곧은 거리(left). 로봇이 지금 지점과 다른 판이거나 위치가 없으면 null.
 *  남은 지점 가운데 다른 판(층)이 있으면 left 는 그 앞까지가 아니라 null(층 사이 거리를 모름) */
export function leftOf(pose: Location | null | undefined, wps: readonly ScenarioWaypoint[], step: number): { next: number; left: number | null } | null {
  const w = wps[step];
  if (!w || !pose || pose.x == null || pose.y == null || pose.map_version_id !== w.map_version_id || !Number.isFinite(pose.x) || !Number.isFinite(pose.y)) return null;
  const next = Math.hypot(w.x - pose.x, w.y - pose.y), rest = wps.slice(step);
  if (rest.some((x) => x.map_version_id !== w.map_version_id)) return { next, left: null };
  let left = next;
  for (let i = 1; i < rest.length; i++) left += Math.hypot(rest[i].x - rest[i - 1].x, rest[i].y - rest[i - 1].y);
  return { next, left };
}
const meters = (m: number) => `${Math.round(m)} m`;
type Choose = (mine: ScheduleSlot[]) => number;

/** 오늘 이 로봇의 확정 임무 칸(시작 순) 중 pick 이 고른 칸 + 그 시나리오 판. key 가 바뀔 때만 다시 받는다.
 *  orphan = 고른 칸이 없을 때 쓸 값(일정 밖 실행 · mai 23:47 K-02 가스 점검: 바탕 지도가 비어 「카메라 신호 없음」 만 보였음) */
function useSlot(robot: string, key: string, pick: Choose, orphan?: (signal: AbortSignal) => Promise<Mission | null>) { return useSlotGot(robot, key, pick, orphan)[0]; }
/** useSlot + 일정을 받았는지(got · 받기 전에는 「없음」 으로 그리지 않게) */
function useSlotGot(robot: string, key: string, pick: Choose, orphan?: (signal: AbortSignal) => Promise<Mission | null>): [Mission | null, boolean] {
  const [s, setS] = useState<Mission | null>(null), [got, setGot] = useState(false);
  useEffect(() => {
    setS(null); setGot(false);
    if (!key) return;   // 임무 없음 = 받지 않음
    const ac = new AbortController();
    api.schedule(day(), Intl.DateTimeFormat().resolvedOptions().timeZone, ac.signal).then((d) => {
      const mine = d.slots.filter((x) => x.robot_id === robot && x.kind === 'CONFIRMED').sort((a, b) => a.start.localeCompare(b.start));
      const i = pick(mine), x = mine[i];
      if (!x && orphan) return orphan(ac.signal).then(async (m) => { if (!m || ac.signal.aborted) return; setS(m); const jobs = await jobsOf(m.wps, ac.signal); if (!ac.signal.aborted && Object.keys(jobs).length) setS({ ...m, jobs }); });
      if (!x?.scenario_id) { if (!ac.signal.aborted) setGot(true); return; }   // 고른 칸 없음 = 받음(빈 칸) · 칸이 있으면 판 · 이름을 받은 뒤에 got(그 사이 「임무 추가」 가 비치지 않게)
      return api.plan('scenarios', x.scenario_id, x.scenario_version, ac.signal).then((p) => {
        const sc = p as Scenario, wps = sc.waypoints ?? [], m: Mission = { n: i + 1, of: mine.length, slot: x, name: sc.name, wps, mv: sc.map_version_ids?.[0] ?? sc.waypoints?.[0]?.map_version_id ?? null };
        if (ac.signal.aborted) return;
        setS(m); setGot(true);   // 판 · 이름 먼저, 할 일 말은 임무를 받은 뒤
        return jobsOf(wps, ac.signal).then((jobs) => { if (!ac.signal.aborted && Object.keys(jobs).length) setS({ ...m, jobs }); });
      });
    }).catch(() => {});
    return () => ac.abort();
  }, [robot, key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return [s, got];
}
/** 지금 실행(run_id)의 일정 칸 · 시나리오. 카드와 지도가 같이 쓴다 */
export const useMission = (robot: string, runId: string) => useSlot(robot, runId, (mine) => mine.findIndex((x) => x.run_id === runId),
  // 일정 칸에 없는 실행: 실행 기록의 판 · 이름(경로 · 지점은 시나리오 id 가 없어 못 받음 = 지도 · 로봇 점만)
  // 경로 · 지점은 PC 로봇 탭과 같은 길(routeOf: 이 로봇 ACTIVE 배정 가운데 같은 이름이 꼭 하나일 때 그 판) · 못 고르면 지도 · 로봇 점만(W22 1130 다음 지점 이름표)
  (signal) => api.runHistory(runId, signal).then(async (h) => {
    const name = h.scenario_name_snapshot ?? h.scenario_name, rt = await routeOf(robot, h.scenario_name, signal);
    return { n: 0, of: 0, slot: null, name, wps: 'wps' in rt ? rt.wps : [], mv: h.map_version_id };
  }));

function Card({ head, title, right, total, done, line, line2, pz, dots }: { head?: string; title: string; right?: string; total: number; done: number; line: ReactNode; line2?: ReactNode; pz?: boolean; dots?: ReactNode }) {
  return <div className="g dk u1-mission">
    <div className="row mh">
      <span className="row">{head && <span className="mn">{head}</span>}<b>{title}</b></span>
      {right && <span className="me">{right}</span>}
    </div>
    {total > 0 && <div className="row mb">{Array.from({ length: total }, (_, i) => <i key={i} className={i < done ? 'on' : undefined} />)}</div>}
    <div className="row mf"><span className={`ml${pz ? ' pz' : ''}`}>{line}</span>{dots}</div>
    {line2 && <div className="row mf mf2" data-u1-next-step><span className="ml2">{line2}</span></div>}
  </div>;
}

/** 시안 u1_11 카드 줄 앞 ⏸(13 px) */
const PAUSE_IC = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true" style={{ width: '13px', height: '13px' }}><rect x="14" y="3" width="5" height="18" rx="1" /><rect x="5" y="3" width="5" height="18" rx="1" /></svg>;

/** 왼쪽 아래 임무 카드(시안 u1_1 · u1_11): 아래 줄 = 「2 / 4  게이지 읽기 · 48 m 남음」 · 일시정지 「⏸ 게이지 48 m 전에 서 있음」.
 *  할 일 말 · 거리는 자료가 있을 때만(지점 임무 · 같은 판 로봇 위치) */
export function MissionCard({ m, run, dots, hold, pose }: { m: Mission | null; run: RunSnapshot; dots?: ReactNode; hold?: string; pose?: Location | null }) {
  const { done, total } = run.progress, at = Math.min(run.step + 1, total), w = m?.wps[run.step], wp = w?.name || '', paused = run.status === 'PAUSED';
  const k = jobKind(w, m?.jobs), en = useLang() === 'en', blocked = routeBlocked(run);
  // 서버 남은 거리(app-lx 16:59 · 25c96be4 · state.run.remaining_m · 웨이포인트 꺾은선): 수 = 그 값, null = 서버가 못 잼 → 비움(지어내지 않음),
  // 칸 없음(옛 서버) = 앱이 받은 위치로 같은 꺾은선(leftOf)
  const srvLeft = (run as RunSnapshot & { remaining_m?: number | null }).remaining_m, far = m ? leftOf(pose, m.wps, run.step) : null;
  const left = blocked ? null : srvLeft === undefined ? far?.left ?? null : srvLeft;
  const line: ReactNode = hold ? hold   // 정지 잠금 등 안전 글이 임무 줄보다 먼저(drive.tsx lockFirst)
    : !total ? missionChip(run).text
    : paused ? <>{PAUSE_IC}{`\u00a0${wp || `${at} / ${total} 지점`} ${far ? `${meters(far.next)} 전에` : '가기 전에'} 서 있음`}</>
    // 번호 · 지점 이름(서버 값) · 할 일 · 거리. inline-flex에서 간격을 유지하려고 할 일 앞에 \u00a0을 쓴다.
    : <>{`${at} / ${total}`}{wp ? ` \u00a0${wp}` : ''}{k && <span translate="no">{`${wp ? '\u00a0' : ' \u00a0'}${en ? jobLabelEn(k) : kindLabel(k)}`}</span>}{left != null && <span className="mu">{` · ${meters(left)} 남음`}</span>}</>;
  // MB38(팀장 15:38 「지금 단계 포함 두 단계」): 지금 줄 아래에 다음 단계 한 줄(지점 자료가 있을 때만 · 마지막 단계면 없음)
  const w2 = !hold && total && at < total ? m?.wps[run.step + 1] : undefined, k2 = w2 ? jobKind(w2, m?.jobs) : null;
  const line2: ReactNode = w2 ? <>{`${at + 1} / ${total}`}{w2.name ? ` \u00a0${w2.name}` : ''}{k2 && <span translate="no">{`\u00a0${en ? jobLabelEn(k2) : kindLabel(k2)}`}</span>}{en ? ' · next' : ' · 다음'}</> : undefined;
  return <Card head={m?.slot ? `오늘 ${m.n} / ${m.of}` : undefined} title={m?.name || '임무'} right={blocked ? undefined : `예상 끝 ${m?.slot ? hhmm(m.slot.end) : '계산 전'}`} total={total} done={done} line={line} line2={line2} pz={paused || !!hold} dots={dots} />;
}

/** 바탕 2D 지도(시안 u1_1 평면): 시나리오 판 그림 + 경로(지난 길 따로) + 지점 점 + 지금 지점 번호표 + 로봇 점(같은 판일 때만) */
/** 왼쪽 시점 단추(시안 u1_1 · U1-08 따라 · 위 · 3D). follow = 로봇 둘레(판의 반 · 판 밖으로 안 나감) · top = 판 전체 · 3d = 현장 3D 낮은 시점(시안 u1_12).
 *  판이 공장 현장 좌표(siteBoard)면 셋 다 현장 3D(u1site3d · 시점끼리 날아감), 아니거나 WebGL · 모형이 없으면 2D(3d 는 follow 로) */
export type MapSight = 'follow' | 'top' | '3d';
/** fallback = 지도를 그리지 못할 때(임무 · 판 없음) 대신 그릴 것 — 그때 큰 보기는 영상이므로 보기 표지(drive.tsx) */
/** run = null(W80 · 내 로봇 첫 화면 · 임무 없음): 다음 일 판이면 그 경로 · 첫 지점 핀(시안 u1_1 「다음」 핀), 로봇이 선 판이면 지도 · 로봇만.
 *  trail = 걸은 길(받은 로봇 위치를 이은 선 · 지도 m) · 접근 금지 구역 = 판 features.zones NO_GO(시안 빨간 빗금 칸) */
export function MissionMap({ m, run, pose, view: sight0 = 'top', fallback = null, on3d, trail, goal }: { m: Mission | null; run: RunSnapshot | null; pose?: Location | null; view?: MapSight | 'fit'; fallback?: ReactNode;
  /** 3D 를 그릴 수 있는지(판 꼴 · WebGL · 모형) 바뀔 때마다 · 왼쪽 「3D」 단추가 씀 */ on3d?: (ok: boolean) => void;
  /** 로봇 이름(받기만 · W89: 시안 u1_1 은 로봇 점 위 이름 글이 없어 그리지 않음 · 이름은 왼쪽 위 칩) */ name?: string; trail?: readonly { x: number; y: number }[];
  /** 목표점 길게 누름(W119 · 현장 3D 겹만): robot · 내 조종권 · 못 고르는 까닭 글 · 조종권 글 */ goal?: { robot: string; mine: boolean; say: (m: string) => void; lease: () => void } }) {
  const mv = m?.mv ?? null, [v, setV] = useState<MapVersion | null>(null), [bad3, setBad3] = useState(false), [lost, setLost] = useState(false);
  useEffect(() => {
    setV(null); setBad3(false); setLost(false);
    if (!mv) return;
    const ac = new AbortController();
    api.version(mv, ac.signal).then((x) => { if (!ac.signal.aborted) setV(x); }, () => { if (!ac.signal.aborted) setLost(true); });   // 3D 판정 = 판 꼴(siteBoard) 하나 · 데모 현장 승인 판이라고 따로 3D 로 그리지 않음(W52 · 실기와 같은 규칙)
    return () => ac.abort();
  }, [mv]);
  const use3 = !!m && !!v && !bad3 && siteBoard(v);
  useEffect(() => { on3d?.(use3); }, [use3]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sight: MapSight = sight0 === 'fit' ? 'follow' : sight0, view = sight0 === 'fit' ? 'fit' : sight === '3d' ? 'follow' : sight;
  // 판 그림 1 px 이 화면에서 몇 px 인가(slice). 점 · 글 크기를 화면 px 로 맞춘다(작은 판이 크게 늘어나도 글이 커지지 않게). 못 재면 1
  // asp = 화면 칸 폭 / 높이(못 재면 null). 따라가기 상자는 이 비율로 잡아 slice 가 더 자르지 않게 — 정사각 판 · 넓은 폰에서 로봇 점이 밖으로 나가지 않음(Codex P2)
  const el = useRef<SVGSVGElement>(null), [k, setK] = useState(1), [asp, setAsp] = useState<number | null>(null);
  const me = v && pose && pose.map_version_id === v.id && pose.x != null && pose.y != null ? px(v, pose.x, pose.y) : null;
  const box = !v ? [0, 0, 1, 1] : view === 'follow' && me
    ? (() => {
      const w0 = v.width / 2, h0 = v.height / 2, a = asp ?? w0 / h0, [w, h] = w0 / h0 < a ? [h0 * a, h0] : [w0, w0 / a];
      const cl = (c: number, size: number, full: number) => (size >= full ? c - size / 2 : Math.min(Math.max(c - size / 2, 0), full - size));   // 판보다 큰 쪽은 로봇 가운데
      return [cl(me[0], w, v.width), cl(me[1], h, v.height), w, h];
    })()
    : view === 'fit' ? fitBox(v, [...(me ? [me] : []), ...(trail ?? []).map((p) => px(v, p.x, p.y)), ...(m?.wps ?? []).filter((w) => w.map_version_id === v.id).map((w) => px(v, w.x, w.y)),
      ...(v.features?.zones ?? []).filter((z) => z.type === 'NO_GO').flatMap((z) => z.polygon.map(([x, y]) => px(v, x, y)))], asp)
    : [0, 0, v.width, v.height];
  useLayoutEffect(() => {
    const b = el.current?.getBoundingClientRect();
    if (v && b && b.width && b.height) {
      setK(Math.max(b.width / box[2], b.height / box[3]));
      const a = b.width / b.height; if (asp == null || Math.abs(a - asp) > 1e-3) setAsp(a);
    }
  });
  if (!m || !v) return <>{!mv || lost ? fallback : null}</>;   // 판을 받는 동안은 빈 바탕(「지도 없음」 이 잠깐 비치지 않게)
  const step = run ? run.step : -1, done = run ? run.progress.done : 0, blocked = routeBlocked(run);
  const on = m.wps.map((w, i) => [w, i] as const).filter(([w]) => w.map_version_id === v.id);
  const pts = (l: typeof on) => l.map(([w]) => px(v, w.x, w.y).join(',')).join(' ');
  const now = run ? on.find(([, i]) => i === step) : on[0];   // 임무 없음 = 다음 일 첫 지점
  const nogo = (v.features?.zones ?? []).filter((z) => z.type === 'NO_GO' && z.polygon.length > 2);
  const walk = (trail ?? []).map((p) => px(v, p.x, p.y).join(',')).join(' ');
  const yaw = me && pose?.yaw != null ? -(pose.yaw - v.origin[2]) : null;   // 판 그림 위 방향(그림 y 는 아래로)
  // 3D 겹은 2D 뒤(같은 z · 늦게 = 위): 모형이 준비되면 2D 를 덮고, 못 그리면 2D 가 그대로 보인다
  return <><svg ref={el} className="u1-mmap" viewBox={box.map((n) => +n.toFixed(2)).join(' ')} preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-mission-map>
    <MapImage id={v.id} width={v.width} height={v.height} />
    {/* 출입 금지 = 시안 u1_1 빨간 빗금 칸만(글 없음 · W89: 칸 글이 다음 지점 이름표에 가려졌음) */}
    {nogo.map((z, i) => { const q = z.polygon.map(([x, y]) => px(v, x, y));
      return <g key={z.id || i} data-nogo={z.name}><polygon className="nogo" points={q.map((c) => c.join(',')).join(' ')} /></g>; })}
    {walk && <polyline className="walk" points={walk} data-walk-trail />}
    <polyline className="rt" points={pts(on)} />
    <polyline className="rt done" points={pts(on.filter(([, i]) => i <= step))} />
    {on.map(([w, i]) => { const [x, y] = px(v, w.x, w.y); return <circle key={i} className={`wp${i < done ? ' on' : ''}`} cx={x} cy={y} r={5 / k} />; })}
    {/* 다음 지점 이름표 = 시안 u1_1 .lbl(번호 동그라미 + 이름 + 칩 · 점 위 가운데) · 3D 겹(u1site3d)과 같은 꼴. 화면 px 로 그리려 1/k 로 줄인 HTML 겹(W83 · 「1게이지」 붙어 보임) */}
    {now && (() => { const [x, y] = px(v, now[0].x, now[0].y); return <g transform={`translate(${x} ${y - 9 / k}) scale(${1 / k})`}><foreignObject className="u1-wpl" x={-160} y={-40} width={320} height={40}>
      <span className="g dk lbl nx" data-wp-now data-wp-blocked={blocked ? '' : undefined}><b>{now[1] + 1}</b>{now[0].name ?? ''}{!blocked && <em className="up">다음</em>}</span></foreignObject></g>; })()}
    {me && yaw != null && <path className="cone" d={`M${me[0]} ${me[1]}L${me[0] + 30 / k * Math.cos(yaw - 0.44)} ${me[1] + 30 / k * Math.sin(yaw - 0.44)}L${me[0] + 30 / k * Math.cos(yaw + 0.44)} ${me[1] + 30 / k * Math.sin(yaw + 0.44)}Z`} />}
    {me && <circle className="halo" cx={me[0]} cy={me[1]} r={23 / k} />}
    {me && <circle className="me" cx={me[0]} cy={me[1]} r={9 / k} />}
  </svg>{use3 && <MissionSite3D v={v} wps={m.wps} step={Math.max(0, step)} blocked={blocked} pose={pose} sight={sight} fail={() => setBad3(true)} goalRobot={goal?.robot}
    pick={goal ? (ray) => phoneGoal(goal, v, ray) : undefined} />}</>;
}

/** 맞춤 상자(W80 · 조정 15:32 · 시안 u1_1 처럼 길이 한눈에): 로봇 · 걸은 길 · 지점 · 출입 금지를 모두 담고 둘레에 여백(폭의 15 % 와 2 m 중 큰 쪽 · 왼쪽 고르개 · 오른쪽 단추가 가리는 몫),
 *  화면 비율(asp)로 넓혀 slice 가 자르지 않게. 점이 없으면 판 전체 */
/** 폰 현장 3D 길게 누름 → 같은 규칙(goalpick judgePick) · 같은 보내기(goal.ts sendGoal). 지도 칸 막힌 칸 검사는 하지 않음(서버 NO_PATH) */
function phoneGoal(g: { robot: string; mine: boolean; say: (m: string) => void; lease: () => void }, v: MapVersion, ray: PhoneGoalRay | null) {
  const st = rt.get(g.robot).state;
  const out = judgePick({ inView: true, mine: g.mine, latched: st?.latched === true, remote: st?.remote_held === true, busy: goalBusy(g.robot),
    grid: { w: v.width, h: v.height, res: v.resolution, origin: v.origin, free: null }, ray: ray ?? { hits: [], floorAt: () => NaN, top: false, front: null, dirZ: -1 } });
  if (out.kind === 'lease') return g.lease();
  if (out.kind === 'why') return g.say(out.why);
  if (out.kind === 'goal' && !sendGoal(g.robot, { frame: 'map', map_version_id: v.id, floor_id: v.floor_id, x: out.x, y: out.y, z: Number.isFinite(out.z) ? out.z : undefined, yaw: null })) g.lease();
}
export function fitBox(v: Pick<MapVersion, 'width' | 'height' | 'resolution'>, pts: readonly (readonly number[])[], asp: number | null): [number, number, number, number] {
  if (!pts.length) return [0, 0, v.width, v.height];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  let [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = Math.max(0.15 * Math.max(x1 - x0, y1 - y0), 2 / (v.resolution || 0.05));
  x0 -= pad * 1.4; x1 += pad * 1.4; y0 -= pad; y1 += pad;   // 가로는 양옆 단추 줄 몫만큼 더
  let w = x1 - x0, h = y1 - y0;
  const a = asp ?? w / h;
  if (w / h < a) { const nw = h * a; x0 -= (nw - w) / 2; w = nw; } else { const nh = w / a; y0 -= (nh - h) / 2; h = nh; }
  return [x0, y0, w, h];
}

/** 내 로봇 첫 화면 바탕 판(W80 · 시안 u1_1): 임무 없음 = 다음 일 판(경로 · 첫 지점 핀) → 없으면 로봇이 선 승인 판(층이 있는 위치의 map_version_id · 로봇 탭 useBoard 와 같은 규칙) → 없으면 null(「지도 없음」).
 *  on 이 거짓이면 일정을 받지 않는다 */
export function useHomeMap(robot: string, loc: Location | null | undefined, on: boolean): Mission | null {
  const next = useNext(robot, on), mv = loc?.floor_id ? loc.map_version_id : null;
  if (!on) return null;
  if (next?.mv) return next;
  return mv ? { n: 0, of: 0, slot: null, name: '', wps: [], mv } : null;
}

/** 지금 뒤 첫 칸(실행 전) · 그 시나리오. on 이 거짓이면 받지 않는다 */
export function useNext(robot: string, on = true) { return useNextGot(robot, on)[0]; }
const useNextGot = (robot: string, on = true) => {
  const [key] = useState(() => String(Date.now()));
  return useSlotGot(robot, on ? key : '', (mine) => mine.findIndex((x) => !x.run_id && Date.parse(x.start) > Date.now()));
};

/** 다음 일 카드(시안 u1_15 「밸브 4 곳 · 약 25 분」): 지점들의 할 일 종류가 모두 같으면 그 말(「사진 4 곳」), 섞이거나 모르면 「지점 n 곳」 */
export function NextCard({ m, dots }: { m: Mission | null; dots?: ReactNode }) {
  if (!m?.slot) return null;
  const mins = Math.round((Date.parse(m.slot.end) - Date.parse(m.slot.start)) / 60000), n = m.wps.length;
  const ks = new Set(m.wps.map((w) => jobKind(w, m.jobs))), k = ks.size === 1 ? [...ks][0] : null;
  return <Card head={`다음 ${m.n} / ${m.of}`} title={m.name} right={`${hhmm(m.slot.start)} 시작`} total={n} done={0}
    line={<>{`${k ? kindLabel(k) : '지점'} ${n} 곳`}<span className="mu">{` · 약 ${mins} 분`}</span></>} dots={dots} />;
}

/** 임무 없는 첫 화면 왼쪽 아래(V15 · 조정 04:20): 오늘 다음 일 = 다음 일 카드(머리 「다음 n / m」 · 시작 시각), 아래 줄은 PC 관제 타일과 같은 말 「할 일 0 / 지점 수」 · 약 n 분.
 *  오늘 남은 일이 없으면 같은 자리에 「임무 추가」 단추 하나(PC 로봇 탭 idle 칸과 같은 말 · 팀장 「없는 칸은 할 일 단추」). 일정을 받기 전에는 그리지 않음 */
export function HomeCard({ robot, add }: { robot: string; add: () => void }) {
  const [m, got] = useNextGot(robot), en = useLang() === 'en';
  if (!got) return null;
  if (!m?.slot) return <div className="g dk u1-mission u1-idle" data-u1-home-card="none"><button type="button" className="btns" onClick={add} data-u1-add-mission>{ADD_MISSION}</button></div>;
  const mins = Math.round((Date.parse(m.slot.end) - Date.parse(m.slot.start)) / 60000), n = m.wps.length, at = hhmm(m.slot.start);
  // 숫자가 든 글은 사전 규칙이 없어 영어를 여기서(R41 · 「오늘 n / m」 · 「약 n 분」 은 사전 규칙이 있으나 한 줄로 맞춤)
  return <div data-u1-home-card="next" style={{ display: 'contents' }}><Card head={en ? `Next ${m.n} / ${m.of}` : `다음 ${m.n} / ${m.of}`} title={m.name} right={en ? `Starts ${at}` : `${at} 시작`} total={n} done={0}
    line={<>{en ? `Tasks 0 / ${n}` : `할 일 0 / ${n}`}<span className="mu">{en ? ` · about ${mins} min` : ` · 약 ${mins} 분`}</span></>} /></div>;
}
/** PC 로봇 탭 IDLE_MISSION 과 같은 말(그 파일은 PC 로봇 탭 전체를 끌어와 여기서 부르지 않음) */
export const ADD_MISSION = '임무 추가';
/** 폰에는 임무 탭이 없어(폰 범위 11/30) 누르면 PC 에서 하라는 한 줄 */
export const ADD_MISSION_PC = '임무는 PC 임무 탭에서 추가합니다';
export const ADD_MISSION_PC_EN = 'Add missions in the PC Missions tab';

/** 지난 일 칸의 끝 말(일정 run_state) */
const ENDED: Partial<Record<NonNullable<ScheduleSlot['run_state']>, string>> = { DONE: '끝남', FAILED: '실패' };
/** 시작하지 않은 칸(SKIPPED · MISSED)의 까닭 = 서버 스케줄러 run_code(scheduler.py settle). 「건너뜀」 같은 말 대신 사람이 아는 까닭(팀장 12/02 04:11 · 조정 05:07). [한국어, 영어] */
const NOT_RUN: Record<string, [string, string]> = {
  LEASE_HELD: ['사람이 조종 중이라 미룸', 'Held back: someone was driving'],
  STOP_LATCHED: ['사람이 멈춰 둬서 미룸', 'Held back: stopped by a person'],
  SAFETY_STOP: ['안전 정지 중이라 미룸', 'Held back: safety stop'],
  RUN_ACTIVE: ['다른 임무가 도는 중이라 미룸', 'Held back: another mission was running'],
  ROBOT_OFFLINE: ['로봇 연결이 끊겨 시작 못 함', 'Not started: robot offline'],
  WINDOW_PASSED: ['시작 시간이 지나 시작 못 함', 'Not started: start time passed'],
  SCHEDULER_RESTARTED: ['서버를 다시 켜는 사이라 시작 못 함', 'Not started: server restarted'],
  SERVER_BUSY: ['서버가 바빠 시작 못 함', 'Not started: server busy'],
  REAL_ROBOT_SCHEDULE_DISABLED: ['실기 자동 시작이 꺼져 있음', 'Not started: auto start is off for real robots'],
  CONFIRMER_NOT_ALLOWED: ['일정을 확정한 사람 권한이 없어 시작 못 함', 'Not started: confirmer lacks permission'],
  NO_ASSIGNMENT: ['이 로봇에 임무 배정이 없어 시작 못 함', 'Not started: mission not assigned to this robot'],
  ASSIGNMENT_INVALID: ['임무 배정이 바뀌어 시작 못 함', 'Not started: assignment changed'],
  MULTI_FLOOR: ['여러 층 임무라 시작 못 함', 'Not started: multi-floor mission'],
  RUN_NOT_ALLOWED: ['로봇이 시작을 거절함', 'Not started: robot refused to start'],
};
/** 지난 일 아래 줄: 끝남 · 실패 · 시작 못 한 까닭(모르는 코드 = 「시작 못 함」) */
export function endedLine(slot: Pick<ScheduleSlot, 'run_state' | 'run_code'>): string {
  const st = slot.run_state, en = langPref() === 'en';
  if (st === 'SKIPPED' || st === 'MISSED') { const t = slot.run_code ? NOT_RUN[slot.run_code] : undefined; return t ? t[en ? 1 : 0] : en ? 'Not started' : '시작 못 함'; }
  return (st && ENDED[st]) || '지난 일';
}
/** 지난 일 카드(시안 u1_1 넘기기 점의 왼쪽 칸 · 카드 꼴은 시안에 없어 같은 카드 틀): 오늘 n / m · 이름 · 끝 시각 · 일정의 끝 말 */
export function PrevCard({ m, dots }: { m: Mission | null; dots?: ReactNode }) {
  if (!m?.slot) return null;
  return <Card head={`오늘 ${m.n} / ${m.of}`} title={m.name} right={`${hhmm(m.slot.end)} 끝`} total={0} done={0} line={endedLine(m.slot)} dots={dots} />;
}
/** 지금 실행 칸 바로 앞 칸(오늘 이 로봇 · 시작 순) */
const usePrev = (robot: string, runId: string) => useSlot(robot, runId, (mine) => mine.findIndex((x) => x.run_id === runId) - 1);

type Page = 'prev' | 'now' | 'next';
const PAGE_NAME: Record<Page, string> = { prev: '지난 일', now: '지금 임무', next: '다음 일' };
/** 왼쪽 아래 카드 자리(시안 u1_1 · u1_15): 지난 일 · 지금 임무 · 다음 일, 넘기기 점은 시안 순서(지난 · 지금 · 다음 · 지금이 가운데). 자료가 있는 칸만 점 */
export function MissionCards({ robot, m, run, hold }: { robot: string; m: Mission | null; run: RunSnapshot; hold?: string }) {
  const next = useNext(robot), prev = usePrev(robot, run.run_id), pose = useLive(robot).state?.location ?? null, [page, setPage] = useState<Page>('now');
  const pages = ([prev?.slot && 'prev', 'now', next?.slot && 'next'] as const).filter((x): x is Page => !!x), at = pages.includes(page) ? page : 'now';
  const dots = pages.length > 1 ? <span className="row dots" role="group" aria-label="카드 넘기기">{pages.map((p) =>
    <button key={p} type="button" aria-label={PAGE_NAME[p]} aria-pressed={at === p} className={at === p ? 'on' : undefined} onClick={() => setPage(p)} />)}</span> : undefined;
  // MB38 · MB64: 카드를 좌로 쓸면 지난 일 · 우로 쓸면 다음 일(팀장 원문 840 · 845 그대로). 점 누르기도 그대로. 40 px 넘게 옆으로 · 옆이 세로보다 클 때만
  const from = useRef<{ x: number; y: number } | null>(null);
  const flip = (dx: number) => {
    const to: Page = dx < 0 ? (at === 'next' ? 'now' : 'prev') : (at === 'prev' ? 'now' : 'next');
    if (pages.includes(to)) setPage(to);
  };
  const swipe = {
    onPointerDown: (e: RPointerEvent) => { from.current = { x: e.clientX, y: e.clientY }; },
    onPointerUp: (e: RPointerEvent) => {
      const f = from.current; from.current = null;
      if (!f) return;
      const dx = e.clientX - f.x, dy = e.clientY - f.y;
      if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) flip(dx);
    },
    onPointerCancel: () => { from.current = null; },
  };
  return <div className="u1-swipe" data-u1-swipe={at} {...swipe}>{at === 'next' ? <NextCard m={next} dots={dots} /> : at === 'prev' ? <PrevCard m={prev} dots={dots} /> : <MissionCard m={m} run={run} dots={dots} hold={hold} pose={pose} />}</div>;
}
