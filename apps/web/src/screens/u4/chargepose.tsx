// 로봇 설정 「충전 자리」 (RobotSummary.charge_pose · PATCH /robots/{id} {charge_pose} · threadfin 6e6b5fdc · map_version_id daee1e88).
// 좌표는 찍은 층의 승인 지도 판(map_version_id) 틀이다. 그 판이 없으면 저장을 막고 까닭 한 줄.
// 복귀(run.control return)는 같은 층이면 이 자리로, 없거나 다른 층이면 임무 출발점으로 간다(서버 몫).
// 층을 고르고 → 그 층 승인 지도를 눌러 자리 → 방향(도) → 저장. 「지우기」 = null. 권한은 다른 로봇 설정과 같다(담당 또는 총괄 · 부르는 쪽 may).
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { ChargePose, MapVersion } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { FactoryImage, MapFrame, MapImage, topOf } from '../../mapframe';
import { isSiteBoard } from '../../proto/u5';
import { factoryFrame } from './simcam';
import { useSiteTop } from '../../proto/site-top';
import { useRender } from '../u7/renders';
import { approvedMapPlaces, floorName, placeLabels, floorsOf, isVersion, shape, toPixel, useFit, useTree } from '../mapbase';
import { fromScreen, inside } from '../mapedit';
import { Pick } from './pick';

export const CHARGE_NONE = '정하지 않음 · 복귀는 임무 출발점으로';
export const CHARGE_NO_MAP = '이 층에는 승인된 지도가 없어 자리를 찍을 수 없습니다.';
export const CHARGE_PICK = '지도를 눌러 충전 자리를 찍으세요.';
/** A11: 승인 지도가 있는 층이 하나도 없음(층 고르기 대신) */
export const CHARGE_NO_PLACE = '승인된 지도가 있는 층이 없습니다. 지도 탭에서 지도를 승인한 뒤 정하세요.';
export const CHARGE_NO_FLOOR = '층을 고르면 그 층 승인 지도에서 자리를 찍습니다.';
/** 정해 둔 자리가 지금 승인 지도 판이 아닌 판(옛 판)에서 찍힌 것: 옛 좌표를 새 지도 위에 그리지 않고 다시 찍게(팀장 20:03 · 16) */
export const CHARGE_OLD = '정해 둔 자리는 예전 지도 판 기준입니다. 지금 지도에서 다시 찍으세요.';
/** 오류가 아니라 할 일 안내: 흐린 글 · role=status */
const HINTS = new Set([CHARGE_NO_PLACE, CHARGE_PICK, CHARGE_NO_FLOOR, CHARGE_OLD]), HINT = { margin: 0, fontSize: '13px', color: 'var(--muted)' } as const;   // 창 안 .mu 는 글 색을 덮어써 흐려지지 않아 토큰을 직접
export const CHARGE_OUT = '지도 범위 밖은 찍을 수 없습니다. 지도 그림 안을 누르세요.';
/** 충전 자리 층 이름을 아직 모를 때(층 id 대신 · 다듬기 15 R131) */
export const CHARGE_LOADING = '지도 불러오는 중', CHARGE_GONE_FLOOR = '지운 층';
const deg = (rad?: number) => Math.round(((rad ?? 0) * 180) / Math.PI);
const fix = (n: number) => Math.round(n * 100) / 100;
/** 보이는 한 줄: 층 · 자리 이름(서버 label · 있을 때) · x · y · 방향 */
export const chargeText = (p: ChargePose | null | undefined, floor?: string) =>
  !p ? CHARGE_NONE : `${floor ?? p.floor_id}${p.label ? ` · ${p.label}` : ''} · x ${p.x.toFixed(2)} m · y ${p.y.toFixed(2)} m · 방향 ${deg(p.yaw)}°`;

