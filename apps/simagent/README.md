# simagent · 헤드리스 MuJoCo 시뮬 (Node 물리 자식)

`mobile/sim/` 의 MuJoCo wasm · Go2 · nvidia-demo f32 정책을 Node 에서 화면 없이 돌린다. 안전 계약 (조종권 · 잠금 · 재개 · cmd.ack) 은 파이썬 에이전트 하나가 갖는다. `apps/agent/foothold_agent/mujoco_bridge` 는 ros_bridge 의 Session · Core · RosSink · Inputs · Telemetry 를 그대로 쓰고, DDS 토픽 대신 이 자식의 stdin/stdout 을 쓴다.

```
서버 ── fh-agent/2 ──> 파이썬 mujoco_bridge (link/session.py · safety/core.py · ros_bridge.sink.RosSink)
                        └─ stdin/stdout 한 줄 JSON ──> node apps/simagent/child.mjs (MuJoCo wasm)
```

자산은 저장소 밖 `FH_SIM_SRC` 에 둔다 (mobile 과 같은 묶음: `node_modules/@mujoco/mujoco/` · `policy_v2.f32` · `assets/unitree_go2/`).

## 자식 계약 (child.mjs)

한 줄에 JSON 객체 하나 (UTF-8, `\n`). 뜻은 Gazebo `/v2_live/cmd_vel` · `/v2_live/stop` · `/v2_live/resume` · `/v2_live/state` 와 같다.

### stdin (부모 → 자식)

