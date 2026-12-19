// 지도 탭 버전 기록 = 시안 u7_9_history. 시안 body 틀(왼쪽 버전 줄 · 머리 · 비교 그림 칸 · 아래 「바뀐 것」)을 그대로 두고 값은 서버 판 목록 · 판 비교(/map-versions/{id}/diff)만.
// 비교 그림은 기록 비교(mapdiff DiffPic)와 같은 것: 두 판 그림을 같은 지도 좌표로 겹치고 차이를 색으로. 되돌리기는 층 화면의 「이 기록으로 되돌리기」 확인(이유 칸)으로.
import { useLang } from '../../lang';
import { mapName, mapText } from './map-names';
import { startTransition, useEffect, useState, type ReactNode } from 'react';
import type { MapDiff, MapVersion } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { CH, DiffDetail, diffFail, isDiff, says, twoOf, type Img } from '../mapdiff';
import { shape, stateOf, type Place } from '../maps';
import { pointsText } from './pick';
import { renderList, renderUrl, type Render } from './renders';
import '../../proto/ui.pv.css';
import '../../proto/pc.pv.css';
import '../../proto/light.pv.css';
import './u7.css';

/** 점 수 글: 두 판 다 있으면 같을 때 「N 점」, 다를 때 「N → M 점」 · 한쪽이라도 없으면 '' (첫 저장은 뒤 판만) */
const ptsOf = (a: MapVersion | null, b: MapVersion) => { const pb = pointsText(b), pa = a ? pointsText(a) : '';
  if (!pb || (a && !pa)) return ''; return !a || pa === pb ? pb : `${pa.replace(/ 점$/, '')} → ${pb}`; };
const md = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const SAME = 'var(--u7-same)';   // 시안 「같음」 회색 · 밝은 판은 u7.css 에서 바꿈
const GONE = '이 기록을 찾을 수 없습니다. 지워졌을 수 있어 새로 불러오세요.';
const CLOUD_REASON = '점 지도 파일에서 지도·시뮬 지형 자동 생성';
const light = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';

