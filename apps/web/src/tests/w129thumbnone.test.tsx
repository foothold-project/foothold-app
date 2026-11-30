// W129 이어서 (mai 03:29): 지도 썸네일이 없을 때 「지도 없음」 글 · 오른쪽 미리 보기 「지도 그림을 받지 못했습니다」 글 금지.
// 썸네일 없음 = 지도 모양 아이콘(글 없음) · 회색 상자 없음(칸 바탕 그대로). 미리 보기 그림이 안 오면 그림 자리는 비우고 「지도 열기」 단추만.
// 썸네일 받는 길: 3D 모형 판 GET /map-versions/{id}/thumbnail?model={model_sha256} · 그 밖 GET /map-versions/{id}/image (Occupancy 래스터).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Thumb } from '../screens/mapthumb';
import thumbCss from '../screens/mapthumb.css?raw';
import clay from '../screens/u7/clay.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); });
const draw = (el: React.ReactElement) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); act(() => root!.render(el)); return box; };

describe('W129 썸네일 없음 = 아이콘 · 글 없음', () => {
  it('판 없는 썸네일: 글 0 · 지도 모양 아이콘(data-thumb-none) 하나', () => {
    const b = draw(<Thumb id={null} />);
    expect(b.textContent).toBe('');
    expect(b.querySelector('small')).toBeNull();
    expect(b.querySelector('[data-thumb-none] svg path')).not.toBeNull();
  });
  it('썸네일 없음 칸은 회색 상자 아님(바탕 투명 · 아이콘은 흐린 글자색)', () => {
    expect(thumbCss).toContain('.mx-thumb[data-thumb=""]{background:transparent}');
    expect(thumbCss).toMatch(/\[data-thumb-none\]\{[^}]*color:var\(--mu2/);
  });
  it('미리 보기(점토 그림) 받기 실패 = 글 없음 · 자리만 비움', () => {
    expect(clay).not.toContain('지도 그림을 받지 못했습니다');
    expect(clay).toMatch(/data-clay=\{at\}/);
  });
});
