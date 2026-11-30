// 생성 그림(app-gen-claude 11/29 · ART-PLAN-1129 「팀장 확인」 · 원본 /home/jay/data/foothold-app-final/assets/art) 을 쓰는 한 곳.
// 빈 화면 그림 7 종(480 × 320 투명 webp) 과 로그인 바탕(지형 결 · 밝음 · 어둠). 테마는 화면 테마(useTheme) 를 따라 _light · _dark 하나만 받는다.
// 로고는 여기서 다루지 않는다(공식 SVG · BrandLogo). 지도 탭은 W60 몫이라 이 파일의 map 그림을 나중에 그쪽이 가져다 쓴다.
import type { CSSProperties } from 'react';
import { useTheme } from './theme';

export type ArtKind = 'alerts' | 'archive' | 'map' | 'mission' | 'records' | 'robot' | 'schedule';
export type ArtTone = 'light' | 'dark';
const BASE = `${import.meta.env.BASE_URL}art/`;

export const emptyArtSrc = (kind: ArtKind, tone: ArtTone) => `${BASE}empty/${kind}_${tone}.webp`;
/** 로그인 바탕: PC = 16:9 지형(왼쪽 칸), 폰 가로 = 1290 × 700 (모바일 작업자 기준 파일 mob-art-fix-1130 · 계단이 보이는 아래쪽 · 모바일도 같은 파일) */
export const loginArtSrc = (place: 'pc' | 'phone', tone: ArtTone) => `${BASE}login/${place === 'pc' ? `pc_terrain_${tone}` : `phone_terrain_${tone}_land`}.webp`;
/** CSS 변수(url(...)) 에 넣을 절대 주소. 빌드는 base './' 라 상대 주소가 CSS 파일 자리(/assets/) 기준으로 풀려 404 가 난다(모바일 작업자 12:44) · 문서 주소 기준으로 미리 푼다 */
export const loginArtUrl = (place: 'pc' | 'phone', tone: ArtTone) => new URL(loginArtSrc(place, tone), document.baseURI).href;

/** 빈 화면 그림 하나. w = 보이는 너비(높이는 3:2). 꾸밈이라 읽기 도구에는 숨긴다 */
export function EmptyArt({ kind, w = 240, tone, className, style }: { kind: ArtKind; w?: number; tone?: ArtTone; className?: string; style?: CSSProperties }) {
  const light = useTheme()[1], t = tone ?? (light ? 'light' : 'dark');
  return <img className={className ?? 'fh-empty-art'} data-empty-art={kind} data-tone={t} src={emptyArtSrc(kind, t)} alt="" aria-hidden="true" draggable={false} loading="lazy"
    width={w} height={Math.round(w * 2 / 3)} style={{ display: 'block', objectFit: 'contain', ...style }} />;
}
