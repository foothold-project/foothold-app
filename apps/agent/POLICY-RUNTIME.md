> 분류: 실행 안내 · Jetson 저수준 정책 실행부 (로봇 명령은 --live · 승인 표식 뒤)
> 작성: Claude 세션 (오흥재 지시, app-lx) · 2026-11-22
> 근거: 브라우저 시뮬 `mobile/sim/start-demo-adapter.js` 계약 · lab 정본 3 `start-m15500-app` 시험 벡터 · lab `05-depth-input.md` (초안)
> 요지: START m15500 관측 조립 · ONNX · 원본 깊이 60×60 · 저수준 실행기 (모드 전환 · 일어서기 · 정책 · 감쇠 · 넘어짐 RecoveryStand) · 리모컨 조작
> 상태: 초안 · ai-lx01 에서 시험 벡터 세 모드 통과 · 11/29 후보 1 · 지도 자동 켬/끔 추가 (실기 동작 시험 보류)

# Jetson 정책 실행부

## 무엇이 있나

| 파일 | 하는 일 |
|---|---|
| `foothold_agent/policy/start.py` | 관측 45 · 이력 10 · 깊이 두 장 (5 스텝마다 · 한 장 늦게) · 플래그 · GRU 되먹임 · ONNX 실행 · 관절 순서 (정책 ↔ SDK) · 목표 관절각 |
| `foothold_agent/policy/depth.py` | D435i 원본 깊이 → 시뮬 카메라 60×60 (광선 다시 뽑기 · 정규화 · 미검출 1.0) |
| `foothold_agent/policy/bench.py` | 정책 묶음 SHA 확인 · 시험 벡터 세 모드 · 추론 지연 (p50 · p95 · 최대) JSON |
| `foothold_agent/policy/lowlevel.py` | 저수준 실행기: StandDown → ReleaseMode → CheckMode 빈 이름 → 일어서기 (PD 60/5 → 25/0.5) → 정책 50 Hz (LowCmd 200 Hz) · L2+B 비상 감쇠 · 상태 50 ms 끊김 감쇠 · 넘어짐 0.5 초 → 감쇠 → SelectMode → RecoveryStand |
| `foothold_agent/policy/unitree.py` | 실기 경계 (unitree_sdk2py: LowState · LowCmd + CRC · SportClient · MotionSwitcherClient) |
| `foothold_agent/policy/run.py` | 실행 명령. 기본 dry-run (읽고 계산만, 송신 0). `--live` 는 go2_direct 승인 표식 (사람 · 0600 · 30 분) 이 있어야 시작 |

리모컨 (팀장 11/22 12:34): 위 + start = START 정책, 아래 + start = AME-2 (student 대기 · 알림만), ← + start = 순정 free walk, → + start = 순정 classic, L2 + B = 비상 감쇠.
리모컨 바이트 배치 · 고수준 모드 이름 ('normal' 또는 'mcf') 은 SDK 예제 기준이며 이 Go2 X 에서 아직 재지 않았다.
지금은 끔 (off) 모드만 연다. 복원 (reconstruction) 은 D435i 깊이 원천을 붙인 뒤.

## 지도 모드

| 모드 | ONNX | 깊이 | 실기 |
|---|---|---|---|
| reconstruction (복원) | map_on | D435i 원본 깊이 → 60×60 | 가능 (실기와 같은 조건) |
| off (끔) | map_off | 안 씀 (0) | 가능 · 고유수용감각만 |
| gt (정답 지도) | map_on | 안 씀 (0) | 불가 · 시뮬 전용 |

## Jetson 에서 (sudo 없음 · 로봇 명령 없음)

```sh
# ai-lx01 에서 묶음 복사 (Jetson 이 켜져 있을 때)
scp -r /home/jay/data/jetson-bundle-1122 <Jetson>:~/foothold-policy-1122
# Jetson 에서
bash ~/foothold-policy-1122/install.sh      # 사용자 영역 pip 설치 · 시험 벡터 · 지연 측정 → result-*.json
```

## ai-lx01 시험 (11/22 04:3x)

| 항목 | 값 |
|---|---|
| 시험 벡터 행동 오차 | 복원 4.1e-6 · 정답 2.3e-6 · 끔 3.5e-6 (허용 1e-4) |
| 입력 조립 오차 (이력 · 깊이 두 장) | 0 |
| 추론 1 회 (x86_64 · onnxruntime 1.32 CPU) | p50 1.94 ms · p95 1.99 ms |

## 후보 1 (START F Gamp3s2 m250) 과 지도 자동 켬/끔 (11/29)

lead 결정 11/29 05:56 (lead-lx 05:58 전달) · 전환 구조 lead-lx 06:05 · planner 06:03. 묶음은 `app_freeze_F_1126/start-F-Gamp3s2-m250-app` (속도 보정 b 0.009 · `_b010` 아님).

