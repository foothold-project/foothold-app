// BUTTON-SWEEP-1547 F3: 섬 지나가는 안내 우선순위 · 모드 「바꾸는 중」 은 따로 된 상태 줄 (Codex VERIFY-SWEEP-F3F6 1 · 2 · 3 차)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTE_RANK, holdNotes } from '../screens/u4/robotu4';
import u4src from '../screens/u4/robotu4.tsx?raw';
import gaitSrc from '../gait.tsx?raw';

describe('F3 섬 지나가는 안내 우선순위: 경고 · 정지 > 모드 결과 > 동작 결과 > 접수 (Codex VERIFY-SWEEP-F3F6 2 차)', () => {
  afterEach(() => { vi.useRealTimers(); });
  type N = { tone: 'stop' | 'warn' | 'caution' | 'lease' | 'done'; title: string };
  const ACC = '서버 접수 · 로봇의 결과를 기다리고 있습니다.';
  const rig = () => { vi.useFakeTimers(); const shown: [number, string][] = [], t0 = Date.now(); const h = holdNotes<N>((n) => { shown.push([Date.now() - t0, n.title]); }); return { h, shown, at: (ms: number) => vi.advanceTimersByTime(ms) }; };
  const last = (x: [number, string][]) => x[x.length - 1];
  it('모드 결과 뒤 바로 뜬 8 초 경고를 접수 안내가 덮지 않는다(옛: 2.186 초 만에 덮음)', () => {
    const { h, shown, at } = rig();
    h.note({ tone: 'caution', title: ACC }, 8000, NOTE_RANK.accept);
    at(8000); h.note({ tone: 'caution', title: 'Sports 모드로 바꿨습니다.' }, 2600, NOTE_RANK.mode);
    at(150); h.note({ tone: 'warn', title: '시험 경고' }, 8000);
    h.note({ tone: 'caution', title: ACC }, 8000, NOTE_RANK.accept);
    expect(last(shown)[1]).toBe('시험 경고');
    at(7999); expect(last(shown)[1]).toBe('시험 경고');
    at(1); expect(last(shown)).toEqual([16150, ACC]);
  });
  it('결과가 이미 나온 동작의 접수 안내는 버린다 · 동작 결과는 모드 결과 줄을 덮지 않고 뒤에 나온다', () => {
    const { h, shown, at } = rig();
    h.note({ tone: 'caution', title: 'Classic 모드로 바꿨습니다.' }, 2600, NOTE_RANK.mode);
    h.note({ tone: 'caution', title: ACC }, 8000, NOTE_RANK.accept);
    at(608); h.note({ tone: 'done', title: '인사: 성공' }, 2600);
    expect(last(shown)[1]).toBe('Classic 모드로 바꿨습니다.');
    at(1992); expect(last(shown)).toEqual([2600, '인사: 성공']);
    at(30000); expect(shown.map((x) => x[1])).toEqual(['Classic 모드로 바꿨습니다.', '인사: 성공']);
  });
  it('경고 · 정지는 늘 바로 · 같은 단계 안내는 서로 바로 바꾼다', () => {
    const { h, shown } = rig();
    h.note({ tone: 'caution', title: '모드 결과' }, 2600, NOTE_RANK.mode);
    h.note({ tone: 'stop', title: '정지 확인 중' }, 6000);
    expect(last(shown)[1]).toBe('정지 확인 중');
    h.note({ tone: 'warn', title: '경고 2' }, 6000);
    expect(last(shown)[1]).toBe('경고 2');
  });
  it('로봇 탭: 모드 대기 줄은 따로 된 상태 줄(gaitWait) · 결과 글만 모드 결과 단계 · 접수 줄은 접수 단계 · 걷기 훅은 busy', () => {
    expect(gaitSrc).toContain('busy: !!ask');
    expect(u4src).toContain("const gaitWait = d.gait.busy ? d.gait.msg : '';");
    expect(u4src).toContain('data-u4-gait-wait');
    expect(u4src).toContain("if (d.gait.msg && !d.gait.busy) gaitHold.note({ tone: 'caution', title: d.gait.msg, mark: 'why' }, SAY_MS, NOTE_RANK.mode);");
    expect(u4src).toContain('POSE_WAIT_MS, NOTE_RANK.accept)');
  });
});
