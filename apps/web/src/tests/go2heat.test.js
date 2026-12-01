import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { resetGo2Cache } from '../go2model';
import { GO2_GLB, jointOf, mount } from '../screens/u4/go2view';

const fixture = vi.hoisted(() => ({ scene: null, primary: null, loads: 0 }));
vi.mock('three', async (importOriginal) => ({
  ...await importOriginal(),
  WebGLRenderer: class {
    setPixelRatio() {}
    setSize() {}
    render(scene) { fixture.scene = scene; }
    dispose() {}
    forceContextLoss() {}
  },
}));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async (importOriginal) => {
  const { GLTFLoader } = await importOriginal();
  return { GLTFLoader: class extends GLTFLoader {
    load(url, success, _progress, fail) {
      if (url !== GO2_GLB) throw new Error(url);
      fixture.loads++;
      if (fixture.primary) success({ scene: fixture.primary });
      else fail(new Error('404'));
    }
  } };
});

const materials = (root) => {
  const rows = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    for (const m of [o.material].flat()) {
      rows.push({ joint: jointOf(o), color: m.color.getHex(), emission: m.emissive.getHex(), intensity: m.emissiveIntensity });
    }
  });
  return rows;
};

let api;
afterEach(() => {
  api?.dispose();
  api = null;
  fixture.primary = fixture.scene = null;
  fixture.loads = 0;
  resetGo2Cache();
  vi.unstubAllGlobals();
});

// 첫 받기가 실패하면 다음 보기는 원본을 다시 요청한다.
it.each(['내장', '기본'])('%s Go2: 받은 열을 해당 부품에만 칠하고 보고가 사라지면 원색과 발광을 복원한다', async (mode) => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const bytes = new Uint8Array(readFileSync('public/go2/go2.glb')).buffer;
  vi.stubGlobal('fetch', vi.fn(async (url) => url === '/go2/go2.glb'
    ? { ok: true, arrayBuffer: async () => bytes }
    : { ok: false, status: 404 }));

  if (mode === '기본') {
    fixture.primary = new THREE.Group();
    const contact = new THREE.MeshStandardMaterial({ color: 0x123456, emissive: 0x203040, emissiveIntensity: 0.7 });
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const hip = new THREE.Group();
    hip.name = 'FR_hip';
    const thigh = new THREE.Group();
    thigh.name = 'FR_thigh';
    const thighMesh = new THREE.Group();
    thighMesh.add(new THREE.Mesh(geometry, contact));
    thigh.add(thighMesh);
    hip.add(new THREE.Mesh(geometry, contact), thigh);
    const left = new THREE.Mesh(geometry, [contact, contact]);
    left.name = 'FL_hip';
    fixture.primary.add(hip, left, new THREE.Mesh(geometry, contact));
  }

  api = mount(document.createElement('canvas'), { hot: { FR_hip: String(0xff4020) } });
  const root = await vi.waitFor(() => {
    const model = fixture.scene.getObjectByName('go2-att').children[0];
    expect(model).toBeDefined();
    return model;
  });
  const first = materials(root);
  const joints = first.map(({ joint }) => joint);
  expect(joints).toContain('FR_hip');
  expect(joints).toContain('FL_hip');
  expect(joints).toContain('FR_thigh');
  expect(joints).toContain(null);

  api.setHot({});
  const base = materials(root);
  const original = mode === '기본'
    ? { color: 0x123456, emission: 0x203040, intensity: 0.7 }
    : { color: 0xb4bcc4, emission: 0x000000, intensity: 1 };
  expect(base).toEqual(joints.map(joint => ({ joint, ...original })));
  const colors = (hot) => base.map(row => row.joint && hot[row.joint] !== undefined
    ? { ...row, color: hot[row.joint], emission: hot[row.joint], intensity: 0.25 }
    : row);
  expect(first).toEqual(colors({ FR_hip: 0xff4020 }));
  api.setHot({ FR_hip: String(0xff4020), FL_hip: String(0xe0a010) });
  expect(materials(root)).toEqual(colors({ FR_hip: 0xff4020, FL_hip: 0xe0a010 }));
  api.setHot({ FL_hip: String(0xe0a010) });
  expect(materials(root)).toEqual(colors({ FL_hip: 0xe0a010 }));
  api.setHot({});
  expect(materials(root)).toEqual(base);
  api.pad = 'maint';
  api.setHot({});
  expect(materials(root)).toEqual(base.map(row => ({ ...row, color: 0x5e6662 })));
  api.pad = null;
  api.setHot({});
  expect(materials(root)).toEqual(base);

  if (mode === '기본') {
    const geometry = root.getObjectByName('FL_hip').geometry;
    const disposed = vi.fn();
    geometry.addEventListener('dispose', disposed);
    api.dispose();
    expect(disposed).not.toHaveBeenCalled();
    fixture.scene = null;
    api = mount(document.createElement('canvas'));
    const next = await vi.waitFor(() => {
      const model = fixture.scene?.getObjectByName('go2-att').children[0];
      expect(model).toBeDefined();
      return model;
    });
    expect(next).not.toBe(root);
    expect(next.getObjectByName('FL_hip').geometry).toBe(geometry);
    expect(materials(next)).toEqual(base);
    expect(fixture.loads).toBe(1);
    geometry.removeEventListener('dispose', disposed);
  }
});
