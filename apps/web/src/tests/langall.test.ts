// 영어판 전체 훑기(11/29): 하위 훑기가 원본에서 펼친 완성 글(이름 · 서버 값은 라틴 글자로 바꿔 둠)이 사전 · 규칙으로 한글 없이 영어로 바뀐다
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import SAFE from './langsafe.fixture.json';
import GEN from './langgen.fixture.json';
import TWO from './lang2.fixture.json';

/** 영어로 못 바뀌거나 한글이 한 자라도 남는 글 */
const left = (l: string[]) => l.map((k) => [k, en(k)] as const).filter(([, v]) => v == null || /[가-힣]/.test(v));

describe('안전 글 전체(정지 · 잠금 · 조종권 · 임무 제어)', () => {
  it('사전 열쇠 · 값 글 보기가 결과 한글 0 자', () => { expect(left([...SAFE.keys, ...SAFE.ex])).toEqual([]); });
  it('영어 값에 긴 줄표 없음', () => { for (const k of [...SAFE.keys, ...SAFE.ex]) expect(en(k) ?? '', k).not.toContain('—'); });
});

describe('일반 글 전체(지도 · 임무 · 설정 · 결재 · 휴지통 · 기록 · 짝 맺기 · 로그인 · 시뮬)', () => {
  it('사전 열쇠 · 값 글 보기가 결과 한글 0 자', () => { expect(left([...GEN.keys, ...GEN.ex])).toEqual([]); });
});

describe('2 차 훑기(앞서야 하는 규칙 · 틀 글 꼬리)', () => {
  it('열쇠 · 보기 글이 결과 한글 0 자', () => { expect(left([...TWO.keys, ...TWO.ex])).toEqual([]); });
});
