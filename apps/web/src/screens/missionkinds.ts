import type { Mission, ScenarioWaypoint } from '../../../contracts/ts';

/** 임무 지도에서 고르는 할 일. 기존 센서 기록은 단계 표시에서 읽는다. */
export const KINDS = [
  { k: 'MOVE', label: '여기로 가기' },
  { k: 'WAIT', label: '기다리기' },
  { k: 'GAUGE_READ', label: '게이지 사진' },
  { k: 'PHOTO', label: '사진' },
  { k: 'OPERATOR_CONFIRM', label: '운영자 확인' },
] as const;

const KNOWN_KINDS = [...KINDS, { k: 'SENSOR_LOG', label: '기록' }] as const;
export type Kind = (typeof KNOWN_KINDS)[number]['k'] | 'UNKNOWN';
export const UNKNOWN_KIND = '알 수 없는 일';

export const kindForAction = (action: string): Kind => KNOWN_KINDS.find((x) => x.k === action)?.k ?? 'UNKNOWN';

/** 임무 첫 단계의 종류. 단계가 없는 임무는 이동으로 본다. */
export const missionKind = (m?: Mission | null): Kind => {
  if (!m) return 'UNKNOWN';
  const action = m.steps[0]?.action;
  return action ? kindForAction(action) : 'MOVE';
};

/** 임무 첫 단계가 먼저다. 단계가 없고 지점 wait_s가 있으면 기다리기로 본다. */
export const kindOf = (w: Pick<ScenarioWaypoint, 'mission_id' | 'wait_s'>, jobs: Record<string, Mission>): Kind => {
  const k = missionKind(jobs[w.mission_id]);
  return k === 'MOVE' && w.wait_s ? 'WAIT' : k;
};

export const kindLabel = (k: Kind) => KNOWN_KINDS.find((x) => x.k === k)?.label ?? UNKNOWN_KIND;