| 줄 | 뜻 |
|---|---|
| `{"t":"cmd","v":[vx,vy,wz]}` | 몸통 좌표 속도 (m/s · rad/s). `|vx|≤1.5 · |vy|≤1.0 · |wz|≤2.0` 유한값. STOP 상태 · 리셋 중이면 버린다 |
| `{"t":"stop"}` | `stop_requested=true`, 명령 0. 실행 중인 `action` 은 취소한다 |
| `{"t":"action","request_id":"1","action":"Sit"}` | `Sit` · `StandUp` · `StandDown` · `Stretch` · `Hello` · `Heart` · `Greet` · `Damp`. `Damp` 는 서 있을 때만: 관절 위치 강성 0 · 감쇠 3 (START 실행기 값) 으로 힘을 빼 주저앉고 `LYING` (부모가 confirmed 를 본다). 그 밖은 이동 입력을 비우고 관절 목표를 보간해 PD로 움직인다. 앉기는 앉은 뒤 다시 일어난다. 몸짓이 끝나면 기존 서기/걷기 제어로 돌아간다. `StandDown` 은 엎드린 상태에 머물고 `StandUp` 은 다시 선다. |
| `{"t":"action.cancel","request_id":"1"}` | 같은 요청을 조종권 변경 · 연결 종료 · STOP 등으로 취소한다. 관절 궤적을 끊고 그 자리에서 관절 각을 붙잡는다. 다시 일어서기 전까지 걷기 정책은 정지 상태다. |
| `{"t":"resume"}` | `stop_requested=false`. 명령은 0 에서 다시 시작 (재개 허가 판단은 부모 Core 가 이미 했다) |
| `{"t":"posture","action":"stand_down"\|"stand_up"}` | 실기 StandDown · StandUp 과 같은 자세 (`posture.mjs`). 엎드리기: 정책을 멈추고 관절 목표를 1 s 동안 Unitree SDK 엎드림 자세로 옮긴 뒤 관절 힘을 빼고 엎드려 둔다. 일어서기: 1 s 동안 SDK 서기 자세 (`_targetPos_2`) 로 옮겨 반듯이 선다 (`posture: STANDING`). 지금 자세에서 할 수 없는 쪽 (서 있는데 일어서기 등) 은 아무것도 안 한다. 수락 · 거절 · 결과 (`posture_result`) 는 부모 `mujoco_bridge/posture.py` 가 실기 규칙대로. 모르는 `action` 은 잘못된 줄 |
| (반듯이 서기) | 서 있고 물리에 들어간 이동 명령이 1 s 동안 0 이며 몸이 멈춰 곧추서 있으면 (곧추섬 > 0.98) 정책을 멈추고 1 s 동안 SDK 서기 자세로 옮겨 Kp 60 (몸무게 처짐은 적분, 관절당 ±8 N·m) 으로 붙잡는다. 네 다리 관절이 같은 값. 0 이 아닌 명령이 오면 그 자리 관절을 붙잡고 관절 속도가 0.2 rad/s 아래가 되는 대로 (길어야 0.3 s, 보통 한 주기 0.02 s) 정책에 넘겨 걷는다. 넘기는 동안 눌린 짧은 누름은 넘긴 뒤 그 길이만큼 걷는다 (STOP · 끊김이면 버림). 그동안 `cmd_applied` 는 0, 이어 걷는 동안은 그 값. 붙잡은 몸이 기울면 (곧추섬 < 0.95) 곧바로 정책에 돌려준다. 곧추섬 0.98 아래 (기운 바닥 · 잔해 위) 에서는 반듯이 서지 않고 정책 서기 그대로 (실기 제어기도 기운 곳에서는 자세를 보정한다). `posture` 는 내내 `STANDING`, 온도 · 배터리는 실제 토크로 |
| `{"t":"posture","action":"halt"}` | 옮기는 중이면 그 자리 관절 각을 옮길 때와 같은 PD 로 붙잡는다 (`posture: TRANSITIONING`, 정책 안 돎). 거기서 일어서기 · 엎드리기 둘 다 받는다. 부모가 STOP · 조종권 바뀜 · 끊김 · 시간 초과로 자세를 실패로 끝낼 때 보낸다. `{"t":"stop"}` 줄은 자세를 멈추지 않는다 (부모가 자세를 받으며 잠그는 STOP 이 뒤따라 오고 0.5 s 마다 다시 오기 때문) |
| `{"t":"charge","on":true,"for_s":N}` · `{"t":"charge","on":false}` | 충전기에 꽂음 · 뺌 (S16). `on:true` 는 칸 끝까지 남은 초 `for_s` (> 0) 가 필수이고, 그 시각이 지나면 스스로 끈다 (놓친 off 줄이 충전을 늘리지 않게). 충전이 끝나면 배터리 때문에 엎드렸던 몸은 STOP 이 아닐 때 스스로 일어선다. 그 도중 `{"t":"stop"}` 이 오면 그 자리에서 붙잡는다 (halt). STOP 중이면 엎드린 채 두고, 권한 있는 자세 요청 (부모 SimPosture 의 stand_up) 이 STOP 을 풀지 않고 세운다 (부모 Core 는 엎드림에서 resume 을 거절하므로 resume 은 길이 아니다). 사람이 자세 줄을 보내면 그 뜻이 이긴다. 충전 중에는 SoC 가 충전기 정전류 (6.4 A ÷ 8 Ah = 80 %/h · 0→100 75 분 · 팀장 12/05 「1 시간 ~ 1 시간 반이면 풀」, `vitals.mjs CHARGER`) 로 100 까지 오르고 몸 전력은 빼지 않는다 (Go2 X 는 켠 채 충전되지 않음: 배터리가 몸 밖). 충전 중 · SoC 0 (빈 배터리) 이면 움직이지 않는다: 이동 명령 0, 서 있으면 엎드리기, 일어서기 받지 않음. 부모는 서버의 `{"t":"sim.charge","on":…}` (데모 시뮬 로봇의 BATTERY_SWAP 칸, `apps/server/fh_server/scheduler.py`) 를 이 줄로 넘기고, 그동안 run.start · resume 을 `BATTERY_CHARGING` · `BATTERY_EMPTY` 로 거절한다. `on` 이 bool 이 아니거나 `on:true` 에 `for_s` 가 없으면 잘못된 줄. 부모 `SimPosture` 도 충전 · 빈 배터리 동안 stand_up 을 `BATTERY_CHARGING` · `BATTERY_EMPTY` 로 거절한다. 정수 `seq` 를 붙이면 상태 줄 `charge_ack` 에 마지막으로 읽은 charge 줄의 seq 가 실리고, 부모는 charge-on 뒤 그 확인이 올 때까지 stand_up 을 `BATTERY_CHARGING` 으로 막는다 (받은 시각으로는 그 전에 쓴 줄과 구별할 수 없음). 고정 시뮬 (`FH_SIM_FIXED=1`) 은 충전 칸이 배터리 교체라, 교체 끝은 서버 예약기가 정한다: 모든 charge 줄이 서버의 마지막 완료 교체 칸 `swapped` (일정 칸 UUID, DB 에서 일찍 끝나거나 줄지 않고 끝까지 간 칸만, 서버 `sim.charge` 의 `swapped`) 을 상태로 싣고, on 줄은 그 칸 UUID `slot` 을 싣는다. `swapped` 가 이 자식이 on 으로 받은 마지막 칸이고 아직 쓰지 않은 id 면 충전 중이 아니어도 (만료 뒤 재연결 · 다음 칸 on) 100 % 가 된다 (같은 id 는 한 번, 다음 칸 on 이면 앞 칸 완료를 먼저). 그 칸 on 을 받지 않은 새 자식은 옛 완료로 100 % 를 만들지 않는다. 완료 없는 off (사람 조종 · 대신 맡기 · 이른 중단) 와 자식 칸 끝 시계는 충전만 끄고 교체가 아니다. 자식은 머문 시간 · 끄는 시각을 재지 않는다 |
| `{"t":"gait","policy":"start"\|"ame2","seq":N}` | 걷는 정책 (부모 `mujoco_bridge/gait.py` SimGait 가 1 s 가만히 뒤 보냄, ame2 밖 모드는 start). `ame2` 는 foothold-lab PR #955 `ame2-m30001` (FH_AME2_MODEL, 없으면 `~/foothold-policy/ame2/ame2-student.onnx`, sha256 고정) 을 `mobile/sim` AME-2 어댑터로 돌리고, 몸통 속도 `cmd` 를 가까운 목표 [x, y, sin, cos] 로 바꿔 넣는다 (`world.mjs makeAme2Command`). 처음 고를 때 뒤에서 불러오고 (상태 줄 간격 약 0.2 s, 11/30 측정), 서 있거나 엎드려 멈춘 몸을 그대로 옮겨 넘긴다 (엎드린 몸은 넘긴 뒤 엎드림 그대로). 상태 줄 `policy` (지금 걷는 정책) · `policy_ack` (마지막으로 읽은 seq) · `policy_failed` (그 줄의 정책을 불러오지 못함: 지금 정책 그대로, stderr `policy_load_failed`) · `policy_wait` (`loading` · `posture`). 부모는 ack 가 닿은 줄로만 SUCCEEDED · FAILED 를 정한다 |
| `{"t":"reset"}` | STOP · `reset_in_progress=true` 한 번 내보낸 뒤 출발 자리로 되돌리고 `episode+1`. 리셋 뒤에도 STOP |
| 그 밖 (JSON 아님 · 모르는 `t` · 범위 밖 · 칸 수 틀림) | **STOP** 으로 잠그고 stderr 에 `{"error":"bad_line",...}` |

