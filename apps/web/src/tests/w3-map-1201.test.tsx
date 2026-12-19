import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MapVersion, SiteTree, TrashItem } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import type { User } from '../fake';
import { setLang, syncLang } from '../lang';
import { Maps } from '../screens/maps';
import { keptPlan } from '../screens/missions';
import css from '../screens/u7/u7.css?raw';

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

it('M1 · M10 네 현장 미리 보기는 등록 3D 모형을 쓰고, 층 썸네일과 영어 이름은 유지한다', async () => {
  const arena = tree.items[3];
  arena.purpose = 'REAL'; arena.demo = false; arena.buildings[0].demo = false;
  const model = vi.spyOn(api, 'model').mockRejectedValue(new ApiFail(0, 'CANCELED', ''));
  setLang('en');
  await open();
  for (const [i, [, site, , name]] of keys.entries()) {
    await click(`[data-building="b${i}"]`);
    expect($('[data-prev-title]')?.textContent).toBe(`${site} · ${name}`);
    expect($('[data-u7-preview] [data-map3d]')).toBeTruthy();
    expect(model.mock.lastCall?.[0]).toBe(`v${i}`);
    const pic = $(`[data-floor-row="f${i}"] [data-thumb3d] image`);
    expect(pic?.getAttribute('href')).toBe(api.mapThumbUrl(`v${i}`, `model${i}`));
  }
  expect($('[data-building="b4"] .u7-site-copy')?.textContent).toContain('지도');
});

it('관리 휴지통은 이미 이름에 붙은 부모만 생략하고 영어 번역과 원래 이름을 보존한다', async () => {
  const parent = '큰 공장';
  const cases = [
    ['큰 공장 · 사용자 명칭', parent, 'Large Factory · 사용자 명칭'],   // 이은 이름은 아는 조각만 영어(LIST 25 · 「사용자 명칭」 조각 그대로)
    ['큰 공장', parent, 'Large Factory'],
    ['큰 공장동', parent, 'Large Factory · 큰 공장동'],
    ['사용자 명칭', parent, 'Large Factory · 사용자 명칭'],
    ['사용자 명칭', null, '사용자 명칭'],
    ['1층 · 마당과 배관', parent, 'Large Factory · Floor 1 · Yard and Piping'],
  ] as const;
  trash = cases.map(([name, parent_name], i) => ({
    id: `trash-${i}`, kind: 'floor', name, parent_name, archived_at: '2026-11-20', deleted_by: null,
  }));
  setLang('en');
  await open();
  await click('[data-seg="관리"]');
  for (const [i, [, , label]] of cases.entries()) {
    expect($(`[data-trash-row="trash-${i}"]`)?.firstChild?.textContent).toBe(label);
  }
});

it('관리 휴지통: 시험 지형 짝 층은 「합성 지형 · 1층」 대신 지형 이름 + 「시험 지형」 꼬리표 (팀장 12/03 22:30 그림 250)', async () => {
  trash = [{ id: 'tf1', kind: 'floor', name: '1층', parent_name: '합성 지형', archived_at: '2026-12-03', deleted_by: null } as TrashItem,
    { id: 'f9', kind: 'floor', name: '2층', parent_name: '큰 공장', archived_at: '2026-12-03', deleted_by: null } as TrashItem];
  vi.spyOn(api, 'terrains').mockResolvedValue([{ spec: { name: '계단 시험' }, floor_id: 'tf1' } as never]);
  await open();
  await click('[data-seg="관리"]');
  expect($('[data-trash-row="tf1"]')?.textContent).toContain('계단 시험');
  expect($('[data-trash-row="tf1"] [data-trash-terrain]')?.textContent).toBe('시험 지형');
  expect($('[data-trash-row="f9"] [data-trash-terrain]')).toBeNull();
});

