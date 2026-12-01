// 지도 탭 첫 화면 = 시안 u7_1(고르기) · u7_2(관리). 시안 body 를 JSX 로 옮김(태그 · class · 순서 · 글 그대로, 시안 머리줄 .bar 는 앱 머리줄 몫).
// 고정 글 자리는 서버 나무(장소 · 건물 · 층) · 지도 판 값으로만. 서버에 없는 값(점 개수 · 내려받기)은 칸을 비우거나 그 칸을 뺀다.
// 스캔과 기존 층 올리기는 오른쪽 미리 보기 칸에서, 새 현장 3D 파일은 등록과 함께 저장.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import type { MapFloor, MapSite, MapVersion, TrashItem } from '../../../../contracts/ts';
import { ApiFail, api } from '../../api';
import { inApp } from '../../screens';
import { useLang, type Lang } from '../../lang';
import { Map3D, modelOf } from '../map3d';
import { ClayMap } from './clay';
import { areaText, byLevel, demoOf, purposeOf, howMade, isVersion, md, meters, nogo, picFloor, placeFail, floorTaken, type Kind, type Msg, type Place, type useTree } from '../maps';
import { Thumb } from '../mapthumb';
import { voxelOf } from '../voxelmap';
import { CloudPreview, readCloud, type CloudFile } from './cloud-preview';
import { mapName, mapText } from './map-names';
import { MetaSheet } from './vermeta';
import { EmptyArt as Art } from '../../emptyart';
import { AddFloor, closeEmbeddedScan, FloorFlow, type FlowStep } from './floorflow';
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
const UP = <><path d="M12 13v8" /><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" /><path d="m8 17 4-4 4 4" /></>;

/** 시안 꼬리표: 실측 지도(현장 스캔 · 초록) · 가져온 지도(파일) · 시험 지형(점선 · 직접 만든 지형) — 서버 판 출처로 */
export const tagOf = (v: MapVersion): [string, string] => { const o = opt(v).origin_kind;
  if (o === 'FIELD_SCAN') return ['tag m', '실측 지도']; if (o === 'IMPORTED') return ['tag', '가져온 지도']; if (o === 'TEST_TERRAIN') return ['tag d', '시험 지형'];
  return v.provenance === 'SIMULATION' ? ['tag d', '시험 지형'] : v.source === 'SLAM' ? ['tag m', '실측 지도'] : ['tag', '가져온 지도']; };

/** 계약 검토 중인 칸(app-lx 23:27 · 서버에 아직 없음): 있으면 쓰고 없으면 지금처럼 비움. 계약 ts 에 들어오면 이 읽기 틀은 지움 */
type SiteOpt = { region?: 'DOMESTIC' | 'OVERSEAS' | 'TEST' | null; scan_plan?: string | null; sort_order?: number | null };
type VerOpt = { point_count?: number | null; area_m2?: number | null; origin_kind?: 'FIELD_SCAN' | 'IMPORTED' | 'TEST_TERRAIN' | null; captured_on?: string | null };
const sopt = (s: MapSite) => s as MapSite & SiteOpt;
const opt = (v: MapVersion) => v as MapVersion & VerOpt;
const REGION: Record<string, string> = { DOMESTIC: '국내', OVERSEAS: '해외', TEST: '시험' };
/** 임시 표(조정 23:39 · 00:00): 서버 sort_order · region 이 아직 없어 시안 u7_1 현장 순서 · 지역을 이름으로 고정. 서버 칸이 오면 서버 값이 이기고 이 표는 지움 */
const PROTO_SITES: [string, 'DOMESTIC' | 'OVERSEAS' | 'TEST' | null][] = [['큰 공장', 'DOMESTIC'], ['지하 공동구', 'DOMESTIC'], ['해외 플랜트', 'OVERSEAS'], ['장애물 경기장', 'TEST'],
  ['조선대 IT융합대학', null], ['인공지능사관학교', null]];
const assetSite = (site: MapSite, building: string) => PROTO_SITES.some(([name, region]) => region && (name === site.name || name === building));
const regionKey = (s: MapSite) => sopt(s).region ?? PROTO_SITES.find(([n]) => n === s.name)?.[1] ?? null;
export const regionOf = (s: MapSite) => REGION[regionKey(s) ?? ''] ?? '';
/** 층 단위(시안 u7_1 「2 층」 · 「2 구간」): 층 이름이 모두 「구간 …」 이면 구간, 아니면 층 */
export const unitOf = (floors: { name: string }[]) => (floors.length && floors.every((f) => /^구간/.test(f.name)) ? '구간' : '층');
const placeCount = (count: number, kind: '건물' | '층' | '구간', lang: Lang) =>
  lang === 'en' ? `${count} ${{ 건물: 'building', 층: 'floor', 구간: 'section' }[kind]}${count === 1 ? '' : 's'}` : `${count} ${kind}`;
/** 점 수 글(시안 u7 꼴 「9.6 억 점」 · 「1.1 억 점」 · 「3,400 만 점」 · 「8,200 점」) · 칸 없으면 '' */
export const pointsText = (v: MapVersion) => { const n = opt(v).point_count; if (typeof n !== 'number' || n <= 0) return '';
  if (n >= 1e8) return `${Math.round(n / 1e7) / 10} 억 점`; if (n >= 1e4) return `${Math.round(n / 1e4).toLocaleString('ko-KR')} 만 점`; return `${n.toLocaleString('ko-KR')} 점`; };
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

