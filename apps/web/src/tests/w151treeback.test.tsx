// 지도 탭 장소 목록 오류 칸(W151 · run7 남는 점 5): 서버가 끊긴 동안 연 「장소 목록을 받지 못했습니다」 칸이 서버가 돌아오면
// 「다시 시도」 를 누르지 않아도 한 번 다시 받아 풀린다. 복귀 알림 = 실시간 연결이 끊김 뒤 다시 열림(rt · W142 nudge 길). 복귀 한 번에 요청 한 번.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rt } from '../rt';
import { useTree } from '../screens/mapbase';
import { FakeWS } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let up = false, sites = 0, root: Root, box: HTMLDivElement;
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); };
function Probe() { const t = useTree(); return <p data-err={t.err ? 'y' : 'n'} data-tree={t.tree ? 'y' : 'n'} />; }
const p = () => box.querySelector('p')!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  up = false; sites = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/sites')) sites++;
    if (!up) throw new TypeError('Failed to fetch');   // 서버가 내려가 있음
    return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  box = document.createElement('div'); document.body.append(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); rt.disconnect(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('장소 목록 오류 칸은 서버 복귀 때 한 번 다시 받음(W151)', () => {
  it('끊긴 동안 실패 → 실시간 다시 열림 → /sites 한 번 더 · 오류 풀림 · 다음 열림엔 더 받지 않음', async () => {
    rt.connect([]); FakeWS.last.open(); await flush();
    act(() => FakeWS.last.drop(1006)); await flush();
    expect(rt.link().at).toBe('lost');
    act(() => { root = createRoot(box); root.render(<Probe />); });
    await flush();
    expect(sites).toBe(1);
    expect(p().dataset.err).toBe('y');   // 「장소 목록을 받지 못했습니다」 칸

    up = true;
    vi.advanceTimersByTime(1000); await flush();   // 늘어나는 간격 첫 시도(1 s) = 소켓을 새로 엶
    act(() => FakeWS.last.open()); await flush();
    expect(rt.link().at).toBe('open');
    expect(sites).toBe(2);   // 복귀 한 번에 한 번
    expect(p().dataset.err).toBe('n');
    expect(p().dataset.tree).toBe('y');

    vi.advanceTimersByTime(5000); await flush();
    expect(sites).toBe(2);   // 열린 채로는 더 받지 않음
    act(() => FakeWS.last.drop(1006)); await flush();
    vi.advanceTimersByTime(1000); await flush();
    act(() => FakeWS.last.open()); await flush();
    expect(sites).toBe(2);   // 오류가 없으면 다시 열려도 받지 않음
  });

  it('복귀 때 다시 받기도 실패하면 오류 칸 그대로 · 열림 한 번에 요청 한 번', async () => {
    rt.connect([]); FakeWS.last.open(); await flush();
    act(() => FakeWS.last.drop(1006)); await flush();
    act(() => { root = createRoot(box); root.render(<Probe />); });
    await flush();
    vi.advanceTimersByTime(1000); await flush();
    act(() => FakeWS.last.open()); await flush();   // 소켓은 열렸지만 REST 는 아직 실패
    expect(sites).toBe(2);
    expect(p().dataset.err).toBe('y');
    vi.advanceTimersByTime(10_000); await flush();
    expect(sites).toBe(2);   // 저절로 되풀이하지 않음(「다시 시도」 또는 다음 복귀)
  });
});

describe('장소 목록이 서버 바쁨(503)이면 저절로 다시 받아 오류 칸이 풀림(납품 25 · P10 · P66)', () => {
  it('실시간은 열린 채 /sites 503 → 2 s 뒤 다시 받기 → 성공하면 오류 칸 없음', async () => {
    let busy = true;
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).endsWith('/sites')) sites++;
      return busy ? new Response(JSON.stringify({ code: 'SERVER_BUSY', message: '잠시 뒤 다시 시도하세요.' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    rt.connect([]); FakeWS.last.open(); await flush();
    act(() => { root = createRoot(box); root.render(<Probe />); });
    await flush();
    expect(sites).toBe(1);
    expect(p().dataset.err).toBe('y');
    vi.advanceTimersByTime(2000); await flush();
    expect(sites).toBe(2);   // 아직 바쁨 · 오류 칸 그대로
    expect(p().dataset.err).toBe('y');
    busy = false;
    vi.advanceTimersByTime(4000); await flush();
    expect(sites).toBe(3);
    expect(p().dataset.err).toBe('n');
    expect(p().dataset.tree).toBe('y');
    vi.advanceTimersByTime(60_000); await flush();
    expect(sites).toBe(3);   // 받은 뒤엔 더 받지 않음
  });

  it('503 이 계속되면 다섯 번까지만 다시 받음(그 뒤 「다시 시도」)', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).endsWith('/sites')) sites++;
      return new Response(JSON.stringify({ code: 'SERVER_BUSY', message: 'x' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    });
    rt.connect([]); FakeWS.last.open(); await flush();
    act(() => { root = createRoot(box); root.render(<Probe />); });
    for (let i = 0; i < 12; i++) { vi.advanceTimersByTime(30_000); await flush(); }
    expect(sites).toBe(6);
    expect(p().dataset.err).toBe('y');
  });
});
