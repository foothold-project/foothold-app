// 첫 묶음 쪼개기(11-29) 뒤에도 맵시 차례 = 앱 틀 css 먼저, 첫 묶음 css(login · frame · brand · shell) 나중(한 묶음이던 때와 같게)
import { describe, expect, it } from 'vitest';
import { sheetsFirst } from '../session';

describe('맵시 차례', () => {
  it('나중에 붙은 앱 틀 맵시를 처음 맵시 앞으로', () => {
    document.head.innerHTML = '<link rel="stylesheet" href="index.css"><style id="tok"></style>';
    const first = [...document.head.children];
    document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="App.css"><link rel="stylesheet" href="App2.css">');
    sheetsFirst(first, [...document.head.children]);
    expect([...document.head.children].map((e) => e.getAttribute('href') ?? e.id)).toEqual(['App.css', 'App2.css', 'index.css', 'tok']);
  });
  it('처음 맵시가 없으면 그대로', () => {
    document.head.innerHTML = '<link rel="stylesheet" href="App.css">';
    sheetsFirst([], [...document.head.children]);
    expect(document.head.children.length).toBe(1);
  });
});
