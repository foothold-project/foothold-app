// 지형 편집: 브라우저 임시본 + 조직 서버 저장본. 서버 저장마다 위에서 본 지도를 새로 만듭니다.
import { Fragment, lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { CLEARANCE, validateTerrain, type TerrainItem, type TerrainSpec } from '../../../../mobile/sim/terrain/index.js';
import type { Terrain as ServerTerrain } from '../../../contracts/ts';
import { api, ApiFail } from '../api';
import { langPref } from '../lang';
import { mapText } from './u7/map-names';
import { simUrl } from '../simdrive';
import { sim } from '../phone';
import { simWin, useSimThere } from '../simwin';
import { toWorld } from '../simstart';
import './mapscen.css';
import '../proto/ui.pv.css';
import '../proto/pc.pv.css';
import '../proto/light.pv.css';
import './u7/u7.css';
import './terrain.css';

const Terrain3D = lazy(() => import('./terrain3d'));   // three 는 3D 를 열 때만 받는다(첫 로딩 묶음 밖)

type At = { x: number; y: number; yaw: number };
type Item = TerrainItem;
type Spec = TerrainSpec;
type Kind = Item['kind'];

const MAX_ITEMS = 60, LANDING = 1;
const deg = (rad: number) => (rad * 180) / Math.PI;
/** 물체가 차지하는 면적 [몸 기준 x 길이, y 길이] */
const foot = (it: Item): [number, number] =>
  it.kind === 'box' ? [it.sx, it.sy] : it.kind === 'stairs' ? [it.steps * it.run + LANDING, it.width] : [it.length, it.width];
/** 도는 면적의 세계 축 반폭 */
function reach(it: Item) {
  const [L, W] = foot(it), c = Math.abs(Math.cos(it.yaw)), s = Math.abs(Math.sin(it.yaw));
  return [c * L / 2 + s * W / 2, s * L / 2 + c * W / 2];
}
const PREFIX = 'fh.customTerrain.', LAST = 'fh.customTerrainLast';
export const keyOf = (id: string) => PREFIX + id;
/** 약속의 열기 주소(정책은 시뮬 화면 안 모드 고르기) */
export const terrainUrl = (id: string) => `${simUrl('custom')}&terrain=${id}`;
const NUMS: Record<Kind, string[]> = { box: ['sx', 'sy', 'h'], stairs: ['width', 'steps', 'rise', 'run'], ramp: ['length', 'width', 'h'], gap: ['length', 'width'] };
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
/** 저장본은 손으로 고쳐졌거나 옛 형식일 수 있다 — 그릴 수 있는 모양일 때만 받는다 */
function parse(raw: string | null, id: string): Spec | null {
  try {
    const s = JSON.parse(raw ?? 'null');
    const ok = s?.schema === 'fh_custom_terrain/1' && s.id === id && typeof s.name === 'string' && Array.isArray(s.size) && s.size.length === 2 && s.size.every(finite)
      && Array.isArray(s.spawn) && s.spawn.length === 3 && s.spawn.every(finite)
      && Array.isArray(s.items) && s.items.every((it: Item & Record<string, unknown>) => NUMS[it?.kind] && ['x', 'y', 'yaw', ...NUMS[it.kind]].every((k) => finite(it[k])));
    return ok ? s : null;
  } catch { return null; }
}
const fingerprint = (s: Spec) => JSON.stringify(s, ['schema', 'id', 'name', 'size', 'spawn', 'items', 'kind', 'x', 'y', 'yaw', 'sx', 'sy', 'h', 'width', 'steps', 'rise', 'run', 'length']);
const baseKey = (id: string) => `${keyOf(id)}:base`;
function loadBase(id: string): number | undefined {
  try { const n = Number(localStorage.getItem(baseKey(id))); return Number.isSafeInteger(n) && n > 0 ? n : undefined; } catch { return undefined; }
}
const saveBase = (id: string, version: number) => { try { localStorage.setItem(baseKey(id), String(version)); return true; } catch { return false; } };
const save = (s: Spec, version?: number) => {
  try {
    localStorage.setItem(keyOf(s.id), JSON.stringify(s));
    if (version !== undefined && !saveBase(s.id, version)) return false;
    localStorage.setItem(LAST, s.id); return true;
  } catch { return false; }
};
function validateSpec(s: Spec) {
  const result = validateTerrain(s);
  if (/[\p{Cc}\p{Cf}]/u.test(s.name)) result.errors.push({ msg: '지형 이름에는 제어·서식 문자를 쓸 수 없습니다.' });
  return result;
}
function loadLast() {
  try { const id = localStorage.getItem(LAST); return id ? parse(localStorage.getItem(keyOf(id)), id) : null; } catch { return null; }
}
/** 이 브라우저에 저장된 지형. 읽지 못하는 저장본도 지울 수 있게 목록에 남긴다(spec = null) */
function listSaved() {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX) && !k.endsWith(':base')).map((k) => {
      const id = k.slice(PREFIX.length);
      return { id, spec: parse(localStorage.getItem(k), id) };
    }).sort((a, b) => (a.spec?.name ?? a.id).localeCompare(b.spec?.name ?? b.id));
  } catch { return []; }
}
const newId = () => { let id: string; do id = `t-${Math.random().toString(36).slice(2, 10)}`; while (listSaved().some((s) => s.id === id)); return id; };
const blank = (): Spec => ({ schema: 'fh_custom_terrain/1', id: newId(), name: mapText('새 지형', langPref()), size: [12, 12], spawn: [-4.5, 0, 0], items: [] });

