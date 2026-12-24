// 채용 데모 조각: 말풍선 자리 (가리킨 요소 · 머리줄을 덮지 않음) · 로그인 두 판의 설명과 영상 링크
import { afterEach, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { crewOf, DemoStart, fillNames, find, groupNames, PHONE_STEPS, readCrew, spot, STEPS, STOPPED } from '../demo';

const put = (cls: string, x: number, y: number, w: number, h: number) => {
  const e = document.createElement('div'); e.className = cls;
  e.getBoundingClientRect = () => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y, toJSON: () => ({}) });
  return e;
};
const hits = (s: { left: number; top: number }, W: number, H: number, x: number, y: number, w: number, h: number) =>
  s.left < x + w && s.left + W > x && s.top < y + h && s.top + H > y;
afterEach(() => { document.body.innerHTML = ''; });

it('말풍선은 머리줄 · 가리킨 요소 · keep 요소를 덮지 않는다', () => {
  Object.assign(window, { innerWidth: 1920, innerHeight: 1080 });
  const root = document.createElement('div'); root.className = 'proto';
  root.append(put('bar', 0, 0, 1920, 64), put('pane tl', 388, 712, 1508, 344)); document.body.append(root);
  const s = spot({ x: 1545, y: 615, w: 140, h: 52 }, 340, 190, '.pane.tl');
  expect(hits(s, 340, 190, 1545, 615, 140, 52)).toBe(false);
  expect(hits(s, 340, 190, 388, 712, 1508, 344)).toBe(false);
  expect(s.top).toBeGreaterThanOrEqual(64);
});

it('inside: 가리킨 요소 안의 빈 칸에 놓는다', () => {
  Object.assign(window, { innerWidth: 1920, innerHeight: 1080 });
  document.body.append(put('tile', 24, 204, 729, 386), put('tile', 767, 204, 729, 386), put('tile', 24, 610, 729, 386));
  const s = spot({ x: 24, y: 204, w: 1472, h: 792 }, 340, 160, '.tile', true);
  expect(s.left).toBeGreaterThanOrEqual(753); expect(s.top).toBeGreaterThanOrEqual(590);
});

it('데모 시작 설명과 영상 링크는 PC · 폰이 같다', () => {
  for (const phone of [false, true]) {
    const html = renderToStaticMarkup(<DemoStart phone={phone} />);
    expect(html).toContain('실제 로봇에는 연결하지 않습니다.'); expect(html).toContain('href="https://foothold-project.vercel.app/hiring-demo#/video"');
  }
});

it('숨긴 요소는 가리키지 않는다 (앱 알림이 뜬 동안의 머리줄 글)', () => {
  const a = put('a', 700, 10, 140, 30), b = put('b', 400, 450, 900, 90);
  a.style.visibility = 'hidden'; document.body.append(a, b);
  expect(find(['.a', '.b'])).toBe(b); expect(find(['.a'])).toBe(null);
});

it('마지막 단계는 되돌리는 시각을 글 안에 넣고 만든 말을 쓰지 않는다', () => {
  for (const steps of [STEPS, PHONE_STEPS]) {
    const say = (at: string | null) => (steps[steps.length - 1].text as (n: { at: string | null; busy: boolean; mine: boolean }) => string)({ at, busy: false, mine: false });
    expect(say('14:31')).toContain('14:31 에 처음 상태로'); expect(say(null)).toContain('30 분마다');
    for (const s of steps) expect(typeof s.text === 'string' ? s.text : s.text({ at: '14:31', busy: true, mine: false })).not.toMatch(/띠|샘플/);
  }
});

it('폰 2 단계: 말풍선이 조종할 로봇의 칸 (이름 · 조종) 을 덮지 않는다', () => {
  Object.assign(window, { innerWidth: 844, innerHeight: 390 });
  const cell = put('p4-bot', 13, 222, 409, 155); cell.dataset.p4Bot = 'r3'; document.body.append(cell);
  const s = spot({ x: 99, y: 331, w: 310, h: 36 }, 340, 224, PHONE_STEPS[1].keep?.replace('{bot}', 'r3'));
  expect(hits(s, 340, 224, 13, 222, 409, 155)).toBe(false);
  expect(s.top + 224).toBeLessThanOrEqual(390);
});

it('조종 단계: 다른 방문자가 조종 중이면 가져오기 대신 기다리거나 다른 로봇을 보게 한다', () => {
  const say = STEPS[3].text as (n: { at: null; busy: boolean; mine: boolean; taken?: boolean }) => string;
  const taken = say({ at: null, busy: false, mine: false, taken: true });
  expect(taken).toContain('다른 방문자가 조종하고 있습니다'); expect(taken).toContain('2 분'); expect(taken).toContain('데모 로봇 1 · 2');
  expect(say({ at: null, busy: true, mine: false, taken: false })).toContain('지금 임무 중입니다');
});

