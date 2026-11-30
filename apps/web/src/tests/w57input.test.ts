// W57 입력 장치별 끄기(팀장 11/30 11:42 · 서버 830a41f2 INPUT-SWITCH-NOTE): 조종 cmd 에 source(keyboard · joystick · mobile) ·
// 서버가 INPUT_SOURCE_DISABLED 로 거절하면 그 장치 입력은 0 + 안내 · 손을 떼면 풂 · 0 과 STOP 은 늘 나감. 안전 값(GAP_MS · DEADMAN_MS · CMD_MS)은 그대로
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { CMD_MS, GAP_MS, INPUT_OFF_NOTICE, rt } from '../rt';
import { CmdPump, DEADMAN_MS, PUMP_MS, type CmdFrame } from '../cmdpump';
import { SCREEN_CMD_SOURCE, VOICE_CMD_SOURCE, inputSource } from '../padkeys';
import { en } from '../lang';
import { FakeWS, lease, state, type Msg } from './fakeWs';

const ID = 'r-in';
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); });
afterEach(() => { rt.disconnect(); vi.useRealTimers(); });
const cmds = (w: FakeWS) => w.of('cmd') as (Msg & { axes: number[]; source?: string })[], last = (w: FakeWS) => { const c = cmds(w); return c[c.length - 1]; };
function drive() {
  rt.connect([ID]); const w = FakeWS.last, un = rt.watch(ID);
  w.open(); w.recv(state(ID, { latched: false, stop_gen: 1 })); w.recv(lease(ID, { id: 'u-me', name: '나' }, 'L1'));
  return { w, un };
}
const refuse = (w: FakeWS, id: string, source: string) => w.recv({ t: 'reply', id, ok: false, error: { code: 'INPUT_SOURCE_DISABLED', message: '조직 설정에서 꺼 둔 입력 장치입니다.', detail: { status: 403, source } } });

describe('inputSource: 그 cmd 를 낸 장치 하나 · 움직임 cmd 에 source 없는 길 없음(app-lx 12:14)', () => {
  it('조이스틱 키(Pad*) 있으면 joystick · 화면 손잡이 · 단추 = pointerSrc(폰 mobile · PC SCREEN_CMD_SOURCE) · 자판 키 = keyboard · 입력 없음 = 없음', () => {
    expect(inputSource(['ArrowUp', 'KeyA'], false)).toBe('keyboard');
    expect(inputSource(['PadUp', 'PadRotL'], false)).toBe('joystick');
    expect(inputSource(['ArrowUp', 'PadUp'], true)).toBe('joystick');
    expect(inputSource([], true, 'mobile')).toBe('mobile');
    expect(inputSource(['ArrowUp'], true, 'mobile')).toBe('mobile');
    expect(inputSource([], true)).toBe(SCREEN_CMD_SOURCE);
    expect(inputSource([], false)).toBeUndefined();
  });
  it('말 이동 · PC 화면 입력은 상수 한 곳(팀장 결정 대기 · 지금 keyboard)', () => {
    expect([VOICE_CMD_SOURCE, SCREEN_CMD_SOURCE]).toEqual(['keyboard', 'keyboard']);
  });
});

describe('CmdPump source', () => {
  it('움직임 프레임에만 싣고 0(뗌 · deadman)에는 싣지 않음', () => {
    let t = 0; const out: CmdFrame[] = [];
    const p = new CmdPump((f) => { out.push(f); return true; }, () => t);
    p.set('r1', 'L1', [0.5, 0, 0], false, 'joystick');
    expect(out[0]).toMatchObject({ axes: [0.5, 0, 0], source: 'joystick' });
    for (let i = 0; i < 8; i++) { t += PUMP_MS; p.tick(); }   // 주 스레드 멈춤 → DEADMAN_MS 뒤 0
    const zero = out.filter((f) => f.axes.every((v) => v === 0));
    expect(t).toBeGreaterThan(DEADMAN_MS); expect(zero.length).toBeGreaterThan(0);
    expect(zero.every((f) => !('source' in f))).toBe(true);
  });
});

