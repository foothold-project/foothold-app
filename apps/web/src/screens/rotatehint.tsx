import { useSyncExternalStore } from 'react';
import './rotatehint.css';

// W45 · 폰 화면은 가로만(팀장 11/30 10:17). 세로로 들면 화면 전체를 덮는 어두운 판 + 가운데 한 줄 「가로로 돌려 주세요」.
// 덮개는 아래 조작을 막되 정지 단추는 가리지 않는다(mai 10:23): 기존 STOP(.fh-head .fh-stop) · 정지 고르기만 덮개 위로(rotatehint.css). 처리기는 더하지 않음.
// 폰 틀(.fh.phone · 폰 로그인)에서만 끼운다. PC 무대에는 끼우지 않는다.
const PORTRAIT = '(orientation: portrait)';
const watch = (f: () => void) => { const m = window.matchMedia?.(PORTRAIT); m?.addEventListener?.('change', f); return () => m?.removeEventListener?.('change', f); };
const now = () => !!window.matchMedia?.(PORTRAIT).matches;

export function RotateHint() {
  const portrait = useSyncExternalStore(watch, now);
  if (!portrait) return null;
  return <div className="fh-rotate" data-rotate-hint role="status">
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="7" y="2" width="10" height="16" rx="2" /><path d="M11 15h2" /><path d="M21 13a8 8 0 0 1-7 8" /><path d="M16.5 19.5L14 21l1.5 2.4" />
    </svg>
    <span>가로로 돌려 주세요</span>
  </div>;
}