const SCAN = <><path d="M3 7V5a2 2 0 0 1 2-2h2" /><path d="M17 3h2a2 2 0 0 1 2 2v2" /><path d="M21 17v2a2 2 0 0 1-2 2h-2" /><path d="M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></>;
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
/** 판 없는 층 썸네일 = 같은 그림 작게(.empty .art 밝은 판 색 규칙을 그대로 받음) */
const ThArt = () => <div className="th empty" data-th-art><EmptyArt className="art" /></div>;
/** 지도 없음 그림(팀장 12:29 · assets/art/empty/final map_dark · map_light 를 웹용 webp 로): 큰 빈 칸 · 층 줄 · 관리 줄 썸네일이 모두 같은 그림 */
/** 빈 상태 그림 = W64 생성 그림(emptyart · 절대 주소) 하나. 지도 탭은 map 그림 */
export const EmptyArt = ({ className }: { className?: string }) => <Art kind="map" className={className} />;
const EmptyThumb = () => <EmptyArt className="th-none-art" />;
const levelName = (n: number) => (n < 0 ? `지하 ${-n}층` : `${n}층`);
const BAD_LEVEL = '층 번호는 -1000~1000 사이 정수로 입력하세요(지하 1층 = -1).';
/** 새 현장 등록(팀장 11/30 02:43 · 6 · 10): 현장 이름 + 첫 층 하나. 첫 건물은 현장과 같은 이름으로 등록한다.
 *  오른쪽 = 등록하면 왼쪽 목록에 들어갈 모습(이름 · 층) 미리 보기, 3D 지도 파일을 골랐으면 그 파일 미리 보기. 다 된 단계는 다시 시도할 때 그대로 둔다 */
function AddPlace({ cloud, cancel, done, close, again, onBusy }: { cloud?: CloudFile;
  cancel?: AbortSignal; done: (floor: MapFloor, imported?: MapVersion) => void; close: () => void; again: () => void; onBusy: (busy: boolean) => void }) {
  const lang = useLang();
  const [site, setSite] = useState('');
  const [name, setName] = useState(''), [level, setLevel] = useState('1');
  const [mapTitle, setMapTitle] = useState(() => cloud?.file.name.replace(/\.(pcd|ply)$/i, '').slice(0, 40) ?? '');
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false);
  const prog = useRef<{ site?: string; building?: string; floor?: MapFloor }>({});
  const saving = useRef(false);
  const title = '새 현장 등록';
  const n = Number(level);
  const defaultName = lang === 'en' ? mapName(levelName(n), lang) : levelName(n);
  const floorName = name.trim() || levelName(n);
  const nameError = (value: string) => (!value.trim() ? '이름을 입력하세요.' : /[\p{Cc}\p{Cf}]/u.test(value) ? '이름에 줄바꿈·탭 같은 보이지 않는 글자는 쓸 수 없습니다.' : '');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving.current || uncertain) return;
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
      done(progress.floor, saved);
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
      {cloud && field('지도 이름', mapTitle, setMapTitle, { disabled: busy, maxLength: 40 })}
      {err && <p role="alert" className="u7-register-error">{err}</p>}
      <footer className="row">
        <button type="submit" className="btnp" disabled={busy || uncertain} data-add-save>{busy ? '저장 중' : cloud ? '등록하고 올리기' : '등록'}</button>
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
      <MapEmpty kind="site-registration" className="empty u7-site-preview-art" style={{}} title="등록한 층에서 지도를 추가하세요" />
    </section>}
  </>;
}

