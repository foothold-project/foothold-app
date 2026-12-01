// 로봇 탭 「지도 위치 맞추기」 (재위치 추정 11/30 · 팀장 12:32 · 계약 메모 RELOC-WEB-NOTE-1130).
// 실기 Go2 X 의 Point-LIO 원점은 켠 자리라 승인 지도와 맞지 않는다. 운영자가 승인 지도 판 위에 「로봇이 지금 여기, 이 방향」 을 한 번 찍으면
// 서버 → 에이전트가 그 판 좌표로 위치를 보내고 state.location 에 floor_id · map_version_id 가 실린다(그 뒤 그리기는 기존 지도 칸 규칙 그대로).
// 화면: 로봇 탭 보기 칸 안(새 페이지 아님). 층(승인 판만) → 판 위 누르고 끌어 방향 → 「맞추기」 = PUT. 「맞춤 풀기」 = DELETE.
// 판 그림 · 좌표는 충전 자리 찍기와 같은 부품(MapFrame · MapImage · fromScreen · toPixel)을 그대로 쓴다.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Location, MapAlignment, MapVersion } from '../../../../contracts/ts';
import { api, onMapApproved, type ApiFail } from '../../api';
import { MapFrame, MapImage } from '../../mapframe';
import { approvedMapPlaces, floorName, floorsOf, isVersion, placeLabels, purposeOf, shape, toPixel, useFit, useTree } from '../mapbase';
import { fromScreen, inside } from '../mapedit';
import { Pick } from './pick';

export const ALIGN_OPEN = '지도 위치 맞추기', ALIGN_AGAIN = '다시 맞추기';
export const ALIGN_NO_RIGHT = '담당자와 총괄만 맞출 수 있습니다';
export const ALIGN_NO_PLACE = '승인된 지도가 없습니다. 지도 탭에서 먼저 승인하세요';
export const ALIGN_PICK = '로봇이 선 자리를 누르고 머리 쪽으로 끄세요';
export const ALIGN_TURN = '끌어서 방향을 바꿀 수 있습니다';
export const ALIGN_OUT = '지도 안을 누르세요';
export const ALIGN_MOVING = '로봇이 멈춘 뒤 맞추세요';
export const ALIGN_WAIT = '로봇이 맞추는 중';
export const ALIGN_FAIL = '로봇이 위치를 맞추지 못했습니다. 다시 찍으세요';
export const ALIGN_NOT_APPROVED = '지금 승인된 판이 아닙니다. 층을 다시 고르세요';
export const ALIGN_REAL_ONLY = '시뮬 로봇은 맞추지 않습니다';
export const ALIGN_DONE = '지도 위치를 맞췄습니다', ALIGN_CLEARED = '맞춤을 풀었습니다';
/** 옛 서버(map-alignment 길 없음 · W76): 칸 안 조용한 한 줄 · 판 · 맞추기 단추 숨김(빨간 글 · 다시 묻기 없음) */
export const ALIGN_NONE = '이 서버에는 아직 지도 위치 맞추기가 없습니다';
/** 길이 없는 404 = 서버 기본 처리(code NOT_FOUND · 「찾을 수 없습니다.」) 또는 서버 글 없음. 로봇을 못 찾은 404(「로봇을 찾을 수 없습니다.」)는 아님 (voice.tsx voiceFail 과 같은 가름) */
export const alignGone = (e: { status: number; said?: boolean; message: string }) => e.status === 404 && (!e.said || e.message === '찾을 수 없습니다.');
/** 맞춤 약함(location.confidence 0.5 미만 · 점군이 지도 벽과 맞지 않음) · 판이 바뀜(위치 판 ≠ 지금 승인 판) */
export const ALIGN_WEAK = '맞춤 약함', ALIGN_WEAK_WHY = '로봇 주변이 지도와 맞지 않습니다. 다시 맞추거나 지도를 확인하세요';
/** 판 바뀜: 위치 판 ≠ 지금 승인 판, 또는 새 판 승인으로 서버가 맞춤을 지움(W72 · 서버 5e39ed05). 계약 메모 문구 그대로 */
export const ALIGN_STALE = '지도 판이 바뀌었습니다. 위치를 다시 맞추세요';
/** 맞춤 약함일 때 맞추기 단추 글(찍은 자리가 0.3 m · 3° 넘게 틀리면 다듬기가 잡지 못함 · 다듬기 상한이면 confidence 0) */
export const ALIGN_REPICK = '다시 찍기';
/** 맞춤 약함 문턱(계약 메모 「0.5 미만」) */
export const WEAK_BELOW = 0.5;
/** PUT 200 뒤 location 이 그 판으로 바뀌기를 기다리는 시간(계약 메모 「2 초 안에 바뀌지 않으면」) */
export const ALIGN_WAIT_MS = 2000;
/** 방향을 바꾸는 끌기 최소 거리(m) · 그보다 짧으면 누른 자리만 */
const TURN_MIN_M = 0.15;

