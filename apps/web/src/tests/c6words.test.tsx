import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Event as RobotEvent } from '../../../contracts/ts';
import { api } from '../api';
import { App } from '../App';
import { POSE_WAIT_MS } from '../serverdrive';
import { REST_KEY } from '../robotact';
import { evText } from '../screens/history';
import { Settings } from '../screens/settings';
import chipCss from '../screens/u1.app.css?raw';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const operator = USERS.find((u) => u.id === 'u-park')!;
const robots = ROBOTS.map((r) => r.id === 'r7' ? { ...r, name: 'K-09', serverDrive: true, status: 'IDLE' as const, mission: undefined } : r);
const org = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30, sim_max_vx: 1.5 };
let root: Root | null, box: HTMLDivElement;
const $ = (s: string) => box.querySelector<HTMLElement>(s)!;
const click = (b: HTMLElement) => act(() => b.click());
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
function mount(child: React.ReactNode) {
  box = document.createElement('div'); document.body.append(box);
  const mounted = root = createRoot(box);
  act(() => mounted.render(child));
}
function unmount() { act(() => root?.unmount()); root = null; box?.remove(); }
afterEach(() => { unmount(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); location.hash = ''; });

it('폰 조작 설정은 동작을 설명하고 저장 권한과 속도 적용 범위를 한 번씩 보여 준다', async () => {
  vi.spyOn(api, 'settings').mockResolvedValue(org as Awaited<ReturnType<typeof api.settings>>);
  mount(<Settings user={operator} setMe={() => {}} refresh={() => {}} />);
  await act(async () => {});
  click($('#st-t-ctl'));
  const visibleText = () => [box.querySelector('.st-legend')?.textContent, box.querySelector('[data-st-edit-note]')?.textContent,
    ...[...$('#st-p-ctl').children].filter((e) => !(e as HTMLElement).hidden).map((e) => e.textContent)].join(' ');
  for (const model of ['공통', 'AME-2', 'START']) {
    click([...$('#st-p-ctl').querySelectorAll('button')].find((b) => b.textContent === model)!);
    const copy = visibleText();
    expect(copy).not.toMatch(/그 스틱 입력 0|AME-2 는 적용 안 됨|총괄만 고침|시뮬 모드·연결 상한 안에서만|조직 기준값은 총괄 운영 관리자만 바꿀 수 있습니다/);
    expect(copy).toContain('정지 버튼은 늘 오른쪽 아래에 있습니다.');
    expect(copy.match(/이 설정은 총괄 운영 관리자만 바꿀 수 있습니다\./g)).toHaveLength(1);
    expect(copy.match(/조종 모드와 연결 방식에 따라 속도가 더 낮을 수 있습니다\./g)).toHaveLength(1);
    const form = $('#st-p-ctl').querySelector('.st-scope:not([hidden]) form')!;
    const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.disabled).toBe(true);
    expect(document.getElementById(save.getAttribute('aria-describedby')!)?.textContent).toBe('이 설정은 총괄 운영 관리자만 바꿀 수 있습니다.');
  }
});

it('PC와 폰의 앉기 동작 결과가 오지 않으면 같은 안내가 나온다', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => ok(org) }) as never);
  const timeout = async (phone: boolean) => {
    vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: phone && !/prefers-color-scheme|portrait/.test(media), media, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    // 앞 시험 · PC 차례가 남긴 쉬는 자세 기억 (앉음) 을 지워 둘 다 선 자세에서 앉기를 누른다.
    // 남아 있으면 f5f331ff0 (앉은 채 앉기 = RiseSit, 팀장 12/06 05:46) 에 따라 「일어서기」 로 바뀌어 PC · 폰 비교가 순서에 따라 갈린다.
    sessionStorage.removeItem(REST_KEY('r7'));
    location.hash = phone ? '#/drive/r7' : '#/fleet';
    mount(<App user={operator} robots={robots} />);
    await act(async () => {});
    const ws = FakeWS.all.filter((w) => w.url.endsWith('/api/v1/ws')).pop()!;
    ws.auto = (m) => {
      ws.recv({ t: 'reply', id: m.id, ok: true });
      if (m.t === 'lease.take') {
        ws.recv(lease('r7', operator, `L${m.id}`));
        ws.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' });
      }
    };
    act(() => { ws.open(); ws.recv(state('r7', { stop_applied: true, latched: false })); });
    click(phone ? [...box.querySelectorAll('button')].find((b) => b.textContent === '조종')! : $('[data-u4-drive="take"]'));
    if (phone) tick(1000);
    act(() => ws.recv(state('r7', { stop_applied: true, latched: false })));
    tick(100);
    click($(phone ? '[data-act="Sit"]' : '[data-u4-act="Sit"]'));
    expect(ws.of('action')).toHaveLength(1);
    const elapsed = phone ? 10_100 : POSE_WAIT_MS + 100;
    tick(elapsed);
    return $(phone ? '[data-act-msg]' : '[data-u4-alert]')?.textContent?.trim();
  };
  const pc = await timeout(false);
  unmount();
  expect(await timeout(true)).toBe(pc);
  expect(pc).toBe('앉기 · 로봇에서 결과를 받지 못했습니다. 현장에서 로봇을 확인하세요.');
});

it('동작 요청 기록은 이전 서버 문장도 한국어 동작 이름과 완료 확인 상태로 보여 준다', () => {
  const event: RobotEvent = { id: 'e1', at: '2026-12-01T03:30:00Z', robot_at: null, category: 'SAFETY', severity: 'INFO',
    robot_id: 'r7', user_id: operator.id, run_id: null, code: 'GO2_ACTION', data: { action: 'Sit' },
    message: '12:30 박운영님이 K-09 동작 시험 Sit을 요청했습니다. 실제 동작 완료 확인 아님.' };
  expect(evText(event, 'ko')).toBe('박운영님이 K-09에 앉기 동작을 요청했습니다. 동작이 끝났는지는 확인되지 않았습니다.');
  expect(evText({ ...event, message: 'old record', message_code: 'GO2_ACTION', message_params: { person: '박운영', robot: 'K-09', action: 'Sit' } }, 'ko'))
    .toBe(evText(event, 'ko'));
  expect(evText({ ...event, message_code: 'GO2_ACTION', message_params: { person: 'Park', robot: 'K-09', action: 'Sit' } }, 'en'))
    .toBe('Park requested Sit for K-09. Completion is unconfirmed.');
});

it('가로 폰은 칩을 펼쳤을 때 이름 자리를 확보하고 안내 띠 앞에서 칩 폭을 제한한다', () => {
  expect(chipCss).toMatch(/\.u1d \.u1-chip\[aria-expanded="true"\]\{[^}]*gap:4px/);
  expect(chipCss).toContain('max-width:calc(var(--u1-notice-left) - 20px)');
  expect(chipCss).toMatch(/\.u1d \.u1-chip \.chipnum\{[^}]*text-overflow:ellipsis/);
  expect(chipCss).toContain('.u1d:has(.u1-chip[aria-expanded="true"]) .u1-says{margin-left:320px}');
});
