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

/** 배지 하나 → 묶음. 임무(멈춤 · 조종 중 포함) · 충전(배터리 교체 포함) · 점검, 그 밖은 모두 대기 */
export function railGroup(b: Badge | null): RailGroup {
  switch (b?.key) {
    case 'run': case 'paused': case 'scan': case 'driving': return 'run';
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

// 목록 세 칸(팀장 12/02 15:20 「제일 중요한 것은 실제 임무 동작 중인 로봇을 파악 · 근무조 · 대기조 그룹으로 묶어 펼쳐 볼 수 있게 · 한 화면을 넘어가지 않는다」 · mai 15:38):
// 임무 중(조와 상관없이 · 늘 펼침 · 맨 위) → 근무조(임무 중이 아닌 ON_DUTY) → 대기조(임무 중이 아닌 STANDBY). 조 = 서버 RobotSummary.shift_group(관제 타일 근무조 · 대기조와 같은 뜻).
// 근무조 · 대기조는 한 번에 하나만 펼침. 접혀도 경고 · 주의 · 끊김 로봇과 고른 로봇은 밖에 남김
export type Shift = 'run' | 'duty' | 'rest';
export const SHIFTS: readonly Shift[] = ['run', 'duty', 'rest'];
export const SHIFT_HEAD: Record<Shift, string> = { run: '임무 중', duty: '근무조', rest: '대기조' };
/** 조 값이 없을 때(옛 서버 · 운영에 아직 칸 없음) 근무조 대수 = 관제 크게 한 장(WALL_MAX 8)과 같은 장 나눔 */
export const SHIFT_PAGE = 8;
/** rows = 배열 우선순위 차례(관제 타일 · 로봇 목록 같은 fleetOrder). 한 로봇이라도 조 값이 있으면 그 값(없는 로봇 = 근무조), 아무도 없으면 앞 SHIFT_PAGE 대 = 근무조 */
/** real = 실기. 근무조 · 대기조 안에서는 실기가 맨 앞(mai 15:40 · 조 작업 결정 «Go2 X 근무조 맨 앞»), 장 나눔(앞 SHIFT_PAGE 대)도 실기를 먼저 센다. 그 밖은 rows 차례 그대로 */
export function shiftBuckets<T>(rows: readonly T[], g: (x: T) => RailGroup, group: (x: T) => 'ON_DUTY' | 'STANDBY' | undefined, real: (x: T) => boolean = () => false): Record<Shift, T[]> {
  const out: Record<Shift, T[]> = { run: [], duty: [], rest: [] }, has = rows.some((x) => group(x) != null);
  const line = [...rows.filter(real), ...rows.filter((x) => !real(x))];
  line.forEach((x, i) => out[g(x) === 'run' ? 'run' : (has ? group(x) === 'STANDBY' : i >= SHIFT_PAGE) ? 'rest' : 'duty'].push(x));
  out.run = rows.filter((x) => g(x) === 'run');   // 임무 중은 배열 우선순위 그대로
  return out;
}
/** 관제 1 쪽 8 칸(팀장 12/04 「메인 8 칸 = 근무조(Go2 X 포함) 중 충전 1 · 점검 1 · 지형 시뮬 1 · 나머지 임무, 07 · 19 교대 뒤에도」):
 *  서버가 자리 6 칸을 돌려(duty_autofill 자리 돌림 · shift.seat_holds · take_seat) 근무조는 늘 일하는 6 대다. 교대 자리 넘기기 ·
 *  대신 맡기 사이에 근무조가 한 장(size)을 넘으면 일하는 로봇(busy: 임무 · 충전 · 점검, 실기 · 지형 시뮬은 늘)을 앞 장에,
 *  일 없는 근무조를 뒤로 보낸다. 넘지 않으면 차례 그대로 */
export function dutyFirst<T>(rows: readonly T[], size: number, busy: (x: T) => boolean): T[] {
  return rows.length <= size ? [...rows] : [...rows.filter(busy), ...rows.filter((x) => !busy(x))];
}
/** 조 머리 누름(팀장 12/03 18:33 「대기조 클릭해서 펼쳐지고 다시 누르면 근무조 나오고」): 접힌 조 = 그 조를 펼침 · 이미 펼친 조 = 접고 다른 조(근무조 ↔ 대기조)를 펼침. 다른 조에 로봇이 없으면 그대로 */
export function foldTap(fold: Shift, k: Shift, has: (s: Shift) => boolean): Shift {
  if (fold !== k) return k;
  const other: Shift = k === 'duty' ? 'rest' : 'duty';
  return k !== 'run' && has(other) ? other : k;
}
/** 접힘: 밖에 남길 줄(keep) · 접혀 숨은 줄. 펼침이면 모두 밖 */
export function foldShift<T>(rows: readonly T[], open: boolean, keep: (x: T) => boolean): { show: T[]; hid: T[] } {
  return open ? { show: [...rows], hid: [] } : { show: rows.filter(keep), hid: rows.filter((x) => !keep(x)) };
}
/** 접힌 줄 미리 보기: 앞 셋 이름 · 「외 n」 */
export const foldPeek = (names: readonly string[], max = 3) => (names.length > max ? `${names.slice(0, max).join(' · ')} 외 ${names.length - max}` : names.join(' · '));
/** 화면용 둘로: 이름(translate=no 로 그대로) · 「외 n」(화면 언어로 바뀌게 따로 · Codex 재검증 06:51 「K-02 · K-03 · K-04 외 4」) */
export const foldPeekParts = (names: readonly string[], max = 3): [string, string] => [names.slice(0, max).join(' · '), names.length > max ? ` 외 ${names.length - max}` : ''];
