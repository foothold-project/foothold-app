import { createRoot } from 'react-dom/client';
import { Root } from './session';
import './frame.css';
import './brand.css';
import './shell.css';   // 시안 껍데기(proto pc.css · ui.css 값)
import { syncTheme } from './theme';
import { syncLang } from './lang';
import { syncGamepad } from './gamepad';
import { watchChunks } from './chunkreload';

watchChunks();   // 배포 중 옛 index.html 이 새 조각을 못 찾으면 한 번만 새로 고침
syncTheme();
syncLang();
syncGamepad();
createRoot(document.getElementById('root')!).render(<Root />);
