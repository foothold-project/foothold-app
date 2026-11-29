import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