function NewCloud({ confirm, close }: { confirm: (cloud: CloudFile) => void; close: () => void }) {
  const [cloud, setCloud] = useState<CloudFile>();
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const pending = useRef<AbortController>();
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const select = async (file: File) => {
    pending.current?.abort();
    const load = new AbortController();
    pending.current = load;
    setCloud(undefined); setBusy(true); setErr('');
    try { setCloud(await readCloud(file, load.signal)); }
    catch (error) { if (!load.signal.aborted) setErr((error as Error).message); }
    finally { if (!load.signal.aborted) setBusy(false); }
  };
  return <>
    <section className="pane u7-register" aria-label="3D 지도 올리기">
      <header><h2 className="ttl">3D 지도 올리기</h2><p className="mu2">.pcd · .ply</p></header>
      <input ref={fileInput} type="file" accept=".pcd,.ply" className="u7-hide" tabIndex={-1} aria-label="3D 지도 파일" data-new-cloud-file
        onChange={(e) => { const file = e.currentTarget.files?.[0]; if (file) void select(file); e.currentTarget.value = ''; }} />
      <button type="button" className="btns u7-cloud-file-button" onClick={() => fileInput.current?.click()}>파일 고르기</button>
      {busy && <p className="mu2" role="status">파일을 읽는 중</p>}
      {err && <p role="alert" className="u7-register-error">{err}</p>}
      <footer className="row">
        <button type="button" className="btnp" disabled={!cloud || busy} data-new-cloud-confirm onClick={() => cloud && confirm(cloud)}>확인</button>
        <button type="button" className="btns" onClick={close}>취소</button>
      </footer>
    </section>
    {cloud && <CloudPreview cloud={cloud} />}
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

/** 관리 칸 휴지통(시안 u7_2 오른쪽 아래): 서버 휴지통 목록 그대로 · 「복원」 = 서버 복원. 「30 일 뒤 지움」 은 서버 값이 없어 뺌 */
function TrashPane({ t, cancel, onRestore }: { t: ReturnType<typeof useTree>; cancel?: AbortSignal; onRestore: () => void }) {
  const lang = useLang();
  const [l, setL] = useState<TrashItem[] | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(''), [n, setN] = useState(0);
  useEffect(() => {
    const s = new AbortController();
    api.trash(s.signal).then((x) => {
      if (!s.signal.aborted) { setL(x.items.filter((i) => i.kind !== 'scenario')); setErr(''); }
    }, (e: ApiFail) => { if (!s.signal.aborted && e.code !== 'CANCELED') setErr(e.message); });
    return () => s.abort();
  }, [n, t.tree]);
  const back = (i: TrashItem) => {
    setBusy(i.id);
    api.restore(i.kind, i.id, cancel).then(() => {
      setL((items) => items?.filter((x) => x.id !== i.id || x.kind !== i.kind) ?? null);
      setN((x) => x + 1); t.again(); onRestore();
    }, (e: ApiFail) => { if (e.code !== 'CANCELED') setErr(e.message); }).finally(() => setBusy(''));
  };
  return <div className="pane" style={{ left: '1132px', top: '160px', right: '24px', bottom: '24px', padding: '22px', overflowY: 'auto' }} data-manage-trash>
    <div className="row" style={{ gap: '10px' }}><span style={{ color: 'var(--mu2)', display: 'flex' }}>{ic(18, TRASH)}</span><span className="ttl" style={{ fontSize: '18px' }}>휴지통</span>
      <a className="mu2" style={{ fontSize: '12.5px', marginLeft: 'auto', color: 'var(--mu2)' }} href="#/trash" data-trash-link>모두 보기</a></div>
    {err && <p className="mu2" role="alert" style={{ fontSize: '13px', marginTop: '12px' }}>{err}</p>}
    {!l && !err && <p className="mu2" role="status" style={{ fontSize: '13px', marginTop: '12px' }}>불러오는 중</p>}
    {l?.map((i) => <div key={`${i.kind}-${i.id}`} className="row" style={{ height: '44px', gap: '10px', borderBottom: '1px solid var(--line)', fontSize: '13.5px', fontWeight: 600 }} data-trash-row={i.id}>
        {[i.parent_name, i.name].filter((name): name is string => !!name).map((name) => mapName(name, lang)).join(' · ')}<span className="mu2" style={{ fontSize: '12px' }}>{md(i.archived_at)} 지움</span>
        <button type="button" disabled={!!busy} style={{ marginLeft: 'auto', color: 'var(--pr3)', fontWeight: 700, fontSize: '13px' }} data-trash-restore
          onClick={() => back(i)}>{busy === i.id ? '복원 중' : '복원'}</button></div>)}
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
  // region TEST(시험 · 장애물 경기장 등)는 판이 없어도 위 묶음 · 위 묶음 머리 = 있는 지역 글(국내 · 해외 · 시험 순), 지역 칸이 없으면 빈 머리
  const late = rows.filter((r) => !r.n && regionKey(r.site) !== 'TEST'), maps = rows.filter((r) => !late.includes(r));
  const head = ['DOMESTIC', 'OVERSEAS', 'TEST'].filter((k) => maps.some((r) => regionKey(r.site) === k)).map((k) => REGION[k]).join(' · ');
  return [...(maps.length ? [{ head, rows: maps, late: false }] : []),
    ...(late.length ? [{ head: '실제 현장 · 아직 스캔 전', rows: late, late: true }] : [])];
}

export function PickU7({ admin, t, places, vers, choose, note, manage, setManage, ed, cancel, onMeta, onRestore, user, robots, start, children }: { cancel?: AbortSignal; admin: boolean; t: ReturnType<typeof useTree>; places: Place[]; vers: Record<string, MapVersion>;
  user: User; robots: Robot[]; /** 층 화면에서 넘어온 흐름(그 층 · 단계) */ start?: { floor: string; step: FlowStep } | null;
  choose: (id: string, then?: 'history' | 'robot' | null, version?: string) => void; note: Msg; manage: boolean; setManage: (m: boolean) => void; ed: Ed;
  /** 판 이름을 고쳐 서버가 돌려준 판(목록 · 미리 보기를 다시 받지 않고 바로 바꿈) */ onMeta?: (v: MapVersion) => void; onRestore: () => void; children: ReactNode }) {
  const blds = places.reduce<{ site: Place['site']; building: Place['building'] }[]>((a, p) => (a.some((x) => x.building.id === p.building.id) ? a : [...a, { site: p.site, building: p.building }]), []);
  // 처음 고른 건물 = 왼쪽 목록 첫 줄(지도 있는 현장 먼저 · 시안 u7_1 첫 줄 on). 서버 /sites 는 이름순이라 blds[0] 은 스캔 전 현장일 수 있음
  const rail = railGroups(t.tree?.items ?? [], blds), first = rail[0]?.rows[0]?.building.id;
  const [bid, setBid] = useState(() => (start ? places.find((x) => x.floor.id === start.floor)?.building.id ?? '' : ''));
  const [fid, setFid] = useState(start?.floor ?? '');
  const cur = blds.find((x) => x.building.id === bid) ?? blds.find((x) => x.building.floors.some((f) => f.id === fid)) ?? blds.find((x) => x.building.id === first) ?? blds[0];
  const floors = cur ? byLevel(cur.building.floors) : [];
  const fl = floors.find((f) => f.id === fid) ?? (cur && picFloor(cur.building)) ?? floors[0], v = fl?.approved_version_id ? vers[fl.approved_version_id] : undefined;
  // 머리 「지도 N 개」(시안 u7_1 「지도 8 개」 = 왼쪽 줄 오른쪽 수의 합) = 지도 탭에 보이는 현장들의 판(승인 판)이 있는 층 수
  const maps = rail.reduce((a, g) => a + g.rows.reduce((b, x) => b + x.n, 0), 0);
  const [no3, setNo3] = useState(''), [why, setWhy] = useState('');
  const none = !!t.tree && !places.length;
  // D13: 머리 「새 지도 만들기」 없음 · 지도 없는 층을 고르면 오른쪽 「지도 스캔」(그 층의 u7_6) · 층이 없으면 현장 목록 위 「추가」 로 먼저 등록
  // 「추가」 는 영어 사전에서 기록 비교 뜻(Added)이라 이 단추만 Add
  const lang = useLang();
  const [adding, setAdding] = useState(false), [added, setAdded] = useState('');
  const [cloud, setCloud] = useState<CloudFile>(), [registering, setRegistering] = useState(false), [cloudPick, setCloudPick] = useState(false);
  // 오른쪽 칸 흐름(지도 있는 층에서 「새 지도」 · 층 화면 ⋯ 「새 지도 올리기」 · 「지도 스캔」 으로 들어옴)
  const [floorAdd, setFloorAdd] = useState(false);   // 오른쪽 칸 「층 추가」
  const [flowOn, setFlowOn] = useState(start?.floor ?? ''), [flowStep, setFlowStep] = useState<FlowStep>(start?.step ?? 'home'), [flowN, setFlowN] = useState(0);
  const close = () => { setAdding(false); setCloud(undefined); setCloudPick(false); };
  const resetFlow = () => { closeEmbeddedScan(); setFloorAdd(false); setFlowOn(''); setFlowStep('home'); setFlowN((n) => n + 1); };
  const add = () => { close(); resetFlow(); setManage(false); setAdding(true); setWhy(''); setAdded(''); };
  const selectBuilding = (id: string) => {
    if (registering) return;
    close(); resetFlow(); setManage(false); setBid(id); setFid(''); setWhy(''); setAdded('');
  };
  const selectFloor = (id: string) => {
    setFid(id); setWhy(''); setAdded(''); setFloorAdd(false);
    if (fl?.id !== id) resetFlow();
  };
  const mode = (next: boolean) => { if (!registering) { close(); resetFlow(); setManage(next); } };
  const readyCloud = (file: CloudFile) => { add(); setCloud(file); };
  const picking = !adding && !cloudPick;
  const asset = !!cur && assetSite(cur.site, cur.building.name);
  const top = asset && !!v;
  const msg = why || added || note?.text;
  // 층 줄 「⋯」 → 이름 · 메모 고치기(실측 · 데모 현장 같은 칸 · vermeta.tsx). meta = 고칠 판과 그 층 이름
  const [meta, setMeta] = useState<{ v: MapVersion; where: string } | null>(null);
  return <div className={`proto${light() ? ' light' : ''} u7`} aria-label="지도 고르기" data-u7={manage ? 'u7_2_manage' : 'u7_1_pick'}>
    <div className="pane side" aria-label="현장"><div className="row" style={{ justifyContent: 'space-between', padding: '0 6px 4px' }}><span className="ttl">현장</span><span className="row" style={{ gap: '10px' }}>{t.tree && <span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }} data-map-count>지도 {maps} 개</span>}
        <button type="button" className="btns" aria-pressed={adding} disabled={registering} style={{ height: '32px', padding: '0 12px', fontSize: '12.5px', borderRadius: '10px' }} data-add-place onClick={add}>{ic(14, PLUS)}{lang === 'en' ? <span translate="no">Add</span> : '추가'}</button></span></div>
      {/* 시안 u7_1 두 묶음: 지도가 있는 건물(머리 = 그 장소 이름들 「국내 · 해외 · 시험」) · 실제 현장인데 지도 0 개(「실제 현장 · 아직 스캔 전」 · 점선 · 층 이름).
          「스캔 예정 월 · 화」 는 서버 값이 없어 뺌 */}
      <div className="u7-rail-scroll">{t.tree && rail.map((g, k) => <div key={g.late ? 'late' : 'maps'} aria-label={g.head || '현장'} data-rail-group={g.late ? 'late' : 'maps'}><div className="h3" style={k ? { marginTop: '14px' } : undefined}>{g.head}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>{g.rows.map(({ site: st, building: b, n }) =>
          <button type="button" key={b.id} className={`site${!adding && b.id === cur?.building.id ? ' on' : ''}`} style={n ? undefined : { opacity: 0.72 }} disabled={registering} aria-pressed={!adding && b.id === cur?.building.id} data-building={b.id} data-site={st.name}
            onClick={() => selectBuilding(b.id)}><span className="av" style={n || b.id === cur?.building.id ? undefined : { background: 'transparent', border: '1.5px dashed var(--line2)' }}>{ic(19, PIN)}</span>
            <span className="u7-site-copy"><span translate="no">{mapName(b.name, lang)}</span><small>{g.late ? [...byLevel(b.floors).map((f) => mapName(f.name, lang)), mapText(planText(st), lang)].filter(Boolean).join(' · ') : [
              mapText(regionOf(st), lang), st.name === b.name ? '' : mapName(st.name, lang), placeCount(b.floors.length, unitOf(b.floors), lang),
            ].filter(Boolean).join(' · ')}</small></span><span className="mu2" style={{ fontSize: '12.5px' }}>{n}</span></button>)}</div></div>)}
      {t.tree && !blds.length && <p className="mu2" style={{ fontSize: '13px', margin: '14px 6px' }}>아직 층이 있는 건물이 없습니다.</p>}</div>
      <p className="u7-rail-foot mu2">층마다 지도를 따로 등록합니다.</p></div>
    <div className="head"><span className="ttl" style={{ fontSize: '26px' }}>지도</span>{cur && picking && <span className="mu2" style={{ fontSize: '14px', fontWeight: 600 }} data-u7-sub translate="no">{[...new Set([cur.building.name, cur.site.name])].map((name) => mapName(name, lang)).join(' · ')}</span>}
      {/* 알림 한 줄: 머리 줄 안(제목 뒤 · 고르기/관리 앞) 흐름 칸이라 아래 카드 위 테두리를 덮지 않는다 */}
      {msg && <p className="g dk" role={!why && (added || note?.ok) ? 'status' : 'alert'} style={{ position: 'static', margin: '0 0 0 8px', minWidth: 0, flex: '0 1 auto', height: 'auto', padding: '6px 14px', fontSize: '12.5px', lineHeight: '1.45', fontWeight: 600 }} data-u7-note>{msg}
        {!why && !added && note?.act && <button type="button" style={{ marginLeft: '10px', color: 'var(--pr3)', fontWeight: 800 }} onClick={note.act.run}>{note.act.label}</button>}</p>}
      <div className="seg2" style={{ marginLeft: 'auto' }} role="group" aria-label="고르기 · 관리"><button type="button" disabled={registering} className={manage ? '' : 'on'} aria-pressed={!manage} data-seg="고르기" onClick={() => mode(false)}>고르기</button>
        <button type="button" disabled={registering} className={manage ? 'on' : ''} aria-pressed={manage} data-seg="관리" onClick={() => mode(true)}>관리</button></div>
      {admin && !manage && picking && <button type="button" className="btns u7-cloud-file-button" data-new-cloud
        onClick={() => { resetFlow(); setCloudPick(true); setWhy(''); setAdded(''); }}>{ic(16, UP)}3D 지도 올리기</button>}
