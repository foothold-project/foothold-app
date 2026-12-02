import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrgSettings, VoiceResult } from '../../../contracts/ts';
import { api } from '../api';
import { setLang, syncLang } from '../lang';
import { tabFromHash } from '../menu';
import { rt } from '../rt';
import { Settings } from '../screens/settings';
import { SettingsU9 } from '../screens/settingsu9';
import { setThemePref } from '../theme';
import { runVoiceCommand } from '../voice';
import { state } from './fakeWs';
import { USERS } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const admin = USERS.find((user) => user.role === 'ORG_ADMIN')!;
const operator = USERS.find((user) => user.role === 'OPERATOR')!;
const org = { lease_request_timeout_s: 10, link_loss_wait_s: 30, real_max_vx: 1.5, clip_retention_days: 30 } as OrgSettings;
let root: Root;
let host: HTMLDivElement;
let stopLang: () => void;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  stopLang = syncLang(host);
  vi.spyOn(api, 'settings').mockResolvedValue(org);
  vi.spyOn(api, 'robots').mockResolvedValue([]);
  vi.spyOn(api, 'users').mockResolvedValue([]);
  vi.spyOn(api, 'me').mockRejectedValue(new Error('offline test'));
  vi.spyOn(api, 'events').mockResolvedValue({ items: [], next_cursor: null });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  stopLang();
  setLang('ko');
  setThemePref('dark');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(phone = true, user = admin) {
  const props = { user, setMe: () => {}, refresh: () => {} };
  await act(async () => root.render(phone ? <Settings {...props} /> : <SettingsU9 {...props} initial="clip" />));
}

const get = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
const click = (element: HTMLElement) => act(async () => element.click());

it('폰에서 로봇 · 안전 · 기록과 클립을 u9 카드로 열고 고정 안전값을 바로 읽는다', async () => {
  await show();
  for (const tab of ['robot', 'safety', 'clip']) {
    await click(get(`#st-t-${tab}`));
    const panel = get(`#st-p-${tab}`);
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('.pane .ph .ttl')).toBeTruthy();
    expect(panel.querySelector('.lv-card, details')).toBeNull();
  }
  expect(get('#st-p-robot [data-u9-org="org"]')).toBeTruthy();
  expect(get('#st-p-safety [data-u9-real-table]').textContent).toContain('최고 속도까지');
  expect(host.querySelectorAll('input[name="clip_retention_days"]')).toHaveLength(1);
});

it('폰에서 보관 기간은 확인하기 전까지 저장하지 않고 기록 링크는 기록 탭으로 간다', async () => {
  const save = vi.spyOn(api, 'saveSettings').mockResolvedValue(org);
  await show();
  await click(get('#st-t-clip'));
  const form = get('#st-p-clip form');
  const submit = () => act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await submit();
  expect(save).not.toHaveBeenCalled();
  expect(get('#st-p-clip [data-save-warn]').textContent).toContain('30 일보다 오래된 영상');
  await click(get('#st-t-robot'));
  await click(get('#st-t-clip'));
  await submit();
  expect(save.mock.calls).toEqual([[{ clip_retention_days: 30 }, undefined]]);
  expect(tabFromHash(get<HTMLAnchorElement>('#st-p-clip a').hash, true)).toBe('history');
});

it('폰에서 조작을 통해 음성 명령 표를 열고 영어 판과 원문을 읽는다', async () => {
  await show(true, operator);
  expect(host.querySelector('#st-t-voice')).toBeNull();
  await click(get('#st-t-ctl'));
  await click(get('#st-p-ctl [data-open-voice-guide]'));
  expect(get('#st-t-ctl').getAttribute('aria-selected')).toBe('true');
  expect(get('[data-voice-guide]').textContent).toContain('움직이는 말은 바로 실행');
  act(() => setLang('en'));
  const guide = get('[data-voice-guide]');
  expect(guide.textContent).toContain('Robot commands');
  expect(guide.textContent).toContain('Yes, Sir');
  for (const [ko, en] of [['충전해', 'Return home'], ['임무 이어서 해', 'Resume']]) {
    const row = [...guide.querySelectorAll('.voice-command-panel li')].find((li) => li.textContent?.includes(ko));
    expect(row?.querySelector('[lang="en"]')?.textContent).toContain(en);
  }
  await click(get('#st-p-ctl [data-close-voice-guide]'));
  expect(host.querySelector('[data-voice-guide]')).toBeNull();
});

