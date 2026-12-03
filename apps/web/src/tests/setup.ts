import { beforeAll, beforeEach, vi } from 'vitest';
import { preloadLater } from '../later';
import { FakeWS } from './fakeWs';
import { PHONE_V4 } from '../menu';
import { forgetGaits } from '../gait';

// 시험마다 새 가짜 WebSocket(unstubAllGlobals 뒤에도 다시 끼운다)
beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); });
// 시험마다 새 탭(탭 저장소 · 앉기 기억 REST_KEY 가 앞 시험에서 넘어오지 않게)
beforeEach(() => { try { sessionStorage.clear(); } catch { /* */ } });
beforeEach(() => { forgetGaits(); });   // 마지막 모드 기억(gaitShown · 팀장 12/03 14:53)은 시험마다 비움
// 지도 탭 캐시(mapbase memo · 받아 둔 장소 나무 · 판)도 시험마다 비움. 모듈을 가져오지 않고 전역 훅만(vi.mock 차례를 바꾸지 않게)
beforeEach(() => { (globalThis as { __fhMapMemoReset?: () => void }).__fhMapMemoReset?.(); });

// 폰 로봇 연결 목록의 시뮬 시작 카드(drive.tsx phoneSimForTest): 앱에서는 뺐고(mai 11/30 17:58 · 폰 범위 = 내 로봇) 그 카드를 거쳐 시뮬로 가는 옛 시험만 연다.
// 앱 빌드는 MODE 가 'test' 가 아니라 이 전역을 보지 않는다. 카드가 없는 실제 꼴은 phonesim.test.tsx 가 끄고 본다
(globalThis as { __fhPhoneSim?: boolean }).__fhPhoneSim = true;

// 폰 흐름 4 판(menu PHONE_V4 · 앱은 켬): 옛 폰 흐름(첫 화면 = 조종 · 떠 있는 카드 등록 · 기록 · 설정)을 지키는 시험은 끈 채로 돈다.
// 4 판 화면은 phonev4*.test.tsx 가 그 안에서 켜고 본다(시험마다 다시 끔)
beforeEach(() => { PHONE_V4.on = false; });

// SCEN-NODE-PREVIEW: React Flow(시나리오 노드 보기)가 쓰는 브라우저 기능 — jsdom 에 없을 때만 최소 대역
const g = globalThis as Record<string, unknown>;
g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
g.DOMMatrixReadOnly ??= class { m22 = 1; };

// Node 24 의 fetch Response.blob() 은 jsdom 의 Blob 을 돌려주는데 jsdom Blob 에는 text · arrayBuffer 가 없다(브라우저에는 있음).
// 없을 때만 jsdom FileReader 로 채운다. 앱 코드는 그대로 브라우저 Blob 기능을 쓴다
if (typeof Blob !== 'undefined' && typeof FileReader !== 'undefined') {
  const read = <T,>(b: Blob, how: 'readAsText' | 'readAsArrayBuffer') => new Promise<T>((ok, fail) => {
    const r = new FileReader(); r.onload = () => ok(r.result as T); r.onerror = () => fail(r.error); r[how](b);
  });
  Blob.prototype.text ??= function (this: Blob) { return read<string>(this, 'readAsText'); };
  Blob.prototype.arrayBuffer ??= function (this: Blob) { return read<ArrayBuffer>(this, 'readAsArrayBuffer'); };
}

// 길별로 나중에 받는 화면(later.tsx · 11-29): 실제 브라우저는 관제가 뜬 뒤 쉴 때 미리 받는다. 시험은 그 파일이 가져온 화면을 시작 전에 받아 둔다
// (beforeAll = 시험 파일의 가져오기 · vi.mock 뒤. App 을 안 가져온 파일은 받을 것이 없어 비용 0)
beforeAll(() => preloadLater(), 60_000);
