import { useEffect, useState, useSyncExternalStore } from 'react';
// PC 무대(1920 × 1080 을 창에 맞춰 transform scale) 위에서 화면 px ↔ 무대 px.
// 끌기 · 창 옮기기처럼 포인터 좌표(clientX)를 무대 안 left · top · 길이로 쓰는 곳은 이 도우미로 바꿔 쓴다. 무대가 없으면(폰 틀) 그대로
export type Fit = { s: number; x: number; y: number };
let fit: Fit & { on: boolean } = { s: 1, x: 0, y: 0, on: false };
export const setStage = (f: Fit | null) => { fit = f ? { ...f, on: true } : { s: 1, x: 0, y: 0, on: false }; };
export const stageOn = () => fit.on;
/** 무대 너비 · 높이(무대가 없으면 창 크기) */
export const vw = () => (fit.on ? 1920 : innerWidth);
export const vh = () => (fit.on ? 1080 : innerHeight);
/** 포인터 화면 좌표 → 무대 좌표 */
export const sx = (e: { clientX: number }) => (e.clientX - fit.x) / fit.s;
export const sy = (e: { clientY: number }) => (e.clientY - fit.y) / fit.s;
/** 화면 px 길이 → 무대 px 길이 */
export const spx = (d: number) => d / fit.s;
/** getBoundingClientRect 를 무대 좌표로 */
export function stageRect(el: Element) {
  const b = el.getBoundingClientRect(), s = fit.s;
  return { left: (b.left - fit.x) / s, top: (b.top - fit.y) / s, right: (b.right - fit.x) / s, bottom: (b.bottom - fit.y) / s, width: b.width / s, height: b.height / s };
}

export const PHONE_Q = '(max-width: 767.98px), (pointer: coarse) and (orientation: landscape) and (max-height: 480px)';
export const watchQ = (q: string) => (f: () => void) => { const m = matchMedia(q); m.addEventListener('change', f); return () => m.removeEventListener('change', f); };
const watchPhone = watchQ(PHONE_Q);
export const inApp = () => /\bFootholdApp\//.test(navigator.userAgent);

/** 1.3.2부터 설치형 운영자 앱. 앞선 버전은 기존 직결·시뮬 동선을 쓴다. */
export function inOperatorApp() {
  const [, major, minor, patch] = navigator.userAgent.match(/\bFootholdApp\/(\d+)\.(\d+)\.(\d+)\b/) ?? [];
  return Number(major) > 1 || (major === '1' && (Number(minor) > 3 || (minor === '3' && Number(patch) >= 2)));
}

export const usePhone = () => useSyncExternalStore(watchPhone, () => inOperatorApp() || matchMedia(PHONE_Q).matches);

/** PC 무대 = 시안 1920 × 1080. 창 크기에 맞춰 비율 그대로 줄이거나 늘리고(transform scale) 남는 쪽은 바탕색. 어떤 창에서도 스크롤 바 없음 */
export const STAGE_W = 1920, STAGE_H = 1080;
export function stageFit(w: number, h: number) { const s = Math.min(w / STAGE_W, h / STAGE_H); return { s, x: (w - STAGE_W * s) / 2, y: (h - STAGE_H * s) / 2 }; }
/** PC 무대(1920 × 1080)를 창에 맞추는 배율 · 자리. 앱 틀과 로그인 화면이 같이 쓴다 */
export function useStage() {
  const [v, setV] = useState(() => stageFit(innerWidth, innerHeight));
  useEffect(() => { const on = () => setV(stageFit(innerWidth, innerHeight)); addEventListener('resize', on); return () => removeEventListener('resize', on); }, []);
  return v;
}

