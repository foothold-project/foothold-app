// 지도 컬러 렌더 그림 자리(팀장 12/03 01:24 「회색 지도 금지」 · 2층 · 지붕 · 다른 현장은 다른 작업자가 렌더 중).
// 렌더가 들어오면 public/map-renders/ 에 그림과 index.json 만 넣는다. 코드는 고치지 않는다.
//   index.json = { "<지도 버전 id>": { "persp": "<파일>", "top": "<파일>" } }  (파일은 index.json 과 같은 폴더 기준 · webp 권장)
//   persp = 1층 틀과 같은 각도 · 같은 자리(가로 3168 × 1344) · pick = 고르기 오른쪽 큰 칸 꼴(팀장 12/04 05:06 각도 = 지도 열기 3D 보기 첫 시점 · 정북 42° · 공동구는 로봇 눈높이 · 해시 고정 scripts/map-pick.sha256) · top = 층 줄 썸네일
// 목록이 없거나 그 판이 없으면 지금 자산(3D 모형 · 판 썸네일) 그대로.
import { useEffect, useState } from 'react';

export type Render = { persp?: string; top?: string; pick?: string; /** 컬러 3D 모형(서버 판이 점토인 층 · 지도 탭 · 임무 탭 3D 와 층 썸네일이 씀) */ glb?: string };
const DIR = `${import.meta.env.BASE_URL ?? '/'}map-renders/`;
let list: Promise<Record<string, Render>> | null = null;

/** 렌더 목록 한 번 받기. 없음 · 깨짐 = 빈 목록 */
export function renderList(): Promise<Record<string, Render>> {
  list ??= fetch(`${DIR}index.json`, { cache: 'no-cache' })
    .then((r) => (r.ok && /json/.test(r.headers.get('content-type') ?? '') ? r.json() : {}))
    .then((x) => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, Render> : {}))
    .catch(() => ({}));
  return list;
}
/** 시험용: 다음 부름에서 다시 받기 */
export const resetRenders = () => { list = null; };

/** 목록의 파일 이름 → 주소(절대 주소는 그대로) */
export const renderUrl = (f: string) => (/^(https?:)?\//.test(f) ? f : DIR + f);
/** 판의 렌더 그림 주소 · undefined = 렌더 없음(지금 자산) · null = 목록 확인 중(한 번 받은 뒤로는 바로 답함).
 *  from = 그 판이 그림을 그대로 가져온 판(copied_from_id · 되돌리기 = 되돌린 대상 판). 새 판 id 는 목록에 없으니 그 판 렌더를 이어 씀 */
export function useRender(vid: string | undefined, kind: keyof Render, from?: string | null): string | null | undefined {
  const [got, setGot] = useState<{ vid?: string; url?: string } | null>(null);
  useEffect(() => {
    let live = true;
    void renderList().then((m) => { const f = vid ? m[vid]?.[kind] ?? (from ? m[from]?.[kind] : undefined) : undefined;
      if (live) setGot({ vid, url: typeof f === 'string' && f ? renderUrl(f) : undefined }); });
    return () => { live = false; };
  }, [vid, kind, from]);
  return got && got.vid === vid ? got.url : null;
}
