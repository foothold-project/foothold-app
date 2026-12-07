// 한 건 실제 보고서 숫자 어긋남(팀장 12/08 · README-11 「K-14 숫자 어긋남」). 시연 서버 12/07 자료 세 건을 그대로 넣어 재현:
//  K-14 07:06 · K-12 08:36 = 이어받은 임무라 앞 지점이 RUN_WAYPOINT_SKIPPED(HANDOVER). 고치기 전: 표 11 · 10 줄인데 분모 9 · 7, 건너뛴 지점이 「도착 기록 없음」
//  K-06 07:58 = 13 지점 모두 도착. 고치기 전: 표가 12 줄에서 말없이 잘림(13/13)
//  셋 다 실제가 예행보다 38 ~ 53 분 빠른데 「예행과 실제가 1 분 안으로 맞습니다」
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Event as Ev, RunHistory, ScheduleSlot } from '../../../contracts/ts';
import { PointTable, compareNumbers, compareRun, guide } from '../screens/missionreport';
import { opsWindow, parseReport } from '../screens/rehearsereport';
import fx from './fixtures/runreport-skips-1207.fixture.json';

const plan = parseReport(fx.plan_report)!;
const one = (robot: string) => {
  const x = fx.runs.find((r) => r.robot === robot)!;
  const v = compareRun(x.run as unknown as RunHistory, x.events as unknown as Ev[], [x.slot as unknown as ScheduleSlot], [plan], x.run.id, x.robot_id)!;
  return { v, n: compareNumbers(v, false), g: guide(v, false, x.run.scenario_name) };
};
const table = (rows: ReturnType<typeof one>['v']['rows'], compact = true, mode: 'plan' | 'real' | 'both' = 'both') => { const d = document.createElement('div');
  d.innerHTML = renderToStaticMarkup(<PointTable rows={rows} mode={mode} running={false} planless={false} compact={compact} />); return d; };

