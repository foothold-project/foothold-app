import { createContext, useContext, useEffect, useState } from 'react';
import type { Event } from '../../contracts/ts';
import { api } from './api';
import { evText } from './screens/history';

const codes = ['DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING', 'DEMO_PERSON_STOP'];
const empty: Event[] = [];
const recentMs = 5 * 60_000;
export const DemoIncidents = createContext<readonly Event[]>(empty);

/** 띠에 한 번에 두는 줄 수(서버에 묻는 수와 같음 · 검토 stage 3) */
export const DEMO_BAND_MAX = 30;
type DemoState = { userId: string; base: ReadonlySet<string>; items: Event[] };
/** 첫 성공 답의 옛 사건(띠에 안 띄움). 첫 시도가 성공했으면 그 답 전부. 앞선 폴링이 실패했으면(재검토 C) 화면을 연 때의 서버 시각
 *  (마지막 응답 Date + 단조 시계로 뺀 흐른 시간 · 브라우저 시계는 쓰지 않음)보다 앞선 사건만 · 그 사이 사건은 새 사건. 서버 시각을 모르면 전부(예전 그대로) */
function firstBase(items: Event[], missed: boolean, opened: number): ReadonlySet<string> {
  const now = missed ? api.serverNow() : null;
  if (now == null) return new Set(items.map((item) => item.id));
  const cut = now - (performance.now() - opened);   // Date 헤더는 초 단위라 1 초 안쪽으로 이를 수 있음: 그 차이는 새 사건 쪽(숨기지 않는 쪽)으로
  return new Set(items.filter((item) => Date.parse(item.at) < cut).map((item) => item.id));
}
/** 「새 사건」 = 첫 답(화면을 연 때)에 없던 사건. 브라우저 시계와 서버 event.at 을 견주지 않는다(시계가 어긋나면 새 사건이 숨거나 옛 사건이 뜸 · 검토 stage 3).
 *  닫은 사건은 다음 답에도 띠에 다시 두지 않음. 로봇 꼬리표(items)는 그대로 */
export function useDemoIncidents(enabled: boolean, userId: string, cancel?: AbortSignal) {
  const [state, setState] = useState<DemoState>();
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!enabled || cancel?.aborted) return;
    const controller = new AbortController();
    const stop = () => controller.abort();
    cancel?.addEventListener('abort', stop);
    let base: ReadonlySet<string> | null = null, missed = false;
    const opened = performance.now();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const q = new URLSearchParams({ from: new Date(Date.now() - recentMs).toISOString(), limit: String(DEMO_BAND_MAX) });
      for (const code of codes) q.append('code', code);
      try {
        const result = await api.events(q, controller.signal);
        if (!controller.signal.aborted && Array.isArray(result.items)) {
          const items = result.items.filter((item) => codes.includes(item.code)), b = base ??= firstBase(items, missed, opened);
          setState((previous) => previous?.userId === userId && previous.base === b &&
            previous.items.length === items.length && previous.items.every((item, index) => item.id === items[index].id)
            ? previous : { userId, base: b, items });
        }
      } catch { if (!base) missed = true; /* A failed poll is retried; stored incidents stay in history. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => { stop(); clearTimeout(timer); cancel?.removeEventListener('abort', stop); };
  }, [enabled, userId, cancel]);
  const on = enabled && state?.userId === userId;
  const items = on ? state.items : empty;
  const fresh = on ? state.items.filter((item) => !state.base.has(item.id) && !closed.has(item.id)).slice(0, DEMO_BAND_MAX) : empty;
  return { items, fresh, close: (id: string) => setClosed((c) => new Set(c).add(id)) };
}

/** 띠 · 로봇 꼬리표 글: 영어면 message_code 글(실패 53), 아니면 서버 글(evText 가 sentence 로) */
export const incidentText = (event: Event) => evText(event);
export const incidentLink = (event: Event) => `#/history?event_id=${event.id}`;

export function RobotDemoIncident({ robotId }: { robotId: string }) {
  const event = useContext(DemoIncidents).find((item) => item.robot_id === robotId);
  return event ? <a className="g dk tag" data-demo-event={event.id} href={incidentLink(event)}
    style={{ left: 24, bottom: 66, color: 'inherit' }}>{incidentText(event)}</a> : null;
}
