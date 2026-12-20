/// <reference types="vitest" />
// 채용 검토용 데모 전용 빌드. 운영 앱(apps/web/vite.config.ts)과 진입점 · 출력 폴더 · 플러그인을 나눈다.
// 프록시 · 터널 · 시뮬 플러그인을 싣지 않는다: 이 묶음에는 운영 서버로 가는 길이 없다.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: here,
  base: './',
  publicDir: 'public',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0, sourcemap: false, modulePreload: { polyfill: false } },   // 미리 읽기 보조 코드(fetch)도 싣지 않는다
  server: { host: '127.0.0.1', port: 18931, strictPort: true, fs: { allow: [here, fileURLToPath(new URL('../../../', import.meta.url))] } },
  test: { root: here, environment: 'jsdom', include: ['tests/**/*.test.ts?(x)'] },
});
