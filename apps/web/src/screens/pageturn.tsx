import './pageturn.css';

/** 앱 목록 쪽 넘김 한 가지(팀장 12/03 「버튼 움직이지 않게 아래 고정」 여러 번): ‹ n / m › 를 칸 맨 아래 가운데 한 자리에.
 *  자리는 가장 가까운 position 조상(칸 · .pane)이 잡는다(pageturn.css). 줄 수 · 쪽과 상관없이 단추가 움직이지 않는다.
 *  label = 화면 읽기 이름 앞말(「임무 목록 앞 쪽」). more = 마지막 쪽에서도 › 를 누를 수 있음(기록 탭: 서버 다음 묶음).
 *  box = 칸 안 작은 목록(높이를 정해 둔 상자 · .turn-box) 맨 아래: 칸 안에 다른 것이 더 있을 때 */
export function Turn({ at, pages, go, label, more, box, ...rest }: { at: number; pages: number; go: (i: number) => void; label?: string; more?: boolean; box?: boolean } & Record<`data-${string}`, unknown>) {
  const pre = label ? `${label} ` : '';
  return <div className={box ? 'turn box' : 'turn'} data-turn={label ?? ''} {...rest}>
    <button type="button" className="btns" aria-label={`${pre}앞 쪽`} disabled={at === 0} onClick={() => go(at - 1)}>‹</button>
    <span className="num" data-page>{at + 1} / {pages}</span>
    <button type="button" className="btns" aria-label={`${pre}다음 쪽`} disabled={at >= pages - 1 && !more} onClick={() => go(at + 1)}>›</button>
  </div>;
}
/** 칸에 다 안 들어가는 목록(스크롤 없음)의 쪽 넘김. 한 쪽이면 아무것도 그리지 않는다 */
export const Pager = ({ n, per, at, go, label, box }: { n: number; per: number; at: number; go: (i: number) => void; label?: string; box?: boolean }) => {
  const pages = Math.ceil(n / per);
  return pages > 1 ? <Turn at={at} pages={pages} go={go} label={label} box={box} /> : null;
};
/** 칸 높이가 줄 수에 꼭 맞는 목록: 넘길 것이 있으면 한 줄을 덜 담고 그 자리에 쪽 넘김(칸 높이 · 단추 자리 그대로) */
export const perWith = (n: number, base: number) => (n > base ? Math.max(1, base - 1) : base);
