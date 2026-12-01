// 지도 탭 오른쪽 큰 칸 안 흐름(W60 · 팀장 11/30 12:28 · 12:35): 층을 고르면 같은 칸 안에서 끝까지 끝난다. 안쪽 화면 · 뒤로 가기 화면 없음.
//  올리기: 파일 끌어 놓기(또는 고르기) → 지금 지도와 나란히 미리 보기 → 새 판으로 올리기 → 승인 결과.
//    3D 지도(.pcd · .ply) = POST /floors/{id}/voxel-maps(총괄만 · 서버 판정) · 그림 + 설정(.png · .pgm + .yaml) = POST /uploads 두 번 → POST /floors/{id}/map-versions.
// 스캔: u7_6 로봇 고르기 · 실시간 지도 · 저장 · 후처리를 같은 칸에서 이어 간다.
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { MapFeatures, MapVersion } from '../../../../contracts/ts';
import { ApiFail, api } from '../../api';
import type { Robot, User } from '../../fake';
import { useLang } from '../../lang';
import { scanFloorOf, scanHash } from '../../menu';
import { IMAGE_MAX, TOO_BIG, YAML_MAX, imageType, upFail } from '../maps';
import { demoOf, isUpload, isVersion, purposeOf, shape, type Place } from '../mapbase';
import { Thumb } from '../mapthumb';
import { CloudPreview, readCloud, type CloudFile } from './cloud-preview';
import { EmptyArt, ic } from './pick';
import { SCAN_LIVE, SCAN_OPEN, FloorScanStatus, ScanScreen, floorScanKind, liveLine, useFloorScan } from './scan';
import { mapName } from './map-names';

const UP = <><path d="M12 13v8" /><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" /><path d="m8 17 4-4 4 4" /></>;
const SCAN = <><path d="M3 7V5a2 2 0 0 1 2-2h2" /><path d="M17 3h2a2 2 0 0 1 2 2v2" /><path d="M21 17v2a2 2 0 0 1-2 2h-2" /><path d="M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></>;
export type FlowStep = 'home' | 'scan';
export function closeEmbeddedScan() {
  const floor = scanFloorOf(location.hash);
  if (floor && history.state?.mapPaneScan === floor) history.replaceState(null, '', '#/map');
}
/** 고른 파일: 3D 점 지도 하나, 또는 그림 + 설정 둘 */
type Picked = { kind: 'cloud'; cloud: CloudFile } | { kind: 'image'; img: File | null; yml: File | null; url: string; w: number; h: number; res: number | null };

/** 지금 지도(있으면)와 새 파일을 나란히 */
function Side({ title, children }: { title: string; children: ReactNode }) {
  return <div className="u7-flow-side"><div className="u7-flow-side-ttl">{title}</div><div className="u7-flow-side-pic">{children}</div></div>;
}

/** PGM(P5 8비트) 그림을 캔버스로 그려 미리 보기 주소로(브라우저는 pgm 을 못 그림) · 못 읽으면 null */
async function pgmUrl(f: File): Promise<{ url: string; w: number; h: number } | null> {
  const b = new Uint8Array(await f.arrayBuffer());
  const head = new TextDecoder('latin1').decode(b.subarray(0, 256)).replace(/#[^\n]*\n/g, '\n');
  const m = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(head);
  if (!m) return null;
  const w = +m[1], h = +m[2], max = +m[3];
  if (!w || !h || !max || max > 255 || b.length < w * h) return null;
  const px = b.subarray(b.length - w * h);   // 8비트 P5 = 머리 뒤 마지막 w × h 바이트
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); if (!ctx) return null;
  const d = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { const g = Math.round(px[i] * 255 / max); d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = g; d.data[i * 4 + 3] = 255; }
  ctx.putImageData(d, 0, 0);
  return { url: c.toDataURL(), w, h };
}

