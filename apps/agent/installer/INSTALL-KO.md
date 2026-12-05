분류 · 로봇 컴퓨터 (Jetson) 실기 설치 순서
작성 · 2026-12-05 16:3x Claude (task_0d402ca5294f · integ/deliver-1205-agent1)
근거 · 팀장 12/05 16:10 「완성된 에이전트 · 설치하면 자동 시작 · 켜짐 인사 · 서버 등록」 · 12/04 조선대 EDU 설치 문제 목록 (owner-0124/broken-1204/LIST.md 12) · install_jetson_bundle.py
요지 · 묶음 한 번 설치로 에이전트 · 음성 (받아쓰기 모델 포함) · 자동 시작 · 등록 QR 기다림까지. 실행기 · 정책 · Point-LIO 는 아직 묶음 밖 (아래 4 절)
상태 · 이 PC 의 가짜 SDK · 깨끗한 venv 예행만 통과. Jetson 실기 설치 · 실제 켜짐 인사 소리는 미확인

# 로봇 컴퓨터 설치 순서

## 0. 준비
- Jetson: aarch64 · Ubuntu 22.04 · `/usr/bin/python3` 3.10 · gcc · cmake · make · readelf · Python.h. 하나라도 없으면 설치가 멈춘다 (sudo · apt 는 쓰지 않는다)
- 내부 유선 NIC 이름 (`ip -br link`, Go2 기본 `enP8p1s0`) · 서버 https 주소
- GUI 자동 로그인이 켜져 있어야 부팅 뒤 사용자 서비스가 혼자 뜬다
- 로봇은 엎드린 채로 둔다. 설치는 몸 · 모드 명령을 내지 않는다

## 1. 새 기체 설치 (한 번)
```sh
cd ~/Downloads && sha256sum -c foothold-jetson-aarch64-cp310.tar.gz.sha256
mkdir -p ~/foothold-jetson-unpack && tar -xzf foothold-jetson-aarch64-cp310.tar.gz -C ~/foothold-jetson-unpack
cd ~/foothold-jetson-unpack/foothold-jetson && sh ./install.sh --server <서버> --nic enP8p1s0 --port 9539 --install
```
설치가 하는 일 (차례대로, 하나라도 실패하면 `~/foothold-robot/INCOMPLETE` 가 남고 자동 시작은 켜지지 않는다):
1. 묶음 해시 · 바퀴 lock · 받아쓰기 모델 lock 대조
2. venv 를 묶음 바퀴로만 만든다 (해시 고정, 망 없음). Cyclone DDS · Unitree SDK 는 묶음 소스로 이 자리에서 빌드
3. 점검: 설치 점검 (preflight) · 기록 도구 · 음성 의존 가져오기 · **받아쓰기 모델을 실제로 올려 봄**
4. `launch.py` · 자동 시작 스크립트를 쓰고 **자동 시작 (사용자 서비스 foothold-robot) 을 켜고 지금 시작**

켜진 뒤:
- 에이전트가 서버에 붙는다 (서버 기록 `AGENT_CONNECTED`). 등록 전이면 앞 카메라로 등록 QR 을 기다리고 1 분마다 본체 스피커로 안내한다
- 웹 «로봇 › 로봇 추가 › 실기» 의 QR 을 앞 카메라에 30 cm 안팎으로 비추면 등록되고 「로봇이 풋홀드에 등록되었습니다」
- 몸 신원 (LowState) 이 확인되면 「풋홀드 준비됐습니다」 한 번 (켜짐 인사, 부팅 뒤 약 30 초)
- 리모컨을 처음 만지면 「리모컨을 사용하여 조종 중입니다」 한 번 (켜짐마다 한 번)
- 앞 카메라는 Go2 X 와 같은 빠른 길 (`FH_GO2_MEDIA_WS=1`, 한 웹소켓 20 fps) 로 늘 서버에 올라간다. 안전 사건 영상은 사건 10 초 전 ~ 5 초 뒤 앞 카메라 프레임으로 만든다 (1 초 넘게 비면 관절 재현으로 빠짐)
- 「헤이 풋홀드」 깨움은 묶음 받아쓰기 모델로 로봇 안에서 판정한다 (음성 기본값: 이름 풋홀드 · 본체 마이크 · 받아쓰기 실 2 · 마이크 실 코어 1 · nice 10)

