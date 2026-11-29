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
  it('화면이 다른 탭을 기다리는 중에 난 미리 받기의 조각 실패 = 새로 고치지 않음(실패한 그 받기로 나눔)', async () => {
    const L = await fresh(), C = await import('../chunkreload'), err = new TypeError('Failed to fetch dynamically imported module: /assets/b.js');
    sessionStorage.removeItem(C.RELOAD_KEY);
    const slow = L.later(() => new Promise<never>(() => {}), ['map']);
    L.later(() => { C.onChunkFail(Object.assign(new Event('vite:preloadError'), { payload: err })); return Promise.reject(err); }, ['history']);
    try { slow({}); } catch { /* 화면이 기다림 */ }
    L.wantTab('history'); await flush(); await new Promise((r) => setTimeout(r, 5));
    expect(sessionStorage.getItem(C.RELOAD_KEY)).toBeNull();
  });
  it('화면이 기다리던 받기의 조각 실패 = 새로 고침 · 그동안 기다림(오류 안 던짐)', async () => {
    const L = await fresh(), C = await import('../chunkreload'), err = new TypeError('Failed to fetch dynamically imported module: /assets/a.js');
    sessionStorage.removeItem(C.RELOAD_KEY);
    const err0 = vi.spyOn(console, 'error').mockImplementation(() => {});   // jsdom 은 새로 고침을 못 함(알림만)
    const P = L.later(() => { C.onChunkFail(Object.assign(new Event('vite:preloadError'), { payload: err })); return Promise.reject(err); });
    try { P({}); } catch { /* 받는 중 */ }
    await flush();
    expect(sessionStorage.getItem(C.RELOAD_KEY)).not.toBeNull();
    let t: unknown; try { P({}); } catch (x) { t = x; }
    expect(t).toBeInstanceOf(Promise);
    err0.mockRestore();
  });
  it('미리 받기의 맵시(css) 실패는 남김: 탭을 열면 맵시 없는 화면 대신 새로 고침(못 하면 오류)', async () => {
    const L = await fresh(), C = await import('../chunkreload'), err = new Error('Unable to preload CSS for /assets/maps.css');
    const load = vi.fn(() => { C.onChunkFail(Object.assign(new Event('vite:preloadError'), { payload: err })); return Promise.reject(err); });
    const P = L.later(load, ['map']);
    sessionStorage.setItem(C.RELOAD_KEY, String(Date.now()));   // 방금 새로 고침 = 고리 막기로 못 고침 → 오류(Guard)
    await L.preloadLater(); await flush();
    expect(() => P({})).toThrow('Unable to preload CSS');
    expect(() => P({})).toThrow('Unable to preload CSS');   // 다시 받아 맵시 없이 성공하지 않음
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('미리 받기 실패는 남기지 않음: 탭을 열면 오류 대신 새로 받기', async () => {
    const L = await fresh(), load = vi.fn().mockRejectedValueOnce(new Error('net')).mockReturnValue(new Promise<never>(() => {}));
    const P = L.later(load, ['map']);
    await L.preloadLater(); await flush();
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
