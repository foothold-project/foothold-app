// 알림 한 자리(proto/toasts · 팀장 11-29 14:33): 머리줄 가운데에서 위에서 아래로 내려와 덮고 4 초 뒤 종으로(DESIGN-RULES 2 절 11/27 18:37) · 겹치면 등급 높은 한 장만(R-11)
// · 정지 결과 같은 표 없는 카드도 같은 자리 · 같은 움직임(상태는 로봇 상태 칸 · 배지) · 움직임 줄이기면 나타나기 · 사라지기만 · 화면 안 알림(useToast)도 같은 자리
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import css from '../proto/frame.pv.css?raw';
import u4css from '../screens/u4/u4.css?raw';
import { TOAST_LEAVE_MS, TOAST_MS, Toasts, clearLocalBell, savedToastOvers, savedToastTimers, useLocalBell, useToast } from '../proto/toasts';
import { en } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, host: HTMLDivElement, reduce = false;
const draw = (items: ReactNode[], pc = true, more: ReactNode = null) => act(() => root.render(<>{more}<Toasts pc={pc}>{items}</Toasts></>));
const band = () => host.querySelector<HTMLElement>('[data-band]')!;
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-band] .irows > .irow')];
const shown = () => cards().map((c) => c.textContent!.replace(/닫기$/, ''));
/** 지나가는 알림(정보) */
const note = (i: number) => <span key={`n${i}`} data-tone="info">안내 {i}</span>;
/** 로봇마다 연결 끊김(App problems · data-tone=warn) = 풀릴 때까지 남는 경고 */
const lostOne = (i: number) => <span key={`r${i}`} data-tone="warn" data-persist>▲ Go2-{i} 연결 끊김.</span>;
/** 정지 줄(App data-stop-band) · 남김은 넣는 쪽이 단 data-persist 로만 */
const stop = (t: string, hold = false) => <span key="stop-k3" data-stop-band data-persist={hold || undefined}>{t}</span>;
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** 머무는 시간 → 올라가는 움직임 → 빠짐(두 걸음: 움직임 타이머는 머무는 시간이 끝난 뒤 그려질 때 걸림) */
const away = () => { tick(TOAST_MS); tick(TOAST_LEAVE_MS); };
/** 종 목록(섬 알림이 남긴 것) 글 */
let bell: string[] = [];
function BellRead() { bell = useLocalBell().map((x) => `${x.title}${x.sub ? ` ${x.sub}` : ''}`); return null; }
const drawB = (items: ReactNode[]) => draw(items, true, <BellRead />);

