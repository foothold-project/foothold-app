// 지도 바탕 도우미(11-29 가볍게): 관제 · 로봇 탭이 쓰는 층 이름 · 장소 나무 · 판 검사 · 좌표 · 요소 그리기 · 처음 화면.
// 지도 탭 화면(maps.tsx)과 그 편집 · 임무 화면을 관제 묶음에 끌어오지 않게 여기로 옮겼다. 값과 동작은 maps.tsx 때 그대로이고 maps.tsx 가 다시 내보낸다
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MapBuilding, MapFeatures, MapFloor, MapSimObject, MapSite, MapUpload, MapVersion, MapZone, SiteTree } from '../../../contracts/ts';
import { ApiFail, api, authMark, onAuthEnd } from '../api';
import { around, useWalls, type Box } from '../mapframe';
import { rt } from '../rt';

export type Place = { site: MapSite; building: MapBuilding; floor: MapFloor };
/** 시뮬 층 이름이 ROS 층 ID 그대로(서버가 floor_name 없이 넣은 창고 «f1» 등)면 사람이 읽는 이름으로 */
const FLOOR = new Map([['l1', '1층'], ['l2', '2층'], ['f1', '1층']]);   // Map — «__proto__»·«constructor» 같은 상속 키는 이름 그대로(검토 PR #85 B1)
export const floorName = (n: string) => FLOOR.get(n) ?? n;
const named = (t: SiteTree): SiteTree => ({ ...t, items: t.items.map((s) => ({ ...s, buildings: s.buildings.map((b) => ({ ...b,
  floors: b.floors.map((f) => (f.provenance === 'SIMULATION' ? { ...f, name: floorName(f.name) } : f)) })) })) });
export const floorsOf = (t: SiteTree | null): Place[] => (t ? t.items.flatMap((site) => site.buildings.flatMap((building) => building.floors.map((floor) => ({ site, building, floor })))) : []);

// 받은 값 모양 검사 — 어긋난 응답이 화면을 깨뜨리지 않게 오류 한 줄로만(screens/history.tsx 와 같은 방식)
export const str = (v: unknown) => typeof v === 'string', num = (v: unknown) => typeof v === 'number' && Number.isFinite(v), arr = Array.isArray;
const isTree = (t: SiteTree) => !!t && arr(t.items) && t.items.every((s) => !!s && str(s.id) && str(s.name) && arr(s.buildings)
  && s.buildings.every((b) => !!b && str(b.id) && str(b.name) && arr(b.floors) && b.floors.every((f) => !!f && str(f.id) && str(f.name) && (f.approved_version_id === null || str(f.approved_version_id)))));
const isPoint = (p: { x: unknown; y: unknown }) => !!p && num(p.x) && num(p.y);
export const isVersion = (v: MapVersion) => !!v && str(v.id) && Number.isInteger(v.number) && num(v.width) && v.width > 0 && num(v.height) && v.height > 0
  && num(v.resolution) && v.resolution > 0 && arr(v.origin) && v.origin.length === 3 && v.origin.every(num) && !!v.features
  && arr(v.features.zones) && v.features.zones.every((z) => !!z && arr(z.polygon) && z.polygon.every((p) => arr(p) && num(p[0]) && num(p[1])))
  && arr(v.features.waypoints) && v.features.waypoints.every(isPoint) && arr(v.features.connectors) && v.features.connectors.every(isPoint)
  && arr(v.features.edits) && v.features.edits.every((e) => !!e && num(e.width) && arr(e.polyline) && e.polyline.every((p) => arr(p) && num(p[0]) && num(p[1])));
export const isUpload = (u: MapUpload) => !!u && str(u.upload_id);
export const shape = <T,>(ok: (x: T) => boolean) => (x: T) => { if (!ok(x)) throw new ApiFail(0, 'BAD_SHAPE', '받은 지도 형식이 맞지 않습니다. 잠시 뒤 다시 시도하세요.'); return x; };

/** 지도 좌표(m) → 그림 픽셀. ROS 지도는 origin 이 그림 왼쪽 아래 칸의 위치·방향이고 그림 행은 위에서 아래라 y 를 뒤집는다.
 *  회전은 서버 검사(maps.validate_features)와 같다 */
