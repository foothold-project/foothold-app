import { useLang } from '../lang';
import guide from './voice-guide.json';
import './voice-guide.css';

type Phrase = { ko: string; en: string };

function PhrasePair({ ko, en }: Phrase) {
  return <span className="voice-phrases">
    <span lang="ko">{ko}</span>
    <span lang="en">{en}</span>
  </span>;
}

export function VoiceGuide() {
  const en = useLang() === 'en';
  const { wake, commands, replies } = guide;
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
    <p className="voice-draft">{en
      ? 'Draft command reference. Phrases, distances, angles and conditions are subject to field verification.'
      : '음성 명령 초안입니다. 부르는 말, 거리, 각도와 조건은 현장 검증 뒤 확정합니다.'}</p>
    <section aria-label={en ? 'Robot commands' : '로봇 명령'}>
      <h2>{en ? 'Robot commands' : '로봇 명령'}</h2>
      <div className="voice-grid voice-head" aria-hidden="true">
        {terms.map((term) => <b key={term}>{term}</b>)}
      </div>
      <ul className="voice-list">
        {commands.map((command) => <li className="voice-grid" key={command.en}>
          <PhrasePair ko={command.ko} en={command.en} />
          <dl>
            <dt>{terms[1]}</dt><dd>{en ? command.actionEn : command.action}</dd>
            <dt>{terms[2]}</dt><dd>{en ? command.wakeEn : command.wake}</dd>
            <dt>{terms[3]}</dt><dd>{en ? command.conditionEn : command.condition}</dd>
          </dl>
        </li>)}
      </ul>
    </section>
    <section aria-label={en ? 'Robot replies' : '로봇이 하는 말'}>
      <h2>{en ? 'Robot replies' : '로봇이 하는 말'}</h2>
      <ul className="voice-list">
        {replies.map((reply) => <li className="voice-reply-row" key={reply.event}>
          <b>{en ? reply.eventEn : reply.event}</b>
          <PhrasePair ko={reply.ko} en={reply.en} />
        </li>)}
      </ul>
    </section>
    <p className="voice-draft">{en ? 'Proposed language setting: replies follow the app language, and commands can be spoken in either language.'
      : '언어 제안. 로봇의 답은 앱 언어를 따르고, 명령은 두 언어 모두 알아듣습니다.'}</p>
  </div>;
}
