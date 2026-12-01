import type { CSSProperties } from 'react';
import { useTheme } from './theme';

export type ArtKind = 'alerts' | 'archive' | 'map' | 'mission' | 'records' | 'robot' | 'schedule';
export type ArtTone = 'light' | 'dark';
const BASE = `${import.meta.env.BASE_URL}art/`;

export const emptyArtSrc = (kind: ArtKind, tone: ArtTone) => `${BASE}empty/${kind}_${tone}.webp`;
/** 공개 시뮬 지형에서 만든 로그인 바탕. PC와 폰의 각 테마는 같은 공개 원본을 사용한다.
 *  PC = 1600 × 900, 폰 가로 = 1290 × 700. */
const LOGIN_ART = { dark: 'plant', light: 'terrain' } as const;
export const loginArtSrc = (place: 'pc' | 'phone', tone: ArtTone) => `${BASE}login/${place === 'pc' ? `pc_${LOGIN_ART[tone]}_${tone}` : `phone_${LOGIN_ART[tone]}_${tone}_land`}.webp`;
/** CSS 변수(url(...)) 에 넣을 절대 주소. 빌드는 base './' 라 상대 주소가 CSS 파일 자리(/assets/) 기준으로 풀려 404 가 난다(모바일 작업자 12:44) · 문서 주소 기준으로 미리 푼다 */
export const loginArtUrl = (place: 'pc' | 'phone', tone: ArtTone) => new URL(loginArtSrc(place, tone), document.baseURI).href;

/** 빈 화면 그림 하나. w = 보이는 너비(높이는 3:2). 꾸밈이라 읽기 도구에는 숨긴다 */
export function EmptyArt({ kind, w = 240, tone, className, style }: { kind: ArtKind; w?: number; tone?: ArtTone; className?: string; style?: CSSProperties }) {
  const light = useTheme()[1], t = tone ?? (light ? 'light' : 'dark');
  return <img className={className ?? 'fh-empty-art'} data-empty-art={kind} data-tone={t} src={emptyArtSrc(kind, t)} alt="" aria-hidden="true" draggable={false} loading="lazy"
    width={w} height={Math.round(w * 2 / 3)} style={{ display: 'block', objectFit: 'contain', ...style }} />;
}
