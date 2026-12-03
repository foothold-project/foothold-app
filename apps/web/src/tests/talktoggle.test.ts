// 팀장 12/03 14:34 8: 말하기 = 한 번 누르면 켬 · 말이 끝나면(조용 VOICE_QUIET_MS) 저절로 끔(hearEnd)
import { describe, expect, it, vi } from 'vitest';
import { hearEnd, VOICE_QUIET_MS } from '../voice';

describe('hearEnd 말 끝 알기', () => {
  it('말소리 뒤 조용하면 end 한 번 · 말소리 전 조용함은 끝이 아님', () => {
    vi.useFakeTimers();
    let level = 128;   // 128 = 조용(시간 영역 바이트)
    class FakeCtx { createAnalyser() { return { fftSize: 0, getByteTimeDomainData: (b: Uint8Array) => b.fill(level) }; } createMediaStreamSource() { return { connect() {} }; } close() { return Promise.resolve(); } }
    vi.stubGlobal('AudioContext', FakeCtx);
    const end = vi.fn();
    hearEnd({} as MediaStream, () => true, end);
    vi.advanceTimersByTime(3000); expect(end).not.toHaveBeenCalled();   // 아직 말 안 함
    level = 200; vi.advanceTimersByTime(500); level = 128;   // 말함 → 조용
    vi.advanceTimersByTime(VOICE_QUIET_MS + 300); expect(end).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000); expect(end).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals(); vi.useRealTimers();
  });
});
