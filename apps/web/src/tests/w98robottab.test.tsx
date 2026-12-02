// W98 로봇 탭 남은 시안 차이 · mai 18:18 · GATE 5d890ced 작은 것: 글 · 작은 함수 · 글로만 볼 수 있는 자리(배치 · 보간)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ActLabel, modeKeySay, serialGroups, voiceCard } from '../screens/u4/robotu4';
import { islandMorph } from '../screens/u4/island';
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
  it('12/03 그림 153~157(팀장 04:37): 글은 끝 크기에서 한 번 배치(글 칸 폭을 못 박지 않음 · 섬 몸 폭 · 높이를 보간하지 않음) · 테 한 장만 크기 보간 · 섬은 그 테 모양으로 잘림', () => {
    const el = document.createElement('div'), content = el.appendChild(document.createElement('div'));
    const first = { cancel: vi.fn(), oncancel: () => {}, onfinish: () => {} }, second = { cancel: vi.fn(), oncancel: () => {}, onfinish: () => {} };
    el.animate = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    content.animate = vi.fn().mockReturnValue({ cancel: vi.fn() });
    islandMorph(el, { w: 450, h: 44 }, { w: 140, h: 44 }, false);
    expect(content.style.width).toBe('');
    const frames = (el.animate as ReturnType<typeof vi.fn>).mock.calls[0][0] as Record<string, string>[];
    expect(frames.every((f) => !('width' in f) && !('height' in f))).toBe(true);
    expect(frames[0].clipPath).toBe('inset(0px -155px 0px -155px round 0px)');   // 앞 꼴(450) 이 끝 꼴(140) 보다 넓음 = 테 밖으로 넓게 보임 · 위 가운데 기준
    const shell = el.querySelector<HTMLElement>(':scope>[data-isle-shell]')!;
    expect(shell.style.width).toBe('450px'); expect(el.style.background).toBe('transparent');
    islandMorph(el, { w: 140, h: 44 }, { w: 500, h: 120 }, true);   // 보간 중 새 보간 = 앞 테 지우고 다시
    expect(first.cancel).toHaveBeenCalledOnce();
    expect(el.querySelectorAll(':scope>[data-isle-shell]')).toHaveLength(1);
    first.oncancel(); second.onfinish();
    expect(el.querySelector('[data-isle-shell]')).toBeNull(); expect(el.style.background).toBe(''); expect(el.hasAttribute('data-morph')).toBe(false);
  });
  it('12/02 A1 · 12/03 그림 149: 앞 글(ghost)은 제 크기로 투명도만 · 새 글은 늦게 · 단추는 하나(앞 그림 단추 지움 · 지금 단추가 앞 자리에서 옮겨 감) · 끝나면 ghost 지움', () => {
    const el = document.createElement('div'), content = el.appendChild(document.createElement('div'));
    const btn = el.appendChild(document.createElement('button')); btn.className = 'ibtn'; btn.textContent = '조종 시작';
    const morph = { cancel: vi.fn(), onfinish: () => {} }, fade = { cancel: vi.fn() }, out = { cancel: vi.fn() };
    el.animate = vi.fn().mockReturnValue(morph);
    content.animate = vi.fn().mockReturnValue(fade);
    btn.animate = vi.fn().mockReturnValue({ cancel: vi.fn() });
    const ghost = document.createElement('div'); ghost.appendChild(document.createElement('div')); ghost.appendChild(btn.cloneNode(true)); ghost.animate = vi.fn().mockReturnValue(out);
    islandMorph(el, { w: 348, h: 62, btn: { x: 250, y: 11 } }, { w: 560, h: 120 }, true, ghost);
    expect(content.style.width).toBe('');
    expect(ghost.parentElement).toBe(el);
    expect(ghost.style.width).toBe('348px');
    expect(ghost.querySelector('.ibtn')).toBeNull();   // 「조종 시작」 둘 아님
    expect([...el.querySelectorAll('.ibtn')]).toEqual([btn]);
    expect((btn.animate as ReturnType<typeof vi.fn>).mock.calls[0][0][0].transform).toBe('translate(356px,11px)');   // 앞 자리(가운데 기준 250 - 174 = 76 · 지금 0 - 280 = -280) 에서 제자리로
    expect((ghost.animate as ReturnType<typeof vi.fn>).mock.calls[0][0]).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(content.animate).toHaveBeenCalledOnce();
    morph.onfinish();
    expect(ghost.parentElement).toBeNull();
  });
  it('GUARD 5d890ced 2 큰 보기 단추 묶음 한 폭', () => {
    expect(flat).toContain('.u4 .right[data-u4-zoom] .zdock>.vgos{width:auto}');
  });
  it('밝은 판 작은 칸 이름은 밝은 알약 위 어두운 글', () => {
    expect(flat).toContain('.proto.light .u4 .views .small .cl{color:#1F2421;');
  });
});
