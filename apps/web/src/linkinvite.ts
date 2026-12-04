// 앱 열기 QR 로 받은 짝 맺기 초대 (wifilink-1202). 꼴: #/link/<24자 합류 코드>.<43자 일회용 키>[.<로봇 id>]
// 로봇 id 가 붙으면 등록된 로봇의 「Wi-Fi 바꾸기」(B2 · 조정 17:10): 새 망만 QR 에 담고(wifi_only) 등록은 하지 않는다.
// 폰 기본 카메라 → 폰 브라우저가 공개 주소 https://…/#/link/… 로 열린다(옛 foothold://link#… 는 폰 앱 MainActivity 만 열었음).
// 조각은 서버로 가지 않는다. 읽자마자 주소창 · 기록에서 지우고 이 모듈 메모리에만 둔다(저장소 0).
export type LinkInvite = { code: string; key: string; robot?: string };

const LINK = /^#\/link\/([A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{1,64}))?$/;
let invite: LinkInvite | null = null;
const subs = new Set<(v: LinkInvite | null) => void>();

/** 앱 열기 QR 이 여는 주소(팀장 12/07: 폰 기본 카메라로 비추면 바로 열려야 함). 사설 꼴(foothold://)은 기본 카메라가 열지 못하고, 로컬 주소는 폰에서 닿지 않아
 *  늘 공개 https 주소. 다른 공개 주소로 빌드할 때만 VITE_PUBLIC_APP_ORIGIN */
export const PUBLIC_APP = ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_PUBLIC_APP_ORIGIN || 'https://app.foothold-project.dev').replace(/\/+$/, '');
export const linkFromQr = (code: string, key: string, robot?: string) => `${PUBLIC_APP}/#/link/${code}.${key}${robot ? `.${robot}` : ''}`;

function take() {
  const m = LINK.exec(location.hash);
  if (!m) return;
  invite = m[3] ? { code: m[1], key: m[2], robot: m[3] } : { code: m[1], key: m[2] };
  history.replaceState(null, '', location.pathname + location.search + '#/drive');
  for (const f of subs) f(invite);
}

if (typeof window !== 'undefined') {
  take();
  // 먼저 붙은 화면의 hashchange 처리보다 앞서 지운다(탭 이동이 #/link/… 를 기록에 남기지 않게)
  window.addEventListener('hashchange', take, true);
}

export const linkInvite = () => invite;
export const clearLinkInvite = () => { invite = null; for (const f of subs) f(null); };
export function onLinkInvite(f: (v: LinkInvite | null) => void) { subs.add(f); return () => { subs.delete(f); }; }
/** 시험용: 조각을 다시 읽는다 */
export const takeLinkInvite = take;
