/// <reference types="vitest" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { PHONE_PORT_RANGE, phonePorts } from './src/phoneTransport';
import { phoneProxy, tunnelGuard, tunnelOrigin } from './tunnel';
import { assetDir, localAssets, localSim, mapRenders, mapRendersDir, simDir } from './localsim';
import { thumbnailBuild } from './thumbnail-build';
import { execSync } from 'node:child_process';

/** 설정 > 시스템 「관제 앱 (웹)」 판(B5): 빌드한 커밋 8 자 · 빌드 시각. git 이 없으면 FH_WEB_COMMIT 또는 빈 값 */
const webCommit = (env: Record<string, string>) => { if (env.FH_WEB_COMMIT) return env.FH_WEB_COMMIT; try { return execSync('git rev-parse --short=8 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return ''; } };

// 기본 개발 주소는 127.0.0.1:5180. Docker 안에서만 FH_WEB_HOST=0.0.0.0을 준다.
// /api(실시간 WS /api/v1/ws 포함) → 로컬 관제 서버(apps/server README 의 uvicorn 127.0.0.1:8810). 운영 포트(8453·8792)는 쓰지 않는다.
// 다른 로컬 서버면 FH_API=http://127.0.0.1:<포트>. Host 를 바꾸지 않아(changeOrigin 없음) 서버의 Origin 검사가 이 화면 출처와 맞는다
export default defineConfig(({ mode, command, isPreview }) => {
  const env = loadEnv(mode, '.', 'FH_'), origin = tunnelOrigin(env), ports = phonePorts(env.FH_PHONE_PORT_RANGE);
  const devTunnel = env.FH_TUNNEL === '1' && command === 'serve' && !isPreview;
  if (devTunnel) console.warn('FH_TUNNEL requested on Vite dev: tunnel access disabled; run build then preview');
  const proxy = { '/api': { target: env.FH_API || 'http://127.0.0.1:8810', ws: true }, ...phoneProxy(env) };
  return {
    plugins: [react(), tunnelGuard(origin, ports), localSim(simDir(env)), localAssets(assetDir(env)), mapRenders(mapRendersDir(env)), thumbnailBuild()],   // /sim/ = 준비된 시뮬 폴더(FH_SIM_DIR) 또는 만드는 법 안내
    base: './',
    cacheDir: env.FH_TUNNEL === '1' ? '../../tmp/phone-tunnel/vite' : undefined,
    define: { 'import.meta.env.FH_PHONE_PORT_RANGE': JSON.stringify(env.FH_PHONE_PORT_RANGE ?? PHONE_PORT_RANGE),
      'import.meta.env.FH_WEB_COMMIT': JSON.stringify(webCommit(env)), 'import.meta.env.FH_WEB_BUILT': JSON.stringify(command === 'build' ? new Date().toISOString() : '') },
    server: { host: env.FH_WEB_HOST || '127.0.0.1', port: 5180, strictPort: true,
      allowedHosts: [],
      fs: { allow: ['.', '../../mobile/sim'] },   // 앱 안 시뮬 지도 목록·위에서 본 사진(simdrive.tsx)
      proxy: devTunnel ? { '/api': proxy['/api'] } : proxy },
    preview: { host: '127.0.0.1', port: 5183, strictPort: true,
      allowedHosts: origin ? [new URL(origin).hostname] : [], proxy },
    build: { outDir: 'dist', emptyOutDir: true },
    // css?raw 는 원문 그대로(시험이 배치·STOP 규칙과 브랜드 토큰 사본을 글자로 본다). 그냥 import 한 css 는 지금처럼 빈 값
    test: { environment: 'jsdom', setupFiles: ['src/tests/setup.ts'], css: { include: [/\.css\?raw$/] } },
  };
});