export function toPixel(v: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, x: number, y: number): [number, number] {
  const [ox, oy, yaw] = v.origin, dx = x - ox, dy = y - oy, c = Math.cos(yaw), s = Math.sin(yaw);
  return [(c * dx + s * dy) / v.resolution, v.height - (-s * dx + c * dy) / v.resolution];
}
/** 판 a 그림 픽셀 → 판 b 그림 픽셀(지도 좌표를 거쳐, toPixel 의 역 + toPixel). svg matrix(a b c d e f) */
export function pixelTo(a: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, b: Pick<MapVersion, 'origin' | 'resolution' | 'height'>) {
  const [ox, oy, yaw] = a.origin, c = Math.cos(yaw), s = Math.sin(yaw);
  const at = (px: number, py: number) => { const u = px * a.resolution, w = (a.height - py) * a.resolution; return toPixel(b, ox + c * u - s * w, oy + s * u + c * w); };
  const [e, f] = at(0, 0), [x1, y1] = at(1, 0), [x2, y2] = at(0, 1);
  return [x1 - e, y1 - f, x2 - e, y2 - f, e, f] as const;
}

/** 구역 종류는 테두리로(접근 금지 = 굵은 실선, 감속 = 둥근 점선)와 이름표로 가른다 — 색에만 기대지 않게 */
/** 구역 종류 표. AREA = 서버 시드로만 만드는 이름 구역(움직임 표시 · 선 강조 없음, 그리기 도구에 없음). 계약 타입에 AREA 가 들어오기 전에도 받게 넓혀 둔다 */
type ZoneLine = { strokeWidth: number; strokeDasharray?: string; strokeLinecap?: 'round' };
export const ZONE: Record<MapZone['type'] | 'AREA', { text: string; line: ZoneLine }> = { NO_GO: { text: '접근 금지', line: { strokeWidth: 3.5 } }, SLOW: { text: '감속', line: { strokeWidth: 2.5, strokeDasharray: '1 5', strokeLinecap: 'round' } },
  AREA: { text: '', line: { strokeWidth: 1 } } };
/** 구역 채우기색 — 기존 토큰을 구역 순서대로 돌려 쓰는 화면 표시값(저장 안 함). 지도 그림은 테마 색(mapframe MapImage)이라 두 테마 바탕 모두에서 보이는 토큰만 */
const FILL = ['var(--accent)', 'var(--warn)', 'var(--bad)', 'var(--ink-3)'];
export const fillOf = (i: number) => FILL[i % FILL.length];
/** 지도 안 구역 색 = 뜻대로 한 색(팀장 12/03 22:30 · 12/05 16:30 「지도 안쪽 우리 스타일」 · 시안 u7_3): 접근 금지 빨강 · 감속 노랑 · 이름 구역 회색 옅게. 순서대로 돌려 칠하던 옛 색(초록 · 노랑 · 빨강 · 회색)을 뺌 */
export const zoneTone = (t: string) => (t === 'NO_GO' ? { c: 'var(--bad)', o: 0.28 } : t === 'SLOW' ? { c: 'var(--warn)', o: 0.16 } : { c: 'var(--ink-3)', o: 0.08 });
export const KIND = { STAIRS: '계단', ELEVATOR: '엘리베이터' } as const;
export const EDIT = { ERASE: { text: '지우개', color: 'var(--muted)' }, WALL: { text: '벽', color: 'var(--ink-3)' } } as const;   // 지도 그림은 테마 색 바탕(빈 곳 --panel·벽 --text)이라 두 테마 모두 중간 회색인 토큰
/** 바꾼·되돌리는 이유 검사 — 서버(MapVersionCreate·MapRollback reason)와 같게: 보이는 글자 하나 이상, 제어·서식 문자(Cc·Cf: 탭·폭 없는 공백·이모지 잇개 등) 없음.
 *  what = «바꾼 이유» 처럼 칸 이름. 통과면 null */
