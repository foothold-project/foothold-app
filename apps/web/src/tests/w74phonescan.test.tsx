// W74(팀장 14:23 · APK bd265a1e 사진 · GATE 2e49e3d5): 폰 가로 조종 영상 화면 끝까지 · 몰며 스캔 작은 지도 · 스캔 겹 조종권 · 실기 영상은 서버 것만 · 영어 담당 표 · 층 이름 겹침
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { MappingProgress } from '../../../contracts/ts';
import { applyLang, en } from '../lang';
import { DriveView } from '../serverdrive';
import type { DriveFeed } from '../drivemedia';
import { MINI_WAIT, MiniMap, placeName } from '../screens/phonescan';
import { TRAIL_MAX, TRAIL_STEP_M, addTrail } from '../screens/slammap';
import { placeLabel } from '../screens/u7/map-names';
import { scanRobotTags } from '../screens/scanentry';
import type { Robot, User } from '../fake';
import driveCss from '../drive.css?raw';
import u1AppCss from '../screens/u1.app.css?raw';
import u142AppCss from '../screens/u142.app.css?raw';
import driveSrc from '../drive.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement | null = null;
const mount = (el: React.ReactNode) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); act(() => root!.render(el)); return box; };
afterEach(() => { act(() => root?.unmount()); box?.remove(); root = box = null; });
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('1) 폰 가로 조종: 영상은 화면 끝까지 · 단추는 safe-area 안쪽 한 번', () => {
  it('조종 화면은 틀 여백 0 · 단추 겹과 스캔 겹은 safe-area 안쪽 상자 · 큰 보기 앞 카메라는 cover', () => {
    const css = noComments(driveCss);
    expect(css).toContain('.fh.phone:has(.dv-stage>.u1d){padding:0}');
    expect(css).toContain('.dv-stage>.proto.pv.u1d,.dv-stage>.proto.pv.u142.u142-over{inset:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)}');
    expect(css).toContain('.dv.ph .dv-stage>img.dv-video[data-sd-cam]{object-fit:cover!important}');
    expect(css).toContain('.dv-stage:has(>.u1d .u1-mmap)>img.dv-video[data-sd-cam]{visibility:hidden}');   // 임무 지도 큰 보기 아래 영상 조각 없음
  });
  it('겹(.u1d) 안 자리 값에는 env 를 다시 더하지 않음(두 번 빠지면 왼 노치 48 에서 손잡이가 동작 줄 · 스캔 진행 판에 겹침) · 칩 폭만 화면 폭 기준이라 양쪽 여백', () => {
    const inner = [...noComments(u1AppCss).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /^\s*(\.fh \.dv-stage )?\.(proto\.)?u1d\b/.test(m[1]) && !/u1-chip\s*$/.test(m[1].trim()) && !/^\s*\.proto\.u1d\s*$/.test(m[1]));
    expect(inner.length).toBeGreaterThan(20);
    for (const m of inner) expect(m[2], m[1].trim()).not.toContain('env(safe-area');
    expect(u1AppCss).toContain('.u1d .u1-col{top:56px;right:12px}');
    expect(u1AppCss).toContain('.u1d .u1-chip{max-width:calc(100vw - 182px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px));');
  });
});

