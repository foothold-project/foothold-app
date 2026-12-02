import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { api } from '../api';
import { en } from '../lang';
import { pcBoard } from '../pcboard';
import { fleetView } from '../proto/u5';
import controlCss from '../proto/u5.css?raw';
import { actionResultText } from '../screens/actiontrial';
import { controlPick } from '../screens/control';
import { OrgPage, Settings } from '../screens/settings';
import { SettingsU9 } from '../screens/settingsu9';
import missionCss from '../screens/missionsu6.css?raw';
import settingsCss from '../screens/settingsu9.app.css?raw';
import addCss from '../screens/u2/robot-add.css?raw';
import { AddModal } from '../screens/u2/pairflow';
import { FakeWS, state } from './fakeWs';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const admin = USERS.find((user) => user.id === 'u-kim')!;
const operator = USERS.find((user) => user.id === 'u-park')!;
const robots: Robot[] = Array.from({ length: 20 }, (_, i) => ({
  id: `r${i + 1}`, name: `K-${i + 1}`, owner: admin.id, ownerName: admin.name,
  battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', sim: i === 0,
}));

let root: Root;
let box: HTMLDivElement;
const find = (selector: string) => box.querySelector<HTMLElement>(selector)!;
const mouse = (el: HTMLElement, type: string, detail: number) =>
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, detail })); });
const double = (el: HTMLElement) => {
  mouse(el, 'click', 1);
  mouse(el, 'click', 2);
  mouse(el, 'dblclick', 2);
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false, media, addEventListener() {}, removeEventListener() {},
  }));
  pcBoard.on = false;
  fleetView.v = 'tiles';
  fleetView.who = undefined;
  location.hash = '#/control';
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  controlPick.set('');
  pcBoard.on = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  location.hash = '';
});

async function control(count = 2, latched = false) {
  const rows = robots.slice(0, count);
  act(() => root.render(<App user={admin} robots={rows} />));
  act(() => {
    FakeWS.last.open();
    for (const robot of rows) {
      const locked = latched && robot.id === 'r1';
      FakeWS.last.recv(state(robot.id, {
        status: locked ? 'STOP_LATCHED' : 'IDLE', latched: locked,
        battery: { soc: 70, updated_at: '' },
      }));
    }
  });
  await act(async () => {});
}

it('타일의 정지 잠금은 까닭이 있는 경고에 한 번만 표시한다', async () => {
  await control(2, true);
  const tile = find('.tile[data-robot="r1"]');
  expect(tile.querySelector('[data-warn-flag]')?.textContent).toContain('정지 잠금');
  expect(tile.textContent?.match(/정지 잠금/g)).toHaveLength(1);
  expect(tile.querySelector('.cv .ov')?.textContent).toBe('정면 보기');
  expect(en('정면 보기')).toBe('Front view');
});

it('동작 결과는 내부 번호 없이 거절 까닭을 한영으로 보여 준다', () => {
  const text = actionResultText({
    request_id: 'a', action: 'Sit', status: 'FAILED', code: 'SDK_REJECTED',
    sdk_code: 73, mode: null, enabled: null,
  });
  expect(text).toBe('앉기: 실패 · 로봇이 요청을 거부했습니다. 로봇 상태를 확인하세요');
  expect(en(text)).toBe('Sit: Failed · The robot rejected the request. Check the robot status');
});

it('로봇 접수 상태는 동작 성공으로 표시하지 않는다', () => {
  const text = actionResultText({
    request_id: 'a', action: 'Sit', status: 'SUCCEEDED', code: 'SDK_ACCEPTED',
    sdk_code: 0, mode: null, enabled: null,
  });
  expect(text).toBe('앉기: 접수 · 동작 결과는 현장에서 확인하세요');
  expect(en(text)).toBe('Sit: Accepted · Check the motion on site');
});

it('폰 비밀번호 안내는 공백만 설명한다', async () => {
  const change = vi.spyOn(api, 'password');
  act(() => root.render(<Settings user={operator} setMe={() => {}} refresh={() => {}} />));
  await act(async () => {});
  const form = find('form[aria-label="비밀번호 바꾸기"]');
  expect(form.textContent).toContain('비밀번호에 공백을 넣을 수 없습니다.');
  expect(form.textContent).not.toContain('STOP');
  expect(en('비밀번호에 공백을 넣을 수 없습니다.')).toBe('Passwords cannot contain spaces.');
  for (const [key, value] of Object.entries({ current: 'sample-old', next: 'sample next', again: 'sample next' })) {
    form.querySelector<HTMLInputElement>(`[name="${key}"]`)!.value = value;
  }
  act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(change).not.toHaveBeenCalled();
});

it('폰 로봇 설정은 수정 권한을 한 곳에서 알린다', async () => {
  vi.spyOn(api, 'settings').mockResolvedValue({ lease_request_timeout_s: 10 } as Awaited<ReturnType<typeof api.settings>>);
  await act(async () => root.render(<Settings user={operator} setMe={() => {}} refresh={() => {}} />));
  act(() => find('#st-t-robot').click());
  const pane = find('#st-p-robot');
  expect(pane.textContent).not.toContain('총괄만');
  const why = find('[data-st-edit-note]');
  expect(why.textContent).toBe('이 설정은 총괄 운영 관리자만 바꿀 수 있습니다.');
  const save = pane.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(save.disabled).toBe(true);
  expect(save.getAttribute('aria-describedby')).toBe(why.id);
});

