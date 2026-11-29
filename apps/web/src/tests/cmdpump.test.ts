// 조종 cmd 워커 펌프(조정 19:38): 주 스레드가 멈춰도 50 ms 로 보냄 · 300 ms 넘게 새 값이 없으면 0 · 다시 오면 이어 감 · 1 s 넘으면 그침
import { describe, expect, it } from 'vitest';
import { CmdPump, DEADMAN_MS, IDLE_MS, PUMP_MS, type CmdFrame } from '../cmdpump';

const make = () => { let t = 0; const out: (CmdFrame & { at: number })[] = []; const p = new CmdPump((f) => { out.push({ ...f, at: t }); return true; }, () => t); return { p, out, go: (ms: number) => { t += ms; }, get t() { return t; } }; };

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
});
