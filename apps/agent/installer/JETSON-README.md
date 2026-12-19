# FOOTHOLD 로봇 컴퓨터 설치 묶음

실기 설치 순서는 `apps/agent/installer/INSTALL-KO.md` 를 따릅니다 (제한은 `apps/agent/JETSON-ONBOARD.md`).
12/05 판부터 설치 끝에 자동 시작 (사용자 서비스) 을 켭니다. 켜지 않으려면 `--no-autostart`.
켜지면 에이전트가 서버에 붙고, 등록 전이면 앞 카메라로 등록 QR 을 기다리며 본체 스피커로 안내합니다.
받아쓰기 모델 (faster-whisper-small) 과 음성 의존은 묶음 안에 있고, 음성 기본 설정은 `launch.py` 가 넣습니다.
내부 유선 NIC(이름·MAC), 로봇 MAC, 컴퓨터 고유값의 해시를 비공개
`private/agent.json`에 인증과 함께 저장합니다. 다음 시작에서 모두 일치하면
확인을 생략합니다. 하나라도 다르거나 컴퓨터 고유값을 읽지 못하면 사람 확인을
기다리며 조종을 잠급니다. 노트북 설치는 매번 확인합니다.

자동 시작 켜기: `sh ~/foothold-robot/enable-autostart.sh`

자동 시작 끄기: `sh ~/foothold-robot/disable-autostart.sh`

켜기는 사용자 서비스 `~/.config/systemd/user/foothold-robot.service`를 등록하고
지금 시작합니다. 끄기는 `disable --now` 후 해당 서비스 파일만 지웁니다.
sudo·시스템 서비스·linger 설정은 사용하지 않습니다. GUI 자동 로그인 환경에서는
부팅 후 사용자 로그인과 함께 시작하며, 자동 로그인이 없으면 로그인 전에는 시작하지 않습니다.
실패하면 STOP·잠금·소켓 정리 후 0 아닌 코드로 끝나고 20초 뒤 다시 시도합니다.
600초에 5회 제한에 도달하면 멈출 수 있습니다. 원인을 확인한 뒤 켜기 스크립트를
다시 실행하면 실패 제한을 초기화합니다. 사람이 기체 확인을 기다리는 상태는 실패가 아닙니다.

실행 기록: `~/foothold-robot-run.log` (계속 덧붙임).
기록 크기는 운영자가 관리합니다.

## 선택 기능 점검

WebRTC 앞 카메라를 켜기 전에 설치된 가상환경에서 의존성을 점검합니다.

```sh
~/foothold-robot/venv/bin/python -I -m foothold_agent.media.camera_process --check-dependencies
```

`GO2_CAMERA_DEPENDENCIES ready`가 나오면 카메라 작업자가 쓰는 모듈을 모두 불러온 상태입니다.
Go2 키나 영상 연결은 이 명령에서 사용하지 않습니다. Linux ARM64의 PyAudio는 별도
소스 빌드와 PortAudio 개발 파일이 필요합니다.

깊이 서비스는 `installer/policy-runner/`의 단위와 다리용 drop-in을 함께 갱신해야 합니다.
다리는 새 깊이 프레임이 확인된 뒤 시작합니다.
같은 폴더의 Point-LIO drop-in은 유선 DDS 인터페이스를 사용하는 단위에 적용합니다.
코어 덤프를 받으려면 Jetson의 코어 수집 설정도 확인해야 합니다.

## 로봇 교체

로봇을 옮겨 달거나 랜선을 다른 Go2에 꽂기 전에는 서비스를 끄고 등록을 다시
확인해야 합니다. **같은 MAC을 보내는 다른 기체를 같은 Jetson·같은 NIC에 연결하면
이 묶음으로는 구별할 수 없습니다.** MAC은 고유한 기체번호나 암호학적 신원이 아닙니다.
MAC 파생 번호로 다시 등록하면 항상 새 기록이 생기며, 기존 기록 재접속은 저장 인증으로 합니다.
전원 켜짐은 조종 허용이 아닙니다. 기존 서버·조종권·STOP·잠금 해제 조건은 그대로 적용됩니다.