/** list = 같은 층 판 목록(최신이 위), now = 지금 승인 판. restore = 그 판으로 되돌리기 확인 열기(한때 승인된 판만 · 실기 현장만). back = 지도 탭 처음(고르기 · B1 확정 「버전 기록 뒤로 = 지도 탭 처음」) */
/** form = 되돌리기 확인(바꾼 이유 칸 · Rollback). 열려 있으면 「vN 로 되돌리기」 자리에 그린다(떠 있는 창 없음) */
export function History({ p, list, now, names, real, cancel, back, restore, gone, form }: {
  p: Place; list: MapVersion[]; now: MapVersion; names: (id: string) => string | undefined; real: boolean; cancel?: AbortSignal;
  back: () => void; restore: (v: MapVersion) => void; gone: () => void; form?: ReactNode;
}) {
  // 고른 두 판: b = 뒤(번호 큰 쪽), a = 앞(없으면 빈 지도). 처음 = 지금 판과 그 기준 판
  // 기준 판이 목록에 없으면 바로 앞 번호 판(시안 「v2 와 v3 비교」) · 앞 판도 없을 때만 빈 지도(w93 u7_9: v0 이 있는데 빈 지도와 비교하던 것)
  const [pair, setPair] = useState<[string | null, string]>(() => {
    const prev = list.filter((x) => x.number < now.number).sort((m, n) => n.number - m.number)[0];
    return [now.base_version_id && list.some((x) => x.id === now.base_version_id) ? now.base_version_id : prev?.id ?? null, now.id];
  });
  const byId = (id: string | null) => (id ? list.find((x) => x.id === id) ?? null : null);
  const a = byId(pair[0]), b = byId(pair[1]) ?? now;
  const pick = (x: MapVersion) => {
    if (x.id === b.id || x.id === a?.id) return;
    const two = [x, b].sort((m, n) => n.number - m.number);   // 새로 고른 줄 + 뒤 판 = 비교 둘
    setPair([two[1].id, two[0].id]);
  };
  // 컬러 탑뷰(지도 탭 층 줄과 같은 렌더 목록) · 두 판 각각
  // 되돌린 판(ROLLBACK)은 새 id 라 렌더 목록에 없다 → 같은 그림(image_sha256)인 판의 렌더를 이어 씀(그림이 같으면 탑뷰도 같음)
  const [renders, setRenders] = useState<Record<string, Render>>({});
  useEffect(() => { let live = true; void renderList().then((m) => { if (live) setRenders(m); }); return () => { live = false; }; }, []);
  const topOf = (x: MapVersion | null) => x && [x, ...list.filter((y) => y.id !== x.id && y.image_sha256 === x.image_sha256)].map((y) => renders[y.id]?.top).find(Boolean);
  const tops: Record<string, string | undefined> = {};
  for (const x of [a, b]) { const t = topOf(x); if (x && t) tops[x.id] = renderUrl(t); }
  const [d, setD] = useState<MapDiff | null>(null), [err, setErr] = useState(''), [n, setN] = useState(0);
  // 차이 목록(시안 밖): 단추는 아래 「바뀐 것」 줄 끝, 펼치면 지도 칸 오른쪽 세로 칸 · 처음과 비교를 바꿀 때는 접힘
  const [diffList, setDiffList] = useState(false), [img, setImg] = useState<Img>('both');
  useEffect(() => {
    let live = true;
    setD(null); setErr(''); setDiffList(false); setImg('both');
    api.diff(b.id, a?.id ?? null, cancel).then(shape(isDiff)).then((x) => { if (live) startTransition(() => setD(x)); }, (e: ApiFail) => {
      if (!live || e.code === 'CANCELED') return;
      setErr(e.status === 404 ? GONE : diffFail(e));   // 404 = 판이 지워짐 · 「다시 시도」 가 목록을 다시 받는다(저절로 되풀이하지 않음)
    });
    return () => { live = false; };
  }, [a?.id, b.id, n]);
  const vn = (x: Pick<MapVersion, 'id' | 'number'>) => `v${x.number}`;
  const ch = d?.changes ?? [];
  const can = real && !!a && a.status === 'SUPERSEDED';   // 한때 승인된 판만 되돌림(서버 ROLLBACK_NOT_APPROVED)
  const cell = (k: string, color: string, title: string, sub: string) => <div key={k} className="row" style={{ flex: '1', gap: '14px', padding: '0 22px', borderRight: '1px solid var(--line)' }} data-u7-change={k}>
    <i className="sw2" style={{ width: '14px', height: '14px', background: color }} /><div style={{ minWidth: '0' }}><b className="u7-clamp" style={{ fontSize: '15px' }} title={title}>{title}</b>
      <div className="mu2 u7-clamp" style={{ fontSize: '12.5px', marginTop: '4px', fontWeight: '600' }} title={sub}>{sub}</div></div></div>;
  const count = (c: keyof typeof CH) => ch.filter((x) => x.change === c).length;
  const lang = useLang();
  return <div className={`proto${light() ? ' light' : ''} u7`} aria-label="버전 기록" data-u7="u7_9_history">
    <div className="pane side"><span className="ttl">버전 기록</span><p className="mu2" style={{ fontSize: '12.5px', margin: '8px 4px 14px' }}>두 버전을 골라 비교합니다.</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} aria-label="저장 기록 목록" data-u7-scroll>{list.map((x) => {
        const on = x.id === a?.id || x.id === b.id, who = names(x.created_by);
        const reason = x.reason === CLOUD_REASON && lang === 'en' ? 'Map and simulation terrain generated from a point cloud' : mapText(x.reason, lang);
        return <div key={x.id} className={`frow${on ? ' on' : ''}`} style={{ padding: '14px' }} role="button" tabIndex={0} aria-pressed={on} data-save={x.id} onClick={() => pick(x)}>
          <span className={`tag${x.id === now.id ? ' m' : ''}`} style={{ height: '28px', fontSize: '13px' }}>{vn(x)}</span>
          <div style={{ flex: '1', minWidth: '0' }}><b className="u7-clamp" style={{ fontSize: '14.5px' }} title={reason} translate="no">{reason}</b><div className="meta"><span>{md(x.created_at)}</span>{who && <span translate="no">{who}</span>}{x.id !== now.id && <span data-u7-state>{stateOf(x, now.id).text}</span>}</div></div>
          {x.id === now.id && <span className="mu2" style={{ fontSize: '12px' }}>현재 버전</span>}</div>;
      })}</div>
      {form ? <div style={{ position: 'absolute', left: '20px', right: '20px', bottom: '20px', fontSize: '13px' }} data-u7-restore-form>{form}</div>
        : can && <div className="btns" style={{ position: 'absolute', left: '20px', right: '20px', bottom: '20px', height: '48px', fontSize: '14px' }} role="button" tabIndex={0} data-u7-restore onClick={() => restore(a!)}>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '17px', height: '17px' }}><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" /></svg>{vn(a!)} 로 되돌리기</div>}
    </div>
    <div className="head"><span className="g dk" style={{ position: 'relative', width: '44px', height: '44px', borderRadius: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center' }} role="button" tabIndex={0} aria-label="지도로" data-u7-back onClick={back}>
      <svg className="ic" viewBox="0 0 24 24" style={{ width: '20px', height: '20px' }}><path d="m15 18-6-6 6-6" /></svg></span>
      <span className="ttl" style={{ fontSize: '26px' }}>{mapName(p.building.name, lang)} · {mapName(p.floor.name, lang)}</span>
      <span className="mu2" style={{ fontSize: '14px', fontWeight: '600' }} data-u7-pair>{a ? `${vn(a)} 와 ${vn(b)} 비교` : `빈 지도와 ${vn(b)} 비교`}</span>
      <div className="row" style={{ marginLeft: 'auto', gap: '16px', fontSize: '13px', fontWeight: '600' }}>
        {/* 시안 u7_9 범례 = 이 비교에 있는 것만 (늘 넷이던 것 · 12/07). 비교 전 · 차이 0 이면 같음만 */}
        {([['added', '추가됨'], ['removed', '지워짐'], ['changed', '바뀜']] as const).filter(([k]) => d?.changes.some((c) => c.change === k)).map(([k, t]) => <span key={k} className="row" style={{ gap: '6px' }}><i className="sw2" style={{ background: CH[k].color }} />{t}</span>)}
        <span className="row" style={{ gap: '6px' }}><i className="sw2" style={{ background: SAME }} />같음</span></div>
      {/* 그림 고르기 = 다른 지도 화면 「2D 보기 · 3D 보기」 와 같은 자리 · 같은 모양(seg2 · 머리줄 오른쪽 끝). 두 판 그림이 다를 때만 */}
      {d && a && twoOf(d) && <div className="seg2" role="group" aria-label="지도 그림" data-img-seg>
        {([['both', '겹쳐 보기'], ['before', `${vn(a)} 그림`], ['after', `${vn(b)} 그림`]] as [Img, string][]).map(([m, t]) =>
          <button key={m} type="button" className={img === m ? 'on' : ''} aria-pressed={img === m} data-img-pick={m} onClick={() => setImg(m)}>{t}</button>)}</div>}</div>
    {/* 지도 칸은 아래 「바뀐 것」 칸 위까지(시안 1920x1080 에서 높이 740 그대로) · 화면이 더 길면 지도가 늘고 「바뀐 것」 은 시안 높이 132 그대로(1440x900 에서 아래 칸이 커지던 것) */}
    <div className="pane" style={{ left: '348px', top: '160px', right: '24px', bottom: '180px', overflow: 'hidden', padding: '0' }} aria-label="기록 비교">
      <div className="u7-pic">{d ? <DiffDetail key={`${d.version.id}:${d.against?.id ?? ''}`} d={d} name={vn} u7 list={diffList} img={img} full={(id) => list.find((x) => x.id === id)} tops={tops} />
        : <p className="mu2" role={err ? 'alert' : 'status'} style={{ padding: '80px 24px', textAlign: 'center' }}>{err || '두 기록을 비교하는 중'}
          {err && <> · <span role="button" tabIndex={0} style={{ textDecoration: 'underline' }} onClick={() => (err === GONE ? gone() : setN(n + 1))}>다시 시도</span></>}</p>}</div>
      <div className="g dk tl" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '700' }}>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }}><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" /><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" /></svg>
        {!a ? `${vn(b)} · 첫 저장` : !d || !twoOf(d) || img === 'both' ? `${vn(b)} 위에 ${vn(a)} 를 겹쳐 봄` : `${vn(img === 'before' ? a : b)} 그림만 봄`}</div>
    </div>
    <div className="pane" style={{ left: '348px', height: '132px', right: '24px', bottom: '24px', display: 'flex', alignItems: 'center', padding: '0 4px' }} aria-label="바뀐 것">
      <span className="ttl" style={{ fontSize: '17px', padding: '0 22px', whiteSpace: 'nowrap' }}>바뀐 것</span>
      {d && <>
        {ch.length ? ch.slice(0, 2).map((c, i) => cell(`c${i}`, CH[c.change].color, says(c), i === 1 && ch.length > 2 ? `그 밖 ${ch.length - 2} 개 · 지도 위 색으로` : `추가 ${count('added')} · 지워짐 ${count('removed')} · 바뀜 ${count('changed')}`))
          : [cell('none', SAME, '구역 · 지점 · 연결점 · 선', '바뀌지 않음')]}
        {/* 시안 셋째 칸 「점 지도 · 바뀌지 않음 · 2,140 만 점」: 그림 바뀜(image_changed) + 두 판의 점 수(point_count · 둘 다 있을 때만) */}
        {cell('img', d.image_changed ? CH.changed.color : SAME, '점 지도', [d.image_changed ? '바뀜 · 두 그림을 겹쳐 봄' : '바뀌지 않음', ptsOf(a, b)].filter(Boolean).join(' · '))}
        {ch.length > 0 && <button type="button" className="u7-link" style={{ flex: 'none', padding: '0 22px', fontSize: '13px', fontWeight: 700 }} aria-expanded={diffList} data-diff-list-toggle data-off-proto onClick={() => setDiffList(!diffList)}>{diffList ? '목록 닫기' : `차이 목록 보기 (${ch.length})`}</button>}
      </>}
    </div>
  </div>;
}
