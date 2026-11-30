// 폰 지도 스캔 입구(u2_3 · u14_2): 붙이기 끝 화면(pairing.tsx) «이 현장 지도 스캔하기», 폰 로봇 연결 화면 ⋯ «지도 스캔»(App) = 스캔 칸,
// 실기 조종 화면 ⋯ «지도 스캔»(App) = 조종 화면 영상 칸 위 겹(ScanOver · 시안 u14_2 배치). 모두 PhoneScan(시안 u14_2 틀)을 연다.
// 권한은 PhoneScan 과 같은 makers()(운영자 · 자기 담당 실기, 서버도 403 MAPPING_OWNER_ONLY). 없으면 단추 대신 까닭 한 줄.
// 층은 실기 현장(REAL)만 고른다. 이 파일은 주행 명령을 만들지 않는다(조종 · STOP 은 폰 조종 화면).
import { useState, type CSSProperties, type ReactNode } from 'react';
import { ownerName, type Robot, type User } from '../fake';
import { rt, useLive } from '../rt';
import { makers } from './mapmake';
import { floorsOf, purposeOf, useTree } from './mapbase';
import { CLOSE_IC, PhoneScan, ScanFrame, SideBtn } from './phonescan';

export const SCAN_NO = '지도 스캔은 로봇의 담당 운영자만 할 수 있습니다.';

/** 스캔에 고를 로봇(실기만): 연결되고 임무 없는 로봇 위 → 연결된 임무 중 → 연결 안 됨, 같은 칸이면 내 담당 먼저 */
export const busyRun = (r: Robot) => !!r.run || r.status === 'RUNNING' || r.status === 'PAUSED';
export const scanRobots = (u: User, robots: Robot[]) => robots.filter((r) => !r.sim)
  .map((r) => [r.online ? (busyRun(r) ? 1 : 0) : 2, r.owner === u.id ? 0 : 1, r] as const)
  .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].name.localeCompare(b[2].name)).map((x) => x[2]);
/** 로봇 한 줄 상태: 담당 · 연결 · 임무 */
export const scanRobotTags = (u: User, r: Robot) => [r.owner === u.id ? '내 담당' : r.owner ? `${ownerName(r)} 담당` : '담당 없음',
  !r.online ? '연결 안 됨' : busyRun(r) ? '임무 중' : '비어 있음'] as const;

/** 스캔 권한이 없을 때 그 자리에서 할 다음 일(이미 있는 흐름만): 운영자 = 담당 넘겨받기(조종권 요청 «계속» · 총괄 결재) · 조종권 요청(기간 창),
 *  총괄 = 로봇 탭에서 담당 정하기, 로봇 없음 = 로봇 연결. 막는 글로 끝내지 않는다(팀장 11/30 13:15) */
export type ScanAct = { k: 'own' | 'lease' | 'assign' | 'add'; label: string; go?: () => void; href?: string };
export function scanNext(u: User, r: Robot | null): { why: string; acts: ScanAct[] } {
  // #/drive = 폰 로봇 연결 화면 · PC 는 로봇 탭(tabFromHash)
  if (!r) return { why: '스캔할 실기 로봇이 없습니다', acts: [{ k: 'add', label: '로봇 연결', href: '#/drive' }] };
  if (u.role === 'ORG_ADMIN') return { why: '스캔은 담당 운영자가 합니다', acts: [{ k: 'assign', label: '담당 정하기', href: '#/drive' }] };
  return { why: '스캔은 담당만 합니다', acts: [{ k: 'own', label: '담당 넘겨받기', go: () => rt.request(r.id, 'PERMANENT') }, { k: 'lease', label: '조종권 요청', go: () => rt.askDuration(r.id) }] };
}
/** 보낸 요청 한 줄(서버 lease 프레임 그대로) */
export function useAskLine(id: string) {
  const l = useLive(id);
  return l.outgoing ? '요청을 보냈습니다 · 답을 기다립니다' : l.notice ?? '';
}
/** 폰: 연결 화면 스캔 칸 「조종하며 스캔」 = 그 로봇 조종 화면을 열고 그 위에 스캔 겹(ScanOver)을 다시 띄움. App 이 조종 화면을 열 때 한 번 읽음 */
let scanNextOpen = { id: '', at: 0 };
export const scanAfterOpen = (id: string) => { scanNextOpen = { id, at: Date.now() }; location.hash = `#/drive/${encodeURIComponent(id)}`; };
/** 그 로봇 조종 화면이 열렸고 누른 지 10 초 안이면 한 번 참(로봇이 아직 안 바뀐 앞 렌더에서는 남겨 둠) */
export const takeScanAfter = (id: string | undefined) => {
  const on = !!id && scanNextOpen.id === id && Date.now() - scanNextOpen.at < 10_000;
  if (on) scanNextOpen = { id: '', at: 0 };
  return on;
};

