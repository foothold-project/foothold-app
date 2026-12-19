// 조직 설정 혼잡 시간(busy_hours) · 중복 점검 기준(dup_inspect_min)을 쓰는 화면(설정 u9_8 · 임무 지도 칩 · 모의 실행 점검 줄)이 함께 쓰는 값과 식.
import { useEffect, useState } from 'react';
import type { BusyHour, OrgSettings } from '../../contracts/ts';
import { api } from './api';

export const DAY_KEYS: BusyHour['day'][] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];   // Date.getDay() 차례
/** 분 → 「4 시간」 · 「4 시간 30 분」 · 「30 분」 */
export const durText = (min: number) => { const h = Math.floor(min / 60), m = min % 60; return h && m ? `${h} 시간 ${m} 분` : h ? `${h} 시간` : `${m} 분`; };
/** 그 날(요일) 혼잡 시간 가운데 start ~ end(HH:MM) 와 겹치는 것 */
export const busyOverlap = (list: BusyHour[], day: BusyHour['day'], start: string, end: string) => list.filter((b) => b.day === day && b.start < end && start < b.end);
export const busyText = (b: BusyHour) => `${b.label} ${b.start}~${b.end}`;
/** 좁은 칸 이름표 후보(긴 것부터): 이름 + 시각 → 시각만. 시각은 busy_hours 시작 · 끝 그대로(HH:MM) */
export const busyTags = (b: BusyHour) => [busyText(b), `${b.start}~${b.end}`];
/** 조직 설정을 한 번 받음(GET /org/settings). 못 받거나 옛 서버면 그 칸이 undefined = 「서버에 값 없음」 */
export function useOrgBusy(cancel?: AbortSignal) {
  const [o, setO] = useState<OrgSettings | null>(null);
  useEffect(() => { let live = true; api.settings(cancel).then((x) => live && setO(x), () => {}); return () => { live = false; }; }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return { busy: o?.busy_hours, dup: o?.dup_inspect_min };
}
/** 실행한 시각 사이에 한 번이라도 걸린 혼잡 시간. 자정을 넘으면 다음 요일도 본다. */
export function busyDuring(list: BusyHour[], startIso: string, endIso: string | null) {
  const start = new Date(startIso), from = start.getTime(), to = endIso ? Date.parse(endIso) : from;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return [];
  const since = (busy: BusyHour) => {
    const date = new Date(start);
    date.setDate(date.getDate() + (DAY_KEYS.indexOf(busy.day) - start.getDay() + 7) % 7);
    const at = (time: string) => {
      const [h, m] = time.split(':').map(Number), d = new Date(date);
      return d.setHours(h, m, 0, 0);
    };
    if (at(busy.end) <= from) date.setDate(date.getDate() + 7);
    return at(busy.start);
  };
  const end = Math.max(from + 1, to);
  return list.map((busy) => ({ busy, at: since(busy) })).filter((b) => b.at < end)
    .sort((a, b) => a.at - b.at).map((b) => b.busy);
}
