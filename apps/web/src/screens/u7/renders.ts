// 지도 컬러 렌더 그림 자리(팀장 12/03 01:24 「회색 지도 금지」 · 2층 · 지붕 · 다른 현장은 다른 작업자가 렌더 중).
// 렌더가 들어오면 public/map-renders/ 에 그림과 index.json 만 넣는다. 코드는 고치지 않는다.
//   index.json = { "<지도 버전 id>": { "persp": "<파일>", "top": "<파일>" } }  (파일은 index.json 과 같은 폴더 기준 · webp 권장)
//   persp = 1층 틀과 같은 각도 · 같은 자리(가로 3168 × 1344) · pick = 고르기 오른쪽 큰 칸 꼴(팀장 12/04 05:06 각도 = 지도 열기 3D 보기 첫 시점 · 정북 42° · 공동구는 로봇 눈높이 · 해시 고정 scripts/map-pick.sha256) · top = 층 줄 썸네일
// 목록이 없거나 그 판이 없으면 지금 자산(3D 모형 · 판 썸네일) 그대로.
import { useEffect, useState } from 'react';
import type { MapVersion } from '../../../../contracts/ts';
import { api } from '../../api';

export type Render = { persp?: string; top?: string; pick?: string; /** 층 목록 썸네일 전용 자른 탑뷰(판 사각과 같은 가로세로비 · 지형 범위로 확대). 시작점 · 금지 구역을 얹는 칸은 top 을 씀(좌표 그대로 · 00:15 조정) */ thumb?: string; /** 컬러 3D 모형(서버 판이 점토인 층 · 지도 탭 · 임무 탭 3D 와 층 썸네일이 씀) */ glb?: string };
const DIR = `${import.meta.env.BASE_URL ?? '/'}map-renders/`;
let list: Promise<Record<string, Render>> | null = null, now: Record<string, Render> | null = null;

/** 렌더 목록 한 번 받기. 없음 · 깨짐 = 빈 목록 */
export function renderList(): Promise<Record<string, Render>> {
  list ??= fetch(`${DIR}index.json`, { cache: 'no-cache' })
    .then((r) => (r.ok && /json/.test(r.headers.get('content-type') ?? '') ? r.json() : {}))
    .then((x) => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, Render> : {}))
    .catch(() => ({}))
    .then((m) => (now = m));
  return list;
}
/** 받아 둔 목록(아직이면 null) · 판 고르기 전에 쓰는 동기 확인(modelOf) */
export const renderNow = () => now;
/** 시험용: 다음 부름에서 다시 받기 */
export const resetRenders = () => { list = null; now = null; roots.clear(); rootsNow.clear(); };
// 로그인 전에 미리 받아 둠: 서버 모형 없는 시뮬 월드 판도 목록의 glb 로 3D 를 연다(modelOf · 팀장 12/06 05:59 「시뮬레이션은 3D 로 구성」). 시험은 직접 부름
if (import.meta.env.MODE !== 'test' && typeof fetch === 'function') void renderList();

type Lineage = { id: string; copied_from_id?: string | null; base_version_id?: string | null };
const roots = new Map<string, Promise<string | undefined>>(), rootsNow = new Map<string, string | undefined>();
/** 렌더가 묶인 판 id: 편집 저장 · 되돌리기로 생긴 새 판은 목록에 없으니 앞 판(copied_from_id · base_version_id)을 거슬러 올라가 목록에 있는 판을 찾는다
 *  (팀장 12/06 23:56 「편집 저장 뒤 큰 칸 컬러 그림이 점토로」). 목록이 비었거나 끝까지 없으면 undefined */
export function renderRoot(v: Lineage): Promise<string | undefined> {
  let p = roots.get(v.id);
  if (!p) {
    p = renderList().then(async (m) => {
      if (!Object.keys(m).length) return undefined;
      let cur: Lineage | null = v;
      for (let i = 0; i < 8 && cur; i++) {
        if (m[cur.id]) return cur.id;
        const up: string | null | undefined = cur.copied_from_id ?? cur.base_version_id;
        if (!up) return undefined;
        if (m[up]) return up;
        cur = await api.version(up).catch(() => null);
      }
      return undefined;
    }).then((r) => { rootsNow.set(v.id, r); return r; });
    roots.set(v.id, p);
  }
  return p;
}
/** 판의 렌더 줄을 지금 바로(동기 · modelOf): 그 판 → 이미 찾은 앞 판(renderRoot) → 바로 앞 판(copied_from_id · base_version_id).
 *  편집 저장 판(v6)이 부모 판(v5)의 top · glb · persp 를 이어 씀(Codex 12/07 00:48 「L2 v6 큰 칸 회색 모형」). 목록 전이면 undefined */
