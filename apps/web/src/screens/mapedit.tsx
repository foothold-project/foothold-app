// 지도 편집(01 MP-03·05·06·AP-01, 02 F-MP-03, 03 §5.6, 05 §5 — S3a features·S4a). 편집 시작 때 승인 판 위에서 고쳐 새 판으로 저장한다 — 누구나 바로 승인 판(10-27 결재 없음).
// 화면 검사는 서버(apps/server/fh_server/maps.py validate_features)와 같은 규칙 — 그래도 422 가 오면 그 요소를 고르고 쉬운 말로 알린다.
// 캔버스는 자기 svg 의 포인터만 쓴다(창 전체 키·포인터를 잡지 않음) — STOP 단추·Space = STOP 은 App 그대로. 판 비교·되돌리기는 screens/mapdiff.tsx.
// 틀(mapscen.tsx): 왼쪽 아이콘 도구줄 | 지도 | 오른쪽 요소 창(목록 ↔ 고른 요소 속성). 저장은 단추 줄 «저장» → 바꾼 이유 창(→ 시나리오 동선과 겹치면 물음, RB-ZONE-WEB 11-12).
import { loginResets } from '../session';
import { useLang } from '../lang';
import { mapName } from './u7/map-names';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from 'react';
import type { MapConnector, MapEdit, MapFeatures, MapSimObject, MapVersion, MapWaypoint, MapZone } from '../../../contracts/ts';
import { ApiFail, api, type ZoneOverlaps } from '../api';
import { MapFrame, MapImage, toView } from '../mapframe';
import { leaving } from '../menu';
import { EDIT, KIND, Note, Shapes, ZONE, canon, fillOf, zoneTone, isVersion, reasonBad, shape, toPixel, useFit, type Msg, type Place } from './maps';
import { boxCorners, terrainCuts } from './mapbase';
import { Hint, Pane } from './mapscen';
import { Pick } from './u4/pick';
import { TERRAIN_KINDS } from './terrain';
import { cleanStrays } from './u7/strays';

type P = [number, number];
type Drawing = { pts: P[]; tool: Tool; dots: boolean; width: number };
type EditStep = { features: MapFeatures; drawing?: Drawing };
type Geo = Pick<MapVersion, 'origin' | 'resolution' | 'width' | 'height'>;
/** 판 + 그 판의 업로드 ID(판 저장의 image). S3b 가 판 응답에 읽기 전용으로 더한다 — 지금 dev 계약에는 없어 선택 필드로 읽는다 */

/** 그림 픽셀 → 지도 좌표(m). maps.toPixel 의 역(y 뒤집힘·origin 방향 포함) */
export function toMap(v: Geo, px: number, py: number): P {
  const [ox, oy, yaw] = v.origin, c = Math.cos(yaw), s = Math.sin(yaw), u = px * v.resolution, w = (v.height - py) * v.resolution;
  return [ox + c * u - s * w, oy + s * u + c * w];
}
/** 화면 좌표 → 지도 좌표: svg 의 지금 viewBox(확대·자르기 포함, mapframe toView)를 거친다. 시나리오 지점 찍기(screens/missions.tsx)도 쓴다 */
export function fromScreen(svg: Element, v: Geo, cx: number, cy: number): P {
  const [px, py] = toView(svg, cx, cy);
  return toMap(v, px, py);
}
/** 서버와 같은 범위: 회전 원점 기준 그림 안(경계 포함, 같은 허용 오차) */
export function inside(v: Geo, x: number, y: number) {
  const [px, py] = toPixel(v, x, y), e = 1e-9 / v.resolution;
  return Number.isFinite(px) && Number.isFinite(py) && px >= -e && px <= v.width + e && py >= -e && py <= v.height + e;
}

export const VERTEX_MAX = 4096;
/** 감속 구역 최고 속도(m/s) 범위·새 감속 구역의 기본 제안 — 서버 MapZone.max_speed_mps 와 같게 */
export const SPEED = { min: 0.3, max: 1.5, dflt: 0.3 } as const;
/** 저장에 보낼 모양: 접근 금지 구역에는 속도 키를 보내지 않고, 감속 구역의 빈 값(null)도 키 없이(= 값 없음) */
export const clean = ({ objects, ...f }: MapFeatures): MapFeatures => ({ ...f, ...(objects?.length && { objects }), zones: f.zones.map((z) => { if (z.type === 'SLOW' && z.max_speed_mps != null) return z; const { max_speed_mps: _, ...x } = z; return x; }) });
/** 겹침 한 줄: 시나리오 이름 — 지점이 구역 안 · 길이 구역을 지남 */
export const overlapText = (x: ZoneOverlaps['scenarios'][number]) => `${x.scenario_name}, ${[x.hits.some((h) => h.kind === 'POINT') && '지점이 구역 안', x.hits.some((h) => h.kind === 'SEGMENT') && '길이 구역을 지남'].filter(Boolean).join(' · ')}`;
const CAP = { zones: 256, waypoints: 1000, connectors: 256, edits: 256, objects: 64 } as const;   // 계약(apps/contracts MapFeatures) 상한
const WHAT = { zones: '구역', waypoints: '지점', connectors: '연결점', edits: '지우개·벽 선', objects: '시뮬 물체' } as const;
type Group = keyof typeof CAP;
type Item = MapZone | MapWaypoint | MapConnector | MapEdit | MapSimObject;
/** 23 시뮬 물체(시안 u7_5 「새 펌프 · 가로 · 세로 · 높이 · 돌림」): 계약 MapSimObject 범위 · 처음 크기 */
export const BOX = { side: 20, h: 5, name: 40, first: { sx: 1, sy: 1, h: 1 } } as const;
/** 물체 네 모서리(지도 m) — 가운데 x,y · 돌림 yaw · 가로 sx · 세로 sy */
export { boxCorners };   // 상자 네 모서리 = 2D 보기(mapbase Shapes)와 한 함수
const objs = (f: MapFeatures) => f.objects ?? [];
/** 지도 위에 놓은 학습 지형(시뮬 물체 이름 = 「계단 1」 · 「경사 2」 …) → 그 지형 종류. 상자 물체(「물체 n」)는 없음 */
export const terrainOf = (name: string) => TERRAIN_KINDS.find((t) => name.startsWith(`${t.name} `));
/** 버전 기록에 남길 이유(입력 칸 없이): 이번 편집에서 늘고 준 요소 수 */
export function autoReason(f: MapFeatures, v: { features: MapFeatures }, tidied = 0) {
  const parts = (Object.keys(WHAT) as (keyof typeof WHAT)[]).map((k) => {
    const d = (f[k]?.length ?? 0) - (v.features[k]?.length ?? 0);
    return d ? `${WHAT[k]} ${d > 0 ? '+' : ''}${d}` : '';
  }).filter(Boolean);
  if (tidied) parts.push(`떠 있는 점 ${tidied.toLocaleString('ko-KR')} 지움`);
  return `지도 편집${parts.length ? ` · ${parts.join(' · ')}` : ' · 요소 고침'}`;
}
/** 검사에 걸린 요소: path 는 서버 detail.element 와 같은 모양(features.zones.0.polygon …) */
export type Bad = { path: string; text: string };

const orient = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function cross(a: P, b: P, c: P, d: P) {   // maps.intersects 그대로
  const on = (p: P, q: P, r: P) => Math.abs(orient(p, q, r)) <= 1e-10 && Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return (o1 * o2 < 0 && o3 * o4 < 0) || on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b);
}
export const nameBad = (s: string) => (!/\S/.test(s) ? '이름을 입력하세요.' : [...s].length > 128 ? '이름은 128자까지 쓸 수 있습니다.'
  : /[\p{Cc}\p{Cf}]/u.test(s) ? '이름에 줄바꿈·탭 같은 보이지 않는 글자는 쓸 수 없습니다.' : null);
const OUT = '지도 범위 밖에 있습니다. 지도 그림 안으로 옮기세요.', DUP = '같은 요소가 두 번 들어 있습니다. 하나를 지우세요.';
const distinct = (pts: P[]) => new Set(pts.map((q) => q.join())).size;

/** 저장 전 검사 — 처음 걸린 하나. pairs = 짝 층으로 고를 수 있는 층(같은 건물의 다른 층) */
export function check(f: MapFeatures, v: Geo, pairs?: string[]): Bad | null {
  const n = f.zones.reduce((a, z) => a + z.polygon.length, 0) + f.edits.reduce((a, e) => a + e.polyline.length, 0) + f.waypoints.length + f.connectors.length;
  if (n > VERTEX_MAX) return { path: 'features', text: `구역·선의 점과 지점·연결점이 모두 ${n}개입니다. ${VERTEX_MAX}개 이하로 줄이세요.` };
  for (const g of Object.keys(CAP) as Group[]) if ((f[g] ?? []).length > CAP[g]) return { path: `features.${g}`, text: `${WHAT[g]}은 ${CAP[g]}개까지 둘 수 있습니다. 몇 개를 지우세요.` };
  const out = (pts: P[], at: string): Bad | null => { const k = pts.findIndex(([x, y]) => !inside(v, x, y)); return k < 0 ? null : { path: `${at}.${k}`, text: OUT }; };
  const dup = (g: Group) => { const l = (f[g] ?? []) as Item[], k = l.findIndex((x, i) => x.id != null && l.findIndex((y) => y.id === x.id) !== i); return k < 0 ? null : { path: `features.${g}.${k}.id`, text: DUP }; };   // 지우개·벽은 id 없는 옛 선이 있을 수 있음
  for (const [i, z] of f.zones.entries()) {
    const at = `features.zones.${i}`, pg = z.polygon as P[], nb = nameBad(z.name);
    if (nb) return { path: `${at}.name`, text: nb };
    if (pg.length < 3) return { path: `${at}.polygon`, text: '구역은 점이 3개 이상이어야 합니다.' };
    if (pg.length > 256) return { path: `${at}.polygon`, text: '구역 하나의 점은 256개까지입니다. 나눠서 그리세요.' };
    if (distinct(pg) !== pg.length) return { path: `${at}.polygon`, text: '같은 자리에 점이 두 번 찍혔습니다. 구역을 지우고 다시 그리세요.' };
    const o = out(pg, `${at}.polygon`); if (o) return o;
    if (Math.abs(pg.reduce((a, q, k) => a + orient([0, 0], q, pg[(k + 1) % pg.length]), 0)) < 1e-10) return { path: `${at}.polygon`, text: '구역 넓이가 0입니다(점이 한 줄). 다시 그리세요.' };
    const sp = z.type === 'SLOW' ? z.max_speed_mps : null;   // 접근 금지 구역의 값은 저장 때 뺀다(clean)
    if (sp != null && !(sp >= SPEED.min && sp <= SPEED.max)) return { path: `${at}.max_speed_mps`, text: `최고 속도는 ${SPEED.min}~${SPEED.max} m/s 사이로 입력하세요.` };
    for (let a = 0; a < pg.length; a++) for (let b = a + 2; b < pg.length; b++) {
      if (a === 0 && b === pg.length - 1) continue;   // 이웃 변
      if (cross(pg[a], pg[(a + 1) % pg.length], pg[b], pg[(b + 1) % pg.length])) return { path: `${at}.polygon`, text: '구역의 변이 서로 엇갈립니다. 둘레를 따라 차례로 찍어 다시 그리세요.' };
    }
  }
  for (const [i, w] of f.waypoints.entries()) {
    const at = `features.waypoints.${i}`, nb = nameBad(w.name);
    if (nb) return { path: `${at}.name`, text: nb };
    if (!Number.isFinite(w.yaw)) return { path: `${at}.yaw`, text: '방향을 숫자(도)로 입력하세요.' };
    if (!inside(v, w.x, w.y)) return { path: at, text: OUT };
  }
  for (const [i, c] of f.connectors.entries()) {
    const at = `features.connectors.${i}`;
    if (!c.pair_floor_id || (pairs && !pairs.includes(c.pair_floor_id))) return { path: `${at}.pair_floor_id`, text: '짝 층을 같은 건물의 다른 층으로 고르세요.' };
    if (!Number.isFinite(c.yaw)) return { path: `${at}.yaw`, text: '방향을 숫자(도)로 입력하세요.' };
    if (!inside(v, c.x, c.y)) return { path: at, text: OUT };
  }
  for (const [i, e] of f.edits.entries()) {
    const at = `features.edits.${i}`, pl = e.polyline as P[];
    if (!(Number.isFinite(e.width) && e.width > 0 && e.width <= 100)) return { path: `${at}.width`, text: '굵기는 0보다 크고 100 m 이하로 입력하세요.' };
    if (pl.length > 256) return { path: `${at}.polyline`, text: '선 하나의 점은 256개까지입니다. 나눠서 그리세요.' };
    if (distinct(pl) < 2) return { path: `${at}.polyline`, text: '서로 다른 점이 2개 이상 있어야 선이 됩니다.' };
    const o = out(pl, `${at}.polyline`); if (o) return o;
  }
  for (const [i, o] of objs(f).entries()) {
    const at = `features.objects.${i}`, nb = nameBad(o.name);
    if (nb) return { path: `${at}.name`, text: nb };
    if ([...o.name].length > BOX.name) return { path: `${at}.name`, text: `물체 이름은 ${BOX.name}자까지 쓸 수 있습니다.` };
    for (const [k, top, what] of [['sx', BOX.side, '가로'], ['sy', BOX.side, '세로'], ['h', BOX.h, '높이']] as const)
      if (!(Number.isFinite(o[k]) && o[k] > 0 && o[k] <= top)) return { path: `${at}.${k}`, text: `${what}는 0보다 크고 ${top} m 이하로 입력하세요.` };
    if (!Number.isFinite(o.yaw)) return { path: `${at}.yaw`, text: '돌림을 숫자(도)로 입력하세요.' };
    if (!inside(v, o.x, o.y)) return { path: at, text: OUT };
  }
  return dup('zones') ?? dup('waypoints') ?? dup('connectors') ?? dup('edits') ?? dup('objects');
}

