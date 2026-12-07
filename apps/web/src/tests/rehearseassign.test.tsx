// 예행 보고서 「이대로 배정」(팀장 12/07 01:52): 예행 결과대로 그날 일정을 실제 배정으로 확정 · 임무 탭 「일정에 추가」 와 같은 API.
//  1 확정할 칸 = DRAFT · 배정 없는 칸 · 오른쪽 칸 draft (시작 전 · 실행 전만)
//  2 confirmDay: 배정 찾기 · 없으면 만들기 → draft 는 POST /schedule/slots CONFIRMED · 서버 칸은 PATCH kind CONFIRMED + assignment_id · 칸 하나 실패해도 나머지는 감
//  3 창: 문제가 예상되면 단추 옆 한 줄 · 누르면 확인 한 번(취소 | 그래도 배정) · 문제 없으면 바로 확정
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Assignment, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { CONFLICT_WHY, assignTargets, confirmDay, sameDraft, toConfirm } from '../screens/missiontab';
import { REPORT_FORMAT, type MissionReport } from '../screens/rehearsereport';
import { RehearsalWin, riskLine } from '../screens/missionreport';
import { en } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const NOW = Date.parse('2026-12-07T00:00:00Z');
const slot = (id: string, o: Partial<ScheduleSlot> = {}): ScheduleSlot => ({ id, robot_id: 'K1', scenario_id: 'A', scenario_version: 2, gait: 'start', gait_chosen: false, start: '2026-12-07T03:00:00Z', end: '2026-12-07T03:30:00Z',
  kind: 'CONFIRMED', assignment_id: 'as-1', memo: '', created_by: 'u', created_at: '2026-12-06T00:00:00Z', run_state: null, run_id: null, run_code: null, confirmed_by: null, ...o });
const asg = (id: string, robot: string): Assignment => ({ id, robot_id: robot, scenario_id: 'A', scenario_version: 2, status: 'ACTIVE' } as Assignment);

describe('이대로 배정 · 칸 고르기와 확정', () => {
  it('확정할 칸: DRAFT · 배정 없음 · draft 만 · 이미 확정 · 지난 칸 · 실행된 칸 · 시나리오 없는 칸은 뺌', () => {
    const l = [slot('ok'), slot('dr', { kind: 'DRAFT' }), slot('na', { assignment_id: null }), slot('draft', { kind: 'DRAFT', assignment_id: null }),
      slot('past', { kind: 'DRAFT', start: '2026-12-06T20:00:00Z' }), slot('ran', { kind: 'DRAFT', run_state: 'DONE' }), slot('swap', { kind: 'DRAFT', scenario_id: null })];
    expect(toConfirm(l, NOW).map((s) => s.id)).toEqual(['dr', 'na', 'draft']);
  });
  it('보고서에 든 칸만(Codex VERIFY-UIOWNER 막음 1): 보고서를 연 뒤 다시 받은 일정에 새로 생긴 DRAFT 는 세지 않음 · 이미 확정한 칸도 뺌', () => {
    const l = [slot('dr', { kind: 'DRAFT' }), slot('draft', { kind: 'DRAFT', assignment_id: null }), slot('k06-new', { robot_id: 'K6', kind: 'DRAFT' })];
    expect(toConfirm(l, NOW, ['dr', 'draft']).map((s) => s.id)).toEqual(['dr', 'draft']);
    expect(toConfirm(l, NOW, ['dr', 'draft'], ['draft']).map((s) => s.id)).toEqual(['dr']);
  });
  it('confirmDay: 있는 배정은 다시 만들지 않음 · 없으면 만듦 · draft 는 POST · 서버 칸은 PATCH · 하나 실패해도 나머지', async () => {
    vi.spyOn(api, 'assignments').mockImplementation(async (r) => (r === 'K1' ? [asg('as-1', 'K1')] : []) as never);
    const made = vi.spyOn(api, 'assign').mockImplementation(async (p) => asg('as-new', p.robot_id));
    const add = vi.spyOn(api, 'addSlot').mockResolvedValue(slot('new'));
    const move = vi.spyOn(api, 'moveSlot').mockImplementation(async (id) => { if (id === 'bad') throw Object.assign(new Error('겹칩니다'), { code: 'SCHEDULE_CONFLICT', message: '겹칩니다' }); return slot(id); });
    const out = await confirmDay([slot('dr', { kind: 'DRAFT' }), slot('draft', { robot_id: 'K2', kind: 'DRAFT', assignment_id: null }), slot('bad', { kind: 'DRAFT' })], 'draft');
    expect(out).toEqual([{ id: 'dr', ok: true }, { id: 'draft', ok: true }, { id: 'bad', ok: false, why: CONFLICT_WHY }]);
    expect(move.mock.calls.map((c) => [c[0], c[1]])).toEqual([['dr', { kind: 'CONFIRMED', assignment_id: 'as-1' }], ['bad', { kind: 'CONFIRMED', assignment_id: 'as-1' }]]);
    expect(made).toHaveBeenCalledTimes(1);
    expect(made.mock.calls[0][0]).toEqual({ scenario_id: 'A', scenario_version: 2, robot_id: 'K2' });
    expect(add.mock.calls[0][0]).toMatchObject({ robot_id: 'K2', scenario_id: 'A', scenario_version: 2, kind: 'CONFIRMED', assignment_id: 'as-new', start: '2026-12-07T03:00:00Z' });
  });
});

