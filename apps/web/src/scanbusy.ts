// 지도 스캔 화면에서 고른 로봇(팀장 12/03 22:30 그림 252~254 「고른 로봇은 관제 · 로봇 화면 상태 오른쪽 배지에 지도 스캔 중」).
// 서버에 칸이 없어 이 PC 안에서만: 스캔 화면이 고른 동안 TTL_MS 마다 localStorage 에 다시 적고(같은 PC 의 다른 창 · 관제 모니터도 storage 이벤트로 봄),
// 떠나거나 다른 로봇을 고르면 지운다. 창이 닫혀 지우지 못해도 TTL_MS × 3 뒤에는 저절로 빠진다. 다른 PC 화면에는 아직 보이지 않는다.
const KEY = 'fh.scanBusy', TTL_MS = 5000;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
const read = (): Record<string, number> => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const write = (v: Record<string, number>) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* 저장 못 함 = 이 창만 */ } };
const mine = new Set<string>();
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === KEY) tell(); });
export const scanBusy = {
  has: (id: string) => mine.has(id) || (read()[id] ?? 0) > Date.now(),
  set: (id: string, v: boolean) => {
    const all = read(), now = Date.now();
    for (const k of Object.keys(all)) if (all[k] <= now) delete all[k];
    if (v) { mine.add(id); all[id] = now + TTL_MS * 3; } else { mine.delete(id); delete all[id]; }
    write(all); tell();
  },
  sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
};
/** 고른 동안 다시 적는 간격 */
export const SCAN_BUSY_BEAT = TTL_MS;
/** 배지 글(관제 타일 · 로봇 탭 줄 · 상태 낱말이 같은 글) */
export const SCAN_BADGE = '지도 스캔 중';
