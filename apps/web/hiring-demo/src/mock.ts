// 모의 어댑터. 방문자 탭 안의 샘플 상태만 다룬다. 네트워크 · 쿠키 · 다른 저장소를 쓰지 않고 탭 저장소(sessionStorage)의 열쇠 하나만 쓴다(시험이 본다).
// 규칙은 운영 앱의 설계를 줄여 옮겼다: 조종권은 한 사람, STOP 은 조종권 없이도 누구나 · 언제나 먼저, 정지 중 이동 입력은 거절.
// 실제 앱에서는 이 판단을 서버 조종권(serverdrive.tsx)과 로봇 안 모드 관리자가 한다. 여기서는 같은 순서를 브라우저 안에서 흉내 낸다.

export const STORE_KEY = 'fh-hiring-demo.v1';
export const TTL_MS = 30 * 60 * 1000;   // 체험 상태는 30 분 뒤 만료

export type RobotState = 'idle' | 'mission' | 'charging' | 'check';
export type MockRobot = { id: string; name: string; battery: number; state: RobotState; mission: string | null; temp: number; warn: string | null; x: number; y: number };

/** 합성 기체 넷. 이름 · 수치 모두 지어낸 샘플이다(실제 기체 · 현장 · 측정값 아님) */
export const FLEET: readonly MockRobot[] = [
  { id: 'A1', name: '모의 A-1', battery: 82, state: 'idle', mission: null, temp: 36, warn: null, x: 0.22, y: 0.30 },
  { id: 'A2', name: '모의 A-2', battery: 41, state: 'mission', mission: '샘플 순찰 · 동쪽 통로', temp: 44, warn: null, x: 0.68, y: 0.42 },
  { id: 'B1', name: '모의 B-1', battery: 17, state: 'charging', mission: null, temp: 33, warn: '배터리 20 % 아래 · 충전 중', x: 0.12, y: 0.78 },
  { id: 'B2', name: '모의 B-2', battery: 64, state: 'check', mission: null, temp: 58, warn: '관절 온도 주의 (샘플 값)', x: 0.52, y: 0.70 },
];

export const STATE_LABEL: Record<RobotState, string> = { idle: '대기', mission: '임무 중', charging: '충전 중', check: '점검' };

export const SLOTS = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00'] as const;
/** 이미 찬 칸(합성): 로봇 id → 칸 시각 → 임무 이름 */
export const BUSY: Record<string, Partial<Record<(typeof SLOTS)[number], string>>> = {
  A1: { '13:00': '샘플 점검 · 서쪽' },
  A2: { '09:00': '샘플 순찰 · 동쪽 통로', '10:00': '샘플 순찰 · 동쪽 통로' },
  B1: { '15:00': '샘플 순찰 · 남쪽' },
  B2: {},
};
export const SAMPLE_MISSION = '샘플 순찰 · 북쪽 계단참';
/** 샘플 임무 지점(지도 비율 좌표). 4 번째 지점 앞 통로에서 모의 A-2 의 순찰 길과 마주친다 */
export const ROUTE = [{ x: 0.10, y: 0.50 }, { x: 0.28, y: 0.40 }, { x: 0.46, y: 0.46 }, { x: 0.62, y: 0.44 }, { x: 0.82, y: 0.30 }, { x: 0.92, y: 0.52 }];
export const MEET_AT = 3;   // ROUTE 의 몇 번째 지점 앞에서 걸리는가(0 부터)

export type Step = 0 | 1 | 2 | 3;
export type Entry = { at: number; kind: string; text: string; snap: Snap };
export type Snap = { selected: string | null; lease: boolean; stopped: boolean; battery: number | null; slot: string | null; rehearsal: Rehearsal['status']; progress: number };
export type Rehearsal = { status: 'none' | 'running' | 'done'; progress: number; stopAt: number | null; reason: string | null };
export type Demo = {
  v: 1; started: number; step: Step; selected: string | null; lease: boolean; stopped: boolean;
  motion: 'still' | 'forward' | 'back' | 'left' | 'right' | 'turn'; reply: { tone: 'ok' | 'bad' | 'info'; text: string } | null;
  sensor: 'depth' | 'lidar' | 'rgb'; slot: string | null; rehearsal: Rehearsal; log: Entry[];
};

