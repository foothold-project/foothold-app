// 실기 직결 조종 화면 배치(11-20 RB-PHONE-DIRECT-LOOK · RB-PHONE-LOOK-FIX): 큰 화면 = 라이다(새 점을 받을 때만) / 카메라, 작은 창 눌러 바꿈(바꿔도 영상 연결·3D 칸 유지),
// media 주소 없음 → 카메라만 안내·교환 없음, 라이다 대기·멈춤 → 큰 화면 카메라, 안전 글·미검증은 접어도 보임, 화면 글에 media/1 없음. 연결 준비는 realconnect.test.tsx 와 같은 가짜 서버·에이전트
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ROBOTS, USERS, phoneList } from './fixtures';
import { FakeWS, type Msg } from './fakeWs';
import { sim } from '../phone';
import { media, reasonText, BAD_WELCOME, NO_MEDIA, type Feed } from '../media';
import { plain, say, why } from '../realdrive';
import type { Found } from '../nearby';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 3D 칸(WebGL)은 jsdom 에 없다 — 같은 자리에 마운트 수·small 값을 세는 칸을 둔다. 마운트 1회 = WebGL 문맥 1개(RV-449 ②: 교환마다 새로 만들면 명령 주기가 끊김)
const l3 = vi.hoisted(() => ({ mounts: 0, smalls: [] as boolean[], ratios: [] as (number | undefined)[], go2: [] as unknown[] }));   // look = 점/상자(11-20 RB-UNITREE-LOOK-FIX)
vi.mock('../lidar3d', async (orig) => {
  const { useEffect } = await import('react');
  return { ...(await orig<object>()), Lidar3D({ small, ratio, look, go2 = null }: { small: boolean; ratio?: number; look?: string; go2?: unknown }) {
    l3.smalls.push(small); l3.ratios.push(ratio); l3.go2.push(go2);   // go2 = 받은 관절각·기울기(RV-466 1)
    useEffect(() => { l3.mounts++; }, [small]);   // lidar3d 는 small 이 바뀌면 WebGL 을 새로 만든다 — 같은 조건으로 센다
    return <div data-lidar3d="stub" data-l3-look={look} />;
  } };
});

const RID = 'r1', HOST = '192.168.123.18', LEASE = '33333333-3333-4333-8333-333333333333';
const found: Found = { key: 'mdns:go2', via: 'mdns', name: 'GO2-friday', host: HOST, port: 8765, rid: RID, agent: `ws://${HOST}:8765/phone/ws` };
const LIMITS = { vx_min: 0, vx_max: 1.5, vy_min: 0, vy_max: 0, wz_min: -0.5, wz_max: 0.5, commands: [[0, 0, 0], [0.5, 0, 0]] };
const cap = (ch: string, on: boolean) => ({ available: on, reason: on ? 'Ready' : 'RGB source is disabled', token: on ? ch[0].repeat(43) : null });
const MEDIA = { version: 'media/1', path: '/phone/media/ws', robot: RID, epoch: 1, episode_id: null, rgb: cap('rgb', true), external: cap('ext', false), lidar: cap('lidar', true) };
const welcome = (media?: unknown) => ({ t: 'hello', id: 'p1', robot: RID, proto: 'fh-phone/1', simulation: false, camera_token: null, limits: LIMITS, media,
  policy: { name: 'go2-sport', version: 'v1' }, ping_interval_ms: 1000, link_timeout_ms: 3000, lease_timeout_ms: 15000 });
const st = (p: Record<string, unknown> = {}) => ({ t: 'state', robot: RID, robot_id: RID, pose: null, speed: 0, battery: { soc: 70 }, latched: true, stop_gen: 1, stop_ref: 0,
  applied: [0, 0, 0], mode: 'IDLE', controller: null, controller_device: null, controller_connected: false, lease_id: null, stop_requested: false,
  posture: 'STAND', velocity: [0, 0, 0], echo: null, wall_time_ms: Date.now(), simulation: false, ...p });

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(1); else await new Promise((r) => setTimeout(r, 0)); });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click(); }); await flush(); };
/** 옛 「잠금 해제」 한 번 누름 = 「다시 시작」 → 확인 창 「일어서기」. 단추가 막혀 있으면(busy) 예전처럼 아무 일 없음 */
const unlockTap = async () => { const b = btn('다시 시작'); await click(b); if (!b!.disabled) await click($('[data-restart-go]')); };
const link = () => (window as { fhGo2Link?: { seq: string } }).fhGo2Link;

