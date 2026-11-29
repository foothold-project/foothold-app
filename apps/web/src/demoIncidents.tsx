import { createContext, useContext, useEffect, useState } from 'react';
import type { Event } from '../../contracts/ts';
import { api } from './api';
import { sentence } from './screens/history';

const codes = ['DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING', 'DEMO_PERSON_STOP'];
const empty: Event[] = [];
const recentMs = 5 * 60_000;
export const DemoIncidents = createContext<readonly Event[]>(empty);

export function useDemoIncidents(enabled: boolean, userId: string, cancel?: AbortSignal) {
  const [state, setState] = useState<{ userId: string; since: number; items: Event[] }>();
  useEffect(() => {
    if (!enabled || cancel?.aborted) return;
    const controller = new AbortController();
    const stop = () => controller.abort();
    cancel?.addEventListener('abort', stop);
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const q = new URLSearchParams({ from: new Date(Date.now() - recentMs).toISOString(), limit: '30' });
      for (const code of codes) q.append('code', code);
      try {
        const result = await api.events(q, controller.signal);
        if (!controller.signal.aborted && Array.isArray(result.items)) {
          const items = result.items.filter((item) => codes.includes(item.code));
          setState((previous) => previous?.userId === userId && previous.since === since &&
            previous.items.length === items.length && previous.items.every((item, index) => item.id === items[index].id)
            ? previous : { userId, since, items });
        }
      } catch { /* A failed poll is retried; stored incidents stay in history. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => { stop(); clearTimeout(timer); cancel?.removeEventListener('abort', stop); };
  }, [enabled, userId, cancel]);
  return enabled && state?.userId === userId ? state : { since: 0, items: empty };
}

export const incidentText = (event: Event) => sentence(event.message);
export const incidentLink = (event: Event) => `#/history?event_id=${event.id}`;

export function RobotDemoIncident({ robotId }: { robotId: string }) {
  const event = useContext(DemoIncidents).find((item) => item.robot_id === robotId);
  return event ? <a className="g dk tag" data-demo-event={event.id} href={incidentLink(event)}
    style={{ left: 24, bottom: 66, color: 'inherit' }}>{incidentText(event)}</a> : null;
}
