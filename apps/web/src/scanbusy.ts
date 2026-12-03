// 지도 스캔 화면에서 고른 로봇(팀장 12/03 22:30 그림 252~254 「고른 로봇은 관제 · 로봇 화면 상태 오른쪽 배지에 지도 스캔 중」).
// 이 창(브라우저 탭) 안의 표만 · 서버에 칸이 없어 다른 PC 화면에는 아직 보이지 않는다. 스캔 화면이 고를 때 넣고 떠날 때 뺀다.
const on = new Set<string>();
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
export const scanBusy = {
  has: (id: string) => on.has(id),
  set: (id: string, v: boolean) => { if (v === on.has(id)) return; if (v) on.add(id); else on.delete(id); tell(); },
  sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
};
/** 배지 글(관제 타일 · 로봇 탭 줄 · 상태 낱말이 같은 글) */
export const SCAN_BADGE = '지도 스캔 중';
