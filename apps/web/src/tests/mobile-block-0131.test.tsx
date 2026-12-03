// 납품 막음 모바일 묶음(FIX-LIST 0131 4 · 12 · 8). 가짜 api · 실기 없음
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../App';   // 순환 import 순서(w177.test 와 같게)
import { api } from '../api';
import { PhonePre } from '../screens/phonev4';
import { PSK_OK, pskReady } from '../screens/u2/link-flow';
import type { Robot } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const draw = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); await act(async () => root!.render(el)); };
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const R = { id: 'r1', name: 'K-01', sim: false, online: false, owner: 'o1', ownerName: '총괄' } as unknown as Robot;

describe('4 · 출발 전 점검 「나중에」', () => {
  it('기록(POST precheck/skip)이 실패하면 화면에 알리고 조종 화면으로 넘어가지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const skip = vi.spyOn(api, 'precheckSkip').mockRejectedValue({ status: 404, code: 'NOT_FOUND', message: '찾을 수 없습니다.' });
    const go = vi.fn();
    await draw(<PhonePre robot={R} server go={go} again={() => {}} light={false} />);
    const later = box.querySelector<HTMLButtonElement>('[data-p4-later]')!;
    expect(later).not.toBeNull();
    act(() => later.click()); await flush();
    expect(skip).toHaveBeenCalledOnce();
    expect(go).not.toHaveBeenCalled();
    expect(box.querySelector('[data-p4-skip-fail]')!.textContent).toContain('넘어가지 않았습니다');
    expect(later.disabled).toBe(false);   // 다시 누를 수 있음
  });
  it('기록이 남으면 조종 화면으로', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    vi.spyOn(api, 'precheckSkip').mockResolvedValue(null);
    const go = vi.fn();
    await draw(<PhonePre robot={R} server go={go} again={() => {}} light={false} />);
    act(() => box.querySelector<HTMLButtonElement>('[data-p4-later]')!.click()); await flush();
    expect(go).toHaveBeenCalledWith('drive', 'r1');
    expect(box.querySelector('[data-p4-skip-fail]')).toBeNull();
  });
});

describe('12 · 열린 Wi-Fi', () => {
  const nets = [{ ssid: 'AndroidWifi', signal: 80, locked: false }, { ssid: 'Office', signal: 60, locked: true }];
  it('폰이 「열림」 으로 찾은 망은 비밀번호 없이 입력 완료', () => {
    expect(PSK_OK('')).toBe(false);
    expect(pskReady('', 'AndroidWifi', nets)).toBe(true);
    expect(pskReady('', 'Office', nets)).toBe(false);          // 잠긴 망은 그대로 8~63 자
    expect(pskReady('', '직접입력망', nets)).toBe(false);       // 목록에 없는 망(핫스팟 · 직접 입력)은 잠김으로 본다
    expect(pskReady('short', 'AndroidWifi', nets)).toBe(false); // 열린 망에 짧은 글은 받지 않음
    expect(pskReady('password1', 'Office', nets)).toBe(true);
  });
});