| 파일 | SHA-256 |
|---|---|
| `start-F-Gamp3s2-m250_map_on.onnx` | `b1437db3f03f4144776f2b78617ef9e48f1915f43ed3c20e49f000c1fb0a6da1` |
| `start-F-Gamp3s2-m250_map_off.onnx` | `d2b1c4ed775d9be57bd3bf21ec7964ccc3cd647cac35936b3ff86a3c776c99cf` |

C++ (`ort_policy.cpp`) 와 Python (`start.py`) 은 정본 표에 있는 묶음 하나만 받는다 (m15500 · F 후보 1). 폴더에 둘이 섞이거나 SHA 가 다르면 거절. 입력 9 · 출력 4 는 m15500 과 같다. 기록용 debug_est ONNX 는 m15500 것뿐이라 F 묶음에는 `--debug-est` 를 쓰지 않는다.

### 전환 규칙 (`--mode auto`)

| 갈래 | 조건 | 하는 일 |
|---|---|---|
| 시작 | 정책 세션 시작 (서기 끝) | map_off. 깊이가 오면 depth_tick 마다 map_off 에도 넣어 지도를 채운다 |
| 켬 → 끔 | 새 깊이 프레임이 1 초 넘게 없음 | map_off 로 바꿈. 앉지 않음. 리모컨 · 앱 명령 그대로 받음 |
| 끔 → 켬 | 0.2 초 넘는 틈 없이 3 초 넘게 깊이 · 그 3 초 동안 map_off 에 채움 (세션 안) · USB3 또는 USB2 (연결 없음 none 은 막음) · 느림 | map_on 으로 바꿈 |
| 느림 | 명령 \|(vx, vy)\| < 0.2 m/s · 명령 \|wz\| < 0.3 rad/s · 측정 \|자이로 z\| < 0.3 rad/s | 빠를 때는 켬으로 돌아가지 않음 (끔으로는 언제든) |
| 좁은 지형 표시 | `/tmp/foothold-map-hold` 가 있음 (`--map-hold-file`) | 어느 쪽으로도 바꾸지 않음 |
| USB2 | 깊이가 오면 | USB3 와 같은 규칙으로 켬 (팀장 12/04 02:42). 끊기면 1 초 규칙으로 끔, 다시 3 초 채우면 켬. 기록의 바뀐 이유는 `depth_filled_usb2` |

USB2 근거: depth.sh 는 색 · 적외선을 끄고 깊이 하나만 640x480x30 으로 연다. D400 계열은 USB2 에서도 깊이 640x480 30 fps 를 내므로 설정을 바꾸지 않는다. 복원지도 입력은 32x16 이고 30 fps 면 틈이 33 ms 라 0.2 초 틈 규칙 안이다. 12/04 02:07 실기 걸음에서 USB2 (허브 뒤) 깊이 프레임 대부분이 0 이었던 일은 해상도가 아니라 연결 품질 문제로 보고, 그때는 프레임이 와도 값이 비어 지도가 쓸모없으니 USB3 직결이 여전히 권장이다 (미확인: USB2 직결에서 0 비율).

기록 (실행기 trace 정책 판 줄): `"map":"on|off"` · `"model":"<파일>@<sha256 앞 12>"` · 지도가 정해지거나 바뀐 판에만 `"why"` (session_start · user · depth_filled · depth_filled_usb2 · depth_lost).

넘기는 것: 이력 10×45 · h_prop · h_terr · 스텝 수 (depth_tick 위상) · 깊이 두 장 대기열. first_after_reset 은 세션 첫 스텝에만 참. 0 으로 되돌리지 않는다.
켬 중 1 초 안의 끊김은 마지막 프레임을 잡고 (지금과 같음) map_on 으로 계속.

근거 (ai-lx01 · onnxruntime 1.32 · 시험 벡터 입력, `tests/test_policy_map_switch.py`):

| 확인 | 값 |
|---|---|
| map_off 행동이 깊이에 기대나 | 깊이 있음 · 없음 행동 차 0 (정확히) |
| 켬 → 끔 (상태 넘김) vs 처음부터 끔 | 0 (h_prop 이 두 그래프에서 같음) |
| 끔 (깊이 채움) → 켬 vs 처음부터 켬 | 0, h_prop · h_terr 비트 같음 |
| 깊이 없이 끔 뒤 채움 3 초 → 켬 vs 처음부터 켬 | 행동 차 최대 0.068 (목표각 0.017 rad) · 채움 없음 1.1 · 0.5 초 1.76 |
| 상태를 0 으로 (first_after_reset) 끔 → 켬 | 행동 차 0.6~1.2 (쓰지 않음) |

### 실기 기본을 지도 자동으로 (팀장 12/05 19:46)

