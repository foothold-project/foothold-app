// 폰 기록 타일의 클립 칸 · 재현 재생기(U8-08 · U8-09, 05 §8.1 계약 EventClip · JointLogReplay) · PC 기록(historyu8)이 같이 쓰는 까닭 문장.
// 「지금 장면 저장」(RecordMark) 창은 PC 시안 u8_8(historyu8.tsx).
// event.data.clip 은 «클립을 원했나» 참 · 거짓일 뿐이다. 영상 주소 · 상태는 records.clips 의 EventClip 으로만 받는다.
// 시뮬 이력은 저장된 영상과 관절 프레임을 받는다. 응답이 501이면 까닭을 보인다.
import { useEffect, useRef, useState } from 'react';
import type { Event as Ev, EventClip, JointLogReplay } from '../../../contracts/ts';
import { ApiFail, records } from '../api';
import './records.css';

/** 까닭 코드 → 문장. 서버 501 문장(records.py)과 같은 말 */
/** 보관 기간이 지나 서버가 지운 클립(서버 단위 6 df5f78ed: GET 클립 · 영상 410 CLIP_EXPIRED, 목록은 FAILED · reason CLIP_EXPIRED) */
export const CLIP_EXPIRED = '보관 기간이 지나 삭제된 클립입니다.';
const REASON: Record<string, string> = { CLIP_PIPELINE_NOT_BUILT: '사건 영상 만들기는 아직 서버에 없습니다.', JOINT_LOG_NOT_BUILT: '관절 기록 재생은 아직 서버에 없습니다.' };
export const reason = (c: Pick<EventClip, 'status' | 'reason'>) =>
  c.reason === 'CLIP_EXPIRED' ? CLIP_EXPIRED
  : c.status === 'PENDING' ? '서버가 클립을 만드는 중입니다.'
    : c.status === 'FAILED' ? `클립을 만들지 못했습니다.${c.reason && REASON[c.reason] ? ` ${REASON[c.reason]}` : ''}`
      : c.reason && REASON[c.reason] ? REASON[c.reason] : '클립이 아직 없습니다.';
/** <video> 가 못 불러올 때(error) 같은 영상 주소의 실제 답을 1 바이트만 받아 본다(GET Range bytes=0-0).
 *  서버 df5f78ed 는 만료된 영상이면 파일을 열기 전에 410 CLIP_EXPIRED 봉투로 답한다(HEAD 는 GET 경로에 없음). 410 CLIP_EXPIRED 만 true, 다른 상태 · 망 오류는 false(예전처럼) */
export async function mediaExpired(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'same-origin', cache: 'no-store' });
    if (r.status !== 410) { void r.body?.cancel().catch(() => {}); return false; }
    const b = await r.json().catch(() => null) as { error?: { code?: unknown } } | null;
    return b?.error?.code === 'CLIP_EXPIRED';
  } catch { return false; }
}
/** 영상이 만료로 지워져 MP4 도 내려받을 수 없을 때 다운로드 단추 옆 까닭 */
export const DOWNLOAD_EXPIRED = 'MP4 도 내려받을 수 없습니다.';
export const fail = (e: unknown) => (e instanceof ApiFail ? (e.code === 'CLIP_EXPIRED' ? CLIP_EXPIRED : e.message) : '서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.');

