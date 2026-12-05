// W119 목표점 보내기 · 취소 · 상태(goal.ts) = app-lx GOAL-API-1201 판 1.1 모양. rt 는 가짜(보낸 몸 · 받은 프레임만 봄).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: Record<string, unknown>[] = [];
let reply: (why: string | null, code?: string) => void = () => {};
const f = vi.hoisted(() => ({ live: new Map<string, { lease: string | null; stop: { n: number } | null; state: { latched?: boolean; remote_held?: boolean } | null }>(), subs: new Set<() => void>(), goal: new Set<(m: unknown) => void>(), link: { at: 'open' } }));
vi.mock('../rt', () => ({
  rt: {
    get: (id: string) => f.live.get(id) ?? { lease: null, stop: null, state: null },
    goalSend: (b: Record<string, unknown>, done: (why: string | null, code?: string) => void) => { sent.push(b); reply = done; },
    onGoal: (g: (m: unknown) => void) => { f.goal.add(g); return () => f.goal.delete(g); },
    subscribe: (s: () => void) => { f.subs.add(s); return () => f.subs.delete(s); },
    link: () => f.link,
  },
}));
import { GOAL_END_MS, GOAL_REASON, GOAL_SEND_Z, GOAL_TEXT, activeGoal, cancelGoal, drawMarks, goalBusy, goalLine, goalOf, navLine, popGoal, resetGoals, sendGoal } from '../goal';

const frame = (m: Record<string, unknown>) => { for (const g of f.goal) g(m); };
const rtSet = (id: string, p: Partial<{ lease: string | null; stop: { n: number } | null; state: { latched?: boolean; remote_held?: boolean } | null }>) => {
  f.live.set(id, { lease: null, stop: null, state: null, ...f.live.get(id), ...p }); for (const s of f.subs) s();
};
const ASK = { frame: 'map' as const, map_version_id: 'v1', floor_id: 'f1', x: 3.2, y: -1.05, yaw: null };
beforeEach(() => { sent.length = 0; f.live.clear(); f.link.at = 'open'; resetGoals(); rtSet('r7', { lease: 'L1', stop: { n: 2 }, state: { latched: false } }); });

