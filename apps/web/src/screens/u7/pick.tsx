// 지도 탭 첫 화면 = 시안 u7_1(고르기) · u7_2(관리). 시안 body 를 JSX 로 옮김(태그 · class · 순서 · 글 그대로, 시안 머리줄 .bar 는 앱 머리줄 몫).
// 고정 글 자리는 서버 나무(장소 · 건물 · 층) · 지도 판 값으로만. 서버에 없는 값(점 개수 · 내려받기)은 칸을 비우거나 그 칸을 뺀다.
// 스캔은 u7_6, 기존 층 올리기는 오른쪽 칸, 새 현장 3D 파일은 관리에서 등록과 함께 저장.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { DEMO_LOCK, demoLocked } from '../../demo';
import { Lock } from '../mapscen';
import type { MapFloor, MapSite, MapVersion, TrashItem } from '../../../../contracts/ts';
import { ApiFail, api } from '../../api';
import { inApp } from '../../screens';
import { useLang, type Lang } from '../../lang';
import { Map3D, modelOf } from '../map3d';
import { factoryDemo } from '../mapbase';
import { factoryFrame } from '../u4/simcam';
import { ClayMap } from './clay';
import { areaText, byLevel, purposeOf, howMade, isVersion, md, meters, nogo, picFloor, placeFail, floorTaken, type Kind, type Msg, type Place, type useTree } from '../maps';
import { Thumb } from '../mapthumb';
import { voxelOf } from '../voxelmap';
import { CloudPreview, CloudTop, readCloud, useVoxelCloud, type CloudFile } from './cloud-preview';
import { mapName, mapText } from './map-names';
import { EmptyArt as Art } from '../../emptyart';
import { AddFloor, FloorFlow } from './floorflow';
import { PERSP_CAM, fieldScan, useDarkBg, useRender, useRenderRoot } from './renders';
import type { Robot, User } from '../../fake';

import '../../proto/ui.pv.css';
import '../../proto/pc.pv.css';
import '../../proto/light.pv.css';
import './u7.css';

