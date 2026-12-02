// 임무 지도 시점(v3j · 팀장 12/02 04:39 승인 · M19): 로봇 뒤 2m · 로봇 시야 · 시점 알약 · 따라 볼 로봇 고르기.
// 시험(입력 → 보여야 할 것)
//  1 로봇 (10, 5) · 동쪽(yaw 0) → 카메라 (8, 5, 1.26) 에서 (10.85, 5, 0.35) 를 봄 · 북쪽(yaw π/2) → (10, 3)
//  2 로봇 시야 키: A · D = 돌기(우리 키보드 조종과 같음) · ← → = 옆 · W S ↑ ↓ = 앞뒤
//  3 로봇 시야 한 걸음: 앞 1 초 = 3.2 m · A 1 초 = 왼쪽으로 1.85 rad · → = 오른쪽(동쪽을 볼 때 남쪽)
//  4 따라 볼 로봇: 임무를 맡은 로봇이 이 층에 있으면 그 로봇 · 없으면 이 층 첫 로봇 · 이 층에 아무도 없으면 null
//  5 알약: 경로 → 뒤 2m → 로봇 시야 → 뒤 2m · 글 = 지금 보는 쪽
//  6 실시간 자리: 같은 층이면 실시간 · 다른 층 · 자리 없음이면 목록 자리 · speed > 0.05 = 걷기
//  7 첫 뒤 2m 카메라 방향(mai 04:50): 서 있으면 경로 다음 지점 쪽 · 걷는 중이면 로봇 방향 · 다음 지점 = 가장 가까운 점부터 1.5 m 넘는 첫 점
import { describe, expect, it } from 'vitest';
import { BOT_CAM, camHead, nextAim, eyeKey, eyeStep, liveBot, posOfZ, rearShot } from '../screens/missionsu6map3d';
import { CAM_LABEL, camBot, camNext } from '../screens/missionsu6';
import type { Robot } from '../fake';

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

describe('임무 지도 로봇 시점', () => {
  it('1 뒤 2m = 로봇 뒤 2 m · 1.26 m 위에서 앞 0.85 m 를 봄', () => {
    const s = rearShot({ x: 10, y: 5, yaw: 0 }, 0), p = posOfZ(s);
    near(p.x, 8); near(p.y, 5); near(p.z, BOT_CAM.up);
    near(s.tgt.x, 10.85); near(s.tgt.y, 5); near(s.tgt.z, 0.35);
    const n = posOfZ(rearShot({ x: 10, y: 5, yaw: Math.PI / 2 }, 2));
    near(n.x, 10); near(n.y, 3); near(n.z, 2 + BOT_CAM.up);
  });
  it('2 로봇 시야 키', () => {
    expect(['KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight', 'KeyW', 'ArrowUp', 'KeyS', 'ArrowDown', 'Space'].map(eyeKey)).toEqual(['tl', 'tr', 'l', 'r', 'f', 'f', 'b', 'b', null]);
  });
  it('3 로봇 시야 한 걸음', () => {
    const e = { x: 0, y: 0, yaw: 0 };
    eyeStep(e, new Set(['f'] as const), 1, BOT_CAM.walk); near(e.x, 3.2); near(e.y, 0);
    eyeStep(e, new Set(['r'] as const), 1, 1); near(e.x, 3.2); near(e.y, -1);
    eyeStep(e, new Set(['tl'] as const), 1, 1); near(e.yaw, BOT_CAM.turn);
  });
  it('4 따라 볼 로봇', () => {
    const at = (id: string, floor: string | null, x: number | null = 1) => ({ id, name: id.toUpperCase(), location: { floor_id: floor, map_version_id: null, x, y: 2, yaw: 0.5, confidence: null, updated_at: '' } }) as unknown as Robot;
    const a = at('a', 'F1'), b = at('b', 'F2'), c = at('c', 'F1'), d = at('d', 'F1', null);
    expect(camBot([a, b, c], c, 'F1')).toMatchObject({ id: 'c', name: 'C', x: 1, y: 2, yaw: 0.5, floor: 'F1' });
    expect(camBot([a, b, c], b, 'F1')?.id).toBe('a');
    expect(camBot([d, c], undefined, 'F1')?.id).toBe('c');
    expect(camBot([b, d], undefined, 'F1')).toBeNull();
  });
  it('5 알약', () => {
    expect(camNext('tilt')).toBe('rear'); expect(camNext('rear')).toBe('eye'); expect(camNext('eye')).toBe('rear');
    expect([CAM_LABEL.tilt, CAM_LABEL.rear, CAM_LABEL.eye]).toEqual(['경로', '뒤 2m', '로봇 시야']);
  });
  it('6 실시간 자리', () => {
    const base = { x: 1, y: 2, yaw: 0.5, floor: 'F1' };
    const st = (floor: string, x: number | null, speed: number) => ({ location: { floor_id: floor, map_version_id: null, x, y: 9, yaw: 1, confidence: null, updated_at: '' }, speed }) as never;
    expect(liveBot(base, st('F1', 7, 0.3), true)).toMatchObject({ x: 7, y: 9, yaw: 1, walk: true });
    expect(liveBot(base, st('F2', 7, 0), true)).toMatchObject({ x: 1, y: 2, yaw: 0.5, walk: false });
    expect(liveBot(base, st('F1', null, 0), true)).toMatchObject({ x: 1, y: 2 });
    expect(liveBot(base, st('F1', 7, 0.3), false).walk).toBe(false);
    expect(liveBot(base, null, false)).toMatchObject({ x: 1, y: 2, q: null });
  });
  it('7 첫 뒤 2m 카메라 방향', () => {
    const path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(nextAim(path, { x: 10.5, y: 0.5 })).toEqual({ x: 10, y: 10 });
    expect(nextAim(path, { x: -3, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(nextAim(path, { x: 0, y: 10.2 })).toEqual({ x: 0, y: 10 });
    expect(nextAim([], { x: 0, y: 0 })).toBeNull();
    near(camHead({ x: 0, y: 0, yaw: 0 }, { x: 0, y: 5 }), Math.PI / 2);
    near(camHead({ x: 0, y: 0, yaw: 0.3, walk: true }, { x: 0, y: 5 }), 0.3);
    near(camHead({ x: 0, y: 0, yaw: 0.3 }, null), 0.3);
  });
});
