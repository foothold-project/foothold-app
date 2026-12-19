// 사건 · 알림 문장 속 대문자 원시 코드(LINK_DROP · NAV_TIMEOUT …) → 사람 말(팀장 R33 · AUDIT-APP-2330 98 줄 「기록에 LINK_DROP 노출」).
// 서버 한국어 문장은 자리값(이유 · 상태 · 동작)에 코드를 그대로 넣는다(event_messages.py). 화면에서만 바꾸고, 원래 코드는 상세 펼침 안 작은 회색 글로만 남긴다.
// 밑줄이 있는 대문자 낱말만 코드로 본다: START · AME-2 · K-09 같은 고유 명사 · 영어는 그대로. 밑줄 없는 코드는 CODE_ONE 에 적은 것만.
// 사전에 없는 코드 = 「알 수 없는 사건」(코드는 상세에). CSV · 서버 저장 문장은 바꾸지 않는다.

/** 코드 → 한국어 낱말(문장 안 자리값으로 들어가므로 마침표 없이 짧게) */
export const CODE_KO: Record<string, string> = {
  // 현실 사건 모의(sim_events.py · AgentSimEvent kind)
  LINK_DROP: '통신 끊김', BATTERY_DRAIN: '배터리 급감', OVERHEAT: '관절 과열', FALL: '넘어짐',
  // 임무 실패 · 멈춤 까닭(에이전트 scenario_run)
  NAV_TIMEOUT: '목표까지 가는 시간 초과', NAV_STUCK: '길에서 막힘', NAV_FAILURE: '길 찾기 실패', NAV_GOAL_REJECTED: '목표 지점 거절',
  NAV_ROUTE_FAILED: '경로 계산 실패', NAV_UNAVAILABLE: '길 찾기를 쓸 수 없음', NO_PATH: '갈 길 없음', PLAN_UNAVAILABLE: '경로를 만들 수 없음',
  LOCALIZATION_LOST: '위치를 잃음', LOCALIZATION_WAIT: '위치 확인 기다림', LOCALIZATION_BACK: '위치를 다시 찾음',
  MAP_VERSION_MISMATCH: '지도 판이 다름', MAP_PROOF_UNAVAILABLE: '지도 확인 자료 없음', FLOOR_TRANSITION_UNSUPPORTED: '층 이동은 지원하지 않음',
  LINK_LOST: '연결 끊김', MANUAL_CONTROL: '직접 조종 중', OPERATOR_ABORT: '운영자가 멈춤', OPERATOR_RETURN: '운영자가 복귀시킴',
  OPERATOR_SELECTED: '운영자가 고름', STOPPED_BY_USER: '사용자가 멈춤', STOP_UNCONFIRMED: '정지 확인 안 됨', PAUSE_TIMEOUT: '일시 정지 시간 초과',
  RESUME_REJECTED: '이어 하기 거절', RUN_BATTERY_LOW: '배터리 부족', RUN_PREPARE_FAILED: '임무 준비 실패', RUN_CONFLICT: '다른 임무와 겹침',
  RUN_STATE_CONFLICT: '임무 상태가 맞지 않음', RUN_OWNER_MISMATCH: '임무 담당이 다름', RUN_NOT_FOUND: '임무를 찾지 못함', RUN_ACTIVE: '임무 진행 중',
  RUN_UNSUPPORTED: '임무를 지원하지 않음', EXECUTION_UNAVAILABLE: '실행기를 쓸 수 없음', ACTION_FAILED: '동작 실패', RECORDING_UNAVAILABLE: '기록을 남길 수 없음',
  ROUTE_RECOVERY: '경로 복구', AGENT_RESTARTED: '로봇 프로그램 다시 시작', SIM_SELF_STOP: '시뮬 로봇이 스스로 멈춤', USER_SCHEDULE: '사용자 일정',
  GAIT_UNSUPPORTED: '걷기 모드를 지원하지 않음', GAIT_CANCELLED: '걷기 모드 전환 취소', INVALID_STATE: '상태가 맞지 않음', NOT_CONTROLLER: '조종권 없음',
  UNSUPPORTED_OPERATION: '지원하지 않는 동작', MAPPING_FAILED: '지도 만들기 실패', MAPPING_PARTIAL: '지도 일부만 만듦', SLAM_INPUT_REJECTED: '지도 입력 거절',
  // 서버 까닭(reason=)
  ROBOT_DISCONNECTED: '로봇 연결 끊김', ROBOT_ARCHIVE_LIMIT: '보관 로봇 수 한도', ROBOT_ARCHIVE_BUSY: '로봇이 일하는 중이라 보관 못 함',
  ROBOT_CHANGE_PENDING: '로봇 변경 처리 중', HISTORY_STORAGE_BLOCKED: '기록 저장 공간 막힘', AGENT_HISTORY_STORAGE_BLOCKED: '로봇 기록 저장 공간 막힘',
  RUN_REPORT_STORAGE: '임무 보고 저장 실패', RUN_RECORDING_UNAVAILABLE: '임무 기록을 남길 수 없음', START_TIMEOUT: '시작 시간 초과',
  AGENT_OPERATION_TIMEOUT: '로봇 응답 시간 초과', PROTOCOL_MISMATCH: '로봇 프로그램 판이 맞지 않음', RECONNECT_REQUIRED: '다시 연결 필요',
  ACCESS_REVOKED: '권한 회수', CLIP_EXPIRED: '보관 기간 지남', CLIP_SOURCE_UNAVAILABLE: '영상 원본 없음', CLIP_PIPELINE_NOT_BUILT: '영상 만들기 준비 안 됨',
  MESH_OFF: '메시 꺼짐', MESH_INVALID: '메시가 올바르지 않음', INTERNAL_VALIDATION: '서버 내부 확인 실패', INTERNAL_ERROR: '서버 내부 오류',
  REVOCATION_DELIVERY_UNAVAILABLE: '회수 알림을 보낼 수 없음', DEQUEUE_FAILED: '대기열 처리 실패', SERVER_BUSY: '서버 바쁨', NOT_FOUND: '찾지 못함',
  POLICY_STALE: '정책이 오래됨', PRECHECK_FAILED: '출발 전 점검 실패', HANDOVER_PENDING: '인계 기다림', OWNER_CHANGED: '담당이 바뀜',
  OWNER_UNCERTAIN: '담당 확인 안 됨', VERSION_CONFLICT: '판이 겹침', AUTH_REQUIRED: '로그인 필요', AGENT_RECONNECTED: '로봇 다시 연결됨',
  LEASE_PERMANENT: '고정 조종권', INVALID_TERRAIN: '지형 값이 올바르지 않음', INVALID_FEATURES: '기능 값이 올바르지 않음',
  SERVER_DRIVE_COMMAND: '서버 조종 명령', LINK_LOSS_TIMEOUT: '연결 끊김 시간 초과', SERVER_LINK_LOST: '서버 연결 끊김',
};
/** 밑줄 없이도 코드로 보는 낱말(사건 종류). START · AME-2 · STOP 같은 말은 넣지 않는다 */
const CODE_ONE = new Set(['OVERHEAT', 'FALL']);
/** 그 밖에는 이 말(코드는 상세에) */
export const UNKNOWN_CODE = '알 수 없는 사건';
const RAW = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b(?:OVERHEAT|FALL)\b/g;

/** 글 속 원시 코드(나온 순서 · 겹침 없이) */
export function rawCodes(s: string | null | undefined): string[] {
  if (!s) return [];
  const out: string[] = [];
  for (const m of s.matchAll(RAW)) if ((m[0].includes('_') || CODE_ONE.has(m[0])) && !out.includes(m[0])) out.push(m[0]);
  return out;
}
/** 코드 하나 → 사람 말 */
export const codeKo = (c: string) => CODE_KO[c] ?? UNKNOWN_CODE;
/** 글 속 코드를 사람 말로. 「통신 끊김 (LINK_DROP)」 처럼 바꾼 말이 바로 앞 말과 같으면 괄호째 뺀다 */
export function plainCodes(s: string): string {
  if (!rawCodes(s).length) return s;
  return s.replace(RAW, (c) => codeKo(c)).replace(/(\S+(?: \S+){0,4}) \((\S+(?: \S+){0,4})\)/g, (all, a: string, b: string) => (a.endsWith(b) ? a : all));
}
