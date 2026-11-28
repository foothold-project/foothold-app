// 시뮬 열기 규칙(11-29 가볍게): 층 → 시뮬 열 곳 + 지형 확인(useSimAt)과 시뮬 이동(simNav). 관제 · 로봇 탭이 임무 화면(missions.tsx) 없이 쓰게 여기로 옮겼다.
// 값과 동작은 missions.tsx 때 그대로이고 missions.tsx 가 다시 내보낸다(simNav 는 같은 객체 · 시험이 바꿔 끼움)
import { useEffect, useState } from 'react';
import type { MapFloor, MapVersion, Terrain } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import { canon } from './mapbase';
import { keyOf, terrainUrl } from './terrain';
import { openUrl, simAt, twinOf } from '../simstart';
import { simWin } from '../simwin';

/** 시뮬 사슬: 저장한 시나리오 → bt.js 나무(scenarioTree·validateTree) → 이 브라우저 fh.btMission.<id> → 시뮬 ?bt=<id>(시뮬 쪽 그대로). 이동은 simNav.go(시험이 바꿔 끼움) */
export const simNav = { go: (url: string) => simWin.go(url) };   // PC 웹 = 앱 안 시뮬 창(simwin.tsx), 폰 틀·앱 안 = 페이지 이동
/** 지형 층: 서버 지도 판 격자 = 지형 크기로 만든 시뮬 격자(서버 terrain_grid·mobile/sim/terrain buildTerrain — 해상도 0.05, 원점 −가로/2·−세로/2)인지 */
const terrainFits = (t: Terrain, v: MapVersion) => { const [sx, sy] = t.spec.size, r = 0.05;
  return v.resolution === r && v.origin[0] === -sx / 2 && v.origin[1] === -sy / 2 && v.origin[2] === 0 && v.width === Math.ceil(sx / r) && v.height === Math.ceil(sy / r); };
/** 실기 3D 지도 판(10 cm) = 그 지형 바닥 크기·가운데 원점(서버 쌍둥이 검사 terrain_size = 가로·세로 × 해상도, 원점 −크기/2) */
const voxelFits = (t: Terrain, v: MapVersion) => { const [sx, sy] = t.spec.size, eq = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  return v.origin[2] === 0 && eq(v.origin[0], -sx / 2) && eq(v.origin[1], -sy / 2) && eq(v.width * v.resolution, sx) && eq(v.height * v.resolution, sy); };
const differs = (raw: string, spec: unknown) => { try { return canon(JSON.parse(raw)) !== canon(spec); } catch { return true; } };
const readLocal = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
/** 층(승인 판) → 시뮬 열 곳 + 지형 확인 — SimRun «시뮬에서 실행»·층 화면 «시뮬 열기»가 같은 규칙을 쓴다.
 *  at = simAt(문자열이면 못 여는 이유), terWhy = 지형 층 확인 이유('' = 됨), url = 열 주소(?bt 없이), prep() = 누르는 순간 지형 사본 쓰기 → 실패 이유 또는 '' */
