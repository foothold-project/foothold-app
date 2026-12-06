// W31 (11/30): 폰 조종 작은 지도 = 현장 판(PC 로봇 탭 지도 칸 MapView 그대로) 위 라이다 · 로봇 점 가운데(시안 u1_2 .mm) · 폰 머리 칩 이름 잘림 · PC 로봇 탭 까닭 줄 화면 11px
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { onBoard } from '../lidarmap';
import { BOARD_HOLD_MS, SiteMini } from '../screens/u4/robotu4';
import type { DriveFeed } from '../drivemedia';
import type { Ctx } from '../screens';
import type { Robot } from '../fake';
import driveSrc from '../drive.tsx?raw';
import appSrc from '../App.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';
import u1AppCss from '../screens/u1.app.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const feed = (o: Partial<DriveFeed>): DriveFeed => ({ state: 'live', why: '', at: 0, seq: 1, img: '', xyz: new Float32Array(0), n: 0, frame: 'lidar_link', truncated: false, ver: 1, range: null, pose: null, ...o });
const pts = (f: DriveFeed) => [...f.xyz].map((x) => Math.round(x * 1000) / 1000);

describe('onBoard: 라이다를 로봇 기준 · 판 방향으로', () => {
  it('몸 좌표 판(시뮬)은 rot 만큼 돌림 · pose 없음(판 그림 점이 대신) · frame 비움', () => {
    const f = onBoard(feed({ body: true, xyz: new Float32Array([1, 0, 0.2]), n: 1 }), Math.PI / 2);
    expect(pts(f)).toEqual([0, 1, 0.2]);
    expect(f.pose).toBeNull(); expect(f.frame).toBe(''); expect(f.n).toBe(1);
  });
  it('odom 판은 그 판 pose 를 빼고 (rot - pose yaw) 만큼 돌림', () => {
    const f = onBoard(feed({ frame: 'odom', pose: { x: 2, y: 3, z: 0.3, yaw: Math.PI / 2 }, xyz: new Float32Array([2, 4, 0.5]), n: 1 }), 0);
    expect(pts(f)).toEqual([1, 0, 0.2]);   // 로봇 앞(왼쪽 +y odom = 로봇 앞) 1 m → 판 방향 0 이면 +x
  });
});

