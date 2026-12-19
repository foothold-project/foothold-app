// #602 검토 H1 · H2 · G1: 관문 닫힘 잠금을 사람 STOP 확인으로 읽지 않고, FIELD_GATE_CLOSED 안내는 허용이어도 보인다
import { expect, it } from 'vitest';
import { GATE_STOP_TEXT, STOP_UNKNOWN_TEXT, shownDriveBlocked, stopReach } from '../rt';
import { stopLine } from '../serverdrive';
import { en } from '../lang';
import { state } from './fakeWs';

it('stopReach: CLOSED 는 gate, stop_applied true 만 applied, false 는 other, 값 없음(undefined · null)은 unknown (app-lx 08:23)', () => {
  expect(stopReach(state('r1', { field_gate: 'CLOSED', stop_applied: false }))).toBe('gate');
  expect(stopReach(state('r1', { field_gate: 'CLOSED', stop_applied: true }))).toBe('gate');
  expect(stopReach(state('r1', { field_gate: 'CLOSED' }))).toBe('gate');
  expect(stopReach(state('r1', { field_gate: 'OPEN', stop_applied: false }))).toBe('other');
  expect(stopReach(state('r1', { field_gate: 'OPEN', stop_applied: true }))).toBe('applied');
  expect(stopReach(state('r1', { stop_applied: true }))).toBe('applied');
  expect(stopReach(state('r1'))).toBe('unknown');
  expect(stopReach(state('r1', { field_gate: 'OPEN', stop_applied: null }))).toBe('unknown');
  expect(stopReach(null)).toBe('unknown');
  // app-lx 09:57: 풀린 동안의 stop_applied(앞 STOP 이 남긴 true)는 읽지 않음
  expect(stopReach(state('r1', { latched: false, stop_applied: true }))).toBe('unknown');
  expect(stopReach(state('r1', { latched: null, stop_applied: false }))).toBe('unknown');
  expect(stopReach(state('r1', { latched: true, stop_applied: true }))).toBe('applied');
});

const stop = { phase: 'sent' as const, at: 0, n: 1, g0: 1, conn: 1, rev: 0, latched: true as const };

it('stopLine: 관문 닫힘이면 리모컨 안내, 로봇 정지 확인 아님 (G1 · H1)', () => {
  const closed = state('r1', { stop_gen: 2, field_gate: 'CLOSED', field_gate_reason: 'APPROVAL_OFF', stop_applied: false });
  expect(stopLine({ stop, state: closed })).toEqual({ tone: 'bad', text: GATE_STOP_TEXT });
  expect(stopLine({ stop: { ...stop, latched: undefined }, state: closed })?.text).toBe(GATE_STOP_TEXT);
});

it('stopLine: 관문이 다시 열려도 사람 STOP 이 반영 안 된 잠금은 확인 대기 (H1)', () => {
  const other = state('r1', { stop_gen: 2, field_gate: 'OPEN', stop_applied: false });
  expect(stopLine({ stop, state: other })?.tone).toBe('warn');
  expect(stopLine({ stop, state: { ...other, stop_applied: true } })?.tone).toBe('ok');
});

it('stopLine: stop_applied 가 없으면(옛 서버 · 오래된 상태 · 보낸 STOP 없음. 8830 시뮬은 잠김 때 true 를 채워 보냄 · app-lx 14:47 실측) 잠금 · 출력 0 · 속도 0 이어도 로봇 정지 확인 아님 · 미확인(서버 보고 없음) (app-lx 08:23)', () => {
  for (const st of [state('r1', { stop_gen: 2 }), state('r1', { stop_gen: 2, field_gate: 'OPEN', stop_applied: null })]) {
    const l = stopLine({ stop, state: st })!;
    expect(l.text).not.toContain('로봇 정지 확인');   // 확인 글귀가 아예 없음(훑어 읽어도 오해 없게)
    expect(l.text).toBe('정지 요청 받음 · 로봇 정지 미확인 (서버 보고 없음)');
    expect(l.tone).not.toBe('ok');
    expect(l).toEqual({ tone: 'warn', text: STOP_UNKNOWN_TEXT });
    expect(stopLine({ stop: { ...stop, phase: 'fallback' }, state: st })).toEqual({ tone: 'warn', text: '정지 요청 받음(대체 경로) · 로봇 정지 미확인 (서버 보고 없음)' });
  }
  expect(stopLine({ stop, state: state('r1', { stop_gen: 2, stop_applied: true }) })).toEqual({ tone: 'ok', text: '로봇 정지 확인 · 잠금·출력 0·수평 속도 0' });
  expect(stopLine({ stop, state: state('r1', { stop_gen: 2, stop_applied: false }) })).toEqual({ tone: 'warn', text: '정지 요청 접수 · 로봇 정지 확인 대기' });
  expect(stopLine({ stop, state: state('r1', { stop_gen: 2, field_gate: 'CLOSED', field_gate_reason: 'APPROVAL_OFF' }) })).toEqual({ tone: 'bad', text: GATE_STOP_TEXT });
  // 아직 잠금 전(이 STOP 의 잠금을 못 받음)은 값이 없어도 원래대로 «확인 대기»
  expect(stopLine({ stop: { ...stop, latched: undefined }, state: state('r1', { stop_gen: 2 }) })?.text).toBe('정지 요청 접수 · 로봇 정지 확인 대기');
});

it('shownDriveBlocked: 허용이 아니면 목록 그대로, 허용이면 FIELD_GATE_CLOSED 만 (H2)', () => {
  expect(shownDriveBlocked(false, ['AGENT_OFFLINE'])).toEqual(['AGENT_OFFLINE']);
  expect(shownDriveBlocked(true, ['FIELD_GATE_CLOSED'])).toEqual(['FIELD_GATE_CLOSED']);
  expect(shownDriveBlocked(true, [])).toBeNull();
  expect(shownDriveBlocked(true, null)).toBeNull();
  expect(shownDriveBlocked(undefined, undefined)).toBeNull();
});

it('미확인 글(한국어 · 영어 · 대체 경로)에는 「로봇 정지 확인」 · 「stop confirmed」 가 아예 없음 (reviewer 08:30)', () => {
  const st = state('r1', { stop_gen: 2 });
  const ko = [stopLine({ stop, state: st })!.text, stopLine({ stop: { ...stop, phase: 'fallback' }, state: st })!.text];
  expect(ko).toEqual(['정지 요청 받음 · 로봇 정지 미확인 (서버 보고 없음)', '정지 요청 받음(대체 경로) · 로봇 정지 미확인 (서버 보고 없음)']);
  for (const t of ko) {
    expect(t).not.toContain('로봇 정지 확인');
    const e = en(t) ?? '';
    expect(e).not.toBe(t);   // 영어판이 있음
    expect(e.toLowerCase()).not.toContain('stop confirmed');
    expect(e.toLowerCase()).not.toContain('confirmed');
  }
});

it('[reviewer 13:27 중] 풀린 뒤 남은 stop_applied true: stopReach unknown · STOP 줄은 「로봇 정지 확인」 · 「정지됨」 아님', () => {
  const left = state('r1', { connection: 'ONLINE', latched: false, stop_gen: 2, stop_applied: true, applied: [0, 0, 0], speed: 0 });
  expect(stopReach(left)).toBe('unknown');
  const t = stopLine({ stop, state: left })?.text ?? '';
  expect(t).not.toContain('로봇 정지 확인 ·');
  expect(t).not.toContain('정지됨');
  // 같은 값에 잠김만 true 면 확인(대조)
  expect(stopLine({ stop, state: { ...left, latched: true } })?.text).toContain('로봇 정지 확인 ·');
});
