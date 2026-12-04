// 배포 중 조각 못 받음(11-29): 새 배포로 조각 이름(해시)이 바뀌었는데 옛 index.html 이 옛 조각을 부르면 동적 import 가 실패한다.
// vite 가 그때 window 에 'vite:preloadError' 를 낸다 → 한 번만 새로 고침해 새 index.html 을 받는다.
// 고리 막기: 새로 고친 시각을 sessionStorage 에 적고, 그 뒤 RETRY_MS 안에 또 실패하면 새로 고치지 않고 오류를 그대로 둔다(화면 Guard 가 안내).
// sessionStorage 를 못 쓰면(사생활 창 등) 고리를 막을 수 없어 새로 고치지 않는다
export const RELOAD_KEY = 'fh.chunkReload';
export const RETRY_MS = 5 * 60_000;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

// 조종 중에는 다시 열지 않는다(Codex P1-1 · 11-29): 다시 열면 조종이 끊기고 STOP 이 잠시 사라진다(02 기능 명세 F-COM-01).
// 실패를 받기마다 나눈다(Codex 재검토): vite 알림의 payload 는 그 import 가 내는 오류와 같은 물건이다. 그래서 알림 때는 오류를 적어만 두고
// (preventDefault 없음 · import 는 그대로 실패), 그 import 를 부른 쪽(later · session)이 자기 실패를 맡아 정한다(ownChunkFail):
// · 미리 받기(쉴 때 · 탭에 마우스)의 실패 = 조용히(새로 고치지 않음)  · 화면이 기다리던 받기의 실패 = 새로 고침
// · 아무도 맡지 않은 실패(three 로더 · lazy 등) = 다음 틀에서 새로 고침(예전과 같음)
// 새로 고칠 때 조종 화면이 열렸거나 조종권을 쥐었으면(holdReload) 미루고 오류는 그대로(화면 Guard 안내) → 조종이 끝나면 한 번
export const DEFER_MS = 1000;
type Gate = { held: () => boolean };
/** 잡은 동안 앱 오류 안내(session Broken)가 대신 보일 길: 정지(머리줄 STOP 과 같은 함수) · 나가기(입력 0, 반납 확인, 연결 화면 · 확인되면 true) */
export type HeldActions = { stop: () => void; leave: () => Promise<boolean>;
  /** 정지 결과 한 줄(안 눌렀으면 '') · 바뀌면 watch 가 알림 */
  stopText?: () => string; watch?: (f: () => void) => () => void;
  /** 로봇마다 정지 결과 한 줄(id · 글). 화면이 로봇 목록에서 이름을 붙임(Codex r2 P1) */
  stopLines?: () => { id: string; text: string }[];
  /** 나가기 안내 한 줄(없으면 '') · 바뀌면 watch 가 알림 */
  note?: () => string;
  /** 앱이 깨진 그 순간(AppGuard getDerivedStateFromError · 조종 화면이 내려가기 전) 한 번: 정지 · 나가기 대상을 적어 둠. 술어가 불리는 순서(import 순서)에 기대지 않음 */
  freeze?: () => void;
  /** 앱이 깨진 것이 확정된 뒤 한 번: 지켜볼 화면이 없어진 실행을 멈춤(일시정지) */
  crashed?: () => void;
  /** 안내 화면이 내려감(로그인 끝 · 화면 내림): 남겨 둔 연결을 닫고 비움 */
  end?: () => void };
