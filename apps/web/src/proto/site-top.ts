import { useEffect, useState } from 'react';
import { SITE_TOP } from './site';

const choices = new Map<string, Promise<string>>();

/** 여러 칸이 같은 파생 그림을 열면 한 번만 확인한다. 배포에 없거나 해독할 수 없으면 PNG를 쓴다. */
export function useSiteTop(light: boolean, enabled = true, mini = false) {
  const original = SITE_TOP[light ? 'light' : 'dark'];
  const candidate = original.replace(/\.png$/, mini ? '.mini.webp' : '.webp');
  const canDecode = typeof Image !== 'undefined' && typeof Image.prototype.decode === 'function';
  const [resolved, setResolved] = useState<{ candidate: string; url: string }>();

  useEffect(() => {
    if (!enabled || !canDecode) return;
    let choice = choices.get(candidate);
    if (!choice) {
      const image = new Image();
      image.src = candidate;
      choice = image.decode().then(() => candidate, () => original);
      choices.set(candidate, choice);
    }
    let live = true;
    void choice.then((url) => { if (live) setResolved({ candidate, url }); });
    return () => { live = false; };
  }, [enabled, canDecode, candidate, original]);

  return !enabled ? undefined : !canDecode ? original : resolved?.candidate === candidate ? resolved.url : undefined;
}
