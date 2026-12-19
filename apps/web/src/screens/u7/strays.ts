/** 지도 편집 「점 정리」(시안 u7_5 · 「다듬기 · 떠 있는 점 N 지움」 · 조정 12/05 00:27).
 *  떠 있는 점 = 벽으로 칠해지는 화소(mapframe TINT 와 같은 R 문턱) 덩어리(8 이웃) 중 STRAY_MAX 화소 이하이고 둘레가 모두 빈 곳인 것.
 *  벽 끝 · 미확인 가장자리에 붙은 점은 건드리지 않는다. 지운 화소는 둘레 빈 곳 한 화소의 색으로 채운다(그림 결 그대로). */
export const STRAY_MAX = 6, WALL_R = 102, UNKNOWN_R = 230;

/** rgba 를 그 자리에서 고치고 지운 화소 수를 돌려준다 */
export function cleanStrays(rgba: Uint8ClampedArray, w: number, h: number, most = STRAY_MAX): number {
  const n = w * h, wall = (i: number) => rgba[i * 4] < WALL_R, free = (i: number) => rgba[i * 4] >= WALL_R && rgba[i * 4] < UNKNOWN_R;
  const seen = new Uint8Array(n), stack: number[] = [], part: number[] = [];
  let removed = 0;
  for (let s = 0; s < n; s++) {
    if (seen[s] || !wall(s)) continue;
    part.length = 0; stack.push(s); seen[s] = 1;
    let small = true, fill = -1, edge = true;
    while (stack.length) {
      const i = stack.pop()!, x = i % w, y = (i - x) / w;
      if (small) part.push(i);
      if (part.length > most) small = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) { edge = false; continue; }   // 그림 끝에 닿음 = 떠 있지 않음
        const j = Y * w + X;
        if (wall(j)) { if (!seen[j]) { seen[j] = 1; stack.push(j); } }
        else if (free(j)) { if (fill < 0) fill = j; }
        else edge = false;   // 미확인에 닿음
      }
    }
    if (!small || !edge || fill < 0) continue;
    for (const i of part) for (let c = 0; c < 4; c++) rgba[i * 4 + c] = rgba[fill * 4 + c];
    removed += part.length;
  }
  return removed;
}
