// W15 11/30 라이브 bbe81d08: 같은 로봇이 화면마다 다른 상태(K-04 타일 「충전 중」 · 지도 보기 목록 「사람 조종」 · 로봇 탭 목록 「조종 중 · 운영자 B」, K-06 타일 「점검 중」 · 지도 보기 「대기」).
// 팀장 규칙: 상태 배지는 모든 로봇에 한 함수(tileBadge) · 같은 로봇은 모든 화면이 같은 말. 세 화면(관제 타일 배지 · 지도 보기 목록과 이름표 · 로봇 탭 목록 줄)의 첫 낱말이 같아야 한다.
// 충전 · 점검 중에 누가 조종권을 쥐고 있으면 타일 우선순위(점검 → 충전 → 임무 → 조종 중 → 대기)대로 충전 · 점검이 낱말이고 조종은 덧말
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';
import { api } from '../api';
import { pcBoard } from '../pcboard';
import { fleetView, GROUP, facts, stateWord, tileBadge, tilePad } from '../proto/u5';
import { railLine, otherLabels } from '../screens/u4/robotu4';
import { EN, EN_RULES } from '../lang.en';
import { setLang, syncLang } from '../lang';
import u5Css from '../proto/u5.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const base = { owner: 'u-park', ownerName: '박OO', battery: 90, seenAt: '04:40:00', online: true, sim: false } as const;
const ROB: Robot[] = [
  // 충전 중 + 다른 운영자가 조종권(입력 없음) · 서버 목록 status TELEOP(라이브 K-04)
  { ...base, id: 'k4', name: 'K-04', status: 'TELEOP', holder: { type: 'USER', id: 'u-lee', name: '운영자 B', driving: false } },
  // 점검 중(라이브 K-06)
  { ...base, id: 'k6', name: 'K-06', status: 'IDLE' },
  // 아무 일 없음
  { ...base, id: 'k8', name: 'K-08', status: 'IDLE' },
  // 임무 중 · 조종권 = 임무(RUN)
  { ...base, id: 'k3', name: 'K-03', status: 'RUNNING', mission: '야간 점검 B7 2/4', holder: { type: 'RUN', id: 'run-1', name: '운영자 A', driving: false } },
  // 충전 중 + 사람이 실제로 조종 입력 중(lease.driving)
  { ...base, id: 'k5', name: 'K-05', status: 'TELEOP', holder: { type: 'USER', id: 'u-lee', name: '운영자 C', driving: true } },
] as Robot[];
const AV = [
  { robot_id: 'k4', state: 'CHARGING' }, { robot_id: 'k6', state: 'MAINTENANCE', busy_label: '정기 점검' },
  { robot_id: 'k8', state: 'FREE' }, { robot_id: 'k3', state: 'BUSY', location_label: '큰 공장' }, { robot_id: 'k5', state: 'CHARGING' },
].map((a) => ({ robot_name: a.robot_id, busy_until: null, busy_slot_id: null, busy_label: null, battery_pct: 90, demo: true, sim: false, location_label: null, ...a }));
/** 기대: 타일 배지 낱말(대기 · 임무 전 → 「대기」) */
const WANT = { k4: '충전 중', k6: '점검 중', k8: '대기', k3: '임무 중', k5: '충전 중' } as const;

let root: Root | null = null, box: HTMLDivElement;
const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  pcBoard.on = true; fleetView.v = 'tiles';
  Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: 1080, configurable: true });
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  spies.push(vi.spyOn(api, 'availability').mockImplementation(() => Promise.resolve({ items: AV }) as never));
  spies.push(vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ day: '2026-11-30', tz: 'Asia/Seoul', slots: [] }) as never));
  spies.push(vi.spyOn(api, 'settings').mockImplementation(() => Promise.resolve({}) as never));
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); spies.splice(0).forEach((s) => s.mockRestore()); pcBoard.on = false; location.hash = ''; });