/** 로봇별 마지막으로 본 맞춤(GET · PUT). 새 판 승인 뒤 GET 이 null 이면 이것과 그 층 지금 승인 판을 견줘 「판 바뀜」 을 가린다(DELETE 면 지움) */
const known = new Map<string, MapAlignment>();
const keep = (robot: string, a: MapAlignment | null) => { if (a) known.set(robot, a); else known.delete(robot); };
/** 새 판 승인으로 맞춤이 풀렸나(W72). 서버는 그 층 맞춤을 지우고 location 의 floor · 판을 비우며 ROBOT_UPDATED 를 보내지 않는다.
 *  다시 읽는 때: 처음(전에 본 맞춤이 있으면) · floor 가 생김(맞춤 기억) · floor 가 사라짐 · 이 앱에서 지도 승인(onMapApproved).
 *  GET null + 전에 본 맞춤의 판 ≠ 그 층 지금 승인 판 = 풀림. GET 이 맞춤을 주면(Point-LIO 끊김 등 에이전트가 스스로 풂) 풀림 아님 */
export function useAlignLost(robot: string, on: boolean, floor: string | null | undefined, cancel?: AbortSignal) {
  const [lost, setLost] = useState(false), [n, setN] = useState(known.has(robot) || floor ? 1 : 0), prev = useRef(floor);
  useEffect(() => (on ? onMapApproved(() => setN((x) => x + 1)) : undefined), [on]);
  useEffect(() => {
    const was = prev.current; prev.current = floor;
    if (floor) setLost(false);
    if (!!floor !== !!was) setN((x) => x + 1);
  }, [floor]);
  useEffect(() => {
    if (!on || !n) return undefined;
    let live = true;
    api.alignment(robot, cancel).then(async (a) => {
      if (!live) return;
      if (a) { keep(robot, a); setLost(false); return; }
      const was = known.get(robot);
      if (!was) return;
      const t = await api.sites(cancel), f = floorsOf(t?.items ? t : null).find((p) => p.floor.id === was.floor_id);
      if (live && f && f.floor.approved_version_id !== was.map_version_id) setLost(true);
    }).catch(() => {});   // 옛 서버(경로 없음) · 끊김 = 모름(지금 글 그대로)
    return () => { live = false; };
  }, [robot, on, n]);   // eslint-disable-line react-hooks/exhaustive-deps
  return lost;
}

/** 서버 거절 → 칸 안 한 줄 */
export const alignFail = (e: { status: number; code: string; message: string }) =>
  e.code === 'MAP_VERSION_NOT_APPROVED' ? ALIGN_NOT_APPROVED : e.code === 'MAP_ALIGNMENT_REAL_ONLY' ? ALIGN_REAL_ONLY
    : e.status === 403 || e.code === 'FORBIDDEN' ? ALIGN_NO_RIGHT : e.message;
/** 판 좌표 소수 둘째 자리 · 방향은 셋째 자리, 서버 범위 -π ~ π 안으로(반올림이 π 를 넘지 않게) */
const fix = (n: number) => Math.round(n * 100) / 100;
const fixYaw = (a: number) => Math.max(-Math.PI, Math.min(Math.PI, Math.round(a * 1000) / 1000));
const deg = (a: number) => Math.round((a * 180) / Math.PI);
/** 화면 누른 점 · 끈 점(판 좌표 m) → 보낼 자리와 방향. 끈 거리가 짧으면 방향은 그대로(keep) */
export function aimOf(at: readonly [number, number], to: readonly [number, number] | null, keep: number) {
  const dx = to ? to[0] - at[0] : 0, dy = to ? to[1] - at[1] : 0;
  return { x: fix(at[0]), y: fix(at[1]), yaw: Math.hypot(dx, dy) >= TURN_MIN_M ? fixYaw(Math.atan2(dy, dx)) : keep };
}

type Props = { robot: string; loc: Location | null | undefined; may: boolean; moving: boolean; cancel?: AbortSignal; close: () => void; done: (m: string) => void };
type Note = { t: string; bad?: boolean } | null;

