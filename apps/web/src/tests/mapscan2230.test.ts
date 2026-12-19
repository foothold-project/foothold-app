// 팀장 12/03 22:30 그림 252~254 (지도 스캔 2): 스캔 화면에서 고른 로봇은 관제 · 로봇 화면 상태 배지가 「지도 스캔 중」 (scanbusy.ts · tileBadge 한 함수).
// 묶음은 임무 중과 같은 「바쁜」 쪽 · 빼면 원래 배지로 돌아온다
import { afterEach, describe, expect, it } from 'vitest';
import { facts, tileBadge, stateWord } from '../proto/u5';
import { railGroup } from '../screens/u4/railgroup';
import { stageOf } from '../fleetorder';
import { SCAN_BADGE, scanBusy } from '../scanbusy';
import type { Robot } from '../fake';

const r = { id: 'k10', name: 'K-10', owner: 'u-kim', ownerName: '총괄', battery: 80, seenAt: '22:30:00', online: true, sim: true, status: 'IDLE' } as unknown as Robot;
const f = () => facts(r, 'u-kim', new Map(), { demo: false, label: null, charging: false, job: null });
afterEach(() => scanBusy.set('k10', false));

describe('지도 스캔 중 배지 (팀장 22:30 2)', () => {
  it('고르면 「지도 스캔 중」 · 빼면 대기', () => {
    expect(tileBadge(f())?.key).toBe('idle');
    scanBusy.set('k10', true);
    const b = tileBadge(f());
    expect(b?.key).toBe('scan');
    expect(b?.text).toBe(SCAN_BADGE);
    expect(stateWord(f())).toBe(SCAN_BADGE);
    expect(railGroup(b)).toBe('run');
    expect(stageOf(b?.key)).toBe('run');
    scanBusy.set('k10', false);
    expect(tileBadge(f())?.key).toBe('idle');
  });
});

describe('배지는 스캔 중에만 (감사 0053 P47 · 고르기만 · 끝난 뒤 아님)', async () => {
  const { scanActive } = await import('../screens/u7/scan');
  it('모의: 시작 전 · 끝 = 꺼짐, 걷기 · 멈춤 = 켜짐', () => {
    expect(scanActive('idle', null)).toBe(false);
    expect(scanActive('done', null)).toBe(false);
    expect(scanActive('run', null)).toBe(true);
    expect(scanActive('paused', null)).toBe(true);
  });
  it('실기: 세션 없음 · 저장 · 끝 · 취소 · 실패 = 꺼짐, 시작 · 스캔 중 = 켜짐', () => {
    for (const s of [undefined, null, 'SAVING', 'FINALIZING', 'SAVED', 'RECEIVED_ONLY', 'CANCELLED', 'FAILED']) expect(scanActive(null, s)).toBe(false);
    expect(scanActive(null, 'STARTING')).toBe(true);
    expect(scanActive(null, 'RUNNING')).toBe(true);
  });
});