describe('W119 goal.ts = GOAL-API 판 1.1', () => {
  it('보내는 몸: t goal · robot_id(+ 옛 이름 robot) · lease_id · 화면 uuid · frame map · 판 · 층 · x · y · yaw null', () => {
    const id = sendGoal('r7', ASK);
    expect(sent).toEqual([{ t: 'goal', robot_id: 'r7', robot: 'r7', lease_id: 'L1', goal_id: id, frame: 'map', map_version_id: 'v1', floor_id: 'f1', x: 3.2, y: -1.05, yaw: null, append: false }]);
    expect(id).toMatch(/[0-9a-f-]{36}/);
    expect(goalLine(goalOf('r7'))).toEqual({ text: GOAL_TEXT.planning, tone: 'lease' });
    expect(goalBusy('r7')).toBe(true);
  });
  it('W130 계단 위 목표: z 를 들고 있어도 보내는 몸에는 z · 법선(surface_up) 없음(계약 v1.3 extra forbid · app-lx 03:07) · 표지는 z 를 둠', () => {
    const id = sendGoal('r7', { ...ASK, z: 1.1 })!;
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]).sort()).toEqual(['append', 'floor_id', 'frame', 'goal_id', 'lease_id', 'map_version_id', 'robot', 'robot_id', 't', 'x', 'y', 'yaw']);
    expect('z' in sent[0] || 'surface_up' in sent[0]).toBe(false);
    expect(goalOf('r7')!.marks[0]).toMatchObject({ z: 1.1, req: id });
    expect(GOAL_SEND_Z).toBe(false);
  });
  it('W130 표지 높이: goal.state marks 에 z 가 있으면 그 z · 없으면(시뮬) 화면이 고른 z · 틀린 z(문자 · 범위 밖)는 없는 것', () => {
    const id = sendGoal('r7', { ...ASK, z: 1.1 })!;
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', marks: [{ x: 3.2, y: -1.05, yaw: null, state: 'current' }], index: 0 });
    expect(goalOf('r7')!.marks[0].z).toBe(1.1);
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', marks: [{ x: 3.2, y: -1.05, z: 0.95, yaw: null, state: 'current' }], index: 0 });
    expect(goalOf('r7')!.marks[0].z).toBe(0.95);
    for (const z of ['1', 20000]) {
      frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', marks: [{ x: 3.2, y: -1.05, z, yaw: null, state: 'current' }], index: 0 });
      expect(goalOf('r7')!.marks[0].z).toBe(0.95);
    }
  });
  it('조종권이 없으면 보내지 않음 · map 인데 판 · 층이 없으면 보내지 않음', () => {
    rtSet('r7', { lease: null });
    expect(sendGoal('r7', ASK)).toBeNull();
    rtSet('r7', { lease: 'L1' });
    expect(sendGoal('r7', { ...ASK, floor_id: null })).toBeNull();
    expect(sent).toEqual([]);
  });
  it('goal.state: planning 경로 한 번 → moving 남은 m 섬 한 줄 → 도착 4 초 뒤 글 없음', () => {
    const id = sendGoal('r7', ASK)!;
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'planning', reason: null, path: [[0, 0], [1, 0], [3.2, -1.05]], remaining_m: null, policy: 'start' });
    expect(goalOf('r7')!.path).toEqual([[0, 0], [1, 0], [3.2, -1.05]]);
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', reason: null, path: null, remaining_m: 12, policy: 'start' });
    expect(goalOf('r7')!.path).toHaveLength(3);   // path null = 마지막 것을 둔다
    expect(goalLine(goalOf('r7'))!.text).toBe('목표점으로 가는 중 · 남은 12.0 m');
    expect(goalBusy('r7')).toBe(false);
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'arrived', reason: null, path: null, remaining_m: 0, policy: 'start' });
    const g = goalOf('r7')!;
    expect(goalLine(g, g.at + 10)).toEqual({ text: GOAL_TEXT.arrived, tone: 'done' });
    expect(goalLine(g, g.at + GOAL_END_MS + 1)).toBeNull();
    expect(activeGoal('r7')).toBeNull();
  });
  it('POSTURE = 거절 아님(먼저 일어섬 글) · 멈춘 까닭마다 한 줄', () => {
    const id = sendGoal('r7', ASK)!;
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'planning', reason: 'POSTURE', path: null, remaining_m: null, policy: 'ame2' });
    expect(goalLine(goalOf('r7'))!.text).toBe(GOAL_TEXT.posture);
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'failed', reason: 'NO_PATH', path: null, remaining_m: null, policy: 'ame2' });
    expect(goalLine(goalOf('r7'))).toEqual({ text: GOAL_REASON.NO_PATH, tone: 'caution' });
    for (const k of ['HAND', 'STOP', 'REMOTE', 'LEASE_LOST', 'REPLACED', 'CANCELLED', 'BLOCKED', 'STALL', 'ZONE', 'NO_PATH', 'NO_POSE', 'MAP_MISMATCH', 'LATCHED']) expect(GOAL_REASON[k], k).toBeTruthy();
  });
  it('앞 목표(REPLACED)의 늦은 프레임은 새 목표를 바꾸지 않음', () => {
    const a = sendGoal('r7', ASK)!, b = sendGoal('r7', { ...ASK, x: 5 })!;
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: a, state: 'cancelled', reason: 'REPLACED' });
    expect(goalOf('r7')!.id).toBe(b); expect(goalOf('r7')!.state).toBe('sent');
  });
  it('판 1.1 (1): 거절 = reply ok:false error.code(같은 보내기 답) → 그 code 의 글', () => {
    sendGoal('r7', ASK);
    reply('조종권이 없습니다', 'LATCHED');
    expect(goalOf('r7')!.state).toBe('failed');
    expect(goalLine(goalOf('r7'))!.text).toBe(GOAL_REASON.LATCHED);
  });
  it('판 1.1 (2): id 없는 거절 reply 는 goal_id 로 짝 · robot 옛 이름으로 온 상태도 받음', () => {
    const id = sendGoal('r7', ASK)!;
    frame({ t: 'goal.state', robot: 'r7', goal_id: id, state: 'moving', remaining_m: 2.4 });
    expect(goalOf('r7')!.state).toBe('moving');
    frame({ t: 'reply', ok: false, goal_id: id, error: { code: 'NO_POSE', message: 'x' } });
    expect(goalOf('r7')!.state).toBe('failed'); expect(goalLine(goalOf('r7'))!.text).toBe(GOAL_REASON.NO_POSE);
  });
  it('Esc · 지우기 = goal.cancel 보내고 화면에서 바로 지움', () => {
    const id = sendGoal('r7', ASK)!;
    expect(cancelGoal('r7')).toBe(true);
    expect(sent[1]).toEqual({ t: 'goal.cancel', robot_id: 'r7', robot: 'r7', goal_id: id });
    expect(activeGoal('r7')).toBeNull(); expect(goalLine(goalOf('r7'))!.text).toBe(GOAL_REASON.CANCELLED);
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', remaining_m: 1 });
    expect(activeGoal('r7')).toBeNull();   // 늦은 moving 이 다시 살리지 않음
    expect(cancelGoal('r7')).toBe(false);
  });
  it('STOP(새 STOP 차례 · Space 도 같은 길) · 정지 잠금 · 리모컨 · 조종권 잃음 = 서버 답 전에 화면에서 지움', () => {
    sendGoal('r7', ASK); rtSet('r7', { stop: { n: 3 } });
    expect(goalOf('r7')!.reason).toBe('STOP'); expect(activeGoal('r7')).toBeNull();
    sendGoal('r7', ASK); rtSet('r7', { state: { latched: true } });
    expect(goalOf('r7')!.reason).toBe('STOP');
    rtSet('r7', { state: { latched: false } });
    sendGoal('r7', ASK); rtSet('r7', { state: { remote_held: true } });
    expect(goalOf('r7')!.reason).toBe('REMOTE');
    rtSet('r7', { state: {} });
    sendGoal('r7', ASK); rtSet('r7', { lease: null });
    expect(goalOf('r7')!.reason).toBe('LEASE_LOST');
  });
});

