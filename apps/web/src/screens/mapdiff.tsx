// 판 비교·되돌리기(01 AP-08·MP-04, 02 F-MP-04, 03 §5.6·U10, 05 §5 — S3b /map-versions/{id}/diff·/rollback).
// 서버는 비교 그림을 만들지 않는다 — 두 판 그림(<image>, 쿠키로 따로 받음)을 같은 지도 좌표로 겹치고, 요소 차이를 추가·삭제·바뀜 색으로 얹는다.
// 되돌리기: 누구나 바로 새 승인 판(10-27 결재 없음 — 옛 결재는 결재 화면 screens/approvals.tsx 가 같은 Compare 로 전후를 보인다). 이 칸은 창 전체 키·포인터를 잡지 않는다 — STOP 단추·Space = STOP 은 App 그대로.
import { startTransition, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import type { MapConnector, MapDiff, MapEdit, MapFeatureChange, MapFeatures, MapVersion, MapWaypoint, MapZone } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import { MapFrame, MapImage, around, useWalls, type Box } from '../mapframe';
import { EDIT, KIND, Note, Shapes, ZONE, aim, featPx, isVersion, reasonBad, shape, toPixel, type Msg } from './maps';
import { toMap } from './mapedit';

type P = [number, number];
type Geo = Pick<MapVersion, 'origin' | 'resolution' | 'width' | 'height'>;
type Item = MapZone | MapWaypoint | MapConnector | MapEdit;
type Change = MapFeatureChange;

/** 차이 요소를 무리별로 모아 판 요소 검사(isVersion)에 그대로 태운다 */
const gather = (l: Change[]) => { const f: MapFeatures = { zones: [], waypoints: [], connectors: [], edits: [] }; for (const c of l) for (const x of [c.before, c.after]) if (x) (f[c.kind] as Item[]).push(x); return f; };
const KINDS = ['zones', 'waypoints', 'connectors', 'edits'];
/** 응답 모양: 두 판 + 차이마다 있어야 할 쪽(추가 = 뒤, 삭제 = 앞, 바뀜 = 둘 다). 어긋나면 그리지 않고 오류 한 줄 */
export const isDiff = (d: MapDiff) => !!d && isVersion(d.version) && (d.against === null || isVersion(d.against)) && typeof d.image_changed === 'boolean' && Array.isArray(d.changes)
  && d.changes.every((c) => !!c && KINDS.includes(c.kind) && ['added', 'removed', 'changed'].includes(c.change) && (c.change === 'added') === !c.before && (c.change === 'removed') === !c.after)
  && isVersion({ ...d.version, features: gather(d.changes) });

export const CH = { added: { text: '추가', color: 'var(--ok)' }, removed: { text: '삭제', color: 'var(--bad)' }, changed: { text: '바뀜', color: 'var(--warn)' } } as const;
/** 내용은 같고 자리만 달라짐(편집선은 칠하는 순서가 뜻이 있어 서버가 changed 로 알림) */
const moved = (c: Change) => c.change === 'changed' && JSON.stringify(c.before) === JSON.stringify(c.after);
const nameOf = (k: Change['kind'], x: Item) => (k === 'zones' ? `${ZONE[(x as MapZone).type]?.text ?? ''} 구역 ${(x as MapZone).name}` : k === 'waypoints' ? `지점 ${(x as MapWaypoint).name}`
  : k === 'connectors' ? `${KIND[(x as MapConnector).kind] ?? ''} 연결점` : `${EDIT[(x as MapEdit).op]?.text ?? ''} 선`);
/** 차이 한 줄. 편집선 자리(before_index·after_index, 0부터)가 바뀌면 «순서 바뀜» */
export function says(c: Change) {
  const x = (c.after ?? c.before)!;
  if (c.change !== 'changed') return `${CH[c.change].text} · ${nameOf(c.kind, x)}`;
  const at = c.before_index != null && c.after_index != null && c.before_index !== c.after_index ? ` (${c.before_index + 1}번째 → ${c.after_index + 1}번째)` : '';
  if (moved(c)) return `순서 바뀜 · ${nameOf(c.kind, x)}${at}`;
  const was = nameOf(c.kind, c.before!), now = nameOf(c.kind, x);
  return `바뀜 · ${was === now ? now : `${was} → ${now}`}${vals(c.before!, x)}${at && ` · 순서도 바뀜${at}`}`;
}
const deg = (r: number) => `${Math.round((r * 180) / Math.PI)}°`, m = (w: number) => `${+w.toFixed(2)} m`;
/** 그림만으로 놓치기 쉬운 값(방향·선 너비)은 전후를 글로도 */
const vals = (b: Item, a: Item) => [
  'yaw' in b && 'yaw' in a && b.yaw !== a.yaw && `방향 ${deg(b.yaw)} → ${deg(a.yaw)}`,
  'width' in b && 'width' in a && b.width !== a.width && `너비 ${m(b.width)} → ${m(a.width)}`].map((t) => (t ? ` · ${t}` : '')).join('');

/** 요소 하나를 한 색으로(비교 그림). 기하는 보기·편집(Shapes)과 같다 — 편집선은 실제 너비(지도 m) 띠, 지점·연결점은 방향 선.
 *  테두리·가운데 선은 화면 픽셀 고정(작게 줄인 큰 지도에서도 보이게). ring = 강조 테두리만(차이 색 아래에 따로 깐다) */
function Mark({ g, k, x, color, dash, ring }: { g: Geo; k: Change['kind']; x: Item; color: string; dash?: boolean; ring?: boolean }) {
  const p = ([a, b]: number[]) => toPixel(g, a, b).join(','), r = Math.max(g.width, g.height) / 100;
  const st = ring ? { stroke: 'var(--accent)', strokeWidth: 9, fill: 'none' } : { stroke: color, strokeWidth: 3, strokeDasharray: dash ? '6 4' : undefined };
  const fill = (o: number) => (ring ? {} : { fill: color, fillOpacity: dash ? o / 3 : o });
  if ('polygon' in x) return <polygon points={x.polygon.map(p).join(' ')} style={{ ...fill(0.3), ...st }} vectorEffect="non-scaling-stroke" />;
  if ('polyline' in x) {
    const pts = x.polyline.map(p).join(' '), line = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
    return <>{!ring && <polyline data-width={x.width} points={pts} style={{ ...line, stroke: color, strokeOpacity: dash ? 0.15 : 0.4, strokeWidth: x.width / g.resolution }} />}
      <polyline points={pts} style={{ ...line, ...st }} vectorEffect="non-scaling-stroke" /></>;
  }
  const [cx, cy] = toPixel(g, x.x, x.y), [hx, hy] = aim(g, x, r);
  return <><line data-yaw={x.yaw} x1={cx} y1={cy} x2={hx} y2={hy} style={st} vectorEffect="non-scaling-stroke" />
    {k === 'connectors' ? <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} style={{ ...fill(0.8), ...st }} vectorEffect="non-scaling-stroke" />
      : <circle cx={cx} cy={cy} r={r} style={{ ...fill(0.8), ...st }} vectorEffect="non-scaling-stroke" />}</>;
}