export const reasonBad = (s: string, what: string) => (!s.replace(/[\p{Cc}\p{Cf}\s]/gu, '') ? `${what}를 입력하세요.`
  : /[\p{Cc}\p{Cf}]/u.test(s) ? `${what}에 탭 같은 보이지 않는 글자는 쓸 수 없습니다(이모지 일부도 이런 글자를 품습니다). 지우고 다시 입력하세요.` : null);

/** 방향 선 끝(그림 픽셀) — 점 크기 r 의 2.2배 길이로 yaw 쪽 */
export const aim = (v: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, w: { x: number; y: number; yaw: number }, r: number) =>
  toPixel(v, w.x + Math.cos(w.yaw) * r * 2.2 * v.resolution, w.y + Math.sin(w.yaw) * r * 2.2 * v.resolution);

/** 시뮬 물체(23) 상자의 네 모서리(지도 m · 돌림 yaw) */
/** 지형 추가 계단 · 경사의 꼴(팀장 12/07 01:4x 「오르고 평판 내려감」 · foothold-lab rough6 ROUGH_TERRAINS 처럼 넘어가는 지형). 저장 값(sx · h)만으로 그림 · 시뮬이 같은 치수를 낸다.
 * apps/simagent/objects.mjs terrainProfile 과 같은 식(바꾸면 둘 다). 긴 쪽 sx 를 따라: 오르막 slope · 위 평판 top · 내리막 slope(같은 단 높이 · 너비).
 * 계단 = n = round(h / 0.12) 단 · 단 너비 run = min(0.3, sx / (2n + 1)) · 평판 = 남은 길이. 경사 = 평판 min(1, sx / 5) · 양쪽 비탈 = 나머지 반씩 */
export const STAIR_RISE = 0.12, STAIR_RUN = 0.3, TERRAIN_TOP = 1;
export function terrainProfile(kind: 'stairs' | 'ramp', sx: number, h: number) {
  if (kind === 'stairs') { const n = Math.max(1, Math.round(h / STAIR_RISE)), run = Math.min(STAIR_RUN, sx / (2 * n + 1)); return { n, run, top: sx - 2 * n * run, slope: n * run }; }
  const top = Math.min(TERRAIN_TOP, sx / 5), slope = (sx - top) / 2; return { n: 1, run: slope, top, slope };
}
/** 지도 편집 2D 발자국의 칸 줄 자리(sx 위 0~1 비율): 계단 = 단 경계 2n 줄, 경사 = 비탈 셋 나눔 + 평판 양끝 6 줄 */
export function terrainCuts(kind: 'stairs' | 'ramp', sx: number, h: number): number[] {
  const p = terrainProfile(kind, sx, h), k = kind === 'stairs' ? p.n : 3, d = p.slope / k;
  return [...Array.from({ length: k }, (_, i) => d * (i + 1)), ...Array.from({ length: k }, (_, i) => sx - d * (k - i))].map((x) => x / sx);
}
export const boxCorners = (o: Pick<MapSimObject, 'x' | 'y' | 'yaw' | 'sx' | 'sy'>): [number, number][] => { const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  return ([[1, 1], [-1, 1], [-1, -1], [1, -1]] as [number, number][]).map(([a, b]) => [o.x + (a * o.sx / 2) * c - (b * o.sy / 2) * s, o.y + (a * o.sx / 2) * s + (b * o.sy / 2) * c]); };

const SEL = { stroke: 'var(--accent)', strokeWidth: 4 }, BAD = { stroke: 'var(--bad)', strokeWidth: 4, strokeDasharray: '6 4' };

/** 요소 그리기(보기·편집 같이). 선 굵기는 지도 m 그대로(그림 픽셀), 지점은 방향 선 하나.
 *  data-key = «무리.번호»(편집에서 고르기), sel = 고른 요소, bad = 검사에 걸린 요소, red = 접근 금지 구역을 위험 색 줄로(시나리오 편집 — 감속 구역은 그대로) */
