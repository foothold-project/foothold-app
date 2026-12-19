// 영어판 안전 줄(reviewer 06:24): 정지 · 잠금 · 반납 줄을 실제 함수(stopLine · stopText · undelivered …)로 만들어 en() 에 넣는다.
// 화면 글이 틀 글로 바뀌어(예: `정지 요청 실패 · 현장 확인${why}`) 사전 · 규칙과 어긋나면 null 이나 한글이 남아 실패한다(따옴표 글만 보는 langkeys 가 못 잡는 것)
import { describe, expect, it } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { en } from '../lang';
import { stopLine, SD_NOTE } from '../serverdrive';
import { stopText } from '../drive';
import { STALLED, stopText as simStopText } from '../simdrive';
import { GATE_STOP_TEXT, NO_WAY_TEXT, NOT_SENT_TEXT, undelivered, type Live, type Stop } from '../rt';
import { lostText, type Robot } from '../fake';
import type { Sim } from '../phone';

const WHY = ['', '서버가 바쁩니다. 잠시 뒤 다시 누르세요.', '서버가 제시간에 답하지 않았습니다.'];
const PHASES: Stop['phase'][] = ['sending', 'sent', 'fallback', 'unsure', 'failed'];
const R = { id: 'r1', name: 'K-01', online: true, status: 'IDLE', seenAt: '14:00:00', battery: 80, owner: 'u', ownerName: 'X' } as unknown as Robot;
const st = (x: Partial<ScreenState>) => ({ connection: 'ONLINE', latched: true, applied: [0, 0], speed: 0, stop_applied: true, field_gate: 'OPEN', ...x }) as unknown as ScreenState;
const STATES: (ScreenState | null)[] = [null, st({}), st({ latched: false }), st({ applied: [] }), st({ applied: [0.3] }), st({ connection: 'OFFLINE' }),
  st({ phone_relay: {}, latched: null } as unknown as Partial<ScreenState>), st({ field_gate: 'CLOSED', stop_applied: false } as unknown as Partial<ScreenState>), st({ speed: 0.4 })];

/** 영어로 못 바뀌거나 한글이 남는 줄(이름 K-01 은 라틴) */
const bad = (lines: string[]) => [...new Set(lines.filter(Boolean))].filter((t) => { const o = en(t); return o == null || /[가-힣]/.test(o); });

describe('영어판 안전 줄(함수로 만든 글)', () => {
  it('serverdrive stopLine: 단계 · 사유 · 로봇 보고마다', () => {
    const out: string[] = [];
    for (const phase of PHASES) for (const why of WHY) for (const s of STATES) for (const extra of [{}, { latched: true as const }, { delivered: false as const }]) {
      const stop = { phase, at: 1, n: 1, g0: 0, conn: 0, rev: 0, ...(why ? { why } : {}), ...extra } as Stop;
      const l = stopLine({ stop, state: s }); if (l) out.push(l.text);
    }
    expect(out.length).toBeGreaterThan(5);
    expect(bad(out)).toEqual([]);
  });
  it('drive stopText(폰 · 관제 정지 띠): 단계 · 사유 · 로봇 보고마다', () => {
    const out: string[] = [];
    for (const phase of PHASES) for (const why of WHY) for (const s of STATES) for (const later of [0, 5]) for (const extra of [{}, { delivered: false as const }]) {
      const stop = { phase, at: 1, n: 1, g0: 0, conn: 0, rev: 0, ...(why ? { why } : {}), ...extra } as Stop;
      out.push(stopText(R, { stop, state: s, stateAt: later } as unknown as Live));
    }
    expect(bad(out)).toEqual([]);
  });
  it('simdrive stopText(폰 직결 정지)', () => {
    const out: string[] = [];
    for (const via of ['agent', 'cleanup', 'none'] as const) for (const step of ['pick', 'checking', 'drive']) for (const slotBusy of [false, true]) for (const s of [null, ...STATES]) for (const stAt of [0, 5])
      out.push(simStopText({ stop: { at: 1, via }, link: s ? { st: s, stAt } : null, step, slotBusy } as unknown as Sim));
    expect(bad(out)).toEqual([]);
  });
  it('폰 직결 끊긴 뒤: 새 연결 보고 · 옛 STOP 이력 · 확인 전 끊김 (chunk df483bc2)', () => {
    const out = ['지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고(새 연결): 로봇 풀림 · 출력 있음 · 이력 08:40:01 STOP 확인: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.',
      '지금 상태는 알 수 없습니다(연결 끊김) · 이력 08:40:01 STOP 확인: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.',
      '■ 정지 요청을 보냈지만 로봇 확인 전에 연결이 끊겼습니다. 멈췄는지 알 수 없습니다. 리모컨이나 현장에서 멈추세요. · 마지막으로 받은 보고(새 연결): 로봇 잠김 · 출력 0'];
    expect(bad(out)).toEqual([]);
  });
  it('보낼 길 없음 · 끊김 · 현장 승인 · 입력 0 안내 · 끊긴 로봇 줄', () => {
    const out = [GATE_STOP_TEXT, STALLED, NO_WAY_TEXT, NOT_SENT_TEXT, ...Object.values(SD_NOTE), lostText(R),
      undelivered({ phase: 'sent', at: 1, n: 1, g0: 0, conn: 0, rev: 0, delivered: false }, st({})) ?? '', undelivered({ phase: 'sent', at: 1, n: 1, g0: 0, conn: 0, rev: 0, delivered: false }, null) ?? ''];
    expect(bad(out)).toEqual([]);
  });
});
