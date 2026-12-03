// 정지 알림 카드(W59 · 팀장 12:01): 제목 · 설명 요소 · 마디 이은 글 = 화면 글 · 영어 번역
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { GATE_STOP_TEXT } from '../rt';
import { gateStopText } from '../stopcopy';
import { DRIVE_BLOCKED } from '../screens/fleet';
import { GATE_STOP_PARTS, GATE_STOP_TITLE, StopCard, StopNote, UNSURE_STOP_PARTS, UNSURE_STOP_TEXT, joinParts, unsureStopLine } from '../stopcard';
import { setLang, syncLang } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const draw = (el: React.ReactElement) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); act(() => root!.render(el)); };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); act(() => setLang('ko')); });

describe('정지 알림 카드', () => {
  it('글 하나로 묶음: 관문 닫힘 글 = 카드 마디 · 조종 준비 까닭도 같은 글', () => {
    expect(joinParts(GATE_STOP_PARTS)).toBe(GATE_STOP_TEXT);
    expect(DRIVE_BLOCKED.FIELD_GATE_CLOSED).toBe(gateStopText(null));   // 까닭 모름 = 중립 글(팀장 12/03 15:54)
    expect(joinParts(UNSURE_STOP_PARTS)).toBe(UNSURE_STOP_TEXT);
  });
  it('제목 한 요소 · 설명은 문장 줄 · 마디(줄을 바꾸지 않는 칸)', () => {
    draw(<StopCard title={GATE_STOP_TITLE} parts={GATE_STOP_PARTS} />);
    expect(box.querySelector('[data-stop-card-title]')!.textContent).toBe('정지 잠김');
    const d = box.querySelector('[data-stop-card-text]')!;
    expect([...d.querySelectorAll('.stopcard-s')].map((e) => e.textContent)).toEqual(['현장 승인이 꺼져 있어 앱 정지가 로봇에 닿지 않습니다.', '멈출 때는 리모컨을 쓰세요.']);
    expect(d.querySelectorAll('.stopcard-seg').length).toBe(3);
  });
  it('영어: 제목 · 설명 마디가 모두 영어', async () => {
    draw(<StopCard title={GATE_STOP_TITLE} parts={GATE_STOP_PARTS} />);
    const off = syncLang(box);
    try {
      await act(async () => { setLang('en'); await Promise.resolve(); });
      expect(box.querySelector('[data-stop-card-title]')!.textContent).toBe('Stop locked');
      expect([...box.querySelectorAll('.stopcard-s')].map((e) => e.textContent)).toEqual(['Site approval is off, so the app stop can\'t reach the robot.', 'Use the remote to stop it.']);
      expect(box.textContent).not.toMatch(/[가-힣]/);
    } finally { off(); }
  });
  it('정지 띠 줄: 「멈춤 확인 안 됨」 줄만 카드(이름은 번역하지 않음) · 다른 줄은 글 그대로', () => {
    draw(<div><span data-a><StopNote>{unsureStopLine('K-02')}</StopNote></span><span data-b><StopNote>{'■ 정지 요청을 보내는 중입니다.'}</StopNote></span></div>);
    expect(box.querySelector('[data-a] [data-stop-card-title]')!.textContent).toBe('K-02 멈춤 확인 안 됨');
    expect(box.querySelector('[data-a] [translate="no"]')!.textContent).toBe('K-02');
    expect(box.querySelector('[data-b]')!.textContent).toBe('■ 정지 요청을 보내는 중입니다.');
    act(() => root!.render(<StopNote>{unsureStopLine()}</StopNote>));
    expect(box.querySelector('[data-stop-card-title]')!.textContent).toBe('멈춤 확인 안 됨');
  });
});
