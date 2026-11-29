import { afterEach, describe, expect, it } from 'vitest';
import { setStage, spx, stageGrow, stageRect, sx, sy, vh, vw } from '../stage';
import { pageRows } from '../screens/historyu8';
import frameCss from '../proto/frame.pv.css?raw';

describe('무대 좌표 도우미', () => {
  afterEach(() => setStage(null));
  it('무대 없음(폰 틀) = 화면 좌표 그대로', () => {
    expect([sx({ clientX: 100 }), sy({ clientY: 50 }), spx(30), vw(), vh()]).toEqual([100, 50, 30, innerWidth, innerHeight]);
  });
  it('1600 × 900 창(배율 5/6): 화면 100 px 끌기 = 무대 120 px, 창 크기 = 무대 1920 × 1080', () => {
    setStage({ s: 1600 / 1920, x: 0, y: 0, h: 1080 });
    expect(spx(100)).toBeCloseTo(120);
    expect([vw(), vh()]).toEqual([1920, 1080]);
  });
  it('세로로 긴 창(1440 × 1000 · 무대 높이 1333): 창 크기 = 무대 1920 × 1333(끌기 · 창 가두기가 늘어난 높이까지)', () => {
    setStage({ s: 0.75, x: 0, y: 0, h: 1333 });
    expect([vw(), vh()]).toEqual([1920, 1333]);
  });
  it('늘어난 높이(stageGrow): 무대 없음 · 16:9 = 0 · 1333 = 253 · 기록 한 쪽 줄 = 7 + 253/96 = 9', () => {
    expect([stageGrow(), pageRows()]).toEqual([0, 7]);
    setStage({ s: 1, x: 0, y: 0, h: 1080 }); expect([stageGrow(), pageRows()]).toEqual([0, 7]);
    setStage({ s: 0.75, x: 0, y: 0, h: 1333 }); expect([stageGrow(), pageRows()]).toEqual([253, 9]);
  });
  it('로봇 u4: 보기 칸만 늘고 키 줄 · 조종 판은 16:9 높이 그대로 아래로(1080 이면 시안 600 · 614 · 682)', () => {
    expect(frameCss).toContain('.proto[data-layout=pc] .u4 .right:not([data-u4-zoom]) .views{height:calc(var(--stage-h,1080px) - 480px)}');
    expect(frameCss).toContain('.proto[data-layout=pc] .u4 .right:not([data-u4-zoom]) .ctl{top:calc(var(--stage-h,1080px) - 466px)}');
    expect(frameCss).toContain('.proto[data-layout=pc] .u4 .right:not([data-u4-zoom]) .deck{top:calc(var(--stage-h,1080px) - 398px)}');
    expect(frameCss).toContain('.proto[data-layout=pc] .u4 .right[data-u4-zoom] .views{height:calc(var(--stage-h,1080px) - 64px)}');
    expect([1080 - 480, 1080 - 466, 1080 - 398, 1080 - 64]).toEqual([600, 614, 682, 1016]);
  });
  it('좌우 여백(가운데 정렬)이 있으면 빼고 나눔 · 요소 상자도 무대 좌표', () => {
    setStage({ s: 0.5, x: 100, y: 0, h: 1080 });
    expect(sx({ clientX: 600 })).toBe(1000);
    const el = document.createElement('div');
    el.getBoundingClientRect = () => ({ left: 200, top: 40, right: 300, bottom: 90, width: 100, height: 50, x: 200, y: 40, toJSON: () => ({}) });
    expect(stageRect(el)).toEqual({ left: 200, top: 80, right: 400, bottom: 180, width: 200, height: 100 });
  });
});