export const light = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
export const ic = (w: number, d: ReactNode, style = {}) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${w}px`, height: `${w}px`, ...style }}>{d}</svg>;
const PIN = <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></>;
const PLUS = <><path d="M5 12h14" /><path d="M12 5v14" /></>;
const CHEV = <path d="m6 9 6 6 6-6" />;
export const CUBE = <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>;
export const LAYERS = <><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" /><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" /></>;
const CLOCK = <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>;
const DOTS = <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>;
const BAN = <><circle cx="12" cy="12" r="10" /><path d="M4.929 4.929 19.07 19.071" /></>;
export const HIST = <><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></>;
export const EDIT = <><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /><path d="m15 5 4 4" /></>;
const TRASH = <><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></>;
const MOUNT = <path d="m8 3 4 8 5-5 5 15H2L8 3z" />;
const FOLDER = <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />;
const DOWN = <><path d="M12 15V3" /><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /></>;
const LOCK = <><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>;
const UP = <><path d="M12 13v8" /><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" /><path d="m8 17 4-4 4 4" /></>;

/** 시안 꼬리표: 실측 지도(현장 스캔 · 초록) · 가져온 지도(파일) · 시험 지형(점선 · 직접 만든 지형) — 서버 판 출처로 */
export const tagOf = (v: MapVersion): [string, string] => { const o = opt(v).origin_kind;
  if (o === 'FIELD_SCAN') return ['tag m', '실측 지도']; if (o === 'IMPORTED') return ['tag', '가져온 지도']; if (o === 'TEST_TERRAIN') return ['tag d', '시험 지형'];
  return v.provenance === 'SIMULATION' ? ['tag d', '시험 지형'] : v.source === 'SLAM' ? ['tag m', '실측 지도'] : ['tag', '가져온 지도']; };

/** 계약 검토 중인 칸(app-lx 23:27 · 서버에 아직 없음): 있으면 쓰고 없으면 지금처럼 비움. 계약 ts 에 들어오면 이 읽기 틀은 지움 */
type SiteOpt = { region?: 'DOMESTIC' | 'OVERSEAS' | 'TEST' | null; scan_plan?: string | null; sort_order?: number | null };
type VerOpt = { point_count?: number | null; area_m2?: number | null; origin_kind?: 'FIELD_SCAN' | 'IMPORTED' | 'TEST_TERRAIN' | null; captured_on?: string | null;
  /** 3DGS 가 쓴 카메라 컬러 프레임 수(서버 fix/map-versions-srv-1203 · splat.json frames) */ splat_frames?: number | null };
const sopt = (s: MapSite) => s as MapSite & SiteOpt;
const opt = (v: MapVersion) => v as MapVersion & VerOpt;
const REGION: Record<string, string> = { DOMESTIC: '국내', OVERSEAS: '해외', TEST: '시험' };
/** 임시 표(조정 23:39 · 00:00): 서버 sort_order · region 이 아직 없어 시안 u7_1 현장 순서 · 지역을 이름으로 고정. 서버 칸이 오면 서버 값이 이기고 이 표는 지움 */
const PROTO_SITES: [string, 'DOMESTIC' | 'OVERSEAS' | 'TEST' | null][] = [['큰 공장', 'DOMESTIC'], ['지하 공동구', 'DOMESTIC'], ['해외 플랜트', 'OVERSEAS'], ['장애물 경기장', 'TEST'], ['무너진 현장', 'TEST'],
  ['조선대 IT융합대학', null], ['인공지능사관학교', null]];
export const regionKey = (s: MapSite) => sopt(s).region ?? PROTO_SITES.find(([n]) => n === s.name)?.[1] ?? null;
export const regionOf = (s: MapSite) => REGION[regionKey(s) ?? ''] ?? '';
/** 층 단위(시안 u7_1 「2 층」 · 「2 구간」): 층 이름이 모두 「구간 …」 이면 구간, 아니면 층 */
export const unitOf = (floors: { name: string }[]) => (floors.length && floors.every((f) => /^구간/.test(f.name)) ? '구간' : '층');
const placeCount = (count: number, kind: '건물' | '층' | '구간', lang: Lang) =>
  lang === 'en' ? `${count} ${{ 건물: 'building', 층: 'floor', 구간: 'section' }[kind]}${count === 1 ? '' : 's'}` : `${count} ${kind}`;
/** 점 수 글(시안 u7 꼴 「9.6 억 점」 · 「1.1 억 점」 · 「3,400 만 점」 · 「8,200 점」) · 칸 없으면 '' */
/** 현장 줄 오른쪽 = 그 건물의 지도 수(머리 「지도 N 개」 의 한 줄 몫). 숫자만 두지 않는다(팀장 12/03 22:30) */
export const mapCount = (n: number, lang: Lang) => (lang === 'en' ? `${n} map${n === 1 ? '' : 's'}` : `지도 ${n} 개`);
export const pointsText = (v: MapVersion) => { const n = opt(v).point_count; if (typeof n !== 'number' || n <= 0) return '';
  if (n >= 1e8) return `${Math.round(n / 1e7) / 10} 억 점`; if (n >= 1e4) return `${Math.round(n / 1e4).toLocaleString('ko-KR')} 만 점`; return `${n.toLocaleString('ko-KR')} 점`; };
/** 카메라 사진 글(시안 u7_3 「사진 1,284 장」) · 서버 splat_frames 없으면 '' */
export const framesText = (v: MapVersion) => { const n = opt(v).splat_frames; return typeof n === 'number' && n > 0 ? `사진 ${n.toLocaleString('ko-KR')} 장` : ''; };
/** 넓이: 서버 area_m2 가 있으면 그것, 없으면 판 크기로 셈 · 날짜: captured_on 이 있으면 그것, 없으면 판 만든 날 */
export const areaOf = (v: MapVersion) => { const a = opt(v).area_m2; return typeof a === 'number' && a > 0 ? areaText(a) : meters(v).area; };
export const dateOf = (v: MapVersion) => md(opt(v).captured_on || v.created_at);
const ORIGIN_HOW: Record<string, string> = { FIELD_SCAN: '현장 스캔', IMPORTED: '파일 올림', TEST_TERRAIN: '시험 지형' };
const howOf = (v: MapVersion) => ORIGIN_HOW[opt(v).origin_kind ?? ''] ?? howMade(v);
/** 스캔 예정 글(장소 scan_plan) · 없으면 '' */
export const planText = (s: MapSite) => { const p = sopt(s).scan_plan?.trim(); return p ? (p.includes('예정') ? p : `스캔 예정 ${p}`) : ''; };

/** 관리 칸 손: 이름 바꾸기 · 휴지통 · 만들기 (Maps 의 같은 함수 — 서버 저장 · 안내 · 확인 칸은 edits) */
export type Ed = { own: (s: Place['site']) => boolean; busy: boolean; edits: ReactNode;
  /** 줄 안 이름(층은 층 번호도) 저장 · 실패 까닭('' = 됨) */
  save: (kind: 'sites' | 'buildings' | 'floors', id: string, name: string, level?: string) => Promise<string>;
  /** 휴지통으로(안쪽 층 · 건물부터) · 실패 까닭('' = 됨) */
  trash: (kind: 'sites' | 'buildings' | 'floors', x: { id: string; name: string; buildings?: MapSite['buildings']; floors?: MapFloor[] }) => Promise<string>;
  add: (kind: 'sites' | 'buildings' | 'floors', parent?: { id: string; name: string }) => void };

/** 지도 빈 칸 하나(시안 u11_7 · .empty 짜임): 그림(EmptyArt) · 제목 · 한 줄 · 단추(children).
 *  지도 0 개 칸(data-empty="map" · 「현장 · 층 추가」)과 지도 탭 미리 보기의 판 없는 층(data-empty="pick-floor" · 「지도 스캔」 + 「파일 올리기」)이 같이 씀 */
export function MapEmpty({ kind, className, style, title, why, children }: { kind: string; className: string; style: CSSProperties; title: string; why?: string; children?: ReactNode }) {
  return <div className={className} style={style} aria-label={title} data-empty={kind}>
    <EmptyArt className="art" />
    <h2>{title}</h2>{why && <p>{why}</p>}{children}</div>;
}
/** role=button 칸의 Enter · Space = 누름 */
const press = (go: () => void) => ({ onClick: go, onKeyDown: (e: { key: string; target: EventTarget; currentTarget: EventTarget; preventDefault: () => void }) => {
  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(); }
} });
/** 층 줄 썸네일: 컬러 렌더 위 그림이 있으면 그것(renders.ts), 없으면 판 썸네일 */
// 층 줄 썸네일 = 위에서 내려다본 컬러 탑(top.mini · 팀장 12/03 22:30 owner-2230/257 · 258 「모든 현장 · 층 컬러 탑뷰」). 탑이 없을 때만 퍼스펙 → 판 썸네일.
export function RenderThumb({ id, v }: { id: string; v?: MapVersion }) {
  const root = useRenderRoot(v), key = root ?? (v ? undefined : id);   // 되돌린 판 · 편집 저장한 판 = 렌더가 있는 앞 판의 렌더(renderRoot)
  const persp0 = useRender(key, 'persp', v?.copied_from_id), full0 = useRender(key, 'top', v?.copied_from_id);
  const persp = root === null ? null : persp0, full = root === null ? null : full0;
  // 층 줄은 위에 얹는 표시가 없어 목록 전용 자른 그림(thumb · 지형 범위로 칸 꽉)을 먼저. 없으면 판 사각 그대로인 top(00:15 조정)
  const cut = useRender(full ? key : undefined, 'thumb', v?.copied_from_id), topRaw = full && cut !== null ? cut ?? full : full === undefined ? undefined : null;
  const topDark = useDarkBg(topRaw, !!v && fieldScan(v)), top = topRaw && topDark === null ? null : topDark;   // 실측 판 Top 둘레 흰 바탕 = 카드 톤(새 임무 카드와 같은 useDarkBg · thumb 이 이미 어두우면 그대로)
  // 렌더가 없는 3D 지도 파일 판(voxel_map) = 서버 칸으로 위에서 본 높이색 점(지도 다듬기 29 · 평면 점유 그림 대신) · 받는 동안 · 실패면 판 썸네일
  const cells = useVoxelCloud(persp === undefined && top === undefined && v && voxelOf(v) ? v.id : undefined);
  return persp === null || top === null ? null : top ? <img className="u7-render" src={top} alt="" data-render="top" />
    : persp ? <img className="u7-render" src={persp} alt="" data-render="persp" /> : cells ? <CloudTop cloud={cells} /> : <Thumb id={id} v={v} />;
}
/** 판 없는 층 썸네일 = 같은 그림 작게(.empty .art 밝은 판 색 규칙을 그대로 받음) */
const ThArt = () => <div className="th empty" data-th-art><EmptyArt className="art" /></div>;
/** 지도 없음 그림(팀장 12:29 · assets/art/empty/final map_dark · map_light 를 웹용 webp 로): 큰 빈 칸 · 층 줄 · 관리 줄 썸네일이 모두 같은 그림 */
/** 빈 상태 그림 = W64 생성 그림(emptyart · 절대 주소) 하나. 지도 탭은 map 그림 */
export const EmptyArt = ({ className }: { className?: string }) => <Art kind="map" className={className} />;
const EmptyThumb = () => <EmptyArt className="th-none-art" />;
/** 판 없는 층 줄 = 늘 빈 그림. 지도 자료(스캔 · 올린 지도 · 렌더)가 없는 층에 렌더 목록 thumb 을 쓰지 않는다
 *  (팀장 12/07 02:35 「조선대-HESAI-check 는 스캔 안 한 빈 층」 · 01:12 층 id thumb 규칙을 거둠) */
export function FloorArt(_: { fid: string }) {
  return <ThArt />;
}
const levelName = (n: number) => (n < 0 ? `지하 ${-n}층` : `${n}층`);
const BAD_LEVEL = '층 번호는 -1000~1000 사이 정수로 입력하세요(지하 1층 = -1).';
/** 새 현장 등록(팀장 11/30 02:43 · 6 · 10): 현장 이름 + 첫 층 하나. 첫 건물은 현장과 같은 이름으로 등록한다.
 *  오른쪽 = 등록하면 왼쪽 목록에 들어갈 모습(이름 · 층) 미리 보기, 3D 지도 파일을 골랐으면 그 파일 미리 보기. 다 된 단계는 다시 시도할 때 그대로 둔다 */
function AddPlace({ cloud: cloud0, cancel, done, close, again, onBusy }: { cloud?: CloudFile;
  cancel?: AbortSignal; done: (floor: MapFloor, imported?: MapVersion, scan?: boolean) => void; close: () => void; again: () => void; onBusy: (busy: boolean) => void }) {
  const lang = useLang();
  // 지도 파일(있으면) = 등록 칸 안에서 놓기 · 고르기(B1 확정 4 절 · 시안 m4a · m4b). 서버가 받는 3D 지도 파일은 .pcd · .ply
  const [cloud, setCloud] = useState(cloud0), [reading, setReading] = useState(false), [fileErr, setFileErr] = useState(''), [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null), pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), []);
  const pickFile = async (file: File) => {
    if (demoLocked()) return;   // 데모: 파일 올리기는 서버 · 게이트웨이도 막는다 (칸은 회색 잠금 + 까닭)
    pending.current?.abort();
    const load = new AbortController(); pending.current = load;
    setReading(true); setFileErr('');
    try { const c = await readCloud(file, load.signal); setCloud(c); setMapTitle((t) => t || file.name.replace(/\.(pcd|ply)$/i, '').slice(0, 40)); }
    catch (error) { if (!load.signal.aborted) setFileErr((error as Error).message); }
    finally { if (!load.signal.aborted) setReading(false); }
  };
  const [site, setSite] = useState('');
  const [name, setName] = useState(''), [level, setLevel] = useState('1');
  const [mapTitle, setMapTitle] = useState(() => cloud0?.file.name.replace(/\.(pcd|ply)$/i, '').slice(0, 40) ?? '');
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false);
  const prog = useRef<{ site?: string; building?: string; floor?: MapFloor }>({});
  const saving = useRef(false);
  const title = '새 현장 등록';
  const n = Number(level);
  const defaultName = lang === 'en' ? mapName(levelName(n), lang) : levelName(n);
  const floorName = name.trim() || levelName(n);
  const nameError = (value: string) => (!value.trim() ? '이름을 입력하세요.' : /[\p{Cc}\p{Cf}]/u.test(value) ? '이름에 줄바꿈·탭 같은 보이지 않는 글자는 쓸 수 없습니다.' : '');
  /** scan = 등록 뒤 그 층 스캔 화면(파일이 없을 때 「등록」 · 「등록하고 스캔하기」) */
  const save = async (e: FormEvent | null, scan = !cloud) => {
    e?.preventDefault();
    if (saving.current || uncertain || reading) return;
    const why = nameError(site) || nameError(name || floorName) ||
      (!/^\s*-?\d+\s*$/.test(level) || Math.abs(n) > 1000 ? BAD_LEVEL : '') || (cloud && nameError(mapTitle));
    if (why) return setErr(why);
    const progress = prog.current;
    saving.current = true; setBusy(true); onBusy(true); setErr('');
    let kind: Kind = 'sites';
    const floorData = { name: floorName, level: n };
    try {
      if (!progress.site) {
        progress.site = (await api.createSite(site.trim(), 'REAL', cancel))?.id;
        if (!progress.site) throw new ApiFail(0, 'BAD_BODY', '');
      }
      kind = 'buildings';
      if (!progress.building) {
        progress.building = (await api.createBuilding(progress.site, site.trim(), cancel))?.id;
        if (!progress.building) throw new ApiFail(0, 'BAD_BODY', '');
      }
      kind = 'floors';
      if (!progress.floor) {
        try {
          const floor = await api.createFloor(progress.building, floorData, cancel);
          if (!floor?.id || floor.building_id !== progress.building) throw new ApiFail(0, 'BAD_BODY', '');
          progress.floor = floor;
        } catch (error) {
          const x = error as ApiFail;
          if (x.code !== 'FLOOR_LEVEL_EXISTS') throw x;
          const tree = await api.sites(cancel);
          const registered = tree.items.find((s) => s.id === progress.site)?.buildings.find((b) => b.id === progress.building)?.floors.find((f) => f.level === n);
          if (!registered) throw x;
          if (registered.name !== floorName) { setErr(floorTaken(mapName(registered.name, lang))); return; }
          progress.floor = registered;
        }
      }
      let saved: MapVersion | undefined;
      if (cloud) {
        if (progress.floor.approved_version_id) {
          throw new ApiFail(409, 'STALE', '이 층에 이미 지도가 있습니다. 목록에서 확인하세요.');
        }
        const imported = await api.voxelUpload(progress.floor.id, cloud.file, { name: mapTitle.trim(), format: cloud.format, base: null }, cancel);
        if (!isVersion(imported?.map) || imported.map.floor_id !== progress.floor.id || imported.map.status !== 'APPROVED') {
          throw new ApiFail(0, 'BAD_BODY', '업로드 결과를 확인하지 못했습니다. 층의 저장 기록을 확인하세요.');
        }
        saved = imported.map;
      }
      done(progress.floor, saved, !saved && scan);
    } catch (error) {
      const x = error as ApiFail;
      if (x.code !== 'CANCELED') {
        if (!x.status && kind !== 'floors') {
          setUncertain(true);
          setErr('등록 결과를 확인하지 못했습니다. 관리 목록에서 현장을 확인하세요.');
        } else setErr(progress.floor ? (x.code === 'STALE' ? '이 층에 이미 지도가 있습니다. 목록에서 확인하세요.'
          : `현장과 층을 저장했습니다. 파일을 올리지 못했습니다. ${x.message}`) : placeFail(x, kind));
      }
    } finally {
      again();
      saving.current = false; setBusy(false); onBusy(false);
    }
  };
  const field = (label: string, value: string, change: (value: string) => void, more: React.InputHTMLAttributes<HTMLInputElement> = {}) =>
    <label className="fh-field u7-register-field"><span>{label}</span><input className="inp" maxLength={128} value={value} onChange={(e) => change(e.target.value)} {...more} /></label>;
  const shown = site.trim() || mapText('새 현장', lang), floorShown = name.trim() ? name.trim() : defaultName;
  return <>
    <form className="pane u7-register" aria-label={title} data-add-pane onSubmit={save} noValidate>
      <header><h2 className="ttl">{title}</h2><p className="mu2">{cloud ? '이 3D 지도를 둘 현장 이름과 층을 정하세요.' : '현장 이름과 첫 층을 정하면 그 층에 지도를 스캔하거나 올릴 수 있습니다.'}</p></header>
      {field('현장 이름', site, setSite, { autoFocus: true, disabled: busy || !!prog.current.site, placeholder: mapText('예: 큰 공장', lang) })}
      <div className="u7-floor-fields">
        {field('층 이름', name, setName, { disabled: busy || !!prog.current.floor, placeholder: defaultName })}
        {field('층 번호', level, setLevel, { disabled: busy || !!prog.current.floor, inputMode: 'numeric', maxLength: 6 })}
      </div>
      <p className="mu2">지하 1층은 -1을 입력하세요. 층은 등록한 뒤 관리에서 더 넣습니다.</p>
      <div className="u7-register-field"><span>지도 파일 (있으면)</span>
        <input ref={fileInput} type="file" accept=".pcd,.ply" className="u7-hide" tabIndex={-1} aria-label="3D 지도 파일" data-new-cloud-file
          onChange={(e) => { const file = e.currentTarget.files?.[0]; if (file) void pickFile(file); e.currentTarget.value = ''; }} />
        <div className={`u7-drop${cloud ? ' on' : ''}${over ? ' over' : ''}`} role="button" tabIndex={busy ? -1 : 0} aria-disabled={busy || demoLocked() || undefined} title={demoLocked() ? DEMO_LOCK.upload : undefined} data-add-drop data-demo-lock={demoLocked() || undefined}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const file = e.dataTransfer.files?.[0]; if (file && !busy) void pickFile(file); }}
          {...press(() => { if (!busy && !demoLocked()) fileInput.current?.click(); })}>
          {cloud ? <><span className="u7-drop-ic">{ic(26, CUBE)}</span><span className="u7-drop-copy"><b translate="no">{cloud.file.name}</b>
            <small>{`${(cloud.file.size / 1048576).toFixed(cloud.file.size < 10485760 ? 1 : 0)} MB · 3D 지도 · ${cloud.count.toLocaleString('ko-KR')} 점`}</small>
            <small className="u7-drop-ok">등록하면 이 층의 지도가 됩니다</small></span><span className="u7-drop-swap">바꾸기</span></>
            : demoLocked() ? <><b>지도 파일 올리기 잠김</b><small>{DEMO_LOCK.upload}</small></>
            : <><b>{reading ? '파일을 읽는 중' : '지도 파일을 여기에 놓기'}</b><small>.pcd · .ply · 파일이 없어도 등록할 수 있습니다</small></>}
        </div></div>
      {fileErr && <p role="alert" className="u7-register-error">{fileErr}</p>}
      {!cloud && <div className="u7-drop-hint"><b>올릴 지도가 없나요?</b><span className="mu2">등록한 뒤 이 층을 로봇으로 스캔합니다</span></div>}
      {cloud && field('지도 이름', mapTitle, setMapTitle, { disabled: busy, maxLength: 40 })}
      {err && <p role="alert" className="u7-register-error">{err}</p>}
      <p className="mu2 u7-register-foot">{cloud ? '등록하면 목록에 썸네일과 3D 보기가 바로 생깁니다.' : '파일이 없으면 등록 뒤 스캔 화면으로 이어집니다.'}</p>
      <footer className="row">
        <button type="submit" className="btnp" disabled={busy || uncertain || reading} data-add-save>{busy ? '저장 중' : '등록'}</button>
        <button type="button" className="btns" disabled={busy} onClick={close} data-add-close>취소</button>
      </footer>
    </form>
    {cloud ? <CloudPreview cloud={cloud} /> : <section className="pane u7-register-preview u7-site-preview" aria-label="등록 미리 보기" data-add-preview>
      <h2 className="ttl">미리 보기</h2>
      <p className="mu2">등록하면 왼쪽 현장 목록에 이렇게 들어갑니다.</p>
      <div className="site on" data-add-preview-site><span className="av">{ic(19, PIN)}</span>
        <span className="u7-site-copy"><span translate={site.trim() ? 'no' : undefined}>{shown}</span><small>{placeCount(1, '층', lang)}</small></span><span className="mu2">0</span></div>
      <div className="frow on" data-add-preview-floor><ThArt /><div style={{ flex: 1, minWidth: 0 }}><div className="row" style={{ gap: '10px' }}><b translate={name.trim() ? 'no' : undefined}>{floorShown}</b></div></div></div>
      {/* 「다음: 지도 스캔 또는 파일 올리기」 · 「로봇으로 스캔하거나 파일을 올릴 수 있습니다」 는 왼쪽 머리 글과 같은 말이라 뺌(R-01 · TABS 11/30) */}
      <MapEmpty kind="site-registration" className="empty u7-site-preview-art" style={{}} title="첫 지도 만들기" why={demoLocked() ? DEMO_LOCK.floor : '로봇으로 스캔하거나 왼쪽에 지도 파일을 놓습니다'}>
        <div className="row u7-empty-actions"><button type="button" className="btnp" disabled={busy || uncertain} aria-disabled={demoLocked() || undefined} title={demoLocked() ? DEMO_LOCK.scan : undefined} data-add-scan data-demo-lock={demoLocked() || undefined} onClick={() => { if (!demoLocked()) void save(null, true); }}>{demoLocked() && <Lock />}등록하고 스캔하기</button>
          <button type="button" className="btns" disabled={busy || uncertain} data-add-later onClick={() => void save(null, false)}>나중에</button></div></MapEmpty>
    </section>}
  </>;
}

/** 「기존 층에 지도 올리기」 층 고르기(시안 u7_1 층 줄 .frow 결): 현장별 층 줄 · 누르면 그 층 올리기 화면. 펼침 목록 · 옛 장소 나무 없음 */
export function FloorPick({ places, vers, pick }: { places: Place[]; vers: Record<string, MapVersion>; pick: (floor: string) => void }) {
  const lang = useLang();
  const sites = [...new Map(places.map((p) => [p.site.id, p.site])).values()];
  return <div className="u7-floor-pick" role="group" aria-label="지도 올릴 층" data-floor-pick>
    <p className="mu2">지도를 올릴 층을 고르세요. 새 현장은 지도 탭 「추가」 에서 등록합니다.</p>
    {sites.map((st) => <section key={st.id} aria-label={mapName(st.name, lang)}><div className="h3">{mapName(st.name, lang)}</div>
      {places.filter((p) => p.site.id === st.id).map(({ building: b, floor: f }) => { const x = f.approved_version_id ? vers[f.approved_version_id] : undefined, [tc, tt] = x ? tagOf(x) : ['', ''];
        return <button type="button" key={f.id} className="frow" data-pick-floor={f.id} onClick={() => pick(f.id)}>
          {f.approved_version_id ? <div className="th"><Thumb id={f.approved_version_id} v={x} /></div> : <ThArt />}
          <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}><div className="row" style={{ gap: '10px' }}><b>{st.name === b.name ? '' : `${mapName(b.name, lang)} · `}{mapName(f.name, lang)}</b>{x && <span className={tc}>{tt}</span>}</div>
            {x && <div className="meta"><span>{dateOf(x)} · v{x.number}</span><span>{mapText('올리면 새 버전이 됩니다', lang)}</span></div>}</div>
          {ic(18, CHEV, { transform: 'rotate(-90deg)', color: '#9aa19d' })}</button>; })}</section>)}
    {!places.length && <p className="mu2">지도를 올릴 실제 현장 층이 없습니다. 지도 탭 「추가」 로 새 현장을 먼저 등록하세요.</p>}
  </div>;
}

/** 층 겹친 그림(시안 u7_1 가운데 아래 svg 값 그대로): 위층이 위, 고른 층만 민트. 누르면 그 층.
 *  W60(팀장 12:29): 층 수와 관계없이 같은 자리 · 같은 크기(1층 = 판 하나). 층이 많으면 판 사이만 좁힌다 */
function Stack({ floors, sel, pick }: { floors: MapFloor[]; sel?: string; pick: (id: string) => void }) {
  const lang = useLang();
  const l = byLevel(floors), step = l.length > 1 ? Math.min(78, 190 / (l.length - 1)) : 0;
  return <svg viewBox="0 0 760 330" style={{ display: 'block', width: '100%', height: '100%', maxHeight: '300px' }} role="group" aria-label="층 겹친 그림">
    {l.map((f, i) => { const y = 250 - i * step, on = f.id === sel, line = on ? '#00c389' : 'rgba(255,255,255,.22)';
      return <g key={f.id} data-stack={f.id} className={on ? 'sk on' : 'sk'} onClick={() => pick(f.id)} style={{ cursor: 'pointer' }}>
        <polygon points={`60,${y} 300,${y + 60} 300,${y + 72} 60,${y + 12}`} fill="rgba(255,255,255,.05)" stroke={line} strokeWidth="1" className="sk-l" />
        <polygon points={`300,${y + 60} 540,${y} 540,${y + 12} 300,${y + 72}`} fill="rgba(0,0,0,.25)" stroke={line} strokeWidth="1" className="sk-r" />
        <polygon points={`60,${y} 300,${y - 60} 540,${y} 300,${y + 60}`} fill={on ? 'rgba(0,195,137,.28)' : 'rgba(255,255,255,.06)'} stroke={line} strokeWidth={on ? 1.6 : 1} className="sk-t" />
        <path d={`M540 ${y}h30`} stroke={line} strokeWidth="1" className="sk-ln" />
        {(step === 0 || step >= 24 || on || i === 0 || i === l.length - 1) && <text className="sk-tx" x="580" y={y + 7} fontSize="19" fontWeight={on ? 800 : 600} fill={on ? '#00c389' : '#9aa19d'}>
          <title>{mapName(f.name, lang)}</title>{mapName(f.name, lang).split(' · ')[0]}</text>}</g>; })}</svg>;
}

/** 받은 바이트를 파일로 내려받기 */
const saveAs = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const fileName = (where: string, v: MapVersion, ext: string) => `${where.replace(/[\\/:*?"<>|]+/g, '').replace(/\s*·\s*/g, '_').replace(/\s+/g, '')}_v${v.number}.${ext}`;
/** 관리 「지도 받기」(B1 확정 6 절 · 시안 m6): 고른 층의 지금 지도를 파일로. 3D 모형(.glb)은 판에 모형이 있을 때만 · 평면도(.png)는 늘.
 *  점 지도(.pcd)는 서버에 내려받는 길이 없어 단추를 두지 않음 */
function GetMap({ got, empty, cancel }: { got?: { where: string; v: MapVersion }; /** 관리에서 고른 지도 없는 층 이름(받기 단추 잠금) */ empty?: string; cancel?: AbortSignal }) {
  const [busy, setBusy] = useState(''), [err, setErr] = useState('');
  useEffect(() => { setErr(''); }, [got?.v.id]);
  const run = async (k: 'glb' | 'png') => {
    if (!got || busy) return;
    setBusy(k); setErr('');
    try {
      if (k === 'glb') saveAs(new Blob([await api.model(got.v.id, cancel)], { type: 'model/gltf-binary' }), fileName(got.where, got.v, 'glb'));
      else { const r = await fetch(api.imageUrl(got.v.id), { credentials: 'include', signal: cancel }); if (!r.ok) throw new ApiFail(r.status, 'HTTP', `평면도를 받지 못했습니다(${r.status}).`); saveAs(await r.blob(), fileName(got.where, got.v, 'png')); }
    } catch (e) { const x = e as ApiFail; if (x.code !== 'CANCELED' && (e as Error).name !== 'AbortError') setErr(x.message || '파일을 받지 못했습니다.'); }
    finally { setBusy(''); }
  };
  return <div className="pane" style={{ left: '1132px', top: '400px', right: '24px', height: '300px', padding: '22px 22px', display: 'flex', flexDirection: 'column' }} data-manage-get>
    <div className="row" style={{ gap: '10px' }}><span style={{ color: 'var(--pr3)', display: 'flex' }}>{ic(20, DOWN)}</span><span className="ttl">지도 받기</span></div>
    <p className="mu2" style={{ fontSize: '13.5px', marginTop: '10px', lineHeight: '1.55' }}>{got || empty ? '고른 층의 지금 지도를 파일로 받습니다. 올리기는 「현장 추가」 와 지도 없는 층에서 합니다.' : '가운데에서 지도가 있는 층을 누르면 여기서 그 지도를 받습니다.'}</p>
    {/* 지도 없는 층(팀장 12/06 06:03): 그 층이 골라졌음을 보이고 받기 단추는 잠금 + 짧은 안내 */}
    {!got && empty && <><div className="row u7-get-card" data-get-floor="" data-get-empty><span className="th"><EmptyThumb /></span>
      <span style={{ minWidth: 0 }}><b translate="no">{empty}</b><small className="mu2">아직 지도가 없습니다</small></span></div>
      <div className="row" style={{ gap: '10px', marginTop: 'auto' }}>
        <button type="button" className="btns u7-get-lock" style={{ flex: 1, height: '46px', fontSize: '14px' }} disabled data-get="glb">{ic(15, LOCK)}3D 지도 받기 (.glb)</button>
        <button type="button" className="btns u7-get-lock" style={{ flex: 1, height: '46px', fontSize: '14px' }} disabled data-get="png">{ic(15, LOCK)}평면도 받기 (.png)</button></div>
      <p className="mu2" style={{ fontSize: '12.5px', margin: '8px 0 0' }} data-get-why>지도를 만든 뒤 받을 수 있습니다.</p></>}
    {got && <div className="row u7-get-card" data-get-floor={got.v.floor_id}><span className="th"><RenderThumb id={got.v.id} v={got.v} /></span>
      <span style={{ minWidth: 0 }}><b translate="no">{got.where} · v{got.v.number}</b><small className="mu2">{[modelOf(got.v) ? '3D 지도' : '', '평면도'].filter(Boolean).join(' · ')}</small></span></div>}
    {err && <p className="mu2" role="alert" style={{ fontSize: '12.5px', margin: '8px 0 0' }}>{err}</p>}
    {got && <div className="row" style={{ gap: '10px', marginTop: 'auto' }}>
      {modelOf(got.v) && <button type="button" className="btns" style={{ flex: 1, height: '46px', fontSize: '14px' }} disabled={!!busy} data-get="glb" onClick={() => void run('glb')}>{busy === 'glb' ? '받는 중' : '3D 지도 받기 (.glb)'}</button>}
      <button type="button" className="btns" style={{ flex: 1, height: '46px', fontSize: '14px' }} disabled={!!busy} data-get="png" onClick={() => void run('png')}>{busy === 'png' ? '받는 중' : '평면도 받기 (.png)'}</button></div>}
  </div>;
}

/** 휴지통 묶음: 관리 화면의 현장 · 건물 지우기는 층 → 건물 → 현장 순서로 따로 지운다(서버 규칙). 그 셋을 한 줄로 묶는다.
 *  묶는 기준 = 위 항목 이름(parent_name) 이 같고 지운 시각이 2 분 안. 따로따로 지운 것은 그대로 따로 */
export type TrashGroup = { head: TrashItem; kids: TrashItem[] };
const NEAR_MS = 120_000;
export function trashGroups(items: TrashItem[]): TrashGroup[] {
  const at = (i: TrashItem) => Date.parse(i.archived_at), used = new Set<TrashItem>();
  const near = (a: TrashItem, b: TrashItem) => Math.abs(at(a) - at(b)) <= NEAR_MS;
  const under = (top: TrashItem, kind: TrashItem['kind']) => items.filter((x) => !used.has(x) && x.kind === kind && x.parent_name === top.name && near(x, top));
  const out: TrashGroup[] = [];
  for (const i of items) {
    if (used.has(i) || (i.kind !== 'site' && i.kind !== 'building')) continue;
    const blds = i.kind === 'site' ? under(i, 'building') : [i];
    blds.forEach((b) => used.add(b));
    const floors = blds.flatMap((b) => { const f = under(b, 'floor'); f.forEach((x) => used.add(x)); return f; });
    used.add(i);
    out.push({ head: i, kids: [...(i.kind === 'site' ? blds : []), ...floors] });
  }
  for (const i of items) if (!used.has(i)) out.push({ head: i, kids: [] });
  // 목록 순서 = 서버 순서(최근 먼저) · 묶음은 머리 자리
  const pos = new Map(items.map((x, k) => [x, k]));
  return out.sort((a, b) => Math.min(pos.get(a.head)!, ...a.kids.map((k) => pos.get(k)!)) - Math.min(pos.get(b.head)!, ...b.kids.map((k) => pos.get(k)!)));
}

/** 관리 칸 휴지통(시안 u7_2 오른쪽 아래): 서버 휴지통 목록 그대로 · 「복원」 = 서버 복원. 「30 일 뒤 지움」 은 서버 값이 없어 뺌 */
function TrashPane({ t, cancel, onRestore }: { t: ReturnType<typeof useTree>; cancel?: AbortSignal; onRestore: () => void }) {
  const lang = useLang();
  const [l, setL] = useState<TrashItem[] | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(''), [n, setN] = useState(0);
  /** 시험 지형 짝 층(floor id → 지형 이름): 휴지통 줄에 「합성 지형 · 1층」 대신 「시험 지형 · 이름」(팀장 12/03 22:30 그림 250 · 무엇을 지웠는지 보이게). 못 받으면 층 이름 그대로 */
  const [terr, setTerr] = useState<Record<string, string>>({});
  useEffect(() => {
    const s = new AbortController();
    api.trash(s.signal).then((x) => {
      if (!s.signal.aborted) { setL(x.items.filter((i) => i.kind !== 'scenario')); setErr(''); }
    }, (e: ApiFail) => { if (!s.signal.aborted && e.code !== 'CANCELED') setErr(e.message); });
    api.terrains(s.signal).then((rows) => {
      if (!s.signal.aborted) setTerr(Object.fromEntries(rows.filter((r) => r.floor_id).map((r) => [r.floor_id as string, r.spec.name])));
    }, () => {});
    return () => s.abort();
  }, [n, t.tree]);
  /** 한 번에 지운 묶음 복원 = 서버 규칙 순서(장소 → 건물 → 층) 로 하나씩 */
  const back = (g: TrashGroup) => {
    setBusy(g.head.id);
    const all = [g.head, ...g.kids];
    all.reduce<Promise<unknown>>((p, i) => p.then(() => api.restore(i.kind, i.id, cancel)), Promise.resolve()).then(() => {
      setL((items) => items?.filter((x) => !all.some((i) => i.id === x.id && i.kind === x.kind)) ?? null);
      setErr('');
    }, (e: ApiFail) => { if (e.code !== 'CANCELED') setErr(e.message); })
      .finally(() => { setBusy(''); setN((x) => x + 1); t.again(); onRestore(); });
  };
  return <div className="pane" style={{ left: '1132px', top: '720px', right: '24px', bottom: '24px', padding: '20px 22px', overflowY: 'auto' }} data-manage-trash>
    <div className="row" style={{ gap: '10px' }}><span style={{ color: 'var(--mu2)', display: 'flex' }}>{ic(18, TRASH)}</span><span className="ttl" style={{ fontSize: '18px' }}>휴지통</span>
      {l && <span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }} data-trash-count>{trashGroups(l).length} 개</span>}
      <a className="mu2" style={{ fontSize: '12.5px', marginLeft: 'auto', color: 'var(--mu2)' }} href="#/trash" data-trash-link>모두 보기</a></div>
    {err && <p className="mu2" role="alert" style={{ fontSize: '13px', marginTop: '12px' }}>휴지통을 받지 못했습니다. {err}</p>}
    {!l && !err && <p className="mu2" role="status" style={{ fontSize: '13px', marginTop: '12px' }}>불러오는 중</p>}
    {/* 빈 휴지통 = 「없음」 글 대신 개수(머리 「0 개」) · 지운 것이 어디로 오는지 한 줄(R39 · 팀장 빈 칸 규칙) */}
    {l?.length === 0 && <p className="mu2" style={{ fontSize: '13px', marginTop: '12px' }} data-trash-empty>지운 현장 · 층은 여기서 복원합니다.</p>}
    {l && trashGroups(l).map((g) => {
      const i = g.head, parent = i.parent_name, tn = i.kind === 'floor' ? terr[i.id] : undefined;
      const showParent = parent && i.name !== parent && !i.name.startsWith(`${parent} · `);
      const name = mapName(i.name, lang);
      const nb = g.kids.filter((k) => k.kind === 'building').length, nf = g.kids.filter((k) => k.kind === 'floor').length;
      // 한 번에 지운 현장 · 건물 · 층 = 한 줄(현장과 건물이 같은 이름이면 «테스트» 가 겹쳐 보이던 것 · 다듬기 31 · P42)
      const en = lang === 'en';   // 영어 판 휴지통 줄(LIST 25 · 「건물 · 1 층」 이 한글로 남던 것)
      const what = i.kind === 'site' ? [en ? 'Site' : '현장', nb && nb > 1 ? (en ? placeCount(nb, '건물', lang) : `건물 ${nb}`) : '', nf ? placeCount(nf, '층', lang) : ''].filter(Boolean).join(' · ')
        : i.kind === 'building' && nf ? `${en ? 'Building' : '건물'} · ${placeCount(nf, '층', lang)}` : '';
      return <div key={`${i.kind}-${i.id}`} className="row" style={{ height: '44px', gap: '10px', borderBottom: '1px solid var(--line)', fontSize: '13.5px', fontWeight: 600 }} data-trash-row={i.id} data-trash-kids={g.kids.length || undefined}>
        {tn ? <>{tn}<span className="tag" data-trash-terrain>시험 지형</span></> : showParent ? `${mapName(parent, lang)} · ${name}` : name}<span className="mu2" style={{ fontSize: '12px' }}>{what ? `${what} · ` : ''}{md(i.archived_at)} {i.deleted_by ? `${i.deleted_by.display_name} 지움` : '지움'}</span>
        <button type="button" disabled={!!busy} style={{ marginLeft: 'auto', color: 'var(--pr3)', fontWeight: 700, fontSize: '13px' }} data-trash-restore
          onClick={() => back(g)}>{busy === i.id ? '복원 중' : '복원'}</button></div>;
    })}
  </div>;
}

/** 왼쪽 현장 두 묶음(시안 u7_1): 지도가 있는(또는 시뮬) 건물 = 머리 빈 자리(시안 「국내 · 해외 · 시험」 = 지역 칸, 서버에 아직 없음), 실제 현장(purpose REAL)인데 지도 0 개 = 「실제 현장 · 아직 스캔 전」. 장소 순서 = 서버 목록 */
/** 현장 순서: 서버 sort_order 가 있으면 그것(작은 수 먼저), 없으면 시안 u7_1 순서를 이름으로 고정한 임시 표, 표에 없으면 서버 순서 그대로(조정 23:39 · sort_order 오면 표는 지움) */
const PROTO_ORDER = PROTO_SITES.map(([n]) => n);
export const siteOrder = (sites: MapSite[]) => {
  const key = (st: MapSite, i: number) => { const o = (st as { sort_order?: number | null }).sort_order, k = PROTO_ORDER.indexOf(st.name);
    return [typeof o === 'number' ? 0 : k >= 0 ? 1 : 2, typeof o === 'number' ? o : k >= 0 ? k : i] as const; };
  return sites.map((st, i) => ({ st, k: key(st, i) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1]).map((x) => x.st);
};
export function railGroups(sites: MapSite[], blds: { site: Place['site']; building: Place['building'] }[]) {
  const rows = siteOrder(sites).flatMap((st) => blds.filter((x) => x.site.id === st.id).map((x) => ({ site: st, building: x.building, n: x.building.floors.filter((f) => f.approved_version_id).length })));
  // 세 묶음(팀장 12/05 18:33 승인): 「현장」 = 국내 · 해외 지역 칸이 있고 지도가 있는 곳(큰 공장 · 지하 공동구 · 해외 플랜트),
  // 「실측 현장」 = 지역 칸 없는 실제 현장 또는 지도 0 개(조선대 · 테스트 · 사관학교 · 아직 스캔 전 표시 그대로),
  // 「시뮬레이션」 = 지역 시험(TEST) 또는 시뮬 목적 현장(장애물 경기장 · 무너진 현장). 판이 없어도 시뮬레이션 묶음
  // 시뮬 세계 건물이 실제 현장과 같은 이름이면(장애물 경기장) 먼저 나온 줄 하나만
  const sim = rows.filter((r, i) => (regionKey(r.site) === 'TEST' || (r.site as { purpose?: string }).purpose === 'SIM')
    && !rows.slice(0, i).some((x) => x.building.name === r.building.name));
  const real = rows.filter((r) => !sim.includes(r) && (r.site as { purpose?: string }).purpose !== 'SIM' && regionKey(r.site) !== 'TEST');
  // 「현장」 = 국내 · 해외 지역 칸이 있고 지도가 있는 곳만. 지역 칸이 없으면(실기로 스캔한 곳) 지도가 있어도 「실측 현장」
  const maps = real.filter((r) => r.n && (regionKey(r.site) === 'DOMESTIC' || regionKey(r.site) === 'OVERSEAS')), late = real.filter((r) => !maps.includes(r));
  return [...(maps.length ? [{ key: 'maps', head: '현장', rows: maps, late: false }] : []),
    ...(late.length ? [{ key: 'late', head: '실측 현장', rows: late, late: true }] : []),
    ...(sim.length ? [{ key: 'sim', head: '시뮬레이션', rows: sim, late: false }] : [])];
}

/** 큰 칸: 첫 모습 = 렌더 그림을 칸 가득(u7-render cover · 12/03 팀장이 고른 화면 그대로 · 테마와 상관없이 밝은 톤). 뒤에 같은 카메라의 3D 를 미리 띄워 두고,
 *  끌기 · 휠로 3D 에 손이 처음 닿으면 그림을 내림(그 뒤로는 끌어 돌리기 · 휠 확대) */
export function PerspPane({ src, children }: { src: string; children: (grab: () => void) => ReactNode }) {
  const [live, setLive] = useState(false);
  return <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', background: '#BCBEC0' }} data-persp-pane={live ? '3d' : 'still'}>
    {children(() => setLive(true))}
    {!live && <img className="u7-render" src={src} alt="" data-render="persp" style={{ position: 'absolute', inset: 0, background: '#BCBEC0', pointerEvents: 'none' }} />}
  </div>;
}

export function PickU7({ admin, t, places, vers, choose, note, manage, setManage, ed, cancel, onMeta, onRestore, user, robots, start, children }: { cancel?: AbortSignal; admin: boolean; t: ReturnType<typeof useTree>; places: Place[]; vers: Record<string, MapVersion>;
  user: User; robots: Robot[]; /** 층 화면에서 새 지도를 올릴 층 */ start?: string;
  choose: (id: string, then?: 'history' | 'robot') => void; note: Msg; manage: boolean; setManage: (m: boolean) => void; ed: Ed;
  /** 판 이름을 고쳐 서버가 돌려준 판(목록 · 미리 보기를 다시 받지 않고 바로 바꿈) */ onMeta?: (v: MapVersion) => void; onRestore: () => void; children: ReactNode }) {
  // 데모 판은 기존 임무와 위치에 쓰이고 이 현장 목록에서만 빠진다.
  const blds = places.filter((p) => p.building.demo !== true).reduce<{ site: Place['site']; building: Place['building'] }[]>((a, p) => (a.some((x) => x.building.id === p.building.id) ? a : [...a, { site: p.site, building: p.building }]), []);
  // 처음 고른 건물 = 왼쪽 목록 첫 줄(지도 있는 현장 먼저 · 시안 u7_1 첫 줄 on). 서버 /sites 는 이름순이라 blds[0] 은 스캔 전 현장일 수 있음
  const rail = railGroups(t.tree?.items ?? [], blds), first = (rail.flatMap((g) => g.rows).find((r) => r.n) ?? rail[0]?.rows[0])?.building.id;   // 지도가 있는 첫 줄(실측 현장 묶음이 위여도)
  const [bid, setBid] = useState(() => (start ? places.find((x) => x.floor.id === start)?.building.id ?? '' : ''));
  const [fid, setFid] = useState(start ?? '');
  const cur = blds.find((x) => x.building.id === bid) ?? blds.find((x) => x.building.floors.some((f) => f.id === fid)) ?? blds.find((x) => x.building.id === first) ?? blds[0];
  const floors = cur ? byLevel(cur.building.floors) : [];
  const fl = floors.find((f) => f.id === fid) ?? (cur && picFloor(cur.building)) ?? floors[0], v = fl?.approved_version_id ? vers[fl.approved_version_id] : undefined;
  // 머리 「지도 N 개」(시안 u7_1 「지도 8 개」 = 왼쪽 줄 오른쪽 수의 합) = 지도 탭에 보이는 현장들의 판(승인 판)이 있는 층 수
  const maps = rail.reduce((a, g) => a + g.rows.reduce((b, x) => b + x.n, 0), 0);
  const [no3, setNo3] = useState(''), [why, setWhy] = useState('');
  // 큰 칸 = 고르기 칸 꼴 렌더(pick · 팀장 12/04 05:06 「지도 열기 3D 보기」 각도 · 정북 42° · 공동구는 걷는 길 로봇 눈높이 · 그림을 바꾸지 말 것, 12/05 질책) · 없으면 퍼스펙 · 없으면 지금 3D 자산
  // 되돌린 판(copied_from_id)은 되돌린 대상 판 렌더를 이어 씀(map-version 35cf588fe)
  // 12/06 팀장 05:15 「지도 구도 이렇게 하라고 했잖아」: 큰 칸 첫 모습 = persp 그림(밝은 컬러 · 남쪽에서 비스듬히 본 판 전체) 그대로, 끌거나 휠을 쓰면 같은 카메라의 3D 로 넘어감
  // 05:25 고침: 공동구 · 경기장 · 해외 플랜트는 지금 첫 그림(pick) 구도 · 톤 그대로 두고 3D 만 되게. 표에 없는 판은 옛 길(pick ?? persp 그림)
  const root = useRenderRoot(v);   // 편집 저장으로 생긴 판도 앞 판의 렌더 · 카메라를 이어 씀(팀장 12/06 23:56)
  const shot = v ? PERSP_CAM[v.id] ?? (v.copied_from_id ? PERSP_CAM[v.copied_from_id] : undefined) ?? (root ? PERSP_CAM[root] : undefined) : undefined;
  const pick0 = useRender(root ?? undefined, 'pick', v?.copied_from_id), pers0 = useRender(root ?? undefined, 'persp', v?.copied_from_id);
  const pick = root === null ? null : pick0, pers = root === null ? null : pers0;
  const persp = pick === null || pers === null ? null : shot ? (shot.pane === 'pick' ? pick : pers) ?? pick ?? pers : pick ?? pers;
  const cells = useVoxelCloud(v && voxelOf(v) && persp === undefined ? v.id : undefined);   // 렌더 없는 3D 지도 파일 판 = 서버 칸 점(지도 다듬기 28)
  const none = !!t.tree && !blds.length;
  // D13: 머리 「새 지도 만들기」 없음 · 지도 없는 층을 고르면 오른쪽 「지도 스캔」(그 층의 u7_6) · 층이 없으면 현장 목록 위 「추가」 로 먼저 등록
  // 「추가」 는 영어 사전에서 기록 비교 뜻(Added)이라 이 단추만 Add
  const lang = useLang();
  const [adding, setAdding] = useState(false), [added, setAdded] = useState('');
  const [registering, setRegistering] = useState(false);
  // 오른쪽 칸 흐름(지도 있는 층에서 「새 지도」 · 층 화면 ⋯ 「새 지도 올리기」)
  const [floorAdd, setFloorAdd] = useState(false);   // 오른쪽 칸 「층 추가」
  const [flowOn, setFlowOn] = useState(start ?? ''), [flowN, setFlowN] = useState(0);
  const close = () => { setAdding(false); };
  const resetFlow = () => { setFloorAdd(false); setFlowOn(''); setFlowN((n) => n + 1); };
  const add = () => { close(); resetFlow(); setManage(false); setAdding(true); setWhy(''); setAdded(''); };
  // 관리에서 왼쪽 현장을 누르면 관리에 머물고 가운데 칸 그 현장으로 옮겨 고른다(팀장 12/06 06:03 · 전에는 setManage(false) 로 고르기로 나갔다)
  const [jump, setJump] = useState({ id: '', n: 0 });
  const selectBuilding = (id: string) => {
    if (registering) return;
    close(); resetFlow(); setBid(id); setFid(''); setWhy(''); setAdded('');
    if (manage) setJump((j) => ({ id, n: j.n + 1 })); else setManage(false);
  };
  const selectFloor = (id: string) => {
    setFid(id); setWhy(''); setAdded(''); setFloorAdd(false);
    if (fl?.id !== id) resetFlow();
  };
  const mode = (next: boolean) => { if (!registering) { close(); resetFlow(); setManage(next); } };
  const picking = !adding;
  const msg = why || added || note?.text;
  return <div className={`proto${light() ? ' light' : ''} u7`} aria-label="지도 고르기" data-u7={manage ? 'u7_2_manage' : 'u7_1_pick'}>
    <div className="pane side" aria-label="현장"><div className="row" style={{ justifyContent: 'space-between', padding: '0 6px 4px' }}><span className="ttl">현장</span>{t.tree && <span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }} data-map-count>지도 {maps} 개</span>}</div>
      {/* 시안 u7_1 두 묶음: 지도가 있는 건물(머리 = 그 장소 이름들 「국내 · 해외 · 시험」) · 실제 현장인데 지도 0 개(「실제 현장 · 아직 스캔 전」 · 점선 · 층 이름).
          「스캔 예정 월 · 화」 는 서버 값이 없어 뺌 */}
      <div className="u7-rail-scroll">{t.tree && rail.map((g, k) => <div key={g.key} aria-label={g.head} data-rail-group={g.key}><div className="h3" style={k ? { marginTop: '14px' } : undefined}>{g.head}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>{g.rows.map(({ site: st, building: b, n }) =>
          <button type="button" key={b.id} className={`site${!adding && b.id === cur?.building.id ? ' on' : ''}`} style={n ? undefined : { opacity: 0.72 }} disabled={registering} aria-pressed={!adding && b.id === cur?.building.id} data-building={b.id} data-site={st.name}
            onClick={() => selectBuilding(b.id)}><span className="av" style={n || b.id === cur?.building.id ? undefined : { background: 'transparent', border: '1.5px dashed var(--line2)' }}>{ic(19, PIN)}</span>
            <span className="u7-site-copy"><span translate="no">{mapName(b.name, lang)}</span><small>{g.late && !n ? [...byLevel(b.floors).map((f) => mapName(f.name, lang)), mapText(planText(st), lang)].filter(Boolean).join(' · ') : [
              mapText(regionOf(st), lang), st.name === b.name ? '' : mapName(st.name, lang), placeCount(b.floors.length, unitOf(b.floors), lang),
            ].filter(Boolean).join(' · ')}</small></span><span className="mu2" style={{ fontSize: '12.5px', whiteSpace: 'nowrap' }} data-site-maps>{mapCount(n, lang)}</span></button>)}</div></div>)}
      {t.tree && !blds.length && <p className="mu2" style={{ fontSize: '13px', margin: '14px 6px' }}>아직 층이 있는 건물이 없습니다.</p>}
      {/* 현장 추가 = 목록 아래 넓은 단추(팀장 12/03 01:24 · proto u7_2 「+ 현장 추가」 · 관리 「지도 받기」 단추와 같은 꼴). 머리 「추가」 는 뺌 */}
      {t.tree && <button type="button" className="btns u7-rail-add" aria-pressed={adding} disabled={registering} data-add-place onClick={add}>{ic(16, PLUS)}{lang === 'en' ? <span translate="no">Add site</span> : '현장 추가'}</button>}</div>
      <p className="u7-rail-foot mu2">층마다 지도를 따로 등록합니다.</p></div>
    <div className="head"><span className="ttl" style={{ fontSize: '26px' }}>지도</span>{cur && picking && <span className="mu2" style={{ fontSize: '14px', fontWeight: 600 }} data-u7-sub translate="no">{[...new Set([cur.building.name, cur.site.name])].map((name) => mapName(name, lang)).join(' · ')}</span>}
      {/* 알림 한 줄: 머리 줄 안(제목 뒤 · 고르기/관리 앞) 흐름 칸이라 아래 카드 위 테두리를 덮지 않는다 */}
      {msg && <p className="g dk" role={!why && (added || note?.ok) ? 'status' : 'alert'} style={{ position: 'static', margin: '0 0 0 8px', minWidth: 0, flex: '0 1 auto', height: 'auto', padding: '6px 14px', fontSize: '12.5px', lineHeight: '1.45', fontWeight: 600 }} data-u7-note>{msg}
        {!why && !added && note?.act && <button type="button" style={{ marginLeft: '10px', color: 'var(--pr3)', fontWeight: 800 }} onClick={note.act.run}>{note.act.label}</button>}</p>}
      <div className="seg2" style={{ marginLeft: 'auto' }} role="group" aria-label="고르기 · 관리"><button type="button" disabled={registering} className={manage ? '' : 'on'} aria-pressed={!manage} data-seg="고르기" onClick={() => mode(false)}>고르기</button>
        <button type="button" disabled={registering} className={manage ? 'on' : ''} aria-pressed={manage} data-seg="관리" onClick={() => mode(true)}>관리</button></div>

</div>
    {/* 서버 끊김(t.down) = 앱 섬 하나만 · 오류 칸 · 불러오는 중 글 없음(빈 자리 또는 이전 목록 그대로 · W152 mai 08:30)
        받아 둔 목록이 이미 보이면(t.tree · 지도 탭 kept) 오류 칸이 「현장 · 층」 제목 위로 겹쳐 글이 포개졌다(납품 25 격리 그림 d25-busy-error) = 목록 그대로 두고 칸 없음(503 은 useTree 가 다시 받음) */}
    {t.err && !t.down && !t.tree && <div className="pane" style={{ left: '348px', top: '160px', right: '24px', height: '120px', padding: '22px' }} role="alert"><p className="ttl" style={{ fontSize: '16px', marginRight: '150px', lineHeight: '1.5' }}>장소 목록을 받지 못했습니다. {t.err}</p>
      <div className="btns" role="button" tabIndex={0} style={{ position: 'absolute', right: '22px', top: '30px', height: '44px', width: '120px' }} data-retry onClick={t.again}>다시 시도</div></div>}
    {!t.tree && !t.err && !t.down && <p className="mu2" role="status" style={{ position: 'absolute', left: '372px', top: '176px', fontSize: '14px' }}>장소 목록을 불러오는 중</p>}
    {/* 지도 0 개 = 시안 u11_7 그림 · 제목 · 글 · 칠한 단추 「로봇 탭으로」 하나(.pane.empty · 자리는 고르기 칸 그대로라 머리줄을 덮지 않음).
        아래 보조 단추(지도 만들기 · 파일 올리기)는 시안 밖 · 새로 그림: 지도 0 개 조직이 지도를 시작할 길(조정 22:27) */}
    {adding && !manage && <AddPlace cancel={cancel} close={close} again={t.again} onBusy={setRegistering}
        done={(f, imported, scan) => { if (imported) onMeta?.(imported); close(); setBid(f.building_id); setFid(f.id); setWhy('');
          setAdded(imported ? '3D 지도를 저장했습니다.' : '현장과 층을 저장했습니다. 지도 스캔 또는 파일 올리기를 선택하세요.'); if (scan) choose(f.id, 'robot'); }} />}
    {none && !manage && picking && <MapEmpty kind="map" className="pane empty" style={{ left: '348px', top: '160px', right: '24px', bottom: '24px' }} title="아직 지도가 없습니다"
      why="현장과 층을 먼저 등록한 뒤 로봇으로 걸으며 스캔합니다.">
      <button type="button" className="btnp" data-empty-add onClick={add}>{ic(18, PLUS)}새 현장 등록</button></MapEmpty>}
    {manage ? (<Manage t={t} lang={lang} vers={vers} ed={ed} cancel={cancel} onRestore={onRestore}
        sel={fl && v ? fl.id : cur && byLevel(cur.building.floors).find((f) => f.approved_version_id && vers[f.approved_version_id])?.id} jump={jump}
        pick={(id) => { const b = blds.find((x) => x.building.floors.some((f) => f.id === id)); if (b) setBid(b.building.id); setFid(id); }} />)
      : picking && cur && <><div className="pane" style={{ left: '348px', top: '160px', width: '620px', bottom: '24px', padding: '22px 18px 66px', display: 'flex', flexDirection: 'column' }} aria-label="층 목록">
        <div className="row" style={{ justifyContent: 'space-between', padding: '0 6px 12px' }}><span className="ttl">{mapName(cur.building.name, lang)} · {lang === 'en' ? 'Floors' : '층'}</span></div>{/* 「층마다 지도 하나」 는 왼쪽 줄 아래 「층마다 지도를 따로 등록합니다.」 와 같은 말이라 뺌(W182) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: '0 1 auto', minHeight: 0, overflowY: 'auto' }} data-floor-list>{floors.map((f) => { const x = f.approved_version_id ? vers[f.approved_version_id] : undefined, [tc, tt] = x ? tagOf(x) : ['', ''];
          return <div key={f.id} className={`frow${f.id === fl?.id ? ' on' : ''}`} role="button" tabIndex={0} aria-pressed={f.id === fl?.id} data-floor-row={f.id} {...press(() => selectFloor(f.id))}>
            {f.approved_version_id ? <div className="th"><RenderThumb id={f.approved_version_id} v={x} /></div> : <FloorArt fid={f.id} />}
            <div style={{ flex: 1, minWidth: 0 }}><div className="row" style={{ gap: '10px' }}><b translate="no">{mapName(f.name, lang)}</b>{x && <span className={tc}>{tt}</span>}
              {x && voxelOf(x) && <span className="tag m" style={{ marginLeft: '8px' }} data-voxel-chip>3D</span>}</div>
              {x && <div className="meta">{x.label && <span className="u7-ver-label" translate="no" title={x.label} data-ver-label>{x.label}</span>}<span>{pointsText(x) && `${pointsText(x)} · `}{areaOf(x)} ({meters(x).wh})</span><span>{dateOf(x)} · v{x.number}</span></div>}</div>
            {ic(18, CHEV, { transform: 'rotate(-90deg)', color: '#9aa19d' })}</div>; })}</div>
        {/* W129: 그림은 목록 다음 남은 자리에만(바닥 붙임 · 최대 300 · 자리가 모자라면 줄어듦 · 없으면 0) · 목록이 칸을 넘으면 목록만 스크롤 */}
        {floors.length >= 1 && <div style={{ flex: '1 1 0', minHeight: 0, display: 'flex', alignItems: 'flex-end', margin: '0 6px' }} data-stack-room><Stack floors={floors} sel={fl?.id} pick={selectFloor} /></div>}
        <div style={{ position: 'absolute', left: '24px', right: '24px', bottom: '22px', display: 'flex', gap: '10px', alignItems: 'center', fontSize: '12.5px', color: 'var(--mu2)', fontWeight: 600 }} data-legend>
          <span className="tag m">실측 지도</span>현장 스캔<span className="tag">가져온 지도</span>외부 3D 파일<span className="tag d">시험 지형</span>직접 만든 지형</div></div>
      {floorAdd && <div className="pane" style={{ left: '992px', top: '160px', right: '24px', bottom: '24px', overflow: 'hidden', padding: 0 }} aria-label="층 추가" data-flow-pane>
        <AddFloor site={cur.site} building={cur.building} cancel={cancel} close={() => setFloorAdd(false)} done={(id) => { setFloorAdd(false); setFid(id); setWhy(''); setAdded('층을 추가했습니다. 오른쪽에서 지도를 만드세요.'); t.again(); }} /></div>}
      {!floorAdd && fl && (!fl.approved_version_id || flowOn === fl.id) && <div className="pane" style={{ left: '992px', top: '160px', right: '24px', bottom: '24px', overflow: 'hidden', padding: 0 }} aria-label="미리 보기" data-flow-pane>
        {/* W60: 지도 없는 층 · 「새 지도」 = 이 칸 안 흐름(끌어 놓기 → 나란히 미리 보기 → 새 판으로 올리기 → 승인 · 스캔 로봇 고르기). 안쪽 화면 없음 */}
        <FloorFlow key={`${fl.id}:${flowN}`} p={{ site: cur.site, building: cur.building, floor: fl }} now={v ?? null} user={user} robots={robots} admin={admin} cancel={cancel}
          scan={() => choose(fl.id, 'robot')}
          close={fl.approved_version_id ? () => setFlowOn('') : undefined} addFloor={() => setFloorAdd(true)}
          done={(_id, text) => { setFlowOn(''); setFlowN((k) => k + 1); setWhy(''); setAdded(text); t.again(); }} /></div>}
      {!floorAdd && fl && fl.approved_version_id && flowOn !== fl.id && <div className="pane" style={{ left: '992px', top: '160px', right: '24px', bottom: '24px', overflow: 'hidden', padding: 0 }} aria-label="미리 보기">
        {/* 시안 u7_1 「3D 보기 · 미리 보기」: 판에 서버 3D 모형이 있으면 그 모형(Map3D still), 없으면 판의 2D 그림을 점토로 세운 비스듬한 위 시점(ClayMap). 시뮬 월드 · 로봇 실시간은 그리지 않음(팀장 22:37).
            판이 없는 층 = 시안 u11_7 꼴 빈 칸(그림 · 제목 · 글), 숫자 없음 */}
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }} data-u7-preview>{v && persp === null ? null
          : v && persp && shot && modelOf(v) && no3 !== v.id ? <PerspPane key={v.id} src={persp}>{(grab) => <Map3D v={v} factory={factoryDemo(cur && { ...cur, floor: fl }) || factoryFrame(v)} robots={[]} still shot={shot} grab={grab} missing={() => setNo3(v.id)} />}</PerspPane>   // 모든 렌더 판 = 그림으로 시작해 같은 카메라 3D(컬러 glb 없는 판은 서버 모형)
          : v && persp ? <img className="u7-render" src={persp} alt="" data-render="persp" />
          : v && voxelOf(v) && cells ? <CloudPreview cloud={{ file: new File([], v.label || fl.name), format: 'ply', ...cells }} bare />   // 지도 다듬기 28: 3D 지도 파일 판 = 등록 때 본 높이색 점 미리 보기 그대로(회색 지형 대신)
          : v && modelOf(v) && no3 !== v.id ? <Map3D key={v.id} v={v} factory={factoryDemo(cur && { ...cur, floor: fl })} robots={[]} still missing={() => setNo3(v.id)} />
          : v ? <ClayMap key={v.id} v={v} light={light()} />
          : fl.approved_version_id ? <p className="mu2" role="status" style={{ position: 'absolute', left: '28px', top: '90px', right: '28px', fontSize: '14px' }}>지도를 불러오는 중</p>
          : null}</div>
        {v && <div className="pv-fade" data-pv-fade />}
        {v && <div className="g dk" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }} data-tag3d>
          {ic(16, CUBE)}3D 보기 · 미리 보기</div>}
        <button type="button" className="btns g dk u7-pv-add" data-floor-add onClick={() => setFloorAdd(true)}>층 추가</button>
        <div style={{ position: 'absolute', left: '28px', right: '28px', bottom: '26px' }}>
          <div className="row" style={{ gap: '10px' }}><span className="pv-ttl" style={{ fontSize: '28px', fontWeight: 800, letterSpacing: '-.03em' }} data-prev-title translate="no">{mapName(cur.building.name, lang)} · {mapName(fl.name, lang)}</span>{v && <span className={tagOf(v)[0]}>{tagOf(v)[1]}</span>}</div>
          {v && <div className="row pv-meta" style={{ gap: '22px', marginTop: '12px', fontSize: '13.5px', fontWeight: 600 }}>
            {pointsText(v) && <span className="row" style={{ gap: '6px' }} data-pv-points>{ic(16, DOTS)}{pointsText(v)}</span>}<span className="row" style={{ gap: '6px' }}>{ic(16, LAYERS)}{areaOf(v)}</span><span className="row" style={{ gap: '6px' }}>{ic(16, CLOCK)}{dateOf(v)} {howOf(v)} · v{v.number}</span>
            <span className="row" style={{ gap: '6px' }}>{ic(16, BAN)}금지 구역 {nogo(v)}</span></div>}
          {fl.approved_version_id && <div className="row" style={{ gap: '10px', marginTop: '20px' }}><div className="btnp" role="button" tabIndex={0} style={{ height: '52px', flex: 1, fontSize: '15px' }} data-open-map onClick={() => choose(fl.id)}>지도 열기</div>
            <div className="btns pv-hist" role="button" tabIndex={0} style={{ height: '52px', width: '170px', fontSize: '14px' }} data-open-history onClick={() => choose(fl.id, 'history')}>{ic(17, HIST)}버전 기록</div></div>}</div>
      </div>}</>}
    {children}
  </div>;
}