describe('W119 goal.ts = GOAL-API 판 1.2 여러 점', () => {
  const st = (id: string, p: Record<string, unknown>) => frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, ...p });
  it('가는 중에 또 찍기 = append:true · 같은 목록(goal_id 하나) · 화면에 기다리는 점 먼저 · 길 찾는 중이면 새 목록', () => {
    const a = sendGoal('r7', ASK)!;
    expect(sent[0].append).toBe(false);
    st(a, { state: 'moving', remaining_m: 5 });
    const b = sendGoal('r7', { ...ASK, x: 6 })!;
    expect(sent[1]).toMatchObject({ t: 'goal', goal_id: b, append: true, x: 6 });
    expect(goalOf('r7')!.id).toBe(a);
    expect(goalOf('r7')!.marks.map((m) => m.state)).toEqual(['current', 'pending']);
    // 다른 판이면 이어 붙이지 않음(새 목록)
    sendGoal('r7', { ...ASK, map_version_id: 'v2' });
    expect(sent[2].append).toBe(false); expect(goalOf('r7')!.marks).toHaveLength(1);
  });
  it('Delete(팀장 12/05 19:46) = 마지막 점부터 하나씩 빼기(goal.cancel last:true) · 지금 가는 점 하나만 남으면 목록째 취소', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5 });
    sendGoal('r7', { ...ASK, x: 6 }); sendGoal('r7', { ...ASK, x: 7 });
    expect(goalOf('r7')!.marks.map((m) => m.x)).toEqual([3.2, 6, 7]);
    sent.length = 0;
    expect(popGoal('r7')).toBe(true);
    expect(sent).toEqual([{ t: 'goal.cancel', robot_id: 'r7', robot: 'r7', goal_id: a, last: true }]);
    expect(goalOf('r7')!.marks.map((m) => m.x)).toEqual([3.2, 6]);
    expect(goalOf('r7')!.reqs).toHaveLength(1);
    expect(popGoal('r7')).toBe(true);
    expect(goalOf('r7')!.marks.map((m) => m.x)).toEqual([3.2]);
    expect(activeGoal('r7')).not.toBeNull();
    // 남은 점 = 지금 가는 점 하나 → 목록째 취소(goal.cancel · last 없음)
    expect(popGoal('r7')).toBe(true);
    expect(sent[2]).toEqual({ t: 'goal.cancel', robot_id: 'r7', robot: 'r7', goal_id: a });
    expect(activeGoal('r7')).toBeNull();
    expect(popGoal('r7')).toBe(false);
  });
  it('marks · index 받기 → 섬 한 줄 「목표점 2/3 · 남은 X.X m」 · 지남은 흐림(passed) · 도착 = 마지막 점 arrived', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 3, index: 1, marks: [{ x: 1, y: 0, yaw: null, state: 'passed' }, { x: 2, y: 1, yaw: null, state: 'current' }, { x: 3, y: 1, yaw: null, state: 'pending' }] });
    expect(goalLine(goalOf('r7'))!.text).toBe('목표점 2/3 · 남은 3.0 m');
    expect(drawMarks(goalOf('r7')!).map((m) => m.state)).toEqual(['passed', 'current', 'pending']);
    st(a, { state: 'arrived', remaining_m: 0, index: 2, marks: [{ x: 1, y: 0, state: 'passed' }, { x: 2, y: 1, state: 'passed' }, { x: 3, y: 1, state: 'passed' }] });
    expect(drawMarks(goalOf('r7')!).map((m) => m.state)).toEqual(['passed', 'passed', 'arrived']);
    expect(goalLine(goalOf('r7'))!.text).toBe(GOAL_TEXT.arrived);
  });
  it('이어 붙임 거절(reply ok:false · 그 요청 goal_id) = 그 점만 빼고 가던 목록은 그대로 · 섬에 까닭', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5 });
    const b = sendGoal('r7', { ...ASK, x: 9 })!;
    frame({ t: 'reply', ok: false, goal_id: b, error: { code: 'NO_PATH' } });
    const g = goalOf('r7')!;
    expect(g.id).toBe(a); expect(g.state).toBe('moving'); expect(g.marks).toHaveLength(1);
    expect(goalLine(g)!.text).toBe(GOAL_REASON.NO_PATH);
    expect(goalLine(g, g.note!.at + GOAL_END_MS + 1)!.text).toBe('목표점으로 가는 중 · 남은 5.0 m');
  });
  it('HAND(막대 · 키) = 목록 전체 끝 · cancelled HAND · 점 모두 지움', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5 }); sendGoal('r7', { ...ASK, x: 6 });
    st(a, { state: 'cancelled', reason: 'HAND' });
    expect(activeGoal('r7')).toBeNull();
    expect(goalLine(goalOf('r7'))).toEqual({ text: GOAL_REASON.HAND, tone: 'caution' });
  });
});

