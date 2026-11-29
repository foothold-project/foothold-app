// 로봇 설정 고르기 칸(팀장 20:03 · 16): 브라우저 기본 select 대신 시안 칸(.fld) 모양 단추 + 아래 목록(칸 안 스크롤).
// 값 · 고르기 동작은 select 와 같다(value · onChange). 바깥 누름 · Esc 로 닫고, 목록은 role=listbox · option.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as KeyEv, type ReactNode } from 'react';
import './pick.css';

export type PickItem = { value: string; label: ReactNode; text?: string };
type Props = { value: string; items: PickItem[]; onChange: (v: string) => void; label: string; disabled?: boolean; initiallyOpen?: boolean; style?: CSSProperties; attrs?: Record<string, unknown> };
const CHEV = <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px', flex: 'none' }} aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>;

export function Pick({ value, items, onChange, label, disabled = false, initiallyOpen = false, style, attrs = {} }: Props) {
  const [open, setOpen] = useState(initiallyOpen && !disabled), box = useRef<HTMLSpanElement>(null), btn = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null);
  /** 닫기. back = 초점을 단추로(고름 · Esc · Tab 아님). 바깥 누름은 그 자리 초점을 뺏지 않음 */
  const close = (back: boolean) => { setOpen(false); if (back) btn.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(!!box.current?.contains(document.activeElement)); };
    addEventListener('pointerdown', out); addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', out); removeEventListener('keydown', esc); };
  }, [open]);
  // 열리면 고른 칸(없으면 첫 칸)에 초점(R7)
  useEffect(() => { if (open) (list.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.current?.querySelector<HTMLElement>('[role="option"]'))?.focus(); }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const cur = items.find((x) => x.value === value);
  const pick = (v: string) => { close(true); if (v !== value) onChange(v); };
  const opts = () => [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
  const move = (e: KeyEv<HTMLLIElement>, v: string) => {
    const all = opts(), i = all.indexOf(e.currentTarget), to = { ArrowDown: Math.min(i + 1, all.length - 1), ArrowUp: Math.max(i - 1, 0), Home: 0, End: all.length - 1 }[e.key];
    if (to != null) { e.preventDefault(); all[to]?.focus(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(v); }
    else if (e.key === 'Tab') setOpen(false);
  };
  const openKey = (e: KeyEv<HTMLButtonElement>) => { if (!open && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); setOpen(true); } };
  return <span ref={box} className="pick" style={style} data-pick-value={value} {...attrs}>
    <button ref={btn} type="button" className="fld" aria-haspopup="listbox" aria-expanded={open} aria-label={label} disabled={disabled} onClick={() => setOpen(!open)} onKeyDown={openKey} data-pick-open>
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cur?.label ?? ''}</span>{CHEV}</button>
    {open && <ul ref={list} className="pick-list" role="listbox" aria-label={label}>{items.map((x) =>
      <li key={x.value} role="option" aria-selected={x.value === value} tabIndex={-1} data-pick={x.value}
        onClick={() => pick(x.value)} onKeyDown={(e) => move(e, x.value)}>{x.label}</li>)}</ul>}
  </span>;
}
