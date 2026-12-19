// 검토 stage 3 (1 · 3): 워커 없는 주 스레드 펌프 길(워커 실패 · onerror 뒤). 60 ms 한도로 미뤄 둔 움직임이
// ① STOP 뒤에 나가지 않음(rt.stop 의 mainPump.end) · ② 다시 연결한 새 소켓으로 나가지 않음(옛 펌프를 끝내고 새 펌프)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rt } from '../rt';
import { FakeWS, lease, state, type Msg } from './fakeWs';

const ID = 'r-p';
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); });
afterEach(() => { rt.disconnect(); vi.useRealTimers(); });
const moving = (m: Msg) => m.t === 'cmd' && (m.axes as number[]).some((v) => v !== 0);
function drive() {
  rt.connect([ID]); const w = FakeWS.last, un = rt.watch(ID);
  w.open(); w.recv(state(ID, { latched: false, stop_gen: 1 })); w.recv(lease(ID, { id: 'u-me', name: '나' }, 'L1'));
  return { w, un };
}

describe('[검토 stage 3] 주 스레드 펌프 · 미뤄 둔 움직임', () => {
  it('① 미뤄 둔 움직임은 STOP 프레임 뒤에 나가지 않음', () => {
    const { w, un } = drive();
    rt.cmd(ID, [1, 0]);
    expect(w.sent.filter(moving)).toHaveLength(1);   // 첫 누름은 바로
    vi.advanceTimersByTime(10); rt.cmd(ID, [0.5, 0]);   // 60 ms 안 → 미룸
    expect(w.sent.filter(moving)).toHaveLength(1);
    rt.stop(ID);
    const at = w.sent.findIndex((m) => m.t === 'stop');
    expect(at).toBeGreaterThan(-1);
    vi.advanceTimersByTime(200);
    expect(w.sent.slice(at + 1).filter(moving)).toEqual([]);
    un();
  });
  it('③ 다시 연결: 옛 펌프에 미뤄 둔 움직임(옛 lease)이 새 소켓으로 나가지 않음', () => {
    const { w, un } = drive();
    rt.cmd(ID, [1, 0]);
    vi.advanceTimersByTime(10); rt.cmd(ID, [0.5, 0]);   // 미룸
    rt.reconnect();
    const w2 = FakeWS.last;
    expect(w2).not.toBe(w);
    w2.open();
    vi.advanceTimersByTime(200);
    expect(w2.sent.filter(moving)).toEqual([]);
    un();
  });
});
