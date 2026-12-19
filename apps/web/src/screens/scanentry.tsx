// 폰 지도 스캔 입구(u2_3 · u14_2): 붙이기 끝 화면(pairing.tsx) «이 현장 지도 스캔하기», 폰 로봇 연결 화면 ⋯ «지도 스캔»(App) = 스캔 칸,
// 실기 조종 화면 ⋯ «지도 스캔»(App) = 조종 화면 영상 칸 위 겹(ScanOver · 시안 u14_2 배치). 모두 PhoneScan(시안 u14_2 틀)을 연다.
// 권한은 PhoneScan 과 같은 makers()(총괄 · 운영자, 실기 어느 것이나 · 서버 2348eab9). 실기가 없으면 단추 대신 까닭 한 줄.
// 층은 실기 현장(REAL)만 고른다. 이 파일은 주행 명령을 만들지 않는다(조종 · STOP 은 폰 조종 화면).
import { useState, type CSSProperties, type ReactNode } from 'react';
import { lost, ownerName, type Robot, type User } from '../fake';
import { rt, useLive, useRt } from '../rt';
import { makers } from './mapmake';
import { floorsOf, purposeOf, useTree } from './mapbase';
import { CLOSE_IC, PhoneScan, ScanFrame, SideBtn } from './phonescan';
import { ISLE_IC, useToast } from '../proto/toasts';

export const SCAN_NO = '스캔할 실기 로봇이 없습니다.';
/** 고르기 칸 섬 한 줄 = PC u7/scan OFF_PICK 과 같은 글(그 파일을 여기서 부르면 모듈 고리가 생겨 글만 같게 · 시험 w146 이 둘을 대조) */
export const PICK_OFF = '로봇 연결 안 됨';

/** 끊김이 확실한 로봇. 남의 로봇(실시간 구독 밖 · unknown summary)은 연결을 모르니 막지 않고 서버(409 ROBOT_OFFLINE)에 맡긴다 */
export const scanOff = (r: Robot) => !r.online && r.unknown !== 'summary';
/** 스캔에 고를 로봇(실기 · sim 이면 시뮬도): 연결되고 임무 없는 로봇 위 → 연결된 임무 중 → 연결 안 됨, 같은 칸이면 내 담당 먼저 */
export const busyRun = (r: Robot) => !!r.run || r.status === 'RUNNING' || r.status === 'PAUSED';
export const scanRobots = (u: User, robots: Robot[], demo = false, sim = false) => robots.filter((r) => (demo ? !!r.sim && r.demo === true : !r.sim || (sim && r.demo !== true)))   // demo = 데모 층(W132) · sim = 시뮬 로봇도(지도 탭 PC 스캔 고르기 · B1 확정 「시뮬 로봇 파랑 배지」)
  .map((r) => [scanOff(r) ? 3 : busyRun(r) ? 1 : r.online ? 0 : 2, r.owner === u.id ? 0 : 1, r] as const)
  .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].name.localeCompare(b[2].name)).map((x) => x[2]);
/** 로봇 한 줄 상태: 담당 · 연결 · 임무. 연결을 모르는 남의 로봇은 연결 글 없음('') */
export const scanRobotTags = (u: User, r: Robot) => [r.owner === u.id ? '내 담당' : r.owner ? `${ownerName(r)} 담당` : '담당 없음',
  scanOff(r) ? '연결 안 됨' : busyRun(r) ? '임무 중' : r.online ? '비어 있음' : ''] as const;

/** 스캔할 수 없을 때 그 자리에서 할 다음 일: 실기 로봇이 없으면 로봇 연결. 막는 글로 끝내지 않는다(팀장 11/30 13:15).
 *  스캔은 총괄 · 운영자 누구나(담당 무관) · 조종권은 스캔 화면 조종 칸의 「조종권 요청」 */
export type ScanAct = { k: 'add'; label: string; go?: () => void; href?: string };
export function scanNext(r: Robot | null): { why: string; acts: ScanAct[] } {
  // #/drive = 폰 로봇 연결 화면 · PC 는 로봇 탭(tabFromHash)
  return { why: r ? '실기 로봇만 스캔합니다' : '스캔할 실기 로봇이 없습니다', acts: [{ k: 'add', label: '로봇 연결', href: '#/drive' }] };
}
/** 보낸 요청 한 줄(서버 lease 프레임 그대로) */
export function useAskLine(id: string) {
  const l = useLive(id);
  return l.outgoing ? '요청을 보냈습니다 · 답을 기다립니다' : l.notice ?? '';
}
/** 폰: 연결 화면 스캔 칸 「몰며 스캔」 = 그 로봇 조종 화면을 열고 그 위에 스캔 겹(ScanOver)을 다시 띄움. App 이 조종 화면을 열 때 한 번 읽음 */
let scanNextOpen = { id: '', at: 0 };
export const scanAfterOpen = (id: string) => { scanNextOpen = { id, at: Date.now() }; location.hash = `#/drive/${encodeURIComponent(id)}`; };
/** 그 로봇 조종 화면이 열렸고 누른 지 10 초 안이면 한 번 참(로봇이 아직 안 바뀐 앞 렌더에서는 남겨 둠) */
export const takeScanAfter = (id: string | undefined) => {
  const on = !!id && scanNextOpen.id === id && Date.now() - scanNextOpen.at < 10_000;
  if (on) scanNextOpen = { id: '', at: 0 };
  return on;
};

