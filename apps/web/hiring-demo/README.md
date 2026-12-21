# 채용 검토용 데모 · 영상 쪽

채용 데모의 「영상으로 보기」 정적 쪽입니다. 데모 게이트웨이 (`tools/demo/`) 가 `/video/` 아래에 싣고, 데모 서버가 꺼졌거나 처음 상태로 되돌리는 중이면 이 쪽을 보여 줍니다. 운영 앱 (`apps/web/src`) 과 진입점 · 빌드 설정 · 출력 폴더가 다르고, 운영 서버 · 로봇 · 카메라 · WebSocket 에 연결하지 않습니다.

- 첫 화면: 「채용 데모 체험」 (https://demo.foothold-project.dev) 과 「영상으로 보기」
- 영상으로 보기: README 공개 녹화 두 편 (`docs/media/control-drive.gif` · `mission-report.gif`). 못 읽으면 설명 붙은 스틸컷 (`public/stills/`)
- 체험은 이 쪽에 없습니다. 운영 앱과 같은 화면을 데모 전용 서버로 띄우는 길은 `tools/demo/README.md`

## 격리

| 겹 | 어떻게 | 확인 |
|---|---|---|
| 코드 경로 | 운영 앱에서는 CSS 만 가져온다. `api.ts` · `rtsock.ts` · `session.tsx` · 계약 생성물을 들여오지 않는다 | `tests/isolation.test.ts` |
| 브라우저 | `index.html` CSP `connect-src 'none'` · `worker-src 'none'` · `form-action 'none'`. fetch · XHR · WebSocket · EventSource 를 브라우저가 막는다 | `tools/isolation-check.mjs` 의 직접 호출 시험 |
| 서버 | `serve.mjs` 는 정적 파일만 준다. `/api` 410, WebSocket 업그레이드 403, 읽기 외 405. 넘겨주는 (프록시) 코드가 없다 | 같은 점검 |
| 상태 | 저장소 · 쿠키를 쓰지 않는다 | 점검 |

녹화는 앱 화면 녹화이고, 실기 녹화는 이 판에 없습니다.

## 실행 (이 PC 로컬만)

```bash
cd apps/web
npm ci --ignore-scripts
npm run build:demo            # hiring-demo/dist
npm run test:demo             # 단위 · 구조 시험
npm run serve:demo            # http://127.0.0.1:18930/
node hiring-demo/tools/isolation-check.mjs /tmp/hiring-demo-check 18930   # 새 임시 프로필 headless Chrome 으로 격리 점검 · 캡처
```

`serve.mjs` 는 127.0.0.1 에만 묶고 운영 포트 (5180 · 5183 · 5195 · 8810 · 8830 · 8840 · 18810 · 18811) 를 거절합니다.

## 독립 정적 호스팅

데모 PC 가 꺼져도 열리도록 같은 쪽을 문서 사이트 ([foothold-site](https://github.com/foothold-project/foothold-site)) 의 `hiring-demo/` 폴더에도 둡니다. 주소는 https://foothold-project.vercel.app/hiring-demo 이고, 그 저장소 `main` 에 들어가면 Vercel 이 배포합니다.

```bash
npm run build:demo -- --base /hiring-demo/     # hiring-demo/dist 를 foothold-site 의 hiring-demo/ 로 복사
```

채용 검토용 영상은 이 저장소에 두지 않습니다. `foothold-hiring-demo.mp4` 와 `poster.jpg` 를 `hiring-demo/review/` 에 함께 올릴 때만 `VITE_REVIEW_VIDEO=1` 로 빌드하면 「영상으로 보기」 맨 위에 나옵니다.
