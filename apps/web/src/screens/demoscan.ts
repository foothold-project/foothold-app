// 데모 로봇 지도 스캔 재생(W132 · 팀장 02:5x): 서버는 시뮬 로봇 스캔을 받지 않으므로(422 MAPPING_REAL_ONLY) 데모 로봇이면 서버 대신 이 재생이
// 같은 계약 모양(GET slam · POST slam/* · tiles · voxels · post)으로 답한다. 자료 = 그 층 승인 지도 그림(기존 데모 자료) · 로봇이 빈 곳을 1 m 칸으로 걸으며
// 반경 안을 드러냄. 화면(useMakeMap · useSlamLive)은 실기와 같은 길로 그린다. 저장 · 지도 목록 추가는 없음(map_version_id null). 명령 0.
import type { MappingGridTile, MappingPostJob, MappingProgress, MappingTilePage, MappingVoxelPage, MapVersion } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import { RES, TILE } from './slammap';
import { setScanning } from '../gait';

/** 5 cm 칸 지도: 아래 줄부터 행 우선 0 모름 · 1 빈 곳 · 2 벽, (x0,y0) = 칸 0 의 왼쪽 아래(m) */
export type DemoGrid = { w: number; h: number; x0: number; y0: number; cells: Uint8Array };
/** 승인 지도 그림(점유 PNG: 어두움 = 벽 · 밝음 = 빈 곳 · 회색 = 모름)을 5 cm 칸으로 */
async function loadGrid(v: MapVersion): Promise<DemoGrid | null> {
  const img = new Image(); img.src = api.imageUrl(v.id); await img.decode();
  const c = document.createElement('canvas'); c.width = v.width; c.height = v.height;
  const g = c.getContext('2d'); if (!g) return null;
  g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, v.width, v.height).data;
  const k = v.resolution / RES, w = Math.round(v.width * k), h = Math.round(v.height * k), cells = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const px = Math.min(v.width - 1, Math.floor(i / k)), py = v.height - 1 - Math.min(v.height - 1, Math.floor(j / k)), o = (py * v.width + px) * 4, l = (d[o] + d[o + 1] + d[o + 2]) / 3;
    cells[j * w + i] = d[o + 3] < 10 ? 0 : l < 100 ? 2 : l > 200 ? 1 : 0;
  }
  return { w, h, x0: v.origin[0], y0: v.origin[1], cells };
}
/** speed = 시간 배율(시험) · load = 지도 자료 받기(시험이 바꿈) */
export const DEMO = { speed: 1, load: loadGrid };
const STEP_M = 1, SEE_M = 4, START_S = 1, SAVE_S = 2, MAX_STEPS = 900;
/** 후처리 단계(실기 post 와 같은 stage 값) · 초 */
const POST: [MappingPostJob['state'], MappingPostJob['stage'], number][] = [['WAITING_UPLOAD', null, 1], ['RUNNING', 'GLIM', 3], ['RUNNING', 'TOPVIEW', 1], ['RUNNING', 'POINTS', 1]];

/** 빈 곳 1 m 칸을 깊이 우선으로 다 도는 걸음(되돌아오는 걸음 포함 · 이웃 칸만) */
function walkOf(g: DemoGrid): [number, number][] {
  const n = Math.round(STEP_M / RES), cw = Math.floor(g.w / n), ch = Math.floor(g.h / n), free = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    let f = 0, wall = 0;
    for (let j = cy * n; j < cy * n + n; j++) for (let i = cx * n; i < cx * n + n; i++) { const v = g.cells[j * g.w + i]; if (v === 1) f++; else if (v === 2) wall++; }
    free[cy * cw + cx] = !wall && f > n * n * 0.6 ? 1 : 0;
  }
  let s = -1, best = Infinity;
  for (let q = 0; q < free.length; q++) if (free[q]) { const dx = (q % cw) - cw / 2, dy = Math.floor(q / cw) - ch / 2, d = dx * dx + dy * dy; if (d < best) { best = d; s = q; } }
  if (s < 0) return [];
  const seen = new Uint8Array(cw * ch), out: number[] = [s], stack = [s]; seen[s] = 1;
  while (stack.length && out.length < MAX_STEPS) {
    const q = stack[stack.length - 1], x = q % cw, y = Math.floor(q / cw);
    const nx = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([dx, dy]) => [x + dx, y + dy]).find(([a, b]) => a >= 0 && b >= 0 && a < cw && b < ch && free[b * cw + a] && !seen[b * cw + a]);
    if (nx) { const r = nx[1] * cw + nx[0]; seen[r] = 1; stack.push(r); out.push(r); } else { stack.pop(); if (stack.length) out.push(stack[stack.length - 1]); }
  }
  return out.map((q) => [g.x0 + ((q % cw) + 0.5) * STEP_M, g.y0 + (Math.floor(q / cw) + 0.5) * STEP_M]);
}

