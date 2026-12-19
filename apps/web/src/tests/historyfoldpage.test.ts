// 기록 목록 한 쪽 묶기(팀장 22:30 그림 242 「한 쪽에 한 줄」): 묶어도 앞 rows 줄은 채우고, 다음 쪽 시작 = 쓴 원래 사건 수
import { describe, expect, it } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { foldPage } from '../screens/historyu8';

const at = '2026-12-03T12:00:00Z';
const e = (id: string, code: string, user = 'u1'): Ev => ({ id, at, code, message: id, severity: 'INFO', category: 'ACCOUNT', user_id: user } as unknown as Ev);

describe('foldPage', () => {
  it('로그인 다섯 건 + 다른 사건 다섯 건 → 로그인 한 줄(외 4 건)과 다른 사건으로 줄을 채움', () => {
    const list = [e('l1', 'LOGIN'), e('a1', 'RUN_STARTED'), e('l2', 'LOGIN'), e('l3', 'LOGIN'), e('a2', 'RUN_STARTED'), e('l4', 'LOGIN'), e('l5', 'LOGIN'), e('a3', 'X'), e('a4', 'X'), e('a5', 'X')];
    const r = foldPage(list, 4);
    expect(r.list.map((x) => x.id)).toEqual(['l1', 'a1', 'a2', 'a3']);
    expect(r.more.get('l1')).toBe(4);
    expect(r.used).toBe(8);   // a4 부터 다음 쪽
  });
  it('묶을 것이 없으면 rows 줄 · used = rows', () => {
    const r = foldPage(Array.from({ length: 10 }, (_, i) => e(`x${i}`, 'X')), 6);
    expect(r.list).toHaveLength(6); expect(r.used).toBe(6);
  });
});

import { stopLabel } from '../screens/missionreport';
describe('stopLabel (팀장 22:30 그림 264)', () => {
  it('시드 내부 이름 → 지점 번호 · 할 일', () => {
    expect(stopLabel('v3 모드 start · 88f8e2', 1)).toBe('지점 1 · 걷기 모드 START 로 바꿈');
    expect(stopLabel('v3 지나가기 (할 일 없음)', 2)).toBe('지점 2 · 지나가기');
    expect(stopLabel('v3 모드 ame2 · 대기 · 사진 · 모드 start · 2e670d', 4)).toBe('지점 4 · 걷기 모드 AME-2 로 바꿈 · 대기 · 사진 · 걷기 모드 START 로 바꿈');
    expect(stopLabel('v3 사진 · bf5c37', 6)).toBe('지점 6 · 사진');
    expect(stopLabel('K-01 정비동 동쪽', 3)).toBe('지점 3 · K-01 정비동 동쪽');
    expect(stopLabel(null, 5)).toBe('지점 5');
    expect(stopLabel('v3 사진 · 가스 normal · 0ed08d', 3)).toBe('지점 3 · 사진 · 가스 측정');   // 다듬기 35 · H7 (K-05 실제 보고서)
    expect(stopLabel('v3 가스 wastewater · 1a2b3c', 1)).toBe('지점 1 · 폐수 가스 측정');
    expect(stopLabel('v3 모드 ame2 · 가스 underground · 기록 lidar · 4d5e6f', 2)).toBe('지점 2 · 걷기 모드 AME-2 로 바꿈 · 지하 가스 측정 · 라이다 기록');
    expect(stopLabel('v3 기록 battery · 가스 loading · 777777', 4)).toBe('지점 4 · 배터리 기록 · 적재구 가스 측정');
  });
});

describe('foldPage 날짜 줄 (12/03 시안 unit5)', () => {
  const d = (id: string, day: string): Ev => ({ id, at: `2026-11-${day}T03:00:00Z`, code: 'X', message: id, severity: 'INFO', category: 'RUN' } as unknown as Ev);
  it('날짜가 줄마다 바뀌면 칸(728 px)에 드는 5 줄만 · 다음 쪽은 여섯째부터', () => {
    const r = foldPage(['10', '11', '12', '13', '14', '15', '16'].map((x) => d(`e${x}`, x)), 6, 728);
    expect(r.list).toHaveLength(5); expect(r.used).toBe(5);   // 5 × 96 + 5 × 40 = 680 ≤ 728 · 6 줄이면 816
  });
  it('같은 날이면 6 줄 그대로', () => {
    expect(foldPage(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => d(x, '10')), 6, 728).list).toHaveLength(6);
  });
});

import { rawUsed } from '../screens/historyu8';
describe('rawUsed (Codex 23:14 · 재생 가능한 클립만에서 다음 쪽 offset)', () => {
  const x = (id: string, clip: boolean) => ({ id, clip } as unknown as Ev & { clip: boolean });
  it('클립 9 건 중 3 줄만 보였으면 다음 쪽은 넷째 클립 앞부터 (옛 코드는 응답 전부 = 빠짐)', () => {
    const raw = Array.from({ length: 12 }, (_, i) => x(`e${i}`, i % 4 !== 3));   // 클립 9 · 아닌 것 3
    const kept = raw.filter((e) => (e as unknown as { clip: boolean }).clip);
    expect(kept).toHaveLength(9);
    const used = rawUsed(raw, kept, 3);
    expect(used).toBe(raw.indexOf(kept[3]));
    expect(used).toBeLessThan(raw.length);
    expect(raw.slice(used).filter((e) => kept.includes(e))).toHaveLength(6);   // 4~9 번째 클립이 다음 쪽에 남음
  });
  it('다 썼으면 응답 전부', () => { const raw = [x('a', true)]; expect(rawUsed(raw, raw, 1)).toBe(1); });
});
describe('rawUsed · 증거 history-page-proof 그대로 (9 건 모두 클립 · 3 줄)', () => {
  it('다음 쪽 offset 은 3 (옛 코드 9)', () => {
    const raw = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}` } as unknown as Ev));
    expect(rawUsed(raw, raw, 3)).toBe(3);
  });
});
