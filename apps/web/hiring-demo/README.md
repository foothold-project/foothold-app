# 채용 검토용 데모 (모의 기체)

계정 없이 90 초 안에 FOOTHOLD 관제 · 임무 흐름을 보는 별도 정적 쪽입니다. 운영 앱 (`apps/web/src`) 과 진입점 · 빌드 설정 · 출력 폴더가 다르고, 운영 서버 · 로봇 · 카메라 · WebSocket 에 연결하지 않습니다.

- 첫 화면: 「채용 데모 체험」 과 「영상으로 보기」
- 영상으로 보기: README 공개 녹화 두 편 (`docs/media/control-drive.gif` · `mission-report.gif`). 못 읽으면 설명 붙은 스틸컷 (`public/stills/`)
- 체험: 모의 기체 넷으로 관제 → 로봇 (지도 · Depth · LiDAR · RGB · 관절 · 조종권 · 정지 우선) → 임무 · 예행 · 보고서 → 기록 → 첫 장면

## 격리

| 겹 | 어떻게 | 확인 |
|---|---|---|
| 코드 경로 | 운영 앱에서는 CSS 만 가져온다. `api.ts` · `rtsock.ts` · `session.tsx` · 계약 생성물을 들여오지 않는다 | `tests/isolation.test.ts` |
| 브라우저 | `index.html` CSP `connect-src 'none'` · `worker-src 'none'` · `form-action 'none'`. fetch · XHR · WebSocket · EventSource 를 브라우저가 막는다 | `tools/isolation-check.mjs` 의 직접 호출 시험 |
| 서버 | `serve.mjs` 는 정적 파일만 준다. `/api` 410, WebSocket 업그레이드 403, 읽기 외 405. 넘겨주는 (프록시) 코드가 없다 | 같은 점검 |
| 상태 | 방문자 탭의 `sessionStorage` 열쇠 `fh-hiring-demo.v1` 하나. 30 분 뒤 만료. 쿠키 · `localStorage` 를 쓰지 않는다 | `tests/mock.test.ts` · 점검 |

모든 기체 · 수치 · 일정은 샘플입니다. 화면마다 출처 표지 (합성 데이터 · 시뮬레이션 결과 · 앱 화면 녹화) 를 붙이고, 실기 녹화는 이 판에 없습니다.

## 실행 (이 PC 로컬만)

```bash
cd apps/web
npm ci --ignore-scripts
npm run build:demo            # hiring-demo/dist
npm run test:demo             # 단위 · 구조 시험
npm run serve:demo            # http://127.0.0.1:18930/
node hiring-demo/tools/isolation-check.mjs /tmp/hiring-demo-check 18930   # 새 임시 프로필 headless Chrome 으로 격리 점검 · 캡처
```

`serve.mjs` 는 127.0.0.1 에만 묶고 운영 포트 (5180 · 5183 · 5195 · 8810 · 8830 · 8840 · 18810 · 18811) 를 거절합니다. 공개 배포 설정은 이 폴더에 없습니다.