const prog = (o: Partial<MappingProgress> = {}): MappingProgress => ({ session_id: 's1', floor_id: 'f1', status: 'RUNNING', revision: 1, ...o } as MappingProgress);
describe('2) 몰며 스캔 작은 지도: 쌓이는 지도 · 걸은 길 · 로봇', () => {
  it('받은 것이 없으면 빗금 · 빈 그림 대신 「지도 쌓는 중」 + 가운데 로봇 점', () => {
    const b = mount(<MiniMap robot="r6" p={prog()} />);
    expect(b.querySelector('[data-scan-wait]')!.textContent).toBe(MINI_WAIT);
    expect(b.querySelector('[data-scan-dot]')).not.toBeNull();
    expect(b.querySelector('canvas')).toBeNull();
    expect(u142AppCss).toMatch(/\.u142 \.sm \.u142-dot\{[^}]*background:var\(--pr\)/);
  });
  it('로봇 위치(odom)가 오면 같은 그리개(SlamGrid mini)로 로봇 · 걸은 길을 그리고, 지도 칸이 오기 전까지 「지도 쌓는 중」', () => {
    const b = mount(<MiniMap robot="r6" p={prog({ odom: { frame_id: 'map', stamp: { sec: 1, nanosec: 0 }, x: 1, y: 2, z: 0, yaw: 0 } as never })} />);
    const cv = b.querySelector('[data-scan-map] canvas')!;
    expect(cv.hasAttribute('data-slam-robot')).toBe(true);
    expect(cv.getAttribute('data-slam-trail')).toBe('1');
    expect(b.querySelector('[data-scan-dot]')).toBeNull();
    expect(b.querySelector('[data-scan-wait]')!.textContent).toBe(MINI_WAIT);
  });
  it('걸은 길: 5 cm 넘게 움직일 때만 한 점 · 상한을 넘으면 솎아도 처음 · 끝 점은 남음', () => {
    const p = (x: number, y = 0) => ({ x, y, z: 0, yaw: 0 });
    let tr = addTrail([], p(0));
    expect(addTrail(tr, p(TRAIL_STEP_M / 2))).toBe(tr);
    expect(addTrail(tr, null)).toBe(tr);
    tr = addTrail(tr, p(0.2)); expect(tr).toHaveLength(2);
    let long: readonly ReturnType<typeof p>[] = [];
    for (let i = 0; i <= TRAIL_MAX; i++) long = addTrail(long, p(i * 0.1));
    expect(long.length).toBeLessThanOrEqual(TRAIL_MAX);
    expect(long[0].x).toBe(0); expect(long[long.length - 1].x).toBeCloseTo(TRAIL_MAX * 0.1);
  });
});

describe('3) 몰며 스캔이면 조이스틱이 바로: 스캔 겹이 열리면 「조종」 과 같은 길 한 번', () => {
  it('drive.tsx: 겹이 열렸고(c.scan) 아무도 안 쥐었을 때만 start() · 안전 값(GAP · CMD · DEADMAN)은 건드리지 않음', () => {
    expect(driveSrc).toContain('const scanOn = !!c.scan, scanTook = useRef(false);');
    expect(driveSrc).toMatch(/if \(scanTook\.current \|\| mine \|\| why \|\| missionOn\(l\.state\?\.run\) \|\| r\.unknown \|\| l\.holder \|\| l\.busy \|\| link !== 'open'\) return;\n\s*scanTook\.current = true; start\(\);/);
    expect(driveSrc).not.toMatch(/(GAP_MS|DEADMAN_MS)\s*=/);
  });
});

