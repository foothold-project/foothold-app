// app-lx 01:47 (4d39d467): 앉은 채 서버 posture = UNKNOWN (실기 순정 Go2 앉음과 같음). 앉기 접수 뒤 UNKNOWN 이면 「일어서기」(RiseSit) 만 열고 다른 동작은 막음.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Acts = ReturnType<typeof usePoseActs>;
function renderHook(initial: string | null, id?: string) {
  const result = { current: null as unknown as Acts };
  const H = ({ p, rid }: { p: string | null; rid?: string }) => { result.current = usePoseActs(false, p, rid); return null; };
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<H p={initial} rid={id} />));
  return { result, rerender: (p: string | null, rid = id) => act(() => root.render(<H p={p} rid={rid} />)), unmount: () => act(() => root.unmount()) };
}
afterEach(() => { vi.restoreAllMocks(); try { sessionStorage.clear(); } catch { /* */ } });
import { ACT_LYING, ACT_POSE_UNKNOWN, REST_KEY, STANDING_ALREADY, usePoseActs } from '../robotact';
import { SITTING_TEXT } from '../rt';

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

// app-lx 03:15: 앉은 채 새로 고침하면 웹이 앉기 접수를 잊어 일어서기가 UNKNOWN 에 막힘 → 로봇마다 탭 저장소에 기억
describe('앉은 채 새로 고침 · 로봇 바꿈', () => {
  it('앉기 접수 뒤 새로 고침(다시 마운트)해도 같은 로봇이면 일어서기 = RiseSit', () => {
    const a = renderHook('STANDING', 'r7');
    act(() => a.result.current.sent('Sit'));
    a.unmount();
    const b = renderHook('UNKNOWN', 'r7');
    expect(b.result.current.sendOf('StandUp')).toBe('RiseSit'); expect(b.result.current.poseWhy('StandUp')).toBe('');
    act(() => b.result.current.sent('StandUp'));   // 일어선 뒤엔 기억 지움
    b.unmount();
    expect(renderHook('UNKNOWN', 'r7').result.current.poseWhy('StandUp')).toBe(ACT_POSE_UNKNOWN);
  });
  it('다른 로봇으로 바꾸면 앞 로봇의 앉음을 옮기지 않음 · 돌아오면 다시 앉음', () => {
    const h = renderHook('STANDING', 'r7');
    act(() => h.result.current.sent('Sit'));
    h.rerender('UNKNOWN', 'r8');
    expect(h.result.current.poseWhy('StandUp')).toBe(ACT_POSE_UNKNOWN);
    h.rerender('UNKNOWN', 'r7');
    expect(h.result.current.sendOf('StandUp')).toBe('RiseSit');
  });
  it('저장소가 막혀도(throw) 화면 안 기억으로 동작', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const h = renderHook('STANDING', 'r7');
    act(() => h.result.current.sent('Sit'));
    h.rerender('UNKNOWN');
    expect(h.result.current.sendOf('StandUp')).toBe('RiseSit');
  });
});

// 서버 SITTING (043a4349 · 배포 전): 앉아 있으면 RiseSit 만 · 서버가 알린 자세(STANDING · LYING · SITTING)가 탭 기억보다 이김 · UNKNOWN 이면 기억 그대로
describe('서버 SITTING · 서버 자세가 탭 기억을 이김', () => {
  it('서버 SITTING · 기억 없음: 일어서기 = RiseSit · 나머지 동작 · 자세는 서버 글로 막음', () => {
    const { result } = renderHook('SITTING', 'r9');
    expect(result.current.sendOf('StandUp')).toBe('RiseSit');
    expect(result.current.poseWhy('StandUp')).toBe(''); expect(result.current.restWhy('StandUp')).toBe('');
    for (const n of ['Sit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet'] as const) expect(result.current.poseWhy(n)).toBe(SITTING_TEXT);
    expect(result.current.label('StandDown', '엎드리기')).toBe('엎드리기');
    expect(SITTING_TEXT).toBe('앉아 있어 «앉은 자세에서 일어서기» 만 할 수 있습니다.');
  });
  it('서버 STANDING 이 기억된 앉음(Sit)을 이김: 일어서기 막힘 · 몸짓 열림', () => {
    sessionStorage.setItem(REST_KEY('r9'), 'Sit');
    const { result } = renderHook('STANDING', 'r9');
    expect(result.current.sendOf('StandUp')).toBeNull(); expect(result.current.why).toBe(STANDING_ALREADY);
    expect(result.current.restWhy('Hello')).toBe(''); expect(result.current.poseWhy('Hello')).toBe('');
  });
  it('서버 LYING 이 기억된 앉음을 이김: 일어서기 = StandUp · 몸짓은 엎드림 까닭', () => {
    sessionStorage.setItem(REST_KEY('r9'), 'Sit');
    const { result } = renderHook('LYING', 'r9');
    expect(result.current.sendOf('StandUp')).toBe('StandUp'); expect(result.current.poseWhy('Hello')).toBe(ACT_LYING);
  });
  it('서버 UNKNOWN 이면 기억된 앉음 그대로(배포 전 서버 · 실기 순정 앉음): RiseSit', () => {
    sessionStorage.setItem(REST_KEY('r9'), 'Sit');
    const { result } = renderHook('UNKNOWN', 'r9');
    expect(result.current.sendOf('StandUp')).toBe('RiseSit'); expect(result.current.poseWhy('StandUp')).toBe('');
  });
});
