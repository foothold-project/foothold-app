// 배포 중 조각 못 받음(11-29): 새 배포로 조각 이름(해시)이 바뀌었는데 옛 index.html 이 옛 조각을 부르면 동적 import 가 실패한다.
// vite 가 그때 window 에 'vite:preloadError' 를 낸다 → 한 번만 새로 고침해 새 index.html 을 받는다.
// 고리 막기: 새로 고친 시각을 sessionStorage 에 적고, 그 뒤 RETRY_MS 안에 또 실패하면 새로 고치지 않고 오류를 그대로 둔다(화면 Guard 가 안내).
// sessionStorage 를 못 쓰면(사생활 창 등) 고리를 막을 수 없어 새로 고치지 않는다
export const RELOAD_KEY = 'fh.chunkReload';
export const RETRY_MS = 5 * 60_000;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** 새로 고쳤으면 true(오류는 삼킴), 아니면 false(오류가 그대로 올라감) */
export function onChunkFail(e: Event, store: Store | null = safeStore(), reload: () => void = () => location.reload(), now = Date.now()): boolean {
  if (!store) return false;
  try {
    const last = Number(store.getItem(RELOAD_KEY));
    if (last && now - last < RETRY_MS) return false;
    store.setItem(RELOAD_KEY, String(now));
  } catch { return false; }
  e.preventDefault();
  reload();
  return true;
}
function safeStore(): Store | null { try { return sessionStorage; } catch { return null; } }
/** 새로 고치는 중이라 import 가 빈 값으로 끝난 것 — 받는 쪽은 그동안 기다림(Suspense 그대로) */
export const reloading = <T,>(m: T | undefined): m is undefined => m === undefined;
export const watchChunks = () => addEventListener('vite:preloadError', (e) => { onChunkFail(e); });
