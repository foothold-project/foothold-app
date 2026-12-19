# API v1 계약

`models.py`의 Pydantic v2 모델이 정본이다. 범위는 API 명세 §1.4 오류,
§2 인증·계정, §3 로봇 요약, §5 지도, §6 작업·임무·시나리오, §7 지도 결재, §8 사건·조직 설정이다. 기존 `contracts/v1`은 수정하지 않는다.

저장소 루트에서 서버 venv를 사용한다.

```sh
apps/server/.venv/bin/python apps/contracts/generate.py
apps/server/.venv/bin/python apps/contracts/generate.py --check
npm ci --prefix apps/contracts --ignore-scripts
npm run --prefix apps/contracts typecheck
```

생성기는 Pydantic → JSON Schema → TS로 변환하며 JSON Schema와 TS 모두 커밋한다.
`--check`는 새 파일·달라진 파일·불필요한 옛 스키마를 발견하면 실패한다.
`ts/` 안의 여분 `.ts`도 검사하며 재생성 때 오래된 생성 파일을 제거한다.
응답 모델은 serialization 모드로 생성하므로 항상 출력되는 기본값 필드도 필수다.
입력 모델은 validation 모드이며 PATCH 필드는 생략 가능하지만 null은 거부한다.
`OrgSettings.model_overrides`는 정식 정책 ID별 희소 설정이다. `OrgSettingsPatch.model_overrides`만
중첩 칸의 null을 허용하며, 해당 칸을 지워 공통 값으로 되돌린다. 빈 객체는 기존 칸을 보존한다.
시뮬 정책은 시뮬 9개 칸만 받는다. 실기 정책은 등록부에 등록된 경우에만
`real_no_fast_server_drive`를 받으며, 현재 등록된 실기 정책은 없다. 보기 전용 `go2-demo`는 모델별 칸을 받지 않는다.
모델별 실효값은 공통 값과 덮어쓴 칸을 합친 값이며, 공통 변경도 모든 모델의 범위·속도 순서를 검사한다.
오류 본문 타입은 TS 전역 Error와 충돌하지 않는 `ErrorBody`다.
TS는 타입 선언이며 런타임 검증기가 아니다. bigint 사건 ID는 십진 문자열이다.
모든 시각은 시간대가 있어야 하며 응답은 UTC `Z`로 정규화한다. UUID는 TS에서 string이다.
웹 새로고침 뒤 CSRF 획득 응답은 `SessionInfo`이며 서버 README의 `/auth/session`을 따른다.

## 기록 · 사건 영상 · 관절 기록 재생 (u07)

자세한 경로 · 권한은 API 명세 §8.1. 타입은 `EventClip` · `EventClipList` · `JointLogFrame` ·
`JointLogBase` · `JointLogReplay` · `RecordMarkRequest` · `RecordMarkResult` · `ClipStatus` · `RecordsNotBuiltCode`.

- 영상은 서버가 만든다. 사건 10 초 전부터 5 초 뒤까지 (`CLIP_PRE_S` · `CLIP_POST_S`, `clip_window`).
  넘어짐은 다시 설 때까지라 서기 전에는 `end_at` 이 null.
- 위험(`ERROR`)은 늘 영상, 주의(`WARN`)는 고른 때만, 정보(`INFO`)는 기록만 (`clip_wanted`).
  규칙에 어긋난 고르기는 검증 오류다.
- 시뮬과 실기는 같은 기록 · 알림 · 영상을 만든다.
- `EventClip.url` 은 `READY` 일 때만, `NOT_BUILT` · `FAILED` 는 `reason` 이 있다. `NOT_BUILT` 는 `clip_id` 가 null.
- `JointLogFrame.t` 는 `JointLogReplay.start_at` 부터 초, `q` 는 `joint_names` 순서 rad, `gait` 는 열린 문자열.
  재생 빠르기 0.25 · 0.5 · 1 · 2 배와 반복은 웹에서 한다.
- 지금 서버: `mark-now` 는 실제 사건 행을 남기고 영상 상태는 `NOT_BUILT`. 영상 목록 · 영상 하나 · 관절 기록은
  501 `CLIP_PIPELINE_NOT_BUILT` · `JOINT_LOG_NOT_BUILT` 와 한 줄 글.

## 폰 QR 페어링 (u08)

경로는 API 명세 §3.1. 타입은 `PairingOffered` · `PairingOfferStatus` · `PairingOfferState` ·
`PairingOfferClaim` · `PairingOfferClaimed`.

- 폰(로그인한 운영)이 `PairingOffered.code` 를 QR `foothold-offer:<code>` 로 띄운다. 이 응답과
  `PairingOfferStatus` 에는 poll_secret · 연결 키가 없다.
- 로봇은 읽은 code 와 serial 로 `PairingOfferClaim` 을 보내고 `PairingOfferClaimed.poll_secret` 으로
  기존 `PairingPollResult` 를 받는다. 키는 로봇 쪽에만 간다.
- 상태는 `WAITING` → `READ` → `PAIRED`, 아니면 `EXPIRED` (시간 초과 · 새 QR) · `FAILED` (confirm 409).

## 에이전트 실시간 판 (W4-B 조정 결정)

화면 `fh-rt/1`은 유지한다. agent hello는 `fh-agent/2`이며 state.stop_ref가 필수다.
서버는 옛/다른 proto를 전용 4406 + `PROTOCOL_MISMATCH`로 닫고
AGENT_PROTOCOL_MISMATCH 사건을 남긴다. Client는 0·잠금 및 기존 대기 이유를 보존하고
최소 30초 간격으로 재접속 대기한다. 인증·권한 거부 4401/4403은 영구 중단 그대로다.
이 동작은 이번 Client 갱신이 필요하며, 미갱신 옛 바이너리를 실행할 때 그 백오프를 서버만으로 바꿀 수는 없다.

AgentState와 이를 상속하는 PhoneState의 선택 필드 `safety_reason`은
`OUTPUT_STALLED | NEED_NEUTRAL | null`이다. publisher 지연으로 잠긴 동안 `OUTPUT_STALLED`를
보내며 신선한 STOP 피드백·새 unlock·해제 피드백 뒤 null이 된다.
`NEED_NEUTRAL`은 잠기지 않은 채 입력 폐기(입력 끊김 0.3 s 등) 뒤 0 이 아닌 입력이 계속 올 때다.
정확한 0 입력이 한 번 오기 전까지 명령은 0 이며, 보고만 할 뿐 규칙을 바꾸지 않는다.
`stop_requested`·`latched` 피드백은 제어 쪽 확인(우리 출력이 멈춰 있음)이고, 물리 정지는
에이전트 `GO2_STOP_HELD` 같은 측정 증거로만 말한다. 이 사유 필드는 어느 쪽도 대신하지 않는다.
서버는 검증된 값을 로봇별 `ScreenState.safety_reason`으로 전달한다. 필드를 생략하는
옛 에이전트, 아직 상태가 없거나 오래된 상태, 오프라인 로봇은 null이다.

정지 접수 `POST /robots/{id}/stop` 202 본문은 `StopAccepted {requested: true, delivered}`이고,
화면 `stop`의 성공 `ScreenReply`에도 같은 뜻의 `delivered`가 붙는다(다른 회신에는 없다).
`delivered=true`는 그 순간 정지가 연결된 에이전트 대기열에 들어갔다는 뜻이다. 소켓으로 실제 보냈다는 보증은 아니다.
`delivered=false`는 로봇이 멈췄다는 뜻도, 안 멈췄다는 뜻도 아니다. 에이전트 연결이 없거나
막혀 서버가 지금 보낼 길이 없다는 뜻이다. 정지 감사 기록은 그대로 남는다.
`latched`는 제어 잠금(우리 출력이 멈춰 있음)일 뿐 물리 정지 확인이 아니다. 움직이던 기체가 실제로
섰는지는 에이전트의 `GO2_STOP_HELD` 같은 측정 증거로만 말한다. `delivered`도 `latched`도 그 증거를 대신하지 않는다.

