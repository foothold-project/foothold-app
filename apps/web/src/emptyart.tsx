// 생성 그림(app-gen-claude 11/29 · ART-PLAN-1129 「팀장 확인」 · 원본 /home/jay/data/foothold-app-final/assets/art) 을 쓰는 한 곳.
// 빈 화면 그림 7 종(480 × 320 투명 webp) 과 로그인 바탕(어둠 = 점토 공장 · 밝음 = 점토 지형). 테마는 화면 테마(useTheme) 를 따라 _light · _dark 하나만 받는다.
// 로고는 여기서 다루지 않는다(공식 SVG · BrandLogo). 지도 탭은 W60 몫이라 이 파일의 map 그림을 나중에 그쪽이 가져다 쓴다.
import { useEffect, type CSSProperties } from 'react';
import { useTheme } from './theme';

export type ArtKind = 'alerts' | 'archive' | 'map' | 'mission' | 'records' | 'robot' | 'schedule';
export type ArtTone = 'light' | 'dark';
const BASE = `${import.meta.env.BASE_URL}art/`;

export const emptyArtSrc = (kind: ArtKind, tone: ArtTone) => `${BASE}empty/${kind}_${tone}.webp`;
/** 로그인 바탕(팀장 21:32 · W110): 어두운 판 = 점토 공장(plant), 밝은 판 = 점토 지형(terrain). PC 와 폰 같음.
 *  PC = 16:9 1600 × 900(왼쪽 칸), 폰 가로 = 1290 × 700 (지형은 모바일 작업자 기준 파일 mob-art-fix-1130 · 공장은 시안 s6 처럼 위쪽) */
const LOGIN_ART = { dark: 'plant', light: 'terrain' } as const;
export const loginArtSrc = (place: 'pc' | 'phone', tone: ArtTone) => `${BASE}login/${place === 'pc' ? `pc_${LOGIN_ART[tone]}_${tone}` : `phone_${LOGIN_ART[tone]}_${tone}_land`}.webp`;
/** CSS 변수(url(...)) 에 넣을 절대 주소. 빌드는 base './' 라 상대 주소가 CSS 파일 자리(/assets/) 기준으로 풀려 404 가 난다(모바일 작업자 12:44) · 문서 주소 기준으로 미리 푼다 */
export const loginArtUrl = (place: 'pc' | 'phone', tone: ArtTone) => new URL(loginArtSrc(place, tone), document.baseURI).href;

const loginDecodes = new Map<string, Promise<void>>();
/** 첫 화면에 쓸 바탕을 미리 풀어 둔다. 파일을 못 받으면 CSS 바탕색으로 전환한다. */
export function decodeLoginArt(url: string) {
  const cached = loginDecodes.get(url);
  if (cached) return cached;
  const image = new Image();
  image.src = url;
  const ready = image.decode?.().catch(() => {}) ?? Promise.resolve();
  loginDecodes.set(url, ready);
  return ready;
}

export function useLoginArtReady(url: string, ready?: () => void) {
  useEffect(() => {
    if (!ready) return;
    let current = true;
    void decodeLoginArt(url).then(() => { if (current) ready(); });
    return () => { current = false; };
  }, [url, ready]);
}

/** 빈 화면 그림 하나. w = 보이는 너비(높이는 3:2). 꾸밈이라 읽기 도구에는 숨긴다 */
export function EmptyArt({ kind, w = 240, tone, className, style }: { kind: ArtKind; w?: number; tone?: ArtTone; className?: string; style?: CSSProperties }) {
  const light = useTheme()[1], t = tone ?? (light ? 'light' : 'dark');
  return <img className={className ?? 'fh-empty-art'} data-empty-art={kind} data-tone={t} src={emptyArtSrc(kind, t)} alt="" aria-hidden="true" draggable={false} loading="lazy"
    width={w} height={Math.round(w * 2 / 3)} style={{ display: 'block', objectFit: 'contain', ...style }} />;
}
