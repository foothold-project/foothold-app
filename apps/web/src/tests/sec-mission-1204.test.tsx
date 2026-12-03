// 섹션 감사 임무 묶음 고침 (FIX-LIST 2026-12-04 · fix/sec-mission-1204)
import { describe, expect, it } from 'vitest';
import { shown } from '../screens/missionsu6';

describe('다듬기 19 · MS42 일정에 추가 로봇 목록', () => {
  const a = (id: string, state: string) => ({ robot_id: id, state }) as never;
  const all = [a('k02', 'FREE'), a('k05', 'BUSY'), a('k06', 'CHARGING'), a('k07', 'OFFLINE'), a('k08', 'MAINTENANCE')];
  it('연결 끊김 · 연결 전 · 점검 로봇은 빼고 바쁜 로봇은 잠근 채 남김', () => {
    expect(shown(all).map((x: { robot_id: string }) => x.robot_id)).toEqual(['k02', 'k05', 'k06']);
  });
  it('이미 고른 로봇(로봇 탭 「임무 추가」)은 끊겨 있어도 남김', () => {
    expect(shown(all, 'k07').map((x: { robot_id: string }) => x.robot_id)).toEqual(['k02', 'k05', 'k06', 'k07']);
  });
});