const KIND: Record<Kind, { name: string; make: () => Item; icon: ReactNode; hint: string }> = {
  box: { name: '상자', make: () => ({ kind: 'box', x: 0, y: 0, yaw: 0, sx: 1, sy: 1, h: 0.2 }), hint: '판을 눌러 상자를 놓습니다',
    icon: <rect x="5" y="5" width="14" height="14" rx="1" /> },
  stairs: { name: '계단', make: () => ({ kind: 'stairs', x: 0, y: 0, yaw: 0, width: 1.2, steps: 5, rise: 0.12, run: 0.3 }), hint: '판을 눌러 계단을 놓습니다 · 화살표 쪽으로 올라갑니다',
    icon: <path d="M3 20v-4h5v-4h5V8h5V4h3" /> },
  ramp: { name: '경사', make: () => ({ kind: 'ramp', x: 0, y: 0, yaw: 0, length: 2, width: 1.2, h: 0.3 }), hint: '판을 눌러 경사를 놓습니다 · 화살표 쪽이 높습니다',
    icon: <path d="M3 19L21 6v13z" /> },
  gap: { name: '틈', make: () => ({ kind: 'gap', x: 0, y: 0, yaw: 0, length: 0.4, width: 1.5 }), hint: '판을 눌러 바닥이 빠진 틈을 놓습니다',
    icon: <path d="M3 8h6v8H3M21 8h-6v8h6M11 4v2M11 10v2M11 16v2M13 4v2M13 10v2M13 16v2" /> },
};
/** 지도 편집(시안 u7_5) 왼쪽 「학습 지형」 목록 · 오른쪽 크기 칸: 시뮬 지형 편집기가 실제로 놓는 네 종과 처음 크기(KIND.make 그대로 · 지어낸 값 없음). h = 바닥 위 높이(틈은 바닥 아래 깊이 0.5 m) */
export const TERRAIN_KINDS = (['stairs', 'ramp', 'gap', 'box'] as Kind[]).map((kind) => {
  // 지도 위에 놓는 계단 · 경사는 오르막 + 위 평판(LANDING) + 내리막(팀장 12/07 01:4x · mapbase terrainProfile): 긴 쪽 = 2 × 오르는 길이 + 평판
  const it = KIND[kind].make(), [L0, W] = foot(it), L = it.kind === 'stairs' ? 2 * it.steps * it.run + LANDING : it.kind === 'ramp' ? 2 * it.length + LANDING : L0;
  return { kind, name: KIND[kind].name, icon: KIND[kind].icon, L, W, it,
    h: it.kind === 'box' || it.kind === 'ramp' ? it.h : it.kind === 'stairs' ? +(it.steps * it.rise).toFixed(2) : -0.5 };
});
type Tool = 'select' | Kind | 'spawn';
const HINT3 = '물체를 끌어 바닥 위로 옮기고 둥근 손잡이로 돌립니다(R 15°) · 화살로 높이 · 빈 곳 끌기 = 카메라 돌리기, 오른쪽 끌기 = 이동, 휠 = 확대';
const HINT: Record<'select' | 'spawn', string> = { select: '물체를 끌어 옮기고 둥근 손잡이로 돌립니다 · 방향키 5 cm(Shift 50 cm) · Delete 지우기', spawn: '판을 눌러 로봇 시작 위치를 정합니다' };
/** 산 그림(지도 탭 관리 「지형 만들기」 칸과 같은 그림) */
const MOUNT = <path d="m8 3 4 8 5-5 5 15H2L8 3z" />;
const lightOn = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
const IconTool = ({ d }: { d: ReactNode }) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">{d}</svg>;

const snap = (v: number, by = 0.05) => +(Math.round(v / by) * by).toFixed(2);
const clamp = (v: number, a: number) => Math.max(-a, Math.min(a, v));
const toRad = (d: number) => +((d * Math.PI) / 180).toFixed(4);
/** 길이 글자: 소수 둘째 자리까지(16.400000000000002 → 16.4). 저장값은 그대로 두고 보이는 글자만 */
export const m2 = (v: number) => String(+(+v).toFixed(2));
const describe = (it: Item) => it.kind === 'box' ? `${m2(it.sx)}×${m2(it.sy)} m · 높이 ${m2(it.h)} m`
  : it.kind === 'stairs' ? `${it.steps}단 · 끝 높이 ${m2(it.steps * it.rise)} m`
  : it.kind === 'ramp' ? `${m2(it.length)} m · 높이 ${m2(it.h)} m · ${deg(Math.atan2(it.h, it.length)).toFixed(1)}°` : `${m2(it.length)}×${m2(it.width)} m · 깊이 0.5 m`;
const tone = (k: number) => `color-mix(in srgb, var(--accent) ${Math.round(14 + 66 * Math.max(0, Math.min(1, k)))}%, var(--panel2))`;