/** 차이 하나: 삭제 = 전, 추가·순서 바뀜 = 후, 바뀜 = 전(점선) + 후. hi = 강조(테두리를 색 표시 아래 따로) */
function One({ g, c, hi }: { g: Geo; c: Change; hi?: boolean }) {
  const col = CH[c.change].color, xs: [Item, boolean][] = c.change === 'removed' ? [[c.before!, false]] : c.change === 'added' || moved(c) ? [[c.after!, false]] : [[c.before!, true], [c.after!, false]];
  return <g data-change={moved(c) ? 'moved' : c.change} data-hi={hi || undefined}>
    {hi && <g data-ring>{xs.map(([x], j) => <Mark key={j} g={g} k={c.kind} x={x} color="" ring />)}</g>}
    {xs.map(([x, dash], j) => <Mark key={j} g={g} k={c.kind} x={x} color={col} dash={dash} />)}
  </g>;
}

/** 앞 판 그림 픽셀 → 뒤 판 그림 픽셀(지도 m 를 거침, 둘 다 1차 변환이라 세 점으로 SVG matrix) */
const via = (a: Geo, b: Geo) => (x: number, y: number) => { const [mx, my] = toMap(a, x, y); return toPixel(b, mx, my); };
export function onto(a: Geo, b: Geo) {
  const f = via(a, b), [e, g] = f(0, 0), [p, q] = f(1, 0), [s, t] = f(0, 1), r = (x: number) => Math.round(x * 1e9) / 1e9;
  return `matrix(${[p - e, q - g, s - e, t - g, e, g].map(r).join(' ')})`;
}
const corners = (x: number, y: number, w: number, h: number): P[] => [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
/** 두 그림을 모두 담는 범위(뒤 판 픽셀 기준) */
function frame(b: Geo, a: Geo | null): Box {
  const pts: P[] = [[0, 0], [b.width, b.height]];
  if (a) pts.push(...corners(0, 0, a.width, a.height).map(([x, y]) => via(a, b)(x, y)));
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]), x0 = Math.min(...xs), y0 = Math.min(...ys);
  return [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0];
}

