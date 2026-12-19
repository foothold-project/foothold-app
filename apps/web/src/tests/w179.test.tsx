// W179(12/01 · 승인 31 · 52 · 3 · WORKLIST P1 · P4 · G1): 설정 로봇 · 안전 · 기록과 클립 · 조작 음성 글.
// 같은 말 두 번 없음(총괄만 까닭은 화면에 한 번) · 개발자 말 없음(실행기 · 출력 마감 · 축) · 같은 것은 같은 이름(조작 칸 「스틱」) · « » 없음.
// 음성 움직임 말 바로 실행(확인 창 없음)의 동작 자체는 w62voicecmd.test · voice.test 가 본다. 여기서는 설정 글만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../fake';
import { en } from '../lang';
import { SettingsU9, type Page } from '../screens/settingsu9';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ADMIN: User = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' }, OP: User = { id: 'u-a', name: '운영자 A', role: 'OPERATOR' };
const ORG = { battery_low_pct: 25, run_min_battery_pct: 30, deviation_m: 1, lease_request_timeout_s: 10, link_loss_wait_s: 5, real_max_vx: 1.5, real_max_vx_back: 1.5, real_max_vy: 1, real_max_wz: 1.5,
  real_no_fast_server_drive: false, sim_max_vx: 1.5, sim_min_vx: 0.2, sim_max_vy: 0.5, sim_max_wz: 1.2, sim_key_vx: 1.5, stick_deadzone: 0.1, sim_runner_vx: 1, sim_runner_wz: 0.8, lidar_view_m: 10,
  clip_retention_days: 30, voice_reply_output: 'body' };
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(who: User, page: Page) {
  vi.stubGlobal('fetch', async (input: string) => {
    const p = new URL(String(input), 'http://x').pathname.replace('/api/v1', '');
    const body = p === '/org/settings' ? ORG : { items: [], next_cursor: null };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<SettingsU9 user={who} setMe={() => {}} refresh={() => {}} initial={page} />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
/** 화면 본문 글(왼쪽 항목 빼고) */
const body = () => [...box.querySelectorAll('.hd, .pane:not(.nav)')].map((e) => e.textContent).join(' | ');
const count = (t: string, s: string) => t.split(s).length - 1;

describe('W179 설정 로봇 · 안전 · 기록과 클립', () => {
  it.each(['robot', 'safety', 'clip'] as const)('운영자 %s: 총괄만 까닭은 머리 줄에 한 번 · 저장 단추는 모두 회색이고 그 한 줄을 가리킴', async (page) => {
    await open(OP, page);
    const t = body();
    expect(count(t, '총괄만 바꿀 수 있습니다'), page).toBe(1);
    expect(t).not.toContain('총괄 운영 관리자만');
    const why = box.querySelector('.hd [data-why]')!;
    expect(why.textContent).toBe('총괄만 바꿀 수 있습니다');
    const saves = [...box.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === '저장');
    expect(saves.length, page).toBeGreaterThan(0);
    for (const b of saves) { expect(b.disabled).toBe(true); expect(b.getAttribute('aria-describedby')).toBe(why.id); }
  });
  it('총괄: 까닭 줄 없음', async () => {
    await open(ADMIN, 'robot');
    expect(box.querySelector('[data-why]')).toBeNull();
  });
  it('로봇: 개발자 말 · 같은 것 다른 이름 없음', async () => {
    await open(ADMIN, 'robot');
    const t = body();
    for (const bad of ['실행기', '막대 데드존', '임무 멈추고 섬', '«', '»']) expect(t, bad).not.toContain(bad);
    for (const good of ['조종 입력 · 시뮬 임무', '스틱 데드존', '시뮬 임무 최대 전진', '시뮬 임무 최대 회전', '임무 중 끊기면 이 시간 뒤 멈춤 · 최소 3 초']) expect(t, good).toContain(good);
  });
  it('안전: 「출력 마감」 · 「축」 대신 하는 일 · 초 띄어 쓰기 한 꼴', async () => {
    await open(ADMIN, 'safety');
    const t = body();
    for (const bad of ['출력 마감', '축 끔', '0.3초', '0.30초', '«', '»']) expect(t, bad).not.toContain(bad);
    expect(t).toContain('입력이나 로봇 출력이 끊기면 정지');   // 입력 · 출력 끊김은 같은 0.3 초 한 값이라 한 줄
    expect(t).toContain('0 이면 그 방향 끔');
  });
  it('기록과 클립: 보관 기간 한 줄은 하는 일만', async () => {
    await open(ADMIN, 'clip');
    const t = body();
    expect(t).not.toContain('저장 전에는 안 지움');
    expect(t).toContain('기간이 지난 영상은 기록에서 지움'); expect(t).toContain('지우지 않음 · 시각 · 로봇 · 내용은 남음');   // B5: 사건 기록은 따로 한 줄
  });
  it('조작 음성(승인 31): 움직이는 말은 바로 실행 · 확인 뒤 실행 글 없음', async () => {
    await open(ADMIN, 'controls');
    const v = box.querySelector('[aria-label="음성"]')!.textContent!;
    expect(v).toContain('움직이는 말은 바로 실행');
    for (const bad of ['알림창', '한 번 보인 뒤', '확인 뒤']) expect(v, bad).not.toContain(bad);
  });
  it('바뀐 글의 영어', () => {
    for (const k of ['조종 입력 · 시뮬 임무', '스틱 데드존', '시뮬 임무 최대 전진', '시뮬 임무 최대 회전', '임무 중 끊기면 이 시간 뒤 멈춤 · 최소 3 초', '입력이나 로봇 출력이 끊기면 정지', '0.3 초 뒤',
      '0 이면 그 방향 끔 · 로봇 상한 안에서만 · 고정 명령이 이 값보다 빠르면 STOP', '기간이 지난 영상은 기록에서 지움']) expect(en(k), k).toMatch(/^[^가-힣]+$/);
  });
});

// 5195 흐름(FLOW-5195-7ad20c29 · 조정 18:36): 계정 비밀번호 줄에 「서버에 값 없음」. 값이 없으면 글 없이 비우고 할 일 단추만
describe('W179 계정: 값 없는 자리는 비움', () => {
  it('비밀번호 바꾼 날 · 아이디 · 마지막 로그인을 못 받으면 「서버에 값 없음」 없이 비우고 단추는 그대로', async () => {
    await open(ADMIN, 'account');   // 위 가짜 서버: /me 는 사용자 꼴이 아니고 사건은 0
    const t = body();
    expect(t).not.toContain('서버에 값 없음');
    expect(box.querySelector('[data-u9-pw-at]')!.textContent).toBe('');
    expect(box.querySelector('[data-u9-me]')!.textContent).toBe('');
    expect(box.querySelector('#go-pw')!.textContent).toContain('비밀번호 바꾸기');
  });
});
