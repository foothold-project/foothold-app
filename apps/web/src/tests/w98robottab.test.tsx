// W98 로봇 탭 남은 시안 차이 · mai 18:18 · GATE 5d890ced 작은 것: 글 · 작은 함수 · 글로만 볼 수 있는 자리(배치 · 보간)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ActLabel, islandMorph, modeKeySay, serialGroups, voiceCard } from '../screens/u4/robotu4';
import { RESTART_ASK } from '../robotact';
import { en, setLang } from '../lang';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const flat = u4css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('GATE 5d890ced 7 · 일시정지 단추 영어', () => {
  it('단추는 Pause(동작) · 상태 낱말 「일시정지」 는 그대로 Paused', () => {
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    act(() => { setLang('en'); root.render(<ActLabel t="일시정지" />); });
    expect(box.textContent).toBe('Pause');
    act(() => { setLang('ko'); root.render(<ActLabel t="일시정지" />); });
    expect(box.textContent).toBe('일시정지');
    act(() => root.unmount()); box.remove();
    expect(en('일시정지')).toBe('Paused');
    expect(u4src.match(/<ActLabel t="일시정지" \/>/g)).toBeNull();   // W100 팀장 11/30 18:59: 로봇 탭 일시정지 단추 없앰(ActLabel 은 다른 화면용으로 남음)
  });
});

describe('시안 글', () => {
  it('u4_3 음성 답: 알아들은 명령만 꼬리표 · 말풍선 · 영어', () => {
    expect(voiceCard('들린 말: 「앉아」 · 앉기를 보냈습니다')).toEqual({ h: '앉아', t: '앉기를 보냈습니다' });
    expect(voiceCard('들린 말: 「앉아」 · 앉기: 조종을 시작해야 합니다')).toBeNull();   // 거절은 옛 한 줄
    expect(voiceCard('들린 말: 「음」')).toBeNull();
    expect(en('「앉아」 알아들음')).toBe('Heard “앉아”');
    expect(en('앉기를 보냈습니다')).toBe('Sent sit');
  });
  it('u4_5 기체번호 네 자씩 · u4_7 Shift + N 조사 · u4_10 영문 이름 뒤 조사 한 칸', () => {
    expect(serialGroups('B42D40000P61')).toBe('B42D 4000 0P61');
    expect([1, 2, 3, 4].map(modeKeySay)).toEqual(['Shift + 1 을 눌렀습니다.', 'Shift + 2 를 눌렀습니다.', 'Shift + 3 을 눌렀습니다.', 'Shift + 4 를 눌렀습니다.']);
    expect(RESTART_ASK('K-01')).toBe('K-01 을 일으킬까요?');
    expect(RESTART_ASK('한빛')).toBe('한빛을 일으킬까요?');
    expect(en('K-01 을 일으킬까요?')).toBe('Stand K-01 up?');
    expect(en('Shift + 3 을 눌렀습니다. 바꾸는 동안 약 1 초 조종할 수 없습니다. 로봇이 멈춘 상태에서만 바뀝니다.')).toMatch(/^You pressed Shift \+ 3\./);
  });
});

describe('배치 · 보간', () => {
  it('mai 18:18 (2) 키 줄 접힘: 접힐 때는 글을 늦추지 않음(빈 띠 없음) · 펼칠 때만 늦게', () => {
    const el = document.createElement('div'), content = el.appendChild(document.createElement('div'));
    const grow = { cancel: vi.fn(), oncancel: () => {} }, shrink = { cancel: vi.fn(), onfinish: () => {} }, fade = { cancel: vi.fn() };
    el.animate = vi.fn().mockReturnValueOnce(grow).mockReturnValueOnce(shrink);
    content.animate = vi.fn().mockReturnValue(fade);
    const mini = { w: 100, h: 30 }, full = { w: 450, h: 70 };
    islandMorph(el, mini, full, true);
    expect(content.animate).toHaveBeenCalledTimes(1);
    islandMorph(el, full, mini, false);
    expect(grow.cancel).toHaveBeenCalledOnce();
    expect(fade.cancel).toHaveBeenCalledOnce();
    expect(content.animate).toHaveBeenCalledTimes(1);
    grow.oncancel();
    expect(el.hasAttribute('data-morph')).toBe(true);
    shrink.onfinish();
    expect(el.hasAttribute('data-morph')).toBe(false);
  });
  it('12/03 그림 140 · 141: 보간 중 새 보간 = 앞 보간의 못 박은 폭을 바로 되돌림(취소 이벤트가 늦게 와도) · 끝나면 글 칸 폭이 남지 않음', () => {
    const el = document.createElement('div'), content = el.appendChild(document.createElement('div'));
    let w = 129.39; content.getBoundingClientRect = () => ({ width: w } as DOMRect);
    const first = { cancel: vi.fn(), oncancel: () => {}, onfinish: () => {} }, second = { cancel: vi.fn(), oncancel: () => {}, onfinish: () => {} };
    el.animate = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    content.animate = vi.fn().mockReturnValue({ cancel: vi.fn() });
    islandMorph(el, { w: 450, h: 44 }, { w: 140, h: 44 }, false);   // 접힘(좁은 알약) · 글 칸 129.39 px 로 못 박음
    expect(content.style.width).toBe('129.89px');
    w = 480;
    islandMorph(el, { w: 140, h: 44 }, { w: 500, h: 120 }, true);   // 접히는 중 펼침(알림 · 보통 보기로)
    expect(first.cancel).toHaveBeenCalledOnce();
    first.oncancel(); second.onfinish();   // 앞 보간 취소 이벤트는 다음 틱에 · 새 보간은 그 뒤 끝남
    expect(content.style.width).toBe('');
  });
  it('12/02 A1 검증: 접힐 때 앞 글(ghost)은 제 크기로 투명도만 · 새 글 칸 폭은 소수까지 못 박음(정수로 깎여 말줄임 나던 것) · 끝나면 ghost 지움', () => {
    const el = document.createElement('div'), content = el.appendChild(document.createElement('div'));
    content.getBoundingClientRect = () => ({ width: 187.1 } as DOMRect);
    const morph = { cancel: vi.fn(), onfinish: () => {} }, fade = { cancel: vi.fn() }, out = { cancel: vi.fn() };
    el.animate = vi.fn().mockReturnValue(morph);
    content.animate = vi.fn().mockReturnValue(fade);
    const ghost = document.createElement('div'); ghost.animate = vi.fn().mockReturnValue(out);
    islandMorph(el, { w: 348, h: 62 }, { w: 249, h: 42 }, false, ghost);
    expect(parseFloat(content.style.width)).toBeGreaterThanOrEqual(187.1);
    expect(ghost.parentElement).toBe(el);
    expect(ghost.style.width).toBe('348px');
    expect((ghost.animate as ReturnType<typeof vi.fn>).mock.calls[0][0]).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(content.animate).toHaveBeenCalledOnce();   // 새 글은 늦게 나타남(앞 글이 덮어 빈 띠 없음)
    morph.onfinish();
    expect(ghost.parentElement).toBeNull();
    expect(content.style.width).toBe('');
  });
  it('GUARD 5d890ced 2 큰 보기 단추 묶음 한 폭', () => {
    expect(flat).toContain('.u4 .right[data-u4-zoom] .zdock>.vgos{width:auto}');
  });
  it('밝은 판 작은 칸 이름은 밝은 알약 위 어두운 글', () => {
    expect(flat).toContain('.proto.light .u4 .views .small .cl{color:#1F2421;');
  });
});