/** 비교 그림 하나: 두 판 그림을 같은 지도 좌표로 겹치고 차이를 색으로(기록 비교 · 지도 탭 버전 기록 u7_9 가 같이 씀). hi = 강조할 차이 */
export function DiffPic({ d, img = 'both', hi = -1, name, style, tint, at, color, full, tops }: { d: MapDiff; img?: Img; hi?: number; name: (x: Pick<MapVersion, 'id' | 'number'>) => string; style?: CSSProperties; tint?: string; at?: CSSProperties; /** 판 목록의 온전한 판(비교 응답에는 모형 sha 가 없음 · 컬러 탑뷰 주소에 씀) */ full?: (id: string) => MapVersion | undefined; /** 판별 컬러 렌더 탑뷰(지도 탭 렌더 목록 renders.ts · 판 그림과 같은 틀) */ tops?: Record<string, string | undefined>; /** u7_9: 판의 컬러 탑뷰(지도 탭 층 줄 썸네일과 같은 그림 · 판 그림 좌표)를 밑에 깔고 점 지도는 흐리게(시안 u7_9 · 팀장 12/03 22:30 「회색 도면 말고 컬러 탑뷰」) */ color?: boolean }) {
  const [bad, setBad] = useState(false), [k, setK] = useState(0);
  const a = d.against ?? null, b = d.version;
  const shift = !!a && (a.resolution !== b.resolution || a.origin.some((o, i) => o !== b.origin[i])), two = !!a && (d.image_changed || shift);
  const onErr = () => setBad(true);
  // 처음 화면: 뒤 판 벽 범위 + 앞 판 벽 범위(뒤 판 픽셀로) + 두 판 요소. 뒤 판 벽을 모르면 전체
  const wb = useWalls(b.id), wa = useWalls(two ? a!.id : undefined);
  const look = useMemo(() => {
    const full = frame(b, a), extra = wa && a ? corners(...wa).map(([x, y]) => via(a, b)(x, y)) : [];
    return { full, fit: around(wb, [...extra, ...featPx(b, b.features), ...(a ? featPx(b, a.features) : [])], full, b.resolution), res: b.resolution };
  }, [d, wa, wb]);
  // 차이 표시는 응답이 올 때 한 번만 만든다 — 강조·그림 전환 때 수천 개를 다시 맞추지 않게(강조는 위에 한 벌 더, 나머지는 묶음째 흐리게)
  const layer = useMemo(() => d.changes.map((c, i) => <One key={i} g={d.version} c={c} />), [d]);
  // 컬러 탑뷰: 겹쳐 보기 · 뒤 판 = 뒤 판 그림, 앞 판 = 앞 판 그림(앞 판 좌표 → 뒤 판). 그림이 없는 판(현장 스캔 · 모형 없음)은 지금처럼 점 지도만
  // 그림 차례: 렌더 탑뷰(원본 → 작은 판) → 서버 3D 썸네일(모형 있는 판) → 없음(점 지도만). 못 받은 주소는 건너뜀
  const [badUrls, setBadUrl] = useState<string[]>([]);
  const pv = color ? (img === 'before' && two ? a : b) : null, cv = pv && (full?.(pv.id) ?? pv), r = cv && tops?.[cv.id];
  const urls = !cv ? [] : [...(r ? [r.replace(/\.mini\.webp$/, '.webp'), r] : []), ...(cv.model_sha256 && cv.source !== 'SLAM' ? [api.mapThumbUrl(cv.id, cv.model_sha256)] : [])];
  const topUrl = urls.find((u) => !badUrls.includes(u)), colorTop = topUrl ? cv : null;
  return <>
    <MapFrame {...look} photo={colorTop ? null : b} at={at} role="img" aria-label={`${a ? name(a) : '빈 지도'}와 ${name(b)} 비교`} data-diff data-color-top={colorTop ? colorTop.id : undefined} style={style}>
      {colorTop && <image key={topUrl} href={topUrl} width={colorTop.width} height={colorTop.height} preserveAspectRatio="none" transform={colorTop.id === b.id ? undefined : onto(a!, b)}
        style={{ pointerEvents: 'none' }} opacity={0.7} data-image="color" onError={() => setBadUrl((l) => [...l, topUrl!])} />}
      <g opacity={colorTop ? 0.35 : undefined}>
      {two && img !== 'after' && <MapImage key={`a${k}`} data-image="before" id={a!.id} width={a!.width} height={a!.height} transform={onto(a!, b)} tint={tint} onError={onErr} />}
      {/* 겹쳐 보기 반투명은 묶음(g)에 — 그림 자체 투명도(사진 모드 --fh-map-a, MapImage)에 곱해진다. 그림 style 로 덮으면 «실제 모습» 사진이 가려진다 */}
      {(!two || img !== 'before') && <g opacity={two && img === 'both' ? 0.5 : undefined}><MapImage key={`b${k}`} data-image="after" id={b.id} width={b.width} height={b.height} tint={tint} onError={onErr} /></g>}
      </g>
      <g opacity={0.3} aria-hidden="true"><Shapes v={b} f={b.features} /></g>
      <g opacity={hi >= 0 ? 0.35 : 1}>{layer}</g>
      {d.changes[hi] && <One g={b} c={d.changes[hi]} hi />}
    </MapFrame>
    {bad && <div className="fh-row"><p className="fh-msg" role="alert">지도 그림을 불러오지 못했습니다. 네트워크를 확인한 뒤 다시 불러오세요.</p>
      <button type="button" className="btn" onClick={() => { setBad(false); setK(k + 1); }}>다시 불러오기</button></div>}
  </>;
}

