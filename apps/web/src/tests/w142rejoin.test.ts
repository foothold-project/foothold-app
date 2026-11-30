// 서버가 돌아온 뒤 실시간 다시 잇기(W142 · mai 05:48 가): 끊김 뒤 기다림이 10 s 까지 늘어난 채 REST 가 200 으로 답하면
// 다음 시도(최대 10 s)를 기다리지 않고 0~500 ms 안에 한 번 바로 잇는다. 여러 답이 겹쳐도 한 번, 연결이 열려 있으면 아무 일 없음.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { NUDGE_JITTER_MS, now, rt } from '../rt';
import { FakeWS } from './fakeWs';

let up = false;
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  up = false;
  vi.stubGlobal('fetch', async () => {
    if (!up) throw new TypeError('Failed to fetch');   // 서버가 내려가 있음
    return new Response(JSON.stringify({ id: 'a1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.spyOn(Math, 'random').mockReturnValue(0.999);   // 흩뜨림 가장 긴 쪽(≈ 500 ms)
});
afterEach(() => { rt.disconnect(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** 접속 → 수락 전 끊김 다섯 번(1·2·4·8 s 뒤 다시) → 다음 기다림 10 s 에 닿은 채 끊긴 상태 */
async function lostAtCap() {
  rt.connect([]);
  for (const ms of [1000, 2000, 4000, 8000]) {
    FakeWS.last.drop(1006); await flush();
    expect(rt.link().at).toBe('lost');
    vi.advanceTimersByTime(ms); await flush();
  }
  FakeWS.last.drop(1006); await flush();
  const l = rt.link() as { at: string; retryAt?: number };
  expect(l.at).toBe('lost');
  expect(Math.round((l.retryAt ?? 0) - now())).toBe(10_000);
  return FakeWS.all.length;
}

describe('서버 복귀 뒤 실시간 다시 잇기(W142)', () => {
  it('끊긴 채 10 s 를 기다릴 때 REST 200 → 3 s 안에 소켓 하나를 새로 열고, 열리면 연결됨', async () => {
    const before = await lostAtCap();
    up = true;
    await api.me(); await flush();
    expect(FakeWS.all.length).toBe(before);   // 흩뜨림 동안은 아직 열지 않음
    vi.advanceTimersByTime(NUDGE_JITTER_MS); await flush();
    expect(FakeWS.all.length).toBe(before + 1);
    FakeWS.last.open(); await flush();
    expect(rt.link().at).toBe('open');
    vi.advanceTimersByTime(3000); await flush();
    expect(FakeWS.all.length).toBe(before + 1);   // 옛 10 s 기다림이 또 열지 않음
  });

  it('REST 200 여러 개가 한꺼번에 와도 다시 잇기는 한 번', async () => {
    const before = await lostAtCap();
    up = true;
    await Promise.all([api.me(), api.me(), api.me(), api.me(), api.me()]); await flush();
    vi.advanceTimersByTime(NUDGE_JITTER_MS); await flush();
    await Promise.all([api.me(), api.me()]); await flush();   // 시도 중(소켓 여는 중)에 온 답도 더 열지 않음
    vi.advanceTimersByTime(NUDGE_JITTER_MS); await flush();
    expect(FakeWS.all.length).toBe(before + 1);
    FakeWS.last.open(); await flush();
    expect(rt.link().at).toBe('open');
  });

  it('연결이 열려 있을 때 REST 200 은 다시 잇지 않음', async () => {
    rt.connect([]);
    FakeWS.last.open(); await flush();
    expect(rt.link().at).toBe('open');
    const before = FakeWS.all.length;
    up = true;
    await Promise.all([api.me(), api.me()]); await flush();
    vi.advanceTimersByTime(NUDGE_JITTER_MS * 2); await flush();
    expect(FakeWS.all.length).toBe(before);
    expect(rt.link().at).toBe('open');
  });

  it('다시 이은 시도가 실패하면 다음 열림 전까지 REST 200 으로 또 앞당기지 않음(한 끊김에 한 번)', async () => {
    const before = await lostAtCap();
    up = true;
    await api.me(); await flush();
    vi.advanceTimersByTime(NUDGE_JITTER_MS); await flush();
    expect(FakeWS.all.length).toBe(before + 1);
    FakeWS.last.drop(1006); await flush();   // 서버가 아직 소켓을 받지 못함 → 늘어나는 간격(1 s 부터)
    expect(rt.link().at).toBe('lost');
    await Promise.all([api.me(), api.me()]); await flush();
    vi.advanceTimersByTime(NUDGE_JITTER_MS); await flush();
    expect(FakeWS.all.length).toBe(before + 1);
  });
});
