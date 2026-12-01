// 관절 열 색(팀장 11-29 05:24 D4): 관절 온도 → 단계(관제 tempLevel 과 같은 문턱 60 주의 · 70 위험 · 팀장 11/30 12:54) → 그 관절 몸에 칠할 색.
// 시뮬 · 데모 · 실기 모두 이 함수 하나(robotu4 Stage → go2view setHot). 색은 관제 타일 것 그대로(proto/tileview HOT · heatName):
// 주의 = 노랑, 위험 = 빨강(옛 경고 단계는 없앰 · 재검 u4_2: 예전 경고 주황은 관제 타일과 달라 시안처럼 빨갛게 보이지 않았음 · 새 색을 짓지 않음)
import { JOINTS } from '../../go2model';
import { tempLevel, type Level } from '../../proto/u5';
import { HOT, heatName } from '../../proto/tileview';

export type Heat = Exclude<Level, null>;
export const HEAT_HEX: Record<Heat, number> = { warn: HOT[heatName('warn')], bad: HOT[heatName('bad')], crit: HOT[heatName('crit')] };
export const heatCss = (h: Heat) => `#${HEAT_HEX[h].toString(16).padStart(6, '0')}`;
export const HEAT_TEXT: Record<Heat, string> = { warn: '주의', bad: '경고', crit: '위험' };
/** go2view setHot 에 줄 값(단계 → 색 번호 글). go2view 는 이 파일을 부르지 않는다(proto/u5 → tileview → go2view 순환) */
export const heatPaint = (m: Record<string, Heat>) => Object.fromEntries(Object.entries(m).map(([k, l]) => [k, String(HEAT_HEX[l])]));
/** JOINTS 순서 온도 12 개 → glb 마디 이름(FR_calf 꼴) : 단계. 60 °C 아래 · 값 없음은 칠하지 않음 */
export const jointHeat = (joints: readonly (number | null)[] | null | undefined): Record<string, Heat> =>
  Object.fromEntries((joints ?? []).flatMap((v, i) => { const l = tempLevel(v ?? null); return l && JOINTS[i] ? [[JOINTS[i].replace(/_joint$/, ''), l]] : []; }));
