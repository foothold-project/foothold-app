// Codex 검증 4 (12/08 05:25): 같은 층 예행을 일시정지한 뒤 오른쪽 입력을 22:30 UTC(서울 12/08 07:30)로 바꿔 「새로 예행」 하면
// 새 보고서가 이전 운영일(12/07)에 저장되고 하루 실제 조회가 그 입력 시작을 놓쳤다.
// 「새로 예행」 경로 셋(처음 · 일시정지 뒤 · 다른 화면에서 이어 온 재생 뒤)이 저장 날 · 일정 요청 · 실제 조회 구간을 새 입력 시작의 서울 운영일로 잡는지
// UTC · 서울 · 뉴욕 단말에서 실제 DayRehearse 를 눌러 본다
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Scenario, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { dayRun } from '../rehearseisle';
import { DayRehearse } from '../screens/missionsu6b4';
import { OPS_TZ, opsWindow } from '../screens/rehearsereport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const TZ0 = process.env.TZ;
const NOW = Date.parse('2026-12-07T12:00:00Z');   // 서울 21:00 · UTC 12:00 · 뉴욕 07:00
const FLOOR = 'f-day';
const SCEN = { id: 'sc1', name: '운영일 검증 임무', floor_ids: [FLOOR], map_version_ids: ['v1'], waypoints: [{ floor_id: FLOOR, map_version_id: 'v1', x: 0, y: 0 }, { floor_id: FLOOR, map_version_id: 'v1', x: 5, y: 0 }],
  finish: { mode: 'STAY', target: null }, required_devices: [], est_distance_m: 5 } as unknown as Scenario;
const slot = (id: string, start: string, end: string) => ({ id, start, end, kind: 'DRAFT', gait: 'start', scenario_id: SCEN.id, robot_id: 'r1' }) as unknown as ScheduleSlot;
// 서버 일정: 서울 12/07 운영일 칸 하나 · 12/08 운영일 칸 하나
const SERVER = [slot('d7', '2026-12-07T09:30:00Z', '2026-12-07T09:45:00Z'), slot('d8', '2026-12-08T01:30:00Z', '2026-12-08T01:45:00Z')];
const DRAFT_A = slot('draft', '2026-12-07T21:30:00Z', '2026-12-07T21:45:00Z');   // 서울 12/08 06:30 = 12/07 운영일
const DRAFT_B = slot('draft', '2026-12-07T22:30:00Z', '2026-12-07T22:45:00Z');   // 서울 12/08 07:30 = 12/08 운영일

let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); dayRun.set(null); vi.restoreAllMocks(); vi.useRealTimers(); process.env.TZ = TZ0; localStorage.clear(); });
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = async (s: string) => { const b = $(s); expect(b, s).toBeTruthy(); await act(async () => { b!.click(); }); await flush(); };

function setup(tz: string) {
  process.env.TZ = tz; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
  expect(new Date(NOW).getHours()).toBe({ UTC: 12, 'Asia/Seoul': 21, 'America/New_York': 7 }[tz]);   // 시간대가 실제로 바뀌었는지
  const asked: string[][] = [], saved: { day: string; scope: string; slots: string[]; starts: string[]; id: string }[] = [];
  vi.spyOn(api, 'schedule').mockImplementation(async (day: string, z: string) => {
    asked.push([day, z]); const a = Date.parse(`${day}T00:00:00+09:00`);
    return { slots: SERVER.filter((s) => Date.parse(s.end) > a && Date.parse(s.start) < a + 864e5) } as never;
  });
  vi.spyOn(api, 'saveMissionReport').mockImplementation(async (w) => {
    const b = w.body as unknown as { scope: { day: string; slot_ids: string[] }; runs: { start: number | string }[] };
    saved.push({ id: w.id, day: w.day, scope: b.scope.day, slots: b.scope.slot_ids, starts: b.runs.map((r) => new Date(r.start).toISOString()) });
    return w as never;
  });
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
  const draw = (draft: ScheduleSlot | null) => act(async () => { root!.render(<DayRehearse scens={[SCEN]} robots={[]} route={{ floor: FLOOR } as never} floor={FLOOR} mapName="검증" draft={draft} close={() => {}} />); });
  return { asked, saved, draw };
}
/** 저장된 보고서가 실제 조회(opsWindow) 구간에 오른쪽 입력 시작을 담는가 */
const holds = (day: string, start: string) => { const [f, t] = opsWindow(day); return Date.parse(start) >= Date.parse(f) && Date.parse(start) < Date.parse(t); };