/** 숫자 칸: 치는 동안의 글자(«0.»·빈칸)는 그대로 두고, 숫자가 되는 순간만 올린다. 범위 밖 값도 올려서 validate 가 이유를 보인다 */
function Num({ label, value, step, onSet }: { label: string; value: number; step: number; onSet: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="fh-field"><span className="lbl">{label}</span>
    <input className="inp" type="number" step={step} value={draft ?? String(+value.toFixed(3))} onBlur={() => setDraft(null)}
      onChange={(e) => { const t = e.target.value; setDraft(t); if (t !== '' && Number.isFinite(Number(t))) onSet(Number(t)); }} /></label>;
}

/** 물체 모양(몸 기준: +x = 오른쪽). 위치·방향은 바깥 g 가 준다 */
function Shape({ it }: { it: Item }) {
  const [L0, W0] = foot(it), L = Math.max(L0, 0.01), W = Math.max(W0, 0.01), x0 = -L / 2, y0 = -W / 2;
  const box = { x: x0, y: y0, width: L, height: W };
  if (it.kind === 'box') return <rect {...box} fill={tone(it.h)} />;
  if (it.kind === 'gap') return <><rect {...box} fill="#14171C" /><rect {...box} fill="url(#tr-hatch)" /></>;
  if (it.kind === 'ramp') return <rect {...box} fill="url(#tr-ramp)" />;
  const n = Math.max(0, Math.min(Math.floor(it.steps), 200));   // 칸에 큰 수를 쳐도 그리기가 멎지 않게(200단 = 바닥 30 m 를 넘는 값, 판정은 validate)
  return <>{Array.from({ length: n }, (_, i) => <rect key={i} x={x0 + i * it.run} y={y0} width={Math.max(it.run, 0.01)} height={W} fill={tone((i + 1) / (n + 1))} className="tr-step" />)}
    <rect x={x0 + n * it.run} y={y0} width={LANDING} height={W} fill={tone(1)} /></>;
}

/** 다른 화면이 «시뮬 지형 수정하기»로 넘긴 서버 지형 id — 지형 화면이 서버 목록을 받은 뒤 그 지형을 연다(목록 줄 누름과 같은 길). 연 뒤 비운다 */
export const terrainAsk = { id: '' };

function newTool(): 'select' | Kind | null {
  if (!location.hash.startsWith('#/terrain?')) return null;
  const add = new URLSearchParams(location.hash.slice('#/terrain?'.length)).get('add');
  return add === 'select' || (add && Object.prototype.hasOwnProperty.call(KIND, add)) ? add as 'select' | Kind : null;
}
function clearNewTool() {
  if (newTool()) location.replace('#/terrain');
}

/** 모의 실행 시뮬 자리 상한(로봇 탭 시뮬 만들기 LIMIT_WHY 와 같은 글 · sim-add 는 무거워 글만) */
const SIM_FULL: Record<string, string> = {
  SIM_OWNER_LIMIT: '내가 만든 시뮬 로봇이 상한(4 대)에 닿아 더 띄울 수 없습니다.',
  SIM_ROBOT_LIMIT: '시뮬 서버 자리가 모두 차 지금은 더 띄울 수 없습니다.',
  SIM_NATIVE_SINGLE_ONLY: '시뮬 서버 자리가 모두 차 지금은 더 띄울 수 없습니다.',
};
const TRASH_D = <><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></>;
const UPLOAD_D = <><path d="M12 13v8" /><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" /><path d="m8 17 4-4 4 4" /></>;
export function Terrain() {
  const simOk = useSimThere();   // /sim/ 브라우저 시뮬이 있는 판(개발)이면 그 창 · 없으면(공개) 서버 시뮬 로봇으로 (fix-1207/unit4-sim-terrain)
  const [add] = useState(newTool);
  const [spec, setSpec] = useState<Spec>(() => (add ? blank() : loadLast() ?? blank()));
  const [sel, setSel] = useState<number | 'spawn' | null>(null), [tool, setTool] = useState<Tool>(add ?? 'select');
  const current = useRef(spec); current.current = spec;
  const bases = useRef<Record<string, number>>({});
  if (bases.current[spec.id] === undefined) {
    const version = loadBase(spec.id);
    if (version !== undefined) bases.current[spec.id] = version;
  }
  const [pendingOpen, setPendingOpen] = useState<ServerTerrain | null>(null), [conflicted, setConflicted] = useState<string | null>(null);
  const acceptRows = (rows: ServerTerrain[]) => {
    setRemote(rows); setReady(true);
    const same = rows.find((t) => fingerprint(t.spec) === fingerprint(current.current));
    // Legacy copies without metadata can attach when identical. Never advance
    // an existing base just because a newer server copy has identical content.
    if (same && bases.current[same.spec.id] === undefined) {
      bases.current[same.spec.id] = same.version;
      if (!saveBase(same.spec.id, same.version)) setFailed(true);
    }
  };
  const [remote, setRemote] = useState<ServerTerrain[]>([]), [admin, setAdmin] = useState(false);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const cancel = useRef<AbortController | null>(null);
  const upsert = (t: ServerTerrain) => setRemote((all) => [...all.filter((x) => x.spec.id !== t.spec.id), t]);
  useEffect(() => {
    const controller = new AbortController(); cancel.current = controller;
    api.me(controller.signal).then((u) => { if (!controller.signal.aborted) setAdmin(u.role === 'ORG_ADMIN'); }, () => {});
    api.terrains(controller.signal).then((rows) => {
      if (controller.signal.aborted) return;
      acceptRows(rows);
      if (terrainAsk.id) { const id = terrainAsk.id; terrainAsk.id = ''; if (!add) pull(id); }
    }, (e: ApiFail) => { if (!controller.signal.aborted) setNotice(`서버 지형 목록을 받지 못했습니다. ${e.message}`); });
    return () => { controller.abort(); };
  }, []);
  const serverTask = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setNotice('');
    try { await work(); } catch (e) { if (!cancel.current?.signal.aborted) setNotice((e as Error).message); }
    finally { if (!cancel.current?.signal.aborted) setBusy(false); }
  };
  /** 서버에 저장(위에서 본 지도도 서버가 만든다). 저장 단추 · 모의 실행이 같이 쓴다 */
  const pushServer = async (next: Spec) => {
    try {
      const t = await api.saveTerrain({ spec: next, base_version: bases.current[next.id] ?? loadBase(next.id) ?? 0 }, cancel.current?.signal);
      if (cancel.current?.signal.aborted) return;
      bases.current[next.id] = t.version; upsert(t); setConflicted(null);
      // Keep edits made while saving, but persist their new server baseline too.
      const kept = current.current.id === next.id ? current.current : null;
      const persisted = kept ? save(kept, t.version) : saveBase(next.id, t.version);
      if (persisted && kept) clearNewTool();
      setFailed(!persisted);
      setNotice('저장했습니다. 위에서 본 지도도 만들어 시뮬 탭에서 볼 수 있습니다.');
    } catch (e) {
      if (!cancel.current?.signal.aborted && (e as ApiFail).code === 'VERSION_CONFLICT') setConflicted(next.id);
      throw e;
    }
  };
  const storeServer = (next: Spec) => serverTask(() => pushServer(next));
  /** 서버 지형 열기: 최신본을 받고, 이 브라우저 수정본과 다르면 덮어쓰기를 묻는다 */
  const pull = (id: string, after?: () => void) => serverTask(async () => {
    const latest = await api.terrain(id, cancel.current?.signal);
    if (cancel.current?.signal.aborted) return;
    upsert(latest);
    const local = current.current.id === latest.spec.id ? current.current : parse(localStorage.getItem(keyOf(latest.spec.id)), latest.spec.id);
    if (local && fingerprint(local) !== fingerprint(latest.spec)) setPendingOpen(latest);
    else openServer(latest);
    after?.();
  });
  const [failed, setFailed] = useState(false), [wipe, setWipe] = useState(''), [, again] = useState(0), [view, setView] = useState<'top' | '3d'>('top');
  const update = (next: Spec) => {
    setSpec(next);
    const saved = save(next, bases.current[next.id]);
    if (saved) clearNewTool();
    setFailed(!saved);
  };
  const open = (next: Spec) => { clearNewTool(); setSpec(next); setSel(null); setTool('select'); setWipe(''); setFailed(false); setPendingOpen(null); };
  const openServer = (t: ServerTerrain) => {
    bases.current[t.spec.id] = t.version; setConflicted(null);
    open(t.spec); setFailed(!save(t.spec, t.version));
  };
  const [W, H] = spec.size, m = Math.max(W, H) * 0.06;
  const bounds: [number, number, number, number] = [-W / 2 - m, -H / 2 - m, W / 2 + m, H / 2 + m];

  // 글자·손잡이 크기는 화면 px 기준 — 판을 world 단위로 그리므로 지금 축척을 잰다
  const svg = useRef<SVGSVGElement>(null), [box, setBox] = useState({ w: 600, h: 600 });
  useEffect(() => {
    if (!svg.current || typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(([e]) => { if (e.contentRect.width) setBox({ w: e.contentRect.width, h: e.contentRect.height }); });
    o.observe(svg.current);
    return () => o.disconnect();
  }, [view]);   // 3D 에서 돌아오면 새 판을 잰다
  const px = 1 / Math.min(box.w / (bounds[2] - bounds[0]), box.h / (bounds[3] - bounds[1]));   // 화면 1 px = 몇 m

  const { errors, warnings } = validateSpec(spec);
  const issuesOf = (i: number) => [...errors.filter((e) => e.item === i).map((e) => ({ ...e, bad: true })), ...warnings.filter((e) => e.item === i).map((e) => ({ ...e, bad: false }))];
  const general = [...errors, ...warnings].filter((e) => e.item == null);

  const setItem = (i: number, patch: Record<string, number>) => update({ ...spec, items: spec.items.map((it, j) => (j === i ? { ...it, ...patch } as Item : it)) });
  const setPose = (what: number | 'spawn', p: Partial<At>) => {
    if (what === 'spawn') { const [x, y, yaw] = spec.spawn; update({ ...spec, spawn: [p.x ?? x, p.y ?? y, p.yaw ?? yaw] }); } else setItem(what, p);
  };
  const remove = (i: number) => { update({ ...spec, items: spec.items.filter((_, j) => j !== i) }); setSel(null); };
  const poseOf = (what: number | 'spawn'): At => (what === 'spawn' ? { x: spec.spawn[0], y: spec.spawn[1], yaw: spec.spawn[2] } : spec.items[what]);

  const at = (e: RPointerEvent) => toWorld(svg.current!.getBoundingClientRect(), bounds, e.clientX, e.clientY);
  const drag = useRef<{ what: number | 'spawn'; turn: boolean; dx: number; dy: number; cx: number; cy: number; live: boolean } | null>(null);
  const grab = (e: RPointerEvent, what: number | 'spawn', turn = false) => {
    if (tool !== 'select') return;   // 놓기 도구면 물체 위에도 놓는다(판으로 올라감)
    e.stopPropagation();
    svg.current?.setPointerCapture?.(e.pointerId);
    setSel(what);
    const o = poseOf(what), [wx, wy] = at(e);
    drag.current = { what, turn, dx: o.x - wx, dy: o.y - wy, cx: e.clientX, cy: e.clientY, live: false };
  };
  const down = (e: RPointerEvent) => place(...at(e));
  /** 판 누름(2D·3D 공통): 놓기 도구면 놓고, 고르기면 고른 것 풀기 */
  const place = (wx: number, wy: number) => {
    const x = snap(clamp(wx, W / 2)), y = snap(clamp(wy, H / 2));
    if (tool === 'spawn') { update({ ...spec, spawn: [x, y, spec.spawn[2]] }); setSel('spawn'); setTool('select'); }
    else if (tool !== 'select') { update({ ...spec, items: [...spec.items, { ...KIND[tool].make(), x, y }] }); setSel(spec.items.length); setTool('select'); }
    else setSel(null);
  };
  const move = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.live && !d.turn && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < 3) return;   // 고르려는 누름에 흔들려 옮겨지지 않게
    d.live = true;
    const [wx, wy] = at(e), o = poseOf(d.what);
    if (d.turn) setPose(d.what, { yaw: toRad(Math.round(deg(Math.atan2(wy - o.y, wx - o.x)) / 5) * 5) });
    else setPose(d.what, { x: snap(clamp(wx + d.dx, W / 2)), y: snap(clamp(wy + d.dy, H / 2)) });
  };
  const up = () => { drag.current = null; };
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.5 : 0.05, arrow: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (e.key === 'Escape') { setTool('select'); setSel(null); }
    else if (sel != null && arrow[e.key]) {
      e.preventDefault();
      const o = poseOf(sel);
      setPose(sel, { x: snap(clamp(o.x + arrow[e.key][0], W / 2)), y: snap(clamp(o.y + arrow[e.key][1], H / 2)) });
    } else if (typeof sel === 'number' && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); remove(sel); }
  };

  const chosen = typeof sel === 'number' ? spec.items[sel] : null, full = spec.items.length >= MAX_ITEMS;
  const saved = listSaved().filter((t) => !remote.some((r) => r.spec.id === t.id && fingerprint(r.spec) === (t.spec && fingerprint(t.spec))));
  const server = remote.find((t) => t.spec.id === spec.id);
  const conflict = conflicted === spec.id || (!!server && bases.current[spec.id] !== undefined && server.version > bases.current[spec.id]);
  const synced = !!server && !server.archived_at && !conflict && fingerprint(server.spec) === fingerprint(spec);
  // 저장이 회색인 까닭 한 줄 (폰에는 마우스 올림이 없다). 처리 중은 단추 글자 «저장 중…» 이 알린다
  // 총괄만이 까닭이면 아래 «총괄 계정만» 안내 줄이 이미 있으므로 단추 옆에는 쓰지 않고 그 줄을 가리킨다
  const saveWhy = !ready ? '저장한 지형 목록을 받는 중입니다' : !admin ? '총괄 계정만 저장할 수 있습니다'
    : errors.length ? '오류를 고친 뒤 저장할 수 있습니다' : server?.archived_at ? '휴지통에서 되돌린 뒤 저장할 수 있습니다' : '';
  const onlyAdmin = ready && !admin;
  const fontPx = 13 * px, hPos = (it: At, r: number) => ({ cx: it.x + r * Math.cos(it.yaw), cy: -(it.y + r * Math.sin(it.yaw)) });
  /** 고른 것의 돌림 손잡이 */
  const handle = (what: number | 'spawn', r: number) => { const o = poseOf(what), c = hPos(o, r); return <g data-terrain-turn>
    <line x1={o.x} y1={-o.y} x2={c.cx} y2={c.cy} className="tr-hline" />
    <circle {...c} r={7 * px} className="tr-handle" />
    <circle {...c} r={18 * px} fill="transparent" style={{ cursor: 'grab' }} onPointerDown={(e) => grab(e, what, true)} /></g>; };

  // 지도 탭 「지형 만들기 → 새 시험 지형」 = 지도 탭과 같은 시안 u7 틀(팀장 11/30 02:43 · 9): 왼쪽 「내 지형」 카드 목록(맨 위 「＋ 새 지형」),
  // 머리줄 = 뒤로 · 제목 · 저장 · 모의 실행, 아래 = 시작 지형 · 도구 · 크기 | 미리 보기 | 고른 것. 옛 「내 지형」 펼침(details) 없음
  const removeLocal = (id: string) => {
    try { localStorage.removeItem(keyOf(id)); localStorage.removeItem(baseKey(id)); delete bases.current[id]; if (localStorage.getItem(LAST) === id) localStorage.removeItem(LAST); } catch { /* 못 지우면 목록에 남음 */ }
    setWipe('');
    if (id === spec.id) open(blank()); else again((n) => n + 1);
  };
  return <div className={`proto${lightOn() ? ' light' : ''} u7 tr`} data-u7="u7_terrain" data-terrain>
    <aside className="pane side tr-side" aria-label="내 지형">
      {/* 왼쪽 「내 지형」 = 지도 탭 왼쪽 현장 목록과 같은 꼴(팀장 12/07 img11 「우리 디자인 규칙 아님」): 카드 줄(.site) · 줄 안 오른쪽 작은 단추(관리 목록과 같은 연필 · 휴지통 자리) ·
          확인은 그 줄 자리 · 「없습니다」 글 · 밑줄 글 단추 없음 · 맨 아래 넓은 「새 지형」(지도 탭 「현장 추가」 와 같은 자리 · 같은 모양) */}
      <div className="row tr-side-head"><span className="ttl">내 지형</span>
        <button type="button" className="tr-ic" disabled={busy} aria-label="서버 목록 새로고침" title="서버 목록 새로고침" data-terrain-refresh aria-describedby={busy ? 'tr-busy' : undefined} onClick={() => serverTask(async () => {
          const [rows, me] = await Promise.all([api.terrains(cancel.current?.signal), api.me(cancel.current?.signal)]);
          if (cancel.current?.signal.aborted) return;
          acceptRows(rows); setAdmin(me.role === 'ORG_ADMIN');
        })}><IconTool d={<><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" /><path d="M16 16h5v5" /></>} /></button></div>
      <div className="tr-side-list">
        {busy && <p className="mu2 tr-side-none" role="status" id="tr-busy" data-terrain-busy>서버와 주고받는 중… 끝나면 단추가 다시 켜집니다.</p>}
        {/* 쓰는 지형 먼저, 휴지통 것은 아래 「휴지통」 묶음(섞여 있으면 무엇을 쓰는지 헷갈림 · 팀장 12/03 22:30) */}
        {[{ h: '저장한 지형', rows: remote.filter((t) => !t.archived_at) }, { h: '휴지통', rows: remote.filter((t) => t.archived_at) }].filter((g) => g.rows.length).map((g) => <Fragment key={g.h}><div className="h3">{g.h}</div>
        <ul className="tr-saved" aria-label={g.h === '휴지통' ? '휴지통 지형' : '서버 지형'}>{g.rows.map((t) => <li key={t.spec.id} data-terrain-server={t.spec.id}>
          {wipe === `server:${t.spec.id}` ? <div className="site tr-ask" role="group" aria-label="휴지통 확인"><span className="fh-grow">{t.spec.name} 을 휴지통으로 옮길까요?</span>
            <button type="button" className="btns u7-bad" disabled={busy} onClick={() => serverTask(async () => {
              await api.deleteTerrain(t.spec.id, cancel.current?.signal);
              if (!cancel.current?.signal.aborted) { upsert({ ...t, archived_at: new Date().toISOString() }); setWipe(''); }
            })}>옮기기</button><button type="button" className="btns" onClick={() => setWipe('')}>취소</button></div>
          : <div className={`site tr-card${t.spec.id === spec.id ? ' on' : ''}`}>
            <button type="button" className="tr-open" aria-pressed={t.spec.id === spec.id} disabled={busy || !!t.archived_at} onClick={() => { void pull(t.spec.id); }}>
              <span className="av"><IconTool d={MOUNT} /></span><span className="u7-site-copy"><span translate="no">{t.spec.name}</span><small>{t.archived_at ? '휴지통' : `${m2(t.spec.size[0])}×${m2(t.spec.size[1])} m · 물체 ${t.spec.items.length}개`}</small></span></button>
            {admin && <span className="tr-acts">{t.archived_at
              ? <button type="button" className="tr-ic" disabled={busy} aria-label={`${t.spec.name} 되돌리기`} title="되돌리기" onClick={() => serverTask(async () => {
                  const restored = await api.restoreTerrain(t.spec.id, cancel.current?.signal); if (!cancel.current?.signal.aborted) upsert(restored);
                })}><IconTool d={<><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></>} /></button>
              : <button type="button" className="tr-ic" disabled={busy} aria-label={`${t.spec.name} 휴지통으로`} title="휴지통으로" onClick={() => setWipe(`server:${t.spec.id}`)}><IconTool d={TRASH_D} /></button>}</span>}
          </div>}
        </li>)}</ul></Fragment>)}
        {saved.length > 0 && <><div className="h3">저장 전</div>
        <ul className="tr-saved" aria-label="저장된 지형">{saved.map((t) => <li key={t.id} data-terrain-saved={t.id}>
          {wipe === t.id ? <div className="site tr-ask" role="group" aria-label="지우기 확인"><span className="fh-grow">{t.spec?.name ?? t.id} 을 지울까요?</span>
            <button type="button" className="btns u7-bad" data-terrain-wipe-yes onClick={() => removeLocal(t.id)}>지우기</button>
            <button type="button" className="btns" onClick={() => setWipe('')}>취소</button></div>
          : <div className={`site tr-card${t.id === spec.id ? ' on' : ''}`}>
            <button type="button" className="tr-open" aria-pressed={t.id === spec.id} disabled={!t.spec} onClick={() => { if (t.spec) open(t.spec); }}>
              <span className="av"><IconTool d={MOUNT} /></span><span className="u7-site-copy"><span translate="no">{t.spec?.name ?? t.id}</span><small>{t.spec ? `${m2(t.spec.size[0])}×${m2(t.spec.size[1])} m · 물체 ${t.spec.items.length}개 · 저장 전` : '읽을 수 없는 저장본'}</small></span></button>
            <span className="tr-acts">
              {admin && t.spec && !remote.some((r) => r.spec.id === t.id) && <button type="button" className="tr-ic" data-terrain-migrate aria-label={`${t.spec.name} 서버에 저장`} title="서버에 저장" disabled={busy || !ready || !!validateSpec(t.spec).errors.length} onClick={() => storeServer(t.spec!)}><IconTool d={UPLOAD_D} /></button>}
              <button type="button" className="tr-ic" aria-label={`${t.spec?.name ?? t.id} 지우기`} title="지우기" data-terrain-wipe onClick={() => setWipe(t.id)}><IconTool d={TRASH_D} /></button></span>
          </div>}
        </li>)}</ul></>}
        {!ready && !remote.length && <p className="mu2 tr-side-none" role="status">서버 목록을 받는 중</p>}
        <button type="button" className="btns u7-rail-add" data-terrain-new onClick={() => open(blank())}><IconTool d={<><path d="M5 12h14" /><path d="M12 5v14" /></>} />새 지형</button>
      </div>
      <div className="tr-side-foot mu2">
        {conflict && <p role="alert" data-terrain-conflict>다른 곳에서 이 지형을 먼저 저장했습니다. 내 수정은 남아 있습니다. 「새 지형으로 저장」 하거나 목록에서 저장본을 확인하세요.</p>}
        {notice && <p role="status" data-terrain-server-notice>{notice}</p>}
        {!admin && <p id="tr-admin-note">저장한 지형은 볼 수 있습니다. 저장과 휴지통은 총괄 계정만 사용할 수 있습니다.</p>}
        {!conflict && !notice && admin && <p>「저장」 하면 서버에 남고 위에서 본 지도도 만듭니다.</p>}
      </div>
    </aside>
    <div className="head tr-head">
      <a className="g dk tr-back" href="#/map" aria-label="지도로" data-terrain-back><IconTool d={<path d="m15 18-6-6 6-6" />} /></a>
      <h1 className="ttl">{server ? '시험 지형' : '새 시험 지형'}</h1>
      <span className={`tag${synced ? ' m' : ''}`} data-terrain-status>{synced ? '저장됨' : '저장 전'}</span>
      {(errors.length > 0 || warnings.length > 0) && <span className={`tag ${errors.length ? 'r' : 'w'}`} data-terrain-count>{[errors.length && `오류 ${errors.length}`, warnings.length && `경고 ${warnings.length}`].filter(Boolean).join(' · ')}</span>}
      <span style={{ marginLeft: 'auto' }} />
      {saveWhy && !onlyAdmin && <span className="mu2 tr-why" id="tr-save-why" data-terrain-save-why>{saveWhy}</span>}
      {!synced && (conflict || (!!server && !bases.current[spec.id])) && <button type="button" className="btns" disabled={!admin || busy || !!errors.length} onClick={() => { const copy = { ...spec, id: newId() }; open(copy); save(copy); void storeServer(copy); }}>새 지형으로 저장</button>}
      <button type="button" className="btns" data-terrain-save disabled={!admin || !ready || busy || !!errors.length || !!server?.archived_at} title={admin ? '지형과 위에서 본 지도를 저장합니다' : '총괄 계정만 저장할 수 있습니다'} aria-describedby={onlyAdmin ? 'tr-admin-note' : saveWhy ? 'tr-save-why' : undefined} onClick={() => storeServer(spec)}>{busy ? '저장 중…' : '저장'}</button>
      {errors.length
        ? <button type="button" className="btnp" disabled title="오류를 고쳐야 열 수 있습니다" data-terrain-open>이 지형으로 모의 실행</button>
        : <a className="btnp" href={terrainUrl(spec.id)} data-terrain-open onClick={(e) => {
            clearNewTool();
            // PC 웹은 앱 안 시뮬 창에서 열고, 새 탭 열기와 폰 틀은 링크를 쓴다.
            // /sim/ 브라우저 시뮬이 없는 판(공개) = 시뮬 서버 로봇을 이 지형으로 띄우고 그 로봇 조종으로(죽은 창 0 · 팀장 12/07 3)
            // 저장 전이면 먼저 저장한 뒤 그 지형으로 띄운다(팀장 12/03 22:30 그림 250 · 흐름 = 놓기 → 이름 → 저장 → 모의 실행)
            if (simOk === false) { e.preventDefault(); const now = spec, id = now.id; void serverTask(async () => {
              if (!synced) {
                if (!admin) throw new Error('저장한 지형만 모의 실행할 수 있습니다. 저장은 총괄 계정만 할 수 있습니다.');
                await pushServer(now);
              }
              try { setNotice('모의 실행 로봇을 띄우는 중입니다…'); const r = await api.simTerrain(id, cancel.current?.signal); void sim.attach(r); }   /* PC 옛 #/drive/<id> 는 로봇 탭 첫 로봇(K-08)에 머물러 새 지형 로봇이 안 골라졌다(지도 납품 21). 시뮬 탭 띄우기와 같은 넘김(sim.attach): 목록에 들면 App 이 그 로봇을 골라 로봇 탭으로(폰은 조종 화면) */
              catch (x) { const c = (x as ApiFail).code; throw new Error(c === 'NOT_FOUND' ? '저장한 지형만 모의 실행할 수 있습니다. 「저장」 을 먼저 누르세요.'
                : SIM_FULL[c] ? `${SIM_FULL[c]} 지형은 저장돼 있습니다. 로봇 탭에서 쓰지 않는 시뮬 로봇을 정리한 뒤 다시 누르세요.` : `모의 실행을 시작하지 못했습니다. ${(x as Error).message}`); } }); return; }
            if (!save(spec, bases.current[spec.id])) { e.preventDefault(); setFailed(true); return; }   // /sim/ 창은 이 브라우저 임시본을 읽는다
            if (simWin.hosted() && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); simWin.go(terrainUrl(spec.id)); } }}>이 지형으로 모의 실행</a>}
    </div>
    {pendingOpen && <div className="g dk u7-note tr-replace" role="group" aria-label="지형 덮어쓰기 확인" data-terrain-replace>
      <span>{pendingOpen.spec.name}의 이 브라우저 수정본을 서버 사본으로 덮어쓸까요?</span>
      <button type="button" className="u7-link" data-terrain-replace-yes onClick={() => openServer(pendingOpen)}>서버 사본 열기</button>
      <button type="button" className="u7-link" data-terrain-replace-no onClick={() => setPendingOpen(null)}>내 수정 유지</button>
    </div>}
    <div className="tr-workspace">
      <aside className="pane tr-setup" aria-label="시험 지형 설정">
        <div className="tr-setup-group">
          <h2>물체 놓기</h2>
          <div className="tr-tools" role="toolbar" aria-label="지형 도구">
            <button type="button" className="btns" aria-pressed={tool === 'select'} data-terrain-tool="select" onClick={() => setTool('select')}>
              <IconTool d={<path d="M6 3l12 10-5 1 3 6-3 1-3-6-4 3z" />} />고르기</button>
            {(Object.keys(KIND) as Kind[]).map((k) => <button key={k} type="button" className="btns" aria-pressed={tool === k} disabled={full} title={full ? `물체는 ${MAX_ITEMS}개까지입니다` : undefined}
              data-terrain-tool={k} onClick={() => setTool(k)}><IconTool d={KIND[k].icon} />{KIND[k].name}</button>)}
            <button type="button" className="btns" aria-pressed={tool === 'spawn'} data-terrain-tool="spawn" onClick={() => setTool('spawn')}>
              <IconTool d={<><circle cx="12" cy="12" r="5" /><path d="M12 12h9" /></>} />시작</button>
          </div>
        </div>
        <div className="tr-setup-group">
          <h2>이름 · 크기</h2>
          <label className="fh-field"><span className="lbl">지형 이름</span><input className="inp tr-name" value={spec.name} maxLength={40} data-terrain-name onChange={(e) => update({ ...spec, name: e.target.value })} /></label>
          <div className="tr-fields">
            <Num label="가로 m" step={1} value={W} onSet={(v) => update({ ...spec, size: [v, H] })} />
            <Num label="세로 m" step={1} value={H} onSet={(v) => update({ ...spec, size: [W, v] })} />
          </div>
        </div>
      </aside>
      <div className="pane tr-preview">
        <div className="tr-preview-head">
          <h2>미리 보기</h2>
          <span className="seg2" role="group" aria-label="보기" data-dim-seg>{([['top', '2D'], ['3d', '3D']] as const).map(([v, t]) =>
            <button key={v} type="button" className={view === v ? 'on' : ''} aria-pressed={view === v} data-terrain-view={v} onClick={() => setView(v)}>{t}</button>)}</span>
        </div>
        <div className="tr-preview-body">
        {view === '3d' && <Suspense fallback={<p className="lv-note tr-pad">3D 화면을 불러오는 중…</p>}>
          <Terrain3D spec={spec} sel={sel} tool={tool} onSel={setSel} onFloor={place} onKeyDown={key}
            onPose={(w, p) => (w === 'spawn' ? setPose(w, p) : setItem(w, p))} state={spec.items.map((_, i) => { const iss = issuesOf(i); return iss.some((x) => x.bad) ? 'bad' : iss.length ? 'warn' : undefined; })} />
        </Suspense>}
        {view === 'top' && <svg ref={svg} className="tr-board" data-tool={tool} viewBox={`${bounds[0]} ${-bounds[3]} ${bounds[2] - bounds[0]} ${bounds[3] - bounds[1]}`} tabIndex={0} role="application"
          aria-label={`${spec.name} 위에서 본 판 · ${W}×${H} m`} data-terrain-board onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
          <defs>
            <linearGradient id="tr-ramp"><stop offset="0" stopColor="var(--panel2)" /><stop offset="1" stopColor="color-mix(in srgb, var(--accent) 80%, var(--panel2))" /></linearGradient>
            <pattern id="tr-hatch" width={12 * px} height={12 * px} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2={12 * px} stroke="var(--warn)" strokeWidth={3 * px} /></pattern>
          </defs>
          <rect x={-W / 2} y={-H / 2} width={Math.max(W, 0)} height={Math.max(H, 0)} className="tr-floor" />
          {W <= 30 && Array.from({ length: Math.max(0, Math.floor(W)) + 1 }, (_, i) => <line key={i} x1={-W / 2 + i} x2={-W / 2 + i} y1={-H / 2} y2={H / 2} className="tr-grid" />)}
          {H <= 30 && Array.from({ length: Math.max(0, Math.floor(H)) + 1 }, (_, i) => <line key={i} y1={-H / 2 + i} y2={-H / 2 + i} x1={-W / 2} x2={W / 2} className="tr-grid" />)}
          {spec.items.map((it, i) => {
            const iss = issuesOf(i), [L, W2] = foot(it), hasArrow = it.kind === 'stairs' || it.kind === 'ramp', a = Math.max(L, 0.01) * 0.3, k = 7 * px;
            return <g key={i} transform={`translate(${it.x} ${-it.y}) rotate(${-deg(it.yaw)})`} className="tr-item" data-terrain-item={i} data-kind={it.kind} data-state={iss.some((x) => x.bad) ? 'bad' : iss.length ? 'warn' : undefined}
              onPointerDown={(e) => grab(e, i)}>
              <Shape it={it} />
              <rect x={-Math.max(L, 0.01) / 2} y={-Math.max(W2, 0.01) / 2} width={Math.max(L, 0.01)} height={Math.max(W2, 0.01)} className="tr-edge" data-sel={sel === i || undefined} />
              {hasArrow && <path d={`M${-a} 0H${a}M${a - k} ${-k}L${a} 0L${a - k} ${k}`} className="tr-arrow" />}
            </g>;
          })}
          {spec.items.map((it, i) => {
            const iss = issuesOf(i), [, ey] = reach(it), top = -it.y - ey - 6 * px, below = top - fontPx < -bounds[3];   // 판 위끝에 닿으면 물체 아래에 쓴다
            const text = iss[0] && `${iss[0].bad ? '✕' : '▲'} ${iss[0].msg}${iss.length > 1 ? ` 외 ${iss.length - 1}` : ''}`;
            const half = Math.min(((text?.length ?? 0) * fontPx * 0.8) / 2, W / 2 + m), tx = Math.max(bounds[0] + half, Math.min(bounds[2] - half, it.x));   // 어림 글자 폭으로 판 안에 가둔다
            return <g key={i} pointerEvents="none" strokeWidth={3 * px}>
              <text x={it.x} y={-it.y + 4.5 * px} fontSize={fontPx} textAnchor="middle" className="tr-num">{i + 1}</text>
              {iss[0] && <text x={tx} y={below ? -it.y + ey + 18 * px : top} fontSize={fontPx} textAnchor="middle" className="tr-issue" data-bad={iss[0].bad || undefined} data-terrain-issue={i}>{text}</text>}
            </g>;
          })}
          <g className="tr-spawn" data-terrain-spawn data-sel={sel === 'spawn' || undefined} onPointerDown={(e) => grab(e, 'spawn')}>
            <line x1={spec.spawn[0]} y1={-spec.spawn[1]} x2={spec.spawn[0] + 26 * px * Math.cos(spec.spawn[2])} y2={-spec.spawn[1] - 26 * px * Math.sin(spec.spawn[2])} />
            <circle cx={spec.spawn[0]} cy={-spec.spawn[1]} r={CLEARANCE} className="tr-keep" />
            <circle cx={spec.spawn[0]} cy={-spec.spawn[1]} r={8 * px} />
          </g>
          {sel != null && (sel !== 'spawn' ? chosen && handle(sel, foot(chosen)[0] / 2 + 26 * px) : handle('spawn', 44 * px))}
        </svg>}
        <p className="mx-hint tr-hint" data-terrain-hint>{tool === 'select' || tool === 'spawn' ? (view === '3d' && tool === 'select' ? HINT3 : HINT[tool]) : KIND[tool].hint}</p>
        </div>
      </div>
      <aside className="pane mx-pane tr-pane" aria-label="지형 내용">
        {failed && <p className="fh-msg tr-pad" role="alert" data-terrain-failed>고친 내용을 임시로 남기지 못했습니다 · 브라우저 저장 공간을 확인해 주세요. 「저장」 은 그대로 됩니다.</p>}
        {general.length > 0 && <ul className="tr-general" aria-label="지형 전체 오류·경고">{general.map((g) => <li key={g.msg} className="fh-msg">✕ {g.msg}</li>)}</ul>}
        <div className="mx-head"><b className="fh-grow">{chosen ? `${(sel as number) + 1} · ${KIND[chosen.kind].name}` : sel === 'spawn' ? '시작 위치' : '고르기 전'}</b>
          {chosen && <button type="button" className="btn" data-terrain-del onClick={() => remove(sel as number)}>지우기</button>}</div>
        <div className="mx-in" data-terrain-fields>
          {sel == null ? <p className="lv-note">왼쪽에서 물체를 골라 판을 누르면 놓입니다. 판 · 목록에서 물체를 고르면 여기서 고칩니다. 다 되면 오른쪽 위 「저장」 을 누릅니다.</p>
            : <div className="tr-fields">
              <Num key={`${sel}-x`} label="x m" step={0.05} value={poseOf(sel).x} onSet={(x) => setPose(sel, { x })} />
              <Num key={`${sel}-y`} label="y m" step={0.05} value={poseOf(sel).y} onSet={(y) => setPose(sel, { y })} />
              <Num key={`${sel}-yaw`} label="방향 °" step={5} value={+deg(poseOf(sel).yaw).toFixed(1)} onSet={(d) => setPose(sel, { yaw: toRad(d) })} />
              {chosen?.kind === 'box' && <>
                <Num key={`${sel}-sx`} label="가로 m" step={0.1} value={chosen.sx} onSet={(sx) => setItem(sel as number, { sx })} />
                <Num key={`${sel}-sy`} label="세로 m" step={0.1} value={chosen.sy} onSet={(sy) => setItem(sel as number, { sy })} />
                <Num key={`${sel}-h`} label="높이 m" step={0.05} value={chosen.h} onSet={(h) => setItem(sel as number, { h })} /></>}
              {chosen?.kind === 'stairs' && <>
                <Num key={`${sel}-width`} label="폭 m" step={0.1} value={chosen.width} onSet={(width) => setItem(sel as number, { width })} />
                <Num key={`${sel}-steps`} label="단 수" step={1} value={chosen.steps} onSet={(steps) => setItem(sel as number, { steps })} />
                <Num key={`${sel}-rise`} label="단 높이 m" step={0.01} value={chosen.rise} onSet={(rise) => setItem(sel as number, { rise })} />
                <Num key={`${sel}-run`} label="단 깊이 m" step={0.05} value={chosen.run} onSet={(run) => setItem(sel as number, { run })} /></>}
              {chosen?.kind === 'ramp' && <>
                <Num key={`${sel}-length`} label="길이 m" step={0.1} value={chosen.length} onSet={(length) => setItem(sel as number, { length })} />
                <Num key={`${sel}-width`} label="폭 m" step={0.1} value={chosen.width} onSet={(width) => setItem(sel as number, { width })} />
                <Num key={`${sel}-h`} label="높이 m" step={0.05} value={chosen.h} onSet={(h) => setItem(sel as number, { h })} /></>}
              {chosen?.kind === 'gap' && <>
                <Num key={`${sel}-length`} label="길이 m" step={0.1} value={chosen.length} onSet={(length) => setItem(sel as number, { length })} />
                <Num key={`${sel}-width`} label="폭 m" step={0.1} value={chosen.width} onSet={(width) => setItem(sel as number, { width })} /></>}
            </div>}
          {chosen && <p className="lv-note">{describe(chosen)}</p>}
        </div>
        <div className="mx-head"><b className="fh-grow">물체</b><span className="mx-tag">{spec.items.length} / {MAX_ITEMS}</span></div>
        <ul className="mx-list" aria-label="물체 목록">
          <li className="mx-row"><button type="button" className="mx-name" aria-pressed={sel === 'spawn'} data-terrain-row="spawn" onClick={() => setSel('spawn')}><b>시작 위치</b><small>{m2(spec.spawn[0])}, {m2(spec.spawn[1])} m</small></button></li>
          {spec.items.map((it, i) => { const iss = issuesOf(i); return <li key={i} className="mx-row" data-bad={iss.some((x) => x.bad) || undefined}>
            <button type="button" className="mx-name mx-name2" aria-pressed={sel === i} data-terrain-row={i} onClick={() => setSel(i)}>
              <b>{i + 1} · {KIND[it.kind].name}</b><small>{describe(it)}</small>
              {iss.map((x) => <span key={x.msg} className="tr-msg" data-bad={x.bad || undefined} data-terrain-row-issue={i}>{x.bad ? '✕' : '▲'} {x.msg}</span>)}
            </button>
            <button type="button" className="mx-x" aria-label={`${i + 1}번 ${KIND[it.kind].name} 지우기`} title="지우기" onClick={() => remove(i)}>✕</button>
          </li>; })}
        </ul>
      </aside>
    </div>
  </div>;
}
