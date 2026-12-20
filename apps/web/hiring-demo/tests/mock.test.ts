import { describe, expect, it } from 'vitest';
import { MEET_AT, ROUTE, STORE_KEY, TTL_MS, fresh, load, reduce, save, type Action, type Demo } from '../src/mock';

const T0 = 1_000_000;
const last = (d: Demo) => d.log[d.log.length - 1];
const run = (acts: Action[], d: Demo = fresh(T0)) => acts.reduce((s, a, i) => reduce(s, a, T0 + (i + 1) * 1000), d);

describe('조종권 · 정지 우선 (방문자 탭 안 모의 규칙)', () => {
  it('조종권 없이 이동 입력은 거절하고 움직이지 않는다', () => {
    const d = run([{ t: 'select', id: 'A1' }, { t: 'move', dir: 'forward' }]);
    expect(d.motion).toBe('still');
    expect(d.reply?.tone).toBe('bad');
    expect(last(d)?.kind).toBe('reject');
  });
  it('조종권을 받으면 이동 입력을 받는다', () => {
    const d = run([{ t: 'select', id: 'A1' }, { t: 'lease' }, { t: 'move', dir: 'left' }]);
    expect(d.motion).toBe('left');
  });
  it('정지는 조종권 없이도 받아들이고, 정지 중 이동은 조종권이 있어도 거절한다', () => {
    const noLease = run([{ t: 'select', id: 'A1' }, { t: 'stop' }]);
    expect(noLease.stopped).toBe(true);
    const d = run([{ t: 'select', id: 'A1' }, { t: 'lease' }, { t: 'move', dir: 'forward' }, { t: 'stop' }, { t: 'move', dir: 'forward' }]);
    expect(d.stopped).toBe(true);
    expect(d.motion).toBe('still');
    expect(last(d)?.text).toContain('정지 중');
  });
  it('정지 풀기는 조종권이 있어야 한다', () => {
    const d = run([{ t: 'select', id: 'A1' }, { t: 'stop' }, { t: 'resume' }]);
    expect(d.stopped).toBe(true);
    expect(run([{ t: 'lease' }, { t: 'resume' }], d).stopped).toBe(false);
  });
});

describe('임무 · 예행 · 기록', () => {
  it('찬 칸에는 넣지 못하고 빈 칸에만 넣는다', () => {
    const busy = run([{ t: 'select', id: 'A1' }, { t: 'slot', slot: '13:00' }]);
    expect(busy.slot).toBeNull();
    expect(run([{ t: 'select', id: 'A1' }, { t: 'slot', slot: '10:00' }]).slot).toBe('10:00');
  });
  it('예행은 마주치는 지점에서 멈추고 까닭과 그 시점 상태를 기록한다', () => {
    let d = run([{ t: 'select', id: 'A1' }, { t: 'slot', slot: '10:00' }, { t: 'rehearse' }, { t: 'tick', progress: 0.2 }]);
    expect(d.rehearsal.status).toBe('running');
    d = reduce(d, { t: 'tick', progress: 0.9 }, T0 + 9000);
    expect(d.rehearsal.status).toBe('done');
    expect(d.rehearsal.stopAt).toBe(MEET_AT);
    expect(d.rehearsal.progress).toBeCloseTo(MEET_AT / (ROUTE.length - 1));
    const hit = last(d)!;
    expect(hit.kind).toBe('rehearsal-hit');
    expect(hit.snap).toMatchObject({ selected: 'A1', slot: '10:00' });
  });
  it('초기화는 첫 장면으로 돌린다', () => {
    const d = run([{ t: 'select', id: 'B2' }, { t: 'lease' }, { t: 'reset' }]);
    expect(d).toMatchObject({ selected: null, lease: false, step: 0, log: [] });
  });
});

describe('저장 · 만료 (탭 저장소만)', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
  it('이 데모 열쇠 하나에만 쓴다', () => {
    const s = mem();
    save(s, run([{ t: 'select', id: 'A2' }]));
    expect([...s.m.keys()]).toEqual([STORE_KEY]);
    expect(load(s, T0 + 5000).demo.selected).toBe('A2');
  });
  it('30 분이 지나면 새로 시작하고 알린다', () => {
    const s = mem();
    save(s, run([{ t: 'select', id: 'A2' }]));
    const r = load(s, T0 + TTL_MS + 1);
    expect(r.demo.selected).toBeNull();
    expect(r.note).toContain('30 분');
  });
  it('깨진 값 · 다른 판의 값은 버린다', () => {
    const s = mem();
    s.setItem(STORE_KEY, '{not json');
    expect(load(s, T0).demo.selected).toBeNull();
    s.setItem(STORE_KEY, JSON.stringify({ v: 9, started: T0, selected: 'A1' }));
    expect(load(s, T0).demo.selected).toBeNull();
  });
});
