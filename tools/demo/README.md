# 채용 데모 스택

- 분류: 도구 안내 (채용 데모 2 차)
- 작성: 2026-12-21, 가지 `feature/hiring-demo`
- 근거: H4 · H5 지시 (데모 2 차와 고침), 설계안 `/home/jay/data/foothold/hiring-demo-1221/DESIGN.md`
- 요지: 운영 앱과 같은 화면을 데모 전용 서버 · DB · 시뮬 로봇 3 대로 띄운다. 포트는 이 PC 의 127.0.0.1 에만 열고, 공개는 Cloudflare 터널이 게이트웨이로 넘긴다
- 상태: 공개 준비됨 (https://demo.foothold-project.dev 의 출처를 받음). 터널 · DNS 는 이 저장소 밖

## 무엇이 도는가

| 조각 | 자리 | 하는 일 |
|---|---|---|
| `stack.py` | systemd `bg.slice` scope `fh-demo-api` | `tools/local_up.py --no-docker --sim mujoco` 를 데모 값으로 띄운다. 서버는 `FH_DEMO_MODE=1` |
| `gateway.mjs` | 사용자 단위 `fh-demo-gateway.service`, `127.0.0.1:18960` | 웹 빌드에 데모 표지를 넣어 주고, 허용 목록의 API 만 넘긴다. 30 분 되돌리기를 부른다 |
| 데모 서버 | `127.0.0.1:18950` · DB `55595` · 시뮬 관리자 `9438` | 운영 포트 (8830 · 5195 등) 와 따로 |
| 데이터 | `/home/jay/data/foothold-demo/live` | 처음 상태 묶음은 `pristine` |

운영 서버 · 운영 DB · 실기 · Jetson 에는 접속하지 않는다. 시뮬 자식에는 `ORT_DISABLE_TELEMETRY=1` 을 준다 (onnxruntime `docs/Privacy.md`). 시뮬 카메라가 띄우는 headless Chrome 은 `bin/google-chrome` 감싸개를 거쳐 127.0.0.1 밖 이름 풀이를 하지 않는다 (PATH 앞에 둔다).

## 켜기 · 끄기 · 되돌리기

단위 하나 (`fh-demo-gateway.service`) 만 켜면 된다. 게이트웨이가 데모 서버가 없는 것을 보고 10 초 뒤 처음 상태로 올린다 (전체 약 40 초). 게이트웨이나 데모 서버가 죽어도, PC 를 다시 켜도 같은 길로 되살아난다. PC 를 켤 때 로그인 없이 뜨려면 `loginctl show-user $USER -p Linger` 가 `yes` 여야 한다 (아니면 `sudo loginctl enable-linger $USER`).

```sh
# 처음 한 번 (단위 파일을 고쳤을 때도)
cp tools/demo/fh-demo-gateway.service ~/.config/systemd/user/ && systemctl --user daemon-reload
systemctl --user enable --now fh-demo-gateway                # 켜기
systemctl --user disable --now fh-demo-gateway && python3 tools/demo/stack.py down   # 끄기: 게이트웨이를 먼저 (안 그러면 10 초 뒤 되살린다)
python3 tools/demo/stack.py reset                            # 처음 상태로 되돌리기 (약 27 초 동안 기다리는 쪽이 보인다)
python3 tools/demo/stack.py snapshot                         # 지금 상태를 처음 상태로 묶기
python3 tools/demo/stack.py status
journalctl --user -u fh-demo-gateway -n 50                   # 되돌림 기록
```

단위는 스택 사본 (`~/mai/wt/foothold-app/demo-srv`) 의 코드를 돌린다. 이전 판으로 되돌리려면 그 사본을 이전 커밋으로 `git checkout --detach <커밋>` 하고 웹을 빌드한 뒤 `systemctl --user restart fh-demo-gateway` 와 `stack.py reset`. 로봇 채우기 (`ensure`) 와 사건 비우기 (`settle`) 는 게이트웨이와 `up` 이 저절로 부른다.

시험: `node --test tools/demo/gateway.test.mjs` (가짜 데모 서버로 돌아 빌드 · DB 가 필요 없다).

## 공개 주소에서

- WS 출처는 `http://127.0.0.1:18960` 과 `https://demo.foothold-project.dev` 둘만 받는다 (`stack.py` 의 `PUBLIC`). 주소를 바꾸면 그 값과 `stack.py reset`.
- 세션 한도는 터널이 붙인 `CF-Connecting-IP` 로 방문자마다 센다 (분당 10 번, IPv6 는 /64 묶음). 포트가 127.0.0.1 에만 있어 밖에서 이 머리글을 꾸밀 수 없다. 방문자 주소는 기록에 남기지 않는다.
- 요청 글은 256 KB 까지. 모든 응답에 `X-Robots-Tag: noindex, nofollow`.
- 세션 쿠키 `fh_s` 는 `Domain` 이 없어 이 주소에만 간다. 운영 주소의 쿠키와 섞이지 않는다.
- 이 PC 나 터널이 꺼지면 Cloudflare 오류 쪽이 뜬다. 「영상으로 보기」 링크는 이 PC 와 무관한 정적 호스팅 (https://foothold-project.vercel.app/hiring-demo#/video) 으로 간다. `/video/` 도 그대로 있지만 이 PC 와 함께 꺼진다.

경로 값은 `FH_DEMO_ENV_FILE` (기본 `/home/jay/data/foothold-demo/stack.env`, 경로만) 에서 읽는다. 계정 비밀번호는 `~/.config/foothold-demo/accounts.env` (600) 에만 있고 도구는 출력하지 않는다.

## 데모 모드 (`FH_DEMO_MODE=1` 일 때만)

- `GET /api/v1/demo` (인증 없음): 데모 여부 · 다음 되돌림 시각 · 주기. 데모 모드가 꺼진 서버는 404.
- `POST /api/v1/demo/session`: 비밀번호 없이 공용 데모 계정 (운영자 권한, 표시 이름 「데모 방문자」) 세션 30 분. 서버 전체 분당 30 회, 게이트웨이는 주소마다 분당 10 회. 비밀번호 로그인은 닫힌다.
- 설계안 4 절 「막음」 경로는 403 `DEMO_BLOCKED` (`apps/server/fh_server/demo_mode.py` 의 `BLOCKED`). 시뮬이 아닌 로봇의 에이전트 접속은 403 `DEMO_SIM_ONLY`.
- 마지막 되돌림 뒤 첫 「데모 시작」 에서 30 분이 지나면 게이트웨이가 `stack.py reset` 을 부른다. 아무도 오지 않으면 25 분마다 (`FH_DEMO_IDLE_RESET_SECONDS`) 되돌린다. 임무를 도는 시뮬 로봇의 배터리가 한 시간에 약 40 % 줄고 기록이 쌓이기 때문이다. 되돌리는 동안 (약 27 초) 게이트웨이는 「다시 준비하는 중입니다」 와 영상 쪽 링크를 준다.

## 로봇 3 대

앞 두 대는 `demo=true` 시뮬 로봇 (그 월드 현장이 지도 · 임무 탭에 보임), 마지막 한 대는 `demo=false` 시뮬 로봇 (하루 모의 실행이 시뮬 로봇으로만 돈다). 월드는 가상 「공장 터」 (`FH_SIM_WORLD`, 기본 `factory_site/f1`). 모두 `simulation=true`.

월드 이름에 층 (`/f1`) 이 있어야 한다. 서버는 정해진 월드 이름일 때만 승인 지도 묶음을 시뮬에 보내고 (`apps/server/fh_server/simulation.py`), 묶음이 없으면 키 · 스틱 입력이 `input_invalid` 로 버려져 걷지 않는다. 로봇마다 다른 시작 자리는 `stack.py` 의 `STARTS`.

로봇 몸 · 현장 3D (`/proto-assets/`) 는 저장소에 없다. 게이트웨이가 `FH_DEMO_ASSETS` (기본 `<데이터>/assets`) 에서 주고, 없으면 404 다.

## 처음 상태

- 샘플 자료는 데모 스택에서 만들었다: 「큰 공장」 지도 1 장과 임무 5 개 등록 (`up --plain`, 총괄 계정), 임무 배정 7 개 (로봇마다 아래 순서), 「하루 모의 실행」 끝까지 돌려 예행 보고서 1 개. 다시 만들려면 같은 흐름을 돈 뒤 `stack.py snapshot`.
- 지도 그림은 저장소에 넣지 않는다 (데모 DB 와 데이터 폴더에만).
- 세 대는 늘 임무 중이다. `demo_mode.Tour` 가 로봇마다 배정된 임무를 차례로 일정 칸 (운영과 같은 `schedule_slots`, memo 「상시 시뮬 · 걷기」) 으로 넣고, 로봇이 비면 다음 칸을 지금으로 당긴다. 시작 · 걷기 · 끝은 운영 일정기와 시뮬이 그대로 한다. 순서는 배정을 만든 순서: 데모 로봇 1 가스 점검 → 공정 순찰 B, 데모 로봇 2 게이지 읽기 → 공정 순찰 A, 시뮬 로봇 3 공정 순찰 C → B → A.
- 사람이 쥐었거나 「정지」 로 잠근 로봇에는 새 임무를 시작하지 않는다 (다음 칸을 뒤로 민다). 실패 · 취소로 끝나면 60 초 뒤 다음 임무로 간다.
- 기록 탭에는 예행 보고서와 지금 도는 임무의 줄이 있다. 방문이 없으면 5 분마다 `settle` 이 그 밖의 줄을 지운다.

## 알려진 한계

- 운영일은 07:00 에 바뀐다. 임무는 07:00 를 걸쳐도 이어진다 (`test_demo_mode.py`). 그때 열어 둔 「오늘 일정」 화면이 어떻게 보이는지는 재지 않았다.
- 예행 보고서의 날짜는 만든 날 (12/21) 그대로다.
- 로봇은 방문자끼리 함께 쓴다. 한 사람이 조종하는 동안 다른 사람은 그 로봇을 조종하지 못한다.
- 그래픽 가속이 없는 브라우저에서는 3D 가 느려 키 입력이 늦게 나간다 (소프트웨어 렌더링 headless 에서 W 5 초에 0.1 m, 가속 있으면 6.6 m).
