// 팀장 12/04 18:21 스캔 UX: 스캔 둔 채 이동해도 조종권 유지(rt.holdScan) · 위쪽 알림 판정(isleState) · 스캔 시작 = 조종권 + 잠금 풀기(scanGoStep) · 총괄 자기 반영 표시
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rt } from '../rt';
import { isleState, ISLE_ENDED, ISLE_ON, ISLE_STILL, STILL_MS } from '../scanisle';
import { scanGo, scanGoStep, SCAN_GO_MS } from '../screens/u7/scan';
import { selfApplied } from '../screens/approvals';
import { scanTrip } from '../scanbusy';
import type { Approval, MappingProgress } from '../../../contracts/ts';
import { FakeWS, lease, state } from './fakeWs';

beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); });
afterEach(() => { scanTrip.end(); rt.disconnect(); vi.unstubAllGlobals(); });
const hide = (v: 'hidden' | 'visible') => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); };
let watched: (() => void) | null = null;
afterEach(() => { watched?.(); watched = null; });
function open() {
  rt.connect(['r1']); const unwatch = rt.watch('r1');
  const w = FakeWS.last;
  w.open(); w.recv(state('r1', { latched: false })); w.recv(lease('r1', { id: 'u1', name: 'X' }, 'L-1'));
  return { w, unwatch };
}

describe('스캔 둔 채 이동: 조종권 유지', () => {
  it('스캔 중(holdScan)이면 조종 화면을 닫고 창을 숨겨도 hidden 을 보내지 않음 · 스캔이 끝나 놓으면 그때 돌려줌', () => {
    const { w, unwatch } = open();
    scanTrip.hold('r1', () => rt.holdScan('r1'));
    unwatch();   // 스캔 화면을 떠남(다른 탭)
    hide('hidden');
    expect(w.of('hidden')).toEqual([]);
    expect(rt.get('r1').lease).toBe('L-1');
    hide('visible');
    scanTrip.end();   // 스캔 끝 = 놓음
    expect(w.of('hidden').map((m) => m.robot)).toEqual(['r1']);
  });
  it('스캔이 아닌 로봇은 예전대로 창을 숨기면 돌려줌', () => {
    const { w, unwatch } = open();
    hide('hidden');
    expect(w.of('hidden').map((m) => m.robot)).toEqual(['r1']);
    hide('visible'); unwatch();
  });
});

describe('위쪽 알림 판정', () => {
  const p = (x: Partial<MappingProgress>) => ({ session_id: 's', status: 'RUNNING', distance_m: 3, point_count: 1000, ...x }) as MappingProgress;
  it('스캔 중 = 초록 · 5 분 넘게 걸음 · 점이 그대로 = 노랑 · 스스로 멈춤 = 노랑 끝', () => {
    const a = isleState(p({}), null, 0);
    expect([a.tone, a.text]).toEqual(['ok', ISLE_ON]);
    const b = isleState(p({}), a.last, STILL_MS - 1);
    expect(b.tone).toBe('ok');
    const c = isleState(p({}), b.last, STILL_MS + 1);
    expect([c.tone, c.text]).toEqual(['warn', ISLE_STILL]);
    const d = isleState(p({ distance_m: 4 }), c.last, STILL_MS + 2);   // 다시 걸음 = 초록
    expect(d.tone).toBe('ok');
    const e = isleState(p({ status: 'FAILED' }), d.last, STILL_MS + 3);
    expect([e.tone, e.text, 'ended' in e && e.ended]).toEqual(['warn', ISLE_ENDED, true]);
    expect(isleState(null, null, 0).text).toBe(ISLE_ENDED);   // 세션 없음 = 멈춤
  });
});

describe('스캔 시작 = 조종권 + 잠금 풀기', () => {
  const arm = () => { scanGo.id = 'r1'; scanGo.at = rt.now(); scanGo.stopN = rt.get('r1').stop?.n ?? null; scanGo.sent = 0; scanGo.done = false; };
  it('조종권 전 = 기다림 · 쥐고 잠김 + 정지 확인 = 풀기 · 풀림 보고 = 끝', () => {
    rt.connect(['r1']); watched = rt.watch('r1'); const w = FakeWS.last; w.open(); w.recv(state('r1', { latched: true, stop_applied: true }));
    arm();
    expect(scanGoStep('r1', rt.now())).toBe('wait');   // 아직 조종권 없음
    w.recv(lease('r1', { id: 'u1', name: 'X' }, 'L-1'));
    expect(scanGoStep('r1', rt.now())).toBe('unlock');
    w.recv(state('r1', { latched: false }));
    expect(scanGoStep('r1', rt.now())).toBe('done');
  });
  it('시간이 지나면 풀지 않음 · 다른 로봇이면 끝', () => {
    rt.connect(['r1']); watched = rt.watch('r1'); const w = FakeWS.last; w.open(); w.recv(state('r1', { latched: true, stop_applied: true })); w.recv(lease('r1', { id: 'u1', name: 'X' }, 'L-1'));
    arm();
    expect(scanGoStep('r2', rt.now())).toBe('done');
    expect(scanGoStep('r1', rt.now() + SCAN_GO_MS + 1)).toBe('done');
    expect(scanGo.done).toBe(true);
  });
});

describe('총괄 자기 반영 표시', () => {
  const a = (x: Partial<Approval>) => ({ id: 'a', kind: 'MAP_REVISION', status: 'APPROVED', requester: { id: 'u1', display_name: '총괄' }, decider: { id: 'u1', display_name: '총괄' }, reason: '', created_at: '', target: { type: 'map_version', id: 'v' }, ...x }) as Approval;
  it('요청자 = 처리자 · 승인만 자기 반영', () => {
    expect(selfApplied(a({}))).toBe(true);
    expect(selfApplied(a({ decider: { id: 'u2', display_name: '다른 총괄' } }))).toBe(false);
    expect(selfApplied(a({ status: 'CANCELED' }))).toBe(false);
  });
});
