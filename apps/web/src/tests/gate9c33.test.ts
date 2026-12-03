// GATE 9c337195 막음 3건: 다른 층 동선은 겹침이 아님 · 동선 스위치는 Space 를 받지 않음(Space = STOP 한 자리 규칙) · 로봇 줄 조종권 덧말 영어 = Has control
import { describe, expect, it } from 'vitest';
import { overlapMarks, routeLines } from '../proto/u5map';
import { en } from '../lang';
import u5src from '../proto/u5.tsx?raw';

const route = (floor: string, pts: [number, number][]) => ({ wps: pts.map(([x, y]) => ({ floor_id: floor, map_version_id: 'fac', x, y })) }) as never;
describe('GATE 9c337195', () => {
  it('같은 층에서 엇갈리면 고리 1 · 다른 층(평면만 교차)이면 0', () => {
    const a = routeLines('k1', route('f1', [[0, 0], [10, 0]]), new Set(['fac']));
    const b1 = routeLines('k2', route('f1', [[5, -5], [5, 5]]), new Set(['fac']));
    const b2 = routeLines('k2', route('f2', [[5, -5], [5, 5]]), new Set(['fac']));
    expect(overlapMarks([...a, ...b1])).toHaveLength(1);
    expect(overlapMarks([...a, ...b2])).toHaveLength(0);
  });
  it('동선 스위치 keydown 은 Enter 만(Space 는 App 의 STOP)', () => {
    const line = u5src.split('\n').find((l) => l.includes('data-lines-switch'))!;
    expect(line).toContain("e.key === 'Enter'");
    expect(line).not.toContain("e.key === ' '");
  });
  it('로봇 줄 조종권 덧말 = Has control · 상태 낱말은 공통 사전', () => {
    expect(en('실제 · 점검 중 · 조종권')).toBe('Real · Inspecting · Has control');
  });
});

// GATE a78f5504: 칩 Wi-Fi 상태 글이 영어 연결 단추(Connect robots)로 읽힘 · 가로 알림 지도 단추가 실행 기록 단추를 덮음
import u33css from '../screens/u33.app.css?raw';
describe('GATE a78f5504', () => {
  it('Wi-Fi 상태 「로봇 연결됨」 = Robot connected(연결 단추 글과 다름)', () => {
    expect(en('로봇 연결됨')).toBe('Robot connected');
    expect(en('로봇 연결됨')).not.toBe(en('로봇 연결'));
  });
});

// GATE 2af11511: sticky 지도 단추도 가로 · 조종 종료 안내에서 실행 기록 단추를 덮음 → 본문 흐름(static) + 세로 flex 칸 바닥
describe('GATE 2af11511', () => {
  const css = u33css.replace(/\/\*[\s\S]*?\*\//g, '');
  it('지도에서 보기 = 본문 흐름(static · margin-top:auto) · absolute · sticky 아님', () => {
    expect(css).toContain('.u33 .det button.act2{position:static;width:100%;margin-top:auto}');
    expect(css).not.toMatch(/\.act2\{[^}]*position:(sticky|absolute|fixed)/);
  });
  it('지도 단추가 있는 칸 = 세로 flex · 자식은 줄지 않음 · 앞 줄과 10 px', () => {
    expect(css).toContain('.u33 .det:has(.act2){display:flex;flex-direction:column}');
    expect(css).toContain('.u33 .det:has(.act2)>*{flex:none}');
    expect(css).toContain('.u33 .det>:has(+button.act2){margin-bottom:10px}');
  });
});
