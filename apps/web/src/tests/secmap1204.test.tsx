import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MapVersion, SiteTree, TrashItem } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import type { User } from '../fake';
import { setLang, syncLang } from '../lang';
import { Maps } from '../screens/maps';
import { keptPlan } from '../screens/missions';
import { m2 } from '../screens/terrain';
import { voxelCloud } from '../screens/u7/cloud-preview';
import { trashGroups } from '../screens/u7/pick';
import { cellGrid } from '../lidar3d';

const USER: User = { id: 'admin', name: 'Admin', role: 'ORG_ADMIN' };
const keys = [
  ['큰 공장', 'Large Factory', '1층 · 마당과 배관', 'Floor 1 · Yard and Piping'],
  ['지하 공동구', 'Utility Tunnel', '구간 A', 'Section A'],
  ['해외 플랜트', 'Overseas Plant', '1층 공정 구역', 'Floor 1 · Process Area'],
  ['장애물 경기장', 'Obstacle Arena', '경기장 전체', 'Entire Arena'],
];
const floor = (i: number, name: string, version: string | null) =>
  ({ id: `f${i}`, building_id: `b${i}`, name, level: 1, approved_version_id: version, pending_count: 0 });
const version = (i: number, id = `v${i}`): MapVersion => ({
  id, floor_id: `f${i}`, number: i + 1, source: 'IMPORT', status: 'APPROVED', width: 160, height: 80,
  resolution: .05, origin: [0, 0, 0], created_at: '2026-11-20T01:00:00Z',
  upload_id: `u${i}`, base_version_id: null, copied_from_id: null, image_sha256: `image${i}`, reason: '', created_by: USER.id,
  features: { zones: [], waypoints: [], connectors: [], edits: [] }, model_sha256: `model${i}`,
});
const fixtures = (): SiteTree => ({
  items: [...keys, ['지도', '', '창고 안쪽', '']].map(([site, , name], i) => ({
    id: `s${i}`, name: site, purpose: i === 3 ? 'SIM' : 'REAL', demo: i === 3,
    buildings: [{ id: `b${i}`, site_id: `s${i}`, name: site, demo: i === 3, floors: [floor(i, name, i < 4 ? `v${i}` : null)] }],
  })),
  next_cursor: null,
});
let box: HTMLDivElement, root: Root, tree: SiteTree, trash: TrashItem[];
let stopLang: () => void;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => box.querySelector<T>(selector);
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function click(selector: string) {
  const el = $(selector);
  expect(el, selector).not.toBeNull();
  act(() => el!.click());
  await flush();
}
const input = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
async function file(selector: string, file: File) {
  const el = $<HTMLInputElement>(selector);
  expect(el, selector).not.toBeNull();
  act(() => {
    Object.defineProperty(el!, 'files', { configurable: true, value: [file] });
    el!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}
async function open(user = USER) {
  act(() => root.render(<Maps user={user} />));
  await flush();
}
class CloudWorker {
  onmessage?: (event: { data: unknown }) => void;
  postMessage() {
    queueMicrotask(() => this.onmessage?.({ data: { points: new Float32Array([0, 0, 0, 1, 1, 1]), count: 2 } }));
  }
  terminate() {}
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  tree = fixtures(); trash = []; keptPlan.floor = ''; history.replaceState(null, '', '#/map');
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
  setLang('ko'); stopLang = syncLang(box);
  vi.spyOn(api, 'sites').mockImplementation(async () => tree);
  vi.spyOn(api, 'version').mockImplementation(async (id) => version(Number(id.slice(1)), id));
  vi.spyOn(api, 'trash').mockImplementation(async () => ({ items: trash, next_cursor: null }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('Worker', CloudWorker);
});
afterEach(() => {
  act(() => root.unmount()); stopLang(); box.remove(); setLang('ko');
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

// 지도 섹션 다듬기 27 (P5 · P33): 편집 머리줄 2D · 3D 는 보기와 같은 자리 · 편집 3D 켜짐(보기만) · 도구를 고르면 2D 로
it('다듬기 27 편집 화면 3D 보기는 켜지고 모형을 보이며, 도구를 고르면 2D 편집으로 돌아간다', async () => {
  vi.spyOn(api, 'versions').mockImplementation(async (id) => [version(Number(id.slice(1)))]);
  vi.spyOn(api, 'model').mockImplementation(() => new Promise(() => {}));
  await open();
  await click('[data-building="b0"]');
  await click('[data-open-map]');
  const edit = [...box.querySelectorAll<HTMLButtonElement>('.head button')].find((b) => b.textContent === '편집');
  expect(edit).toBeTruthy();
  act(() => edit!.click()); await flush();
  expect($('[data-u7="u7_5_edit"]')).toBeTruthy();
  const head = [...box.querySelectorAll('[data-u7="u7_5_edit"] .head form > *')].map((e) => e.getAttribute('data-model-toggle') ?? (e as HTMLElement).dataset.edit3d ?? e.tagName + (e.textContent ?? '').slice(0, 9));
  // 오른쪽 끝 = vN 로 저장(보기의 «편집» 자리) · 그 바로 왼쪽 = 2D · 3D
  expect(head[head.length - 1]).toMatch(/^BUTTONv\d+ 로 저장$/);   // 시안 u7_5 「v4 로 저장」 = 판 목록 최대 번호 + 1(서버 번호 규칙)
  expect(head[head.length - 2]).toBe('DIV2D 보기3D 보');
  const b3 = $<HTMLButtonElement>('[data-model-toggle="3D"]')!;
  expect(b3.disabled).toBe(false);
  await click('[data-model-toggle="3D"]');
  expect($('[data-edit-3d] [data-map3d]')).toBeTruthy();
  expect($('[data-model-toggle="3D"]')?.getAttribute('aria-pressed')).toBe('true');
  act(() => box.querySelectorAll<HTMLButtonElement>('.mx-tools button')[1].click()); await flush();
  expect($('[data-edit-3d]')).toBeNull();
  expect($('[data-model-toggle="2D"]')?.getAttribute('aria-pressed')).toBe('true');
});

it('다듬기 30 지형 치수 글자는 소수 둘째 자리까지(16.400000000000002 → 16.4)', () => {
  expect(m2(16.400000000000002)).toBe('16.4');
  expect(m2(0.30000000000000004)).toBe('0.3');
  expect(m2(30)).toBe('30');
  expect(m2(0.125)).toBe('0.13');
});

it('다듬기 31 한 번에 지운 현장 · 건물 · 층은 한 줄, 복원은 장소 → 건물 → 층 순서로 한 번에', async () => {
  const P = { id: 'u', display_name: '총괄' };
  const t0 = '2026-12-04T01:00:00Z', t1 = '2026-12-04T01:00:01Z', t2 = '2026-12-04T01:00:02Z';
  trash = [
    { kind: 'site', id: 's9', name: '테스트', archived_at: t2, deleted_by: P, parent_name: null },
    { kind: 'building', id: 'b9', name: '테스트', archived_at: t1, deleted_by: P, parent_name: '테스트' },
    { kind: 'floor', id: 'f9', name: '1층', archived_at: t0, deleted_by: P, parent_name: '테스트' },
    { kind: 'floor', id: 'f8', name: '2층', archived_at: '2026-12-03T01:00:00Z', deleted_by: P, parent_name: '큰 공장' },
  ];
  const g = trashGroups(trash);
  expect(g.map((x) => [x.head.id, x.kids.map((k) => k.id)])).toEqual([['s9', ['b9', 'f9']], ['f8', []]]);
  const order: string[] = [];
  vi.spyOn(api, 'restore').mockImplementation(async (kind, id) => { order.push(`${kind}:${id}`); trash = trash.filter((x) => x.id !== id); });
  vi.spyOn(api, 'terrains').mockResolvedValue([]);
  await open();
  await click('[data-seg="관리"]');
  expect(box.querySelectorAll('[data-trash-row]')).toHaveLength(2);
  expect($('[data-trash-count]')?.textContent).toBe('2 개');
  expect($('[data-trash-row="s9"]')?.textContent).toContain('현장 · 1 층');
  act(() => $<HTMLButtonElement>('[data-trash-row="s9"] [data-trash-restore]')!.click());
  await flush(); await flush();
  expect(order).toEqual(['site:s9', 'building:b9', 'floor:f9']);
});

it('다듬기 32 라이다 바닥 격자는 1 m 칸마다 짧은 선(카메라 뒤를 지나는 긴 선이 통째로 빠지지 않게)', () => {
  const g = cellGrid(2, 0x8a94a6), p = g.geometry.getAttribute('position');
  expect(p.count).toBe(5 * 4 * 2 * 2);   // 가로 · 세로 5 줄 × 4 칸 × 2 방향 × 선 끝 2
  for (let i = 0; i < p.count; i += 2) expect(Math.hypot(p.getX(i + 1) - p.getX(i), p.getY(i + 1) - p.getY(i))).toBe(1);
});

it('다듬기 28 · 29: 등록한 3D 지도 판 점 = 서버 칸을 끝까지(쪽 넘김) 받아 칸 가운데 점으로 · 판마다 한 번만 받음', async () => {
  const pages: Record<number, { cells: [number, number, number][]; next_cursor: number | null }> = {
    0: { cells: [[0, 0, 0], [10, 0, 2]], next_cursor: 2 }, 2: { cells: [[3, 4, 5]], next_cursor: null } };
  const got = vi.spyOn(api, 'voxels').mockImplementation(async (_id, cursor) => ({ summary: { voxel_count: 3 }, max_page_size: 20000, ...pages[cursor] }) as never);
  const c = await voxelCloud('v-cloud-1');
  expect(c.count).toBe(3);
  expect([...c.points].map((x) => +x.toFixed(2))).toEqual([0.05, 0.05, 0.05, 1.05, 0.05, 0.25, 0.35, 0.45, 0.55]);
  await voxelCloud('v-cloud-1');
  expect(got).toHaveBeenCalledTimes(2);   // 두 쪽 · 두 번째 부름은 받아 둔 것
});
