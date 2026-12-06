"""F-LG-02: one registry, rendered only when appending a new event.

Server codes are closed: missing templates raise. Agent event codes are an open
wire extension; unknown ones use the explicit AGENT_EVENT template and retain
the original code/data. Reading never regenerates historical messages.
S8: each rendered event also stores message_code + flat message_params, from which
render_ko rebuilds the same Korean text (and a web build its own language).
"""
from sqlalchemy import select
import math
import string
import unicodedata
from datetime import timedelta
from zoneinfo import ZoneInfo
from .models import Robot, User, now

MESSAGE_TIMEZONE = ZoneInfo('Asia/Seoul')
MAX_VALUE_LENGTH = 128
UNKNOWN = '확인되지 않음'

TEMPLATES = {
    # 저전력 복귀 · 임무 넘기기
    'LOW_BATTERY_RETURN_REQUIRED': '{robot}의 배터리가 부족합니다. 운영자가 충전 복귀를 시작하세요.',
    'LOW_BATTERY_HANDOVER_WAITING': '{robot}{subject} 남은 임무를 이어받을 준비가 됐습니다. 운영자가 시작을 누르세요.',
    'SIM_LOW_BATTERY_HANDOVER_STARTED': '예비 로봇이 저전력 시뮬의 남은 임무를 이어받기 시작했습니다.',
    'SIM_LOW_BATTERY_HANDOVER_FAILED': '예비 로봇 {robot}{subject} 저전력 시뮬의 남은 임무를 이어받지 못했습니다. 까닭 {reason}.',
    'DEMO_TEMP_CAUTION': '{robot} 관절 온도 주의 · {temperature} °C.',
    'DEMO_TEMP_WARNING': '{robot} 관절 온도 경고 · {temperature} °C.',
    'DEMO_PERSON_STOP': '{robot} 사람 감지 정지 (시연).',
    'JOINT_TEMP_SPIKE': '{robot} {joint} 관절 온도가 {seconds}초 안에 {delta} °C 올랐습니다 · 지금 {temperature} °C.',
    'JOINT_TEMP_OUTLIER': '{robot} {joint} 관절만 뜨겁습니다 · {temperature} °C, 같은 다리 다른 관절보다 {delta} °C 높음.',
    'REMOTE_HELD': '{robot}{object_particle} 리모컨으로 조종 중이어서 앱 입력을 거절했습니다.',
    'REMOTE_CONTROL_CHANGED': '{robot} 리모컨 조종 상태가 바뀌었습니다.',
    'GO2_ACTION': '{person}님이 {robot} 동작 시험 {action_object} 요청했습니다. 실제 동작 완료 확인 아님.',
    'ACTION_NOT_ALLOWED': '{robot} 실기 조종 승인과 조종권을 확인할 수 없어 동작 요청을 거절했습니다.',
    'SIM_ACTION_UNSUPPORTED': '{robot} 시뮬에서 지원하지 않는 동작입니다.',
    'ACTION_MOVING': '{robot} 정지가 확인되지 않아 동작 요청을 거절했습니다.',
    'POSTURE_NOT_ALLOWED': '{robot} 실기 조종 승인과 조종권을 확인할 수 없어 자세 요청을 거절했습니다.',
    'POSTURE_MOVING': '{robot} 정지가 확인되지 않아 자세 요청을 거절했습니다.',
    'GOAL_NOT_ALLOWED': '{robot} 실기 조종 승인과 조종권을 확인할 수 없어 목표점 요청을 거절했습니다.',
    'GOAL_LATCHED': '{robot} 정지 잠김 중이라 목표점 요청을 거절했습니다.',
    'GOAL_MAP_MISMATCH': '{robot} 로봇이 다른 지도 판에 있어 목표점 요청을 거절했습니다.',
    'FACTORY_UNSUPPORTED': '{robot} 순정 제어 중이라 START 실행기 전용 동작 요청을 거절했습니다.',
    'GAIT_UNSUPPORTED': '{robot} 걷기 모드 바꾸기는 아직 준비 중이라 요청을 거절했습니다.',
    'RUN_NOT_ALLOWED': '{robot} 조종권 · 현장 승인을 확인할 수 없어 임무 실행 요청을 거절했습니다.',
    'RUN_MOVING': '{robot} 정지가 확인되지 않아 임무 시작 · 이어 가기 요청을 거절했습니다.',
    'RUN_ASSIGNMENT_INVALID': '{robot} 승인된 배정이 아니어서 임무 시작 요청을 거절했습니다.',
    'RUN_PAUSE_REQUESTED': '{person}님이 {robot} 임무를 일시정지했습니다.',
    'RUN_STOPPED': '{robot} 배정 확인 중 정지가 눌려 임무 시작 요청을 거절했습니다.',
    'RUN_ACTIVE': '{robot} 끝나지 않은 임무가 있어 새 임무 시작 요청을 거절했습니다.',
    'GO2_GAIT': '{person}님이 {robot} 걷기 모드 {action} 전환을 요청했습니다. 실제 전환 확인 아님.',
    'GAIT_CHANGED': '{person}님이 {robot} 걷기 모드를 {action}으로 바꿨습니다.',
    'MODE_CHANGED': '{robot} 걷기 모드가 {action}(으)로 바뀌었습니다.',
    'GAIT_NOT_ALLOWED': '{robot} 실기 조종 승인과 조종권을 확인할 수 없어 걷기 모드 요청을 거절했습니다.',
    'GAIT_LATCHED': '{robot} 정지 잠김 중이라 걷기 모드 요청을 거절했습니다.',
    'GAIT_MOVING': '{robot} 정지가 확인되지 않아 걷기 모드 요청을 거절했습니다.',
    'LOWLEVEL_UNSUPPORTED': '{robot} 저수준 (START) 제어 중이라 실행기에 없는 동작 · 자세 요청을 거절했습니다.',
    'TERRAIN_ARCHIVED': '{person}님이 지형 {place}을(를) 휴지통으로 옮겼습니다.',
    'TERRAIN_RESTORED': '{person}님이 지형 {place}을(를) 되살렸습니다.',
    'SITE_RESTORED': '{person}님이 장소 {place}을(를) 되살렸습니다.',
    'SITE_PURGED': '{person}님이 장소 {place}을(를) 완전 삭제했습니다.',
    'BUILDING_RESTORED': '{person}님이 건물 {place}을(를) 되살렸습니다.',
    'BUILDING_PURGED': '{person}님이 건물 {place}을(를) 완전 삭제했습니다.',
    'FLOOR_RESTORED': '{person}님이 층 {place}을(를) 되살렸습니다.',
    'FLOOR_PURGED': '{person}님이 층 {place}을(를) 완전 삭제했습니다.',
    'SCENARIO_RESTORED': '{person}님이 시나리오 {place}을(를) 되살렸습니다.',
    'SCENARIO_PURGED': '{person}님이 시나리오 {place}을(를) 완전 삭제했습니다.',
    'FIELD_APPROVAL_GRANTED': '{robot} 현장 안전 확인을 등록했습니다.',
    'FIELD_APPROVAL_REVOKED': '{robot} 현장 안전 확인을 해제했습니다.',
    'FIELD_APPROVAL_EXPIRED': '{robot} 현장 안전 확인 시간이 끝났습니다.',
    'ROBOT_DISCONNECTED': '{robot} 연결 키를 폐기하고 연결을 끊었습니다.',
    'ROBOT_RECONNECTED': '{person}님이 {robot} 연결을 다시 열었습니다.',
    'ROBOT_REPAIRED': '{robot} 연결 프로그램을 다시 연결하고 이전 연결 키를 폐기했습니다.',
    'FIELD_APPROVAL_REQUIRED': '{robot} 현장 안전 확인이 필요합니다.',
    'STOP_REQUEST_RECEIVED': '{robot} 정지 요청을 폰에서 받았습니다. 실제 정지 확인 아님.',
    'STOP_REQUEST_ACKNOWLEDGED': '{person}님이 {robot} 정지 요청을 확인했습니다. 실제 정지 확인 아님.',
    'STOP_REQUESTED': '{person}님이 {robot} 정지를 요청했습니다. 요청 전달됨. 실제 정지 확인 아님.',
    'STOP_REQUEST_CONFIRMED': '{robot} 정지 확인: 에이전트가 STOP 적용을 보고했습니다.',
    'RECORD_MARKED': '{person}님이 {robot} 기록을 지금 남겼습니다.',
    'ROBOT_FALL_OBSERVED': '{robot} 몸 기울기에서 넘어짐이 감지되었습니다.',
    'JOINT_HEAT_GUARD_DOWN': '{robot} 관절 과열 보호로 엎드렸습니다 · 가장 뜨거운 관절 {temperature} °C.',
    'ROBOT_FALL_RECOVERED': '{robot} 몸 기울기가 넘어짐 감지 범위에서 벗어났습니다.',
    'CLIP_EXPIRED': '{robot} 사건 영상 {count}개를 보관 기간이 지나 지웠습니다. 사건 기록은 남습니다.',
    'CLIP_EXPIRE_REFUSED': '{robot} 사건 영상 {count}개는 저장 자리 밖이거나 지우지 못해 남겼습니다 ({reason}). 다시 시도하지 않습니다.',
    'PHOTO_STORED': '{robot} 사진을 저장했습니다.',
    'SENSOR_LOG_STORED': '{robot} {action} 기록 파일을 저장했습니다.',
    'PHOTO_STORE_FAILED': '{robot} 사진 저장에 실패했습니다. 이유: {reason}.',
    'ASSIGNMENT_CREATED': '{person}님이 {robot}에 시나리오 {scenario} {number}판을 배정했습니다.',
    'ASSIGNMENT_REMOVED': '{person}님이 {robot}의 시나리오 {scenario} {number}판 배정을 해제했습니다.',
    'SCHEDULE_SLOT_CREATED': '{person}님이 {robot} 일정을 추가했습니다.',
    'SCHEDULE_DUTY_SLOT_CREATED': '{person}님이 {robot} 근무조 순찰 칸을 추가했습니다.',
    'SCHEDULE_SLOT_UPDATED': '{person}님이 {robot} 일정을 바꿨습니다.',
    'SCHEDULE_SLOT_DELETED': '{person}님이 {robot} 일정을 지웠습니다.',
    'SCHEDULE_RUN_STARTED': '{person}님의 일정대로 {robot}{subject} 임무를 시작했습니다.',
    'SCHEDULE_RUN_DONE': '{person}님의 일정 임무를 {robot}{subject} 마쳤습니다.',
    'SCHEDULE_RUN_FAILED': '{person}님의 일정 임무가 {robot}에서 실패했습니다 ({reason}).',
    'SCHEDULE_RUN_SKIPPED': '{person}님의 일정 임무를 {robot}에서 건너뛰었습니다 ({reason}).',
    'SCHEDULE_RUN_MISSED': '{person}님의 일정 임무를 {robot}에서 놓쳤습니다 ({reason}).',
    'SCHEDULE_RUN_DUPLICATE': '{person}님의 일정 임무를 {robot}에서 시작합니다. 중복 점검 기준 시간 안에 같은 곳을 다시 점검합니다.',
    'PRECHECK_SKIPPED': '{person}님이 {robot} 출발 전 점검의 막힌 단계({reason})를 「나중에」로 건너뛰고 조종 화면으로 갔습니다.',
    'SCHEDULE_RUN_DUPLICATE_BUSY': '{person}님의 일정 임무를 {robot}에서 시작합니다. 혼잡 시간({reason})에 중복 점검 기준 시간 안의 같은 곳을 다시 점검합니다.',
    'SCHEDULE_BATTERY_SWAP_NEXT': '{robot} 다음 일정은 배터리 교체입니다.',
    'SCHEDULE_PRE_UNLOCK': '{person}님이 확정한 일정대로 {robot} 잠금을 풀고 임무를 시작합니다.',
    'SCHEDULE_RUN_LATE_REPORT': '{person}님의 일정 임무 보고가 늦게 왔습니다 ({reason}). 일정 상태는 그대로 둡니다.',
    # 근무조 · 대기조 교대 (팀장 12/03 03:46, shift.py)
    'SHIFT_CHANGED': '조 교대 · {action}가 근무조가 됐습니다 (로봇 {count}대).',
    'SHIFT_HANDOVER': '교대 {minutes}분 전 · 새 순찰 시작을 보류하고 {action}에 인계합니다 (로봇 {count}대).',
    'SHIFT_SUBSTITUTED': '{robot} 일정 임무를 대기조 로봇이 대신 맡았습니다 · 받은 로봇 {action} · 까닭 {reason}.',
    'SHIFT_SUBSTITUTE_FAILED': '대기조 {robot}{subject} 대신 맡은 일정 임무를 시작하지 못했습니다 ({reason}).',
    'SHIFT_SUBSTITUTE_NONE': '{robot} 일정 임무를 대신 맡을 대기조 로봇이 없습니다 ({reason}).',
    'SHIFT_SENT_HOME': '{robot} 임무를 멈추고 충전 자리로 돌아갑니다 ({reason}).',
    'SHIFT_CHARGE_STARTED': '{robot} 배터리가 낮아 충전을 시작했습니다 ({reason}).',
    'SHIFT_RESTING': '{robot} {reason} 뒤 {minutes}분 쉽니다. 그동안 순찰은 다른 로봇이 맡습니다.',
    'SHIFT_SOURCE_STILL_MOVING': '{robot}이 아직 서지 않아 정지를 다시 보냅니다 ({reason}). 선 것을 확인한 뒤 대기조가 넘겨받습니다.',
    # 현실 사건 모의 (팀장 12/02 14:52 · 04:20, sim_events.py)
    'SIM_EVENT_INJECTED': '{robot} 순찰 중 현실 사건 모의 · {action} ({reason}).',
    'SIM_EVENT_LINK_RESTORED': '{robot} 통신이 다시 이어졌습니다. 끊긴 {seconds}초 동안의 상태 · 영상은 미확보입니다.',
    'SIM_EVENT_FORCE_EXPIRED': '{robot} 에 넣으려던 사건 ({action}) 을 15 분 안에 넣지 못했습니다 ({reason}).',
    'SIM_ROBOT_START_STALE': '{person}님의 이전 시뮬 시작 응답을 거부했습니다. {compensation}',
    'SIM_ROBOT_START_REJECTED': '{person}님의 시뮬 시작 요청이 생성 전에 거부되어 슬롯을 해제했습니다.',
    'SIM_ROBOT_REMOVE_STALE': '{person}님의 이전 시뮬 종료 요청을 현재 세대에서 거부했습니다.',
    'SIM_ROBOT_REMOVE_FAILED': '{person}님의 시뮬 로봇 종료 요청을 처리하지 못했습니다.',
    'SIM_ROBOT_REQUESTED': '{person}님이 시뮬 로봇 시작을 요청했습니다.',
    'SIM_ROBOT_REGISTERED': '{person}님이 시뮬 로봇을 등록했습니다.',
    'SIM_ROBOT_RESUMED': '{person}님이 시뮬 관리자 재시작 뒤 같은 시뮬 로봇을 다시 붙였습니다.',
    'SIM_ROBOT_REMOVED': '{person}님이 시뮬 로봇을 종료했습니다.',
    'SIM_VITALS_ADJUSTED': '재기동 보정: {robot}의 시작 배터리를 정했습니다.',
    'PHONE_PASS_ISSUED': '{person}님의 폰 출입증을 발급했습니다.',
    'PHONE_PASS_DENIED': '폰 출입증 발급을 거절했습니다.',
    'MISSION_CREATED': '{person}님이 임무 {place} {number}판을 만들었습니다.',
    'MISSION_VERSION_CREATED': '{person}님이 임무 {place} {number}판을 저장했습니다.',
    'MISSION_ARCHIVED': '{person}님이 임무 {place}을(를) 보관했습니다.',
    'SCENARIO_CREATED': '{person}님이 시나리오 {place} {number}판을 만들었습니다.',
    'SCENARIO_VERSION_CREATED': '{person}님이 시나리오 {place} {number}판을 저장했습니다.',
    'SCENARIO_ARCHIVED': '{person}님이 시나리오 {place}을(를) 휴지통으로 옮겼습니다.',
    'APPROVAL_REQUESTED': '{person}님이 {kind} {number}판 결재를 요청했습니다. 이유: {reason}.',
    'APPROVAL_CANCELED': '{person}님이 {kind} {number}판 요청을 취소했습니다.',
    'APPROVAL_STALE': '{other}님의 {kind} {number}판 요청 이후 지도가 바뀌어 승인을 막았습니다. 새 승인 판에서 다시 요청하세요.',
    'SITE_CREATED': '{person}님이 장소 {place}을(를) 만들었습니다.',
    'SITE_UPDATED': '{person}님이 장소 {place}을(를) 변경했습니다.',
    'SITE_DELETED': '{person}님이 장소 {place}을(를) 휴지통으로 옮겼습니다.',
    'BUILDING_CREATED': '{person}님이 건물 {place}을(를) 만들었습니다.',
    'BUILDING_UPDATED': '{person}님이 건물 {place}을(를) 변경했습니다.',
    'BUILDING_DELETED': '{person}님이 건물 {place}을(를) 휴지통으로 옮겼습니다.',
    'FLOOR_CREATED': '{person}님이 층 {place}을(를) 만들었습니다.',
    'FLOOR_UPDATED': '{person}님이 층 {place}을(를) 변경했습니다.',
    'FLOOR_DELETED': '{person}님이 층 {place}을(를) 휴지통으로 옮겼습니다.',
    'MAP_VERSION_ROLLED_BACK': '{person}님이 {copied_from_number}판을 복사한 {number}판으로 되돌렸습니다. 이유: {reason}.',
    'MAP_VERSION_APPROVED': '{person}님이 지도 {number}판을 승인했습니다.',
    'MAP_VERSION_UPDATED': '{person}님이 지도 {number}판 표시 정보를 변경했습니다.',
    'MAP_VERSION_MODEL_ATTACHED': '{person}님이 지도 {number}판에 3D 모형을 붙였습니다.',
    'LOGIN': '{person}님이 로그인했습니다.',
    'LOGIN_FAILED': '로그인에 실패했습니다.',
    'LOGOUT': '{person}님이 로그아웃했습니다.',
    'TOKEN_REFRESHED': '앱 로그인 토큰을 갱신했습니다.',
    'SESSION_REVOKED': '기기 로그인을 종료했습니다.',
    'PASSWORD_CHANGE_FAILED': '현재 비밀번호 확인에 실패했습니다.',
    'PASSWORD_CHANGED': '비밀번호를 변경했습니다.',
    'LOGIN_RATE_LIMITED': '로그인 횟수 제한으로 {count}회 거절했습니다.',
    'PASSWORD_CHANGE_RATE_LIMITED': '비밀번호 확인 횟수 제한으로 {count}회 거절했습니다.',
    'USER_CREATED': '{person}님이 계정을 만들었습니다.',
    'USER_UPDATED': '{person}님이 계정 권한·정보를 변경했습니다.',
    'USER_ARCHIVED': '{person}님이 계정을 보관했습니다.',
    'ORG_SETTINGS_UPDATED': '{person}님이 조직 기준값을 변경했습니다.',
    'ROBOT_CREATED': '{person}님이 {robot}{object_particle} 등록했습니다.',
    'ROBOT_UPDATED': '{person}님이 {robot} 이름·담당을 변경했습니다.',
    'ROBOT_ARCHIVED': '{person}님이 {robot}{object_particle} 해제했습니다.',
    'ROBOT_RESTORED': '{person}님이 보관한 {robot}{object_particle} 되살렸습니다.',
    'AGENT_TOKEN_ROTATED': '{person}님이 로봇 인증 토큰을 재발급했습니다.',
    'TAKE': '{person}님이 {robot} 조종권을 받았습니다.',
    'RELEASE': '{person}님이 {robot} 조종을 끝냈습니다.',
    'REQUEST': '{person}님이 {robot} 조종권을 요청했습니다.',
    'ACCEPT': '{person}님이 {robot} 조종권을 {other}님에게 넘겼습니다.',
    'DECLINE': '{person}님이 {robot} 조종권 요청을 거절했습니다.',
    'TIMEOUT': '응답이 없어 {robot} 조종권 요청이 끝났습니다.',
    'EXPIRE': '{robot} 조종권이 만료되었습니다.',
    'LEASE_PERIOD_END': '요청한 기간이 끝나 {robot} 조종권이 담당자에게 돌아갔습니다.',
    'LEASE_OWNER_CHANGED': '{person}님의 결재로 {robot} 담당이 바뀌었습니다.',
    'RUN_TAKE': '{robot} 실행이 조종권을 받았습니다.',
    'RUN_PAUSE_TAKEOVER': '{robot} 실행을 일시정지하고 {person}님이 조종권을 받았습니다.',
    'RUN_HANDBACK': '{person}님이 {robot} 조종권을 실행에 돌려주었습니다.',
    # 넘겨주기 (팀장 12/05 21:06): person = 쥔 사람 (넘긴 사람), other = 받는 사람.
    'GIVE_OFFER': '{person}님이 {robot} 조종권을 {other}님에게 넘겨주려 합니다.',
    'GIVE_ACCEPTED': '{other}님이 {person}님에게서 {robot} 조종권을 받았습니다.',
    'GIVE_DECLINED': '{other}님이 {robot} 조종권 넘겨주기를 거절해 {person}님이 그대로 조종합니다.',
    'GIVE_TIMEOUT': '7 초 안에 {other}님이 받지 않아 {robot} 조종권 넘겨주기가 끝났습니다.',
    'GIVE_CANCELED': '{person}님의 {robot} 조종권 넘겨주기가 취소되었습니다.',
    # 임무 넘기기 (팀장 21:32): 넘긴 로봇 · 받은 로봇 · 실패 (넘긴 로봇). reason 은 받는 로봇의 시작 거절 코드.
    'RUN_HANDOVER': "{person}님이 {robot} '{scenario}' 남은 지점 {points}곳을 다른 로봇에 넘겼습니다.",
    'RUN_HANDOVER_RECEIVED': "{robot}{subject} '{scenario}' 남은 지점 {points}곳을 넘겨받아 시작했습니다.",
    'RUN_HANDOVER_FAILED': "{robot} '{scenario}' 남은 지점을 넘기지 못했습니다. 까닭 {reason}.",
    'STOP': '{person}님이 {robot} 정지를 눌렀습니다.',
    'STOP_CONFIRM_FAILED': '{robot} 정지 확인에 실패했습니다.',
    'AUDIT_DROPPED': '{robot} 감사 기록 {count}개를 묶거나 생략했습니다.',
    'AUDIT_QUARANTINED': '{robot} 저장할 수 없는 사건을 격리했습니다.',
    'HISTORY_STORAGE_BLOCKED': '서버에서 {robot} 사건 저장이 막혔습니다.',
    'AGENT_HISTORY_STORAGE_BLOCKED': '{robot} 자체 사건 저장에 실패했습니다.',
    'AGENT_INVENTORY_FAILED': '{robot} 장치 정보를 저장하지 못했습니다.',
    'AGENT_INVALID_HELLO': '{robot} 장치 목록·초기 연결 정보가 올바르지 않습니다.',
    'AGENT_CONNECTED': '{robot}{subject} 연결되었습니다.',
    # 같은 사람 재연결 (realtime hello keep 길 · 다시 붙음 서버 합침): 조종권을 그대로 둔 감사 사건.
    'AGENT_RELINK_KEPT': '{robot}{subject} 다시 연결되어 {person}님의 조종권을 그대로 유지했습니다.',
    'AGENT_DISCONNECTED': '{robot}{with_particle} 연결이 끊겼습니다. 마지막 확인 상태: {status}. 이후 상태는 확인되지 않았습니다.',
    'AGENT_PROTOCOL_MISMATCH': '{robot} 연결 규약이 맞지 않습니다.',
    'AGENT_INVALID_FRAME': '{robot}에서 올바르지 않은 메시지를 보냈습니다.',
    'AGENT_BACKLOG_OVERFLOW': '{robot} 사건 대기 용량이 초과되었습니다.',
    'AGENT_EVENT': '{robot}에서 사건 {code}이(가) 기록되었습니다.',
    'LEASE_MISMATCH': '{robot} 조종권이 일치하지 않아 요청을 거절했습니다.',
    'LEASE_REQUEST_STALE': '{robot} 조종권 요청이 끝나 요청을 거절했습니다.',
    'LEASE_HELD': '{robot}{object_particle} 다른 사람이 조종 중입니다.',
    'LEASE_REQUEST_COOLDOWN': '{robot} 조종권 요청을 잠시 뒤 다시 해 주세요.',
    'LEASE_FREE': '{robot}{object_particle} 조종 중인 사람이 없습니다.',
    'LEASE_REQUEST_PENDING': '{robot} 조종권 요청이 이미 대기 중입니다.',
    'LEASE_REQUEST_REQUIRED': '{robot}{subject} 담당 로봇이 아니어서 조종권 요청이 필요합니다.',
    'LEASE_NOT_APPROVER': '{robot} 조종권 요청을 허가할 수 있는 사람이 아니어서 거절했습니다.',
    'LEASE_NO_APPROVER': '{robot} 조종권 요청을 허가할 담당자 · 총괄이 접속해 있지 않습니다.',
    'LEASE_ADMIN_ONLY': '{robot} 조종권 회수 · 돌려주기는 총괄만 할 수 있습니다.',
    'LEASE_NOT_RECALLED': '{robot} 회수한 조종권이 아니어서 돌려줄 수 없습니다.',
    'NOT_FOUND': '{robot}{object_particle} 찾을 수 없어 요청을 거절했습니다.',
    'POLICY_STALE': '{robot} 조종 권한을 확인할 수 없어 요청을 거절했습니다.',
    'ROBOT_ARCHIVE_BUSY': '{robot} 사건 저장이 지연되어 요청을 거절했습니다.',
    'ROBOT_AUTH_PENDING': '{robot} 연결 권한을 확인 중입니다.',
    'ROBOT_OFFLINE': '{robot} 연결이 끊겨 요청을 거절했습니다.',
    'SERVER_BUSY': '{robot} 요청을 처리할 수 없습니다. 잠시 뒤 다시 시도하세요.',
    'SUBSCRIPTION_REQUIRED': '{robot}{object_particle} 다시 선택한 뒤 조종해 주세요.',
    'CMD_SEQ': '{robot} 조종 입력 순서가 올바르지 않아 거절했습니다.',
    'CMD_RATE_LIMIT': '{robot} 조종 입력이 너무 많아 거절했습니다.',
    'CMD_DROPPED': '{robot} 연결 확인이 끝나지 않아 조종 입력을 보내지 않았습니다.',
    'SERVER_DRIVE_COMMAND': '{robot} 시험 명령표 밖 입력을 거절하고 정지 잠금을 요청했습니다.',
    'INPUT_SOURCE_DISABLED': '{robot} 꺼 둔 입력 장치의 조종 입력을 거절했습니다.',
    'STOP_GEN_MISMATCH': '{robot} 정지 상태가 바뀌어 잠금 해제를 거절했습니다.',
    'SERVER_LINK_LOST': '{robot}{with_particle} 서버 연결이 끊겼습니다.',
    'LINK_LOSS_TIMEOUT': '{robot} 연결 복구 대기 시간이 끝났습니다.',
    'EXECUTOR_STALLED': '{robot} 실행기가 응답하지 않습니다.',
    'PROTOCOL_MISMATCH': '{robot} 연결 규약이 맞지 않습니다.',
    'TRANSPORT_BACKPRESSURE': '{robot} 통신이 지연되고 있습니다.',
    'STOP_GEN_EXHAUSTED': '{robot} 정지 확인 번호를 더 발급할 수 없습니다.',
    'LEASE_INVALID': '{robot} 조종권이 유효하지 않습니다.',
    'BRIDGE_STATE_INVALID': '{robot} 상태를 확인할 수 없습니다.',
    'LINK_BUFFER_DROPPED': '{robot} 연결 대기 사건 {count}개를 묶거나 생략했습니다.',
    'SERVER_CLOSED': '{robot} 서버 연결이 닫혔습니다.',
    'SERVER_RETRY': '{robot} 서버에 다시 연결합니다.',
    'RUN_SENSOR_LOG_RECORDED': '{robot} 예행 배터리 표본을 저장했습니다.',
    'RUN_CONFIRMATION_REQUESTED': '{robot} 예행 단계에서 운영자 확인을 요청했습니다.',
    'RUN_GAS_ALERT': '{robot} 가스 측정 {reason} (상위 · 가상 값).',
    'RUN_CONFIRMATION_ANSWERED': '{person}님이 {robot} 예행 확인 요청에 응답했습니다.',
    'RUN_CONFIRMATION_UNANSWERED': '{robot} 운영자 확인 없음: 2분 안에 응답이 없어 다음 할 일로 넘어갔습니다.',
    'RUN_SERVER_CMD_IGNORED': '{robot} 실행 요청을 적용하지 않았습니다.',
    'RUN_COMPLETED': "{robot}{subject} '{scenario}'를 마쳤습니다. 지점 {points}곳, {minutes}분.",
    'RUN_FAILED': "{robot}의 '{scenario}'가 지점 {step}에서 실패했습니다. 이유: {reason}.",
    'ROUTE_DEVIATION': '{robot}{subject} 계획 경로에서 {distance} m 벗어났습니다.',
    'LINK_LOST': '{robot}{with_particle} 연결이 끊겼습니다. 마지막 확인 상태: {status}. 이후 상태는 확인되지 않았습니다.',
    'OPERATOR_DISCONNECTED': '{person}의 연결이 끊겨 {robot} 조종권이 비워졌습니다.',
    'LEASE_HANDOVER': '{person}님이 {robot} 조종권을 {other}님에게 넘겼습니다.',
    'STOP_PRESSED': '{person}님이 {robot} 정지를 눌렀습니다.',
    'APPROVAL_DECIDED': '{person}님이 {other}님의 {kind} 요청을 {decision}했습니다.',
    'EMERGENCY_RUN': "{person}님이 결재 없이 '{scenario}'를 긴급 실행했습니다. 이유: {reason}.",
    'BATTERY_LOW': '{robot} 배터리가 부족합니다. 남은 배터리: {battery} %.',
    'SIM_JOINT_HOT': '{robot} 예행 중 관절 온도가 {reason}에 도달했습니다.',
    'SIM_ROUTE_CONFLICT': '{robot} 예행 경로에서 다른 로봇과 {distance} m까지 가까워졌습니다.',
    'VOICE_COMMAND': '{robot} {reason}',  # reason 이 「음성으로 전진함 · 들은 말 X」 꼴 (에이전트 voice_reason)
    'VOICE_SOURCE': '{robot} 음성: {reason}',
}

