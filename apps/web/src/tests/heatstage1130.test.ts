// W67 관절 온도 단계 한 곳(팀장 11/30 12:54 · 12:58): 60 주의 노랑 · 70 위험 빨강 · 70 넘고 엎드림 = 보호 동작(가정 · 서버 신호 없음).
// 넘은 관절은 모두 · 묶음 글 하나(heatGroup)를 칩 · 경고 카드 · 관제 타일 · 최근 경고 · 전체 조종 카드 · 폰 띠가 같이 쓴다
import { describe, expect, it } from 'vitest';
import { HEAT_SAY, HEAT_WORD, REST_SHORT, heatGroup, heatGuard, heatRed, heatStage, hotOver, tempLevel } from '../proto/u5';
import { en } from '../lang';
import u5src from '../proto/u5.tsx?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';
import driveSrc from '../drive.tsx?raw';

/** 12:52:43 실측(app-lx 12:58): 뒤 오른 고관절 79 · 뒤 왼 고관절 78 · 나머지 33~41 · 자세 LYING (JOINTS 순서 FR · FL · RR · RL × hip · thigh · calf) */
export const REAL_1252 = [33, 35, 36, 34, 37, 38, 79, 40, 41, 78, 39, 36];

describe('W67 관절 온도 단계', () => {
  it('59 · 60 · 69 · 70 · 79 °C 와 보호 동작마다 단계 · 색 · 글', () => {
    expect([59, 60, 69, 70, 79].map((t) => heatStage(t))).toEqual([null, 'warn', 'warn', 'crit', 'crit']);
    expect([59, 60, 69, 70, 79].map((t) => tempLevel(t))).toEqual([null, 'warn', 'warn', 'crit', 'crit']);
    expect([heatStage(69, true), heatStage(70, true), heatStage(79, true)]).toEqual(['warn', 'guard', 'guard']);   // 엎드림만으로는 보호 동작 아님(70 미만)
    expect([heatGuard(79, false), heatGuard(79, true), heatGuard(null, true)]).toEqual([false, true, false]);
    expect([heatRed('warn'), heatRed('crit'), heatRed('guard'), heatRed(null)]).toEqual([false, true, true, false]);
    expect(HEAT_WORD).toEqual({ warn: '주의', crit: '위험', guard: '과열로 멈춤', rest: '식히는 중' });
    expect(HEAT_SAY.crit).toBe('곧 보호 동작으로 주저앉습니다 · 앉혀서 식히세요');
    expect(HEAT_SAY.guard).toBe('과열로 멈춤 · 50 도 아래까지 세우지 마세요');
  });

  it('고정 시뮬 스스로 식히는 쉼 (sim_heat_rest · Codex VERIFY-AME2-C 막음 2): 72 °C 엎드림은 과열로 멈춤이 아니라 임무 중 식히는 중', () => {
    expect([heatStage(72.17, true, true), heatStage(68.99, true, true), heatStage(72.98, true), heatStage(null, true, true)]).toEqual(['rest', 'rest', 'guard', null]);
    expect(heatRed('rest')).toBe(false);
    expect(HEAT_SAY.rest).toBe('임무 중 · 잠깐 식히는 중 · 60 °C 아래에서 다시 걷습니다');
    expect(en('임무 중 · 잠깐 식히는 중 · 60 °C 아래에서 다시 걷습니다')).toBe('On mission · cooling down briefly · walks again below 60 °C');
    expect(en('식히는 중 · 뒤 오른 고관절 72 °C')).toMatch(/^Cooling down · .+ 72 °C$/);
    expect(u4src).toContain('heatStage(hotJ, lying, rest)');
    expect(driveSrc).toContain("sim_heat_rest === true");
  });

  it('관제 칸에도 60 °C 안내 (VERIFY-AME2-C2 막음 2): 머리표는 짧은 글 · 마우스를 올리면 긴 글 · 최근 경고 덧말은 긴 글', () => {
    expect(REST_SHORT).toBe('식히는 중 · 60 °C 아래에서 다시 걸음');
    expect(en(REST_SHORT)).toBe('Cooling · walks again below 60 °C');
    expect(u5src).toContain("byTemp && hs === 'rest' ? REST_SHORT");
    expect(u5src).toContain("say: hs === 'rest' ? `${HEAT_SAY.rest} · ${why}` : null");
    expect(u5src.match(/data-warn-flag data-demo-event=\{f\.incident\?\.id\} title=\{f\.say \?\? undefined\}/g)?.length).toBe(2);   // 두 테마 칸
    expect(u5src).toContain('const sub = joint ? (f.say ? HEAT_SAY.rest : f.why)');
  });

  it('넘은 관절 묶음: 12:52 실측 뒤 두 고관절 = 「뒤 고관절 두 곳 79 · 78 °C」 · 한 곳 · 다른 부위', () => {
    const hots = hotOver(REAL_1252);
    expect(hots.map((h) => h.j)).toEqual(['RR_hip_joint', 'RL_hip_joint']);
    expect(heatGroup(hots)).toEqual({ name: '뒤 고관절 두 곳', vals: '79 · 78 °C', line: '뒤 고관절 두 곳 79 · 78 °C' });
    expect(heatGroup(hotOver(REAL_1252.map((v, i) => (i === 9 ? 40 : v))))!.line).toBe('뒤 오른 고관절 79 °C');
    const mix = REAL_1252.map((v, i) => (i === 2 ? 64 : v));   // 앞 오른 종아리 64 더함
    expect(heatGroup(hotOver(mix))!.line).toBe('관절 세 곳 · 가장 높음 79 °C');
    expect(heatGroup(hotOver(REAL_1252.map((v, i) => (i === 0 ? 61 : i === 9 ? 40 : v))))!.line).toBe('오른 고관절 두 곳 79 · 61 °C');   // 앞 · 뒤 오른쪽
    expect(heatGroup([])).toBeNull();
    expect(hotOver(REAL_1252.map(() => 59))).toEqual([]);
  });

  it('영어판: 묶음 · 단계 글', () => {
    expect(en('뒤 고관절 두 곳 79 · 78 °C')).toBe('2 rear hips 79 · 78 °C');
    expect(en('관절 세 곳 · 가장 높음 79 °C')).toBe('3 joints highest 79 °C');
    // GATE bd265a1e X01: 칩 · 카드는 이름 몫 · 온도 몫을 따로 그림
    expect(en('관절 세 곳')).toBe('3 joints'); expect(en('관절 네 곳')).toBe('4 joints'); expect(en('뒤 고관절 두 곳')).toBe('2 rear hips');
    expect(en('가장 높음 68 °C')).toBe('highest 68 °C'); expect(en('가장 높음 72 °C')).toBe('highest 72 °C');
    expect(en('휴지통 확인')).toBe('Confirm move to trash');
    expect(en('과열로 멈춤 · 50 도 아래까지 세우지 마세요')).toBe('Overheat stop · do not stand it up until below 50 °C');
    expect(en('뒤 오른 고관절 79 °C · 과열로 멈춤')).toBe('Rear-right hip 79 °C · Overheat stop');
  });

  it('네 화면이 같은 함수: 로봇 탭 · 관제 타일 · 폰 띠 모두 heatStage · heatGroup · 옛 「걷기는 계속」 없음', () => {
    for (const src of [u5src, u4src, driveSrc]) { expect(src).toMatch(/heatStage\(/); expect(src).toMatch(/heatGroup\(/); expect(src).not.toMatch(/걷기는 계속/); }
    expect(u5src).not.toContain('로봇은 스스로 멈추지 않습니다');
  });
});