/** path → 고를 요소 키(«무리.번호»), 없으면 '' */
const keyOf = (path: string) => /^features\.(zones|waypoints|connectors|edits|objects)\.(\d+)/.exec(path)?.slice(1).join('.') ?? '';
const split = (k: string) => { const [g, i] = k.split('.'); return [g as Group, Number(i)] as const; };
const itemOf = (f: MapFeatures, k: string) => { const [g, i] = split(k); return f[g]?.[i] as Item | undefined; };
/** 사람이 알아볼 요소 이름 — 오류 문구 앞에 */
function label(f: MapFeatures, k: string) {
  if (!k) return '';
  const [g, i] = split(k), x = f[g]?.[i] as Item | undefined;
  if (!x) return '';
  if (g === 'zones') return `${ZONE[(x as MapZone).type]?.text ?? ''} 구역 ${(x as MapZone).name}: `;
  if (g === 'waypoints') return `지점 ${(x as MapWaypoint).name}: `;
  if (g === 'connectors') return `${KIND[(x as MapConnector).kind] ?? ''} 연결점: `;
  if (g === 'objects') return `시뮬 물체 ${(x as MapSimObject).name}: `;
  return `${EDIT[(x as MapEdit).op]?.text ?? ''} 선: `;
}
/** 서버 422 INVALID_FEATURES → 걸린 요소 + 쉬운 말. 서버 문구는 대부분 그대로 쓰되 ID·형식 같은 말은 바꾼다 */
export function serverBad(e: ApiFail): Bad {
  const d = e.detail, list = Array.isArray(d?.elements) ? d.elements : [], path = typeof d?.element === 'string' ? d.element : typeof list[0] === 'string' ? list[0] as string : 'features';
  const text = /\.id$/.test(path) ? DUP : /\.pair_floor_id$/.test(path) ? '짝 층을 같은 건물의 다른 층으로 다시 고르세요.'
    : path === 'image' ? '이 지도의 정보를 확인할 수 없습니다. 새로 불러온 뒤 다시 편집하세요.'
    : list.length ? '저장할 수 있는 모양이 아닙니다. 이름·점 개수·굵기를 확인하세요.' : `${e.message} 고친 뒤 다시 저장하세요.`;
  return { path, text };
}
/** 저장 실패(422 밖) = 무엇이 + 어떻게. 403 등은 서버 문구 그대로 */
function saveFail(e: ApiFail) {
  if (e.status === 404) return '이 층이나 지도를 찾을 수 없습니다. 지워졌을 수 있어 새로 불러오세요.';
  if (e.code === 'SIM_PLACE_BY_TERRAIN') return '데모 현장 지도는 보기만 합니다. 지형은 시뮬 탭 지형 만들기에서 바꿉니다.';
  if (e.code === 'SERVER_BUSY') return '서버가 지금 다른 지도를 처리하고 있습니다. 잠시 뒤 다시 저장하세요.';
  if (e.code === 'TIMEOUT') return '서버가 제시간에 답하지 않았습니다. 네트워크를 확인한 뒤 다시 저장하세요.';
  return e.message;
}