/** 비교 실패 = 무엇이 + 어떻게. 그 밖(네트워크·시간 초과 등)은 원인 문구 + 다시 시도 */
export function diffFail(e: ApiFail) {
  if (e.code === 'DIFF_TOO_LARGE') return '두 기록의 차이가 너무 커서 비교할 수 없습니다. 더 가까운 기록을 골라 비교하세요.';
  if (e.code === 'INVALID_FEATURES') return '지도 요소가 너무 많은 기록이 있어 비교할 수 없습니다. 다른 기록을 골라 비교하세요.';
  return `비교하지 못했습니다. ${e.message}`;
}

const PAGE = 200;   // 차이 목록은 이만큼씩 그린다(큰 차이에서 화면이 멈추지 않게) — 지도 위 표시는 모두
export type Img = 'both' | 'before' | 'after';
/** 두 판 그림을 겹쳐 봐야 하는가(그림이 바뀌었거나 원점 · 해상도가 바뀜) */
export const twoOf = (d: MapDiff) => { const a = d.against, b = d.version; return !!a && (d.image_changed || a.resolution !== b.resolution || a.origin.some((o, i) => o !== b.origin[i])); };

/** 두 판 비교(모두 볼 수 있음). v = 고른 판(뒤), list = 같은 층 판 목록(번호만 쓴다 — 결재 칸은 기준 판 하나만 넘긴다). 기본 비교 대상 = v 의 기준 판(첫 판이면 빈 지도).
 *  gone = 판·층을 찾을 수 없음(부른 쪽이 비교를 닫고 알린 뒤 목록·나무 다시 받기 — 다시 받는 동안 이 칸은 내려간다).
 *  name = 기록을 부르는 이름 — 지도 탭은 저장 시각·만든 사람, 옛 결재 화면은 기본값(판 번호) */
