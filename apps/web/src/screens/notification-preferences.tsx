import { useEffect, useState } from 'react';
import { api } from '../api';
import { useLang } from '../lang';

const kinds = [
  ['BATTERY_LOW', '배터리 부족', 'Low battery'],
  ['LINK_LOST', '연결 끊김', 'Connection lost'],
  ['ROUTE_DEVIATION', '경로 이탈', 'Route deviation'],
  ['RUN_FAILED', '실행 실패', 'Mission failed'],
  ['RUN_COMPLETED', '실행 완료', 'Mission completed'],
] as const;

type Preferences = Record<string, boolean>;

export function NotificationPreferences({ cancel }: { cancel?: AbortSignal }) {
  const en = useLang() === 'en';
  const [prefs, setPrefs] = useState<Preferences | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    api.me(cancel).then(
      (me) => { if (mounted) setPrefs(me.notify_prefs ?? null); },
      (err: Error) => { if (mounted && !cancel?.aborted) { setPrefs(null); setError(err.message); } },
    );
    return () => { mounted = false; };
  }, [cancel]);

  async function change(kind: string, enabled: boolean) {
    setSaving(true);
    setError('');
    try {
      const me = await api.saveMe({ notify_prefs: { [kind]: enabled } }, cancel);
      if (me.notify_prefs?.[kind] !== enabled) {
        throw new Error(en ? 'The server did not confirm the change.' : '서버가 변경을 확인하지 않았습니다.');
      }
      setPrefs(me.notify_prefs);
    } catch (err) {
      if (!cancel?.aborted) setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return <div className="st-notice-prefs" translate="no">
    {prefs ? <div className="st-notice-list">
      {kinds.map(([kind, ko, english]) => {
        const label = en ? english : ko;
        const enabled = prefs[kind] !== false;
        return <label className="st-sw" key={kind}><span>{label}</span>
          <input type="checkbox" role="switch" aria-label={label} aria-checked={enabled} checked={enabled}
            disabled={saving} onChange={() => void change(kind, !enabled)} />
        </label>;
      })}
    </div> : !error && <p className="st-note" role="status">{prefs === null
      ? (en ? 'Notification preferences are unavailable on this server.' : '이 서버는 알림 종류 설정을 제공하지 않습니다.')
      : (en ? 'Loading notification preferences…' : '알림 설정을 불러오는 중…')}</p>}
    <p className="st-note">{en ? 'Applies to new inbox and device notifications. Stop requests and confirmations are always delivered.'
      : '새 알림부터 알림함과 기기에 적용됩니다. 정지 요청과 정지 확인은 항상 받습니다.'}</p>
    {error && <p className="fh-msg" role="alert">{error}</p>}
  </div>;
}
