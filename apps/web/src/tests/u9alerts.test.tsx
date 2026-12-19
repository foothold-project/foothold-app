// 알림(u9_5) 관절 온도 기준 · 소리 스위치(서버 단위 3 ed292210) 와 로봇 추가 거절 글(서버 단위 1 · 2). W10 11/30
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiFail } from '../api';
import type { User } from '../fake';
import { en } from '../lang';
import { ADD_FAIL, START_400, pairFail } from '../pairing';
import { failText } from '../screens/u2/pairflow';
import { LOCKED_TAG, MAP_LOCKED, NO_MAPS, SimAdd, WORLD_BUSY, XY_WHY, startOf, worldEnv } from '../screens/u2/sim-add';
import { ONLY_ADMIN } from '../screens/field-settings';
import { clipWarn } from '../screens/settings';
import { CLIP_EXPIRED, fail as clipFail, reason as clipReason } from '../screens/records';
import { ANOM_400, outlierText, spikeText } from '../screens/settingsu9';
import { enMessage } from '../evmsg';
import { evText } from '../screens/history';
import type { Event as Ev } from '../../../contracts/ts';
import { PW_NO_SERVER, PW_RESET_DONE, SOUND_STORED, SettingsU9, resetFail, TEMP_EDIT, TEMP_LIMITS, TEMP_LOCKED, TEMP_REARM, TEMP_NO_SERVER, TEMP_ORDER, TEMP_ORDER_422, TEMP_RANGE_400, alertFail, tempCheck } from '../screens/settingsu9';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ADMIN: User = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' }, OP: User = { id: 'u-a', name: '운영자 A', role: 'OPERATOR' };
const NEW = { battery_low_pct: 20, joint_temp_caution_c: 45, joint_temp_warning_c: 60, joint_temp_danger_c: 70, alert_sound: true };
type Rep = { status: number; body?: unknown };
let calls: { method: string; path: string; body?: unknown }[] = [];
function serve(get: object, patch?: (body: Record<string, unknown>) => Rep) {
  calls = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x'), method = init?.method ?? 'GET', path = url.pathname.replace('/api/v1', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const rep: Rep = path === '/org/settings' ? (method === 'PATCH' && patch ? patch(body) : { status: 200, body: get })
      : { status: 404, body: { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.', detail: {} } } };
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
const err = (status: number, code: string) => ({ status, body: { error: { code, message: `server ${code}`, detail: {} } } });
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(who: User, initial: 'alerts' | 'clip' = 'alerts') {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<SettingsU9 user={who} setMe={() => {}} refresh={() => {}} initial={initial} />); });
  await flush();
}
const LIVE0 = TEMP_EDIT.live;   // 배포 판의 값(지금 false) · 시험마다 되돌림
afterEach(() => { TEMP_EDIT.live = LIVE0; act(() => root?.unmount()); root = null; box?.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = box) => from.querySelector<T>(s);
const setVal = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = async (el: HTMLElement) => { act(() => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); }); await flush(); };
const temp = (k: string) => $<HTMLInputElement>(`input[data-u9-temp="${k}"]`)!;
const TEMPS_SHOWN = () => [...box.querySelectorAll('[data-u9-temp]')].map((e) => e.textContent);
const patches = () => calls.filter((c) => c.method === 'PATCH');

describe('관절 온도 기준 순서 검사(tempCheck)', () => {
  const stored = { joint_temp_caution_c: 50, joint_temp_warning_c: 60, joint_temp_danger_c: 70 };
  it('저장값과 합쳐 주의 < 경고 < 위험이 아니면 순서 글, 맞으면 빈 글', () => {
    expect(tempCheck(stored, 'joint_temp_caution_c', '55')).toBe('');
    expect(tempCheck(stored, 'joint_temp_caution_c', '60')).toBe(TEMP_ORDER);
    expect(tempCheck(stored, 'joint_temp_warning_c', '75')).toBe(TEMP_ORDER);
    expect(tempCheck(stored, 'joint_temp_danger_c', '60')).toBe(TEMP_ORDER);
  });
  it('정수 · 범위: 주의 · 경고 30~100, 위험 30~110', () => {
    expect(tempCheck(stored, 'joint_temp_caution_c', '20')).toBe('30 ~ 100 °C 정수로 넣으세요.');
    expect(tempCheck(stored, 'joint_temp_caution_c', '55.5')).toBe('30 ~ 100 °C 정수로 넣으세요.');
    expect(tempCheck(stored, 'joint_temp_danger_c', '105')).toBe('');
    expect(tempCheck(stored, 'joint_temp_danger_c', '111')).toBe('위험은 30 ~ 110 °C 정수로 넣으세요.');
  });
  it('서버 거절 글: 422 = 순서 · 400 = 범위 · 403 = 총괄만', () => {
    expect(alertFail(new ApiFail(422, 'VALIDATION', 'x'))).toBe(TEMP_ORDER_422);
    expect(alertFail(new ApiFail(400, 'VALIDATION', 'x'))).toBe(TEMP_RANGE_400);
    expect(alertFail(new ApiFail(403, 'FORBIDDEN', 'x'))).toBe(ONLY_ADMIN);
  });
});

