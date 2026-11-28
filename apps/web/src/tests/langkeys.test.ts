// 영어 사전 키가 화면 코드에 실제로 있는지(reviewer 06:00): 화면 글이 바뀌었는데 옛 키만 남는 것을 잡는다(예: 「—」 → 「·」)
// 키는 원본의 따옴표 글 · 틀 글 조각 · JSX 글 어딘가에 그대로 들어 있어야 한다. 규칙 조각 · 서버 오류 글처럼 원본 밖에서 오는 키는 OUTSIDE 에 까닭과 함께
import { describe, expect, it } from 'vitest';
import { EN } from '../lang.en';
import OUTSIDE from './langkeys.outside.json';   // 11/29 06:0x 지금 원본에 그대로 없는 키(틀 글로 만들어지는 aria · 규칙 문장 조각 · 옛 글 후보). 새로 늘면 실패

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*', '!../lang.en.ts', '!../lang.tsx'], { eager: true, query: '?raw', import: 'default' });
const SIM = import.meta.glob<string>(['../../../../mobile/sim/terrain/index.js'], { eager: true, query: '?raw', import: 'default' });   // 지형 검사 글(화면에 그대로 나감)
const ALL = [...Object.values(SRC), ...Object.values(SIM)].join('\n');

/** 그대로 있거나, 화면이 이어 붙여 만드는 글이면 조각(「 · 」 · 문장 · 괄호 앞뒤)이 모두 원본에 있음 */
const found = (k: string) => ALL.includes(k) || k.split(/ · |(?<=[.?]) |(?=\()|(?<=\))/).map((x) => x.trim()).filter(Boolean).every((x) => ALL.includes(x));
export const missing = () => Object.keys(EN).filter((k) => !found(k));

/** 다른 가지에서 들어올 화면 글의 키(그 가지가 합쳐지면 이 목록에서 빼고, 그때부터는 위 시험이 본다) */
const PENDING = [   // W2 조종 칸 D8(feature/web-pc-drive-d8-1129)
  '보기 칸 바꾸기 · 1 카메라 · 2 지도 · 3 라이다 · 4 깊이', '↑↓←→ 이동 · A D 돌기 · Space 정지 · 1~4 화면 · Shift 1~4 모드', '↑↓←→ 이동 · A D 회전 · 1 카메라 · 2 지도 · 3 라이다 · 4 깊이 · Shift 1~4 모드',
];

describe('영어 사전 키', () => {
  it('「—」 든 키가 없다(화면 글은 「·」)', () => { expect(Object.keys(EN).filter((k) => k.includes('—'))).toEqual([]); });
  it('키가 화면 코드에 있다(지금 목록 밖으로 새로 어긋난 키가 없음)', () => { expect(missing().filter((k) => !OUTSIDE.includes(k) && !PENDING.includes(k))).toEqual([]); });
});
