// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { mount } from '../screens/u4/go2view';

describe('로봇 탭 3D: WebGL 을 못 만든 판 (W1 11/29 21:47 · 22:15 TDZ)', () => {
  it('fallback 이면 setHot 이 뒤에 선언된 값(root)을 읽지 않고 오류 없이 지나간다', () => {
    const api = mount(document.createElement('canvas'));
    expect(api.fallback).toBe(true);
    expect(() => api.setHot({ FR_calf: 'bad' })).not.toThrow();
    expect(() => api.dispose()).not.toThrow();
  });
});
