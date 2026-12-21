// 앱 틀 글 맵시 차례(11-29 가볍게): 화면 js 는 길별로 나중에 받지만(later.tsx) css 는 한 묶음이던 때 차례 그대로 앱 틀 css 에 싣는다.
// 나중 조각 css 가 뒤에 붙으면 같은 무게 선택자 겹침(.proto * 초기화 등)의 이김이 바뀌기 때문. App.tsx 가 맨 먼저 가져온다. 새 css 는 여기에도 그 자리에(tests/appcss.test.ts)
import './proto/u11.css';
import './screens/missiontab.css';
import './screens/mapscen.css';
import './screens/mapthumb.css';
import './screens/history.css';
import './proto/ui.pv.css';
import './proto/pc.pv.css';
import './proto/dark.pv.css';
import './proto/light.pv.css';
import './screens/historyu8.css';
import './screens/historyu8.app.css';
import './screens/records.css';
import './screens/missionreport.css';
import './screens/u33.css';
import './screens/u33.app.css';
import '@xyflow/react/dist/style.css';
import './screens/scennode.css';
import './screens/terrain.css';
import './screens/voxel3d.css';
import './screens/u7/u7.css';
import './quad.css';
import './screens/u135.css';
import './screens/u135.app.css';
import './screens/u142.css';
import './screens/u142.app.css';
import './screens/u2.css';
import './screens/u2.app.css';
import './screens/settings.css';
import './screens/phone-offer.css';
import './screens/u13.css';
import './screens/u13.app.css';
import './drive.css';
import './screens/u1d.css';
import './screens/u1.app.css';
import './screens/readycheck.css';
import './screens/robottiles.css';
import './pcdrive.css';
import './screens/control.css';
import './proto/u2.pv.css';
import './screens/u2/u2.css';
import './screens/u4/pick.css';
import './screens/u2/robot-add.css';
import './screens/u2/wifi.css';
import './screens/u2/link.css';   // 실기 로봇 추가 · 폰 Wi-Fi 짝 맺기(시안 4차)
import './screens/u4/u4.css';
import './proto/u5.css';
import './realdrive.css';
import './screens/missionsu6.css';
import './screens/missionsu6.app.css';
import './screens/mission-history-pick.css';
import './screens/settingsu9.css';
import './screens/settingsu9.app.css';
import './screens/voice-guide.css';
import './proto/frame.pv.css';
import './screens/simhistory.css';
import './screens/pushSettings.css';
import './screens/rotatehint.css';   // W45 폰 세로 덮개(폰 로그인 session.tsx 도 rotatehint.tsx 로 같은 css)
import './stopcard.css';   // W59 정지 알림 카드(로봇 탭 · 머리 띠 · 폰 조종 안내 칸)
import './screens/pageturn.css';
import './screens/phonev4.css';   // 폰 흐름 4 판(홈 · 대시보드 · 점검 · 등록 · 기록 · 설정 · 조종 덧칠)
import './demo.css';   // 채용 데모 조각 (demo.tsx · features.demo 일 때만 그림)