/** 폰 다음 일 칸(시안 u14_2 .dlg 결): 까닭 짧게 + 단추. 단추는 같은 rt · 주소 길. 유리 = 고르기 칸과 같은 .g.dk(어둠 = 어두운 유리 · 밝음 = .proto.light .g.dk · W155) */
export function ScanNextDlg({ robot, pick, close }: { robot: Robot | null; pick?: ReactNode; close?: () => void }) {
  const n = scanNext(robot), line = useAskLine(robot?.id ?? '');
  return <div className="g dk dlg" aria-label="지도 스캔" data-scan-next>
    <div className="h">지도 스캔{robot ? ` · ${robot.name}` : ''}</div>
    <div className="s" data-scan-why>{n.why}</div>
    {pick}
    {line && <p className="u142-line" role="status" data-scan-ask>{line}</p>}
    <div className="bts">{close && <button type="button" className="dsec" onClick={close} data-scan-close>닫기</button>}
      {/* 주소 단추도 button.dpri(옆 「닫기」 와 같은 .dlg .bts button 꼴 · 높이 44 · W150: a.dpri 는 밑줄 글로 깨짐) · 같은 주소 길 */}
      {n.acts.map((a) => (a.href ? <button key={a.k} type="button" className="dpri" onClick={() => { location.hash = a.href!; }} data-scan-act={a.k}>{a.label}</button>
        : <button key={a.k} type="button" className="dpri" onClick={a.go} data-scan-act={a.k}>{a.label}</button>))}</div>
  </div>;
}

/** 단추 하나 또는 까닭 한 줄. look = 시안 화면에 놓을 때의 꼴(단추 class · 인라인 style · 아이콘 · 까닭 줄 class, 폰 붙이기 끝 u2_3 .scanb) · 동작은 같다 */
export function ScanStart({ user, robots, label, start, look }: { user: User; robots: Robot[]; label: string; start: () => void;
  look?: { cls: string; style?: CSSProperties; icon?: ReactNode; noCls: string } }) {
  // 권한이 없어도 단추(스캔 칸이 다음 일 단추를 보임 · 막는 글로 끝내지 않음). 실기가 하나도 없을 때만 까닭 한 줄
  return !robots.length || robots.some((r) => !r.sim) || makers(user, robots).length ? <button type="button" className={look?.cls ?? 'btn'} style={look?.style} onClick={start} data-scan-start>{look?.icon}{label}</button>
    : <p className={look?.noCls ?? 'lbl'} data-scan-no>{SCAN_NO}</p>;
}

/** 폰 로봇 고르기 칸(시안 u14_2 .dlg 결 · PC u7/scan 고르기와 같은 규칙 · mai 04:08 · 04:44): 실기만 · 연결 안 됨 = 회색 줄(눌러도 고르지 않음 · 섬 한 줄 「로봇 연결 안 됨」).
 *  모두 연결 안 됨(0 대 포함) = 섬 한 줄 + 「로봇 연결」 하나 · 그 밖에는 고르기 전까지 「스캔 시작」 회색.
 *  섬 한 줄은 더 높은 알림이 있으면 쉰다(W150 · C1): 서버 끊김(앱 띠 한 줄) · 상태를 받은 뒤 끊긴 로봇(앱 「K-01 연결이 끊겼습니다 …」 · PC robotLost 와 같음) · hold(스캔 화면이 「취소함」 을 보이는 동안) */
export function ScanPickDlg({ user, pool, pick, close, shut, hold }: { user: User; pool: Robot[]; pick: (id: string) => void; close: () => void; shut?: () => void; hold?: boolean }) {
  useRt();
  const at = rt.link().at, down = at === 'lost' || at === 'denied';
  const [why, setWhy] = useState<Robot | null>(null), noLive = pool.every((r) => scanOff(r));
  const isle = down || hold ? '' : (why && !lost(why)) || (noLive && !pool.some(lost)) ? PICK_OFF : '';
  // 섬 줄 = 서버 끊김 띠(.ban.amb)와 같은 꼴: 아이콘(섬 경고 세모 ISLE_IC) · 가운데 · 알약(u1.app.css · W155)
  useToast('scan-isle', isle ? <span data-tone="warn" data-persist data-scan-isle>{ISLE_IC.warn}{isle}</span> : null);
  // 칸 = PC 고르기 칸(u7/scan .g.dk.u7-scanpick)과 같은 유리: 어둠 판 = 어두운 유리 · 밝은 판 = .proto.light .g.dk 밝은 유리(W155 · run9 「어둠에서 밝은 회색 판」)
  return <div className="g dk dlg" role="group" aria-label="로봇 고르기" data-scan-pick>
    <div className="h">로봇 고르기</div>
    <div className="u142-rows">{pool.map((r) => { const [own, link] = scanRobotTags(user, r), gone = scanOff(r);
      return <button key={r.id} type="button" className="dsec u142-row" aria-disabled={gone || undefined} data-scan-robot={r.id} data-scan-link={link}
        onClick={() => (gone ? setWhy(r) : pick(r.id))}><b translate="no">{r.name}</b>{link && !gone && <span>{link}</span>}<span>{own}</span></button>; })}</div>
    <div className="bts">{shut && <button type="button" className="dsec" onClick={shut} data-scan-close>닫기</button>}{/* 조종 화면 겹(ScanOver)은 오른쪽 단추 줄이 없어 닫기를 칸 안에 */}
      {/* 「로봇 연결」 = 옆 「닫기」 와 같은 .dlg .bts button 꼴(높이 44 · W150: a.dpri 는 그 꼴을 받지 못해 밑줄 글 54 px 로 깨짐) · 같은 길(닫고 #/drive) */}
      {noLive ? <button type="button" className="dpri" onClick={() => { close(); location.hash = '#/drive'; }} data-scan-act="add">로봇 연결</button>
      : <button type="button" className="dpri" aria-disabled data-scan-start-off>스캔 시작</button>}</div>
  </div>;
}

