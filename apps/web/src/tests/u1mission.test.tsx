// 폰 임무 공용 부품(시안 u1_1 · u1_11 · app-lead 11-28 22:40): state.run 하나로 판정 · 칩 글 · 막대 · 카드 이름. 단추 없음.
// 카드 이름 · 「오늘 n / m」 · 「예상 끝」(시안 u1_1 · GUARD 208d5a68 8 번 · 옛 「예정 끝」) 은 오늘 일정(GET /schedule)의 run_id 같은 칸과 그 시나리오 판(GET /scenarios/{id}?version=). 남은 거리는 받은 위치 → 남은 지점 곧은 거리(W89 · 위치 없으면 비움)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Location, MapVersion, Mission as Job, RunSnapshot, Scenario, ScheduleDay, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { MissionCard, MissionCards, MissionMap, NextCard, jobKind, leftOf, missionChip, missionOn, useMission, useNext } from '../screens/u1mission';
import u1AppCss from '../screens/u1.app.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run = (status: RunSnapshot['status'], step = 1, done = 1, total = 4, wait_reason: RunSnapshot['wait_reason'] = null): RunSnapshot =>
  ({ run_id: 'run-2', status, step, progress: { done, total } as RunSnapshot['progress'], wait_reason, fail_code: null });
const slot = (id: string, start: string, end: string, run_id: string | null, scenario_id = 'sc-a', robot_id = 'r1'): ScheduleSlot =>
  ({ id, robot_id, scenario_id, scenario_version: 3, gait: null, gait_chosen: false, start, end, kind: 'CONFIRMED', assignment_id: null, memo: '', created_by: 'u', created_at: start, run_state: null, run_id, run_code: null, confirmed_by: null });
const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const DAY = { slots: [
  slot('s3', at(14, 40), at(15, 5), null, 'sc-b'),
  slot('s1', at(9, 0), at(9, 30), 'run-1'),
  slot('s2', at(13, 50), at(14, 27), 'run-2'),
  slot('s4', at(16, 0), at(16, 30), null, 'sc-b'),
  slot('x1', at(10, 0), at(10, 30), 'run-9', 'sc-a', 'r2'),   // 다른 로봇 칸은 세지 않음
] } as unknown as ScheduleDay;
const wp = (name: string, x: number, y: number, map_version_id = 'mv-new-7') => ({ floor_id: 'f1', map_version_id, x, y, mission_id: 'm', mission_version: 1, name });
const SC = { id: 'sc-a', name: '공정 순찰 A', version: 3, map_version_ids: ['mv-new-7'], waypoints: [wp('입구', 1, 1), wp('게이지 읽기', 2, 1), wp('밸브', 2, 3), wp('복귀', 1, 3)] } as unknown as Scenario;
const SCB = { id: 'sc-b', name: '밸브 점검 B', version: 3, map_version_ids: ['mv-new-7'], waypoints: [wp('a', 0, 0), wp('b', 0, 0), wp('c', 0, 0), wp('d', 0, 0)] } as unknown as Scenario;
// 판 그림: 200 × 100 px · 0.1 m/px · 원점 (0, 0) — (x, y) m → (10x, 100 - 10y) px
const MV = { id: 'mv-new-7', width: 200, height: 100, resolution: 0.1, origin: [0, 0, 0] } as unknown as MapVersion;

let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const $ = (s: string) => box.querySelector(s);
/** 쓰는 화면과 같은 꼴: 한 번 받은 일정 · 시나리오(useMission)를 카드와 지도가 같이 쓴다 */
function Both({ run, pose }: { run: RunSnapshot; pose?: Location | null }) {
  const m = useMission('r1', run.run_id);
  return <><MissionMap m={m} run={run} pose={pose} /><MissionCard m={m} run={run} /></>;
}
function apis(day: ScheduleDay | null = DAY, mv: MapVersion | null = MV) {
  const sch = vi.spyOn(api, 'schedule').mockImplementation(() => (day ? Promise.resolve(day) : Promise.reject(new Error('x'))) as never);
  const plan = vi.spyOn(api, 'plan').mockImplementation(((_k: string, id: string) => Promise.resolve(id === 'sc-b' ? SCB : SC)) as never);
  const ver = vi.spyOn(api, 'version').mockImplementation(() => (mv ? Promise.resolve(mv) : Promise.reject(new Error('x'))) as never);
  return { sch, plan, ver };
}
async function show(el: JSX.Element) {
  box = document.createElement('div'); document.body.append(box);
  await act(async () => { root = createRoot(box); root.render(el); });
}
async function mount(r: RunSnapshot, day: ScheduleDay | null = DAY, pose: Location | null = null, mv: MapVersion | null = MV) {
  const a = apis(day, mv);
  await show(<Both run={r} pose={pose} />);
  return a;
}