describe('W123 goal.ts = GOAL-API 판 1.3 (app-lx 01:27 · 01:41)', () => {
  const st = (id: string, p: Record<string, unknown>) => frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, ...p });
  const M2 = [{ x: 1, y: 0, yaw: null, state: 'current' }, { x: 2, y: 1, yaw: null, state: 'pending' }];
  it.each([['NO_PATH', '길 없음'], ['MAP_MISMATCH', '다른 지도'], ['NO_POSE', '위치 모름'], ['LATCHED', '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.']])('moving + reason %s = 섬 한 줄 「%s」 4 초 · 목록 · marks · 남은 m 그대로', (reason, text) => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5, index: 0, marks: M2 });
    const b = sendGoal('r7', { ...ASK, x: 9 })!;   // 이어 붙인 점(화면에 먼저 pending)
    expect(goalOf('r7')!.marks).toHaveLength(3);
    st(a, { state: 'moving', reason, remaining_m: 5, index: 0, marks: M2 });
    const g = goalOf('r7')!;
    expect(GOAL_REASON[reason]).toBe(text);
    expect(g.id).toBe(a); expect(g.state).toBe('moving'); expect(activeGoal('r7')).not.toBeNull();
    expect(g.marks.map((m) => [m.x, m.state])).toEqual([[1, 'current'], [2, 'pending']]);   // 서버 목록 그대로 · 받지 않은 이어 붙인 점만 빠짐
    expect(g.reqs).not.toContain(b);
    expect(goalLine(g)).toEqual({ text, tone: 'caution' });
    expect(goalLine(g, g.note!.at + GOAL_END_MS - 1)!.text).toBe(text);
    expect(goalLine(g, g.note!.at + GOAL_END_MS + 1)!.text).toBe('목표점 1/2 · 남은 5.0 m');   // 4 초 뒤 가는 중 줄로
    st(a, { state: 'moving', remaining_m: 4, index: 0, marks: M2 });   // 다음 moving(까닭 없음)은 글을 다시 켜지 않음
    expect(goalOf('r7')!.note!.at).toBe(g.note!.at);
  });
  it('이어 붙인 요청이 그 요청 goal_id 로 failed + LEASE_LOST = 「조종권 바뀜」 · 가는 목록은 그대로', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5 });
    const b = sendGoal('r7', { ...ASK, x: 9 })!;
    st(b, { state: 'failed', reason: 'LEASE_LOST' });
    const g = goalOf('r7')!;
    expect(g.id).toBe(a); expect(g.state).toBe('moving'); expect(g.marks).toHaveLength(1); expect(g.reqs).toEqual([]);
    expect(goalLine(g)).toEqual({ text: '조종권 바뀜', tone: 'caution' });
    // 가는 목록 자체의 LEASE_LOST 는 옛 글 그대로
    st(a, { state: 'failed', reason: 'LEASE_LOST' });
    expect(goalLine(goalOf('r7'))!.text).toBe(GOAL_REASON.LEASE_LOST);
  });
  it('failed + BAD_GOAL_OUTPUT = 목록 · 점 지움 · 섬 「목표 값 이상 · 멈춤」 4 초 · 잠금 줄 아님(주의)', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5, marks: M2 });
    st(a, { state: 'failed', reason: 'BAD_GOAL_OUTPUT' });
    const g = goalOf('r7')!;
    expect(activeGoal('r7')).toBeNull();   // 그릴 목록 · 점 없음
    expect(goalLine(g)).toEqual({ text: '목표 값 이상 · 멈춤', tone: 'caution' });
    expect(goalLine(g, g.at + GOAL_END_MS + 1)).toBeNull();
    expect(goalBusy('r7')).toBe(false);   // 막힘 없음 · 바로 다시 찍을 수 있음
    expect(sendGoal('r7', { ...ASK, x: 4 })).not.toBeNull();
  });
});