/** addr = 이 로봇의 media 주소가 있다고 둔다(지금 실기 경로는 robot_id 만 저장 — 주소 있는 경우는 앞으로의 길·시뮬 직결과 같음). exp = 출입증 남은 초 */
async function connected(media?: unknown, { addr = false as boolean | string, exp = 600 } = {}) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${url.replace(/^\/api\/v1/, '').split('?')[0]}`;
    const body = key === `POST /robots/${RID}/phone-pass` ? { token: 'pass-secret', exp: Math.floor(Date.now() / 1000) + exp, kid: 'k1' } : { items: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) FootholdApp/1.2.5-dev');
  location.hash = '#/drive';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={ROBOTS} />); });
  await flush();
  phoneList(box); await flush();   // 폰 첫 화면 = 내 로봇 화면(W78) · 옛 #/drive 목록은 메뉴 「로봇 연결」 로
  await click(btn('+ 로봇 연결하기'));
  await click(btn('주변 로봇 찾기'));
  const seq = $('[data-nearby-scan]')!.getAttribute('data-nearby-scan');
  act(() => { window.dispatchEvent(new CustomEvent('fh-nearby', { detail: { seq, scanning: false, items: [found], problems: [] } })); });
  await flush();
  await click([...box.querySelectorAll('.dv-card button')].find((b) => b.textContent?.includes('GO2-friday')));
  await click($('[data-real-connect]'));
  if (addr) (sim.get().robot as { agent_address?: string }).agent_address = typeof addr === 'string' ? addr : `ws://${HOST}:8765`;
  act(() => { window.dispatchEvent(new CustomEvent('fh-go2-link', { detail: { seq: link()!.seq, port: 40123, nonce: '0123456789abcdef0123456789abcdef' } })); });
  await flush();
  const a = FakeWS.all.find((w) => w.url.startsWith('ws://127.0.0.1:40123/') && !w.url.includes('media'))!;
  a.auto = ((m: Msg) => (m.t === 'lease.take' ? { lease_id: LEASE } : ['hello', 'cmd', 'ping', 'stop'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
  act(() => a.open()); await flush();
  act(() => a.recv(welcome(media))); await flush();
  act(() => a.recv(st())); await flush();
  return a;
}
const view = (ch: string) => $(`[data-real-view="${ch}"]`)!;
/** 작은 창 자리(가로 폰 기준 8,60 ~ 228,225) — jsdom 은 크기가 0 이라 교환 단추마다 붙인다(손가락을 단추 안·밖에서 뗀 것을 가림) */
const PIP = { left: 8, top: 60, width: 220, height: 165, right: 228, bottom: 225, x: 8, y: 60, toJSON() {} } as DOMRect;
beforeEach(() => { vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLButtonElement) { return this.matches('[data-real-swap]') ? PIP : ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect); }); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); sim.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); l3.mounts = 0; l3.smalls = []; l3.ratios = []; l3.go2 = []; });
/** media 저장소의 라이다 값만 바꿔 보인다(앱 중계 media 길이 없어 실제로는 받지 못함). lidar() 값(state·at·n)이 바뀔 때만 새 객체 — useSyncExternalStore 가 같은 값엔 같은 객체를 요구 */
function fakeLidar(lidar: () => Partial<Feed>) {
  const get = media.get.bind(media);
  let seen: unknown = null, key = '', out: ReturnType<typeof get> | null = null;
  vi.spyOn(media, 'get').mockImplementation(() => {
    const f = get(), p = lidar(), k = `${p.state}:${p.at}:${p.n}`;
    if (f !== seen || k !== key) { seen = f; key = k; out = { ...f, lidar: { ...f.lidar, ...p } }; }
    return out!;
  });
}
const XYZ = new Float32Array(9);
/** 실제 media 소켓을 여는 주소(phoneUrl 이 /phone/ws 만 받음) — media 저장소를 가짜로 두지 않는 시험용 */
const MEDIA_AT = `ws://${HOST}:8765/phone/ws`;
/** 열린 media 소켓 중 이 채널(hello 의 channel) — 아직 안 열린 것은 연다 */
async function mediaWs(ch: string) {
  for (const w of FakeWS.all.filter((x) => x.url.includes('/phone/media/ws') && x.readyState === 0)) { w.auto = null; act(() => w.open()); }   // 받기만 — 답 없음
  await flush();
  const ws = FakeWS.all.find((w) => w.readyState === 1 && w.sent.some((m) => m.t === 'media.hello' && (m as unknown as { channel: string }).channel === ch));
  expect(ws, `${ch} media 소켓 ${FakeWS.all.map((w) => w.url).join(' ')}`).toBeTruthy();
  return ws!;
}
const live = (p: Partial<Feed> = {}): Partial<Feed> => ({ state: 'live', why: '', at: Infinity, n: 500, xyz: XYZ, frame: 'lidar_link', ver: 1, ...p });
const ST = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };
/** id = 손가락(pointerId) — 두 손가락(멀티 터치)은 id 를 달리한다. jsdom 에 PointerEvent 가 없어 MouseEvent 에 pointerId 를 붙인다 */
const ptr = (el: Element, type: string, x: number, y: number, id?: number, kind = 'touch') => act(() => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  if (id != null) Object.defineProperties(e, { pointerId: { value: id }, isPrimary: { value: id === 1 }, pointerType: { value: kind } });
  el.dispatchEvent(e);
});
async function driving(a: FakeWS) {
  await click(btn('조종'));
  act(() => a.recv(st(ST))); await flush();
  await unlockTap();
  act(() => a.recv(st({ ...ST, latched: false }))); await flush();
}

