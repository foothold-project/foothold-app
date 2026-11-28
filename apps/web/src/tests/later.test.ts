import { describe, expect, it, vi } from 'vitest';

// 길별 조각 받기 차례(11-29 빈 칸 측정 뒤): 탭에 마우스를 올리거나 누르면 그 탭 조각을 먼저, 미리 받기는 그것이 끝날 때까지 다음 것을 받지 않음,
// 데이터 절약 · 느린 망은 시간 맞춘 미리 받기 없음. 모듈 상태가 있어 시험마다 새로 읽는다
const fresh = async () => { vi.resetModules(); return import('../later'); };
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('later 받기 차례', () => {
  it('wantTab: 그 탭 조각을 바로 받기 시작 · 미리 받기는 그것이 끝난 뒤에 다음 것', async () => {
    const L = await fresh(), log: string[] = [], g = { a: gate(), b: gate(), c: gate() };
    const mk = (k: 'a' | 'b' | 'c') => () => { log.push(`start ${k}`); return g[k].p.then(() => { log.push(`done ${k}`); return () => null; }); };
    L.later(mk('a'), ['map']); L.later(mk('b'), ['missions']); L.later(mk('c'), ['history']);
    const run = L.preloadLater();
    await flush(); expect(log).toEqual(['start a']);
    L.wantTab('history'); await flush();
    expect(log).toEqual(['start a', 'start c']);       // 누른 탭은 차례를 기다리지 않음
    g.a.open(); await flush();
    expect(log).toEqual(['start a', 'start c', 'done a']);   // a 가 끝나도 c 가 끝날 때까지 b 를 시작하지 않음
    g.c.open(); await flush();
    expect(log).toEqual(['start a', 'start c', 'done a', 'done c', 'start b']);
    g.b.open(); await run;
    expect(log.filter((x) => x.startsWith('start'))).toEqual(['start a', 'start c', 'start b']);   // 한 번씩만
  });
  it('watchTabs: 머리줄 탭 span[data-href] · 메뉴 a[href] 에 마우스 올림 · 누름 · 초점 → 그 탭', async () => {
    const L = await fresh(), load = vi.fn(() => new Promise<never>(() => {}));
    L.later(load, ['map']);
    const box = document.createElement('div'); box.innerHTML = '<span data-href="#/map"><b>지도</b></span><a href="#/history">기록</a>'; document.body.append(box);
    const off = L.watchTabs((h) => h.slice(2));
    box.querySelector('a')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(load).not.toHaveBeenCalled();
    box.querySelector('b')!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(load).toHaveBeenCalledTimes(1);
    off(); box.remove();
  });
  it('slowNet: 데이터 절약 · 2g 만(3g 는 미리 받음)', async () => {
    const L = await fresh(), n = (c?: object) => ({ connection: c }) as never;
    expect([n(), n({ effectiveType: '4g' }), n({ effectiveType: '3g' }), n({ effectiveType: 'slow-2g' }), n({ effectiveType: '2g' }), n({ saveData: true, effectiveType: '4g' })].map((x) => L.slowNet(x)))
      .toEqual([false, false, false, true, true, true]);
  });
});

// Codex P1-1(11-29): 미리 받기 실패는 조용히 · 화면이 기다리는 받기만 오류로(Guard 안내)
describe('later 미리 받기 실패', () => {
  it('미리 받기만 도는 동안 preloadingOnly · 화면이 기다리면 아님', async () => {
    const L = await fresh(), a = gate(), b = gate();
    let n = 0;
    const P = L.later(() => (n++ === 0 ? a.p : b.p).then(() => () => null), ['map']);
    expect(L.preloadingOnly()).toBe(false);
    const run = L.preloadLater(); await flush();
    expect(L.preloadingOnly()).toBe(true);
    let thrown: unknown; try { P({}); } catch (x) { thrown = x; }
    expect(thrown).toBeInstanceOf(Promise);   // 화면이 같은 받기에 붙음
    expect(L.preloadingOnly()).toBe(false);
    a.open(); await run; await flush();
    expect(L.preloadingOnly()).toBe(false);
  });
  it('미리 받기 실패는 남기지 않음: 탭을 열면 오류 대신 새로 받기', async () => {
    const L = await fresh(), load = vi.fn().mockRejectedValueOnce(new Error('net')).mockReturnValue(new Promise<never>(() => {}));
    const P = L.later(load, ['map']);
    await L.preloadLater(); await flush();
    expect(L.preloadingOnly()).toBe(false);
    let thrown: unknown; try { P({}); } catch (x) { thrown = x; }
    expect(thrown).toBeInstanceOf(Promise);   // 앞 실패를 던지지 않고 다시 받는 중
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('화면이 기다리던 받기가 실패하면 다음 그림에서 오류(Guard) · 그다음은 다시 받기', async () => {
    const L = await fresh(), load = vi.fn().mockRejectedValueOnce(new Error('net')).mockReturnValue(new Promise<never>(() => {}));
    const P = L.later(load);
    const first = (() => { try { P({}); } catch (x) { return x; } })();
    await (first as Promise<unknown>); await flush();
    expect(() => P({})).toThrow('net');
    const again = (() => { try { P({}); } catch (x) { return x; } })();
    expect(again).toBeInstanceOf(Promise); expect(load).toHaveBeenCalledTimes(2);
  });
});