# Known agent event semantics override the previous all-agent LINK category.
CATEGORIES = {
    **dict.fromkeys(('RUN_COMPLETED', 'RUN_FAILED', 'EMERGENCY_RUN', 'RUN_PAUSE_REQUESTED', 'RUN_HANDOVER',
                     'RUN_HANDOVER_RECEIVED', 'RUN_HANDOVER_FAILED', 'SIM_LOW_BATTERY_HANDOVER_STARTED',
                     'SIM_LOW_BATTERY_HANDOVER_FAILED', 'LOW_BATTERY_RETURN_REQUIRED', 'LOW_BATTERY_HANDOVER_WAITING'), 'RUN'),
    'ROUTE_DEVIATION': 'ROUTE', 'LEASE_HANDOVER': 'LEASE',
    'ROBOT_FALL_OBSERVED': 'SAFETY', 'ROBOT_FALL_RECOVERED': 'SAFETY', 'JOINT_HEAT_GUARD_DOWN': 'SAFETY', 'MODE_CHANGED': 'RUN',
    'REMOTE_HELD': 'LEASE', 'REMOTE_CONTROL_CHANGED': 'LEASE',
    **dict.fromkeys(('STOP_PRESSED', 'BATTERY_LOW', 'JOINT_TEMP_SPIKE', 'JOINT_TEMP_OUTLIER', 'SERVER_LINK_LOST', 'LINK_LOSS_TIMEOUT',
                    'EXECUTOR_STALLED', 'PROTOCOL_MISMATCH', 'TRANSPORT_BACKPRESSURE',
                    'STOP_GEN_EXHAUSTED', 'LEASE_INVALID', 'BRIDGE_STATE_INVALID',
                    'HISTORY_STORAGE_BLOCKED'), 'SAFETY'),
}

