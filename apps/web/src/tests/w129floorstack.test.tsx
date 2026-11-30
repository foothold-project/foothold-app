// W129 이어서 (조정 03:05): 지도 탭 층 목록 칸에서 층이 4개를 넘으면 층 겹친 그림(svg)이 아래 층 줄 글 위에 겹침.
// 원인: 그림이 칸 바닥에 position:absolute · 높이 300 고정이라 층 줄 목록이 길어져도 자리를 비켜 주지 않음.
// 고침: 칸을 세로 흐름으로 · 목록 다음 남은 자리(data-stack-room)에만 그림(최대 300 · 바닥 붙임 · 비율 유지로 줄어듦) · 남은 자리가 없으면 목록이 칸 안에서 스크롤.
// 실제 겹침(층 1 · 3 · 5 · 8, 1920 · 1440, 어둠 · 밝음)은 브라우저 사진 틀이 상자 좌표로 잰다(jsdom 은 배치를 하지 않음).
import { describe, expect, it } from 'vitest';
import pick from '../screens/u7/pick.tsx?raw';

const stack = pick.slice(pick.indexOf('function Stack('), pick.indexOf('function TrashPane('));
const list = pick.slice(pick.indexOf('aria-label="층 목록"') - 300, pick.indexOf('data-legend'));

describe('W129 층 목록 칸: 층 겹친 그림이 층 줄과 겹치지 않음', () => {
  it('그림 svg 는 칸 바닥 고정(absolute)이 아님 · 높이는 남은 자리 안 최대 300', () => {
    expect(stack).not.toMatch(/<svg[^>]*position: 'absolute'/);
    expect(stack).toMatch(/maxHeight: '300px'/);
  });
  it('층 줄 목록은 칸 안에서 줄어들고 넘치면 스크롤(minHeight 0 · overflowY auto)', () => {
    expect(list).toMatch(/data-floor-list/);
    expect(list).toMatch(/minHeight: 0, overflowY: 'auto'[^>]*data-floor-list/);
  });
  it('그림은 목록 다음 남은 자리(data-stack-room · flex 1 · minHeight 0)에만', () => {
    expect(list).toMatch(/data-stack-room/);
    expect(list.indexOf('data-floor-list')).toBeLessThan(list.indexOf('data-stack-room'));
    expect(list).toMatch(/flex: '1 1 0'[^}]*minHeight: 0/);
  });
  it('층 목록 칸은 세로 흐름(display flex · column)', () => {
    expect(list).toMatch(/aria-label="층 목록"/);
    expect(pick).toMatch(/padding: '22px 18px 66px', display: 'flex', flexDirection: 'column' \}\} aria-label="층 목록"/);
  });
});