// 지우개·지점 도구는 뺐다(11-04) — 이미 저장된 지우개 선·지점은 고르기 도구로 그대로 고치고 저장에도 남는다
type Tool = 'pick' | 'NO_GO' | 'SLOW' | 'connector' | 'WALL' | 'object' | 'terrain';
// 접근 금지는 시안 u7_5 큰 도구 「금지 구역」(data-u7-tool=nogo) 하나로 · 작은 줄은 시안에 없는 나머지(D15 · MP-03 근거)만
const TOOLS: [Tool, string][] = [['pick', '고르기'], ['SLOW', '감속'], ['connector', '연결점'], ['WALL', '벽']];
const EMPTY: MapFeatures = { zones: [], waypoints: [], connectors: [], edits: [], objects: [] };
const MIN_BOX = 8;   // 화면 px — 이보다 작은 끌기(그냥 누름 포함)는 구역을 만들지 않는다
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;   // 같은 무리 안에서만 달라야 함(서버 검사)
const deg = (r: number) => Math.round((r * 180) / Math.PI), rad = (d: number) => (d * Math.PI) / 180;
/** D15 길이 · 넓이(지도 m): 선 길이, 닫힌 둘레, 넓이(신발끈) · 글은 10 아래 소수 한 자리 */
const lenOf = (q: P[], closed = false) => (closed ? [...q, q[0]] : q).reduce((a, p, k, l) => (k ? a + Math.hypot(p[0] - l[k - 1][0], p[1] - l[k - 1][1]) : 0), 0);
const areaOf = (q: P[]) => Math.abs(q.reduce((a, p, k) => { const n = q[(k + 1) % q.length]; return a + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
const m1 = (n: number) => (n >= 10 ? Math.round(n).toLocaleString('ko-KR') : n.toFixed(1));
export const measure = (q: P[], zone: boolean) => (zone && q.length >= 3 ? `넓이 ${m1(areaOf(q))} m² · 둘레 ${m1(lenOf(q, true))} m` : q.length >= 2 ? `길이 ${m1(lenOf(q))} m` : '');
/** 격자 맞춤 간격: 판 긴 변이 60 칸 안이 되는 가장 작은 값(m) */
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];
export const gridStep = (v: Pick<MapVersion, 'width' | 'height' | 'resolution'>) => { const span = Math.max(v.width, v.height) * v.resolution; return STEPS.find((g) => span / g <= 60) ?? 100; };
const onGrid = (n: number, g: number) => Number((Math.round(n / g) * g).toFixed(4));
/** 겹(D15): 지도 위에 보일 무리 · 지형 = 바탕 지도 그림. 숨겨도 저장 내용은 그대로 */
type Lay = Record<Group | 'terrain', boolean>;
const pointsOf = (x: Item): P[] => ('polygon' in x ? x.polygon : 'polyline' in x ? x.polyline : [[x.x, x.y]]) as P[];
/** 저장하지 않은 편집 — 폰 틀로 바뀌어 지도 탭이 내려가도 남겨 PC 로 돌아오면 이어 쓴다(B3). 나가기 확인·저장·로그아웃 때 비운다 */
export type Draft = { floor: string; base: MapVersion; f: MapFeatures; dirty: boolean; pts: P[]; tool: Tool; dots: boolean; width: number; reason: string };
/** 보낸 저장 요청(B5) — 기다리는 사이 폰 틀로 내려갔다 돌아와도 같은 층·같은 기준 판 편집이 잠금·결과를 이어받는다 */
export type Job = { floor: string; base: string; go?: string; wait: Promise<void>; done?: { ok: MapVersion } | { fail: ApiFail } };
import { kept } from './keep';   // 남겨 둔 편집(11-29 keep.ts 로 · App 이 이 화면 없이 읽게)
import { DEMO_LOCK, demoLocked } from '../demo';
export { kept };
loginResets.push(() => { kept.d = null; kept.job = null; });   // 로그인 화면이 되면 비움(session.tsx)
addEventListener('beforeunload', (e) => { if (kept.d) { e.preventDefault(); e.returnValue = ''; } });
const STALE = '다른 사람이 먼저 이 층의 지도를 바꿨습니다. 편집 내용은 그대로 있습니다. 새로 불러오기를 누르면 지금 편집 내용을 잃습니다.';

/** 편집. v = 편집 시작 때 승인 판(저장 기준·그림), p = 그 층. saved = 새 판, quit = 보기로, recheck = 판 목록·나무 다시 받기
 *  toScen = 겹침 물음에 «예» → 저장한 뒤 시뮬 탭의 그 시나리오 편집으로
 *  moved = 남겨 둔 편집을 이어 쓰는데 그 사이 승인 판이 바뀜 → STALE 과 같은 안내 */
/** 보기 머리줄 «편집» 과 편집 머리줄 «새 버전으로 저장» 의 같은 폭 — 두 화면의 2D·3D 보기가 같은 x 에 선다 */
export const SAVE_W = '150px';

export function Editor({ v, p, cancel, saved, toScen, quit, recheck, moved, slot, pick: picker, name, foot, view3, extra, next }: { v: MapVersion; p: Place; /** 저장하면 생길 판 번호(시안 u7_5 「v4 로 저장」) · 모르면 «새 버전으로 저장» */ next?: number; cancel?: AbortSignal; saved: (v: MapVersion) => void; toScen?: (scenario: string) => void; quit: () => void; recheck: () => void; moved?: boolean; slot?: HTMLElement | null;
  pick?: (n: number) => ReactNode; name?: string; foot?: ReactNode;
  /** 보기 화면과 같은 3D 모형(있으면 편집 머리줄 «3D 보기» 가 켜진다 · 편집은 2D 에서) · extra = 보기 머리줄에 «3D 로 보기» 단추가 있는 층(같은 자리를 비워 2D·3D 가 안 움직이게) */
  /** 3D 칸 = 지금 고친 시뮬 물체(저장 전)도 같은 자리 · 같은 꼴로(23) */ view3?: (objects: MapSimObject[]) => ReactNode; extra?: ReactNode }) {
  const [see3, setSee3] = useState(false);
  const lang = useLang();
  const [k] = useState(() => (kept.d?.floor === p.floor.id && kept.d.base.id === v.id ? kept.d : null));
  const [f, setF] = useState<MapFeatures>(() => k?.f ?? JSON.parse(JSON.stringify({ ...v.features, edits: v.features.edits ?? [], objects: v.features.objects ?? [] })));
  // 점 정리(시안 u7_5 「다듬기 · 떠 있는 점 N 지움」): 다듬은 판 그림 · 미리 보기 주소 · 지운 화소 수. 저장 때 이 그림으로 새 판(서버 derived-upload · 같은 틀이라 시뮬 짝 이어받음)
  const [tidy, setTidy] = useState<{ blob: Blob; url: string; removed: number } | null>(null), [tidying, setTidying] = useState(false);
  // 바탕 지도 그림(보기 2D 와 같은 판 그림): 받는 중 · 못 받음을 지도 위에 알린다(빈 판만 보이고 까닭이 없던 12/06 05:30 공개 그림)
  const [img, setImg] = useState<'wait' | 'ok' | 'bad'>('wait'), [imgN, setImgN] = useState(0);
  useEffect(() => () => { if (tidy) URL.revokeObjectURL(tidy.url); }, [tidy]);
  const [dirty, setDirty] = useState(k?.dirty ?? false), [tool, setTool] = useState<Tool>(k?.tool ?? 'pick'), [pts, setPts] = useState<P[]>(k?.pts ?? []), [sel, setSel] = useState(''), [width, setWidth] = useState(k?.width ?? 0.1);
  // 구역 도구: 기본은 끌어서 사각형(box = 끄는 중인 두 화면 좌표), dots = «점으로 그리기»(둘레를 찍고 «닫기»)
  const [dots, setDots] = useState(k?.dots ?? false), [box, setBox] = useState<[P, P] | null>(null), rect = useRef<P | null>(null);
  const mine = (j: Job | null): j is Job => !!j && j.floor === p.floor.id && j.base === v.id;
  const [reason, setReason] = useState(k?.reason ?? ''), [busy, setBusy] = useState(() => mine(kept.job)), [msg, setMsg] = useState<Msg>(null), [bad, setBad] = useState<Bad | null>(null), [stale, setStale] = useState(false);
  const [ask, setAsk] = useState<{ text: string; yes: string; go: () => void } | null>(null);
  // 지우기 알림은 마지막 단계인 동안 같은 되돌리기 동작을 제공한다.
  const [undo, setUndo] = useState<{ text: string; after: MapFeatures } | null>(null), [open, setOpen] = useState(true);
  // D15: 편집 한 단계씩 되돌리기 · 다시(끌기 한 번 = 한 단계 · 최근 100) · 격자 맞춤 · 겹 · 원본(편집 시작 판 요소)
  const [hist, setHist] = useState<{ past: EditStep[]; future: EditStep[] }>({ past: [], future: [] });
  const [grid, setGrid] = useState(false), step = gridStep(v), [lay] = useState<Lay>({ zones: true, waypoints: true, connectors: true, edits: true, objects: true, terrain: true });
  const base0 = useMemo(() => JSON.stringify({ ...v.features, edits: v.features.edits ?? [], objects: v.features.objects ?? [] }), [v]);
  // 저장 중에는 편집을 모두 막는다 — 캔버스 누름·끌기·그리기와 모든 고치기(보낸 내용과 초안이 달라지지 않게). STOP 은 App 머리줄 그대로
  // over = 저장 직전 겹침 검사 결과(겹치는 시나리오 목록, null = 검사 실패) — 저장 창 안에서 묻는다. checking = 검사 중(편집 잠금)
  const [over, setOver] = useState<{ list: ZoneOverlaps['scenarios'] | null } | null>(null), [checking, setChecking] = useState(false);
  const lock = busy || checking;
  const [saving, setSaving] = useState(false);   // 바꾼 이유 창(단추 줄 «저장»)
  useEffect(() => { if (lock) { drag.current = null; rect.current = null; setBox(null); } }, [lock]);
  const others = p.building.floors.filter((x) => x.id !== p.floor.id), svg = useRef<SVGSVGElement>(null), drag = useRef<{ key: string; from: P; orig: MapFeatures; vi?: number; moved?: boolean } | null>(null);
  const r = Math.max(v.width, v.height) / 100, zone = tool === 'NO_GO' || tool === 'SLOW', line = tool === 'WALL';
  const fit = useFit(v);   // 처음 화면은 편집 시작 때 판 요소 기준(그리는 동안 다시 맞추지 않음)

  // 저장하지 않은 편집(그리던 점 포함): 탭 이동·층 바꾸기·보기 전환은 이 칸의 확인으로, 새로고침·창 닫기는 브라우저 확인으로
  const unsaved = dirty || pts.length > 0 || !!tidy;
  // 내려갈 때 남긴다 — 나가기 확인·저장·새로 불러오기로 내려가면(left) 비운다
  const snap = useRef<Draft | null>(null), left = useRef(false);
  snap.current = unsaved ? { floor: p.floor.id, base: v, f, dirty, pts, tool, dots, width, reason } : null;
  useEffect(() => { kept.d = null; return () => { kept.d = left.current ? null : snap.current; }; }, []);
  useEffect(() => { if (moved && !busy) { setStale(true); setMsg({ text: STALE }); } }, [moved]);   // 저장을 기다리는 중이면 그 결과가 알린다

  // 저장 결과는 지금 올라와 있는 편집이 받는다(내려가 있던 사이 끝났으면 돌아올 때) — 결과를 받은 뒤에야 보관처를 비운다
  const settle = useRef((_: Job) => {}), alive = useRef(false);
  const follow = (j: Job) => j.wait.then(() => { if (alive.current) settle.current(j); });
  useEffect(() => { alive.current = true; if (mine(kept.job)) follow(kept.job); return () => { alive.current = false; if (left.current) kept.job = null; }; }, []);
  settle.current = (j) => {
    if (kept.job === j) kept.job = null;
    setBusy(false);
    const d = j.done!;
    if ('ok' in d) { leaving.ask = null; left.current = true; saved(d.ok); if (j.go && d.ok.status !== 'PENDING') toScen?.(j.go); return; }
    const x = d.fail;
    if (x.code === 'CANCELED') return;
    // 저장 요청을 보낸 뒤 답이 끊기면 저장됐을 수도 있다 — 편집 내용은 그대로 둔다. 목록을 다시 받아 보인다(다시 저장하면 승인 판이 바뀌어 STALE 로 막힘)
    if (x.status === 0) { setMsg({ text: '저장 응답을 받지 못했습니다. 저장됐을 수 있어 저장 기록을 다시 받습니다. 새 기록이 보이면 다시 저장하지 마세요.' }); recheck(); return; }
    if (x.code === 'STALE') { setStale(true); setMsg({ text: STALE }); return; }
    if (x.code === 'INVALID_FEATURES') return toBad(serverBad(x));   // 화면 검사 실패와 같이: 저장 창 닫고 오른쪽 창에 그 요소·오류
    setMsg({ text: `저장하지 못했습니다. ${saveFail(x)}` });
  };
  /** 검사 실패(화면·서버 422) — 저장 창을 닫고 오른쪽 창을 펼쳐 그 요소를 고르고, 그 요소 첫 칸(없으면 오류 줄)으로 포커스 */
  const jump = useRef(false);
  const toBad = (b: Bad) => { setBad(b); setSel(keyOf(b.path)); setMsg(null); setSaving(false); setOpen(true); jump.current = true; };
  useEffect(() => {
    if (!bad || !jump.current) return;
    jump.current = false;
    const q = '[aria-label="요소 창"] [aria-label="고른 요소"]';
    (document.querySelector<HTMLElement>(`${q} input, ${q} select`) ?? document.querySelector<HTMLElement>('[aria-label="요소 창"] [data-bad]'))?.focus();
  }, [bad]);
  useEffect(() => {
    if (!unsaved) return;
    leaving.ask = (go) => setAsk({ text: '저장하지 않은 편집이 있습니다. 나가면 편집 내용을 잃습니다.', yes: '나가기', go: () => { leaving.ask = null; left.current = true; go(); } });
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    addEventListener('beforeunload', h);
    return () => { leaving.ask = null; removeEventListener('beforeunload', h); };
  }, [unsaved]);

  // 연결점 짝: 짝 층 승인 판의 연결점 중 이 층을 짝으로 둔 것 — 같은 id·종류를 쓰면 서버가 두 층을 잇는다
  const [pairs, setPairs] = useState<Record<string, MapConnector[]>>({});
  const [tk, setTk] = useState(TERRAIN_KINDS[1]);   // 왼쪽 학습 지형 고른 것(시안 u7_5 = 경사)
  const [sg, si] = sel ? split(sel) : ['', -1] as const, cur = sg ? (f[sg]?.[si] as Item | undefined) : undefined;
  const pairFloor = sg === 'connectors' && cur ? (cur as MapConnector).pair_floor_id : '';
  useEffect(() => {
    const fl = others.find((x) => x.id === pairFloor);
    if (!fl?.approved_version_id || pairs[fl.id]) return;
    api.version(fl.approved_version_id, cancel).then(shape(isVersion)).then((x) => setPairs((o) => ({ ...o, [fl.id]: x.features.connectors.filter((k) => k.pair_floor_id === p.floor.id) })), () => {});
  }, [pairFloor]);

  /** 편집 하나 · rec = 되돌리기 단계로 남김(끌기는 첫 움직임만) */
  const put = (n: MapFeatures, rec = true, drawing?: Drawing) => {
    if (lock) return;
    if (rec) setHist((h) => ({ past: [...h.past, { features: f, drawing }].slice(-100), future: [] }));
    setF(n); setDirty(JSON.stringify(n) !== base0); setUndo(null); setBad(null); setMsg(null); setStale(false);
  };
  /** 되돌리기 · 다시: 그 단계의 요소로 · 없어진 요소를 고르고 있었으면 고르기 풂 */
  const step1 = (back: boolean) => {
    if (lock) return;
    const step = back ? hist.past[hist.past.length - 1] : hist.future[0];
    if (!step) return;
    const current = { features: f, drawing: step.drawing && { pts, tool, dots, width } };
    setHist(back ? { past: hist.past.slice(0, -1), future: [current, ...hist.future] } : { past: [...hist.past, current], future: hist.future.slice(1) });
    setF(step.features); setDirty(JSON.stringify(step.features) !== base0); setUndo(null); setBad(null); setMsg(null);
    if (step.drawing) { setPts(step.drawing.pts); setTool(step.drawing.tool); setDots(step.drawing.dots); setWidth(step.drawing.width); }
    if (sel && !itemOf(step.features, sel)) setSel('');
  };
  const snapP = (q: P): P => (grid ? [onGrid(q[0], step), onGrid(q[1], step)] : q);
  const swap = (g: Group, i: number, x: Item) => put({ ...f, [g]: ((f[g] ?? []) as Item[]).map((o, k) => (k === i ? x : o)) });
  const add = (g: Group, x: Item) => { const l = (f[g] ?? []) as Item[]; put({ ...f, [g]: [...l, x] }); setSel(`${g}.${l.length}`); };
  /** 지우기(목록 ✕·지도 X·«이 요소 지우기») — 확인창 없이 «되돌리기» 한 번 */
  const drop = (k: string) => {
    if (lock) return;
    const [g, i] = split(k), n = { ...f, [g]: ((f[g] ?? []) as Item[]).filter((_, j) => j !== i) };
    put(n); setSel(''); setUndo({ text: `${label(f, k).replace(/: $/, '')} 지움`, after: n });
  };
  // 같은 도구는 그대로, 같은 갈래(구역↔구역)는 그리던 점을 이어 쓰고, 그 밖은 점을 지울지 묻는다
  const pick = (t: Tool) => {
    setSee3(false);   // 도구를 고르면 2D 편집으로(3D 는 보기만)
    if (lock) return;
    const same = t === tool || (zone && (t === 'NO_GO' || t === 'SLOW')), go =() => { setTool(t); if (!same) setPts([]); setMsg(null); rect.current = null; setBox(null); };
    if (pts.length && !same) setAsk({ text: `그리던 점 ${pts.length}개를 지우고 도구를 바꿀까요?`, yes: '바꾸기', go }); else go();
  };
  const dotMode = (d: boolean) => {
    if (lock) return;
    const go = () => { setDots(d); setPts([]); setMsg(null); };
    if (pts.length && !d) setAsk({ text: `그리던 점 ${pts.length}개를 지우고 끌어서 그리기로 바꿀까요?`, yes: '바꾸기', go }); else go();
  };

  // D15 단축키: Ctrl(Cmd)+Z 되돌리기 · +Shift / Ctrl+Y 다시 · Delete · Backspace = 고른 요소 지우기. 입력 칸 · 고르기 칸 안에서는 그 칸 몫
  const keyRef = useRef((_: KeyboardEvent) => {});
  keyRef.current = (e) => {
    if (lock || ask || e.defaultPrevented) return;
    const t = e.target instanceof Element ? e.target : null;
    if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); step1(!e.shiftKey); }
    else if (mod && k === 'y') { e.preventDefault(); step1(false); }
    else if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && sel && itemOf(f, sel)) { e.preventDefault(); drop(sel); }
  };
  useEffect(() => { const h = (e: KeyboardEvent) => keyRef.current(e); addEventListener('keydown', h); return () => removeEventListener('keydown', h); }, []);
  const fv: MapFeatures = { zones: lay.zones ? f.zones : [], waypoints: lay.waypoints ? f.waypoints : [], connectors: lay.connectors ? f.connectors : [], edits: lay.edits ? f.edits : [] };   // 시뮬 물체는 Shapes 밖(아래 data-objects 점선)
  const vxs = (sg === 'zones' || sg === 'edits') && cur && lay[sg] && !lock && !pts.length ? pointsOf(cur) : null;   // 고른 구역 · 선의 꼭짓점 손잡이
  const at = (e: PointerEvent): P => fromScreen(svg.current!, v, e.clientX, e.clientY);
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || lock) return;
    const q = at(e), t = e.target as Element, del = t.closest('[data-del]')?.getAttribute('data-del');
    if (del) return drop(del);
    const vx = t.closest('[data-vertex]')?.getAttribute('data-vertex');
    if (vx) { const [vk, j] = vx.split(':'); drag.current = { key: vk, from: q, orig: f, vi: Number(j) }; svg.current!.setPointerCapture?.(e.pointerId); return; }
    const k = t.closest('[data-key]')?.getAttribute('data-key') ?? '';
    // 고르기 도구, 또는 사각형 구역 도구로 그려 둔 구역을 누름 = 고르고 끌어 옮기기(구역은 꼭짓점 모두 같이)
    if (tool === 'pick' || (zone && !dots && k.startsWith('zones.'))) {
      setSel(k); setBad(null); setMsg(null);
      if (k) { drag.current = { key: k, from: q, orig: f }; svg.current!.setPointerCapture?.(e.pointerId); }
      return;
    }
    if (!inside(v, q[0], q[1])) return setMsg({ text: '지도 범위 밖은 찍을 수 없습니다. 지도 그림 안을 누르세요.' });
    setMsg(null);
    if (zone && !dots) { rect.current = [e.clientX, e.clientY]; setBox([rect.current, rect.current]); svg.current!.setPointerCapture?.(e.pointerId); return; }
    if (tool === 'connector') {
      if (!others.length) return setMsg({ text: '같은 건물에 다른 층이 없어 연결점을 놓을 수 없습니다. 장소 고치기에서 층을 먼저 만드세요.' });
      const c = snapP(q); add('connectors', { id: newId(), kind: 'STAIRS', pair_floor_id: others[0].id, x: c[0], y: c[1], yaw: 0 });
    } else if (tool === 'object') {
      if (objs(f).length >= CAP.objects) return setMsg({ text: `시뮬 물체는 ${CAP.objects}개까지 둘 수 있습니다. 몇 개를 지우세요.` });
      const c = snapP(q); add('objects', { id: newId(), name: `물체 ${objs(f).length + 1}`, x: c[0], y: c[1], yaw: 0, ...BOX.first });
    } else if (tool === 'terrain') {
      // 팀장 12/06 23:26 「지형 추가 = 기존 맵 위에 실제 지형」: 고른 학습 지형을 지금 편집 중인 지도 위 누른 자리에 놓는다(시안 u7_5 「E3 경사 15°」 점선 발자국).
      // 저장은 이 판의 시뮬 물체(features.objects · 이름 = 지형 이름)로 — 짝 시뮬 월드에 같은 발자국 · 높이로 선다. 틈은 바닥을 파야 해 상자로 못 놓는다
      if (tk.h <= 0) return setMsg({ text: `${tk.name}은 바닥을 파는 지형이라 실측 지도 위에는 놓을 수 없습니다. 계단 · 경사 · 상자를 고르세요.` });
      if (objs(f).length >= CAP.objects) return setMsg({ text: `시뮬 물체 · 지형은 ${CAP.objects}개까지 둘 수 있습니다. 몇 개를 지우세요.` });
      const c = snapP(q), n = objs(f).filter((o) => terrainOf(o.name)?.kind === tk.kind).length + 1;
      add('objects', { id: newId(), name: `${tk.name} ${n}`, x: c[0], y: c[1], yaw: 0, sx: tk.L, sy: tk.W, h: Math.min(tk.h, BOX.h) });
    } else setPts([...pts, snapP(q)]);
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (rect.current) { if (!lock) setBox([rect.current, [e.clientX, e.clientY]]); return; }
    const d = drag.current;
    if (!d || lock) return;
    const q = at(e), dx = grid ? onGrid(q[0] - d.from[0], step) : q[0] - d.from[0], dy = grid ? onGrid(q[1] - d.from[1], step) : q[1] - d.from[1], [g, i] = split(d.key), x = d.orig[g]![i] as Item, sh = ([a, b]: P): P => [a + dx, b + dy];
    if (d.vi != null) {   // 꼭짓점 하나만(D15)
      const c = snapP(q), set = (l: P[]) => l.map((o, j) => (j === d.vi ? c : o));
      if (!inside(v, c[0], c[1])) return;
      const n: Item = 'polygon' in x ? { ...x, polygon: set(x.polygon as P[]) } : 'polyline' in x ? { ...x, polyline: set(x.polyline as P[]) } : x;
      put({ ...d.orig, [g]: (d.orig[g] as Item[]).map((o, k) => (k === i ? n : o)) }, !d.moved); d.moved = true; return;
    }
    if (!dx && !dy) return;
    const n: Item = 'polygon' in x ? { ...x, polygon: (x.polygon as P[]).map(sh) } : 'polyline' in x ? { ...x, polyline: (x.polyline as P[]).map(sh) } : { ...x, x: x.x + dx, y: x.y + dy };
    if (!pointsOf(n).every(([a, b]) => inside(v, a, b))) return;   // 범위 밖으로는 옮기지 않는다(마지막 자리에 둠)
    put({ ...d.orig, [g]: (d.orig[g] as Item[]).map((o, k) => (k === i ? n : o)) }, !d.moved); d.moved = true;
  };
  /** 화면 사각형(두 모서리) → 지도 좌표 네 꼭짓점. 화면 축 사각형이라 origin 이 돌아 있어도 보이는 그대로 */
  const corners = ([a, b]: [P, P]): P[] => ([[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]] as P[]).map(([x, y]) => snapP(fromScreen(svg.current!, v, x, y)));
  const end = (e: PointerEvent<SVGSVGElement>) => {
    drag.current = null;
    const a = rect.current;
    rect.current = null; setBox(null);
    if (!a || lock || e.type !== 'pointerup' || Math.abs(e.clientX - a[0]) < MIN_BOX || Math.abs(e.clientY - a[1]) < MIN_BOX) return;   // 취소·작은 끌기는 무시
    const c = corners([a, [e.clientX, e.clientY]]);
    if (!c.every(([x, y]) => inside(v, x, y))) return setMsg({ text: '사각형이 지도 범위 밖으로 나갔습니다. 지도 그림 안에서 끌어 그리세요.' });
    addZone(c);
  };

  /** 구역 하나 더하기 — 그 하나를 바로 검사해 걸리면 더하지 않고 알린다(더하면 true) */
  const addZone = (polygon: P[]) => {
    const t = tool as MapZone['type'], z: MapZone = { id: newId(), type: t, name: `${ZONE[t].text} ${f.zones.filter((x) => x.type === t).length + 1}`, polygon, ...(t === 'SLOW' && { max_speed_mps: SPEED.dflt }) };
    const b = check({ ...EMPTY, zones: [z] }, v);
    if (b) { setMsg({ text: b.text }); return false; }
    add('zones', z);
    return true;
  };

  /** 그리던 구역·선 마치기 — 그 하나를 바로 검사해 걸리면 점을 그대로 두고 알린다 */
  const finish = () => {
    if (lock) return;
    if (zone) {
      if (pts.length < 3) return setMsg({ text: '점을 3개 이상 찍어야 구역을 닫을 수 있습니다.' });
      if (!addZone(pts)) return;
    } else if (line) {
      const x: MapEdit = { id: newId(), op: tool as MapEdit['op'], polyline: pts, width };
      const b = check({ ...EMPTY, edits: [x] }, v);
      if (b) return setMsg({ text: b.text });
      add('edits', x);
    }
    setPts([]);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (lock || mine(kept.job) || !v.upload_id) return;   // 다른 층·기준 판의 옛 요청은 막지 않음(새 요청이 그 자리를 차지)
    if (pts.length) return setMsg({ text: '그리던 구역·선을 먼저 닫거나 지우세요.' });
    if (!dirty && !tidy) return setMsg({ text: '바꾼 것이 없습니다. 도구로 지도를 고친 뒤 저장하세요.' });
    const b = check(f, v, others.map((x) => x.id));
    if (b) return toBad(b);
    // 「바꾼 이유」 칸은 시안 u7_5 에 없는 옛 칸이라 뺌(팀장 12/06 16:11 「지도 편집 예전 잔재」). 버전 기록의 이유는 바뀐 것으로 채운다
    const why = reason.trim() ? reasonBad(reason, '바꾼 이유') : null;
    if (why) return setMsg({ text: why });
    // 겹침은 이번 편집으로 새로 생기거나 모양·종류가 바뀐 접근 금지 구역만 묻는다 — 벽·지점·연결점·감속 값만 바꾼 저장은 그대로 저장(원래 있던 구역의 겹침으로 막지 않는다)
    const was = new Set(v.features.zones.filter((z) => z.type === 'NO_GO').map((z) => JSON.stringify(z.polygon)));
    const fresh = new Set(f.zones.filter((z) => z.type === 'NO_GO' && !was.has(JSON.stringify(z.polygon))).map((z) => z.id));
    if (!fresh.size) return send();
    // 저장 직전: 그 구역과 동선이 겹치는 시나리오가 있으면 묻는다. 검사를 못 해도 저장은 막지 않는다 — 알리고 고르게
    setChecking(true); setMsg(null); setOver(null);
    api.zoneOverlaps(p.floor.id, clean(f), cancel).then((r) => { if (!Array.isArray(r?.scenarios)) throw new ApiFail(0, 'BAD_BODY', '');
      return r.scenarios.map((x) => ({ ...x, hits: (x.hits ?? []).filter((h) => fresh.has(h.zone_id)) })).filter((x) => x.hits.length); })
      .then((l) => { if (!alive.current) return; setChecking(false); if (l.length) setOver({ list: l }); else send(); },
        (e: ApiFail) => { if (!alive.current || e.code === 'CANCELED') return; setChecking(false); setOver({ list: null }); });
  };
  /** 보내기(저장) — 보낸 뒤엔 편집이 잠겨 있어 보낸 내용 그대로. go = 저장한 뒤 열 시나리오(겹침 물음 «예») */
  const send = (go?: string) => {
    setBusy(true); setMsg(null); setBad(null); setStale(false); setOver(null);
    const j: Job = { floor: p.floor.id, base: v.id, go, wait: Promise.resolve() };
    const image = tidy ? api.upload(tidy.blob, 'image/png', undefined, cancel).then((u) => api.derivedUpload(v.id, u.upload_id, cancel)).then((u) => u.upload_id) : Promise.resolve(v.upload_id!);
    j.wait = image.then((id) => api.saveVersion(p.floor.id, { base_version_id: v.id, image: id, features: clean(f), reason: reason.trim() || autoReason(f, v, tidy?.removed ?? 0) }, cancel)).then(shape(isVersion))   // 빈·어긋난 201 = 저장 불확실(status 0)
      .then((x) => { j.done = { ok: x }; }, (y) => { j.done = { fail: y as ApiFail }; });
    kept.job = j;
    follow(j);
  };

  const hint = zone && !dots ? '지도에서 누른 채 끌면 사각형 구역이 생깁니다. 연달아 여러 개 그릴 수 있고, 그린 구역을 누르고 끌면 옮깁니다. 다른 모양은 점으로 그리기를 누르세요.'
    : zone ? `점 ${pts.length}개. 지도를 눌러 구역 둘레를 차례로 찍고, 3개 이상이면 닫기를 누르세요.`
    : line ? `점 ${pts.length}개. 지도를 눌러 선을 찍고, 2개 이상이면 끝내기를 누르세요.`
    : tool === 'terrain' && tk.h <= 0 ? `${tk.name}은 바닥을 파는 지형이라 실측 지도 위에는 놓을 수 없습니다. 계단 · 경사 · 상자를 고르세요.`
    : tool === 'terrain' ? `지도를 누르면 그 자리에 ${tk.name}(${m1(tk.L)} × ${m1(tk.W)} m)을 놓습니다. 끌어서 옮기고 오른쪽 칸에서 돌림을 고치세요. 실측 지도 그림은 그대로입니다.`
    : tool === 'object' ? '지도를 누르면 시뮬에만 있는 상자를 놓습니다. 오른쪽 칸에서 가로 · 세로 · 높이 · 돌림을 고치고, 끌어서 옮기세요. 실측 지도 그림은 그대로입니다.'
    : tool === 'connector' ? (others.length ? '지도를 누르면 계단·엘리베이터 연결점을 놓습니다. 놓은 뒤 짝 층을 고르세요.' : '같은 건물에 다른 층이 없어 연결점을 놓을 수 없습니다. 장소 고치기에서 층을 먼저 만드세요.')
    : '요소를 눌러 고르고, 끌어서 옮기세요(구역은 통째로). 고른 구역은 오른쪽 위 X 로 지웁니다.';
  // 지도 왼쪽 아래 한 줄(긴 설명은 ⓘ 툴팁 — Hint)
  const short = zone && !dots ? '끌어서 사각형 구역 그리기' : zone ? `점 ${pts.length}개 · 3개 이상이면 닫기` : line ? `점 ${pts.length}개 · 2개 이상이면 끝내기`
    : tool === 'terrain' ? (tk.h > 0 ? `지도를 누르면 ${tk.name}을 놓습니다` : `${tk.name}은 실측 지도 위에 놓을 수 없습니다`) : tool === 'object' || sg === 'objects' ? '점선은 시뮬에만 있는 것 · 실측 점은 그대로 둡니다' : tool === 'connector' ? (others.length ? '지도를 누르면 연결점을 놓습니다' : '다른 층이 없어 연결점을 놓을 수 없습니다') : '끌어서 옮기기 · 빨간 X 로 지우기';
  const color = zone ? fillOf(f.zones.length) : line ? EDIT[tool as 'WALL'].color : 'var(--accent)';
  const num = (s: string) => (s.trim() === '' ? NaN : Number(s));
  const keys = featKeys(f), badKey = bad ? keyOf(bad.path) : '';
  // 편집 시작 판과 다른 요소(«새로» 표시) + 지운 요소 = 단추 줄 «바뀐 요소 N»(MAP-TAB-MERGE ⑤ — 화면 계산, 저장 안 함)
  const was = useMemo(() => new Set(featKeys(v.features).map((k) => canon(itemOf(v.features, k)))), [v]);
  const now = new Set(keys.map((k) => canon(itemOf(f, k)))), fresh = (k: string) => !was.has(canon(itemOf(f, k)));
  const changed = keys.filter(fresh).length + [...was].filter((x) => !now.has(x)).length;
  const out = () => (unsaved ? setAsk({ text: '편집한 내용을 버리고 보기로 나갈까요?', yes: '버리고 나가기', go: () => { leaving.ask = null; left.current = true; quit(); } }) : quit());
  const back = undo && undo.after === f && !lock ? undo : null;
  const zx = (sg === 'zones' || sg === 'objects') && cur && !lock ? (sg === 'zones' ? (cur as MapZone).polygon as P[] : boxCorners(cur as MapSimObject)).map(([x, y]) => toPixel(v, x, y)) : null;   // 고른 구역의 X 자리 = 그림 오른쪽 위 모서리
  const note = <Note m={msg} />;

  // 시안 u7_5: 왼쪽 「학습 지형」 고른 것 · 오른쪽 크기 칸(고른 지도 요소가 있으면 그 요소 크기, 없으면 고른 학습 지형의 처음 크기). 값은 요소 좌표 · 편집기 처음 값에서만
  const tkv: [string, string][] = [['크기', `${m1(tk.L)} × ${m1(tk.W)} m`], [tk.h < 0 ? '깊이' : '높이', `${m1(Math.abs(tk.h))} m`],
    ...(tk.it.kind === 'ramp' ? [['기울기', `${deg(Math.atan2(tk.it.h, tk.it.length))}°`] as [string, string]] : tk.it.kind === 'stairs' ? [['단', `${tk.it.steps} 단 · 단 높이 ${tk.it.rise} m`] as [string, string]] : [])];
  const size: { name: string; cells: [string, string][] } = (() => {
    if (!cur) return { name: tk.name, cells: [[m1(tk.L), '가로 m'], [m1(tk.W), '세로 m'], [m1(Math.abs(tk.h)), tk.h < 0 ? '깊이 m' : '높이 m'], ['0°', '돌림']] };
    const ps = pointsOf(cur), xs = ps.map((q) => q[0]), ys = ps.map((q) => q[1]), name = featName(f, sel) || label(f, sel).replace(/: $/, '');
    if (sg === 'zones') return { name, cells: [[m1(Math.max(...xs) - Math.min(...xs)), '가로 m'], [m1(Math.max(...ys) - Math.min(...ys)), '세로 m'], [m1(areaOf(ps)), '넓이 m²']] };
    if (sg === 'edits') return { name, cells: [[m1(lenOf(ps)), '길이 m'], [m1((cur as MapEdit).width), '굵기 m']] };
    if (sg === 'objects') { const o = cur as MapSimObject; return { name, cells: [[m1(o.sx), '가로 m'], [m1(o.sy), '세로 m'], [m1(o.h), '높이 m'], [`${deg(o.yaw)}°`, '돌림']] }; }
    const w = cur as MapWaypoint;
    return { name, cells: [[m1(w.x), 'X m'], [m1(w.y), 'Y m'], ...(sg === 'waypoints' && Number.isFinite(w.yaw) ? [[`${deg(w.yaw)}°`, '방향'] as [string, string]] : [])] };
  })();
  // 점 정리: 판 그림을 받아 떠 있는 점(작은 벽 덩어리 · 둘레가 모두 빈 곳)을 둘레 색으로 채운 PNG. 없으면 한 줄로 알림
  const tidyUp = async () => {
    if (tidy || tidying) return;
    setTidying(true); setMsg(null);
    try {
      const got = await fetch(api.imageUrl(v.id), { credentials: 'include', signal: cancel });
      if (!got.ok) throw new Error(String(got.status));
      const bmp = await createImageBitmap(await got.blob()), c = document.createElement('canvas');
      c.width = v.width; c.height = v.height;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, v.width, v.height), removed = cleanStrays(d.data, v.width, v.height);
      if (!alive.current) return;
      if (!removed) { setMsg({ text: '빈 곳에 떠 있는 점이 없습니다. 지도는 그대로입니다.' }); return; }
      g.putImageData(d, 0, 0);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
      if (!blob) throw new Error('png');
      if (alive.current) setTidy({ blob, url: URL.createObjectURL(blob), removed });
    } catch {
      if (alive.current) setMsg({ text: '지도 그림을 받지 못해 점 정리를 하지 못했습니다. 다시 누르세요.' });
    } finally { if (alive.current) setTidying(false); }
  };
  const ic = (d: string, w = 17) => <svg className="ic" aria-hidden="true" viewBox="0 0 24 24" style={{ width: `${w}px`, height: `${w}px` }} dangerouslySetInnerHTML={{ __html: d }} />;
  const nNoGo = f.zones.filter((z) => z.type === 'NO_GO').length, nSlow = f.zones.filter((z) => z.type === 'SLOW').length;
  // 시안 u7_5_edit: 머리줄 = ‹ · 층 이름 · 편집 중 · 2D/3D · 취소 · 새 버전으로 저장(옛 «지도 저장» 창 없음). 지형 추가는 시뮬 지형 편집기를 연다
  return <div className={`proto${document.documentElement.dataset.theme === 'light' ? ' light' : ''} u7`} aria-label="지도 편집 화면" data-u7="u7_5_edit">
    <div className="pane side"><span className="ttl">지형 추가</span>
      <p className="mu2" style={{ fontSize: '12.5px', margin: '8px 4px 0', lineHeight: '1.5' }}>학습 지형을 골라 이 지도 위 원하는 자리를 누르면 놓입니다.</p>
      <div className="h3">학습 지형</div>
      <div role="radiogroup" aria-label="학습 지형" data-u7-terrains>{TERRAIN_KINDS.map((t) =>
        <button key={t.kind} type="button" role="radio" aria-checked={t.kind === tk.kind} className={`lay u7-tk${t.kind === tk.kind ? ' on' : ''}`} disabled={lock} data-terrain={t.kind} onClick={() => { setTk(t); if (tool !== 'terrain') pick('terrain'); }}>
          <svg className="ic" aria-hidden="true" viewBox="0 0 24 24" style={{ width: '17px', height: '17px' }}>{t.icon}</svg>{t.name}
          <span className="mu2" style={{ marginLeft: 'auto', fontSize: '12.5px' }}>{m1(t.L)} × {m1(t.W)} m</span></button>)}</div>
      <div className="h3" style={{ marginTop: '22px' }}>고른 것 · {tk.name}</div>
      <div className="kv" data-terrain-pick>{tkv.map(([k, x]) => <Fragment key={k}><span>{k}</span><b>{x}</b></Fragment>)}</div>
      <div className="h3" style={{ marginTop: '22px' }}>이번 편집</div>
      <div className="esum" data-edit-sum>
        <div className="row" style={{ gap: '8px' }} data-changed><i className="sw2 e-new" />바뀐 요소 {changed}</div>
        <div className="row" style={{ gap: '8px' }}><i className="sw2 e-nogo" />{tool === 'NO_GO' ? '금지 구역 그리는 중' : `금지 구역 ${nNoGo} · 감속 구역 ${nSlow}`}</div>
        <div className="row" style={{ gap: '8px' }}><i className="sw2 e-line" />벽 · 지우개 선 {f.edits.length}</div>
        {objs(f).length > 0 && <div className="row" style={{ gap: '8px' }} data-edit-objects={objs(f).length}><i className="sw2 e-line" style={{ background: 'none', border: '1.5px dashed var(--accent)' }} />{tool === 'object' ? '시뮬 물체 놓는 중' : (() => { const nt = objs(f).filter((o) => terrainOf(o.name)).length; return nt ? `학습 지형 ${nt} · 시뮬 물체 ${objs(f).length - nt}` : `시뮬 물체 ${objs(f).length}`; })()}</div>}
        {tool === 'terrain' && <div className="row" style={{ gap: '8px' }} data-terrain-placing><i className="sw2 e-new" />{tk.h > 0 ? `${tk.name} 놓는 중 · 지도를 누르세요` : `${tk.name}은 지도 위에 놓을 수 없음`}</div>}
        {tidy && <div className="row" style={{ gap: '8px' }} data-tidy={tidy.removed}><i className="sw2 e-line" />{`다듬기 · 떠 있는 점 ${tidy.removed.toLocaleString('ko-KR')} 지움`}
          <button type="button" className="mx-x" aria-label="점 정리 되돌리기" title="되돌리기" disabled={lock} onClick={() => setTidy(null)} style={{ marginLeft: 'auto' }}>✕</button></div>}</div>
      {/* 왼쪽 「겹」 켜고 끄기는 시안 u7_5 에 없는 옛 칸이라 뺌(팀장 12/06 16:11). 겹은 늘 다 보임 */}
      <div style={{ position: 'absolute', left: '20px', right: '20px', bottom: '20px', fontSize: '12.5px', lineHeight: '1.55', color: 'var(--mu2)' }}>저장하면 새 버전이 생깁니다. 임무 탭 모의 실행에서 이 버전을 고르면, 실제 로봇에 보내기 전에 시뮬로 먼저 걸어 봅니다.</div>
    </div>
    <div className="head">
      <span className="g dk" style={{ position: 'relative', width: '44px', height: '44px', borderRadius: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center' }} role="button" tabIndex={0} aria-label="보기로" data-u7-back onClick={() => lock || out()}>{ic('<path d="m15 18-6-6 6-6"/>', 20)}</span>
      <span className="ttl" style={{ fontSize: '26px' }}>{mapName(p.building.name, lang)} · {mapName(p.floor.name, lang)}</span>
      <span className="tag w" style={{ height: '30px', fontSize: '13px' }} data-editing>{unsaved ? '편집 중 · 저장 안 됨' : '편집 중'}</span>
      {/* 머리줄 오른쪽(팀장 12/03 22:27 그림 15 · 22:30 256): 2D · 3D 보기는 보기 화면과 같은 자리 · 보기의 «편집» 자리 = «새 버전으로 저장»(같은 폭).
          그 왼쪽에 취소. 바꾼 이유 칸은 시안 u7_5 에 없어 뺌(팀장 12/06 16:11 예전 잔재) */}
      <form className="row" style={{ gap: '12px', marginLeft: 'auto' }} onSubmit={save} noValidate aria-label="지도 저장">
        <div className="btns" style={{ height: '46px', width: '110px', fontSize: '14px' }} role="button" tabIndex={0} aria-disabled={lock || undefined} data-edit-cancel onClick={() => lock || out()}
          onKeyDown={(e) => { if (!lock && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); out(); } }}>취소</div>
      <div className="seg2" role="group" aria-label="2D·3D" data-dim-seg><button type="button" className={see3 ? '' : 'on'} aria-pressed={!see3} data-model-toggle="2D" onClick={() => setSee3(false)}>2D 보기</button>
        <button type="button" className={see3 ? 'on' : ''} aria-pressed={see3} data-model-toggle="3D" disabled={!view3} title={view3 ? '3D 는 보기만 · 편집 도구를 고르면 2D 로 돌아갑니다' : '이 층은 3D 모형이 없습니다'}
          style={view3 ? undefined : { opacity: 0.5, cursor: 'default' }} onClick={() => view3 && setSee3(true)}>3D 보기</button></div>
      {extra && <span aria-hidden="true" data-edit-extra style={{ visibility: 'hidden', display: 'contents' }}>{extra}</span>}
      <button type="submit" className="btnp" style={{ height: '46px', width: SAVE_W, padding: 0, fontSize: '14.5px', border: 0, flex: 'none' }} disabled={lock || !v.upload_id} hidden={!!over}
        title={v.upload_id ? undefined : '이 지도는 아직 편집 저장을 지원하지 않습니다'} data-edit-save>{next ? `v${next} 로 저장` : '새 버전으로 저장'}</button>
      </form>
    </div>
    {(over || checking || busy || (saving && msg) || stale) && <div className="pane u7-meta-solid" style={{ right: '24px', top: '160px', width: '420px', padding: '16px 18px', zIndex: 8, display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '13px' }} aria-label="저장 확인" data-save-pane>
      {over && (over.list ? <div className="fh-form" role="group" aria-label="겹침 확인" data-overlap>
          <p className="fh-msg" role="alert">시나리오 동선과 겹칩니다. 시나리오를 수정하시겠습니까?</p>
          <ul className="fh-list" aria-label="겹치는 시나리오">{over.list.map((x) => <li key={x.scenario_id} className="lbl">{overlapText(x)}</li>)}</ul>
          <p className="lv-note">{`예 = 지도를 저장하고 ${over.list[0].scenario_name} 편집으로 갑니다${over.list.length > 1 ? '. 나머지는 시나리오 목록에 수정 필요라고 표시됩니다' : ''}. 아니요 = 저장하지 않고 지도 편집을 이어 갑니다.`}</p>
          <div className="fh-row"><button type="button" className="btn pri" data-overlap-yes onClick={() => send(over.list![0].scenario_id)}>예</button>
            <button type="button" className="btn" data-overlap-no onClick={() => { setOver(null); setSaving(false); }}>아니요</button></div></div>
        : <div className="fh-form" role="group" aria-label="겹침 확인" data-overlap="fail">
          <p className="fh-msg" role="alert">겹침을 확인하지 못했습니다. 시나리오 동선과 겹치는지 모르는 채로 저장할까요?</p>
          <div className="fh-row"><button type="button" className="btn pri" data-overlap-yes onClick={() => send()}>그래도 저장</button>
            <button type="button" className="btn" data-overlap-no onClick={() => { setOver(null); setSaving(false); }}>계속 편집</button></div></div>)}
      {checking && <p className="lv-note" role="status">시나리오 동선과 겹치는지 확인하는 중</p>}
      {stale && !over && <div className="fh-row"><button type="button" className="btn" onClick={() => setAsk({ text: '새로 불러오면 지금 편집 내용을 잃습니다. 새로 불러올까요?', yes: '새로 불러오기', go: () => { leaving.ask = null; left.current = true; quit(); recheck(); } })}>새로 불러오기</button></div>}
      {busy && <p className="lv-note" role="status">저장하는 중</p>}
      {saving && note}
    </div>}
    {/* 시안 u7_5 오른쪽 크기 칸(.rcol 120 px · 지도 칸은 .nr) */}
    <div className="pane u7-size" aria-label="크기" data-u7-size><span className="u7-size-name" title={size.name}>{size.name}</span>
      {size.cells.map(([x, k]) => <div key={k} className="u7-size-card" data-size-card={k}>{x}<small>{k}</small></div>)}</div>
    <div className="view nr" style={{ overflow: 'hidden' }}>
    {/* 저장 중엔 편집 입력을 모두 막는다(요청 뒤 바꾼 것이 201 뒤 사라지지 않게) — STOP 은 App 머리줄이라 그대로 */}
    <fieldset disabled={lock} style={{ display: 'contents' }}>
    <div className="mx-body" aria-label="지도 편집">
      <div className="mx-map">
        {see3 && view3 && <div data-edit-3d style={{ position: 'absolute', inset: 0, zIndex: 3, display: 'flex', flexDirection: 'column', background: 'var(--panel, #0E1013)' }}>{view3(objs(f))}</div>}
        <MapFrame ref={svg} {...fit} photo={v} edit noZoom at={{ left: 20, bottom: 20, alignItems: 'flex-start' }} role="img" aria-label="편집 중인 지도" data-map data-edit onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
          style={{ display: 'block', width: '100%', height: '100%', userSelect: 'none', WebkitUserSelect: 'none', cursor: tool === 'pick' ? 'default' : 'crosshair' }}>
          {lay.terrain && <MapImage key={imgN} id={v.id} src={tidy?.url} width={v.width} height={v.height} data-edit-base onLoad={() => setImg('ok')} onError={() => setImg('bad')} />}
          {grid && <Grid v={v} step={step} />}
          <Shapes v={v} f={fv} sel={sel} bad={bad ? keyOf(bad.path) : undefined} />
          {lay.zones && <NoGoMarks v={v} zones={fv.zones} r={r} />}
          {/* 23 시뮬 물체 = 점선 상자(시뮬에만 있음 · 실측 그림 그대로) */}
          {lay.objects && <g data-objects>{objs(f).map((o, i) => { const k = `objects.${i}`, on = sel === k || badKey === k;
            const cs = boxCorners(o).map(([x, y]) => toPixel(v, x, y)), t = terrainOf(o.name);
            // 학습 지형은 시안 u7_5 「E3 경사 15°」 처럼 긴 쪽을 가로지르는 칸 줄(계단 = 단 수 · 경사 = 6 줄) + 위 이름표
            // 칸 줄 = 3D · 시뮬과 같은 꼴(mapbase terrainCuts): 계단 = 오르는 단 · 위 평판 · 내리는 단 경계, 경사 = 오르막 · 평판 · 내리막
            const cuts = t?.kind === 'stairs' || t?.kind === 'ramp' ? terrainCuts(t.kind, o.sx, o.h) : [];   // 시뮬은 늘 몸 x(sx) 쪽으로 오르내림(좌우 같음)
            const at = (a: P, b: P, u: number): P => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
            const [a0, a1, a2, a3] = cs as [P, P, P, P], top = cs.reduce((m, q) => (q[1] < m[1] ? q : m), cs[0]);
            return <g key={o.id} data-terrain-obj={t?.kind}>
              <polygon data-key={k} data-object={o.name} points={cs.map((q) => q.join(',')).join(' ')}
                style={{ fill: 'var(--accent)', fillOpacity: on ? 0.22 : 0.08, stroke: badKey === k ? 'var(--bad)' : 'var(--accent)', strokeWidth: on ? 2.5 : 1.8, strokeDasharray: '6 4', cursor: tool === 'pick' ? 'move' : undefined }} vectorEffect="non-scaling-stroke"><title>{`${o.name} · ${t ? '학습 지형 · 시뮬에만 있음' : '시뮬에만 있는 물체'}`}</title></polygon>
              {cuts.length > 0 && <g style={{ pointerEvents: 'none' }}>{cuts.map((u, j) => { const [p, q] = [at(a0, a1, u), at(a3, a2, u)];
                return <line key={j} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} style={{ stroke: 'var(--accent)', strokeWidth: 1, opacity: 0.7 }} vectorEffect="non-scaling-stroke" />; })}</g>}
              {t && <text x={top[0]} y={top[1] - r * 0.6} style={{ fill: 'var(--accent)', fontSize: r * 1.5, fontWeight: 700, pointerEvents: 'none', paintOrder: 'stroke', stroke: 'var(--paper)', strokeWidth: r * 0.3 }} data-terrain-label>{o.name}</text>}
            </g>; })}</g>}
          {vxs && <g data-vertices>{vxs.map(([x, y], j) => { const [a, b] = toPixel(v, x, y); return <circle key={j} data-vertex={`${sel}:${j}`} cx={a} cy={b} r={r * 0.55} style={{ fill: 'var(--paper)', stroke: 'var(--accent)', strokeWidth: 2, cursor: 'move' }} vectorEffect="non-scaling-stroke"><title>꼭짓점 끌기</title></circle>; })}</g>}
          {pts.length > 0 && <g data-drawing>
            <polyline points={pts.map(([x, y]) => toPixel(v, x, y).join(',')).join(' ')} style={{ fill: 'none', stroke: color, strokeWidth: 2, strokeDasharray: '4 3' }} vectorEffect="non-scaling-stroke" />
            {pts.map(([x, y], k) => { const [a, b] = toPixel(v, x, y); return <circle key={k} cx={a} cy={b} r={r * 0.6} style={{ fill: color }} />; })}
          </g>}
          {zx && <DelX at={[Math.max(...zx.map((q) => q[0])), Math.min(...zx.map((q) => q[1]))]} r={r * 1.2} k={sel} label={`${label(f, sel).replace(/: $/, '')} 지우기`} />}
          {box && <polygon data-box points={corners(box).map(([x, y]) => toPixel(v, x, y).join(',')).join(' ')} style={{ fill: color, fillOpacity: 0.2, stroke: color, strokeWidth: 2, strokeDasharray: '4 3', pointerEvents: 'none' }} vectorEffect="non-scaling-stroke" />}
        </MapFrame>
        {/* 지도 위 알림 띠(생길 때만): 확인 · 저장 못 함 · 안내 · 그리기 띠(구역·선 도구일 때만) · 지운 뒤 되돌리기 */}
        <div className="mx-over">
          {ask && <div className="fh-row" role="group" aria-label="확인" ref={(e) => e?.scrollIntoView?.({ block: 'nearest' })}><span>{ask.text}</span>
            <button type="button" className="btn pri" onClick={() => { const a = ask; setAsk(null); a.go(); }}>{ask.yes}</button>
            <button type="button" className="btn" onClick={() => setAsk(null)}>계속 편집</button></div>}
          {!v.upload_id && <p className="fh-msg" role="alert">이 지도는 아직 편집 저장을 지원하지 않습니다. 도구는 써 볼 수 있지만 저장할 수는 없습니다.</p>}
          {!saving && msg && note}
          {lay.terrain && img === 'wait' && <p className="lv-note" role="status" data-base-wait>지도 그림을 불러오는 중</p>}
          {lay.terrain && img === 'bad' && <div className="fh-row" data-base-bad><p className="fh-msg" role="alert" style={{ border: 0, padding: 0 }}>지도 그림을 불러오지 못했습니다. 네트워크를 확인한 뒤 다시 불러오세요.</p>
            <button type="button" className="btn" onClick={() => { setImg('wait'); setImgN(imgN + 1); }}>다시 불러오기</button></div>}
          {(zone || line) && <div className="fh-row" role="group" aria-label="그리기">
            {zone && <button type="button" className="btn" aria-pressed={dots} disabled={lock} onClick={() => dotMode(!dots)}>점으로 그리기</button>}
            {(line || dots) && <>
              <button type="button" className="btn" disabled={lock || !pts.length} onClick={finish}>{zone ? '닫기' : '끝내기'}</button>
              <button type="button" className="btn" disabled={lock || !pts.length} onClick={() => setPts(pts.slice(0, -1))}>되돌리기</button>
              <button type="button" className="btn" disabled={lock || !pts.length} onClick={() => setPts([])}>지우기</button>
            </>}
            {pts.length >= 2 && <span className="lbl" data-measure>{measure(pts, zone)}</span>}
            {line && <label className="fh-row"><span>굵기(m)</span><input className="inp" type="number" min={0.01} max={100} step={0.05} style={{ width: 96 }} value={Number.isFinite(width) ? width : ''} onChange={(e) => lock || setWidth(num(e.target.value))} /></label>}
          </div>}
          {grid && <p className="lv-note" data-grid-step>{`격자 ${step} m`}</p>}
          {back && <div className="fh-row" role="status" data-undo><span>{back.text}</span>
            <button type="button" className="btn" onClick={() => step1(true)}>되돌리기</button></div>}
        </div>
        <Hint text={short} more={hint} />
      </div>
      {/* 오른쪽 작업 창: 아무것도 안 고르면 요소 목록, 고르면 그 요소 속성(필수 몇 개 + «더 보기») — «‹» 로 목록 */}
      <Pane open={open} setOpen={setOpen} bar={`요소 ${keys.length}`} label="요소 창" pick={picker?.(keys.length)} name={name}
        head={cur ? <><button type="button" className="btn" aria-label="요소 목록으로" title="목록으로" onClick={() => setSel('')}>‹</button>
          <span className="fh-grow"><Glyph f={f} k={sel} /><span className="mx-cut">{featName(f, sel)}</span><span className="mx-tag">{featSub(f, sel, p.building.floors)}</span></span></>
          : picker ? undefined /* 머리 「지도 요소 N」(picker) 이 있으면 「요소 N」 줄은 뺌(같은 수 두 번 · mai 05:11) */ : <span className="fh-grow">요소 {keys.length}</span>}>
        {bad && <p className="fh-msg mx-in" role="alert" tabIndex={-1} data-bad>{label(f, keyOf(bad.path))}{bad.text}</p>}
        {cur ? <div className="fh-form mx-in" role="group" aria-label="고른 요소">
          <b className="mx-sr">{label(f, sel).replace(/: $/, '')}</b>
          {(sg === 'zones' || sg === 'edits') && <p className="lbl" data-measure>{measure(pointsOf(cur), sg === 'zones')}</p>}
          {sg === 'zones' && <>
            <label className="fh-field"><span>이름</span><input className="inp" maxLength={128} value={(cur as MapZone).name} onChange={(e) => swap('zones', si, { ...(cur as MapZone), name: e.target.value })} /></label>
            {/* 펼침은 우리 Pick(브라우저 기본 select 아님 · 팀장 02:43 8 번) */}
            <div className="fh-field"><span>종류</span><Pick label="종류" value={(cur as MapZone).type} items={[{ value: 'NO_GO', label: '접근 금지' }, { value: 'SLOW', label: '감속' }]}
              onChange={(v) => { const { max_speed_mps: _, ...z } = cur as MapZone, t = v as MapZone['type'];
                swap('zones', si, { ...z, type: t, ...(t === 'SLOW' && { max_speed_mps: SPEED.dflt }) }); }} /></div>
            {/* 감속 구역만: 비우면 «값 없음»(옛 구역 그대로 저장 가능). 접근 금지 구역에는 칸이 없다 */}
            {(cur as MapZone).type === 'SLOW' && <label className="fh-field"><span>최고 속도(m/s)</span>
              <input className="inp" type="number" min={SPEED.min} max={SPEED.max} step={0.1} inputMode="decimal" placeholder="한도 안 둠" data-zone-speed aria-invalid={bad?.path.endsWith('.max_speed_mps') || undefined}
                value={(cur as MapZone).max_speed_mps == null || Number.isNaN((cur as MapZone).max_speed_mps) ? '' : (cur as MapZone).max_speed_mps!}
                onChange={(e) => swap('zones', si, { ...(cur as MapZone), max_speed_mps: e.target.value.trim() === '' ? null : Number(e.target.value) })} />
              <span className="lbl">{SPEED.min}~{SPEED.max} m/s · 비우면 한도 안 둠</span></label>}
          </>}
          {sg === 'waypoints' && <>
            <label className="fh-field"><span>이름</span><input className="inp" maxLength={128} value={(cur as MapWaypoint).name} onChange={(e) => swap('waypoints', si, { ...(cur as MapWaypoint), name: e.target.value })} /></label>
            <label className="fh-field"><span>방향(도, 오른쪽 = 0, 반시계 +)</span><input className="inp" type="number" step={15} value={Number.isFinite((cur as MapWaypoint).yaw) ? deg((cur as MapWaypoint).yaw) : ''}
              onChange={(e) => swap('waypoints', si, { ...(cur as MapWaypoint), yaw: rad(num(e.target.value)) })} /></label>
          </>}
          {sg === 'connectors' && (() => { const c = cur as MapConnector;
            return <>
              <div className="fh-field"><span>종류</span><Pick label="종류" value={c.kind} items={[{ value: 'STAIRS', label: '계단' }, { value: 'ELEVATOR', label: '엘리베이터' }]}
                onChange={(v) => swap('connectors', si, { ...c, kind: v as MapConnector['kind'] })} /></div>
              <div className="fh-field"><span>짝 층(같은 건물)</span><Pick label="짝 층(같은 건물)" value={c.pair_floor_id} items={others.map((o) => ({ value: o.id, label: o.name }))}
                onChange={(v) => swap('connectors', si, { ...c, pair_floor_id: v, id: newId() })} /></div>
            </>; })()}
          {sg === 'objects' && (() => { const o = cur as MapSimObject, set = (x: Partial<MapSimObject>) => swap('objects', si, { ...o, ...x });
            return <>
              <label className="fh-field"><span>이름</span><input className="inp" maxLength={BOX.name} value={o.name} onChange={(e) => set({ name: e.target.value })} /></label>
              {([['sx', '가로(m)', BOX.side], ['sy', '세로(m)', BOX.side], ['h', '높이(m)', BOX.h]] as const).map(([k, t, top]) =>
                <label key={k} className="fh-field"><span>{t}</span><input className="inp" type="number" min={0.1} max={top} step={0.1} inputMode="decimal" data-object-size={k}
                  value={Number.isFinite(o[k]) ? o[k] : ''} onChange={(e) => set({ [k]: num(e.target.value) })} /></label>)}
              <label className="fh-field"><span>돌림(도, 반시계 +)</span><input className="inp" type="number" step={15} data-object-size="yaw" value={Number.isFinite(o.yaw) ? deg(o.yaw) : ''}
                onChange={(e) => set({ yaw: rad(num(e.target.value)) })} /></label>
              <p className="lbl">점선은 시뮬에만 있는 것 · 실측 점은 그대로 둡니다</p>
            </>; })()}
          {sg === 'edits' && <label className="fh-field"><span>굵기(m)</span><input className="inp" type="number" min={0.01} max={100} step={0.05} value={Number.isFinite((cur as MapEdit).width) ? (cur as MapEdit).width : ''}
            onChange={(e) => swap('edits', si, { ...(cur as MapEdit), width: num(e.target.value) })} /></label>}
            {sg === 'connectors' && (() => { const c = cur as MapConnector, cands = (pairs[c.pair_floor_id] ?? []).filter((k) => k.id === c.id || !f.connectors.some((o) => o.id === k.id));
              return <div className="fh-field"><span>짝 연결점</span><Pick label="짝 연결점" value={cands.some((k) => k.id === c.id) ? c.id : ''}
                items={[{ value: '', label: '새 연결점(짝 층에도 같은 짝을 놓아야 이어짐)' }, ...cands.map((k) => ({ value: k.id, label: `짝 층의 ${KIND[k.kind] ?? ''} 연결점 (${k.x.toFixed(1)}, ${k.y.toFixed(1)})` }))]}
                onChange={(v) => { const k = cands.find((x) => x.id === v); swap('connectors', si, k ? { ...c, id: k.id, kind: k.kind } : { ...c, id: newId() }); }} /></div>; })()}
            <div className="fh-row"><button type="button" className="btn" disabled={lock} onClick={() => drop(sel)}>이 요소 지우기</button></div>
        </div>
        : <>
          {!keys.length && <p className="lv-note mx-in">아직 요소가 없습니다. 왼쪽 도구로 구역·벽을 그리세요.</p>}
          <ol className="mx-list" aria-label="요소 순서">{keys.map((key, n) =>
            <li key={key} data-el={key} data-bad={key === badKey ? '' : undefined} className="mx-row">
              <button type="button" className="mx-name" aria-pressed={sel === key} onClick={() => { setSel(key); setMsg(null); }}><Glyph f={f} k={key} /><b>{featName(f, key)}</b>{fresh(key) && <span className="lv-chip ok" data-new>새로</span>}<small>{featSub(f, key, p.building.floors)}</small></button>
              <button type="button" className="mx-x" aria-label={`${n + 1}번 요소 지우기`} title="지우기" disabled={lock} onClick={() => drop(key)}>✕</button>
            </li>)}</ol>
        </>}
        {foot && <div className="mx-foot">{foot}</div>}
      </Pane>
    </div>
    </fieldset>
    {/* 시안 u7_5: 지형 추가(시뮬 지형 편집기) · 물체 추가(이 판의 시뮬 물체 점선 상자 · 조정 12/05 00:27 (나)) · 점 정리(떠 있는 점 지운 새 판) · 금지 구역 = 접근 금지 그리기 */}
    <div className="tl" style={{ left: '20px', top: '20px', display: 'flex', flexDirection: 'column', gap: '8px', zIndex: 6 }} data-u7-tools>
      <button type="button" className={`g dk tool${tool === 'terrain' ? ' on' : ''}`} aria-pressed={tool === 'terrain'} data-u7-tool="terrain" data-terrain-place disabled={lock} title={`지도를 누르면 ${tk.name}을 그 자리에 놓습니다`} onClick={() => pick(tool === 'terrain' ? 'pick' : 'terrain')}>{ic('<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>', 20)}지형 추가</button>
      <button type="button" className={`g dk tool${tool === 'object' ? ' on' : ''}`} aria-pressed={tool === 'object'} data-u7-tool="object" disabled={lock} onClick={() => pick(tool === 'object' ? 'pick' : 'object')}
        title="시뮬에만 있는 상자를 지도에 놓습니다 · 실측 그림은 그대로">{ic('<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/>', 20)}물체 추가</button>
      <button type="button" className={`g dk tool${tidy ? ' on' : ''}`} aria-pressed={!!tidy} disabled={lock || tidying || !v.upload_id || demoLocked()} data-u7-tool="points" onClick={tidyUp} data-demo-lock={demoLocked() || undefined}
        title={demoLocked() ? DEMO_LOCK.upload : tidy ? `떠 있는 점 ${tidy.removed} 지움 · 저장하면 새 버전` : '빈 곳에 떠 있는 작은 점을 지웁니다'}>{ic('<circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>', 20)}{tidying ? '점 찾는 중' : '점 정리'}</button>
      <div className={`g dk tool${tool === 'NO_GO' ? ' on' : ''}`} role="button" tabIndex={0} aria-pressed={tool === 'NO_GO'} data-u7-tool="nogo" onClick={() => pick(tool === 'NO_GO' ? 'pick' : 'NO_GO')}>{ic('<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>', 20)}금지 구역</div>
      <div className="mx-tools g dk u7-mini" role="toolbar" aria-label="편집 도구" aria-orientation="vertical">
          {TOOLS.map(([t, text], i) => <span key={t} style={{ display: 'contents' }}>{i === 1 && <hr />}
            <button type="button" className="btn" aria-pressed={tool === t} title={text} disabled={lock} onClick={() => pick(t)}>{ICON[t]}<span className="mx-sr">{text}</span></button></span>)}
          <hr />
          <button type="button" className="btn" title="되돌리기 (Ctrl+Z)" disabled={lock || !hist.past.length} data-step="back" onClick={() => step1(true)}>{ICON2.back}<span className="mx-sr">되돌리기</span></button>
          <button type="button" className="btn" title="다시 실행 (Ctrl+Shift+Z)" disabled={lock || !hist.future.length} data-step="fwd" onClick={() => step1(false)}>{ICON2.fwd}<span className="mx-sr">다시 실행</span></button>
          <button type="button" className="btn" title="원본으로 되돌리기" disabled={lock || !unsaved} data-reset onClick={() => setAsk({ text: `편집한 내용을 모두 버리고 원본(v${v.number})으로 되돌릴까요? 되돌린 뒤에도 Ctrl+Z 로 돌아옵니다.`, yes: '원본으로 되돌리기',
            go: () => { put(JSON.parse(base0) as MapFeatures, true, { pts, tool, dots, width }); setPts([]); setSel(''); setTidy(null); } })}>{ICON2.reset}<span className="mx-sr">원본으로</span></button>
          <button type="button" className="btn" title={`격자 맞춤 (${step} m)`} aria-pressed={grid} disabled={lock} data-snap onClick={() => setGrid(!grid)}>{ICON2.grid}<span className="mx-sr">격자 맞춤</span></button>
        </div>
    </div>
    </div>
  </div>;
}

