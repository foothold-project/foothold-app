// 지도 판 이름 · 메모 고치기(mai 12:16 · lead 「데모도 실제처럼」): 실측 현장 · 데모 현장이 같은 작은 칸 하나를 쓴다. 저장은 PATCH /map-versions/{id}/meta 한 길.
// 서버는 데모(SIM) 현장 판에 이 길만 연다(다른 저장은 409 SIM_PLACE_BY_TERRAIN). 권한은 서버 'O' = 총괄 · 운영 관리자 모두(장소 이름 바꾸기와 같아 화면에서 따로 가리지 않음).
// 입구 = 지도 탭 층 줄 「⋯」(u7_1) · 층 화면 머리 「⋯」(u7_3). Esc = 닫기. Space 는 늘 STOP 이라 여기서 받지 않는다.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { MapVersion, MapVersionMetaPatch } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { isVersion, shape } from '../mapbase';

/** 서버 상한(contracts MapVersionLabel: 1~32 글자 · 빈칸만은 안 됨 · 제어 · 서식 문자 안 됨) */
export const LABEL_MAX = 32;
/** 메모 칸 이름: 계약 MapVersionMetaPatch 에 아직 없다(미확인 · 통합 담당에 물음). 정해지면 이 한 줄과 MEMO_MAX 만 바꾼다.
 *  null 이면 메모를 보내지 않고 칸을 잠가 까닭 한 줄을 보인다(서버가 모르는 칸을 보내면 422 · extra forbid) */
export const MEMO_KEY: string | null = null;
export const MEMO_MAX = 2000;   // 미확인: 서버 칸이 정해지면 그 상한으로
export type MetaDraft = { name: string; memo: string };
/** 고친 값 → PATCH 본문(이 한 곳에서만 만든다). 이름 = label(앞뒤 빈칸 뺌) · 메모 = MEMO_KEY 가 있을 때만(빈 메모 = null 로 지움) */
export const metaBody = (d: MetaDraft): MapVersionMetaPatch & Record<string, unknown> =>
  ({ label: d.name.trim(), ...(MEMO_KEY ? { [MEMO_KEY]: d.memo.trim() || null } : {}) });
export const memoOf = (v: MapVersion) => (MEMO_KEY ? String((v as unknown as Record<string, unknown>)[MEMO_KEY] ?? '') : '');
/** 받은 판 모양을 확인해 돌려준다(어긋나면 BAD_SHAPE) */
export const saveMeta = (id: string, d: MetaDraft, cancel?: AbortSignal) => api.versionMeta(id, metaBody(d), cancel).then(shape(isVersion));

const NAME_EMPTY = '이름을 입력하세요.';
const NAME_LONG = '이름은 32 자까지 쓸 수 있습니다.';   // LABEL_MAX 와 같게(영어 사전 열쇠가 글 그대로)
const NAME_HIDDEN = '이름에 줄바꿈·탭 같은 보이지 않는 글자는 쓸 수 없습니다.';
const NAME_SERVER = '서버가 이 이름을 받지 않았습니다. 32 자 이하 보이는 글자로 넣으세요.';
const GONE = '이 지도를 찾을 수 없습니다. 지워졌을 수 있어 목록을 다시 받습니다.';
const MEMO_WAIT = '메모는 서버 칸이 정해지면 저장합니다. 지금은 이름만 저장합니다.';
/** 이름 검사(서버와 같은 규칙) · 문제 없으면 '' */
export const nameWhy = (s: string) => { const t = s.trim();
  return !t ? NAME_EMPTY : [...t].length > LABEL_MAX ? NAME_LONG : /[\p{Cc}\p{Cf}]/u.test(s) ? NAME_HIDDEN : ''; };

/** 이름 · 메모 고치기 칸. v = 고칠 판, where = 머리 아래 한 줄(건물 · 층 · vN). saved = 서버가 돌려준 판(목록을 다시 받지 않고 바로 바꿈). gone = 404 */
export function MetaSheet({ v, where, close, saved, gone, cancel }: { v: MapVersion; where: string; close: () => void; saved: (x: MapVersion) => void; gone?: () => void; cancel?: AbortSignal }) {
  const [name, setName] = useState(v.label ?? ''), [memo, setMemo] = useState(memoOf(v));
  const [nameErr, setNameErr] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const live = useRef(true), box = useRef<HTMLFormElement>(null), wait = useRef(false);
  wait.current = busy;
  useEffect(() => () => { live.current = false; }, []);
  // 칸 밖에 손이 가 있어도 Esc 면 닫는다(열린 동안만). 저장 중에는 닫지 않는다(답이 와야 목록이 바뀐다)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !wait.current) close(); };
    addEventListener('keydown', esc); return () => removeEventListener('keydown', esc);
  }, [close]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const why = nameWhy(name);
    setNameErr(why); setErr('');
    if (why) { box.current?.querySelector<HTMLInputElement>('input')?.focus(); return; }
    setBusy(true);
    try { const x = await saveMeta(v.id, { name, memo }, cancel); if (live.current) saved(x); }
    catch (error) {
      const x = error as ApiFail;
      if (x.code === 'CANCELED' || !live.current) return;
      if (x.status === 422) setNameErr(NAME_SERVER);
      else if (x.status === 404) { setErr(GONE); gone?.(); }
      else setErr(x.status === 403 && x.message ? x.message : `저장하지 못했습니다. ${x.message}`);
    } finally { if (live.current) setBusy(false); }
  };
  return <div className="u7-meta-scrim" data-meta-scrim>
    <form ref={box} className="pane u7-meta" role="dialog" aria-label="이름 · 메모 고치기" aria-busy={busy || undefined} data-meta-sheet={v.id} onSubmit={submit} noValidate>
      <header><h2 className="ttl">이름 · 메모 고치기</h2><p className="mu2" translate="no">{where}</p></header>
      <label className="fh-field u7-register-field"><span>이름</span>
        <input className="inp" value={name} maxLength={LABEL_MAX} autoFocus disabled={busy} aria-invalid={!!nameErr || undefined} aria-describedby={nameErr ? 'u7-meta-name-why' : undefined}
          onChange={(e) => { setName(e.target.value); if (nameErr) setNameErr(''); }} /></label>
      {nameErr && <p role="alert" className="u7-register-error" id="u7-meta-name-why" data-meta-name-err>{nameErr}</p>}
      <label className="fh-field u7-register-field"><span>메모</span>
        <textarea className="inp" rows={4} value={memo} maxLength={MEMO_MAX} disabled={busy || !MEMO_KEY} aria-describedby={MEMO_KEY ? undefined : 'u7-meta-memo-why'}
          onChange={(e) => setMemo(e.target.value)} /></label>
      {!MEMO_KEY && <p className="mu2 u7-meta-note" id="u7-meta-memo-why" data-meta-memo-wait>{MEMO_WAIT}</p>}
      <p className="mu2 u7-meta-note">지도 그림 · 구역은 바뀌지 않습니다. 실측 현장과 데모 현장 모두 같은 방법으로 고칩니다.</p>
      {err && <p role="alert" className="u7-register-error" data-meta-err>{err}</p>}
      <footer className="row">
        <button type="submit" className="btnp" disabled={busy} data-meta-save>{busy ? '저장 중' : '저장'}</button>
        <button type="button" className="btns" disabled={busy} onClick={close} data-meta-cancel>취소</button>
      </footer>
    </form>
  </div>;
}
