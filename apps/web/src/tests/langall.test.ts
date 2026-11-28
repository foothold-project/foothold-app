// 영어판 전체 훑기(11/29): 화면 원본의 한글 글이 사전 · 규칙으로 모두 바뀐다(이름 · 서버 값 자리만 한글로 남음)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import SAFE from './langsafe.fixture.json';
import GEN from './langgen.fixture.json';

describe('안전 글 전체(정지 · 잠금 · 조종권 · 임무 제어)', () => {
  it('사전 열쇠가 모두 영어로', () => { for (const k of SAFE.keys) expect(en(k), k).not.toBeNull(); });
  it('값 글 보기가 모두 규칙으로', () => { for (const k of SAFE.ex) expect(en(k), k).not.toBeNull(); });
  it('영어 값에 긴 줄표 없음', () => { for (const k of [...SAFE.keys, ...SAFE.ex]) expect(en(k) ?? '', k).not.toContain('—'); });
});


describe('일반 글 전체(지도 · 임무 · 설정 · 결재 · 휴지통 · 기록 · 짝 맺기 · 로그인 · 시뮬)', () => {
  it('사전 열쇠가 모두 영어로', () => { const miss = GEN.keys.filter((k) => en(k) == null); expect(miss).toEqual([]); });
  it('값 글 보기가 모두 규칙으로', () => { const miss = GEN.ex.filter((k) => en(k) == null); expect(miss).toEqual([]); });
});
