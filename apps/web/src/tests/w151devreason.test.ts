// 서버 · 에이전트 까닭 글의 개발자 말(W151 · 화면 규칙 C2): GLIM · Point-LIO · 3DGS · GPU 가 든 까닭은 plainReason 길로 사람 말 한 줄(「지도 다듬기 응답 없음 · 다시 시도」 꼴).
// 개발자 말이 없는 한국어 까닭은 그대로 · GLIM 최종 저장 꼴은 앞서 정한 「지도 일부만 저장됨」 줄 그대로.
import { describe, expect, it } from 'vitest';
import type { MappingPostJob } from '../../../contracts/ts';
import { NOT_STARTED, PARTIAL_SAVE_LINE, devPlain, notStartedLine, plainReason, postFail } from '../screens/mapmake';
import type { MappingProgress } from '../../../contracts/ts';

describe('까닭 글의 개발자 말 → 사람 말 한 줄(W151)', () => {
  it('GLIM 응답 없음 → 지도 다듬기 응답 없음 · 다시 시도', () => {
    expect(plainReason('GLIM 이 응답하지 않습니다')).toBe('지도 다듬기 응답 없음 · 다시 시도');
    expect(plainReason('GLIM timeout')).toBe('지도 다듬기 응답 없음 · 다시 시도');
  });
  it('Point-LIO · 3DGS · GPU 도 같은 꼴(응답 말이 없으면 「문제」)', () => {
    expect(plainReason('Point-LIO 가 멈췄습니다')).toBe('실시간 지도 문제 · 다시 시도');
    expect(plainReason('3DGS 학습 실패')).toBe('실사 표면 문제 · 다시 시도');
    expect(plainReason('GPU 메모리 부족')).toBe('지도 다듬기 문제 · 다시 시도');
  });
  it('개발자 말 없는 글 · GLIM 최종 저장 꼴은 앞 규칙 그대로', () => {
    expect(plainReason('로봇이 응답하지 않습니다')).toBe('로봇이 응답하지 않습니다');
    expect(plainReason('GLIM 최종 저장을 확인하지 못해 받은 범위만 저장합니다')).toBe(PARTIAL_SAVE_LINE);
  });
  it('후처리 실패 한 줄에 개발자 말 까닭은 붙이지 않음', () => {
    const j = { state: 'FAILED', reason: 'GLIM 이 응답하지 않습니다', received_bytes: 0 } as unknown as MappingPostJob;
    expect(postFail(j)).toBe('지도를 다듬지 못했습니다.');
  });
  it('시작 안 됨 섬 · 받지 않은 자료 까닭: 개발자 말만 바꾸고 나머지는 그대로(괄호 · 밑줄 글도 그대로)', () => {
    expect(notStartedLine({ reason: 'Point-LIO 가 시작되지 않았습니다' } as MappingProgress)).toBe(`${NOT_STARTED} · 실시간 지도 문제 · 다시 시도`);
    expect(notStartedLine({ reason: '자세 잠김 (SCAN_LATCHED)' } as MappingProgress)).toBe(`${NOT_STARTED} · 자세 잠김 (SCAN_LATCHED)`);
    expect(devPlain('GLIM 응답 없음')).toBe('지도 다듬기 응답 없음 · 다시 시도');
    expect(devPlain('칸 수가 맞지 않습니다')).toBe('칸 수가 맞지 않습니다');
  });
});
