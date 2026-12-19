// 섹션 감사 임무 묶음 고침 (FIX-LIST 2026-12-04 · fix/sec-mission-1204)
import { describe, expect, it } from 'vitest';
import { shown } from '../screens/missionsu6';

describe('다듬기 19 · MS42 일정에 추가 로봇 목록', () => {
  const a = (id: string, state: string) => ({ robot_id: id, state }) as never;
  const all = [a('k02', 'FREE'), a('k05', 'BUSY'), a('k06', 'CHARGING'), a('k07', 'OFFLINE'), a('k14', 'OFFLINE'), a('k08', 'MAINTENANCE')];
  // k07 = 붙어 있다가 끊김(관제 「끊김」) · k14 = 한 번도 안 붙은 연결 전
  const robots = [{ id: 'k07', online: false, status: 'IDLE' }, { id: 'k14', online: false, status: null }] as never;
  const ids = (xs: { robot_id: string }[]) => xs.map((x) => x.robot_id);
  it('연결 끊긴 로봇은 빼고 연결 전 · 바쁨 · 점검은 남김(바쁨 · 점검은 잠근 채)', () => {
    expect(ids(shown(all, robots))).toEqual(['k02', 'k06', 'k05', 'k08', 'k14']);   // 비었음 · 충전 → 바쁨 · 점검 → 연결 전(MISSIONTAB-0608)
  });
  it('이미 고른 로봇(로봇 탭 「임무 추가」)은 끊겨 있어도 남김', () => {
    expect(ids(shown(all, robots, 'k07'))).toContain('k07');
  });
});

import { plainName } from '../screens/missionkinds';
describe('다듬기 23 · MS56 임무 이름의 걷기 모드 내부 표기', () => {
  it('「모드 ame2」 · 「모드 start」 를 화면 이름으로', () => {
    expect(plainName('v3 모드 ame2 · 대기 · 사진 · 모드 start · 2e670d')).toBe('모드 AME-2 · 대기 · 사진 · 모드 START');
    expect(plainName('v3 확인 · 모드 ame2 · ece8c4')).toBe('확인 · 모드 AME-2');
    expect(plainName('모드 sport')).toBe('모드 Sports');
  });
});

import editSrc from '../screens/missionsu6edit.tsx?raw';
describe('다듬기 24 · MS36 목록 보기 필수 안내 가운데', () => {
  it('「지도에서 우클릭해 지점을 …」 줄은 가운데 정렬(22:30 공통 지적 · 안내 글은 위 · 아래 가운데)', () => {
    const line = editSrc.split('\n').find((l) => l.includes('id="plan-waypoints-required"'))!;
    expect(line).toContain("textAlign: 'center'");
  });
});

import mainSrc from '../screens/missionsu6.tsx?raw';
import planSrc from '../screens/missionsu6plan.tsx?raw';
describe('다듬기 25 · MS55 · MS2 두 모의 실행 진입 이름', () => {
  it('메인 = 하루 재생 「하루 모의 실행」 · 편집 = 단일 물리 예행 「이 임무 모의 실행」', () => {
    expect(mainSrc).toContain('data-day-rehearse-open><Ic d={IC.play} />하루 모의 실행');
    expect(planSrc).toContain('data-plan-rehearse');
    expect(planSrc).toContain("saveFirst ? '저장하고 모의 실행' : '이 임무 모의 실행'");   // img7(12/06): 저장 전이면 저장하고 바로 모의 실행
    expect(planSrc).not.toContain('모의 실행 돌리기');
  });
});

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { rt } from '../rt';
import { RouteRecovery } from '../screens/missionrun';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
describe('경로 복구 칸 조종권 유지 (격리 12/04: 보고서에서 잡은 조종권이 15 s 뒤 lease_expired)', () => {
  it('watch 칸은 rt.keep 으로 잡아 0 심장 박동을 보내고, 닫으면 놓는다', () => {
    const off = vi.fn(), keep = vi.spyOn(rt, 'keep').mockReturnValue(off);
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    act(() => root.render(<RouteRecovery robotId="r1" runId="x" step={3} watch />));
    expect(keep).toHaveBeenCalledWith('r1');
    act(() => root.unmount()); box.remove();
    expect(off).toHaveBeenCalled();
    keep.mockRestore();
  });
});

import reportSrc from '../screens/missionreport.tsx?raw';
describe('납품 14 · MS53 예행 · 실제 짝: 06:00 전 실행은 전날 근무 날 예행에서 찾음', () => {
  it('보고서는 실행 날과 그 전날의 예행 보고서 · 일정을 함께 읽는다', () => {
    expect(reportSrc).toContain("const days = [day, localDay(Date.parse(r!.started_at) - 864e5)]");
    expect(reportSrc).toContain('findReports(d, (q) => api.missionReports(q, cancel))');
  });
});
