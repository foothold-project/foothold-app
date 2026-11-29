// 로봇 설정 고르기 칸(팀장 20:03 · 16): 브라우저 기본 select 대신 시안 칸(.fld) 모양 단추 + 아래 목록(칸 안 스크롤).
// 값 · 고르기 동작은 select 와 같다(value · onChange). 바깥 누름 · Esc 로 닫고, 목록은 role=listbox · option.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export type PickItem = { value: string; label: ReactNode; text?: string };
type Props = { value: string; items: PickItem[]; onChange: (v: string) => void; label: string; disabled?: boolean; style?: CSSProperties; attrs?: Record<string, unknown> };
const CHEV = <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px', flex: 'none' }} aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>;

export function Pick({ value, items, onChange, label, disabled = false, style, attrs = {} }: Props) {
  const [open, setOpen] = useState(false), box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('pointerdown', out); addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', out); removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const cur = items.find((x) => x.value === value);
  const pick = (v: string) => { setOpen(false); if (v !== value) onChange(v); };
  return <span ref={box} className="pick" style={style} data-pick-value={value} {...attrs}>
    <button type="button" className="fld" aria-haspopup="listbox" aria-expanded={open} aria-label={label} disabled={disabled} onClick={() => setOpen(!open)} data-pick-open>
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cur?.label ?? ''}</span>{CHEV}</button>
    {open && <ul className="pick-list" role="listbox" aria-label={label}>{items.map((x) =>
      <li key={x.value} role="option" aria-selected={x.value === value} tabIndex={0} data-pick={x.value}
        onClick={() => pick(x.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); pick(x.value); } }}>{x.label}</li>)}</ul>}
  </span>;
}
