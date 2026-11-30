// 폰 임무 공용 부품(시안 u1_1 · u1_11 · u1_15 · app-lead 11-28 22:40 · 22:45): state.run 하나로 판정 · 칩 글 · 진행 막대 · 카드 이름 · 바탕 2D 지도 · 경로 · 다음 일. 단추 없음
// (서버 로봇의 일시정지 · 이어 가기는 app-lx 총괄 take 계약 뒤 · 내 시뮬은 simdrive 의 sim.runControl 그대로).
// 카드 이름 · 「오늘 n / m」 · 「예정 끝」 = 오늘 일정(GET /schedule)에서 이 로봇의 run_id 같은 칸 + 그 시나리오 판. 남은 거리는 서버 값이 없어 그리지 않는다.
// 지도 판은 id 를 박지 않고 그 시나리오의 map_version_ids 에서 받는다(app-lx 가 새 판을 등록 중)
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Location, MapVersion, RunSnapshot, Scenario, ScenarioWaypoint, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { routeOf } from './u4/route';
import { MissionSite3D, siteBoard } from './u1site3d';
import type { Tone } from '../fake';
import { MapImage } from '../mapframe';

const DONE: RunSnapshot['status'][] = ['COMPLETED', 'FAILED', 'CANCELED'];
/** 끝나지 않은 실행이 있으면 임무 화면 */
export const missionOn = (r: RunSnapshot | null | undefined): r is RunSnapshot => !!r && !DONE.includes(r.status);
/** 로봇 칩 글(시안 u1_1 「순찰 중」 · u1_11 「일시정지됨」) */
export const missionChip = (r: RunSnapshot): { tone: Tone; text: string } =>
  r.status === 'PAUSED' ? { tone: 'warn', text: '일시정지됨' }
    : r.status === 'WAIT_CONFIRM' ? { tone: 'warn', text: '확인 기다림' }
    : r.status === 'QUEUED' || r.status === 'PREPARING' ? { tone: 'ok', text: '준비 중' }
    : { tone: 'ok', text: '순찰 중' };

