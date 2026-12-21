# 채용 데모 스택

- 분류: 도구 안내 (채용 데모 2 차)
- 작성: 2026-12-21, 가지 `feature/hiring-demo`
- 근거: H4 지시 (데모 2 차), 설계안 `/home/jay/data/foothold/hiring-demo-1221/DESIGN.md`
- 요지: 운영 앱과 같은 화면을 데모 전용 서버 · DB · 시뮬 로봇 3 대로 이 PC 의 127.0.0.1 에서만 띄운다
- 상태: 미배포 (공개 주소 · 터널 · DNS 없음)

## 무엇이 도는가

| 조각 | 자리 | 하는 일 |
|---|---|---|
| `stack.py` | systemd `bg.slice` scope `fh-demo-api` | `tools/local_up.py --no-docker --sim mujoco` 를 데모 값으로 띄운다. 서버는 `FH_DEMO_MODE=1` |
| `gateway.mjs` | scope `fh-demo-gateway`, `127.0.0.1:18960` | 웹 빌드에 데모 표지를 넣어 주고, 허용 목록의 API 만 넘긴다. 30 분 되돌리기를 부른다 |
| 데모 서버 | `127.0.0.1:18950` · DB `55595` · 시뮬 관리자 `9438` | 운영 포트 (8830 · 5195 등) 와 따로 |
| 데이터 | `/home/jay/data/foothold-demo/live` | 처음 상태 묶음은 `pristine` |

운영 서버 · 운영 DB · 실기 · Jetson 에는 접속하지 않는다. 시뮬 자식에는 `ORT_DISABLE_TELEMETRY=1` 을 준다 (onnxruntime `docs/Privacy.md`).

## 쓰는 법

```sh
python3 tools/demo/stack.py up        # 데모 모드로 올림 (로봇 3 대까지 채움)
python3 tools/demo/stack.py status
python3 tools/demo/stack.py reset     # 처음 상태로 되돌림
python3 tools/demo/stack.py down
FH_DEMO_PYTHON=<서버 venv python> systemd-run --user --slice=bg.slice --scope --unit=fh-demo-gateway -- node tools/demo/gateway.mjs
systemctl --user stop fh-demo-gateway.scope
```

경로 값은 `FH_DEMO_ENV_FILE` (기본 `/home/jay/data/foothold-demo/stack.env`, 경로만) 에서 읽는다. 계정 비밀번호는 `~/.config/foothold-demo/accounts.env` (600) 에만 있고 도구는 출력하지 않는다.

## 데모 모드 (`FH_DEMO_MODE=1` 일 때만)

- `GET /api/v1/demo` (인증 없음): 데모 여부 · 다음 되돌림 시각 · 주기. 데모 모드가 꺼진 서버는 404.
- `POST /api/v1/demo/session`: 비밀번호 없이 공용 데모 계정 (운영자 권한, 표시 이름 「데모 방문자」) 세션 30 분. 서버 전체 분당 30 회, 게이트웨이는 주소마다 분당 5 회. 비밀번호 로그인은 닫힌다.
- 설계안 4 절 「막음」 경로는 403 `DEMO_BLOCKED` (`apps/server/fh_server/demo_mode.py` 의 `BLOCKED`). 시뮬이 아닌 로봇의 에이전트 접속은 403 `DEMO_SIM_ONLY`.
- 마지막 되돌림 뒤 첫 「데모 시작」 에서 30 분이 지나면 게이트웨이가 `stack.py reset` 을 부른다. 아무도 오지 않으면 되돌리지 않는다. 되돌리는 동안 (약 20 초) 게이트웨이는 「다시 준비하는 중입니다」 와 영상 쪽 링크를 준다.

## 로봇 3 대

앞 두 대는 `demo=true` 시뮬 로봇 (그 월드 현장이 지도 · 임무 탭에 보임), 마지막 한 대는 `demo=false` 시뮬 로봇 (하루 모의 실행이 시뮬 로봇으로만 돈다). 월드는 가상 「작은 창고」 (`FH_SIM_WORLD`, 기본 `warehouse`). 모두 `simulation=true`.

## 처음 상태 묶음

샘플 자료는 데모 스택에서 웹 흐름으로 만들었다: 일정 3 개 (임무 탭 「일정에 추가」), 「하루 모의 실행」 끝까지, 예행 보고서 1 개 (보고서 저장). 다시 만들려면 데모 모드로 올려 같은 흐름을 돈 뒤 `stack.py snapshot`.

## 알려진 한계

- 데모 시뮬 로봇은 조종권을 받고 놓는 것까지 된다. 키 입력은 에이전트가 `input_invalid` 로 버려 로봇이 걷지 않는다 (원인 미확인, REPORT2 4 절).
- 처음 상태의 일정은 만든 날 (12/21) 의 것이다. 다른 날에는 「오늘 일정」 이 비어 보인다.
