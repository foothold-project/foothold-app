// 「영상으로 보기」: 공개 README 의 녹화 두 편. 재생이 안 되면(파일 못 읽음 · 움직임 줄이기 설정) 설명 붙은 스틸컷으로 바꾼다.
import { useEffect, useState } from 'react';
import { CLIPS, DEMO_URL, REVIEW, SOURCE_LABEL, SOURCE_NOTE, type Clip } from './media';
import { SourceTag } from './shell';

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function VideoPage() {
  const [stillsOnly, setStillsOnly] = useState(reduced);
  return <section className="hd-page" aria-labelledby="hd-video-t">
    <div className="hd-pagehead">
      <div>
        <h1 id="hd-video-t">영상으로 보기</h1>
        <p>{REVIEW ? '채용 검토용 영상과 발표 판 앱 녹화 두 편입니다. 모두 소리가 없습니다.' : '발표 판 앱을 녹화한 두 편입니다. 합쳐 48 초이고, 소리는 없습니다.'}</p>
        <p>직접 체험: <a href={DEMO_URL} data-demo-link>{DEMO_URL}</a></p>
      </div>
      <button type="button" className="btn hd-btn" aria-pressed={stillsOnly} onClick={() => setStillsOnly((v) => !v)}>
        {stillsOnly ? '움직이는 녹화로 보기' : '스틸컷으로 보기'}
      </button>
    </div>
    {REVIEW && <article className="lv-card hd-clip" data-review>
      <header><h2>채용 검토용 영상 (80 초)</h2></header>
      <p>채용 데모 화면을 녹화한 영상입니다. 소리는 없습니다.</p>
      <video className="hd-gif" src={REVIEW.src} poster={REVIEW.poster} controls muted playsInline preload="metadata" />
      <ol className="hd-scenes">
        {REVIEW.scenes.map((s) => <li key={s.at}><span className="hd-mu">{s.at}</span> {s.text}</li>)}
      </ol>
    </article>}
    <p className="hd-note"><SourceTag kind="recording" label={SOURCE_LABEL.recording} /> {SOURCE_NOTE.recording} 실기 Go2 X 의 몸을 찍은 녹화는 공개 자료 정리 전이라 여기 넣지 않았습니다.</p>
    {CLIPS.map((c) => <ClipView key={c.id} clip={c} stillsOnly={stillsOnly} />)}
  </section>;
}

export function ClipView({ clip, stillsOnly }: { clip: Clip; stillsOnly: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [clip.gif]);
  const showStills = stillsOnly || failed;
  return <article className="lv-card hd-clip" data-clip={clip.id}>
    <header><h2>{clip.title}</h2><span className="hd-mu">{clip.seconds} 초</span></header>
    <p>{clip.summary}</p>
    {!showStills && <img className="hd-gif" src={clip.gif} alt={`${clip.title} 녹화`} onError={() => setFailed(true)} />}
    {showStills && <>
      {failed && <p className="hd-warn" role="status" data-video-failed>녹화를 불러오지 못해 같은 장면의 스틸컷을 대신 보여 드립니다.</p>}
      <ol className="hd-stills">
        {clip.stills.map((s) => <li key={s.src}>
          <img src={s.src} alt="" loading="lazy" />
          <p>{s.caption}</p>
        </li>)}
      </ol>
    </>}
  </article>;
}
