// BUTTON-SWEEP-1547 F6: 시뮬 상한 「내 시뮬 로봇 정리」 = 내 담당 시뮬의 로봇 설정(옛 #/sim 아님) · 내 담당 없으면 회색 잠금 (Codex VERIFY-SWEEP-F3F6 1 · 2 차)
import { describe, expect, it } from 'vitest';
import { takeFirstTab, tidyTarget } from '../screens/u4/robotu4';
import u4src from '../screens/u4/robotu4.tsx?raw';
import simAddSrc from '../screens/u2/sim-add.tsx?raw';
import type { Robot } from '../fake';

const bot = (id: string, o: Partial<Robot>) => ({ id, name: id, ...o }) as unknown as Robot;

describe('F6 내 시뮬 로봇 정리', () => {
  it('내 담당 시뮬(데모 아님)만 고른다 · 다른 담당 시뮬은 연결돼 있어도 고르지 않는다(Codex VERIFY-SWEEP-F3F6)', () => {
    const real = bot('real', { sim: false, owner: 'me' }), demo = bot('demo', { sim: true, demo: true, owner: 'me' });
    const other = bot('other', { sim: true, owner: 'you', online: true }), mine = bot('mine', { sim: true, owner: 'me' });
    expect(tidyTarget([real, demo, other, mine], 'me')?.id).toBe('mine');
    expect(tidyTarget([real, demo, other], 'me')).toBeNull();
    expect(tidyTarget([real, demo], 'me')).toBeNull();
  });
  it('내 담당 가운데 자리를 쥔(연결된) 것을 먼저', () => {
    const idle = bot('idle', { sim: true, owner: 'me', online: false }), live = bot('live', { sim: true, owner: 'you', online: true });
    const mineLive = bot('mineLive', { sim: true, owner: 'me', online: true });
    expect(tidyTarget([live, idle], 'me')?.id).toBe('idle');
    expect(tidyTarget([idle, live, mineLive], 'me')?.id).toBe('mineLive');
  });
  it('처음 탭은 한 번만 읽힌다(기본 조종)', () => {
    expect(takeFirstTab()).toBe('drive');
  });
  it('정리할 내 시뮬이 없으면 단추를 회색 잠금으로 남긴다(숨기지 않음 · 옛 #/sim 목록으로도 보내지 않음)', () => {
    const at = u4src.indexOf('tidy={');
    const body = u4src.slice(at, at + 600);
    expect(body).toContain('tidy={c && tidyTarget(c.robots, user.id) ? () => {');
    expect(body).toContain("firstTab = 'settings'");
    expect(body).not.toContain("'#/sim'");
    expect(simAddSrc).toContain('reason === limitWhy && <button type="button" className="addf-link" data-sim-tidy disabled={!tidy}');
  });
});