/** 스캔 칸(시안 u14_2 틀 · phonescan.tsx): 로봇 고르기가 첫 단계(실기 하나여도 · mai 04:08) → 고른 로봇의 PhoneScan. 칸 안 칸 없이 화면 하나.
 *  처음 조회하는 로봇(담당 · 연결된 것 먼저)에 열린 세션이 있으면 고르기 없이 그 스캔(mai 04:44) · 고른 로봇이 연결 끊기면 다시 고르기(PC offIdle 과 같음) */
export function ScanPanel({ user, robots, close, cancel }: { user: User; robots: Robot[]; close: () => void; cancel?: AbortSignal }) {
  const mine = makers(user, robots), all = scanRobots(user, robots), [pick, setPick] = useState('');
  const r = all.find((x) => x.id === pick) ?? (mine.length ? scanRobots(user, mine)[0] : all[0]);
  const t = useTree(cancel), places = floorsOf(t.tree).filter((p) => purposeOf(p.site) === 'REAL');
  const shut = <SideBtn ic={CLOSE_IC} text="닫기" onClick={close} data-scan-close />;
  const choose = !pick || (r && scanOff(r)) ? (hold: boolean) => <ScanPickDlg user={user} pool={all} pick={setPick} close={close} hold={hold} /> : undefined;
  if (r && t.tree && makers(user, [r]).length) return <PhoneScan key={r.id} user={user} robot={r} places={places} cancel={cancel} close={close} choose={choose} />;
  if (!r || !makers(user, [r]).length) return <ScanFrame robot={r ?? undefined} side={shut}><ScanNextDlg robot={r ?? null} /></ScanFrame>;
  return <ScanFrame side={shut}><div className="u142-says">
    <p className={`u142-say${t.err ? ' bad' : ''}`} role={t.err ? 'alert' : 'status'}>{t.err || '층 목록을 받는 중…'}</p></div></ScanFrame>;
}

/** 조종 화면 위 스캔 겹(시안 u14_2): 조종 중인 그 로봇 하나. 조종 화면 · 머리줄 STOP · 조이스틱은 그대로 살아 있고 겹은 제 칸만 손가락을 받는다(u142.app.css).
 *  열린 세션이 없으면 로봇 고르기(ScanPickDlg)가 첫 단계(로봇 하나여도 · mai 04:08 · W148) · 열린 세션이 있으면 PhoneScan 이 고르기를 건너뛴다(mai 04:44).
 *  picked = 연결 화면 스캔 칸 「몰며 스캔」 · 다른 로봇을 골라 연 조종 화면(이미 고름). 다른 로봇을 고르면 그 로봇 조종 화면 + 스캔 겹(scanAfterOpen) · toList = 「로봇 연결」 */
export function ScanOver({ user, robot, robots = [robot], picked = false, close, toList, cancel }: { user: User; robot: Robot; robots?: Robot[]; picked?: boolean; close: () => void; toList?: () => void; cancel?: AbortSignal }) {
  const t = useTree(cancel), places = floorsOf(t.tree).filter((p) => purposeOf(p.site) === 'REAL'), [go, setGo] = useState(picked);
  const choose = go ? undefined : (hold: boolean) => <ScanPickDlg user={user} pool={scanRobots(user, robots)} pick={(id) => (id === robot.id ? setGo(true) : scanAfterOpen(id))} close={toList ?? close} shut={close} hold={hold} />;
  if (t.tree) return <PhoneScan user={user} robot={robot} places={places} cancel={cancel} close={close} choose={choose} over />;
  return <ScanFrame over><div className="g dk dlg" aria-label="스캔 시작"><div className="h">지도 스캔 · {robot.name}</div>
    <p className={`s${t.err ? ' u142-line' : ''}`} role={t.err ? 'alert' : 'status'}>{t.err || '층 목록을 받는 중…'}</p>
    <div className="bts"><button type="button" className="dsec" onClick={close} data-scan-close>닫기</button></div></div></ScanFrame>;
}