export const fresh = (now: number): Demo => ({
  v: 1, started: now, step: 0, selected: null, lease: false, stopped: false, motion: 'still', reply: null,
  sensor: 'depth', slot: null, rehearsal: { status: 'none', progress: 0, stopAt: null, reason: null }, log: [],
});

export const robotOf = (d: Demo) => FLEET.find((r) => r.id === d.selected) ?? null;
/** 선택한 기체의 지금 배터리(합성): 예행 진행에 따라 계산만 한다 */
export const batteryOf = (d: Demo) => { const r = robotOf(d); return r ? Math.max(0, Math.round(r.battery - d.rehearsal.progress * 18)) : null; };
const snap = (d: Demo): Snap => ({ selected: d.selected, lease: d.lease, stopped: d.stopped, battery: batteryOf(d), slot: d.slot, rehearsal: d.rehearsal.status, progress: d.rehearsal.progress });
const log = (d: Demo, now: number, kind: string, text: string): Demo => ({ ...d, log: [...d.log, { at: now - d.started, kind, text, snap: snap(d) }].slice(-40) });

export type Action =
  | { t: 'step'; step: Step } | { t: 'select'; id: string } | { t: 'sensor'; sensor: Demo['sensor'] }
  | { t: 'lease' } | { t: 'release' } | { t: 'move'; dir: Exclude<Demo['motion'], 'still'> } | { t: 'stop' } | { t: 'resume' }
  | { t: 'slot'; slot: string } | { t: 'rehearse' } | { t: 'tick'; progress: number } | { t: 'reset' };

const DIR: Record<Exclude<Demo['motion'], 'still'>, string> = { forward: '앞으로', back: '뒤로', left: '왼쪽', right: '오른쪽', turn: '제자리 돌기' };

