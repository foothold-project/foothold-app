import { useEffect, useRef, useState } from 'react';
import type { MapVersion } from '../../../../contracts/ts';
import { api } from '../../api';
import { useLang } from '../../lang';

// The integrated web branch can also run against servers from before A18.
export function splatKey(v: MapVersion | null) {
  if (!v || !('splat_sha256' in v) || typeof v.splat_sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(v.splat_sha256)) return null;
  return `${v.id}:${v.splat_sha256}`;
}

type Status = 'off' | 'loading' | 'ready' | 'failed';

export function MapSplat({ version }: { version: string }) {
  const en = useLang() === 'en', canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>('off');
  const on = status === 'loading' || status === 'ready';
  useEffect(() => {
    if (!on || !canvas.current) return;
    const el = canvas.current, cancel = new AbortController();
    const fail = () => { if (!cancel.signal.aborted) setStatus('failed'); };
    Promise.all([api.splat(version, cancel.signal), import('./splatview')])
      .then(([bytes, view]) => view.mountSplat(el, bytes, cancel.signal, fail))
      .then(() => { if (!cancel.signal.aborted) setStatus('ready'); }, fail);
    return () => cancel.abort();
  }, [on, version]);
  return <>
    {on && <canvas ref={canvas} className="u4-splat" data-u4-splat={status} aria-hidden="true" />}
    <button type="button" className="g dk u4-splat-toggle" data-u4-splat-toggle aria-pressed={on}
      onClick={() => setStatus(on ? 'off' : 'loading')}>3DGS</button>
    {status === 'loading' && <span className="g dk u4-splat-status" role="status">{en ? 'Loading 3DGS…' : '3DGS 받는 중…'}</span>}
    {status === 'failed' && <span className="g dk u4-splat-status" role="status">
      {en ? 'Could not open 3DGS. Showing the map.' : '3DGS를 열 수 없어 지도를 표시합니다.'}
    </span>}
  </>;
}
