import { useEffect, useState } from 'react';
import { api } from '../api';
import { useLang } from '../lang';
import './pushSettings.css';

const COPY = {
  ko: {
    label: '이 기기 알림', enable: '알림 켜기', disable: '알림 끄기', pending: '확인 중…',
    on: '이 기기에서 알림을 받습니다.', off: '이 기기의 알림이 꺼져 있습니다.',
    unavailable: '이 서버에서 기기 알림을 사용할 수 없습니다.',
    unsupported: '이 브라우저 또는 주소에서 기기 알림을 사용할 수 없습니다.',
    iphone: 'iPhone에서는 홈 화면에 추가한 FOOTHOLD를 열어 주세요.',
    denied: '이 브라우저의 사이트 권한에서 알림을 허용해 주세요.',
    failed: '이 기기의 알림 설정을 확인하지 못했습니다.', retry: '다시 시도',
    updateFailed: '알림 설정을 바꾸지 못했습니다. 다시 시도해 주세요.',
  },
  en: {
    label: 'Device notifications', enable: 'Enable notifications', disable: 'Disable notifications', pending: 'Checking…',
    on: 'Notifications are enabled for this device.', off: 'Notifications are disabled for this device.',
    unavailable: 'Device notifications are unavailable on this server.',
    unsupported: 'Device notifications are unavailable in this browser or on this address.',
    iphone: 'On iPhone, add FOOTHOLD to your Home Screen and open it from there.',
    denied: 'Allow notifications in your browser’s site permissions.',
    failed: 'Could not check notification settings for this device.', retry: 'Try again',
    updateFailed: 'Could not update notifications. Try again.',
  },
} as const;

type State = {
  kind: 'ready';
  registration: ServiceWorkerRegistration;
  subscription: PushSubscription | null;
  registered: boolean;
  key: Uint8Array;
  /** 열 때 다시 등록이 실패한 까닭(서버 글 · 없으면 null) */
  why: string | null;
} | { kind: 'pending' | 'unavailable' | 'unsupported' | 'iphone' | 'failed' };

function supportsPush() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function isIPhone() {
  return /iPhone|iPod|iPad/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function applicationKey(value: string) {
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0));
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error('Invalid Web Push public key');
  return bytes;
}

async function readyRegistration() {
  const registration = await navigator.serviceWorker.register(new URL('fh-push-sw.js', document.baseURI));
  if (registration.active) return registration;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Web Push service worker did not start')), 8000);
    });
    return await Promise.race([navigator.serviceWorker.ready, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function PushSettings({ cancel }: { cancel?: AbortSignal }) {
  const copy = COPY[useLang()];
  const [state, setState] = useState<State>({ kind: 'pending' });
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    if (!supportsPush()) {
      setState({ kind: isIPhone() ? 'iphone' : 'unsupported' });
      return;
    }
    async function load() {
      setState({ kind: 'pending' });
      try {
        const config = await api.pushConfig(cancel);
        if (!current || cancel?.aborted) return;
        if (!config.public_key) {
          setState({ kind: 'unavailable' });
          return;
        }
        const key = applicationKey(config.public_key);
        const registration = await readyRegistration();
        const subscription = await registration.pushManager.getSubscription();
        if (!current || cancel?.aborted) return;
        // 서버 config 에는 등록 여부가 없음(contracts PushConfig = public_key 뿐). 서버는 끝난 세션의 구독을 지우므로
        // 브라우저에 구독이 있으면 열 때 한 번 다시 등록(endpoint upsert · 권한 창 없음 · 조정 00:01). 다시 그려도 이 effect 는 cancel · retry 가 바뀔 때만
        let registered = false, why: string | null = null;
        if (subscription) {
          try { await api.registerPush(subscription.toJSON(), cancel); registered = true; }
          catch (e) { why = (e as Error)?.message || copy.updateFailed; }
          if (!current || cancel?.aborted) return;
        }
        setState({ kind: 'ready', registration, subscription, key, registered, why });
      } catch {
        if (current && !cancel?.aborted) setState({ kind: 'failed' });
      }
    }
    void load();
    return () => { current = false; };
  }, [cancel, retry]);

  const enabled = state.kind === 'ready' && state.registered && state.subscription !== null;
  const denied = state.kind === 'ready' && Notification.permission === 'denied';
  const blocked = state.kind !== 'ready' || busy || (denied && !enabled);
  const message = state.kind === 'ready'
    ? (busy ? copy.pending : denied ? copy.denied : enabled ? copy.on : copy.off)
    : copy[state.kind];
  const again = state.kind === 'failed' || state.kind === 'unavailable' || (state.kind === 'ready' && !!state.why);   // 서버가 다시 뜬 뒤 · 등록 실패 뒤 다시 읽기

  async function toggle() {
    if (state.kind !== 'ready' || busy || cancel?.aborted) return;
    setBusy(true);
    setFailed(false);
    try {
      if (enabled && state.subscription) {
        await api.removePush(state.subscription.endpoint, cancel);
        if (!cancel?.aborted) setState({ ...state, registered: false, why: null });
        await state.subscription.unsubscribe();
        if (!cancel?.aborted) setState({ ...state, subscription: null, registered: false, why: null });
      } else {
        if (state.subscription) await state.subscription.unsubscribe();
        cancel?.throwIfAborted();
        // Invoke subscribe directly from the click when permission is requested.
        const subscription = await state.registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: state.key,
        });
        cancel?.throwIfAborted();
        await api.registerPush(subscription.toJSON(), cancel);
        if (!cancel?.aborted) setState({ ...state, subscription, registered: true, why: null });
      }
    } catch {
      if (!cancel?.aborted) setFailed(true);
    } finally {
      if (!cancel?.aborted) setBusy(false);
    }
  }

  return <div className="fh-push-settings" translate="no">
    <div className="fh-row">
      <b className="fh-grow">{copy.label}</b>
      <button type="button" className="btn" role="switch" aria-label={copy.label} aria-checked={enabled}
        aria-disabled={blocked} disabled={blocked} title={blocked ? message : undefined}
        onClick={() => void toggle()}>{enabled ? copy.disable : copy.enable}</button>
      {again && <button type="button" className="btn" onClick={() => setRetry(retry + 1)}>{copy.retry}</button>}
    </div>
    <p className="lv-note" role="status">{message}</p>
    {state.kind === 'ready' && state.why && <p className="fh-msg" role="alert" data-push-why>{state.why}</p>}
    {failed && <p className="fh-msg" role="alert">{copy.updateFailed}</p>}
  </div>;
}
