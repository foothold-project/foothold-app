// 관제 타일 판 모형 기억(PERF-8830-1447 · 12/06): 벽에 모형 판이 셋 넘게 있어도 최근 그린 모형은 버리지 않는다(옛 한도 2 개에서 서로 밀어내 배경이 비던 깜빡임)
import { describe, expect, it } from 'vitest';
import { MODEL_IDLE_MS, MODEL_KEEP, modelsToDrop } from '../proto/tileview';

const used = (pairs: [string, number][]) => new Map(pairs);
describe('modelsToDrop', () => {
  it('벽의 모형 다섯이 모두 최근에 그려졌으면 하나도 버리지 않음', () => {
    const at = 100_000, m = used([['a', at - 50], ['b', at - 40], ['c', at - 30], ['d', at - 20], ['e', at]]);
    expect(modelsToDrop(m, 'e', at)).toEqual([]);
  });
  it('오래 안 그린 것만 오래된 차례로, 남는 수가 MODEL_KEEP 이 될 때까지', () => {
    const at = 100_000, old = at - MODEL_IDLE_MS - 1;
    const m = used([['x', old - 10], ['a', at - 5], ['y', old], ['z', old - 20], ['new', at]]);
    expect(modelsToDrop(m, 'new', at)).toEqual(['z', 'x', 'y']);
    expect(MODEL_KEEP).toBe(2);
  });
  it('방금 받은 모형(keep)은 오래됐어도 버리지 않음', () => {
    const at = 100_000, old = at - MODEL_IDLE_MS - 1;
    expect(modelsToDrop(used([['k', old - 5], ['p', old], ['q', old]]), 'k', at)).toEqual(['p']);
  });
});

// VERIFY-PERF-8830-CODEX 막음 재현: 받는 중인 판 셋이 정리로 빠진 뒤 늦게 성공하면 추적 밖 모형이 쌓였다(5 번 뒤 10 개). 늦게 온 무리는 넣지 않고 바로 푼다
import { afterEach, vi } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { tiles } from '../proto/tileview';

describe('늦게 끝난 판 모형', () => {
  afterEach(() => vi.restoreAllMocks());
  it('정리로 빠진 key 의 늦은 결과는 캐시에 들어가지 않고 지오메트리 · 재질이 풀린다', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const freed = { geo: 0, mat: 0 };
    const object = () => { const g = new Group(), geo = new BoxGeometry(1, 1, 1), mat = new MeshBasicMaterial();
      geo.addEventListener('dispose', () => freed.geo++); mat.addEventListener('dispose', () => freed.mat++); g.add(new Mesh(geo, mat)); return g; };
    const Tiles = tiles().constructor as new () => unknown;
    const t = new Tiles() as { siteFor: (m: { key: string; get: () => Promise<Group> }) => unknown; models: Map<string, unknown>; modelUsed: Map<string, number> };
    const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
    let late = 0;
    for (let wave = 0; wave < 5; wave++) {
      clock = 25_000 * (wave + 1);
      const release: ((g: Group) => void)[] = [];
      for (const k of ['A', 'B', 'C']) { const p = new Promise<Group>((r) => release.push(r)); t.siteFor({ key: wave + k, get: () => p }); }
      clock += 11_000;
      t.siteFor({ key: 'trigger-' + wave, get: async () => object() });
      await flush();
      const before = freed.geo;
      for (const r of release) r(object());
      await flush();
      late += freed.geo - before;
      const untracked = [...t.models.keys()].filter((k) => !t.modelUsed.has(k));
      expect(untracked).toEqual([]);
      expect(t.models.size).toBeLessThanOrEqual(MODEL_KEEP);
    }
    expect(late).toBe(10);   // 회마다 정리로 빠진 받는 중 판 둘(옛 판에서 추적 밖으로 남던 10 개)이 풀림
    expect(freed.mat).toBe(freed.geo);
  });
});
