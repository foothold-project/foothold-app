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
    // 통합 1204b: 서버 1204b 계약 VoiceCommand 가 운영 서버 말 다섯도 품어 19 (SERVER_ONLY ⊂ 계약)
    const contract = Object.keys(VOICE_NAME).sort();
    expect(contract).toHaveLength(19);
    expect(SERVER_ONLY.every((c) => contract.includes(c))).toBe(true);
    expect(rows.map((r) => r.command).filter(Boolean).sort()).toEqual(contract);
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

// 12/04 팀장 00:32 「음성 명령 페이지 → 우리가 추가한 것들 모두」: 에이전트가 본체 스피커로 하는 말(runner.py CUES · ACT · WHY,
// make.py 글귀)을 「로봇이 하는 말」 에 묶어 더함. 걸음 모드 · 동작 일곱 · 임무 · 스캔 · 등록 · 서버 · 배터리
describe('로봇이 하는 말', () => {
  it('걸음 모드 · 동작 · 임무 · 스캔 · 등록 말이 표에 있고 줄 이름이 겹치지 않음 · 18 줄', () => {
    const rows = guide.replies;
    expect(rows).toHaveLength(18);
    expect(new Set(rows.map((r) => r.event)).size).toBe(rows.length);
    show();
    const text = box.querySelector('.voice-reply-panel')!.textContent!;
    for (const said of ['스포츠 모드, 준비 완료했습니다', '모드 전환을 실패했습니다', '앉아서 대기하겠습니다', '만나서 반갑습니다',
      '사랑합니다. 제 하트를 받아주세요', '지금은 동작을 할 수 없습니다', '임무를 재개하겠습니다', '충전 위치로 복귀하겠습니다',
      '지도 스캔을 완료했습니다', '로봇이 풋홀드에 등록되었습니다', '배터리가 부족합니다']) expect(text).toContain(said);
    act(() => setLang('en'));
    expect(box.querySelector('.voice-reply-panel')!.textContent).toContain('Walking mode changed');
  });
});
// 12/04 00:49: 부르는 말 대답 = 에이전트 소리 wake.wav 「네, 말씀하세요.」 · 듣는 창 = 대답이 끝난 뒤 wake.py Flow listen_s 6 초 (앱 WAKE_LISTEN_MS 도 6 초)
it('부르는 말 대답 「네, 말씀하세요.」 · 6초 동안 듣기', () => {
  show();
  expect(box.querySelector('.voice-wake')!.textContent).toContain('로봇이 「네, 말씀하세요.」라고 답하고 6초 동안 명령을 듣습니다.');
  expect(box.querySelector('.voice-reply-panel')!.textContent).toContain('네, 말씀하세요.');
});