AgentState·PhoneState·ScreenState의 선택 필드 `field_gate`는 `OPEN | CLOSED | null`이다.
현장 승인 관문이 있는 실기 에이전트(GatedSession)만 `gate.allowed()`로 채우고, 관문이 없거나
모르면 null이다. 서버는 받은 값을 `ScreenState.field_gate`로 그대로 넘기며, 필드를 생략하는
옛 에이전트·오래된 상태·오프라인 로봇은 null이다.
`ScreenState.stop_applied`는 `true | false | null`이다. 서버가 보낸 마지막 `stop_ref`를 에이전트가
적용했다고 보고하면 true, 관문 닫힘처럼 다른 까닭의 잠금이면 false, 상태 없음·오래됨·보낸 STOP 없음은 null이다.
`field_gate=CLOSED`이면 STOP이 로봇에 가지 않는다. `latched=true`에 `applied`가 비었거나 0이라는 것만으로 정지 출력을 뜻하지 않는다.
관문이 닫힌 에이전트는 STOP을 operator_stop으로만 기억하고 로봇 출력(StopMove 포함)을 내지 않는다.
웹 문구: 조종 준비 「현장 승인이 닫혀 있어 앱 정지가 로봇에 가지 않습니다. 리모컨으로 멈추세요」, STOP 한 줄 「현장 승인이 닫혀 정지가 로봇에 가지 않음 · 리모컨으로 멈추세요」
에이전트가 없을 때 누른 STOP 은 큐에 넣지 않는다. 에이전트가 다시 붙으면 서버가 연결 STOP (cause `agent_connected`, `stop_ref` +1) 을 보내고, 로봇은 잠긴 채 시작한다. 앞서 누른 STOP 이 나중에 전달되지는 않는다. 단 서버 조종 스위치가 꺼진 실기는 서버가 STOP 을 보낼 수 없다 (재연결 STOP 도 막힌다. 폰 직결 · 리모컨으로 멈춘다). 관문이 열린 채 붙으면 이 연결 STOP 이 같은 결과 (잠김 · 출력 0) 를 낸다. 관문이 닫힌 채 붙으면 연결 STOP 도 로봇 출력으로 이어지지 않고, 에이전트는 `stop_ref` 0 을 보고한다. 화면 상태에는 `stop_ref` 가 없으므로 화면은 `stop_applied` (서버가 보낸 마지막 `stop_ref` 를 에이전트가 적용했다고 보고하면 true, 관문 닫힘 등 다른 잠금이면 false) 와 `latched` · `field_gate` 로 이것을 안다. 사람 STOP 의 «로봇 정지 확인» 은 `stop_applied=true` 일 때만 보인다. `applied` 가 비어 있는 것은 `field_gate=OPEN` 일 때만 멈춤 출력으로 읽는다.

`AgentState`·`PhoneState`·`ScreenState`의 선택 `unlock_refused`는
`{reason, at, axes}` 또는 null이다. `at`은 UTC 시각, `reason`은 `UnlockRefused`의
고정 코드이며 lease 확인/불일치·세대 형식/불일치·출력 hold와 Core의 기존 거절 관문을
구분한다. `STILL_MOVING`이면 `axes`에 기준을 초과한 `axis,value,limit,unit`만 담는다.
Go2의 vx/vy/vz는 0.02 m/s, wz는 0.03 rad/s, gyro_x/y/z는 0.05 rad/s,
joint_0~11은 0.10 rad/s다. 축이 없으면 정지 확인 미완료를 움직임으로 추정하지 않는다.
마지막 거절은 다음 unlock이 승인될 때 null이 되며 과거 거절 시각을 유지한다.
서버는 신선한 해당 로봇 상태에만 전달하고 구 보고의 생략/null은 이전 값을 지운다.
이 필드는 해제 승인·물리 정지 확인·조종 권한의 근거로 쓰지 않는다.

`Device.status_code`는 선택 `{raw,level,reason}`이다. 명시 승인 목록과 서버 source가
readiness와 동일하게 맞는 nonzero만 `level=ACCEPTED`,
`reason=EXPLICIT_SERVER_ALLOWLIST`와 기존 `state=OK`로 표시한다. 0은 `OK`,
목록 밖 nonzero는 `ERROR`이며 raw 정수는 보존한다. 허용 코드는 장치 오류 KPI를
추가하지 않지만 STOP 잠금·다른 장치 오류·배터리 등 독립 주의 사유는 그대로다.
관측이 만료되면 `state=MISSING`으로 바꾸고 `status_code`를 생략한다.
서버는 기존 장치 info JSON에 코드를 보관하므로 DB 마이그레이션이 필요 없다.

사건/event와 run.update는 발생 FIFO를 유지한다. hello·최신 state/ACK는 이력을 앞설 수
있다. 포화는 일반 사건 우선 생략과 누락 수 사건으로 알리며 안전 사건 초과분은
프로세스 수명 동안 파일로 보존한다. 4406의 이유 문자열은 정확히 `PROTOCOL_MISMATCH`다.
옛 서버의 4403이라도 이유가 `PROTOCOL_MISMATCH`로 시작하면 새 Client는 같은 느린
재연결 정책을 적용한다. 이유 없는 인증/권한 4403과 구별한다.

서버 저장 순서는 로봇별 수신 FIFO이며 서로 다른 로봇은 공정하게 섞일 수 있다.
기존 Event.data에 서버가 `server_received_at`(UTC ISO)·`robot_sequence`(로봇별 순번)를
부여한다. 화면 타입은 바꾸지 않는다. 로봇별 접수 한도 512건·2 MiB(진단용 32건·32 KiB
포함), 초과분 파일 8 MiB를 넘기 전에 STOP·FREE 후 `1013 + ROBOT_ARCHIVE_LIMIT`로
그 로봇 연결만 닫는다. 이미 접수한 안전 사건은 버리지 않는다. Client는 이 이유를 받으면
즉시 로컬 STOP·0·잠금과 lease 폐기를 적용하며 재연결이 자동 주행 재개를 뜻하지 않는다.
상세 접수/복구·HTTP STOP 최초 인증 예외는 서버 README를 따른다.

Go2 에이전트는 리모컨의 쥠·놓음을 `REMOTE_CONTROL_CHANGED` 사건의 `data.held`로
기록하고, 최신 관측값은 hello와 state의 선택 필드 `remote_held`로 전달한다. 최초 관측
전에는 생략하며, 쥠을 관측한 뒤에는 새 중립 관측이 들어올 때까지 쥠을 유지한다.
서버는 인증된 현재 연결의 hello와 state로만 이 값을 갱신한다. 화면의 `state.remote_held`
가 `true`면 화면에 「리모컨으로 조종 중입니다」를 표시하고, `false`면 리모컨을 놓은 상태다.
`null` 또는 필드 생략은 관측 없음이다. 쥠 중 서버 앱 조종권 요청과 입력은 `REMOTE_HELD`로
거절하며 기존 STOP 권한은 적용된다. 구버전 에이전트도 접속할 수 있도록 입력 필드를
선택으로 두었다. 서버와 Go2 에이전트가 모두 갱신된 연결에 서버 관문이 적용된다.


## 조종자 표시 (11/28 웹 시뮬 탭)

`PhoneState.holder_type` (`USER` | `RUN` | null) · `holder_name` (string | null) 은 필수 칸이다. `PhoneReply` 의
`LEASE_HELD` 거절에도 같은 두 칸이 실린다 (다른 reply 에는 없음). 폰 직결 조종자는 USER 와 `PhoneHello.display_name`
(선택), 서버 중계는 그 뒤의 사람과 서버가 `AgentUnlock.display_name` 으로 내려 준 이름, 예약 실행의 RUN lease 는
RUN 과 null. 이름은 표시용이며 권한 판단에 쓰지 않는다. 모르면 null.

## 실행 일시정지 `ScreenRunControl` (11/28 #542 R5)

`lease_id` 는 `op: "pause"` 일 때만 빼도 된다 (resume · abort 는 필수, 없으면 검증 실패).

- 쥔 쪽 RUN: 로봇 담당 (O_OWN) 누구나 `{t:"run.control", id, robot, run_id, screen_id, op:"pause"}` 를 보낸다.
  run_id 는 RUN lease 의 run 이어야 한다. 서버가 RUN lease 를 풀고 (속도 0 · 잠김) run 은 PAUSED.
- 쥔 쪽 USER: 그 lease 를 쥔 화면만 `lease_id` 를 실어 pause 한다. 다른 화면은 `LEASE_MISMATCH`, 멈추려면 STOP 또는 `lease.request`.
- STOP 잠금이 우선이다. pause · resume 은 잠금을 풀지 않는다.
- 모든 pause 는 사건 `RUN_PAUSE_REQUESTED` (user_id = 보낸 사람, `data.run_id` · `data.holder_type` · `data.connection`).

## 화면이 서버 WS 로 시작한 run 의 조종권 유지 (11/28 #640)

서버 WS 로 `ScreenRunStart` 를 보낸 화면 (쥔 쪽 USER) 은 run 이 끝날 때까지 같은 `lease_id` 로 0 축 `cmd`
(`axes: [0, 0, 0]`, `seq` 는 계속 증가) 를 15 s 안에 한 번 이상 계속 보낸다 (1 Hz 이면 충분). 서버는 `cmd` 로만
lease 심장 박동을 늘리고 `ping` 으로는 늘리지 않는다. 15 s 동안 `cmd` 가 없으면 lease 가 EXPIRE 되고, 에이전트는
서버 lease 가 바뀌거나 없어진 것으로 보고 run 을 `PAUSED` `LINK_LOST` 로 둔다. 0 축 `cmd` 는 Hub 로 가지 않으므로
run 의 움직임에 끼어들지 않는다. 예약 실행 (RUN lease) 과 폰 직결 실행은 이 규칙 밖이다 (폰 직결은 1 s `ping`).

`wait_reason` `SIM_SELF_STOP` 은 사람 STOP 이 아니라 시뮬 쪽이 스스로 STOP 한 일시정지다 (상태 끊김 · 형식 오류로
다리가 잡은 STOP, 시뮬 리셋 · 에피소드 바뀜). `STOPPED_BY_USER` 는 사람 · 서버 STOP 에만 쓴다. 계획 수락 때 새 자세가
없어 길 찾기가 준비되지 않았으면 `fail_code` 는 `MAP_VERSION_MISMATCH` 가 아니라 `NAV_UNAVAILABLE` 이다.