- 마지막 유효 `cmd` 뒤 0.5 s (`ttl_s`) 가 지나면 명령 0 (`ttl_expired=true`). 부모가 늦거나 멈춰도 로봇이 계속 걷지 않는다
- stdin 이 닫히면 (부모 종료) STOP 뒤 곧바로 끝난다 (종료 코드 0)

### stdout (자식 → 부모) · 20 Hz

`safety/core.py clean_state` · `ros_bridge/telemetry.py StateGate` 가 받는 `v2_live/state/1`:

| 칸 | 뜻 |
|---|---|
| `schema` | `"v2_live/state/1"` |
| `episode` · `sim_t` | 정수 · 시뮬 초 (리셋해도 줄지 않음) |
| `stop_requested` · `reset_in_progress` · `policy_running` | 관문 값 (bool). `policy_running` 은 서 있을 때만 true (반듯이 서기 · 걷기로 옮기는 중도 true: 이동 명령을 받아 걷기로 넘어간다. 엎드리는 중 · 엎드림 · 일어서는 중 · 붙잡힘은 false: 부모 Core 가 «정책 미실행» 으로 cmd 를 0 으로 버리고 잠금 풀기를 거절, `cmd_applied` 도 0) |
| `posture` | `STANDING` · `TRANSITIONING` · `LYING` (넘어졌으면 `UNKNOWN`). 에이전트가 실기와 같은 `AgentState.posture.state` 로 보낸다 (`mode` 는 시뮬에 순정 모드가 없어 `null`) |
| `action_result` | 마지막 시뮬 동작의 `request_id`, `action`, `status`, `code`. 부모 브리지가 자식 요청 번호를 화면 요청 번호에 맞춰 `AgentState.action_result` 로 보낸다. |
| `x` `y` `z` `yaw` | 몸통 위치 (월드 m) · 방향 (rad) |
| `vx` `vy` `wz` | 몸통 좌표 속도 |
| `upright` · `tilt_deg` · `fallen` | 곧추섬 (몸통 위 · 월드 위 내적) · 기울기 · `upright<0.5` |
| `base_height` | 몸통 z − 네 발 중심 z (m) |
| `body_still` | 수평 속도 < 0.05 m/s 이고 회전 < 0.05 rad/s |
| `cmd_applied` | 이번에 물리에 넣은 명령 (STOP · 리셋 · TTL 이면 `[0,0,0]`) |
| `cmd_age_s` · `ttl_s` · `ttl_expired` | 마지막 cmd 뒤 시간 · 0.5 · 끊김 |
| `battery_soc` | 시뮬 배터리 % (0~100). 물리 한 걸음마다 `대기 전력 (엎드려 힘 뺀 동안은 실측 9.0 W) + 1.04 × Σ|관절 토크 × 속도|` 를 적분한 남은 에너지 ÷ 236.8 Wh (`vitals.mjs`, 상수 근거는 그 파일 머리) |
| `battery_empty` · `battery_charging` | SoC 0 (남은 에너지 0) · 충전기에 꽂힘. 둘 중 하나면 `cmd_applied` 는 0 이고 몸은 엎드린다 |
| `charge_ack` | 마지막으로 읽은 charge 줄의 `seq` (없으면 null). 부모 충전 관문의 확인 |
| `battery_minutes_left` | 남은 분 (정수, 내림) = 남은 에너지 ÷ 최근 평균 전력 (지수 평균 시정수 60 s). 물리 걸음 전에는 `null` |
| `roll` · `pitch` | 몸 사원수에서 낸 rad (실기 IMU rpy 와 같은 뜻). 에이전트가 `robot_info.attitude` 로 보낸다 |
| `joint_temp_c` | 관절 모터 온도 °C 12 개, 실기 SDK 순서 (FR · FL · RR · RL × 엉덩이 · 허벅지 · 종아리). MuJoCo 관절 토크로 1 차 열 모형 (`vitals.mjs`) 을 적분 |
| `joint_q` | 관절 각 rad 12 개 (소수 넷째 자리), 같은 SDK 순서. MuJoCo qpos 그대로 (실기 `motor_state[i].q` 와 같은 0 점). 에이전트가 `robot_info.joints.positions` 로 보내고 관제 타일이 몸을 그린다 |
| `policy_hz` | 최근 2 s 동안 실제로 끝난 정책 걸음의 벽시계 주기 (Hz, `rate.mjs`). 걸음이 1 s 넘게 없으면 (엎드림 · 반듯이 서기 · 옮기는 중) `null`. 에이전트가 `AgentState.metrics.policy_hz` 로 보낸다 (D6) |
| `source` · `plugin_mode` | `"mujoco"` · `"REALTIME"` |
| `peers_shown` | 이 장면에 지금 보이는 같은 세계 다른 로봇 수. `FH_SIM_PEERS_DIR` 이 있을 때만 있는 칸 |

