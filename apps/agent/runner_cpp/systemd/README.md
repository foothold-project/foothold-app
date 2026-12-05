# C++ 실행기 서비스 (Jetson 사용자 서비스)

- `foothold-policy-cpp.service` → `~/.config/systemd/user/`. `<설치 폴더>` 를 실제 빌드 폴더 이름으로 바꾼다.
- `wait-link-restart.conf` → `~/.config/systemd/user/foothold-policy-cpp.service.d/`
  - Go2 본체 선 (enP8p1s0) 에 IPv4 가 잡힐 때까지 최대 60 초 기다린 뒤 시작한다. 실패하면 3 초 뒤 다시 시작한다.
  - 11/25 실기: 이 설정이 없으면 부팅 때 선보다 3 초 먼저 떠서 DDS 생성에 실패하고 멈췄다. 넣은 뒤 껐다 켜기 시험에서 다시 시작 0 번, 18.7 초에 준비됨.
- `runner.env` 는 `apps/agent/installer/policy-runner/runner.env.example` 을 복사해 쓴다 (0600).
- 기록 상한: trace 폴더 바로 아래 *.jsonl 합계 4 GB. 2 GB 가 넘으면 ai-lx01 의 `apps/agent/tools/trace_backup.py` (10 분 타이머) 가 닫힌 파일을 백업하고 sha256 이 맞는 것만 Jetson `trace/archive-<날짜>/` 로 옮긴다. 지우지 않는다.

## 옆 최솟값 (`--lateral-min`, 21:27)

- 서비스 기본 `Environment=FH_RUNNER_LATERAL_MIN=0.15`, ExecStart 에 `--lateral-min ${FH_RUNNER_LATERAL_MIN}`. 실행기는 0~0.15 만 받고 시작 줄에 `{"lateral_min":값}` 을 찍는다.
- 0.10 으로 내리기: `lateral-min.conf` → `~/.config/systemd/user/foothold-policy-cpp.service.d/` (또는 runner.env 에 `FH_RUNNER_LATERAL_MIN=0.10`).
- ExecStart 를 다시 쓰는 drop-in (`zz-cand1-1129.conf` 등) 은 그 줄에 `--lateral-min ${FH_RUNNER_LATERAL_MIN}` 을 더해야 값이 넘어간다. 없으면 실행기 기본 0.15.
- 실행기가 `--lateral-min` 을 모르는 옛 빌드 (97ddd404 전) 에 이 ExecStart 를 쓰면 `unknown argument` 로 뜨지 않는다.

## 앱 입력 켜기 (안 · Jetson 에 아직 넣지 않음)

실행기 `--app-port` 와 연결 프로그램 `FH_START_MOVE_PORT` 가 같은 포트여야 한다 (APP-MOVES.md). 포트 값은 팀장 결정 (안: 47210).

1. `~/.config/systemd/user/foothold-policy-cpp.service.d/app-port.conf`: drop-in 은 인자를 덧붙일 수 없어 `ExecStart` 를 비우고 지금 줄 끝에 `--app-port 47210` 을 더해 다시 쓴다.
   ```
   [Service]
   ExecStart=
   ExecStart=<지금 ExecStart 줄 그대로> --app-port 47210
   ```
2. 연결 프로그램 서비스 환경에 `FH_START_MOVE_PORT=47210` (연결 프로그램 서비스의 env 파일 또는 drop-in `Environment=`).
3. `systemctl --user daemon-reload` 뒤 두 서비스를 다시 띄운다. 실행기 시작 줄에 `{"app_port":47210}` 이 찍히면 묶였다.

되돌리기: `app-port.conf` 와 `FH_START_MOVE_PORT` 를 지우고 다시 띄운다 (앱 동작은 `RUNNER_NOT_CONNECTED`, 화면 조종은 START 중 막힘으로 돌아감).

```
systemctl --user daemon-reload
systemctl --user enable --now foothold-policy-cpp
```

## 실기 복원 지도 자동 켬/끔 (`zz-map-auto.conf`, 팀장 12/05 19:46)

- `zz-map-auto.conf` → `~/.config/systemd/user/foothold-policy-cpp.service.d/`. 정본 후보 1 (`start-F-Gamp3s2-m250-app`) 을 `--mode auto --depth-socket ${FH_DEPTH_SOCKET}` 로 띄운다.
- 지도 끔으로 시작 → D435i 깊이가 틈 없이 3 초 오면 켬 → 1 초 끊기면 앉지 않고 끔. 규칙은 `../../POLICY-RUNTIME.md` 「전환 규칙」.
- 판 기록 줄마다 시각 · `map` (on/off) · `model` (파일@sha 앞 12), 바뀐 판에 `why`. 근거 커밋 ad50c5934 · 3c7f4f613 · 8e076ca62 (12/04 결정, 이번에 이 가지로 옮김).
- 깊이 다리 단위 (`foothold-depth-bridge`, Jetson 에만 있음) 의 `--socket` 을 `FH_DEPTH_SOCKET` 과 같게 둔다. 다르면 깊이가 오지 않아 지도 끔으로만 걷는다 (앉지 않음).
- 12/05 20:2x 기록 대조: `zz-cand1-1129.conf` 원본 (`data/foothold/policy-c1-1129/swap-1129/`) 과 `--folder` · `--app-port 47210` · CPU · 우선순위 · trace 경로가 같다. 바뀐 것은 `--mode auto --depth-socket` 과 `--lateral-min` 뿐이다.
- 실행 파일은 원본의 78cee446 이 아니라 12/04 판 기록 커밋을 품은 새 빌드여야 한다 (78cee446 에는 `map` · `model` · `why` 칸이 없다).
- 깊이 소켓 기본은 `%t/foothold-start/depth.sock` (사용자 실행 폴더, 0700). 깊이 다리 단위는 jbundle-final3 묶음에 없고 Jetson 에만 있어 그 `--socket` 값은 대조하지 못했다 (미확인). 깔 때 다리 단위의 `--socket` 을 이 값으로 맞추거나 runner.env 에 `FH_DEPTH_SOCKET` 을 다리 값으로 적는다.
- 증명 기록 (PC, 시뮬 깊이 6 초 보냄 · 2 초 끊음 · 다시 보냄, 정본 후보 1 묶음 · ORT 1.x x64): `data/foothold/owner-0124/deliver-1205/map-auto-proof-2017/`.
- 깔기는 mai 만 한다. 이 파일은 저장소 안 설정이다.