/** 닫힌 칸의 작은 지도(팀장 12/02 B2 「좌표 숫자는 사용자에게 뜻이 없음」): 찍은 판 위 둘레 약 80 m 를 잘라 자리에 점. 사진 지도가 있으면 사진(회색 지도 금지) */
export function ChargeThumb({ pose, cancel }: { pose: ChargePose; cancel?: AbortSignal }) {
  const [v, setV] = useState<MapVersion | null>(null);
  useEffect(() => {
    let live = true;
    api.version(pose.map_version_id, cancel).then(shape(isVersion)).then((x) => { if (live) setV(x); }, () => {});
    return () => { live = false; };
  }, [pose.map_version_id]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 공장 틀 판(큰 공장 현장 · 공장 틀): 테마 따라 어두운 현장 그림이 아니라 지도 탭 컬러 탑뷰 렌더 · 없으면 밝은 공장 탑뷰
  //  (팀장 「지도 위 탑뷰는 팀장이 결정한 컬러 3D 탑뷰」 · 임무 지도 카드 sim-add 와 같은 규칙 · 12/07 03:19 K-02 썸네일)
  const fac = !!v && (isSiteBoard(v) || !!factoryFrame(v));
  const own = useRender(fac ? v!.id : undefined, 'top'), bright = useSiteTop(true, fac && own === undefined);
  if (!v) return <span className="cthumb" aria-hidden="true" data-charge-thumb="" />;
  const [x, y] = toPixel(v, pose.x, pose.y), w = 80 / v.resolution, h = w * 92 / 168, top = fac ? null : topOf(v);
  const facHref = own ?? bright;
  return <span className="cthumb" aria-hidden="true" data-charge-thumb={v.id}><svg viewBox={`${x - w / 2} ${y - h / 2} ${w} ${h}`} preserveAspectRatio="xMidYMid slice">
    <MapImage id={v.id} width={v.width} height={v.height} />
    {fac ? (own !== null && <FactoryImage v={v} href={facHref} />) : top && <image href={top.href} x={top.x} y={top.y} width={top.width} height={top.height} preserveAspectRatio="none" />}
    <circle cx={x} cy={y} r={w / 26} className="cdot" />
  </svg></span>;
}

type Props = { pose: ChargePose | null | undefined; may: boolean; why: string; busy: boolean; cancel?: AbortSignal;
  save: (p: ChargePose | null) => void };
export function ChargePoseField({ pose, may, why, busy, cancel, save }: Props) {
  // 고를 층 = 지금 승인 지도 판이 있는 층만(팀장 20:03 · 16: 옛 지도 · 지도 없는 층이 섞이지 않게)
  const t = useTree(cancel), all = floorsOf(t.tree), places = approvedMapPlaces(all);
  const name = (fid?: string) => { const p = all.find((x) => x.floor.id === fid); return p ? `${p.building.name} ${floorName(p.floor.name)}` : undefined; };
  const [open, setOpen] = useState(false), [floor, setFloor] = useState(pose?.floor_id ?? ''), [pt, setPt] = useState<[number, number] | null>(pose ? [pose.x, pose.y] : null);
  const [yaw, setYaw] = useState(String(deg(pose?.yaw))), [v, setV] = useState<MapVersion | null>(null), [note, setNote] = useState('');
  const svg = useRef<SVGSVGElement>(null);
  const ver = places.find((x) => x.floor.id === floor)?.floor.approved_version_id ?? null;
  useEffect(() => {
    setV(null);
    if (!open || !ver) return;
    let live = true;
    api.version(ver, cancel).then(shape(isVersion)).then((x) => { if (live) setV(x); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setNote(`지도를 받지 못했습니다. ${e.message}`); });
    return () => { live = false; };
  }, [open, ver]);   // eslint-disable-line react-hooks/exhaustive-deps
  const look = useFit(v ?? undefined);
  const start = () => {
    const f = places.find((x) => x.floor.id === pose?.floor_id)?.floor ?? places[0]?.floor, same = !!pose && !!f && f.id === pose.floor_id && f.approved_version_id === pose.map_version_id;
    setFloor(f?.id ?? ''); setPt(same ? [pose!.x, pose!.y] : null); setYaw(String(deg(pose?.yaw))); setNote(pose && !same ? CHARGE_OLD : ''); setOpen(true);
  };
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || !v || !svg.current) return;
    const [x, y] = fromScreen(svg.current, v, e.clientX, e.clientY);
    if (!inside(v, x, y)) return setNote(CHARGE_OUT);
    setNote(''); setPt([fix(x), fix(y)]);
  };
  const ok = () => {
    const d = Number(yaw);
    if (!floor) return setNote(CHARGE_NO_FLOOR);
    if (!ver) return setNote(CHARGE_NO_MAP);
    if (!pt) return setNote(CHARGE_PICK);
    if (yaw.trim() === '' || !Number.isFinite(d)) return setNote('방향은 도 단위 숫자로 넣으세요 (예: 90).');
    save({ floor_id: floor, map_version_id: ver, x: pt[0], y: pt[1], yaw: Math.round(((((d % 360) + 540) % 360) - 180) * Math.PI / 180 * 1000) / 1000 });
    setOpen(false);
  };
  if (pose === undefined) return <div className="fld mu2" data-charge-pose>기본값</div>;
  // 다듬기 15 (R131): 층 id 를 사람에게 보이지 않음. 나무를 받는 중이면 「불러오는 중」, 받았는데 층이 없으면 「지운 층」
  const nm = pose ? name(pose.floor_id) ?? (t.tree ? CHARGE_GONE_FLOOR : CHARGE_LOADING) : undefined;
  const now = <span className="cname" data-charge-now title={chargeText(pose, nm)}>{pose ? <>{nm}<small>{`${pose.label ? `${pose.label} · ` : ''}방향 ${deg(pose.yaw)}°${name(pose.floor_id) ? '' : ' · 지도 모름'}`}</small></> : CHARGE_NONE}</span>;
  if (!may) return <div className="cpose" aria-disabled="true" title={why} data-charge-pose>{pose && <ChargeThumb pose={pose} cancel={cancel} />}{now}</div>;
  const at = v && pt ? toPixel(v, pt[0], pt[1]) : null, r = v ? Math.max(4, 0.25 / v.resolution) : 4, a = (Number(yaw) || 0) * Math.PI / 180;
  const tip = v && pt ? toPixel(v, pt[0] + Math.cos(a) * 0.6, pt[1] + Math.sin(a) * 0.6) : null;   // 방향 = 지도 좌표 0.6 m 앞(지도 origin 회전 포함)
  return <div data-charge-pose style={{ display: 'grid', gap: '10px', minWidth: 0 }}>
    <div className="cpose">
      {pose && <ChargeThumb pose={pose} cancel={cancel} />}
      {now}
      {!open && <span style={{ display: 'inline-flex', gap: '6px', whiteSpace: 'nowrap', marginLeft: 'auto' }}>
        {/* 시안 m5: 「자리 바꾸기」 한 단추(Wi-Fi 바꾸기와 같은 꼴) · 「지우기」 없음(팀장 12/08 13:12) */}
        <button type="button" className="btns" style={{ height: '40px', padding: '0 16px', fontSize: '13.5px', whiteSpace: 'nowrap' }} disabled={busy} onClick={start} data-charge-edit>{pose ? '자리 바꾸기' : '자리 정하기'}</button>
        {/* 「지우기」 = 8830(a4d02400a) 동작 그대로 되살림(304e05b9c 시안 m5 에서 빠짐 · 되던 것은 빼지 않음 · 조정 12/08 22:24) */}
        {pose && <button type="button" className="btns" style={{ height: '40px', padding: '0 16px', fontSize: '13.5px', whiteSpace: 'nowrap' }} disabled={busy} onClick={() => save(null)} data-charge-clear>지우기</button>}</span>}
    </div>
    {open && <div role="group" aria-label="충전 자리 고르기" data-charge-pick style={{ display: 'grid', gap: '6px' }}>
      <div className="fh-row" style={{ alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        {t.tree && !places.length ? null : <Pick label="충전 자리 층" style={{ flex: '1 1 160px', minWidth: 0 }} value={floor} onChange={(v) => { setFloor(v); setPt(null); setNote(''); }} attrs={{ 'data-charge-floor': '' }}
          items={[{ value: '', label: '층 고르기' }, ...placeLabels(places, (p) => `${p.building.name} ${floorName(p.floor.name)}`).map((label, i) => ({ value: places[i].floor.id, label }))]} />}
        <label className="mu" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>방향
          <input className="fld" type="number" inputMode="numeric" step={15} style={{ width: '72px' }} aria-label="충전 자리 방향 (도)" value={yaw} onChange={(e) => setYaw(e.target.value)} data-charge-yaw />°</label>
        <span style={{ display: 'inline-flex', gap: '6px', whiteSpace: 'nowrap' }}>
          <button type="button" className="btn pri" disabled={busy || !ver} title={!floor ? CHARGE_NO_FLOOR : !ver ? CHARGE_NO_MAP : undefined} onClick={ok} data-charge-save>저장</button>
          <button type="button" className="btn" onClick={() => { setOpen(false); setNote(''); }} data-charge-cancel>취소</button></span>
      </div>
      {t.tree && !places.length ? <p className="mu" style={HINT} role="status" data-charge-hint>{CHARGE_NO_PLACE}</p>
        : !ver && !note && (floor ? <p className="fh-msg" role="alert" data-charge-why>{CHARGE_NO_MAP}</p> : <p className="mu" style={HINT} role="status" data-charge-hint>{CHARGE_NO_FLOOR}</p>)}
      {v && <div data-charge-mapbox>
        <MapFrame ref={svg} {...look} edit role="img" aria-label="충전 자리 지도" data-charge-map onPointerDown={down} style={{ display: 'block', width: '100%', height: '220px', cursor: 'crosshair' }}>
          <MapImage id={v.id} width={v.width} height={v.height} />
          {at && <g data-charge-mark style={{ pointerEvents: 'none' }}>
            <circle cx={at[0]} cy={at[1]} r={r} style={{ fill: 'var(--accent)', stroke: 'var(--bg)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" />
            <line x1={at[0]} y1={at[1]} x2={tip![0]} y2={tip![1]} style={{ stroke: 'var(--accent)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" /></g>}
        </MapFrame></div>}
      {note && !HINTS.has(note) ? <p className="fh-msg" role="alert" data-charge-why>{note}</p>
        : (note || (v && !pt)) && <p className="mu" style={HINT} role="status" data-charge-hint>{note || CHARGE_PICK}</p>}   {/* 안내(찍기 · 층 고르기)는 오류가 아님: 흐린 글 · status (reviewer 18:46 · 조정 18:55) */}
    </div>}
  </div>;
}
