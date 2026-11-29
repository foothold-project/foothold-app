// app-lx 01:47 (4d39d467): 앉은 채 서버 posture = UNKNOWN (실기 순정 Go2 앉음과 같음). 앉기 접수 뒤 UNKNOWN 이면 「일어서기」(RiseSit) 만 열고 다른 동작은 막음.
import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Acts = ReturnType<typeof usePoseActs>;
function renderHook(initial: string | null) {
  const result = { current: null as unknown as Acts };
  const H = ({ p }: { p: string | null }) => { result.current = usePoseActs(false, p); return null; };
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<H p={initial} />));
  return { result, rerender: (p: string | null) => act(() => root.render(<H p={p} />)) };
}
import { ACT_POSE_UNKNOWN, usePoseActs } from '../robotact';

describe('앉은 뒤 UNKNOWN 자세', () => {
  it('앉기 접수 뒤 UNKNOWN 이면 일어서기는 RiseSit 으로 열림 · 몸짓은 막힘', () => {
    const { result, rerender } = renderHook('STANDING');
    act(() => result.current.sent('Sit'));
    rerender('UNKNOWN');
    expect(result.current.sendOf('StandUp')).toBe('RiseSit');
    expect(result.current.poseWhy('StandUp')).toBe('');
    expect(result.current.restWhy('StandUp')).toBe('');
    expect(result.current.poseWhy('Hello')).toBe(ACT_POSE_UNKNOWN);
  });
  it('앉기 접수 없이 UNKNOWN 이면 그대로 모두 막음', () => {
    const { result } = renderHook('UNKNOWN');
    expect(result.current.poseWhy('StandUp')).toBe(ACT_POSE_UNKNOWN);
  });
});