describe('알림(u9_5) 화면', () => {
  it('지금(TEMP_EDIT.live = false): 총괄도 세 기준을 고칠 수 없음 · 값은 보이고 잠근 까닭 한 줄 · 소리는 그대로 저장', async () => {
    serve(NEW, (b) => ({ status: 200, body: { ...NEW, ...b } }));
    await open(ADMIN);
    expect(box.querySelectorAll('input[data-u9-temp]')).toHaveLength(0);
    expect(TEMPS_SHOWN()).toEqual(['45 °C', '60 °C', '70 °C']);
    expect($('[data-u9-temp-admin]')!.textContent).toBe(TEMP_LOCKED);
    expect($('[data-u9-temp-rearm]')!.textContent).toBe(TEMP_REARM);
    expect($('[data-u9-temp-note]')).toBeNull();   // 50 · 60 을 되풀이하던 둘째 줄은 잠금 줄에 합침
    expect($('[data-u9-temp-admin]')!.closest('.pane')!.textContent!.split('50 · 60 °C')).toHaveLength(2);
    // S55(팀장 11/30 12:26 · 개발 사정 글 금지): 사용자가 알아듣는 말만
    expect(TEMP_LOCKED).toContain('실기 로봇은 온도가 갑자기 오르거나 한 관절만 뜨거워지면 알립니다');
    for (const dev of ['시뮬 보고를 고친 뒤', '엽니다', '서버가 감지', '효과가 없어']) expect(TEMP_LOCKED).not.toContain(dev);
    expect(en(TEMP_LOCKED)).toContain('Real robots alert when a joint heats up suddenly');
    expect($('[data-u9-sound]')!.getAttribute('aria-disabled')).toBeNull();
    act(() => $('[data-u9-sound]')!.click()); await flush();
    expect(patches().map((c) => c.body)).toEqual([{ alert_sound: false }]);
  });
  it('총괄(열린 판): 세 칸에 서버 값, 순서가 틀리면 칸 옆 글 · 보내지 않음, 맞으면 그 칸만 PATCH', async () => {
    TEMP_EDIT.live = true;
    serve(NEW, (b) => ({ status: 200, body: { ...NEW, ...b } }));
    await open(ADMIN);
    expect(temp('joint_temp_caution_c').value).toBe('45');
    expect(temp('joint_temp_danger_c').value).toBe('70');
    setVal(temp('joint_temp_caution_c'), '65'); await blur(temp('joint_temp_caution_c'));
    expect($('#u9-temp-why')!.textContent).toBe(TEMP_ORDER);
    expect(temp('joint_temp_caution_c').getAttribute('aria-invalid')).toBe('true');
    expect(temp('joint_temp_caution_c').closest('.inp')!.classList.contains('bad')).toBe(true);
    expect(patches()).toHaveLength(0);
    setVal(temp('joint_temp_caution_c'), '55'); await blur(temp('joint_temp_caution_c'));
    expect(patches().map((c) => c.body)).toEqual([{ joint_temp_caution_c: 55 }]);
    expect($('#u9-temp-why')).toBeNull();
    expect($('[data-u9-temp-note]')!.textContent).toBe(TEMP_LIMITS);
  });
  it('서버 422 는 순서 글로, 400 은 범위 글로 칸 옆에(열린 판)', async () => {
    TEMP_EDIT.live = true;
    let rep = err(422, 'VALIDATION');
    serve(NEW, () => rep);
    await open(ADMIN);
    setVal(temp('joint_temp_warning_c'), '65'); await blur(temp('joint_temp_warning_c'));
    expect(patches()).toHaveLength(1);
    expect($('#u9-temp-why')!.textContent).toBe(TEMP_ORDER_422);
    rep = err(400, 'VALIDATION');
    setVal(temp('joint_temp_warning_c'), '66'); await blur(temp('joint_temp_warning_c'));
    expect($('#u9-temp-why')!.textContent).toBe(TEMP_RANGE_400);
    expect(box.textContent).not.toContain('server VALIDATION');
  });
  it('운영자: 값은 읽기만(입력 칸 없음) · 까닭 「총괄만」 · 소리 스위치 잠김', async () => {
    serve(NEW);
    await open(OP);
    expect(box.querySelectorAll('input[data-u9-temp]')).toHaveLength(0);
    expect($('[data-u9-temp="joint_temp_caution_c"]')!.textContent).toBe('45 °C');
    expect($('[data-u9-temp-admin]')!.textContent).toBe(TEMP_LOCKED);
    const sw = $('[data-u9-sound]')!;
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    act(() => sw.click()); await flush();
    expect(patches()).toHaveLength(0);
  });
  it('운영자(열린 판): 그래도 읽기만 · 까닭은 「총괄만」', async () => {
    TEMP_EDIT.live = true;
    serve(NEW);
    await open(OP);
    expect(box.querySelectorAll('input[data-u9-temp]')).toHaveLength(0);
    expect($('[data-u9-temp-admin]')!.textContent).toBe(ONLY_ADMIN);
  });
  it('소리: 스위치는 저장만 된다고 밝히고, 누르면 alert_sound 만 PATCH', async () => {
    serve(NEW, (b) => ({ status: 200, body: { ...NEW, ...b } }));
    await open(ADMIN);
    expect($('[data-u9-sound-note]')!.textContent).toBe(SOUND_STORED);
    const sw = $('[data-u9-sound]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    act(() => sw.click()); await flush();
    expect(patches().map((c) => c.body)).toEqual([{ alert_sound: false }]);
    expect($('[data-u9-sound]')!.getAttribute('aria-checked')).toBe('false');
  });
  it('옛 서버(칸 없음): 시안 값 50 · 60 · 70 읽기만 + 서버 기능 없음 까닭 · 소리는 변경 불가', async () => {
    serve({ battery_low_pct: 20 });
    await open(ADMIN);
    expect(box.querySelectorAll('input[data-u9-temp]')).toHaveLength(0);
    expect($('[data-u9-temp-note]')!.textContent).toBe(TEMP_NO_SERVER);
    expect($('[data-u9-sound]')).toBeNull();
  });
  it('새 글은 모두 영어 사전에 있다', () => {
    for (const k of [TEMP_LOCKED, TEMP_REARM, TEMP_ORDER, TEMP_ORDER_422, TEMP_RANGE_400, TEMP_LIMITS, TEMP_NO_SERVER, SOUND_STORED, '주의 시작 온도', '경고 시작 온도', '위험 시작 온도', '경고 · 위험 알림 소리'])
      expect(en(k), k).toMatch(/^[^가-힣]+$/);
  });
});

describe('이상 감지 두 스위치(W42 · 서버 45295c76)', () => {
  const ANOM = { ...NEW, joint_temp_spike_alert: true, joint_temp_spike_c: 12, joint_temp_spike_window_s: 90, joint_temp_outlier_alert: false, joint_temp_outlier_c: 20 };
  const sw = (k: string) => $(`[data-u9-anom="${k}"]`);
  const rows = () => [...box.querySelectorAll('.rw')].filter((r) => /급상승|한 관절만 뜨거움/.test(r.textContent ?? ''));
  it('칸 없음(옛 서버): 두 줄 모두 「설정에서 변경할 수 없음」 · 스위치 없음', async () => {
    serve(NEW);
    await open(ADMIN);
    expect(sw('joint_temp_spike_alert')).toBeNull();
    expect(sw('joint_temp_outlier_alert')).toBeNull();
    expect(rows().map((r) => r.querySelector('.r')!.textContent)).toEqual(['설정에서 변경할 수 없음', '설정에서 변경할 수 없음']);
  });
  it('칸 있음(총괄): 스위치 · 서버 문턱 글 · 누르면 그 칸만 PATCH · 「저장만」 글 없음', async () => {
    let now: Record<string, unknown> = { ...ANOM };
    serve(ANOM, (b) => ({ status: 200, body: (now = { ...now, ...b }) }));
    await open(ADMIN);
    expect(sw('joint_temp_spike_alert')!.getAttribute('aria-checked')).toBe('true');
    expect(sw('joint_temp_outlier_alert')!.getAttribute('aria-checked')).toBe('false');
    expect($('[data-u9-anom-rule="joint_temp_spike_alert"]')!.textContent).toBe('90 초 안에 12 °C 이상 오르면');
    expect($('[data-u9-anom-rule="joint_temp_outlier_alert"]')!.textContent).toBe('같은 다리 다른 관절보다 20 °C 이상 높으면');
    expect(rows().some((r) => r.textContent!.includes(SOUND_STORED))).toBe(false);
    act(() => sw('joint_temp_spike_alert')!.click()); await flush();
    act(() => sw('joint_temp_outlier_alert')!.click()); await flush();
    expect(patches().map((c) => c.body)).toEqual([{ joint_temp_spike_alert: false }, { joint_temp_outlier_alert: true }]);
    expect(sw('joint_temp_spike_alert')!.getAttribute('aria-checked')).toBe('false');
    expect(sw('joint_temp_outlier_alert')!.getAttribute('aria-checked')).toBe('true');
  });
  it('문턱 칸이 없으면 서버 기본 2 분 · 10 °C · 15 °C 로 글을 짓는다', async () => {
    serve({ ...NEW, joint_temp_spike_alert: true, joint_temp_outlier_alert: true });
    await open(ADMIN);
    expect($('[data-u9-anom-rule="joint_temp_spike_alert"]')!.textContent).toBe('2 분 안에 10 °C 이상 오르면');
    expect($('[data-u9-anom-rule="joint_temp_outlier_alert"]')!.textContent).toBe('같은 다리 다른 관절보다 15 °C 이상 높으면');
  });
  it('운영자: 스위치 잠김 · 「총괄만」 · 눌러도 PATCH 없음', async () => {
    serve(ANOM);
    await open(OP);
    expect(sw('joint_temp_spike_alert')!.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-u9-anom-note="joint_temp_spike_alert"]')!.textContent).toBe(ONLY_ADMIN);
    act(() => sw('joint_temp_spike_alert')!.click()); await flush();
    act(() => { sw('joint_temp_outlier_alert')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await flush();
    expect(patches()).toHaveLength(0);
  });
  it('400 VALIDATION: 스위치 줄에 오류(온도 범위 글 아님) · 값은 그대로', async () => {
    serve(ANOM, () => err(400, 'VALIDATION'));
    await open(ADMIN);
    act(() => sw('joint_temp_spike_alert')!.click()); await flush();
    expect(patches().map((c) => c.body)).toEqual([{ joint_temp_spike_alert: false }]);
    expect($('[data-u9-anom-note="joint_temp_spike_alert"]')!.textContent).toBe(ANOM_400);
    expect(box.textContent).not.toContain(TEMP_RANGE_400);
    expect(sw('joint_temp_spike_alert')!.getAttribute('aria-checked')).toBe('true');
    expect($('[data-u9-anom-note="joint_temp_outlier_alert"]')).toBeNull();
  });
  it('영어: 새 글 · 문턱 글 · 알림 제목 한글 0', () => {
    for (const k of [ANOM_400, spikeText(10, 120), spikeText(12, 90), outlierText(15), '급상승 알림', '한 관절만 뜨거움 알림', '관절 온도 급상승', '한 관절만 뜨거움', '급상승'])
      expect(en(k), k).toMatch(/^[^가-힣]+$/);
    expect(en(spikeText(10, 120))).toBe('Rises 10 °C or more within 2 min');
  });
  it('사건 두 코드: 영어는 message_code 글(관절 이름도 영어) · 한국어는 서버 글', () => {
    const spike = { robot: 'K-03', joint: '오른쪽 앞다리 엉덩이', seconds: 120, seconds_text: '120', delta: 11, delta_text: '11', temperature: 58, temperature_text: '58' };
    const out = { robot: 'K-03', joint: '왼쪽 뒷다리 종아리', temperature: 63, temperature_text: '63', delta: 16, delta_text: '16' };
    expect(enMessage('JOINT_TEMP_SPIKE', spike)).toBe('K-03 Front-right hip joint temperature rose 11 °C within 120 s · now 58 °C.');
    expect(enMessage('JOINT_TEMP_OUTLIER', out)).toBe('Only the K-03 Rear-left calf joint is hot · 63 °C, 16 °C above the other joints on the same leg.');
    const ko = '10:05 K-03 오른쪽 앞다리 엉덩이 관절 온도가 120초 안에 11 °C 올랐습니다 · 지금 58 °C.';
    const ev = { message: ko, message_code: 'JOINT_TEMP_SPIKE', message_params: spike } as unknown as Ev;
    expect(evText(ev, 'en')).not.toMatch(/[가-힣]/);
    expect(evText(ev, 'ko')).toContain('K-03 오른쪽 앞다리 엉덩이 관절 온도가 120초 안에 11 °C 올랐습니다');
    const ev2 = { message: '10:05 K-03 왼쪽 뒷다리 종아리 관절만 뜨겁습니다 · 63 °C, 같은 다리 다른 관절보다 16 °C 높음.', message_code: 'JOINT_TEMP_OUTLIER', message_params: out } as unknown as Ev;
    expect(evText(ev2, 'en')).not.toMatch(/[가-힣]/);
    expect(evText(ev2, 'ko')).toContain('관절만 뜨겁습니다');
  });
});

describe('로봇 추가 거절 글(서버 단위 1 · 2)', () => {
  const CODES: [string, number][] = [['SIM_START_POINT_UNKNOWN', 422], ['SIM_START_OUT_OF_BOUNDS', 422], ['SIM_START_BLOCKED', 422], ['SIM_START_MAP_MISSING', 409], ['ROBOT_NAME_TAKEN', 409], ['FLOOR_NOT_FOUND', 404], ['SIM_SPAWN_UNSUPPORTED', 409], ['SIM_SLOT_ALREADY_RUNNING', 409]];
  it('연결 확인(failText): 각 코드가 서버 글 대신 읽을 글 · 영어 있음 · 층 없음 404 를 코드 만료로 읽지 않음', () => {
    for (const [code, status] of CODES) {
      const t = failText(new ApiFail(status, code, `server ${code}`));
      expect(t, code).toBe(ADD_FAIL[code]);
      expect(t).not.toContain('server');
      expect(en(t), code).toMatch(/^[^가-힣]+$/);
    }
    expect(ADD_FAIL.FLOOR_NOT_FOUND).not.toContain('코드');
    for (const [code, status] of CODES) expect(pairFail(new ApiFail(status, code, 'x')), code).toBe(ADD_FAIL[code]);
    expect(en(START_400)).toMatch(/^[^가-힣]+$/);
  });
  it('그냥 404(코드 없음 · NOT_FOUND · PAIRING_NOT_FOUND)는 「코드 만료」, 404 FLOOR_NOT_FOUND 는 층 글', () => {
    for (const code of ['NOT_FOUND', 'PAIRING_NOT_FOUND', '']) {
      expect(failText(new ApiFail(404, code, 'x')), code).toContain('시간이 지났습니다');   // W101: PC 는 등록 QR
      expect(pairFail(new ApiFail(404, code, 'x')), code).toContain('로봇이 말해 주는 새 코드로');
    }
    expect(failText(new ApiFail(404, 'FLOOR_NOT_FOUND', 'x'))).toBe(ADD_FAIL.FLOOR_NOT_FOUND);
    expect(pairFail(new ApiFail(404, 'FLOOR_NOT_FOUND', 'x'))).toBe(ADD_FAIL.FLOOR_NOT_FOUND);
  });
  it('시뮬 추가: 시작 거절 코드를 읽을 글로 보인다', async () => {
    vi.spyOn(api, 'simWorlds').mockResolvedValue({ worlds: [{ id: 'w1', name: '시험 지도', spawn_floor_ids: [] }], slots: ['s1'] } as never);
    vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], cleanup: [], manager_error: null } as never);
    const start = vi.spyOn(api, 'simStart');
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SimAdd close={() => {}} done={() => {}} />); });
    await flush();
    for (const [code, status] of CODES.slice(0, 4)) {
      start.mockRejectedValueOnce(new ApiFail(status, code, `server ${code}`));
      const card = $<HTMLButtonElement>('[data-sim-map="w1"]', document)!;   // W26 시안 #9: 지도 = 그림 카드(첫 지도는 골라져 있음)
      if (card.getAttribute('aria-pressed') !== 'true') { act(() => card.click()); await flush(); }
      act(() => { $<HTMLFormElement>('form.addf-form', document)!.requestSubmit(); }); await flush();
      expect($('[role="alert"]', document)!.textContent, code).toBe(ADD_FAIL[code]);
    }
  });
});

