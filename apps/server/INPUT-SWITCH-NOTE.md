분류: 서버 계약 메모 (웹 · 모바일 담당이 읽을 것)
작성: Claude 세션 (오흥재 지시, app-lx) · 2026-11-30
근거: 팀장 11/30 11:42 결정 「입력 장치별 끄기 (키보드 · 조이스틱 · 모바일), 꺼지면 서버가 움직임 명령 거절, STOP 은 늘 지남」
요지: 조직 설정 세 칸 + 화면 cmd 의 source 칸. 꺼진 장치의 움직이는 cmd 는 INPUT_SOURCE_DISABLED 로 거절
상태: 서버 · 계약 구현과 서버 시험 완료. 웹 · 모바일 화면은 아직 source 를 싣지 않음 (아래 「화면이 할 일」)

# 입력 장치별 끄기

## 설정

`GET /api/v1/org/settings` · `PATCH /api/v1/org/settings` (총괄 ORG_ADMIN 만 PATCH, 다른 역할은 403).

| 칸 | 기본 | 뜻 |
| --- | --- | --- |
| `input_keyboard_enabled` | true | 웹 키보드 조종 |
| `input_joystick_enabled` | true | 웹 조이스틱 (게임패드) 조종 |
| `input_mobile_enabled` | true | 모바일 앱 (폰) 조종 |

응답에서는 선택 칸이다 (옛 서버는 안 보냄 → 화면은 true 로 본다). PATCH 에 null 은 거절.

## 서버가 장치를 정하는 규칙

- 앱 세션 (`Authorization: Bearer`, 로그인 `client: 'app'`) 의 cmd 는 늘 `mobile` 로 본다. `source` 를 실었으면 그 장치 스위치도 함께 본다.
- 웹 세션 (쿠키) 의 cmd 는 `source` 값 (`keyboard` · `joystick`) 의 스위치를 본다.
- `source` 가 없는 웹 cmd (지금 웹) 는 키보드 · 조이스틱 둘 다 켜져 있어야 지난다. 하나라도 꺼지면 거절한다 (어느 장치인지 모르니 안전 쪽).
- 세 축이 모두 0 인 cmd (손 뗌) 와 STOP (`t: 'stop'`, HTTP 정지, 음성 정지) 은 스위치와 상관없이 늘 지난다.

## 거절

화면 reply: `ok: false`, `error.code: 'INPUT_SOURCE_DISABLED'`, `error.detail: {status: 403, source: 'keyboard' | 'joystick' | 'mobile'}`.
cmd 는 에이전트로 가지 않는다. 사건 INPUT_SOURCE_DISABLED 가 (로봇 · 사람별로 묶여) 남는다.
설정을 바꾼 직후 잠깐 (권한 스냅샷이 새로 읽히기 전, 보통 수십 ms) 은 `POLICY_STALE` 503 이 올 수 있다. 다음 입력에서 풀린다.

## 화면이 할 일

- 웹: 조종 cmd 에 `source: 'keyboard'` (키 입력) 또는 `source: 'joystick'` (Gamepad API 입력) 를 싣는다. 싣지 않으면 위 규칙대로 둘 중 하나만 꺼도 모두 막힌다.
- 모바일 앱: 따로 할 것은 없다 (Bearer 세션이면 mobile). 실어도 되며 `source: 'mobile'` 이 맞다.
- 거절을 받으면 「설정에서 꺼 둔 입력 장치」 를 알리고 그 장치 입력을 멈춘다. 손 뗄 때 0 입력은 계속 보낸다.

## 막지 못하는 것

- 폰 직결 (LAN 으로 에이전트에 바로 붙는 길) 은 서버를 지나지 않아 이 스위치가 닿지 않는다. 에이전트 쪽 변경이 필요하다.
- 스위치를 끈 순간 이미 에이전트로 간 마지막 움직임은 에이전트의 입력 끊김 정지 (deadman) 로 멈춘다. 서버가 따로 STOP 을 걸지는 않는다.
- 동작 (`action`) · 자세 (`posture`) · 걷기 모드 (`gait`) · 임무 (`run.*`) 는 이 스위치로 막지 않는다. cmd (조종 축) 만이다.