describe('rt.cmd source · INPUT_SOURCE_DISABLED', () => {
  it('키보드로 움직임 = source keyboard · 0 에는 없음', () => {
    const { w, un } = drive();
    rt.cmd(ID, [1, 0], 0, false, 'keyboard');
    expect(last(w)).toMatchObject({ axes: [1, 0, 0], source: 'keyboard' });
    rt.cmd(ID, [0, 0], 0, false, 'keyboard');
    expect(last(w)!.axes).toEqual([0, 0, 0]); expect(last(w)!.source).toBeUndefined();
    un();
  });
  it('거절이 오면: 안내 글 · 그 장치 입력은 누르는 동안 0 · 다른 장치는 그대로 · 떼면 풀려 다음 누름은 다시 나감 · STOP 은 늘', () => {
    const { w, un } = drive();
    rt.cmd(ID, [1, 0], 0, false, 'keyboard');
    refuse(w, last(w)!.id, 'keyboard');
    expect(rt.get(ID).notice).toBe(INPUT_OFF_NOTICE.keyboard);
    vi.advanceTimersByTime(100); rt.cmd(ID, [1, 0], 0, false, 'keyboard');   // 아직 누름 → 0
    expect(last(w)!.axes).toEqual([0, 0, 0]);
    vi.advanceTimersByTime(100); rt.cmd(ID, [0.5, 0], 0, false, 'joystick');   // 다른 장치는 막지 않음(서버가 판정)
    expect(last(w)).toMatchObject({ axes: [0.5, 0, 0], source: 'joystick' });
    rt.stop(ID);
    expect(w.of('stop')).toHaveLength(1);
    w.recv(state(ID, { latched: false, stop_gen: 2 }));
    vi.advanceTimersByTime(100); rt.cmd(ID, [0, 0]);   // 손을 모두 뗌(0 은 늘 나감)
    expect(last(w)!.axes).toEqual([0, 0, 0]);
    vi.advanceTimersByTime(100); rt.cmd(ID, [1, 0], 0, false, 'keyboard');   // 새 누름 = 다시 서버가 판정
    expect(last(w)).toMatchObject({ axes: [1, 0, 0], source: 'keyboard' });
    un();
  });
  it('모르는 source 값은 무시 · 다른 오류 코드는 이 길을 타지 않음', () => {
    const { w, un } = drive();
    rt.cmd(ID, [1, 0], 0, false, 'keyboard');
    refuse(w, last(w)!.id, 'voice');
    w.recv({ t: 'reply', id: 'x', ok: false, error: { code: 'CMD_RATE_LIMIT', message: '', detail: {} } });
    expect(rt.get(ID).notice).toBeUndefined();
    un();
  });
  it('안내 글 영어 · 안전 값 그대로(GAP_MS 300 · DEADMAN_MS 300 · CMD_MS 50)', () => {
    for (const t of Object.values(INPUT_OFF_NOTICE)) expect(en(t)).not.toBeNull();
    expect(en(INPUT_OFF_NOTICE.joystick)).toBe('Joystick input is turned off in Settings. Stop always works.');
    expect([GAP_MS, DEADMAN_MS, CMD_MS]).toEqual([300, 300, 50]);
  });
});

describe('화면이 장치를 싣는 자리', () => {
  it('PC 로봇 탭(serverdrive) · 폰 조종(drive) 둘 다 rt.cmd 에 inputSource 결과를 넘김 · 폰 손잡이는 mobile', () => {
    const sd = readFileSync(`${process.cwd()}/src/serverdrive.tsx`, 'utf8'), dv = readFileSync(`${process.cwd()}/src/drive.tsx`, 'utf8');
    expect(sd).toContain('rt.cmd(r.id, [vx, wz], vy, !t, src);');
    expect(sd).toContain('src = v ? VOICE_CMD_SOURCE');
    expect(sd).toContain('rt.cmd(r.id, [0, 0], m.vy, false, SCREEN_CMD_SOURCE)');
    expect(dv).toContain('src = v ? VOICE_CMD_SOURCE');
    expect(dv).toContain("inputSource([...k0.keys()], st0[0].length + st0[1].length > 0, 'mobile')");
    expect(dv).toContain('rt.cmd(r.id, [vx, wz], vy, !t, src);');
  });
});