describe('시뮬 추가 출발점(서버 단위 1 · start 꼴 하나만)', () => {
  const WP = [{ id: 'wp-a', name: '입구', x: 1, y: 2, yaw: 0 }, { id: 'wp-b', name: '창고 앞', x: 3, y: 4, yaw: 1 }];
  const ver = (status = 'APPROVED') => ({ id: 'mv-1', floor_id: 'fl-1', status, width: 100, height: 80, resolution: 0.05, origin: [0, 0, 0], features: { zones: [], waypoints: WP, connectors: [], edits: [] } });
  async function openAdd(status = 'APPROVED') {
    vi.spyOn(api, 'simWorlds').mockResolvedValue({ worlds: [{ id: 'w1', name: '시험 지도', description: '', spawn_floor_ids: ['l1'], floors: [{ floor_id: 'fl-1', name: '1층', floor_z: 0, map_version_id: 'mv-1', ros_floor_id: 'l1' }] }], slots: ['s1'] } as never);
    vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], cleanup: [], manager_error: null } as never);
    vi.spyOn(api, 'version').mockResolvedValue(ver(status) as never);
    vi.spyOn(api, 'saveRobot').mockResolvedValue({} as never);
    const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 's1', world_id: 'w1' } as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SimAdd close={() => {}} done={() => {}} />); });
    await flush();
    act(() => $<HTMLElement>('[data-sim-map="w1"]', document)!.click()); await flush();   // W26: 지도 = 그림 카드
    act(() => $('[data-sim-board] image', document)?.dispatchEvent(new Event('load')));
    return start;
  }
  const choose = async (label: string, v: string) => { act(() => $<HTMLButtonElement>(`button[aria-label="${label}"]`, document)!.click()); await flush(); act(() => $<HTMLElement>(`[data-pick="${v}"]`, document)!.click()); await flush(); };
  const go = async () => { act(() => { $<HTMLFormElement>('form.addf-form', document)!.requestSubmit(); }); await flush(); };
  const body = (s: { mock: { calls: unknown[][] } }) => s.mock.calls[0][0] as Record<string, unknown>;

  it('startOf: 기본 = 빈 칸 · 지점 = waypoint_id 만 · 좌표 = x · y 만 · 빈 좌표 = 까닭', () => {
    expect(startOf({ kind: 'default' })).toEqual({});
    expect(startOf({ kind: 'waypoint', id: 'wp-a' })).toEqual({ start: { waypoint_id: 'wp-a' } });
    expect(startOf({ kind: 'xy', x: '1.5', y: '-2' })).toEqual({ start: { x: 1.5, y: -2 } });
    expect(startOf({ kind: 'xy', x: '', y: '2' })).toBe(XY_WHY);
    expect(startOf({ kind: 'xy', x: 'a', y: '2' })).toBe(XY_WHY);
  });
  it('기본 출발점은 start 키를 보내지 않음', async () => {
    const start = await openAdd();
    await go();
    expect(body(start)).toEqual({ world_id: 'w1', robot_id: 's1', spawn_floor_id: 'l1', auto_name: true });
  });
  it('승인 지도 지점을 고르면 start = { waypoint_id } 만', async () => {
    const start = await openAdd();
    expect([...document.querySelectorAll('[data-pick]')]).toHaveLength(0);
    await choose('출발점', 'wp:wp-b');
    await go();
    expect(body(start).start).toEqual({ waypoint_id: 'wp-b' });
  });
  it('지도에서 찍기는 start = { x, y } 만 · 비면 보내지 않고 까닭', async () => {
    const start = await openAdd();
    await choose('출발점', 'xy');
    expect($('[data-start-xy] svg[aria-label="시작 자리 찍기"]', document)).toBeTruthy();   // W26: 왼쪽 큰 지도 칸
    await go();
    expect(start).not.toHaveBeenCalled();
    expect($('[role="alert"]', document)!.textContent).toBe(XY_WHY);
    setVal($<HTMLInputElement>('input[name="start_x"]', document)!, '1.25');
    setVal($<HTMLInputElement>('input[name="start_y"]', document)!, '2.5');
    await go();
    expect(body(start).start).toEqual({ x: 1.25, y: 2.5 });
  });
  it('시작 자리를 보낸 400 VALIDATION = START_400 · 시작 자리 거절 코드 = 읽을 글', async () => {
    const start = await openAdd();
    await choose('출발점', 'wp:wp-a');
    start.mockRejectedValueOnce(new ApiFail(400, 'VALIDATION', 'server x'));
    await go();
    expect($('[role="alert"]', document)!.textContent).toBe(START_400);
    start.mockRejectedValueOnce(new ApiFail(409, 'SIM_SPAWN_UNSUPPORTED', 'server x'));
    await go();
    expect($('[role="alert"]', document)!.textContent).toBe(ADD_FAIL.SIM_SPAWN_UNSUPPORTED);
  });
  it('승인 판이 아니면 기본 출발점만', async () => {
    const start = await openAdd('PENDING');
    expect($<HTMLButtonElement>('button[aria-label="출발점"]', document)!.disabled).toBe(true);
    expect($('[data-start-why]', document)!.textContent).toContain('승인 판이 아니라');
    await go();
    expect(body(start)).not.toHaveProperty('start');
  });
});