describe('SiteMini: PC 로봇 탭 지도 칸을 반 크기로 · 로봇 점 가운데 · 위에 라이다', () => {
  let root: Root | null = null, box: HTMLDivElement | null = null;
  afterEach(() => { act(() => root?.unmount()); box?.remove(); root = box = null; vi.restoreAllMocks(); });
  const V = { id: 'v1', number: 1, width: 400, height: 200, resolution: 0.05, origin: [0, 0, 0.5], created_at: '2026-11-25T00:00:00Z', features: { zones: [], waypoints: [], connectors: [], edits: [] } };
  const mount = async (loc: Robot['location']) => {
    vi.spyOn(api, 'version').mockResolvedValue(V as never);
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [] } as never);
    const r = { id: 'rz', name: 'K-04', location: loc } as Robot;
    const c = { robots: [r], user: { id: 'u' }, cancel: new AbortController().signal } as unknown as Ctx;
    const lidar = vi.fn(() => <i data-test-lidar />);
    box = document.createElement('div'); document.body.append(box); root = createRoot(box);
    await act(async () => { root!.render(<SiteMini c={c} r={r} lidar={lidar} none={<b data-test-none />} />); });
    await act(async () => { await Promise.resolve(); });
    return lidar;
  };
  it('판이 있으면 서버 판 그림 · 로봇 점이 칸 가운데(mid · 끝에서 멈춤 없음) · 라이다 축척 = 판 px/m × 0.5 · 돌림 = yaw - 원점 회전', async () => {
    const lidar = await mount({ floor_id: 'f1', map_version_id: 'v1', x: 1, y: 1, yaw: 1.5 } as never);
    expect(box!.querySelector('[data-test-none]')).toBeNull();
    expect(box!.querySelector('.u4 [data-site-mini="v1"] [data-u4-map="v1"], .u4[data-site-mini="v1"] [data-u4-map="v1"]')).not.toBeNull();
    expect(box!.querySelector('[data-u4-mapimg]')!.getAttribute('src')).toBe(api.imageUrl('v1'));
    const me = box!.querySelector('#me')!.getAttribute('transform')!.match(/translate\(([-\d.]+),([-\d.]+)\)/)!.map(Number);
    const sh = (box!.querySelector('.mapin') as HTMLElement).style.transform.match(/translate\(([-\d.]+)px, ?([-\d.]+)px\)/)!.map(Number);
    expect(me[1] + sh[1]).toBeCloseTo(408, 0); expect(me[2] + sh[2]).toBeCloseTo(300, 0);   // 칸(기본 816 × 600) 한가운데
    expect(box!.querySelector('[data-test-lidar]')).not.toBeNull();
    const [ppm, rot] = lidar.mock.lastCall as unknown as [number, number];
    expect(ppm).toBeCloseTo(3200 / 400 / 0.05 * 0.5); expect(rot).toBeCloseTo(1.0);
  });
  it('W61 floor_id 없는 위치(Point-LIO · 판 id 가 있어도)는 none · 판도 받지 않음', async () => {
    const lidar = await mount({ floor_id: null, map_version_id: 'v1', x: 1, y: 1, yaw: 1.5 } as never);
    expect(box!.querySelector('[data-test-none]')).not.toBeNull(); expect(lidar).not.toHaveBeenCalled(); expect(api.version).not.toHaveBeenCalled();
  });
  it('12/03 그림 141 · 142: 위치가 지도에서 잠깐 빠져도 BOARD_HOLD_MS 안이면 앞 판 그대로 · 같은 판은 다시 받지 않음 · 시한 넘으면 none', async () => {
    let t = 1000; vi.spyOn(performance, 'now').mockImplementation(() => t);
    vi.spyOn(api, 'version').mockResolvedValue({ ...V, id: 'vh' } as never);
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [] } as never);
    const on = { floor_id: 'f1', map_version_id: 'vh', x: 1, y: 1, yaw: 0 }, r0 = { id: 'rh', name: 'K-02', location: on } as unknown as Robot;
    const c = { robots: [r0], user: { id: 'u' }, cancel: new AbortController().signal } as unknown as Ctx;
    box = document.createElement('div'); document.body.append(box); root = createRoot(box);
    const draw = async (r: Robot) => { await act(async () => { root!.render(<SiteMini c={c} r={r} lidar={() => null} none={<b data-test-none />} />); }); await act(async () => { await Promise.resolve(); }); };
    await draw(r0);
    expect(box.querySelector('[data-u4-map="vh"]')).not.toBeNull();
    t += 400; await draw({ ...r0, location: null } as Robot);   // 한 state 빠짐(시뮬 에이전트 묵음)
    expect(box.querySelector('[data-u4-map="vh"]')).not.toBeNull(); expect(box.querySelector('[data-test-none]')).toBeNull();
    t += 100; await draw(r0);   // 돌아옴
    expect(box.querySelector('[data-u4-map="vh"]')).not.toBeNull();
    expect(api.version).toHaveBeenCalledTimes(1);   // 판을 비웠다 다시 받지 않음(판 id 는 앞 시험과 겹치지 않게 vh · 판 캐시가 모듈 하나)
    t += 100; await draw({ ...r0, location: null } as Robot);
    t += BOARD_HOLD_MS + 1; await draw({ ...r0, location: null } as Robot);   // 정말 빠짐
    expect(box.querySelector('[data-test-none]')).not.toBeNull();
  });
  it('로봇 위치에 판이 없으면 none(오늘 라이다만)', async () => {
    const lidar = await mount({ map_version_id: null, x: null, y: null } as never);
    expect(box!.querySelector('[data-test-none]')).not.toBeNull();
    expect(lidar).not.toHaveBeenCalled();
  });
});