/** 상태 전이. 순수 함수: 같은 입력이면 같은 결과, 바깥으로 아무것도 보내지 않는다 */
export function reduce(d: Demo, a: Action, now: number): Demo {
  switch (a.t) {
    case 'step': return { ...d, step: a.step };
    case 'sensor': return { ...d, sensor: a.sensor };
    case 'select': {
      if (!FLEET.some((r) => r.id === a.id)) return d;
      const name = FLEET.find((r) => r.id === a.id)!.name;
      // 다른 기체를 고르면 조종권 · 정지 · 예행은 새로 시작(기체마다 따로)
      return log({ ...d, selected: a.id, lease: false, stopped: false, motion: 'still', reply: null, slot: null, rehearsal: fresh(now).rehearsal }, now, 'select', `${name} 고름`);
    }
    case 'lease':
      if (!d.selected) return { ...d, reply: { tone: 'bad', text: '먼저 관제에서 기체 한 대를 고르세요.' } };
      if (d.lease) return d;
      return log({ ...d, lease: true, reply: { tone: 'ok', text: '조종권을 받았습니다. 이 탭만 이 모의 기체를 움직일 수 있습니다.' } }, now, 'lease', '조종권 받음');
    case 'release':
      if (!d.lease) return d;
      return log({ ...d, lease: false, motion: 'still', reply: { tone: 'info', text: '조종권을 놓았습니다. 이동 입력은 다시 막힙니다.' } }, now, 'release', '조종권 놓음');
    case 'move': {
      if (!d.selected) return { ...d, reply: { tone: 'bad', text: '고른 기체가 없습니다.' } };
      if (d.stopped) return log({ ...d, reply: { tone: 'bad', text: `${DIR[a.dir]} 입력 거절: 정지 중입니다. 정지가 이동보다 먼저입니다. 「정지 풀기」 뒤에 다시 움직입니다.` } }, now, 'reject', `${DIR[a.dir]} 거절 · 정지 중`);
      if (!d.lease) return log({ ...d, reply: { tone: 'bad', text: `${DIR[a.dir]} 입력 거절: 조종권이 없습니다. 조종권은 한 사람만 가집니다.` } }, now, 'reject', `${DIR[a.dir]} 거절 · 조종권 없음`);
      return log({ ...d, motion: a.dir, reply: { tone: 'ok', text: `${DIR[a.dir]} 입력을 받았습니다 (가상 입력 · 기체로 나가지 않음).` } }, now, 'move', `${DIR[a.dir]} 입력`);
    }
    case 'stop':
      // 조종권이 없어도 누구나 누를 수 있고, 이동 중이든 아니든 바로 속도 0
      return log({ ...d, stopped: true, motion: 'still', reply: { tone: 'info', text: '정지: 속도를 0 으로 만들었습니다. 조종권과 상관없이 언제나 먼저 받아들입니다.' } }, now, 'stop', '정지');
    case 'resume':
      if (!d.stopped) return d;
      if (!d.lease) return { ...d, reply: { tone: 'bad', text: '정지를 풀려면 조종권이 있어야 합니다.' } };
      return log({ ...d, stopped: false, reply: { tone: 'ok', text: '정지를 풀었습니다. 다시 이동 입력을 받습니다.' } }, now, 'resume', '정지 풀기');
    case 'slot': {
      if (!d.selected) return { ...d, reply: { tone: 'bad', text: '먼저 기체를 고르세요.' } };
      if (BUSY[d.selected]?.[a.slot as (typeof SLOTS)[number]] || !SLOTS.includes(a.slot as (typeof SLOTS)[number])) return d;
      return log({ ...d, slot: a.slot, rehearsal: fresh(now).rehearsal }, now, 'slot', `${a.slot} 칸에 「${SAMPLE_MISSION}」 넣음`);
    }
    case 'rehearse':
      if (!d.slot || d.rehearsal.status === 'running') return d;
      return log({ ...d, rehearsal: { status: 'running', progress: 0, stopAt: null, reason: null } }, now, 'rehearse', '예행 시작');
    case 'tick': {
      if (d.rehearsal.status !== 'running') return d;
      const meet = MEET_AT / (ROUTE.length - 1);
      if (a.progress >= meet) {
        const r: Rehearsal = { status: 'done', progress: meet, stopAt: MEET_AT, reason: '모의 A-2 의 순찰 길과 같은 통로에서 마주 옵니다 (마주침).' };
        return log({ ...d, rehearsal: r }, now, 'rehearsal-hit', `예행 멈춤 · 지점 ${MEET_AT + 1} 앞 · 마주침`);
      }
      return { ...d, rehearsal: { ...d.rehearsal, progress: Math.max(d.rehearsal.progress, a.progress) } };
    }
    case 'reset': return fresh(now);
  }
}

/** 탭 저장소에서 읽기. 깨졌거나 만료면 새로 시작하고 그 까닭을 돌려준다 */
export function load(store: Pick<Storage, 'getItem'> | null, now: number): { demo: Demo; note: string | null } {
  let raw: string | null = null;
  try { raw = store?.getItem(STORE_KEY) ?? null; } catch { /* 저장소 막힘: 새로 */ }
  if (!raw) return { demo: fresh(now), note: null };
  try {
    const d = JSON.parse(raw) as Demo;
    if (d?.v !== 1 || typeof d.started !== 'number') return { demo: fresh(now), note: null };
    if (now - d.started > TTL_MS || d.started > now) return { demo: fresh(now), note: '체험 시간이 30 분을 넘어 처음 장면으로 돌아왔습니다.' };
    return { demo: d, note: null };
  } catch { return { demo: fresh(now), note: null }; }
}
export function save(store: Pick<Storage, 'setItem'> | null, d: Demo) { try { store?.setItem(STORE_KEY, JSON.stringify(d)); } catch { /* 저장 못 함: 이 화면 안에서만 */ } }
export const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
