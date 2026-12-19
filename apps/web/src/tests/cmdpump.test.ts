// 조종 cmd 워커 펌프(조정 19:38): 주 스레드가 멈춰도 50 ms 로 보냄 · 300 ms 넘게 새 값이 없으면 0 · 다시 오면 이어 감 · 1 s 넘으면 그침
import { describe, expect, it } from 'vitest';
import { CmdPump, DEADMAN_MS, IDLE_MS, MAX_PER_S, MIN_GAP_MS, PUMP_MS, type CmdFrame } from '../cmdpump';

// later = 워커의 setTimeout 흉내: go 가 시각을 넘기면 그 사이 때가 된 것을 차례로 부름
const make = () => {
  let t = 0; const out: (CmdFrame & { at: number })[] = [], due: { at: number; f: () => void }[] = [];
  const p = new CmdPump((f) => { out.push({ ...f, at: t }); return true; }, () => t, (f, ms) => { due.push({ at: t + ms, f }); });
  const go = (ms: number) => { const end = t + ms; for (;;) { due.sort((a, b) => a.at - b.at); const d = due[0]; if (!d || d.at > end) break; due.shift(); t = d.at; d.f(); } t = end; };
  return { p, out, go, get t() { return t; } };
};
const moving = (f: CmdFrame) => f.axes.some((v) => v !== 0);

