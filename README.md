<!--
분류: 공개 README (foothold-app · release/demo-1210)
작성: Claude 작업자 (오흥재 지시, task_5ca367ec6f20) · 2026-12-19 20:3x
근거: 최종 발표 덱 (12/10) 대본 · 시연 영상 demo-20e · apps/agent 코드 주석 (setup/runtime.py 66 줄 · voice/runner.py 418 줄 · installer) · deploy/README.md · 태그 demo-1210-*
요지: 웹 관제 앱 · 관제 서버 · Jetson 에이전트로 실기 Go2 X 와 시뮬 로봇을 같은 화면에서 부리는 FOOTHOLD 서비스 저장소. 이 가지는 12/10 발표 판
상태: 초안 · 이전 README 는 git 이력에 있음
-->

# FOOTHOLD · App

**사족보행 로봇에게 임무를 맡기고 지켜보는 관제 플랫폼**

Web fleet console, control server and Jetson on-robot agent for the FOOTHOLD Go2 project. One app drives the real Go2 X and simulated robots with the same policies.

[![Live app](https://img.shields.io/badge/live%20app-app.foothold--project.dev-0e7a6e)](https://app.foothold-project.dev)
[![Research log](https://img.shields.io/badge/research%20log-foothold--project.vercel.app-161c26)](https://foothold-project.vercel.app)
[![Org](https://img.shields.io/badge/GitHub-foothold--project-161c26?logo=github)](https://github.com/foothold-project)
![Release](https://img.shields.io/badge/release-demo--1210-4a5566)

관제 · 로봇 · 임무 · 예행 · 보고서 · 기록 · 지도 스캔을 한 앱에 담았습니다. 2026-12-10 최종 발표에서는 이 앱으로 발표장의 실기 Go2 X 를 움직였고, 시뮬 로봇 16 대를 약 120 시간 이 플랫폼으로 돌려 검증했습니다.

<p align="center">
  <img src="docs/media/control-drive.gif" width="720" alt="관제 화면에서 16 대를 한 번에 보고, 로봇을 골라 로봇 화면과 조종 화면으로 들어가는 시연">
  <br>
  <sub>관제: 한 화면에서 여러 대를 보고, 로봇을 두 번 눌러 로봇 화면과 조종 화면으로 들어갑니다 (발표 시연 영상).</sub>
</p>

<p align="center">
  <img src="docs/media/mission-report.gif" width="720" alt="임무를 일정에 넣고, 다음 날 일을 시뮬로 먼저 돌려 예행 보고서를 받는 화면">
  <br>
  <sub>임무와 예행: 일정에 넣은 일을 시뮬로 먼저 돌려 보고, 예행 보고서로 받습니다.</sub>
</p>

## 구조

```mermaid
flowchart LR
  W["웹 앱<br/>apps/web<br/>관제 · 조종 · 임무 · 음성"] -- "HTTPS · WebSocket" --> S["관제 서버<br/>apps/server<br/>(발표 운영 포트 8830)"]
  S -- "fh-agent/2 · WSS" --> J["Jetson 에이전트<br/>apps/agent<br/>모드 관리자 · 안전 Core · 음성"]
  J -- "ONNX 실행기 (runner_cpp)<br/>LowCmd 12 관절" --> G["Go2 X"]
  S -- "같은 정책 파일" --> M["시뮬 로봇<br/>apps/simmgr · simagent<br/>(MuJoCo)"]
```

| 모드 | 무엇으로 걷나 | 정책 |
|---|---|---|
| Classic | Unitree 순정 제어기 | 없음 |
| Sports | Unitree 순정 제어기 (빠른 걸음) | 없음 |
| START | 우리 강화학습 정책 · 명령대로 걷기 | START m20500 (Gamp3s2 m250 · 누적 20,900) · 지도 켬 · 끔 둘 |
| AME-2 | 우리 강화학습 정책 · 지형을 보고 넘기 | 서버 시뮬 로봇은 m30001 (브라우저 시뮬은 앞 판 m14999). 실기 보행 검증은 START 로만 했습니다 |

정책 학습은 [foothold-lab](https://github.com/foothold-project/foothold-lab), 정책 묶음과 실기 이식 계약은 [foothold-go2](https://github.com/foothold-project/foothold-go2) 에 있습니다. 걸음 계산은 로봇 안 Jetson 에서만 돌고, 서버와 웹은 명령과 상태만 주고받습니다.

## 주요 결정

### 명령 주인은 하나, STOP 은 언제나 먼저

- **문제.** 앱 · 조이스틱 · 음성 · 임무가 같은 로봇에 동시에 명령을 낼 수 있었다.
- **판단.** 어디서 온 명령이든 에이전트의 모드 관리자 하나로만 보내고, 조종권은 한 기기만 갖게 했다. STOP 은 모든 명령보다 먼저 처리한다.
- **결과.** 앱 단추 · 조이스틱 · 음성 · 임무가 모두 같은 길로 들어가고, 서로 다른 입력이 한 로봇을 두고 다투지 않는다.
- **의미.** 입력 길을 늘려도 안전 판단은 한 곳에서 한다.

### 잠금 없이, 멈춤은 STOP 단추로

- **문제.** 실기에서 몸 상태 신호가 한 번 231 ms 늦자 에이전트가 조종권을 거두고 잠갔다. 운영자는 조종을 처음부터 다시 잡아야 했다.
- **판단.** 신호가 잠깐 늦거나 끊길 때는 그 순간 출력만 거두고 조종권과 승인은 그대로 둔다. 확인이 돌아오면 사람 손 없이 이어 간다 (팀장 12/09 결정). 다른 기체 증거 · 승인 만료 · 서버 회수는 지금처럼 거둔다.
- **결과.** 짧은 끊김이 조종 중단으로 번지지 않는다. 로봇을 세우는 일은 운영자가 STOP 으로 한다.
- **의미.** 자동 잠금이 오히려 현장 운용을 막는 경우를 줄였다.

### 음성 인식은 빠른 SenseVoice, 못 쓰면 Whisper

- **문제.** 「헤이 풋홀드」 로 깨우고 「일어나」 같은 짧은 명령을 1 초 안에 알아들어야 했다 (팀장 12/06). 받아쓰기는 로봇 안 Jetson CPU 에서 돈다.
- **판단.** sherpa-onnx SenseVoice (int8) 로 빠르게 받아쓰고, 못 쓰는 환경에서는 faster-whisper small 로 되돌린다. SenseVoice 가 「풋홀드」 를 「프톨드 · 푸톨드」 처럼 적는 꼴은 녹음 시험으로 모아 깨움 별칭으로 더했다.
- **결과.** 별칭을 더한 뒤 깨움 아닌 말 13 개에서 헛깨움은 0 이었다 (12/07 시험).
- **의미.** 「풋홀드」 처럼 사전에 없는 말은 모델이 늘 비슷한 꼴로 틀리게 적어서, 그 꼴을 녹음으로 모으면 고칠 수 있었다.

### 정책 파일은 브라우저 · 서버 시뮬 · Jetson 에서 같은 것

- **문제.** 시뮬 로봇과 실기가 다른 판 정책으로 걸으면 시뮬 예행이 실기를 대신하지 못한다.
- **판단.** 정책은 foothold-go2 의 ONNX 묶음 형식으로만 받고, 자리마다 sha256 으로 대조한다.
- **결과.** 브라우저 시뮬 · 서버 시뮬 · Jetson 의 START 파일 sha 가 모두 같다 (12/08 대조, Jetson 은 12/05 설치 기록 기준).
- **의미.** 앱에서 본 걸음이 실기 걸음과 같은 정책이다.

## 빠른 시작

### 웹 앱 (개발 서버)

```bash
git clone -b release/demo-1210 https://github.com/foothold-project/foothold-app
cd foothold-app/apps/web
npm ci
npm run dev
```

### 관제 서버

Python 3.12 · PostgreSQL 16 이 필요합니다. DB 역할 · 환경 변수는 [apps/server/README.md](apps/server/README.md) 를 따릅니다.

```bash
python3 -m venv apps/server/.venv && . apps/server/.venv/bin/activate
pip install -r apps/server/requirements-test.txt
uvicorn apps.server.fh_server.main:app --host 127.0.0.1 --port 8810 --ws-max-size 4096 --workers 1
```

저장소 기본 포트는 8810 이고, 발표 운영 판은 같은 서버를 8830 으로 띄웠습니다. 배포 구성 (Caddy · systemd) 은 [deploy/README.md](deploy/README.md) 에 있습니다.

### 에이전트 시험

```bash
python3 -m pip install -e './apps/agent[test,link]'
python3 -m pytest apps/agent -q
```

### 실기 연결

Jetson 설치 순서는 [apps/agent/installer/INSTALL-KO.md](apps/agent/installer/INSTALL-KO.md), 설치 묶음 설명은 [JETSON-README.md](apps/agent/installer/JETSON-README.md) 입니다. 설치가 끝나면 에이전트가 자동으로 서버에 붙고, 등록 전이면 앞 카메라로 등록 QR 을 기다립니다. 저수준 정책 실행기는 [apps/agent/POLICY-RUNTIME.md](apps/agent/POLICY-RUNTIME.md) 를 봅니다. 실기 송신 전 안전 관문은 [foothold-go2 AGENTS.md](https://github.com/foothold-project/foothold-go2/blob/main/AGENTS.md) 5a 절입니다.

## 발표 판 태그

이 가지 (`release/demo-1210`) 는 2026-12-10 최종 발표 때 돌던 판입니다.

| 태그 | 커밋 | 무엇 |
|---|---|---|
| `demo-1210-agent` | `80327b23d` | 발표 때 Jetson 에 깔린 에이전트 |
| `demo-1210-server` | `645d474aa` | 발표 때 관제 서버 |
| `demo-1210-web` | `a3e4b4fa5` | 발표 때 공개 웹 |

## 코드 속 `/home/jay` 경로

개발 PC 의 기본 경로가 코드에 남아 있습니다. 다른 환경에서는 아래 환경 변수나 인자로 바꿔 씁니다.

| 코드 속 기본값 | 바꾸는 법 | 무엇 |
|---|---|---|
| `/home/jay/data/models/faster-whisper-small` | `FH_VOICE_MODEL` (서버) · `FOOTHOLD_VOICE_WAKE_MODEL` (에이전트) | Whisper small 받아쓰기 모델 |
| `/home/jay/data/models/sherpa/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17` | `FOOTHOLD_VOICE_SENSE_MODEL` | SenseVoice 받아쓰기 모델 |
| `/home/jay/data/foothold/hipan-e5750-onnx` | `FH_HIPAN_MODEL` | HiPAN 주행 정책 (시뮬) |
| `/home/jay/data/foothold/owner-0124/renders-2330/web` | `FH_MAP_RENDERS` | 지도 탭 렌더 그림 |
| `/home/jay/data/foothold/sim_worlds/...` | `--out` 인자 · `FH_SIM_MAPS_DIR` | 저장소 밖 시뮬 지형 |
| `/home/jay/data/foothold-sim-assets` | `deploy/build_app_installers.py --sim-assets` | 설치본에 넣는 시뮬 자산 |
| `/home/jay/data/foothold/app_freeze_F_1126/start-F-Gamp3s2-m250-app` | `FH_START_F_SRC` (시험) · `FH_SIM_POLICY_DIR` (시뮬) | START 정책 묶음 |
| `~/foothold-policy/ame2/ame2-student.onnx` | `FH_AME2_MODEL` | AME-2 정책 (시뮬) |

이 밖의 `/home/jay/...` 는 시험 자료 위치이거나 주석 속 근거 기록이라 실행에 쓰이지 않습니다. 시험 자료가 없으면 그 시험은 건너뜁니다.

## 산출물

- 최종 발표 (12/10): [발표 덱 html](https://foothold-project.vercel.app/assets/final-deck-1210/deck.html) · [안내 쪽](https://foothold-project.vercel.app/deliverable-final-presentation.html) · [최종 보고서](https://foothold-project.vercel.app/deliverable-final-report.html) · [전체 산출물](https://foothold-project.vercel.app/deliverables.html)
- 이전 README (개발 기록) 는 git 이력에 있습니다.

## 감사

- [Unitree Robotics](https://github.com/unitreerobotics): Go2 와 SDK
- [MuJoCo](https://github.com/google-deepmind/mujoco) · [onnxruntime](https://github.com/microsoft/onnxruntime): 시뮬과 정책 실행
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (SenseVoice) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper): 음성 인식
- 인공지능사관학교 7 기 운영진과 멘토
