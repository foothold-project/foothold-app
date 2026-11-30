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

/** 화면이 조각을 이어 만드는 글(단축키 줄 = robotu4 hintText 가 title 로 이음) */
/** 다른 가지에서 들어올 화면 글(W2 D11 조종권 · feature/web-lease-d11-1129). 그 가지가 합쳐지면 이 목록을 비운다 */
const PENDING = ['조종권 회수', '돌려주기', '담당자가 조종권을 되찾았습니다. 보는 중입니다.', '담당 로봇이 아니라 조종권을 요청해야 합니다. [조종권 요청]을 누르세요.', '내 담당 로봇이라 요청 없이 조종할 수 있습니다.', '이 요청을 허가할 사람이 아닙니다. 로봇 담당자나 총괄이 답합니다.', '허가할 담당자 · 총괄이 접속해 있지 않아 요청을 보낼 수 없습니다. 잠시 뒤 다시 누르세요.', '회수하지 못했습니다. 지금 조종권 상태를 확인한 뒤 다시 누르세요.', '총괄만 조종권을 회수하거나 돌려줄 수 있습니다.', '이 로봇의 담당자가 아닙니다.'];
const COMPOSED = ['↑↓←→ 이동 · A D 돌기 · Space 정지 · 1~4 화면 · Shift 1~4 모드', '↑↓←→ 이동 · A D 회전 · 1 카메라 · 2 지도 · 3 라이다 · 4 깊이 · Shift 1~4 모드',
  // W48 임무 전(지도 보기 없음 · 팀장 11:02) 키 줄 · 같은 hintText 로 이음
  '↑↓←→ 이동 · A D 돌기 · Space 정지 · 1 3 4 화면 · Shift 1~4 모드', '↑↓←→ 이동 · A D 회전 · 1 카메라 · 3 라이다 · 4 깊이 · Shift 1~4 모드'];

describe('영어 사전 키', () => {
  it('「—」 든 키가 없다(화면 글은 「·」)', () => { expect(Object.keys(EN).filter((k) => k.includes('—'))).toEqual([]); });
  it('키가 화면 코드에 있다(지금 목록 밖으로 새로 어긋난 키가 없음)', () => { expect(missing().filter((k) => !OUTSIDE.includes(k) && !COMPOSED.includes(k) && !PENDING.includes(k))).toEqual([]); });
});