describe('판정 · 칩 글', () => {
  it('끝나지 않은 run 만 임무 화면', () => {
    expect(missionOn(null)).toBe(false);
    expect(missionOn(undefined)).toBe(false);
    for (const s of ['COMPLETED', 'FAILED', 'CANCELED'] as const) expect(missionOn(run(s))).toBe(false);
    for (const s of ['QUEUED', 'PREPARING', 'MOVING', 'AT_WAYPOINT', 'PERFORMING', 'WAIT_CONFIRM', 'PAUSED'] as const) expect(missionOn(run(s))).toBe(true);
  });
  it('시안 u1_1 「순찰 중」 · u1_11 「일시정지됨」', () => {
    for (const s of ['MOVING', 'AT_WAYPOINT', 'PERFORMING'] as const) expect(missionChip(run(s))).toEqual({ tone: 'ok', text: '순찰 중' });
    expect(missionChip(run('PAUSED'))).toEqual({ tone: 'warn', text: '일시정지됨' });
    expect(missionChip(run('QUEUED')).text).toBe('준비 중');
    expect(missionChip(run('PREPARING')).text).toBe('준비 중');
    expect(missionChip(run('WAIT_CONFIRM'))).toEqual({ tone: 'warn', text: '확인 기다림' });
  });
});

