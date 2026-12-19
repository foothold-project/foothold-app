// 지도 탭 큰 칸 첫 모습 카메라 표(팀장 12/06 05:15 · 05:25): 큰 공장 세 층 = persp 그림 카메라, 공동구 · 경기장 · 해외 = 지금 첫 그림(pick) 카메라
import { describe, expect, it } from 'vitest';
import { PERSP_CAM, perspFov } from '../screens/u7/renders';

const deg = (r: number) => (r * 180) / Math.PI;

describe('지도 탭 큰 칸 첫 그림 카메라', () => {
  it('렌더 판 여덟 개 + 시뮬레이션 경기장 · 무너진 집이 다 있고, 큰 공장 세 층만 persp 그림', () => {
    expect(Object.keys(PERSP_CAM)).toHaveLength(10);
    expect(PERSP_CAM['df8e693a-4d0c-4785-971b-255bff095890']).toEqual(PERSP_CAM['8ed1507c-2d0e-4416-aefa-24e71b54e1ba']);   // 시뮬 경기장 = 현장 경기장 그림 · 카메라 그대로(maps3d-0602)
    expect(Object.values(PERSP_CAM).filter((c) => c.pane === 'persp').map((c) => c.w)).toEqual([3168, 3168, 3168]);
    expect(PERSP_CAM['d0ec24f0-a2b9-4ba5-80e2-ce557196e03a'].pane).toBe('persp');
    for (const id of ['58ad2e43-6a62-4449-af9c-676b767187b4', 'b858eb1d-0cb3-4f4e-a1de-cea57619623f', '8ed1507c-2d0e-4416-aefa-24e71b54e1ba', '55e66681-0546-458a-be30-cfad94e22d8c', '27121fa2-55f6-4504-be23-c2250b2ff95c'])
      expect(PERSP_CAM[id].pane).toBe('pick');
  });
  it('큰 공장 카메라 = 렌더 ISO_ROT(숙임 53° · 북에서 12° 동쪽)', () => {
    for (const id of ['d0ec24f0-a2b9-4ba5-80e2-ce557196e03a', '94ef1c76-5cce-48d7-991d-33d7367a7f3d', '01ca8af2-90ce-4486-b8de-4fee1c60b511']) {
      const { pos, at } = PERSP_CAM[id], d = at.map((v, i) => v - pos[i]), h = Math.hypot(d[0], d[1]);
      expect(deg(Math.atan2(-d[2], h))).toBeCloseTo(90 - 53, 0);   // ISO_ROT x 0.925 rad = 53° 에서 아래로 37°
      expect(deg(Math.atan2(d[0], d[1]))).toBeCloseTo(12, 0);
    }
  });
  it('세로 화각: 그림을 칸 가득(cover) · 정사각 칸이면 persp 그림 세로가 칸 세로', () => {
    const p = PERSP_CAM['d0ec24f0-a2b9-4ba5-80e2-ce557196e03a'], half = Math.tan((p.hfov * Math.PI) / 360);
    expect(perspFov(p, 1)).toBeCloseTo(deg(2 * Math.atan(half / (3168 / 1344))), 6);   // 정사각 칸: 그림 좌우가 잘리고 세로가 꼭 맞음(12/03 화면)
    expect(perspFov(p, 4)).toBeCloseTo(deg(2 * Math.atan(half / 4)), 6);   // 아주 넓은 칸: 그림 가로 = 칸 가로
    const k = PERSP_CAM['8ed1507c-2d0e-4416-aefa-24e71b54e1ba'];
    expect(perspFov(k, 1356 / 1344)).toBeCloseTo(32, 1);   // 렌더 site 시점 세로 32°
  });
});