describe('임시 비밀번호 다시 발급(서버 단위 4 · 배포 전)', () => {
  const FAKE = 'fake-temp-0000';   // 시험용 가짜 글(실제 비밀번호 아님)
  // W54: 잠긴 계정은 사용자 표에서 숨김 → 다시 발급 대상 u-b 는 잠기지 않은 계정(창 안 「잠긴 계정은 잠긴 채로」 글은 그대로 본다)
  const UU = (id: string, name: string, role: string) => ({ id, username: id, display_name: name, role, locked: false, robot_ids: [], created_at: '2026-11-01T00:00:00Z' });
  let rep: Rep = { status: 204 };
  function serveUsers() {
    calls = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname.replace('/api/v1', ''), method = init?.method ?? 'GET';
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const r: Rep = path === '/users' ? { status: 200, body: { items: [UU('u-lead', '나', 'ORG_ADMIN'), UU('u-b', '운영자 B', 'OPERATOR')], next_cursor: null } }
        : path === '/robots' || path.endsWith('/sessions') || path === '/events' ? { status: 200, body: { items: [], next_cursor: null } }
        : method === 'POST' && path === '/users/u-b/password' ? rep : { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x', detail: {} } } };
      return new Response(r.status === 204 ? null : typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    });
  }
  async function openReset() {
    serveUsers();
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SettingsU9 user={ADMIN} setMe={() => {}} refresh={() => {}} initial="users" />); });
    await flush();
    act(() => $<HTMLElement>('[data-u9-reset="u-b"]')!.click()); await flush();
    return $<HTMLFormElement>('form[data-u9-reset-form]')!;
  }
  const pw = () => $<HTMLInputElement>('form[data-u9-reset-form] input[name="temp_password"]');
  const send = async () => { act(() => { $<HTMLFormElement>('form[data-u9-reset-form]')!.requestSubmit(); }); await flush(); };
  const posts = () => calls.filter((c) => c.method === 'POST');

  it('창: 세션이 끝나고 잠긴 계정은 잠긴 채라고 알림 · 칸은 password 꼴 · 내 줄에는 없음', async () => {
    const form = await openReset();
    expect($('[data-u9-reset="u-lead"]')).toBeNull();
    expect(form.querySelector('[data-u9-reset-warn]')!.textContent).toContain('로그인이 모두 끝납니다');
    expect(form.querySelector('[data-u9-reset-warn]')!.textContent).toContain('잠긴 계정은 잠긴 채로');
    expect(pw()!.type).toBe('password');
  });
  it('보내면 POST /users/{id}/password { temp_password } · 204 면 창이 닫히고 값이 어디에도 남지 않음', async () => {
    const log = vi.spyOn(console, 'log'), info = vi.spyOn(console, 'info');
    rep = { status: 204 };
    await openReset();
    setVal(pw()!, FAKE); await send();
    expect(posts()).toEqual([{ method: 'POST', path: '/users/u-b/password', body: { temp_password: FAKE } }]);
    expect($('form[data-u9-reset-form]')).toBeNull();
    expect(box.textContent).toContain(PW_RESET_DONE);
    expect(document.body.innerHTML).not.toContain(FAKE);
    expect([...log.mock.calls, ...info.mock.calls].flat().join(' ')).not.toContain(FAKE);
  });
  it('닫으면 칸을 비움(다시 열면 빈 칸)', async () => {
    await openReset();
    setVal(pw()!, FAKE);
    act(() => [...document.querySelectorAll<HTMLButtonElement>('form[data-u9-reset-form] button')].find((b) => b.textContent === '취소')!.click()); await flush();
    expect($('form[data-u9-reset-form]')).toBeNull();
    act(() => $<HTMLElement>('[data-u9-reset="u-b"]')!.click()); await flush();
    expect(pw()!.value).toBe('');
    expect(posts()).toHaveLength(0);
  });
  it('거절 글: 403 · 409 SELF_PASSWORD_RESET · 404(봉투 있음) · 경로 없는 옛 서버(404 · 405 봉투 없음)', () => {
    expect(resetFail(new ApiFail(403, 'FORBIDDEN', 'x', true))).toBe('총괄만 임시 비밀번호를 다시 발급할 수 있습니다.');
    expect(resetFail(new ApiFail(409, 'SELF_PASSWORD_RESET', 'x', true))).toContain('내 계정은');
    expect(resetFail(new ApiFail(404, 'NOT_FOUND', 'x', true))).toContain('이 사용자를 찾을 수 없습니다');
    expect(resetFail(new ApiFail(404, 'INTERNAL_ERROR', 'x', false))).toBe(PW_NO_SERVER);
    expect(resetFail(new ApiFail(405, 'INTERNAL_ERROR', 'x', false))).toBe(PW_NO_SERVER);
    for (const t of [PW_NO_SERVER, PW_RESET_DONE, resetFail(new ApiFail(409, 'SELF_PASSWORD_RESET', 'x', true)), '임시 비밀번호 다시 발급', '이 사용자의 로그인이 모두 끝납니다(휴대폰 출입증 포함). 잠긴 계정은 잠긴 채로 둡니다.'])
      expect(en(t), t).toMatch(/^[^가-힣]+$/);
  });
  it('배포 전 서버(경로 없음 404 · 본문 FastAPI 꼴): 깨지지 않고 「서버가 아직 이 기능을 주지 않습니다」 · 칸은 비움', async () => {
    rep = { status: 404, body: '{"detail":"Not Found"}' };
    await openReset();
    setVal(pw()!, FAKE); await send();
    expect($('form[data-u9-reset-form] [role="alert"]')!.textContent).toBe(PW_NO_SERVER);
    expect(pw()!.value).toBe('');
    rep = { status: 405, body: '{"detail":"Method Not Allowed"}' };
    setVal(pw()!, FAKE); await send();
    expect($('form[data-u9-reset-form] [role="alert"]')!.textContent).toBe(PW_NO_SERVER);
  });
});

