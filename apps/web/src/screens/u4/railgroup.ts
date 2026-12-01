// 로봇 탭 왼쪽 목록 상태 묶음(팀장 11-29 05:24 D1): 「로봇 9」 전체 수 · 임무 중 · 충전 중 · 점검 중 · 대기 · 연결 끊김.
// 묶음은 관제 타일 배지(proto/u5 tileBadge)와 같은 판정에서 나온다. 셋 어디에도 들지 않는 로봇(대기 · 연결 전 · 끊김 · 잠금 · 넘어짐 · 상태 모름)은 넷째 묶음에 남아 사라지지 않는다
import type { Badge } from '../../proto/u5';

export type RailGroup = 'run' | 'charge' | 'maint' | 'idle';
export type RailPick = RailGroup | 'all';
export const RAIL_GROUPS: readonly RailGroup[] = ['run', 'charge', 'maint', 'idle'];
/** 위쪽 골라 보기 칩 글 */
export const RAIL_CHIP: Record<RailPick, string> = { all: '전체', run: '임무', charge: '충전', maint: '점검', idle: '대기' };
/** 묶음 머리 글 */
export const RAIL_HEAD: Record<RailGroup, string> = { run: '임무 중', charge: '충전 중', maint: '점검 중', idle: '대기' };
/** 대기 묶음 안 끊긴 로봇 수 머리(W181 · 있을 때만 「대기 N · 연결 끊김 M」) */
export const RAIL_CUT = '연결 끊김';

/** 배지 하나 → 묶음. 임무(시뮬 중 · 멈춤 · 조종 중 포함) · 충전(배터리 교체 포함) · 점검, 그 밖은 모두 대기 */
export function railGroup(b: Badge | null): RailGroup {
  switch (b?.key) {
    case 'run': case 'simrun': case 'paused': case 'driving': return 'run';
    case 'charging': case 'swap': return 'charge';
    case 'maint': return 'maint';
    default: return 'idle';
  }
}

/** 순서를 지킨 채 묶음별로 나눔(빈 묶음도 키는 있음) */
export function railBuckets<T>(rows: readonly T[], g: (x: T) => RailGroup): Record<RailGroup, T[]> {
  const out: Record<RailGroup, T[]> = { run: [], charge: [], maint: [], idle: [] };
  for (const x of rows) out[g(x)].push(x);
  return out;
}