# Robot diagnostics and run observations only; human/account/approval actions
# cannot be asserted by an agent even when their code exists in TEMPLATES.
# HISTORY_STORAGE_BLOCKED is also emitted by agent Session.storage_blocked:
# its local archival fault uses an explicitly different sentence from the server.
AGENT_CODES = frozenset({
    'DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING', 'DEMO_PERSON_STOP',
    'REMOTE_CONTROL_CHANGED',
    'SERVER_LINK_LOST', 'LINK_LOSS_TIMEOUT', 'EXECUTOR_STALLED', 'PROTOCOL_MISMATCH',
    'TRANSPORT_BACKPRESSURE', 'STOP_GEN_EXHAUSTED', 'LEASE_INVALID', 'BRIDGE_STATE_INVALID',
    'HISTORY_STORAGE_BLOCKED', 'LINK_BUFFER_DROPPED', 'SERVER_CLOSED', 'SERVER_RETRY',
    'RUN_SENSOR_LOG_RECORDED', 'RUN_CONFIRMATION_REQUESTED', 'RUN_GAS_ALERT', 'RUN_SERVER_CMD_IGNORED', 'RUN_COMPLETED', 'RUN_FAILED', 'ROUTE_DEVIATION', 'LINK_LOST', 'BATTERY_LOW',
    'VOICE_COMMAND', 'VOICE_SOURCE',
})
HISTORY_ONLY_CODES = frozenset({'SIM_JOINT_HOT', 'SIM_ROUTE_CONFLICT'})


