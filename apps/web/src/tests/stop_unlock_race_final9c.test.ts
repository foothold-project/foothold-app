// final9c 재현 (Codex LIVE9 막음 1 · verify-go2x-live9.bV1vdB): 늦은 unlock 답이 그 뒤의 새 앱 STOP 을 지우면 안 됨
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rt, stopLine, stopPending } from '../rt';
import { stopText } from '../drive';
import { FakeWS, fail, lease, state } from './fakeWs';

beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.all = [];
  vi.stubGlobal('WebSocket', FakeWS);
});
afterEach(() => {
  rt.disconnect();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function start(robot: string) {
  rt.watch(robot);
  rt.connect([robot]);
  const ws = FakeWS.last;
  ws.open();
  ws.recv(lease(robot, { id: 'me', name: 'Me' }, 'fake-lease'));
  ws.recv(state(robot, { stop_gen: 20, latched: false }));
  rt.stop(robot);
  expect(rt.get(robot).stop?.phase).toBe('sent');
  return ws;
}

it('clears stale STOP after accepted unlock when no newer STOP exists', () => {
  const robot = 'stock-unlock';
  const ws = start(robot);
  const done = vi.fn();
  ws.auto = m => m.t === 'unlock' ? fail('STALE_STOP_GEN') : { ok: true };
  rt.unlock(robot, done);
  expect(rt.get(robot).stop?.phase).toBe('sent');
  ws.auto = () => ({ ok: true });
  rt.unlock(robot, done);
  vi.advanceTimersByTime(10);
  ws.recv(state(robot, { stop_gen: 20, latched: false }));
  const row = { name: robot } as Parameters<typeof stopText>[0];
  console.log('accepted result:', JSON.stringify(stopText(row, rt.get(robot))));
  expect(done).toHaveBeenLastCalledWith(null);
  expect(stopLine(rt.get(robot))).toBeNull();
});

it('late unlock acknowledgment must preserve the newer app STOP', () => {
  const robot = 'stock-race';
  const ws = start(robot);
  ws.recv(state(robot, { stop_gen: 21, latched: true }));
  ws.auto = m => m.t === 'unlock' || m.t === 'stop' ? undefined : { ok: true };
  rt.unlock(robot);
  const unlock = ws.of('unlock')[0]!;
  rt.stop(robot);
  const stop = ws.of('stop')[1]!;
  expect(stop.id).not.toBe(unlock.id);
  const newer = rt.get(robot).stop;
  expect(newer?.phase).toBe('sending');
  expect(stopPending(rt.get(robot))).toBe(true);
  ws.recv({ t: 'reply', id: unlock.id, ok: true });
  ws.recv(state(robot, { stop_gen: 21, latched: false }));
  const afterUnlock = rt.get(robot).stop;
  const pendingAfterUnlock = stopPending(rt.get(robot));
  rt.cmd(robot, [0.4, 0]);
  vi.advanceTimersByTime(60);
  const sentCmds = ws.of('cmd').map(m => m.axes);
  ws.recv({ t: 'reply', id: stop.id, ok: true, delivered: false });
  console.log('race:', JSON.stringify({ afterUnlock: afterUnlock?.phase ?? null, afterStop: rt.get(robot).stop?.phase ?? null, pendingAfterUnlock, sentCmds, line: stopLine(rt.get(robot)) }));
  expect(afterUnlock?.n).toBe(newer?.n);
  expect(pendingAfterUnlock).toBe(true);
  expect(sentCmds).toEqual([[0, 0, 0]]);
  expect(rt.get(robot).stop?.delivered).toBe(false);
  expect(stopLine(rt.get(robot))?.tone).toBe('bad');
});

// Codex VERIFY-STARTLOCK2 막음 2: 새 STOP 의 접수 답 (ok · delivered) 이 옛 unlock 답보다 먼저 와도 지워지지 않는다
it('late unlock acknowledgment after the newer STOP was accepted keeps that STOP', () => {
  const robot = 'accepted-race';
  const ws = start(robot);
  ws.recv(state(robot, { stop_gen: 21, latched: true }));
  ws.auto = m => m.t === 'unlock' || m.t === 'stop' ? undefined : { ok: true };
  rt.unlock(robot);
  const unlock = ws.of('unlock')[0]!;
  rt.stop(robot);
  const stop = ws.of('stop')[1]!;
  ws.recv({ t: 'reply', id: stop.id, ok: true, delivered: true });
  const newer = rt.get(robot).stop;
  expect(newer?.phase).toBe('sent');
  ws.recv({ t: 'reply', id: unlock.id, ok: true });
  ws.recv(state(robot, { stop_gen: 21, latched: false }));
  expect(rt.get(robot).stop?.n).toBe(newer?.n);
  expect(stopPending(rt.get(robot))).toBe(true);
  rt.cmd(robot, [0.4, 0]);
  vi.advanceTimersByTime(60);
  expect(ws.of('cmd').map(m => m.axes).every(a => (a as number[]).every(v => v === 0))).toBe(true);
});