</div>
    {/* 서버 끊김(t.down) = 앱 섬 하나만 · 오류 칸 · 불러오는 중 글 없음(빈 자리 또는 이전 목록 그대로 · W152 mai 08:30) */}
    {t.err && !t.down && <div className="pane" style={{ left: '348px', top: '160px', right: '24px', height: '120px', padding: '22px' }} role="alert"><p className="ttl" style={{ fontSize: '16px', marginRight: '150px', lineHeight: '1.5' }}>장소 목록을 받지 못했습니다. {t.err}</p>
      <div className="btns" role="button" tabIndex={0} style={{ position: 'absolute', right: '22px', top: '30px', height: '44px', width: '120px' }} data-retry onClick={t.again}>다시 시도</div></div>}
    {!t.tree && !t.err && !t.down && <p className="mu2" role="status" style={{ position: 'absolute', left: '372px', top: '176px', fontSize: '14px' }}>장소 목록을 불러오는 중</p>}
    {/* 지도 0 개 = 시안 u11_7 그림 · 제목 · 글 · 칠한 단추 「로봇 탭으로」 하나(.pane.empty · 자리는 고르기 칸 그대로라 머리줄을 덮지 않음).
        아래 보조 단추(지도 만들기 · 파일 올리기)는 시안 밖 · 새로 그림: 지도 0 개 조직이 지도를 시작할 길(조정 22:27) */}
    {cloudPick && !manage && <NewCloud confirm={readyCloud} close={close} />}
    {adding && !manage && <AddPlace cloud={cloud} cancel={cancel} close={close} again={t.again} onBusy={setRegistering}
        done={(f, imported) => { if (imported) onMeta?.(imported); close(); setBid(f.building_id); setFid(f.id); setFlowStep('home'); setWhy(''); setAdded(imported ? '3D 지도를 저장했습니다.' : '현장과 층을 저장했습니다. 지도 스캔 또는 파일 올리기를 선택하세요.'); }} />}
    {none && !manage && picking && <MapEmpty kind="map" className="pane empty" style={{ left: '348px', top: '160px', right: '24px', bottom: '24px' }} title="아직 지도가 없습니다"
      why="현장과 층을 먼저 등록한 뒤 로봇으로 걸으며 스캔합니다.">
      <button type="button" className="btnp" data-empty-add onClick={add}>{ic(18, PLUS)}새 현장 등록</button></MapEmpty>}
    {manage ? <Manage t={t} lang={lang} vers={vers} ed={ed} cancel={cancel} onRestore={onRestore} />
      : picking && cur && <><div className="pane" style={{ left: '348px', top: '160px', width: '620px', bottom: '24px', padding: '22px 18px 66px', display: 'flex', flexDirection: 'column' }} aria-label="층 목록">
        <div className="row" style={{ justifyContent: 'space-between', padding: '0 6px 12px' }}><span className="ttl">{mapName(cur.building.name, lang)} · {lang === 'en' ? 'Floors' : '층'}</span></div>{/* 「층마다 지도 하나」 는 왼쪽 줄 아래 「층마다 지도를 따로 등록합니다.」 와 같은 말이라 뺌(W182) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: '0 1 auto', minHeight: 0, overflowY: 'auto' }} data-floor-list>{floors.map((f) => { const x = f.approved_version_id ? vers[f.approved_version_id] : undefined, [tc, tt] = x ? tagOf(x) : ['', ''];
          return <div key={f.id} className={`frow${f.id === fl?.id ? ' on' : ''}`} role="button" tabIndex={0} aria-pressed={f.id === fl?.id} data-floor-row={f.id} {...press(() => selectFloor(f.id))}>
            {f.approved_version_id ? <div className="th"><Thumb id={f.approved_version_id} v={x} topView={asset} /></div> : <ThArt />}
            <div style={{ flex: 1, minWidth: 0 }}><div className="row" style={{ gap: '10px' }}><b translate="no">{mapName(f.name, lang)}</b>{x && <span className={tc}>{tt}</span>}
              {x && voxelOf(x) && <span className="tag m" style={{ marginLeft: '8px' }} data-voxel-chip>3D</span>}</div>
              {x && <div className="meta">{x.label && <span className="u7-ver-label" translate="no" title={x.label} data-ver-label>{x.label}</span>}<span>{pointsText(x) && `${pointsText(x)} · `}{areaOf(x)} ({meters(x).wh})</span><span>{dateOf(x)} · v{x.number}</span></div>}</div>
            {x && <div className="u7-row-more" onClick={(e) => e.stopPropagation()}>
              <button type="button" className="btns u7-row-meta" data-meta-edit onClick={() => setMeta({ v: x, where: `${mapName(cur.building.name, lang)} · ${mapName(f.name, lang)} · v${x.number}` })}>이름 · 메모</button></div>}
            {ic(18, CHEV, { transform: 'rotate(-90deg)', color: '#9aa19d' })}</div>; })}</div>
        {/* W129: 그림은 목록 다음 남은 자리에만(바닥 붙임 · 최대 300 · 자리가 모자라면 줄어듦 · 없으면 0) · 목록이 칸을 넘으면 목록만 스크롤 */}
        {floors.length >= 1 && <div style={{ flex: '1 1 0', minHeight: 0, display: 'flex', alignItems: 'flex-end', margin: '0 6px' }} data-stack-room><Stack floors={floors} sel={fl?.id} pick={selectFloor} /></div>}
        <div style={{ position: 'absolute', left: '24px', right: '24px', bottom: '22px', display: 'flex', gap: '10px', alignItems: 'center', fontSize: '12.5px', color: 'var(--mu2)', fontWeight: 600 }} data-legend>
          <span className="tag m">실측 지도</span>현장 스캔<span className="tag">가져온 지도</span>외부 3D 파일<span className="tag d">시험 지형</span>직접 만든 지형</div></div>
      {floorAdd && <div className="pane" style={{ left: '992px', top: '160px', right: '24px', bottom: '24px', overflow: 'hidden', padding: 0 }} aria-label="층 추가" data-flow-pane>
        <AddFloor site={cur.site} building={cur.building} cancel={cancel} close={() => setFloorAdd(false)} done={(id) => { setFloorAdd(false); setFid(id); setWhy(''); setAdded('층을 추가했습니다. 오른쪽에서 지도를 만드세요.'); t.again(); }} /></div>}
      {!floorAdd && fl && (!fl.approved_version_id || flowOn === fl.id) && <div className="pane" style={{ left: '992px', top: '160px', right: '24px', bottom: '24px', overflow: 'hidden', padding: 0 }} aria-label="미리 보기" data-flow-pane>
        {/* W60: 지도 없는 층 · 「새 지도」 = 이 칸 안 흐름(끌어 놓기 → 나란히 미리 보기 → 새 판으로 올리기 → 승인 · 스캔 로봇 고르기). 안쪽 화면 없음 */}
        <FloorFlow key={`${fl.id}:${flowN}`} p={{ site: cur.site, building: cur.building, floor: fl }} now={v ?? null} user={user} robots={robots} places={places} admin={admin} cancel={cancel} start={flowStep}
          scanned={(id) => { closeEmbeddedScan(); t.again(); choose(fl.id, null, id); }}
          close={fl.approved_version_id ? () => setFlowOn('') : undefined} addFloor={() => setFloorAdd(true)}
          done={(_id, text) => { setFlowOn(''); setFlowN((k) => k + 1); setWhy(''); setAdded(text); t.again(); }} /></div>}
      {!floorAdd && fl && fl.approved_version_id && flowOn !== fl.id && <div className="pane" style={{ left: '992px', top: '160px', right: '24px', bottom: '24px', overflow: 'hidden', padding: 0 }} aria-label="미리 보기">
        {/* 시안 u7_1 「3D 보기 · 미리 보기」: 판에 서버 3D 모형이 있으면 그 모형(Map3D still · 점토 결), 없으면 판의 2D 그림을 점토로 세운 비스듬한 위 시점(ClayMap). 시뮬 월드 · 로봇 실시간은 그리지 않음(팀장 22:37).
            판이 없는 층 = 시안 u11_7 꼴 빈 칸(그림 · 제목 · 글), 숫자 없음 */}
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }} data-u7-preview>{top ? <Thumb key={v.id} id={v.id} v={v} overview topView className="u7-top-preview" />
          : v && modelOf(v) && no3 !== v.id ? <Map3D key={v.id} v={v} robots={[]} still missing={() => setNo3(v.id)} />
          : v ? <ClayMap key={v.id} v={v} light={light()} />
          : fl.approved_version_id ? <p className="mu2" role="status" style={{ position: 'absolute', left: '28px', top: '90px', right: '28px', fontSize: '14px' }}>지도를 불러오는 중</p>
          : null}</div>
        {v && <div className="pv-fade" data-pv-fade />}
        {v && <div className="g dk" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }} data-tag3d>
          {ic(16, top ? LAYERS : CUBE)}{top ? '위에서 본 지도' : '3D 보기 · 미리 보기'}</div>}
        {purposeOf(cur.site) === 'REAL' && <button type="button" className="btns u7-pv-add" data-floor-add onClick={() => setFloorAdd(true)}>층 추가</button>}
        <div style={{ position: 'absolute', left: '28px', right: '28px', bottom: '26px' }}>
          <div className="row" style={{ gap: '10px' }}><span className="pv-ttl" style={{ fontSize: '28px', fontWeight: 800, letterSpacing: '-.03em' }} data-prev-title translate="no">{mapName(cur.building.name, lang)} · {mapName(fl.name, lang)}</span>{v && <span className={tagOf(v)[0]}>{tagOf(v)[1]}</span>}</div>
          {v && <div className="row pv-meta" style={{ gap: '22px', marginTop: '12px', fontSize: '13.5px', fontWeight: 600 }}>
            {pointsText(v) && <span className="row" style={{ gap: '6px' }} data-pv-points>{ic(16, DOTS)}{pointsText(v)}</span>}<span className="row" style={{ gap: '6px' }}>{ic(16, LAYERS)}{areaOf(v)}</span><span className="row" style={{ gap: '6px' }}>{ic(16, CLOCK)}{dateOf(v)} {howOf(v)} · v{v.number}</span>
            <span className="row" style={{ gap: '6px' }}>{ic(16, BAN)}금지 구역 {nogo(v)}</span></div>}
          {fl.approved_version_id && <div className="row" style={{ gap: '10px', marginTop: '20px' }}><div className="btnp" role="button" tabIndex={0} style={{ height: '52px', flex: 1, fontSize: '15px' }} data-open-map onClick={() => choose(fl.id)}>지도 열기</div>
            <div className="btns pv-hist" role="button" tabIndex={0} style={{ height: '52px', width: '170px', fontSize: '14px' }} data-open-history onClick={() => choose(fl.id, 'history')}>{ic(17, HIST)}버전 기록</div>
            {purposeOf(cur.site) === 'REAL' && <button type="button" className="btns pv-hist" style={{ height: '52px', width: '150px', fontSize: '14px' }} data-flow-open onClick={() => { setFlowStep('home'); setFlowOn(fl.id); }}>{ic(16, UP)}새 지도</button>}
            {demoOf(cur.site) && purposeOf(cur.site) !== 'REAL' && <button type="button" className="btns pv-hist" style={{ height: '52px', width: '150px', fontSize: '14px' }} data-scan-start onClick={() => { setFlowStep('scan'); setFlowOn(fl.id); }}>{ic(16, SCAN)}지도 스캔</button>}</div>}</div>
      </div>}</>}
    {meta && <MetaSheet key={meta.v.id} v={meta.v} where={meta.where} cancel={cancel} close={() => setMeta(null)} gone={t.again}
      saved={(x) => { setMeta(null); onMeta?.(x); setWhy(''); setAdded('지도 이름을 저장했습니다.'); }} />}
    {children}
  </div>;
}