export function AlignPane({ robot, loc, may, moving, cancel, close, done }: Props) {
  // 고를 층 = 지도 탭 실기 현장(REAL)의 지금 승인 판만(시뮬 · 데모 현장 판은 실기 위치와 무관)
  const t = useTree(cancel), places = approvedMapPlaces(floorsOf(t.tree)).filter((p) => purposeOf(p.site) === 'REAL');
  const [have, setHave] = useState<MapAlignment | null | undefined>(undefined), [floor, setFloor] = useState(''), [v, setV] = useState<MapVersion | null>(null);
  const [pt, setPt] = useState<[number, number] | null>(null), [yaw, setYaw] = useState(0), [note, setNote] = useState<Note>(null);
  const [gone, setGone] = useState(false);
  const [phase, setPhase] = useState<'' | 'send' | 'wait' | 'clear'>(''), want = useRef<{ floor: string; ver: string } | null>(null), drag = useRef<[number, number] | null>(null);   // 끄는 중 = 누른 점(같은 일 안에 오는 이동도 그 점으로)
  const svg = useRef<SVGSVGElement>(null);
  const ver = places.find((x) => x.floor.id === floor)?.floor.approved_version_id ?? null;
  useEffect(() => {   // 지금 맞춤(있으면 「맞춤 풀기」 · 그 층을 먼저 고름). 옛 서버(경로 없음)면 없음으로
    let live = true;
    api.alignment(robot, cancel).then((x) => { if (live) { setHave(x ?? null); if (x) keep(robot, x); } }, (e: ApiFail) => { if (live) { setHave(null); if (alignGone(e)) setGone(true); } });
    return () => { live = false; };
  }, [robot]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {   // 처음 층: 지금 맞춤의 층 → 지금 위치의 층 → 첫 승인 층
    if (floor || !places.length || have === undefined) return;
    const first = [have?.floor_id, loc?.floor_id].find((f) => f && places.some((p) => p.floor.id === f)) ?? places[0].floor.id;
    setFloor(first);
  }, [places.length, have]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setV(null);
    if (!ver) return;
    let live = true;
    api.version(ver, cancel).then(shape(isVersion)).then((x) => { if (live) setV(x); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setNote({ t: e.message, bad: true }); });
    return () => { live = false; };
  }, [ver]);   // eslint-disable-line react-hooks/exhaustive-deps
  // PUT 200 뒤: location 이 보낸 층 · 판으로 바뀌면 끝, 2 초 안에 안 바뀌면 까닭
  useEffect(() => {
    const w = want.current;
    if (phase === 'wait' && w && loc?.floor_id === w.floor && loc.map_version_id === w.ver) { want.current = null; setPhase(''); done(ALIGN_DONE); }
  }, [phase, loc?.floor_id, loc?.map_version_id]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (phase !== 'wait') return undefined;
    const h = window.setTimeout(() => { want.current = null; setPhase(''); setNote({ t: ALIGN_FAIL, bad: true }); }, ALIGN_WAIT_MS);
    return () => clearTimeout(h);
  }, [phase]);
  const look = useFit(v ?? undefined);
  const at = (e: PointerEvent<SVGSVGElement>) => (v && svg.current ? fromScreen(svg.current, v, e.clientX, e.clientY) : null);
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || phase) return;
    const q = at(e); if (!q || !v) return;
    if (!inside(v, q[0], q[1])) return setNote({ t: ALIGN_OUT, bad: true });
    const p: [number, number] = [fix(q[0]), fix(q[1])];
    setNote(null); setPt(p); drag.current = p;
  };
  const move = (e: PointerEvent<SVGSVGElement>) => { const p = drag.current, q = p && at(e); if (p && q) setYaw((k) => aimOf(p, q, k).yaw); };
  const up = (e: PointerEvent<SVGSVGElement>) => { move(e); drag.current = null; };
  const busy = !!phase, why = !may ? ALIGN_NO_RIGHT : moving ? ALIGN_MOVING : '';
  const go = () => {
    if (why) return setNote({ t: why, bad: true });
    if (!floor || !ver || !pt || busy) return;
    setPhase('send'); setNote(null);
    api.setAlignment(robot, { floor_id: floor, map_version_id: ver, x: pt[0], y: pt[1], yaw }, cancel).then((x) => {
      setHave(x); keep(robot, x); want.current = { floor, ver }; setPhase('wait');
    }, (e: ApiFail) => { setPhase(''); if (alignGone(e)) return setGone(true); if (e.code === 'MAP_VERSION_NOT_APPROVED') t.again(); setNote({ t: alignFail(e), bad: true }); });
  };
  const drop = () => {
    if (!may) return setNote({ t: ALIGN_NO_RIGHT, bad: true });
    if (busy) return;
    setPhase('clear'); setNote(null);
    api.clearAlignment(robot, cancel).then(() => { setPhase(''); setHave(null); keep(robot, null); done(ALIGN_CLEARED); }, (e: ApiFail) => { setPhase(''); if (alignGone(e)) return setGone(true); setNote({ t: alignFail(e), bad: true }); });
  };
  // 표시 크기는 판 그림 폭에 비례(판이 커도 점 · 화살표가 보이게): 점 반지름 폭 1.2 % · 화살 7 %, 실제 크기(0.25 m · 1.2 m)보다 작지 않게
  const mark = v && pt ? toPixel(v, pt[0], pt[1]) : null, len = v ? Math.max(1.2, v.width * 0.07 * v.resolution) : 1, r = v ? Math.max(0.25 / v.resolution, v.width * 0.012) : 5;
  const tip = v && pt ? toPixel(v, pt[0] + Math.cos(yaw) * len, pt[1] + Math.sin(yaw) * len) : null;
  const head = mark && tip ? (() => { const a = Math.atan2(tip[1] - mark[1], tip[0] - mark[0]), k = r * 1.6, l = (s: number) => `${tip[0] - k * Math.cos(a + s)},${tip[1] - k * Math.sin(a + s)}`; return `${tip[0]},${tip[1]} ${l(0.5)} ${l(-0.5)}`; })() : '';
  const hint: Note = gone ? { t: ALIGN_NONE } : note ?? (phase === 'wait' || phase === 'send' ? { t: ALIGN_WAIT } : t.tree && !places.length ? { t: ALIGN_NO_PLACE } : v ? { t: pt ? ALIGN_TURN : ALIGN_PICK } : null);
  const shown = have && have.floor_id === floor && have.map_version_id === ver;   // 지금 맞춤이 이 판이면 맞춘 자리를 흐리게
  const old = shown && v ? toPixel(v, have.x, have.y) : null;
  return <div className="mapv u4-align" data-u4-align={phase || 'pick'} onDoubleClick={(e) => e.stopPropagation()}>
    <div className="g dk u4-al-head">
      <b>{ALIGN_OPEN}</b>
      {places.length > 0 && <Pick label="맞출 층" style={{ flex: '1 1 auto', minWidth: 0 }} value={floor} disabled={busy} attrs={{ 'data-u4-align-floor': '' }}
        onChange={(x) => { setFloor(x); setPt(null); setNote(null); }}
        items={placeLabels(places, (p) => `${p.building.name} ${floorName(p.floor.name)}`).map((label, i) => ({ value: places[i].floor.id, label: <span translate="no">{label}</span> }))} />}
      <button type="button" className="btns u4-al-x" onClick={close} aria-label="닫기" data-u4-align-close>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></button>
    </div>
    <div className="u4-al-map" data-u4-align-board={v?.id ?? ''}>
      {v && !gone && <MapFrame ref={svg} {...look} edit at={{ position: 'absolute', right: '8px', bottom: '8px' }} role="img" aria-label="맞출 지도" data-u4-align-map
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }} style={{ display: 'block', width: '100%', height: '100%', cursor: 'crosshair' }}>
        <MapImage id={v.id} width={v.width} height={v.height} />
        {old && <circle cx={old[0]} cy={old[1]} r={r} style={{ fill: 'none', stroke: 'var(--muted)', strokeWidth: 2, pointerEvents: 'none' }} vectorEffect="non-scaling-stroke" data-u4-align-old />}
        {mark && tip && <g data-u4-align-mark data-yaw={yaw} style={{ pointerEvents: 'none' }}>
          <line x1={mark[0]} y1={mark[1]} x2={tip[0]} y2={tip[1]} style={{ stroke: 'var(--accent)', strokeWidth: 3 }} vectorEffect="non-scaling-stroke" />
          <polygon points={head} style={{ fill: 'var(--accent)' }} />
          <circle cx={mark[0]} cy={mark[1]} r={r} style={{ fill: 'var(--accent)', stroke: 'var(--bg)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" /></g>}
      </MapFrame>}
    </div>
    <div className="g dk u4-al-side">
      {pt && <span className="u4-al-deg" data-u4-align-deg>방향 {deg(yaw)}°</span>}
      {hint && <p className={hint.bad ? 'u4-al-why bad' : 'u4-al-why'} role={hint.bad ? 'alert' : 'status'} data-u4-align-why={hint.bad ? 'bad' : 'hint'}>{hint.t}</p>}
      {!gone && <button type="button" className="btnp" disabled={busy || !pt || !ver} aria-disabled={why ? true : undefined} title={why || undefined} onClick={go} data-u4-align-go>{phase === 'send' || phase === 'wait' ? ALIGN_WAIT : '맞추기'}</button>}
      {have && !gone && <button type="button" className="btns" disabled={busy} onClick={drop} data-u4-align-drop>맞춤 풀기</button>}
    </div>
  </div>;
}
