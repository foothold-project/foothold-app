// 알림 한 자리(proto/toasts · 팀장 11-29 14:33): 머리줄 가운데에서 위에서 아래로 내려오고 몇 초 뒤 올라가 사라짐 · 여러 장이면 차례로 한 장씩
// · 정지 결과 같은 표 없는 카드도 같은 자리 · 같은 움직임(상태는 로봇 상태 칸 · 배지) · 움직임 줄이기면 나타나기 · 사라지기만 · 화면 안 알림(useToast)도 같은 자리
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import css from '../proto/frame.pv.css?raw';
import { TOAST_LEAVE_MS, TOAST_MS, Toasts, useToast } from '../proto/toasts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, host: HTMLDivElement, reduce = false;
const draw = (items: ReactNode[], pc = true, more: ReactNode = null) => act(() => root.render(<>{more}<Toasts pc={pc}>{items}</Toasts></>));
const band = () => host.querySelector<HTMLElement>('[data-band]')!;
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-band] > .ap-toast')];
const shown = () => cards().map((c) => c.textContent!.replace(/닫기$/, ''));
const lostOne = (i: number) => <span key={`r${i}`} data-tone="warn">▲ Go2-{i} 연결 끊김.</span>;
const stop = (t: string) => <span key="stop-k3" data-stop-band>{t}</span>;
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** 머무는 시간 → 올라가는 움직임 → 빠짐(두 걸음: 움직임 타이머는 머무는 시간이 끝난 뒤 그려질 때 걸림) */
const away = () => { tick(TOAST_MS); tick(TOAST_LEAVE_MS); };

