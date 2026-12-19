// 메뉴 정의는 이 파일 한 곳에만 둔다(09 ADR-002 §3·§4 — 03 UX §3.1 · 02 기능 §1 을 대체). 탭 이름·순서·아이콘을 바꾸려면 여기만 고친다.
// 아이콘 선은 원본 화면(ui/src/screens/PcSettings.view.tsx 주 메뉴)에서 옮겼다. 결재 아이콘만 새로 그림.
import type { Role } from './fake';

export type TabId = 'control' | 'fleet' | 'missions' | 'drive' | 'sim' | 'terrain' | 'approval' | 'history' | 'map' | 'trash' | 'settings' | 'home' | 'check';
export type Tab = { id: TabId; label: string | Record<Role, string>; icon: JSX.Element; hidden?: boolean };   // hidden = 메뉴에 안 보임(주소·알림 링크로는 열림)

const I = (d: JSX.Element) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">{d}</svg>;
const ICON = {
  control: I(<><rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="7" rx="1.5" /><rect x="3" y="13" width="8" height="7" rx="1.5" /><rect x="13" y="13" width="8" height="7" rx="1.5" /></>),
  missions: I(<><path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" /></>),
  fleet: I(<><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>),
  drive: I(<><circle cx="12" cy="12" r="8" /><path d="M12 7l-1.5 1.5M12 7l1.5 1.5M12 17l-1.5-1.5M12 17l1.5-1.5M7 12l1.5-1.5M7 12l1.5 1.5M17 12l-1.5-1.5M17 12l-1.5 1.5" /></>),
  approval: I(<><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 12l3 3 5-6" /></>),
  history: I(<><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>),
  map: I(<><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" /><path d="M9 4v14M15 6v14" /></>),
  sim: I(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>),
  trash: I(<><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></>),
  settings: I(<><path strokeLinejoin="round" d="M10.3 5.2L10.7 2.5L13.3 2.5L13.7 5.2A7 7 0 0 1 15.6 6L17.8 4.3L19.7 6.2L18 8.4A7 7 0 0 1 18.8 10.3L21.5 10.7L21.5 13.3L18.8 13.7A7 7 0 0 1 18 15.6L19.7 17.8L17.8 19.7L15.6 18A7 7 0 0 1 13.7 18.8L13.3 21.5L10.7 21.5L10.3 18.8A7 7 0 0 1 8.4 18L6.2 19.7L4.3 17.8L6 15.6A7 7 0 0 1 5.2 13.7L2.5 13.3L2.5 10.7L5.2 10.3A7 7 0 0 1 6 8.4L4.3 6.2L6.2 4.3L8.4 6A7 7 0 0 1 10.3 5.2Z" /><circle cx="12" cy="12" r="3" /></>),   // 톱니 8개 톱니바퀴(11-02 — 바로 위 «밝음» 해 아이콘과 헷갈리지 않게)
};

/** 총괄 웹(PC) 왼쪽 세로 메뉴(W1 · U0-01): 관제 · 로봇 · 지도 · 임무 · 기록 · 설정. 설정은 PC_BOTTOM 으로 맨 아래 따로. 관제가 첫 탭 = PC 첫 화면(U5-02).
 *  임무(#/missions)는 임무 탭(W2 · screens/missiontab). 옛 주소 #/mission(·/<id>·?scenario_id=)도 임무 탭으로(tabFromHash), id 가 있으면 App 이 그 임무를 고른다(oldScenario).
 *  결재 탭은 숨김(10-27 결재 없이 바로 반영 — 새 결재가 안 생김). 옛 결재·알림 링크 #/approvals 는 주소로 그대로 열린다.
 *  시뮬 탭은 메뉴에서 숨김(U0-01). #/sim 주소로는 그대로 열린다. 실기 조종은 폰만(10 ADR-003 §1 결정 3). 옛 주소 #/drive 는 로봇 탭으로 */
export const PC_TABS: Tab[] = [
  { id: 'control', label: '관제', icon: ICON.control },
  { id: 'fleet', label: '로봇', icon: ICON.fleet },
  { id: 'approval', label: { ORG_ADMIN: '결재', OPERATOR: '내 요청' }, icon: ICON.approval, hidden: true },
  { id: 'map', label: '지도', icon: ICON.map },
  { id: 'missions', label: '임무', icon: ICON.missions },
  { id: 'sim', label: '시뮬', icon: ICON.sim, hidden: true },
  { id: 'terrain', label: '지형 만들기', icon: ICON.sim, hidden: true },   // 입구 = 지도 탭 고르기 화면 «+ 지형 만들기»(11-19, 처음엔 시뮬 탭) — 열려 있으면 메뉴는 «지도»가 골라짐(App link)
  { id: 'history', label: '기록', icon: ICON.history },
  { id: 'trash', label: '휴지통', icon: ICON.trash, hidden: true },   // 입구 = 지도·시나리오 화면의 «휴지통»(11-02)
];
export const PC_BOTTOM: Tab = { id: 'settings', label: '설정', icon: ICON.settings };

/** 폰 화면: 조종(#/drive = 로봇 연결, #/drive/<로봇 id> = 조종) + 기록(⋯ 메뉴에서). 아래 탭 줄은 없다 */
export const PHONE_TABS: Tab[] = [
  { id: 'drive', label: '조종', icon: ICON.drive },
  { id: 'history', label: '기록', icon: ICON.history },
];
/** 폰 첫 화면 = 내 로봇 화면(시안 u1_1 · W78). on = #/drive 를 내 로봇 화면(#/drive/<로봇 id>)으로 바로 연다.
 *  로봇 연결 목록은 메뉴 「로봇 연결」 로 열림(시험은 tests/fixtures.ts phoneList). 시험도 켠 채로 돈다(W84) · 옛 목록 흐름을 지키는 몇 시험만 그 안에서 끄고 되돌린다 */
export const PHONE_HOME = { on: true };
/** 폰 로봇 연결 화면 ⋯ 메뉴의 지도 스캔(App, screens/scanentry.tsx). 조종 중(#/drive/<로봇 id>)에는 없다 */
export const PHONE_SCAN = '지도 스캔';
/** 폰 조종 화면 아래 줄 — 화면을 바꾸지 않고 시트로 연다(ADR-002 §3.2) */
export type SheetId = 'scenario' | 'goal' | 'policy';   // 「자세」 는 조종 화면 아래 동작 일곱(robotact)이 대신
export const PHONE_SHEETS: { id: SheetId; label: string }[] = [
  { id: 'scenario', label: '시나리오' }, { id: 'goal', label: '지도·목표' }, { id: 'policy', label: '정책' },
];

/** 폰 흐름 4 판(팀장 12/03 07:48 승인 시안 phone-flow-v4): 로그인 뒤 첫 화면 = 홈(#/home · 로봇 · 조종 · 기록 · 설정).
 *  로봇 대시보드 = #/fleet(등록 = #/fleet/add), 출발 전 점검 = #/check/<로봇 id> → 조종 #/drive/<로봇 id>. 기록 · 설정은 한 페이지.
 *  on = 이 흐름. 옛 흐름(첫 화면 = 내 로봇 조종 화면 · 로봇 연결 목록)을 지키는 시험만 그 안에서 끄고 되돌린다 */
export const PHONE_V4 = { on: true };
const PHONE_V4_TABS: Tab[] = [
  { id: 'home', label: '홈', icon: ICON.control },
  { id: 'fleet', label: '로봇', icon: ICON.fleet, hidden: true },
  { id: 'check', label: '출발 전 점검', icon: ICON.drive, hidden: true },
  { id: 'map', label: '지도', icon: ICON.map, hidden: true },   // 5 판 지도 탭(팀장 12/03 12:07 3번 · 컬러 렌더)
];
export const tabsFor = (phone: boolean) => (phone ? [...(PHONE_V4.on ? PHONE_V4_TABS : []), ...PHONE_TABS, { ...PC_BOTTOM, hidden: true }] : [...PC_TABS, PC_BOTTOM]);
export const labelOf = (t: Tab, role: Role) => (typeof t.label === 'string' ? t.label : t.label[role]);
/** 지도 탭 스캔 화면 주소 #/map/scan/<층 id> · 새로고침 · 다시 로그인 뒤 같은 층 스캔 화면으로(W139 S2-4 · S2-5) */
export const scanHash = (floor: string) => `#/map/scan/${encodeURIComponent(floor)}`;
export function scanFloorOf(hash: string): string {
  const m = /^#\/?map\/scan\/([^/?]+)/.exec(hash);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}
/** 주소(#/<id>[/<로봇 id>][?…])에서 탭 고르기. 이 틀에 없는 탭이면 첫 탭(PC 관제, 폰 조종). PC 옛 #/drive(·/<로봇 id>)는 로봇 탭, 폰의 #/map 은 조종 */
export function tabFromHash(hash: string, phone: boolean): TabId {
  const id = hash.replace(/^#\/?/, '').split(/[/?]/)[0], all = tabsFor(phone);   // 폰 #/drive/<로봇 id> 도 조종, #/history?event_id=… 도 기록 탭
  // 서버 알림 링크는 #/approvals?approval_id=…, 옛 시나리오 탭 #/mission 은 임무 탭, PC 옛 조종 #/drive 는 로봇 탭
  const want = id === 'approvals' ? 'approval' : id === 'mission' ? 'missions' : id === 'drive' && !phone ? 'fleet' : id;
  return (all.find((t) => t.id === want) ?? all[0]).id;
}
/** 임무 탭 주소면 고를 임무(시나리오) id(없으면 ''), 아니면 null. 옛 #/mission, #/mission/<id>, #/mission?scenario_id=<id> 와 #/missions(…) */
export function oldScenario(hash: string): string | null {
  const m = /^#\/?missions?(?:\/([^/?]+))?(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1] ?? new URLSearchParams(m[2] ?? '').get('scenario_id') ?? ''); }
  catch { return ''; }   // r2 M3: 잘못된 퍼센트 인코딩은 그 시나리오 id 만 버린다(지도 탭은 열림 · 첫 그리기 · STOP 은 그대로)
}

/** 떠나기 전에 물어볼 화면(저장하지 않은 지도 편집). ask(go) = 그 화면이 확인을 띄우고, 나가기를 고르면 go().
 *  App 은 탭 이동(메뉴·주소 바꿈)을 이것으로 막고, 지도 탭은 층 바꾸기·보기 전환에 쓴다 */
/** tab = 위쪽 탭을 옮길 때만 물어볼 화면(지도 스캔 중 · 팀장 12/04 18:21). 지도 탭 안 이동(층 · 보기)은 묻지 않음. App 은 ask 가 없을 때 tab 을 씀 */
export const leaving: { ask: ((go: () => void) => void) | null; tab: ((go: () => void) => void) | null } = { ask: null, tab: null };
/** App 탭 이동이 물을 곳(저장 안 한 편집이 먼저) */
export const leaveAsk = () => leaving.ask ?? leaving.tab;
/** 위쪽 탭을 눌러 들어옴 = 그 탭 맨 위 화면(팀장 12/03 20:32). 지도 = 기억한 층 대신 고르기, 임무 = 남은 임무 준비 화면 대신 첫 화면.
 *  App 이 탭 누름에서 켜고, 그 탭 화면이 첫 그림에서 읽고 끈다 */
export const tabTop = { map: false, missions: false };
export type TopTab = keyof typeof tabTop;
export const isTopTab = (id: string): id is TopTab => id in tabTop;
