// W44 실서버 live-0953 고칠 것: 1 지도 이름표 겹침 · 4 조종권 까닭 글 · 2 데모 빈칸 글 (3 일어서기 하나는 robotu4pose · drive 시험)
// W44 (실서버 live-0953 control_map_1920_dark_ko): 관제 지도 보기 3D 이름표끼리 가리지 않음 (SCREEN-SPEC R06 「서로 가리지 않는다」).
// 그때 K-02 이름표가 K-06 이름표 밑에 깔려 「K-02 임…」 으로 잘림. 이름표 칸 높이에 지난 틀 줄기까지 들어가 LIFT_MAX 에 걸린 채 겹쳐 남았음.
import { describe, expect, it } from 'vitest';
import { LIFT_MAX, placeTags } from '../proto/u5map';

const STEM = 16;
const box = (L: { x: number; y: number; hw: number; bh: number; lift: number; dx: number }) =>
  ({ l: L.x + L.dx - L.hw, r: L.x + L.dx + L.hw, t: L.y - STEM - L.lift - L.bh, b: L.y - STEM - L.lift });
const overlap = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
const noOverlap = (out: Parameters<typeof box>[0][]) => {
  const bs = out.map(box);
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(overlap(bs[i], bs[j]), `${i}·${j}`).toBe(false);
};

describe('지도 보기 이름표 자리 (placeTags)', () => {
  it('실서버 꼴: K-02(긴 이름표)와 K-06 이 거의 같은 높이 · 가로로 겹침 → 겹침 0', () => {
    // live-0953 1920 칸 기준 대략: K-02 가운데 x 690 · K-06 x 740, 둘 다 y 약 520, 이름표 높이 26
    const out = placeTags([{ id: 'K-02', x: 690, y: 522, hw: 100, bh: 26 }, { id: 'K-06', x: 740, y: 516, hw: 45, bh: 26 }], 1470);
    noOverlap(out);
    for (const L of out) expect(L.lift).toBeLessThanOrEqual(LIFT_MAX);
  });
  it('위로 LIFT_MAX 까지 밀어도 닿는 무리(셋이 한 점) → 옆으로 비켜 겹침 0 · 화면 안', () => {
    const W = 1470, out = placeTags([0, 1, 2, 3].map((i) => ({ id: `K-0${i}`, x: 700, y: 500 + i, hw: 70, bh: 26 })), W);
    noOverlap(out);
    for (const L of out) { const b = box(L); expect(b.l).toBeGreaterThanOrEqual(10); expect(b.r).toBeLessThanOrEqual(W - 10); expect(L.lift).toBeLessThanOrEqual(LIFT_MAX); }
  });
  it('고른 로봇은 먼저 놓여 제자리(lift 0 · dx 0) · 겹치지 않으면 아무도 움직이지 않음', () => {
    const out = placeTags([{ id: 'a', x: 700, y: 520, hw: 60, bh: 26 }, { id: 'b', x: 720, y: 515, hw: 60, bh: 26, sel: true }], 1470);
    const b = out.find((L) => L.id === 'b')!;
    expect([b.lift, b.dx]).toEqual([0, 0]);
    noOverlap(out);
    const far = placeTags([{ id: 'a', x: 200, y: 520, hw: 60, bh: 26 }, { id: 'b', x: 900, y: 300, hw: 60, bh: 26 }], 1470);
    expect(far.map((L) => [L.lift, L.dx])).toEqual([[0, 0], [0, 0]]);
  });
});

describe('W44 글 · 영어 사전 (한글 0)', () => {
  it('조종권 까닭은 「조종하려면 …」 · 데모 빈칸은 「시뮬」 없이 · 영어 값에 한글 0', async () => {
    const { LEASE_NEXT } = await import('../rt');
    const { DEMO_CAM_NONE, DEMO_NO_MEDIA } = await import('../drivemedia');
    const { EN } = await import('../lang.en');
    expect(LEASE_NEXT).toEqual({ request: '조종하려면 조종권 요청을 누르세요', recall: '조종하려면 조종권 회수를 누르세요' });
    expect(`${DEMO_CAM_NONE} ${DEMO_NO_MEDIA}`).not.toContain('시뮬');
    for (const k of [LEASE_NEXT.request!, LEASE_NEXT.recall!, DEMO_CAM_NONE, DEMO_NO_MEDIA]) { expect(EN[k], k).toBeTruthy(); expect(EN[k]).not.toMatch(/[가-힣]/); }
    expect(Object.keys(EN).some((k) => k.startsWith('옆 조종권'))).toBe(false);
  });
});
