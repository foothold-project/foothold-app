// 영어 사전 키가 화면 코드에 실제로 있는지(reviewer 06:00): 화면 글이 바뀌었는데 옛 키만 남는 것을 잡는다(예: 「—」 → 「·」)
// 키는 원본의 따옴표 글 · 틀 글 조각 · JSX 글 어딘가에 그대로 들어 있어야 한다. 규칙 조각 · 서버 오류 글처럼 원본 밖에서 오는 키는 OUTSIDE 에 까닭과 함께
import { describe, expect, it } from 'vitest';
import { EN } from '../lang.en';
import { en, setLang } from '../lang';
import { floorName } from '../screens/mapbase';
import OUTSIDE from './langkeys.outside.json';   // 11/29 06:0x 지금 원본에 그대로 없는 키(틀 글로 만들어지는 aria · 규칙 문장 조각 · 옛 글 후보). 새로 늘면 실패

const SRC = import.meta.glob<string>(['../**/*.tsx', '../**/*.ts', '!../tests/**', '!../**/*.test.*', '!../lang.en.ts', '!../lang.tsx'], { eager: true, query: '?raw', import: 'default' });
const SIM = import.meta.glob<string>(['../../../../mobile/sim/terrain/index.js'], { eager: true, query: '?raw', import: 'default' });   // 지형 검사 글(화면에 그대로 나감)
const ALL = [...Object.values(SRC), ...Object.values(SIM)].join('\n');

/** 그대로 있거나, 화면이 이어 붙여 만드는 글이면 조각(「 · 」 · 문장 · 괄호 앞뒤)이 모두 원본에 있음 */
const found = (k: string) => ALL.includes(k) || k.split(/ · |(?<=[.?]) |(?=\()|(?<=\))/).map((x) => x.trim()).filter(Boolean).every((x) => ALL.includes(x));
export const missing = () => Object.keys(EN).filter((k) => !found(k));

/** 화면이 조각을 이어 만드는 글(단축키 줄 = robotu4 hintText 가 title 로 이음) */
/** 다른 가지에서 들어올 화면 글(W2 D11 조종권 · feature/web-lease-d11-1129). 그 가지가 합쳐지면 이 목록을 비운다 */
const PENDING = ['현장 · 층 추가', '스캔 전에 먼저 등록합니다', '추가할 것', '새 현장', '현장 이름', '층 이름', '층 번호', '예: 큰 공장', '지하 1층 = -1. 등록하면 그 층을 골라 「지도 스캔」 으로 지도를 만듭니다.', '추가하는 중…', '지도 스캔은 담당 실기 로봇이 있어야 합니다. 지도 파일은 「파일 올리기」 로 올립니다.', '현장과 층을 먼저 등록한 뒤 로봇으로 걸으며 스캔합니다.', '이 층은 아직 스캔하지 않았습니다. 로봇으로 걸으며 지도를 만듭니다.', '겹', '지형', '다시 실행', '원본으로', '격자 맞춤', '되돌리기 (Ctrl+Z)', '다시 실행 (Ctrl+Shift+Z)', '원본으로 되돌리기', '꼭짓점 끌기', 
  '조종권 회수', '돌려주기', '담당자가 조종권을 되찾았습니다. 보는 중입니다.', '담당 로봇이 아니라 조종권을 요청해야 합니다. [조종권 요청]을 누르세요.',
  '내 담당 로봇이라 요청 없이 조종할 수 있습니다.', '이 요청을 허가할 사람이 아닙니다. 로봇 담당자나 총괄이 답합니다.', '허가할 담당자 · 총괄이 접속해 있지 않아 요청을 보낼 수 없습니다. 잠시 뒤 다시 누르세요.',
  '회수하지 못했습니다. 지금 조종권 상태를 확인한 뒤 다시 누르세요.', '총괄만 조종권을 회수하거나 돌려줄 수 있습니다.', '이 로봇의 담당자가 아닙니다.'];
const COMPOSED = ['↑↓←→ 이동 · A D 돌기 · Space 정지 · 1~4 화면 · Shift 1~4 모드', '↑↓←→ 이동 · A D 회전 · 1 카메라 · 2 지도 · 3 라이다 · 4 깊이 · Shift 1~4 모드'];

describe('영어 사전 키', () => {
  it('「—」 든 키가 없다(화면 글은 「·」)', () => { expect(Object.keys(EN).filter((k) => k.includes('—'))).toEqual([]); });
  it('키가 화면 코드에 있다(지금 목록 밖으로 새로 어긋난 키가 없음)', () => { expect(missing().filter((k) => !OUTSIDE.includes(k) && !COMPOSED.includes(k) && !PENDING.includes(k))).toEqual([]); });
});

// 미리보기 영어 훑기(11/29 08:06 표): 화면이 붙이는 글은 영어로, 서버가 준 이름은 그대로
describe('영어 훑기 11/29 자리', () => {
  it('지도 보이기 칸 · 관리 올리기 안내', () => {
    expect(en('지나온 경로')).toBe('Travelled path');
    expect(en('.png · .pgm + .yaml · 3D 지도 .pcd · .ply (총괄)')).toBe('.png · .pgm + .yaml · 3D map .pcd · .ply (Admin)');
  });
  it('설정 범위 줄 단위(초 · 라디안/초 · 일)', () => {
    expect(en('5~30 초')).toBe('5~30 s');
    expect(en('0~30 초')).toBe('0~30 s');
    expect(en('0~1.2 라디안/초')).toBe('0~1.2 rad/s');
    expect(en('0.1~1 라디안/초')).toBe('0.1~1 rad/s');
    expect(en('0~2.5 라디안/초')).toBe('0~2.5 rad/s');
    expect(en('1~365 일')).toBe('1~365 days');
  });
  it('서버 층 이름에 「floors」 를 붙이지 않는다 · 화면이 붙이는 층 수 · 건물 층 목록은 영어', () => {
    expect(en('배관 층')).toBeNull();
    expect(en('2 층')).toBe('2 floors');
    expect(en('본동 층 목록')).toBe('본동 floors');
  });
  it('할 일 목록 aria 의 임무 이름도 보이는 글과 같은 규칙(「· 초안」 → 「· draft」)', () => {
    expect(en('큰 공장 짧은 한 바퀴 · 초안 할 일')).toBe('큰 공장 짧은 한 바퀴 · draft tasks');
    expect(en('창고 순찰 할 일')).toBe('창고 순찰 tasks');
  });
});

// 층 이름(11/29 08:25 lead 결정): 서버가 준 이름(floor.name)은 번역하지 않는다. 화면이 스스로 만드는 기본 층 이름만 영어로
describe('층 이름 · 서버 이름 그대로 · 화면 기본 이름만 영어', () => {
  it('서버 층 이름 「1층」 「2층」 · 이은 글도 사전이 바꾸지 않는다', () => {
    expect(en('1층')).toBeNull();
    expect(en('2층')).toBeNull();
    expect(en('1층 · 2층')).toBeNull();
  });
  it('화면 기본 이름(ROS 층 ID → 이름)은 고른 언어로', () => {
    try {
      setLang('en');
      expect(['l1', 'l2', 'f1'].map(floorName)).toEqual(['Floor 1', 'Floor 2', 'Floor 1']);
      expect(floorName('1층')).toBe('1층');   // 서버 이름은 그대로
      setLang('ko');
      expect(['l1', 'l2', 'f1'].map(floorName)).toEqual(['1층', '2층', '1층']);
    } finally { setLang('ko'); }
  });
});