beforeEach(() => {
  reduce = false; bell = []; clearLocalBell();
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.useFakeTimers(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

describe('알림 한 자리', () => {
  it('자리(W126 · R35): 머리줄(64) 아래 가운데 작은 섬 · 로봇 탭 섬과 같은 꼴(.u4 .isle · .irow · .iic · .ibtn) · 옛 빨간 상자 없음', () => {
    const rule = (sel: string) => css.split('\n').find((l) => l.startsWith(sel + '{'))!;
    const b = rule('.proto>.fh.ap-top>.fh-band');
    expect(b).toContain('top:10px'); expect(b).toContain('align-items:center');   // W128: 머리줄(64) 안 가운데 빈 자리 · left · width 는 PcToasts 가 잼(barGap)
    expect(b).not.toContain('right:');
    expect(rule('.proto>.fh.ap-top>.fh-band>.isle')).toContain('translate:none');
    expect(rule('.proto>.fh.ap-top>.fh-band .irow[data-leave="up"]')).toContain('animation:ap-isle-away');   // 닫기 = 위로
    expect(rule('.proto>.fh.ap-top>.fh-band .irow[data-leave="bell"]')).toContain('animation:ap-isle-bell');   // 때 지남 = 종으로
    expect(rule('.proto>.fh.ap-top>.fh-band>.isle[data-leave="bell"]')).toContain('animation:ap-isle-bell');
    expect(css).toMatch(/@keyframes ap-isle-bell\{to\{opacity:0;transform:translate\(var\(--ap-bell-x[^)]*\),var\(--ap-bell-y[^)]*\)\) scale\(\.\d+\)\}\}/);
    expect(rule('.proto>.fh.ap-top>.fh-band .irow[data-drop]')).toContain('animation:ap-isle-in');   // 덮으며 들어온 줄도 위에서 내려옴
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\n {2}\.proto>\.fh\.ap-top>\.fh-band>\.isle,\n {2}\.proto>\.fh\.ap-top>\.fh-band \.irow\[data-leave\]\{\n {4}animation:none;/);
    expect(css).not.toMatch(/ap-toast|ap-held|data-stop-result/);   // 옛 상자 표지 없음
    draw([note(1)]);
    expect(band().dataset.at).toBe('top-center');
    expect(band().classList.contains('u4')).toBe(true);   // 섬 꼴(u4.css .u4 .isle)을 그대로 받음
    const isle = band().querySelector<HTMLElement>(':scope > .isle[data-app-isle]')!;
    expect(isle.dataset.u4Alert).toBe('full');
    expect(isle.querySelector('.irow .iic')).not.toBeNull();
    expect(host.querySelector('.ap-toast, [data-toast], .ap-held, [data-stop-result]')).toBeNull();
  });

  it('4 초 뒤 종으로 들어가는 움직임(섬째 data-leave=bell) → 사라지고 종 목록에 남음', () => {
    expect(TOAST_MS).toBe(4000);
    drawB([note(1)]);
    expect(shown()).toEqual(['안내 1']); expect(bell).toEqual([]);
    tick(TOAST_MS - 1); expect(host.querySelector('[data-band] > .isle')!.hasAttribute('data-leave')).toBe(false);
    tick(1); expect(host.querySelector<HTMLElement>('[data-band] > .isle')!.dataset.leave).toBe('up');   // jsdom 은 머리줄 종 크기를 못 잼 → 위로(종으로 날아가는 것은 동영상 판정 · motion-1203)
    expect(bell).toEqual(['안내 1']);
    tick(TOAST_LEAVE_MS); expect(cards()).toHaveLength(0);
    expect(bell).toEqual(['안내 1']);   // 한 번만
  });

  it('겹치면 섬에는 한 장(R-11): 같은 등급 새것이 위에서 내려와 덮고 덮인 것은 종으로 · 낮은 등급 새것은 바로 종으로 · 높은 등급은 덮음', () => {
    drawB([note(1)]); tick(1000);
    drawB([note(1), note(2)]);
    expect(shown()).toEqual(['안내 2']); expect(cards()[0].hasAttribute('data-drop')).toBe(true);
    expect(bell).toEqual(['안내 1']);
    const warn = <span key="w1" data-tone="warn">▲ K-03 배터리 20 % 아래</span>;
    drawB([note(1), note(2), warn]);
    expect(shown()).toEqual(['▲ K-03 배터리 20 % 아래']);
    expect(bell).toEqual(['안내 2', '안내 1']);
    drawB([note(1), note(2), warn, note(3)]);   // 낮은 등급이 늦게 옴 = 경고는 그대로 · 안내는 바로 종으로
    expect(shown()).toEqual(['▲ K-03 배터리 20 % 아래']);
    expect(bell).toEqual(['안내 3', '안내 2', '안내 1']);
    expect(cards()).toHaveLength(1);
    away(); expect(cards()).toHaveLength(0);
    expect(bell[0]).toBe('K-03 배터리 20 % 아래');   // 아이콘 자리 ▲ 는 빼고 글만
  });

  it('정지 결과: ■ 성공 줄은 몇 초 뒤 사라짐(덮고 남지 않음 · 5195 K-03) · 같은 글이면 다시 나오지 않음', () => {
    draw([stop('■ K-03 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.')]);
    expect(shown()).toEqual(['■ K-03 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.']);
    expect(cards()[0].hasAttribute('data-hold')).toBe(false);
    away(); expect(cards()).toHaveLength(0);
    draw([stop('■ K-03 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.')]);
    expect(cards()).toHaveLength(0);
    draw([stop('■ K-03 다시 연결 · 잠긴 채 시작')]);   // 같은 열쇠라도 글이 바뀌면 새 알림
    expect(shown()).toEqual(['■ K-03 다시 연결 · 잠긴 채 시작']);
  });

  it('data-persist(정지 실패 · 닿지 않음 · 상태 모름 · 서버 연결 끊김 · 닿을 길 없음) = 같은 자리에서 풀릴 때까지 남음 · 닫기 가능 · 글이 바뀌면 다시', () => {
    const warns = [
      stop('▲ K-03 정지 요청을 보내지 못했습니다.', true),
      <span key="link" data-link-band data-persist>▲ 서버 연결 끊김 <button type="button" className="btn">다시 연결</button></span>,
      <span key="none" data-stop-none data-persist>▲ 로봇에 닿을 길 없음 · 현장에서 멈추세요.</span>,
    ];
    draw(warns);
    tick(TOAST_MS * 10);
    const held = () => [...host.querySelectorAll<HTMLElement>('[data-band] .iheld > .irow')];
    expect(held()).toHaveLength(3);
    expect(host.querySelector('.iheld')!.getAttribute('data-held')).toBe('3');
    expect(held().every((c) => !c.hasAttribute('data-leave'))).toBe(true);
    // 「경고 3 · 펼치기」 는 첫 장 위에 하나
    const t = host.querySelector<HTMLButtonElement>('[data-held-toggle]')!;
    expect(t.textContent).toBe('경고 3 · 펼치기'); expect(held()[0].contains(t)).toBe(true);
    act(() => t.click());
    expect(host.querySelector('.iheld')!.hasAttribute('data-open')).toBe(true);
    expect(host.querySelector('[data-held-toggle]')!.textContent).toBe('경고 3 · 접기');
    // 닫기 → 그 장만 빠짐(원인은 App 이 쥐고 있음) · 같은 글이면 다시 안 나옴
    act(() => held()[2].querySelector<HTMLButtonElement>('[data-isle-x]')!.click());
    expect(held()).toHaveLength(2);
    draw(warns); expect(held()).toHaveLength(2);
    // 풀림(띠에서 빠짐) → 사라짐
    draw([warns[0]]); expect(held()).toHaveLength(1);
    expect(host.querySelector('[data-held-toggle]')).toBeNull();
    draw([]); expect(cards()).toHaveLength(0);
  });

  it('로봇마다 「▲ 연결 끊김」 도 풀릴 때까지 남음(lead 14:48) · 여럿이면 「경고 N」 · 다시 붙으면(띠에서 빠짐) 사라짐', () => {
    draw([lostOne(1), lostOne(2)]);
    tick(TOAST_MS * 5);
    const held = () => [...host.querySelectorAll<HTMLElement>('[data-band] .iheld > .irow')];
    expect(held().map((c) => c.textContent!.replace(/닫기$/, '').replace(/경고 2 · 펼치기/, ''))).toEqual(['▲ Go2-1 연결 끊김.', '▲ Go2-2 연결 끊김.']);
    expect(host.querySelector('[data-held-toggle]')!.textContent).toBe('경고 2 · 펼치기');
    draw([lostOne(2)]); expect(held()).toHaveLength(1);
    draw([]); expect(cards()).toHaveLength(0);
  });

  it('「모두 정지」 결과는 로봇마다 한 장이 아니라 한 장에 로봇마다 한 줄 · 경고 줄이 있으면 그 한 장이 남음 · 다른 알림보다 먼저', () => {
    draw([note(9)]); tick(1000);
    const lines = Array.from({ length: 10 }, (_, i) => <span key={`stop-g${i}`} data-stop-band data-persist={i === 6 || undefined}>{i === 6 ? '▲ K-07 정지 요청을 보내지 못했습니다.' : `■ K-0${i} 정지 잠금`}</span>);
    draw([note(9), ...lines]);
    const one = host.querySelectorAll('[data-band] [data-isle-stops]');
    expect(one).toHaveLength(1);
    expect(one[0].querySelectorAll('.ifeed > [data-stop-band]')).toHaveLength(10);
    expect(one[0].closest('.irow')!.hasAttribute('data-hold')).toBe(true);
    expect(one[0].textContent).toContain('▲ K-07 정지 요청을 보내지 못했습니다.');
    // 경고 줄 없음 = 지나가는 알림이지만 끊김 알림보다 먼저
    act(() => root.unmount()); root = createRoot(host);
    draw([note(9)]); tick(1000);
    draw([note(9), <span key="stop-k5" data-stop-band>K-05 정지 요청을 보내는 중입니다</span>]);
    expect(shown()).toEqual(['K-05 정지 요청을 보내는 중입니다']);   // 정지 결과가 덮음 · 안내는 종으로
    away(); expect(cards()).toHaveLength(0);
  });

  it('마우스를 올려 둔 동안은 멈추고, 떼면 남은 시간만큼 더 있다가 사라짐', () => {
    draw([note(1)]); tick(2000);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    tick(TOAST_MS * 3); expect(cards()[0].hasAttribute('data-leave')).toBe(false);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
    tick(TOAST_MS - 2000 - 1); expect(cards()[0].hasAttribute('data-leave')).toBe(false);
    tick(1); expect(cards()[0].hasAttribute('data-leave')).toBe(true);
  });

  it('남김은 글 첫 글자가 아니라 data-persist 속성으로만(lead 14:52): ▲ 글이어도 속성 없으면 지나감 · 속성 있으면 ▲ 없어도 남음', () => {
    draw([<span key="a">▲ 속성 없는 경고 글</span>, <span key="b" data-phone-only-pick data-persist>K-07 은 현장 폰에서만 멈출 수 있습니다</span>,
      <span key="c" data-revoked data-persist>조종권이 회수되었습니다 <button type="button" className="btn">닫기</button></span>]);
    tick(TOAST_MS * 3); tick(TOAST_LEAVE_MS);
    const held = [...host.querySelectorAll<HTMLElement>('[data-band] .iheld > .irow')];
    expect(held.map((c) => !!c.querySelector('[data-phone-only-pick]') || !!c.querySelector('[data-revoked]'))).toEqual([true, true]);
    expect(host.querySelector('[data-band]')!.textContent).not.toContain('속성 없는 경고 글');
  });

  it('시뮬 정지 줄(data-sim-stop-band)도 정지 결과 한 장 안에 한 줄 · 실기 정지 줄과 같은 장', () => {
    draw([<span key="stop-k3" data-stop-band>■ K-03 정지 잠금</span>, <span key="sim-stop" data-sim-stop-band data-persist>지금 상태는 알 수 없습니다(연결 끊김)</span>]);
    const one = host.querySelectorAll('[data-band] [data-isle-stops]');
    expect(one).toHaveLength(1);
    expect(one[0].querySelectorAll('.ifeed')).toHaveLength(2);
    expect(one[0].querySelector('.ifeed > [data-sim-stop-band]')).not.toBeNull();
    expect(one[0].closest('.irow')!.hasAttribute('data-hold')).toBe(true);
    expect(host.querySelectorAll('[data-band] .irow')).toHaveLength(1);
  });

  it('마우스를 올린 카드가 mouseleave 없이 빠져도 멈춤이 풀려 다음 카드는 제 시간에 사라짐(Codex P2)', () => {
    draw([note(1)]);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    tick(TOAST_MS * 2); expect(shown()).toEqual(['안내 1']);   // 올린 동안은 멈춤
    draw([note(2)]);   // 넣는 쪽이 뺌 · mouseleave 없음
    expect(shown()).toEqual(['안내 2']);
    away(); expect(cards()).toHaveLength(0);
  });

  it('넣는 쪽이 뺐다가 같은 글로 다시 넣으면 남은 시간을 물려받지 않고 TOAST_MS 를 다 머묾(Codex P3)', () => {
    draw([note(1)]); tick(TOAST_MS - 500);
    draw([]); draw([note(1)]);
    for (let i = 0; i < TOAST_MS / 1000 - 1; i++) { tick(1000); expect(shown()).toEqual(['안내 1']); expect(cards()[0].hasAttribute('data-leave')).toBe(false); }   // 한 걸음씩(한 번에 넘기면 올라가는 타이머가 뒤에 걸려 못 봄)
    away(); expect(cards()).toHaveLength(0);
  });

  it('남는 경고 여럿의 「경고 N · 펼치기 / 접기」 는 한 글이라 영어판도 한 규칙으로 옮김(Codex P3)', () => {
    expect(en('경고 3 · 펼치기')).toBe('Warnings 3 · Expand');
    expect(en('경고 3 · 접기')).toBe('Warnings 3 · Collapse');
    draw([lostOne(1), lostOne(2)]);
    expect(host.querySelector('[data-held-toggle]')!.childNodes).toHaveLength(1);
  });

  it('같은 알림이 띠에서 빠졌다 다시 들어와도 종에는 한 번(BELL_SAME_MS 안) · 섬에는 다시 나옴', () => {
    drawB([note(1)]); away(); expect(bell).toEqual(['안내 1']);
    drawB([]); drawB([note(1)]); expect(shown()).toEqual(['안내 1']);
    away(); expect(bell).toEqual(['안내 1']);
  });

  it('정지 잠금 알림(data-latch-note)이 뜨고 져도 다른 줄은 새 알림이 되지 않음(열쇠 그대로 · 섬 · 종에 다시 안 나옴)', () => {
    let set: (v: boolean) => void = () => {};
    function Latch() { const [on, setOn] = useState(false); set = setOn; useToast('latch-1', on ? <span data-latch-note="K-08">K-08 정지 잠금 · 총괄 정지</span> : null); return null; }
    const warn = <span key="demo-1" data-tone="warn">22:40 K-03 관절 온도 주의 · 50 °C.</span>;
    draw([warn], true, <><BellRead /><Latch /></>); away();
    expect(cards()).toHaveLength(0); expect(bell).toEqual(['22:40 K-03 관절 온도 주의 50 °C.']);
    act(() => set(true)); expect(shown()).toEqual(['K-08 정지 잠금 · 총괄 정지']);
    away(); act(() => set(false));
    expect(cards()).toHaveLength(0); expect(bell).toEqual(['22:40 K-03 관절 온도 주의 50 °C.']);
  });

  it('닫기: 누르면 위로 사라지고(data-leave=up) 종에 남기지 않음 · 카드가 제 「닫기」 를 가졌으면 하나만', () => {
    drawB([note(1)]);
    const x = host.querySelector<HTMLButtonElement>('[data-isle-x]')!;
    expect(x.getAttribute('aria-label')).toBe('알림 닫기');
    act(() => x.click());
    expect(host.querySelector<HTMLElement>('[data-band] > .isle')!.dataset.leave).toBe('up');
    tick(TOAST_LEAVE_MS);
    expect(cards()).toHaveLength(0); expect(bell).toEqual([]);
    act(() => root.unmount()); root = createRoot(host);
    draw([<span key="revoked" data-revoked>▲ 조종권이 회수되었습니다 <button type="button" className="btn">닫기</button></span>]);
    expect(host.querySelectorAll('.irow button')).toHaveLength(1);
  });

  it('풀렸다가 다시 생기면 새 알림으로 다시 나옴', () => {
    draw([note(1)]); away(); expect(cards()).toHaveLength(0);
    draw([]); draw([note(1)]);
    expect(shown()).toEqual(['안내 1']);
  });

  it('움직임 줄이기: 올라가는 움직임 없이 바로 사라짐', () => {
    reduce = true;
    draw([note(1)]);
    tick(TOAST_MS);
    expect(cards()).toHaveLength(0);
  });

  it('화면 안 알림(useToast)도 같은 자리 · 같은 규칙(늦게 온 같은 등급이 덮음) · 화면이 빼면 빠짐', () => {
    let set: (v: boolean) => void = () => {};
    function Screen() { const [on, setOn] = useState(true); set = setOn; useToast('screen-msg', on ? <span data-screen-msg data-tone="info">일정에 넣었습니다</span> : null); return null; }
    draw([note(1)], true, <Screen />);
    expect(host.querySelector('[data-band] .irow [data-screen-msg]')!.textContent).toBe('일정에 넣었습니다');
    expect(cards()[0].dataset.isleRow).toBe('info');
    act(() => set(false));
    expect(cards()).toHaveLength(0);
  });

  it('폰은 예전 띠 그대로(카드 틀 없음)', () => {
    draw([note(1), stop('■ K-03 정지 잠금')], false);
    expect(band().querySelector('.irow, .isle')).toBeNull();
    expect(band().textContent).toContain('안내 1'); expect(band().textContent).toContain('K-03');
  });
});

describe('Codex 46ae926e P2 · P3', () => {
  it('P2: 정지 결과 카드는 로봇이 많아도 높이 상한 안에서 줄만 스크롤 · 「닫기」 는 스크롤 칸 밖(카드 바로 아래 자식) · 위쪽', () => {
    const lines = Array.from({ length: 40 }, (_, i) => <span key={`stop-g${i}`} data-stop-band>{`■ K-${i} 정지 요청됨 · 서버가 받았습니다.`}</span>);
    draw(lines);
    const res = host.querySelector('[data-isle-stops]')!, card = res.closest('.irow')!;
    expect(res.querySelectorAll('.ifeed')).toHaveLength(40);
    const x = card.querySelector(':scope > [data-isle-x]');
    expect(x).not.toBeNull(); expect(res.contains(x)).toBe(false);
    const rule = (sel: string) => css.split('\n').filter((l) => l.startsWith(sel + '{')).join('');
    expect(rule('.proto>.fh.ap-top>.fh-band [data-isle-stops]')).toMatch(/max-height:420px;overflow-y:auto/);
    expect(rule('.proto>.fh.ap-top>.fh-band .irow:has([data-isle-stops])>.ibtn')).toContain('align-self:flex-start');
  });
  it('P3: 넣는 쪽이 일찍 뺀 알림의 남은 시간은 표에 남지 않음(마우스를 올려 멈춘 채 빠져도)', () => {
    draw([note(1)]); tick(1000);
    draw([note(2)]);   // 1 이 남은 시간을 쓰기 전에 빠짐 → 2 가 나옴
    expect(shown()).toEqual(['안내 2']);
    expect(savedToastTimers()).toBe(0);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    tick(1000);
    draw([note(3)]);   // 멈춘 채 빠짐
    expect(savedToastTimers()).toBe(0);
    draw([]);
    expect(savedToastTimers()).toBe(0);
  });
  it('P3(91f86314): 닫아서 사라진 카드의 남은 시간도 지움 · 넣는 쪽이 아직 그 알림을 갖고 있어도', () => {
    draw([note(1)]); tick(1000);
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });   // 멈춤 → 남은 시간 적음
    act(() => { cards()[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
    act(() => { (cards()[0].querySelector('[data-isle-x]') as HTMLButtonElement).click(); });
    tick(TOAST_LEAVE_MS);
    expect(shown()).toEqual([]);
    draw([note(1)]);   // 넣는 쪽은 그대로
    expect(savedToastTimers()).toBe(0);
  });
  it('P3: 사라지는 중에 넣는 쪽이 알림을 빼도 닫은 열쇠 표에 `글\u0002undefined` 가 남지 않음', () => {
    draw([note(1)]); tick(1000);
    act(() => { (cards()[0].querySelector('[data-isle-x]') as HTMLButtonElement).click(); });   // 사라지기 시작
    draw([]);   // 사라지는 사이 넣는 쪽이 뺌 → born 에서 빠짐
    tick(TOAST_LEAVE_MS);   // 그 뒤 end(s)
    expect(savedToastOvers()).toBe(0);
    expect(savedToastTimers()).toBe(0);
  });
  it('P3(a58b14f9): 움직임 줄이기에서 「닫기」(바로 end) 뒤 effect 정리가 남은 시간을 다시 적지 않음', () => {
    reduce = true;
    draw([note(1)]); tick(1000);
    act(() => { (cards()[0].querySelector('[data-isle-x]') as HTMLButtonElement).click(); });
    expect(shown()).toEqual([]);
    draw([note(1)]);   // 넣는 쪽은 그대로
    expect(savedToastTimers()).toBe(0);
  });
  it('P2(91f86314): 섬 줄은 줄어드는 글 칸 · 단추는 줄 끝(u4.css 섬 줄)', () => {
    expect(u4css).toMatch(/\.u4 \.isle \.irow\{display:flex;align-items:center;gap:12px;min-width:0\}/);
    expect(u4css).toMatch(/\.u4 \.isle \[data-isle-line\]>\.ibtn:first-of-type\{margin-left:auto\}/);
  });
});

describe('W160 혼자 서는 줄(data-solo)', () => {
  const solo = <span key="scan-isle" data-tone="ok" data-solo>취소함</span>;
  const all = () => [...host.querySelectorAll<HTMLElement>('[data-band] .irow')].map((c) => c.textContent!.replace(/닫기$/, ''));
  it('떠 있는 동안 남는 경고는 쉼 → 빠지면 다시 · 정지 줄은 쉬지 않음', () => {
    draw([lostOne(1), solo]);
    expect(all()).toEqual(['취소함']);
    away();
    expect(all()).toEqual(['▲ Go2-1 연결 끊김.']);
    draw([stop('■ K-3 정지 확인 안 됨', true), lostOne(1), <span key="scan-isle2" data-tone="ok" data-solo>취소함</span>]);
    expect(all().length).toBe(2);
    expect(all().some((t) => t.includes('K-3'))).toBe(true);
    expect(all().some((t) => t.includes('Go2-1'))).toBe(false);
  });
});
