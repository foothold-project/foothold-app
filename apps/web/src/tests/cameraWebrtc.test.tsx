import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WebRtcCamera, retryAfter } from '../cameraWebrtc';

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

// W77 (app-lx 11/30): 서버 TURN 자격이 1 시간. 연결 중 만료 10 분 전에 같은 신호 경로로 다시 붙어 ready 의 새 자격을
// setConfiguration 으로 갈아 끼운다. 영상 트랙(srcObject)은 그대로 · JPEG 로 떨어지지 않음. 실패면 1 분 뒤 다시 · 만료면 JPEG.
async function turnHarness() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  vi.setSystemTime(new Date('2026-11-30T06:00:00Z'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const sockets: Socket[] = [];
  const peers: Peer[] = [];
  class Socket {
    readyState = 1;
    onmessage?: ((event: { data: string }) => void) | null;
    onclose?: (() => void) | null;
    send = vi.fn();
    close = vi.fn();
    constructor(readonly url: string) { sockets.push(this); }
    message(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
  }
  class Peer extends EventTarget {
    iceGatheringState = 'complete';
    localDescription = { sdp: 'v=0\r\n' };
    ontrack?: (event: { track: object }) => void;
    config: RTCConfiguration;
    addTransceiver = vi.fn();
    createOffer = async () => this.localDescription;
    setLocalDescription = vi.fn();
    setRemoteDescription = vi.fn();
    setConfiguration = vi.fn((config: RTCConfiguration) => { this.config = config; });
    getConfiguration = () => this.config;
    restartIce = vi.fn();
    close = vi.fn();
    constructor(config: RTCConfiguration) { super(); this.config = config; peers.push(this); }
  }
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('MediaStream', class {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  // 시험용 가짜 값 · 실제 자격 아님
  const ice = (minutes: number, id: string) =>
    [{ urls: 'turns:relay.invalid:5349', username: `${Math.floor(Date.now() / 1000) + minutes * 60}:${id}`, credential: 'test-only' }];
  await act(async () => root.render(<WebRtcCamera robot="real-go2" fallback={<img alt="가짜 JPEG" />} />));
  const video = host.querySelector('video')!;
  // 프레임은 currentTime 이 움직이는 것으로 본다 (requestVideoFrameCallback 없음)
  let t = 0;
  Object.defineProperty(video, 'readyState', { get: () => 4 });
  Object.defineProperty(video, 'currentTime', { get: () => (t += 0.04) });
  await act(async () => sockets[0].message({ type: 'ready', iceServers: ice(60, 'first') }));
  await act(async () => sockets[0].message({ type: 'answer', sdp: 'v=0\r\n' }));
  await act(async () => peers[0].ontrack?.({ track: new EventTarget() }));
  await act(async () => vi.advanceTimersByTime(500));
  const stream = video.srcObject;
  expect(stream).not.toBeNull();
  expect(host.querySelector('img')).toBeNull();
  const done = async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
  return { host, video, stream, sockets, peers, ice, done };
}

it('W77 refreshes the 1 h TURN credential at 50 min over the same signal path without dropping the video', async () => {
  const { host, video, stream, sockets, peers, ice, done } = await turnHarness();
  try {
    await act(async () => vi.advanceTimersByTime(49 * 60_000));
    expect(sockets).toHaveLength(1);   // 50 분 전에는 갱신 요청 없음
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(sockets).toHaveLength(2);   // 남은 10 분: 같은 경로로 한 번
    expect(sockets[1].url).toBe(sockets[0].url);
    const fresh = ice(60, 'second');
    await act(async () => sockets[1].message({ type: 'ready', iceServers: fresh }));
    expect(peers[0].setConfiguration).toHaveBeenCalledTimes(1);
    expect(peers[0].setConfiguration.mock.calls[0][0].iceServers).toEqual(fresh);
    expect(sockets[1].close).toHaveBeenCalled();   // offer 없이 닫아 자리를 돌려줌
    expect(sockets[1].send).not.toHaveBeenCalled();
    expect(peers).toHaveLength(1);
    expect(peers[0].close).not.toHaveBeenCalled();
    expect(sockets[0].close).not.toHaveBeenCalled();
    expect(video.srcObject).toBe(stream);
    expect(host.querySelector('img')).toBeNull();
    // 새 자격 기준으로 다음 갱신은 다시 50 분 뒤 · 그 사이 영상 유지
    await act(async () => vi.advanceTimersByTime(49 * 60_000));
    expect(sockets).toHaveLength(2);
    expect(host.querySelector('img')).toBeNull();
    expect(video.srcObject).toBe(stream);
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(sockets).toHaveLength(3);
  } finally {
    await done();
  }
});

it('W77 a failed refresh keeps the connection and retries; still no credential at expiry falls back to the JPEG', async () => {
  const { host, video, stream, sockets, peers, done } = await turnHarness();
  try {
    await act(async () => vi.advanceTimersByTime(50 * 60_000));
    expect(sockets).toHaveLength(2);
    await act(async () => sockets[1].onclose?.());   // 거절 · 끊김
    expect(video.srcObject).toBe(stream);
    expect(host.querySelector('img')).toBeNull();
    expect(peers[0].close).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(sockets).toHaveLength(3);   // 1 분 뒤 다시
    await act(async () => sockets[2].message({ type: 'ready', iceServers: [] }));   // 자격 없는 답도 실패
    expect(peers[0].setConfiguration).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(sockets).toHaveLength(4);
    await act(async () => vi.advanceTimersByTime(10_000));   // 답 없음 10 초 → 실패
    expect(sockets[3].close).toHaveBeenCalled();
    expect(host.querySelector('img')).toBeNull();
    // 이후 계속 실패하다 만료(60 분)에 이르면 지금 규칙대로 JPEG · 15 초 뒤 새로 붙음
    for (let i = 0; i < 7; i++) {   // 52:10 부터 매 분 다시 · 매번 끊김
      await act(async () => vi.advanceTimersByTime(60_000));
      await act(async () => sockets[sockets.length - 1].onclose?.());
    }
    expect(host.querySelector('img')).toBeNull();   // 59:10 · 아직 만료 전이라 영상 유지
    expect(video.srcObject).toBe(stream);
    await act(async () => vi.advanceTimersByTime(60_000));   // 60:00 넘김
    expect(host.querySelector('img')).not.toBeNull();
    expect(peers[0].close).toHaveBeenCalled();
    expect(video.srcObject).toBeNull();
    const count = sockets.length;
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(sockets).toHaveLength(count + 1);
  } finally {
    await done();
  }
});

// 팀장 12/06 15:27 · 8830 16:03: 신호 소켓(에이전트 없음 = 403)이 먼저 열려 카메라 JPEG 소켓을 뒤로 밀었음
it('ready 가 거짓이면 신호 소켓을 열지 않고 JPEG 만 · 참이 되면 연다 · 이어진 실패는 간격을 늘림', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const urls: string[] = [];
  vi.stubGlobal('WebSocket', class { readyState = 0; constructor(u: string) { urls.push(u); } close() {} send() {} });
  vi.stubGlobal('RTCPeerConnection', class {});
  const host = document.createElement('div'), root = createRoot(host);
  try {
    act(() => root.render(<WebRtcCamera robot="r7" fallback={<img alt="가짜 JPEG" />} ready={false} />));
    expect(urls).toEqual([]); expect(host.querySelector('img[alt="가짜 JPEG"]')).not.toBeNull();
    act(() => root.render(<WebRtcCamera robot="r7" fallback={<img alt="가짜 JPEG" />} ready />));
    expect(urls.filter((u) => u.endsWith('/camera-signal')).length).toBe(1);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
  expect([0, 1, 2, 3, 4].map(retryAfter)).toEqual([15000, 30000, 60000, 120000, 120000]);
});
