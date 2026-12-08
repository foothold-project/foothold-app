// Codex 검증 2 (12/08 04:45): UTC 단말에서 새로 만든 예행이 현지 07 시 운영일로 저장되고, 하루 실제 보고서는 서울 07 시를 조회해 9 시간 어긋났다.
// 예행 생성(opsDay · useOpsDay · scope.day) 과 실제 조회(opsWindow) 가 단말 시간대와 무관하게 같은 서울 07:00 → 다음 07:00 인지 UTC · 서울 두 단말로 본다
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { opsDay } from '../screens/dayrehearse';
import { useOpsDay } from '../screens/missiontab';
import { OPS_TZ, opsDate, opsWindow } from '../screens/rehearsereport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const TZ0 = process.env.TZ;
afterAll(() => { process.env.TZ = TZ0; vi.restoreAllMocks(); });
const NOW = Date.parse('2026-12-07T12:00:00Z');   // 서울 21:00 · UTC 12:00

describe.each(['UTC', 'Asia/Seoul'])('%s 단말', (tz) => {
  it('예행 운영일 · 저장 날 · 실제 조회 범위가 같은 서울 07 시', () => {
    process.env.TZ = tz;
    expect(new Date(NOW).getHours()).toBe(tz === 'UTC' ? 12 : 21);   // 시간대가 실제로 바뀌었는지
    const [a, b] = opsDay(NOW);
    expect(new Date(a).toISOString()).toBe('2026-12-06T22:00:00.000Z');
    expect(b - a).toBe(864e5);
    expect(opsDate(a)).toBe('2026-12-07');
    expect(opsWindow(opsDate(a))).toEqual([new Date(a).toISOString(), new Date(b).toISOString()]);
    // 서울 06:59 는 전날 운영일 · 07:00 은 그날
    expect(opsDate(opsDay(Date.parse('2026-12-06T21:59:00Z'))[0])).toBe('2026-12-06');
    expect(opsDate(opsDay(Date.parse('2026-12-06T22:00:00Z'))[0])).toBe('2026-12-07');
  });
  it('일정은 서울 날짜 둘을 서울 시간대로 받고 운영일 안 칸만 고름', async () => {
    process.env.TZ = tz;
    const [a, b] = opsDay(NOW);
    const slot = (id: string, start: string) => ({ id, start, end: new Date(Date.parse(start) + 3600_000).toISOString() });
    const got = vi.spyOn(api, 'schedule').mockResolvedValue({ slots: [slot('in1', '2026-12-06T22:30:00Z'), slot('in2', '2026-12-07T20:00:00Z'), slot('out', '2026-12-07T23:00:00Z'), slot('before', '2026-12-06T20:00:00Z')] } as never);
    let seen: string[] | null = null;
    const Probe = () => { const o = useOpsDay(a, b); seen = o.slots?.map((x) => x.id) ?? null; return null; };
    const box = document.createElement('div'), root = createRoot(box);
    await act(async () => { root.render(<Probe />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(got.mock.calls.map((c) => [c[0], c[1]])).toEqual([['2026-12-07', OPS_TZ], ['2026-12-08', OPS_TZ]]);
    expect(seen).toEqual(['in1', 'in2']);
    act(() => root.unmount()); got.mockRestore();
  });
});