describe('임무 카드', () => {
  it('막대: 지점 수만큼 칸 · 끝난 칸만 채움', async () => {
    await mount(run('MOVING', 1, 1, 4));
    const bars = [...box.querySelectorAll('.u1-mission .mb i')];
    expect(bars).toHaveLength(4);
    expect(bars.map((b) => b.classList.contains('on'))).toEqual([true, false, false, false]);
  });

  it('이름 · 오늘 몇째 · 예상 끝(일정 칸 end) · 지금 지점 이름 — 남은 거리는 없음', async () => {
    const { sch, plan } = await mount(run('MOVING', 1, 1, 4));
    expect(sch).toHaveBeenCalledTimes(1);
    expect(plan).toHaveBeenCalledWith('scenarios', 'sc-a', 3, expect.anything());
    expect($('.u1-mission .mn')!.textContent).toBe('오늘 2 / 4');
    expect($('.u1-mission b')!.textContent).toBe('공정 순찰 A');
    expect($('.u1-mission .me')!.textContent).toBe('예상 끝 14:27');
    expect($('.u1-mission .ml')!.textContent).toBe('2 / 4 \u00a0게이지 읽기');   // 시안 「2 / 4 &nbsp;게이지 읽기」 · 임무를 못 받으면 할 일 말 없음
    expect(box.textContent).not.toMatch(/m 남음/);
    expect(box.textContent!.match(/예상 끝/g)).toHaveLength(1);   // 카드 오른쪽 한 곳(시안 u1_1 · GUARD 208d5a68 8 번)
    expect(box.querySelector('button')).toBeNull();   // 단추 없음(서버 로봇 일시정지는 app-lx 계약 뒤)
  });

  it('일시정지(u1_11): 아래 줄은 멈춘 자리 · 노란 글', async () => {
    await mount(run('PAUSED', 1, 1, 4, 'STOPPED_BY_USER'));
    const ml = $('.u1-mission .ml')!;
    expect(ml.textContent).toBe('\u00a0게이지 읽기 가기 전에 서 있음');   // 앞 ⏸ 아이콘(시안 u1_11) · 위치가 없으면 거리 대신 「가기 전에」
    expect(ml.querySelector('svg.ic')).not.toBeNull();
    expect(ml.classList.contains('pz')).toBe(true);
  });

  it('일정을 못 받거나 run_id 칸이 없으면 이름 칸은 「임무」 · 오늘 비움 · 예상 끝 「없음」(지어내지 않음 · W22 1130), 지점은 번호만', async () => {
    await mount(run('MOVING', 2, 2, 3), null);
    expect($('.u1-mission b')!.textContent).toBe('임무');
    expect($('.u1-mission .mn')).toBeNull();
    expect($('.u1-mission .me')!.textContent).toBe('예상 끝 계산 전');
    expect($('.u1-mission .ml')!.textContent).toBe('3 / 3');
  });

  it('지점 수 0(계획 전)이면 막대 없음 · 준비 중', async () => {
    await mount(run('PREPARING', 0, 0, 0));
    expect(box.querySelectorAll('.u1-mission .mb i')).toHaveLength(0);
    expect($('.u1-mission .ml')!.textContent).toBe('준비 중');
  });

  it('CSS: 시안 u1_1 카드 자리(왼쪽 아래 12px · 폭 300) · 막대 5px', () => {
    expect(u1AppCss).toMatch(/\.u1d \.u1-mission\{position:absolute;left:12px;bottom:12px;width:300px;padding:10px 14px 9px;border-radius:18px/);
    expect(u1AppCss).toMatch(/\.u1d \.u1-mission \.mb i\{flex:1;height:5px;border-radius:3px/);
  });
});

describe('바탕 2D 지도 · 경로(시안 u1_1 · 판은 run 의 시나리오에서 · id 박지 않음)', () => {
  const pose = (map_version_id: string) => ({ floor_id: 'f1', map_version_id, x: 1.5, y: 1, yaw: 0, confidence: 1, updated_at: new Date().toISOString() }) as Location;

  it('판 그림 · 경로 선 · 지금 지점 번호표 · 로봇 점', async () => {
    const { ver } = await mount(run('MOVING', 1, 1, 4), DAY, pose('mv-new-7'));
    expect(ver).toHaveBeenCalledTimes(1);
    expect(ver.mock.calls[0][0]).toBe('mv-new-7');                     // 시나리오 판에서 받은 id
    const svg = $('svg.u1-mmap')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 200 100');
    expect(svg.querySelector('image')!.getAttribute('href')).toBe(api.imageUrl('mv-new-7'));
    expect(svg.querySelector('polyline.rt')!.getAttribute('points')).toBe('10,90 20,90 20,70 10,70');
    expect(svg.querySelector('polyline.rt.done')!.getAttribute('points')).toBe('10,90 20,90');   // 지난 길(지금 지점까지)
    expect(svg.querySelectorAll('circle.wp')).toHaveLength(4);
    expect(svg.querySelector('[data-wp-now]')!.textContent).toBe('2게이지 읽기다음');   // W83: 시안 .lbl 꼴(번호 b · 이름 · 칩 em.up)
    const me = svg.querySelector('circle.me')!;
    expect([me.getAttribute('cx'), me.getAttribute('cy')]).toEqual(['15', '90']);
  });

  it('로봇이 다른 판에 있으면 로봇 점 없음 · 판을 못 받으면 지도 없음(카드는 그대로)', async () => {
    await mount(run('MOVING', 1, 1, 4), DAY, pose('mv-other'));
    expect($('svg.u1-mmap')).not.toBeNull();
    expect($('svg.u1-mmap circle.me')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove(); vi.restoreAllMocks();
    await mount(run('MOVING', 1, 1, 4), DAY, null, null);
    expect($('svg.u1-mmap')).toBeNull();
    expect($('.u1-mission b')!.textContent).toBe('공정 순찰 A');
  });

  it('일정을 못 받으면 지도도 없음', async () => {
    const { ver } = await mount(run('MOVING', 1, 1, 4), null);
    expect(ver).not.toHaveBeenCalled();
    expect($('svg.u1-mmap')).toBeNull();
  });

  it('CSS: 지도는 화면 전체 바탕 · 손가락을 막지 않음', () => {
    expect(u1AppCss).toMatch(/\.u1d \.u1-mmap\{position:absolute;inset:0;width:100%;height:100%;[^}]*pointer-events:none/);
  });
});

function Next() { return <NextCard m={useNext('r1')} />; }
describe('다음 일 카드(시안 u1_15)', () => {
  const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();
  const day = (slots: ScheduleSlot[]) => ({ slots }) as unknown as ScheduleDay;

  it('지금 뒤 첫 칸: 다음 n / m · 이름 · 시작 · 지점 수 · 약 분 · 빈 막대', async () => {
    const st = later(30), d = new Date(st), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    apis(day([slot('a', later(-120), later(-90), 'run-1'), slot('b', later(-60), later(-30), 'run-2'), slot('c', st, later(55), null, 'sc-b'), slot('d', later(90), later(120), null, 'sc-b')]));
    await show(<Next />);
    expect($('.u1-mission .mn')!.textContent).toBe('다음 3 / 4');
    expect($('.u1-mission b')!.textContent).toBe('밸브 점검 B');
    expect($('.u1-mission .me')!.textContent).toBe(`${hm} 시작`);
    expect($('.u1-mission .ml')!.textContent).toBe('지점 4 곳 · 약 25 분');
    expect([...box.querySelectorAll('.u1-mission .mb i')].map((i) => i.classList.contains('on'))).toEqual([false, false, false, false]);
    expect(box.querySelector('button')).toBeNull();
  });

  it('남은 칸이 없으면 카드 없음 · 배터리 교체 칸은 세지 않음', async () => {
    const swap = { ...slot('s', later(10), later(20), null), kind: 'BATTERY_SWAP' as const, scenario_id: null };
    apis(day([slot('a', later(-60), later(-30), 'run-1'), swap]));
    await show(<Next />);
    expect($('.u1-mission')).toBeNull();
  });
});

describe('카드 넘기기(지금 임무 ↔ 다음 일)', () => {
  const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();
  it('다음 칸이 있으면 점 둘 · 누르면 다음 일 카드 · 없으면 점 없음', async () => {
    apis({ slots: [slot('b', later(-10), later(20), 'run-2'), slot('c', later(30), later(55), null, 'sc-b')] } as unknown as ScheduleDay);
    function Cards() { const r = run('MOVING'); return <MissionCards robot="r1" m={useMission('r1', r.run_id)} run={r} />; }
    await show(<Cards />);
    const dots = box.querySelectorAll('.u1-mission .dots button');
    expect(dots).toHaveLength(2);
    expect($('.u1-mission b')!.textContent).toBe('공정 순찰 A');
    await act(async () => { (dots[1] as HTMLElement).click(); });
    expect($('.u1-mission .mn')!.textContent).toBe('다음 2 / 2');
    expect($('.u1-mission b')!.textContent).toBe('밸브 점검 B');
    act(() => root?.unmount()); root = null; box.remove(); vi.restoreAllMocks();
    apis({ slots: [slot('b', later(-10), later(20), 'run-2')] } as unknown as ScheduleDay);
    await show(<Cards />);
    expect(box.querySelectorAll('.u1-mission .dots button')).toHaveLength(0);
  });
});

describe('따라가기 시점: 넓은 폰 · 정사각 판에서도 로봇 점이 화면 안 (Codex P2 u1mission.tsx:103)', () => {
  const SQ = { id: 'mv-new-7', width: 100, height: 100, resolution: 0.1, origin: [0, 0, 0] } as unknown as MapVersion;
  function Follow({ r, pose }: { r: RunSnapshot; pose: Location }) { const m = useMission('r1', r.run_id); return <MissionMap m={m} run={r} pose={pose} view="follow" />; }
  it('판 아래 끝 가까운 로봇(98 px) · 화면 844 × 390 · slice 로 잘려도 점이 보이는 칸 안', async () => {
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 844, bottom: 390, width: 844, height: 390, toJSON() {} } as DOMRect);
    apis(DAY, SQ);
    const pose = { floor_id: 'f1', map_version_id: 'mv-new-7', x: 5, y: 0.2, yaw: 0, confidence: 1, updated_at: new Date().toISOString() } as Location;
    await show(<Follow r={run('MOVING', 1, 1, 4)} pose={pose} />);
    await act(async () => {});
    const svg = $('svg.u1-mmap')!, me = svg.querySelector('circle.me')!;
    const [x, y, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number), W = 844, H = 390, s = Math.max(W / w, H / h);
    const vw = W / s, vh = H / s, vx = x + (w - vw) / 2, vy = y + (h - vh) / 2;   // preserveAspectRatio xMidYMid slice 가 보이는 칸
    const cx = Number(me.getAttribute('cx')), cy = Number(me.getAttribute('cy'));
    expect(cy).toBe(98);
    expect(cx).toBeGreaterThanOrEqual(vx); expect(cx).toBeLessThanOrEqual(vx + vw);
    expect(cy).toBeGreaterThanOrEqual(vy); expect(cy).toBeLessThanOrEqual(vy + vh);
  });
});

// W89: 시안 u1_1 「2 / 4 게이지 읽기 · 48 m 남음」 · u1_11 「⏸ 게이지 48 m 전에 서 있음」 · u1_15 「밸브 4 곳」 · 넘기기 점 순서(지난 · 지금 · 다음)
describe('W89 카드 아래 줄 · 넘기기 점(시안 순서)', () => {
  const PHOTO = { id: 'm', name: '사진', steps: [{ action: 'PHOTO' }] } as unknown as Job;
  const at0 = (x: number, y: number, map_version_id = 'mv-new-7') => ({ floor_id: 'f1', map_version_id, x, y, yaw: 0, confidence: 1, updated_at: '' }) as Location;
  function withJobs(day: ScheduleDay = DAY, job: Job | null = PHOTO) {
    vi.spyOn(api, 'schedule').mockResolvedValue(day as never);
    vi.spyOn(api, 'plan').mockImplementation(((k: string, id: string) => (k === 'missions' ? (job ? Promise.resolve(job) : Promise.reject(new Error('x'))) : Promise.resolve(id === 'sc-b' ? SCB : SC))) as never);
    vi.spyOn(api, 'version').mockResolvedValue(MV as never);
  }
  function Card1({ r, pose }: { r: RunSnapshot; pose?: Location | null }) { return <MissionCard m={useMission('r1', r.run_id)} run={r} pose={pose} />; }

  it('leftOf: 지금 지점까지 · 남은 지점을 이은 곧은 거리 · 다른 판이면 없음', () => {
    const wps = SC.waypoints;   // (1,1) (2,1) (2,3) (1,3)
    expect(leftOf(at0(2, 4), wps, 1)).toEqual({ next: 3, left: 6 });   // 3 + 2 + 1
    expect(leftOf(at0(2, 4, 'mv-other'), wps, 1)).toBeNull();
    expect(leftOf(null, wps, 1)).toBeNull();
    expect(leftOf(at0(1, 1), [...wps, { ...wps[0], map_version_id: 'mv-2f' }], 3)).toEqual({ next: 2, left: null });
  });

  it('jobKind: 임무 첫 단계 종류 · 이동 · 못 받음은 말 없음', () => {
    const w = SC.waypoints[0];
    expect(jobKind(w, { m: PHOTO })).toBe('PHOTO');
    expect(jobKind(w, { m: { ...PHOTO, steps: [] } })).toBeNull();
    expect(jobKind(w, {})).toBeNull();
    expect(jobKind(w, undefined)).toBeNull();
  });

  it('걷는 중: 지점 이름 + 할 일 말 · 「· n m 남음」(시안 var(--mu) 꼬리)', async () => {
    withJobs();
    await show(<Card1 r={run('MOVING', 1, 1, 4)} pose={at0(2, 4)} />);
    expect($('.u1-mission .ml')!.textContent).toBe('2 / 4 \u00a0게이지 읽기\u00a0사진 · 6 m 남음');
    expect($('.u1-mission .ml .mu')!.textContent).toBe(' · 6 m 남음');
  });

  it('서버 남은 거리 run.remaining_m(app-lx 16:59): 수 = 그 값 · null = 비움 · 칸 없음 = 앱 꺾은선', async () => {
    withJobs();
    await show(<Card1 r={{ ...run('MOVING', 1, 1, 4), remaining_m: 48.2 } as RunSnapshot} pose={at0(2, 4)} />);
    expect($('.u1-mission .ml .mu')!.textContent).toBe(' · 48 m 남음');
    await show(<Card1 r={{ ...run('MOVING', 1, 1, 4), remaining_m: null } as unknown as RunSnapshot} pose={at0(2, 4)} />);
    expect($('.u1-mission .ml .mu')).toBeNull();
    await show(<Card1 r={run('MOVING', 1, 1, 4)} pose={at0(2, 4)} />);
    expect($('.u1-mission .ml .mu')!.textContent).toBe(' · 6 m 남음');
  });

  it('일시정지: ⏸ + 「n m 전에 서 있음」 · 임무를 못 받으면 할 일 말 없음', async () => {
    withJobs(DAY, null);
    await show(<Card1 r={run('PAUSED', 1, 1, 4, 'STOPPED_BY_USER')} pose={at0(2, 4)} />);
    expect($('.u1-mission .ml')!.textContent).toBe('\u00a0게이지 읽기 3 m 전에 서 있음');
  });

  it('다음 일: 지점 할 일이 모두 같으면 그 말(「사진 4 곳」) · 모르면 「지점 4 곳」', async () => {
    const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();
    withJobs({ slots: [slot('c', later(30), later(55), null, 'sc-b')] } as unknown as ScheduleDay);
    await show(<Next />);
    expect($('.u1-mission .ml')!.textContent).toBe('사진 4 곳 · 약 25 분');
  });

  it('넘기기 점: 지난 · 지금 · 다음 순서 · 지금이 가운데 눌림 · 지난 일 카드는 일정 끝 말', async () => {
    const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();
    withJobs({ slots: [{ ...slot('a', later(-60), later(-30), 'run-1'), run_state: 'DONE' }, slot('b', later(-10), later(20), 'run-2'), slot('c', later(30), later(55), null, 'sc-b')] } as unknown as ScheduleDay);
    function Cards() { const r = run('MOVING'); return <MissionCards robot="r1" m={useMission('r1', r.run_id)} run={r} />; }
    await show(<Cards />);
    const dots = [...box.querySelectorAll('.u1-mission .dots button')];
    expect(dots.map((d) => d.getAttribute('aria-label'))).toEqual(['지난 일', '지금 임무', '다음 일']);
    expect(dots.map((d) => d.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    await act(async () => { (dots[0] as HTMLElement).click(); });
    expect($('.u1-mission .mn')!.textContent).toBe('오늘 1 / 3');
    expect($('.u1-mission .ml')!.textContent).toBe('끝남');
  });
});

describe('MB38 · MB64 두 단계 · 좌우 쓸기(FIX-LIST 0131 8)', () => {
  const later = (min: number) => new Date(Date.now() + min * 60000).toISOString();
  const PHOTO = { id: 'm', name: '사진', steps: [{ action: 'PHOTO' }] } as unknown as Job;
  function withJobs(day: ScheduleDay) {
    vi.spyOn(api, 'schedule').mockResolvedValue(day as never);
    vi.spyOn(api, 'plan').mockImplementation(((k: string, id: string) => (k === 'missions' ? Promise.resolve(PHOTO) : Promise.resolve(id === 'sc-b' ? SCB : SC))) as never);
    vi.spyOn(api, 'version').mockResolvedValue(MV as never);
  }
  const slide = async (el: Element, dx: number) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 100 }));
      el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 200 + dx, clientY: 104 }));
    });
  };
  it('지금 줄 아래 다음 단계 한 줄 · 좌로 쓸면 지난 일 · 우로 쓸면 다음 일 · 짧은 움직임은 그대로', async () => {
    withJobs({ slots: [{ ...slot('a', later(-60), later(-30), 'run-1'), run_state: 'DONE' }, slot('b', later(-10), later(20), 'run-2'), slot('c', later(30), later(55), null, 'sc-b')] } as unknown as ScheduleDay);
    function Cards() { const r = run('MOVING'); return <MissionCards robot="r1" m={useMission('r1', r.run_id)} run={r} />; }
    await show(<Cards />);
    expect($('[data-u1-next-step]')!.textContent).toContain('3 / 4');
    expect($('[data-u1-next-step]')!.textContent).toContain('밸브');
    await slide($('.u1-mission')!, -20);
    expect($('.u1-mission b')!.textContent).toBe('공정 순찰 A');   // 40 px 아래는 넘기지 않음
    await slide($('.u1-mission')!, -80);
    expect($('.u1-mission .mn')!.textContent).toBe('오늘 1 / 3');   // 좌로 = 지난 일
    await slide($('.u1-mission')!, 80);
    expect($('.u1-mission b')!.textContent).toBe('공정 순찰 A');   // 우로 = 지금으로
    await slide($('.u1-mission')!, 80);
    expect($('.u1-mission .mn')!.textContent).toBe('다음 3 / 3');   // 우로 한 번 더 = 다음 일
    await slide($('.u1-mission')!, 80);
    expect($('.u1-mission .mn')!.textContent).toBe('다음 3 / 3');   // 끝에서 더는 안 감
  });
  it('마지막 단계면 다음 단계 줄 없음', async () => {
    withJobs({ slots: [slot('b', later(-10), later(20), 'run-2')] } as unknown as ScheduleDay);
    function Cards() { const r = run('MOVING', 3, 3, 4); return <MissionCards robot="r1" m={useMission('r1', r.run_id)} run={r} />; }
    await show(<Cards />);
    expect($('[data-u1-next-step]')).toBeNull();
  });
});

