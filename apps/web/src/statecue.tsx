// 상태 바뀜 알림 한 줄(팀장 12/03 04:23): 걸음 모드 준비 완료 · 모드 전환 실패.
// 실기 에이전트가 본체 스피커로 내는 말(apps/agent voice/runner.py CUES gait-*)과 같은 글 · 같은 때를 섬 한 줄로(실기 = 데모 = 시뮬, 소리는 실기 스피커만).
// 동작 단추 일곱의 스피커 말(앉습니다 · 지금은 앉을 수 없습니다 …)은 화면에서는 지금 결과 글(actiontrial useActionSay)이 그대로 말한다(같은 결과 두 번 없음).
// 때: 걸음은 명령을 받은 때가 아니라 로봇이 보고한 칩(state.gait.gait)이 새 모드로 GAIT_SETTLE_MS 머문 때. 처음 본 모드 · 처음 본 결과는 기준(말 없음).
// 조종 키를 누를 때마다 내지 않는다(상태 바뀜만). 넣는 자리: 이 로봇 섬이 열린 PC 로봇 탭 = 로봇 섬 줄(useIslandFeed), 그 밖 = 머리줄 가운데 섬 · 폰 띠(useToast).
import { useEffect, useRef, useState } from 'react';
import { useLive } from './rt';
import { TOAST_LEAVE_MS, TOAST_MS, isleLine, useIslandFeed, useIslandRobots, useToast } from './proto/toasts';
import type { GaitName } from '../../contracts/ts';

export const GAIT_SETTLE_MS = 1500;
export const GAIT_READY: Record<GaitName, string> = {
  classic: '클래식 모드 준비 완료', sport: '스포츠 모드 준비 완료', start: '스타트 모드 준비 완료', ame2: '에이엠이 투 모드 준비 완료',
};
export const GAIT_FAILED = '모드 전환 실패, 지금 모드 유지';
/** 걸음 전환 실패 중 말하지 않는 것: 정지로 끊김(정지 알림이 말함) */
const GAIT_QUIET = new Set(['GAIT_CANCELLED']);

export type StateCue = { t: string; ok: boolean; n: number };
const sig = (r: { request_id: string; status: string; code?: string | null } | null | undefined) => (r ? `${r.request_id}|${r.status}|${r.code ?? ''}` : '');

/** 이 로봇의 상태 바뀜 알림 마지막 한 줄(n 이 바뀌면 새 알림). gaitWhy: 걸음 실패 코드 → 덧말(gait.tsx) */
export function useStateCue(id: string, gaitWhy: (code?: string | null) => string): StateCue | null {
  const s = useLive(id).state;
  const [cue, setCue] = useState<StateCue | null>(null);
  const m = useRef({ base: undefined as GaitName | undefined, seen: null as string | null, n: 0 });
  const put = (t: string, ok: boolean) => setCue({ t, ok, n: ++m.current.n });
  useEffect(() => { if (!cue) return undefined; const t = window.setTimeout(() => setCue(null), TOAST_MS + TOAST_LEAVE_MS); return () => clearTimeout(t); }, [cue?.n]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 걸음: 칩이 새 모드로 GAIT_SETTLE_MS 머물면(바뀌는 중 · 모름은 기다림). 첫 모드는 기준만
  const chip = s?.connection === 'ONLINE' ? s.gait?.gait ?? null : null;
  useEffect(() => {
    if (!chip) return undefined;
    const t = window.setTimeout(() => {
      const x = m.current;
      if (x.base === undefined) { x.base = chip; return; }
      if (chip !== x.base) { x.base = chip; put(GAIT_READY[chip], true); }
    }, GAIT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [chip]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 결과: 처음 본 것은 기준(앞 연결 · 앞 화면 결과를 다시 말하지 않음)
  const g = s?.gait_result;
  useEffect(() => {
    const x = m.current, k = sig(g);
    if (!s || k === x.seen) return;   // 첫 보고 전은 기준을 잡지 않음
    const first = x.seen === null; x.seen = k;
    if (first || !g || (g.status !== 'REJECTED' && g.status !== 'FAILED') || GAIT_QUIET.has(g.code ?? '')) return;
    put(`${GAIT_FAILED} · ${gaitWhy(g.code)}`, false);
  }, [sig(g), !!s]);   // eslint-disable-line react-hooks/exhaustive-deps
  return cue;
}

/** 알림 한 자리에 넣기(history 잠금 알림과 같은 길): 이 로봇 섬이 열린 PC 로봇 탭 = 로봇 섬 줄(useIslandFeed), 그 밖 = 머리줄 가운데 섬 · 폰 띠(useToast) */
export function useStateCueLine(id: string, gaitWhy: (code?: string | null) => string) {
  const cue = useStateCue(id, gaitWhy), isle = useIslandRobots().includes(id);
  const el = cue ? <span key={`state-cue-${id}-${cue.n}`} data-state-cue={id} data-tone={cue.ok ? 'ok' : 'warn'}>{cue.ok ? cue.t : `▲ ${cue.t}`}</span> : null;
  useIslandFeed(`state-cue-${id}`, el && isle ? [el] : null);
  useToast(`state-cue-${id}-${cue?.n ?? 0}`, el && !isle ? isleLine(el) : null);
  return cue;
}
