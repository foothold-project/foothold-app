import { useEffect, useRef, useState, type ReactNode } from 'react';

const SIGNAL_PART = 4000;
const START_TIMEOUT = 20000;
const FRAME_TIMEOUT = 2000;
const RETRY = 15000;
/** 이어진 실패 n 번째 뒤 다시 시도까지(ms) */
export const retryAfter = (n: number) => Math.min(RETRY * 2 ** n, 120_000);
// TURN credentials (coturn use-auth-secret, username "<expiry unix>:<id>") last 1 h.
// Fetch fresh ones by reopening the same signal path 10 min before expiry and swap
// them in with setConfiguration, keeping the current tracks.
const REFRESH_BEFORE = 10 * 60_000;
const REFRESH_RETRY = 60_000;
const REFRESH_WAIT = 10_000;

/** Earliest expiry (ms) in the TURN REST usernames, or undefined when none carries one. */
export function turnExpiry(servers: unknown): number | undefined {
  if (!Array.isArray(servers)) return undefined;
  let at: number | undefined;
  for (const server of servers) {
    const match = typeof server?.username === 'string' ? /^(\d+):/.exec(server.username) : null;
    if (match) at = Math.min(at ?? Infinity, Number(match[1]) * 1000);
  }
  return at;
}

function gather(pc: RTCPeerConnection, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      pc.removeEventListener('icegatheringstatechange', changed);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const changed = () => { if (pc.iceGatheringState === 'complete') finish(); };
    pc.addEventListener('icegatheringstatechange', changed);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
    else changed();
  });
}

/** Use the JPEG view until actual video frames arrive and whenever they stall. */
/** ready = 신호를 시작해도 됨(기본 참). 로봇 탭은 JPEG 카메라 소켓이 첫 판을 받은 뒤(또는 못 받는다고 정해진 뒤)에 연다:
 *  Chrome 은 한 호스트에 연결 중인 WebSocket 을 하나씩만 두어, 먼저 연 신호 소켓(에이전트가 없으면 403)이 카메라 · 라이다 · 깊이 소켓을 뒤로 밀었음(팀장 12/06 15:27 · 8830 16:03 첫 그림 10.5 s) */
