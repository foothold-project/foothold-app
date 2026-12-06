// 영어 사전 키가 화면 코드에 실제로 있는지(reviewer 06:00): 화면 글이 바뀌었는데 옛 키만 남는 것을 잡는다(예: 「—」 → 「·」)
// 키는 원본의 따옴표 글 · 틀 글 조각 · JSX 글 어딘가에 그대로 들어 있어야 한다. 규칙 조각 · 서버 오류 글처럼 원본 밖에서 오는 키는 OUTSIDE 에 까닭과 함께
import { describe, expect, it } from 'vitest';
import { EN, EN_MAP } from '../lang.en';
import { gateStopText } from '../stopcopy';
import OUTSIDE from './langkeys.outside.json';   // 11/29 06:0x 지금 원본에 그대로 없는 키(틀 글로 만들어지는 aria · 규칙 문장 조각 · 옛 글 후보). 새로 늘면 실패

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*', '!../lang.en.ts', '!../lang.tsx'], { eager: true, query: '?raw', import: 'default' });
const SIM = import.meta.glob<string>(['../../../../mobile/sim/terrain/index.js'], { eager: true, query: '?raw', import: 'default' });   // 지형 검사 글(화면에 그대로 나감)
const ALL = [...Object.values(SRC), ...Object.values(SIM)].join('\n');

/** 그대로 있거나, 화면이 이어 붙여 만드는 글이면 조각(「 · 」 · 문장 · 괄호 앞뒤)이 모두 원본에 있음 */
const found = (k: string) => ALL.includes(k) || k.split(/ · |(?<=[.?]) |(?=\()|(?<=\))/).map((x) => x.trim()).filter(Boolean).every((x) => ALL.includes(x));
export const missing = () => Object.keys(EN).filter((k) => !found(k));

/** 화면이 조각을 이어 만드는 글(단축키 줄 = robotu4 hintText 가 title 로 이음) */
/** 다른 가지에서 들어올 화면 글(W2 D11 조종권 · feature/web-lease-d11-1129). 그 가지가 합쳐지면 이 목록을 비운다 */
const PENDING = ['조종권 회수', '돌려주기', '담당자가 조종권을 되찾았습니다. 보는 중입니다.', '담당 로봇이 아니라 조종권을 요청해야 합니다. 조종권 요청을 누르세요.', '내 담당 로봇이라 요청 없이 조종할 수 있습니다.', '이 요청을 허가할 사람이 아닙니다. 로봇 담당자나 총괄이 답합니다.', '허가할 담당자 · 총괄이 접속해 있지 않아 요청을 보낼 수 없습니다. 잠시 뒤 다시 누르세요.', '회수하지 못했습니다. 지금 조종권 상태를 확인한 뒤 다시 누르세요.', '총괄만 조종권을 회수하거나 돌려줄 수 있습니다.', '이 로봇의 담당자가 아닙니다.'];
// W114(팀장 23:05): 임무 전에도 단추 넷 · 4 지도 회색 잠금이라 키 줄은 하나(옛 W48 「1 3 4」 줄 없앰)
/** 지도 이름 사전(EN_MAP) 키는 서버 값(현장 · 층 이름 · M17)이라 원본에 없어도 됨 */
const COMPOSED = ['W S 위 아래 좌 우 이동 · A D 돌기 · Space 정지 · 1~4 작은 칸 · Shift 1~4 모드',
  // 정지 잠김 카드 글(stopcopy gateStopParts 마디를 이음 · 까닭별 · 팀장 12/03 15:54)
  ...[null, 'BODY_LINK', 'IDENTITY', 'APPROVAL_OFF', 'APPROVAL_EXPIRED', 'APPROVAL_PENDING', 'PREFLIGHT', 'NIC', 'SESSION'].map((r) => gateStopText(r))];

describe('영어 사전 키', () => {
  it('긴 줄표(U+2014) 든 키가 없다(화면 글은 「·」)', () => { expect(Object.keys(EN).filter((k) => k.includes('\u2014'))).toEqual([]); });
  it('키가 화면 코드에 있다(지금 목록 밖으로 새로 어긋난 키가 없음)', () => { expect(missing().filter((k) => !OUTSIDE.includes(k) && !COMPOSED.includes(k) && !PENDING.includes(k) && !(k in EN_MAP))).toEqual([]); });
});
