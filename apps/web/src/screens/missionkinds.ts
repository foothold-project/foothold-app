import type { Mission, ScenarioWaypoint } from '../../../contracts/ts';

/** 임무 지도에서 고르는 할 일. 기존 센서 기록은 단계 표시에서 읽는다. */
export const KINDS = [
  { k: 'MOVE', label: '여기로 가기' },
  { k: 'WAIT', label: '기다리기' },
  { k: 'GAUGE_READ', label: '게이지 사진' },
  { k: 'PHOTO', label: '사진' },
  { k: 'OPERATOR_CONFIRM', label: '운영자 확인' },
  // 가스 측정(팀장 12/02 14:52 「'상위' 로 체크 · 데이터는 가상으로 실제처럼」 · 서버 GAS_MEASURE 6a3c4fd43): 센서 없이 실행기가 장소별 가상 값
  { k: 'GAS_MEASURE', label: '가스 측정' },
] as const;

/** 상위 장비 할 일(장비 등급 UPPER · 12/02 14:52): 이름 옆 「상위」 표지 */
export const UPPER_KINDS: readonly Kind[] = ['GAS_MEASURE'];
export const UPPER_TAG = '상위';
export const isUpper = (k: Kind) => UPPER_KINDS.includes(k);

// 걷기 모드 바꾸기(GAIT_SWITCH)는 할 일 앞 준비 단계라 고르는 종류에는 없음 · 그 단계가 든 임무도 고를 수 있게 앎
const KNOWN_KINDS = [...KINDS, { k: 'SENSOR_LOG', label: '기록' }, { k: 'GAIT_SWITCH', label: '걷기 모드 바꾸기' }] as const;
export type Kind = (typeof KNOWN_KINDS)[number]['k'] | 'UNKNOWN';
export const UNKNOWN_KIND = '알 수 없는 일';

export const kindForAction = (action: string): Kind => KNOWN_KINDS.find((x) => x.k === action)?.k ?? 'UNKNOWN';

/** 임무 첫 단계의 종류. 단계가 없는 임무는 이동으로 본다. 앞의 걷기 모드 바꾸기는 준비라 건너뛰고 첫 일로(바꾸기만 있으면 그것) */
export const missionKind = (m?: Mission | null): Kind => {
  if (!m) return 'UNKNOWN';
  const action = (m.steps.find((s) => String(s.action) !== 'GAIT_SWITCH') ?? m.steps[0])?.action;
  return action ? kindForAction(action) : 'MOVE';
};

/** 임무 첫 단계가 먼저다. 단계가 없고 지점 wait_s가 있으면 기다리기로 본다. */
export const kindOf = (w: Pick<ScenarioWaypoint, 'mission_id' | 'wait_s'>, jobs: Record<string, Mission>): Kind => {
  const k = missionKind(jobs[w.mission_id]);
  return k === 'MOVE' && w.wait_s ? 'WAIT' : k;
};

export const kindLabel = (k: Kind) => KNOWN_KINDS.find((x) => x.k === k)?.label ?? UNKNOWN_KIND;

/** 사용자에게 보이지 않는 기계 이름 조각(팀장 12/03 12:07 「v3 사진 · bf5c37 · factory_site-patrol-a-v0 를 보이지 말 것」):
 *  영문 slug(factory_site-patrol-a-v0 · sim_obstacles-loop-p5) · 6 자리 넘는 16 진 꼬리(bf5c37) · 앞 「v3 」 · 한글 앞 slug 머리(factory_zone-f2-순찰-2 → 순찰-2) */
const SLUG = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)+$/, HEX = /^[0-9a-f]{6,}$/i, WORD = /^[A-Za-z0-9_]+$/;
/** 걷기 모드 내부 값 → 화면 이름(gait.tsx GAITS 와 같은 이름 · MS56 「모드 ame2」 내부 표기 금지 · FIX-LIST 다듬기 23) */
const GAIT_NAME: Record<string, string> = { classic: 'Classic', sport: 'Sports', sports: 'Sports', start: 'START', ame2: 'AME-2' };
export function plainName(s?: string | null): string {
  if (!s) return '';
  return s.split(' · ').map((p) => p.trim().replace(/^v\d+\s+/i, '').replace(/^[a-z][a-z0-9_]*(?:-[a-z0-9_]+)*-(?=[가-힣])/i, '')
    .replace(/(모드\s+)(classic|sports?|start|ame2)\b/gi, (_, a: string, g: string) => `${a}${GAIT_NAME[g.toLowerCase()]}`))
    .filter((p) => p && !((SLUG.test(p) || WORD.test(p)) && /[a-z]/.test(p)) && !HEX.test(p)).join(' · ');
}
const DEV: Record<string, string> = { rgb: '카메라', depth: '깊이 카메라', lidar: '라이다', battery: '배터리', gas: '가스', temperature: '온도' };
/** 할 일 이름(사용자 말). 사람이 쓴 이름이면 그대로(「K-05 밸브 3 사진」 · 「게이지 읽기」), 기계 조각(v3 · slug · hex · 소문자 영문 낱말)은 뺌 · 「MCC-1」 같은 대문자 표지는 둠, 남는 게 없으면 종류(「사진」 · 「배터리 기록」). 단계 없는 지점 = 「지나가기」(시안 u6_3) */
export function jobTitle(m?: Mission | null): string {
  if (!m) return '할 일';
  const k = missionKind(m);
  if (k === 'MOVE') return '지나가기';
  const q = m.steps[0]?.params ?? {}, d = String(q.device ?? q.camera ?? q.sensor ?? '');
  const bare = plainName(m.name).replace(/(^|\s)[A-Za-z]*[a-z][A-Za-z]*(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  if (k === 'GAS_MEASURE' && (!bare || bare === '가스')) return kindLabel(k);   // 「v3 가스 normal · c1bea8」 → 「가스」 한 낱말 대신 종류 이름
  if (/[가-힣]/.test(bare) && bare !== '경유' && !bare.endsWith(' 경유')) return bare;
  if (k === 'SENSOR_LOG' && DEV[d]) return `${DEV[d]} 기록`;
  return k !== 'UNKNOWN' ? kindLabel(k) : '할 일';
}
