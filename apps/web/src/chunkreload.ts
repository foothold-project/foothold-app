// 배포 중 조각 못 받음(11-29): 새 배포로 조각 이름(해시)이 바뀌었는데 옛 index.html 이 옛 조각을 부르면 동적 import 가 실패한다.
// vite 가 그때 window 에 'vite:preloadError' 를 낸다 → 한 번만 새로 고침해 새 index.html 을 받는다.
// 고리 막기: 새로 고친 시각을 sessionStorage 에 적고, 그 뒤 RETRY_MS 안에 또 실패하면 새로 고치지 않고 오류를 그대로 둔다(화면 Guard 가 안내).
// sessionStorage 를 못 쓰면(사생활 창 등) 고리를 막을 수 없어 새로 고치지 않는다
export const RELOAD_KEY = 'fh.chunkReload';
export const RETRY_MS = 5 * 60_000;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

// 조종 중에는 다시 열지 않는다(Codex P1-1 · 11-29): 다시 열면 조종이 끊기고 STOP 이 잠시 사라진다(02 기능 명세 F-COM-01).
// · 미리 받기(later 가 쉴 때 받는 다른 탭)만 도는 중에 난 실패는 조용히: 새로 고치지 않고, 그 탭을 열 때 다시 받는다
// · 조종 화면이 열렸거나 조종권을 쥐었으면(holdReload) 새로 고침을 미루고 오류는 그대로(화면 Guard 안내) → 조종이 끝나면 한 번
export const DEFER_MS = 1000;
type Gate = { quiet: () => boolean; held: () => boolean };
const holds = new Set<() => boolean>();
/** 새로 고침을 미룰 까닭(조종 화면 열림 · 조종권). 끄는 함수를 돌려줌 */
export const holdReload = (f: () => boolean) => { holds.add(f); return () => { holds.delete(f); }; };
export const reloadHeld = () => [...holds].some((f) => f());
let quiet = () => false;
/** 미리 받기만 도는 중인가(later 가 넣음) */
export const quietWhen = (f: () => boolean) => { quiet = f; };
const gate: Gate = { quiet: () => quiet(), held: reloadHeld };

/** 새로 고쳤으면 true(오류는 삼킴), 아니면 false(오류가 그대로 올라감) */
export function onChunkFail(e: Event, store: Store | null = safeStore(), reload: () => void = () => location.reload(), now = Date.now(), g: Gate = gate): boolean {
  if (g.quiet()) return false;
  if (g.held()) { defer(() => { tryReload(null, store, reload, Date.now()); }, g); return false; }
  return tryReload(e, store, reload, now);
}
function tryReload(e: Event | null, store: Store | null, reload: () => void, now: number) {
  if (!store) return false;
  try {
    const last = Number(store.getItem(RELOAD_KEY));
    if (last && now - last < RETRY_MS) return false;
    store.setItem(RELOAD_KEY, String(now));
  } catch { return false; }
  e?.preventDefault();
  reload();
  return true;
}
let deferred: ReturnType<typeof setInterval> | null = null;
/** 조종이 끝나면(held 가 풀리면) go 를 한 번. 미룬 것은 하나만 */
let deferredGo: () => void = () => {};
function defer(go: () => void, g: Gate) {
  deferredGo = go;   // 나중에 온 것(사람이 누른 다시 시도)이 이김
  if (deferred) return;
  deferred = setInterval(() => {
    if (g.held()) return;
    clearInterval(deferred!); deferred = null;
    deferredGo();
  }, DEFER_MS);
}
/** 사람이 누른 새로 고침(오류 안내의 다시 시도): 조종 중이면 미루고 'later', 아니면 바로 'now'. 고리 막기 표시는 보지 않는다(사람이 눌렀으므로) */
export function reloadSafely(reload: () => void = () => location.reload(), g: Gate = gate): 'now' | 'later' {
  if (g.held()) { defer(reload, g); return 'later'; }
  reload();
  return 'now';
}
function safeStore(): Store | null { try { return sessionStorage; } catch { return null; } }
/** 새로 고치는 중이라 import 가 빈 값으로 끝난 것 — 받는 쪽은 그동안 기다림(Suspense 그대로) */
export const reloading = <T,>(m: T | undefined): m is undefined => m === undefined;
export const watchChunks = () => addEventListener('vite:preloadError', (e) => { onChunkFail(e); });