const rep = (overlap: number, low: number): MissionReport => ({ format: REPORT_FORMAT, kind: 'REHEARSAL', id: 'reh-1', made_at: '2026-12-07T00:00:00Z', scope: { day: '2026-12-07', floor_id: 'f1', slot_ids: ['s1'], run_ids: [] },
  basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' }, runs: [{ slot_id: 's1', run_id: null, scenario_id: 'A', robot_id: 'K1', start: '2026-12-07T08:00:00', end: '2026-12-07T08:30:00', minutes: 30, end_battery_pct: 60, walk_m: 900, points: [], tasks: [] }],
  checks: [{ key: 'OVERLAP', count: overlap, items: [] }, { key: 'DOCK_CROWD', count: 0, items: [] }, { key: 'LOW_BATTERY', count: low, items: [] }, { key: 'LATE', count: null, items: [] }, { key: 'PHYSICS', count: null, items: [] }] });
const show = (r: MissionReport, go: () => Promise<{ ok: number; fail: string[] }>, n = 2) => {
  box = document.body.appendChild(document.createElement('div'));
  act(() => { root = createRoot(box); root.render(<RehearsalWin report={r} mapName="1층" draft={0} saved="server" scen={() => 'F-A 순찰'} robot={() => 'K-01'} close={() => {}} toHistory={() => {}} assign={{ n, go }} />); });
};
const click = async (sel: string) => { await act(async () => { (box.querySelector(sel) as HTMLButtonElement).click(); }); };

describe('이대로 배정 · 창', () => {
  it('문제 한 줄 글', () => {
    expect(riskLine(rep(0, 0))).toBe('');
    expect(riskLine(rep(1, 2))).toBe('겹침 1 곳 · 끝 배터리 35 % 아래 2 번');
  });
  it('문제가 예상되면: 단추 옆 한 줄 · 누르면 확인 한 번 · 취소하면 보내지 않음 · 그래도 배정이면 확정', async () => {
    const go = vi.fn(async () => ({ ok: 2, fail: [] }));
    show(rep(1, 0), go);
    expect(box.querySelector('[data-rep-assign-risk]')!.textContent).toBe('예행에서 겹침 1 곳 예상');
    expect(box.querySelector('[data-rep-assign-btn]')!.textContent).toBe('이대로 배정 · 2 건');
    await click('[data-rep-assign-btn]');
    expect(box.querySelector('[data-rep-assign-ask]')!.textContent).toContain('그래도 2 건을 이대로 배정할까요?');
    await click('[data-rep-assign-cancel]');
    expect(go).not.toHaveBeenCalled();
    expect(box.querySelector('[data-rep-assign-ask]')).toBeNull();
    await click('[data-rep-assign-btn]');
    await click('[data-rep-assign-go]');
    expect(go).toHaveBeenCalledTimes(1);
    expect(box.querySelector('[data-rep-assign-msg]')!.textContent).toBe('2 건을 실제 배정으로 확정했습니다.');
  });
  it('문제가 없으면 확인 없이 바로 확정 · 일부 실패는 까닭 한 줄 · 확정할 칸 0 이면 단추 잠금', async () => {
    const go = vi.fn(async () => ({ ok: 1, fail: ['겹칩니다'] }));
    show(rep(0, 0), go);
    expect(box.querySelector('[data-rep-assign-risk]')).toBeNull();
    await click('[data-rep-assign-btn]');
    expect(go).toHaveBeenCalledTimes(1);
    expect(box.querySelector('[data-rep-assign-msg]')!.textContent).toBe('1 건 배정 · 1 건 못 함 · 겹칩니다');
    act(() => root?.unmount()); box.remove();
    show(rep(0, 0), go, 0);
    const b = box.querySelector('[data-rep-assign-btn]') as HTMLButtonElement;
    expect(b.disabled).toBe(true); expect(b.textContent).toBe('모두 배정되어 있습니다');
  });
});