/** 사건 영상 표지: 시뮬 이력은 data.joint_log.video, 서버가 실시간 사건에서 남긴 클립(단위 5 12/03 incident_capture)은 data.retained_video */
export const videoOf = (e: Ev) => {
  const log = e.data?.joint_log, kept = e.data?.retained_video;
  if (log && typeof log === 'object' && 'video' in log && log.video) return log.video;
  return kept && typeof kept === 'object' ? kept : null;
};
/** 재생 가능한 클립(서버 has_clip 과 같은 표지 · bundle5g events_api): data.joint_log.video.id 또는 data.retained_video.id 가 있음. data.clip 참은 «남겨 달라» 는 요청일 뿐 */
export const playable = (e: Ev) => { const v = videoOf(e); return !!v && typeof v === 'object' && 'id' in v && typeof v.id === 'string' && v.id !== ''; };
/** 클립 칸을 여는 사건: 클립을 요청했거나(data.clip 참) 영상이 있음(시뮬 이력은 clip 표지 없이 영상만 올 수 있다). PC 기록(historyu8) · 기록 표(records) · 폰 기록(phonehistory) 이 이 한 함수를 부른다 */
export const clipEvent = (e: Ev) => e.data?.clip === true || playable(e);
type Got<T> = { ok: T } | { why: string } | null;
/** 표 «내용» 칸의 클립 자리. 클립 사건(clipEvent: data.clip 참 또는 영상 id)만 단추, 누를 때 클립 목록 · 관절 기록을 받는다(줄마다 미리 부르지 않음) */
export function Clip({ e, cancel }: { e: Ev; cancel?: AbortSignal }) {
  const [open, setOpen] = useState(false), [clip, setClip] = useState<Got<EventClip | undefined>>(null), [joint, setJoint] = useState<Got<JointLogReplay>>(null);
  const robot = e.robot_id;
  // false = 영상 없이 남긴 사건(정보 · 클립 안 고름) → «기록만». 값이 없거나 참 · 거짓이 아니면 클립 칸 없음(계약 밖 모양을 영상으로 보지 않음)
  if (!clipEvent(e)) return e.data?.clip === false ? <span className="lbl rc-none">기록만</span> : null;
  if (!robot) return null;
  const load = () => {
    setOpen(true); setClip(null); setJoint(null);
    records.clips(robot, cancel, e.data?.sim_history || playable(e) ? e.id : undefined).then((r) => setClip({ ok: r.items.find((x) => x.event_id === e.id) }), (x) => setClip({ why: fail(x) }));
    records.jointLog(robot, e.id, cancel).then((r) => setJoint({ ok: r }), (x) => setJoint({ why: fail(x) }));
  };
  const again = (id: string) => records.clip(robot, id, cancel).then((r) => setClip({ ok: r }), (x) => setClip({ why: fail(x) }));
  const got = clip && 'ok' in clip ? clip.ok : undefined;
  return <div className="rc-clipbox">
    <button type="button" className="btn" data-clip aria-expanded={open} onClick={() => (open ? setOpen(false) : load())}>{open ? '클립 닫기' : '클립 · 재현'}</button>
    {open && <>
      {!clip ? <p className="lv-note" role="status">클립을 확인하는 중…</p>
        : 'why' in clip ? <p className="fh-why" data-clip-why>영상을 볼 수 없습니다. {clip.why}</p>
          : got?.status === 'READY' && got.url ? <Player clip={got} at={e.at} />
            : <p className="fh-why" data-clip-why>{got ? reason(got) : '이 사건의 클립이 아직 없습니다.'}
              {got?.status === 'PENDING' && got.clip_id && <> <button type="button" className="btn" onClick={() => again(got.clip_id!)}>다시 확인</button></>}</p>}
      {!joint ? null : 'why' in joint ? <p className="fh-why" data-joint-why>관절 재현을 볼 수 없습니다. {joint.why}</p>
        : <p className="lv-note" data-joint>받은 관절 기록: 관절 {joint.ok.joint_names.length} 개 · {joint.ok.frames.length} 프레임 · {joint.ok.rate_hz} Hz</p>}
    </>}
  </div>;
}

const SPEEDS = [0.25, 0.5, 1, 2];
/** READY 클립 재생: 배속 · 반복은 웹이 한다(05 §8.1). 시각 막대는 사건(0 초) 기준 */
function Player({ clip, at }: { clip: EventClip; at: string }) {
  const v = useRef<HTMLVideoElement>(null), [rate, setRate] = useState(1), [loop, setLoop] = useState(false), [gone, setGone] = useState(false);
  useEffect(() => { if (v.current) { v.current.playbackRate = rate; v.current.loop = loop; } }, [rate, loop]);
  const sec = (iso: string) => Math.round((Date.parse(iso) - Date.parse(at)) / 1000);
  const before = sec(clip.start_at), after = clip.end_at ? sec(clip.end_at) : null;
  return <div className="rc-player">
    {gone ? <p className="fh-why" data-clip-why data-media-expired>{CLIP_EXPIRED}</p>
      : <video ref={v} src={clip.url!} controls preload="metadata" playsInline onError={() => { void mediaExpired(clip.url!).then(setGone); }} />}
    <div className="rc-bar" role="group" aria-label="사건 기준 시각">
      <span data-tick>{before} 초</span><span data-tick className="rc-zero">0 초 사건</span><span data-tick>{after === null ? '일어설 때까지' : `+${after} 초`}</span></div>
    <div className="fh-row">
      <span className="fh-row" role="group" aria-label="재생 속도">{SPEEDS.map((s) => <button key={s} type="button" className="btn" aria-pressed={rate === s} onClick={() => setRate(s)}>{s}배</button>)}</span>
      <button type="button" className="btn" aria-pressed={loop} onClick={() => setLoop(!loop)}>반복</button></div>
  </div>;
}
