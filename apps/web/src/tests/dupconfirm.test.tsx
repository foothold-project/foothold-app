// 중복 점검 확인(서버 단위 5 · 3c78d1d6 · 186a5387 · 설정 u9_8 dup_inspect_min). 화면 run.start 가 409 RUN_DUPLICATE_INSPECTION 이면
// 확인 창(분 · 지난 점검 끝 · 겹치지 않는 시각) → 「그래도 시작」 = 같은 run.start + confirm_duplicate:true 한 번 · 「취소」 = 아무것도 안 보냄.
// 다른 거절은 지금 줄 그대로. 예약 칸 WARN 사건 SCHEDULE_RUN_DUPLICATE 는 영어 틀.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, Scenario } from '../../../contracts/ts';
import { api } from '../api';
import { enMessage } from '../evmsg';
import type { Robot, User } from '../fake';
import { en } from '../lang';
import { dupText } from '../robotact';
import { rt } from '../rt';
import { RunCtl } from '../screens/missionrun';
import { Preflight } from '../screens/missionsu6pre';
import { PreSide } from '../screens/missionsu6b4';
import type { ScheduleSlot } from '../../../contracts/ts';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const R: Robot = { id: 'r1', name: 'K-01', owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true };
const ME = { id: 'u-lee', name: '이OO', role: 'OPERATOR' } as unknown as User;
const SC = { id: 'sc1', name: '1층 순찰', version: 3, latest_version: 3, floor_ids: ['f1'], map_version_ids: ['mv1'], waypoints: [{ floor_id: 'f1', map_version_id: 'mv1', x: 0, y: 0, mission_id: 'm1', mission_version: 1, name: null }] } as unknown as Scenario;
const AS = { id: 'as1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' } as unknown as Assignment;
// 이 기기 시각으로 03:40 · 04:10 (서버는 UTC ISO 로 보냄)
const ENDED = new Date(2026, 10, 30, 3, 40).toISOString(), ALLOWED = new Date(2026, 10, 30, 4, 10).toISOString();
const DETAIL = { status: 409, last_run_id: 'run-old', last_ended_at: ENDED, allowed_at: ALLOWED, retry_after_s: 1500, dup_inspect_min: 30 };
const dup409 = () => ({ ok: false, error: { code: 'RUN_DUPLICATE_INSPECTION', message: '같은 곳을 중복 점검 기준 시간 안에 다시 점검합니다.', detail: DETAIL } });

let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); vi.spyOn(api, 'assignments').mockResolvedValue([AS]); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); rt.disconnect(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Kind = 'runctl' | 'preflight' | 'preside';
// 일정 칸 시작 전 점검(B4 s5 PreSide) 「지금 시작」 도 같은 확인 창(검증 3857a1f8 · 창이 안 떴음)
const SLOT = { id: 'sl1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, start: '2026-12-02T05:00:00Z', end: '2026-12-02T05:30:00Z', kind: 'MISSION', gait: 'start' } as unknown as ScheduleSlot;
async function mount(kind: Kind) {
  rt.connect(['r1']);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(kind === 'runctl' ? <RunCtl robot={R} scen={SC} assign={AS} watch user={ME} /> : kind === 'preside' ? <PreSide robot={R} scen={SC} slot={SLOT} user={ME} close={() => {}} /> : <Preflight robot={R} scen={SC} sub="15:00 ~ 15:30" user={ME} close={() => {}} />); });
  const w = FakeWS.last;
  act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); w.recv(lease('r1', { id: 'u-lee', name: '이OO' }, 'L-1')); });
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  return w;
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const start = (kind: Kind) => act(() => { ($(kind === 'runctl' ? '[data-run-main="start"]' : '[data-preflight-go]') as HTMLButtonElement).click(); });
const strip = (m: Msg) => { const { id: _id, confirm_duplicate: _c, ...rest } = m; void _id; void _c; return rest; };

