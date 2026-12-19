// W107(팀장 11/30 20:50): 로봇 탭 말하기 단추 색 · 로봇을 바꿔 눌러도 같은 라이팅
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { robotLights } from '../screens/u4/go2view';
import u4css from '../screens/u4/u4.css?raw';

const flat = u4css.replace(/\/\*[\s\S]*?\*\//g, '');

/** 몸 틀 기준 빛 방향(빛 자리 - 과녁 자리 · 몸 좌표) */
const localDir = (body: THREE.Object3D, l: THREE.DirectionalLight) => {
  body.updateMatrixWorld(true);
  const p = l.getWorldPosition(new THREE.Vector3()), t = l.target.getWorldPosition(new THREE.Vector3());
  return p.sub(t).normalize().applyQuaternion(body.getWorldQuaternion(new THREE.Quaternion()).invert());
};

describe('라이팅: 로봇 방향(지도 yaw)과 자리에 따라 달라지지 않음', () => {
  it('열쇠 · 테두리 빛이 몸 틀에 붙어 yaw · 자리가 달라도 몸 기준 빛 방향이 같음', () => {
    const scene = new THREE.Scene(), body = new THREE.Group(); scene.add(body);
    const { key, rims } = robotLights(scene, body);
    const lights = [key, ...rims.map(([l]) => l)];
    expect(lights.every((l) => l.parent === body && l.target.parent === body)).toBe(true);
    const at0 = lights.map((l) => localDir(body, l));
    for (const [x, z, yaw] of [[3, -2, 1.1], [-7, 4, -2.6], [0.5, 9, Math.PI]] as const) {
      body.position.set(x, 0, z); body.rotation.y = yaw;
      lights.forEach((l, i) => expect(localDir(body, l).distanceTo(at0[i])).toBeLessThan(1e-9));
    }
  });
});

describe('말하기 단추 색: 서버에 음성이 없어도 흐리지 않음(조종권 없는 흐림은 그대로)', () => {
  it('보통 · 큰 보기 모두 aria-disabled 흐림(.55)을 덮고, .dim 흐림 규칙은 남음', () => {
    expect(flat).toContain('.u4 .ctl:not(.dim) .btn.talk[aria-disabled="true"],.u4 .zdock:not(.dim)>.btn.talk[aria-disabled="true"]{opacity:1}');
    expect(flat).toContain('.u4 .ctl.dim .btn,.u4 .deck.dim{opacity:.35;pointer-events:none;filter:grayscale(1)}');
  });
});