부모 쪽에서 읽을 수 없는 줄 · 1 s 넘는 침묵 · 자식 종료는 모두 RosSink hold (0 · STOP, 새 STOP 확인과 새 unlock 전까지 움직임 없음) 이다. 자식 종료는 에이전트 종료로 이어진다.

## 실행

```
FH_SIM_SRC=<자산> node apps/simagent/run.mjs --seconds 5                # 자식 없이 N 초 헤드리스
FH_SIM_SRC=<자산> FOOTHOLD_AGENT_WS_URL=ws://127.0.0.1:8812/api/v1/agent/ws FOOTHOLD_AGENT_TOKEN=<시뮬 로봇 토큰> \
  PYTHONPATH=apps/agent python -m foothold_agent.mujoco_bridge           # 서버에 시뮬 로봇으로 붙음
```

같은 세계 다른 로봇 (`peers.mjs`, 팀장 11/28 22:22): simmgr 가 `FH_SIM_PEERS_DIR` (세계마다 폴더 하나) · `FH_SIM_PEER_ID` (자기 로봇 id) · `FH_SIM_PEER_BODIES` (슬롯 수 − 1, 최대 7) 를 넘기면, 자식은 0.1 s 마다 자기 몸 자세를 `<id>.json` 에 쓰고 다른 파일 (1 s 안에 쓴 것만) 을 읽어 미리 넣어 둔 mocap 몸 (Go2 크기 상자 둘, 충돌 끔) 에 옮긴다. 물리 · 정책 입력은 그대로 (정책 주사는 월드 몸 0 geom 만 본다). 몸 거르기 없는 장면 광선에는 잡힌다. 안 쓰는 몸은 바닥 아래 (z −50) 에 숨긴다.

선택: `FH_SIM_MAP` (collapsed-house-v2) · `FH_SIM_SEED` · `FH_SIM_NODE` · `FH_SIM_BATTERY_START` (시작 SoC, 100) · `FH_SIM_AMBIENT_C` (관절 주변 온도, 25). 예전 `FH_SIM_BATTERY_DRAIN` (고정 감소율) 은 없앴다 (읽지 않음). 에이전트 토큰은 자식 환경에 넘기지 않는다.

## 시험

```
cd apps/simagent && FH_SIM_SRC=<자산> FH_CONTRACT_PY=<pydantic 파이썬> npm test   # vitals.test.mjs 는 자산 없이도 돈다
cd apps/agent && python -m pytest tests/test_mujoco_bridge.py
```

아직 없는 것: simmgr 백엔드 (시뮬 로봇 공급) · 지도 연결 (pose 는 floor/map 이 없어 서버에 null 로 감) · 임무 실행.