describe('클립 보관 기간(서버 단위 6 · B5: 기간이 지나면 기록에서 지워진 것으로 보임 · 서버 파일은 남음)', () => {
  const submit = () => $<HTMLButtonElement>('form button[type="submit"]', $('section[aria-label="클립 보관"]')!)!;
  const days = () => $<HTMLInputElement>('input[name="clip_retention_days"]')!;
  it('저장 전에 되돌릴 수 없다는 확인 · 확인해야 PATCH · 취소면 보내지 않음', async () => {
    serve({ clip_retention_days: 30 }, (b) => ({ status: 200, body: { clip_retention_days: 30, ...b } }));
    await open(ADMIN, 'clip');
    setVal(days(), '14');
    act(() => submit().click()); await flush();
    expect(patches()).toHaveLength(0);
    expect($('[data-save-warn]')!.textContent).toBe(clipWarn(14));
    expect(clipWarn(14)).toBe('저장하면 14 일보다 오래된 영상이 기록에서 지워집니다.');
    expect(submit().textContent).toBe('이대로 저장');
    act(() => [...$('section[aria-label="클립 보관"]')!.querySelectorAll('button')].find((b) => b.textContent === '취소')!.click()); await flush();
    expect($('[data-save-warn]')).toBeNull();
    expect(patches()).toHaveLength(0);
    act(() => submit().click()); await flush();
    act(() => submit().click()); await flush();
    expect(patches().map((c) => c.body)).toEqual([{ clip_retention_days: 14 }]);
  });
  it('GET 의 30 은 보이기 기본값 · 그대로 30 을 저장할 수도 있음(확인 뒤) · 글에 「기본 30」 · 「자동 정리는 아직」 없음', async () => {
    serve({ clip_retention_days: 30 }, (b) => ({ status: 200, body: { clip_retention_days: 30, ...b } }));
    await open(ADMIN, 'clip');
    const card = $('section[aria-label="클립 보관"]')!;
    expect(card.textContent).toContain('기간이 지난 영상은 기록에서 지움');   // W125: 설명 문단 대신 칸 아래 짧은 한 줄 · W179: 「저장 전에는 안 지움」 은 저장 확인 글(clipWarn)이 말하므로 뺌
    expect(card.textContent).not.toContain('기본 30');
    expect(card.textContent).not.toContain('자동 정리는 아직');
    act(() => submit().click()); await flush();
    expect($('[data-save-warn]')!.textContent).toBe(clipWarn(30));
    act(() => submit().click()); await flush();
    expect(patches().map((c) => c.body)).toEqual([{ clip_retention_days: 30 }]);
  });
  it('410 CLIP_EXPIRED · 목록 FAILED/CLIP_EXPIRED = 「보관 기간이 지나 삭제된 클립입니다.」 · 영어', () => {
    expect(clipFail(new ApiFail(410, 'CLIP_EXPIRED', 'server x', true))).toBe(CLIP_EXPIRED);
    expect(clipReason({ status: 'FAILED', reason: 'CLIP_EXPIRED' } as never)).toBe(CLIP_EXPIRED);
    expect(en(CLIP_EXPIRED)).toBe('This clip has passed its retention period and was deleted.');
    expect(en(clipWarn(7))).toBe('Saving removes clips older than 7 days from records.');
    for (const t of ['보관 기간', '기간이 지난 영상은 기록에서 지움', '지우지 않음 · 시각 · 로봇 · 내용은 남음']) expect(en(t), t).toMatch(/^[^가-힣]+$/);
  });
});

