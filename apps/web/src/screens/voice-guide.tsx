import { useLang } from '../lang';
import guide from './voice-guide.json';
import './voice-guide.css';

type Phrase = { ko: string; en: string; also?: string };

export const VOICE_DIRECT = '움직이는 말은 바로 실행 · 비상 정지는 단추로';

/** also = 서버가 같은 명령으로 알아듣는 다른 말(운영 voice.py WORDS · 12/02 A4 검증 뒤 창에 더함) */
function PhrasePair({ ko, en, also }: Phrase) {
  return <span className="voice-phrases">
    <span lang="ko">{ko}</span>
    <span lang="en">{en}</span>
    {also && <span lang="ko" className="voice-also" data-voice-also>{also}</span>}
  </span>;
}

export function VoiceGuide() {
  const en = useLang() === 'en';
  const { wake, commands, replies } = guide;
  const replyText = en ? 'The robot answers before performing an action command.' : '행동 명령을 받으면 먼저 대답하고 행동합니다.';
  const terms = en ? ['Command', 'Robot action', 'Wake phrase', 'Conditions'] : ['명령', '로봇 행동', '부르는 말', '조건'];
  return <div className="voice-guide" data-voice-guide translate="no">
    <section className="voice-wake" aria-label={en ? 'Wake phrase' : '부르는 말'}>
      <div>
        <h2>{en ? 'Wake phrase' : '부르는 말'}</h2>
        <PhrasePair ko={wake.ko} en={wake.en} />
      </div>
      <p>{en ? `The robot replies “${wake.replyEn}” and listens for ${wake.seconds} seconds.`
        : `로봇이 「${wake.replyKo}」라고 답하고 ${wake.seconds}초 동안 명령을 듣습니다.`}</p>
    </section>
    <div className="voice-body">
    <section className="voice-command-panel" aria-label={en ? 'Robot commands' : '로봇 명령'}>
      <h2>{en ? 'Robot commands' : '로봇 명령'}</h2>
      <p className="voice-draft">{en ? 'Move commands run at once · emergency stop by button' : VOICE_DIRECT}</p>
      <div className="voice-grid voice-head" aria-hidden="true">
        {terms.map((term) => <b key={term}>{term}</b>)}
      </div>
      <ul className="voice-list">
        {commands.map((command) => <li className="voice-grid" key={command.en}>
          <PhrasePair ko={command.ko} en={command.en} also={(command as { also?: string }).also} />
          <dl>
            <dt>{terms[1]}</dt><dd>{en ? command.actionEn : command.action}</dd>
            <dt>{terms[2]}</dt><dd>{en ? command.wakeEn : command.wake}</dd>
            <dt>{terms[3]}</dt><dd>{en ? command.conditionEn : command.condition}</dd>
          </dl>
        </li>)}
      </ul>
    </section>
    <section className="voice-reply-panel" aria-label={en ? 'Robot replies' : '로봇이 하는 말'}>
      <h2>{en ? 'Robot replies' : '로봇이 하는 말'}</h2>
      <p className="voice-draft">{replyText}</p>
      <ul className="voice-list">
        {replies.map((reply) => <li className="voice-reply-row" key={reply.event}>
          <b>{en ? reply.eventEn : reply.event}</b>
          <PhrasePair ko={reply.ko} en={reply.en} />
        </li>)}
      </ul>
      <p className="voice-draft">{en ? 'Distances, angles, timing and recognition in both languages are not yet tested on site.'
        : '거리 · 각도 · 대기 시간과 두 언어 인식은 현장에서 아직 시험하지 않았습니다.'}</p>
    </section>
    </div>
  </div>;
}

/** 음성 명령 보기 창: 앱의 다른 창(혼잡 시간 추가 · 걷기 모드 바꾸기)과 같은 꼴(가림막 + 밝은 유리 .g.modal · 아래 .mbtn).
 *  설정 > 조작(가림막 .scrim)과 로봇 탭 말하기 옆(가림막 .veil · FIX-LIST 9 · R101)이 같은 창을 쓴다. 닫기 = 단추 · Esc · 가림막 */
export function VoiceModal({ close, veil = 'scrim' }: { close: () => void; veil?: 'scrim' | 'veil' }) {
  return <>
    <div className={`${veil} u9-voice-scrim`} onClick={close} />
    <div className="g modal u9-voice-modal" style={{ width: '1840px' }} role="dialog" aria-modal="true" aria-label="음성 명령"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }} data-u9-voice-modal>
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">음성 명령</span></div>
      <div style={{ marginTop: '10px' }}><VoiceGuide /></div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
        <button type="button" className="mbtn sec" style={{ width: 'calc(50% - 5px)' }} autoFocus data-close-voice-guide onClick={close}>닫기</button></div>
    </div>
  </>;
}