it('설정 계정 칸은 같은 세로선, 오른쪽 로그인 기기는 같은 상단에서 시작한다', async () => {
  await act(async () => root.render(<SettingsU9 user={admin} setMe={() => {}} refresh={() => {}} initial="account" />));
  const account = find('[aria-label="내 계정"]');
  const activity = find('[aria-label="최근 활동"]');
  const devices = find('[aria-label="로그인 기기"]');
  expect([account.style.left, account.style.width]).toEqual([activity.style.left, activity.style.width]);
  expect(devices.style.top).toBe(account.style.top);
  expect(settingsCss).toMatch(/\.u9 \.u9-col\{[^}]*flex-direction:column/);
});

it('임무 목록·지도·배정 칸의 상단과 하단을 맞추고 아래 일정이 바깥 양끝을 맞춘다', async () => {
  location.hash = '#/missions';
  await act(async () => root.render(<App user={admin} robots={robots.slice(0, 1)} />));
  const left = find('[aria-label="임무 목록"].pane').style;
  const map = find('[aria-label="임무 지도"]').style;
  const right = find('.u6-schedule-side').style;
  // B4(팀장 16:38 시안): 왼쪽 임무 목록은 지도 위 끝부터 화면 아래까지 한 기둥(아래 일정 옆까지 내려감)
  expect([left.top, left.bottom]).toEqual([map.top, '24px']);
  expect([right.top, right.height]).toEqual([map.top, map.height]);
  expect(parseInt(map.left) - parseInt(left.left) - parseInt(left.width)).toBe(24);
  expect(parseInt(right.left) - parseInt(map.left) - parseInt(map.width)).toBe(24);
  expect(find('[aria-label="오늘 일정"].tl')).toBeTruthy();
  expect(missionCss).toMatch(/\.u6 \.tl\{[^}]*left:24px;right:24px/);
  expect(parseInt(right.left) + parseInt(right.width)).toBe(1920 - 24);
});

it('로봇 추가 본문과 하단 버튼을 같은 두 칸 격자에 둔다', () => {
  act(() => root.render(<div className="u4"><AddModal at="u2_connect" title="로봇 추가" close={() => {}}
    foot={<><button>취소</button><button>다음</button></>}>
    <section>왼쪽 칸</section><section>오른쪽 칸</section>
  </AddModal></div>));
  const body = find('.addf-cols');
  const foot = find('.addf-foot');
  expect(body.parentElement).toBe(foot.parentElement);
  expect([body.children.length, foot.children.length]).toEqual([2, 2]);
  expect(addCss).toMatch(/\.u4 \.addf-cols,\.u4 \.addf-foot\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:14px\}/);
});

it.each([10, 20])('%i대를 조로 나눈 타일과 작은 지도의 3D Top 배치를 유지한다', async (count) => {
  await control(count);
  expect(box.querySelectorAll('.wall .tile')).toHaveLength(8);
  expect(find('.page-controls span').textContent).toBe(`1 / ${Math.ceil(count / 8)}`);
  expect(box.querySelectorAll('.wall [data-fact]')).toHaveLength(32);
  mouse(find('.wall .tile'), 'click', 1);
  expect(box.querySelectorAll('[data-picked-cells] [data-fact]')).toHaveLength(0);
  expect(find('.mini').hasAttribute('data-mini-top')).toBe(true);
  expect(find('.mini').querySelector('[data-mini-img]')).toBeNull();
  expect(controlCss).toMatch(/\.mini\{[^}]*top_dark\.png/);
  expect(controlCss).toMatch(/\.light \.u5 \.mini\{[^}]*top_light\.png/);
});

it('고른 타일과 작은 지도 두 번 누름은 각각 로봇 탭과 그 로봇의 관제 지도를 연다', async () => {
  await control();
  const tile = find('.tile[data-robot="r2"]');
  mouse(tile, 'click', 1);
  expect(tile.getAttribute('aria-pressed')).toBe('true');
  double(find('.mini[data-to-map]'));
  expect(find('.u5 .big').dataset.focus).toBe('r2');
  expect(location.hash).toBe('#/control');
  act(() => find('[data-v="타일 보기"]').click());
  double(find('.tile[data-robot="r2"]'));
  await act(async () => {});
  expect(location.hash).toBe('#/fleet');
  expect(find('[data-robot-row="r2"]').getAttribute('aria-current')).toBe('true');
  expect(box.querySelector('main.u5')).toBeNull();
});

it('시뮬 속도 상한은 로봇 설정에서 빠지고 안전 › 속도 한도 표 안내 한 줄에만 쓴다(B5)', async () => {
  vi.spyOn(api, 'settings').mockResolvedValue({ sim_max_vx: 0.5, sim_key_vx: 0.4, sim_runner_vx: 0.4 } as Awaited<ReturnType<typeof api.settings>>);
  await act(async () => root.render(<OrgPage page="robot" user={admin} refresh={() => {}} />));
  expect(box.querySelector('[data-u9-org="simcap"]')).toBeNull();
  expect(box.querySelector('input[name="sim_max_vx"]')).toBeNull();
  await act(async () => root.render(<OrgPage page="safety" user={admin} refresh={() => {}} />));
  const speed = find('[data-u9-org="speed"]');
  expect(speed.textContent?.match(/로봇 모드 상한 안에서만/g)).toHaveLength(1);
  expect(speed.querySelector('input[name="sim_max_vx"]')).not.toBeNull();
});
