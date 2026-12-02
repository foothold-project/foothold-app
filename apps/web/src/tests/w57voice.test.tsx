// W57 음성 명령 표 = voice-guide.json 14 줄 = 계약 VoiceCommand 14(통합 결정 11/30 · 계약은 0e0cdbe8 에 맞춤: 「엎드려」 lie_down · 「상태 알려줘」 status 도 계약 안).
// 옆걸음 왼 · 오른(계약에만 있던 것)을 더함
// 12/02 A4: 운영 서버(4290977e voice.py WORDS)가 알아듣는데 표에 없던 다섯(기지개 · 악수 · 하트 · 인사 · QR 등록)을 더함 → 19 줄
const SERVER_ONLY = ['Greet', 'Heart', 'Hello', 'Stretch', 'pair_qr'];
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import guide from '../screens/voice-guide.json';
import { VoiceGuide } from '../screens/voice-guide';
import { VOICE_NAME } from '../voice';
import { setLang } from '../lang';

let root: Root | null = null, box: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); setLang('ko'); });
const show = () => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); act(() => root!.render(<VoiceGuide />)); };

describe('음성 명령 표 합집합', () => {
  it('계약 VoiceCommand 열넷 + 운영 서버 말 다섯이 표에 한 번씩 · 엎드려 = lie_down · 상태 알려줘 = status · 그 밖 줄 없음 · 모두 19 줄', () => {
    const rows = guide.commands as { command: string | null; ko: string }[];
    expect(rows).toHaveLength(19);
    const contract = Object.keys(VOICE_NAME).sort();
    expect(contract).toHaveLength(14);
    expect(rows.map((r) => r.command).filter(Boolean).sort()).toEqual([...contract, ...SERVER_ONLY].sort());
    expect(rows.find((r) => r.command === 'pair_qr')!.ko).toBe('QR 등록');
    expect(rows.filter((r) => r.command == null)).toEqual([]);
    expect(rows.find((r) => r.command === 'lie_down')!.ko).toBe('엎드려');
    expect(rows.find((r) => r.command === 'status')!.ko).toBe('상태 알려줘');
    expect(rows.find((r) => r.command === 'left')!.ko).toContain('왼쪽');
    expect(rows.find((r) => r.command === 'right')!.ko).toContain('오른쪽');
  });
  it('화면에 19 줄 모두 · 두 언어 · 옆걸음 줄 글', () => {
    show();
    const li = box.querySelectorAll('.voice-command-panel .voice-list li');
    expect(li).toHaveLength(19);
    expect(box.textContent).toContain('기지개 켜');
    expect(box.textContent).toContain('왼쪽 옆걸음 0.6 m');
    expect(box.textContent).toContain('Step right');
    expect(box.textContent).toContain('엎드려');
    expect(box.textContent).toContain('상태 알려줘');
    act(() => setLang('en'));
    expect(box.textContent).toContain('Steps 0.6 m to the left');
  });
});
