// 알림 글 = 제목 한 줄 + 설명(팀장 23:41 · 「조종 입력을 0으로 보냈습니다…」 를 실제 서비스처럼): 토스트 · 로봇 칸 안 알림이 같은 나눔을 쓴다.
// 글자는 그대로(textContent 같음 · 사전 · 시험이 같은 글을 봄), 나눈 자리 글(「. 」 뒤 빈칸 · 「 · 」 · ■ ▲)만 숨기고 아이콘으로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NoteText, Toasts, splitNote } from '../proto/toasts';
/** 나누기 보기 글(옛 로봇 탭 STOP 안내 · W128 에서 화면에서는 뺐고 글 꼴 시험에만 씀) */
const U4_STOP_NOTE = '조종 입력을 0으로 보냈습니다. 섰는지는 위 가운데 알림에서 보고 잠금을 푼 뒤 다시 누르세요.';
import { SD_NOTE } from '../serverdrive';
import { en, setLang } from '../lang';
import css from '../shell.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('알림 글 나눔', () => {
  it('첫 문장(「. 」) 또는 첫 「 · 」 앞까지 제목 · 나머지 설명 · ■ ▲ 은 아이콘 자리', () => {
    expect(splitNote('▲ K-01 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요.')).toEqual({ mark: '▲ ', title: 'K-01 정지 요청을 보내지 못했습니다.', sep: ' ', body: '현장에서 직접 멈추세요.' });
    expect(splitNote('■ K-02 정지 요청됨(대체 경로) · 다시 연결됨. 현장을 확인하세요.')).toMatchObject({ mark: '■ ', title: 'K-02 정지 요청됨(대체 경로)', sep: ' · ' });
    expect(splitNote('조종 시작 후 사용할 수 있습니다.')).toEqual({ mark: '', title: '조종 시작 후 사용할 수 있습니다.', sep: '', body: '' });
  });
  it('STOP 안내 · 창 가림 · 끊김 글: 제목은 무엇이 일어났는지 한 줄, 설명은 어디서 확인하고 무엇을 할지', () => {
    const s = splitNote(U4_STOP_NOTE);
    expect(s.title).toBe('조종 입력을 0으로 보냈습니다.');
    expect(s.body).toContain('위 가운데 알림'); expect(s.body).toContain('잠금을 푼 뒤');
    expect(s.body).not.toContain(' · ');   // 설명은 문장으로(「·」 로 잇지 않음)
    for (const t of Object.values(SD_NOTE)) { const n = splitNote(t); expect(n.body, t).not.toBe(''); expect(n.title.length, t).toBeLessThanOrEqual(40); expect(en(t), t).toBeTruthy(); }
  });
  it('그림: 아이콘 · 제목 · 설명이 따로 · 글자는 원문 그대로', () => {
    act(() => root.render(<p data-x><NoteText t={U4_STOP_NOTE} /></p>));
    const p = host.querySelector('[data-x]')!;
    expect(p.querySelector('[data-note-ic] svg')).toBeTruthy();
    expect(p.querySelector('[data-note-title]')!.textContent).toBe('조종 입력을 0으로 보냈습니다.');
    expect(p.querySelector('[data-note-body]')!.textContent).toContain('위 가운데 알림');
    expect(p.textContent).toBe(U4_STOP_NOTE);
    // 제목 · 설명은 줄을 달리하고 나눈 자리 글은 보이지 않음
    expect(css).toMatch(/\.ap-note-x\{display:none\}/); expect(css).toMatch(/\.ap-note-b\{[^}]*display:block/);
  });
  it('PC 섬 줄(W126): 글만 든 줄(정지 결과 줄 · 안내)은 제목 + 설명으로 · 아이콘은 섬 아이콘 하나', () => {
    act(() => root.render(<Toasts pc>{[<span key="s" data-stop-band data-persist>▲ K-01 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요.</span>]}</Toasts>));
    const c = host.querySelector('[data-band] .isle .irow')!;
    expect(c.querySelector(':scope > .iic')).toBeTruthy();
    expect(c.querySelector('[data-note-title]')!.textContent).toBe('K-01 정지 요청을 보내지 못했습니다.');
    expect(c.querySelector('[data-note-body]')!.textContent).toBe('현장에서 직접 멈추세요.');
    expect(c.querySelector('[data-note-tone="warn"]')).toBeTruthy();
    expect(c.textContent!.replace(/닫기$/, '')).toBe('▲ K-01 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요.');
  });
  it('영어판: 마디마다 옮긴 뒤 나눔(제목 · 설명이 영어 · 다시 옮기지 않게 translate=no)', () => {
    setLang('en');
    try {
      act(() => root.render(<p data-x><NoteText t={SD_NOTE.stop} /></p>));   // W128: 옛 보기 글(U4_STOP_NOTE)은 사전에서 뺌 · 사전에 있는 STOP 안내로
      const p = host.querySelector('[data-x]')!;
      expect(p.querySelector('[data-note-title]')!.textContent).toBe('Stop lock is on.');   // W176: SD_NOTE.stop = LATCH_LINE
      expect(p.querySelector('[data-note-body]')!.textContent).toBe('Press Start driving to take control.');
      expect(p.querySelector('[data-note]')!.getAttribute('translate')).toBe('no');
    } finally { setLang('ko'); }
  });
});