describe('CmdPump', () => {
  it('바뀐 값은 바로 한 번 · 그 뒤 50 ms 마다 같은 값 · seq 는 늘 오름 · id 겹침 없음', () => {
    const k = make();
    k.p.set('r1', 'L1', [0, 0.1, 0]);
    expect(k.out).toHaveLength(1);
    for (let i = 0; i < 20; i++) { k.go(PUMP_MS); k.p.set('r1', 'L1', [0, 0.1, 0]); k.p.tick(); }   // 주 스레드도 50 ms 마다 같은 값
    expect(k.out).toHaveLength(21);   // 같은 값 set 은 보내지 않음 · 틱만
    expect(k.out.every((f) => f.axes.join() === '0,0.1,0' && f.lease_id === 'L1' && f.robot === 'r1' && f.t === 'cmd')).toBe(true);
    expect(k.out.every((f, i) => !i || f.seq > k.out[i - 1].seq)).toBe(true);
    expect(new Set(k.out.map((f) => f.id)).size).toBe(k.out.length);
    k.p.set('r1', 'L1', [0, 0, 0]);   // 뗌 = 바로 0
    expect(k.out[k.out.length - 1].axes).toEqual([0, 0, 0]);
  });
  it('주 스레드가 멈춤(새 값 없음): 펌프는 50 ms 마다 계속 · 300 ms 를 넘으면 0 · 다시 오면 그 값으로 이어 감', () => {
    const k = make();
    k.p.set('r1', 'L1', [1.5, 0, 0]);
    const n0 = k.out.length;
    for (let i = 0; i < 12; i++) { k.go(PUMP_MS); k.p.tick(); }   // 600 ms 동안 주 스레드 없음
    const stall = k.out.slice(n0);
    expect(stall).toHaveLength(12);   // 간격은 그대로 50 ms
    expect(stall.filter((f) => f.at <= DEADMAN_MS).every((f) => f.axes[0] === 1.5)).toBe(true);
    expect(stall.filter((f) => f.at > DEADMAN_MS).every((f) => f.axes.every((v) => v === 0))).toBe(true);
    expect(stall.some((f) => f.at > DEADMAN_MS)).toBe(true);
    k.p.set('r1', 'L1', [1.5, 0, 0]); k.go(PUMP_MS); k.p.tick();   // 다시 옴
    expect(k.out[k.out.length - 1].axes).toEqual([1.5, 0, 0]);
  });
  it('[조정 21:37] 워커가 멈췄다 풀린 늦은 타이머(한도 기다림)도 0 을 끼우지 않음 · 다음 틱은 쌓인 값을 그대로', () => {
    let t = 0; const out: CmdFrame[] = [], due: (() => void)[] = [];
    const p = new CmdPump((f) => { out.push(f); return true; }, () => t, (f) => { due.push(f); });
    p.set('r1', 'L1', [1.5, 0, 0]);
    p.set('r1', 'L1', [1.5, 0, 2.5]);   // MIN_GAP_MS 안에 바뀜 → 한도 기다림 타이머
    expect(due).toHaveLength(1);
    const n = out.length;
    t += 700; due.shift()!();   // 워커 700 ms 멈춤 → 풀린 순간 늦은 타이머가 틱 · 쌓인 글보다 먼저
    expect(out.slice(n)).toHaveLength(0);   // 0 을 내지 않음
    p.set('r1', 'L1', [1.5, 0, 2.5]); p.tick();   // 쌓인 주 스레드 값 · 풀린 첫 틱은 보내지 않음
    expect(out.slice(n)).toHaveLength(0);
    t += PUMP_MS; p.set('r1', 'L1', [1.5, 0, 2.5]); p.tick();   // 다음 틱 = 누른 값
    expect(out.slice(n).map((f) => f.axes.join())).toEqual(['1.5,0,2.5']);
  });
  it('IDLE_MS 넘게 안 오면 그 로봇은 그침 · end 는 바로 그침 · 로봇마다 따로', () => {
    const k = make();
    k.p.set('r1', 'L1', [0, 0, 0.5]); k.p.set('r2', 'L2', [0, 0, 0]);
    for (let i = 0; i * PUMP_MS <= IDLE_MS + 100; i++) { k.go(PUMP_MS); k.p.set('r2', 'L2', [0, 0, 0]); k.p.tick(); }
    const after = k.out.filter((f) => f.at > IDLE_MS + PUMP_MS);
    expect(after.some((f) => f.robot === 'r1')).toBe(false);
    expect(after.some((f) => f.robot === 'r2')).toBe(true);
    k.p.end('r2'); const n = k.out.length; k.go(PUMP_MS); k.p.tick();
    expect(k.out).toHaveLength(n);
  });
  it('lease 가 바뀌면 바로 새 lease 로', () => {
    const k = make();
    k.p.set('r1', 'L1', [0, 0, 0]); k.p.set('r1', 'L2', [0, 0, 0]);
    expect(k.out.map((f) => f.lease_id)).toEqual(['L1', 'L2']);
  });
  // 서버 leases.py: 25/s · 터짐 3(토큰) · 0 은 늘 통과. 「바뀌면 바로」 + 50 ms 틱이 겹쳐 받는 쪽에서 몰리면 움직임 cmd 가 429 로 버려짐(K-06 20:21 실측 11 번)
  it('움직임 cmd 는 로봇마다 45 ms 넘게 띄움 · 10 ms 안에 값이 5 번 바뀌어도 120 ms 안 움직임 cmd 3 개 이하 · 마지막 값이 다음 허용 때 나감', () => {
    const k = make();
    k.p.set('r1', 'L1', [0.2, 0, 0]);
    for (const v of [0.4, 0.6, 0.8, 1.0, 1.2]) { k.go(2); k.p.set('r1', 'L1', [v, 0, 0]); }
    for (let i = 0; i < 2; i++) { k.go(PUMP_MS); k.p.set('r1', 'L1', [1.2, 0, 0]); k.p.tick(); }
    const m = k.out.filter((f) => moving(f) && f.at <= 120);
    expect(m.length).toBeLessThanOrEqual(3);
    expect(m.every((f, i) => !i || f.at - m[i - 1].at >= MIN_GAP_MS)).toBe(true);
    expect(m[1]?.axes[0]).toBe(1.2);   // 사이 값은 버리고 가장 새 값
    expect(m[1]!.at).toBe(MIN_GAP_MS);   // 다음 허용 때 바로(틱을 기다리지 않음)
  });
  it('0 은 제한 없이 바로(뗌 · 300 ms 0) · 움직임은 1 초에 20 개 이하', () => {
    const k = make();
    k.p.set('r1', 'L1', [1.5, 0, 0]); k.go(5); k.p.set('r1', 'L1', [0, 0, 0]);
    expect(k.out.map((f) => [f.at, moving(f)])).toEqual([[0, true], [5, false]]);   // 5 ms 뒤 0 도 바로
    for (let i = 0; i < 80; i++) { k.go(12); k.p.set('r1', 'L1', [i % 2 ? 1.5 : 1.4, 0, 0]); k.p.tick(); }   // 12 ms 마다 바뀌는 값 · 틱
    const m = k.out.filter(moving);
    for (const f of m) expect(m.filter((g) => g.at > f.at - 1000 && g.at <= f.at).length).toBeLessThanOrEqual(MAX_PER_S);
    expect(m.every((f, i) => !i || f.at - m[i - 1].at >= MIN_GAP_MS)).toBe(true);
  });
  // 조정 20:55 · app-lx r2: 웹은 44.86 ms 아래로 보낸 적이 없는데 429 가 10 번. 받는 쪽(망 · 서버 이벤트 고리)에서 몰림 → 20/s 는 25/s · 터짐 3 에 여유가 없음
  // 서버 통(leases.py heartbeat) 흉내: 보낸 시각에 ±20 ms 받는 흔들림을 얹어도 움직임 cmd 거절 0
  it('서버 통 25/s · 터짐 3 · 받는 시각 ±20 ms 흔들림: 30 초 누름(값이 자주 바뀜 · 뗌 · 다시 누름)에도 움직임 거절 0', () => {
    expect([PUMP_MS, MIN_GAP_MS, MAX_PER_S]).toEqual([66, 60, 16]);
    const k = make();
    let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let t = 0; t < 30000; t += 10) {   // 주 스레드 50 ms 마다 값 · 가끔 바뀜 · 가끔 뗌(0)
      if (t % 50 === 0) { const phase = Math.floor(t / 700) % 4; k.p.set('r1', 'L1', phase === 3 ? [0, 0, 0] : [phase === 0 ? 1.5 : 1.2 + (t % 200) / 1000, 0, 0]); }
      if (t % PUMP_MS < 10) k.p.tick();
      k.go(10);
    }
    const rx = k.out.map((f) => ({ at: f.at + (rnd() * 40 - 20), zero: f.axes.every((v) => v === 0) })).sort((a, b) => a.at - b.at);
    let tok = 3, last = rx[0].at, rej = 0;
    for (const f of rx) { tok = Math.min(3, tok + Math.max(0, f.at - last) * 25 / 1000); last = f.at; if (tok < 1 && !f.zero) { rej++; continue; } tok = Math.max(0, tok - 1); }
    expect(rej).toBe(0);
    expect(k.out.filter((f) => f.axes.some((v) => v !== 0)).length).toBeGreaterThan(300);   // 실제로 보냄
  });
  it('T7: 0 바로 뒤 움직임은 MIN_GAP_MS 를 기다림(서버는 0 에도 토큰을 씀)', () => {
    const k = make();
    k.p.set('r1', 'L1', [1.5, 0, 0]); k.go(5); k.p.set('r1', 'L1', [0, 0, 0]); k.go(5); k.p.set('r1', 'L1', [1.5, 0, 0]);
    expect(k.out.map((f) => [f.at, f.axes[0]])).toEqual([[0, 1.5], [5, 0]]);
    k.go(MIN_GAP_MS);
    const m = k.out.filter((f) => f.axes[0] === 1.5);
    expect(m[1]?.at).toBe(5 + MIN_GAP_MS);
  });
  it('deadman 여유: 300 ms 안에 펌프 cmd 4 개 넘게', () => { expect(Math.floor(DEADMAN_MS / PUMP_MS)).toBeGreaterThanOrEqual(4); expect(DEADMAN_MS / PUMP_MS).toBeGreaterThan(4); });
});