async function mount(hash: string, robots: Robot[] = ROB) {
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={robots} />); });
  const ws = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  act(() => {
    ws.open();
    for (const r of robots) ws.recv(state(r.id, { status: r.status, latched: false, ...(r.id === 'k3' ? { run: { run_id: 'run-1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 2, total: 4 } } } : {}) } as never));
  });
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const txt = (e: Element | null | undefined) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
const first = (s: string) => s.split(' · ')[0];

describe('[W15] 같은 로봇 = 세 화면 같은 상태 낱말', () => {
  it('관제 타일 배지 · 지도 보기 오른쪽 목록 · 지도 이름표 · 로봇 탭 목록 줄(충전 + 조종권 · 점검 · 대기 · 임무)', async () => {
    await mount('');
    const tile = Object.fromEntries(ROB.map((r) => [r.id, txt($(`.tile[data-robot="${r.id}"] .stb`))]));
    expect(tile).toEqual({ k4: '충전 중', k6: '점검 중', k8: '대기 · 임무 전', k3: '임무 중', k5: '충전 중' });
    act(() => { [...box.querySelectorAll<HTMLElement>('[aria-label="보기"] [role="button"]')][1].click(); });
    const list = Object.fromEntries(ROB.map((r) => [r.id, txt($(`.u5 .side .rrow[data-r="${r.name}"]`)?.querySelectorAll('small')[1])]));
    const mark = Object.fromEntries(ROB.map((r) => [r.id, first(txt($(`.u5 .mks .mk3[data-r3="${r.id}"] .lb small`)))]));
    expect(list).toEqual(WANT);
    expect(mark).toEqual(WANT);
    act(() => root?.unmount()); root = null; box.remove();
    pcBoard.on = false;   // 로봇 탭 = 시안 u4(옛 PC 판 아님 · robotu4 시험과 같음)
    await mount('#/fleet');
    const rail = Object.fromEntries(ROB.map((r) => [r.id, txt($(`.rail [data-robot-row="${r.id}"] small`)).split(' · ')[1]]));
    expect(rail).toEqual(WANT);
    // 덧말은 남김: 조종권을 쥔 사람 · 입력 중이면 「조종 중」, 임무 건 사람 이름
    expect(txt($('.rail [data-robot-row="k4"] small'))).toBe('데모 · 충전 중 · 조종권 · 운영자 B');
    expect(txt($('.rail [data-robot-row="k5"] small'))).toBe('데모 · 충전 중 · 조종 중 · 운영자 C');
    expect(txt($('.rail [data-robot-row="k3"] small'))).toBe('데모 · 임무 중 · 운영자 A');
    expect(txt($('.rail [data-robot-row="k6"] small'))).toBe('데모 · 점검 중');
  });
  it('railLine 은 받은 낱말(stateWord)을 둘째 마디로: 조종권이 있어도 충전 · 점검이 앞', () => {
    const k4 = ROB[0];
    expect(railLine(k4, 'u-kim', false, '충전 중').split(' · ')[1]).toBe('충전 중');
    expect(railLine({ ...k4, holder: { ...k4.holder!, driving: true } } as Robot, 'u-kim', false, '점검 중')).toBe('실제 · 점검 중 · 조종 중 · 운영자 B');
    expect(railLine({ ...k4, status: 'IDLE', holder: null } as Robot, 'u-kim', false, '대기')).toBe('실제 · 대기');
  });
  it('stateWord = tileBadge 글(대기 · 임무 전만 「대기」)', () => {
    const f = facts({ ...ROB[1] }, 'u-kim', new Map(), { demo: false, label: null, charging: false, job: { kind: 'maint', text: '점검' } });
    expect(stateWord(f)).toBe(tileBadge(f)!.text);
    const g = facts({ ...ROB[2] }, 'u-kim', new Map(), { demo: false, label: null, charging: false, job: null });
    expect([tileBadge(g)!.text, stateWord(g)]).toEqual(['대기 · 임무 전', '대기']);
  });
  it('K-15(팀장 12/04 18:43): 진행 중 실행이 점검 · 충전 · 교체보다 먼저(배지 · 바닥 · 낱말 한 규칙)', () => {
    const run = { run_id: 'run-15', status: 'MOVING', scenario_name: '순찰', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } };
    const k15 = { ...base, id: 'k15', name: 'K-15', status: 'RUNNING', run } as unknown as Robot;
    for (const av of [{ demo: true, label: null, charging: false, job: { kind: 'maint' as const, text: '정비' } },
      { demo: true, label: null, charging: true, job: null }, { demo: true, label: null, charging: false, job: { kind: 'swap' as const, text: '배터리 교체' } }]) {
      const f = facts(k15, 'u-kim', new Map(), av);
      expect([tileBadge(f)!.key, stateWord(f), f.charging, f.job, tilePad(f)]).toEqual(['run', '임무 중', false, null, null]);
    }
    const idle = facts({ ...k15, status: 'IDLE', run: null } as unknown as Robot, 'u-kim', new Map(), { demo: true, label: null, charging: false, job: { kind: 'maint', text: '정비' } });
    expect([tileBadge(idle)!.key, tilePad(idle)]).toEqual(['maint', 'check']);   // 실행이 없으면 예전대로 점검
  });
  it('영어: 새 낱말 · 덧말도 한글이 남지 않음', () => {
    const en = (t: string) => { for (const [re, f] of EN_RULES) { const g = re.exec(t); if (g) return f(g); } return t; };
    expect(en('실제 · 충전 중 · 조종권 · 운영자 B')).toBe('Real · Charging · Has control · 운영자 B');
    expect(en('데모 · 점검 중 · 조종 중 · 나')).toBe('Demo · Inspecting · Driving · me');
    expect(en('데모 · 다시 연결 중')).toBe('Demo · Reconnecting');
  });
});

describe('[W15 C] 경고 · 주의 수 = 지도 보기 경고 표시', () => {
  it('타일 머리 줄 수와 지도 보기 이름표 · 줄 경고 표시가 같은 함수(GROUP)에서', async () => {
    const L = [...ROB, { ...base, id: 'k9', name: 'K-09', status: 'ERROR' }, { ...base, id: 'k7', name: 'K-07', status: 'PAUSED' }] as Robot[];
    await mount('', L);
    const count = (k: string) => txt($(`[data-sum="${k}"] b`));
    const tilesBad = [...box.querySelectorAll<HTMLElement>('.tile.lv-bad, .tile.lv-crit')].map((e) => e.dataset.robot).sort();
    act(() => { [...box.querySelectorAll<HTMLElement>('[aria-label="보기"] [role="button"]')][1].click(); });
    const mapBad = [...box.querySelectorAll<HTMLElement>('.u5 .mks .mk3.r')].map((e) => e.dataset.r3).sort();
    expect(mapBad).toEqual(tilesBad);
    expect(count('경고')).toBe(String(mapBad.length));
    // 같은 facts 로 GROUP 경고 · 주의를 직접 세어도 같음
    const f = L.map((r) => facts(r, 'u-kim', new Map()));
    expect(mapBad.length).toBeGreaterThan(0);
    expect(f.filter(GROUP['경고']).length).toBe(mapBad.length);
    expect(f.filter(GROUP['주의']).length).toBeGreaterThan(0);
    expect(count('주의')).toBe(String(f.filter(GROUP['주의']).length));
  });
});

describe('[W15 B] 로봇 탭 작은 지도 이름표 겹침', () => {
  const box = (o: { x: number; y: number }, l: { text: string; at: string }) => {   // otherLabels 와 같은 폭 추정 · 자리
    const w = [...l.text].reduce((a, ch) => a + (/[\uac00-\ud7a3]/.test(ch) ? 15 : ch === ' ' ? 5 : 9), 0);
    return l.at === 'right' ? [o.x + 16, o.y - 12, o.x + 16 + w, o.y + 6] : l.at === 'left' ? [o.x - 16 - w, o.y - 12, o.x - 16, o.y + 6]
      : l.at === 'below' ? [o.x - w / 2, o.y + 12, o.x + w / 2, o.y + 30] : [o.x - w / 2, o.y - 30, o.x + w / 2, o.y - 12];
  };
  const nearMe = (q: number[], me: [number, number]) => { const dx = Math.max(q[0] - me[0], 0, me[0] - q[2]), dy = Math.max(q[1] - me[1], 0, me[1] - q[3]); return Math.hypot(dx, dy) < 66; };
  it('라이브 c5 꼴: 옆 로봇 이름표가 내 위치 원(시야 부채꼴 66)을 덮지 않음 · 칸 밖이면 이름만', () => {
    const me: [number, number] = [1600, 1000], k2 = { id: 'k2', x: 1548, y: 1042, name: 'K-02', word: '임무 중' };
    const l = otherLabels([k2], me).get('k2')!;
    expect(nearMe(box(k2, l), me)).toBe(false);
    expect(l.text).toBe('K-02 · 임무 중');
    // 작은 칸(왼쪽 끝이 점에서 70 px): 전체 글은 칸 밖이라 이름만 · 내 위치와 겹치지 않음
    const v = [1478, 880, 1730, 1080] as const, s = otherLabels([k2], me, v).get('k2')!;
    expect(nearMe(box(k2, s), me)).toBe(false);
    const q = box(k2, s);
    expect(q[0] >= v[0] && q[2] <= v[2] && q[1] >= v[1] && q[3] <= v[3]).toBe(true);
  });
  it('겹치지 않으면 그대로 오른쪽 · 붙은 두 로봇은 서로 덮지 않음', () => {
    expect(otherLabels([{ id: 'k2', x: 1000, y: 400, name: 'K-02', word: '임무 중' }], [1600, 1000]).get('k2')).toEqual({ text: 'K-02 · 임무 중', at: 'right' });
    const A = { id: 'a', x: 500, y: 500, name: 'K-02', word: '임무 중' }, B = { id: 'b', x: 520, y: 505, name: 'K-07', word: '임무 중' };
    const two = otherLabels([A, B], null), qa = box(A, two.get('a')!), qb = box(B, two.get('b')!);
    expect(qa[0] < qb[2] && qa[2] > qb[0] && qa[1] < qb[3] && qa[3] > qb[1]).toBe(false);
  });
});

describe('[W15 D] 지도 보기 오른쪽 줄 배터리 % 밝은 판 대비', () => {
  it('밝은 판은 보조 글 토큰 --mu2 · 어두운 판 값은 그대로', () => {
    const flat = u5Css.replace(/\s+/g, ' ');
    expect(flat).toContain('.proto.light .u5 .rrow em{color:var(--mu2)}');
    expect(flat).toContain('.u5 .rrow em{width:44px;text-align:right;font-style:normal;font-size:12.5px;color:rgba(232,235,240,.78);');
  });
});

describe('[GATE d279366c] W15 되돌림 세 가지', () => {
  it('1 · 3D 지도: 경고 시뮬 로봇 이름표는 시뮬 파랑이 아니라 경고 빨강(머리 줄 경고 수 = 빨간 이름표 수)', async () => {
    const L = [...ROB, { ...base, id: 'k1', name: 'K-01', status: 'ERROR', sim: true }, { ...base, id: 'k9', name: 'K-09', status: 'ERROR' }] as Robot[];
    await mount('', L);
    act(() => { [...box.querySelectorAll<HTMLElement>('[aria-label="보기"] [role="button"]')][1].click(); });
    const k1 = $('.u5 .mks .mk3[data-r3="k1"]')!;
    expect(k1.classList.contains('r')).toBe(true);
    expect(k1.classList.contains('sim')).toBe(false);
    expect(String(box.querySelectorAll('.u5 .mks .mk3.r').length)).toBe(txt($('[data-sum="경고"] b')));
  });
  it('2 · 영어: 로봇 탭 줄 낱말 = 공통 사전(관제 배지 · 지도 줄과 같은 영어)', () => {
    const en = (t: string) => { for (const [re, f] of EN_RULES) { const g = re.exec(t); if (g) return f(g); } return t; };
    for (const w of ['점검 중', '충전 중', '임무 중', '대기', '조종 중', '배터리 교체', '다시 연결 중', '연결 전', '임무 멈춤', '시뮬 중', '정지 잠금']) {
      expect(en(`데모 · ${w}`).split(' · ')[1]).toBe(EN[w]);
    }
  });
  it('3 · C14: 영어 지도 보기 오른쪽 줄의 임무 이름 · 현장 이름이 마디가 나뉘어 「Large Factory」 로', async () => {
    let stop: (() => void) | null = null;
    try {
      await mount('');
      stop = syncLang(box); act(() => setLang('en'));
      act(() => { [...box.querySelectorAll<HTMLElement>('[aria-label="보기"] [role="button"], [aria-label="View"] [role="button"]')][1].click(); });
      await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); });
      const place = txt($('.u5 .side .rrow[data-r="K-03"] [data-row-place]') ?? $('.u5 .side .rrow[data-r="K-03"]')?.querySelector('small'));
      expect(place).toContain('Large Factory');
      expect(place).not.toContain('큰 공장');
    } finally { stop?.(); act(() => setLang('ko')); }
  });
});

describe('GATE 1bacf9f4: 작은 칸 안 점의 이름표는 칸 안 · 칸 이름과 안 겹침', () => {
  const tw = (t: string) => [...t].reduce((a, ch) => a + (/[\uac00-\ud7a3]/.test(ch) ? 15 : ch === ' ' ? 5 : 9), 0);
  const lbox = (o: { x: number; y: number }, l: { text: string; at: string; dx?: number; dy?: number }) => {
    const w = tw(l.text), q = l.at === 'right' ? [o.x + 16, o.y - 12, o.x + 16 + w, o.y + 6] : l.at === 'left' ? [o.x - 16 - w, o.y - 12, o.x - 16, o.y + 6]
      : l.at === 'below' ? [o.x - w / 2, o.y + 12, o.x + w / 2, o.y + 30] : [o.x - w / 2, o.y - 30, o.x + w / 2, o.y - 12];
    return [q[0] + (l.dx ?? 0), q[1] + (l.dy ?? 0), q[2] + (l.dx ?? 0), q[3] + (l.dy ?? 0)];
  };
  const hit = (a: number[], b: readonly number[]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  for (const [W, H] of [[248, 150], [320, 194]] as const) for (const word of ['대기', 'Idle', '공정 순찰 A 1/4 중']) {
    const v = [0, 0, W, H] as const, cap = [0, 0, 104, 30] as const, me = [W / 2, H / 2] as const;
    const spots: [string, number, number][] = [['GATE 칸 이름 안', 14, 18], ['GATE 내 위치 옆', W / 2 - 30, H / 2 - 20],
      ['왼위', 4, 4], ['오위', W - 4, 4], ['왼아래', 4, H - 4], ['오아래', W - 4, H - 4], ['위', W / 2, 3], ['아래', W / 2, H - 3], ['왼', 3, H / 2], ['오', W - 3, H / 2]];
    it(`${W}×${H} · ${word}: 모서리 · 끝 · GATE 자리`, () => {
      for (const [n, x, y] of spots) {
        const o = { id: 'k4', x, y, name: 'K-04', word }, l = otherLabels([o], me, v, [cap]).get('k4')!, q = lbox(o, l);
        expect(q[0] >= 0 && q[1] >= 0 && q[2] <= W && q[3] <= H, `${n} ${JSON.stringify(l)} ${q}`).toBe(true);
        expect(hit(q, cap), `${n} ${JSON.stringify(l)}`).toBe(false);
      }
    });
    it(`${W}×${H} · ${word}: 세 로봇 뭉침(왼위 · 가운데 · 오아래)`, () => {
      for (const [cx, cy] of [[16, 20], [W / 2 - 40, H / 2], [W - 16, H - 14]]) {
        const items = [0, 1, 2].map((i) => ({ id: `k${i}`, x: cx + (i - 1) * 6, y: cy + (i % 2) * 6, name: `K-0${i + 2}`, word }));
        const m = otherLabels(items, me, v, [cap]);
        for (const o of items) { const q = lbox(o, m.get(o.id)!); expect(q[0] >= 0 && q[1] >= 0 && q[2] <= W && q[3] <= H && !hit(q, cap), `${o.id}@${cx},${cy} ${JSON.stringify(m.get(o.id))}`).toBe(true); }
      }
    });
  }
  it('점이 칸 밖이면 예전 규칙 · 큰 칸(피할 자리 없음)은 dx · dy 없음', () => {
    const v = [0, 0, 248, 150] as const;
    const out = otherLabels([{ id: 'k', x: -30, y: 40, name: 'K-04', word: '대기' }], null, v, [[0, 0, 104, 30]]).get('k')!;
    expect(out.dx).toBeUndefined(); expect(out.dy).toBeUndefined();   // 칸 밖 점은 당기지 않음(예전 규칙)
    const big = otherLabels([{ id: 'k', x: 4, y: 4, name: 'K-04', word: '대기' }], null, v).get('k')!;
    expect(big.dx).toBeUndefined(); expect(big.dy).toBeUndefined();
  });
});

describe('W37 작은 칸 이름표는 왼쪽 위 칸 이름(「지도」 · 시뮬 시점) 자리를 피함', () => {
  it('피할 자리를 주면 겹치던 오른쪽 자리 대신 겹치지 않는 자리 · 안 주면 그대로', () => {
    const k = { id: 'k4', x: 20, y: 20, name: 'K-04', word: '충전 중' }, v = [0, 0, 248, 150] as const, cap = [0, 0, 104, 30] as const;
    expect(otherLabels([k], null, v).get('k4')!.at).toBe('right');
    const l = otherLabels([k], null, v, [cap]).get('k4')!;
    const w = [...l.text].reduce((a, ch) => a + (/[\uac00-\ud7a3]/.test(ch) ? 15 : ch === ' ' ? 5 : 9), 0);
    const q = l.at === 'right' ? [36, 8, 36 + w, 26] : l.at === 'left' ? [4 - w, 8, 4, 26] : l.at === 'below' ? [20 - w / 2, 32, 20 + w / 2, 50] : [20 - w / 2, -10, 20 + w / 2, 8];
    expect(q[0] < cap[2] && q[2] > cap[0] && q[1] < cap[3] && q[3] > cap[1], JSON.stringify(l)).toBe(false);
  });
  it('작은 칸에서 빈 자리가 칸 밖뿐이면 칸 밖(잘려 안 보임) 대신 칸 안 이름만(내 위치 원 위 허용) · 큰 칸(피할 자리 없음)은 예전 그대로', () => {
    const k = { id: 'k4', x: 20, y: 60, name: 'K-04', word: '대기' }, me = [90, 70] as const, v = [0, 0, 248, 150] as const, cap = [0, 0, 104, 30] as const;
    const l = otherLabels([k], me, v, [cap]).get('k4')!;
    const w = [...l.text].reduce((a, ch) => a + (/[\uac00-\ud7a3]/.test(ch) ? 15 : ch === ' ' ? 5 : 9), 0);
    const q = l.at === 'right' ? [36, 48, 36 + w, 66] : l.at === 'left' ? [4 - w, 48, 4, 66] : l.at === 'below' ? [20 - w / 2, 72, 20 + w / 2, 90] : [20 - w / 2, 30, 20 + w / 2, 48];
    expect(q[0] >= v[0] && q[2] <= v[2] && q[1] >= v[1] && q[3] <= v[3], JSON.stringify(l)).toBe(true);
    expect(l.text).toBe('K-04');
    expect(otherLabels([k], me, v).get('k4')!.at).toBe('left');   // 피할 자리 없는 부름(큰 칸)은 바꾸지 않음
  });
});