def text_value(value, default=UNKNOWN):
    if not isinstance(value, str):
        return default
    value = ''.join(c for c in value if unicodedata.category(c) not in ('Cc', 'Cf', 'Cs'))
    return value.strip()[:MAX_VALUE_LENGTH] or default


def number_value(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return UNKNOWN
    if isinstance(value, float) and not math.isfinite(value):
        return UNKNOWN
    rendered = str(value)
    return rendered if len(rendered) <= MAX_VALUE_LENGTH else UNKNOWN


def particle(word, consonant, vowel):
    last = word[-1:] or ' '
    # Numeric robot suffixes use their Korean reading (삼/칠/팔 have 받침).
    closed = last in '013678' or ('가' <= last <= '힣' and (ord(last) - ord('가')) % 28 != 0)
    return consonant if closed else vowel


# Same event code, different sentence: each sentence keeps its own message code (S8).
VARIANTS = {
    'SCENARIO_VERSION_AUTO_MAP': '{person}님이 시나리오 {place} {number}판을 지도 구역 변경으로 자동 갱신했습니다.',
    'APPROVAL_STALE_ASSIGNMENT': '{other}님의 시나리오 배정 {number}판 요청 이후 대상이 바뀌어 승인을 막았습니다. 배정을 다시 요청하세요.',
    'ROBOT_DISCONNECTED_SIM': '{robot} 연결을 끊었습니다. 다시 연결할 때까지 서버가 이 시뮬 로봇의 연결을 받지 않습니다.',
    # RUN_HANDBACK 자동 넘김 (mai 18:16): 사람이 놓기 단추로 돌려준 것 (manual) 이 아닐 때. 까닭은 data.reason.
    'RUN_HANDBACK_AUTO': '연결이 끊겨 {robot} 조종권이 실행으로 돌아갔습니다.',
    'RUN_HANDBACK_PERIOD_END': '요청한 기간이 끝나 {robot} 조종권이 실행으로 돌아갔습니다.',
    # X1 (팀장 12/06 18:47): 조종권 요청은 결재 없이 바로 넘어감 · 결재 칸에는 넘어간 기록만
    'APPROVAL_LEASE_AUTO': '{other}님에게 {robot} 조종권이 결재 없이 넘어갔습니다.',
}
# Events written without render() (sim_maps.py): fixed sentence, no time prefix, no params.
PLAIN = {
    'SIM_PAIR_REPAIRED': '시뮬 지형·지도 짝 정리',
    'SIM_MAP_REGISTERED': '시뮬 월드 지도를 결재 없이 승인 등록했습니다.',
    'SIM_MODEL_REJECTED': '시뮬 월드 3D 모형을 검사에서 거절해 붙이지 않았습니다.',
    'SIM_MODEL_REJECTED_DETACHED': '시뮬 월드 3D 모형을 검사에서 거절해 이전 모형을 떼고 2D 로 되돌렸습니다.',
    'SIM_LOW_BATTERY_RETURN': '시뮬 로봇의 배터리가 낮아 충전소 복귀를 준비했습니다.',
    'SIM_LOW_BATTERY_HANDOVER': '충전 복귀한 시뮬의 남은 임무를 예비 로봇이 이어받도록 예약했습니다.',
}


def plain(code):
    """Event columns for a fixed sentence: message, message_code, message_params."""
    return dict(message=PLAIN[code], message_code=code, message_params={})


# message_code -> Korean sentence. The contract registry (apps/contracts/messages.py) holds the same
# codes with their params; tests/test_message_codes.py keeps the two equal.
KO = {**TEMPLATES, **VARIANTS}

# Numbers travel twice: the JSON number and the exact text the sentence shows (`<name>_text`),
# because a JSON parser folds 100.0 into 100 (S8 review P2).
NUMBER_PARAMS = ('copied_from_number', 'number', 'count', 'points', 'minutes', 'step', 'distance', 'battery', 'temperature',
                 'delta', 'seconds')
# Go2 joint name (SDK order, event data['joint']) -> Korean label for the sentence's {joint}.
JOINT_LEGS = {'FR': '오른쪽 앞다리', 'FL': '왼쪽 앞다리', 'RR': '오른쪽 뒷다리', 'RL': '왼쪽 뒷다리'}
JOINT_PARTS = {'hip': '엉덩이', 'thigh': '허벅지', 'calf': '종아리'}
JOINT_LABELS = {f'{leg}_{part}_joint': f'{leg_ko} {part_ko}' for leg, leg_ko in JOINT_LEGS.items()
                for part, part_ko in JOINT_PARTS.items()}
# Approval type label (approvals.py uses the same table for data['kind']).
APPROVAL_LABELS = {'MAP_REVISION': '지도 수정', 'MAP_ROLLBACK': '지도 되돌리기', 'SCENARIO_ASSIGNMENT': '시나리오 배정',
                   'LEASE_REQUEST': '조종권'}

# Template placeholder -> flat params. Particles and Korean defaults are derived here, never sent.
PLACEHOLDER_PARAM = {
    'robot': ('robot',), 'subject': ('robot',), 'with_particle': ('robot',), 'object_particle': ('robot',),
    'person': ('person',), 'other': ('other',), 'action': ('action',), 'place': ('place',), 'code': ('code',),
    'status': ('status',), 'scenario': ('scenario',), 'compensation': ('compensation',), 'reason': ('reason',),
    'joint': ('joint',), 'action_object': ('action',),
    # approval_kind is the stable value; kind is only the label text when it is not approval_kind's own label.
    'kind': ('approval_kind', 'kind'), 'decision': ('approved',),
    **{name: (name, name + '_text') for name in NUMBER_PARAMS},
}
FIELDS = {code: frozenset(param for _, name, _, _ in string.Formatter().parse(template) if name
                          for param in PLACEHOLDER_PARAM[name])
          for code, template in KO.items()}
COMPENSATION = {
    'NOT_CREATED': '생성되지 않아 정리할 로봇이 없습니다.',
    'REMOVED_OR_ABSENT': '이전 세대 로봇이 제거되었거나 이미 없습니다.',
}


def number_param(value):
    return value if number_value(value) != UNKNOWN else None


def or_default(value, default):
    return default if value is None else str(value)


def message_code(ev, agent):
    if agent:
        code = ev.code if ev.code in AGENT_CODES and ev.code in TEMPLATES else 'AGENT_EVENT'
    else:
        TEMPLATES[ev.code]  # server codes are closed: a missing template raises KeyError
        code = ev.code
    if not agent and ev.code == 'SCENARIO_VERSION_CREATED' and ev.data.get('auto_map_from_number') is not None:
        code = 'SCENARIO_VERSION_AUTO_MAP'
    if ev.code == 'APPROVAL_STALE' and ev.data.get('approval_kind') == 'SCENARIO_ASSIGNMENT':
        code = 'APPROVAL_STALE_ASSIGNMENT'
    if not agent and ev.code == 'ROBOT_DISCONNECTED' and (ev.data or {}).get('simulation') is True:
        code = 'ROBOT_DISCONNECTED_SIM'
    if not agent and ev.code == 'RUN_HANDBACK' and (ev.data or {}).get('reason', 'manual') != 'manual':
        code = 'RUN_HANDBACK_PERIOD_END' if ev.data['reason'] == 'period_end' else 'RUN_HANDBACK_AUTO'
    if not agent and ev.code == 'APPROVAL_DECIDED' and (ev.data or {}).get('auto') is True:
        code = 'APPROVAL_LEASE_AUTO'
    if agent and ev.code in AGENT_CODES and ev.code == 'HISTORY_STORAGE_BLOCKED':
        code = 'AGENT_HISTORY_STORAGE_BLOCKED'
    return code


# Go2 동작 코드 (계약 Go2ActionName) -> 운영자가 쓰는 한국어 이름. 한국어 글에만 쓰고 값 (action) 은 코드 그대로 (12/01).
ACTION_KO = {
    'Damp': '힘 빼기', 'BalanceStand': '균형 서기', 'StopMove': '움직임 멈추기', 'StandUp': '일어서기',
    'StandDown': '엎드리기', 'RecoveryStand': '넘어짐 복구', 'Euler': '몸 기울이기', 'Sit': '앉기',
    'RiseSit': '앉았다 일어서기', 'SpeedLevel': '속도 단계', 'Hello': '인사', 'Stretch': '기지개',
    'Content': '기뻐하기', 'Dance1': '춤 1', 'Dance2': '춤 2', 'SwitchJoystick': '리모컨 전환', 'Pose': '자세 잡기',
    'Scrape': '발 긁기', 'FrontFlip': '앞 공중제비', 'FrontJump': '앞 뛰기', 'FrontPounce': '앞 덮치기',
    'Heart': '하트', 'StaticWalk': '천천히 걷기', 'TrotRun': '달리기', 'EconomicGait': '절약 걸음',
    'LeftFlip': '옆 공중제비', 'BackFlip': '뒤 공중제비', 'HandStand': '물구나무', 'FreeWalk': '자유 걷기',
    'FreeBound': '자유 뛰기', 'FreeJump': '자유 점프', 'FreeAvoid': '자유 피하기', 'ClassicWalk': '기본 걷기',
    'WalkUpright': '두 발 걷기', 'CrossStep': '엇갈려 걷기', 'AutoRecoverySet': '자동 복구 설정',
    'AutoRecoveryGet': '자동 복구 확인', 'SwitchAvoidMode': '피하기 모드 전환', 'CheckMode': '모드 확인',
    'SelectMode': '모드 고르기', 'Greet': '반기기',
}


def action_object(raw):
    """«{동작}을/를». 아는 동작은 한국어 이름 + 맞는 조사, 모르는 값은 예전 글 그대로 («…을»)."""
    if raw in ACTION_KO:
        return ACTION_KO[raw] + particle(ACTION_KO[raw], '을', '를')
    return or_default(raw, UNKNOWN) + '을'


def render_ko(code, params):
    """Korean sentence from a message code and its flat params (the text the server stores)."""
    if code in PLAIN:
        return PLAIN[code]
    kind = params.get('kind')
    if kind is None:
        kind = APPROVAL_LABELS.get(params.get('approval_kind'), '결재')
    robot = or_default(params.get('robot'), '로봇')
    values = dict(
        time=params['time'], robot=robot, subject=particle(robot, '이', '가'),
        with_particle=particle(robot, '과', '와'), object_particle=particle(robot, '을', '를'),
        person=or_default(params.get('person'), '운영자'), other=or_default(params.get('other'), '운영자'),
        scenario=or_default(params.get('scenario'), '시나리오'), kind=str(kind),
        compensation=COMPENSATION.get(params.get('compensation'), '이전 세대 로봇 정리를 확인하지 못했습니다.'),
        decision={True: '승인', False: '반려'}.get(params.get('approved'), '처리'),
        **{key: or_default(params.get(key), UNKNOWN) for key in ('action', 'place', 'code', 'status', 'reason', 'joint')},
        action_object=action_object(params.get('action')),
        **{key: or_default(params.get(key + '_text'), UNKNOWN) for key in NUMBER_PARAMS})
    return values['time'] + ' ' + KO[code].format(**values)


def render(db, ev, *, agent=False, other_user_id=None):
    code = message_code(ev, agent)
    data = ev.data or {}
    # Lookup is tenant-bound; names are frozen into the message at INSERT time.
    def name(model, identifier, column):
        if identifier is None:
            return None
        return text_value(db.scalar(select(column).where(model.org_id == ev.org_id, model.id == identifier)), None)
    compensation = text_value(data.get('compensation'), None)
    approved = data.get('approved')
    raw = dict(
        robot=name(Robot, ev.robot_id, Robot.name), person=name(User, ev.user_id, User.display_name),
        other=name(User, other_user_id, User.display_name), action=text_value(data.get('action'), None),
        copied_from_number=number_param(data.get('copied_from_number')), place=text_value(data.get('name'), None),
        number=number_param(data.get('number')), code=text_value(ev.code, None),
        count=number_param(data.get('count', 1)), status=text_value(data.get('last_status'), None),
        scenario=text_value(data.get('scenario_name'), None), points=number_param(data.get('points')),
        minutes=number_param(data.get('minutes')), step=number_param(data.get('step')),
        compensation=compensation if compensation in COMPENSATION else None,
        reason=text_value(data.get('reason'), None), distance=number_param(data.get('distance_m')),
        battery=number_param(data.get('soc')), temperature=number_param(data.get('temperature_c')),
        joint=JOINT_LABELS.get(data.get('joint')) if isinstance(data.get('joint'), str) else None,
        delta=number_param(data.get('rise_c', data.get('diff_c'))), seconds=number_param(data.get('window_s')),
        kind=text_value(data.get('kind'), None),
        approval_kind=data.get('approval_kind') if data.get('approval_kind') in APPROVAL_LABELS else None,
        approved=approved if isinstance(approved, bool) else None)
    for key in NUMBER_PARAMS:
        raw[key + '_text'] = None if raw[key] is None else str(raw[key])
    if raw['kind'] is not None and raw['kind'] == APPROVAL_LABELS.get(raw['approval_kind']):
        raw['kind'] = None  # the stable approval_kind already says it
    ev.at = ev.at or now()
    stamp = ev.at
    if ev.robot_at is not None and timedelta(0) <= ev.at - ev.robot_at <= timedelta(hours=24):
        stamp = ev.robot_at
    params = {'time': stamp.astimezone(MESSAGE_TIMEZONE).strftime('%H:%M'),
              **{key: raw[key] for key in sorted(FIELDS[code])}}
    ev.message_code, ev.message_params = code, params
    ev.message = render_ko(code, params)
    return ev
