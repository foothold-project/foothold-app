// 보관한 로봇 · 되살리기(W4 ③): 로봇 설정 「로봇 삭제」 는 지우지 않고 보관(archived_at). 여기서 목록을 보고 되살린다.
// GET /robots/archived · POST /robots/{id}/restore. 409 는 쉬운 문구, 실기는 되살린 뒤 연결 코드로 다시 붙여야 명령을 보낼 수 있다.
// 입구: 휴지통 화면 아래(지도 · 시나리오 휴지통과 같은 자리). 시뮬 · 데모도 같은 단추(서버가 아직 막으면 서버 글 그대로)
import { useEffect, useState } from 'react';
import { api, type ApiFail, type ArchivedRobot } from '../api';
import type { Ctx } from '../screens';
import { when } from './history';
import { Note, type Msg } from './mapbase';

/** S2 2 단계(서버 f3b7e8c4 · W4 07:14) 로봇 바꾸기 · 연결 끊기 · 다시 연결 · 보관 · 되살리기의 409 쉬운 글. 로봇 설정(robotFail)도 같은 표를 쓴다 */
export const ROBOT_409: Record<string, string> = {
  SIM_ROBOT_IDLE: '쉬고 있는 시뮬 자리라 담당을 바꿀 수 없습니다. 시뮬을 띄운 뒤 다시 바꾸세요.',
  SIM_SLOT_BUSY: '시뮬을 시작하거나 정리하는 중입니다. 끝난 뒤 다시 시도하세요.',
  ROBOT_CHANGE_PENDING: '이 로봇 자리의 앞선 변경이 아직 끝나지 않았습니다. 시뮬 자리가 쉬게 된 뒤 다시 시도하세요.',
  DEMO_REQUIRES_SIMULATION: '데모 표시는 시뮬 로봇에만 켤 수 있습니다. 실기는 데모로 바꿀 수 없습니다.',
  PAIRING_REQUIRED: '실기는 다시 연결할 때 로봇이 말해 주는 연결 코드가 필요합니다. 로봇 연결에서 코드로 연결하세요.',
};
const WHY: Record<string, string> = {
  ...ROBOT_409,
  ROBOT_NAME_TAKEN: '같은 이름의 로봇이 이미 있습니다. 그 로봇 이름을 바꾼 뒤 다시 되살리세요.',
  ROBOT_SERIAL_TAKEN: '같은 기체번호의 로봇이 이미 등록돼 있습니다. 그 로봇을 먼저 보관한 뒤 되살리세요.',
};
export const restoreFail = (e: ApiFail) => WHY[e.code] ?? (e.status === 404 ? '이 로봇을 찾을 수 없습니다. 이미 되살렸을 수 있습니다.' : e.message);
const kindOf = (x: ArchivedRobot) => (x.demo ? '데모' : x.simulation ? '시뮬' : '실기');

export function RobotArchive(c: Pick<Ctx, 'cancel'> & { refresh?: () => void }) {
  const [items, setItems] = useState<ArchivedRobot[] | null>(null), [err, setErr] = useState(''), [n, setN] = useState(0);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    let live = true;
    api.archivedRobots(c.cancel).then((l) => { if (live) { setItems(Array.isArray(l?.items) ? l.items : []); setErr(''); } },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setErr(e.status === 404 ? '서버에 보관함 기능이 아직 없습니다.' : e.message); });
    return () => { live = false; };
  }, [n]);
  const restore = (x: ArchivedRobot) => {
    setBusy(true); setMsg(null);
    api.restoreRobot(x.id, c.cancel).then(
      () => { setMsg({ text: x.simulation || x.demo ? `«${x.name}» 로봇을 되살렸습니다.` : `«${x.name}» 로봇을 되살렸습니다. 연결 코드로 다시 붙여야 명령을 보낼 수 있습니다.`, ok: true }); c.refresh?.(); },
      (e: ApiFail) => { if (e.code !== 'CANCELED') setMsg({ text: `되살리지 못했습니다. ${restoreFail(e)}` }); })
      .finally(() => { setBusy(false); setN((k) => k + 1); });
  };
  return <section className="lv-card" aria-label="보관한 로봇" data-robot-archive>
    <h2>보관한 로봇</h2>
    <p className="lv-note">로봇 설정에서 「로봇 삭제」 한 로봇이 여기 남습니다. 기록은 그대로이고, 되살리면 로봇 목록에 다시 나옵니다.</p>
    <Note m={msg} />
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }} aria-label="보관한 로봇 목록">{(items ?? []).map((x) =>
      <li key={x.id} className="fh-row" style={{ padding: '8px 10px', border: '1px solid var(--line, rgba(127,127,127,.25))', borderRadius: 8 }} data-archived={x.id}>
        <span className="lbl">{kindOf(x)}</span>
        <b style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{x.name}</b>
        {x.robot_serial && <span className="lbl">{x.robot_serial}</span>}
        <span className="lbl fh-grow">{x.owner ? `담당 ${x.owner.display_name}` : '담당 없음'}{' · '}{when(x.archived_at)}</span>
        <button type="button" className="btn" disabled={busy} onClick={() => restore(x)}>되살리기</button>
      </li>)}</ul>
    {items && !items.length && !err && <p className="lv-note" data-empty>보관한 로봇이 없습니다.</p>}
    {err && <div className="fh-row"><p className="fh-msg" role="alert">보관한 로봇을 받지 못했습니다. {err}</p><button type="button" className="btn" onClick={() => setN((k) => k + 1)}>다시 시도</button></div>}
    {!items && !err && <p className="lv-note" role="status">보관한 로봇을 불러오는 중…</p>}
  </section>;
}