실기 Go2 X 도 복원 지도를 써서 걷는다 (11/29 21:41 설계 · map_mask 0/1 스위치 그대로). 서비스 설정은 `runner_cpp/systemd/zz-map-auto.conf` (`--mode auto`).
판 기록에는 걸음마다 시각 · 지도 켬/끔 · 쓴 모델 · 바뀐 이유가 남는다 (12/04 결정 · ad50c5934 · 3c7f4f613 · 8e076ca62). STOP 규칙은 바꾸지 않았다.
실기 기동 · 깔기는 이 저장소 일 밖이다 (mai). Python 실행기 (`foothold_agent/policy/run.py`) 는 여전히 `--mode off` 만 받는다.

### 좁은 지형

lead-lx 06:05: 평균대 L2 에서 끔 29/128 · 켬 118. 시뮬 도중 전환의 근거는 아직 없다 (planner 탐침 준비 중). 지금은 표시 파일로만 막는다. 자동 판정 (recon_map 으로 좁은 지형 알아보기) 은 없다. 표시를 켠 채 깊이가 끊기면 마지막 깊이로 map_on 을 계속하니, 좁은 지형 위에서 깊이가 끊기면 사람이 멈춘다.

### 앱 보고

실행기 (live) → `/tmp/foothold-start-map.json` (1 초 · 순정 복귀 때 지움) → 에이전트 `go2_direct/reporting.py` → `AgentState.policy_map` (`StartMapState`: policy_map on/off · depth_link usb3/usb2/none · depth_gap_s · map_hold) → 서버 → 화면 `ScreenState.policy_map`. 3 초 넘게 안 바뀌면 보고하지 않는다. 웹 「지도 켬/끔」 표시는 아직 없다.
상태 줄 (`--status`) 에도 같은 칸과 `map_filled_s` 가 붙는다. 기록에는 `MAP_SWITCH` (map · seconds) 사건.

### 옆 명령 최소 0.15 m/s

lead-lx 권고. `shape_command` 에서 0 이 아닌 옆 명령이 0.15 미만이면 ±0.15 로 올린다 (죽은 구간 0.05 는 그대로). 가감속 출발 바닥값도 옆 0.1 → 0.15. C++ `core.cpp` 와 Python `lowlevel.py` 를 함께 바꿨다 (`command_replay.py` 1824 건 오차 1.5e-8). 브라우저 시뮬 `keyboard-ramp.js` 에는 바닥값이 없어 바꾸지 않았다.

### 보류한 실기 시험 (사람이 볼 때)

로봇을 움직이는 명령은 사람이 옆에 있을 때만 한다. 11/29 06:0x D435i 가 USB 에 잡히지 않음 (sysfs 8086 없음 · 900 초 0 장) 이라 아래 3 은 케이블을 먼저 본다.

1. 준비: 평지 · 둘레 2 m 비움 · 리모컨 손에 · L2+B (즉시 힘 뺌) 를 누를 사람. 배터리 50 % 이상.
2. Jetson 에서 지금 서비스 내림 (`systemctl --user stop foothold-policy-cpp`) 뒤 새 바이너리를 앞에서 띄움 (지도 끔 고정부터):
   `~/foothold-policy-c1-1129/runner/<커밋>/foothold_start --folder ~/foothold-policy-c1-1129/policy/start-F-Gamp3s2-m250-app --mode off --nic enP8p1s0 --live --armed-by-remote --fwd-max 1.2 --status 1 --control-cpus 4 --sensing-cpus 5-7 --io-cpus 0-3 --rt-priority 40 --sensing-rt-priority 30 --mlock --stop-mode sit --app-port 47210 --trace-dir ~/foothold-policy-c1-1129/trace --status-log ~/foothold-policy-c1-1129/live-c1.log`
   (`LD_LIBRARY_PATH=~/foothold-runner-cpp/cd93f0d139e7/deps` · `runner.env` 를 읽은 셸)
3. 리모컨 위 + start → 일어서기 → 손 떼고 10 초 서 있기 (기울기 · 떨림 · 발 미끄러짐 보기).
4. 왼 막대를 천천히 밀어 전진 0.3 m/s (상한 1.2 기준 막대 반) 로 3~5 m. 놓으면 멈춤.
5. L2 + A 로 엎드림 → start + 왼쪽 (멈춘 뒤 1 초) 으로 순정. 이상하면 L2 + B.
6. 지도 자동은 그 뒤 따로: `--mode auto --depth-socket <0700 폴더>/depth.sock` + `runner_cpp/depth_bridge.py --socket 같은 경로`. 서 있는 채 상태 줄 `policy_map` 이 off → (3 초 뒤) on 인지 본다. 깊이 끊김은 `depth_bridge.py` 를 Ctrl+C 로 멈춰 만든다 (렌즈를 가리면 프레임은 계속 와서 끊김이 아니다). 1 초 뒤 off 로 가고 걷기 · 명령이 이어지는지, 다시 띄운 뒤 서 있으면 3 초 뒤 on 으로 오는지 본다.
7. 끝나면 서비스를 되돌림 (`systemctl --user start foothold-policy-cpp`). 서비스 파일은 이 시험 전에는 바꾸지 않는다.