export function useSimAt(f?: MapFloor, v?: MapVersion, cancel?: AbortSignal) {
  const at = f && v ? simAt(f, v) : null, tid = at && typeof at !== 'string' ? at.terrain : undefined;
  const [ter, setTer] = useState<Terrain | string | null>(null);
  useEffect(() => { setTer(null); if (!tid) return; let live = true;
    api.terrain(tid, cancel).then((t) => { if (live) setTer(t); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setTer(`지형을 받지 못했습니다. ${e.message}`); });
    return () => { live = false; }; }, [tid]);
  const local = tid ? readLocal(keyOf(tid)) : null, vox = !!twinOf(v);
  // RB-ZONE-WEB: 3D 지도의 시뮬에는 구역을 넘긴다 — &zones=<시뮬 쪽 판 id>(시뮬이 그 id 로 구역 칸을 직접 받는다).
  // 그 판은 3D 지도를 올릴 때 고정된 지형 판이고 여는 지형은 최신 Terrain.spec 이라, 지형을 그 뒤 고쳤으면 장애물과 구역이 서로 다른 판이 된다(ZONES.md «정확한 쌍둥이 찾기»).
  // pin = 고정 판(id·그 판의 지형 spec·구역 있나) | 'none' = 이어진 판 없음(구역 안 붙임) | 'fail' = 확인 못 함 | null = 확인 중. 구역이 있는데 지형이 다르면 열지 않는다
  type Pin = { id: string; spec: unknown; zoned: boolean } | 'none' | 'fail';
  const [pin, setPin] = useState<Pin | null>(null), [pinN, setPinN] = useState(0);
  useEffect(() => {
    setPin(null);
    if (!vox || !v) return;
    let live = true;
    api.simTwin(v.id, cancel).then((t): Pin | Promise<Pin> => {
      const id = t?.simulation_map_version_id;
      if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return 'none' as const;
      return api.version(id, cancel).then((sv) => (sv?.id === id && sv.features && Array.isArray(sv.features.zones) ? { id, spec: sv.terrain_spec ?? null, zoned: sv.features.zones.length > 0 } : 'fail'), (): Pin => 'fail');
    }, (e: ApiFail): Pin => (e.status === 404 ? 'none' : 'fail')).then((x) => { if (live) setPin(x); });
    return () => { live = false; };
  }, [vox && v?.id, pinN]);
  const zoneWhy = !vox ? '' : pin == null ? '시뮬 쪽 구역을 확인하는 중입니다.' : pin === 'fail' ? '시뮬 쪽 구역을 확인하지 못해 열지 않습니다 — 잠시 뒤 다시 시도하세요.'
    : pin !== 'none' && pin.zoned && ter && typeof ter !== 'string' && canon(pin.spec) !== canon(ter.spec) ? '3D 지도를 올린 뒤 시뮬 지형을 고쳐, 지도의 구역과 지금 지형이 서로 맞지 않습니다 — 어긋난 채로는 열지 않습니다. 3D 지도 파일을 다시 올려 맞추세요.'
    : '';
  const terWhy = !v || !tid ? '' : !ter ? '지형을 받는 중입니다.' : typeof ter === 'string' ? ter
    : vox && !voxelFits(ter, v) ? '시뮬 지형과 이 실기 지도의 크기·원점이 다릅니다 — 3D 지도 파일을 다시 올리세요.'
    : !vox && ter.map_version_id !== v.id ? '이 지형의 서버 지도는 지금 판이 아닙니다(지형 저장 뒤 다른 판이 올라옴) — 지도 탭의 «지형 만들기»에서 다시 저장하세요.'
    : !vox && !terrainFits(ter, v) ? '지형과 지도 좌표가 다릅니다(지형을 바꾼 뒤 지도를 다시 만들지 않음) — 지도 탭의 «지형 만들기»에서 다시 저장하세요.'
    : local != null && differs(local, ter.spec) ? '이 브라우저에 이 지형의 다른 편집본이 있어 덮지 않습니다 — 지도 탭의 «지형 만들기»에서 저장하거나 서버 판을 연 뒤 다시 누르세요.'
    : zoneWhy;
  const prep = () => {
    if (!ter || typeof ter === 'string') return '';
    // 누르는 순간 다시 읽는다(렌더 뒤 다른 탭이 편집본·:base 를 만들었을 수 있음 — #303 보호): 둘 다 없을 때만 서버 판을 쓰고,
    // 편집본이 서버와 같으면 아무것도 안 쓰고, 그 밖(다른 편집본·편집본 없이 :base 만)은 쓰지도 옮기지도 않는다
    const k = keyOf(ter.spec.id), now = readLocal(k), base = readLocal(`${k}:base`);
    if (now == null ? base != null : differs(now, ter.spec)) return '방금 이 브라우저에 이 지형의 다른 편집본이 생겼습니다 — 덮지 않고 멈췄습니다. 지도 탭의 «지형 만들기»에서 저장하거나 서버 판을 연 뒤 다시 누르세요.';
    if (now == null) try { localStorage.setItem(k, JSON.stringify(ter.spec)); localStorage.setItem(`${k}:base`, String(ter.version)); }
    catch { return '이 브라우저 저장소에 지형을 쓰지 못했습니다(사생활 창일 수 있음).'; }
    return '';
  };
  const url = !at || typeof at === 'string' ? '' : tid ? terrainUrl(tid) : openUrl(at.map, at.floor, null);
  /** 시뮬 열기(extra = &bt=… 등) — 확인된 구역 판 id 를 붙인다(terWhy 가 비었을 때만 부른다) */
  const go = (extra = '') => simNav.go(`${url}${extra}${pin && typeof pin !== 'string' ? `&zones=${pin.id}` : ''}`);
  return { at, terWhy, prep, url, go, again: pin === 'fail' ? () => setPinN((x) => x + 1) : undefined };
}
