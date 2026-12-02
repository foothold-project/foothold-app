# 시안 원본 css

- `ui.css` · `pc.css` 는 승인된 시안의 공통 css 를 값 그대로 옮긴 것이다. 값을 고치지 않는다.
- 화면은 시안 화면 html 의 body 를 JSX 로 기계적으로 옮긴다. 태그 · 클래스 · 순서 · 글은 그대로 두고, 고정 글 자리만 서버 값으로 바꾼다.
- 화면마다의 `<style>` 은 그 화면 css 파일로 값 그대로 두고, 최상위 화면 클래스 한 겹만 씌운다.
- 사진 · 3D 모형 · 지도 그림은 저장소에 넣지 않는다. 개발 서버가 `FH_ASSET_DIR` 폴더를 `/proto-assets/` 로 내준다 (`localsim.js` `localAssets`).
- 공개 배포 dist 는 빌드 뒤 `node scripts/public-assets.mjs <dist> --from <앞 공개 dist> --renders <지도 그림 폴더>` 로 허용 자산(`scripts/public-assets.sha256` 10 개)과 `map-renders/` 를 넣고 대조한다. 대조가 실패하면 그 dist 를 내보내지 않는다 (12/03 6017f44f 후보에서 proto-assets 가 빠짐).
- 앱에서는 `ui.pv.css` · `pc.pv.css` 를 쓴다. 원본의 모든 선택자 앞에 `.proto` 를 한 겹 씌운 사본이다 (`body` · `:root` 는 `.proto` 자체). 이식 화면의 최상위 틀에 `className="pv"` 를 단다. 원본이 바뀌면 사본도 같은 규칙으로 다시 만들고, `tests/protocss.test.js` 가 접두어 말고는 원본과 같은지 본다.
- 밝은 판은 `light.pv.css` (`.proto.light`). 값의 정본은 foothold-brand `app-tone-1126/DESIGN.md` 「밝음 1」 표이고, `tests/protolight.test.js` 가 표와 맞춰 본다. 경고 칸은 `.warncell` · 「과열」 표지는 `.warntag` · 예행은 `.rehearse`.
- 어둠 판의 상태 표지(`.warncell` · `.warntag` · `.rehearse`)는 `dark.pv.css`. 시안 공통 css 에 없어 새로 둔 이름이다.