describe('drive.tsx 작은 지도 연결 · CSS', () => {
  it('작은 지도만 SiteMini(받는 대로 · 못 받으면 라이다만) · 큰 보기 · 지도 기준 라이다(frame map)는 그대로', () => {
    expect(driveSrc).toContain("<MapView fs={real ? fs : null} site={{ c, r }} />");
    expect(driveSrc).toContain("<Map3D fs={fs} site={{ c, r, g: goalG }} go2={poseLast(r.id)} splat={over ? null : liveSplat} wire={over ? null : liveMesh} />");   // Codex 12/06 막음 2: 받기 전에도 같은 판
    expect(driveSrc).toContain("<LidarMap feed={fs.lidar} empty=\"\" start=\"3d\" bare real={!site.r.sim} go2={go2} splat={splat} wire={wire} />");   // final5 막음 1: 지도 없는 실기 = PC 지도 칸과 같은 카메라 3DGS 배경 + 그 위 메시 선틀(12/06)
    // 3DGS 는 기본 꺼짐 · 「실사 표면」 단추로만 (조정 결정 · 6452e9f44). 폰 조종 화면은 그 단추가 없는 범위라 늘 끔 (Codex 6 차)
    expect(driveSrc).toContain("useLiveSplat(r.id, false)");
    expect(driveSrc).not.toContain("useLiveSplat(r.id, !r.sim");
    expect(driveSrc).toContain("filter((v) => v !== 'map' || !noMap || atMap || !r.sim)");   // final5b: 실기는 임무 전 · 위치 없음에도 「지도」 작은 칸 고르개가 있어 mapNone 에 닿음   // 큰 지도(W80 u1-bigmap): 판이 없으면 격자 바닥 빈 3D · Go2 모형 · 라이다 점(팀장 12/05)
    expect(driveSrc).toContain("import('./screens/u4/robotu4').then((m) => { siteMini = m.SiteMini;");
    expect(driveSrc).toMatch(/Mini && site && !big && fs\.lidar\.frame !== 'map'/);
  });
  it('폰 칩: 상태 글 바탕 폭 0 · 남는 폭만(이름이 0.03px 줄어 「K-...」 되지 않게)', () => {
    expect(u1AppCss).toContain('.u1d .u1-chip .u1-st{flex:1 1 0;min-width:0;');
    expect(u1AppCss).toMatch(/@media \(orientation:portrait\)\{\n\.u1d \.u1-chip\{gap:6px!important\}\n\}/);   // 세로만 틈 6 · 여러 줄 꼴(phoneproto portrait())
  });
  it('W36 폰 세로 칩: 이름 > 배터리 아이콘 > % > 상태 글 > 시뮬 표 · 좁으면 아이콘만 · 글은 읽기 프로그램 이름에 남김', () => {
    expect(driveSrc).toContain('<span className="u1-batt">{pct(r.battery)}</span>');
    expect(driveSrc).toMatch(/r\.sim && !r\.demo && <span className="u1-simk" title="시뮬" aria-hidden="true">/);
    expect(driveSrc).toContain('title={chipNow.text}>{chipNow.text}</span>');
    expect(u1AppCss).toContain('.u1d .u1-simk{display:none}\n@media (orientation:portrait){\n');   // 가로 · PC 는 아이콘 없음 · 여러 줄 꼴
    expect(u1AppCss).toContain('.u1d .u1-chip .bat{flex:1000 1 0;min-width:30px;max-width:max-content;height:16px;flex-wrap:wrap;align-content:flex-start;row-gap:16px;overflow:hidden}');   // 둘째 줄(넘어간 %)이 칸 밖에서 시작(GATE 3c950807)
    expect(u1AppCss).toContain('.u1d .u1-chip .u1-st:not([data-keep]){flex:1 1 0;min-width:8px;max-width:max-content;height:16px;display:flex;flex-wrap:wrap;align-content:flex-start;column-gap:5px;row-gap:16px;');
    expect(u1AppCss).toMatch(/@media \(orientation:portrait\) and \(max-width:389px\)\{\n\.u1d \.u1-chip\{gap:4px!important\}\n\.u1d \.u1-chip>svg\.ic\{display:none\}\n\}/);
    expect(u1AppCss).not.toMatch(/\.u1-chip[^{]*\.(tag|bat|u1-st)[^{]*\{[^}]*display:none/);   // 빼는 것은 화면에서만(display:none 이면 읽기 프로그램에서도 사라짐)
  });
  it('W37 · W36 → W88 정지 잠금: Damping 은 시안 u1_3 대로 정지 자리(오른 12 · 아래 12 · 92 × 68)를 넘겨받고 정지는 가림 · 모드 칸은 그대로 · 옛 낮은 화면 옮김 규칙 없음', () => {
    expect(u1AppCss).not.toMatch(/\.u1d\[data-stop-held\] \.u1-col \.u1-mode\{display:none\}/);
    expect(u1AppCss).not.toMatch(/\.u1d \.u1-damp\{right:calc\(12px \+ 92px \+ 8px\)!important/);
    expect(driveSrc).toContain("className={`stop u1-damp${noDamp != null ? ' gray' : ''}`} style={{ right: '12px', bottom: '12px', width: '92px', height: '68px' }}");   // W177: 기울면 회색(시안 u1_4) · 자리 그대로
    expect(u1AppCss).toContain('.fh-head[data-u1] .fh-stop[data-swap]{visibility:hidden}');
  });
  it('W44 낮은 가로 폰: 오른쪽 열 단추 넷이면 높이 420 미만에서 모드 칸 접음(말하기가 「조종권 회수」 를 덮던 것 · 844×390) · 여러 줄 꼴', () => {
    expect(u1AppCss).toMatch(/@media \(orientation:landscape\) and \(max-height:419px\)\{\n\.u1d \.u1-col:has\(>:nth-child\(4\)\) \.u1-mode\{display:none\}\n\}/);
    expect(u1AppCss).toContain('.u1d .u1-talk{bottom:94px}');   // 말하기 자리는 그대로(시안 정지 위)
  });
  it('PC 로봇 탭 까닭 줄: 화면 글 11px 이상(무대 배율 --stage-s) · 한 줄 … · 큰 보기 두 줄 그대로', () => {
    expect(appSrc).toContain("['--stage-s' as string]: stage.s.toFixed(4)");
    expect(u4css).toContain('.u4 .ctl .keys .dwhy{max-width:100%;font-size:max(11px,calc(11px / var(--stage-s,1)));');
  });
});