it.each([true, false])('기록과 클립의 밝기와 언어를 기기 설정으로 적용한다 (폰 %s)', async (phone) => {
  await show(phone);
  if (phone) await click(get('#st-t-clip'));
  const panel = get('.proto.u9[data-u9="clip"]');
  expect(panel.classList.contains('light')).toBe(false);
  if (phone) {
    await click(get('#st-t-view'));
    await click(get('input[name="st-theme"][value="light"]'));
    await click(get('input[name="st-language"][value="en"]'));
    await click(get('#st-t-clip'));
  } else {
    act(() => { setThemePref('light'); setLang('en'); });
  }
  expect(panel.classList.contains('light')).toBe(true);
  expect(panel.querySelector('.hd .ttl')?.textContent).toBe('Records & clips');
  // B5: PC 는 「기록으로 가기」 칸 대신 서버 저장 공간(폰은 그대로)
  if (phone) expect(panel.querySelector('a')?.textContent).toBe('Open Records');
  else expect(panel.querySelector('[data-u9-clip-space] .ttl')?.textContent).toBe('Server storage');
  act(() => { setThemePref('dark'); setLang('ko'); });
  expect(panel.classList.contains('light')).toBe(false);
  expect(panel.querySelector('.hd .ttl')?.textContent).toBe('기록과 클립');
});

it('영어 폰의 로봇 · 안전 · 기록과 클립 카드에 한국어 UI 글이 남지 않는다', async () => {
  await show();
  act(() => setLang('en'));
  for (const tab of ['robot', 'safety', 'clip']) {
    await click(get(`#st-t-${tab}`));
    const panel = get(`#st-p-${tab}`);
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    const left: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('[translate="no"], [hidden]') && /[가-힣]/.test(node.textContent ?? '')) {
        left.push(node.textContent?.trim() ?? '');
      }
    }
    expect(left, tab).toEqual([]);
  }
});

it('폰 사용자 기본 목록은 서버의 활성 사용자 이름과 로봇 대수를 표시한다', async () => {
  const roster = [
    { id: 'a', username: 'admin-test', display_name: '총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [] },
    { id: 'o', username: 'operator-a-test', display_name: '운영자 A', role: 'OPERATOR', locked: false, robot_ids: ['r1'] },
    { id: 'old', username: 'locked-test', display_name: '잠긴 사용자', role: 'OPERATOR', locked: true, robot_ids: [] },
  ] as Awaited<ReturnType<typeof api.users>>;
  vi.mocked(api.users).mockResolvedValue(roster);
  await show();
  await click(get('#st-t-users'));
  const list = get('#st-p-users .fh-list');
  expect(list.textContent).toContain('운영자 A');
  expect(list.textContent).toContain('로봇 1대');
  expect(list.textContent).not.toContain('locked-test');
  await click(get('#st-p-users [aria-expanded="false"]'));
  expect(list.textContent).toContain('locked-test');
  await click(get('#st-p-users [aria-expanded="true"]'));
  act(() => setLang('en'));
  expect(list.textContent).toContain('운영자 A');
  expect(list.textContent).toContain('Assigned robots: 1');
});

it.each([
  ['충전해', 'return'],
  ['Return home', 'return'],
  ['임무 이어서 해', 'resume'],
  ['Resume', 'resume'],
] as const)('인식 결과 %s를 받으면 바로 임무 명령으로 전달한다', (transcript, op) => {
  const id = 'fake-voice-robot';
  const robot = state(id, { run: { run_id: 'test-run', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 0, total: 1 } } });
  vi.spyOn(rt, 'get').mockReturnValue({ ...rt.get(id), lease: 'test-lease', state: robot });
  const send = vi.spyOn(rt, 'run').mockReturnValue(true);
  const result: VoiceResult = { transcript, command: op, run_op: op, drive: null, posture: null, stop_delivered: null };
  const say = vi.fn();
  runVoiceCommand(id, result, say, true);
  expect(send.mock.calls).toEqual([[id, op, { run_id: 'test-run' }]]);
  expect(say).toHaveBeenCalledWith(expect.stringContaining(transcript));
});

it('폰 알림 메뉴에서 누른 뒤에만 새 기기 알림을 등록한다', async () => {
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-only',
    toJSON: () => ({ endpoint: subscription.endpoint }),
  };
  const subscribe = vi.fn(async () => subscription);
  const worker = { active: {}, pushManager: { getSubscription: async () => null, subscribe } };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { serviceWorker: { register: async () => worker } }));
  const pubkey = btoa(String.fromCharCode(4, ...new Uint8Array(64))).replace(/=+$/, '');
  vi.spyOn(api, 'pushConfig').mockResolvedValue({ public_key: pubkey });
  const register = vi.spyOn(api, 'registerPush').mockResolvedValue(undefined);
  await show();
  expect(register).not.toHaveBeenCalled();
  await click(get('#st-t-alert'));
  expect(subscribe).not.toHaveBeenCalled();
  await click(get('#st-p-alert .fh-push-settings [role="switch"]'));
  expect(register.mock.calls).toEqual([[subscription.toJSON(), undefined]]);
  expect(get('#st-p-alert .fh-push-settings [role="switch"]').getAttribute('aria-checked')).toBe('true');
});