export function WebRtcCamera({ robot, fallback, onLive, ready = true }: { robot: string; fallback: ReactNode; onLive?: (live: boolean) => void; ready?: boolean }) {
  const el = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    onLive?.(live);
    return () => onLive?.(false);
  }, [live, onLive]);

  useEffect(() => {
    const video = el.current;
    if (!ready || !video || typeof RTCPeerConnection === 'undefined') return;
    let retry: number | undefined, fails = 0;
    let dispose: () => void = () => {};

    const start = () => {
      const abort = new AbortController();
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${protocol}://${location.host}/api/v1/robots/${encodeURIComponent(robot)}/camera-signal`;
      let ws: WebSocket;
      try { ws = new WebSocket(url); }
      catch { retry = window.setTimeout(start, RETRY); return; }
      let pc: RTCPeerConnection | undefined;
      let frame: number | undefined;
      let playing = false;
      let lastFrame = performance.now();
      let lastTime = -1;
      let offered = false;
      let answered = false;
      let expiry: number | undefined;
      let renew: number | undefined;
      let probe: WebSocket | undefined;

      const dropProbe = () => {
        if (!probe) return;
        probe.onopen = probe.onclose = probe.onerror = probe.onmessage = null;
        try { probe.close(); } catch { /* already closed */ }
        probe = undefined;
      };
      const plan = (delay?: number) => {
        window.clearTimeout(renew);
        if (expiry === undefined || abort.signal.aborted) return;
        const left = expiry - Date.now();
        if (left <= 0) { failed(); return; }   // never refreshed in time: back to the JPEG rule
        renew = window.setTimeout(refresh, Math.min(left, delay ?? Math.max(0, left - REFRESH_BEFORE)));
      };
      const refresh = () => {
        if (abort.signal.aborted || !pc) return;
        if (expiry !== undefined && expiry <= Date.now()) { failed(); return; }
        dropProbe();
        let next: WebSocket;
        try { next = probe = new WebSocket(url); }
        catch { plan(REFRESH_RETRY); return; }
        const miss = () => {
          if (probe !== next) return;
          dropProbe();
          plan(REFRESH_RETRY);
        };
        const wait = window.setTimeout(miss, REFRESH_WAIT);
        next.onclose = next.onerror = () => { window.clearTimeout(wait); miss(); };
        next.onmessage = ({ data }) => {
          window.clearTimeout(wait);
          if (probe !== next) return;
          try {
            const signal = JSON.parse(data);
            const at = turnExpiry(signal.iceServers);
            if (signal.type !== 'ready' || at === undefined || at <= Date.now() || !pc) throw new Error('No fresh TURN');
            // Ready without an offer: closing now frees the slot and the server sends nothing on.
            dropProbe();
            pc.setConfiguration({ ...pc.getConfiguration(), iceServers: signal.iceServers });
            expiry = at;
            plan();
          } catch {
            miss();
          }
        };
      };

      const close = () => {
        abort.abort();
        window.clearInterval(watch);
        window.clearTimeout(renew);
        dropProbe();
        if (frame !== undefined) video.cancelVideoFrameCallback(frame);
        ws.onclose = ws.onerror = ws.onmessage = null;
        if (pc) {
          pc.ontrack = pc.onconnectionstatechange = null;
          pc.close();
        }
        ws.close();
        video.srcObject = null;
      };
      dispose = close;
      const failed = () => {
        if (abort.signal.aborted) return;
        close();
        setLive(false);
        // 이어서 실패하면(신호 상대 에이전트 없음 = 서버 4410 · 브라우저엔 403) 다시 시도 간격을 늘림: 15 → 30 → 60 → 120 s. 시도마다 연결 중 자리를 잡아 다른 소켓을 밀었음
        retry = window.setTimeout(start, retryAfter(fails++));
      };
      const seen = () => {
        if (abort.signal.aborted) return;
        lastFrame = performance.now(); fails = 0;
        if (!playing) { playing = true; setLive(true); }
      };
      const presented = () => {
        if (abort.signal.aborted) return;
        seen();
        frame = video.requestVideoFrameCallback(presented);
      };
      const watch = window.setInterval(() => {
        if (video.srcObject && (!video.requestVideoFrameCallback || document.hidden)
          && video.readyState >= 2 && video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          seen();
        }
        if (performance.now() - lastFrame > (playing ? FRAME_TIMEOUT : START_TIMEOUT)) failed();
      }, 250);

      ws.onclose = ws.onerror = failed;
      ws.onmessage = async ({ data }) => {
        if (abort.signal.aborted) return;
        try {
          const signal = JSON.parse(data);
          if (signal.type === 'ready' && !pc && Array.isArray(signal.iceServers)) {
            expiry = turnExpiry(signal.iceServers);
            const peer = pc = new RTCPeerConnection({ iceServers: signal.iceServers });
            peer.onconnectionstatechange = () => {
              if (peer.connectionState === 'failed' || peer.connectionState === 'closed') failed();
            };
            peer.ontrack = ({ track }) => {
              if (abort.signal.aborted || video.srcObject) return;
              track.addEventListener('ended', failed, { once: true, signal: abort.signal });
              video.srcObject = new MediaStream([track]);
              if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(presented);
              void video.play().catch(failed);
            };
            peer.addTransceiver('video', { direction: 'recvonly' });
            await peer.setLocalDescription(await peer.createOffer());
            await gather(peer, abort.signal);
            if (abort.signal.aborted) return;
            const sdp = peer.localDescription?.sdp;
            if (!sdp || ws.readyState !== 1) throw new Error('Camera offer unavailable');
            const offer = JSON.stringify({ type: 'offer', sdp });
            if (new TextEncoder().encode(offer).length + Math.ceil(offer.length / SIGNAL_PART) > 48000) {
              throw new Error('Camera offer too large');
            }
            for (let start = 0; start < offer.length; start += SIGNAL_PART) {
              const end = start + SIGNAL_PART;
              ws.send((end < offer.length ? '+' : '.') + offer.slice(start, end));
            }
            offered = true;
          } else if (signal.type === 'answer' && pc && offered && !answered && typeof signal.sdp === 'string') {
            answered = true;
            await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
            plan();
          } else failed();
        } catch {
          failed();
        }
      };
    };
    setLive(false);
    start();
    return () => { window.clearTimeout(retry); dispose(); };
  }, [robot, ready]);

  return <>
    {!live && fallback}
    <video ref={el} className="dv-video" autoPlay muted playsInline aria-label="카메라" aria-hidden={!live}
      data-sd-cam={live ? '' : undefined} data-camera-webrtc={live ? 'live' : 'waiting'}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain',
        opacity: live ? 1 : 0, pointerEvents: 'none' }} />
    {live && <span className="g dk tag simtag" data-u4-simtag data-u4-camtag>앞 카메라</span>}
  </>;
}
