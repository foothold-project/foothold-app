// 길별로 나중에 받는 화면(11-29 가볍게): 관제 첫 묶음에 지도 · 임무 · 설정 · 기록 등 큰 화면을 싣지 않고, 그 탭을 처음 열 때(또는 관제가 뜬 뒤 쉴 때) 받는다.
// 받았으면 바로 그리고, 받는 중이면 가장 가까운 Suspense(App Guard)가 맡는다. 못 받으면 오류를 던져 Guard 안내 · 다음 그림에서 다시 받기.
// 배포 중 조각을 못 받아 새로 고치는 중(chunkreload)이면 기다린다
import { createElement, type ComponentType } from 'react';
import { reloading } from './chunkreload';

const all: (() => Promise<unknown>)[] = [];
export function later<P extends object>(load: () => Promise<ComponentType<P> | undefined>) {
  let C: ComponentType<P> | null = null, failed: unknown = null, wait: Promise<unknown> | null = null;
  const get = () => (wait ??= load().then((c) => { if (reloading(c)) return new Promise(() => {}); C = c; }, (e) => { failed = e; wait = null; }));
  all.push(get);
  return function Later(p: P) {
    if (C) return createElement(C, p);
    if (failed) { const e = failed; failed = null; throw e; }
    throw get();
  };
}
/** 나중 화면을 모두 미리 받기(관제가 뜬 뒤 쉴 때 · 시험 준비) */
export const preloadLater = async () => { for (const g of all) await g(); };   // 하나씩(겹친 가져오기 고리에서 서로 기다리지 않게)
