import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WebRtcCamera } from '../cameraWebrtc';

it('keeps the JPEG visible until a real frame, restores it on stall and reconnects', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const sockets: Socket[] = [];
  let frame: VideoFrameRequestCallback | undefined;
  let peer: Peer | undefined;
  const send = vi.fn();
  const close = vi.fn();
  class Socket {
    readyState = 1;
    onmessage?: (event: { data: string }) => void;
    send = send;
    close = close;
    constructor(readonly url: string) { sockets.push(this); }
    message(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
  }
  class Peer extends EventTarget {
    iceGatheringState = 'complete';
    localDescription = { sdp: 'v=0\r\n' };
    ontrack?: (event: { track: object }) => void;
    addTransceiver = vi.fn();
    createOffer = async () => this.localDescription;
    setLocalDescription = vi.fn();
    setRemoteDescription = vi.fn();
    close = vi.fn();
    constructor() { super(); peer = this; }
  }
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('MediaStream', class {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const fallback = <img alt="가짜 JPEG" />;
  try {
    await act(async () => root.render(<WebRtcCamera robot="real-go2" fallback={fallback} />));
    const video = host.querySelector('video')!;
    video.requestVideoFrameCallback = (callback) => { frame = callback; return 1; };
    video.cancelVideoFrameCallback = vi.fn();
    expect(host.querySelector('img')).not.toBeNull();
    expect(sockets[0].url).toMatch(/\/api\/v1\/robots\/real-go2\/camera-signal$/);
    await act(async () => sockets[0].message({ type: 'ready', iceServers: [] }));
    expect(peer?.addTransceiver).toHaveBeenCalledWith('video', { direction: 'recvonly' });
    expect(send).toHaveBeenCalledWith('.' + JSON.stringify({ type: 'offer', sdp: 'v=0\r\n' }));
    await act(async () => sockets[0].message({ type: 'answer', sdp: 'v=0\r\n' }));
    expect(peer?.setRemoteDescription).toHaveBeenCalled();
    await act(async () => peer?.ontrack?.({ track: new EventTarget() }));
    expect(host.querySelector('img')).not.toBeNull();
    await act(async () => frame?.(performance.now(), {} as VideoFrameCallbackMetadata));
    expect(host.querySelector('img')).toBeNull();
    await act(async () => vi.advanceTimersByTime(2250));
    expect(host.querySelector('img')).not.toBeNull();
    expect(peer?.close).toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(15000));
    expect(sockets).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

// mai 14:06: 서버 · Jetson 이 WebRTC 를 켜지 않았으면(신호 소켓이 바로 닫힘 · ready 가 안 옴) 지금 JPEG 화면 그대로 · 영상 칸은 보이지 않음
it('server or Jetson off: the signal socket closes or never says ready, so only the JPEG view shows', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const sockets: Off[] = [];
  const peers: unknown[] = [];
  class Off {
    readyState = 1;
    onclose?: () => void;
    onmessage?: (event: { data: string }) => void;
    send = vi.fn();
    close = vi.fn();
    constructor(readonly url: string) { sockets.push(this); }
  }
  vi.stubGlobal('WebSocket', Off);
  vi.stubGlobal('RTCPeerConnection', class { constructor() { peers.push(this); } });
  try {
    await act(async () => root.render(<WebRtcCamera robot="real-go2" fallback={<img alt="가짜 JPEG" />} />));
    const shown = () => {
      const v = host.querySelector('video')!;
      expect(host.querySelector('img')).not.toBeNull();
      expect(v.getAttribute('data-camera-webrtc')).toBe('waiting');
      expect(v.style.opacity).toBe('0');
      expect(host.querySelector('[data-u4-camtag]')).toBeNull();
    };
    shown();
    await act(async () => sockets[0].onclose?.());   // 서버에 경로 없음 · 거절
    shown();
    await act(async () => vi.advanceTimersByTime(15000));
    expect(sockets).toHaveLength(2);   // 15 초 뒤 다시 붙어 봄
    await act(async () => vi.advanceTimersByTime(20250));   // 열렸지만 ready 가 안 옴(Jetson 꺼짐) → 20 초 뒤 끊고 JPEG 유지
    shown();
    expect(peers).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
