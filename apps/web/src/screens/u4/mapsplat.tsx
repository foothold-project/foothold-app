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

/** start = 처음부터 켬: 로봇 탭 조종 「지도」 칸은 스캔 지도에 3DGS 가 있으면 그것이 기본 배경(팀장 12/06 15:27 · 실제 디지털 트윈). 지도 탭은 지금처럼 단추로 */
/** onBytes = 그리기를 부르는 쪽에 맡김(로봇 탭 실기 지도 칸: 받은 3DGS 를 Go2 뒤 2 m 3D 보기에 지도 → 오돔으로 맞춰 깐다 · 팀장 12/06 17:04). 끄거나 바뀌면 null */
export function MapSplat({ version, start = false, onBytes }: { version: string; start?: boolean; onBytes?: (bytes: ArrayBuffer | null) => void }) {
  const en = useLang() === 'en', canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>(start ? 'loading' : 'off');
  const on = status === 'loading' || status === 'ready';
  const give = useRef(onBytes); give.current = onBytes;
  const handed = !!onBytes;
  useEffect(() => {
    if (!on || !handed) return;
    const cancel = new AbortController();
    api.splat(version, cancel.signal).then((bytes) => { if (!cancel.signal.aborted) { give.current?.(bytes); setStatus('ready'); } },
      () => { if (!cancel.signal.aborted) setStatus('failed'); });
    return () => { cancel.abort(); give.current?.(null); };
  }, [on, version, handed]);
  useEffect(() => {
    if (!on || handed || !canvas.current) return;
    const el = canvas.current, cancel = new AbortController();
    const fail = () => { if (!cancel.signal.aborted) setStatus('failed'); };
    Promise.all([api.splat(version, cancel.signal), import('./splatview')])
      .then(([bytes, view]) => view.mountSplat(el, bytes, cancel.signal, fail))
      .then(() => { if (!cancel.signal.aborted) setStatus('ready'); }, fail);
    return () => cancel.abort();
  }, [on, version, handed]);
  return <>
    {on && !handed && <canvas ref={canvas} className="u4-splat" data-u4-splat={status} aria-hidden="true" />}
    <button type="button" className="g dk u4-splat-toggle" data-u4-splat-toggle aria-pressed={on}
      onClick={() => setStatus(on ? 'off' : 'loading')}>{en ? 'Photoreal surface' : '실사 표면'}</button>
    {status === 'loading' && <span className="g dk u4-splat-status" role="status">{en ? 'Loading photoreal surface…' : '실사 표면 받는 중…'}</span>}
    {status === 'failed' && <span className="g dk u4-splat-status" role="status">
      {en ? 'Could not open the photoreal surface. Showing the map.' : '실사 표면을 열 수 없어 지도를 표시합니다.'}
    </span>}
  </>;
}
