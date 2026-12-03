import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateOrigin } from '../start/origin.js';

const mobile = fileURLToPath(new URL('..', import.meta.url));
const publicBrand = resolve(mobile, '../web/public/brand');
const out = resolve(mobile, 'www');
const brandFiles = [
  'tokens/foothold.tokens.css',
  'assets/logo/v1/foothold-lockup-compact-light.svg',
  'assets/logo/v1/foothold-lockup-compact-dark.svg',
];

rmSync(out, { recursive: true, force: true });
cpSync(resolve(mobile, 'start'), out, { recursive: true });
for (const path of brandFiles) {
  const to = resolve(out, 'brand', path);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(resolve(publicBrand, path), to);
}

// 빌드 때 정한 서버 주소 · 시작하면 바로 그 서버의 #/drive 를 연다(연결 실패 때는 시작 화면에 이유와 주소 입력)
const server = process.env.FH_MOBILE_SERVER_ORIGIN ? gateOrigin(process.env.FH_MOBILE_SERVER_ORIGIN) : '';
writeFileSync(resolve(out, 'server.js'), `export const SERVER = ${JSON.stringify(server)};\n`);
