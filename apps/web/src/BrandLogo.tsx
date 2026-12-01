// 공식 FOOTHOLD 로고(foothold-brand 7afd241, public/brand). 원본 SVG 를 <img> 로 그대로 쓴다 —
// 글자로 다시 그리지 않고, transform·재색칠 없음(3° 기울기는 SVG 안에 이미 있음). 높이만 주고 너비는 비율대로.
// tone 없음 = 화면 테마를 따라 dark/light 파일 중 하나만 보임. tone 지정 = 바탕이 항상 그 색인 곳(로그인 소개면 등).
// lit = 시안 proposal-1130 「빛 받은 면」(팀장 21:32 · W110): 아래 LIT 필터를 건다. 밝은 판은 검정 글씨가 덜 밝아지게 빛을 줄였다(brand.css).
import { useEffect } from 'react';

const SRC = `${import.meta.env.BASE_URL}brand/assets/logo/v1/foothold-lockup-`;
type Tone = 'dark' | 'light';

/** 「빛 받은 면」 필터. 밝은 판에서는 반사광(k3)을 낮춰 검은 FOOTHOLD 글씨를 조금 더 어둡게 보이게 한다. */
export const LIT = { dark: { k3: 0.75, shadow: 0.55 }, light: { k3: 0.35, shadow: 0.22 } } as const;
const filter = (id: string, { k3, shadow }: { k3: number; shadow: number }) => `<filter id="${id}" x="-10%" y="-30%" width="120%" height="170%" color-interpolation-filters="sRGB">`
  + '<feGaussianBlur in="SourceAlpha" stdDeviation=".6" result="b"/>'
  + '<feSpecularLighting in="b" surfaceScale="2.4" specularConstant=".9" specularExponent="22" lighting-color="#ffffff" result="s"><feDistantLight azimuth="235" elevation="38"/></feSpecularLighting>'
  + '<feComposite in="s" in2="SourceAlpha" operator="in" result="s2"/>'
  + `<feComposite in="SourceGraphic" in2="s2" operator="arithmetic" k1="0" k2="1" k3="${k3}" k4="0" result="lit"/>`
  + `<feDropShadow in="lit" dx="0" dy="1.2" stdDeviation="1.2" flood-color="#000" flood-opacity="${shadow}"/></filter>`;
/** 문서에 필터 정의를 한 번만 넣는다(CSS filter: url(#fh-lit-d) 는 같은 문서 안 정의만 읽음). 지우지 않음 */
export function useLitDefs(on = true) {
  useEffect(() => {
    if (!on || document.getElementById('fh-lit-defs')) return;
    const box = document.createElement('div');
    box.innerHTML = `<svg id="fh-lit-defs" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs>${filter('fh-lit-d', LIT.dark)}${filter('fh-lit-l', LIT.light)}</defs></svg>`;
    document.body.append(box.firstChild!);
  }, [on]);
}

// primary 원본의 큰 글자 영역. 심볼과 아래 작은 글자는 이 viewBox 밖에 있다.
const WORDMARK = { x: 180, y: 20, width: 688.345, height: 88 };

export function BrandLogo({ kind = 'compact', h, tone, lit }: { kind?: 'compact' | 'primary' | 'wordmark'; h: number; tone?: Tone; lit?: boolean }) {
  useLitDefs(!!lit);
  const logo = (t: Tone) => {
    const className = t === 'dark' ? 'fh-logo-d' : 'fh-logo-l';
    if (kind === 'wordmark') return <svg className={className} role="img" aria-label="FOOTHOLD" focusable="false"
      viewBox={`${WORDMARK.x} ${WORDMARK.y} ${WORDMARK.width} ${WORDMARK.height}`} width={h * WORDMARK.width / WORDMARK.height} height={h}>
      <image href={`${SRC}primary-${t}.svg`} width="868.345" height="180" />
    </svg>;
    return <img data-brand className={className} src={`${SRC}${kind}-${t}.svg`} alt="FOOTHOLD" style={{ height: h }} />;
  };
  return <span data-brand-box data-tone={tone} data-brand-lit={lit || undefined}>{tone ? logo(tone) : <>{logo('dark')}{logo('light')}</>}</span>;
}
