// 「이 PC 에 설치」(설정 시안 B5 질문 3 = (가) · 팀장 12/02 16:38 「가로 진행」 · FIX-LIST 다듬기 39 · S69):
// 설치 파일 없이 지금 웹을 앱 창으로 설치(manifest.webmanifest 가 이미 있음). 브라우저가 설치를 허락하면 beforeinstallprompt 를 한 번 주는데,
// 화면이 설정 › 시스템을 열기 전에 올 수 있어 모듈을 읽는 순간부터 받아 둔다(main.tsx 에서 import).
import { useSyncExternalStore } from 'react';

type Prompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
/** ready = 설치 창을 띄울 수 있음 · app = 지금 이 창이 설치된 앱 · done = 방금 설치함 · none = 이 브라우저가 설치를 주지 않음(이미 설치 · 안전하지 않은 주소 · 다른 브라우저) */
export type PcInstall = 'ready' | 'app' | 'done' | 'none';

let held: Prompt | null = null, state: PcInstall = 'none';
const subs = new Set<() => void>();
const set = (s: PcInstall) => { state = s; subs.forEach((f) => f()); };
const standalone = () => typeof matchMedia === 'function' && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches);

if (typeof window !== 'undefined') {
  if (standalone()) state = 'app';
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); held = e as Prompt; if (state !== 'app') set('ready'); });
  window.addEventListener('appinstalled', () => { held = null; set('done'); });
}

export const usePcInstall = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);

/** 설치 창 띄우기. 받아 둔 창은 한 번만 쓸 수 있다(브라우저 규칙): 사용자가 닫으면 다음 beforeinstallprompt 까지 none */
export async function pcInstall(): Promise<void> {
  const p = held; if (!p) return;
  held = null;
  try { await p.prompt(); } catch { held = p; return; }   // 사용자 누름 없이 부른 경우(브라우저가 거절) · 창은 그대로 다시 쓸 수 있음
  const { outcome } = await p.userChoice;
  set(outcome === 'accepted' ? 'done' : 'none');
}

/** 시험용: 브라우저가 준 설치 창을 흉내 */
export function _pcInstallReset(s: PcInstall = 'none', p: Prompt | null = null) { held = p; set(s); }