describe('한 건 실제 보고서 · 12/07 세 건', () => {
  it('K-14 07:06: 건너뛴 지점 1 ~ 4 도 줄로 · 분모 = 표 줄 = 13 · 「도착 기록 없음」 없음 · 38 분 빠름', () => {
    const { v, n, g } = one('K-14');
    expect(v.plan).not.toBeNull();
    expect(v.rows).toHaveLength(13);
    expect(n.pts.v).toBe('9 / 13');
    expect(n.pts.s).toBe('건너뜀 4 · 5 번 지점부터 빨라짐');
    expect(v.rows.filter((x) => x.skip).map((x) => x.idx)).toEqual([0, 1, 2, 3]);
    expect(v.rows[0].why).toBe('이어받은 임무라 앞 로봇 몫 지점은 가지 않음');
    // 실제 도착이 있는 지점은 모두 실제 시각 · 예행 지점과 idx 로 맞물림(예행 13 지점 = 실행 13 지점)
    expect(v.rows.filter((x) => !x.skip).every((x) => x.real_s != null && x.plan_s != null)).toBe(true);
    expect(n.took.v).toBe('73 → 35 분');
    expect(g.next).not.toMatch(/1 분 안/);
    expect(g.next).toMatch(/지점 1 · 2 · 3 · 4 건너뜀\(예행과 같은 길이 아님\)/);
    expect(g.next).toBe('지점 1 · 2 · 3 · 4 건너뜀(예행과 같은 길이 아님) · F-E 실제가 예행보다 38 분 빠름.');
    expect(g.next).not.toMatch(/걸린 시간을/);   // 길이 달라 시간을 다시 잡으라고 하지 않음
    const t = table(v.rows);
    expect(t.textContent).not.toMatch(/도착 기록 없음/);
    expect([...t.querySelectorAll('[data-run-real]')].slice(0, 4).map((x) => x.textContent)).toEqual(['건너뜀', '건너뜀', '건너뜀', '건너뜀']);
    // 13 줄 > 12: 11 줄 + 「나머지」 한 줄(12 ~ 13)
    expect(t.querySelectorAll('[data-run-row]')).toHaveLength(11);
    expect(t.querySelector('[data-run-rest]')?.textContent).toBe('지점 12 ~ 13 · 나머지 2 개 · 도착 2 · 마지막 차이 −31.9 분');
  });

  it('K-06 07:58: 13 지점 모두 도착 · 표가 말없이 잘리지 않음 · 53 분 빠름', () => {
    const { v, n, g } = one('K-06');
    expect(v.rows).toHaveLength(13);
    expect(n.pts.v).toBe('13 / 13');
    expect(n.pts.s).toMatch(/번 지점부터 빨라짐$/);
    expect(n.took.v).toBe('80 → 27 분');
    expect(g.next).toBe('F-E 실제가 예행보다 53 분 빠름 · 걸린 시간을 27 분으로 잡기.');
    expect(n.pts.s).toBe('2 번 지점부터 빨라짐');
    const t = table(v.rows);
    expect(t.querySelector('[data-run-rest]')?.textContent).toBe('지점 12 ~ 13 · 나머지 2 개 · 도착 2 · 마지막 차이 −45.9 분');
    const w = table(v.rows, false);   // r2 창(8 줄 · 안내 한 줄 몫 뺌): 6 줄 + 나머지 7
    expect(w.querySelectorAll('[data-run-row]')).toHaveLength(6);
    expect(w.querySelector('[data-run-split]')?.textContent).toBe('13 지점 중 6 개 따로 · 7 개 묶음');
    expect(w.querySelector('[data-run-rest]')?.textContent).toMatch(/^지점 7 ~ 13 · 나머지 7 개 · 도착 7 · 마지막 차이 −/);
  });

  it('K-12 08:36: 건너뛴 지점 1 ~ 6 · 분모 = 표 줄 = 13 · 41 분 빠름', () => {
    const { v, n, g } = one('K-12');
    expect(v.rows).toHaveLength(13);
    expect(n.pts.v).toBe('7 / 13');
    expect(n.pts.s).toBe('건너뜀 6 · 7 번 지점부터 빨라짐');
    expect(n.took.v).toBe('69 → 28 분');
    expect(g.next).toMatch(/실제가 예행보다 41 분 빠름/);
    expect(table(v.rows).textContent).not.toMatch(/도착 기록 없음/);
  });

  // Codex 검증 1 (04:04) 막음 넷
  it('K-04 21:40: 늦은 · 빠른 지점이 섞여도 시간 칸과 안내가 같은 분 차이(반올림한 두 값의 차) · 지점별 차이는 따로', () => {
    const { v, n, g } = one('K-04');
    expect(n.took.v).toBe('50 → 38 분');   // DB 37.47 분 → 보고서 37.5 → 보이는 값 38
    expect(n.took.s).toMatch(/^−12 분/);
    expect(g.next).toMatch(/실제가 예행보다 12 분 빠름 · 걸린 시간을 38 분으로 잡기/);
    expect(n.pts.s).toBe('1 번 지점부터 늦어짐');   // 지점별: 첫 지점은 늦음
    expect(v.rows.some((x) => x.diff_s != null && x.diff_s > 30) && v.rows.some((x) => x.diff_s != null && x.diff_s < -30)).toBe(true);
  });
  it('13 지점 = 11 줄 + 묶음 1 줄: 표 위에 「13 지점 중 11 개 따로 · 2 개 묶음」 · 예행 탭 묶음 줄에는 실제 도착 수를 넣지 않음', () => {
    const { v } = one('K-14');
    const t = table(v.rows);
    expect(t.querySelector('[data-run-split]')?.textContent).toBe('13 지점 중 11 개 따로 · 2 개 묶음');
    const p = table(v.rows, true, 'plan').querySelector('[data-run-rest]')?.textContent ?? '';
    expect(p).toBe('지점 12 ~ 13 · 나머지 2 개 · 예행 마지막 도착 66 분 17 초');
    expect(table(v.rows.slice(0, 12)).querySelector('[data-run-split]')).toBeNull();   // 넘치지 않으면 없음
  });
  it('운영일 경계는 브라우저 시간대와 상관없이 Asia/Seoul 07:00 ~ 다음 날 07:00', () => {
    expect(opsWindow('2026-12-07')).toEqual(['2026-12-06T22:00:00.000Z', '2026-12-07T22:00:00.000Z']);
  });
});