describe('시뮬 추가 환경(W101 · 빈 공간 · 장애물 = 서버 세계 env 칸 · app-lx 21:03)', () => {
  async function openSim(worlds: unknown = { worlds: [{ id: 'w1', name: '시험 지도', spawn_floor_ids: [] }], slots: ['s1'] }) {
    const w = vi.spyOn(api, 'simWorlds');
    if (worlds instanceof Error) w.mockRejectedValue(worlds); else w.mockResolvedValue(worlds as never);
    vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], cleanup: [], manager_error: null } as never);
    vi.spyOn(api, 'saveRobot').mockResolvedValue({} as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SimAdd close={() => {}} done={() => {}} />); });
    await flush();
  }
  const go = async () => { act(() => { $<HTMLFormElement>('form.addf-form', document)!.requestSubmit(); }); await flush(); };
  const pickMap = async (v: string) => { act(() => $<HTMLElement>(`[data-sim-map="${v}"]`, document)!.click()); await flush(); };   // W26 시안 #9: 지도 = 그림 카드
  it('환경 칸: 서버 목록에 env 세계가 없으면 꺼짐 + 「서버에 아직 없음」 · env 없는 세계 = site(지도 고르기) · 임시 env 칸은 보내지 않음', async () => {
    const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 's1', world_id: 'w1' } as never);
    await openSim();   // w1 = env 칸 없음 → site
    const chips = () => [...document.querySelectorAll<HTMLButtonElement>('[data-sim-env-chip]')].map((b) => [b.textContent, b.disabled]);
    expect(chips()).toEqual([['빈 공간', true], ['장애물', true]]);   // 늘 두 칩 · 둘 다 꺼짐
    expect([...document.querySelectorAll<HTMLElement>('[data-sim-env-why]')].map((x) => x.textContent)).toEqual(['빈 공간 · 장애물 환경은 아직 제공되지 않습니다.']);
    expect($('[data-start-why]', document)!.textContent).toBe('이 지도는 층 지도가 없어 기본 출발점만 쓸 수 있습니다.');
    await pickMap('w1');
    await go();
    expect(start.mock.calls[0][0]).toEqual({ world_id: 'w1', robot_id: 's1', auto_name: true });
  });
  it('환경 칸: env empty · 장애물 경기장(obstacle_arena) 세계가 있으면 켜짐 (팀장 12/04 00:23) · 고르면 그 world_id · 지도 고르기에는 site 세계만', async () => {
    const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 's1', world_id: 'obstacle_arena' } as never);
    await openSim({ worlds: [{ id: 'w1', name: '시험 지도', spawn_floor_ids: [] }, { id: 'w2', name: '공장', spawn_floor_ids: [], env: 'site' },
      { id: 'sim-empty', name: '빈 공간', spawn_floor_ids: [], env: 'empty' }, { id: 'obstacle_arena', name: '장애물 경기장', spawn_floor_ids: [], env: 'obstacles' }], slots: ['s1'] });
    expect(worldEnv({ id: 'x', name: 'x', description: '' })).toBe('site');
    expect([...document.querySelectorAll<HTMLButtonElement>('[data-sim-env-chip]')].map((b) => b.disabled)).toEqual([false, false]);
    expect($('[data-sim-env-why]', document)).toBeNull();
    expect([...document.querySelectorAll<HTMLElement>('[data-sim-map]')].map((o) => o.dataset.simMap)).toEqual(['w1', 'w2']);
    await pickMap('w2');
    act(() => $<HTMLButtonElement>('[data-sim-env-chip="obstacles"]', document)!.click()); await flush();
    expect($('[data-sim-env-chip="obstacles"]', document)!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-sim-env-map="obstacles"]', document)).not.toBeNull();   // 환경 칩을 골라도 지도 칸 자리 그대로 · 그 환경 카드 하나(팀장 12/03 12:07)
    await go();
    expect(start.mock.calls[0][0]).toEqual({ world_id: 'obstacle_arena', robot_id: 's1', auto_name: true });
  });
  it('장애물 칩: 옛 sim-obstacles 세계만 있으면 꺼짐 · 까닭 한 줄 (팀장 12/04 00:23 「예전 지도는 휴지통」)', async () => {
    await openSim({ worlds: [{ id: 'w1', name: '시험 지도', spawn_floor_ids: [] }, { id: 'sim-empty', name: '빈 공간', spawn_floor_ids: [], env: 'empty' },
      { id: 'sim-obstacles', name: '장애물', spawn_floor_ids: [], env: 'obstacles' }], slots: ['s1'] });
    expect([...document.querySelectorAll<HTMLButtonElement>('[data-sim-env-chip]')].map((b) => [b.dataset.simEnvChip, b.disabled])).toEqual([['empty', false], ['obstacles', true]]);
    expect([...document.querySelectorAll<HTMLElement>('[data-sim-env-why]')].map((x) => x.textContent)).toEqual(['장애물 환경은 아직 제공되지 않습니다.']);
  });
  it('한 환경만 서버에 있으면 그 칩만 켜짐 · 까닭 한 줄', async () => {
    await openSim({ worlds: [{ id: 'w1', name: '시험 지도', spawn_floor_ids: [] }, { id: 'sim-empty', name: '빈 공간', spawn_floor_ids: [], env: 'empty' }], slots: ['s1'] });
    expect([...document.querySelectorAll<HTMLButtonElement>('[data-sim-env-chip]')].map((b) => [b.dataset.simEnvChip, b.disabled])).toEqual([['empty', false], ['obstacles', true]]);
    expect([...document.querySelectorAll<HTMLElement>('[data-sim-env-why]')].map((x) => x.textContent)).toEqual(['장애물 환경은 아직 제공되지 않습니다.']);
  });
  it('다른 세계 로봇이 돌면(SIM_WORLD_BUSY) 까닭 한 줄 · 영어', async () => {
    vi.spyOn(api, 'simStart').mockRejectedValue(new ApiFail(409, 'SIM_WORLD_BUSY', 'busy', true));
    await openSim();
    await pickMap('w1');
    await go();
    expect($('[role="alert"]', document)!.textContent).toBe(WORLD_BUSY);
    expect(en(WORLD_BUSY)).toMatch(/^[^가-힣]+$/); expect(en('빈 공간 · 장애물 환경은 아직 제공되지 않습니다.')).toMatch(/^[^가-힣]+$/);
  });
  it('지도 탭에 등록된 시뮬 세계 가운데 서버 목록에 없는 것 = 회색 잠금 카드 + 까닭 한 줄(빈 공간 · 장애물 · 실기 현장은 빼고 · 12/02 A2)', async () => {
    const fl = (id: string, v: string | null) => ({ id, name: '1층', level: 1, approved_version_id: v });
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [
      { id: 's-sim', name: '시뮬 월드', purpose: 'SIM', buildings: [
        { id: 'b-fac', name: '큰 공장', sim_world_id: 'w1', floors: [fl('f-fac', 'v-fac')] },
        { id: 'b-plant', name: '공정동 A', sim_world_id: 'plant_a', floors: [fl('f-p1', 'v-p1'), { ...fl('f-p2', 'v-p2'), name: '2층', level: 2 }] },
        { id: 'b-empty', name: '빈 공간', sim_world_id: 'sim_empty', floors: [fl('f-e', 'v-e')] },
        { id: 'b-none', name: '판 없음', sim_world_id: 'warehouse', floors: [fl('f-n', null)] }] },
      { id: 's-real', name: '장애물 경기장', purpose: 'REAL', buildings: [{ id: 'b-real', name: '장애물 경기장', sim_world_id: null, floors: [fl('f-r', 'v-r')] }] }], next_cursor: null } as never);
    vi.spyOn(api, 'version').mockRejectedValue(new Error('no'));
    await openSim();
    const cards = [...document.querySelectorAll<HTMLButtonElement>('[data-sim-map-locked]')];
    expect(cards.map((b) => [b.getAttribute('data-sim-map-locked'), b.disabled])).toEqual([['plant_a', true]]);
    expect($('[data-sim-map-locked-why]', document)!.textContent).toBe(MAP_LOCKED);
    expect(cards[0].getAttribute('aria-describedby')).toBe($('[data-sim-map-locked-why]', document)!.id);
    expect($('[data-sim-map="w1"]', document)).toBeTruthy();
    expect(en(MAP_LOCKED)).toMatch(/^[^가-힣]+$/);
    expect(cards[0].querySelector('[data-sim-map-locked-tag]')!.textContent).toBe(LOCKED_TAG);   // 까닭은 카드 안(LIST 28 · 카드 밖 줄이 「이름」 에 겹침)
    expect(en(LOCKED_TAG)).toMatch(/^[^가-힣]+$/);
  });
  it('이름 칸에 넣은 이름은 앞뒤 공백을 빼고 name 으로 보낸다(auto_name 없음 · 12/02 A2)', async () => {
    const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 's1', world_id: 'w1' } as never);
    await openSim();
    act(() => { root!.render(<SimAdd close={() => {}} done={() => {}} />); }); await flush();
    const input = $<HTMLInputElement>('input[name="name"]', document)!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  순찰 시뮬 '); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await pickMap('w1');
    await go();
    expect(start).toHaveBeenCalledWith({ world_id: 'w1', robot_id: 's1', name: '순찰 시뮬' }, undefined);
  });
  it('이름 칸을 비우면 자동 이름을 요청하고 이름 저장 요청 없이 로봇을 연다', async () => {
    const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 's1', world_id: 'w1' } as never);
    await openSim();
    const done = vi.fn();
    act(() => { root!.render(<SimAdd close={() => {}} done={done} names={['K-01', 'K-07', '시뮬 1']} />); }); await flush();
    expect($<HTMLInputElement>('input[name="name"]', document)!.placeholder).toBe('K-08');
    await pickMap('w1');
    await go();
    expect(start).toHaveBeenCalledWith({ world_id: 'w1', robot_id: 's1', auto_name: true }, undefined);
    expect(api.saveRobot).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith('s1');
  });
  it('FIX-LIST 23: 빈 이름 제안은 보관(지운) 로봇 이름까지 센 번호 = 서버가 붙일 번호', async () => {
    vi.spyOn(api, 'archivedRobots').mockResolvedValue({ items: [{ id: 'g', name: 'K-17', model: 'go2', simulation: true, demo: false, robot_serial: null, owner: null, archived_at: '2026-12-03T00:00:00Z' }] });
    await openSim();
    act(() => { root!.render(<SimAdd close={() => {}} done={() => {}} names={['K-01', 'K-16']} />); }); await flush();
    expect($<HTMLInputElement>('input[name="name"]', document)!.placeholder).toBe('K-18');
  });
  it('세계 목록이 비면 고르기 꺼짐 + 까닭 한 줄', async () => {
    await openSim({ worlds: [], slots: ['s1'] });
    expect($<HTMLButtonElement>('[data-sim-site-chip]', document)!.disabled).toBe(true);   // W26: 「지도」 칩
    expect($('[role="status"]', document)!.textContent).toBe('선택할 수 있는 시뮬 지도가 없습니다.');
    const why = [...document.querySelectorAll('[data-u2] *, form *')].filter((e) => e.children.length === 0 && e.textContent === NO_MAPS);
    expect(why.length).toBe(1); expect(why[0].matches('[data-sim-map-why]')).toBe(true);
    expect(why[0].parentElement?.nextElementSibling?.matches('[data-sim-make]')).toBe(true);
    expect($('[data-sim-board]', document)!.textContent).not.toContain(NO_MAPS);
  });
  it('세계 목록을 못 받으면 고르기 꺼짐 + 까닭 한 줄 · 다시 불러오기', async () => {
    await openSim(new ApiFail(503, 'SIM_MANAGER_UNAVAILABLE', '시뮬 관리자에 연결하지 못했습니다.'));
    expect($<HTMLButtonElement>('[data-sim-site-chip]', document)!.disabled).toBe(true);
    expect($('[role="alert"]', document)!.textContent).toBe('시뮬 관리자에 연결하지 못했습니다.');
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === '다시 불러오기')).toBe(true);
  });
});
