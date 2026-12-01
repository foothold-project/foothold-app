// @vitest-environment jsdom
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fallbackModel, mount } from '../screens/u4/go2view';
import { resetGo2Cache } from '../go2model';
import src from '../screens/u4/go2view.ts?raw';

describe('로봇 탭 3D: WebGL 을 못 만든 판 (W1 11/29 21:47 · 22:15 TDZ)', () => {
  it('fallback 이면 setHot 이 뒤에 선언된 값(root)을 읽지 않고 오류 없이 지나간다', () => {
    const api = mount(document.createElement('canvas'));
    expect(api.fallback).toBe(true);
    expect(() => api.setHot({ FR_calf: 'bad' })).not.toThrow();
    expect(() => api.dispose()).not.toThrow();
  });
});

// 팀장 23:41 「이 공간은 무조건 원래처럼」: 현장 자산 go2_isaac.glb 를 못 받으면(격리 스택 FH_ASSET_DIR 없음 · 404 로 재현) 로봇 탭 3D 몸이 통째로 사라졌다.
// 받기 실패 → 앱에 든 메시(없으면 상자 · 막대)로 선 몸
describe('3D 몸 대체(현장 자산 받기 실패)', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetGo2Cache(); });
  it('공개 메시도 못 받아도(404) 상자 · 막대 몸 한 벌 · y 위로 세움', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    const g = await fallbackModel(null);
    let meshes = 0; g.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes++; });
    expect(meshes).toBeGreaterThan(8);
    expect(new THREE.Box3().setFromObject(g).getSize(new THREE.Vector3()).y).toBeGreaterThan(0.1);
  });
  it('시뮬 재질을 주면 모든 면이 그 재질', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    const mat = new THREE.MeshBasicMaterial();
    const g = await fallbackModel(mat);
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) expect((o as THREE.Mesh).material).toBe(mat); });
  });
  it('mount: 현장 자산 받기 실패 콜백이 대체 몸을 붙임(예전: 빈 함수)', () => {
    expect(src).toMatch(/const attachFallback = \(\) => \{\s+void fallbackModel\(/);
    expect(src).toContain('else attachFallback();');
    expect(src).toContain('undefined, attachFallback)');
  });
});