## 2. 이미 깔린 기체 업데이트 (Go2 X · EDU)
같은 명령이다. 서비스를 멈추고 앞 판을 `~/foothold-robot.bak-<판>-<시각>` 으로 옮긴 뒤 새로 깔고 `private/` (등록) 를 옮긴다. 실패하면 앞 판이 제자리로 돌아온다. 끝에 자동 시작을 켠다.
- 서비스 덧붙임 파일 (`~/.config/systemd/user/foothold-robot.service.d/*.conf`) 은 건드리지 않고, 거기 값이 launch 기본값을 이긴다. Go2 X 의 `zz-voice-a25.conf` (STT=local · 자기 모델 경로) 는 그대로 쓰인다
- 실행기 (foothold-policy-cpp) · Point-LIO · 깊이 서비스는 재시작하지 않는다

확인 (로봇에 명령 없음):
```sh
cat ~/foothold-robot/VERSION
systemctl --user is-active foothold-robot
grep -E "voice listening|voice ready cue|voice off|VOICE start_failed" ~/foothold-robot-run.log | tail -5
```
- `voice listening for 1 name(s) via go2` 가 보이면 깨움까지 켜진 것, `voice off: no wake model` 이면 알림 말만 (모델 경로 확인)

되돌리기 (바로 앞 판):
```sh
systemctl --user stop foothold-robot && B=$(ls -dt ~/foothold-robot.bak-* | head -1) && mv ~/foothold-robot ~/foothold-robot.rolledback-$(date +%m%d%H%M) && mv "$B" ~/foothold-robot && systemctl --user start foothold-robot && cat ~/foothold-robot/VERSION
```

## 3. HESAI (EDU XT16)
설정할 것이 없다. 에이전트가 켜질 때 HESAI 점 패킷 (UDP 2368) 이나 떠 있는 구동기 토픽을 스스로 찾는다. 1 초 안에 판이 오면 화면 라이다 · 스캔 원본 (hesai.pcap) 에 HESAI 를 쓰고, 없으면 기본 L1 로 간다. 실행 중 끊기면 L1 로 돌아간다. 끄려면 덧붙임 설정에 `FH_HESAI=0`.

## 4. 아직 묶음 밖 (따로 깔아야 함)
| 무엇 | 지금 | 새 기체에서 |
|---|---|---|
| START C++ 실행기 `foothold_start` | Go2 X 에 깔림 (`foothold-policy-cpp`) | 묶음에 `runner_cpp` 소스 · 단위 파일만. ONNX Runtime C++ (aarch64) · Unitree SDK2 C++ 가 Jetson 에 있어야 빌드됨. 설치 스크립트가 아직 빌드하지 않음 |
| 정책 ONNX (start-m15500 · ame2) | Go2 X 에 깔림 | 묶음에 없음 |
| Point-LIO | Go2 X 에 깔림 (`foothold-pointlio`) | 묶음에 설정 · launch 만. ROS 2 Humble 작업공간에서 빌드 필요 |
| 깊이 (D435i) 서비스 | Go2 X 에 깔림 | 묶음 `installer/policy-runner/` 단위 · librealsense |

이 넷이 없어도 에이전트 · 음성 · 등록 · 순정 Sport 조종 · L1/HESAI 라이다는 돈다. 저수준 걷기 (START · AME-2) 와 로봇 안 SLAM 은 안 된다.

## 5. 막히면
| 상황 | 볼 것 |
|---|---|
| 설치 실패 | `~/foothold-robot/build/install.log` (업데이트 실패면 `~/foothold-robot.failed-*/build/install.log`) |
| 자동 시작이 안 뜸 | `systemctl --user status foothold-robot` · GUI 자동 로그인 · 600 초 5 번 실패면 멈춤 (원인 고친 뒤 `sh ~/foothold-robot/enable-autostart.sh`) |
| 켜짐 인사 없음 | 기록의 `voice` 줄 · `FOOTHOLD_VOICE_REPLIES` 폴더 · 본체 스피커 (`GO2_AUDIO`) |
| 등록 QR 안 읽힘 | 기록의 「앞 카메라 QR:」 줄 (15 초마다) · 상태 화면 `http://127.0.0.1:9539` |