type PK = 'sites' | 'buildings' | 'floors';
type Row = { id: string; name: string; level?: number };
/** 관리(시안 u7_2 · 팀장 12:38 「추가 단추 필요 없음」): 가운데 나무 = 줄 안 이름 바꾸기 · 휴지통만, 오른쪽 = 휴지통 되돌리기. 만들기 입구는 왼쪽 「추가」 · 오른쪽 큰 칸 「층 추가」 둘뿐.
 *  가운데 나무: 연필 = 그 줄 자리에서 바로 고치기(목록 아래 폼 없음) · 휴지통 = 그 줄에서 확인 · 서버가 거절하면 까닭을 그 줄 아래 한 줄로.
 *  장소 · 건물을 지우면 안의 층 · 건물도 같이 휴지통으로(서버는 안이 남은 장소를 409 로 거절하므로 안쪽부터 지운다 · Maps.trash) */
function Manage({ t, lang, vers, ed, cancel, onRestore }: { t: ReturnType<typeof useTree>; lang: Lang; vers: Record<string, MapVersion>; ed: Ed; cancel?: AbortSignal; onRestore: () => void }) {
  const sites = t.tree?.items.filter(ed.own) ?? [];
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
      onClick={() => { setAsk(null); setWhy(null); setEdit({ kind: k, id: x.id, name: x.name, level: String(x.level ?? 1) }); }}>{ic(16, EDIT)}</button>
    <button type="button" disabled={ed.busy || busy} aria-label={lang === 'en' ? `Move ${mapName(x.name, lang)} to Trash` : `${x.name} 휴지통으로`} style={row} data-del={x.id}
      onClick={() => { setEdit(null); setWhy(null); setAsk({ kind: k, x }); }}>{ic(16, TRASH)}</button></span>;
  /** 그 줄 자리의 고치기 칸(Enter 저장 · Esc 취소) */
  const inline = (k: PK) => edit && <form className="row u7-inline" onSubmit={save} noValidate aria-label="이름 바꾸기" data-inline-edit={edit.id}
    onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); setWhy(null); } }}>
    <input className="inp" aria-label="이름" maxLength={128} value={edit.name} autoFocus disabled={busy} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
    {k === 'floors' && <input className="inp u7-inline-level" aria-label="층 번호" inputMode="numeric" maxLength={6} value={edit.level} disabled={busy} onChange={(e) => setEdit({ ...edit, level: e.target.value })} />}
    <button type="submit" className="btnp" disabled={busy} data-inline-save>{busy ? '저장 중' : '저장'}</button>
    <button type="button" className="btns" disabled={busy} onClick={() => { setEdit(null); setWhy(null); }}>취소</button></form>;
  /** 그 줄의 휴지통 확인 · 안쪽까지 함께 지움을 알림 */
  const confirmRow = (x: Row) => ask?.x.id === x.id && <div className="row u7-inline" role="group" aria-label="휴지통 확인" data-row-ask={x.id}>
    <span className="u7-inline-q">{inner(ask) ? `안의 ${inner(ask)}도 함께 휴지통으로 옮길까요?` : '휴지통으로 옮길까요?'}</span>
    <button type="button" className="btns u7-bad" disabled={busy} data-row-drop onClick={drop}>{busy ? '옮기는 중' : '휴지통으로'}</button>
    <button type="button" className="btns" disabled={busy} onClick={() => setAsk(null)}>취소</button></div>;
  const note = (x: Row) => why?.id === x.id && <p role="alert" className="u7-row-why" data-row-why={x.id}>{why.text}</p>;
  const name = (x: Row, k: PK, body: ReactNode) => (edit?.id === x.id ? inline(k) : ask?.x.id === x.id ? <>{body}{confirmRow(x)}</> : body);
  return <>
    <div className="pane" style={{ left: '348px', top: '160px', width: '760px', bottom: '24px', padding: '22px 20px', overflowY: 'auto' }} aria-label="장소 · 건물 · 층 편집" data-manage-edit>
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">장소 · 건물 · 층 편집</span></div>
      <p className="mu2" style={{ fontSize: '13px', margin: '8px 0 4px' }}>연필로 이름을 바꾸고 휴지통으로 지웁니다. 지운 것은 오른쪽에서 되돌립니다.</p>
      {sites.map((s) => <div key={s.id} aria-label={`${mapText('장소', lang)} ${mapName(s.name, lang)}`}>
        <div className="row" style={{ minHeight: '50px', gap: '10px', padding: '0 12px', borderRadius: '12px', background: 'rgba(255,255,255,.04)', marginTop: '14px', fontWeight: 700, fontSize: '14.5px' }} data-manage-site={s.id}>{ic(18, PIN)}
          {name(s, 'sites', <><span translate="no">{mapName(s.name, lang)}</span><span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }}>{placeCount(s.buildings.length, '건물', lang)}</span></>)}
          {edit?.id !== s.id && tool('sites', s)}</div>
        {note(s)}
        {s.buildings.map((b) => <div key={b.id}>
          <div className="row" style={{ minHeight: '44px', gap: '10px', padding: '0 12px 0 28px', fontSize: '14px', fontWeight: 700, borderBottom: '1px solid var(--line)' }} data-manage-building={b.id}>
            {name(b, 'buildings', <><span translate="no">{mapName(b.name, lang)}</span><span className="mu2" style={{ fontSize: '12.5px', fontWeight: 600 }}>{placeCount(b.floors.length, '층', lang)}</span></>)}
            {edit?.id !== b.id && tool('buildings', b)}</div>
          {note(b)}
          {byLevel(b.floors).map((f) => { const x = f.approved_version_id ? vers[f.approved_version_id] : undefined;
            return <Fragment key={f.id}><div className={`u7-manage-floor${edit?.id === f.id || ask?.x.id === f.id ? ' u7-editing' : ''}`} data-manage-floor={f.id}>
              <span className="th" style={{ width: '54px', height: '34px', borderRadius: '7px', overflow: 'hidden', flex: 'none', background: '#000', border: '1px solid var(--line)' }} title={f.approved_version_id ? undefined : '지도 없음'}>
                {f.approved_version_id ? <Thumb id={f.approved_version_id} v={x} /> : <EmptyThumb />}</span>
              {edit?.id === f.id ? inline('floors') : ask?.x.id === f.id ? confirmRow(f) : <>
                <div className="row u7-floor-name"><span title={mapName(f.name, lang)} translate="no">{mapName(f.name, lang)}</span>
                  {x && <span className={tagOf(x)[0]}>{tagOf(x)[1]}</span>}</div>
                <span className="mu2 u7-manage-date">{x && `${md(x.created_at)} · v${x.number}`}</span>{tool('floors', f)}</>}</div>
              {note(f)}</Fragment>; })}
          {!b.floors.length && <p className="mu2" style={{ fontSize: '12.5px', padding: '10px 0 0 44px' }}>아직 층이 없습니다.</p>}</div>)}
        {!s.buildings.length && <p className="mu2" style={{ fontSize: '12.5px', padding: '10px 0 0 28px' }}>아직 건물이 없습니다.</p>}</div>)}
      {t.tree && !sites.length && <p className="mu2" style={{ fontSize: '13px', marginTop: '14px' }}>등록된 현장이 없습니다. 왼쪽 「추가」 로 등록하세요.</p>}
      {ed.edits}
    </div>
    <TrashPane t={t} cancel={cancel} onRestore={onRestore} />
  </>;
}
/** 함께 지워질 안쪽(장소 = 건물 · 층, 건물 = 층) 글 · 없으면 '' */
const inner = (a: { kind: PK; x: { buildings?: MapSite['buildings']; floors?: MapFloor[] } }) => {
  const b = a.kind === 'sites' ? a.x.buildings ?? [] : [], f = a.kind === 'sites' ? b.flatMap((y) => y.floors) : a.kind === 'buildings' ? a.x.floors ?? [] : [];
  return [b.length ? `건물 ${b.length}` : '', f.length ? `층 ${f.length}` : ''].filter(Boolean).join(', ');
};