/** 앱 전체 오류 안내(session Broken)가 떠 있음: App 이 내려가며 직결 연결을 닫지 않게(그 연결로 STOP · 나가기 · Codex P1) */
export const appDown = { on: false };
const holds = new Map<() => boolean, HeldActions | undefined>();
/** 새로 고침을 미룰 까닭(조종 화면 열림 · 조종권). act = 앱이 깨져도 그 조종을 멈추고 빠져나갈 길(모듈 값이라 저절로 안 풀리는 것). 끄는 함수를 돌려줌 */
export const holdReload = (f: () => boolean, act?: HeldActions) => { holds.set(f, act); return () => { holds.delete(f); }; };
export const reloadHeld = () => [...holds.keys()].some((f) => f());
/** 지금 잡고 있는 것 가운데 정지 · 나가기 길이 있는 것 */
export const heldActions = () => [...holds].filter(([f, a]) => a && f()).map(([, a]) => a!);
/** 잡았는지와 상관없이 길이 있는 것 모두(남겨 둔 연결 정리) */
export const allActions = () => [...holds.values()].filter((a): a is HeldActions => !!a);
const gate: Gate = { held: reloadHeld };
const seen = new WeakSet<object>(), owned = new WeakSet<object>();
const obj = (x: unknown): x is object => typeof x === 'object' && x !== null;
/** vite 가 맵시(css)를 못 받은 실패. vite 는 그 주소를 받은 것으로 적어 두어 다음 import 는 맵시 없이 성공하므로 새로 고침이 아니면 못 고친다 */
export const cssFail = (x: unknown) => x instanceof Error && /^Unable to preload CSS/.test(x.message);

/** 조각 실패 알림: 적어 두고, 맡는 쪽이 없으면 다음 틀에서 새로 고침. 늘 false(오류는 그대로 import 로 올라감) */
export function onChunkFail(e: Event, store: Store | null = safeStore(), reload: () => void = () => location.reload(), g: Gate = gate): boolean {
  const err = (e as Event & { payload?: unknown }).payload;
  if (!obj(err)) { askReload(store, reload, g); return false; }
  seen.add(err);
  setTimeout(() => { if (!owned.has(err)) askReload(store, reload, g); }, 0);
  return false;
}
/** 부른 쪽이 자기 실패를 맡음(need = 화면이 기다림). 조각 실패가 아니면 false. 새로 고치는 중이면 true(부른 쪽은 기다림) */
export function ownChunkFail(err: unknown, need: boolean, store: Store | null = safeStore(), reload: () => void = () => location.reload(), g: Gate = gate): boolean {
  if (!obj(err) || !seen.has(err)) return false;
  owned.add(err);
  return need ? askReload(store, reload, g) : false;
}
/** 새로 고침(고리 막기 표시를 봄). 조종 중이면 미루고 false */
export function askReload(store: Store | null = safeStore(), reload: () => void = () => location.reload(), g: Gate = gate): boolean {
  if (g.held()) { defer(() => { tryReload(store, reload, Date.now()); }, g); return false; }
  return tryReload(store, reload, Date.now());
}
function tryReload(store: Store | null, reload: () => void, now: number) {
  if (!store) return false;
  try {
    const last = Number(store.getItem(RELOAD_KEY));
    if (last && now - last < RETRY_MS) return false;
    store.setItem(RELOAD_KEY, String(now));
  } catch { return false; }
  reload();
  return true;
}
let deferred: ReturnType<typeof setInterval> | null = null;
/** 조종이 끝나면(held 가 풀리면) go 를 한 번. 미룬 것은 하나만 */
let deferredGo: () => void = () => {}, byHand = false;
/** human = 사람이 누른 다시 시도. 줄 선 사람 요청은 뒤에 온 자동 요청(고리 막기 · 저장소 없음으로 못 할 수 있음)에 덮이지 않는다(Codex 재검토) */
function defer(go: () => void, g: Gate, human = false) {
  if (human || !byHand) { deferredGo = go; byHand = human; }
  if (deferred) return;
  deferred = setInterval(() => {
    if (g.held()) return;
    clearInterval(deferred!); deferred = null; byHand = false;
    deferredGo();
  }, DEFER_MS);
}
/** 사람이 누른 새로 고침(오류 안내의 다시 시도): 조종 중이면 미루고 'later', 아니면 바로 'now'. 고리 막기 표시는 보지 않는다(사람이 눌렀으므로) */
export function reloadSafely(reload: () => void = () => location.reload(), g: Gate = gate): 'now' | 'later' {
  if (g.held()) { defer(reload, g, true); return 'later'; }
  reload();
  return 'now';
}
function safeStore(): Store | null { try { return sessionStorage; } catch { return null; } }
/** 새로 고치는 중이라 import 가 빈 값으로 끝난 것 — 받는 쪽은 그동안 기다림(Suspense 그대로) */
export const reloading = <T,>(m: T | undefined): m is undefined => m === undefined;
export const watchChunks = () => addEventListener('vite:preloadError', (e) => { onChunkFail(e); });
