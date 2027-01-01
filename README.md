<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/foothold-project/foothold-brand/main/assets/logo/v1/foothold-lockup-primary-dark.svg">
    <img src="https://raw.githubusercontent.com/foothold-project/foothold-brand/main/assets/logo/v1/foothold-lockup-primary-light.svg" width="300" alt="FOOTHOLD">
  </picture>
</p>

<h2 align="center">FOOTHOLD App · 사족보행 로봇에게 임무를 맡기고 지켜보는 관제 플랫폼</h2>

<p align="center">Web fleet console, control server and Jetson on-robot agent for the FOOTHOLD Go2 project. One app drives the real Go2 X and simulated robots with the same policy files.</p>

<p align="center"><b>한국어</b> · <a href="README.en.md">English</a></p>

<p align="center">
  <b>채용 데모</b> (계정 불필요 · 모의 기체) ·
  <a href="https://demo.foothold-project.dev"><b>바로 체험</b></a> ·
  <a href="https://foothold-project.vercel.app/hiring-demo#/video"><b>영상으로 보기</b></a>
</p>

<p align="center">
  <a href="https://app.foothold-project.dev"><img src="https://img.shields.io/badge/operations%20app-login%20required-4a5566" alt="Operations app (login required)"></a>
  <a href="https://foothold-project.vercel.app/assets/final-deck-1210/deck.html"><img src="https://img.shields.io/badge/final%20deck-2026--12--10-161c26" alt="Final deck"></a>
  <a href="https://foothold-project.vercel.app"><img src="https://img.shields.io/badge/research%20log-foothold--project.vercel.app-161c26" alt="Research log"></a>
  <img src="https://img.shields.io/badge/release-demo--1210-4a5566" alt="Release">
</p>

<p align="center">
  <a href="#화면이-하는-일">화면</a> ·
  <a href="#구조">구조</a> ·
  <a href="#실기와-시뮬이-이어지는-방법">실기와 시뮬</a> ·
  <a href="#주요-결정">주요 결정</a> ·
  <a href="#실행">실행</a> ·
  <a href="#못-한-것과-다음-걸음">못 한 것</a>
</p>

<p align="center">
  <img src="docs/media/control-drive.gif" width="760" alt="관제 화면에서 16 대를 한 번에 보고, 로봇을 골라 로봇 화면과 조종 화면으로 들어가는 시연">
</p>
<p align="center"><sub>관제: 한 화면에서 여러 대를 보고, 로봇을 두 번 눌러 로봇 화면과 조종 화면으로 들어갑니다 (12/10 발표 시연 영상).</sub></p>

&nbsp;

