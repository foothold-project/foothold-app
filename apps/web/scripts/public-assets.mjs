// 공개 배포 dist 의 저장소 밖 자산을 채우고 대조한다 (12/03 검증: 6017f44f 후보 dist 에 proto-assets 가 통째로 빠져 관제 지도가 빈 격자).
//   node scripts/public-assets.mjs <dist> --from <proto-assets 가 든 폴더> [--renders <map-renders 폴더>]   채운 뒤 대조
//   node scripts/public-assets.mjs <dist>                                                                대조만
// proto-assets = public-assets.sha256 에 적은 파일만 (공개 허용 10 개 · 해시가 같아야 함). 사진 · 모형 원본은 저장소에 넣지 않는다(src/proto/README.md).
// map-renders = 지도 컬러 그림 (owner-0124/renders/web · 12/04 부터 renders-1204r/web: 2 층 · 지붕 컬러 glb 포함). index.json 이 가리키는 그림 · 모형이 다 있어야 함.
// 하나라도 어긋나면 이유를 적고 1 로 끝난다. 빌드 뒤 · SHA256SUMS 쓰기 전에 돌린다.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST = join(dirname(fileURLToPath(import.meta.url)), 'public-assets.sha256');
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

/** 매니페스트 줄 → [{ hash, path }] (path 는 dist 기준 · proto-assets/…) */
export function readManifest(text = readFileSync(MANIFEST, 'utf8')) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [hash, path] = l.split(/\s+/); return { hash, path: path.replace(/^\.\//, '') }; });
}

/** from 의 proto-assets 에서 매니페스트 파일을 dist 로 (이미 같으면 둠) */
export function fillAssets(dist, from, list = readManifest()) {
  for (const { path } of list) {
    const src = join(from, path), dst = join(dist, path);
    if (!existsSync(src)) continue;   // 없으면 대조에서 걸린다
    mkdirSync(dirname(dst), { recursive: true });
    if (!existsSync(dst) || sha(dst) !== sha(src)) copyFileSync(src, dst);
  }
}

/** 지도 그림 폴더(index.json · *.webp · 컬러 모형 *.glb)를 dist/map-renders 로 */
export function fillRenders(dist, renders) {
  const out = join(dist, 'map-renders'); mkdirSync(out, { recursive: true });
  for (const f of readdirSync(renders)) if (f === 'index.json' || f.endsWith('.webp') || f.endsWith('.glb')) copyFileSync(join(renders, f), join(out, f));
}

/** 어긋난 것 목록(빈 배열 = 통과) */
export function check(dist, list = readManifest()) {
  const bad = [];
  for (const { hash, path } of list) {
    const f = join(dist, path);
    if (!existsSync(f)) bad.push(`없음 ${path}`);
    else if (sha(f) !== hash) bad.push(`해시 다름 ${path}`);
  }
  const idx = join(dist, 'map-renders/index.json');
  if (!existsSync(idx)) bad.push('없음 map-renders/index.json');
  else {
    let m = {};
    try { m = JSON.parse(readFileSync(idx, 'utf8')); } catch { bad.push('깨짐 map-renders/index.json'); }
    const files = Object.values(m).flatMap((v) => [v?.persp, v?.top, v?.glb]).filter((x) => typeof x === 'string');
    if (!files.length) bad.push('빈 목록 map-renders/index.json');
    for (const f of files) if (!existsSync(join(dist, 'map-renders', f))) bad.push(`없음 map-renders/${f}`);
  }
  return bad;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dist, ...rest] = process.argv.slice(2), opt = (k) => { const i = rest.indexOf(k); return i < 0 ? undefined : rest[i + 1]; };
  if (!dist) { console.error('쓰는 법: node scripts/public-assets.mjs <dist> [--from <폴더>] [--renders <폴더>]'); process.exit(2); }
  if (opt('--from')) fillAssets(dist, opt('--from'));
  if (opt('--renders')) fillRenders(dist, opt('--renders'));
  const list = readManifest(), bad = check(dist, list);
  if (bad.length) { console.error(`공개 자산 대조 실패 ${bad.length} 건`); for (const b of bad) console.error(`  ${b}`); process.exit(1); }
  console.log(`공개 자산 대조 통과 · proto-assets ${list.length} 개 해시 같음 · map-renders 목록 그림 다 있음`);
}