type Sess = { sid: string; floor: string; t0: number; paused: number; pauseAt: number | null; saveAt: number | null; cancel: boolean;
  g: DemoGrid; walk: [number, number][]; k: number; seen: Uint8Array; shown: number; tseq: Map<string, number>; vox: { cell: [number, number, number]; seq: number }[] };
const now = () => Date.now();
/** 재생 시계(초 · 배율 · 멈춘 동안 빼고) */
const runS = (s: Sess, at = now()) => ((s.pauseAt ?? s.saveAt ?? at) - s.t0 - s.paused) * DEMO.speed / 1000;
const gi0 = (g: DemoGrid) => Math.round(g.x0 / RES), gj0 = (g: DemoGrid) => Math.round(g.y0 / RES);

/** 걸음 k 까지 반경 안 칸을 드러냄(조각 tile_seq · 벽 칸 3D) */
function advance(s: Sess) {
  const want = Math.min(s.walk.length - 1, Math.max(0, Math.floor(runS(s) - START_S)));
  const r = Math.round(SEE_M / RES), { g } = s, oi = gi0(g), oj = gj0(g);
  for (; s.k <= want; s.k++) {
    const [x, y] = s.walk[s.k], ci = Math.round((x - g.x0) / RES), cj = Math.round((y - g.y0) / RES), seq = s.k + 1;
    for (let j = Math.max(0, cj - r); j <= Math.min(g.h - 1, cj + r); j++) for (let i = Math.max(0, ci - r); i <= Math.min(g.w - 1, ci + r); i++) {
      const q = j * g.w + i;
      if (s.seen[q] || (i - ci) ** 2 + (j - cj) ** 2 > r * r || !g.cells[q]) continue;
      s.seen[q] = 1; s.shown++;
      s.tseq.set(`${Math.floor((oi + i) / TILE)},${Math.floor((oj + j) / TILE)}`, seq);
      if (g.cells[q] === 2 && (i + j) % 2 === 0) for (const z of [2, 8, 14]) s.vox.push({ cell: [oi + i, oj + j, z], seq });
    }
  }
}
function prog(s: Sess): MappingProgress {
  if (!s.saveAt && !s.cancel) advance(s);
  const t = runS(s), k = Math.max(0, s.k - 1), [x, y] = s.walk[k] ?? [0, 0], [nx, ny] = s.walk[k + 1] ?? [x + 1, y];
  const saving = s.saveAt != null && (now() - s.saveAt) * DEMO.speed / 1000 < SAVE_S;
  const status: MappingProgress['status'] = s.cancel ? 'CANCELLED' : s.saveAt != null ? (saving ? 'SAVING' : 'SAVED') : t < START_S ? 'STARTING' : 'RUNNING';
  const odom = { provider: 'point_lio' as const, source: 'demo', frame_id: 'map', stamp: { sec: 0, nanosec: 0 }, x, y, z: 0, yaw: Math.atan2(ny - y, nx - x) };
  return { session_id: s.sid, floor_id: s.floor, status, source: 'point_lio', pipeline: 'point_lio+glim', revision: 1, update_seq: s.k, paused: s.pauseAt != null,
    elapsed_s: Math.max(0, t), distance_m: Math.max(0, s.k - 1) * STEP_M, point_count: s.shown * 40, map_version_id: null,
    voxels: { revision: 1, seq: s.k, frame_id: 'map', resolution: RES }, odom: status === 'STARTING' ? null : odom,
    sources: { point_lio: { fresh: true, position_valid: true, reason_code: null, pose_age_s: 0.1, cloud_age_s: 0.1, pose_hz: 10, position_m: [x, y, 0] },
      glim: { stage: status === 'SAVING' ? 'SAVING' : 'RECEIVING', data_age_s: 0.5, processed_chunks: s.k } } as never };
}
function tile(s: Sess, tx: number, ty: number, seq: number): MappingGridTile {
  const { g } = s, oi = gi0(g), oj = gj0(g), cells = new Array<0 | 1 | 2>(TILE * TILE).fill(0);
  for (let b = 0; b < TILE; b++) for (let a = 0; a < TILE; a++) {
    const i = tx * TILE + a - oi, j = ty * TILE + b - oj;
    if (i < 0 || j < 0 || i >= g.w || j >= g.h) continue;
    const q = j * g.w + i; if (s.seen[q]) cells[b * TILE + a] = g.cells[q] as 0 | 1 | 2;
  }
  return { revision: 1, tile_seq: seq, x: tx, y: ty, resolution: RES, size: TILE, frame_id: 'map', floor_z: 0, cells };
}
function postJob(s: Sess): MappingPostJob | null {
  if (s.saveAt == null) return null;
  let t = (now() - s.saveAt) * DEMO.speed / 1000 - SAVE_S, i = 0;
  const stages: MappingPostJob['stages'] = { GLIM: 'PENDING', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'SKIPPED' };
  for (; i < POST.length && t >= POST[i][2]; i++) { t -= POST[i][2]; if (POST[i][1]) stages[POST[i][1]!] = 'DONE'; }
  const done = i >= POST.length, [state, stage, len] = done ? ['DONE', null, 1] as const : POST[i];
  return { session_id: s.sid, state, stage, stages, input_kind: 'rosbag', progress: done ? 1 : Math.min(0.99, (i + t / len) / POST.length), received_bytes: null, expected_bytes: null, outputs: {}, summary: null,
    splat: { status: '미구현', reason: null, code: null, gaussians: null, iterations: null, frames: null } as MappingPostJob['splat'], error_code: null, reason: null, attempts: 1, map_version_id: null, created_at: '', updated_at: '' };
}

