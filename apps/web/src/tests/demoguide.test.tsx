// 채용 데모 조각: 말풍선 자리 (가리킨 요소 · 머리줄을 덮지 않음) · 로그인 두 판의 설명과 영상 링크
import { afterEach, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DemoStart, find, PHONE_STEPS, spot, STEPS, STOPPED } from '../demo';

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
