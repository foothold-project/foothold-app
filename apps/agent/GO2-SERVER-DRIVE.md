# Go2 서버 경유 조종 시험 — 기본 꺼짐

ADR-002의 **명시적으로 선택한 시험 기체**에만 여는 예외다. 웹 담당 운영자 → 개발 서버의 기존 lease/arbiter → 이 PC가 밖으로 연 `fh-agent/2` WS → Go2Sink(`server`) → SDK/DDS 유선 NIC를 사용한다. 이 모드에는 폰 조종 리스너가 없으며, 총괄(ADMIN)도 같은 경로로 실기 조종·STOP을 한다(운영 결정 2026-11-28). 다른 운영자도 같은 조직의 STOP은 가능하다. `RobotSummary.server_drive_allowed`는 경로 표시용 bool이며 조종 권한을 대신하지 않는다.

서버 조종에서는 `Go2Sink.drain`이 전후·옆·회전 속도를 축별로 조절한다. 정지 상태에서 최대 목표(전후 1.5 m/s, 옆 1.0 m/s, 회전 2.5 rad/s)까지 각 축은 2초 동안 일정하게 가속한다. 조합 키에서도 같은 비율을 적용한다. 키를 떼거나 목표 속력을 낮추면 최대에서 0까지 0.3초가 걸리는 비율로 감속한다. 반대 방향을 누르면 먼저 0까지 감속한 뒤 새 방향으로 가속한다.

STOP·비상 정지·잠금·승인 회수·연결 끊김·입력 watchdog/deadline 만료·정지 판정 실패는 램프를 거치지 않고 즉시 0 + `StopMove`를 요청하고, 기존 정지 실측·해제·새 중립 관문을 유지한다. SDK 요청 성공은 실제 기체 정지 확인을 대신하지 않는다.

**조종 입력 끊김 (팀장 11/30 23:29 결정, 순정·START·AME2 같은 규칙).** 원입력이 0.30초 넘게 비면(`output_input_stale`) 속도만 0으로 하고 그 자리에 선다. 정상 출력 경로가 `Move(0)`·`StopMove`를 보내지만 STOP 잠금(`latched`·lock 줄·세션 stall)은 걸지 않고, 새 입력이 오면 잠금 풀기 없이 이어 간다. 기록은 `GO2_LOCK kind=stop cause=output_input_stale` 한 줄이다. 5초 넘는 공백은 조종이 끝난 것으로 보며 로봇은 선 채로 두고, 조종권 해제는 서버 몫이다(에이전트는 0만 유지). 세션 Core의 `input_deadman`(0.3초)은 지금도 다음 움직임 전에 손 뗌(0) 한 번을 받는다. SDK 쪽 멈춤(`output_apply_stalled`·`output_drain_stalled`)은 입력 끊김이 아니므로 지금처럼 잠근다. STOP 잠금은 앱 STOP과 조종권 상실 때 건다. 리모컨 활동 중에는 입력 끊김 정지도 내지 않는다(리모컨 우선). 모의 SDK 시험만이며 실기 미확인이다.

**같은 조종권자 재연결 (mai 11/30 23:57 결정).** 연결이 끊겼다 다시 붙고 승인을 새로 받는 것만으로는 STOP 잠금을 남기지 않는다. 끊기는 순간(소켓 닫힘·재시도 닫힘·`link_lost`) 같은 사용자 조종권이 있고 Core 잠금·앱 STOP·출력 멈춤이 없었을 때만 후보가 된다. 다시 붙는 동안 로봇은 0으로 서 있고 잠금은 지금처럼 걸린다. 마지막 서버 프레임부터 5초 안에 다시 붙고, 다시 붙은 뒤 5초 안에 같은 기체(NIC·serial·승인 재검사, 새 출력 활성)와 서버가 알려 온 같은 lease가 확인되면, 에이전트가 서버 unlock과 같은 관문(잠금 세대 CAS·출력 멈춤·신선한 실측 정지·신원 재검사 `ResumeGate`)으로 0.2초 간격 내부 잠금 풀기를 시도한다. 끊긴 뒤 연결·승인 자체가 거는 잠금(`link_lost`·`connection_changed`·`transport_closed`·`shutdown`·`approval_replaced`, 승인 바뀜에 따른 출력 순번 바뀜) 밖의 잠금(앱 STOP·SDK 멈춤·출력 고장·신원 바뀜·`feedback_lost`(넘어짐·기울기·상태 끊김) 등)이 하나라도 끼거나, 5초를 넘기거나, 다른 lease·다른 조종 주체이면 후보를 지우고 지금처럼 명시적 잠금 해제를 기다린다. 이어 간 뒤에도 Core의 손 뗌(0) 한 번 관문은 유지한다. 모의 SDK·세션 시험만이며 서버 쪽 표시와 실기는 미확인이다.

## 앱 조종권이 없을 때와 리모컨 동작

서버 경유와 전화 직결 모두 앱 조종권이 없으면 자동 STOP을 보내지 않는다.
조종권 반납·연결 단절 때는 기존 일반·비상 두 출력 경로에서 각각 한 번 정지한다.
새 세대의 동일 기체 Low/Sport 자료로 정지가 확인되면 반복을 끝낸다. 확인되지 않으면
`STOP_RETRY_S` 간격으로 재시도하되, 조종권을 잃은 때부터 `QUIET_STOP_MAX_S=1.0`초
안에서만 새 RPC를 시작한다. 이미 실행 중인 SDK 호출의 반환 시간은 이 상한으로
취소할 수 없다. 종료한 정지는 이후의 자료 만료·관절 dq 잡음·움직임으로 재개하지 않는다.
새 조종권을 받으면 기존 STOP·정지 확인·잠금 해제·새 중립 규칙으로 돌아간다.
명시 STOP과 비상정지는 조종권이 없어도 즉시 기존 우선 경로를 사용한다.

**앱 STOP과 손에 쥔 리모컨 (팀장 11/30 23:15 결정, 11/28 「조이스틱 전진이든 앱 STOP이 먹어야」를 대체).**
손에 쥔 리모컨이 이긴다. 앱 STOP 잠금 중이라도 리모컨 막대를 움직이면 로봇이 따르고, 손을 떼면 서며
앱 잠금은 그대로 남는다. 앱에서 온 움직임(화면·키보드·모바일·음성·임무·정책 명령)은 앱 STOP 한 번이면 바로 0이고,
잠금 중 앱 입력은 무시하며 명시적 잠금 해제(«조종 시작»)로만 푼다. 순정 경로(`go2_direct/sink.py`)도 이 규칙이다:
앱 STOP(`_operator_stop`) 중 손에 쥔 리모컨 활동(막대·키, hold 0.5초. 리모컨 동작 상태 코드 1001·1002·2006만으로는 양보하지 않음)이 있는 동안 일반·비상 두 출력 경로 모두 `Move(0)`·`StopMove`를
보내지 않고, 화면 사유는 «리모컨 조종 중이라 화면 조종은 멈춰 있습니다 (앱 정지 잠금은 그대로 · 조종 시작으로 풀기)»다.
리모컨 활동이 끝나면 두 경로가 같은 STOP 세대라도 정지 출력을 새로 한 번 보내고(서 있어도 생략하지 않음) 기존 재시도로 돌아간다.
연결 프로그램 종료(`close`)와 출력 고장(`_fail` 뒤 비상 정지)의 정지는 앱 STOP과 달리 지금처럼 리모컨이 움직여도
계속 보낸다(고장이면 서는 쪽). START 실행기(`runner_cpp`, APP-MOVES.md 5번)는 별도 가지 `local/remote-first-1130`(d8502e02)에서 같은 규칙으로 바꿨다.
둘 다 모의 SDK·실행기 시험만이며 실기 미확인이다.