export function renderOf(v?: Lineage | null): Render | undefined {
  const m = now; if (!v || !m) return undefined;
  const r = rootsNow.get(v.id);
  for (const k of [v.id, r, v.copied_from_id, v.base_version_id]) if (k && m[k]) return m[k];
  return undefined;
}
/** renderRoot 를 화면에서: null = 찾는 중 · undefined = 렌더 없는 판 */
export function useRenderRoot(v?: Lineage | null): string | null | undefined {
  const [got, setGot] = useState<{ id?: string; root?: string } | null>(null);
  useEffect(() => { let live = true; if (!v) { setGot({ id: undefined, root: undefined }); return; }
    void renderRoot(v).then((root) => { if (live) setGot({ id: v.id, root }); }); return () => { live = false; }; }, [v?.id]);
  return !v ? undefined : got && got.id === v.id ? got.root : null;
}

/** 목록의 파일 이름 → 주소(절대 주소는 그대로) */
export const renderUrl = (f: string) => (/^(https?:)?\//.test(f) ? f : DIR + f);
/** 판의 렌더 그림 주소 · undefined = 렌더 없음(지금 자산) · null = 목록 확인 중(한 번 받은 뒤로는 바로 답함).
 *  from = 그 판이 그림을 그대로 가져온 판(copied_from_id · 되돌리기 = 되돌린 대상 판). 새 판 id 는 목록에 없으니 그 판 렌더를 이어 씀 */
export function useRender(vid: string | undefined, kind: keyof Render, from?: string | null): string | null | undefined {
  const [got, setGot] = useState<{ vid?: string; url?: string } | null>(null);
  useEffect(() => {
    let live = true;
    void renderList().then((m) => { const f = vid ? m[vid]?.[kind] ?? (from ? m[from]?.[kind] : undefined) : undefined;
      if (live) setGot({ vid, url: typeof f === 'string' && f ? renderUrl(f) : undefined }); });
    return () => { live = false; };
  }, [vid, kind, from]);
  return got && got.vid === vid ? got.url : null;
}

/** 지도 탭 큰 칸 첫 그림을 찍은 Blender 카메라 그대로(world m · x 동 · y 북 · z 위) · 3D 첫 시점을 이 값으로 두면 그림과 판 모서리가 겹친다.
 *  pane = 큰 칸 첫 그림 종류: 큰 공장 세 층 = persp 를 칸 가득(cover · 팀장 12/03 「1 층 퍼스펙티브 탑뷰가 좋다」 화면 fix-1207/u4-map/shots/*-pick-factory-1.png 그대로 · 그림 3168 × 1344),
 *  공동구 · 경기장 · 해외 플랜트 = 지금 공개 첫 그림 pick 그대로(팀장 12/06 05:25 「구도 바꾸지 마라 · 3D 뷰만」 · 1356 × 1344, cover).
 *  값 = owner-0124 렌더 render.json 의 iso_cam · 바라보는 점 · 가로 화각: 공장 = renders(-1204r) ISO_ROT · 70 mm, 경기장 · 해외 = fix-map-1204/renders-site
 *  site 시점(정북 · 고도 42° · 세로 32°), 공동구 = renders/pick-2230 로봇 눈높이(축 방향 · 숙임 6° · 18 mm) */
export type PerspCam = { pane: 'persp' | 'pick'; pos: [number, number, number]; at: [number, number, number]; hfov: number; w: number; h: number };
const P = { pane: 'persp', w: 3168, h: 1344, hfov: 28.842 } as const, K = { pane: 'pick', w: 1356, h: 1344 } as const;
export const PERSP_CAM: Record<string, PerspCam> = {
  'd0ec24f0-a2b9-4ba5-80e2-ce557196e03a': { ...P, pos: [112.631, -2030.253, 1308.396], at: [473.543, -331.968, 0] },   // 큰 공장 1 층
  '94ef1c76-5cce-48d7-991d-33d7367a7f3d': { ...P, pos: [16.205, -630.769, 406.815], at: [128.422, -102.727, 0] },   // 큰 공장 2 층 (renders-1204r)
  '01ca8af2-90ce-4486-b8de-4fee1c60b511': { ...P, pos: [3.801, -457.704, 295.435], at: [85.295, -74.232, 0] },   // 큰 공장 지붕 (renders-1204r)
  '8ed1507c-2d0e-4416-aefa-24e71b54e1ba': { ...K, pos: [63.5, -164.533, 116.503], at: [63.5, -35.144, 0], hfov: 32.271 },   // 장애물 경기장
  'df8e693a-4d0c-4785-971b-255bff095890': { ...K, pos: [63.5, -164.533, 116.503], at: [63.5, -35.144, 0], hfov: 32.271 },   // 시뮬레이션 · 장애물 경기장(obstacle_arena · 현장 경기장과 같은 세계 m · 같은 그림 · 같은 카메라)
  '5441aa11-6d6e-4c79-ad6c-f514ac12a396': { ...K, pos: [0, -27.125, 25.023], at: [0, 0, 0.6], hfov: 32.271 },   // 시뮬레이션 · 무너진 집(collapsed_house_v2 · 시뮬 장면 scene.json 으로 구운 그림 · 정북 42° · maps3d-0602)
  '55e66681-0546-458a-be30-cfad94e22d8c': { ...K, pos: [800, -1577.114, 902.093], at: [800, -575.236, 0], hfov: 32.271 },   // 해외 플랜트 1 층
  '27121fa2-55f6-4504-be23-c2250b2ff95c': { ...K, pos: [800, -1577.114, 902.093], at: [800, -575.236, 0], hfov: 32.271 },   // 해외 플랜트 배관 층
  '58ad2e43-6a62-4449-af9c-676b767187b4': { ...K, pos: [102.48, 12.814, 0.453], at: [104.962, 12.962, 0.192], hfov: 90 },   // 지하 공동구 A (바라보는 점 = 2.5 m 앞 · 끌면 제자리에서 둘러봄)
  'b858eb1d-0cb3-4f4e-a1de-cea57619623f': { ...K, pos: [46.642, 20.088, 0.453], at: [49.044, 20.731, 0.192], hfov: 90 },   // 지하 공동구 B
};
/** 칸 가로세로비 aspect 에 그림을 칸 가득(cover) 놓았을 때 그림과 같은 세로 화각(도) */
export function perspFov(c: PerspCam, aspect: number) {
  const half = Math.tan((c.hfov * Math.PI) / 360), r = c.w / c.h, wide = aspect >= r;   // 그림은 칸 가득(cover) · wide = 그림 가로가 칸 가로에 꼭 맞음
  return (2 * Math.atan(half / (wide ? aspect : r)) * 180) / Math.PI;
}

/** 실측 판(현장 스캔) = 미로 Top 그림 둘레가 흰 바탕(247)으로 구워져 있음 → 가장자리에서 이어진 밝은 바탕만 카드 톤으로 칠함.
 *  그림 크기 · 자리는 그대로(늘리기 · 자르기 없음) · 안쪽 밝은 칸은 그대로(조정 12/07 00:49 공개 final9e 「흰 바탕」) */
export const fieldScan = (v: MapVersion) => (v as MapVersion & { origin_kind?: string | null }).origin_kind === 'FIELD_SCAN' || (v.source === 'SLAM' && v.provenance !== 'SIMULATION');
const CARD_BG = [17, 17, 17];
const darkCache = new Map<string, Promise<string>>();
export function darkBg(src: string): Promise<string> {
  let p = darkCache.get(src);
  if (!p) { p = new Promise<string>((ok) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onerror = () => ok(src); im.onload = () => {
    try {
      const w = im.naturalWidth, h = im.naturalHeight, c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); if (!g) return ok(src);
      g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, w, h), px = d.data, seen = new Uint8Array(w * h), st: number[] = [];
      const lite = (i: number) => px[i * 4] >= 235 && px[i * 4 + 1] >= 235 && px[i * 4 + 2] >= 235;
      for (let x = 0; x < w; x++) st.push(x, (h - 1) * w + x); for (let y = 0; y < h; y++) st.push(y * w, y * w + w - 1);
      while (st.length) { const i = st.pop()!; if (seen[i] || !lite(i)) continue; seen[i] = 1; px[i * 4] = CARD_BG[0]; px[i * 4 + 1] = CARD_BG[1]; px[i * 4 + 2] = CARD_BG[2];
        const x = i % w; if (x > 0) st.push(i - 1); if (x < w - 1) st.push(i + 1); if (i >= w) st.push(i - w); if (i < w * (h - 1)) st.push(i + w); }
      g.putImageData(d, 0, 0); ok(c.toDataURL('image/webp', 0.9));
    } catch { ok(src); } }; im.src = src; }); darkCache.set(src, p); }
  return p;
}
export function useDarkBg(src: string | null | undefined, on: boolean): string | null | undefined {
  const [got, setGot] = useState<{ src: string; url: string } | null>(null);
  useEffect(() => { if (!on || !src) return; let live = true; void darkBg(src).then((url) => { if (live) setGot({ src, url }); }); return () => { live = false; }; }, [src, on]);
  if (!on || !src) return src;
  return got?.src === src ? got.url : null;   // 칠하는 동안은 기다림 칸(흰 그림이 먼저 번쩍이지 않게)
}