웹 관제 앱 · 관제 서버 · 로봇 안 Jetson 에이전트가 한 저장소에 있습니다. 같은 화면에서 실기 Go2 X 와 시뮬 로봇을 다루고, 두 쪽 모두 [foothold-lab](https://github.com/foothold-project/foothold-lab) 에서 학습해 [foothold-go2](https://github.com/foothold-project/foothold-go2) 가 묶은 정책 파일로 걷습니다. 2026-12-10 최종 발표에서 이 앱으로 발표장의 실기 Go2 X 를 움직였고, 발표 전 12/03 06:21 ~ 12/08 09:52 (벽시계 약 120 시간) 에는 시뮬 로봇 16 대가 이 서버의 일정으로 임무 2,237 개를 받아 1,525 개를 끝냈습니다. 그 사이 서버 재시작이 있어 끊김 없는 연속 운행은 아닙니다.

| | |
|---|---|
| 과정 | 인공지능사관학교 7 기 실증 02 팀 FOOTHOLD. 2026-12-10 최종 발표에서 정보통신산업진흥원장상 (우수상) |
| 기간 | 2026-08-07 저장소 시작 · 08-20 착수 · 09-30 MVP 중간 발표 · 12-01 산출물 제출 · 12-10 최종 발표 |
| 채용 데모 | [demo.foothold-project.dev](https://demo.foothold-project.dev) (계정 불필요 · 모의 기체) · [영상으로 보기](https://foothold-project.vercel.app/hiring-demo#/video) |
| 운영 앱 | [app.foothold-project.dev](https://app.foothold-project.dev) (로그인 필요) |
| 발표 | [최종 발표 덱 (12/10)](https://foothold-project.vercel.app/assets/final-deck-1210/deck.html) · [안내 쪽](https://foothold-project.vercel.app/deliverable-final-presentation.html) |
| 발표 판 | 태그 `demo-1210-agent` · `demo-1210-server` · `demo-1210-web` ([아래](#발표-판-태그)) |

## 화면이 하는 일

<table>
  <tr>
    <td width="25%" valign="top"><img src="docs/media/screens/app-1-control.gif" alt="관제 화면"><br><b>관제</b><br><sub>여러 로봇의 위치 · 상태 · 경고를 한 화면에서 봅니다</sub></td>
    <td width="25%" valign="top"><img src="docs/media/screens/app-2-robot.gif" alt="로봇 탭"><br><b>로봇</b><br><sub>로봇이 보는 것과 실제 관절 걸음을 3D 로 봅니다</sub></td>
    <td width="25%" valign="top"><img src="docs/media/screens/app-3-mission3d.gif" alt="임무 3D 단계"><br><b>임무</b><br><sub>순찰 · 점검 임무를 지도 위 단계로 만들고 3D 로 확인합니다</sub></td>
    <td width="25%" valign="top"><img src="docs/media/screens/app-4-day24.gif" alt="24 시간 배정"><br><b>24 시간 배정</b><br><sub>하루 일정을 로봇마다 나눠 맡깁니다</sub></td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/media/screens/app-5-rehearsal.gif" alt="예행 모의 주행"><br><b>예행</b><br><sub>맡기기 전에 같은 정책의 시뮬 로봇으로 하루를 미리 돌립니다</sub></td>
    <td valign="top"><img src="docs/media/screens/app-6-report.gif" alt="보고서 비교"><br><b>보고서</b><br><sub>예행과 실제가 다른 곳을 짚습니다</sub></td>
    <td valign="top"><img src="docs/media/screens/app-7-record.gif" alt="기록 다시 보기"><br><b>기록</b><br><sub>넘어진 순간을 영상 · 3D 관절 기록으로 다시 봅니다</sub></td>
    <td valign="top"><img src="docs/media/screens/app-8-scan.gif" alt="지도 스캔"><br><b>지도 스캔</b><br><sub>현장 도면과 로봇이 잰 지도를 한곳에 둡니다</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/media/mission-report.gif" width="760" alt="임무를 일정에 넣고, 다음 날 일을 시뮬로 먼저 돌려 예행 보고서를 받는 화면">
</p>
<p align="center"><sub>임무와 예행: 일정에 넣은 일을 시뮬로 먼저 돌려 보고 예행 보고서로 받습니다.</sub></p>

## 구조

<p align="center">
  <img src="docs/media/app-arch.png" width="840" alt="웹 앱이 관제 서버 (8830) 를 거쳐 Jetson 에이전트로 명령을 보내고, 에이전트의 ONNX 실행기가 Go2 X 의 12 관절에 LowCmd 를 보낸다. 관제 서버는 같은 정책 파일로 MuJoCo 시뮬 로봇도 돌린다">
</p>

| 자리 | 폴더 | 하는 일 | 기술 |
|---|---|---|---|
| 웹 앱 | `apps/web` | 관제 · 조종 · 임무 · 예행 · 보고서 · 기록 · 지도 · 음성 | React 18 · TypeScript · Vite 5 · three.js · onnxruntime-web (브라우저 시뮬) |
| 관제 서버 | `apps/server` | 계정 · 로봇 · 실시간 WS · 임무 · 기록 · 음성 받아쓰기 | Python 3.12 · FastAPI · SQLAlchemy · Alembic · PostgreSQL 16 |
| 시뮬 로봇 | `apps/simmgr` · `apps/simagent` | 서버 쪽 시뮬 로봇을 띄우고 에이전트와 같은 규약으로 붙임 | MuJoCo (wasm) · Node 22 |
| Jetson 에이전트 | `apps/agent` | 모드 관리자 · 안전 Core · 조종권 · 음성 깨움 · 깊이 · 기록 | Python · ROS 없는 서버 연결 (websockets) · sherpa-onnx SenseVoice · faster-whisper |
| 저수준 실행기 | `apps/agent/runner_cpp` | 정책 ONNX 를 50 Hz 로 돌려 Go2 에 LowCmd | C++ · onnxruntime · Unitree SDK2 |
| 폰 앱 | `mobile` | 같은 웹을 Android · iOS 로 감쌈 | Capacitor 8 |

| 모드 | 무엇으로 걷나 | 정책 |
|---|---|---|
| Classic | Unitree 순정 제어기 | 없음 |
| Sports | Unitree 순정 제어기 (빠른 걸음) | 없음 |
| START | 우리 강화학습 정책 · 명령대로 걷기 | START m20900 (Gamp3s2 m250 raw · 누적 PPO 학습 20,900 회) · 지도 켬 · 끔 둘. 실기 Go2 X 보행 검증 |
| AME-2 | 우리 강화학습 정책 · 지형을 보고 넘기 | teacher m30001 은 시뮬 전용으로 서버 시뮬 로봇이 씀 (브라우저 시뮬은 앞 저장본 m14999). 실기 Jetson 에는 이 teacher 로 증류한 student m20000 과 mapper 를 올려 깊이 처리를 돌렸음 (12/03). START 에서 AME-2 로 넘어가는 전환 연결과 실기 보행 검증은 못 함. 12/09 시연에서는 꺼 둠 |

## 실기와 시뮬이 이어지는 방법

<p align="center">
  <img src="docs/media/app-policy-path.png" width="840" alt="학습 저장본을 ONNX 묶음 (contract.json · SHA256SUMS · 시험 벡터) 으로 바꾸고, 그 한 벌을 브라우저 시뮬 · 서버 시뮬 로봇 · Jetson 실행기가 같은 파일로 읽는다">
</p>

- **명령은 한 길로.** 웹 단추 · 조이스틱 · 음성 · 임무 모두 관제 서버를 거쳐 에이전트의 모드 관리자로 들어갑니다. 실기 에이전트와 시뮬 에이전트는 같은 규약 (`fh-agent/2`) 으로 서버에 붙어서, 화면은 실기인지 시뮬인지 가리지 않고 같은 조종 · 임무 화면을 씁니다.
- **정책은 한 벌로.** 정책은 foothold-go2 의 ONNX 묶음 형식 (계약 `contract.json` · `SHA256SUMS` · 시험 벡터) 으로만 받습니다. START 정본 두 ONNX 의 sha256 (map_on `b1437db3f03f…` · map_off `d2b1c4ed775d…`) 은 Jetson 실행기 (`runner_cpp/src/ort_policy.cpp`) 와 에이전트 (`foothold_agent/policy/start.py`) 코드에 박혀 있어, 다른 파일은 읽지 않습니다.
- **걸음 계산은 로봇 안에서.** 서버와 웹은 명령과 상태만 주고받고, 실기 정책은 Jetson 에서만 돕니다. 예행은 같은 정책 파일을 쓰는 시뮬 로봇으로 돌립니다.

## 주요 결정

### 1. 명령 주인은 하나, STOP 은 언제나 먼저

- 문제: 앱 · 조이스틱 · 음성 · 임무가 같은 로봇에 동시에 명령을 낼 수 있었습니다.
- 판단: 어디서 온 명령이든 에이전트의 모드 관리자 하나로만 보내고, 조종권은 한 기기만 갖게 했습니다. STOP 은 모든 명령보다 먼저 처리합니다.
- 결과: 입력이 모두 같은 길로 들어가고, 서로 다른 입력이 한 로봇을 두고 다투지 않습니다.
- 의미: 입력 길을 늘려도 안전 판단은 한 곳에서 합니다.

### 2. 잠깐 끊기면 잠그지 않고 이어 가기

- 문제: 실기에서 몸 상태 신호가 한 번 231 ms 늦자 에이전트가 조종권을 거두고 잠갔습니다. 운영자는 조종을 처음부터 다시 잡아야 했습니다.
- 판단: 신호가 잠깐 늦거나 끊기면 그 순간 출력만 거두고 조종권과 승인은 그대로 둡니다. 확인이 돌아오면 사람 손 없이 이어 갑니다 (12/09 결정). 다른 기체 증거 · 승인 만료 · 서버 회수는 지금처럼 거둡니다.
- 결과: 짧은 끊김이 조종 중단으로 번지지 않습니다. 로봇을 세우는 일은 운영자가 STOP 으로 합니다.
- 의미: 세울지는 사람이 정하고, 에이전트는 신호가 돌아오면 이어 갑니다. 원인별 잠금 규칙은 [docs/LOCK-CAUSES.md](docs/LOCK-CAUSES.md) 에 있습니다.

### 3. 음성 인식은 빠른 SenseVoice, 못 쓰면 Whisper

- 문제: 「헤이 풋홀드」 로 깨우고 「일어나」 같은 짧은 명령을 1 초 안에 알아들어야 했습니다 (12/06 요구). 받아쓰기는 로봇 안 Jetson CPU 에서 돕니다.
- 판단: sherpa-onnx SenseVoice (int8) 로 받아쓰고, 못 쓰는 환경에서는 faster-whisper small 로 되돌립니다. SenseVoice 가 「풋홀드」 를 「프톨드 · 푸톨드」 처럼 적는 꼴은 녹음 시험으로 모아 깨움 별칭으로 더했습니다.
- 결과: 별칭을 더한 뒤 깨움 아닌 말 13 개에서 헛깨움 0 (12/07 시험).
- 의미: 사전에 없는 말은 모델이 늘 비슷한 꼴로 틀리게 적어서, 그 꼴을 녹음으로 모으면 고칠 수 있었습니다.

### 4. 정책 파일은 브라우저 · 서버 시뮬 · Jetson 에서 같은 것

- 문제: 시뮬 로봇과 실기가 다른 판 정책으로 걸으면 예행이 실기를 대신하지 못합니다.
- 판단: 정책은 ONNX 묶음 형식으로만 받고, 실기 쪽은 sha256 을 코드에 고정합니다.
- 결과: 11/29 START 정본 시험 벡터 20 스텝을 앱 실행기 (Node · onnxruntime-web 1.31.1 WASM) 로 대조해 다시 조립한 입력 차이 0 을 확인했고 ([docs/POLICY-PROVENANCE.md](docs/POLICY-PROVENANCE.md)), 같은 날 Jetson 에서 두 ONNX 를 sha 로 읽은 것을 확인했습니다. 브라우저 · Worker 판 대조는 그때 돌리지 않았습니다.
- 의미: 앱에서 본 걸음과 실기 걸음이 같은 파일에서 나옵니다.

## 실행

아래 명령은 2026-12-21 이 문서를 쓰며 새 clone (main) 에서 다시 돌렸습니다 (Ubuntu 24.04 · Node 24.22.2 · Python 3.12). 결과를 명령마다 적었습니다.

### 웹 앱

```bash
git clone https://github.com/foothold-project/foothold-app
cd foothold-app/apps/web
npm ci
npm test          # vitest
npm run build
npm run dev       # http://127.0.0.1:5180 · /api 는 127.0.0.1:8810 관제 서버로 넘김 (FH_API 로 바꿈)
```

결과: `npm ci` 2.4 초 · 빌드 41 초 통과 · 개발 서버 1 초 안에 뜸. `npm test` 는 473 파일 5,935 개 중 5,917 개 통과 · 12 건너뜀 · 5 ~ 6 실패, 82 초. 고정 실패 다섯 (영어 사전 키 · 밝은 판 직접 색 · 3D 지도 묶음 · 임무 목록 둘) 은 발표 판 두 갈래 (에이전트 · 공개 웹) 를 합친 main 에서 시험 기대값이 화면 코드와 어긋난 것이고, 하나 (지도 만들기) 는 두 번 중 한 번만 실패했습니다. 이 문서에서는 코드를 고치지 않았습니다.

### 관제 서버

Python 3.12 · PostgreSQL 16 이 필요합니다. DB 역할 · 환경 변수는 [apps/server/README.md](apps/server/README.md) 를 따릅니다.

```bash
python3 -m venv apps/server/.venv && . apps/server/.venv/bin/activate
pip install -r apps/server/requirements-test.txt
uvicorn apps.server.fh_server.main:app --host 127.0.0.1 --port 8810 --ws-max-size 4096 --workers 1
```

저장소 기본 포트는 8810 이고 발표 운영 판은 같은 서버를 8830 으로 띄웠습니다. 배포 구성 (Caddy · systemd) 은 [deploy/README.md](deploy/README.md) 에 있습니다. 결과: 설치 9.8 초. 서버 기동은 PostgreSQL 과 DB 역할이 있어야 해서 이 문서 작성 때 다시 띄우지 않았습니다.

### 에이전트 시험

에이전트 시험은 서버 모듈과 numpy · Pillow · OpenCV 도 불러서, 서버 시험 의존성 위에 에이전트를 깝니다.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r apps/server/requirements-test.txt
pip install -e './apps/agent[test,link,setup,slam]' pillow opencv-python-headless
python -m pytest apps/agent -q
```

결과: 7,619 통과 · 33 실패 · 21 오류 · 55 건너뜀, 11 분 13 초. 오류 21 개는 음성 시험이 `sherpa_onnx` 를 찾지 못한 것입니다 (`pip install -e './apps/agent[voice]'` 와 sherpa-onnx 가 더 필요). 실패 33 개는 대부분 잠금 원인 · 설치 짝짓기 시험 (`test_lock_causes.py` 7 · `test_setup_pairing.py` 6 · `test_setup_identity_transient.py` 5 등) 의 기대값으로, 12/09 잠금 규칙을 바꾼 발표 판과 시험이 어긋난 것으로 보입니다. 원인은 이 문서에서 확인하지 않았습니다.

### 시뮬 에이전트 시험

```bash
cd apps/simagent && npm test
```

결과: 155 개 중 69 통과 · 실패 0 · 86 건너뜀, 32 초. 건너뛴 것은 MuJoCo wasm · 정책 · Go2 자산 폴더 (`FH_SIM_SRC`) 가 저장소 밖에 있어서입니다.

### 실기 연결 (이 문서 작성 때 다시 하지 않음)

Jetson 설치 순서는 [apps/agent/installer/INSTALL-KO.md](apps/agent/installer/INSTALL-KO.md), 설치 묶음 설명은 [JETSON-README.md](apps/agent/installer/JETSON-README.md) 입니다. 설치가 끝나면 에이전트가 서버에 붙고, 등록 전이면 앞 카메라로 등록 QR 을 기다립니다. 저수준 정책 실행기는 [apps/agent/POLICY-RUNTIME.md](apps/agent/POLICY-RUNTIME.md) 를 봅니다. 실기 송신 전 안전 관문은 [foothold-go2 AGENTS.md](https://github.com/foothold-project/foothold-go2/blob/main/AGENTS.md) 5a 절입니다.

### 발표 판 태그

2026-12-10 최종 발표 때 돌던 판입니다. 세 커밋 모두 main 의 조상이고, main 은 가지 `release/demo-1210` 위에 문서를 더한 것입니다.

| 태그 | 커밋 | 무엇 |
|---|---|---|
| `demo-1210-agent` | `80327b23d` | 발표 때 Jetson 에 깐 에이전트 |
| `demo-1210-server` | `645d474aa` | 발표 때 관제 서버 |
| `demo-1210-web` | `a3e4b4fa5` | 발표 때 공개 웹 |

### 코드 속 기본 경로

개발 PC 의 기본 경로 (아래 `<작업 폴더>` 는 개발 PC 의 홈 폴더) 가 코드에 남아 있습니다. 다른 환경에서는 환경 변수나 인자로 바꿔 씁니다.

| 코드 속 기본값 | 바꾸는 법 | 무엇 |
|---|---|---|
| `<작업 폴더>/data/models/faster-whisper-small` | `FH_VOICE_MODEL` (서버) · `FOOTHOLD_VOICE_WAKE_MODEL` (에이전트) | Whisper small 받아쓰기 모델 |
| `<작업 폴더>/data/models/sherpa/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17` | `FOOTHOLD_VOICE_SENSE_MODEL` | SenseVoice 받아쓰기 모델 |
| `<작업 폴더>/data/foothold/hipan-e5750-onnx` | `FH_HIPAN_MODEL` | HiPAN 주행 정책 (시뮬) |
| `<작업 폴더>/data/foothold/owner-0124/renders-2330/web` | `FH_MAP_RENDERS` | 지도 탭 렌더 그림 |
| `<작업 폴더>/data/foothold/sim_worlds/...` | `--out` 인자 · `FH_SIM_MAPS_DIR` | 저장소 밖 시뮬 지형 |
| `<작업 폴더>/data/foothold-sim-assets` | `deploy/build_app_installers.py --sim-assets` | 설치본에 넣는 시뮬 자산 |
| `<작업 폴더>/data/foothold/app_freeze_F_1126/start-F-Gamp3s2-m250-app` | `FH_START_F_SRC` (시험) · `FH_SIM_POLICY_DIR` (시뮬) | START 정책 묶음 |
| `~/foothold-policy/ame2/ame2-student.onnx` | `FH_AME2_MODEL` | AME-2 정책 (시뮬) |

이 밖의 `<작업 폴더>/...` 는 시험 자료 위치이거나 주석 속 근거 기록이라 실행에 쓰이지 않습니다. 시험 자료가 없으면 그 시험은 건너뜁니다.

## 못 한 것과 다음 걸음

| 못 한 것 | 다음 |
|---|---|
| START 에서 AME-2 로 넘어가는 모드 전환 연결과 AME-2 실기 보행 검증. 12/03 Jetson 에 student · mapper 를 올렸지만 AME-2 다리가 Jetson 코어 60 % 를 늘 먹어 12/09 시연에서는 껐습니다 | 모드 관리자에서 전환을 잇고, 코어 몫을 START 와 나눈 뒤 매달기 시험부터 |
| 브라우저 · Worker 에서 START 정본 시험 벡터 대조 (11/29 에는 Node WASM 판만 돌림) | 브라우저 판 대조를 시험에 넣기 |
| main 에서 웹 시험 5 개 · 에이전트 시험 33 개가 실패함 (원인 미확인, 발표 판 기대값과 어긋난 것으로 보임) | 원인을 확인하고 발표 판 동작을 기준으로 시험 기대값 정리 |
| HiPAN 목표 이동은 시뮬 로봇에서만 돌았고 실기 시험 기록이 없음 | 실기에서 HiPAN 목표 이동 시험 |

## 저장소 · 팀 · 산출물

| 저장소 | 하는 일 |
|---|---|
| [foothold-go2](https://github.com/foothold-project/foothold-go2) | 실기 이식 계약과 정책 묶음 (처음 읽을 곳) |
| [foothold-lab](https://github.com/foothold-project/foothold-lab) | 학습 · 실험 · 연구 기록 |
| **foothold-app** (여기) | 관제 웹 · 관제 서버 · Jetson 에이전트 |
| [foothold-site](https://github.com/foothold-project/foothold-site) | 공개 연구 기록 사이트 |

| 이름 | 포지션 | 맡은 일 |
|---|---|---|
| 오흥재 (팀장) | Physical AI Robotics Lead | 팀 총괄 · START 보행 정책 학습 · 실기 Go2 X 통합 · 관제 앱과 LiDAR SLAM 최종 재구현과 통합 |
| 임석헌 | Robot Learning Engineer | AME-2 사족보행 이식 · 험지 정책 학습 |
| 오현민 | Robot Operations Engineer | 로봇 관제 · 연결 · 앱 시뮬 통합 시스템 초기 구현 |
| 이민우 | Autonomous Navigation Engineer | 라이다 기반 자율 주행 초기 구현 (Point-LIO · SLAM) · Nav2 · A* |

역할 근거는 [팀 구성 문서](https://github.com/foothold-project/foothold-lab/blob/main/deliverables/final/team-roles.md) 이고, 관제 앱 재구현과 통합은 이 저장소의 커밋 이력에 있습니다.

- 최종 발표 (12/10): [발표 덱 html](https://foothold-project.vercel.app/assets/final-deck-1210/deck.html) · [안내 쪽](https://foothold-project.vercel.app/deliverable-final-presentation.html) · [최종 보고서 (강화학습 실험 종합 보고서 PDF)](https://foothold-project.vercel.app/assets/deliverables/final-07-rl-experiment-report.pdf) · [전체 산출물](https://foothold-project.vercel.app/deliverables.html)
- 앱 설계 문서: [docs/spec/](docs/spec/) (구조 · API · DB · 정책 어댑터)
- 이전 README (개발 기록) 는 git 이력에 있습니다. README 그림의 원본은 [docs/media/src/](docs/media/src/) 입니다.

## 감사

- [Unitree Robotics](https://github.com/unitreerobotics): Go2 와 SDK
- [MuJoCo](https://github.com/google-deepmind/mujoco) · [onnxruntime](https://github.com/microsoft/onnxruntime): 시뮬과 정책 실행
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (SenseVoice) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper): 음성 인식
- 인공지능사관학교 7 기 운영진과 멘토