const runs = new Map<string, Sess>();
export const demoReset = () => { for (const id of runs.keys()) setScanning(id, false); runs.clear(); DEMO.speed = 1; DEMO.load = loadGrid; };
const NO_MAP = '이 층에는 데모로 쌓아 볼 승인 지도가 없습니다.';
/** 데모 로봇 하나의 가짜 스캔 길(api 의 slam 부분과 같은 모양). version = 그 층 승인 판(없으면 null) */
export function demoSlamApi(robot: string, version: () => MapVersion | null) {
  const cur = (sid?: string) => { const s = runs.get(robot); if (!s || (sid && s.sid !== sid)) throw new ApiFail(404, 'NOT_FOUND', '없음'); return s; };
  return {
    slam: async (_r: string, _c?: AbortSignal) => { const s = runs.get(robot); return s ? prog(s) : null; },
    slamDo: async (_r: string, op: 'start' | 'save' | 'cancel' | 'pause' | 'resume', body: { floor_id?: string; session_id?: string }, _c?: AbortSignal): Promise<MappingProgress> => {
      if (op === 'start') {
        const v = version(), g = v ? await DEMO.load(v) : null, walk = g ? walkOf(g) : [];
        if (!g || !walk.length) throw new ApiFail(409, 'DEMO_NO_MAP', NO_MAP);
        const s: Sess = { sid: crypto.randomUUID(), floor: body.floor_id ?? '', t0: now(), paused: 0, pauseAt: null, saveAt: null, cancel: false, g, walk, k: 0, seen: new Uint8Array(g.w * g.h), shown: 0, tseq: new Map(), vox: [] };
        runs.set(robot, s); setScanning(robot, true); return prog(s);
      }
      const s = cur(body.session_id);
      if (op === 'pause' && s.pauseAt == null) s.pauseAt = now();
      if (op === 'resume' && s.pauseAt != null) { s.paused += now() - s.pauseAt; s.pauseAt = null; }
      if (op === 'save' && s.saveAt == null) { if (s.pauseAt != null) { s.paused += now() - s.pauseAt; s.pauseAt = null; } advance(s); s.saveAt = now(); }
      if (op === 'cancel') s.cancel = true;
      if (op === 'save' || op === 'cancel') setScanning(robot, false);
      return prog(s);
    },
    slamPost: async (_r: string, sid: string, _c?: AbortSignal) => postJob(cur(sid)),
    slamPostRetry: async (_r: string, sid: string, _c?: AbortSignal) => postJob(cur(sid))!,
    slamTiles: async (_r: string, sid: string, _rev: number, _cursor: number, since: number, _c?: AbortSignal): Promise<MappingTilePage> => {
      const s = cur(sid), tiles = [...s.tseq].filter(([, q]) => q > since).map(([k, q]) => { const [x, y] = k.split(',').map(Number); return tile(s, x, y, q); });
      return { session_id: sid, revision: 1, update_seq: s.k, tiles, next_cursor: null };
    },
    slamVoxels: async (_r: string, sid: string, _rev: number, since: number, _cursor: string | null, _c?: AbortSignal): Promise<MappingVoxelPage> => {
      const s = cur(sid);
      return { session_id: sid, revision: 1, seq: s.k, reset: since === 0, reset_seq: 0, resolution: RES, frame_id: 'map', added: s.vox.filter((v) => v.seq > since), removed: [], next_cursor: null };
    },
  };
}
export type SlamApi = Pick<typeof api, 'slam' | 'slamDo' | 'slamPost' | 'slamPostRetry' | 'slamTiles' | 'slamVoxels'>;