/** 시안 u7_5 금지 구역 표시(편집 화면만 · 보기 · 관제는 mapbase Shapes 그대로): 빨간 빗금 + 빨간 이름표. 누름은 받지 않아 고르기 · 끌기는 Shapes 몫 */
function NoGoMarks({ v, zones, r }: { v: MapVersion; zones: MapZone[]; r: number }) {
  const id = `fh-nogo${useId().replace(/:/g, '')}`, list = zones.filter((z) => z.type === 'NO_GO' && z.polygon.length >= 3), s = r * 0.9, h = r * 2.2;
  if (!list.length) return null;
  return <g data-nogo-marks style={{ pointerEvents: 'none' }}>
    <defs><pattern id={id} width={s} height={s} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d={`M0 0V${s}`} style={{ stroke: 'var(--bad)', strokeWidth: s * 0.3, opacity: 0.45 }} /></pattern></defs>
    {list.map((z) => { const ps = (z.polygon as P[]).map(([x, y]) => toPixel(v, x, y)), lx = Math.min(...ps.map((q) => q[0])), ly = Math.min(...ps.map((q) => q[1])), w = Math.max(...ps.map((q) => q[0])) - lx;
      const fs = h * 0.5, tw = Math.min(w - r, (([...z.name].length || 4) * fs) + r * 1.6);
      return <g key={z.id} data-nogo-mark={z.name}>
        <polygon points={ps.map((q) => q.join(',')).join(' ')} style={{ fill: `url(#${id})` }} />
        {tw > r * 2 && <g transform={`translate(${lx + r * 0.5},${ly + r * 0.5})`}><rect width={tw} height={h} rx={h * 0.27} style={{ fill: 'var(--bad-strong)', opacity: 0.92 }} />
          <text x={tw / 2} y={h * 0.68} textAnchor="middle" fontSize={fs} fontWeight={800} style={{ fill: '#FFFFFF' }}>{z.name}</text></g>}
      </g>; })}
  </g>;
}