export function Compare({ v, list, cancel, gone, name = (x) => `판 ${x.number}` }: { v: MapVersion; list: Pick<MapVersion, 'id' | 'number'>[]; cancel?: AbortSignal; gone: () => void; name?: (x: Pick<MapVersion, 'id' | 'number'>) => string }) {
  const [against, setAgainst] = useState(''), [n, setN] = useState(0), [d, setD] = useState<MapDiff | null>(null), [err, setErr] = useState('');
  useEffect(() => {
    let live = true;   // 비교 대상을 바꾸면 지난 요청의 늦은 답은 버린다
    setD(null); setErr('');
    api.diff(v.id, against || null, cancel).then(shape(isDiff)).then((x) => { if (live) startTransition(() => setD(x)); }, (e: ApiFail) => {   // 큰 차이를 그리는 동안에도 STOP 누름이 끼어들게
      if (!live || e.code === 'CANCELED') return;
      if (e.status === 404) gone(); else setErr(diffFail(e));
    });
    return () => { live = false; };
  }, [against, n]);
  const base = list.find((x) => x.id === v.base_version_id);
  return <div className="fh-form" aria-label="기록 비교">
    <label className="fh-row"><span className="lbl">비교할 기록</span><select className="fh-user" aria-label="비교할 기록" value={against} onChange={(e) => setAgainst(e.target.value)}>
      <option value="">{!v.base_version_id ? '빈 지도 (첫 저장)' : base ? `${name(base)} (바로 앞 기록)` : '바로 앞 기록'}</option>
      {list.filter((x) => x.id !== v.id && x.id !== v.base_version_id).map((x) => <option key={x.id} value={x.id}>{name(x)}</option>)}</select></label>
    {d && <DiffDetail key={`${d.version.id}:${d.against?.id ?? ''}`} d={d} name={name} />}
    {err && <div className="fh-row"><p className="fh-msg" role="alert">{err}</p><button type="button" className="btn" onClick={() => setN(n + 1)}>다시 시도</button></div>}
    {!d && !err && <p className="lv-note" role="status">두 기록을 비교하는 중…</p>}
  </div>;
}

/** 되돌리기 실패 = 무엇이 + 어떻게. 403·503 등은 서버 문구 그대로 */
function backFail(e: ApiFail) {
  if (e.code === 'STALE') return '다른 사람이 먼저 이 층의 지도를 바꿨습니다. 새로 불러온 뒤 다시 되돌리세요.';
  if (e.code === 'ALREADY_APPROVED') return '이 기록은 이미 지금 지도입니다. 새로 불러와 저장 기록을 확인하세요.';
  if (e.code === 'ROLLBACK_NOT_APPROVED') return '실제로 쓰인 적이 있는 기록만 되돌릴 수 있습니다. 새로 불러와 저장 기록을 확인하세요.';
  if (e.code === 'INVALID_FEATURES') return /\.pair_floor_id$/.test(String(e.detail?.element ?? '')) ? '이 기록에는 지금 없는 층과의 연결점이 있어 되돌릴 수 없습니다. 지금 지도를 편집해 필요한 요소를 다시 그리세요.'
    : '이 기록의 지도 요소를 지금 그대로 쓸 수 없어 되돌릴 수 없습니다. 지금 지도를 편집해 필요한 요소를 다시 그리세요.';
  if (e.status === 404) return '이 기록을 찾을 수 없습니다. 지워졌을 수 있어 새로 불러오세요.';
  return e.message;
}
const AGAIN = ['STALE', 'ALREADY_APPROVED', 'ROLLBACK_NOT_APPROVED'];

/** 이 기록으로 되돌리기(U10 확인 = 이유 칸). v = 한때 승인된 옛 판, now = 지금 승인 판, name = v 를 부르는 이름(저장 시각·만든 사람).
 *  now 는 칸을 연 때의 승인 판(부른 쪽이 고정) — 답이 끊겨 목록을 다시 받은 뒤 또 눌러도 승인 판이 바뀌어 서버가 STALE 로 막는다.
 *  done = 새 승인 판, reload = 판 목록·나무 다시 받기, close = 닫기 */
