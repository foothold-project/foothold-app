import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useIslandPush, type IslandNote } from '../proto/toasts';
import { resetHandover, showHandover } from '../screens/u4/handover';
import { RobotTab } from '../screens/u4/robotu4';
import pairCss from '../screens/u2/robot-add.css?raw';

function render(content: React.ReactNode) {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(content));
  return {
    box,
    close: () => { act(() => root.unmount()); box.remove(); },
  };
}

describe('C3 PC 승인 시안', () => {
  it('넘기기 완료는 두 로봇 화면에서 모두 펼쳐지고(시간은 섬 기본 4 초 · W191) 충전 자리 안내가 함께 뜬다', () => {
    const seen: Record<string, IslandNote> = {};
    function Watch() {
      useIslandPush('K-03', (note) => { seen['K-03'] = note; });
      useIslandPush('K-05', (note) => { seen['K-05'] = note; });
      return null;
    }
    const app = render(<Watch />);
    try {
      act(() => showHandover({
        handover_id: 'c3-notice', from_robot_id: 'K-03', to_robot_id: 'K-05', scenario_name: '가스 점검',
      }, (id) => id));
      const note = { tone: 'done', title: 'K-05 가 가스 점검을 이어 받았습니다', sub: 'K-03 은 충전 자리로' };
      expect(seen).toMatchObject({ 'K-03': note, 'K-05': note });
      expect(seen['K-03'].ms).toBeUndefined();
    } finally {
      app.close();
      resetHandover();
    }
  });

  it('로봇 추가 첫 창은 실기 창과 유리 바탕을 공유하고 선택된 종류를 표시한다', () => {
    const app = render(<RobotTab c={null} user={{ id: 'op', name: '운영자', role: 'OPERATOR' }} refresh={() => {}} />);
    try {
      act(() => app.box.querySelector<HTMLElement>('[data-u4-add]')!.click());
      const picker = app.box.querySelector<HTMLElement>('[data-u4-adding="pick"]')!;
      const sim = picker.querySelector<HTMLButtonElement>('[data-u4-kind="sim"]')!;
      expect(picker.querySelector('[data-u4-kind="real"]')?.getAttribute('aria-checked')).toBe('true');
      act(() => sim.click());
      expect(sim.getAttribute('aria-checked')).toBe('true');
      expect(pairCss).toMatch(/\.modal\.addf,\s*\.u4 \.modal\[data-u4-adding="pick"\]\s*\{/);
    } finally {
      app.close();
    }
  });

  it('실기 연결 점검의 로봇 그림은 앱에 포함된 그림을 사용한다', async () => {
    const { default: pairFlow } = await import('../screens/u2/pairflow.tsx?raw');
    expect(pairFlow).toContain('art/pair/go2_app.webp');
  });
});
