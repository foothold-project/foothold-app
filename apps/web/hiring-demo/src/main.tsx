// 채용 검토용 데모 진입점. 운영 앱 모듈(api · rtsock · session 등)은 들여오지 않는다. 디자인은 CSS 만 가져온다.
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import '../../public/brand/tokens/foothold.tokens.css';
import '../../src/brand.css';
import '../../src/shell.css';
import './demo.css';
import { Shell, type Route } from './shell';
import { Landing } from './landing';
import { VideoPage } from './video';
import { TryPage } from './try';

const routeOf = (hash: string): Route => (hash.startsWith('#/video') ? 'video' : hash.startsWith('#/try') ? 'try' : 'home');

function App() {
  const [route, setRoute] = useState<Route>(() => routeOf(location.hash));
  useEffect(() => {
    const on = () => { setRoute(routeOf(location.hash)); scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return <Shell route={route}>
    {route === 'video' ? <VideoPage /> : route === 'try' ? <TryPage /> : <Landing tryReady />}
  </Shell>;
}

createRoot(document.getElementById('root')!).render(<App />);