export function Rollback({ v, now, name, cancel, done, reload, close }: { v: MapVersion; now: MapVersion; name: string; cancel?: AbortSignal; done: (x: MapVersion) => void; reload: () => void; close: () => void }) {
  const base = now, [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null), [again, setAgain] = useState(false), sending = useRef(false);
  const go = (e: FormEvent) => {
    e.preventDefault();
    if (sending.current) return;   // 두 번 누름(화면이 잠기기 전 두 번째 누름도)
    const why = reasonBad(reason, '되돌리는 이유');
    if (why) return setMsg({ text: why });
    send();
  };
  const send = async () => {
    if (sending.current) return;
    sending.current = true; setBusy(true); setMsg(null); setAgain(false);
    try {
      done(await api.rollback(v.id, { base_version_id: base.id, reason: reason.trim() }, cancel).then(shape(isVersion)));   // 빈·어긋난 201 = 불확실(status 0)
    } catch (x) {
      const f = x as ApiFail;
      if (f.code === 'CANCELED') return;
      // 요청을 보낸 뒤 답이 끊기면(헤더 전·본문 중·마감·깨진 본문) 되돌려졌을 수도 있다 — 목록을 다시 받아 보여 준다
      if (f.status === 0) { setMsg({ text: '되돌리기 응답을 받지 못했습니다. 되돌려졌을 수 있어 저장 기록을 다시 받습니다. 새 기록이 보이면 다시 되돌리지 마세요.' }); reload(); return; }
      setMsg({ text: `되돌리지 못했습니다. ${backFail(f)}` }); setAgain(AGAIN.includes(f.code) || f.status === 404);
    } finally { sending.current = false; setBusy(false); }
  };
  return <form className="fh-form" onSubmit={go} noValidate aria-label="이 기록으로 되돌리기">
    <b>{name} 기록으로 되돌리기</b>
    <p className="lv-note">이 기록의 지도 그림과 구역·지점·연결점으로 새로 저장합니다. 지금 지도는 저장 기록에 남고, 다음 실행부터 되돌린 지도를 씁니다.</p>
    <label className="fh-field"><span>되돌리는 이유</span><input className="inp" maxLength={2000} value={reason} autoFocus onChange={(e) => busy || setReason(e.target.value)} /></label>
    <div className="fh-row"><button type="submit" className="btn pri" disabled={busy}>되돌리기</button><button type="button" className="btn" disabled={busy} onClick={close}>취소</button>
      {again && <button type="button" className="btn" onClick={() => { close(); reload(); }}>새로 불러오기</button>}</div>
    {busy && <p className="lv-note" role="status">되돌리는 중…</p>}
    <Note m={msg} />
  </form>;
}

/** 비교 내용(그림 겹쳐 보기 · 전/후 · 차이 수 · 차이 목록 200줄씩): 옛 기록 비교와 지도 탭 시안 u7_9 가 같이 씀.
 *  u7 = 시안 칸을 그림으로 꽉 채우고, 그림 고르기 · 차이 수 · 목록은 그림 위 유리 칸으로 띄운다 */
