// 팀장 05:24 D8 · D10 · D12: PC 로봇 탭 조종 칸 · 확대 조종 (보기 표지 위 · 말하기는 정지 위 · 단축키 글 · 확대 지도 맞춤 · 아래 단추 가운데 · 조이스틱 안쪽)
import { describe, expect, it } from 'vitest';
import { KEY_HINT, KEY_HINT_ZOOM, STICK_TITLE, VIEWS, VIEW_KEY, fitShift, hintText } from '../screens/u4/robotu4';
import { KEY } from '../serverdrive';
import u4css from '../screens/u4/u4.css?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';

const flat = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel: string) => [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join(';');
const px = (body: string, prop: string) => { let v = NaN; for (const m of body.matchAll(new RegExp(`(?:^|;)\\s*${prop}:(-?\\d+)px`, 'g'))) v = +m[1]; return v; };

describe('D8 보기 표지', () => {
  it('3D 대체 그림은 로봇 종류 상관없이 「시뮬 시점」(파랑) · 「앞 카메라」 는 실제 RGB 영상일 때만(Codex P2-5 · D8 뜻), 표지는 칸 위', () => {
    expect(u4src).toContain('<span className="g dk tag rehearse simtag" data-u4-simtag>시뮬 시점</span>');
    expect(u4src).toContain("data-u4-camtag data-u4-held={held ? '' : undefined}>앞 카메라</span>");   // 팀장 11/30 13:02 멈춤 글 없음(옛 기대: {held ? '앞 카메라 · 멈춤' : '앞 카메라'})
    expect(u4src).not.toContain(">{sim ? '시뮬 시점' : '앞 카메라'}</span>");   // 보이는 표지 글을 이 꼴로 만들지 않음(표지는 위 두 span · 실기 RGB 없음 = 시뮬 시점)
    // 3D 그림 캔버스의 읽어 주는 이름도 보이는 표지와 같은 판정(데모 = 앞 카메라 · reviewer 64c88867 낮음). 시험 브라우저는 WebGL 이 없어 캔버스가 안 떠 글로 봄
    expect(u4src).toContain("data-u4-simcam={key ?? ''} aria-label={sim ? '시뮬 시점' : '앞 카메라'} />");
    expect(u4src).not.toContain('aria-label="시뮬 시점"');
    expect(px(rule('.u4 .views .small .simtag'), 'top')).toBe(7);
    expect(px(rule('.u4 .mapv[data-u4-big] .simtag'), 'top')).toBe(16);
    expect(rule('.u4 .views .small:has(.simtag:not(.vbtn)) .cl')).toMatch(/display:none/);   // 같은 말 두 번 없음 · 라이다 작은 칸 앞 / 뒤 단추(vbtn)는 이름표를 남김(12/03 19:13)
    expect(px(rule('.u4 .views .small .cl'), 'top')).toBe(7);
  });
});

describe('D10 말하기 · 단축키', () => {
  it('보통 화면: 말하기는 정지(보기 칸 600 - 아래 16 - 높이 96) 바로 위 8 px · 정지 잠금이면 다시 시작 칸 위', () => {
    const t = rule('.u4 .right:not([data-u4-zoom]) .ctl .talk'), ctlTop = 614, h = px(t, 'height');
    const stopTop = 600 - 16 - 96, talkBottom = ctlTop + px(t, 'top') + h;
    expect(stopTop - talkBottom).toBe(8);
    expect(px(t, 'right')).toBe(17);   // W121: 정지(보기 칸 안 · 테두리 1 + 16)와 오른쪽 끝 같은 세로선(ctl 은 테두리 없음 → 17)
    expect(rule('.u4 .right:not([data-u4-zoom]) .ctl.dim .talk')).toBe('');   // W95: 잠김 칸도 정지 · Damping 하나(96 · 「정지 풀기」 없앰) = 평소 자리
  });
  it('단축키 글 = 실제 키(serverdrive KEY)와 같게 · W S 는 안내 · 키 모두 뺌(팀장 11/30 01:06 · 12/05 검수) · 확대도 같은 틀', () => {
    // W95 · GUARD 208d5a68 5: 두 곳 같은 글 「방향키 이동 · A D 돌기 · Space 정지 · 1~4 작은 칸 · Shift 1~4 모드」
    expect(hintText(KEY_HINT)).toBe('위 아래 좌 우 이동 · A D 돌기 · Space 정지 · 1~4 작은 칸 · Shift 1~4 모드');
    expect(hintText(KEY_HINT_ZOOM)).toBe(hintText(KEY_HINT));
    const shown = (h: [string, string][]) => h.map(([k]) => k).join(' ');
    const glyph: Record<string, string> = { ArrowUp: '위', ArrowDown: '아래', ArrowLeft: '좌', ArrowRight: '우' };   // 팀장 L2374 「위,아래,좌,우 이동」(다듬기 11 · R41)
    // 팀장 01:06: 안내에서 W S 글쇠는 뺌(↑ ↓ 와 같은 뜻) · 키 W S 자체는 그대로 동작
    expect(Object.keys(KEY)).not.toEqual(expect.arrayContaining(['KeyW']));   // 12/05 검수: W · S 이동 연결도 뺌 (팀장 11/30 01:06)
    expect(Object.keys(KEY)).not.toEqual(expect.arrayContaining(['KeyS']));
    for (const code of Object.keys(KEY).filter((c) => c !== 'KeyW' && c !== 'KeyS')) for (const h of [KEY_HINT, KEY_HINT_ZOOM]) expect(shown(h), code).toContain(glyph[code] ?? code.replace('Key', ''));
    for (const h of [KEY_HINT, KEY_HINT_ZOOM]) expect(shown(h)).not.toMatch(/\b[WS]\b/);
    expect(Object.keys(KEY).some((c) => c === 'KeyQ' || c === 'KeyE')).toBe(false);   // Q · E 는 쓰지 않는 키(팀장 11-28 17:25) · 안내에도 없음
    expect(shown(KEY_HINT)).not.toMatch(/\b[QE]\b/);
  });
  it('[49] 손잡이 툴팁 = 그 손잡이가 움직이는 축과 같은 키', () => {
    expect(STICK_TITLE.L).toBe('왼쪽 손잡이 · 위아래 = 앞뒤(W S ↑ ↓) · 좌우 = 옆걸음(← →)');
    expect(STICK_TITLE.R).toBe('오른쪽 손잡이 · 좌우 = 돌기(A D)');
  });
  // W114 팀장 23:03 「지도를 맨 끝으로 해. 그럼 어디서나 1,2,3 으로 할 수 있잖아」: 옛 D10 차례(2 지도) · DESIGN-RULES 기준선보다 이 결정이 이김
  it('숫자 키는 글과 같게: 1 카메라 · 2 라이다 · 3 깊이 · 4 지도, 보기 고르개도 같은 차례', () => {
    expect(VIEW_KEY).toEqual({ Digit1: 'rgb', Digit2: 'lidar', Digit3: 'depth', Digit4: 'map' });
    expect(VIEWS.map(([k]) => k)).toEqual(['rgb', 'lidar', 'depth', 'map']);
  });
});

describe('D12 확대 조종', () => {
  it('지도 맞춤: 로봇 가운데 · 지도 끝이면 경계 안에서 멈춤(빈 칸 없음) · 지도가 칸보다 작으면 가운데', () => {
    const box = { w: 1920, h: 1016 };
    expect(fitShift(box, [1600, 1000], 3200, 2000)).toEqual([960 - 1600, Math.round(1016 * 0.55) - 1000]);   // 가운데 가능
    expect(fitShift(box, [3150, 1000], 3200, 2000)[0]).toBe(1920 - 3200);   // 오른쪽 끝 로봇: 지도 오른끝 = 칸 오른끝
    expect(fitShift(box, [40, 1000], 3200, 2000)[0]).toBe(0);   // 왼쪽 끝
    expect(fitShift(box, [40, 30], 3200, 2000)[1]).toBe(0);
    expect(fitShift(box, [100, 100], 1000, 800)).toEqual([460, 108]);   // 작은 지도 = 가운데
    expect(u4src).toContain('new ResizeObserver');   // 확대 · 되돌림에서 칸 크기를 다시 잼
  });
  it('빈 칸은 바닥색 · 아래 동작 단추는 가운데로 좁게 · 조이스틱은 안쪽', () => {
    expect(rule('.u4 .mapv[data-u4-map]')).toMatch(/background:#12161d/);
    expect(rule('.proto.light .u4 .mapv[data-u4-map]')).toMatch(/background:#/);
    const a = rule('.u4 .right[data-u4-zoom] .deck .act');
    expect(a).toMatch(/left:50%/); expect(a).toMatch(/right:auto/); expect(a).toMatch(/justify-content:center/); expect(a).toMatch(/gap:\d+px/);
    expect(px(rule('.u4 .right[data-u4-zoom] .deck [data-u4-stick="L"]'), 'left')).toBeGreaterThan(26);
    expect(px(rule('.u4 .right[data-u4-zoom] .deck [data-u4-stick="R"]'), 'right')).toBeGreaterThan(172);
  });
});

describe('W95 잠금 칸 · 임무 단추 묶음 위 말하기(팀장 11/30 17:24)', () => {
  const h = () => px(rule('.u4 .right:not([data-u4-zoom]) .ctl .talk'), 'height');
  it('잠금 칸에 복귀(52 + 8) + 정지/Damping 96 이면 그 위 8 px', () => {
    const two = rule('.u4 .right:not([data-u4-zoom]):has(.vslot [data-u4-return]) .ctl.dim .talk');
    expect((600 - 16 - (52 + 8 + 96)) - (614 + px(two, 'top') + h())).toBe(8);
  });
  it('임무 단추 세로 묶음(40 · 사이 6 · 아래 120) 1 · 2 · 3 개면 그 위 8 px', () => {
    const vg = rule('.u4 .vgos'); expect(vg).toMatch(/flex-direction:column/); expect(px(vg, 'bottom')).toBe(120);
    expect(px(rule('.u4 .right:not([data-u4-zoom]) .vgo.resume'), 'height')).toBe(40);
    const top = (n: number) => px(rule(n === 1 ? '.u4 .right:not([data-u4-zoom]):has(.vgo.resume) .ctl .talk' : `.u4 .right:not([data-u4-zoom]):has(.vgos[data-u4-vgos-n="${n}"]) .ctl .talk`), 'top');
    for (const n of [1, 2, 3]) expect((600 - 120 - (n * 40 + (n - 1) * 6)) - (614 + top(n) + h()), String(n)).toBe(8);
  });
});

describe('W37 정지 줄은 한 문단(글 + 뒷말이 두 단으로 갈라지지 않음)', () => {
  it('정지 상태 줄 · 정지됨 줄은 block · 앞 점은 inline-block', () => {
    for (const a of ['[data-sd-stop-phase]', '[data-u4-stopped]']) {
      expect(rule(`.u4 .tag${a}`), a).toMatch(/display:block/);
      expect(rule(`.u4 .tag${a}::before`), a).toMatch(/display:inline-block/);
    }
    expect(u4src).toContain('data-u4-stopped data-a23="stop-line"');
    expect(u4src).toContain('data-a23="stop-line" data-sd-stop-phase');
  });
});
