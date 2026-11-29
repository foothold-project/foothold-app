import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { tabFromHash } from '../menu';
import { PushSettings } from '../screens/pushSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const key = btoa(String.fromCharCode(4, ...new Uint8Array(64))).replace(/=+$/, '');
const device = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/test-only',
  toJSON: () => ({ endpoint: device.endpoint, keys: { auth: 'synthetic', p256dh: 'synthetic' } }),
  unsubscribe: vi.fn(async () => true),
};

async function render() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<PushSettings />));
  return host;
}

function browser(existing: typeof device | null, registered = false) {
  const pushManager = {
    getSubscription: vi.fn(async () => existing),
    subscribe: vi.fn(async () => device),
  };
  const reg = { active: {}, pushManager };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'granted' });
  const register = vi.fn(async () => reg);
  Object.defineProperty(navigator, 'serviceWorker', { value: { register }, configurable: true });
  vi.spyOn(api, 'pushConfig').mockResolvedValue({ public_key: key, registered });
  return { pushManager, register };
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  Reflect.deleteProperty(navigator, 'serviceWorker');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('subscribes from the button and shows enabled after the server saves', async () => {
  const { pushManager, register } = browser(null);
  const saved = vi.spyOn(api, 'registerPush').mockResolvedValue(undefined);
  const view = await render();
  expect(register.mock.calls).toHaveLength(1);
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(view.querySelector('button')?.textContent).toBe('알림 켜기');
  await act(async () => view.querySelector('button')!.click());
  expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) });
  expect(saved).toHaveBeenCalledWith(device.toJSON(), undefined);
  expect(view.textContent).toContain('이 기기에서 알림을 받습니다.');
});

it('loads the saved device and removes it from the server and browser', async () => {
  browser(device, true);
  const remove = vi.spyOn(api, 'removePush').mockResolvedValue(undefined);
  const view = await render();
  expect(view.querySelector('button')?.textContent).toBe('알림 끄기');
  await act(async () => view.querySelector('button')!.click());
  expect(remove).toHaveBeenCalledWith(device.endpoint, undefined);
  expect(device.unsubscribe).toHaveBeenCalled();
  expect(view.textContent).toContain('이 기기의 알림이 꺼져 있습니다.');
});

it('shows a failed save and keeps the device disabled', async () => {
  browser(null);
  vi.spyOn(api, 'registerPush').mockRejectedValue(new Error('synthetic failure'));
  const view = await render();
  await act(async () => view.querySelector('button')!.click());
  expect(view.querySelector('[role="alert"]')).toBeTruthy();
  expect(view.querySelector('button')?.textContent).toBe('알림 켜기');
});

it('opens the settings route on both surfaces', () => {
  expect(tabFromHash('#/settings', true)).toBe('settings');
  expect(tabFromHash('#/settings', false)).toBe('settings');
});
