import type { Dashboard } from '../../contracts/ts';
import type { Robot } from './fake';
// 로봇 목록 순서 공용 규칙 (팀장 11-28 17:34): 긴급 먼저 → 실기 → 데모 → 사용자 시뮬, 같은 칸 안은 받은 순서.
// 관제(타일 · 지도 보기 줄)와 로봇 탭이 같은 함수를 쓴다. 무엇이 긴급인지 · 어느 종류인지는 부르는 쪽이 이미 가진 값으로 넘긴다.

/** 긴급 단계: 위험 · 경고 · 주의(시안이 칸을 빨강 · 주황으로 칠하는 것) · 연결 끊김. null = 긴급 아님 */
export type Urgent = 'crit' | 'bad' | 'warn' | 'lost' | null;
/** 실기 = 실제 로봇(Go2 X 등) · 데모 = 데모 현장 로봇(가용 demo) · 시뮬 = 사용자가 띄운 시뮬 */
export type FleetKind = 'real' | 'demo' | 'sim';

const URGENT: Record<Exclude<Urgent, null>, number> = { crit: 0, bad: 1, warn: 2, lost: 3 };
const KIND: Record<FleetKind, number> = { real: 0, demo: 1, sim: 2 };

/** 데모 표시(가용 demo)와 시뮬 여부로 종류를 정한다. 데모가 시뮬로 돌아도 데모로 센다 */
export const fleetKind = (sim: boolean | undefined, demo: boolean | undefined): FleetKind => (demo ? 'demo' : sim ? 'sim' : 'real');
/** 로봇 종류 한 규칙(실패 목록 38): 목록 요약 demo 또는 가용(RobotAvailability) demo 가 참이면 데모. 모든 화면의 실제 · 시뮬 · 데모 글은 이것으로 */
export const robotKind = (x: { sim?: boolean; demo?: boolean }, availDemo?: boolean): FleetKind => fleetKind(x.sim, x.demo === true || availDemo === true);
export const KIND_NAME: Record<FleetKind, string> = { real: '실제', sim: '시뮬', demo: '데모' };

/** 긴급이 아닐 때의 상태 단계(팀장 11/30 01:15 「상태에 따라서 우선순위」 · 위쪽 칩 순서): 임무 중 → 충전 중 → 점검 중 → 대기 → 연결 전(한 번도 안 붙음) 맨 뒤 */
export type Stage = 'run' | 'charge' | 'maint' | 'idle' | 'pre';
const STAGE: Record<Stage, number> = { run: 0, charge: 1, maint: 2, idle: 3, pre: 4 };
/** 타일 배지 key 로 상태 단계(관제 타일 · 로봇 탭 목록이 같은 배지를 쓴다) */
export const stageOf = (key: string | undefined): Stage =>
  key === 'run' || key === 'simrun' || key === 'paused' || key === 'driving' ? 'run'
    : key === 'charging' || key === 'swap' ? 'charge' : key === 'maint' ? 'maint' : key === 'pre' ? 'pre' : 'idle';

/** 정렬한 새 배열(원본 그대로). 위험 → 경고 → 주의 → 연결 끊김 → 임무 중 → 충전 → 점검 → 대기 → 연결 전, 같은 단계는 실기 → 데모 → 시뮬 → 이름 → 받은 순서 */
export function fleetOrder<T>(list: readonly T[], urgent: (t: T) => Urgent, kind: (t: T) => FleetKind, stage?: (t: T) => Stage, name?: (t: T) => string): T[] {
  return list.map((t, i) => { const u = urgent(t); return { t, i, r: u ? URGENT[u] : 4 + (stage ? STAGE[stage(t)] : 0), k: KIND[kind(t)], n: name ? name(t) : '' }; })
    .sort((a, b) => a.r - b.r || a.k - b.k || a.n.localeCompare(b.n, 'ko', { numeric: true }) || a.i - b.i)
    .map((x) => x.t);
}

// 관제 수 칸 요약(11-29 screens/fleet.tsx 에서 옮김 · 값 그대로)
export function realDash(d: Dashboard | null, all: Robot[]): Dashboard | null {
  const sims = all.filter((x) => x.sim), n = (f: (x: Robot) => boolean) => sims.filter(f).length, less = (v: number, k: number) => Math.max(0, v - k);
  return d && sims.length ? { ...d, robots_total: less(d.robots_total, sims.length), robots_online: less(d.robots_online, n((x) => x.online)),
    robots_running: less(d.robots_running, n((x) => x.online && !!x.mission && x.status !== 'PAUSED')), robots_attention: less(d.robots_attention, n((x) => !!x.attention?.length)),
    operators: d.operators.map((o) => ({ ...o, robot_count: less(o.robot_count, n((x) => x.owner === o.user_id)) })) } : d;
}
