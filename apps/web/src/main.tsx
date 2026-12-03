import { createRoot } from 'react-dom/client';
import './linkinvite';   // 앱 열기 QR 조각(#/link/…)을 다른 화면보다 먼저 읽고 주소에서 지운다(wifilink-1202)
import { connectBoot, Root } from './session';
import './frame.css';
import './brand.css';
import './shell.css';   // 시안 껍데기(proto pc.css · ui.css 값)
import { isLight, syncTheme } from './theme';
import { PHONE_Q } from './stage';
import { decodeLoginArt, loginArtUrl } from './emptyart';
import { syncLang } from './lang';
import { syncGamepad } from './gamepad';
import { watchChunks } from './chunkreload';
import './pcinstall';   // 「이 PC 에 설치」: 브라우저가 처음에 한 번 주는 설치 창을 설정 › 시스템을 열기 전부터 받아 둠

watchChunks();   // 배포 중 옛 index.html 이 새 조각을 못 찾으면 한 번만 새로 고침
const boot = connectBoot();
if (boot) void decodeLoginArt(loginArtUrl(matchMedia(PHONE_Q).matches ? 'phone' : 'pc', isLight() ? 'light' : 'dark'));
syncTheme();
syncLang();
syncGamepad();
createRoot(document.getElementById('root')!).render(<Root boot={boot} />);