describe('실기 직결 조종 화면 배치', () => {
  it('media 주소가 없는 실기 경로(지금 정상 연결): 큰 화면 = 카메라, 라이다 칸은 카메라만 안내뿐 — 3D·교환 단추 없음, 라이다를 받으려 하지 않음 (RV-449 ③)', async () => {
    const want = vi.spyOn(media, 'want');
    await connected(MEDIA);
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
    expect(view('lidar').className).toContain('pip');
    expect(view('lidar').hasAttribute('data-off')).toBe(true);
    expect(view('lidar').textContent).toBe('라이다 화면 없음 · 이 연결은 카메라만 보입니다');
    expect($('[data-real-swap]')).toBeNull();
    expect($('[data-lidar3d]')).toBeNull();
    expect(want.mock.calls.filter(([ch]) => ch === 'lidar')).toEqual([]);
  });

  it('새 점을 받는 중이면 큰 화면 = 라이다, 작은 창을 누르면 바뀜 — 두 칸·3D 칸은 다시 만들지 않음(1회 토큰·WebGL)', async () => {
    fakeLidar(() => live());
    await connected(MEDIA, { addr: true });
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('lidar');
    expect(view('lidar').className).toContain('big');
    expect(view('rgb').className).toContain('pip');
    const rgb = view('rgb').firstElementChild, l3d = $('[data-lidar3d]'), want = vi.spyOn(media, 'want');
    await click($('[data-real-swap="rgb"]'));
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
    expect(view('rgb').className).toContain('big');
    expect(view('lidar').className).toContain('pip');
    expect(view('rgb').firstElementChild).toBe(rgb);   // 같은 칸(다시 그리지 않음)
    expect($('[data-lidar3d]')).toBe(l3d);
    expect(want).not.toHaveBeenCalled();   // 받기 해지·다시 받기 0
    await click($('[data-real-swap="lidar"]'));
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('lidar');
    expect(l3.mounts).toBe(2);   // 본 3D 칸 + 지도 없는 실기의 지도 칸 3D(팀장 12/05) · 바꿔도 늘지 않음
    expect(new Set(l3.smalls)).toEqual(new Set([false]));   // 크기는 CSS 만 — small 이 바뀌면 lidar3d 가 WebGL 을 새로 만든다
    expect(new Set(l3.ratios.filter((x) => x !== undefined))).toEqual(new Set([1]));   // 지도 칸 빈 3D(12/05)는 LidarMap 기본 비율   // 픽셀 비율 1 — 큰 화면이 될 때 다시 그리는 비용이 명령 주기를 막지 않게(RV-455 1)
    // 11-20 RB-UNITREE-LOOK-FIX B: 큰 라이다 화면에서 «상자로 보기» = 같은 3D 칸의 모양만(다시 만들지 않음), 작은 창일 땐 단추 없음
    expect($('[data-lidar3d]')!.getAttribute('data-l3-look')).toBe('points');
    await click($('[data-real-look]'));
    expect($('[data-lidar3d]')!.getAttribute('data-l3-look')).toBe('boxes'); expect($('[data-real-look]')!.textContent).toBe('점으로 보기');
    expect(l3.mounts).toBe(2);
    await click($('[data-real-swap="rgb"]'));
    expect($('[data-real-look]')).toBeNull();
  });

  it('직결로 받은 관절 12개·기울기를 3D Go2 에 넘김 — 새 표본마다 따라가고, age_s 1.2·연결 끊김·1초 넘게 보고 없음이면 선 자세(null) (RV-466 1)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    fakeLidar(() => live());
    const a = await connected(MEDIA, { addr: true });
    const N = ['FR', 'FL', 'RR', 'RL'].flatMap((g) => ['hip', 'thigh', 'calf'].map((p) => `${g}_${p}_joint`));
    const info = (q: number[], w: number[], age = 0.02) => ({ source: 'GO2_DDS', attitude: { roll: 0, pitch: 0 }, error_code: 0, fallen: false, fallen_source: 'imu_tilt_estimate',
      joints: { received_at: new Date().toISOString(), age_s: age, names: N, positions: [0, 1, 2, 3].flatMap(() => q) }, quaternion: { received_at: new Date().toISOString(), age_s: age, wxyz: w } });
    const last = () => l3.go2[l3.go2.length - 1] as { q: number[]; wxyz: number[] } | null;
    expect(last()).toBeNull();   // 아직 robot_info 없음
    const t1 = [Math.cos(0.1), Math.sin(0.1), 0, 0], t2 = [Math.cos(0.25), Math.sin(0.25), 0, 0];
    act(() => a.recv(st({ robot_info: info([0.2, 1.0, -1.3], t1) }))); await flush();
    expect(last()?.q).toEqual([0, 1, 2, 3].flatMap(() => [0.2, 1.0, -1.3]));
    expect(last()?.wxyz[1]).toBeCloseTo(Math.sin(0.1));
    act(() => a.recv(st({ robot_info: info([0.5, 1.3, -1.0], t2) }))); await flush();
    expect(last()?.q).toEqual([0, 1, 2, 3].flatMap(() => [0.5, 1.3, -1.0]));
    expect(last()?.wxyz[1]).toBeCloseTo(Math.sin(0.25));
    act(() => a.recv(st({ robot_info: info([0.5, 1.3, -1.0], t2, 1.2) }))); await flush();
    expect(last()).toBeNull();   // 로봇 쪽 표본이 1초 넘게 묵음
    act(() => a.recv(st({ robot_info: info([0.5, 1.3, -1.0], t2) }))); await flush();
    expect(last()).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });   // 직결 보고가 1초 넘게 끊김
    expect(last()).toBeNull();
  });

  it('가짜 시계: 전진 스틱을 쥔 채 큰 화면을 여러 번 바꿔도 입력이 유지되고 명령이 50 ms 마다 그대로 (RV-449 ②)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fakeLidar(() => live());
    const a = await connected(MEDIA, { addr: true });
    await driving(a);
    const fwd = $('[aria-label="전후 조이스틱"]')!;
    fwd.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
    ptr(fwd, 'pointerdown', 50, 0);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(a.of('cmd').slice(-1)[0]).toMatchObject({ vx: 1.5 });
    const from = a.of('cmd').length;
    for (let i = 0; i < 6; i++) {
      await click($('[data-real-swap]'));
      await act(() => vi.advanceTimersByTimeAsync(100));
    }
    const during = a.of('cmd').slice(from);
    expect(during.length).toBeGreaterThanOrEqual(12);   // 600 ms+ ÷ 50 ms — 빠진 주기 없음
    expect(during.every((c) => c.vx === 1.5)).toBe(true);
    expect(l3.mounts).toBe(2);
    ptr(fwd, 'pointerup', 50, 0);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(a.of('cmd').slice(-1)[0]).toMatchObject({ vx: 0, wz: 0 });
  });

  it('라이다 대기·2초 넘은 옛 점이면 큰 화면 = 카메라, 다시 와도 저절로 돌아가지 않고(깜빡임 0) 작은 창을 눌러 돌아감 (RV-449 ④)', async () => {
    let at = performance.now(), state: Feed['state'] = 'wait';
    fakeLidar(() => (state === 'wait' ? { state } : live({ at })));
    const a = await connected(MEDIA, { addr: true });
    const poke = async () => { act(() => a.recv(st())); await flush(); };   // 다시 그리기(실제로는 1초마다 useTick)
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
    expect(view('lidar').textContent).toContain('라이다 기다리는 중');
    expect($('[data-real-swap]')).toBeNull();
    state = 'live'; at = performance.now(); await poke();
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('lidar');   // 처음 받으면 한 번 큰 화면으로
    at = performance.now() - 2500; await poke();
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
    expect(view('lidar').textContent).toContain('라이다 신호 없음');
    expect($('[data-real-swap]')).toBeNull();
    at = performance.now(); await poke();
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');   // 새 점이 다시 와도 그대로
    await click($('[data-real-swap="lidar"]'));
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('lidar');
    expect(l3.mounts).toBe(2);   // 대기·멈춤 동안에도 3D 칸은 그대로
  });

  it('화면 글에 내부 규약명(media/1)·영문 원문이 없음 — 라이다를 알리지 않는 로봇은 쉬운 말 (RV-449 ⑤)', async () => {
    await connected(undefined, { addr: true });
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
    expect(view('lidar').textContent).toBe(`라이다 신호 없음 · ${plain(NO_MEDIA)}`);
    expect(view('lidar').textContent).toContain('관측 영상을 알리지 않습니다');
    expect(box.textContent).not.toMatch(/media\/1/);
    expect(plain(BAD_WELCOME)).not.toMatch(/media/);
    expect(plain('받은 자료가 media/1 약속과 달라 연결을 닫았습니다')).toBe('받은 자료가 약속과 달라 연결을 닫았습니다');
    expect(plain('카메라가 꺼져 있습니다 (RGB source is disabled)')).toBe('카메라가 꺼져 있습니다');
    expect(plain('영상 연결 권한(10초·1회)이 끝났습니다')).toBe('영상 연결 권한(10초·1회)이 끝났습니다');
  });

  it('미검증·현장 비상 정지 수단 안내는 접힌 카드에도 보이고, 실효 상한만 접힘. 조종 시작·잠금 해제는 아래 띠 (RV-449 ①)', async () => {
    const a = await connected();
    expect($('[data-real-pill]')?.textContent).toBe('실기 · 미검증 · 정지 잠금 · GO2-friday · 배터리 70%');
    const info = $('[data-real-info]')!;
    expect(info.getAttribute('aria-expanded')).toBe('false');
    const un = $('[data-real-unverified]')!;
    expect(un.textContent).toContain('현장 비상 정지 수단');
    expect(un.closest('[hidden]')).toBeNull();
    expect($('[data-real-range]')?.textContent).toContain('후진 없음');
    expect($('[data-real-range]')!.closest('[hidden]')).not.toBeNull();
    await click(info);
    expect($('.rd-card-t')!.hidden).toBe(false);
    expect($('[data-real-band]')?.textContent).toBe('조종');
    await click(btn('조종'));
    act(() => a.recv(st(ST))); await flush();
    expect($('[data-real-band]')?.textContent).toBe('다시 시작');
    expect(box.querySelectorAll('.dv-stick')).toHaveLength(2);
    act(() => a.recv(st({ ...ST, latched: false }))); await flush();
    expect($('[data-real-band]')).toBeNull();
    expect($('[data-real-pill]')?.textContent).toContain('움직일 수 있음');
  });

  it('반납 실패·출입증 만료 임박이 겹쳐도 안전 글은 카드 맨 위에 다 있고 접힌 곳에 들어가지 않음 (RV-449 ①)', async () => {
    const a = await connected(undefined, { exp: 30 });
    await driving(a);
    a.auto = ((m: Msg) => (m.t === 'lease.release' ? null : ['hello', 'cmd', 'ping', 'stop'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
    await click($('[data-real-leave]'));
    await act(() => new Promise((r) => setTimeout(r, 2100)));
    await flush();
    const card = $('[data-real-card]')!, ps = [...card.children].filter((e) => e.matches('p'));
    expect(ps.map((e) => e.textContent)).toEqual([
      expect.stringContaining('조종권 반납을 확인하지 못했습니다'),
      expect.stringContaining('출입증'),
      expect.stringContaining('현장 비상 정지 수단'),
    ]);
    expect(ps.every((e) => !e.closest('[hidden]'))).toBe(true);
    expect(btn('다시 반납')).toBeTruthy();
  });
  it('두 번째 손가락: 전진 스틱을 쥔 채 작은 창을 누르면(click 없음, pointer 만) 가로·세로 각 4회 모두 바뀌고 스틱 입력은 그대로 (RV-454 1)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fakeLidar(() => live());
    const a = await connected(MEDIA, { addr: true });
    await driving(a);
    const fwd = $('[aria-label="전후 조이스틱"]')!;
    fwd.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
    ptr(fwd, 'pointerdown', 50, 0, 1);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const from = a.of('cmd').length;
    for (const _o of ['가로', '세로']) for (let i = 0; i < 4; i++) {
      const was = $('[data-real-drive]')!.getAttribute('data-main'), sw = $('[data-real-swap]')!;
      ptr(sw, 'pointerdown', 20, 80, 2); ptr(sw, 'pointerup', 20, 80, 2); await flush();   // 두 번째 손가락은 click 이 생기지 않는다
      expect($('[data-real-drive]')!.getAttribute('data-main')).not.toBe(was);
      await act(() => vi.advanceTimersByTimeAsync(100));
    }
    const during = a.of('cmd').slice(from);
    expect(during.length).toBeGreaterThanOrEqual(16);
    expect(during.every((c) => c.vx === 1.5)).toBe(true);   // 교환 손가락이 스틱 손가락과 섞이지 않음
    ptr(fwd, 'pointerup', 50, 0, 1);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(a.of('cmd').slice(-1)[0]).toMatchObject({ vx: 0, wz: 0 });
  });

  it('두 번째 손가락 STOP: 전진 스틱을 쥔 채 머리줄 STOP 을 누르면(click 없음, pointerdown 만) 즉시 정지 명령·전진 멈춤 — 두 번 (RV-456 1)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fakeLidar(() => live());
    const a = await connected(MEDIA, { addr: true });
    for (let round = 0; round < 2; round++) {
      if (!btn('조종')) { await unlockTap(); act(() => a.recv(st({ ...ST, latched: false }))); await flush(); }
      else await driving(a);
      const fwd = $('[aria-label="전후 조이스틱"]')!;
      fwd.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
      ptr(fwd, 'pointerdown', 50, 0, 1);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(a.of('cmd').slice(-1)[0]).toMatchObject({ vx: 1.5 });
      const n = a.of('stop').length, stop = $('[data-stop]')!;
      ptr(stop, 'pointerdown', 700, 20, 2); await flush();   // 정지는 누르는 순간 — 뗌·click 을 기다리지 않는다
      expect(a.of('stop').length).toBe(n + 1);
      ptr(stop, 'pointerup', 700, 20, 2); await flush();
      act(() => a.recv(st({ ...ST, latched: true, stop_gen: 2 + n }))); await flush();
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(a.of('stop').length).toBe(n + 1);
      expect(a.of('cmd').slice(-1)[0]).toMatchObject({ vx: 0, wz: 0 });   // 스틱은 아직 쥔 채 — 전진 멈춤
      ptr(fwd, 'pointerup', 50, 0, 1); await flush();
    }
  });

  it('STOP 확인 뒤 중계가 닫히면(Wi-Fi 끊김) 조종 화면도 「지금 상태는 알 수 없음 · 마지막으로 받은 보고」 (F-COM-02 · Codex 14239f0e)', async () => {
    const a = await connected(MEDIA, { addr: true });
    await driving(a);
    await click($('[data-stop]'));
    act(() => a.recv(st({ ...ST, latched: true, stop_gen: 2, applied: [0, 0, 0] }))); await flush();
    expect(box.textContent).toContain('■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.');
    expect(box.textContent).not.toContain('지금 상태는 알 수 없습니다');
    act(() => { window.dispatchEvent(new CustomEvent('fh-go2-link', { detail: { seq: link()!.seq, why: 'wifi_lost' } })); }); await flush();
    expect(sim.get().link?.at).not.toBe('open');
    expect(box.textContent).toContain('지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.');
  });
  it('STOP 뒤 끊김 → 다시 연결한 새 연결의 보고 → 또 끊김: 「마지막으로 받은 보고」 가 아니라 확인 못 함 (reviewer 14239f0e)', async () => {
    const a = await connected(MEDIA, { addr: true });
    await driving(a);
    await click($('[data-stop]'));
    act(() => a.drop(1006)); await flush();
    await click(btn('다시 연결'));
    act(() => { window.dispatchEvent(new CustomEvent('fh-go2-link', { detail: { seq: link()!.seq, port: 40123, nonce: '0123456789abcdef0123456789abcdef' } })); });
    await flush();
    const b = FakeWS.all.filter((w) => w.url.startsWith('ws://127.0.0.1:40123/') && !w.url.includes('media')).pop()!;
    expect(b).not.toBe(a);
    b.auto = a.auto;
    act(() => b.open()); await flush();
    act(() => b.recv(welcome(MEDIA))); await flush();
    act(() => b.recv(st({ latched: true, stop_gen: 9, applied: [0, 0, 0] }))); await flush();
    act(() => b.drop(1006)); await flush();
    expect(box.textContent).toContain('■ 정지 요청을 보냈지만 로봇 확인 전에 연결이 끊겼습니다. 멈췄는지 알 수 없습니다. 리모컨이나 현장에서 멈추세요.');
    expect(box.textContent).toContain('마지막으로 받은 보고(새 연결): 로봇 잠김 · 출력 0');   // 새 연결의 가장 새 보고(app-lx 08:44) · 옛 STOP 의 확인은 아님
    expect(box.textContent).not.toContain('마지막으로 받은 보고:');
  });
  it('STOP 한 번 누름 = 정지 한 번: 마우스(pointerdown + click), 키보드(Enter = click 만) 각 1회 (RV-456 1)', async () => {
    const a = await connected(MEDIA, { addr: true });
    await driving(a);
    const stop = $('[data-stop]')!, n = a.of('stop').length;
    ptr(stop, 'pointerdown', 700, 20, 1, 'mouse'); ptr(stop, 'pointerup', 700, 20, 1, 'mouse');
    act(() => { stop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); }); await flush();
    expect(a.of('stop').length).toBe(n + 1);
    act(() => { stop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 2 })); }); await flush();   // 오른쪽 단추는 누름 아님
    expect(a.of('stop').length).toBe(n + 1);
    act(() => { stop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })); }); await flush();   // 키보드 Enter
    expect(a.of('stop').length).toBe(n + 2);
  });

  it('STOP 누름 표시는 그 누름에만: 터치 취소·뗌 없는 누름 뒤의 다음 독립 클릭(pointerdown 없음 — 다른 단추를 쥔 채 누른 마우스)도 정지 (RV-457 1)', async () => {
    const a = await connected(MEDIA, { addr: true });
    await driving(a);
    const stop = $('[data-stop]')!, n = a.of('stop').length;
    const clickOnly = () => act(() => { stop.dispatchEvent(Object.assign(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }), { pointerId: 1 })); });
    ptr(stop, 'pointerdown', 700, 20, 5); ptr(stop, 'pointercancel', 700, 20, 5); await flush();   // 터치 취소(스크롤 등)
    expect(a.of('stop').length).toBe(n + 1);
    clickOnly(); await flush();
    expect(a.of('stop').length).toBe(n + 2);                 // 고치기 전: n + 1(묵은 표시가 click 을 넘김)
    ptr(stop, 'pointerdown', 700, 20, 1, 'mouse'); await flush();   // 뗌 없이 끝난 누름(단추 밖에서 뗌)
    expect(a.of('stop').length).toBe(n + 3);
    clickOnly(); await flush();
    expect(a.of('stop').length).toBe(n + 4);
    ptr(stop, 'pointerdown', 700, 20, 6); ptr(stop, 'pointerup', 700, 20, 6); await flush();   // 다른 손가락이 눌렀다 뗀 뒤의 마우스 click
    clickOnly(); await flush();
    expect(a.of('stop').length).toBe(n + 6);
  });

  it('스틱 손가락이 작은 창 위에서 떼어져도(다른 데서 누른 손가락) 바뀌지 않고, 키보드(click) 는 바뀜', async () => {
    fakeLidar(() => live());
    await connected(MEDIA, { addr: true });
    const sw = $('[data-real-swap]')!;
    ptr(sw, 'pointerup', 20, 80, 5); await flush();
    expect($('[data-real-drive]')!.getAttribute('data-main')).toBe('lidar');
    await click(sw);
    expect($('[data-real-drive]')!.getAttribute('data-main')).toBe('rgb');
  });

  it('300 ms 마다 점 0개(또는 아주 적은) 새 판이 와도 빈 라이다는 큰 화면에 두지 않음 — 라이다 대기, 큰 화면 = 카메라 (RV-454 2)', async () => {
    let n = 0, at = performance.now();
    fakeLidar(() => live({ at, n }));
    const a = await connected(MEDIA, { addr: true });
    const poke = async () => { at = performance.now(); act(() => a.recv(st())); await flush(); };   // 새 판(방금 받음)
    for (const k of [0, 3, 0]) {
      n = k; await poke();
      expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
      expect(view('lidar').textContent).toContain('라이다 기다리는 중');
      expect($('[data-real-swap]')).toBeNull();
    }
    n = 500; await poke();
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('lidar');
    n = 0; await poke();   // 받다가 빈 판 → 2초 규칙과 같은 길(카메라, 저절로 돌아가지 않음)
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
    n = 500; await poke();
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
  });

  it('에이전트가 알린 모르는 영문 사유(Media ROS reader unavailable)는 화면에 내지 않고 쉬운 한국어 한 줄 (RV-454 3)', async () => {
    const down = { available: false, reason: 'Media ROS reader unavailable', token: null };
    await connected({ ...MEDIA, rgb: down, external: down, lidar: down }, { addr: true });
    expect(view('lidar').textContent).toBe('라이다 신호 없음 · 로봇에서 영상을 받지 못하고 있습니다');
    expect(box.textContent).not.toMatch(/Media|ROS|reader|unavailable/);
    expect(say('Media ROS reader unavailable')).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(say('카메라가 꺼져 있습니다 (RGB source is disabled)')).toBe('카메라가 꺼져 있습니다');
    expect(say('받은 자료가 media/1 약속과 달라 연결을 닫았습니다')).toBe('받은 자료가 약속과 달라 연결을 닫았습니다');
  });

  it('지도 판(map)도 받은 한 판만: 6점 두 번 뒤 0점 판을 300 ms 마다 8번 받으면 라이다 대기, 큰 화면 = 카메라 (RV-455 2 · RB-SLAM-WEB4)', async () => {
    const a = await connected(MEDIA, { addr: MEDIA_AT });
    const ws = await mediaWs('lidar');
    let seq = 0;
    const frame = (k: number) => act(() => {
      ws.recv({ t: 'media.points', version: 'media/1', robot: RID, epoch: 1, episode_id: null, channel: 'lidar', seq: ++seq, source: 'l1', encoding: 'xyz_f32le',
        frame: 'map', map_version_id: 'mv1', count: k, byte_length: k * 12, truncated: false });
      ws.onmessage?.({ data: new Float32Array(k * 3).fill(0.5).buffer as unknown as string });
    });
    const poke = async () => { act(() => a.recv(st())); await flush(); };
    frame(6); frame(6); await poke();
    expect(media.get().lidar).toMatchObject({ n: 6 });
    for (let i = 0; i < 8; i++) {
      frame(0); await poke();
      expect(media.get().lidar).toMatchObject({ state: 'live', n: 0 });
      expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('rgb');
      expect(view('lidar').textContent).toContain('라이다 기다리는 중');
    }
    frame(500); await poke();
    expect(media.get().lidar).toMatchObject({ n: 500 });
    expect($('[data-real-drive]')?.getAttribute('data-main')).toBe('lidar');
  });

  it('사유 거르기 한 곳(say): 오류 코드(수신기 E_TIMEOUT)·괄호 원문만인 사유((decoder offline))도 화면에 내지 않음 — RGB·라이다 모두 (RV-455 3)', async () => {
    await connected(MEDIA, { addr: MEDIA_AT });
    const status = async (ch: string, reason: string) => {
      const ws = await mediaWs(ch);
      act(() => ws.recv({ t: 'media.status', version: 'media/1', robot: RID, epoch: 1, episode_id: null, channel: ch, reason })); await flush();
    };
    await status('rgb', '(decoder offline)'); await status('lidar', '수신기 E_TIMEOUT');
    expect(view('rgb').textContent).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(view('lidar').textContent).toBe('라이다 신호 없음 · 로봇에서 영상을 받지 못하고 있습니다');
    expect(box.textContent).not.toMatch(/decoder|offline|E_TIMEOUT|\(\s*[A-Za-z]/);
    for (const t of ['수신기 E_TIMEOUT', '(decoder offline)', 'decoder offline', '영상 수신기 오프라인 [decoder]', '카메라 오류: E504']) expect(say(t)).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(say('JPEG decoder (Pillow) is unavailable')).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(say(reasonText('JPEG decoder (Pillow) is unavailable'))).toBe('로봇 쪽 JPEG 해독기가 없어 영상을 보낼 수 없습니다');   // 알려진 것 = 쉬운 한국어
    expect(say(reasonText('RGB source is disabled'))).toBe('카메라가 꺼져 있습니다');
    expect(why({ state: 'expired', why: '영상 연결 권한(10초·1회)이 끝났습니다 · 영상 다시 받기로 다시 연결하세요' } as Feed, 'rgb')).toBe('영상 연결 권한(10초·1회)이 끝났습니다 · 영상 다시 받기로 다시 연결하세요');   // 앱 자체 글은 why 가 say 를 거치지 않는다(RV-456 2)
    expect(say('')).toBe('');
  });

  it('전각 사유 수신기 오류 （５０４）·라이다 오류 （５０３）도 화면에 원문을 내지 않음 (RV-457 4)', async () => {
    await connected(MEDIA, { addr: MEDIA_AT });
    for (const [ch, reason] of [['rgb', '수신기 오류 （５０４）'], ['lidar', '라이다 오류 （５０３）']]) {
      const ws = await mediaWs(ch);
      act(() => ws.recv({ t: 'media.status', version: 'media/1', robot: RID, epoch: 1, episode_id: null, channel: ch, reason })); await flush();
    }
    expect(view('rgb').textContent).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(view('lidar').textContent).toBe('라이다 신호 없음 · 로봇에서 영상을 받지 못하고 있습니다');
    expect(box.textContent!.normalize('NFKC')).not.toMatch(/50[34]|\(\s*\d/);
  });

  it('에이전트 사유의 숫자 코드·괄호(수신기 오류 (504)·라이다 오류 (503))는 화면에 내지 않고 쉬운 한국어 한 줄 — 앱 자체 글(10초·1회)은 그대로 (RV-456 2)', async () => {
    await connected(MEDIA, { addr: MEDIA_AT });
    for (const [ch, reason] of [['rgb', '수신기 오류 (504)'], ['lidar', '라이다 오류 (503)']]) {
      const ws = await mediaWs(ch);
      act(() => ws.recv({ t: 'media.status', version: 'media/1', robot: RID, epoch: 1, episode_id: null, channel: ch, reason })); await flush();
    }
    expect(view('rgb').textContent).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(view('lidar').textContent).toBe('라이다 신호 없음 · 로봇에서 영상을 받지 못하고 있습니다');
    expect(box.textContent).not.toMatch(/50[34]|\(\s*\d/);
    for (const t of ['수신기 오류 (504)', '라이다 오류 (503)', '오류 504', '수신기 오류 [12]', '수신기 오류 (끊김)']) expect(say(t)).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(say('영상 수신기가 꺼져 있습니다')).toBe('영상 수신기가 꺼져 있습니다');   // 숫자·괄호·영문 없는 한국어 사유는 그대로
    for (const t of ['수신기 오류 （５０４）', '라이다 오류 ［１２］', '수신기 ＥＲＲ', '수신기 오류 ⑤'])   // 전각 숫자·괄호·영문(RV-457 4)
      expect(say(t)).toBe('로봇에서 영상을 받지 못하고 있습니다');
    expect(why({ state: 'expired', why: '영상 연결 권한(10초·1회)이 끝났습니다' } as Feed, 'rgb')).toBe('영상 연결 권한(10초·1회)이 끝났습니다');   // 앱 자체 글
    expect(why({ state: 'live', why: '', at: 0 } as Feed, 'rgb', 10_000)).toBe('2초 넘게 새 자료가 없습니다(멈춤)');
    expect(why({ state: 'none', why: NO_MEDIA } as Feed, 'lidar')).toBe(plain(NO_MEDIA));
  });

  it('마우스: 단추 안에서 눌러 밖에서 뗀 뒤, 밖에서 다시 눌러 단추 위에서 떼도 바뀌지 않음. pointercancel·lostpointercapture·밖에서 뗀 터치도 마찬가지 (RV-455 4)', async () => {
    fakeLidar(() => live());
    await connected(MEDIA, { addr: true });
    const main = () => $('[data-real-drive]')!.getAttribute('data-main'), sw = () => $('[data-real-swap]')!;
    ptr(sw(), 'pointerdown', 20, 80, 1, 'mouse'); ptr(document.body, 'pointerup', 400, 300, 1, 'mouse'); await flush();
    ptr(document.body, 'pointerdown', 400, 300, 1, 'mouse'); ptr(sw(), 'pointerup', 20, 80, 1, 'mouse'); await flush();
    expect(main()).toBe('lidar');
    ptr(sw(), 'pointerdown', 20, 80, 3); ptr(sw(), 'pointercancel', 20, 80, 3); ptr(sw(), 'pointerup', 20, 80, 3); await flush();
    expect(main()).toBe('lidar');
    ptr(sw(), 'pointerdown', 20, 80, 4); ptr(sw(), 'lostpointercapture', 20, 80, 4); ptr(sw(), 'pointerup', 20, 80, 4); await flush();
    expect(main()).toBe('lidar');
    ptr(sw(), 'pointerdown', 20, 80, 5); ptr(sw(), 'pointerup', 400, 300, 5); await flush();   // 터치는 누른 단추가 잡고 있어 밖에서 떼도 단추로 온다
    expect(main()).toBe('lidar');
    ptr(sw(), 'pointerdown', 20, 80, 1, 'mouse'); ptr(sw(), 'pointerup', 20, 80, 1, 'mouse'); await flush();   // 정상 누름은 바뀜
    expect(main()).toBe('rgb');
  });
});

// 19:57 · 20:47 결정: 직결 실기도 단추 글 「조종」 · 「다시 시작」, 「다시 시작」 은 u4_10 확인 창을 거쳐 unlock 한 번 · 창은 연 때의 stop_gen · 조종권에 묶음(reviewer H1)
describe('실기 직결 「다시 시작」 확인 창', () => {
  const ask = () => $('[data-restart-ask]');
  const unlocks = (a: FakeWS) => a.sent.filter((m) => m.t === 'unlock');
  async function held(a: FakeWS) {
    await click(btn('조종'));
    act(() => a.recv(st(ST))); await flush();
  }
  it('창을 거쳐야 unlock · 취소면 0 · 글은 u4_10 그대로', async () => {
    const a = await connected();
    await held(a);
    await click(btn('다시 시작'));
    expect(unlocks(a)).toHaveLength(0);
    expect(ask()?.getAttribute('role')).toBe('dialog');
    expect(ask()?.textContent).toContain('GO2-friday 를 일으킬까요?');
    expect(ask()?.textContent).toContain('주변에 사람이 없는지 보세요');
    await click(btn('취소'));
    expect(ask()).toBeNull();
    expect(unlocks(a)).toHaveLength(0);
    await click(btn('다시 시작'));
    await click($('[data-restart-go]'));
    expect(unlocks(a)).toMatchObject([{ lease_id: LEASE, stop_gen: 1 }]);
    expect(ask()).toBeNull();
  });
  it('[H1] 창을 연 뒤 다른 곳에서 풀림 → 새 STOP(stop_gen 2): 창이 다시 뜨지 않고 unlock 0 · 잠긴 채 stop_gen 만 바뀌어도 닫힘', async () => {
    const a = await connected();
    await held(a);
    await click(btn('다시 시작'));
    act(() => a.recv(st({ ...ST, latched: false }))); await flush();
    expect(ask()).toBeNull();
    act(() => a.recv(st({ ...ST, latched: true, stop_gen: 2 }))); await flush();
    expect(ask()).toBeNull();
    await click(btn('다시 시작'));
    act(() => a.recv(st({ ...ST, latched: true, stop_gen: 3 }))); await flush();
    expect(ask()).toBeNull();
    expect(unlocks(a)).toHaveLength(0);
  });
  it('[H1 · L1] 창을 연 채 연결 닫힘 → 창 닫힘 → 같은 lease · 같은 stop_gen 으로 다시 붙음: 창이 저절로 뜨지 않고 unlock 0', async () => {
    const a = await connected();
    await held(a);
    await click(btn('다시 시작'));
    expect(ask()).not.toBeNull();
    act(() => a.drop(1006)); await flush();
    expect(ask()).toBeNull();
    await click(btn('다시 연결'));
    act(() => { window.dispatchEvent(new CustomEvent('fh-go2-link', { detail: { seq: link()!.seq, port: 40123, nonce: '0123456789abcdef0123456789abcdef' } })); });
    await flush();
    const b = FakeWS.all.filter((w) => w.url.startsWith('ws://127.0.0.1:40123/') && !w.url.includes('media')).pop()!;
    expect(b).not.toBe(a);
    b.auto = a.auto;
    act(() => b.open()); await flush();
    act(() => b.recv(welcome())); await flush();
    act(() => b.recv(st(ST))); await flush();
    if (btn('조종')) { await click(btn('조종')); act(() => b.recv(st(ST))); await flush(); }   // 새 연결은 조종권부터(자동 재개 없음) — 같은 lease 를 다시 받음
    expect(sim.get().link?.lease).toBe(LEASE);
    expect(sim.get().link?.st?.stop_gen).toBe(1);
    expect(btn('다시 시작')).toBeTruthy();
    expect(ask()).toBeNull();
    expect([...unlocks(a), ...unlocks(b)]).toHaveLength(0);
  });
  it('직결 창은 상태 알약 아래 (알약 위 8 + 높이 + 8) · 안전 카드보다 위', async () => {
    const drive = (await import('../drive.css?raw')).default;
    const real = (await import('../realdrive.css?raw')).default;
    // 알약: top 8 · 높이 실기 30 / 시뮬 32 (min-height · 한 줄 고정)
    expect(real).toMatch(/\[data-real-drive\] \.dv-top\{[^}]*min-height:30px/);
    expect(drive).toMatch(/\.dv-top\{position:absolute;top:8px;[^}]*min-height:32px/);
    expect(real).toMatch(/\[data-real-drive\] \.dv-ask\{top:46px\}/);
    expect(drive).toMatch(/\[data-sim-drive\] \.dv-ask\{top:48px\}/);
    // 세로(좁은 폭): STOP(top 8 · 높이 64) 아래끝 + 8 = 80 (가로는 위 46 / 48 그대로)
    expect(real).toMatch(/@media \(orientation:portrait\)\{\[data-real-drive\] \.dv-ask\{top:80px\}\}/);
    expect(drive).toMatch(/@media \(orientation:portrait\)\{\[data-sim-drive\] \.dv-ask\{top:80px\}\}/);
    // 카드 z 1 · 창 z 2
    expect(real).toMatch(/\.rd-card\{position:absolute;[^}]*z-index:1;/);
    expect(drive).toMatch(/\.dv-ask\{[^}]*z-index:2;/);
  });
});
