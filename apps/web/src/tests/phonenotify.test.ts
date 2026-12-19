// 폰 로컬 알림(12/05): PC 알림 갈래 넷(경고 · 주의 · 임무 끝 · 조종권 요청)만, 한 알림 한 번, 앱 껍데기(FootholdNative) 밖은 아무것도 안 함
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Notification } from '../../../contracts/ts';
import { PHONE_KINDS, phoneNotify, phoneNotifyNotes } from '../phonenotify';

const note = (id: string, kind: string, read_at: string | null = null): Notification => ({ id, event_id: 'e' + id, kind, title: `${kind} 제목`, body: '본문', link: '', read_at, created_at: '2026-12-05T12:00:00Z' });
afterEach(() => { delete (globalThis as { FootholdNative?: unknown }).FootholdNative; });

describe('phonenotify', () => {
  it('껍데기 없음(PC · 브라우저) = 보내지 않음', () => {
    expect(phoneNotify('warn', 't', 'a', 'b')).toBe(false);
    expect(phoneNotifyNotes([note('1', 'STOP_LATCHED')])).toBe(0);
  });
  it('네 갈래만 · 읽은 것 · 결재 · 담당 바꿈은 빼고 · 같은 알림은 한 번', () => {
    const notify = vi.fn((..._a: string[]) => true);
    (globalThis as { FootholdNative?: unknown }).FootholdNative = { notify };
    const n = phoneNotifyNotes([note('a', 'STOP_LATCHED'), note('b', 'JOINT_TEMP_SPIKE'), note('c', 'RUN_COMPLETED'), note('d', 'APPROVAL_DECIDED'),
      note('e', 'LEASE_OWNER_CHANGED'), note('f', 'BATTERY_LOW', '2026-12-05T12:01:00Z')]);
    expect(n).toBe(3);
    expect(notify.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([
      ['warn', 'note-a', '경고 · STOP_LATCHED 제목'], ['caution', 'note-b', '주의 · JOINT_TEMP_SPIKE 제목'], ['run', 'note-c', '임무 끝 · RUN_COMPLETED 제목']]);
    expect(phoneNotifyNotes([note('a', 'STOP_LATCHED')])).toBe(0);
    expect(new Set(Object.values(PHONE_KINDS))).toEqual(new Set(['warn', 'caution', 'run']));
  });
});
