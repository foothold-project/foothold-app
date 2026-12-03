import { useEffect, useState } from 'react';
import type { JointLogReplay } from '../../../contracts/ts';
import { FACE_LOWER_LEFT, Go2Figure, JOINTS } from '../go2model';
import { langPref } from '../lang';
import './simhistory.css';

/** Body tilt from vertical (deg) of a wxyz quaternion: the same measure as the server's peak tilt (records.quaternion_tilt). */
export function tiltDeg([w, x, y, z]: readonly number[]) {
  const n = Math.hypot(w, x, y, z) || 1, a = x / n, b = y / n;
  return (Math.acos(Math.min(1, Math.max(-1, 1 - 2 * (a * a + b * b)))) * 180) / Math.PI;
}

/** Playback uses the uploaded frame timestamps. The existing Go2 model draws its joints and tilt.
 *  t (seconds from the event): an outside clock drives the pose (PC record detail u8_2: the video and the
 *  replay share one time bar), so this draws no controls of its own, only the tilt at that moment. */
export function JointReplay({ log, at, t }: { log: JointLogReplay; at: string; t?: number }) {
  const [own, setTime] = useState(0), [playing, setPlaying] = useState(false);
  const offset = (Date.parse(log.start_at) - Date.parse(at)) / 1000;
  const time = t === undefined ? own : t - offset;
  const en = langPref() === 'en';
  const frames = log.frames;
  const end = frames[frames.length - 1]?.t ?? 0;
  const order = JOINTS.map((name) => log.joint_names.findIndex((joint) => joint === name));
  const valid = order.every((i) => i >= 0) && frames.length > 0 && frames.every(
    (frame, i) => frame.t >= (frames[i - 1]?.t ?? 0) && frame.base?.wxyz?.length === 4 && order.every((j) => Number.isFinite(frame.q[j])),
  );
  useEffect(() => {
    if (t !== undefined || !valid || !playing || end <= 0) return;
    let request = 0;
    const origin = performance.now() - time * 1000;
    const tick = (now: number) => {
      const next = Math.min(end, (now - origin) / 1000);
      setTime(next);
      if (next < end) request = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [playing, end, valid]);
  if (!valid) return <p className="u8-vwhy" role="status">{en ? 'No playable joint frames.' : '재생할 관절 프레임이 없습니다.'}</p>;
  const next = frames.findIndex((frame) => frame.t > time);
  const frame = frames[next < 0 ? frames.length - 1 : Math.max(0, next - 1)];
  const pose = { q: order.map((i) => frame.q[i]), wxyz: frame.base!.wxyz };
  // 그때 관절 온도(기록에 있을 때만 · JOINTS 순서로): 관절 색 · 가장 뜨거운 관절 값 (조정 12/03 17:22)
  const temps = frame.temps?.length === 12 ? order.map((i) => frame.temps![i] ?? null) : null;
  const hot = temps ? Math.max(...temps.filter((x): x is number => x !== null)) : -Infinity;
  const eventTime = time + offset;
  const position = `${eventTime > 0 ? '+' : ''}${eventTime.toFixed(1)} ${en ? 's' : '초'}`;
  const label = en ? 'Joint replay time' : '관절 재현 시각';
  const play = () => { if (time >= end) setTime(0); setPlaying(!playing); };
  const model = <div className="sim-joint-model">
    <Go2Figure pose={pose} showJoints={false} showTemps={!!temps} temps={temps} home={FACE_LOWER_LEFT}
      poseLabel={en ? 'Go2 pose from recorded joints' : '기록된 관절로 재현한 Go2 자세'} />
  </div>;
  if (t !== undefined) return <div className="sim-joint-replay" data-joint-replay data-joint-t={time.toFixed(2)}>
    {model}
    <div className="sim-joint-tilt" data-joint-tilt><small>{en ? 'Body tilt' : '몸 기울기'}</small><b>{Math.round(tiltDeg(frame.base!.wxyz))}°</b></div>
    {Number.isFinite(hot) && <div className="sim-joint-tilt" style={{ right: '130px' }} data-joint-temp><small>{en ? 'Hottest joint' : '관절 최고 온도'}</small><b>{hot} °C</b></div>}
  </div>;
  return <div className="sim-joint-replay" data-joint-replay>
    {model}
    <div className="sim-joint-controls">
      <button type="button" className="btn" disabled={end <= 0} onClick={play}>
        {en ? (playing ? 'Pause replay' : 'Play replay') : (playing ? '재현 멈춤' : '관절 재현')}
      </button>
      <input type="range" aria-label={label} aria-valuetext={position} min="0" max={end}
        step="0.01" disabled={end <= 0} value={time} onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} />
      <span>{position} · {log.rate_hz} Hz</span>
    </div>
  </div>;
}