/** 요소 목록 순서(구역·지점·연결점·지우개/벽 선) — 키 «무리.번호» */
export const featKeys = (f: MapFeatures) => (['zones', 'waypoints', 'connectors', 'edits', 'objects'] as Group[]).flatMap((g) => (f[g] ?? []).map((_, i) => `${g}.${i}`));
/** 목록 줄 이름(구역·지점 = 이름, 연결점 = 종류, 선 = 지우개·벽 선) */
export function featName(f: MapFeatures, k: string) {
  const [g, i] = split(k), x = f[g]?.[i] as Item | undefined;
  if (!x) return '';
  return g === 'zones' || g === 'waypoints' || g === 'objects' ? (x as MapZone).name : g === 'connectors' ? `${KIND[(x as MapConnector).kind] ?? ''}` : `${EDIT[(x as MapEdit).op]?.text ?? ''} 선`;
}
/** 목록 줄 짧은 부가(종류·방향·짝 층·굵기) */
export function featSub(f: MapFeatures, k: string, floors: { id: string; name: string }[] = []) {
  const [g, i] = split(k), x = f[g]?.[i] as Item | undefined;
  if (!x) return '';
  if (g === 'zones') { const z = x as MapZone; return (ZONE[z.type]?.text ?? '') + (z.type === 'SLOW' ? ` · ${z.max_speed_mps == null || Number.isNaN(z.max_speed_mps) ? '한도 안 둠' : `${z.max_speed_mps} m/s`}` : ''); }
  if (g === 'waypoints') return Number.isFinite((x as MapWaypoint).yaw) ? `지점 · ${deg((x as MapWaypoint).yaw)}°` : '지점';
  if (g === 'objects') { const o = x as MapSimObject; return `시뮬 물체 · ${m1(o.sx)} × ${m1(o.sy)} × ${m1(o.h)} m`; }
  if (g === 'connectors') return `연결점 → ${floors.find((o) => o.id === (x as MapConnector).pair_floor_id)?.name ?? '?'}`;
  return Number.isFinite((x as MapEdit).width) ? `${(x as MapEdit).width} m` : '';
}
/** 편집 도구 아이콘(이름은 툴팁·화면 읽기 글) — 지도 위 모양과 같은 생김새 */
const ic = (d: JSX.Element) => <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }}>{d}</svg>;
const ICON: Record<Tool, JSX.Element> = {
  pick: ic(<path d="M5 3l11 6.5-5 1.3-2.4 4.7z" style={{ fill: 'currentColor' }} />),
  NO_GO: ic(<><rect x="3" y="3" width="14" height="14" rx="1.5" /><path d="M4 16L16 4" /></>),
  SLOW: ic(<rect x="3" y="3" width="14" height="14" rx="1.5" strokeDasharray="1.5 2.6" />),
  connector: ic(<path d="M3 17h4v-4h4V9h4V5h2" />),
  WALL: ic(<path d="M4 16L16 4" style={{ strokeWidth: 3.5 }} />),
  object: ic(<rect x="3" y="3" width="14" height="14" rx="1.5" strokeDasharray="3 2" />),
  terrain: ic(<path d="M2 17l5-9 3 4 3-6 5 11z" />),
};
const ICON2: Record<'back' | 'fwd' | 'reset' | 'grid', JSX.Element> = {
  back: ic(<><path d="M7 4 3 8l4 4" /><path d="M3 8h9a5 5 0 0 1 0 10H9" /></>),
  fwd: ic(<><path d="m13 4 4 4-4 4" /><path d="M17 8H8a5 5 0 0 0 0 10h3" /></>),
  reset: ic(<><path d="M3 10a7 7 0 1 0 2-5" /><path d="M3 3v4h4" /></>),
  grid: ic(<><path d="M3 7h14M3 13h14M7 3v14M13 3v14" /></>),
};
/** 격자(D15 격자 맞춤): 판 범위에 step(m) 간격 선 · 누름은 받지 않음 */
function Grid({ v, step }: { v: MapVersion; step: number }) {
  const [ox, oy] = v.origin, w = v.width * v.resolution, h = v.height * v.resolution, xs: number[] = [], ys: number[] = [];
  for (let x = Math.ceil(ox / step) * step; x <= ox + w + 1e-9; x += step) xs.push(x);
  for (let y = Math.ceil(oy / step) * step; y <= oy + h + 1e-9; y += step) ys.push(y);
  const ln = (a: P, b: P, k: string) => { const [x1, y1] = toPixel(v, a[0], a[1]), [x2, y2] = toPixel(v, b[0], b[1]); return <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} />; };
  return <g data-grid={String(step)} style={{ stroke: 'var(--accent)', strokeOpacity: 0.22, strokeWidth: 1, pointerEvents: 'none' }} vectorEffect="non-scaling-stroke">
    {xs.map((x, k) => ln([x, oy], [x, oy + h], `x${k}`))}{ys.map((y, k) => ln([ox, y], [ox + w, y], `y${k}`))}</g>;
}