const feed = (o: Partial<DriveFeed>): DriveFeed => ({ state: 'live', why: '', at: performance.now(), seq: 1, img: '', xyz: new Float32Array(0), n: 0, frame: '', truncated: false, ver: 1, range: null, pose: null, ...o });
describe('4) 실기 앞 카메라 = 서버가 보낸 그림만', () => {
  it('받은 그림이 없으면 그림 없이 「카메라 신호 없음」 · 받으면 그 그림 하나(다른 주소 없음)', () => {
    const b = mount(<DriveView f={feed({ state: 'none', why: '' })} ch="rgb" big />);
    expect(b.querySelector('img')).toBeNull();
    expect(b.querySelector('[data-sd-cam]')!.textContent).toBe('카메라 신호 없음');
    act(() => root!.render(<DriveView f={feed({ img: 'data:image/jpeg;base64,AAAA' })} ch="rgb" big />));
    expect([...b.querySelectorAll('img')].map((x) => x.getAttribute('src'))).toEqual(['data:image/jpeg;base64,AAAA']);
  });
  it('폰 조종 화면은 영상 칸에 시안 사진 · 3D 대체 그림을 쓰지 않음(서버 drive-media 만)', () => {
    expect(driveSrc).not.toMatch(/cam\.jpg|proto-assets|SimCam|simcam/);
    // 폰 4 판 시뮬 · 데모 카메라(PhoneCam = PC 로봇 탭 시뮬 시점)는 시뮬 로봇이고 받은 영상이 없을 때만 · 실기는 서버 영상만
    expect(driveSrc).toContain('want = PHONE_V4.on && !!fs && !!r.sim && !hasPicture(fs.rgb)');
    expect(driveSrc).toContain('view === \'lidar\' ? PHONE_V4.on && real ? <Lidar4 fs={fs} sim={!!r.sim} site={{ c, r, g: goalG }} /> : <MapView fs={real ? fs : null} big /> : view === \'rgb\' ? <CamView fs={real ? fs : null} c={c} r={r} bright={down} /> : r.sim && real ? <Depth4 fs={fs} c={c} r={r} /> : <Video fs={real ? fs : null} depth bright={down} />}');   // 86e62d176: 큰 라이다 길게 누름 목표(site) · 시뮬 깊이(Depth4) 더함 · 카메라 큰 칸은 그대로 서버 영상만   // 폰 4 판 라이다 큰 칸 = 라이다 3D(PC 로봇 탭 결 · mai 12/03 반려 3 · 4) · 카메라 큰 칸은 그대로 서버 영상만   // 라이다 큰 칸 = 작은 칸 맞바꿈(팀장 12/03 06:44)   // 지도 큰 보기는 u1 바탕 층(W80) · 깊이 보기는 ⋯ 메뉴(mai 17:22 결정 7)
  });
});

describe('5) 영어 스캔 로봇 담당 표: 이름은 그대로 · 「담당」 「비어 있음」 만', () => {
  const r = { id: 'k3', name: 'K-03', owner: 'u2', ownerName: 'Operator B', online: true, sim: false } as unknown as Robot, me = { id: 'u1' } as User;
  it('PC 로봇 줄 태그 · 폰 고르기 option 글', () => {
    const [own, link] = scanRobotTags(me, r);
    expect(own).toBe('Operator B 담당'); expect(link).toBe('비어 있음');
    expect(en(own)).toBe('Owned by Operator B');
    expect(en(`${r.name} · ${own} · ${link}`)).toBe('K-03 · Owned by Operator B · Free');
    expect(en('내 담당')).toBe('Mine'); expect(en('담당 없음')).toBe('No owner');
  });
  it('DOM: select 안 option 글도 영어로 바뀜(lang applyLang)', () => {
    const b = mount(<select aria-label="스캔할 로봇"><option>K-03 · Operator B 담당 · 비어 있음</option><option>K-04 · 내 담당 · 임무 중</option></select>);
    act(() => { applyLang(b, 'en'); });
    expect([...b.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['K-03 · Owned by Operator B · Free', 'K-04 · Mine · On mission']);
    act(() => { applyLang(b, 'ko'); });
    expect(b.querySelector('option')!.textContent).toBe('K-03 · Operator B 담당 · 비어 있음');
  });
});

describe('6) 층 이름: 앞 이름이 뒤 이름에 들어 있으면 한 번만(한국어 · 영어)', () => {
  const place = (s: string, bd: string, f: string) => ({ site: { name: s }, building: { name: bd }, floor: { name: f } });
  it('「큰 공장」 · 「큰 공장」 · 「지붕」 → 「큰 공장 지붕」 · 「Large Factory Roof」', () => {
    const p = place('큰 공장', '큰 공장', '지붕');
    expect(placeName(p as never, 'ko')).toBe('큰 공장 지붕');
    expect(placeName(p as never, 'en')).toBe('Large Factory Roof');
    expect(placeLabel(p, 'en')).toBe('Large Factory · Roof');   // PC 는 가운뎃점으로 잇는 그대로
    expect(placeName(place('큰 공장', '큰 공장 A동', '1층') as never, 'ko')).toBe('큰 공장 A동 1층');
    expect(placeName(place('조선대', '큰 공장', '2층') as never, 'ko')).toBe('조선대 큰 공장 2층');   // 겹치지 않으면 그대로
    expect(placeName(undefined, 'ko')).toBe('다른 층');
  });
});
