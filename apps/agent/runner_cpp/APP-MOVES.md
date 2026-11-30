> 분류: 규약 · 연결 프로그램 ↔ START C++ 실행기 앱 입력 (키 · 속도 · 응답)
> 작성: Claude 세션 (오흥재 지시, app-lx) · 2026-11-26
> 근거: 팀장 11/26 08:01 「저수준 열」 · 10:17 Greet · 10:49 「리모컨 · 앱 · 키보드 · 음성이 순정이든 START 든 같게」 · 넘김은 멈춘 뒤 (조정 세션 11/26) · 실행기 `src/app_input.cpp` `src/app_socket.cpp` `src/runner.cpp` · 연결 프로그램 `foothold_agent/go2_direct/runner_link.py` `sink.py` `feedback.py` `actions.py`
> 요지: 같은 기기 127.0.0.1 UDP. 앱 동작 하나 = 리모컨 키 한 번, 화면 조종 = 막대 대신 속도 (0.3 초 끊기면 0). 리모컨이 늘 우선. 실행기가 묶음마다 응답해 연결 프로그램이 STARTED · IGNORED 를 정직하게 보고
> 상태: 양쪽 코드 · 가짜 로봇 · 가짜 소켓 시험 통과 (feat/start-input-1126-app-lx). 실기 0 회 · Jetson 설정 안 바꿈. 포트 값과 자동 시작 넣기는 팀장 결정 · 11/30 23:15 팀장: 앱 STOP 중에도 손에 쥔 리모컨 막대가 이긴다 (실행기 코드 · 시험만, 실기 미확인) · 11/30 23:45 mai: 순정 걸음 확인 · 이중 제어 감시 (실행기 시험만, 실기 미확인)

# 앱 동작 → START 실행기

## 길

```
웹 · 앱 · 음성 → 서버 action · drive API → 연결 프로그램 (fh-agent/2)
   START 표시 파일 /tmp/foothold-start-active 없음 → 순정 SportClient (전과 같음)
   있음 + FH_START_MOVE_PORT → 127.0.0.1:<포트> UDP → foothold_start --app-port <포트>
```

- 음성 · 키보드 · 앱 단추는 모두 같은 서버 API (`t: action` · `t: posture` · `t: cmd`) 로 들어오고 연결 프로그램은 보낸 쪽을 가리지 않는다. 음성 담당이 같은 API 를 쓰면 같은 결과가 난다.
- 서버는 START 중 동작 이름만 거른다 (`realtime.py` `send_action`: `LowlevelAction` · `LowlevelQuery` 밖은 `LOWLEVEL_UNSUPPORTED`). 이동 명령은 START 로 막지 않는다. 고친 것 없음.

## 연결 프로그램

- START 중 앱 동작 (`LowlevelAction`) → 조종권 · 중복 · 위험 확인 (Damp) 뒤 키 묶음. 결과는 바로 `SUCCEEDED · RUNNER_SENT`, 실행기 응답이 오면 바꾼다:
  - `STARTED` → `SUCCEEDED · RUNNER_STARTED` (실행기가 그 키로 상태를 바꿈. 동작 완료 아님)
  - `IGNORED` → `REJECTED · RUNNER_IGNORED_PHASE` (정책 밖 등) · `_REMOTE` (리모컨 쓰는 중) · `_BUSY` (같은 주기 다른 키) · `_NOT_STOPPED` (넘김인데 안 멈춤)
  - 응답 없음 → `RUNNER_SENT` 그대로 (화면은 「보냄 · 현장 확인」)
