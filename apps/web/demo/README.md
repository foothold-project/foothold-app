# FOOTHOLD 공개 데모 오리진

한 대의 호스트에서 두 loopback 서비스로 구성한다. gateway는 검증한 dist와 허용한 앱 경로만 제공한다. origin은 단일 합성 계정, 빈 로봇·알림, 관제 및 합성 사이트·층 조회를 메모리에서 처리한다. 실제 데이터베이스, 로봇, 연결·설치 기능, 계정 관리, 일정 작성, 음성·영상, 외부 업스트림을 연결할 설정이 없다. 애플리케이션 세션은 재기동 시 만료된다.

## 런타임

Node 24, Python 3을 사용한다. 소스 체크아웃에서는 `apps/web`에서 `npm ci --ignore-scripts`를 실행한다. 배포 런타임 묶음에는 이 오리진에 필요한 `ws`만 포함한다. TLS는 터널 바깥에서 종료하고, 내부는 모두 127.0.0.1이다. 터널의 Host는 `app.foothold-project.dev`를 유지한다. 서비스별 도메인 값과 포트가 같은지 시작 전에 대조한다.

- origin · `FH_DEMO_PUBLIC_ORIGIN=https://app.foothold-project.dev`, `FH_DEMO_ORIGIN_PORT=18811`, `FH_DEMO_PASSWORD_FILE`에는 운영자가 준비한 전용 합성 계정 암호 파일의 경로만 지정한다. 계정명은 `demo`다. 암호 파일은 서비스 계정만 읽을 수 있도록 보관한다. `node demo/serve.mjs origin`으로 실행한다.
- gateway · 같은 `FH_DEMO_PUBLIC_ORIGIN`과 `FH_DEMO_ORIGIN_PORT`, `FH_DEMO_GATEWAY_PORT=18810`, `FH_DEMO_RELEASE_ROOT`에는 릴리스 뿌리를 지정한다. `node demo/serve.mjs gateway`로 실행한다. 후보의 단일 file manifest 없이는 승격하지 않는다.
- 허용 API는 인증·세션, 자신의 합성 프로필, 빈 로봇·알림·관제 목록, 합성 사이트 읽기, 화면 WS뿐이다. WS는 인증 쿠키 및 정확 Origin이 필요하고 `ping`과 빈 로봇의 `state` 구독만 받는다. 과다 요청 제한은 프로세스 단위다. 공개 운영 전 독립적인 외부 접속 및 의도한 이용량을 검증한다.

`demo/units`는 지속 실행용 systemd 사용자 서비스 예시다. 운영자는 런타임 경로, Node 24 경로, 환경 설정 위치, loopback 포트 및 재시작 기준을 적용 전에 대조한다. 현재 서비스 설치나 공개 라우팅은 이 묶음이 실행하지 않는다.

## 아티팩트 전환

```bash
python3 demo/release.py "$FH_DEMO_RELEASE_ROOT" "$NEW_SHA" stage "$DIST" "$DIST_MANIFEST"
python3 demo/release.py "$FH_DEMO_RELEASE_ROOT" "$NEW_SHA" select
```

`stage`는 심볼릭 링크, 불일치·누락·추가 파일 및 같은 SHA 재등록을 거부하고 검증 후 폴더를 등록한다. `select`는 재검증 후 이전 경로를 화면에 표시하고 `current`를 원자적으로 교체한다. 되돌릴 때 이전 검증 SHA로 `select`를 반복한다. 최초판 실패 시 운영자가 승인한 공개 경로를 닫는다. HTML/API를 캐시하지 않는 정책을 유지하고, 이전에 열어 둔 브라우저는 전환 후 새로고침으로 확인한다.

## 공개 그림 출처

로그인·빈 화면의 WebP는 이미 공개된 `mobile/sim/assets/element-course/top.png`와 `mobile/sim/assets/ame2-train-terrain/top.png`만 사용한 색상·크기 변환이다. 프로젝트 루트에서 Pillow가 설치된 Python으로 `python3 apps/web/demo/generate-art.py .`를 실행하면 다시 만들 수 있다. 원본 시뮬 지도와 브랜드 파일은 변경하지 않는다.

## 웹 빌드

공개 dist는 apps/web에서 npm run build:public으로 만든다. 기본 build는 기존 앱이다. 공개 앱에는 관제와 읽기 전용 합성 지도만 제공한다. 운영 조직 설정에는 요청하지 않으며 gateway도 이 경로를 거부한다.
