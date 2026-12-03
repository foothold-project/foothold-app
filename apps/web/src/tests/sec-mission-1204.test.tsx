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
    expect(ids(shown(all, robots))).toEqual(['k02', 'k05', 'k06', 'k14', 'k08']);
  });
  it('이미 고른 로봇(로봇 탭 「임무 추가」)은 끊겨 있어도 남김', () => {
    expect(ids(shown(all, robots, 'k07'))).toContain('k07');
  });
});