/** 폰 다음 일 칸(시안 u14_2 .dlg 결): 까닭 짧게 + 단추. 단추는 같은 rt · 주소 길 */
export function ScanNextDlg({ user, robot, pick, close }: { user: User; robot: Robot | null; pick?: ReactNode; close?: () => void }) {
  const n = scanNext(user, robot), line = useAskLine(robot?.id ?? '');
  return <div className="g dlg" aria-label="지도 스캔" data-scan-next>
    <div className="h">지도 스캔{robot ? ` · ${robot.name}` : ''}</div>
    <div className="s" data-scan-why>{n.why}</div>
    {pick}
    {line && <p className="u142-line" role="status" data-scan-ask>{line}</p>}
    <div className="bts">{close && <button type="button" className="dsec" onClick={close} data-scan-close>닫기</button>}
      {n.acts.map((a) => (a.href ? <a key={a.k} className="dpri" href={a.href} data-scan-act={a.k}>{a.label}</a>
        : <button key={a.k} type="button" className={a.k === 'own' ? 'dpri' : 'dsec'} onClick={a.go} data-scan-act={a.k}>{a.label}</button>))}</div>
  </div>;
}

/** 단추 하나 또는 까닭 한 줄. look = 시안 화면에 놓을 때의 꼴(단추 class · 인라인 style · 아이콘 · 까닭 줄 class, 폰 붙이기 끝 u2_3 .scanb) · 동작은 같다 */
export function ScanStart({ user, robots, label, start, look }: { user: User; robots: Robot[]; label: string; start: () => void;
  look?: { cls: string; style?: CSSProperties; icon?: ReactNode; noCls: string } }) {
  // 권한이 없어도 단추(스캔 칸이 다음 일 단추를 보임 · 막는 글로 끝내지 않음). 실기가 하나도 없을 때만 까닭 한 줄
  return !robots.length || robots.some((r) => !r.sim) || makers(user, robots).length ? <button type="button" className={look?.cls ?? 'btn'} style={look?.style} onClick={start} data-scan-start>{look?.icon}{label}</button>
    : <p className={look?.noCls ?? 'lbl'} data-scan-no>{SCAN_NO}</p>;
}

/** 스캔 칸(시안 u14_2 틀 · phonescan.tsx): 고를 로봇(담당 실기)이 여럿이면 오른쪽 단추 줄 맨 위에 고르기 → PhoneScan. 칸 안 칸 없이 화면 하나 */
export function ScanPanel({ user, robots, close, cancel }: { user: User; robots: Robot[]; close: () => void; cancel?: AbortSignal }) {
  // 고를 로봇 = 실기 전부(연결 · 임무 없음 위 · 담당 · 연결 상태 글). 내 담당이 하나면 고르기 없이 그 로봇
  const mine = makers(user, robots), all = scanRobots(user, robots), [pick, setPick] = useState('');
  const r = all.find((x) => x.id === pick) ?? (mine.length ? scanRobots(user, mine)[0] : all[0]);
  const t = useTree(cancel), places = floorsOf(t.tree).filter((p) => purposeOf(p.site) === 'REAL');
  const picker = all.length > 1 && <label className="g dk u142-pick"><span>로봇</span><select aria-label="스캔할 로봇" data-scan-robot value={r?.id} onChange={(e) => setPick(e.target.value)}>
    {all.map((x) => <option key={x.id} value={x.id}>{x.name} · {scanRobotTags(user, x).join(' · ')}</option>)}</select></label>;
  const shut = <SideBtn ic={CLOSE_IC} text="닫기" onClick={close} data-scan-close />;
  if (r && t.tree && makers(user, [r]).length) return <PhoneScan key={r.id} user={user} robot={r} places={places} cancel={cancel} close={close} pick={picker} />;
  if (!r || !makers(user, [r]).length) return <ScanFrame robot={r ?? undefined} side={<>{picker}{shut}</>}><ScanNextDlg user={user} robot={r ?? null} /></ScanFrame>;
  return <ScanFrame side={<>{picker}{shut}</>}><div className="u142-says">
    <p className={`u142-say${t.err ? ' bad' : ''}`} role={t.err ? 'alert' : 'status'}>{t.err || '층 목록을 받는 중…'}</p></div></ScanFrame>;
}

/** 조종 화면 위 스캔 겹(시안 u14_2): 조종 중인 그 로봇 하나. 조종 화면 · 머리줄 STOP · 조이스틱은 그대로 살아 있고 겹은 제 칸만 손가락을 받는다(u142.app.css) */
export function ScanOver({ user, robot, close, cancel }: { user: User; robot: Robot; close: () => void; cancel?: AbortSignal }) {
  const t = useTree(cancel), places = floorsOf(t.tree).filter((p) => purposeOf(p.site) === 'REAL');
  if (t.tree) return <PhoneScan user={user} robot={robot} places={places} cancel={cancel} close={close} over />;
  return <ScanFrame over><div className="g dlg" aria-label="스캔 시작"><div className="h">지도 스캔 · {robot.name}</div>
    <p className={`s${t.err ? ' u142-line' : ''}`} role={t.err ? 'alert' : 'status'}>{t.err || '층 목록을 받는 중…'}</p>
    <div className="bts"><button type="button" className="dsec" onClick={close} data-scan-close>닫기</button></div></div></ScanFrame>;
}