describe('이대로 배정 · 영어(Codex VERIFY-UIOWNER 막음 3)', () => {
  it('숫자가 든 문구가 모두 영어로', () => {
    expect(en('이대로 배정 · 4 건')).toBe('Assign as rehearsed · 4');
    expect(en('예행에서 겹침 137 곳 · 충전소 입구 몰림 27 번 · 끝 배터리 35 % 아래 2 번 예상')).toBe('Rehearsal expects 137 overlaps · 27 dock entrance crowding · 2 end battery below 35 %');
    expect(en('예행에서 겹침 1 곳 이 예상됩니다. 그래도 2 건을 이대로 배정할까요?')).toBe('Rehearsal expects 1 overlaps. Assign 2 as rehearsed anyway?');
    expect(en('2 건을 실제 배정으로 확정했습니다.')).toBe('Confirmed 2 as real assignments.');
    expect(en('1 건 배정 · 1 건 못 함 · 겹칩니다')).toBe('1 assigned · 1 failed · 겹칩니다');
    expect(en('배정 확인')).toBe('Confirm assignment');
    expect(en('모두 배정되어 있습니다')).toBe('Everything is already assigned');
  });
});

describe('Codex VERIFY-UIOWNER2', () => {
  it('막음 1: 다른 탭에서 돌아와 최신 일정에 새 칸이 있어도 저장한 보고서 scope 밖은 세지 않음', () => {
    const mine = [slot('a', { kind: 'DRAFT' }), slot('b', { kind: 'DRAFT' }), slot('k06-new', { kind: 'DRAFT' })];
    expect(assignTargets(mine, { scope: ['a', 'b'], draft: null }, [], NOW).map((x) => x.id)).toEqual(['a', 'b']);
  });
  it('막음 2: 겹침 실패 뒤 오른쪽 입력이 비어도(가용성 갱신) 저장해 둔 입력 칸을 다시 넣음 · 겹침만 실패면 단추 수 1', () => {
    const d = slot('draft', { robot_id: 'GX', kind: 'DRAFT', assignment_id: null });
    const t = assignTargets([slot('a', { kind: 'DRAFT' })], { scope: ['a', 'draft'], draft: d }, ['a'], NOW);
    expect(t.map((x) => x.id)).toEqual(['draft']);
  });
  it('막음 2: 재시도 confirmDay 가 입력 칸을 다시 POST', async () => {
    vi.spyOn(api, 'assignments').mockResolvedValue([asg('as-g', 'GX')] as never);
    const add = vi.spyOn(api, 'addSlot').mockResolvedValue(slot('new'));
    const d = slot('draft', { robot_id: 'GX', kind: 'DRAFT', assignment_id: null });
    expect(await confirmDay([d], 'draft')).toEqual([{ id: 'draft', ok: true }]);
    expect(add.mock.calls[0][0]).toMatchObject({ robot_id: 'GX', kind: 'CONFIRMED', assignment_id: 'as-g' });
  });
  it('막음 3: SCHEDULE_CONFLICT 는 코드로 정한 글 · 영어판에서 영어', async () => {
    vi.spyOn(api, 'assignments').mockResolvedValue([asg('as-1', 'K1')] as never);
    vi.spyOn(api, 'moveSlot').mockRejectedValue(Object.assign(new Error('서버 글'), { code: 'SCHEDULE_CONFLICT', message: '서버 글' }));
    expect(await confirmDay([slot('x', { kind: 'DRAFT' })], null)).toEqual([{ id: 'x', ok: false, why: CONFLICT_WHY }]);
    expect(en(`2 건 배정 · 1 건 못 함 · ${CONFLICT_WHY}`)).toBe('2 assigned · 1 failed · It overlaps another schedule for the same robot.');
  });
});