`SportModeState.error_code`의 1001·1002·2006은 **공식 정의 없음, 실측 근거**로
리모컨 동작 상태로 인정한다. RS-REMOTE-STOP/RS-REMOTE-STATES의 관측은
1002가 L2+A 뒤, 1001·2006이 리모컨 조작 뒤 나타났다는
범위다. 정확한 자세·펌웨어 열거값의 뜻을 확정한 것이 아니다.
2010은 리모컨 동작이 아니라 **순정 Classic 상태값**이다 (11/30 trace 조사, Go2 X 1.1.15:
리모컨 START+RIGHT·실행기 Classic 넘김 직후 100 → 2010, LEFT·RIGHT로 100 복귀, Classic 중 내내 2010).
2010은 건강한 상태값으로 인정하되 앱 이동 출력을 막지 않는다 (`remote.py` `FACTORY_GAIT_STATES`. 막히던 것은 팀장 11/30 23:50 실기 확인, 고친 판은 실기 미확인).
[공식 상태 문서](https://github.com/unitreerobotics/unitree_ros2#1-sportmode-state)의
`mode`와 [sport API 번호](https://github.com/unitreerobotics/unitree_sdk2_python/blob/master/unitree_sdk2py/go2/sport/sport_api.py)는 이 상태값과 별개다.
리모컨 세 값은 오류 잠금·feedback_lost를 만들지 않으며, 앱 이동 출력을 차단하고 기존
장치 상태 줄에 «리모컨 동작 중»을 표시한다. 신선한 동일 기체 자료 관문과
모르는 값의 기존 오류 처리는 유지한다. 상태와 조용히 시작/끝 기록은 전환 때만 남긴다.
`consume()`의 보행 가능 판정과 `healthy()`의 자료 건강 판정은 별개다. 서버·setup·
전화 직결 루프의 피드백 상실 판정에는 건강도를 쓰고, 엎드림 등 보행 불가 자세를
보행 가능으로 바꾸지 않는다. 전화 직결의 조종권 없음과 반납 뒤 정지 정책도 동일하다.

안정된 앉음(`mode=10`, progress·기울기 관문과 기존 still 조건 충족)은 정지 확인과
새 조종권의 stop_ref 확인에 쓴다. 기존 RiseSit 단추로만 고수준 복구를 허용하며,
실제 리모컨 입력·명시 비상정지가 활성인 동안에는 거부한다. 앉음에서 RecoveryStand·
다른 실행 동작·동작 시험 StopMove 거부는 유지한다. 일반 «일어서기» 경로는 바꾸지 않는다.
어중간한 앉음·전환 중 자세·still=false는 이번 복구 대상이 아니다.
STOP에 Damp를 추가하지 않고 lowcmd를 쓰지 않으며 속도·dq 문턱도 바꾸지 않는다.
조종권을 가진 일반 STOP 상태에는 기존 dq 잡음에 따른 #479 재개 영향이 남는다.
이 변경은 모의 DDS/SDK 시험이며 실로봇·실폰 검증과 배포는 별도다.

## 조종 시간과 엎드린 상태

노트북 연결 프로그램은 연결·승인이 유효하면 **전체 조종 시간 상한 없이** 이어진다. 서버는 계속 60초마다 최대 30분짜리 승인 표식을 갱신하며, 같은 연결·NIC·기체의 갱신은 Gate와 일반·비상 두 `SportBoundary`의 단조 시계 기한에 함께 반영한다. 30분은 표식 하나의 유효 기간이지 세션 전체 제한이 아니다. 승인 갱신은 조종권이나 잠금 해제를 만들지 않는다. STOP·비상 정지·잠금·승인 회수·연결 및 입력 watchdog·NIC/기체 변경 검사는 유지한다. 수동 파일 승인으로 실행하는 옛 개발 진입점은 파일의 만료를 그대로 지킨다.

신선한 일치 기체의 LowState와 SportModeState(수신 후 200 ms 이내)를 함께 사용한다. Unitree 공식 [ROS 2 Sportmode state 표](https://github.com/unitreerobotics/unitree_ros2#1-sportmode-state)의 mode **5=lieDown**, **0=idle/default stand·1=balanceStand·3=locomotion**, **6=jointLock**, **8=recoveryStand**를 기준으로 한다. 자세는 mode·높이·progress·기울기로 판단하며 V2의 운동 상태 번호(`error_code`)에 묶지 않는다. 서 있음은 높이 0.20~0.50 m·progress=0·기울기 60도 미만, 엎드림은 mode 5와 유효 높이 0~0.50 m·progress=0·기울기 60도 미만을 확인한다. mode 8 또는 알려진 자세의 progress 진행 중은 TRANSITIONING, 누락·오래됨·모르는 mode는 UNKNOWN이다. **이동 허용은 별도**로 기존 mode 0·1·3과 허용 번호 0/100(100은 서버 source에서만) 등 모든 기존 관문을 유지한다.

걸을 수 있는 자세로 확인되지 않은 동안(엎드림·관절 잠금·전환 중·UNKNOWN·측정 공백 포함)은 웹의 이동 입력을 0으로 처리하고 비영 `Move`를 보내지 않는다. 실측으로 정지한 엎드림(Go2 X의 mode 0·높이 0.15 m 미만 포함)이나 앉음(mode 10)을 확인하면 시작·재연결·STOP·종료 중 두 출력 경로 모두 sport 호출을 생략한다. 이때도 잠금은 즉시 걸리며 정지 확인에는 새 세대의 센서 증거가 필요하다. 이 자세에서 움직임을 감지하면 즉시 `StopMove`를 시도한다. 진행 중인 동작 RPC와 그 반환 전 센서 표본으로는 정지 출력을 생략할 수 없다. 관절 잠금·전환 중에도 `StopMove`를 사용한다. UNKNOWN에서 기존 안전 경로의 `Move(0)`·`StopMove` 시도는 유지하지만 정수 거부 응답은 연결 종료로 치지 않는다. **걸을 수 있는 자세로 확인된 때의 정지 거부**, SDK 예외·잘못된 응답 형식은 기존처럼 실패다. 연결·카메라·라이다·지도 수명은 자세 때문에 종료하지 않는다. `state.posture={state,mode}`를 서버를 거쳐 화면으로 보고하며, 오래된 측정은 UNKNOWN이다.

생략에 들어갈 때 `GO2_STOP_SKIPPED 엎드림이라 정지 명령 생략`(앉음은 «앉음이라 정지 명령 생략»)을 한 줄 기록한다. 일반·비상 출력과 반복 STOP 세대가 같은 생략 상태를 공유하며, 움직임·측정 만료 등으로 생략이 끝났다가 다시 들어오거나 엎드림과 앉음이 바뀔 때만 새로 기록한다.

서 있음(mode 0·1·3)과 서서 관절 잠금(mode 6)에서도, 각 출력 경로가 현재 STOP 세대의 첫 정지 명령을 보낸 뒤 같은 기체·같은 세대의 신선한 LowState와 SportModeState로 정지를 확인하면 `Move(0)`·`StopMove` 반복을 모두 멈춘다. 기존 정지 문턱과 동작 RPC 진행 중/반환 뒤 새 sport 표본 관문을 그대로 사용하며, 잠금과 목표 속도 0은 유지한다. 진입 때 `GO2_STOP_HELD 정지 확인 — 정지 명령 반복 멈춤`을 두 경로가 공유해 한 줄 기록한다. 독립 비상 worker는 멈춘 동안에도 매 감시 주기에 증거를 다시 확인하며, 움직임·표본 만료·기체 신원 충돌·RPC 이후 표본 없음이면 다음 감시 주기에 정지 출력을 재개하고 미확인 동안 기존 0.20초 간격으로 `StopMove`를 재시도한다. 재개 때 `GO2_STOP_RESUMED`와 이유를 한 줄 기록한다. 새 STOP 세대·명시적 비상정지·force는 이 서 있는 상태의 출력 멈춤과 무관하게 즉시 송신을 시도하며, 새 세대는 양쪽 경로가 각각 한 번 송신한다. 낮은 자세의 기존 생략 정책과 리모컨 우선·자세 회복·동작 실행 대기 관문은 유지한다. worker의 0.02초 주기는 실제 기체 정지 시간 보장이 아니며, 리모컨과의 실제 경합과 정지 시간은 실기 미확인이다.

mode 6은 높이 0.20~0.50 m·progress=0·기울기 60도 미만과 기존 실측 정지 기준을 모두 확인하면 **서서 관절이 잠긴 복구 가능 상태**로 구분한다. 이동은 허용하지 않는다. 기존 웹이 TRANSITIONING일 때 두 자세 단추를 잠그므로 표시 계약은 `UNKNOWN, mode=6`을 유지하고, 내부 판정으로 «일어서기»·«엎드리기»를 모두 허용한다. mode 7(damping)은 이 상태나 엎드림으로 추정하지 않는다.

## 일어서기·엎드리기

담당 운영자의 현재 연결 조종권과 유효한 실기 승인만 허용한다. 잠긴 채 엎드린 로봇도 조종권을 받으면 일어서기를 요청할 수 있으며, 자세 명령 자체가 이동 잠금을 풀지는 않는다. 서버의 마지막 명령/적용 속도 0, 에이전트의 입력·출력·램프 속도 0과 신선한 기존 실측 정지 기준을 모두 통과해야 한다. 실행 중인 자세 요청이 있으면 다음은 BUSY로 거부한다. 요청을 자동 재시도하지 않는다.

- `stand_up`: LYING → `StandUp()` → 새 측정의 STANDING 또는 서서 잠긴 mode 6·정지 확인 → `BalanceStand()` → 그 뒤의 새 mode 1·3 및 이동 허용·정지 확인으로 성공. 처음부터 서서 잠긴 mode 6이면 `StandUp`을 반복하지 않고 `BalanceStand`부터 실행한다.
- `stand_down`: STANDING 또는 서서 잠긴 mode 6·정지 확인 → `StopMove()` → `StandDown()` → 그 뒤의 새 mode 5·정지 확인으로 성공. 걸을 수 없는 mode 6의 StopMove 정수 거부는 자세 변경을 막지 않으며 신선한 정지·자세는 다시 확인한다. 전원을 끄기 전 이 성공과 실제 자세를 확인한다.
- 실행 중 STOP은 독립 경로에서 **`StopMove`만** 보내고 남은 자세 단계를 취소한다. 이미 진행 중인 RPC/기체 자세 전환의 물리 중단은 보장하지 않는다. STOP 후 mode 6에 서 있어도 두 자세 명령으로 다시 진행할 수 있다. `Damp`와 다른 동작은 호출하지 않는다. 승인·조종권·연결 상실과 watchdog은 즉시 실패로 끝내고 이동 잠금을 유지한다. 자세 작업 중 UNKNOWN·짧은 측정 공백은 기존 승인·신원·watchdog이 유효한 동안 **최초 요청의 15초 시한까지 기다리며**, 신선한 측정이 돌아오면 이어간다. 시한은 새 측정으로 늘리지 않는다.

SDK 근거는 고정 Python SDK [SportClient](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/unitree_sdk2py/go2/sport/sport_client.py)의 StandUp(1004)·BalanceStand(1002)·StandDown(1005)·StopMove(1003)와 공식 [Go2 기본 예제](https://github.com/unitreerobotics/unitree_sdk2/blob/main/example/go2/go2_sport_client.cpp)의 normal_stand/BalanceStand 분기다. 위 순서는 이 API 의미를 이용한 구현 정책이며 펌웨어별 자세 도달 시간과 전원 종료 자세는 **실기 미확인**이다. RPC 코드 0만으로 완료라고 보고하지 않는다.

화면은 `posture` 메시지에 `id,robot,lease_id,action`을 보내고, 서버는 권한 확인 후 `request_id,lease_id,action`을 에이전트에 전달한다. `state.posture_result`는 `{request_id,action,status,code,sdk_code}`이며 RUNNING/SUCCEEDED/REJECTED/FAILED와 원본 정수 SDK 거부 코드를 보고한다. BalanceStand 후 새 mode 1·3과 정지로 서기는 확인됐지만 운동 상태 번호가 이동 허용 밖이면 기다리다 TIMEOUT으로 끝내지 않고 `FAILED/STOOD_NOT_WALKABLE`로 구분한다. SDK 호출 자체는 성공했으므로 sdk_code는 0이며 이동 잠금을 유지한다. 웹은 «로봇은 섰지만 걷기 허용 상태가 아닙니다. 현장에서 로봇 상태를 확인하세요.»를 표시한다. 이 결과 때에도 mode·운동 상태 번호·높이를 journal에 한 줄 남기며 STOP이 쓰는 메모리 잠금 안에서 기록하지 않는다. 계약은 `apps/contracts/models.py`와 생성 TS/Schema가 정본이다. 완료·실패 뒤 이동은 기존 실측 정지 → 명시적 잠금 해제 → 새 중립 입력을 다시 거친다.

노트북 journal에는 보고 루프가 관측한 **mode 또는 운동 상태 번호가 바뀔 때만** `GO2_POSTURE mode=5 motion_state=1004 height_m=0.10` 형식으로 한 줄을 남긴다. 예제 숫자는 가짜 값이다. 높이는 그 줄에만 소수 두 자리(cm)로 싣고, 높이 변화만으로는 새 줄을 만들지 않는다. 기체번호·주소·토큰·SDK 원문을 넣지 않는다. 높이가 잘못된 값이면 숫자 -1로 기록한다. DDS 콜백/캐시 잠금 안에서 journal을 쓰지 않는다.

### 2026-11-16 #366 최초 소프트웨어 검증

`env -i`의 독립 시험 환경에서 agent setup·Go2 직접 출력·서버 조종·기존 Core·STOP·link·stall 회귀 **579개**, 서버 posture·server-drive·기존 realtime·계약 회귀 **143개**, 계약 시험 **234개** 통과. 계약 생성물 **296개 일치**, 계약 TS 타입 검사 통과. 새 자세 시험은 에이전트 30개·서버 18개·계약 13개이며 위 숫자에 포함한다. 가짜 시계의 실제 `SportBoundary` 2개에 62분간 갱신 후 비영 Move와 회수 후 차단, 엎드린 채 실제 출력 스레드·전송·관측·지도 유지, 동작 순서·실측 확인·중복·STOP/RPC 경합을 검사했다. 기존 Core 셀프테스트 기대값은 바꾸지 않았다. 설치 화면의 «먼저 세워 주세요» 문구 시험만 새 동작에 맞췄다.

추가 속도 회귀는 **13개 통과**. `test_speed_1p5.py::test_shipped_web_transform_through_physical_hub_to_fake_sdk`의 세 경우는 시험 도구가 웹 TypeScript의 `as keyof`를 JavaScript에 남겨 Node에서 SyntaxError로 실패했다. 기준 커밋 `c2b2c76`의 에이전트 소스로도 동일 **3개 실패**를 재현했으며 이 작업에서는 웹·속도표·그 시험 도구를 수정하지 않았다. 실기·DDS 참가·설치본 교체·서버 배포는 수행하지 않았다. 펌웨어별 자세 확인과 현장 STOP 효과 검증, 두 모델 안전 검토 및 통합 검증이 남는다.

### #366 사후 B1·B2 수정 검증

`dev` 기준 `574d509`에서 자세/이동 허용 분리·mode 6 복구·15초 내 측정 공백 대기를 수정했다. `env -i`에서 에이전트 setup·Go2·Core·STOP·link·stall **601개**, 서버 posture·server-drive 네 파일 **112개**, 계약 **234개** 통과. 계약 생성물 **296개 일치**. 에이전트 자세 시험은 기존 수정 포함 **52개**이며 B1·B2 추가 회귀 22개가 위 숫자에 포함된다. error_code 1004·1005·uint32 최댓값에서 엎드림/기타 자세 연결 유지와 이동 차단, mode 6의 중간 단계 및 직접 두 자세 명령, 200 ms 초과 공백 후 재개·15초 만료·STOP 후 재요청, mode/운동 상태/높이 변경 숫자 기록을 확인했다. 시간 제한 제거·SDK 승인 경계·기존 Core·속도표·램프·웹·계약은 변경하지 않았다. 기존 STOP 회귀의 UNKNOWN 상태 `Move(0)`+`StopMove` 호출 순서도 유지했다. 실기·DDS 참가·설치본/서버 교체는 하지 않았으며 실제 펌웨어의 mode·운동 상태 번호·높이와 자세 전환 효과는 다음 현장에서 확인해야 한다.

### #368 사후 N1·결과 문구·종료 시험 검증

`dev` 기준 `de45001`에서 journal 조건을 mode·운동 상태 번호 두 값으로 줄였다. 가짜 시계의 50 Hz·10초·높이 잡음 500개 샘플에서 기록은 **1줄**이다. 서기는 확인됐지만 이동 허용 번호가 아닌 경우는 `STOOD_NOT_WALKABLE` 결과와 숫자 journal 한 줄로 구분한다. 기존 계약의 code 문자열을 사용하며, 웹은 승인된 문구 매핑 한 줄과 FAILED/REJECTED 표시 시험만 추가했다.

`env -i` 에이전트 Go2/setup/Core/STOP/link/stall 회귀 **605개**, 웹 타입 검사와 `serverdrive.test.tsx` **32개** 통과. 계약 생성물 **296개 일치**. 자세 시험 56개에는 journal 상한·새 결과 구분·journal 대기 중 독립 STOP 시험이 포함된다. 서버·계약 모델과 나머지 웹은 변경하지 않았다.

종료 순서 문제는 수정 전 `574d509`의 에이전트 소스를 따로 읽어 같은 기존 WS 시험을 3개 매개변수 × 20회(두 프로세스) 실행해 **58개 통과·2개 실패**로 재현했다. 둘 다 마지막 두 호출이 StopMove→Move(0)로 끝나던 기존 순서 오류다. 정상 0 출력 틱 두 번을 종료 전에 허용하는 모의 스케줄에서도 수정 전 기존 검사는 3개 실패, 수정 후 검사는 3개 통과했다. STOP 출력 경로는 변경하지 않고 시험만 새 zero/StopMove 증거를 두 경로에서 0.25초 안에 확인하게 했다. 잠금 관측 이후 두 경로의 비영 Move 0건·Core/출력 잠금·목표 0 검사는 유지한다. 수정 후 일반 반복 **30개 모두 통과**했으며 이는 가끔 실패할 가능성이 영구히 없다는 보장은 아니다. 실기·DDS 참가·설치본/서버 교체·재시작은 수행하지 않았다.

## 노트북 연결 프로그램으로 시작

대상은 **Ubuntu 22.04·24.04 Desktop x86_64 노트북**이다. 연결 프로그램은 Go2에 랜선으로 연결한 노트북에서 실행하며 Wi-Fi 인터넷은 유지한다. 배포 담당자가 서버 주소를 넣어 만든 설치 파일 하나를 제공한다. 운영자는 Python·터미널·서버 주소를 입력하지 않는다.

1. 웹 **+ 로봇 연결하기 → 새 로봇 추가**에서 설치 파일을 받는다. 받은 `foothold-robot_…_amd64.deb`를 **더블클릭 → 설치**한다. 설치 관리자가 비밀번호를 요청하면 입력한다. Python 3.10·고정 wheel은 파일에 포함되며 시스템 Python이나 apt 저장소를 바꾸지 않는다. 정상적인 Ubuntu Desktop 기본 라이브러리를 사용하며 설치 중 다운로드는 하지 않는다. 활성 로컬 그래픽 세션에서는 설치가 끝나면 사용자 권한으로 실행을 시도한다. 화면이 열리지 않으면 앱 목록의 **FOOTHOLD 로봇 연결** 아이콘을 누른다.
2. 랜선을 Go2와 기체 전용 유선 어댑터에 꽂는다. 주소창·탭 없는 **FOOTHOLD 로봇 연결** 창에서 찾는 상태를 확인한다. 이미 실행 중일 때 아이콘이나 웹의 **노트북 연결 프로그램 열기**를 누르면 기존 연결 화면을 다시 연다. 유선 주소가 없으면 **기체에 꽂은 유선 선택 → 유선 연결 설정**을 누른다. 비밀번호 창이 뜨면 확인한다. 인터넷에 쓰는 유선·Wi-Fi·가상 연결은 설정 대상에서 제외한다. 전용 프로필에 중복 후보를 피한 `192.168.123.200~254/24`만 지정하며 기본 경로·DNS는 추가하지 않는다. NetworkManager의 주소 충돌 검사를 통과해야 켜진다. 설정할 수 없으면 화면의 접힌 **직접 설정하는 법**을 펼친다.
3. **Go2 기체번호 찾음**과 QR·6자리 코드가 나오면 로그인한 담당 운영자의 웹에서 **+ 로봇 연결하기 → 새 로봇 추가 → 노트북 화면의 코드 넣기 → 이름** 순서로 등록한다. **서버 연결됨**이 되면 노트북의 **서버 웹 열기**를 누른다. 설치 때 넣은 HTTPS 서버의 첫 화면만 평소 기본 브라우저로 열리며, 경로·연결 코드·토큰은 붙이지 않는다. 다음부터는 저장된 연결로 바로 연결하며 새 코드를 자동 발급하지 않는다. 로그인할 때 저절로 켜지고, 노트북 화면의 **로그인하면 자동으로 켜기**를 끄면 다음 로그인부터 실행하지 않는다.

창은 설치된 Chrome → Chromium(스냅 포함) → Edge 순서(Linux), Edge(Windows)로 앱 모드를 사용하고 창 크기는 720×820이다. 없거나 실행 파일을 시작할 수 없으면 기본 브라우저를 사용한다. 개인 브라우저의 로그인·설정과 섞이지 않도록 전용 `browser-profile`을 프로그램 상태 폴더(Linux: `$XDG_CACHE_HOME/foothold` 또는 `~/.cache/foothold`, Windows: `%LOCALAPPDATA%/foothold/cache`) 아래에 둔다. 스냅 Chromium은 접근 가능한 자체 상태 폴더 `~/snap/chromium/common/foothold/cache` 아래에 둔다.

웹의 **노트북 연결 프로그램 열기**는 `foothold-robot://open`으로 설치한 프로그램을 연다. 링크 값과 추가 인자는 전부 버리므로 주소·토큰·실행 옵션을 전달하지 않는다. Linux는 설치된 `.desktop`의 전용 링크 형식으로, Windows는 사용자 범위 링크 등록으로 연결하며 관리자 권한은 필요하지 않다. Windows에서 지울 때는 압축을 푼 폴더나 설치 폴더의 **연결 프로그램 제거.cmd**를 실행한다. 실행 중인 설치본에 정상 종료를 요청하고 종료를 확인한 뒤, 모든 설치 버전·링크 등록·바로가기와 실행한 폴더를 지운다. 종료를 확인할 수 없으면 삭제를 중단하므로 프로그램을 종료한 뒤 다시 실행한다. 연결 키는 남는다.

코드는 10분·1회용이다. 연결 키는 `~/.config/foothold/agent.json`에 기존 0600·소유자·단일 링크·원자 교체 규칙으로 저장한다. `~/.config/foothold/go2-agent.env`는 읽지도 고치지도 않는다. 지울 때는 화면의 **프로그램 종료** 후 Ubuntu Software/앱 센터의 설치됨 목록에서 **FOOTHOLD 로봇 연결**을 제거한다. 앱·시스템 자동 시작·사용자 서비스 파일은 제거되지만 연결 키와 사용자 자동 시작 선택은 남는다. 다시 설치하면 이어진다. 만든 전용 네트워크 프로필도 남으며 필요하면 Ubuntu 설정의 해당 유선 프로필만 삭제한다.

**현재 7번에 해당하는 승인 동작:** 2026-11-11 `8f08d0d`부터 폰의 현장 안전 확인 3개 체크는 없어졌다. 서버가 유효한 연결·heartbeat·서버 전체 허용 설정을 확인해 자동으로 `field_approval`을 보내며, 에이전트는 기존 NIC·실측 serial·만료 검사를 통과한 뒤에만 조종 SDK를 만들고 **잠긴 상태**로 시작한다. STOP → 조종권 → 신선한 실측 정지 → 명시적 잠금 해제 → 새 중립 입력 순서는 유지한다. 만료·승인 해제·NIC/serial 충돌·단절 시 기존 정지·잠금 규칙을 따른다. 연결·설치 완료는 실기 이동 검증이 아니다.

실제 실행은 적합한 전용 NIC가 확인된 뒤 DDS domain 0의 읽기 구독에 참가한다. 현장 담당자가 시험 공간과 비상 정지를 확보하고 다른 실기 조종 프로그램을 종료해야 한다. `0-0` serial·신원 충돌은 자동 예외 없이 거부한다. 배포 담당자는 기존 pairing/서버 전체 허용 설정을 별도 배포 절차로 준비해야 하며, 설치·Git push·PR은 서버 교체나 실기 실행 승인이 아니다.

<details>
<summary>옛 Python·터미널 설치와 실행 (개발·복구 참고)</summary>

### 옛 터미널 설치·실행 절차 (개발·복구 참고)

실기 연결은 **담당 운영자**가 폰에서 진행한다. 총괄은 실기 목록과 상태를 읽기만 한다. 배포 담당자는 먼저 pairing/현장 승인 서버와 폰 화면을 통합하고, 별도 배포 절차에서 서버 전체 스위치 `FH_SERVER_DRIVE_ENABLED=1`을 설정한다(기본 꺼짐). 이 env가 **없을 때만** 기존 `FH_SERVER_DRIVE_ROBOTS` 목록을 읽으며 wildcard는 계속 거부한다. 어느 설정이든 로봇별 유효한 현장 승인이 함께 필요하다. Git push·PR은 서버 설정 변경·재시작·실기 실행 승인이 아니다.

1. 두 모델의 안전 검토와 통합 후 현장 담당자가 시험 공간과 비상 정지를 확보한다. 기체 전용 유선 NIC를 연결하고 Wi-Fi 인터넷은 유지한다. 다른 실기 조종 프로그램은 종료한다. 설치 담당자가 검토된 CPython 3.10 x86 환경에 `./apps/agent[setup,go2-readonly]`를 설치한다(추가 화면 의존성 `qrcode==8.2`, 연결 `websockets==15.0.1`). SDK·DDS wheel 고정값은 아래 설치 기록을 따른다.
2. 첫 실행에만 서버의 HTTPS 원점 주소를 지정한다. 토큰·UUID·승인 JSON·NIC 이름은 입력하지 않는다. 다음부터는 두 번째 명령만 실행한다.

   ```sh
   PYTHONPATH=apps/agent python -m foothold_agent.setup --server https://control.example.invalid
   # 이후 실행 (저장된 연결 사용)
   PYTHONPATH=apps/agent python -m foothold_agent.setup
   ```

   실제 실행은 DDS domain 0의 **읽기 구독**에 참가하므로 현장 실행 권한을 확인한 뒤 한다. 기본 화면은 `http://127.0.0.1:9611`에만 열린다. `--port`로 변경할 수 있으나 8453/8792/5190/5191/8870/9430은 거부한다. `--no-browser`는 자동 브라우저 열기만 생략한다. `--wheel-dir`는 기존 preflight wheel 보관 위치다.
3. 프로그램은 커널 메타데이터만 조회해 물리 유선 NIC 중 UP·기체 전용 `192.168.123.0/24` 주소·기본 경로 없음인 후보를 고른다. 네트워크 설정 변경·ping·ARP 스캔은 하지 않는다. 후보가 여럿이면 발견된 후보 중 `--nic`로 하나를 고른다. 기체 주소와 같은 호스트 주소, Wi-Fi·가상 NIC·다른 IPv4 대역과 공유하는 NIC는 거부한다.
4. 읽기 전용 DDS 두 구독자로 신선한 serial을 읽고, 노트북 화면의 기체번호·QR 또는 6자리 코드를 폰에서 확인한다. 로그인된 폰의 **+ 로봇 연결하기 → 새 로봇 추가 → 이름 → 등록**을 진행한다. QR에는 `foothold-pair:<6자리>`만 있고 주소·비밀은 없다. 코드는 10분·1회용이다. 만료·이미 소비됨·신원 충돌은 재실행하여 새로 시작한다.
5. 토큰은 프로그램이 한 번 받아 `~/.config/foothold/agent.json`에 자동 저장한다. 파일은 소유자 일치·0600·정규 파일·단일 링크, 전용 폴더는 0700을 요구하며 symlink는 거부한다. 임시 파일을 fsync한 뒤 원자적으로 교체한다. `~/.config/foothold/go2-agent.env`는 **읽지도 고치지도 않는다**. `--config`는 별도 비공개 절대 경로를 쓰는 시험/복구용이다. 토큰은 화면·로그·명령줄·환경변수에 출력하지 않는다. 기존 연결의 serial과 현재 실측 serial이 다르면 저장된 연결을 덮지 않고 거부한다.
6. 기존 preflight가 자동 실행되고 노트북에 초록/빨강이 표시된다. 서버에는 기존 장치 상태의 **연결 프로그램 자동 점검** 항목(`go2-preflight`)으로 같은 판정을 보낸다. 점검 실패는 조종 SDK 생성을 막는다. 등록만 된 상태에서는 읽기 전용 구독만 있고 SportClient·Move·물리 STOP 객체가 없다. 읽기 전용의 논리 잠금은 물리 정지 확인이 아니다.
7. 2026-11-11 `8f08d0d` 이후 폰의 안전 확인 3개 체크는 없다. 서버는 유효한 연결·실시간 heartbeat·서버 전체 허용 설정을 확인해 자동 승인을 보낸다. 서버의 유효한 `field_approval`을 받은 뒤 프로그램이 현재 NIC·실측 serial·최대 30분 만료를 기존 승인 JSON과 같은 검사로 확인하고 내부 승인 표식을 만든다. 그 뒤에만 조종 SDK를 만들며 **잠긴 상태**로 시작한다. 웹 STOP → 조종권 → 신선한 실측 정지 → 명시적 잠금 해제 → 새 중립 입력을 거쳐야 움직인다.
8. 만료·승인 해제·NIC/serial 충돌·WS 단절·서버 ping 끊김은 기존 STOP·잠금 후 읽기 전용으로 돌아간다. 같은 승인 재전송·재연결만으로 조종 모드가 복구되지 않는다. 사용한 승인 만료 시각을 비밀 없이 같은 0600 파일에 기록하므로 **프로그램을 다시 실행한 뒤에도 서버의 새 자동 승인이 필요하다**. 새 승인이 와도 조종권·실측 정지·해제·중립 순서는 다시 필요하다.

**기체번호 없는 로봇 연결:** Ubuntu에서 DDS serial이 `0-0`이면 연결 창에 로봇 몸 `.161`의 MAC과 유선 이웃 주소를 표시한다. «이 로봇 맞음»을 누르기 전에는 서버 등록·연결을 시작하지 않는다. `.161`의 유효한 MAC은 필수이며 `.18` 누락·추가 이웃은 화면에 표시해 사람이 판단한다. Windows의 `0-0` 연결은 이번에 미지원이다. MAC·serial 충돌 뒤에는 원인을 해결하고 프로그램을 다시 실행한다.

</details>

## 연결 해제 뒤 다시 연결

서버가 저장된 토큰을 거부하면(WS 4401/4403, HTTP 401/403) 노트북은 정지·잠금 후 **«이 노트북의 연결이 해제됨 → 다시 연결»**을 표시한다. 설치판에서는 **다시 연결하기** 단추를 누르면 종료·재시작하고 새 코드를 요청한다. 자동 재등록은 하지 않는다. 아래 터미널 명령은 개발·복구 참고다.

1. 프로그램을 Ctrl+C로 종료한다. 같은 기체·서버에 다시 연결할 때 아래처럼 **명시적으로** 실행한다. 저장 파일이나 옛 env 파일을 삭제·수정할 필요가 없다.

   ```sh
   PYTHONPATH=apps/agent python -m foothold_agent.setup --repair
   ```

2. 새 QR/6자리 코드를 담당 운영자의 폰에서 확인하고 같은 기체번호로 다시 연결한다. 서버의 확인 단계가 기존 토큰을 폐기한다. 노트북은 새 토큰을 한 번 받은 뒤에만 `agent.json`을 0600·소유자·단일 링크 검사와 원자 교체로 갱신하고 새 연결을 시작한다. 같은 로봇의 사용한 현장 승인 이력은 유지하므로 서버의 새 자동 승인이 필요하다.
3. 취소·pairing 실패·저장 실패에는 파일을 미리 지우거나 옛 토큰으로 자동 복귀하지 않는다. 폰 확인으로 서버가 옛 토큰을 이미 폐기한 뒤 저장에 실패했다면 `--repair`를 다시 명시하여 새 코드를 받는다. 서버·실측 serial이 저장된 연결과 다르면 `--repair`에서도 거부한다.

서버 시계와 노트북 시계의 작은 차이를 위해 pairing 10분·서버 현장 승인 30분의 **상한 비교에만 30초 여유**를 둔다. 전달받은 만료 시각은 그대로 사용하며, 노트북 기준 이미 지났거나 정확히 만료된 시각은 계속 거부한다. 수동 승인 JSON의 기존 최대 30분 검사는 그대로다. 이 여유가 지난 승인에 유예 시간을 주거나 조종 입력의 0.30초 기준을 늘리지는 않는다.

## 유지되는 안전 경계

서버 경유 실기의 `cmd.axes`는 **SI 값 그대로**이며 아래 9개만 정확히 일치시킨다. 반올림·값 맞추기 없이 표 밖은 서버와 에이전트가 STOP·잠금하고 거절한다. 실기 폰 직결의 네 가지 명령은 (0, 0, 0)·(1.5, 0, 0)·(1.5, 0, ±0.5)이며 전진 상한만 0.6에서 1.5 m/s로 올렸다. 후진·옆걸음·제자리 회전은 직결에서 계속 닫히고, 원본 Core 기본 0.6 투영·STOP·시간초과·끊김·워치독 관문은 유지한다.

두 경로의 전진 1.5 m/s는 소프트웨어 허용 명령이며, Go2 펌웨어 수용과 실제 몸 속도 1.5 m/s는 실측하지 않았다.

| 키 | (vx m/s, vy m/s, wz rad/s) |
|---|---|
| 손 뗌 | (0, 0, 0) |
| ↑ / ↓ | (1.5, 0, 0) / (-1.5, 0, 0) |
| ← / → | (0, 1.0, 0) / (0, -1.0, 0) |
| A / D | (0, 0, 0.5) / (0, 0, -0.5) |
| ↑+A / ↑+D | (1.5, 0, 0.5) / (1.5, 0, -0.5) |

 웹은 **새 seq로 10~20Hz 입력**을 보낸다. 서버는 입력을 그대로 전달하며 마지막 명령을 반복하지 않는다(lease만으로 계속 움직이지 않음). 원입력이 0.30초 끊기면 Move(0)·StopMove로 그 자리에 서고 잠그지 않는다(팀장 11/30 23:29, 위 «조종 입력 끊김»). 인터넷 지연으로 자주 서면 시간을 늘리지 않고 RTT/간격을 현장 측정한다. 소켓 단절은 즉시 정지·잠금이며, 아래 «같은 조종권자 재연결» 조건을 모두 만족할 때만 재연결 뒤 잠금 풀기 관문을 다시 지나 이어 간다. 주기 tick·상태·ping은 원입력 시각을 갱신하지 않는다. STOP은 lease와 무관하게 우선하고, lease 상실은 정지한다. 정지 확인에는 신선한 일치 serial의 LowState + SportModeState를 사용하며 SDK 성공 코드는 정지 증거가 아니다. RUN·Unitree SLAM 기동·로봇 지도 명령은 이 예외로 열지 않는다. 아래 지도 만들기는 읽은 점을 연결 프로그램에서 누적하는 관측 작업이다. 서버 상태에는 기존 배터리·실측 속도·latched·stop_gen·실측 후 stop_ref를 사용한다.

<details>
<summary>이전 수동 설치·검증 기록</summary>

## 이 PC 설치·검증 기록

시스템 Python/apt 변경 없이 `runs/go2-python/`의 사용자 공간 CPython 3.10.22와 `runs/go2-x86-venv/`를 준비했다(모두 gitignore). [고정 SDK 커밋](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/setup.py)은 `814556d15970dd2ecf1c9984e845ca02ab07e206`, cyclonedds는 `0.10.2`, numpy `1.26.4`, opencv-python `4.10.0.84`, websockets `15.0.1`, zeroconf `0.148.0`이다. [공식 PyPI 파일](https://pypi.org/project/cyclonedds/0.10.2/#files)의 `cyclonedds-0.10.2-cp310-cp310-manylinux_2_17_x86_64.manylinux2014_x86_64.whl` SHA256은 `1194b03377e7644c7fb7230dd19b85eb363699d179459bdc5486974ec8d0fc0e`다. wheel과 설치 로그/해시는 `runs/go2-x86-artifacts/`에 로컬 보관한다. preflight는 패키지/커밋/wheel 해시/ELF 메타데이터만 읽고 SDK를 import하거나 DDS에 참가하지 않는다. 소스 갱신 뒤 실행은 위처럼 `PYTHONPATH=apps/agent`를 명시한다.

이동 경로는 가짜 SDK·loopback WS로만 검증했다. 별도 사용자 승인으로 실기 상태 구독→로컬 서버→웹 상태 수신·headless 표시만 읽기 전용으로 확인했으며 실기 이동 검증은 아니다. 실기 NIC/serial·실제 STOP·인터넷 왕복·배터리/속도 실측 표시는 미검증이며, 이 문서의 설치 준비 완료는 실기 안전 검증이 아니다. 시험 종료 시 현장 STOP·정지 확인 후 에이전트를 종료하고 배포 담당자가 서버 목록에서 UUID를 제거한다. 코드 되돌림은 해당 기능 커밋의 revert로 하며 운영 교체는 별도 배포 절차다.


</details>

## 관측 전용 경로와 읽기 모드

카메라는 SDK VideoClient.GetImageSample로 읽어 640×360 이하 JPEG·64 KiB 이하·최대 5 Hz로 줄인다. L1은 같은 승인된 DDS 채널의 `rt/utlidar/cloud_deskewed`를 읽고 로봇이 낸 `odom` 기준 float32 XYZ를 고르게 솎아 4000점·48 KiB 이하·최대 2 Hz로 보낸다. `frame=odom`에는 그 스캔과 가까운 `rt/utlidar/robot_odom`의 위치·yaw(없으면 sport 위치·yaw)를 붙이며 `map_version_id`는 null이다. deskewed 점이 0.25초 동안 없으면 (저수준 START · AME-2 때는 순정 deskew · odom 이 서지 않는다) `rt/utlidar/cloud` 원시 판을 몸 자세로 odom 에 옮겨 보낸다 (12/03): 자세는 가까운 robot_odom · sport, 없으면 Point-LIO `FH_MAPPING_POINT_LIO_ODOM_TOPIC` (기본 /aft_mapped_to_init, `FH_MAPPING_POINT_LIO_FRAME` 이 있을 때. 순정 odom 과의 yaw · 이동 차이를 이어 같은 odom 틀), 그것도 없으면 `rt/lowstate` 몸 IMU 자세 + 마지막 odom 자리 (그때 odom yaw 와 IMU yaw 차이를 이어 붙여 같은 odom 틀을 쓴다). 몸 · 다리 반사 상자 (base x ±0.5 · y ±0.22 · z -0.25 ~ 0.2 m) 안 점은 빼고, 0.35 초 안 최근 4 판을 합쳐 (순정 판 10,557 점과 같은 수준, 11/19 기록 기준) 같은 4000 점 한도로 솎는다. 몸 IMU 만일 때는 자리가 고정이라 걸으면 번진다. 화면 쌓기는 웹 lidaracc.ts 몫이다. 몸 IMU 도 없으면 지금처럼 3초 뒤 센서 frame(`lidar_link`)으로 돌아가고 pose는 null로 보낸다. 재현: `tools/lidar_lowlevel_replay.py` (rosbag2 기록을 실제 Source 에 흘림). 녹화는 원래 센서 기준 점을 유지한다. 각 관측 worker와 최신 자료 1개짜리 보관함은 Core·Go2Sink와 무관하며, 카메라 RPC·코덱·업로드가 멈춰도 입력 감시/STOP을 기다리게 하지 않는다. 카메라 captured_at은 PC 수신 시각이며 기체 촬영 시각의 정확도는 미검증이다.

에이전트는 기존 agent 토큰으로 **HTTP POST** `/api/v1/agent/drive-media/{rgb|lidar|depth}`에 `{header: media/1 JSON, points: null 또는 XYZ bytes의 base64}`를 올린다(본문 100,000 bytes 상한, 채널당 최대 5 Hz). 조종 WS 4096 bytes 제한과 배포 기동 인자는 유지한다. 웹은 같은 서버의 `/api/v1/robots/{robot_id}/drive-media/{rgb|lidar|depth}` WS에 기존 로그인 쿠키+정확한 Origin으로 접속해 받기만 한다(Bearer 앱 인증도 가능). hello·URL 토큰·조종 입력은 없다. `media.video` JSON, `media.points` JSON 직후 binary xyz_f32le, `media.status`는 기존 media/1 그대로다. robot/epoch/episode_id(null)를 확인하고 epoch 변경·1초 넘은 자료·끊김 때 이전 그림을 비운다. 담당자/총괄만 볼 수 있고 재배정·로그아웃·토큰 폐기 시 재확인하여 닫는다. 느린 viewer는 0.20초 쓰기 마감으로 끊으며 관측 오류가 조종 연결을 닫지 않는다.

움직임 SDK 객체 없이 상태만 서버로 올릴 때는 별도 **읽기 전용** 모드를 쓴다. `FH_GO2_DIRECT_ENABLED` 및 `FH_GO2_FIELD_APPROVAL`은 제거하고, robot UUID·agent 토큰·서버 WS 주소만 기존처럼 설정한 후 `--server --readonly --nic <ROBOT_NIC>`를 명시한다. 이 모드는 go2_readonly의 두 DDS 상태 구독자·DiscardSink를 사용하고 SportClient/Go2Sink/Move/StopMove/카메라 RPC를 만들지 않는다. 서버 cmd·lease·unlock·STOP은 모두 폐기하고 stop_ref=0을 유지하여 물리 정지 확인이나 조종권을 만들지 않는다. latched/applied는 논리 잠금·폐기 출력이며 **물리 STOP 확인이 아니다**. 이 명령 역시 실제 DDS 읽기 참가이므로 현장 읽기 승인이 있어야 한다. 읽기 모드에서는 RGB·라이다 송출을 하지 않으며 뎁스는 아래의 읽기 전용 DDS 경로로만 송출한다.

### Unitree 내장 SLAM 관측 (내부 시험)

현장 승인이 유효할 때 사람이 Unitree 앱에서 지도 작성이나 위치 추정을 켜면 관측을 시작한다. 실행 환경에 `FH_USLAM=0` 한 줄을 넣으면 다음 기동부터 이 구독과 전송을 끈다. 기본값은 켬이다.

| 웹에서 읽는 값 | DDS 원본과 형식 |
|---|---|
| `drive-media/slam` | `rt/uslam/frontend/cloud_world_ds` 한 판을 약 1 Hz로 전달한다. `media.slam_points` JSON 다음에 `count × 12` 바이트의 little-endian float32 XYZ가 온다. 최대 4,000점·48,000 B다. |
| `drive-media/slam_pose`, `ScreenState.slam_pose` | `media.slam_pose` JSON의 `source`는 지도 작성 중이면 `rt/uslam/frontend/odom`, 저장 지도 위치 추정이면 `rt/uslam/localization/odom`이다. 가장 최근에 수신한 판의 `pose.{x,y,z,yaw}`(m, rad)와 부모·자식 프레임을 담는다. |
| 자료가 끊긴 채널 | 2.5초 동안 새 업로드가 없으면 서버가 `media.status / NO_SLAM`을 보내며 만료된 `slam_pose`는 화면 상태에서 생략한다. |

`frame`과 `child_frame`은 DDS 원본 식별자다. 지도 원점, 축 대응, 점군 한 판이 전체 지도인지 증분인지는 실기 확인 대상이다. 설치형 서비스의 `~/foothold-robot-run.log`에서 `GO2_SLAM observation`을 찾으면 토픽별 첫 5판의 수신 간격과 DDS 메타데이터를 볼 수 있다. 사전 등록한 센서 용어 외 식별자는 로그에서 해시로 표시한다. `rt/uslam/cloud_map`은 처음 5판의 메타데이터를 기록하면 구독을 닫는다. `GO2_SLAM dropped`에는 해석이나 업로드 실패 사유가 기록된다.

### 기록 저장

설치형 노트북 연결 프로그램도 연결 승인 중에는 기존 DDS 참가자를 재사용해 RGB·L1을
웹 관측 칸으로 보내고, RGB·라이다·뎁스를 자동 저장한다. 수동 `go2_direct --server`의
승인된 관측도 같은 저장기를 쓴다. 기본 켜짐이며, 실행 환경에 `FH_RECORD=0`을 넣고
프로그램을 시작하면 저장을 끈다. 승인 전에는 저장하지 않는다. 웹의 뎁스 발행 주기는 유지하고
**저장은 RGB 0.2초·라이다 0.5초·뎁스 1초 간격**으로 한다.

위치는 Linux·Windows 모두 사용자 홈의 `FOOTHOLD-기록/YYYYMMDD-HHMMSS/`다.
같은 초에 다시 연결하면 뒤에 번호를 붙여 이전 기록을 보존한다.
`rgb/`에는 원본 JPEG, `lidar/`에는 축소 전 유효 XYZ(최대 10만 점)의 binary PLY,
`depth/`에는 16비트 원값이 있는 입력의 PNG를 남기고 그 외에는 화면에 내보낸 JPEG를 남긴다.
각 파일 이름은 순번과 노트북 UTC 수신 시각이며, `info.txt`에는 UTC 시작 시각·선택한
뎁스 토픽(예: d435i/d455)·라이다 frame만 적는다. 기체번호·IP·토큰·서버 주소는 기록하지 않는다.
연결 창에는 저장 폴더와 누적 용량 또는 멈춘 이유가 표시된다.

카메라 RGB는 시간당 약 1 GB 안팎이며 실제 JPEG 크기에 따라 달라진다. 라이다는
프레임당 1만 점이면 약 0.86 GB/시간, 10만 점이면 약 8.6 GB/시간이다. 뎁스는
PNG 한 장이 0.1–0.6 MB일 때 약 0.36–2.16 GB/시간이며 해상도·압축률에 따라 더 커진다
(현장 실측값 아님). 연결 한 번의 폴더 합계 상한은 **기본 20 GB**이며
`FH_RECORD_MAX_GB`에 양수를 넣어 바꾼다(잘못된 값은 기본값 사용). 합계가 상한을 넘게 되거나
저장 뒤 여유 공간이 **5 GB 아래**가 되면 저장만 멈추고 한 줄로 알린다. 파일·권한 오류도
저장만 멈춘다. 저장 큐가 차면 해당 프레임을 버리며, 조종·STOP·웹 관측은 계속된다.
연결 종료 때 대기 중인 기록은 버릴 수 있으므로 빠진 프레임이 없는 연속 녹화는 보장하지 않는다.

### 로봇 몸의 뎁스와 보이는 영상 목록

카메라가 로봇 확장 장치에 연결된 경우 노트북은 USB를 열지 않는다. 기존 go2-readonly가
기체 전용 NIC·domain 0으로 연 **동일한 DDS 참가자**를 재사용한다. 깊이 모듈은 새 참가자,
DataWriter·서비스 요청·움직임 명령을 만들지 않는다. 선택한 깊이 토픽 하나만 BestEffort·
Volatile·KeepLast(1)로 읽고, 발견 목록은 `DCPSPublication` 내장 발견 정보만 읽는다.
Unitree 고정 SDK의 비공개 participant 접근이 바뀌거나 depth 의존성이 없으면 영상만
사용 불가로 안내하고 조종 경로는 계속된다. 기존 SDK가 설치된 환경에 선택 묶음
`apps/agent[depth]`가 필요하며 이 변경은 installer에 설치 동작을 추가하지 않는다.

받는 형식은 `sensor_msgs::msg::dds_::Image_`의 `16UC1`(mm), `32FC1`(m),
또는 `CompressedImage_`의 `16UC1; png compressed`,
`16UC1; compressedDepth png`, `32FC1; compressedDepth png`다.
옛 `16UC1; compressedDepth`/`32FC1; compressedDepth` 표기도 실제 PNG 바이트일 때 받는다.
32FC1 compressedDepth는 12바이트 little-endian ConfigHeader의 역깊이 계수를 사용한다.
RGB/JPEG·모호한 mono 형식·RVL은 거부한다. 입력은 최대 1920×1080·8 MiB이며 PNG IHDR을
네이티브 decode 전에 확인한다. ROS wire sequence는 원본과 같은 unbounded 형으로
유지하므로 DDS 역직렬화 이전의 입력 메모리 상한을 보장하는 것은 아니다.

`depth`의 `media.video`, `source=go2_depth`, `episode_id=null`, `points=null`을 보낸다.
640×360·64 KiB·최대 5 Hz, header의 `depth_min_m`/`depth_max_m`에 색상 범위(m)를 적는다.
기본 0.2–5.0 m이며 가까움 빨강·멀리 파랑(TURBO 역방향), 양수 범위 밖은 끝 색,
0·음수·NaN·Inf는 검정이다. 이는 표시 색상 범위이며 카메라의 보장 측정 범위가 아니다.
카메라별 최소 거리나 고정 입력 해상도는 가정하지 않는다. 입력 크기는 위 상한 안에서
메시지의 width/height를 따르고, 출력은 종횡비를 유지해 최대 640×360으로 줄인다.
`FH_GO2_DEPTH_MIN_M`/`FH_GO2_DEPTH_MAX_M`로 finite·0≤min<max≤10000 m를 지정할 수 있다.
captured_at은 노트북 수신 시각이다. 양수 sensor stamp의 중복/역행은 버리고, stamp가 0인
카메라는 노트북 수신 시각으로 신선도를 판단한다. 최신 프레임 하나만
보관하며 수신 후 1초가 지나면 NO_VIDEO다. DDS·변환·HTTP는 독립 daemon/업로드 worker에서
실행하며 종료 때 멈춘 코덱이나 DDS worker를 join하지 않는다.

연결 날 확인 순서(현재 실행 검증은 하지 않음):

1. 현장 읽기 승인 뒤 기존 연결 프로그램을 실행하고 `http://127.0.0.1:9611`의
   **보이는 영상 목록**을 본다. 목록에는 이름·DDS 형식만 있으며 비밀이나 영상 원물은 없다.
2. 목록이 비면 «로봇 쪽에서 뎁스 영상을 내보내지 않고 있습니다 — 확장 장치에서 카메라
   프로그램을 켜야 합니다»를 확인한다. NIC/domain 불일치로 발견하지 못한 경우도 확인한다.
   확장 장치 접속·설치·카메라 프로그램 실행은 현민님 승인 뒤 별도 작업이다.
3. 기본 후보는 ROS 이름 `/d435i/depth/image_rect_raw`,
   `/d435i/aligned_depth_to_color/image_raw`, `/d455/depth/image_rect_raw`,
   `/d455/aligned_depth_to_color/image_raw`, `/camera/depth/image_rect_raw`, `/camera/depth/image_raw`,
   `/camera/camera/depth/image_rect_raw`, `/camera/aligned_depth_to_color/image_raw`,
   `/depth/image_raw` 순이다. D435i와 D455가 함께 발견되면 D435i를 먼저 고르고,
   각 이름의 두 토픽이 모두 발견되면 `depth/image_rect_raw`를 먼저 고른다.
   컬러 토픽 `/d435i/color/image_raw`, `/d455/color/image_raw`는 뎁스 기본 후보에 넣지 않는다.
   이는 RealSense의 `d435i`·`d455` 이름과 흔한 namespace/정렬 이름을 참고한 후보이지
   연결된 센서 모델의 증거가 아니다. 실제 발견된 지원 형만 고른다. 후보 외 depth 이름이
   하나면 자동 선택하고, 여러 개면 목록에서 **뎁스로 볼 영상 → 영상 선택**을 누른다.
   선택은 프로그램 메모리에만 남는다. `FH_GO2_DEPTH_TOPIC`은 ROS 절대 이름 또는
   발견 목록의 정확한 DDS 이름(`rt/...`)으로 고정할 수 있으며 미발견 시 다른 것으로 바꾸지 않는다.
4. **뎁스 영상 수신 중 · 0.2–5 m** 표시를 확인하고 담당자 로그인 웹·폰의 뎁스 보기를 고른다.
   수신 대기/형식 오류는 RGB로 대체하지 않는다. 다른 domain·DDS 보안·ROS 1·독점 카메라
   프로토콜만 내보내는 장치와 실제 카메라 모델·네트워크 수신·화면은 아직 미확인이다.

wire 필드 근거: ROS 2 공식 [Image](https://github.com/ros2/common_interfaces/blob/rolling/sensor_msgs/msg/Image.msg),
[CompressedImage](https://github.com/ros2/common_interfaces/blob/rolling/sensor_msgs/msg/CompressedImage.msg),
[Header](https://github.com/ros2/common_interfaces/blob/rolling/std_msgs/msg/Header.msg),
[Time](https://github.com/ros2/rcl_interfaces/blob/rolling/builtin_interfaces/msg/Time.msg)와
[ROS IDL 변환 틀](https://github.com/ros2/rosidl/blob/rolling/rosidl_adapter/rosidl_adapter/resource/msg.idl.em),
[DDS 타입 이름 변환](https://github.com/ros2/rosidl_dds/blob/rolling/rosidl_generator_dds_idl/resource/msg.idl.em).
압축 계수는 공식 [compressed_depth codec](https://github.com/ros-perception/image_transport_plugins/blob/rolling/compressed_depth_image_transport/src/codec.cpp),
후보 이름은 공식 [RealSense ROS README](https://github.com/realsenseai/realsense-ros#published-topics)를 참고했다.

코드 자동 검사 기록(2026-11-12, 기능 코드 `3a33142`; 실기·DDS 참가 실행 없음):

- `PYTHONPATH=apps/agent:. python -m pytest apps/agent/tests apps/contracts/tests -q`:
  2569 통과·3 생략. Node 22.23.2의 `NODE_OPTIONS=--input-type=commonjs-typescript`를 사용하고
  실행 프로세스의 `LD_LIBRARY_PATH`/`CYCLONEDDS_HOME`/`CYCLONEDDS_URI`를 제거했다.
  최종 뎁스·기존 관측 53개, 기존 camera 별도 묶음 22개도 통과했다.
- 공식 ROS 2 Jazzy 직렬화와 새 Image/CompressedImage의 CDR 바이트 비교 2개 통과:
  `FH_TEST_DEPTH_WIRE=1`, `PYTEST_DISABLE_PLUGIN_AUTOLOAD=1`과 설치된 ROS Python/library
  경로로 `test_depth_wire.py`만 실행했다. Cyclone Python 0.10.2/C 0.10.5를 사용한 오프라인
  비교이며 참가자·ROS 노드를 만들지 않았다. 일반 묶음의 생략 3개 중 2개는 이 선택 검사다.
- 서버 미디어 권한·상한·없는 채널·RGB/L1 회귀 33개 통과, 계약 `generate.py --check` 283개 일치.
- 서버 전체는 격리 PostgreSQL·시험 포트 범위에서 `pytest apps/server/tests -q -n 4`로 실행해
  1525 통과·23 실패·9 오류였다. 임의 UUID로 수집 ID가 달라지는 기존 `test_robots`의
  요약 2사례는 병렬 수집에서 제외하고 따로 실행해 모두 통과했다.
  실패/오류의 중복을 뺀 30사례 중 26개는 분리 실행에서 통과했다(가용성 1개는 첫 분리
  실패 뒤 추가 단독 실행 통과). **전체 서버 묶음이 한 번에 통과한 것은 아니다.**
- 남은 `test_sim_orphan_worlds`의 migration/sync 2사례, `test_sim_pairs`의 0027 복구,
  `test_site_purpose`의 migration roundtrip은 작업 전 `83dafea`의 별도 소스 사본에서도
  각각 실패했다. 과거 스키마로 내린 뒤 현재 API/ORM을 사용하는 기존 시험 문제로,
  이 작업에서 마이그레이션·기존 안전 시험 기대값을 바꾸지 않았다.

## 명시적 0-0 신원 예외

노트북 연결 창은 매 실행마다 사람이 확인한 `.161` MAC의 48비트를 두 uint32 숫자로 보존해 `첫째-둘째` 등록 신원을 만든다(첫째=`0xFFFF0000 | MAC 상위16비트`, 둘째=하위32비트). 비공개 연결 파일에 `identity_source="mac"`, `robot_mac`을 명시하며 기존 소유자·0600·단일 링크 규칙을 유지한다. 서버·계약 변경은 없다. 연결 중 0.05초마다 이웃을 다시 읽고 0.20초 이내의 확인만 인정하며, 매 잠금 해제 직전에도 별도 비동기 확인을 거친다. MAC 변경·조회 실패·다른 serial·충돌은 STOP·잠금·읽기 전용으로 전환한다. 번호가 있는 기체와 저장된 MAC 신원이 충돌해도 자동 전환하지 않는다.

아래는 기존 수동 서버 시험 경로이며, 두 이웃만 허용하는 기존 기준을 유지한다.

LowState 실측 serial이 **정확히 `0-0`**인 기체에서만 현장 담당자의 선택으로 유선 이웃·MAC 확인을 사용한다. 기존 표식의 소유자·0600·단일 링크·최대 30분 만료는 유지하고, JSON에 `"robot_serial":null,"serial_unavailable":true,"robot_mac":"<현장에서 읽은 소문자 unicast MAC>"`을 모두 명시한다. 누락·다른 serial·MAC 불일치에는 적용하지 않으며 폰 경유는 이 예외를 허용하지 않는다. 생성기는 `deploy/jetson/make_approval.py --output <비공개 절대 경로> --nic <ROBOT_NIC> --serial-unavailable --robot-mac <실측 MAC> --approve-field-motion`이다. 실제 값은 저장소·공유 로그에 넣지 않는다.

시작 및 **매번 명시적 잠금 해제 직전** 지정 NIC의 `ip -j -4 neigh show dev`를 읽어 해당 기체 대역 이웃이 Go2 `.161`과 Orin `.18` 두 항목뿐인지, `.161` MAC이 표식과 일치하는지, 신선한 SDK serial이 여전히 `0-0`인지 확인한다. 제3 이웃·누락·FAILED/INCOMPLETE·다른 NIC·다른 serial은 거부/정지/잠금이다. 스캔·ping·ARP 갱신/삭제·추가 패킷은 만들지 않는다. 잠금 해제의 이웃 조회는 비동기 한 개만 진행하고, 도중 STOP·lease 상실·WS 단절·세대 변화·0.30초 초과가 있으면 폐기한다. 예외를 통과해도 기존 실측 정지·명시 해제·새 중립 및 기본 **error_code==0** readiness 관문은 유지하며 아래의 명시적 운동 상태 목록만 서버 시험에서 추가로 허용할 수 있다.

로컬 관리 비트가 켜진 MAC은 기체 재부팅 뒤 바뀔 수 있다. 바뀌면 거부되는 것이 정상이며 현장에서 다시 읽고 새 표식을 만든다. 옛 MAC을 자동 수용하거나 serial 검사를 생략하지 않는다. 실제 이 예외로 이동하는 시험은 아직 하지 않았다.


## 확인된 V2 운동 상태 허용 — 기본 빈 목록

현장 사용자가 제공한 Unitree V2 문서에 따르면 해당 펌웨어판의 `SportModeState.error_code`는 현재 운동 상태 번호이며 **100=Agile(灵动)**이다. 근거: [Unitree Motion Services Interface V2.0](https://support.unitree.com/home/en/developer/Motion_Services_Interface_V2.0) — 현장 사용자 제공, JS 페이지 본문 대조는 미확인이다. V2에서는 0이 아닌 값이 상태 번호일 수 있으므로 확인된 정수만 목록에 적는다.

서버 경유 시험에만 `FH_GO2_ACCEPT_ERROR_CODES=<확인된 상태 번호의 쉼표 목록>`과 승인 JSON의 `"accept_error_codes":[<같은 정수 목록>]`이 정확히 같은 집합일 때 활성화한다. 기본은 둘 다 빈 목록, 0은 항상 허용, 목록 밖 값은 계속 거부한다. 시작 로그에 `서버 시험 운동 상태 허용: 100(Agile)`처럼 선택한 상태를 한 줄로 남긴다. 폰 경유와 읽기 전용 모드의 조종 권한에는 영향이 없다. 신선한 실측 정지·기존 mode/progress/높이/자세 조건·serial/MAC·명시 해제·새 중립·0.30초는 유지한다. 기본 보행 장치는 같은 허용 기준으로 `state=OK`, 선택 `status_code.level=ACCEPTED`를 보고하며 원시 코드와 허용 사유를 보존한다. 허용 목록 밖 nonzero는 기존 ERROR이며, 다른 readiness 관문은 그대로다. 잠금 해제 거절은 선택 `unlock_refused`로 보고하고 정지 판정을 막은 축의 값·기준·단위를 포함한다(계약 README 참조).

설치판(`foothold_agent.setup`)의 서버 연결 길은 현장 승인에 따라 허용 집합을 **{100}으로 고정**한다. 환경 변수나 승인 JSON으로 이 집합을 넓히지 않으며, 기존 `error_allowed`의 서버 sink 조건과 현장 승인 관문을 유지한다. 서버 sink가 없는 읽기 전용 상태와 폰 길에서는 100을 허용하지 않는다. 설치판도 시작 로그에 `서버 시험 운동 상태 허용: 100(Agile)`을 한 줄 남기고 같은 장치 상태·원시 코드·허용 사유를 보고한다.

현장 승인된 실측 정지 기준은 수동 길과 설치판 길 공통으로 **|vz| ≤ 0.06 m/s**, 앞뒤·옆 **|vx|, |vy| ≤ 0.02 m/s**, 회전 **|wz| ≤ 0.03 rad/s**이다. 관절·자이로 기준과 나머지 readiness·잠금 해제 조건은 유지하며, 정지 진단에 보고하는 vz 한계도 0.06 m/s이다.

현장 담당자가 각각 실측값을 채우는 표식 생성 예: `deploy/jetson/make_approval.py --output <비공개 절대 경로> --nic <ROBOT_NIC> --serial-unavailable --robot-mac <실측 MAC> --accept-error-codes <확인된 상태 번호> --approve-field-motion`. 서버 경유 환경의 `FH_GO2_ACCEPT_ERROR_CODES`에도 동일한 정수 목록을 넣는다. 일반 serial이 확인되는 기체는 `--serial <실측 serial>`을 쓰며 0-0 예외를 적용하지 않는다.

기존 관측 소스는 앞 카메라의 SDK VideoClient **RGB JPEG**와 `rt/utlidar/cloud`의 L1 점군이다. 로봇 몸의 별도 카메라는 위 DDS 경로에서 실제 깊이 자료를 받은 때만 뎁스로 표시하며, 미발견·형식 오류·끊김 때 RGB를 뎁스로 표시하지 않는다.


서버 경유 이동 표는 현장 사용자 선택으로 전후·좌우 **1.5 m/s**, 회전 **0.5 rad/s**다. 고정 SDK의 SportClient.Move는 vx/vy/vyaw를 JSON으로 직렬화해 _CallNoReply로 보내며 자체 범위 검사/클램프가 없다. 따라서 SDK Python 코드가 vy=1.5를 직접 거부하는 경로는 없지만, 반환0은 펌웨어의 실제 수용·속도·클램프를 보장하지 않는다. 펌웨어 수용 범위와 실기1.5 m/s는 미검증이다. 폰 경로의 기존 표/limits는 유지한다.

## 문제 생겼을 때

### RGB 기록 뒤 같은 프로그램에서 다시 연결할 때 자동 점검 실패

OpenCV는 import할 때 프로세스의 `LD_LIBRARY_PATH`를 추가할 수 있다. 이를
매 연결마다 읽으면 RGB 기록 뒤 다시 연결할 때 `inherited-dds-loader-override`로
잘못 거부했다. 이제 setup/go2_direct 패키지 진입 시 선택 미디어를 import하기 전에
세 로더 변수(`CYCLONEDDS_URI`, `CYCLONEDDS_HOME`, `LD_LIBRARY_PATH`)의
존재 여부만 한 번 저장하고, 재연결과 Linux/Windows 자동 점검은 같은 판정을 쓴다.
시작부터 비어 있지 않은 값이 있었다면 나중에 지워져도 계속 거부한다.
실행 중 환경 값을 지우거나 덮어쓰지 않고, 실제 DDS 채널·NIC 검증은 유지한다.
별도 프로세스로 다시 시작할 때는 그 프로세스가 물려받은 값으로 새로 판단한다.

### 승인 직후 정지 출력 실패 (2026-11-13 조사)

현장 담당자는 로봇을 세운 뒤 연결이 됐다고 보고했다. 따라서 이번 현상은
로봇의 자세·제어 상태와 관련된 것으로 의심하되, 당시의 SDK 반환 코드와
높이·모드 표본이 없어 자동 판정 조건은 추가하지 않았다. 이 수정은 진단과
쉬운 복구 안내만 추가하며, 누운 상태에서 연결을 유지하는 새 정책은 포함하지 않는다.

`SDK_OUTPUT_FAILED method=Move code=3102`처럼 실패한 SDK 호출마다 stderr에
명령 이름과 정수 반환 코드만 남긴다. 예외이면 `code=TimeoutError`처럼 검토된
종류만, 알 수 없는 예외이면 `Exception`, 정수가 아닌 반환이면
`InvalidReturnType`을 남긴다. 인자·예외 본문·IP·MAC·기체번호는 출력하지 않는다.
`SETUP_FAILURE ... cause_type=...`은 명시적 `__cause__`를 따라간 최초 원인의
종류이며, 명시적 원인이 없으면 `None`이다. SDK 출력 실패가 나면 연결 창에
«로봇이 누워 있다면 현장 담당자가 먼저 세워 주세요»와 랜선·제어 상태 확인을 안내한다.

10월 30일 서버 시험 코드 `af87977`과 설치판 `f0c5ff0`을 비교했다.
두 길 모두 일반/비상 **서로 다른 SportClient 두 개**를 차례로 생성하고,
각각 `SetTimeout(0.10)` → `Init()` → 경계 래퍼 순서다. sink 설치 뒤 독립된
일반/비상 worker를 시작하고, 일반 worker의 첫 출력은 잠긴 상태의
`Move(0,0,0)`와 `StopMove`다. 출력 worker 시작 전 별도 준비 확인 호출이나
대기 시간은 두 길 모두 없다. 수동 길은 domain 0/지정 NIC 채널을 한 번 열고,
설치판은 같은 domain 0/선택 NIC의 기존 readonly 참가자를 재사용한다.
설치판의 0-0/MAC 길은 승인 후 SDK 생성을 별도 스레드에서 수행하며,
진행 중 신원 갱신과 연결 감시를 유지하고 완료 후 승인 세대를 다시 확인한다.
두 길의 SDK 초기화·STOP 순서 차이가 원인이라는 증거는 찾지 못했다.
이 작업 폴더에 비공개 현장 기록 두 파일은 없어, 실제 성공 실행의 정확한
커밋·로봇 상태는 제공된 현장 기록과 별도로 재확인해야 한다.

고정 SDK `814556d15970dd2ecf1c9984e845ca02ab07e206`의
[SportClient](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/unitree_sdk2py/go2/sport/sport_client.py)에서
`Move`는 `_CallNoReply`, `StopMove`는 응답을 기다리는 `_Call`이다.
Python 계층에는 누움/댐핑 상태에 따른 Move 거절 검사가 없다.
따라서 **Move의 3102를 누운 자세 거절로 해석할 수 없다**.
StopMove는 펌웨어의 응답 코드도 반환하므로 자세·모드 관련 거절 가능성은
남아 있으나, 확인한 공개 클라이언트 코드에는 그 대응표가 없다.
누워 있으면 반드시 어느 코드가 나온다고 단정하지 않는다.

[RPC 코드](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/unitree_sdk2py/rpc/internal.py)와
[호출 구현](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/unitree_sdk2py/rpc/client_base.py)에 따르면
**3102는 클라이언트 송신 실패**, **3104는 응답 시간 초과**다.
[DDS writer](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/unitree_sdk2py/core/channel.py)는
수신자 발견을 기다릴 때 0.1초씩 차감하며, timeout을 다 쓰면 송신 전에 실패한다.
따라서 현재 0.1초 timeout에서는 첫 검사 때 매칭이 없으면 3102가 가능하다.
[ClientStub 생성](https://github.com/unitreerobotics/unitree_sdk2_python/blob/814556d15970dd2ecf1c9984e845ca02ab07e206/unitree_sdk2py/rpc/client_stub.py)은
이미 0.5초를 기다리므로 `Init()` 직후라는 사실만으로 발견 실패를 확정할 수 없다.
최초 Move=3102 / StopMove=3104를 각각 주는 가짜 SDK로 초기 출력 실패·비상 STOP
시도·잠금 유지·후속 출력 거부를 재현한다. 실제 현장 코드를 측정한 결과는 아니다.
실패 무시·자동 재시도·timeout 연장·자동 기립·모드 변경은 넣지 않았다.

현장에서 확인할 순서:

1. 사람이 안전 공간과 비상 정지를 확보하고, 로봇이 누워 있거나 댐핑 상태라면
   기존 공식 조종기로 먼저 세워 정지시킨다. 이 연결 프로그램은 자동으로 세우지 않는다.
2. 현장 승인된 절차로 연결 프로그램을 다시 실행하고 승인 직후의
   `SDK_OUTPUT_FAILED` 줄과 `SETUP_FAILURE` 줄만 수집한다. 실값은 공유하지 않는다.
3. Move=3102이면 전용 랜선/NIC와 로봇의 sport 명령 수신 서비스가 준비됐는지 확인한다.
   상태를 읽을 수 있다는 사실만으로 sport 명령 수신자가 준비됐다고 볼 수 없다.
   StopMove=3104이면 sport 서비스 응답과 제어 모드를 확인한다. 다른 정수라면
   해당 펌웨어판의 공식 반환 코드 의미를 대조한다.
4. 정지 명령 실패를 무시하고 승인 상태로 대기시키지 않는다. 실패한 worker는
   복구할 수 없고 실측 정지·명시 해제·새 중립을 대신할 수 없으므로 현재는 연결을
   닫고 잠금을 유지한다. 현장 자세와 실제 반환 코드 확인 후 별도 복구 정책을 검토한다.

<details>
<summary>옛 수동 시험 순서와 0-0/MAC 예외 복구 참고</summary>

아래는 이전 시험 절차의 보관본이다. 새 서버에서는 총괄의 실기 등록·토큰 발급 경로가 닫히므로 **옛 2번을 새 등록에 사용하지 않는다**. 새 프로그램의 0-0 연결은 위의 연결 창 확인을 사용한다. 기존 등록·유효한 비공개 자격과 별도 현장 승인으로 허용된 옛 수동 시험도 기존 경로를 유지한다. 토큰 폐기·연결 끊기 이후 옛 토큰을 재사용하지 않는다. 운영의 pairing/현장 승인과 서버 전체 스위치를 생략하는 우회 절차가 아니다.

## 준비·현장 순서

1. 두 모델의 안전 검토·통합 후 현장 담당자가 시험 공간과 비상 정지를 확보한다. USB-랜을 기체 전용으로 연결하고 네트워크 설정 화면에서 NIC와 중복 없는 유선 IPv4를 확인한다. Wi-Fi 인터넷은 유지한다. `ip -br link` / `ip -br -4 addr`는 조회만 한다. 기체 표기와 **실측 LowState DDS serial 두 정수의 `첫째-둘째` 형태**를 현장에서 대조한다. 추측한 serial이나 공유 NIC는 금지다. 다른 실기 조종 프로세스를 함께 켜지 않는다.
2. 총괄이 기존 `POST /api/v1/robots`로 실기를 등록하고 담당 운영자를 배정한다(기본 simulation=false). 등록 응답의 agent_token 또는 `POST /api/v1/robots/{robot_id}/agent-token` 재발급 토큰을 비공개로 준비한다. 재발급은 이전 토큰을 폐기한다. 주소·토큰·UUID·serial 실값은 저장소/공유 로그에 쓰지 않는다.
3. 이 PC 소유자의 비공개 파일(절대 경로, 소유자 일치, `chmod 600`, 단일 링크)에 승인 표식을 만든다. JSON 형식은 `{"v":1,"purpose":"go2-field-motion","nic":"<ROBOT_NIC>","robot_serial":"<DDS_SERIAL>","expires_at":<UNIX_SECONDS>}`이며 만료는 현재부터 최대 30분이다. 승인 표식만으로 실기 실행 허가가 생기지는 않는다.
4. **배포 담당자**가 개발 서버의 `FH_SERVER_DRIVE_ROBOTS`에 이 시험 로봇 UUID만 넣고 기존 배포 절차를 따른다(여러 개면 쉼표 구분, 기본 빈 문자열). wildcard/잘못된 UUID는 허용하지 않는다. 목록 밖 실기는 운영자 · 총괄 모두 `PHONE_DIRECT_REQUIRED`로 거부된다(운영 결정 2026-11-28로 `ADMIN_NO_REAL_CONTROL` 폐지). 작업자는 운영 env 변경·서버 재시작을 하지 않는다.
5. 이 PC의 비공개 환경에 아래 이름을 설정한 뒤 에이전트를 시작한다. 값은 현장 담당자가 채우며 shell history·화면 공유에 토큰을 남기지 않는다.

   | 환경 이름 | 값/역할 |
   |---|---|
   | `FH_GO2_DIRECT_ENABLED` | `1`, 기본 꺼짐 |
   | `FH_GO2_DIRECT_NIC` | 기체 전용 유선 NIC |
   | `FH_GO2_DEDICATED_NIC` | 현장 독점 NIC 확인 후 `1` |
   | `FH_GO2_FIELD_APPROVAL` | 승인 JSON의 절대 경로 |
   | `FOOTHOLD_ROBOT_ID` | 서버 등록 UUID |
   | `FOOTHOLD_AGENT_WS_URL` | 해당 개발 서버 `/api/v1/agent/ws` WSS 주소 |
   | `FOOTHOLD_AGENT_TOKEN` | 해당 기체의 agent 토큰 |

   ```sh
   PYTHONPATH=apps/agent runs/go2-x86-venv/bin/python -m foothold_agent.go2_direct.preflight
   # 아래 명령부터 실제 DDS domain 0 참가와 SDK 출력이 시작됨: 현장 실행 승인 후에만
   PYTHONPATH=apps/agent runs/go2-x86-venv/bin/python -m foothold_agent.go2_direct --server
   ```

6. 웹에서 **담당 운영자**로 로그인하고 해당 시험 로봇을 선택한다. **웹 STOP부터** 눌러 잠금과 신선한 실측 정지를 현장 담당자와 먼저 확인한다. 조종권 획득 → 실측 정지 → 명시적 잠금 해제 → 새로운 중립 입력 후에만 전진한다. 승인 만료·NIC/serial 충돌·센서 불건전은 종료/정지한다.

</details>

## 조종 라이다 한 판의 점 수

`FH_DRIVE_LIDAR_MAX_POINTS`는 **서버 경유 조종 화면**으로 보내는 raw·odom 한 판의
점 수 상한이다. 연결 프로그램을 시작하는 환경에서 `20000`으로 설정하면 10,600점
판을 솎지 않고 보낼 수 있다(`truncated=False`). 기본값은 기존과 같은 `4000`이다.
`1000`~`20000` 정수만 받으며, 빈 값·잘못된 값·범위 밖 값은 `4000`으로 돌아가고
관측 Source를 만들 때 경고를 한 번 남긴다. 실행 중 환경 변경은 적용되지 않는다.
전화 직결은 계속 최대 4,000점이며 이 환경값을 사용하지 않는다.

기존 stride 방식은 그대로다. 입력 점 수가 상한을 넘으면 `ceil(입력/상한)` 간격으로
솎으므로 기본값에서 4,100점은 2,050점, 10,600점은 3,534점이 된다.
잘못된 좌표를 제외하므로 최종 점 수는 더 적을 수 있다. 보내는 주기는 최대 2판/초다.

아래는 **실제 보낸 점 수** 기준 추정이다(1 KB = 1,000바이트).
XYZ는 점마다 float32 세 개(12바이트)이고 agent→서버 HTTP는 base64,
서버→뷰어 WebSocket은 binary로 보낸다. 머리·HTTP/TLS 비용은 별도다.

| 점/판 | binary KB/판 | HTTP base64 KB/판 | 2판/초 binary KB/s | 2판/초 base64 KB/s |
|---:|---:|---:|---:|---:|
| 4,000 | 48 | 64 | 96 | 128 |
| 4,100 | 49.2 | 65.6 | 98.4 | 131.2 |
| 10,600 | 127.2 | 169.6 | 254.4 | 339.2 |
| 20,000 | 240 | 320 | 480 | 640 |

다른 주기는 `KB/판 × 초당 판 수`로 계산한다. 선택 모서리 정보(`edge_u8`)를 켜면
20,000점 기준 머리에 base64 약 26.668 KB/판(2판/초 약 53.336 KB/s)이 더 붙는다.
뷰어별 전송량은 따로 발생한다. 상한 변경은 대역폭·실기 화면 성능 검증을 대신하지 않는다.

## odom 점으로 지도 만들기

설치판에서도 조종 활성화와 같은 서버 승인 수명에 읽기 전용 mapping 작업을 붙인다. «지도 만들기»는 기본 `rt/utlidar/cloud_deskewed`의 이미 odom 기준인 점을 회전·장착 보정 없이 누적하며, 로봇 위치·경로·이동 거리는 가까운 robot_odom(없으면 sport)에서 얻는다. 로봇 위치로부터 0.3 m 안의 점은 제외한다. 진행 자료를 서버 지도 탭에 보내고 «지도 저장» 때 누적 PCD를 기존 저장 API로 올린다. 이 지도는 오래 걸으면 odometry 오차로 밀릴 수 있으며, 진짜 SLAM의 루프 폐쇄·위치 보정이 아니다. Unitree SLAM이나 `/api/slam_operate`를 호출하지 않는다. 승인 회수·재연결 때 지도 누적·전송을 멈추고 LINK_LOST로 표시하되, 같은 로봇·같은 연결 프로그램 실행의 점과 세션은 메모리에 남긴다. 다시 승인되면 그 지도를 저장하거나 취소할 수 있으며 누적을 자동 재개하지 않는다. 프로그램 종료 때 작업·구독을 정리하고, 다른 로봇이나 프로그램 재시작에는 지도를 공유·복원하지 않아 기존 MAPPING_SESSION_LOST를 사용한다. 지도 작업 실패는 조종·STOP 작업 수명을 바꾸지 않는다.

기존 센서 기준 누적은 `FH_MAPPING_LIDAR_TOPIC=rt/utlidar/cloud`로 선택할 수 있다. 이 경우 `FH_MAPPING_LIDAR_FRAME`(기본 lidar_link/utlidar_lidar)과 `FH_MAPPING_LIDAR_TO_BODY=x,y,z,roll,pitch,yaw`의 장착 보정이 적용된다. odom 입력에는 장착 보정을 적용하지 않는다. 실제 기체·설치판·지도 저장 결과의 현장 확인은 별도이며 이 변경의 시험은 가짜 채널·합성 점을 사용했다.
