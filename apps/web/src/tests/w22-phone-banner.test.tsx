// W22 폰 로그인 첫 열기 오류 띠: 아무것도 안 눌렀는데 「요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요.」 가 뜸(12/01 23:01 두 번).
// 그 글은 본문 없는 5xx(fallbackText)에서만 나온다. 개발 서버 프록시(vite · http-proxy)는 위 서버와의 연결이 끊기면 본문 없는 500 을 낸다
// (keep-alive 로 쉬던 연결을 다시 쓰다 서버가 막 닫은 경우 등 · 순간 오류). 그래서 처음 세션 확인이 서버 글 없는 실패면 한 번만 잠시 뒤 다시 묻는다.
// 서버가 정말 꺼졌으면(연결 거부 · 계속 500) 다시도 실패 → 띠 그대로. 새로 고침 · 페이지 떠남(pagehide)으로 끊긴 요청은 띠로 보이지 않는다
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Root, SESSION_RETRY_MS } from '../session';
import '../App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ERR = '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요.';
type Step = 'net' | 401 | 500 | 'said500' | 'hang';
let steps: Step[] = [], seen = 0;
const reply = (s: Step, signal?: AbortSignal | null): Promise<Response> => {
  if (s === 'net') return Promise.reject(new TypeError('Failed to fetch'));
  // 떠나는 중: 브라우저가 문서를 내리며 진행 중 요청을 끊는다(Failed to fetch · AbortError)
  if (s === 'hang') return new Promise((_, no) => { const cut = () => no(new TypeError('Failed to fetch')); window.addEventListener('pagehide', cut, { once: true }); signal?.addEventListener('abort', cut); });
  if (s === 500) return Promise.resolve(new Response('', { status: 500, headers: { 'Content-Type': 'text/plain' } }));   // vite 프록시 오류 꼴(본문 없음)
  if (s === 'said500') return Promise.resolve(new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: '서버 오류입니다.', detail: {} } }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
  return Promise.resolve(new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.', detail: {} } }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
};
function serve(...s: Step[]) {
  steps = s; seen = 0;
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    if (!url.endsWith('/auth/session')) return reply(401);
    const step = steps[Math.min(seen++, steps.length - 1)];
    return reply(step, init.signal);
  });
}
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = (ms = 0) => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, ms)); for (let i = 0; i < 10; i++) await Promise.resolve(); });
async function open() {
  location.hash = '#/fleet';
  // 가로 폰 (932 × 430 · 터치): 폰 로그인(PhoneLogin)
  window.matchMedia = ((q: string) => ({ matches: q.includes('pointer: coarse'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
const band = () => box.querySelector('[data-login-err]');
const form = () => box.querySelector('[data-u13="login"]');

describe('W22 폰 로그인 첫 열기 오류 띠', () => {
  it('첫 세션 확인이 본문 없는 500(프록시 순간 오류) → 다시 물어 401 이면 띠 없음', async () => {
    serve(500, 401);
    await open(); await flush(SESSION_RETRY_MS + 50);
    expect(form()).not.toBeNull();
    expect(band()).toBeNull();
    expect(seen).toBe(2);
  });

  it('첫 세션 확인이 연결 실패(순간) → 다시 물어 401 이면 띠 없음', async () => {
    serve('net', 401);
    await open(); await flush(SESSION_RETRY_MS + 50);
    expect(form()).not.toBeNull();
    expect(band()).toBeNull();
  });

  it('서버가 꺼짐(연결 거부 계속): 띠는 남는다 · 다시 묻기는 한 번만', async () => {
    serve('net');
    await open(); await flush(SESSION_RETRY_MS + 50);
    expect(band()?.textContent).toBe('서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.');
    expect(seen).toBe(2);
  });

  it('서버가 계속 500(본문 없음): 띠는 남는다', async () => {
    serve(500);
    await open(); await flush(SESSION_RETRY_MS + 50);
    expect(band()?.textContent).toBe(ERR);
    expect(seen).toBe(2);
  });

  it('서버가 글로 답한 500 은 다시 묻지 않고 바로 띠', async () => {
    serve('said500');
    await open();
    expect(band()?.textContent).toBe('서버 오류입니다.');
    expect(seen).toBe(1);
  });

  it('페이지를 떠나는 중(pagehide · 새로 고침) 끊긴 요청은 띠로 보이지 않는다', async () => {
    serve('hang');
    await open();
    expect(band()).toBeNull();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    await flush(SESSION_RETRY_MS + 50);
    expect(band()).toBeNull();
    expect(seen).toBe(1);   // 떠나는 중에는 다시 묻지도 않는다
    act(() => { window.dispatchEvent(new Event('pageshow')); });   // 뒤로 가기 캐시로 돌아오면 다시 평소대로
  });
});
