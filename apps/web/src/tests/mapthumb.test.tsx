import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
});
