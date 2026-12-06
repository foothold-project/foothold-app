// BUTTON-SWEEP-1547 F2 · F4: 같은 상태는 모든 자리에서 같은 말
// F2 (Codex UI3 2 · 팀장 01:4x): 「조종 중」 = 서버 목록 lease.driving(입력 2 초 안)만. 내가 조종권을 쥐어도(rt lease) 입력이 없으면 「조종권」 · 타일 · 목록 · 머리줄 칩 모두 같은 기준
// F4: 붙기 전 시뮬(online 거짓 · seenAt 없음) = 배지 「연결 전」 · 연결 칸도 「연결 전」(옛: 「서버 · 시뮬 계산」)
import { afterEach, expect, it, vi } from 'vitest';
import type { Robot } from './fixtures';
import { facts, stateWord } from '../proto/u5';
import { railLine } from '../screens/u4/robotu4';
import { barChipText } from '../screens/u4/barchip';
import { rt } from '../rt';

afterEach(() => { vi.restoreAllMocks(); });
const k18 = { id: 'k18', name: 'K-18', owner: 'u-park', ownerName: '박OO', battery: 90, seenAt: '17:00:00', online: true, sim: true, status: 'TELEOP',
  holder: { type: 'USER', id: 'u-park', name: '박OO', driving: false } } as unknown as Robot;

it('F2 내 조종권 + 입력 없음(lease.driving false) = 「조종권」 · 입력 2 초 안(driving true)만 「조종 중」 · 타일 · 목록 · 머리줄 칩 같은 기준', () => {
  const real = rt.get.bind(rt);
  const spy = vi.spyOn(rt, 'get').mockImplementation((id: string) => (id === 'k18' ? { ...real(id), lease: { lease_id: 'L1' } } as never : real(id)));
  const f = facts(k18, 'u-park', new Map());
  expect(f.driving).toBe(false); expect(stateWord(f)).not.toBe('조종 중');
  expect(railLine(k18, 'u-park', false, stateWord(f))).toContain('조종권');
  expect(railLine(k18, 'u-park', false, stateWord(f))).not.toContain('조종 중');
  const on = { ...k18, holder: { type: 'USER', id: 'u-park', name: '박OO', driving: true } } as unknown as Robot;
  const g = facts(on, 'u-park', new Map());
  expect(g.driving).toBe(true); expect(stateWord(g)).toBe('조종 중');
  expect(railLine(on, 'u-park', false, stateWord(g))).toBe('시뮬 · 조종 중 · 나');
  spy.mockRestore();
  // 머리줄 칩: 조종권만 = 「K-18 조종권」 · 입력 중 = 「K-18 조종 중」
  expect(barChipText({ at: null, name: '', holder: null, driving: [], held: ['K-18'] })).toBe('K-18 조종권');
  expect(barChipText({ at: null, name: '', holder: null, driving: ['K-18'], held: [] })).toBe('K-18 조종 중');
});

it('F4 붙기 전 시뮬 = 배지와 연결 칸 모두 「연결 전」 · 붙은 시뮬은 「서버 · 시뮬 계산」 그대로', () => {
  const pre = facts({ ...k18, online: false, seenAt: undefined, status: 'IDLE', holder: null } as unknown as Robot, 'u-park', new Map());
  expect(pre.link).toEqual(['연결 전', '', '']);   // 배지 「연결 전」 은 서버 연결이 열린 화면에서(이 시험은 소켓 없음)
  const on = facts({ ...k18, status: 'IDLE', holder: null } as unknown as Robot, 'u-park', new Map());
  expect(on.link).toEqual(['서버', '시뮬 계산', '']);
});
