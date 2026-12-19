// 사건 문장 속 원시 코드 → 사람 말(rawcode.ts · AUDIT-APP-2330 98 줄 「기록에 LINK_DROP 노출」 · 팀장 R33)
import { describe, expect, it } from 'vitest';
import { plainCodes, rawCodes, UNKNOWN_CODE } from '../rawcode';
import { evText } from '../screens/history';

describe('원시 코드 사람 말', () => {
  it('현실 사건 모의 「통신 끊김 (LINK_DROP)」 은 괄호째 한 번만 · 코드는 따로 셈', () => {
    const m = '무너진 집 순찰 중 현실 사건 모의 · 통신 끊김 (LINK_DROP).';
    expect(plainCodes(m)).toBe('무너진 집 순찰 중 현실 사건 모의 · 통신 끊김.');
    expect(rawCodes(m)).toEqual(['LINK_DROP']);
  });
  it('사전에 있는 이유 코드는 한국어 · 없는 코드는 「알 수 없는 사건」', () => {
    expect(plainCodes("K-03의 '순찰'가 지점 2에서 실패했습니다. 이유: NAV_TIMEOUT.")).toBe("K-03의 '순찰'가 지점 2에서 실패했습니다. 이유: 목표까지 가는 시간 초과.");
    expect(plainCodes('이유: ZZZ_NEW_CODE.')).toBe(`이유: ${UNKNOWN_CODE}.`);
    expect(plainCodes('보관 실패 (ROBOT_ARCHIVE_LIMIT)')).toBe('보관 실패 (보관 로봇 수 한도)');
  });
  it('START · AME-2 · K-09 · STOP 같은 고유 명사 · 영어는 그대로', () => {
    const m = 'K-09 걷기 모드를 START 에서 AME-2 로 바꿨습니다. STOP 을 눌렀습니다.';
    expect(plainCodes(m)).toBe(m);
    expect(rawCodes(m)).toEqual([]);
  });
  it('기록 문장(evText)도 바꿈 · 서버 문장은 그대로', () => {
    const e = { message: '23:40 무너진 집 순찰 중 현실 사건 모의 · 통신 끊김 (LINK_DROP).', code: 'SIM_EVENT_INJECTED', message_code: 'SIM_EVENT_INJECTED' } as Parameters<typeof evText>[0];
    expect(evText(e, 'ko')).toBe('무너진 집 순찰 중 현실 사건 모의 · 통신 끊김.');
    expect(e.message).toContain('LINK_DROP');
  });
});