it('M2 · M8 날짜와 판이 한 열이고, 행 안 편집 뒤 삭제·오른쪽 휴지통 복원이 이어진다', async () => {
  const target = tree.items[0].buildings[0].floors[0];
  const save = vi.spyOn(api, 'savePlace').mockResolvedValue(target);
  const del = vi.spyOn(api, 'deletePlace').mockImplementation(async () => {
    tree = { ...tree, items: tree.items.map((s) => s.id === 's0' ? { ...s, buildings: [{ ...s.buildings[0], floors: [] }] } : s) };
    trash = [{ id: target.id, kind: 'floor', name: target.name, archived_at: '2026-11-20' } as TrashItem];
  });
  const restore = vi.spyOn(api, 'restore').mockImplementation(async () => { tree = fixtures(); trash = []; });
  await open();
  await click('[data-seg="관리"]');
  expect([...box.querySelectorAll('.u7-manage-date')].map((el) => el.textContent).filter(Boolean)).toEqual(['11/20 · v1', '11/20 · v2', '11/20 · v3']);
  expect(css).toMatch(/\[data-manage-trash\][^{]*\{\s*scrollbar-width:none/);   // 바 숨김(팀장 12/03 22:30 공통)
  await click('[data-rename="f0"]');
  const row = '[data-manage-floor="f0"]';
  expect($(`${row} [data-inline-level]`)!.textContent).toBe('층');   // 숫자 칸 옆 단위(팀장 12/03 22:30 그림 250)
  input($<HTMLInputElement>(`${row} [data-inline-edit] input`)!, '새 이름');
  await click(`${row} [data-inline-save]`);
  expect(save).toHaveBeenCalledWith('floors', 'f0', { name: '새 이름', level: 1 }, undefined);
  await click(`${row} [data-del]`);
  expect(del).not.toHaveBeenCalled();
  await click(`${row} [data-row-drop]`);
  expect(del).toHaveBeenCalledWith('floors', 'f0', undefined);
  expect($(row)).toBeNull();
  await click('[data-manage-trash] [data-trash-row="f0"] [data-trash-restore]');
  expect(restore).toHaveBeenCalledWith('floor', 'f0', undefined);
  expect($(row)).toBeTruthy();
});

it('관리: 가운데 어느 현장 층을 눌러도 「지도 받기」 가 그 층 · 지도 없는 층은 잠금 · 왼쪽 현장은 관리에 머묾 (팀장 12/06 06:03)', async () => {
  await open();
  await click('[data-seg="관리"]');
  await click('[data-manage-floor="f2"]');
  expect($('[data-manage-floor="f2"]')!.getAttribute('aria-pressed')).toBe('true');
  expect($('[data-manage-get] [data-get-floor]')!.getAttribute('data-get-floor')).toBe('f2');
  expect($('[data-manage-get] b')!.textContent).toContain('해외 플랜트');
  await click('[data-manage-floor="f1"]');
  expect($('[data-manage-get] [data-get-floor]')!.getAttribute('data-get-floor')).toBe('f1');
  expect($('[data-manage-floor="f2"]')!.getAttribute('aria-pressed')).toBe('false');
  await click('[data-manage-floor="f4"]');
  expect($('[data-manage-floor="f4"]')!.getAttribute('aria-pressed')).toBe('true');
  expect($('[data-manage-get] [data-get-empty]')).toBeTruthy();
  expect([...box.querySelectorAll<HTMLButtonElement>('[data-manage-get] [data-get]')].every((b) => b.disabled)).toBe(true);
  expect($('[data-manage-get] [data-get-why]')!.textContent).toContain('지도를 만든 뒤');
  await click('[data-building="b0"]');
  expect($('[data-u7="u7_2_manage"]')).toBeTruthy();
  expect($('[data-manage-floor="f0"]')!.getAttribute('aria-pressed')).toBe('true');
  expect($('[data-manage-get] [data-get-floor]')!.getAttribute('data-get-floor')).toBe('f0');
});

it('관리 머리에 「3D 지도 올리기」 단추 없음 (팀장 12/02 12:16 「거기 위치가 아니야」 · 새 자리는 시안 컨펌 뒤)', async () => {
  await open();
  expect($('[data-new-cloud]')).toBeNull();
  await click('[data-seg="관리"]');
  expect($('[data-u7="u7_2_manage"]')).toBeTruthy();
  expect($('[data-new-cloud]')).toBeNull();
  expect([...document.querySelectorAll('[data-manage-edit] button')].some((b) => b.textContent?.includes('3D 지도 올리기'))).toBe(false);
});

it.each(['OPERATOR', 'ORG_ADMIN'] as const)('M6 · M7 %s의 지도 스캔과 다시 열기는 층의 u7_6을 연다', async (role) => {
  vi.spyOn(api, 'versions').mockResolvedValue([]);
  const screen = '[data-u7="u7_6_scan"]';
  const user = { ...USER, role };
  await open(user);
  await click('[data-building="b4"]');
  await click('[data-scan-start]');
  expect($(`${screen} [data-scan-pick]`)).toBeTruthy();
  expect($('[data-flow-pane]')).toBeNull();
  expect(location.hash).toBe('#/map/scan/f4');
  act(() => root.unmount());
  root = createRoot(box);
  history.replaceState({ mapPaneScan: 'f4' }, '', '#/map/scan/f4');
  await open(user);
  expect($(`${screen} [data-scan-pick]`)).toBeTruthy();
  await click(`${screen} [data-u7-back]`);
  expect(location.hash).toBe('#/map');
  expect($('[data-u7="u7_1_pick"]')).toBeTruthy();   // 팀장 12/07 img19: 스캔 뒤로 = 원래 지도 탭 고르기 (u7_3 열기 아님)
});

it('M9 · M13 실제 현장 판을 열고 2D · 3D 를 보며 · 지도 있는 층에는 올리기 입구가 없다(B1)', async () => {
  const source = new File(['xyz'], 'next.ply');
  const upload = vi.spyOn(api, 'voxelUpload').mockResolvedValue({ map: version(2, 'new') } as never);
  vi.spyOn(api, 'versions').mockImplementation(async (id) => [version(Number(id.slice(1)))]);
  const model = vi.spyOn(api, 'model').mockImplementation(() => new Promise(() => {}));
  await open();
  await click('[data-building="b2"]');
  expect($('[data-open-map]')).toBeTruthy();
  expect($('[data-open-history]')).toBeTruthy();
  await click('[data-open-map]');
  expect($('[data-model-toggle="2D"]')?.getAttribute('aria-pressed')).toBe('true');
  await click('[data-model-toggle="3D"]');
  expect($('[data-u7="u7_4_open3d"] [data-map3d]')).toBeTruthy();
  expect(model.mock.lastCall?.[0]).toBe('v2');
  await click('[data-to-chooser]');
  await click('[data-building="b2"]');
  // B1 12/03: 지도 있는 층의 「새 지도」 입구를 뺌(올리기 = 현장 추가 · 지도 없는 층 두 곳만)
  expect($('[data-flow-open]')).toBeNull();
  expect(upload).not.toHaveBeenCalled(); void source;
});