const two = (n: number) => String(n).padStart(2, '0');
const day = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const hhmm = (iso: string) => { const d = new Date(iso); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
/** 지도 m → 판 그림 px(screens/maps.tsx toPixel 과 같은 식 · 그 파일은 지도 탭 전체를 끌어와 폰 조종 화면에 넣지 않는다) */
const px = (v: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, x: number, y: number) => {
  const [ox, oy, yaw] = v.origin, dx = x - ox, dy = y - oy, c = Math.cos(yaw), s = Math.sin(yaw);
  return [(c * dx + s * dy) / v.resolution, v.height - (-s * dx + c * dy) / v.resolution].map((n) => Math.round(n * 10) / 10);
};

/** slot = 오늘 일정 칸(없으면 null · 일정 밖 실행은 실행 기록의 판 · 이름만 · n/of 0) */
export type Mission = { n: number; of: number; slot: ScheduleSlot | null; name: string; wps: ScenarioWaypoint[]; mv: string | null };
type Choose = (mine: ScheduleSlot[]) => number;

/** 오늘 이 로봇 칸(배터리 교체 칸 빼고, 시작 순) 중 pick 이 고른 칸 + 그 시나리오 판. key 가 바뀔 때만 다시 받는다.
 *  orphan = 고른 칸이 없을 때 쓸 값(일정 밖 실행 · mai 23:47 K-02 가스 점검: 바탕 지도가 비어 「카메라 신호 없음」 만 보였음) */
function useSlot(robot: string, key: string, pick: Choose, orphan?: (signal: AbortSignal) => Promise<Mission | null>) {
  const [s, setS] = useState<Mission | null>(null);
  useEffect(() => {
    setS(null);
    if (!key) return;   // 임무 없음 = 받지 않음
    const ac = new AbortController();
    api.schedule(day(), Intl.DateTimeFormat().resolvedOptions().timeZone, ac.signal).then((d) => {
      const mine = d.slots.filter((x) => x.robot_id === robot && x.kind !== 'BATTERY_SWAP').sort((a, b) => a.start.localeCompare(b.start));
      const i = pick(mine), x = mine[i];
      if (!x && orphan) return orphan(ac.signal).then((m) => { if (m && !ac.signal.aborted) setS(m); });
      if (!x?.scenario_id) return;
      return api.plan('scenarios', x.scenario_id, x.scenario_version, ac.signal).then((p) => {
        const sc = p as Scenario;
        if (!ac.signal.aborted) setS({ n: i + 1, of: mine.length, slot: x, name: sc.name, wps: sc.waypoints ?? [], mv: sc.map_version_ids?.[0] ?? sc.waypoints?.[0]?.map_version_id ?? null });
      });
    }).catch(() => {});
    return () => ac.abort();
  }, [robot, key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return s;
}
/** 지금 실행(run_id)의 일정 칸 · 시나리오. 카드와 지도가 같이 쓴다 */
export const useMission = (robot: string, runId: string) => useSlot(robot, runId, (mine) => mine.findIndex((x) => x.run_id === runId),
  // 일정 칸에 없는 실행: 실행 기록의 판 · 이름(경로 · 지점은 시나리오 id 가 없어 못 받음 = 지도 · 로봇 점만)
  // 경로 · 지점은 PC 로봇 탭과 같은 길(routeOf: 이 로봇 ACTIVE 배정 가운데 같은 이름이 꼭 하나일 때 그 판) · 못 고르면 지도 · 로봇 점만(W22 1130 다음 지점 이름표)
  (signal) => api.runHistory(runId, signal).then(async (h) => {
    const name = h.scenario_name_snapshot ?? h.scenario_name, rt = await routeOf(robot, h.scenario_name, signal);
    return { n: 0, of: 0, slot: null, name, wps: 'wps' in rt ? rt.wps : [], mv: h.map_version_id };
  }));

function Card({ head, title, right, total, done, line, pz, dots }: { head?: string; title: string; right?: string; total: number; done: number; line: string; pz?: boolean; dots?: ReactNode }) {
  return <div className="g dk u1-mission">
    <div className="row mh">
      <span className="row">{head && <span className="mn">{head}</span>}<b>{title}</b></span>
      {right && <span className="me">{right}</span>}
    </div>
    {total > 0 && <div className="row mb">{Array.from({ length: total }, (_, i) => <i key={i} className={i < done ? 'on' : undefined} />)}</div>}
    <div className="row mf"><span className={`ml${pz ? ' pz' : ''}`}>{line}</span>{dots}</div>
  </div>;
}

/** 왼쪽 아래 임무 카드(시안 u1_1 · u1_11) */
export function MissionCard({ m, run, dots, hold }: { m: Mission | null; run: RunSnapshot; dots?: ReactNode; hold?: string }) {
  const { done, total } = run.progress, at = Math.min(run.step + 1, total), wp = m?.wps[run.step]?.name || '', paused = run.status === 'PAUSED';
  const line = hold ? hold   // 정지 잠금 등 안전 글이 임무 줄보다 먼저(drive.tsx lockFirst)
    : !total ? missionChip(run).text
    : paused ? `${wp || `${at} / ${total} 지점`} 가기 전에 서 있음`
    : `${at} / ${total}${wp ? ` ${wp}` : ''}`;
  return <Card head={m?.slot ? `오늘 ${m.n} / ${m.of}` : undefined} title={m?.name || '임무'} right={`예정 끝 ${m?.slot ? hhmm(m.slot.end) : '없음'}`} total={total} done={done} line={line} pz={paused || !!hold} dots={dots} />;
}

/** 바탕 2D 지도(시안 u1_1 평면): 시나리오 판 그림 + 경로(지난 길 따로) + 지점 점 + 지금 지점 번호표 + 로봇 점(같은 판일 때만) */
/** 왼쪽 시점 단추(시안 u1_1 · U1-08 따라 · 위 · 3D). follow = 로봇 둘레(판의 반 · 판 밖으로 안 나감) · top = 판 전체 · 3d = 현장 3D 낮은 시점(시안 u1_12).
 *  판이 공장 현장 좌표(siteBoard)면 셋 다 현장 3D(u1site3d · 시점끼리 날아감), 아니거나 WebGL · 모형이 없으면 2D(3d 는 follow 로) */
export type MapSight = 'follow' | 'top' | '3d';
/** fallback = 지도를 그리지 못할 때(임무 · 판 없음) 대신 그릴 것 — 그때 큰 보기는 영상이므로 보기 표지(drive.tsx) */
/** run = null(W80 · 내 로봇 첫 화면 · 임무 없음): 다음 일 판이면 그 경로 · 첫 지점 핀(시안 u1_1 「다음」 핀), 로봇이 선 판이면 지도 · 로봇만.
 *  name = 로봇 이름표(시안 u1_1 로봇 위 이름) · trail = 걸은 길(받은 로봇 위치를 이은 선 · 지도 m) · 접근 금지 구역 = 판 features.zones NO_GO(시안 「출입 금지」) */
export function MissionMap({ m, run, pose, view: sight0 = 'top', fallback = null, on3d, name, trail }: { m: Mission | null; run: RunSnapshot | null; pose?: Location | null; view?: MapSight | 'fit'; fallback?: ReactNode;
  /** 3D 를 그릴 수 있는지(판 꼴 · WebGL · 모형) 바뀔 때마다 · 왼쪽 「3D」 단추가 씀 */ on3d?: (ok: boolean) => void; name?: string; trail?: readonly { x: number; y: number }[] }) {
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
  const step = run ? run.step : -1, done = run ? run.progress.done : 0;
  const on = m.wps.map((w, i) => [w, i] as const).filter(([w]) => w.map_version_id === v.id);
  const pts = (l: typeof on) => l.map(([w]) => px(v, w.x, w.y).join(',')).join(' ');
  const now = run ? on.find(([, i]) => i === step) : on[0];   // 임무 없음 = 다음 일 첫 지점
  const nogo = (v.features?.zones ?? []).filter((z) => z.type === 'NO_GO' && z.polygon.length > 2);
  const walk = (trail ?? []).map((p) => px(v, p.x, p.y).join(',')).join(' ');
  const yaw = me && pose?.yaw != null ? -(pose.yaw - v.origin[2]) : null;   // 판 그림 위 방향(그림 y 는 아래로)
  // 3D 겹은 2D 뒤(같은 z · 늦게 = 위): 모형이 준비되면 2D 를 덮고, 못 그리면 2D 가 그대로 보인다
  return <><svg ref={el} className="u1-mmap" viewBox={box.map((n) => +n.toFixed(2)).join(' ')} preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-mission-map>
    <MapImage id={v.id} width={v.width} height={v.height} />
    {nogo.map((z, i) => { const q = z.polygon.map(([x, y]) => px(v, x, y)); const [lx, ly] = [Math.min(...q.map((c) => c[0])), Math.min(...q.map((c) => c[1]))];
      return <g key={z.id || i} data-nogo={z.name}><polygon className="nogo" points={q.map((c) => c.join(',')).join(' ')} />
        <text className="lbl nogo-t" x={lx + 8 / k} y={ly + 18 / k} style={{ fontSize: `${12 / k}px`, strokeWidth: `${3 / k}px` }}>출입 금지</text></g>; })}
    {walk && <polyline className="walk" points={walk} data-walk-trail />}
    <polyline className="rt" points={pts(on)} />
    <polyline className="rt done" points={pts(on.filter(([, i]) => i <= step))} />
    {on.map(([w, i]) => { const [x, y] = px(v, w.x, w.y); return <circle key={i} className={`wp${i < done ? ' on' : ''}`} cx={x} cy={y} r={5 / k} />; })}
    {/* 다음 지점 이름표 = 시안 u1_1 .lbl(번호 동그라미 + 이름 + 칩 · 점 위 가운데) · 3D 겹(u1site3d)과 같은 꼴. 화면 px 로 그리려 1/k 로 줄인 HTML 겹(W83 · 「1게이지」 붙어 보임) */}
    {now && (() => { const [x, y] = px(v, now[0].x, now[0].y); return <g transform={`translate(${x} ${y - 9 / k}) scale(${1 / k})`}><foreignObject className="u1-wpl" x={-160} y={-40} width={320} height={40}>
      <span className="g dk lbl nx" data-wp-now><b>{now[1] + 1}</b>{now[0].name ?? ''}<em className="up">다음</em></span></foreignObject></g>; })()}
    {me && yaw != null && <path className="cone" d={`M${me[0]} ${me[1]}L${me[0] + 30 / k * Math.cos(yaw - 0.44)} ${me[1] + 30 / k * Math.sin(yaw - 0.44)}L${me[0] + 30 / k * Math.cos(yaw + 0.44)} ${me[1] + 30 / k * Math.sin(yaw + 0.44)}Z`} />}
    {me && <circle className="halo" cx={me[0]} cy={me[1]} r={23 / k} />}
    {me && <circle className="me" cx={me[0]} cy={me[1]} r={9 / k} />}
    {me && name && <text className="lbl me-t" x={me[0]} y={me[1] - 20 / k} textAnchor="middle" style={{ fontSize: `${12 / k}px`, strokeWidth: `${3 / k}px` }} data-me-name>{name}</text>}
  </svg>{use3 && <MissionSite3D v={v} wps={m.wps} step={Math.max(0, step)} pose={pose} sight={sight} fail={() => setBad3(true)} />}</>;
}

/** 맞춤 상자(W80 · 조정 15:32 · 시안 u1_1 처럼 길이 한눈에): 로봇 · 걸은 길 · 지점 · 출입 금지를 모두 담고 둘레에 여백(폭의 15 % 와 2 m 중 큰 쪽 · 왼쪽 고르개 · 오른쪽 단추가 가리는 몫),
 *  화면 비율(asp)로 넓혀 slice 가 자르지 않게. 점이 없으면 판 전체 */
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
export function useNext(robot: string, on = true) {
  const [key] = useState(() => String(Date.now()));
  return useSlot(robot, on ? key : '', (mine) => mine.findIndex((x) => !x.run_id && Date.parse(x.start) > Date.now()));
}

/** 다음 일 카드(시안 u1_15). 「밸브 4 곳」 의 할 일 이름은 서버 값이 없어 「지점 n 곳」 */
export function NextCard({ m, dots }: { m: Mission | null; dots?: ReactNode }) {
  if (!m?.slot) return null;
  const mins = Math.round((Date.parse(m.slot.end) - Date.parse(m.slot.start)) / 60000);
  return <Card head={`다음 ${m.n} / ${m.of}`} title={m.name} right={`${hhmm(m.slot.start)} 시작`} total={m.wps.length} done={0} line={`지점 ${m.wps.length} 곳 · 약 ${mins} 분`} dots={dots} />;
}

/** 왼쪽 아래 카드 자리(시안 u1_1 · u1_15): 지금 임무 ↔ 다음 일. 다음 칸이 있을 때만 넘기기 점(시안 .row 점 · 시안은 세 장, 앞 일 카드는 자료가 없어 두 장) */
export function MissionCards({ robot, m, run, hold }: { robot: string; m: Mission | null; run: RunSnapshot; hold?: string }) {
  const next = useNext(robot), [page, setPage] = useState(0), at = next ? page : 0;
  const dots = next ? <span className="row dots" role="group" aria-label="카드 넘기기">{['지금 임무', '다음 일'].map((t, i) =>
    <button key={t} type="button" aria-label={t} aria-pressed={at === i} className={at === i ? 'on' : undefined} onClick={() => setPage(i)} />)}</span> : undefined;
  return at === 1 ? <NextCard m={next} dots={dots} /> : <MissionCard m={m} run={run} dots={dots} hold={hold} />;
}