type PK = 'sites' | 'buildings' | 'floors';
type Row = { id: string; name: string; level?: number };
/** 관리(시안 u7_2 · 팀장 12:38 「추가 단추 필요 없음」 · 12/02 12:16 「3D 지도 올리기 단추 빼, 거기 위치가 아니야」 → 머리 단추 없음, 새 자리는 시안 컨펌 뒤): 가운데 나무 = 줄 안 이름 바꾸기 · 휴지통만, 오른쪽 = 휴지통 되돌리기. 만들기 입구는 왼쪽 「추가」 · 오른쪽 큰 칸 「층 추가」 둘뿐.
 *  가운데 나무: 연필 = 그 줄 자리에서 바로 고치기(목록 아래 폼 없음) · 휴지통 = 그 줄에서 확인 · 서버가 거절하면 까닭을 그 줄 아래 한 줄로.
 *  장소 · 건물을 지우면 안의 층 · 건물도 같이 휴지통으로(서버는 안이 남은 장소를 409 로 거절하므로 안쪽부터 지운다 · Maps.trash) */
function Manage({ t, lang, vers, ed, cancel, onRestore, sel, pick, jump }: { t: ReturnType<typeof useTree>; lang: Lang; vers: Record<string, MapVersion>; ed: Ed; cancel?: AbortSignal; onRestore: () => void;
  /** 「지도 받기」 에 보일 처음 층(고르기에서 보던 층) */ sel?: string; pick: (floor: string) => void;
  /** 왼쪽 현장 목록에서 누른 건물(n 이 바뀔 때마다 가운데 칸을 그 현장으로) */ jump?: { id: string; n: number } }) {
  // 현장 순서 = 왼쪽 목록과 같은 siteOrder(시안 m6 · 큰 공장이 맨 위)
  const sites = siteOrder(t.tree?.items.filter(ed.own) ?? []);
  // 「지도 받기」 = 관리 목록에서 누른 층(팀장 12/07 img10 「층이 골라지지 않는다」 · 시안 m6 둘째 칸)
  // 어느 현장의 어느 층이든(지도 없는 층 포함) 관리 안에서 고른다(팀장 12/06 06:03 「장소 건물 층 편집에서 선택해야 지도 받기에 변화」)
  const [mine, setMine] = useState(''), at = mine || sel;
  const box = useRef<HTMLDivElement>(null);
  const choose = (id: string) => { setMine(id); pick(id); };
  const hit = (() => { for (const s of sites) for (const b of s.buildings) for (const f of b.floors) if (f.id === at) {
    return { where: `${mapName(b.name, lang)} · ${mapName(f.name, lang)}`, v: f.approved_version_id ? vers[f.approved_version_id] : undefined };
  } return undefined; })();
  const got = hit?.v ? { where: hit.where, v: hit.v } : undefined;
  useEffect(() => {
    if (!jump?.n) return;
    const s = sites.find((x) => x.buildings.some((b) => b.id === jump.id)), b = s?.buildings.find((x) => x.id === jump.id);
    if (!s || !b) return;
    const fs = byLevel(b.floors), f = fs.find((x) => x.approved_version_id && vers[x.approved_version_id]) ?? fs[0];
    if (f) choose(f.id);
    box.current?.querySelector<HTMLElement>(`[data-manage-site="${s.id}"]`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [jump?.n]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [edit, setEdit] = useState<{ kind: PK; id: string; name: string; level: string } | null>(null);
  const [ask, setAsk] = useState<{ kind: PK; x: Row & { buildings?: MapSite['buildings']; floors?: MapFloor[] } } | null>(null);
  const [why, setWhy] = useState<{ id: string; text: string } | null>(null), [busy, setBusy] = useState(false);
  const row = { display: 'flex', alignItems: 'center' } as const;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit || busy) return;
    setBusy(true);
    const text = await ed.save(edit.kind, edit.id, edit.name, edit.kind === 'floors' ? edit.level : undefined);
    setBusy(false);
    if (text) setWhy({ id: edit.id, text }); else { setEdit(null); setWhy(null); }
  };
  const drop = async () => {
    if (!ask || busy) return;
    setBusy(true);
    const text = await ed.trash(ask.kind, ask.x);
    setBusy(false);
    setWhy(text ? { id: ask.x.id, text } : null); setAsk(null);
  };
  const tool = (k: PK, x: Row & { buildings?: MapSite['buildings']; floors?: MapFloor[] }) => ask?.x.id === x.id ? null : <span className="row" style={{ marginLeft: 'auto', gap: '12px', color: 'var(--mu2)' }}>
    <button type="button" disabled={ed.busy || busy} aria-label={lang === 'en' ? `Rename ${mapName(x.name, lang)}` : `${x.name} 이름 바꾸기`} style={row} data-rename={x.id}
      onClick={(e) => { e.stopPropagation(); setAsk(null); setWhy(null); setEdit({ kind: k, id: x.id, name: x.name, level: String(x.level ?? 1) }); }}>{ic(16, EDIT)}</button>
    <button type="button" disabled={ed.busy || busy} aria-label={lang === 'en' ? `Move ${mapName(x.name, lang)} to Trash` : `${x.name} 휴지통으로`} style={row} data-del={x.id}
      onClick={(e) => { e.stopPropagation(); setEdit(null); setWhy(null); setAsk({ kind: k, x }); }}>{ic(16, TRASH)}</button></span>;
  /** 그 줄 자리의 고치기 칸(Enter 저장 · Esc 취소) */
  const inline = (k: PK) => edit && <form className="row u7-inline" onSubmit={save} noValidate aria-label="이름 바꾸기" data-inline-edit={edit.id}
    onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); setWhy(null); } }}>
    <input className="inp" aria-label="이름" maxLength={128} value={edit.name} autoFocus disabled={busy} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
    {/* 숫자만 두지 않고 단위(팀장 12/03 22:30 그림 250 「1 → 1 층」) */}
    {k === 'floors' && <label className="u7-inline-level" data-inline-level><input className="inp" aria-label="층 번호" inputMode="numeric" maxLength={6} value={edit.level} disabled={busy} onChange={(e) => setEdit({ ...edit, level: e.target.value })} /><span>{lang === 'en' ? 'F' : '층'}</span></label>}
    <button type="submit" className="btnp" disabled={busy} data-inline-save>{busy ? '저장 중' : '저장'}</button>
    <button type="button" className="btns" disabled={busy} onClick={() => { setEdit(null); setWhy(null); }}>취소</button></form>;
  /** 그 줄의 휴지통 확인 · 안쪽까지 함께 지움을 알림 */
  const confirmRow = (x: Row) => ask?.x.id === x.id && <div className="row u7-inline" role="group" aria-label="휴지통 확인" data-row-ask={x.id}>
    <span className="u7-inline-q">{inner(ask) ? `안의 ${inner(ask)}도 함께 휴지통으로 옮길까요?` : '휴지통으로 옮길까요?'}</span>
    <button type="button" className="btns u7-bad" disabled={busy} data-row-drop onClick={drop}>{busy ? '옮기는 중' : '휴지통으로'}</button>
    <button type="button" className="btns" disabled={busy} onClick={() => setAsk(null)}>취소</button></div>;
  const note = (x: Row) => why?.id === x.id && <p role="alert" className="u7-row-why" data-row-why={x.id}>{why.text}</p>;
  const name = (x: Row, k: PK, body: ReactNode) => (edit?.id === x.id ? inline(k) : ask?.x.id === x.id ? <>{body}{confirmRow(x)}</> : body);
  /** 층 줄(시안 m6): 컬러 썸네일 · 이름 · 꼬리표 · 날짜 · 판(오른쪽 고정 칸) · 연필 · 휴지통. 지도가 있는 층은 줄을 눌러 「지도 받기」 에 고른다 */
  const floorRows = (floors: MapFloor[]) => byLevel(floors).map((f) => { const x = f.approved_version_id ? vers[f.approved_version_id] : undefined, on = f.id === at;
    const busyRow = edit?.id === f.id || ask?.x.id === f.id;
    return <Fragment key={f.id}><div className={`u7-manage-floor${busyRow ? ' u7-editing' : ''}${on ? ' on' : ''}${busyRow ? '' : ' pickable'}`} data-manage-floor={f.id} aria-pressed={on}
      {...(!busyRow ? { role: 'button', tabIndex: 0, ...press(() => choose(f.id)) } : {})}>
      <span className="th u7-manage-th" title={f.approved_version_id ? undefined : '지도 만들기 전'}>
        {f.approved_version_id ? <RenderThumb id={f.approved_version_id} v={x} /> : <EmptyThumb />}</span>
      {edit?.id === f.id ? inline('floors') : ask?.x.id === f.id ? confirmRow(f) : <>
        <div className="row u7-floor-name"><span title={mapName(f.name, lang)} translate="no">{mapName(f.name, lang)}</span>
          {x && <span className={tagOf(x)[0]}>{tagOf(x)[1]}</span>}</div>
        <span className="mu2 u7-manage-date">{x && `${md(x.created_at)} · v${x.number}`}</span>{tool('floors', f)}</>}</div>
      {note(f)}</Fragment>; });
  return <>
    <div ref={box} className="pane" style={{ left: '348px', top: '160px', width: '760px', bottom: '24px', padding: '22px 20px', overflowY: 'auto' }} aria-label="장소 · 건물 · 층 편집" data-manage-edit>
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">장소 · 건물 · 층 편집</span><span className="tag">총괄만</span></div>
      <p className="mu2" style={{ fontSize: '13px', margin: '8px 0 4px' }}>연필로 이름을 바꾸고 휴지통으로 지웁니다. 층을 누르면 오른쪽에서 그 지도를 받습니다.</p>
      {/* 시안 m6(B1 확정 6 절): 현장 줄(폴더 · 이름 · 「국내 · 3 층」) 아래 바로 층 줄. 건물이 현장과 같은 이름 하나면 건물 줄은 접는다(시안에 건물 줄 없음) */}
      {sites.map((s) => { const one = s.buildings.length === 1 && s.buildings[0].name === s.name ? s.buildings[0] : null;
        const floorsOf = one ? one.floors : [], sub = [mapText(regionOf(s), lang), one ? placeCount(one.floors.length, unitOf(one.floors), lang) : placeCount(s.buildings.length, '건물', lang)].filter(Boolean).join(' · ');
        return <div key={s.id} aria-label={`${mapText('장소', lang)} ${mapName(s.name, lang)}`}>
        <div className="row u7-manage-site" data-manage-site={s.id}>{ic(18, FOLDER)}
          {name(s, 'sites', <><span translate="no">{mapName(s.name, lang)}</span><span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }}>{sub}</span></>)}
          {edit?.id !== s.id && tool('sites', s)}</div>
        {note(s)}
        {one ? floorRows(floorsOf) : s.buildings.map((b) => <div key={b.id}>
          <div className="row u7-manage-bld" data-manage-building={b.id}>
            {name(b, 'buildings', <><span translate="no">{mapName(b.name, lang)}</span><span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }}>{placeCount(b.floors.length, unitOf(b.floors), lang)}</span></>)}
            {edit?.id !== b.id && tool('buildings', b)}</div>
          {note(b)}
          {floorRows(b.floors)}</div>)}</div>; })}
      {t.tree && !sites.length && <p className="mu2" style={{ fontSize: '13px', marginTop: '14px' }}>등록된 현장이 없습니다. 왼쪽 「현장 추가」 로 등록하세요.</p>}
      {ed.edits}
    </div>
    {/* 오른쪽 세 칸(B1 확정 6 절 · proto u7_2): 지형 만들기 · 지도 받기 · 휴지통. 올리기는 「현장 추가」 와 지도 없는 층 두 곳에만 */}
    <div className="pane" style={{ left: '1132px', top: '160px', right: '24px', height: '220px', padding: '22px 22px' }} data-manage-terrain>
      <div className="row" style={{ gap: '10px' }}><span style={{ color: 'var(--pr3)', display: 'flex' }}>{ic(20, MOUNT)}</span><span className="ttl">지형 만들기</span></div>
      <p className="mu2" style={{ fontSize: '13.5px', marginTop: '10px', lineHeight: '1.55' }}>실측 지도 없이 시험할 지형을 새 지도로 만듭니다.</p>
      <div className="row" style={{ gap: '6px', marginTop: '14px', flexWrap: 'wrap' }}>{['상자', '계단', '경사', '틈'].map((k) => <span key={k} className="tag">{k}</span>)}</div>
      {!inApp() && <a className="btns" href="#/terrain?add=select" style={{ position: 'absolute', left: '22px', bottom: '20px', height: '44px', width: '190px', fontSize: '13.5px', textDecoration: 'none' }} data-terrain-enter>{ic(16, PLUS)}새 시험 지형</a>}</div>
    <GetMap got={got} empty={!got && hit ? hit.where : undefined} cancel={cancel} />
    <TrashPane t={t} cancel={cancel} onRestore={onRestore} />
  </>;
}
/** 함께 지워질 안쪽(장소 = 건물 · 층, 건물 = 층) 글 · 없으면 '' */
const inner = (a: { kind: PK; x: { buildings?: MapSite['buildings']; floors?: MapFloor[] } }) => {
  const b = a.kind === 'sites' ? a.x.buildings ?? [] : [], f = a.kind === 'sites' ? b.flatMap((y) => y.floors) : a.kind === 'buildings' ? a.x.floors ?? [] : [];
  return [b.length ? `건물 ${b.length}` : '', f.length ? `층 ${f.length}` : ''].filter(Boolean).join(', ');
};
