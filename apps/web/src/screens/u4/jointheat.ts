// 관절 열 색(팀장 11-29 05:24 D4): 관절 온도 → 단계(관제 tempLevel 과 같은 문턱 50 · 60 · 70 °C) → 그 관절 몸에 칠할 색.
// 시뮬 · 데모 · 실기 모두 이 함수 하나(robotu4 Stage → go2view setHot). 주의 = 노랑(--u5-amb), 위험 = 빨강(관제 bad 빨강),
// 경고 = 주황: 저장소에 주황 토큰이 없어 두 토큰(노랑 · 빨강)의 가운데 값을 쓴다(새 색을 지어내지 않음)
import * as THREE from 'three';
import { JOINTS } from '../../go2model';
import { tempLevel, type Level } from '../../proto/u5';

export type Heat = Exclude<Level, null>;
const AMB = 0xf2b705, RED = 0xff4d4f;
export const HEAT_HEX: Record<Heat, number> = { warn: AMB, bad: new THREE.Color(AMB).lerp(new THREE.Color(RED), 0.5).getHex(), crit: RED };
export const heatCss = (h: Heat) => `#${HEAT_HEX[h].toString(16).padStart(6, '0')}`;
export const HEAT_TEXT: Record<Heat, string> = { warn: '주의', bad: '경고', crit: '위험' };
/** go2view setHot 에 줄 값(단계 → 색 번호 글). go2view 는 이 파일을 부르지 않는다(proto/u5 → tileview → go2view 순환) */
export const heatPaint = (m: Record<string, Heat>) => Object.fromEntries(Object.entries(m).map(([k, l]) => [k, String(HEAT_HEX[l])]));
/** JOINTS 순서 온도 12 개 → glb 마디 이름(FR_calf 꼴) : 단계. 50 °C 아래 · 값 없음은 칠하지 않음 */
export const jointHeat = (joints: readonly (number | null)[] | null | undefined): Record<string, Heat> =>
  Object.fromEntries((joints ?? []).flatMap((v, i) => { const l = tempLevel(v ?? null); return l && JOINTS[i] ? [[JOINTS[i].replace(/_joint$/, ''), l]] : []; }));