describe('W89 CSS(시안 u1_1 · u1_12)', () => {
  it('처음 맞춤 시점은 「로봇」 칸이 고른 꼴 · 폰 3D 칸에 높이 범례 · 「자세 정보 없음」 없음 · 출입 금지 칸 글 규칙 없음', () => {
    expect(u1AppCss).toContain('.u1d .u1-vcol:not(:has([aria-pressed="true"])) .btn:first-child{background:#1f2421!important;color:#fff!important}');
    expect(u1AppCss).toContain('.u1d .u1-l3 [data-height-legend],.u1d .u1-l3 [data-l3-nopose]{display:none}');
    expect(u1AppCss).not.toContain('nogo-t');
  });
});

describe('W89 영어 사전(새 카드 글 · 한글 남지 않음)', () => {
  it('꼬리 · 일시정지 거리 · 다음 일 수 · 지난 일', async () => {
    const { en } = await import('../lang');
    expect(en(' · 10 m 남음')).toBe(' · 10 m left');
    expect(en(' 게이지 2 m 전에 서 있음')).toBe(' Stopped 2 m before 게이지');
    expect(en(' 2 / 4 지점 3 m 전에 서 있음')).toBe(' Stopped 3 m before waypoint 2 / 4');
    expect(en('사진 4 곳')).toBe('4 photo spots');
    expect(en('기록 2 곳')).toBe('2 log spots');
    expect(en('지점 4 곳')).toBe('4 points');
    expect(en(' · 약 25 분')).toBe(' · about 25 min');
    expect(en('09:30 끝')).toBe('Ended 09:30');
    for (const k of ['지난 일', '끝남', '실패', '건너뜀', '못 함', '지금 임무', '다음 일', '카드 넘기기']) expect(en(k)).not.toBeNull();
  });
  it('할 일 말 마디는 translate="no"(사전 「기록」 = History 와 겹치지 않게) · 영어면 영어 말', async () => {
    const { setLang } = await import('../lang');
    vi.spyOn(api, 'schedule').mockResolvedValue(DAY as never);
    vi.spyOn(api, 'plan').mockImplementation(((k: string) => Promise.resolve(k === 'missions' ? { id: 'm', name: 'x', steps: [{ action: 'SENSOR_LOG' }] } : SC)) as never);
    vi.spyOn(api, 'version').mockResolvedValue(MV as never);
    function C() { const r = run('MOVING', 1, 1, 4); return <MissionCard m={useMission('r1', r.run_id)} run={r} />; }
    setLang('en');
    try {
      await show(<C />);
      const w = $('.u1-mission .ml [translate="no"]')!;
      expect(w.textContent).toBe('\u00a0log');
    } finally { setLang('ko'); }
  });
});
