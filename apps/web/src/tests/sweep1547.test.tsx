// BUTTON-SWEEP-1547 F2 · F4: 같은 상태는 모든 자리에서 같은 말
// F2: 내가 조종권을 쥐고(이 화면 rt lease) 서버 목록 lease.driving 이 거짓(입력 2 초 밖)이어도 머리줄 칩 「조종 중」 과 같게 타일 · 목록 줄도 「조종 중」
// F4: 붙기 전 시뮬(online 거짓 · seenAt 없음) = 배지 「연결 전」 · 연결 칸도 「연결 전」(옛: 「서버 · 시뮬 계산」)
import { afterEach, expect, it, vi } from 'vitest';
import type { Robot } from './fixtures';
import { facts, stateWord } from '../proto/u5';
import { railLine } from '../screens/u4/robotu4';
import { rt } from '../rt';

afterEach(() => { vi.restoreAllMocks(); });
const k18 = { id: 'k18', name: 'K-18', owner: 'u-park', ownerName: '박OO', battery: 90, seenAt: '17:00:00', online: true, sim: true, status: 'TELEOP',
  holder: { type: 'USER', id: 'u-park', name: '박OO', driving: false } } as unknown as Robot;

it('F2 내 조종권 + 입력 없음: 타일 배지 · 목록 줄 = 「조종 중」 · 화면이 조종권을 쥐지 않았으면 옛 규칙(조종권)', () => {
  const real = rt.get.bind(rt);
  const spy = vi.spyOn(rt, 'get').mockImplementation((id: string) => (id === 'k18' ? { ...real(id), lease: { lease_id: 'L1' } } as never : real(id)));
  const f = facts(k18, 'u-park', new Map());
  expect(f.driving).toBe(true); expect(stateWord(f)).toBe('조종 중');
  expect(railLine(k18, 'u-park', false, stateWord(f))).toBe('시뮬 · 조종 중 · 나');
  spy.mockRestore();
  const g = facts(k18, 'u-park', new Map());
  expect(g.driving).toBe(false);
  expect(railLine(k18, 'u-park', false, stateWord(g))).toContain('조종권');
  // 남의 로봇은 서버 lease.driving 그대로
  expect(facts({ ...k18, holder: { type: 'USER', id: 'u-lee', name: '운영자 B', driving: false } } as unknown as Robot, 'u-park', new Map()).driving).toBe(false);
});

it('F4 붙기 전 시뮬 = 배지와 연결 칸 모두 「연결 전」 · 붙은 시뮬은 「서버 · 시뮬 계산」 그대로', () => {
  const pre = facts({ ...k18, online: false, seenAt: undefined, status: 'IDLE', holder: null } as unknown as Robot, 'u-park', new Map());
  expect(pre.link).toEqual(['연결 전', '', '']);   // 배지 「연결 전」 은 서버 연결이 열린 화면에서(이 시험은 소켓 없음)
  const on = facts({ ...k18, status: 'IDLE', holder: null } as unknown as Robot, 'u-park', new Map());
  expect(on.link).toEqual(['서버', '시뮬 계산', '']);
});
