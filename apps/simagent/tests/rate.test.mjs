// 시뮬 정책 걸음 주기 (D6 policy_hz). 실제로 돈 걸음만 센다 · 모르면 null (0 이 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRate } from '../rate.mjs';

test('두 걸음 전에는 null · 50 Hz 걸음은 50 · 1 s 멈추면 null', () => {
  const r = createRate();
  assert.equal(r.hz(10), null);
  r.add(10);
  assert.equal(r.hz(10), null);
  for (let i = 1; i <= 50; i++) r.add(10 + i * 0.02);
  assert.equal(r.hz(11), 50);
  assert.equal(r.hz(12.01), null, '정책이 멈추면 (엎드림 · 반듯이 서기) 모름');
});

test('2 s 창 밖 걸음은 버린다', () => {
  const r = createRate();
  for (let i = 0; i <= 100; i++) r.add(i * 0.01); // 0 ~ 1 s 100 Hz
  for (let i = 1; i <= 25; i++) r.add(1 + i * 0.04); // 1 ~ 2 s 25 Hz
  assert.equal(r.hz(3.5), null);
  assert.ok(Math.abs(r.hz(2.9) - 25) < 0.6, String(r.hz(2.9)));
});