beforeEach(() => {
  reduce = false;
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.useFakeTimers(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

describe('알림 한 자리', () => {
  it('자리: 머리줄 가운데(가운데 맞춤 · 위 4 px) · 위에서 아래로 내려오고, 사라질 때 위로 올라감', () => {
    const rule = (sel: string) => css.split('\n').find((l) => l.startsWith(sel + '{'))!;
    const b = rule('.proto>.fh.ap-in>.fh-band');
    expect(b).toContain('left:50%'); expect(b).toContain('top:4px'); expect(b).toContain('margin-left:-310px'); expect(b).toContain('width:620px');
    expect(b).not.toContain('right:');
    expect(css).toMatch(/@keyframes ap-toast-down\{from\{opacity:0;transform:translateY\(-110%\)\}to\{opacity:1;transform:none\}\}/);
    expect(css).toMatch(/@keyframes ap-toast-away\{from\{opacity:1;transform:none\}to\{opacity:0;transform:translateY\(-110%\)\}\}/);
    expect(rule('.proto>.fh.ap-in>.fh-band .ap-toast[data-leave]')).toContain('animation:ap-toast-away');
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\.proto>\.fh\.ap-in>\.fh-band \.ap-toast,\.proto>\.fh\.ap-in>\.fh-band \.ap-toast\[data-leave\]\{animation:none/);
    expect(css).not.toContain('ap-stack');
    draw([lostOne(1)]);
    expect(band().dataset.at).toBe('top-center');
  });

  it(`${TOAST_MS / 1000} 초 뒤 올라가는 움직임(data-leave) → 사라짐`, () => {
    draw([lostOne(1)]);
    expect(shown()).toEqual(['▲ Go2-1 연결 끊김.']);
    tick(TOAST_MS - 1); expect(cards()[0].hasAttribute('data-leave')).toBe(false);
    tick(1); expect(cards()[0].hasAttribute('data-leave')).toBe(true);
    tick(TOAST_LEAVE_MS); expect(cards()).toHaveLength(0);
  });

  it('여러 장이면 쌓지 않고 먼저 온 것부터 한 장씩 차례로', () => {
    draw([lostOne(1)]); tick(1000);
    draw([lostOne(1), lostOne(2), lostOne(3)]);
    expect(cards()).toHaveLength(1); expect(shown()).toEqual(['▲ Go2-1 연결 끊김.']);
    expect(band().dataset.wait).toBe('2');
    tick(TOAST_MS - 1000); tick(TOAST_LEAVE_MS); expect(shown()).toEqual(['▲ Go2-2 연결 끊김.']);
    away(); expect(shown()).toEqual(['▲ Go2-3 연결 끊김.']);
    away(); expect(cards()).toHaveLength(0);
  });

  it('정지 결과 같은 표 없는 카드도 같은 자리 · 몇 초 뒤 사라짐(덮고 남지 않음 · 5195 K-03) · 글이 바뀌면 새 알림', () => {
    draw([stop('▲ K-03 정지 잠금 · 출력이 아직 멈추지 않았습니다.')]);
    expect(cards()).toHaveLength(1);
    away(); expect(cards()).toHaveLength(0);
    draw([stop('■ K-03 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.')]);
    expect(shown()).toEqual(['■ K-03 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.']);
    away(); expect(cards()).toHaveLength(0);
    draw([stop('■ K-03 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.')]);   // 같은 글이면 다시 나오지 않음
    expect(cards()).toHaveLength(0);
  });

  it('마우스를 올려 둔 동안은 멈추고, 떼면 남은 시간만큼 더 있다가 사라짐', () => {
    draw([lostOne(1)]); tick(2000);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    tick(TOAST_MS * 3); expect(cards()[0].hasAttribute('data-leave')).toBe(false);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
    tick(TOAST_MS - 2000 - 1); expect(cards()[0].hasAttribute('data-leave')).toBe(false);
    tick(1); expect(cards()[0].hasAttribute('data-leave')).toBe(true);
  });

  it('닫기: 누르면 올라가 사라지고 다음 차례 · 카드가 제 「닫기」 를 가졌으면 하나만', () => {
    draw([lostOne(1), lostOne(2)]);
    const x = host.querySelector<HTMLButtonElement>('.ap-toast-x')!;
    expect(x.getAttribute('aria-label')).toBe('알림 닫기');
    act(() => x.click()); tick(TOAST_LEAVE_MS);
    expect(shown()).toEqual(['▲ Go2-2 연결 끊김.']);
    act(() => root.unmount()); root = createRoot(host);
    draw([<span key="revoked" data-revoked>▲ 조종권이 회수되었습니다 <button type="button" className="btn">닫기</button></span>]);
    expect(host.querySelectorAll('.ap-toast button')).toHaveLength(1);
  });

  it('풀렸다가 다시 생기면 새 알림으로 다시 나옴', () => {
    draw([lostOne(1)]); away(); expect(cards()).toHaveLength(0);
    draw([]); draw([lostOne(1)]);
    expect(shown()).toEqual(['▲ Go2-1 연결 끊김.']);
  });

  it('움직임 줄이기: 올라가는 움직임 없이 바로 사라짐', () => {
    reduce = true;
    draw([lostOne(1)]);
    tick(TOAST_MS);
    expect(cards()).toHaveLength(0);
  });

  it('화면 안 알림(useToast)도 같은 자리 · 같은 차례 · 화면이 빼면 빠짐', () => {
    let set: (v: boolean) => void = () => {};
    function Screen() { const [on, setOn] = useState(true); set = setOn; useToast('screen-msg', on ? <span data-screen-msg data-tone="info">일정에 넣었습니다</span> : null); return null; }
    draw([lostOne(1)], true, <Screen />);
    expect(shown()).toEqual(['▲ Go2-1 연결 끊김.']);
    away();
    expect(host.querySelector('[data-band] > .ap-toast [data-screen-msg]')!.textContent).toBe('일정에 넣었습니다');
    expect(cards()[0].dataset.toast).toBe('info');
    act(() => set(false));
    expect(cards()).toHaveLength(0);
  });

  it('폰은 예전 띠 그대로(카드 틀 없음)', () => {
    draw([lostOne(1), stop('■ K-03 정지 잠금')], false);
    expect(band().querySelector('.ap-toast')).toBeNull();
    expect(band().textContent).toContain('Go2-1'); expect(band().textContent).toContain('K-03');
  });
});
