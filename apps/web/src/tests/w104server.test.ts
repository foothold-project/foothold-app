// W104 · OWNER-1859 서버 계약(/home/jay/data/foothold/BUTTONS-SERVER-1130.md)으로 바꾼 실시간 길: run.control resume_from · 답 ok 뒤 한 번(ok) ·
// 폰이 받는 pairing_qr 프레임 · state.qr_wait 읽기 · 새 글 영어
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../lang';
import { rt, runSay } from '../rt';
import { qrWaitLeft, qrWaitText } from '../screens/u4/robotu4';
import { PHONE_NONE } from '../screens/u2/pairflow';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';

beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); });
afterEach(() => { rt.disconnect(); vi.unstubAllGlobals(); });

let unwatch: (() => void) | null = null;
afterEach(() => { unwatch?.(); unwatch = null; });
function open() {
  rt.connect(['r1']); unwatch = rt.watch('r1');   // 조종 화면이 연 동안만 조종권을 쥠(없으면 hidden 으로 돌려줌)
  const w = FakeWS.last;
  w.open(); w.recv(state('r1', { latched: false })); w.recv(lease('r1', { id: 'u1', name: 'X' }, 'L-1'));
  return w;
}

describe('rt.run resume_from · ok', () => {
  it('resume 에만 resume_from 을 싣고 · ok 는 서버 답 ok 뒤 한 번 · 거절이면 부르지 않음', () => {
    const w = open(), held: Msg[] = [];
    w.auto = (m) => { if (m.t === 'run.control') held.push(m); return m.t === 'run.control' ? undefined : { ok: true }; };   // run.control 답은 손으로
    const ok = vi.fn();
    rt.run('r1', 'resume', { run_id: 'run1' }, false, { resume_from: 0, ok });
    expect(held.map((m) => [m.op, m.resume_from, m.lease_id])).toEqual([['resume', 0, 'L-1']]);
    expect(ok).not.toHaveBeenCalled();
    w.recv({ t: 'reply', id: held[0].id, ok: true });
    expect(ok).toHaveBeenCalledTimes(1);
    rt.run('r1', 'return', { run_id: 'run1' }, false, { resume_from: 3, ok });
    expect('resume_from' in held[1]).toBe(false);   // return 에는 싣지 않음
    w.recv({ t: 'reply', id: held[1].id, ...fail('RESUME_REJECTED') });
    expect(ok).toHaveBeenCalledTimes(1);
    expect(rt.get('r1').runReq?.code).toBe('RESUME_REJECTED');
  });
});

describe('폰: pairing_qr 프레임', () => {
  it('받으면 알림 · 늦게 연 화면은 시간 안이면 바로 받음 · 모양이 틀리면 버림 · 로그아웃이면 지움', () => {
    const w = open(), got = vi.fn();
    const off = rt.onPairingQr(got);
    w.recv({ t: 'pairing_qr', offer_id: 'of1', code: 'C'.repeat(24) });   // expires_at 없음 = 버림
    expect(got).not.toHaveBeenCalled();
    const qr = { offer_id: 'of1', code: 'C'.repeat(24), expires_at: new Date(Date.now() + 60_000).toISOString() };
    w.recv({ t: 'pairing_qr', ...qr });
    expect(got).toHaveBeenCalledWith(qr);
    off();
    const late = vi.fn(); rt.onPairingQr(late)();
    expect(late).toHaveBeenCalledWith(qr);
    w.recv({ t: 'pairing_qr', ...qr, expires_at: new Date(Date.now() - 1000).toISOString() });
    const old = vi.fn(); rt.onPairingQr(old)();
    expect(old).not.toHaveBeenCalled();   // 시간 지난 QR 은 다시 그리지 않음
    rt.disconnect();
    const after = vi.fn(); rt.onPairingQr(after)();
    expect(after).not.toHaveBeenCalled();
  });
});

describe('state.qr_wait · 새 글 영어', () => {
  it('WAITING 이고 숫자일 때만 남은 초(올림)', () => {
    expect(qrWaitLeft({ qr_wait: { state: 'WAITING', left_s: 119.1 } })).toBe(120);
    expect(qrWaitLeft({ qr_wait: null })).toBeNull();
    expect(qrWaitLeft({})).toBeNull();
    expect(qrWaitLeft({ qr_wait: { state: 'WAITING', left_s: 'x' } })).toBeNull();
    expect(qrWaitLeft(null)).toBeNull();
  });
  it('영어에 한글이 남지 않음', () => {
    for (const t of [qrWaitText(87), PHONE_NONE, runSay('RESUME_REJECTED', 'K-04')]) expect(en(t), t).toMatch(/^[^가-힣]+$/);
  });
});
