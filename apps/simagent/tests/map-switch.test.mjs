// 깊이 끊김 지도 자동 켬/끔 (map-switch.mjs). 실기 실행기 runner_cpp MapSwitch 의 map_switch_test.cpp 를 옮긴 것.
// 시간 단위는 limits 와 같으면 된다: 여기서는 정수 ms (경계 비교가 부동소수에 흔들리지 않게).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MapSwitch, MAP_SWITCH_LIMITS_S } from '../map-switch.mjs';

const MS = { offAfter: 1000, onAfter: 3000, gapHold: 500, countMax: 100 };
function clock(limits = MS) {
  const c = { sw: new MapSwitch(limits), now: 0, last: null, fedAt: 0, fedFrame: null, switches: 0 };
  // 5 ms 틱 · 흐를 때 33 ms 마다 프레임 · policy 면 100 ms 마다 map_off 가 새 프레임으로 깊이 갱신을 끝냄
  c.run = (span, stream, { slow = true, policy = true } = {}) => {
    for (const end = c.now + span; c.now < end;) {
      c.now += 5;
      if (stream && (c.last === null || c.now - c.last >= 33)) c.last = c.now;
      if (policy && c.now - c.fedAt >= 100) {
        c.fedAt = c.now;
        if (c.last !== null && c.last !== c.fedFrame && c.now - c.last <= 100) { c.sw.fed(); c.fedFrame = c.last; }
      }
      if (c.sw.update(c.now, c.last, slow)) c.switches++;
    }
  };
  return c;
}

test('실기와 같은 숫자: 끔 1 s · 켬 3 s · 틈 0.5 s · 한 깊이 틱 0.1 s · 느림 0.2 m/s · 0.3 rad/s', () => {
  assert.deepEqual(MAP_SWITCH_LIMITS_S, { offAfter: 1, onAfter: 3, gapHold: .5, countMax: .1, slowSpeed: .2, slowTurn: .3 });
});

test('off 로 시작 · 3 s 깨끗한 깊이 뒤 on · 1 s 안 끊김은 on 유지 · 1 s 넘으면 off · 빠르면 다시 켜지지 않음', () => {
  const c = clock(); c.sw.restart(c.now);
  assert.equal(c.sw.mode, 'off');
  c.run(2900, true); assert.equal(c.sw.mode, 'off');
  c.run(200, true); assert.equal(c.sw.mode, 'reconstruction'); assert.equal(c.switches, 1);
  c.run(900, false); assert.equal(c.sw.mode, 'reconstruction');
  c.run(200, false); assert.equal(c.sw.mode, 'off'); assert.equal(c.switches, 2);
  assert.ok(c.sw.gapS(c.now) > 1000);
  c.run(5000, true, { slow: false }); assert.equal(c.sw.mode, 'off');
  c.run(100, true); assert.equal(c.sw.mode, 'reconstruction');
});

test('세션 전 흐름은 세지 않음 · 0.3 s 틈은 멈춤 · 0.6 s 틈은 0 으로', () => {
  let c = clock(); c.run(10000, true); c.sw.restart(c.now);
  c.run(2900, true); assert.equal(c.sw.mode, 'off');
  c.run(200, true); assert.equal(c.sw.mode, 'reconstruction');
  c = clock(); c.sw.restart(c.now);
  for (let i = 0; i < 10; i++) { c.run(300, true); c.run(300, false); assert.equal(c.sw.mode, 'off'); }
  const paused = c.sw.filledS(); assert.ok(paused > 2500 && paused < 3000, `${paused}`);
  c = clock(); c.sw.restart(c.now);
  c.run(2000, true); c.run(600, false); assert.equal(c.sw.filledS(), 0);
  c.run(2900, true); assert.equal(c.sw.mode, 'off');
  c.run(200, true); assert.equal(c.sw.mode, 'reconstruction');
  c.run(600, false); assert.equal(c.sw.mode, 'reconstruction');
  c.run(10, true); c.run(1200, false); assert.equal(c.sw.mode, 'off');
});

test('map_off 가 끝낸 깊이 갱신만 셈 · 채운 뒤 카메라가 멈췄으면 깊이가 다시 올 때까지 off', () => {
  let c = clock(); c.sw.restart(c.now);
  c.run(5000, true, { policy: false }); assert.equal(c.sw.mode, 'off'); assert.equal(c.sw.filledS(), 0);
  c.run(2900, true); assert.equal(c.sw.mode, 'off');
  c.run(300, true); assert.equal(c.sw.mode, 'reconstruction');
  c = clock(); c.sw.restart(c.now);
  c.run(4000, true, { slow: false }); assert.ok(c.sw.filledS() > 3000);
  c.run(150, false, { slow: false }); c.run(250, false); assert.equal(c.sw.mode, 'off');
  c.run(40, true); assert.equal(c.sw.mode, 'reconstruction');
});