describe('W123 goal.ts LINK_LOST (mai 01:59)', () => {
  const st = (id: string, p: Record<string, unknown>) => frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, ...p });
  it('failed + LINK_LOST = 목록 · 점 · 길 지움 · 섬 「연결 끊김 · 목표 멈춤」 4 초 · 다시 붙어도 저절로 살지 않음', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5, path: [[0, 0], [1, 1]], marks: [{ x: 1, y: 0, yaw: null, state: 'current' }] });
    st(a, { state: 'failed', reason: 'LINK_LOST' });
    const g = goalOf('r7')!;
    expect(activeGoal('r7')).toBeNull();
    expect(goalLine(g)).toEqual({ text: '연결 끊김 · 목표 멈춤', tone: 'caution' });
    expect(goalLine(g, g.at + GOAL_END_MS + 1)).toBeNull();
    st(a, { state: 'moving', remaining_m: 4 });   // 늦은 moving 이 다시 살리지 않음
    expect(activeGoal('r7')).toBeNull();
  });
  it('내 소켓이 끊기면 프레임 없이도 화면에서 지움(LINK_LOST · 남은 고리 없음) · 조종권 잃음보다 먼저', () => {
    const a = sendGoal('r7', ASK)!;
    st(a, { state: 'moving', remaining_m: 5 });
    f.link.at = 'lost'; rtSet('r7', { lease: null });   // rt 는 끊길 때 lease 도 비움
    const g = goalOf('r7')!;
    expect(activeGoal('r7')).toBeNull(); expect(g.reason).toBe('LINK_LOST');
    expect(goalLine(g)!.text).toBe('연결 끊김 · 목표 멈춤');
  });
});

describe('판 1.5 goal.state nav · nav_why (HiPAN 묶음 12/05 · Codex final4 막음 1)', () => {
  it('START 목표가 모델 없음으로 격자 길이면 가는 줄 뒤에 까닭 · HiPAN 이면 그대로 · 옛 서버(칸 없음)도 그대로', () => {
    const id = sendGoal('r7', ASK)!;
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', reason: null, path: null, remaining_m: 12, policy: 'start', nav: 'grid', nav_why: 'hipan_not_installed' });
    expect(goalLine(goalOf('r7'))!.text).toBe('목표점으로 가는 중 · 남은 12.0 m · 격자 길 (HiPAN 모델 없음)');
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', reason: null, path: null, remaining_m: 11, policy: 'start' });
    expect(goalLine(goalOf('r7'))!.text).toBe('목표점으로 가는 중 · 남은 11.0 m · 격자 길 (HiPAN 모델 없음)');   // 칸 없는 프레임은 앞 값을 둔다
    frame({ t: 'goal.state', robot_id: 'r7', goal_id: id, state: 'moving', reason: null, path: null, remaining_m: 10, policy: 'start', nav: 'hipan', nav_why: 'ok' });
    expect(goalLine(goalOf('r7'))!.text).toBe('목표점으로 가는 중 · 남은 10.0 m');
  });
  it('까닭 글: 못 읽음 · 판 다름 · 관측 없음, AME-2 (원래 격자) 는 말하지 않음', () => {
    expect(navLine('grid', 'hipan_load_OSError')).toBe('격자 길 (HiPAN 모델 못 읽음)');
    expect(navLine('grid', 'hipan_sha_mismatch')).toBe('격자 길 (HiPAN 모델 판 다름)');
    expect(navLine('grid', 'hipan_obs_missing')).toBe('격자 길 (HiPAN 관측 없음)');
    expect(navLine('grid', 'hipan_gait_ame2')).toBeNull();
    expect(navLine('hipan', 'ok')).toBeNull();
    expect(navLine(undefined, undefined)).toBeNull();
  });
});