describe('Codex VERIFY-UIOWNER2 재검수(같은 보고서)', () => {
  const saved = slot('draft', { robot_id: 'G8585', kind: 'DRAFT', assignment_id: null, start: '2026-12-07T01:30:00Z', end: '2026-12-07T03:00:00Z' });
  const now = slot('draft', { robot_id: 'GX', kind: 'DRAFT', assignment_id: null, start: '2026-12-07T04:40:00Z', end: '2026-12-07T06:10:00Z' });
  it('막음 1: 같은 임시 id draft 라도 지금 입력(Go2 X)이 아니라 예행 때 입력(Go2-8585)을 배정 · 다르면 stale', () => {
    const t = assignTargets([slot('a', { kind: 'DRAFT' }), now], { scope: ['a', 'draft'], draft: saved }, [], NOW);
    expect(t.map((x) => [x.id, x.robot_id])).toEqual([['a', 'K1'], ['draft', 'G8585']]);
    expect(sameDraft(now, saved)).toBe(false);
    expect(sameDraft({ ...saved }, saved)).toBe(true);
  });
  it('막음 2: 돌아와 나중에 넣은 K-06 초안이 일정에 있어도 저장한 scope 와 예행 때 입력만', () => {
    const t = assignTargets([slot('a', { kind: 'DRAFT' }), slot('k06', { robot_id: 'K6', kind: 'DRAFT' })], { scope: ['a', 'draft'], draft: saved }, [], NOW);
    expect(t.map((x) => x.id)).toEqual(['a', 'draft']);
  });
  it('입력이 바뀌면 배정 단추 대신 「새로 예행」 · 누르면 again', async () => {
    const again = vi.fn(), go = vi.fn(async () => ({ ok: 1, fail: [] }));
    box = document.body.appendChild(document.createElement('div'));
    act(() => { root = createRoot(box); root.render(<RehearsalWin report={rep(1, 0)} mapName="1층" draft={0} saved="server" scen={() => 'F-A'} robot={() => 'K-01'} close={() => {}} toHistory={() => {}} assign={{ n: 2, go, stale: true, again }} />); });
    expect(box.querySelector('[data-rep-assign-btn]')).toBeNull();
    expect(box.querySelector('[data-rep-assign-stale]')!.textContent).toContain('새로 예행한 뒤 배정하세요');
    await click('[data-rep-assign-again]');
    expect(again).toHaveBeenCalledTimes(1); expect(go).not.toHaveBeenCalled();
  });
});

describe('Codex 06:50 막음: 확정한 오른쪽 입력을 돌아와 다시 제안', () => {
  const saved = slot('draft', { robot_id: 'G8585', kind: 'DRAFT', assignment_id: null, start: '2026-12-07T01:30:00Z', end: '2026-12-07T03:00:00Z' });
  it('확정 기록(done)을 잃고 돌아와도 같은 로봇 · 임무 판 · 시각의 확정 칸이 일정에 있으면 오른쪽 입력을 다시 넣지 않음(POST 409 막음)', () => {
    const made = slot('s-new', { robot_id: 'G8585', start: saved.start, end: saved.end, kind: 'CONFIRMED', assignment_id: 'as-9' });
    expect(assignTargets([slot('a', { kind: 'DRAFT' }), made], { scope: ['a', 'draft'], draft: saved }, [], NOW).map((x) => x.id)).toEqual(['a']);
    // 확정 칸이 아직 DRAFT(배정 없음)거나 시각이 다르면 그대로 넣음
    expect(assignTargets([slot('b', { robot_id: 'G8585', start: saved.start, end: '2026-12-07T03:10:00Z' })], { scope: ['draft'], draft: saved }, [], NOW).map((x) => x.id)).toEqual(['draft']);
  });
});

describe('N8 합침 재검수', () => {
  it('막음 1: 규칙이 null 을 돌려줘도 결과 글에 null 이 나오지 않음', () => {
    const t = en('0 건 배정 · 1 건 못 함 · 일정을 찾을 수 없습니다.')!;
    expect(t.startsWith('0 assigned · 1 failed · ')).toBe(true);
    expect(t).not.toContain('null');
  });
});
