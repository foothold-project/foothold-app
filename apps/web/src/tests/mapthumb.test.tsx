import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderList, resetRenders } from '../screens/u7/renders';
import type { MapVersion } from '../../../contracts/ts';
import { thumbnailFrame } from '../mapthumbnail-frame';
import { inkOf, Thumb } from '../screens/mapthumb';

const version: MapVersion = {
  id: 'first', source: 'IMPORT', model_sha256: 'a1',
  upload_id: 'upload', floor_id: 'floor', number: 1, base_version_id: null, copied_from_id: null,
  status: 'APPROVED', image_sha256: 'ab'.repeat(32), reason: '시험', created_by: 'tester', created_at: '2026-11-29T00:00:00Z',
  width: 100, height: 80, resolution: 0.5, origin: [10, 20, Math.PI / 2],
  features: {
    zones: [{ id: 'z', type: 'NO_GO', name: '제한 구역', polygon: [[10, 20], [10, 25], [0, 25]] }],
    waypoints: [{ id: 'start', name: '출발', x: -10, y: 45, yaw: 0 }],
    connectors: [], edits: [],
  },
};

describe('map thumbnails', () => {
  let root: Root, container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => act(() => root.unmount()));
  const draw = (v: MapVersion) => act(() => root.render(<Thumb id={v.id} v={v} />));

  it('places the top render, restricted polygon and start point in the same rotated grid', () => {
    draw(version);
    const frame = thumbnailFrame(version);
    expect(frame).toMatchObject({ halfWidth: 25, halfHeight: 20, upX: -1 });
    expect(frame.x).toBeCloseTo(-10);
    expect(frame.y).toBeCloseTo(45);
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 100 80');
    expect(container.querySelector('image')?.getAttribute('href')).toContain('/first/thumbnail?model=a1');
    const polygon = container.querySelector('[data-thumb-zone]')!.getAttribute('points')!.split(/[ ,]/).map(Number);
    [0, 80, 10, 80, 10, 60].forEach((value, index) => expect(polygon[index]).toBeCloseTo(value));
    expect(Number(container.querySelector('[data-thumb-point]')?.getAttribute('cx'))).toBeCloseTo(50);
    expect(Number(container.querySelector('[data-thumb-point]')?.getAttribute('cy'))).toBeCloseTo(40);
  });

  it('falls back to the raster after a render error and tries the next model and version', () => {
    draw(version);
    act(() => container.querySelector('image')!.dispatchEvent(new Event('error')));
    expect(container.querySelector('image')?.getAttribute('href')).toMatch(/\/first\/image$/);
    draw({ ...version, model_sha256: 'b2' });
    expect(container.querySelector('image')?.getAttribute('href')).toContain('/first/thumbnail?model=b2');
    draw({ ...version, id: 'second' });
    expect(container.querySelector('image')?.getAttribute('href')).toContain('/second/thumbnail?model=a1');
  });

  it('uses light-background occupancy for scans and versions without a 3D file', () => {
    draw({ ...version, source: 'SLAM' });
    expect(container.querySelector('image')?.getAttribute('href')).toMatch(/\/first\/image$/);
    expect(container.querySelector('feFuncR')?.getAttribute('tableValues')).toBe('0.24 0.80 0.93');
    draw({ ...version, model_sha256: null });
    expect(container.querySelector('[data-thumb3d]')).toBeNull();
    expect(inkOf(new Uint8ClampedArray([10, 10, 10, 255]))).toBe('dark');
    expect(inkOf(new Uint8ClampedArray([245, 245, 245, 255]))).toBe('light');
  });

  it('frames a long top-down corridor around the start and keeps the approved raster coordinates', () => {
    const corridor: MapVersion = { ...version, width: 700, height: 100, origin: [0, 0, 0] };
    const features = { ...corridor.features, waypoints: [{ ...corridor.features.waypoints[0], x: 120, y: 25 }] };
    draw({ ...corridor, features });
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('150 0 180 100');
    expect(container.querySelector('image')?.getAttribute('width')).toBe('700');
    expect(container.querySelector('[data-thumb-point]')?.getAttribute('cx')).toBe('240');
  });

  // 팀장 12/04 18:2x 「둘 다 넣음」: 렌더 목록에 컬러 모형(glb)이 있는 층(2 층 · 지붕)은 서버 점토 썸네일 대신 같은 틀 컬러 탑뷰
  it('uses the color top render for floors whose render entry carries a color model', async () => {
    const reply = (body: unknown) => vi.fn(async () => ({ ok: true, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body }));
    try {
      vi.stubGlobal('fetch', reply({ first: { top: 'roof.top.mini.webp', glb: 'roof.color.glb' }, second: { top: 'l1.top.mini.webp' } }));
      resetRenders();
      await act(async () => { root.render(<Thumb id="first" v={version} />); await renderList(); await new Promise((r) => setTimeout(r, 0)); });
      const img = container.querySelector('image')!;
      expect(img.getAttribute('href')).toMatch(/map-renders\/roof\.top\.mini\.webp$/);
      expect(img.getAttribute('preserveAspectRatio')).toBe('xMidYMid slice');
      expect(img.hasAttribute('data-thumb-render')).toBe(true);
      expect(container.querySelector('[data-thumb-zone]')).not.toBeNull();   // 금지 구역 · 출발점은 같은 판 좌표 그대로
      // glb 가 없는 층(1 층 등)은 지금처럼 서버 썸네일
      await act(async () => { root.render(<Thumb id="second" v={{ ...version, id: 'second' }} />); await new Promise((r) => setTimeout(r, 0)); });
      expect(container.querySelector('image')?.getAttribute('href')).toContain('/second/thumbnail?model=a1');
      expect(container.querySelector('image')?.getAttribute('preserveAspectRatio')).toBe('none');
    } finally { vi.unstubAllGlobals(); resetRenders(); }
  });
});