/** 오른쪽 큰 칸 안 흐름. now = 지금 승인 판(없으면 null) · done = 새 판 id(목록 · 나무를 다시 받음) · close = 올리기 칸 닫기(지도 있는 층만) */
export function FloorFlow({ p, now, user, robots, places, admin, cancel, start, done, scanned, close, addFloor }: { p: Place; now: MapVersion | null; user: User; robots: Robot[]; places: Place[]; admin: boolean; cancel?: AbortSignal;
  start?: FlowStep; done: (id: string, text: string) => void; scanned: (id: string, text: string) => void; close?: () => void; addFloor?: () => void }) {
  const lang = useLang();
  const [step, setStep] = useState<FlowStep>(start ?? 'home');
  const [pick, setPick] = useState<Picked | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(''), [over, setOver] = useState(false);
  const [made, setMade] = useState<MapVersion | null>(null);
  const fileIn = useRef<HTMLInputElement>(null), reader = useRef<AbortController>();
  const [versions, setVersions] = useState<MapVersion[] | null>(null);
  useEffect(() => () => reader.current?.abort(), []);
  useEffect(() => {
    if (step !== 'scan') return;
    if (/^#\/?map\/?$/.test(location.hash)) history.replaceState({ mapPaneScan: p.floor.id }, '', scanHash(p.floor.id));
    const request = new AbortController();
    api.versions(p.floor.id, request.signal).then(
      (items) => { if (!request.signal.aborted) setVersions(items); },
      () => { if (!request.signal.aborted && !p.floor.approved_version_id) setVersions([]); },
    );
    return () => request.abort();
  }, [step, p.floor.id, p.floor.approved_version_id]);
  const title = `${mapName(p.building.name, lang)} · ${mapName(p.floor.name, lang)}`;
  const real = purposeOf(p.site) === 'REAL', demo = demoOf(p.site);
  const canUpload = real && p.floor.provenance !== 'SIMULATION';
  const canScan = demo || canUpload;
  // W158: 지도 없는 층이 스캔 중이면 「지도 없음 · 지도 스캔」 대신 층 화면(FloorScan)과 같은 글 · 같은 단추. 같은 읽기(useFloorScan) · 지도 있는 층 · 흐름 안(스캔 · 올린 뒤)에서는 읽지 않음
  const fs = useFloorScan(p.floor.id, user, robots, demo, !!now || step !== 'home' || !!made);
  const scanState = floorScanKind(fs);
  /** 끌어 놓은 · 고른 파일들을 스스로 가르고(팀장 13:04: 형식 고르는 단계 없음) 다 모이면 바로 올린다. 그림 + 설정 중 하나만 오면 모자란 것을 한 줄로 */
  const take = async (files: File[]) => {
    if (busy || !canUpload) return;
    if (p.floor.approved_version_id && !now) return setErr('지도를 불러오는 중');
    setErr(''); setMade(null);
    const cloud = files.find((f) => /\.(pcd|ply)$/i.test(f.name));
    if (cloud) {
      if (!admin) return setErr('3D 지도는 총괄 계정으로 올립니다.');
      const request = new AbortController();
      reader.current = request; setBusy('파일을 읽는 중');
      try {
        const x: Picked = { kind: 'cloud', cloud: await readCloud(cloud, request.signal) };
        if (!request.signal.aborted) { setPick(x); await send(x); }
      } catch (error) {
        if (!request.signal.aborted) setErr((error as Error).message);
      } finally {
        if (!request.signal.aborted) setBusy('');
      }
      return;
    }
    const prev = pick?.kind === 'image' ? pick : null;
    const img = files.find((f) => /\.(png|pgm)$/i.test(f.name)) ?? prev?.img ?? null, yml = files.find((f) => /\.ya?ml$/i.test(f.name)) ?? prev?.yml ?? null;
    if (!img && !yml) return setErr('.pcd · .ply 3D 지도나 .png · .pgm 그림과 .yaml 설정을 고르세요.');
    if ((img && img.size > IMAGE_MAX) || (yml && yml.size > YAML_MAX)) return setErr(TOO_BIG);
    let url = prev?.img === img ? prev.url : '', w = prev?.img === img ? prev.w : 0, h = prev?.img === img ? prev.h : 0;
    if (img && !url) {
      if (/\.pgm$/i.test(img.name)) { const x = await pgmUrl(img).catch(() => null); if (x) ({ url, w, h } = x); }
      else if (typeof URL.createObjectURL === 'function') { url = URL.createObjectURL(img); w = 0; h = 0; }   // 크기는 그린 뒤 onLoad 로
    }
    const res = yml ? Number(/^\s*resolution\s*:\s*([0-9.eE+-]+)/m.exec(await yml.text().catch(() => ''))?.[1]) || null : prev?.res ?? null;
    const x: Picked = { kind: 'image', img, yml, url, w, h, res };
    setPick(x);
    if (!img) return setErr(`${yml!.name} 만 받았습니다. 지도 그림(.png 나 .pgm)을 함께 놓으세요.`);
    if (!yml) return setErr(`${img.name} 만 받았습니다. 설정 파일(.yaml)을 함께 놓으세요.`);
    void send(x);
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); take([...e.dataTransfer.files]); };
  /** 새 판으로 올리기: 서버가 바로 승인 판으로 받는다(10-27 결재 없음). PENDING 이면 승인 기다림으로 보인다 */
  const send = async (x: Picked) => {
    setErr('');
    if (x.kind === 'cloud') {
      setBusy('올리는 중');
      try {
        const r = await api.voxelUpload(p.floor.id, x.cloud.file, { name: x.cloud.file.name.replace(/\.(pcd|ply)$/i, '').slice(0, 40) || '3D 지도', format: x.cloud.format, base: now?.id ?? null }, cancel);
        if (!r?.map?.id || r.map.floor_id !== p.floor.id) throw new ApiFail(0, 'BAD_BODY', '올린 결과를 확인하지 못했습니다. 버전 기록을 확인하세요.');
        setMade(r.map);
      } catch (e) { const f = e as ApiFail; if (f.code !== 'CANCELED') setErr(f.status === 409 ? (f.message || '이 층 지도가 그사이 바뀌었습니다. 다시 고르세요.') : f.message); }
      finally { setBusy(''); }
      return;
    }
    const type = x.img && imageType(x.img);
    if (!x.img || !x.yml) return;
    if (!type) return setErr('그림은 .png 나 .pgm 이어야 합니다.');
    let at = 0;
    try {
      setBusy('그림 올리는 중');
      const a = await api.upload(x.img, type, undefined, cancel).then(shape(isUpload));
      at = 1; setBusy('설정 올리는 중');
      const b = await api.upload(x.yml, 'text/yaml', a.upload_id, cancel).then(shape(isUpload));
      at = 2; setBusy('저장하는 중');
      const k: MapFeatures | null = now?.features ?? null;
      const features: MapFeatures = k ? { zones: k.zones, waypoints: k.waypoints, connectors: k.connectors, edits: [] } : { zones: [], waypoints: [], connectors: [], edits: [] };
      const v = await api.saveVersion(p.floor.id, { base_version_id: now?.id ?? null, image: b.upload_id, features, reason: '지도 파일 올림' }, cancel).then(shape(isVersion));
      if (v.floor_id !== p.floor.id) throw new ApiFail(0, 'BAD_BODY', '');
      setMade(v);
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      setErr(at === 2 && f.status === 0 ? '저장 답을 받지 못했습니다. 저장됐을 수 있으니 버전 기록을 먼저 확인하세요.' : upFail(f, at));
    } finally { setBusy(''); }
  };
  const input = <input ref={fileIn} type="file" accept=".pcd,.ply,.png,.pgm,.yaml,.yml" multiple className="u7-hide" tabIndex={-1} aria-label="지도 파일" data-flow-input onChange={(e) => { take([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ''; }} />;
  const head = <header className="u7-flow-head"><h2 className="ttl" translate="no" data-prev-title>{title}</h2>
    {addFloor && canUpload && !busy && !made && <button type="button" className="btns" data-floor-add onClick={addFloor}>층 추가</button>}
    {close && !busy && <button type="button" className="btns" data-flow-close onClick={close}>닫기</button>}</header>;
  if (step === 'scan') {
    const back = () => {
      closeEmbeddedScan();
      if (start === 'scan' && close) close();
      else { setVersions(null); setStep('home'); }
    };
    return <ScanScreen embedded place={p} back={back} toList={back}
      a={{ floor: p.floor.id, approved: p.floor.approved_version_id, list: versions ?? (now ? [now] : null), user, robots, places, cancel, demo, made: scanned }} />;
  }
  // 올린 뒤: 같은 칸에서 지금 판과 나란히 → 승인 결과 → 확인(나무 · 목록은 done 이 다시 받음)
  if (made) { const ok = made.status === 'APPROVED', text = `v${made.number} ${ok ? '승인됨' : '승인 기다림'}`;
    return <div className="u7-flow" data-flow="made">{head}
      <div className="u7-flow-pair">
        <Side title="지금 지도">{now ? <Thumb id={now.id} v={now} /> : <EmptyArt className="art" />}</Side>
        <Side title="새 지도">{pick?.kind === 'cloud' ? <CloudPreview cloud={pick.cloud} bare /> : pick?.kind === 'image' && pick.url ? <img src={pick.url} alt="" className="u7-flow-img" data-flow-new-img /> : <Thumb id={made.id} v={made} />}</Side>
      </div>
      {pick && <div className="u7-flow-facts mu2" data-flow-facts>{pick.kind === 'cloud' ? <span>{pick.cloud.file.name}</span>
        : <><span>{pick.img?.name}</span><span>{pick.yml?.name}</span>{pick.w > 0 && pick.res && <span>{Math.round(pick.w * pick.res * 10) / 10} × {Math.round(pick.h * pick.res * 10) / 10} m</span>}</>}</div>}
      <footer className="row u7-flow-foot"><p className="u7-flow-ok" role="status" data-flow-made={made.status}>{text}</p>
        <button type="button" className="btnp" data-flow-done onClick={() => done(made.id, `${title} ${text}`)}>확인</button></footer></div>; }
  const scan = () => setStep('scan');
  return <div className="u7-flow" data-flow="home">{head}
    {scanState === 'live' ? <div className="u7-drop" data-flow-drop data-empty="scanning" data-flow-scan="live" aria-label={SCAN_LIVE}>
      <EmptyArt className="art" />
      <h2>{SCAN_LIVE}</h2>
      {liveLine(fs!.p) && <p className="mu2" data-flow-scan-why>{liveLine(fs!.p)}</p>}
      <div className="row u7-drop-acts">
        <button type="button" className="btnp" data-flow-scan-act="open" onClick={scan}>{ic(18, SCAN)}{SCAN_OPEN}</button>
      </div>
    </div>
    : scanState !== 'none' ? <div className="u7-flow-status">
      <FloorScanStatus got={fs} scan={canScan ? scan : null} upload={null} open={(id) => scanned(id, '')} />
    </div>
    : <div className={`u7-drop${over ? ' on' : ''}`} data-flow-drop data-empty={now ? 'drop' : 'pick-floor'} aria-label={now ? '새 지도 올리기' : '지도 없음'} aria-busy={!!busy || undefined} onDragOver={(e) => { if (canUpload) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <EmptyArt className="art" />
      {now && <>
        <h2>새 지도 파일을 여기에 놓으세요</h2>
        <p className="mu2">{admin ? '3D 지도(.pcd .ply)나 그림과 설정(.png .pgm 과 .yaml)을 놓으면 바로 올라갑니다.' : '그림과 설정(.png .pgm 과 .yaml)을 놓으면 바로 올라갑니다.'}</p></>}{/* 지도 없는 층 = 그림 + 「지도 스캔」 · 「지도 올리기」 단추만(W171 · 빈 상태 글 금지 · 읽기 도구에는 칸 aria-label 「지도 없음」) */}
      <div className="row u7-drop-acts">
        {canScan && <button type="button" className={now ? 'btns' : 'btnp'} disabled={!!busy} data-scan-start onClick={scan}>{ic(18, SCAN)}지도 스캔</button>}
        {canUpload && <button type="button" className={now ? 'btnp' : 'btns'} disabled={!!busy} data-flow-pick onClick={() => fileIn.current?.click()}>{ic(16, UP)}지도 올리기</button>}
      </div>
      {busy && <p className="mu2" role="status" data-flow-busy>{busy}</p>}
    </div>}
    {err && <p role="alert" className="u7-register-error" data-flow-err>{err}</p>}
    {input}</div>;
}

/** 이미 있는 현장에 층 더하기(팀장 12:38 · 오른쪽 큰 칸 「층 추가」 한 곳): 건물은 지금 건물 또는 새 건물 이름 · 층 이름 · 층 번호 */
export function AddFloor({ site, building, cancel, done, close }: { site: Place['site']; building: Place['building']; cancel?: AbortSignal; done: (floor: string) => void; close: () => void }) {
  const lang = useLang();
  const [bname, setBname] = useState(''), [name, setName] = useState(''), [level, setLevel] = useState(String(Math.max(0, ...building.floors.map((f) => f.level)) + 1));
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [nb, setNb] = useState(false);
  const save = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (busy) return;
    const n = Number(level), fname = name.trim() || (n < 0 ? `지하 ${-n}층` : `${n}층`);
    if (nb && !bname.trim()) return setErr('새 건물 이름을 넣으세요.');
    if (/[\p{Cc}\p{Cf}]/u.test(name + bname)) return setErr('이름에 줄바꿈이나 탭은 쓸 수 없습니다.');
    if (!/^\s*-?\d+\s*$/.test(level) || Math.abs(n) > 1000) return setErr('층 번호는 -1000부터 1000 사이 정수입니다. 지하 1층은 -1.');
    setBusy(true); setErr('');
    try {
      const b = nb ? (await api.createBuilding(site.id, bname.trim(), cancel))?.id : building.id;
      if (!b) throw new ApiFail(0, 'BAD_BODY', '건물을 만들지 못했습니다.');
      const f = await api.createFloor(b, { name: fname, level: n }, cancel);
      if (!f?.id) throw new ApiFail(0, 'BAD_BODY', '층을 만들지 못했습니다.');
      done(f.id);
    } catch (x) { const f = x as ApiFail; if (f.code !== 'CANCELED') setErr(f.code === 'FLOOR_LEVEL_EXISTS' ? '이 건물에 같은 층 번호가 있습니다.' : f.message); }
    finally { setBusy(false); }
  };
  return <form className="u7-flow" data-flow="add-floor" onSubmit={save} noValidate aria-label="층 추가">
    <header className="u7-flow-head"><h2 className="ttl" translate="no">{mapName(site.name, lang)}</h2><button type="button" className="btns" disabled={busy} onClick={close}>닫기</button></header>
    <p className="u7-flow-q">층 추가</p>
    <div className="seg2" role="group" aria-label="건물"><button type="button" className={nb ? '' : 'on'} aria-pressed={!nb} onClick={() => setNb(false)} translate="no">{mapName(building.name, lang)}</button>
      <button type="button" className={nb ? 'on' : ''} aria-pressed={nb} data-add-building onClick={() => setNb(true)}>새 건물</button></div>
    {nb && <label className="fh-field u7-register-field"><span>건물 이름</span><input className="inp" maxLength={128} value={bname} disabled={busy} onChange={(e) => setBname(e.target.value)} /></label>}
    <div className="u7-floor-fields">
      <label className="fh-field u7-register-field"><span>층 이름</span><input className="inp" maxLength={128} value={name} disabled={busy} placeholder={Number(level) < 0 ? `지하 ${-Number(level)}층` : `${Number(level) || 1}층`} onChange={(e) => setName(e.target.value)} /></label>
      <label className="fh-field u7-register-field"><span>층 번호</span><input className="inp" inputMode="numeric" maxLength={6} value={level} disabled={busy} onChange={(e) => setLevel(e.target.value)} /></label>
    </div>
    {err && <p role="alert" className="u7-register-error" data-flow-err>{err}</p>}
    <footer className="row u7-flow-foot"><button type="submit" className="btnp" disabled={busy} data-add-floor-save>{busy ? '저장 중' : '층 추가'}</button></footer>
  </form>;
}