it('정지로 선 로봇을 임무 중이라고 쓰지 않고, 정지 안내는 운영에서는 사람이 푼다고 함께 쓴다', () => {
  for (const steps of [STEPS, PHONE_STEPS]) for (const s of steps) if (typeof s.text !== 'string') for (const busy of [true, false])
    expect(s.text({ at: null, busy, mine: false, still: true })).not.toMatch(/임무 중입니다|임무 중인/);
  const step = STEPS[3].text as (n: { at: null; busy: boolean; mine: boolean; still?: boolean }) => string;
  expect(step({ at: null, busy: true, mine: false, still: true })).toContain('정지해 있습니다');
  expect(STOPPED).toContain('데모에서는 2 분 뒤'); expect(STOPPED).toContain('운영에서는 사람이 풀 때까지 유지');
});

const NOW = { at: '21:30', busy: true, mine: false };
const texts = (steps: typeof STEPS) => steps.flatMap((s) => (typeof s.text === 'function'
  ? [s.text(NOW), s.text({ ...NOW, still: true }), s.text({ ...NOW, taken: true }), s.text({ ...NOW, busy: false, mine: true })] : [s.text]));

it('가이드 이름: 공개 데모 자료 (데모 로봇 1 · 2 · 시뮬 로봇 3) 에서는 글이 지금과 똑같다', () => {
  for (const t of [...texts(STEPS), ...texts(PHONE_STEPS)]) expect(fillNames(t, '시뮬 로봇 3', ['데모 로봇 1', '데모 로봇 2'])).toBe(t);
  for (const t of texts(STEPS)) expect(fillNames(t)).toBe(t);   // 로봇 목록을 아직 못 받았을 때
  expect(groupNames(['데모 로봇 1', '데모 로봇 2'])).toBe('데모 로봇 1 · 2');
});

it('가이드 이름: 운영 사본은 실제 이름으로, 많으면 줄이고 조사를 맞춘다', () => {
  const demos = ['K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07'];
  expect(groupNames(demos)).toBe('K-02 등 6 대');
  expect(groupNames(['K-02', 'K-03'])).toBe('K-02 · K-03');
  const first = STEPS[0].text as (n: typeof NOW & { crew?: ReturnType<typeof crewOf> }) => string;
  expect(fillNames(first(NOW), 'K-09', demos)).toContain('K-02 등 6 대 는 임무 중인 로봇입니다');
  // 첫 글은 그 순간 관제 타일 배지에서 센다: 대기 로봇이 섞이면 임무 중인 로봇만 이름 · 대수에 넣고 나머지는 한 구절
  expect(STEPS[0].crew).toBe(true);
  const tiles = [['K-03', 'run'], ['K-04', 'run'], ['K-05', 'paused'], ['K-06', 'run'], ['K-09', 'run'], ['K-02', 'idle'], ['K-07', 'charging']].map(([name, badge]) => ({ name, badge }));
  const c = crewOf(tiles)!;
  expect(c).toEqual({ run: ['K-03', 'K-04', 'K-05', 'K-06', 'K-09'], wait: 2 });
  const mixed = fillNames(first({ ...NOW, crew: c }), 'K-09', c.run);
  expect(mixed).toContain('K-03 등 5 대 는 임무 중인 로봇입니다. 나머지 2 대는 다음 임무를 기다리는 중입니다.');
  expect(mixed).not.toMatch(/K-02|K-07|7 대/);
  // 모두 임무 중이면 나머지 구절 없음 · 한 대만이면 이름과 조사 · 아무도 아니면 대수를 들지 않음 · 타일 전이면 대수 없는 글
  const full = crewOf(tiles.map((t) => ({ ...t, badge: 'run' })))!;
  expect(fillNames(first({ ...NOW, crew: full }), 'K-09', full.run)).toContain('K-03 등 7 대 는 임무 중인 로봇입니다. 임무를 수행하며');
  const one = crewOf([{ name: 'K-03', badge: 'run' }, { name: 'K-02', badge: 'idle' }])!;
  expect(fillNames(first({ ...NOW, crew: one }), 'K-09', one.run)).toContain('K-03 은 임무 중인 로봇입니다. 나머지 1 대는');
  expect(first({ ...NOW, crew: crewOf([{ name: 'K-02', badge: 'idle' }]) })).toContain('지금은 로봇들이 다음 임무를 기다리는 중입니다');
  expect(first({ ...NOW, crew: null })).not.toMatch(/\d+ 대|임무 중인/);
  expect(crewOf([])).toBeNull();
  const el = document.createElement('div');
  el.innerHTML = '<div class="proto"><div class="tile" data-t="K-03"><span data-badge="run"></span></div><div class="tile" data-t="K-02"><span data-badge="idle"></span></div></div>';
  expect(readCrew(el)).toEqual({ run: ['K-03'], wait: 1 });
  expect(fillNames(STEPS[1].text as string, 'K-09', demos)).toMatch(/^K-09 는 직접 조종해 볼 수 있는 로봇입니다/);
  expect(fillNames(STEPS[1].text as string, 'K-03', demos)).toMatch(/^K-03 은 /);
  const all = [...texts(STEPS), ...texts(PHONE_STEPS)].map((t) => fillNames(t, 'K-09', demos)).join('\n');
  expect(all).not.toMatch(/시뮬 로봇 3|데모 로봇 1/);
});