describe.each(['runctl', 'preflight', 'preside'] as const)('중복 점검 확인 창 (%s)', (kind) => {
  it('409 RUN_DUPLICATE_INSPECTION → 창: 분 · 지난 점검 끝 03:40 · 겹치지 않는 시각 04:10 · 그래도 시작 · 취소 · 거절 줄은 없음', async () => {
    const w = await mount(kind);
    w.auto = (m) => (m.t === 'run.start' ? dup409() : { ok: true });
    start(kind);
    const box1 = $('[data-dup-ask]');
    expect(box1).toBeTruthy();
    expect(box1!.textContent).toContain('같은 시나리오를 30분 안에 다시 점검합니다');
    expect($('[data-dup-last]')!.textContent).toBe('지난 점검이 끝난 시각 03:40');
    expect($('[data-dup-allowed]')!.textContent).toBe('겹치지 않고 시작할 수 있는 시각 04:10');
    expect($('[data-dup-go]')!.textContent).toBe('그래도 시작');
    expect($('[data-dup-cancel]')!.textContent).toBe('취소');
    expect(box.textContent).not.toContain('RUN_DUPLICATE_INSPECTION');
  });
  it('「그래도 시작」 = 같은 run.start(같은 run_id · 배정 · 판) + confirm_duplicate:true 한 번 · 두 번 눌러도 한 번', async () => {
    const w = await mount(kind);
    w.auto = (m) => (m.t === 'run.start' ? (m.confirm_duplicate ? { ok: true } : dup409()) : { ok: true });
    start(kind);
    const go = $('[data-dup-go]') as HTMLButtonElement;
    act(() => { go.click(); go.click(); });
    const s = w.of('run.start');
    expect(s).toHaveLength(2);
    expect(s[0].confirm_duplicate).toBeUndefined();
    expect(s[1].confirm_duplicate).toBe(true);
    expect(strip(s[1])).toEqual(strip(s[0]));
    expect(s[1].id).not.toBe(s[0].id);
    expect($('[data-dup-ask]')).toBeNull();
  });
  it('「그래도 시작」 뒤 또 거절되면 창을 다시 띄우지 않고 거절 줄(되풀이 없음)', async () => {
    const w = await mount(kind);
    w.auto = (m) => (m.t === 'run.start' ? dup409() : { ok: true });
    start(kind);
    act(() => { ($('[data-dup-go]') as HTMLButtonElement).click(); });
    expect(w.of('run.start')).toHaveLength(2);
    expect($('[data-dup-ask]')).toBeNull();
  });
  it('「취소」 = 아무것도 보내지 않고 창만 닫음', async () => {
    const w = await mount(kind);
    w.auto = (m) => (m.t === 'run.start' ? dup409() : { ok: true });
    start(kind);
    const n = w.sent.length;
    act(() => { ($('[data-dup-cancel]') as HTMLButtonElement).click(); });
    expect(w.sent.length).toBe(n);
    expect(w.of('run.start')).toHaveLength(1);
    expect($('[data-dup-ask]')).toBeNull();
  });
  it('다른 거절(RUN_MOVING)은 창 없이 지금 거절 줄 그대로', async () => {
    const w = await mount(kind);
    w.auto = (m) => (m.t === 'run.start' ? fail('RUN_MOVING') : { ok: true });
    start(kind);
    expect($('[data-dup-ask]')).toBeNull();
    expect(box.textContent).toContain('K-01 정지가 확인되지 않아 임무 시작 · 이어 가기 요청을 거절했습니다.');
    expect(w.of('run.start')).toHaveLength(1);
    expect(w.of('run.start')[0].confirm_duplicate).toBeUndefined();
  });
});

describe('중복 점검 영어', () => {
  it('창 글 · 단추 · 예약 칸 WARN 사건(SCHEDULE_RUN_DUPLICATE)', () => {
    const t = dupText({ last_ended_at: ENDED, allowed_at: ALLOWED, dup_inspect_min: 30 });
    expect(en(t.title)).toBe('Inspecting the same scenario again within 30 min');
    expect(en(t.last)).toBe('Last inspection ended at 03:40');
    expect(en(t.allowed)).toBe('No overlap from 04:10');
    expect(en('그래도 시작')).toBe('Start anyway');
    expect(en('취소')).toBe('Cancel');
    expect(enMessage('SCHEDULE_RUN_DUPLICATE', { time: '04:00', person: 'Kim', robot: 'K-01' })).toBe('Starting Kim\'s scheduled mission on K-01. The same place is inspected again within the duplicate-inspection window.');
  });
});