- 엎드리기 단추 (`stand_down`) 는 `L2+A`. 일어서기 단추 (`stand_up`) 는 `START+UP` (`StartPolicy` 키 · `gait.py` `START_KEY`, 12/01): 감쇠 (엎드림) 에서 리모컨 위+Start 와 같은 `start()` 길. 결과 처리는 엎드리기와 같다 (`RUNNER_SENT` → `RUNNER_STARTED` · `RUNNER_IGNORED_*`). 앱 STOP 잠금 중이면 실행기가 `IGNORED stopped` → `RUNNER_IGNORED_STOPPED` (화면 「조종 시작 먼저」), 연결 프로그램이 이미 앱 STOP 으로 잠겨 있으면 키를 보내지 않고 같은 코드. 엎드린 (감쇠) 로봇의 엎드리기는 키를 보내지 않는다 (`L2+A` 는 감쇠에서 일어선다): `SUCCEEDED · ALREADY_LYING`. 감쇠 중 보여 주는 동작 (앉기 · 악수 · 하트 · 기지개 · 인사) 은 `START+UP` 뒤 실행기 `phase` 가 `policy` 로 돌아온 것을 보고 그 키를 보낸다. 개 앉기 중 동작 · 엎드리기는 `R1+B` 로 먼저 일어선다 (`go2_direct/chain.py`, 12/01). 그동안 결과는 `RUNNING · PREPARING`, 앱 STOP · 조종권 · 리모컨 · 조종 입력이면 `FAILED` 로 멈춘다. 자세 결과는 바뀔 때마다 `GO2_POSTURE_RESULT request_id=.. action=.. status=.. code=..` 한 줄 (순정 · START 모두). 읽기 전용 조회는 순정 SDK (#498).
- 화면 조종 (START + 포트): 출력 주기 (약 50 Hz) 마다 속도 묶음을 보낸다. 잠김 · STOP · 자세 · 동작 중 · 리모컨 쓰는 중이면 0. 순정 `Move` · `StopMove` 는 보내지 않는다. 비상 정지도 속도 0 (실행기가 감속해 선다 · 엎드리지 않음).
- 실행기 응답 (속도 묶음의 응답 포함) 이 0.2 초 넘게 없으면 「START 실행기 응답이 없어」 로 화면 조종을 막는다.
- 잠금 풀기 · 걷기 가능 판단: START 중에는 순정 SportModeState 대신 실행기 응답의 `phase` 와 LowState (자이로 0.05 rad/s · 관절 0.10 rad/s 이하 = 정지) 로. `policy` 이고 기울기 60° 안이면 서서 걷기 가능, `damping` 이면 엎드림, 그 밖은 바뀌는 중.
- 포트 없음 (`FH_START_MOVE_PORT` 미설정) → 전처럼 동작은 `RUNNER_NOT_CONNECTED`, 화면 조종은 막힘.

## 묶음

한 UDP 데이터그램 = 평평한 JSON 객체 하나, 512 바이트 이하. 문자열은 출력 가능한 ASCII, 역슬래시 · 따옴표 없음. 칸은 아래 것만 (다른 칸 · 중복 칸이면 버림).

```json
{"seq": 123456789012345, "token": "<세션 토큰>", "key": "R1+B", "action": "Sit", "request_id": "..."}
{"seq": 123456789012346, "token": "<세션 토큰>", "vx": 0.6, "vy": 0.0, "wz": 0.0}
{"seq": 123456789012347, "token": "<세션 토큰>", "stop": 1, "id": 123456789000000}
{"seq": 123456789012348, "token": "<세션 토큰>", "t": "goal", "x": 1.5, "y": -0.4, "yaw": null}
```

| 칸 | 뜻 |
|---|---|
| `seq` | 보낸 쪽 CLOCK_MONOTONIC ns (부호 없는 정수). 늘어나는 번호이자 보낸 시각 |
| `key` · `action` · `request_id` | 키 묶음. 키와 동작은 아래 표의 짝만 |
| `token` | 모든 묶음에 필수. 실행기가 시작할 때마다 새로 만들어 `/tmp/foothold-start-app.token` (새 파일 · 0600 · 실행기 계정) 에 쓰는 32 자 값. 다르면 `seq` 를 건드리기 전에 버림 (`token`). 값은 기록 · 화면에 남기지 않는다 (Codex pr550 H3) |
| `stop` · `id` | 정지 묶음 (`1` 잠금 · `0` 해제 + 그 STOP 의 번호 `id`, 다른 칸 없음). 응답 `ACCEPTED`, 받은 해제의 `id` 가 지금까지 받은 가장 새 STOP 번호보다 작으면 `IGNORED stale` (Codex pr550 H2) |
| `vx` · `vy` · `wz` | 속도 묶음 (m/s · m/s · rad/s). 절댓값 2 · 2 · 3 넘으면 버림, 막대가 낼 수 있는 범위 (-1.3~전진 상한 · ±0.8 · ±1.5) 로 자름 |
| `t` · `x` · `y` · `yaw` | 찍은 목표점 (`t` 는 `"goal"`, odom 기준 m · m · rad, `yaw` 는 `null` 가능). AME-2 정책 중에만 쓰고 그 밖은 `IGNORED not_ame2`. 리모컨 · 앱 STOP 중이면 `IGNORED remote` · `stopped`. 받으면 cmds 를 ame2WorldGoal 식 (mobile/sim/ame2-adapter.js, 2 m 안으로) 으로 만들고, yaw 가 없으면 받은 때 몸에서 목표로 향한 방위를 쓴다. 막대 (리모컨 · 앱 속도) 가 움직이거나 STOP 이 오면 목표를 버리고 막대 → 목표 식으로 돌아간다 |

| action | key | 실행기 쪽 뜻 (리모컨과 같음) |
|---|---|---|
| Sit · RiseSit | R1+B | 정책 중이면 개 앉기 · 앉아 버티는 중이면 다시 서기 |
| StandDown | L2+A | 정책 중이면 엎드림 · 감쇠 중이면 다시 섬 |
| Stretch | R2+A | 정책 중이면 기지개 |
| Hello | R2+B | 정책 중이면 악수 |
| Greet | L1+A | 정책 중이면 인사. 순정에서는 SDK 이름이 없어 Scrape (1029) 로 보낸다 (`actions.FACTORY_SDK`, mai 12/01 01:49) |
| Heart | R2+Y | 정책 중이면 하트 |
| Damp | L2+B | 바로 감쇠 (비상) |
| FreeWalk · ClassicWalk | START+LEFT · START+RIGHT | 멈춘 뒤 1 초 지났을 때만 엎드려 순정 free walk · Classic 으로 넘김. 실행기만 받음 (아래 「정할 것」) |
| StartPolicy | START+UP | 순정 (high) · 감쇠에서 START 정책 시작. 리모컨 위+Start 와 같은 start() 길과 관문. 앱 STOP 중이면 `IGNORED stopped` (A7 11/29). 앱 키로 시작한 START 는 policy 전에 앱 STOP 이 오면 끊는다: 넘겨받기 중이면 순정에 남고, 서는 중이면 앉아 순정으로 돌아감 (`APP_START_CANCELLED`). 같은 묶음에 STOP 과 풀기가 함께 와도 끊는다. 새 STOP (풀린 상태에서 오거나 더 큰 번호) 을 받은 주기의 다른 앱 키 (Damp 밖) 는 `IGNORED stopped` (쥔 STOP 의 되풀이는 해당 없음, 엎드리기 그대로) (그 앞에 쌓인 START 도 서지 않음). 서는 중 LowState 가 오래됐으면 (50 ms) 앉지 않고 감쇠한 뒤 순정으로 돌아감 (리모컨 서기와 같은 신선도 관문). 리모컨으로 시작한 START 는 끊지 않음. 새로 뜬 실행기는 잠긴 채라, 에이전트는 순정 중에도 조종권자의 잠금 풀기 때 풀기 묶음을 보낸다 |
| Ame2Policy | START+DOWN | 리모컨 아래+Start 와 같은 길: 순정 · 감쇠에서 서서 AME-2 로, START 로 걷는 중이면 멈춘 뒤 AME-2 로 바꿈. 모델 · 자세 · 지도 장이 없으면 `IGNORED` 에 까닭 (`not_loaded` · `no_map_source` · `pose_stale` · `map_stale`). 앱 STOP 과의 관계는 StartPolicy 와 같음 (`IGNORED stopped`, policy 전 STOP 이면 끊음). 응답 `policy` 는 서고 난 뒤 `"ame2"` (12/01, gait.py `ame2`) |
| StandUp | START+UP | AME-2를 켠 에이전트의 자세 · 앞 단계 일어서기. 감쇠에서 선택된 정책으로 다시 서며, AME-2는 모델·자세·지도가 신선해야 한다. 정책 중이면 거절한다. 앱 STOP·리모컨 우선은 StartPolicy와 같다. |

Sit 과 RiseSit 은 같은 키라 실행기가 지금 상태로 어느 쪽인지 정한다 (리모컨과 같음).

## 실행기 (`--app-port <포트>`, 0 또는 생략 = 끔)

1. 127.0.0.1 에만 묶는다. 보낸 쪽이 127.0.0.1 이 아니거나 세션 토큰이 다르면 버린다 (같은 기기의 다른 프로세스 · 다른 계정은 토큰 파일을 읽을 수 없다. UDP 라 보낸 쪽 uid 는 확인하지 못한다). 제어 주기 (5 ms) 마다 non-blocking 으로 쌓인 묶음을 최대 64 개 읽는다. 1024 미만 포트는 거부.
2. 버림 (응답 없음): 512 바이트 넘음 · 형식 틀림 · 키와 동작 짝 틀림 · 속도 범위 밖 · `seq` 가 마지막 받은 값 이하 · 0.5 초보다 오래됨 · 20 ms 넘게 앞섬. 버린 수를 세고 `APP_DROP {reason, dropped}` 를 1 초에 한 번까지 기록.
3. 키: 그 주기에만 리모컨 키에 OR 로 더한다. 다음 주기에는 뗀 것으로 본다. 그래서 실행기의 모든 관문 (정책 중에만 동작 · 동작 중 누름 무시 · 넘어짐 · 신선도) 이 리모컨과 똑같이 걸린다. 한 주기에 키 하나 (나머지 `busy`), 같은 묶음 안에 Damp 가 있으면 Damp.
4. 속도: 막대가 중립일 때만 `remote_want` 대신 쓴다. START는 `shape_command` · `slew_command`, AME-2는 막대 좌표를 목표로 바꾸는 식을 쓴다. 둘 다 마지막 앱 속도에서 0.3초가 지나면 앱 입력을 버려 중립으로 처리하고 잠금은 추가하지 않는다. 앱의 찍은 목표점도 같은 Core 속도 관문을 거친다.
5. 리모컨 우선: 그 주기에 리모컨 막대 (0.05 이상) 나 버튼이 하나라도 있으면 앱 키 · 속도를 버리고 (`remote`) 앱 속도는 지운다 (새 묶음이 와야 다시 씀). 단 앱 L2+B 는 늘 받는다. 리모컨 L2+B 는 원래대로 언제나 감쇠. 팀장이 바꿀 수 있는 규칙이다.
   **앱 STOP 은 앱 움직임만 잠그고, 손에 쥔 리모컨이 이긴다 (팀장 11/30 23:15 결정. 11/28 「키보드 전진이든 조이스틱 전진이든 앱 STOP 이 먹어야 한다」 를 대체).** 정지 묶음 `{seq, token, stop: 1, id}` 을 받으면 앱에서 온 움직임 (화면 · 키보드 · 모바일 · 음성 · 임무 · 정책 명령의 속도) 을 바로 0 으로 잠근다. 잠긴 동안 앱 속도는 `IGNORED stopped` 이고, 잠기기 전에 받은 앱 속도도 지운다. 정책은 감쇠 없이 감속해 선다. 리모컨 막대 (0.05 이상) 나 버튼이 하나라도 있으면 그 주기의 걷기 목표는 막대 값이다 (잠금 중에도 로봇이 막대를 따른다). 손을 떼면 목표 0 으로 서고, 잠금은 그대로 남는다. 잠김은 그 STOP 번호 이상의 해제 묶음 `{seq, token, stop: 0, id}` 으로만 풀린다. 막대를 놓거나 앱 속도 묶음이 와도 풀리지 않는다. 리모컨 L2+B 와 다른 키는 전처럼 먹는다. 잠금 중 START 거절 · 앱 START 끊기 · 보행 전환 취소는 그대로다 (막대만 잠금을 넘는다). 리모컨이 잠금을 넘어 모는지는 응답의 `remote: true` 와 `stopped: true` 가 함께 오는 것으로 안다 (6 번).
   - **실행기는 잠긴 채 시작한다 (SF-02 · Codex pr550 H4).** 실행기를 다시 켜도 잠김이 사라지지 않는다. `--app-port` 를 켠 실행기는 연결 프로그램의 해제를 받기 전까지 앱 속도를 받지 않는다. 리모컨 막대와 키 (서기 · L2+A · L2+B 등) 는 먹는다 (팀장 11/30 23:15).
   - **보행 전환 취소 (Codex pr550 H1).** 잠긴 동안 (또는 전환 중 잠기면) START+LEFT · START+RIGHT 넘김은 앉기 · 순정 모드 복귀까지만 하고 다시 서기 (RecoveryStand) · 걸음 선택은 하지 않는다 (`GAIT_CANCELLED` 기록). 이미 나간 SDK 호출은 거둘 수 없어 끝까지 간다. 넘어짐 회복 서기는 그대로.
   - 연결 프로그램: operator stop (화면 · 앱 STOP, cause user_stop 또는 cause 없음) 동안 출력 주기마다 `stop: 1` 을 보낸다. 실행기에 넘긴 보행 전환 중 STOP (cause 무관) · 조종권 회수가 오면 operator stop 으로 올려 전환을 끊는다. 잠금 풀기 (unlock) 가 받아들여지면 응답 `stopped: false` 가 올 때까지 1 초 동안 `stop: 0` 을 다시 보낸다. 결정과 보냄은 한 잠금 안에서 하고, 더 새 STOP 을 보낸 뒤의 옛 해제는 보내지 않는다.
   - 연결 프로그램은 실행기 응답 `stopped: true` 인데 자신은 풀려 있으면 (실행기 재시작 · 해제 1 초 안 미확인) 스스로 다시 잠그고 화면 사유 (`go2-drive-input` 줄) 에 「START 실행기가 정지 잠금 상태입니다 … 조종권자가 잠금을 풀어야 합니다」 를 낸다. 화면 잠금 (latched) 도 켜진다. 풀기는 조종권자의 잠금 풀기 하나다.
   - **일반 정지는 리모컨에 양보한다 · 고장은 예외 (검토 F1 · app-design-lx 결정 11/28).** 화면 숨김 · lease 반납 · 만료 같은 일반 정지는 전처럼 속도 0 이라 리모컨이 계속 몬다. 단 연결 프로그램이 끝나거나 (`close`) 출력이 고장 나면 (`emergency_stop`) 실행기를 잠근다. 고장이면 서는 쪽이 맞다. 연결 프로그램이 다시 켜지면 위 줄대로 잠김을 화면에 알리고, 조종권자가 잠금을 풀 때까지 앱 움직임은 0 이다. 리모컨 막대는 이 잠금 중에도 먹는다 (팀장 11/30 23:15, 전에는 막대로도 걷지 않았음).
6. 응답: 묶음마다 보낸 쪽 포트로 `{seq, result, reason?, request_id?, phase, remote, stopped, policy?}` (`policy` = 그 주기 뒤 `phase` 가 `policy` 일 때만 도는 저수준 정책 이름. START+UP 으로 시작한 정책은 `"start"`, START+DOWN (AME-2) 은 `"ame2"`, 정책 밖에서는 칸 없음. 연결 프로그램 걸음 칩은 이 이름 그대로 쓰고 칸이 없으면 모름 (팀장 12/01 00:30). `stopped` = 그 주기 뒤 앱 STOP 잠김. `remote` = 그 주기에 리모컨 막대나 버튼이 있음. 둘이 함께 참이면 리모컨이 잠금을 넘어 모는 중). 키는 주기 전후 phase 나 동작이 바뀌면 `STARTED`, 아니면 `IGNORED` (`phase` · `remote` · `busy` · `not_stopped`). 속도는 `ACCEPTED` · `IGNORED remote` · `IGNORED stopped`. 정지 묶음은 `ACCEPTED` · `IGNORED stale`. 목표 묶음은 `ACCEPTED` · `IGNORED not_ame2` · `remote` · `stopped`. 같은 주기에 다른 까닭 (넘어짐 등) 으로 phase 가 바뀌어도 `STARTED` 로 보일 수 있다.
7. 기록: 키마다 `APP_KEY {key, started}`.

## 순정 넘김은 멈춘 뒤에만 (리모컨 · 앱 같음)

정책 중 start+왼쪽 · 오른쪽 (앱 START+LEFT · START+RIGHT) 은 아래가 모두 1 초 (`handover_still_hold`) 이어졌을 때만 엎드려 넘긴다. 값은 `src/runner.cpp` 상수, 실기에서 조정한다.

| 조건 | 상수 | 값 |
|---|---|---|
| 정책 명령 (감속 뒤) 축마다 | `handover_command_max` | 0.02 |
| 추정 몸 속도 x · y (`--debug-est` 가 있을 때만 봄) | `handover_speed_max` | 0.10 m/s |
| 자이로 축마다 | `handover_gyro_max` | 0.30 rad/s |

아니면 무시하고 `HANDOVER_REFUSED {not_stopped}` 를 남기며 정책은 계속 돈다. 누른 채 기다려도 넘기지 않는다 (떼고 다시 눌러야). 감쇠 중 넘김 · L2+B · 넘어짐 처리는 그대로.

넘김 끝의 걸음 선택은 펌웨어 상태로 확인한다 (mai 11/30 23:45). FreeWalk · ClassicWalk 답이 0 이어도 2 초 안에 Classic 은 SportModeState `error_code` 2010, free walk 는 2010 이 아니면서 CheckMode 이름 `mcf` 가 보여야 `FACTORY_GAIT` 이다. 세 번 다 안 되면 `FACTORY_GAIT_FAILED {classic|free_walk, 시도 수}` 를 내고 phase 는 `high` 로 돌아간다. 키 응답 (`STARTED`) 은 엎드리기가 시작된 것만 뜻하므로, 연결 프로그램과 화면은 넘김 결과를 이 두 사건 중 무엇이 왔는지로 판단한다 (실행기 표준 출력 `{"code":...}` 과 trace).

모드 바뀜 알림 (app-lx 11/30 23:56, 팀장 23:50 실측: START 로 걷다 Classic · free walk 로 가면 늘 앉았다 일어서서 바뀜). 실행기가 넘김 키를 받아들이는 순간 `GAIT_CHANGE {gait: classic|free_walk, by: remote|app}` 하나를 내고, 결과는 `FACTORY_GAIT {gait, attempts}` · `FACTORY_GAIT_FAILED {gait, attempts}` · `GAIT_CANCELLED` (앱 STOP) 중 하나로 이어진다. 리모컨으로 시작한 넘김도 같은 사건이 나므로 앱이 모르는 모드 바뀜은 없다. 앉았다 서는 동안 들어온 리모컨 · 앱 키는 지금처럼 무시한다. 이 네 사건과 `FIRMWARE_TOOK_OVER {phase}` · `MODE_WATCH_FAILED {failures}` 는 trace 줄과 실행기 표준 출력 줄 (`{"code":"GAIT_CHANGE","gait":"classic","by":"remote"}` 꼴) 에 같은 칸으로 나온다. 다른 사건의 표준 출력은 전처럼 `{"code":...}` 만.

## 이중 제어 감시 (mai 11/30 23:45)

START 정책과 순정 동작 재생 중 실행기는 CheckMode 를 약 1 초마다 모드 일꾼에서 읽는다. 이름이 비지 않으면 (순정 폰 앱 등 밖에서 `mcf` 를 다시 고름) 그 틱부터 LowCmd 를 멈추고 `FIRMWARE_TOOK_OVER {phase}` 를 남기며 phase 는 `high` 가 된다. 실행기는 힘을 빼거나 저수준을 되찾지 않는다. 연결 프로그램과 화면은 이 사건 또는 응답 `phase` 가 `policy` 에서 `high` 로 바뀐 것을 보고 «순정이 몸을 가져감» 으로 알린다. 같은 `high` 라도 직전 사건이 `FACTORY_GAIT` · `MODE_HIGH` 이면 실행기가 스스로 넘긴 것이다. CheckMode 실패 · 시간 초과로는 멈추지 않고, 세 번 이어지면 `MODE_WATCH_FAILED` 를 한 번 남긴다.

## 시험 (실기 전, 실행한 것)

- `ctest` (호스트) 5 묶음: `runner_transitions` 에 앱 키 · 앱 속도와 만료 · 리모컨 우선 · L2+B · 나쁜 묶음 · 넘김 거부 (리모컨 · 앱), `app_input` 에 해석 · loopback 왕복 · 만료
- aarch64 교차 빌드 시험 바이너리 5 개를 qemu 로 실행
- 연결 프로그램: `tests/test_go2_start_input.py` (가짜 실행기 소켓) · `test_go2_actions.py` START 시험

## 정할 것

- `FH_START_MOVE_PORT` 값 (안: 47210) 과 자동 시작에 넣을지. 넣는 방법은 `systemd/README.md`
- 앱에서 순정 넘김 (FreeWalk · ClassicWalk) 을 켤지: 실행기는 받지만 계약 `LowlevelAction` (동작표 「저수준」 열) 에 없어 지금 서버가 `LOWLEVEL_UNSUPPORTED` 로 막는다. 켜려면 동작표 · 계약 · 연결 프로그램 `LOWLEVEL` · 화면을 함께 바꾼다
- START 중 화면의 비상 정지를 속도 0 (지금) 으로 둘지, 엎드리기 (L2+A) 로 할지
- 리모컨 우선 규칙 (지금: 리모컨이 중립이 아니면 앱 버림, 앱 Damp 만 예외)
- 걷기 모드 (계약 #525 `gait`, `go2_direct/gait.py`): START와 AME-2에서 순정 `classic`은 `ClassicWalk` (START+RIGHT), `sport`는 `FreeWalk` (START+LEFT)로 넘긴다. 표시 파일이 사라지고 순정 SportModeState가 서 있음과 error_code 2010 또는 100을 확인하면 완료한다. AME-2 진입 키는 `Ame2Policy` (START+DOWN)이며 모델, 신선한 자세와 지도가 필요하다. 정책 칩은 실행기 응답의 `policy` 값 `start` 또는 `ame2`로 정한다. 값이 없거나 모르는 값이면 칩은 모름 (null)이며 다른 응답 필드는 처리한다.