describe.each(['UTC', 'Asia/Seoul', 'America/New_York'])('%s 단말 · 「새로 예행」 운영일', (tz) => {
  it('처음: 서울 07:30 입력 = 12/08 운영일 일정 · 저장 · 실제 조회', async () => {
    const { asked, saved, draw } = setup(tz);
    await draw(DRAFT_B); await flush();
    expect(asked).toEqual([['2026-12-08', OPS_TZ], ['2026-12-09', OPS_TZ]]);
    await click('[data-day-result]');
    expect(saved).toHaveLength(1);
    expect([saved[0].day, saved[0].scope]).toEqual(['2026-12-08', '2026-12-08']);
    expect(saved[0].slots.sort()).toEqual(['d8', 'draft']);
    expect(holds(saved[0].day, DRAFT_B.start)).toBe(true);
  });
  it('일시정지 뒤: 입력을 07:30 으로 바꾸고 「새로 예행」 = 일정을 12/08 · 12/09 로 다시 받고 12/08 에 저장', async () => {
    const { asked, saved, draw } = setup(tz);
    await draw(DRAFT_A); await flush();
    expect(asked).toEqual([['2026-12-07', OPS_TZ], ['2026-12-08', OPS_TZ]]);
    await click('[data-day-pause]'); await click('[data-day-pause]');   // 시작 → 일시정지
    expect($('[data-band]')!.getAttribute('data-band')).toBe('pause');
    expect([saved[0].day, saved[0].scope]).toEqual(['2026-12-07', '2026-12-07']);
    await draw(DRAFT_B); await flush();
    // 시작한 예행은 그 운영일에 묶임: 입력만 바뀌어서는 일정을 다시 받지 않음
    expect(asked).toHaveLength(2);
    await click('[data-day-result]');
    expect($('[data-rep-assign-stale]')).toBeTruthy();
    expect(saved).toHaveLength(1);
    await click('[data-rep-assign-again]');
    expect(asked.slice(2)).toEqual([['2026-12-08', OPS_TZ], ['2026-12-09', OPS_TZ]]);
    expect($('[data-band]')!.getAttribute('data-band')).toBe('ready');
    await click('[data-day-result]');
    expect(saved).toHaveLength(2);
    expect(saved[1].id).not.toBe(saved[0].id);
    expect([saved[1].day, saved[1].scope]).toEqual(['2026-12-08', '2026-12-08']);
    expect(saved[1].slots.sort()).toEqual(['d8', 'draft']);
    expect(saved[1].starts).toContain(new Date(DRAFT_B.start).toISOString());
    expect(holds(saved[1].day, DRAFT_B.start)).toBe(true);
    expect(holds(saved[0].day, DRAFT_B.start)).toBe(false);   // 고치기 전 저장 날이면 실제 조회가 놓침
  });
  it('이어 온 재생 뒤: 일시정지 · 임무 목록으로 나갔다가 07:30 입력으로 다시 열면 이어 온 보고서 그대로, 「새로 예행」 은 12/08', async () => {
    const { asked, saved, draw } = setup(tz);
    await draw(DRAFT_A); await flush();
    await click('[data-day-pause]'); await click('[data-day-pause]');
    expect(dayRun.get()?.floor).toBe(FLOOR);
    act(() => root!.unmount()); root = createRoot(box);   // 임무 목록으로 나감 · 재생은 dayRun 에 남음
    await draw(DRAFT_B); await flush();
    // 이어 온 재생: 저장한 운영일(12/07) 유지 · 다시 저장 없음
    expect(asked.slice(2)).toEqual([['2026-12-07', OPS_TZ], ['2026-12-08', OPS_TZ]]);
    expect($('[data-band]')!.getAttribute('data-band')).toBe('pause');
    await click('[data-day-result]');
    expect(saved).toHaveLength(1);
    expect($('[data-rep-assign-stale]')).toBeTruthy();
    await click('[data-rep-assign-again]');
    expect(asked.slice(4)).toEqual([['2026-12-08', OPS_TZ], ['2026-12-09', OPS_TZ]]);
    expect(dayRun.get()).toBeNull();
    expect($('[data-band]')!.getAttribute('data-band')).toBe('ready');   // 옛 보고서를 다시 그리지 않음
    await click('[data-day-result]');
    expect(saved).toHaveLength(2);
    expect([saved[1].day, saved[1].scope]).toEqual(['2026-12-08', '2026-12-08']);
    expect(saved[1].slots.sort()).toEqual(['d8', 'draft']);
    expect(holds(saved[1].day, DRAFT_B.start)).toBe(true);
  });
});