## 지도 (S3a)

`SiteTree`, `MapVersionCreate`/`MapVersion`/`MapVersionList`, `MapFeatures`,
`MapUpload`, `FloorConnectorList`를 제공한다. 좌표 쌍과 origin은 TS 튜플이다.
지도 요소 오류는 422이며 detail의 element/elements는 문제 필드 경로다.
원시 이미지 업로드 뒤 YAML을 연결해 새 upload_id를 받는 두 단계 형식과
용량 제한은 [서버 README](../server/README.md#원시-업로드-두-단계)를 따른다.
지도 판의 SUPERSEDED는 층의 approved_version_id로 계산하며 DB 행은 불변이다.


S4a 지도 결재 목록/처리 응답은 `Approval`/`ApprovalList`, 상세는 `ApprovalDetail`,
입력은 `ApprovalApprove`/`ApprovalReject`다. `ApprovalDetail.preview`는 층 ID/이름과
대상·기준 판 번호를 담고 목록은 미리보기 자료를 싣지 않는다.
이번 지원 종류는 MAP_REVISION/MAP_ROLLBACK이며 status는 PENDING/APPROVED/REJECTED/
CANCELED/STALE이다. target/base_ref의 판 ID로 기존 MapDiff API를 조회한다.
MapVersion.status에 CANCELED를 추가했다. 기존 생성물 필수 필드의 추가는 없어
기존 웹 지도 fixture의 필드 보충은 필요하지 않다. 웹의 결재 화면·이동·실제
요청/결과 알림 연결 및 기존 운영자 저장/되돌리기 403 가짜 응답 갱신은 화면 소유 작업이다.

PR32 검토 반영: 사유/의견·지도 저장/되돌리기 reason은 Cc/Cf 문자를 서버에서 거부한다.
알림 종류·notify_prefs 키는 06의 APPROVAL_DECIDED이며 0011이 이전 APPROVAL_RESULT를
이관한다. 요청자는 승격 뒤에도 자기 결재의 승인/반려를 할 수 없고 취소만 가능하다.
행위자 본인은 결정 알림 수신자에서 제외한다.

## 작업·임무·시나리오 (S5a)

`Action`/`ActionOption`, `MissionWrite`/`Mission`/`MissionList`,
`ScenarioWrite`/`Scenario`/`ScenarioList`, `ScenarioPreview`를 추가했다.
배정과 실행 동작 구현은 후속이다. 직결 실행 계약은 아래 scenario/1 절을 따른다. `PhotoParams`/`WaitParams`/`ConfirmParams`/
`SensorLogParams`가 인자 범위의 정본이며 MissionStep의 action에 따라 서버가 검사하고
기본값을 채운다. MissionStep.params의 TS 표현은 JSON 객체이므로 클라이언트의
타입 검사만으로 잘못된 작업별 인자를 검출하지는 않는다.

입력/출력에서 공유하는 MissionStep·ScenarioPoint(하위 ScenarioWaypoint 포함)·
ScenarioFinish는 입력의 기본값 생략을 표현하도록 스키마에서 해당 필드가 선택이다.
실제 응답은 params/yaw/waypoint_ref/target 기본값도 포함한다.
시나리오 판의 number는 선택한 판이며 version/latest_version/archived_at은 본체의
현재 값이다. 최신 조회의 ETag/If-Match는 현재 version을 사용하고 ?version=n 응답은
ETag를 생략한다. Action.options는 camera/device 선택지별 장치 요구·가능 여부·이유이며,
작업 available은 하나라도 가능한 선택지가 있는지를 뜻한다. 작업 requires는 선택지의
공통 필수 장치만 담으며 params 기본값 자체의 지원 여부는 options로 확인한다.
waypoint_ref는 지점 ID이고 좌표 차이 상한은 0.05 m다. 본문 검사422의 detail.elements는
문제 경로 배열이고 preview 자료는 detail.preview다. query/path 오류는 공통400이다.
범위·인자 상한·preview의
직선/직접 연결점 거리 한계·428/409/422는 서버 README S5a 절을 따른다.


## 시뮬 월드 지도 연결 (ADR-003 ②)

`SimWorld.map_id`는 지도 트리의 건물 ID이며, 선택 필드 `floors`는 등록된 층의
`floor_id`·`name`·`floor_z`(월드 m)·현재 승인 `map_version_id`를 담는다.
미등록 월드는 `map_id=null`, `floors=[]`다. 서버가 로그인 조직의 등록 자료를 연결하며
simmgr는 지도 DB를 소유하지 않는다. 기존 `id`와 월드 실행 가능 여부는 바꾸지 않는다.
`MapBuilding.sim_world_id`, `MapFloor.provenance`/`floor_z`, `MapVersion.provenance`도
선택 추가 필드다. 출처는 `HUMAN`/`SIMULATION`이며 기존 `MapVersion.source`의
IMPORT/EDIT/ROLLBACK/SLAM(만든 방식)과 구분한다. 사람이 시뮬 층을 편집·되돌려도
SIMULATION 출처를 유지한다. 서버 업로드 ID 재사용·YAML 연결 복사도 지도 판의 출처를 보존한다.

장소 `MapSite.purpose`는 `SIM` 또는 `REAL`이다. `POST /sites`는 `SiteCreate`로
purpose를 받고 생략하면 `REAL`이며, 이름 수정은 purpose 변경을 받지 않는다.
0026 이관은 보관 장소와 다른 조직을 포함한 기존 장소 전부를 `SIM`으로 바꾸고,
새 시뮬 월드·지형 장소도 `SIM`으로 만든다. 기존 지도·시나리오·배정 행은 보존한다.

시나리오의 구분은 지도 출처가 아니라 지점·GO_TO 종료 지점이 속한 장소 purpose를 따른다.
`SIM`·`REAL`을 함께 참조하는 생성·수정·미리보기는 `409 SCENARIO_MIXED_PURPOSE`이다.
`SIM` 장소 시나리오의 로봇 배정·배정 승인 요청은 로봇 종류와 무관하게
`409 SIM_SCENARIO_NO_ASSIGN` («시뮬 시나리오는 시뮬 탭에서 바로 실행합니다»)이다.
`REAL` 장소의 배정은 기존대로이며, 복사된 SIMULATION 출처의 지도 판을 실기 로봇에
배정하는 기존 `422 SIM_MAP_REQUIRES_SIM_ROBOT` 경계도 유지한다.
이 오류들은 `ScenarioTargetErrorCode`로 생성된다.

미리 만든 임무 판은 표시·기록용 이름이며 `Mission.steps=[]`로 읽힌다.
일반 `MissionWrite`는 기존대로 작업 1개 이상을 요구한다. 지도 판 승인 흐름은 바꾸지 않는다.

## 시나리오 실행 공통 계약 (scenario/1, 05 §13.10)

`PhoneMessage`의 `PhoneRunStart`는 고정 시나리오 판·단일 층/지도 판 참조만 받는다.
계획·좌표를 start 본문에 싣지 않는다. `RunPlan`은 에이전트가 자료 API에서 검증한
1구간·1~200개 순서 지점 스냅샷이다. `RunGoal.mission_version`은 고정 임무 판이며
임무 이름도 함께 보관한다. 종료 방식은 기존 `ScenarioFinish`를 사용한다. 현재 층·종료
목표·월드 바인딩/해시 대조, 자료 API 인증과 출발 관문은 후속 에이전트/서버 구현 책임이다.

`PhoneRunControl`은 pause/resume의 lease·screen 증명과 resume 비밀값을 검사한다.
abort에는 이 증명을 강제하지 않는다. 실제 PAUSED·원 주체 또는 서명된 run_cancel 권한은
에이전트가 검사해야 한다. return과 `PhoneRunConfirm`은 예약 형식을 표현할 뿐 첫 판에서
항상 UNSUPPORTED_OPERATION으로 응답해야 한다. `PhoneWelcome.capabilities.run_contract`
선택 확장이 scenario/1일 때만 실행 화면을 연다. 없는 구 에이전트에 실행을 보내지 않는다.

직접 상태는 `PhoneRunUpdate`(t=run.update), 재접속 첫 `PhoneState.run`은 비밀값 없는
`RunSnapshot`이다. 별도 run.status 프레임은 §13.10에 없으므로 정의하지 않는다.
`RunStatus`는 새 CANCELED와 예약 WAIT_CONFIRM을 포함한다. `RunRecordStatus`/
`CurrentRun`은 ABORTED 기록 호환을 제공한다. 기존 `RunCopy.status`는 내부 Session의
RUNNING을 보존하기 위해 문자열로 유지한다. PAUSED 이유는 RunWaitReason이며 실패 코드로
쓰지 않는다. 알려진 실패/거부 표는 RunFailCode/RunRejectCode로 내보내되 fail_code 문자열은
미래의 알 수 없는 실패를 일반 실패로 표시할 수 있도록 유지한다.

`PhoneReply.detail`은 시작/재바인딩 연결에만 돌려줄 `RunResumeDetail`이다. 토큰의 실제
256 bit 난수 생성·해시 보관·회전·연결 제한과 출력 필터링은 후속 에이전트 책임이다.
`PhoneTicketClaims.run_cancel`은 엄격한 boolean, 선택 필드이며 생략=false다.
기존 purpose/surface 의미와 수명 상한을 바꾸지 않으며 PhonePassRequest에 자가 권한
주장 필드를 추가하지 않는다. `run_pause_timeout_s`(양의 초, 기본 600)는 에이전트 설정이므로
start·출입증·조직 설정 계약에 넣지 않는다.

전환 기간 `AgentRunUpdate` 서버 입력은 상세 상태 외에 기존 RUNNING/ABORTED를 읽는다.
agent_instance_id/report_seq/monotonic_s는 생략 가능하되 제공하면 셋 모두 필요하며 null은
거부한다. 새 직접 `PhoneRunUpdate`/`RunSnapshot`은 RunStatus만 쓴다.
새 영속 전이는 필수 식별자·상세 상태의 `DurableAgentRunUpdate`, 연결된 모든 원인/종료/
지점 사건은 `DurableAgentEvent`를 사용한다. 무식별 구 보고는 비실행 사건/원격측정·옛
메모리 Session 표시만 허용하며 새 영속 실행을 생성/변경/종료하거나 ACK할 수 없다.
읽기 파서와 별도로 DB 경계 강제(2a)·생산자 전환(2b)이 필요하다.
`AgentEvent`의 일반 사건에는 이 식별자가 선택이며, 세 필드는 함께 있어야 한다.
RUN_STARTED/RUN_WAYPOINT_ARRIVED/RUN_WAYPOINT_RECORDED에는 식별자가 필수다.
지점 사건의 data는 RunWaypointArrived/RunWaypointRecorded로 검사하고 봉투 식별자와
대조한다. 기록 결과는 DISPLAY_ONLY다. `RunRecorded`는 DB commit 뒤 수신 확인이며
실행 명령이나 재개 권한이 아니다. 영속 outbox·순서/중복 제거·트랜잭션·ACK 시점은
후속 에이전트/서버 구현에서 검증한다. 기존 소비자는 이 단계에서 수정하지 않았다.

`AgentScenario`는 `GET /agent/scenarios/{id}?version=n`의 데이터 응답이다. 기존 시나리오
응답처럼 `id`/`number`가 고정 시나리오 참조이며, 저장된 순서의 `waypoints`는 층·지도 판과
임무 ID·고정 판·표시 이름을 모두 담고 `finish`는 저장된 종료 방식/목표를 담는다.
응답 자체를 단일 층으로 자르지 않는다. 에이전트가 이 자료의 모든 참조·종료 목표를 대조한
뒤에만 RunPlan을 만들며 여러 층/지도 판은 출발 전에 거부한다(§13.10.2).
새 실행 경계는 `ProvenAgentScenario.map_proofs`가 필수다. `RunMapProof`는 floor/map UUID,
PNG의 image_sha256, 원본 PGM의 source_pgm_sha256(각 실제 바이트 SHA-256), origin(m/rad),
resolution(m/cell), width/height(픽셀), HUMAN/SIMULATION source와 world_id/ros_floor_id를
담는다. SIMULATION은 월드/ROS 층 바인딩 필수, HUMAN은 두 값 null이다. 모든 지점/GO_TO
참조를 중복·누락 없이 덮어야 한다. 서로 다른 PNG/PGM 해시는 별도로 검사하고 raster
좌표/축/행 방향·unknown도 대조한다. UUID는 해시가 아니다. 신뢰된 현재 월드/episode/epoch·
층·로컬 실제 바이트/좌표 정보 대조는 에이전트 validator가 수행하며 누락도 fail-closed다.
기존 AgentScenario의 증명 생략/null 읽기는 실행 허가가 아니다.

`RUN_STARTED.data`는 `RunStarted`로 검사한다. run/scenario 고정 판·층/지도 판·시작 주체
user_id/device_id/surface/screen_id·simulation을 담으며 resume_token 등 추가 키는 거부한다.
보고 식별자·단조 시각·robot_at은 event 봉투, robot/org와 수신 시각은 인증 링크/서버에서
얻는다. simulation과 주체는 서버가 인증 자료로 재검사하며 자기 주장만 신뢰하지 않는다.
새 영속 RUN_STARTED는 `ProvenRunStarted`로 같은 `map_proof`를 필수 보관한다. 봉투는
`DurableAgentEvent`로 검증하고 서버가 DB 고정 지도 증명과 대조해야 한다. 기존 RunStarted의
증명 생략은 옛 보고 읽기 전용이며 새 출발 관문에 사용하지 않는다. 계획 스냅샷은 서버가
고정 시나리오/임무 판으로 재구성한다. 이 계약만으로 validator/DB 강제가 구현되지는 않는다.

`ServerAgentMessage`는 계약에 정의된 서버→에이전트 lease/cmd/stop/unlock/ping/streams와
phone.revoke, run.recorded, run.report_rejected를 묶는다. `sim.charge` (`AgentSimCharge`, S16) 는 데모 시뮬
로봇의 BATTERY_SWAP 칸 동안 서버가 보내는 충전 신호다: `on=true` 면 칸 끝 `until` 이 필수 (놓친 off 가 충전을 늘리지
않게), `on=false` 면 `until=null`. MuJoCo 에이전트만 쓰고 다른 에이전트는 모르는 `t` 로 무시한다. `map.align`
(`AgentMapAlignment`, 11/30) 은 실기 에이전트에 가는 지도 위치 맞추기다: `anchor=true` 는 방금 찍은 자리 (받는 순간 odom 과
짝지음), `anchor=false` 는 다시 붙을 때 다시 보냄 (같은 `alignment_id` 를 쥔 에이전트만 유지), `alignment=null` 은 지움
(apps/server/RELOC-WEB-NOTE.md). `AgentMessage`는 반대 방향 입력이며 수신 확인을
포함하지 않는다. 옛 서버 run.start/run.control 명령은 이 묶음으로 새로 계약화하지 않는다.

`RunReportRejected`는 instance/seq/run_id(null 가능)에 묶인 거부이며 commit ACK가 아니다.
SEQUENCE/STORAGE만 RETRY(일시)이고 SEQUENCE만 expected_report_seq가 필요하다. 원문·
식별자를 그대로 보존해 백오프 후 FIFO replay한다. OWNER/MAP/PLAN/STATE/STEP/PROVENANCE/
CONFLICT/INSTANCE/ROBOT/NOT_FOUND/INVALID는 QUARANTINE(영구)이다(실제 코드는 RUN_REPORT_
접두사). 서버는 별도 거부 이력 commit 뒤 영구 처분을 보내고 그 순번을 소비한다. 같은
원문 replay는 같은 처분, 다른 원문은 CONFLICT이며 실행/지점에 성공 반영하지 않는다.
격리 이력 commit 실패는 STORAGE/RETRY 또는 ACK 없는 1013이다.

에이전트는 자신의 미확인 보고와 대조한 영구 처분을 원문/이유와 함께 영속 격리하여 replay
대상에서 제외하고, 0+목표 취소+입력 폐기+잠금+FAILED(RECORDING_REJECTED)로 축소한다.
격리 저장 실패면 원문 outbox 유지+PAUSED(RECORDING_UNAVAILABLE)다. 이미 종료된 실행은
다시 열지 않으며 다른 대기 보고는 순서대로 개별 처분을 받아 후속 기록을 막지 않는다.
새 start/resume는 운영자 대조 전 금지한다. 단순 재접속·삭제·가짜 ACK·수정 replay는 복구가
아니다. 운영자는 잠금/취소 확인→양쪽 식별자/지문/지도/계획/권한/마지막 기록 대조→원인
수정→감사 가능한 서버 데이터 종료/정정→격리·FIFO 대조/사람의 차단 해제 순서로 복구한다.
원문과 처분은 보존하고 실패 run은 resume하지 않는다. 새 출입증·새 run_id·STOP 확인·명시
unlock·새 중립을 거쳐 새 실행한다. 구체 원칙은 [05 §13.10.5](../../docs/spec/05-API-SPEC.md#13105-에이전트--서버-기록),
2a/2b에서 구현/검증하며 현 1013 독성 replay가 해결됐다고 주장하지 않는다.

`GET /api/v1/agent/map-versions/{id}/image`는 agent Bearer 토큰·현재 robot/org를 재검사하고
이 로봇 map.sync 배포 판 또는 인증된 고정 시나리오 조회에서 허용한 정확한 판만 반환한다.
200=image/png·no-store·증명 PNG SHA 일치, 401=인증 실패, 404=미허용/다른 조직/없는 판,
422 MAP_VERSION_MISMATCH=보관 이미지와 증명 불일치다. 최신 판/일반 사용자 URL로 우회하지
않는다. 이미지 API는 2a 미구현이며 검증된 로컬 사본으로 대체해도 증명은 필수다.

`MapVersion.model_sha256`은 그 지도 판 층의 실내 3D 모형(GLB) 하나의 실제 바이트 SHA-256(소문자
hex)이다. null이면 3D 모형이 없고 클라이언트는 2D 지도만 보인다. `MapVersion.model_floor_z`는 그
층 바닥 윗면의 world z(m)이고 시뮬 층은 worlds.json `floor_z`다(공정동 A 0 · 3.375 · 6.75).
`model_sha256`이 null이면 이 칸도 null이다. 모형은 `GET /api/v1/map-versions/{id}/model`로 받는다.
인증·소유 검사는 같은 판의 `/image`와 같고, 200=`model/gltf-binary`·`Cache-Control: private,
no-store`·`ETag: "<model_sha256>"`, 401=인증 실패, 404=없는 판/다른 조직(`/image`와 같은 응답)이거나
모형 없음(`MODEL_NOT_FOUND`), 503 `FILE_STORAGE_ERROR`=기록된 모형 파일이 서버 저장소에 없음이다.

클라이언트가 기대는 규약. GLB는 +Y가 위, 단위는 미터, 원점은 지도 world 원점이다.
glTF (x,y,z) → world (x,−z,y). 거꾸로 world (x,y,z) 는 glTF (x,z,−y). 서버는 바이트를 바꾸지 않고
변환은 클라이언트가 한 번 한다. 로봇 위치 x, y(world 미터)는 그대로 얹으며 2D 이미지의
origin/resolution 픽셀 변환은 거치지 않는다. 한 판의 모형은 그 층 하나뿐이다. 표식 높이는
`model_floor_z`가 있으면 그 값, 없으면 모형 맨 아래다. 클라이언트는 GLB 노드 이름을 찾지 않는다
(MapVersion의 floor_id는 UUID라 층 키와 맞지 않는다).

만드는 쪽 규약(서버 동기화 검사에만 쓴다). 시뮬 월드는 `apps/simmgr/worlds/worlds.json` 층 항목의
`model`(카탈로그 폴더 기준 경로, 공정동 A는 `plant_a_<층>_real.glb` 꼴)과 `sha256.model`로
선언한다. GLB 안에는 바닥 노드 `<층 키>_floor`(sim 층 이름, 예 `l1_floor`·`l2_floor`·`l3_floor`)가
하나 있어야 한다. GLB는 저장소에 넣지 않으며(`**/models/`는 무시 목록) 선언만 있고 파일이 없으면
조용히 2D만 등록한다. 파일이 있으면 동기화가 DB 쓰기 전에 크기(64 MiB 이하)·SHA-256·glTF 2 머리를
보고, 바닥 노드의 경계 상자(노드 변환 포함, POSITION min/max)를 world로 바꾸어 (1) 그 층 지도
범위(origin·resolution·크기) 안에 드는지, (2) 윗면 world z가 `floor_z`와 1 cm 안인지 본다. 지도
범위는 원점에 대칭이 아니라 y 부호가 뒤집힌 모형은 범위 밖으로 나가 거절된다. 검사에 실패하면
모형을 붙이지 않고, 이미 붙은 모형이 있으면 떼어 `model_sha256`·`model_floor_z`를 null로 둔다
(맞지 않는 3D보다 2D가 안전하다). 2D 지도는 정상 등록하며 `SIM_MODEL_REJECTED` 사건에 까닭을
남긴다. 같은 판·같은 까닭·같은 파일 sha의 거절은 한 번만 남긴다. 통과하면 서버 파일 저장소에 내용 주소로 복사해 그 층의 같은 이미지 판에
붙인다. 선언 형식 오류나 카탈로그 밖 경로는 동기화 전체를 거부한다.

계약 집중 시험은 다음과 같다. 기존 안전 셀프테스트의 기대값은 변경하지 않는다.

```sh
apps/server/.venv/bin/python -m pytest -q apps/contracts/tests
apps/server/.venv/bin/python apps/contracts/generate.py --check
npm run --prefix apps/contracts typecheck
```

## 연결 건물 정적 지도 관측 (floor-auto 1·2단계)

- 실행 `world_id=v5_building`, 시작 선택 `spawn_floor_id=l1|l2`(기본 l1).
  `v5_building/l1|l2` 요청은 시작 별칭이며 응답 identity는 `v5_building`이다.
  `SimWorld.spawn_floor_ids`와 `floors[].ros_floor_id`가 선택 키를 제공한다.
  실행 중 시작층 재선택은 거부하며 층 확정은 슬롯·세대·리스·Gazebo를 바꾸지 않는다.
- 에이전트/폰 `state.pose.floor_context`, 서버 `state.location.floor_context`가
  `robot_id, generation, run_id, epoch, floor_rev, world_id, building_id`와
  `spawn_floor_id, current_floor_id, floor_id, map_version_id, sha256,
  source_pgm_sha256, source, floor_state, reason, confirmed_sim_t`를 전달한다.
  `current_floor_id`는 ROS l1/l2 키, `floor_id`·`building_id`·`map_version_id`는 서버 UUID다.
  `pose.map_version_id`와 `Location.map_version_id`도 같은 승인 판 UUID를 보존한다.
- `source=gt_geometry`, 원본 정적 PGM은 `source_pgm_sha256`, 서버 이미지 PNG는 `sha256`다.
  서로 다른 바이트이므로 두 SHA를 같다고 비교하지 않는다. 시작 시 서버가 조직·SIMULATION
  출처·층 소속·승인 판·원본 PGM→PNG·좌표 정보를 검증한 양 층 `SimMapBinding`을 전달한다.
  승인 격자와 다르면 위치를 비우고 `binding_mismatch` 또는 `approval_unverified`를 표시한다.
- `floor_state=on_floor|transit|unknown`; on_floor일 때만 `current_floor_id`가 있다.
  transit/unknown의 위치·판 필드는 null이다. `reason`은 원본 `confirming`, `connector_*`,
  `support_off_floor`, `invalid_input`, `support_nan`, `fallen_or_tilt`, `floor_jump_*` 등을 보존한다.
  상태는 정상 수신을 계속하며 지도 전환 때문에 sim_busy·STOP·입력 0을 만들지 않는다.
- 화면은 이미지 요청 직전의 전체 문맥과 응답 시 현재 문맥을 비교하고, 일치할 때만 이미지와
  pose를 함께 표시한다. 이탈·확정·RESET에서 증가하는 `floor_rev`와 epoch를 모두 비교한다.
  양 층 승인 판은 미리 캐시할 수 있지만 transit/unknown/이미지 오류에서는 위치·목표를 숨긴다.
  지도 로딩은 수동 명령 전송의 조건이 아니다. SLAM 복원·층간 자율 목표는 이 계약의 지원 범위 밖이다.

## 다중 관측 media/1 · 외부 시점 observer/1 (VQ-A)

기존 `CameraHello`/`CameraFrame`/`CameraStatus`와 phone 카메라 토큰·영상은 그대로다.
새 `MediaHello`/`MediaMessage`는 **별도 관측 소켓**의 계약이며 안전/조종 WS union에
추가하지 않는다. 영상과 점군은 채널별 연결로 분리한다. `MediaHello`는
`robot/epoch/episode_id/channel`과 43자 토큰을 묶는다. 실기 episode_id는 null,
시뮬은 현재 episode UUID다. B는 인증된 부모 보기 연결에 결속된 10초·1회 토큰을
발급/소비하고 부모 종료·권한 취소·episode 종료 때 관측 연결을 닫아야 한다.
기존 camera_token을 media 토큰으로 재해석하거나 임의 다른 채널에 재사용하지 않는다.

- `MediaVideoFrame(t=media.video)`은 channel=`rgb|external|depth`, source는
  `rgb → d435i_rgb|go2_front`, `external → gazebo_external`, `depth → go2_depth`이다. 장치 이름을
  혼용하지 않는다. UTC `captured_at`, robot/epoch/episode/seq/frame을 매 프레임 보낸다.
  JPEG는 decoded ≤65,536B, ≤640×360, wall-clock ≤5Hz다. 새 모델은 canonical base64와
  크기·JPEG 양끝 마커를 검사한다. **완전한 JPEG decode/실제 치수 확인은 B/D 책임**이다.
- `depth`는 실제 ROS 2 깊이(16UC1 mm / 32FC1 m)에서만 만든 색상 JPEG다.
  header의 `depth_min_m`, `depth_max_m`는 필수이며 finite·0≤min<max≤10000 m다.
  색상 범위 기본 0.2–5.0 m, 가까움 빨강·멀리 파랑(OpenCV TURBO 역방향),
  범위 밖 양수는 끝 색으로 고정하며 0·음수·NaN·Inf는 검정이다.
  hardware `episode_id=null`만 허용한다. RGB/external에는 거리 필드를 생략하며
  범위를 붙여 RGB를 뎁스로 위장할 수 없다. 같은 JPEG 상한과 NO_VIDEO를 쓴다.
  실기 POST `/api/v1/agent/drive-media/depth`는 `{header, points:null}`을 받아
  `/api/v1/robots/{robot_id}/drive-media/depth` WS로 중계한다. RGB와 동일한
  로그인/ROBOT_READ·기체 담당·토큰 폐기·신선도·최신 1개 규칙을 따른다.
  이 추가는 기존 phone capabilities의 뎁스 지원을 광고하지 않는다.
- `MediaPointCloudHeader(t=media.points)`는 channel=`lidar`, source=`l1`,
  encoding=`xyz_f32le`다. JSON header 직후 같은 소켓의 **바이너리 메시지 하나**에
  순서대로 x/y/z LE float32를 보낸다. `byte_length=count*12`, count=0..4,000,
  ≤48,000B, wall-clock ≤2Hz다. `validate_payload(bytes)`는 정확한 길이와 finite,
  각 좌표 ±10,000m를 검사한다. header 없이 binary, 중간 header/다른 프레임,
  길이 불일치·잘못된 순서는 소켓 오류로 거부한다. base64/JSON 점 배열을 쓰지 않는다.
- `frame=map`은 map_version_id와 변환 시점 로봇 `pose(x/y/z/yaw)` 필수다.
  raw `lidar_link`는 둘 다 null이다. 유효 TF·현재 승인 지도 판을 확인하지 못하면
  map 점군을 보내거나 표시하지 않는다. `truncated`는 해당 스캔 절삭 표시이며 누적이 아니다.
- B/F는 채널별 seq 증가, 현재 robot/epoch/episode 결속, UTC 파싱 후 미래/오래된 시각을
  검사한다. 수신 시 1초 넘은 자료/미래 1초 초과 자료는 버리며 최신 자료 하나만 보관한다.
  전환·해지 즉시 pending binary와 이전 자료를 비운다. wall-clock 송신 간격은 영상 200ms,
  점군 500ms 이상으로 강제한다. 모델 단독 검사는 인증·시각 신선도·속도를 강제하지 않는다.
  느린 시청자 때문에 control/STOP 큐·lock·DB/journal에 대기하지 않는다.
- `MediaStatus`는 채널과 결속된 `NO_VIDEO|NO_POINTS|UNAVAILABLE` 및 이유다.
  화면이 숨거나 타일 비활성이면 구독을 해제한다.

`ExternalCameraViewRequest(t=external.view, version=observer/1)`는 별도 인증 observer
API의 요청이다. robot/episode/epoch/seq와 yaw ±π rad, pitch ±1.2 rad,
radius 0.5..10m만 허용한다. C는 현재 보기 권한·바인딩·seq를 검사하고 wall-clock ≤10Hz,
latest-only·timeout을 강제한다. entity/service/world/로봇 pose 입력은 계약에 없으며
추가 키는 거부한다. **서비스와 독립 카메라 entity는 C의 신뢰된 서버 설정에서 고정**한다.
임의 Gazebo service 프록시와 로봇 pose 변경은 금지다. 초기 시점은 로봇당 공유하며
드래그 해제/연결 종료 시 대기 요청을 버린다. 이 계약 추가는 Gazebo 실행 검증이 아니다.

## 사진·대기 실행 scenario/2 및 사진 REST 메타 (VQ-A)

`scenario/1`의 `run.start`·`DISPLAY_ONLY` 의미를 유지한다. 미지정 새 선택 필드는
기본 직렬화에서도 생략하며, 구 응답의 명시적 null을 새 실행 허가로 해석하지 않는다.
새 실행은 `PhoneCapabilities.execution` 및 `AgentHello.execution_capabilities`의
`ExecutionCapabilities(contract=scenario/2, revision, actions)`가 광고된 뒤에만
`PhoneRunStartV2(t=run.start.v2)`로 요청한다. 기존 run_contract=scenario/1 표시는 보존한다.
새 opcode를 지원하지 않는 소비자는 실행을 거부해야 하며 run.start로 자동 재시도하지 않는다.

`ExecutionCapability`는 `SUPPORTED|UNAVAILABLE|UNSUPPORTED`와 이유를 표현한다.
미광고·미확인·미지원은 실행 가능이 아니다. depth 사진은 `photo.depth/UNSUPPORTED`로
표현하며 현재 JPEG 업로드/성공 참조는 RGB만 허용한다. executor 지원 ∧ source 장치 정상
∧ fresh frame ∧ 저장 준비가 모두 충족될 때만 SUPPORTED다. 준비 상태가 바뀌면 revision을
증가시킨다. D/E는 start/resume/단계 직전에 현재 revision과 필요 capability를 재검사하고
`ExecutionCapabilities.require(required, revision)`의 실패를 거부로 처리한다.

`AgentScenarioWaypoint`/`RunGoal`의 선택 `mission_steps`+`required_capabilities`는 항상
함께 있어야 하고 정규화된 고정 단계에서 유도한 capability 집합과 정확히 일치해야 한다.
선택 필드 존재만으로 실행하지 않는다. `ExecutableAgentScenario`/`ExecutableRunPlan`의
scenario/2·revision, 필수 고정 단계와 기존 map proof 관문을 모두 사용한다. 빈 단계는
기존 가져온 표시 이름의 실제 no-op이며 새로운 작업을 추론하지 않는다. `ExecutableRunStarted`
는 같은 판/revision과 map proof를 RUN_STARTED 기록에 넣는다. D는 최신 임무가 아닌 고정
mission_id/version에서 단계를 가져오며 E는 이를 검증한 실행 스냅샷에 복사한다.

`RunWaypointRecorded.results`는 기존 DISPLAY_ONLY 또는 `RunExecutedResults(mode=EXECUTED,
run_contract=scenario/2, execution_capability_revision, steps)`다. `RunStepResult`는
step_idx/action/source, SUCCEEDED|FAILED, 실패 코드·이유와 선택 photo 참조다.
성공 PHOTO는 server commit ACK의 photo_id/source/captured_at/sha256이 필수이고 실패는
성공 참조를 담지 않는다. 실패 이후 다음 단계 결과는 금지다. D/E는
`results.validate_plan(fixed_goal, revision)`로 단계 수/순서/action/source/판을 대조하고,
인증된 run/waypoint 소유와 photo_id 소유·SHA를 DB에서 재확인한다. 모델만으로 DB 소유나
실제 실행을 증명하지 않는다. scenario/1 run에 EXECUTED 결과를 반영하지 않는다.

`PhotoUploadMetadata`는 agent 인증 REST 요청의 메타다. org_id(tenant)/robot_id/run_id/
waypoint_idx/step_idx, source=rgb, captured_at, MIME=image/jpeg, byte_length≤65,536,
sha256와 idempotency_key가 필수다. 이미지 바이트는 별도 REST binary body/part로 전송하고
안전 WS·사건·journal에는 참조만 넣는다. `validate_payload(bytes)`는 크기·마커·SHA를
검사하며 실제 JPEG decode/치수 검사는 D가 수행한다. D는 org/robot을 인증 링크에서 확인하고
run의 고정 PHOTO 단계·source·현재 실행 소유를 재검사한다. 키는 인증 org/robot/run/
waypoint/step 범위로 묶고 동일 키+동일 메타/바이트는 같은 photo_id를 재응답하며 다른 내용은
충돌로 거부한다. URL·경로·이미지 바이트 추가 필드는 거부한다.

`PhotoUploadReceipt`는 같은 메타+photo_id+stored_at이며 바이트 원자 저장과 DB 메타 commit
후에만 반환한다. E는 업로드 timeout/디스크 실패/끊김을 성공 처리하지 않고 run/waypoint/step
및 자기 generation과 일치하는 ACK만 수용한다. WAIT는 기존 WaitParams(1..3600초, 기본30)를
사용한다. 이동 취소·출력0 후 단조 시간 비차단 대기, pause 잔여시간 보존·명시 resume,
PHOTO 요청 뒤 새 프레임 및 STOP/cancel/세대 변경 이후 늦은 완료 무시는 E의 구현 책임이다.
이 계약 PR은 B/C/D/E transport·저장·실행기나 실기 지원을 구현/검증하지 않는다.

### B 연결 발급 (agent media 구현)

`PhoneWelcome.media`는 선택 필드다(구 agent는 생략, 기존 `camera_token` 불변).
존재하면 `version=media/1`, `path=/phone/media/ws`, `robot/epoch/episode_id`와
`rgb/external/lidar` capability 각각의 `available/reason/token`을 제공한다.
사용 가능 채널에만 43자·10초·1회 토큰이 있으며, 다른 채널·부모·로봇으로
재사용할 수 없다. 소비자는 각 채널별 새 WS의 `MediaHello`에 이 바인딩과
토큰을 그대로 전달하고 부모 보기 연결을 유지한다. 새 agent에 구 소비자가
연결될 때 optional response 확장을 무시하는 기존 호환 규칙을 따른다.

현 B의 시뮬 `episode_id`는 trusted launch의 native run nonce UUID이고 `epoch`는
accepted state episode다(서버 sim DB ID와 혼용 금지). launch 바인딩을 확인하지
못하면 필드를 생략한다. 실기 adapter는 episode null이다. external은 소스가
없어 unavailable이며, C와 합의한 후속 compressed 토픽은
`/v2_live/external_cam/compressed`다. 실제 연결·한계는
[agent media README](../agent/foothold_agent/media/README.md)를 본다.

## 실기 조종 불가 이유

`RobotSummary.server_drive_blocked`는 선택·nullable 표시용 목록이다. 담당자와 총괄에게만
실기의 `SWITCH_OFF`(서버 스위치), `NO_OWNER`(담당 없음), `NO_SERIAL`(기체번호 없음),
`AGENT_OFFLINE`(기존 자동 연결 관문 불충족)을 전달한다. 서버 쪽 이유가 하나도 없는데 신선한
에이전트 상태가 `field_gate=CLOSED`이면 `FIELD_GATE_CLOSED` 하나를 넣는다(이때 `server_drive_allowed`가
참일 수 있다). 허용이면 `[]`, 시뮬과 요약만
볼 수 있는 사용자에게는 `null`이다. 허용 판단은 기존 `server_drive_allowed`와 서버
조종 관문을 그대로 쓰며, 옛 서버가 이유 필드를 생략하거나 `null`로 보내면 기존 안내를 쓴다.

## Go2 표시용 로봇 정보

`AgentState.robot_info`와 이를 상속한 `PhoneState.robot_info`는 선택 필드다.
서버는 직접 agent 값을 `RobotSummary.robot_info`와 `ScreenState.robot_info`로 전달하고,
`PhoneStateUpload.state.robot_info`는 별도 `phone_relay.robot_info`로만 전달한다.
기존 agent·시뮬은 필드를 생략한다. 다음 필드의 표시용 값은 안전 판단에 연결하지 않는다.

- `source: "GO2_DDS"`: Go2 lowstate/sportmodestate 측정 캐시 출처(폰 전달 시 외부 출처는 `PHONE`).
- `attitude.roll`, `attitude.pitch`: LowState `imu_state.rpy`의 rad 값, -π..π 유한값 또는 null.
- `error_code`: SportModeState의 원시 uint32 정수 또는 null. 펌웨어별 의미는 미확인이고 V2에서는 운동 상태 번호일 수 있다.
- `fallen`: 기울기 추정 bool|null, `fallen_source: "imu_tilt_estimate"`. 정지·전도 안전 보장이 아니다.

수치 범위 밖·NaN·잘못된 숫자 타입은 해당 값만 null로 정규화한다. 원천 토픽이 1초를
넘으면 agent가 해당 토픽 수치를 null로 보낸다. 기존 서버 직접 상태 만료(3초)와 폰 relay
유효시간은 그대로 적용하며, 원시 `error_code` 전달은 허용 운동 상태 목록을 바꾸지 않는다.


### 조직 지형 저장소 (11-09)

`TerrainSpec`은 브라우저 `fh_custom_terrain/1`과 같은 JSON이다. 숫자는 유한한 실제 숫자,
바닥은 4~30 m, 물체는 60개 이하이며 크기·바닥 포함·시작 위치 간격을 서버에서도 검사한다.

| API | 권한·결과 |
|---|---|
| `GET /api/v1/terrains?archived=true&limit=100&cursor=…` | 같은 조직의 지형 목록 (id 순, 휴지통 포함 옵션) |
| `GET /api/v1/terrains/{id}` | 같은 조직의 저장본·수정 번호·지도 연결 읽기 |
| `PUT /api/v1/terrains/{id}` | 총괄만, `{spec, base_version}`; 신규 0, 수정은 읽은 번호. 충돌 409 |
| `DELETE /api/v1/terrains/{id}` | 총괄만, 휴지통 이동 (204, 반복 가능) |
| `POST /api/v1/terrains/{id}/restore` | 총괄만, 지형 복원 |
| `POST /api/v1/terrains/{id}/simulate` | 시뮬을 띄울 수 있는 사람 (O), 본문 `TerrainSimStart` (`{}` 가능) → 201 `SimRobot` (아래) |

**만든 지형 모의 실행 (12-03).** 서버 저장본 spec 을 정규 JSON (계약 모델 덤프 · 키 정렬 · 공백 없음, 64 KiB 이하) 으로
`FH_SIM_TERRAIN_DIR/terrain-<sha256 앞 32>.json` 에 쓰고, 그 id 를 세계로 `POST /api/v1/simulation/robots` 와 같은 길로
띄운다 (시작 자리 = spec `spawn`, 시간 만료 같음, 응답 · 오류 코드 · 끝내기 `DELETE /simulation/robots/{robot_id}` 같음).
simmgr (MuJoCo 백엔드 + 같은 `FH_SIM_TERRAIN_DIR`) 가 파일 sha256 · 크기 · 심볼릭 링크를 확인하고 브라우저와 같은
`buildTerrain` (`apps/simagent/terrain-world.mjs`) 으로 세계를 만든 뒤에만 로봇을 띄운다. 거절은 만들기 전
`400 SIM_WORLD_INVALID` (설정 · 파일 없음은 `404 SIM_WORLD_NOT_FOUND`). 서버 쪽 오류: `404 NOT_FOUND` ·
`409 RESOURCE_ARCHIVED` · `422 INVALID_TERRAIN` (본문 · 저장본 검증 · 크기) · `503 SIM_TERRAIN_DISABLED`
(서버에 폴더 설정 없음) · `503 FILE_STORAGE_ERROR`. 승인 지도 연결 (`map_bindings`) 은 보내지 않아 지형 지도 위 위치 ·
임무 실행 · 찍은 목표는 없다 (손 조종 · 영상 · 라이다는 됨).

운영자는 읽기만 한다. 지형 휴지통은 생성된 지도·브라우저 사본을 지우지 않는다.
저장은 원자적으로 지형 번호와 새 승인 지도 판을 만든다: «시뮬 지형» › 지형 이름 › 1층.
동일 지형은 이름이 바뀌어도 같은 층을 쓰며 지도 파일은 기존 `maps/<floor>/*.png` + ROS YAML,
Upload/MapVersion 경로와 옛 판 관리 방식을 쓴다. 해상도 0.05 m·중앙 바닥의 왼쪽 아래 원점·
위에서 아래 이미지 행·보수적 물체 격자는 `buildTerrain`과 바이트 단위 대조한다.
`MapFloor.terrain_id` 및 불변 Upload 메타데이터의 `terrain_id/terrain_version/terrain_spec`이 출처다.
지도 휴지통의 상위 장소·건물·층이 있으면 자동 복원하지 않고 409로 막는다.
시뮬 열기는 웹이 서버 사본을 같은 출처 localStorage에 써 기존 custom 주소로 연다.
지도 층에서 지형 시뮬을 직접 여는 연결은 이번 범위에 포함하지 않는다.

브라우저 임시본의 마지막 서버 수정 번호는 `fh.customTerrain.<id>:base` 별도 키로 보관한다.
화면 재진입 뒤에도 이 번호를 `base_version`으로 보내며, 서버 목록의 새 번호로 몰래 갱신하지 않는다.
이 메타데이터는 `TerrainSpec` JSON에 넣지 않는다. 같은 id의 로컬 수정본을 서버 사본으로 덮을 때는 확인을 받는다.
지형 편집 입구는 시뮬 탭에 두고 지도 탭의 «+ 지도 만들기»는 기존 장소·층·지도 파일 흐름을 유지한다.

## 일정 · 가용 · 예상 (app-design-lx 11/28 합의)

`ScheduleSlot`·`ScheduleSlotCreate`·`ScheduleSlotPatch`·`ScheduleDay`, `RobotAvailability(List)`,
`EstimateRequest`·`Estimate`. 서버 경로는 `GET /api/v1/schedule?day=YYYY-MM-DD&tz=Asia/Seoul`,
`POST /api/v1/schedule/slots` (201, `Idempotency-Key` 선택), `PATCH`·`DELETE /api/v1/schedule/slots/{id}` (204),
`GET /api/v1/robots/availability?start=&end=`, `POST /api/v1/estimates` 다.

- 구간은 `[start, end)` 반열린 구간이다. 끝과 시작이 맞닿으면 겹침이 아니다. 날 보기는 그 시간대의 하루와 겹치는 칸을 모두 준다.
- 같은 로봇에 겹치면 409 `SCHEDULE_CONFLICT`, `detail.slot_ids` 에 겹친 칸 id. 종류와 관계없이 모든 칸이 겹침 대상이다.
- 시나리오가 없는 칸은 `BATTERY_SWAP` 만 된다. 시나리오 id 와 판 번호는 함께 오거나 함께 빠진다.
- PATCH 는 생략은 그대로, null 은 거부한다 (`gait` 를 지우는 길은 아직 없다). 합친 값으로 순서 · 시나리오 규칙을 다시 본다.
  PATCH 로 바꿀 수 있는 것은 로봇 · 시각 · 종류 · 걷기 모드뿐이다. 시나리오 · 메모 · 배정을 바꾸려면 칸을 지우고 새로 넣는다 (의도, 바뀐 시나리오가 같은 칸 id 로 남지 않게).
- `ame2` 처럼 준비 안 된 걷기 모드는 `CONFIRMED` 칸이 될 수 없다 (409 `GAIT_NOT_READY`). 초안은 된다.
- 일정 사건 (`SCHEDULE_SLOT_*`) 의 갈래는 `RUN` (임무).
- 가용 `state` 는 진행 중 실행이 먼저다 (팀장 12/04 18:43 K-15). 로봇 요약에 `current_run` 이 있으면 겹친 정비 · 교체 칸이 있어도 `BUSY` 이고,
  `busy_slot_id` 는 그 실행의 칸 (없으면 정비 · 교체가 아닌 칸, 그것도 없으면 null · `busy_label` 은 시나리오 이름). 실행이 없을 때만
  끝이 가장 늦은 겹친 칸으로 `MAINTENANCE` · `CHARGING` · `BUSY` 를 정한다. 웹 관제 · 로봇 탭도 같은 규칙 (`proto/u5` `availOnRun`).
- 예약 실행 (11/28): `CONFIRMED` 칸의 시작 시각에 서버가 칸 만든 사람 이름으로 #537 과 같은 `run.start` 를 보낸다.
  조종권은 기존 RUN holder lease (`holder_type` `RUN:<run_id>`, STOP 확인 뒤), 에이전트는 그 lease 로 그 run 하나만 시작한다.
  `run_state`: null → `STARTING` → `STARTED` (`run_id`) → `DONE` | `FAILED`, 또는 `SKIPPED` | `MISSED`, 까닭은 `run_code`.
  사람 USER lease · 요청 · 넘김이 있으면 기다리지 않고 `SKIPPED LEASE_HELD`. 실기 칸은 시작하지 않는다 (`SKIPPED REAL_ROBOT_SCHEDULE_DISABLED`, 여는 곳은 서버 설정 `FH_SCHEDULE_REAL_ROBOTS` 하나 · 기본 꺼짐 · 실기 STOP 확인 뒤). 끊긴 로봇은 `MISSED ROBOT_OFFLINE`.
  한 칸은 한 번만 (run_state 가 비었을 때만 잡음 · `run_id` 유일). 실행이 걸린 칸은 PATCH · DELETE 409 `SCHEDULE_SLOT_RUN`.
  다음 칸이 `BATTERY_SWAP` 이면 사건 `SCHEDULE_BATTERY_SWAP_NEXT` 만 남긴다 (시작하지 않음). 사건 `SCHEDULE_RUN_*`.
  잠금은 사람만 푼다 (SF-02). 서버는 예약 실행에서 unlock 을 보내지 않는다 (11/28 19:24).
  정상 넘김 STOP (원인 `lease_release` · `lease_take` · `lease_transfer` · `run_takeover` · `transfer_canceled` ·
  `run_finished` · `scheduled_run` · `run_paused` · `admin_takeover`, 양쪽 `HOLD_CAUSES`) 은 에이전트가 잠그지 않고 0 으로 세우기만 하며,
  서버는 `stop_ref` 맞춤 · `applied` 0 · 잠기지 않음으로 RUN lease 를 준다 (예전 «잠김 확인» 대신).
  RUN lease 를 받은 뒤 새 state 가 `latched=false` · 0 이면 `run.start` 를 보내고, `latched=true` (사람 STOP ·
  넘어짐 · 고장 · 연결 끊김 · 다시 붙음) 면 `SKIPPED STOP_LATCHED` 로 끝낸다. RUN lease 뒤에 온 폰 STOP 도 같다.
  예전 «확정한 사람이 잠금 해제를 미리 누른 것으로 봄» (`FH_SCHEDULE_PRE_UNLOCK`) 은 지웠다. 사건 이름
  `SCHEDULE_PRE_UNLOCK` 은 옛 기록 표시용으로만 남는다. 확정한 사람 권한이 없거나 확정한 사람이 없으면
  `SKIPPED CONFIRMER_NOT_ALLOWED`. `ScheduleSlot.confirmed_by` 는 만들 때 CONFIRMED 면 만든 사람,
  PATCH 로 종류가 CONFIRMED 가 되면 그 사람, CONFIRMED 가 아니게 되면 null 이다.
  `STARTED` 칸은 `end_at` + 60 초가 지나도록 에이전트 보고가 없으면 `FAILED RUN_REPORT_LOST`. 늦게 온 보고는 `SCHEDULE_RUN_LATE_REPORT` 사건만 남기고 칸 상태는 그대로.
- 권한은 배정과 같다. 조직 사용자는 모두 읽고, 바꾸기는 총괄 또는 그 로봇 담당만. 다른 로봇으로 옮기면 두 로봇 모두 권한이 있어야 한다.
- 가용 `state`: 기간과 겹치는 칸이 있으면 `BUSY` (끝이 가장 늦은 칸을 `busy_*` 로), 없으면 연결이 끊긴 로봇은 `OFFLINE`, 그 외 `FREE`.
  `CHARGING` 은 서버에 충전 신호가 없어 지금은 내지 않는다. `demo` 는 서버에 그런 로봇 필드가 없어 항상 false, `sim` 은 `Robot.simulation`.
  연결 · 배터리 · 위치는 로봇 요약과 같은 가림 규칙이라 담당 아닌 운영자에게는 `battery_pct` · `location_label` 이 null 이고 연결을 몰라 `OFFLINE` 대신 `FREE` 로 보일 수 있다.
- 예상 `length_m` 은 시나리오 저장 때 지점 순서로 잰 `est_distance_m` (직선 · 연결점 경유, Nav2 아님).
  걷기 속도와 배터리 %/분은 `apps/server/fh_server/schedule.py` 의 미실측 추정 표 한 곳에 있고, 그래서 `estimate_source` 는 지금 항상 `TABLE_UNMEASURED` 다.
  `task_s` 는 임무의 WAIT (지점 `wait_s` 가 덮음) · SENSOR_LOG 초, PHOTO · OPERATOR_CONFIRM 은 고정 표. `margin_s` 는 그 로봇에서 `start` 에 진행 중이거나 뒤에 오는 첫 칸 (`end > start`) 의 시작 빼기 `eta`, 없으면 null. 진행 중인 칸이 있으면 음수다. 이미 넣은 칸을 다시 예상할 때는 `exclude_slot_id` 로 그 칸을 뺀다.
  `end_battery_pct` 는 지금 배터리를 볼 수 있을 때만 값이 있다.

## 손 조종 한 식 (teleop · 11/28)

`teleop.py` 가 정본, `teleop.ts` 가 같은 연산 순서의 TS 짝이다 (생성물 아님 · `tests/test_teleop.py` 가 node 로 불러 같은 표를 대조).
키보드 · 화면 조이스틱 · 폰 손잡이 · 실기 START 리모컨이 같은 막대 값에 같은 속도를 낸다.

- 막대 `[전후, 옆, 돌기]` -1..1 (+ = 전진 · 왼쪽 · 왼쪽으로 돌기). `|s| < stick_deadzone` 이면 0, 문턱 밖 값은 늘리지 않는다.
- 전후 `s·|s| × 상한` (제곱 · 실기 `policy/lowlevel.py` · `runner_cpp/src/core.cpp` `remote_want` 와 같음), 옆 · 돌기 `s × 상한` (직선).
- 상한 `teleopCaps(settings, simulation)`: 시뮬 전진 · 후진 `sim_max_vx`, 옆 `sim_max_vy`, 돌기 `sim_max_wz`. 실기 `real_max_vx` · `real_max_vx_back` · `real_max_vy` · `real_max_wz`.
- 키보드 `keyStick(keys, caps, sim_key_vx)` → 막대 위치 (화면 조이스틱이 그 위치를 그린다) → `stickVelocity`. 키 배치 `KEYMAP`.

## 서버 글 코드 (S8, 11/29)

정본은 `messages.py` 한 곳이다. 타입은 `MessageCode` · `MessageParamsByCode` (코드마다 값 모양 하나).

- `Event.message_code` · `message_params`, `Notification.title_code` · `message_code` · `message_params` 를 더했다.
  모두 생략 가능하고 null 이 될 수 있다. 0046 이전 행은 null 이며, 그때 화면은 `message` · `title` · `body` 를 그대로 쓴다.
- 한국어 글은 그대로 서버가 쓴다. code 와 params 로 같은 한국어 글이 다시 만들어진다 (서버 `render_ko`, 시험 `test_message_codes.py`).
- `message_code` 는 사건 `code` 와 다를 수 있다. 같은 사건 코드라도 글이 다르면 코드가 다르다 (`APPROVAL_STALE_ASSIGNMENT` 등).
  모르는 에이전트 사건은 `AGENT_EVENT` 이고 원래 코드는 `code` 값에 있다.
- `time` 은 글 앞 HH:MM (서울 시각). 값이 null 이면 한국어 글은 기본말 (로봇 · 운영자 · 시나리오 · 결재 · 확인되지 않음) 을 쓴다.
  조사 (이/가 · 과/와 · 을/를) 는 `robot` 에서 만든다. `approved` 는 true · false · null, `compensation` 은 `NOT_CREATED` · `REMOVED_OR_ABSENT` · null.
- 숫자 값마다 `<이름>_text` 가 짝으로 붙는다. 글에 보이는 그대로의 글자다 (100.0 은 "100.0"). JSON.parse 는 100.0 을 100 으로 접으므로 글은 `_text` 로 만든다.
- 결재 종류는 `approval_kind` (MAP_REVISION · MAP_ROLLBACK · SCENARIO_ASSIGNMENT · null) 로 보낸다. `kind` 는 그 종류의 한국어 이름과 다를 때만 글이 들어가고, 보통은 null.
- 고정 글 사건 (SIM_PAIR_REPAIRED · SIM_MAP_REGISTERED · SIM_MODEL_REJECTED · SIM_MODEL_REJECTED_DETACHED) 은 값도 시각 머리도 없다.
- 사건 CSV 내보내기 열은 바꾸지 않았다.
- HTTP · WS 오류 본문 (`ErrorBody`) 은 이번에 바꾸지 않았다. 기존 `code` · `detail` 그대로다.
