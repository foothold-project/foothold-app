// 길별로 나중에 받는 화면(11-29 가볍게): 관제 첫 묶음에 지도 · 임무 · 설정 · 기록 등 큰 화면을 싣지 않고, 그 탭을 처음 열 때(또는 관제가 뜬 뒤 쉴 때) 받는다.
// 받았으면 바로 그리고, 받는 중이면 가장 가까운 Suspense(App Guard)가 맡는다. 못 받으면 오류를 던져 Guard 안내 · 다음 그림에서 다시 받기.
// 배포 중 조각을 못 받아 새로 고치는 중(chunkreload)이면 기다린다
import { createElement, type ComponentType } from 'react';
import { quietWhen, reloading } from './chunkreload';

type Get = () => Promise<unknown>;
const all: Get[] = [], byTab = new Map<string, Get[]>(), urgent: Get[] = [];
// 받는 중인 수: 화면이 기다리는 것 · 미리 받기(쉴 때 · 탭에 마우스)만. 미리 받기만 도는 중에 난 조각 실패는 조용히(chunkreload · Codex P1-1)
let needN = 0, specN = 0;
export const preloadingOnly = () => specN > 0 && needN === 0;
quietWhen(preloadingOnly);
/** tabs = 이 화면을 쓰는 탭(주소 #/<탭>). 그 탭에 마우스를 올리거나 누르면 먼저 받는다(wantTab) */
export function later<P extends object>(load: () => Promise<ComponentType<P> | undefined>, tabs: readonly string[] = []) {
  let C: ComponentType<P> | null = null, failed: unknown = null, wait: Promise<unknown> | null = null, busy = false, need = false;
  /** want = 화면이 이 받기를 기다림. 미리 받기의 실패는 남기지 않아(failed 없음) 탭을 열 때 오류 대신 새로 받는다 */
  const get = (want = false) => {
    if (busy && want && !need) { need = true; specN--; needN++; }   // 미리 받던 것에 화면이 붙음
    if (wait) return wait;
    busy = true; need = want; if (want) needN++; else specN++;
    const done = () => { busy = false; if (need) needN--; else specN--; };
    return wait = load().then((c) => { done(); if (reloading(c)) return new Promise(() => {}); C = c; },
      (e) => { done(); if (need) failed = e; wait = null; });
  };
  all.push(get);
  for (const t of tabs) byTab.set(t, [...(byTab.get(t) ?? []), get]);
  return function Later(p: P) {
    if (C) return createElement(C, p);
    if (failed) { const e = failed; failed = null; throw e; }
    throw get(true);
  };
}
/** 그 탭 화면을 지금 받기 시작하고, 미리 받기 차례에서도 맨 앞에 끼운다(이미 받았으면 아무 일 없음) */
export function wantTab(tab: string) {
  for (const g of byTab.get(tab) ?? []) { urgent.push(g); void g(); }
}
/** 나중 화면을 모두 미리 받기(관제가 뜬 뒤 쉴 때 · 시험 준비). 하나씩(겹친 가져오기 고리에서 서로 기다리지 않게).
 *  사이마다 「지금 원하는 것」(wantTab)이 있으면 그것이 끝날 때까지 다음 것을 받지 않는다(느린 망에서 대역을 나눠 쓰지 않게) */
export const preloadLater = async () => {
  for (const g of all) {
    while (urgent.length) await Promise.all(urgent.splice(0).map((u) => u()));
    await g();
  }
};
/** 데이터 절약 · 2g 이면 시간 맞춰 미리 받지 않고, 탭에 마우스를 올리거나 누를 때만 받는다.
 *  3g(Chrome «느린 4G» 흉내가 3g 로 보임)는 넣지 않는다: 재 보니 미리 받기를 끄면 첫 열기가 2~4 배 느려짐(11-29 W3 측정) */
export function slowNet(nav: { connection?: { saveData?: boolean; effectiveType?: string } } = navigator as never) {
  const c = nav.connection;
  return !!c && (c.saveData === true || /(^|-)2g$/.test(c.effectiveType ?? ''));
}
/** 탭 입구(머리줄 탭 span[data-href] · 메뉴 a[href])에 마우스를 올리거나 누르거나 초점이 가면 그 탭 화면을 먼저 받는다. 끄는 함수를 돌려줌 */
export function watchTabs(toTab: (hash: string) => string, root: Pick<Document, 'addEventListener' | 'removeEventListener'> = document) {
  const on = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.('[data-href^="#/"], a[href^="#/"]');
    const h = el?.getAttribute('data-href') ?? el?.getAttribute('href');
    if (h) wantTab(toTab(h));
  };
  const kinds = ['pointerover', 'pointerdown', 'focusin'] as const;
  for (const k of kinds) root.addEventListener(k, on, true);
  return () => { for (const k of kinds) root.removeEventListener(k, on, true); };
}