export function Shapes({ v, f, sel, bad, red }: { v: Pick<MapVersion, 'origin' | 'resolution' | 'height' | 'width'>; f: MapFeatures; sel?: string; bad?: string; red?: boolean }) {
  const p = (x: number, y: number) => toPixel(v, x, y), r = Math.min(Math.max(v.width, v.height) / 100, Math.min(v.width, v.height) / 25);   // 긴 띠 지도(공동구 210 × 31 m)는 짧은 쪽 기준 · 이름 글자가 띠보다 크게 겹치던 것(u7_9 · 12/07)
  const mark = (k: string): { stroke?: string; strokeWidth?: number; strokeDasharray?: string } => (k === bad ? BAD : k === sel ? SEL : {});
  return <>
    {f.edits.map((e, i) => <polyline key={`e${i}`} data-key={`edits.${i}`} data-edit={e.op} points={e.polyline.map(([x, y]) => p(x, y).join(',')).join(' ')}
      style={{ fill: 'none', stroke: EDIT[e.op]?.color, strokeWidth: e.width / v.resolution, strokeLinecap: 'round', strokeLinejoin: 'round', opacity: 0.85, ...(mark(`edits.${i}`).stroke && { stroke: mark(`edits.${i}`).stroke, strokeDasharray: mark(`edits.${i}`).strokeDasharray }) }}><title>{`${EDIT[e.op]?.text ?? ''} 선`}</title></polyline>)}
    {f.zones.map((z, i) => <polygon key={`z${i}`} data-key={`zones.${i}`} data-zone={z.type} points={z.polygon.map(([x, y]) => p(x, y).join(',')).join(' ')}
      style={{ fill: zoneTone(z.type).c, fillOpacity: zoneTone(z.type).o, stroke: zoneTone(z.type).c, ...ZONE[z.type]?.line, ...mark(`zones.${i}`) }} vectorEffect="non-scaling-stroke"><title>{`${ZONE[z.type]?.text ?? ''} 구역 ${z.name}`.trim()}</title></polygon>)}
    {f.zones.map((z, i) => { const q = z.polygon.map(([x, y]) => p(x, y)), lx = Math.min(...q.map(([x]) => x)), ly = Math.min(...q.map(([, y]) => y));   // 이름표 = 시안 u7_3 구역 이름 꼴: 구역 왼쪽 위 안쪽 · 작은 흐린 글 · 테두리 없음(누름은 구역이 받음)
      return <text key={`zt${i}`} data-zone-name x={lx + r * 0.4} y={ly + r * 0.4} fontSize={r * 0.7} dominantBaseline="hanging" style={{ fill: 'var(--muted)', pointerEvents: 'none' }}>{z.name}</text>; })}
    {f.waypoints.map((w, i) => { const [x, y] = p(w.x, w.y), [hx, hy] = aim(v, w, r);
      return <g key={`w${i}`} data-key={`waypoints.${i}`} data-waypoint={w.name}>
        <line x1={x} y1={y} x2={hx} y2={hy} style={{ stroke: 'var(--accent)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" />
        <circle cx={x} cy={y} r={r} style={{ fill: 'var(--accent)', ...mark(`waypoints.${i}`) }} vectorEffect="non-scaling-stroke" /><text x={x} y={y - r * 1.6} fontSize={r * 1.4} textAnchor="middle" style={{ fill: 'var(--text)', stroke: 'var(--bg)', strokeWidth: r * 0.4, paintOrder: 'stroke' }}>{w.name}</text></g>; })}
    {f.connectors.map((k, i) => { const [x, y] = p(k.x, k.y); return <rect key={`c${i}`} data-key={`connectors.${i}`} data-connector={k.kind} x={x - r} y={y - r} width={r * 2} height={r * 2}
      style={{ fill: 'var(--warn)', ...mark(`connectors.${i}`) }} vectorEffect="non-scaling-stroke"><title>{`${KIND[k.kind] ?? ''} 연결점`}</title></rect>; })}
    {(f.objects ?? []).map((o, i) => <polygon key={`o${i}`} data-key={`objects.${i}`} data-object={o.name} points={boxCorners(o).map(([x, y]) => p(x, y).join(',')).join(' ')}
      style={{ fill: 'var(--accent)', fillOpacity: 0.08, stroke: 'var(--accent)', strokeWidth: 1.8, strokeDasharray: '6 4', pointerEvents: 'none' }} vectorEffect="non-scaling-stroke"><title>{`${o.name} · 시뮬에만 있는 물체`}</title></polygon>)}{/* 시뮬 물체(23) = 지도 편집과 같은 점선 상자 */}
  </>;
}

/** 요소 자리(그림 픽셀) — 처음 화면(자르기)이 요소를 잘라 내지 않게 */
export const featPx = (v: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, f: MapFeatures): [number, number][] =>
  [...f.zones.flatMap((z) => z.polygon), ...f.edits.flatMap((e) => e.polyline), ...(f.objects ?? []).flatMap(boxCorners), ...[...f.waypoints, ...f.connectors].map((w) => [w.x, w.y])].map(([x, y]) => toPixel(v, x, y));
/** 판 그림 전체·처음 화면(벽 범위 + 판 요소 + 여백, 못 재면 전체). 판이 아직 없으면(받는 중) 빈 틀 */
export function useFit(v?: MapVersion) {
  const walls = useWalls(v?.id), full: Box = v ? [0, 0, v.width, v.height] : [0, 0, 1, 1];
  return { full, fit: useMemo(() => (v ? around(walls, featPx(v, v.features), full, v.resolution) : full), [walls, v]), res: v?.resolution ?? 1 };
}

/** 받아 둔 장소 나무 · 판(같은 로그인 세션 하나 · 팀장 12/03 06:44 「지도 탭 무거움」): 지도 탭을 다시 열거나 층을 다시 누르면 받아 둔 것을 바로 그린다.
 *  나무 · 판 모두 열 때마다 뒤에서 한 번 다시 받아 내용이 바뀐 때만 바꾼다(서버 /sites · /map-versions/{id} 에 ETag 가 없고, 판 응답에도 업로드에서 오는 칸(voxel_map · terrain_spec)이 있어 id 만으로 고정이라 볼 수 없음).
 *  세션이 바뀌면(로그아웃 · 만료 · 다른 계정) 다 버림 */
const memo: { mark: string; tree: SiteTree | null; raw: string; vers: Map<string, MapVersion> } = { mark: '', tree: null, raw: '', vers: new Map() };
const memoNow = () => { const m = authMark() ?? ''; if (memo.mark !== m) { memo.mark = m; memo.tree = null; memo.raw = ''; memo.vers.clear(); } return memo; };
export const resetMapMemo = () => { memo.mark = ''; memo.tree = null; memo.raw = ''; memo.vers.clear(); };
onAuthEnd(resetMapMemo);
(globalThis as { __fhMapMemoReset?: () => void }).__fhMapMemoReset = resetMapMemo;   // 시험 setup 이 시험마다 비움(앞 시험의 나무 · 판이 넘어오지 않게 · 앱은 부르지 않음)
/** 받아 둔 판(없으면 undefined) · 받은 판 넣기(이름을 고친 판도 같은 id 로 덮음) */
export const keptVersion = (id: string) => memoNow().vers.get(id);
export const keepVersion = (v: MapVersion) => { memoNow().vers.set(v.id, v); return v; };
/** 판 한 장 다시 받기: 받아 둔 판과 내용이 같으면 그 객체 그대로(그림 · 목록이 다시 그려지지 않게) */
export const versionFresh = (id: string, cancel?: AbortSignal): Promise<MapVersion> => api.version(id, cancel).then(shape(isVersion)).then((v) => {
  const old = keptVersion(id);
  return old && JSON.stringify(old) === JSON.stringify(v) ? old : keepVersion(v);
});

const linkAt = () => rt.link().at;
/** 장소 나무(GET /sites). again = 다시 받기.
 *  받지 못한 채(err) 서버가 돌아오면(실시간이 끊김 뒤 다시 열림 · REST 200 이면 W142 nudge 로 앞당김) 한 번 다시 받는다(W151 · 「다시 시도」 안 눌러도 풀림). 열림 한 번에 한 번 */
/*  kept = 받아 둔 나무를 첫 그림부터 씀(지도 탭만 · 팀장 12/03 06:44). 실시간이 끊긴 동안(lost · denied)에도 먼저 보이고 뒤에서 다시 받아 바뀐 때만 바꿈
 *  (조정 12/03 08:00 · 팀장 「지도가 5 초 불러오는 중이면 안 됨」 · 옛 W156 은 끊김 중엔 쓰지 않았음) */
export function useTree(cancel?: AbortSignal, kept = false) {
  const [tree, setTree] = useState<SiteTree | null>(() => (kept ? memoNow().tree : null)), [err, setErr] = useState(''), [n, setN] = useState(0);
  // 납품 25(P10 · P66): 서버가 바쁨(503)이면 실시간 연결은 열린 채라 W151 복귀 받기가 오지 않아, 서버가 풀린 뒤에도 오류 칸이 남았다.
  // 503 만 2 · 4 · 8 · 16 · 30 s 뒤 저절로 다시 받는다(다섯 번까지 · 받으면 0 으로). 네트워크 실패는 그대로 W151(복귀 때 한 번) · 「다시 시도」
  const [busy, setBusy] = useState(-1), tries = useRef(0);
  useEffect(() => {
    let live = true;   // 다시 받기가 겹치면 지난 요청의 늦은 답은 버린다
    api.sites(cancel).then(shape(isTree)).then((t) => {
      // 받아 둔 나무와 내용이 같으면 그 객체 그대로(층 · 판 목록을 다시 셈하거나 다시 받지 않게)
      const m = memoNow(), raw = JSON.stringify(t), x = m.tree && m.raw === raw ? m.tree : named(t);
      m.tree = x; m.raw = raw;
      if (live) { setTree(x); setErr(''); tries.current = 0; setBusy(-1); }
    }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') { setErr(e.message); setBusy(e.status === 503 && tries.current < 5 ? n : -1); } });
    return () => { live = false; };
  }, [n]);
  useEffect(() => {
    if (busy < 0) return;
    const k = setTimeout(() => { tries.current += 1; setN((x) => x + 1); }, Math.min(30_000, 2000 * 2 ** tries.current));
    return () => clearTimeout(k);
  }, [busy]);
  const at = useSyncExternalStore(rt.subscribe, linkAt), was = useRef(at);
  useEffect(() => { const back = at === 'open' && was.current !== 'open'; was.current = at; if (back && err) setN((x) => x + 1); }, [at]);   // err = 이 그림의 값(열림으로 바뀐 그 그림)
  // down = 서버 실시간 연결 끊김 · 거부(앱 섬 「서버 연결 끊김」 이 떠 있음) · 지도 탭은 그 동안 오류 칸을 쓰지 않음(W152)
  return { tree, err, down: at === 'lost' || at === 'denied', again: () => { setBusy(-1); setN((x) => x + 1); } };
}

/** 장소 쓰임(SIM-REAL-SPLIT 11-09): 지도 탭 = REAL(실기 SLAM 지도), 시뮬 탭 = SIM. 서버가 purpose 를 아직 안 주면 SIM — 이관 뒤 옛 장소는 모두 SIM */
export type Purpose = 'SIM' | 'REAL';
export const purposeOf = (s: MapSite): Purpose => ((s as { purpose?: string }).purpose === 'REAL' ? 'REAL' : 'SIM');
/** 데모 현장(11-28): SIM 현장에 데모 로봇이 배정돼 있으면 서버가 sites[].demo = true. 값이 아직 없으면 false. 로봇 위치나 이름으로 가리지 않는다 */
export const demoOf = (s: MapSite) => (s as { demo?: boolean }).demo === true;
export const isFactorySimulator = (s: MapSite, b: MapBuilding) =>
  purposeOf(s) === 'SIM' && b.sim_world_id === 'factory_site';
/** 지도 탭에 보이는 현장 = purpose REAL 이거나 데모 현장. 다른 SIM 현장은 시뮬 탭에만 */
export const inMapTab = (s: MapSite) => purposeOf(s) === 'REAL' || demoOf(s);
/** 지도 탭에 보일 현장: 실기(REAL)는 그대로, 시뮬 현장은 site.demo 일 때만이고 그 안에서도 building.demo === true 인 건물만.
 *  서버가 건물 칸(demo)을 아직 주지 않으면(그 현장 어느 건물에도 boolean 이 없으면) 현장 기준으로 다 둔다 */
export const mapTabSite = (s: MapSite): MapSite | null => {
  if (purposeOf(s) === 'REAL') return s;
  if (!demoOf(s)) return null;
  const has = s.buildings.some((b) => typeof (b as { demo?: unknown }).demo === 'boolean');
  const bs = s.buildings.filter((b) => !isFactorySimulator(s, b)
    && (!has || (b as { demo?: boolean }).demo === true));
  return bs.length ? { ...s, buildings: bs } : null;
};
/** 지도 탭 왼쪽 「시뮬레이션」 묶음에 드는 시뮬 세계(팀장 12/05 18:33 승인 · 장애물 = 시뮬 만들기 「장애물」 의 경기장 · 무너진 집).
 *  옛 「지형 코스」(terrain_course)는 뺀다: 학습 지형 시뮬 지도는 학습 지형을 다 넣은 장애물 경기장 하나(팀장 12/06 05:25).
 *  데모가 아니어도 지도 탭 목록에 보인다. 새 작업 · 데모 판 규칙(mapTabSite)은 그대로 */
export const SIM_RAIL_WORLDS = new Set(['obstacle_arena', 'collapsed_house_v2']);
export const mapRailSite = (s: MapSite): MapSite | null => {
  const base = mapTabSite(s);
  if (purposeOf(s) === 'REAL') return base;
  const bs = s.buildings.filter((b) => base?.buildings.some((x) => x.id === b.id) || SIM_RAIL_WORLDS.has(b.sim_world_id?.split('/')[0] ?? ''));
  return bs.length ? { ...s, buildings: bs } : null;
};
/** 새 작업에는 지도 탭의 승인된 층을 쓴다. 데모 현장도 실제 현장과 같은 규칙(서버 목록 순서 그대로 · 팀장 11/30 11:21).
 *  같은 승인 판을 가리키는 층은 한 번만(먼저 나온 층 · 실패 47 충전 자리 층 목록에 같은 지도가 두 번) */
export function approvedMapPlaces(places: Place[]) {
  const seen = new Set<string>();
  return places.filter(({ site, building, floor }) => floor.approved_version_id
    && mapTabSite(site)?.buildings.some((b) => b.id === building.id))
    .filter(({ floor }) => !seen.has(floor.approved_version_id!) && !!seen.add(floor.approved_version_id!));
}
/** 목록 이름: 이름이 겹치는 층만 앞에 현장 이름(같은 건물 · 층 이름이 다른 현장에 있을 때 가름 · 실패 47) */
export const placeLabels = (list: readonly Place[], name: (p: Place) => string) => {
  const base = list.map(name);
  return base.map((t, i) => (base.indexOf(t) !== base.lastIndexOf(t) ? `${list[i].site.name} · ${t}` : t));
};
/** 지도 탭 데모 판(시안 공장 그림을 깐다): 데모 SIM 현장 안의 데모 건물(mapTabSite 와 같은 규칙). 실제 현장(REAL)은 서버 판 그대로 */
export const demoBoard = (s: MapSite, b: MapBuilding) => purposeOf(s) !== 'REAL' && !!mapTabSite(s)?.buildings.some((x) => x.id === b.id);
/** 관제 질감판과 좌표를 공유하는 데모 공장 1층. 다른 시뮬 세계의 데모 판은 자체 모형을 쓴다. */
export const factoryDemo = (p?: Place) => p?.building.sim_world_id === 'factory_site'
  && p.floor.level === 1 && demoBoard(p.site, p.building);
/** act = 안내 옆 단추 하나(휴지통으로 옮긴 뒤 «되돌리기») */
export type Msg = { text: string; ok?: boolean; act?: { label: string; run: () => void } } | null;
export const Note = ({ m }: { m: Msg }) => (m ? <p className={`fh-msg${m.ok ? ' ok' : ''}`} role={m.ok ? 'status' : 'alert'}>{m.text}
  {m.act && <> <button type="button" className="btn" onClick={m.act.run}>{m.act.label}</button></>}</p> : null);
/** 내용 비교용: null 칸을 빼고 열쇠 순서를 맞춘 JSON(서버는 None 칸을 저장하지 않는다) */
export const canon = (x: unknown) => JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).filter(([, y]) => y != null).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
