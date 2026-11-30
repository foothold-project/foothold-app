// W95(팀장 11/30 17:24 · GUARD 208d5a68): 로봇 탭 · 조종 큰 보기 손질 중 DOM 시험이 닿지 않는 자리(WebGL 칸 · CSS 겹침)를 글로 본다.
// 동작 시험은 robotu4 · robotu4drive · resumeall · u4unlockresume · u4bigstate · robotu4block · metricsopen 에 있음
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';
import tilesrc from '../proto/tileview.ts?raw';
import { ORBIT0, orbitBack, orbitCam } from '../orbit3';
import { heldAz } from '../proto/tileview';

const flat = u4css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('3 · 정지 잠김 알림 한 겹(그림 59)', () => {
  it('큰 보기 알림 칸 안 정지 카드는 유리 · 테두리 · 그림자 없음(겉 칸 하나만)', () => {
    expect(flat).toContain('.u4 .right[data-u4-zoom] .ztoast>.stopcard.g{background:none;border:0;box-shadow:none;padding:0;border-radius:0;backdrop-filter:none;-webkit-backdrop-filter:none}');
  });
});

describe('4 · GUARD 6 「앞 카메라」 표지', () => {
  it('실기 보기(조종 허용 전 · 잠김)에도 받은 그림 위 표지 · 보통 보기 지도 이름표는 보기 단추 줄 밑(표지를 가리지 않음)', () => {
    const real = u4src.slice(u4src.indexOf('if (!can && see && !sim)'), u4src.indexOf('if (!can && see && !sim)') + 700);
    expect(real).toContain('data-u4-camtag');
    expect(flat).toContain('.u4 .right:not([data-u4-zoom]) .views .zbar{flex-direction:column;align-items:flex-start;gap:6px}');
  });
});

describe('5 · 보기 단추 점', () => {
  it('보기 단추 점에 「받는 중」 title 없음 · 로봇 탭 점은 quiet', () => {
    expect(u4src).not.toContain('title="받는 중"');
    expect(u4src).toContain('<FeedDot f={fs[k]} ch={k} quiet />');
  });
});

describe('6 · 7 키 줄', () => {
  it('줄고 펴지는 동안 글이 다시 접히지 않음 · 마우스 올린 동안 펼친 채', () => {
    expect(flat).toContain('.u4 .ctl .keys[data-morph] .khint{flex-wrap:nowrap}');
    expect(u4src).toContain("el.setAttribute('data-morph', '')");
    expect(u4src).toContain('onMouseLeave={() => hoverKeys(false)}');
  });
});

describe('9 · GUARD 4 큰 보기 3D 시점 돌리기', () => {
  it('끌면 로봇 둘레로 돎(dragOrbit) · 놓아도 그 시점에 머묾(mai 18:18 (3) · W98) · 「뒤 2 m」 을 눌러야 orbitBack 으로 날아 돌아옴 · 타일 그림이 orbit 을 얹음', () => {
    const rear = u4src.slice(u4src.indexOf('function RearCam'), u4src.indexOf('function RearCam') + 3600);
    expect(rear).toContain('dragOrbit(el');
    expect(rear).toContain('orbitBack(user.current, dt)');
    expect(rear).not.toContain("addEventListener('pointerup'");   // 놓을 때 저절로 돌아가지 않음
    expect(rear).toContain('hold: held.current, bake');
    expect(rear).toContain('data-u4-rear-back data-u4-side');   // W100: 「뒤 2 m」 대신 앞 · 뒤 한 단추(누르면 그 쪽으로 날아감 · orbitBack)
    expect(tilesrc).toContain('orbitCam({ cam: this.cam.position.clone(), look: new THREE.Vector3(0, ty, 0) }, orb)');
  });
  it('돌린 뒤 로봇이 돌아도 땅에서 본 시점 각도는 그대로(heldAz) · 로봇 자리만 따라감', () => {
    // 현장은 -rot 로 돌고 카메라는 로봇 틀에 붙어 있음 → 땅에서 본 카메라 둘레 각 = 로봇 틀 각 + rot. 붙잡으면 az + heldAz 로 rot 몫이 지워짐
    for (const [rot0, rot] of [[0, 0.7], [1.2, -2.1], [3, 3.4]]) {
      const az = 0.5, world0 = az + rot0, world = az + heldAz(rot, rot0) + rot;
      expect(Math.abs(world - world0)).toBeLessThan(1e-12);
    }
    expect(tilesrc).toContain('if (look.hold && p) { if (v.rot0 == null) v.rot0 = p.rot;');
    expect(tilesrc).toContain('look.bake?.(d)');   // 풀 때 쌓인 몫을 사람 몫에 옮겨 컷 없이 날아옴
  });
  it('orbitBack 은 컷 없이 몇 틀에 걸쳐 ORBIT0 로', () => {
    let u = { az: 1.2, el: 0.2, zoom: 1 }, n = 0;
    const first = orbitBack(u, 1 / 60);
    expect(first.az).toBeLessThan(1.2); expect(first.az).toBeGreaterThan(0.6);   // 첫 틀은 조금만
    while (u !== ORBIT0 && n < 600) { u = orbitBack(u, 1 / 60) as typeof u; n++; }
    expect(u).toBe(ORBIT0); expect(n).toBeGreaterThan(5);
    const b = { cam: new THREE.Vector3(0, 0.55, -2), look: new THREE.Vector3(0, 0.3, 0) };
    expect(orbitCam(b, ORBIT0).cam.distanceTo(b.cam)).toBeLessThan(1e-9);
  });
});

describe('11 · GUARD 3 임무 단추 묶음 위 말하기', () => {
  it('2 · 3 개 규칙은 .vgos.resume 규칙과 같은 무게(.vgos[..]) · 뒤에 와서 이김(촬영에서 -238 로 겹친 것 · W95)', () => {
    const at = (sel: string) => flat.indexOf(sel);
    const one = at('.u4 .right:not([data-u4-zoom]):has(.vgo.resume) .ctl .talk{'), three = at('.u4 .right:not([data-u4-zoom]):has(.vgos[data-u4-vgos-n="3"]) .ctl .talk{');
    expect(one).toBeGreaterThan(0); expect(three).toBeGreaterThan(one);
  });
});

describe('10 · GUARD 7 큰 보기 카드 · 표', () => {
  it('카드와 표 같은 폭 · 카드 머리 임무 이름 오른쪽 끝', () => {
    expect(flat).toContain('.u4 .right[data-u4-zoom] .zleft{width:340px}');
    expect(flat).toContain('.u4 .zcard .zc-run{margin-left:auto;text-align:right}');
  });
});

describe('GUARD cc2e06e9 · mai 20:04 6 정지 잠금 칩', () => {
  it('풀기 단추는 조종 시작과 같은 처리기(받기 · 풀기 확인 창 · 막혔으면 까닭) · Space 처리기 더하지 않음', () => {
    expect(u4src).toContain('onClick={driveClick} data-u4-lock-free');
    expect(u4src).toContain('onClick={driveClick}>');
    expect(u4src.match(/onClick=\{driveClick\}/g)!.length).toBe(2);
  });
});
