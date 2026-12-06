// 관제 화면 state 합치기 (8830 12/06 send_queue_full) 뒤 실제 서버 프레임을 웹에 재생한다 (Codex 11:22 반려 재현).
// 프레임은 apps/server/tests/test_screen_state_coalesce.py[stop_then_unlock] 가 관제 writer 를 0.33 초 막은 채 받은 것
// (FH_SENDQUEUE_FRAMES 로 다시 뽑는다). STOP 잠금 확인을 건너뛰면 해제 뒤에도 「정지 확인 대기」 가 남는다.
// speed-settle 은 test_screen_state_speed.py[stop_then_unlock] (FH_SENDQUEUE2_FRAMES): 잠긴 채 속도 0.20 → 0.00 (Codex 11:45 §2).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ScreenReply, ScreenState } from '../../../contracts/ts';
import { rt, stopLine } from '../rt';
import { FakeWS } from './fakeWs';
import unlockWire from './fixtures/sendqueue-stop-then-unlock.json';
import settleWire from './fixtures/sendqueue-stop-speed-settle.json';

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

it.each([['stop-then-unlock', unlockWire], ['speed-settle', settleWire]])('느린 관제에서 합친 state 도 STOP 잠금 확인을 거쳐 해제 뒤 안내가 사라진다 (%s)', (_name, wire) => {
  const { robot, reply, states } = wire as unknown as { robot: string; reply: ScreenReply; states: ScreenState[] };
  rt.connect([robot]);
  const ws = FakeWS.last;
  ws.auto = msg => msg.t === 'stop' ? { ok: reply.ok, delivered: reply.delivered } : { ok: true };
  ws.open();
  const [first, ...rest] = states;
  ws.recv(first);
  expect(rt.get(robot).state?.stop_gen).toBe(20);
  vi.advanceTimersByTime(10);
  rt.stop(robot);
  vi.advanceTimersByTime(10);
  expect(rt.get(robot).stop?.phase).toBe('sent');
  const labels = rest.map(state => {
    ws.recv(state);
    return stopLine(rt.get(robot))?.text ?? null;
  });
  expect(labels).toContain('로봇 정지 확인 · 잠금·출력 0·수평 속도 0');
  expect(rt.get(robot).state?.latched).toBe(false);
  expect(rt.get(robot).stop).toBeNull();
});