/** list = u7_9 차이 목록 펼침(단추는 부른 쪽 「바뀐 것」 줄 · u7 일 때만 씀) */
export function DiffDetail({ d, name, u7, list, img: shown, full, tops }: { d: MapDiff; full?: (id: string) => MapVersion | undefined; tops?: Record<string, string | undefined>; name: (x: Pick<MapVersion, 'id' | 'number'> & Partial<MapVersion>) => string; u7?: boolean; list?: boolean; /** u7_9: 그림 고르기는 부른 쪽 머리줄 오른쪽(2D · 3D 자리) */ img?: Img }) {
  const [hi, setHi] = useState(-1), [show, setShow] = useState(PAGE), [own, setImg] = useState<Img>('both'), img = shown ?? own, open = u7 ? !!list : true;
  const a = d?.against ?? null, b = d?.version;
  // image_changed 는 그림 파일만 본다. 같은 그림이라도 원점·해상도가 바뀌면 요소 자리가 달라지니 두 판 좌표로 겹친다
  const shift = !!a && !!b && (a.resolution !== b.resolution || a.origin.some((o, i) => o !== b.origin[i])), two = !!a && (!!d?.image_changed || shift);
  const count = (f: (c: Change) => boolean) => d?.changes.filter(f).length ?? 0;
  const tally = [['추가', count((c) => c.change === 'added'), CH.added.color], ['삭제', count((c) => c.change === 'removed'), CH.removed.color],
    ['바뀜', count((c) => c.change === 'changed' && !moved(c)), CH.changed.color], ['순서 바뀜', count(moved), CH.changed.color]] as const;
  const pick = a && two && <div className={u7 ? 'g dk tl fh-row' : 'fh-row'} role="group" aria-label="지도 그림" style={u7 ? { right: '20px', top: '20px', padding: '6px 10px', borderRadius: '12px', gap: '6px', fontSize: '12.5px', maxWidth: '60%', flexWrap: 'wrap' } : undefined}>
    <span className="fh-grow">{!d.image_changed ? '같은 지도 그림인데 좌표 설정(원점·해상도)이 바뀌었습니다.' : shift ? '지도 그림과 좌표 설정(원점·해상도)이 바뀌었습니다.' : '지도 그림이 바뀌었습니다.'}</span>
    {([['both', '겹쳐 보기'], ['before', name(a)], ['after', name(b!)]] as [Img, string][]).map(([m, t]) =>
      <button key={m} type="button" className="btn" aria-pressed={img === m} onClick={() => setImg(m)}>{t}</button>)}</div>;
  const tallyRow = <div className="fh-row" aria-label="차이 수">{tally.filter(([, c]) => c).map(([t, c, col]) => <span key={t}><span aria-hidden="true" style={{ color: col }}>■</span> {t} {c}</span>)}
</div>;
  const listEl = (open || !d.changes.length) && <>{d.changes.length ? <ul className="fh-list" aria-label="차이 목록">{d.changes.slice(0, show).map((c, i) => <li key={i} className="fh-row">
      <button type="button" aria-pressed={hi === i} style={{ flex: 1, textAlign: 'left' }} onClick={() => setHi(hi === i ? -1 : i)}>
        <span aria-hidden="true" style={{ color: CH[c.change].color }}>■</span> {says(c)}</button></li>)}</ul>
    : <p className="lv-note">구역·지점·연결점·지우개·벽 선은 바뀐 것이 없습니다.</p>}
    {d.changes.length > show && <button type="button" className="btn" onClick={() => setShow(show + PAGE)}>더 보기 (남은 {d.changes.length - show}개)</button>}</>;
  if (u7) return <>
    {/* 시안 u7_9: 바뀌지 않은 벽은 「같음」 회색 한 가지(판 글자색으로 칠하면 어둠 판 흰 덩어리 · 밝은 판 남색 덩어리로 뒤집혀 보임) */}
    {/* 지도는 칸 안: 위 띠(왼쪽 판 꼬리표 · 오른쪽 그림 고르기/알림) 70 px 아래에 칸 높이로 맞춤 · 확대 단추는 오른쪽 아래(at).
        차이 목록을 펼치면 오른쪽 340 px 세로 칸에 두고 지도는 그만큼 좁아진다(지도 위에 얹지 않음) */}
    <DiffPic d={d} img={img} hi={hi} name={name} tint="var(--u7-same)" color full={full} tops={tops} style={{ display: 'block', width: open ? 'calc(100% - 360px)' : '100%', height: 'calc(100% - 70px)', marginTop: '70px' }} at={{ right: open ? '360px' : '20px', bottom: '20px', alignItems: 'flex-end' }} />
    {/* 그림 고르기(겹쳐 보기 · 앞 · 뒤)는 머리줄 오른쪽 2D · 3D 자리(history.tsx) · 그림 위 상자 없음(팀장 12/03 22:30 260.png) */}
    {/* 첫 저장 · 같은 그림 알림 = 지도 칸 위 가운데 한 줄(22:30 「안내 글은 위 가운데 · 아래 가운데」) */}
    {(!a || !two) && <p className="g dk tl" style={{ left: '50%', transform: 'translateX(-50%)', top: '20px', margin: 0, padding: '9px 14px', borderRadius: '12px', fontSize: '12.5px', fontWeight: 600, maxWidth: '50%', height: 'auto' }} data-diff-note>
      {!a ? '첫 저장이라 빈 지도와 비교합니다. 모든 요소가 추가로 보입니다.' : '지도 그림은 같습니다.'}</p>}
    {/* 시안 밖 · 새로 그림: 차이 수 · 차이 목록(누르면 그 요소 강조) = 기능 있음 → 펼쳤을 때만 오른쪽 세로 칸(단추는 「바뀐 것」 줄 · 처음엔 접힘) */}
    {open && d.changes.length > 0 && <div className="g dk tl" style={{ right: '20px', top: '70px', bottom: '20px', width: '320px', overflow: 'auto', padding: '12px 14px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12.5px' }} aria-label="차이" data-diff-side data-off-proto>
      {tallyRow}{listEl}</div>}
  </>;
  return <>
    <b>{a ? `${name(a)} → ${name(b!)}` : `빈 지도 → ${name(b!)}`}</b>
    {!a ? <p className="lv-note">첫 저장이라 빈 지도와 비교합니다. 모든 요소가 추가로 보입니다.</p> : two ? pick : <p className="lv-note">지도 그림은 같습니다.</p>}
    <DiffPic d={d} img={img} hi={hi} name={name} style={{ display: 'block', width: '100%', maxHeight: '60vh', borderRadius: 8 }} />
    {tallyRow}{listEl}
  </>;
}
