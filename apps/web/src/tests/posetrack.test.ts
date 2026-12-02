// 12/03 팀장 04:20 「끊김이 없게」: 조종 화면 위치 외삽(posetrack). 새 표본마다 속도 · 틀마다 앞을 짐작(EXTRAP_MAX_MS 까지) · 멈춘 표본이면 속도 0
import { describe, expect, it } from 'vitest';
import { EXTRAP_MAX_MS, PoseTrack } from '../screens/u4/posetrack';

describe('PoseTrack', () => {
  it('1 m/s 로 가다 표본이 끊겨도 마지막 속도로 이어 그림 · EXTRAP_MAX_MS 에서 멈춤', () => {
    const t = new PoseTrack();
    t.push({ x: 0, y: 0, yaw: 0 }, 'a', 1000); t.push({ x: 0.1, y: 0, yaw: 0 }, 'b', 1100);
    expect(t.at(1100)!.x).toBeCloseTo(0.1); expect(t.at(1400)!.x).toBeCloseTo(0.4);   // 0.3 s 빈 사이도 움직임
    expect(t.at(1100 + EXTRAP_MAX_MS + 900)!.x).toBeCloseTo(0.1 + EXTRAP_MAX_MS / 1000);   // 상한 뒤로는 더 가지 않음
    expect(t.age(1600)).toBe(500);
  });
  it('같은 표본(다시 그리기)은 무시 · 새 표본이 같은 자리면 멈춤(속도 0) · 위치 없음이면 비움', () => {
    const t = new PoseTrack();
    t.push({ x: 0, y: 0, yaw: 0 }, 'a', 0); t.push({ x: 0.1, y: 0, yaw: 0.1 }, 'b', 100);
    t.push({ x: 0.1, y: 0, yaw: 0.1 }, 'b', 300);   // 같은 key: 무시
    expect(t.at(200)!.x).toBeCloseTo(0.2); expect(t.at(200)!.yaw).toBeCloseTo(0.2);
    t.push({ x: 0.1, y: 0, yaw: 0.1 }, 'c', 200);   // 새 표본 · 같은 자리 = 멈춤
    expect(t.at(500)!.x).toBeCloseTo(0.1);
    t.push(null, null); expect(t.at(600)).toBeNull();
  });
  it('표본 사이가 너무 길거나(1.5 s) 순간 이동(3 m 넘게)이면 그 속도를 믿지 않음', () => {
    const t = new PoseTrack();
    t.push({ x: 0, y: 0, yaw: 0 }, 'a', 0); t.push({ x: 1, y: 0, yaw: 0 }, 'b', 2000);
    expect(t.at(2300)!.x).toBeCloseTo(1);
    t.push({ x: 9, y: 0, yaw: 0 }, 'c', 2100);
    expect(t.at(2400)!.x).toBeCloseTo(9);
  });
});