/** 요소 창 줄의 종류 표시(지도 위 모양과 같은 색·모양) */
export function Glyph({ f, k }: { f: MapFeatures; k: string }) {
  const [g, i] = split(k), x = f[g]?.[i] as Item | undefined;
  if (!x) return null;
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ flex: 'none' }}>
    {g === 'zones' ? <rect x="1.5" y="1.5" width="11" height="11" style={{ fill: zoneTone((x as MapZone).type).c, fillOpacity: 0.3, stroke: zoneTone((x as MapZone).type).c, strokeWidth: 2, ...((x as MapZone).type === 'SLOW' && { strokeDasharray: '1 2.5' }) }} />
      : g === 'waypoints' ? <circle cx="7" cy="7" r="5" style={{ fill: 'var(--accent)' }} />
      : g === 'connectors' ? <rect x="2" y="2" width="10" height="10" style={{ fill: 'var(--warn)' }} />
      : g === 'objects' ? <rect x="1.5" y="1.5" width="11" height="11" style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 1.6, strokeDasharray: '2.5 2' }} />
      : <path d="M2 12L12 2" style={{ stroke: EDIT[(x as MapEdit).op]?.color, strokeWidth: 3, strokeLinecap: 'round' }} />}
  </svg>;
}

/** 지도 위 작은 X(요소 오른쪽 위) — 누르면 지운다. svg 안이라 캔버스 누름이 data-del 로 받는다(키보드는 요소·단계 창의 ✕). 시나리오 지점(screens/missions.tsx)도 쓴다 */
export function DelX({ at: [x, y], r, k, label }: { at: P; r: number; k: string; label: string }) {
  const d = r * 0.45;
  return <g data-del={k} role="button" aria-label={label} style={{ cursor: 'pointer' }}>
    <circle cx={x} cy={y} r={r} style={{ fill: 'var(--bad-strong)', stroke: '#FFFFFF', strokeWidth: 1.5 }} vectorEffect="non-scaling-stroke" />
    <path d={`M${x - d} ${y - d}L${x + d} ${y + d}M${x + d} ${y - d}L${x - d} ${y + d}`} style={{ stroke: '#FFFFFF', strokeWidth: 2, pointerEvents: 'none' }} vectorEffect="non-scaling-stroke" />
    <title>{label}</title></g>;
}
