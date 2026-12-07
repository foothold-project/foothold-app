import { useEffect, useReducer, useState } from 'react';
import { api } from '../api';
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

/** 로봇 마이크 깨움 듣기 켜고 끄기 (팀장 12/07 13:07): 발표 중엔 앱 말하기 단추를 쓰고 「헤이 <이름>」 은 음성 시연에서만 켠다.
 *  서버가 로봇별로 들고 (기본 꺼짐) 에이전트에 내려 준다. 꺼져도 로봇 마이크 「정지」 · 「멈춰」 와 앱 STOP 은 늘 먹는다.
 *  조종 화면 말하기 단추 위에 늘 보인다 (팀장 12/07 13:51). 시뮬 · 연결 안 된 로봇은 숨기지 않고 밝은 회색 (누를 수 없음 ·
 *  2D · 3D 단추 비활성과 같은 #DCE0DE 바탕 · #5E6662 글, u4.css .micsw). 누르면 까닭 한 줄 (why). 3 초마다 다시 읽어 연결 바뀜을 따라간다 */
export const WAKE_SIM = '시뮬 로봇에는 로봇 마이크가 없습니다', WAKE_OFFLINE = '실기 로봇이 연결돼 있을 때만 바꿀 수 있습니다';
type Wake = { enabled: boolean; available?: boolean };
/** 로봇별 깨움 상태 하나. 조종 화면 · 음성 명령 창의 스위치가 같은 값을 본다 (Codex 12/07 68b9: 창에서 켜고 닫으면 바깥 스위치가
 *  다음 조회까지 꺼짐으로 남음). 켬 · 끔을 보낸 뒤 시작된 조회의 옛 값은 버린다 (wrote). */
const wakes = new Map<string, Wake | null>(), wrote = new Map<string, number>(), wakeSubs = new Set<() => void>();
function setWake(robot: string, v: Wake | null) { wakes.set(robot, v); wakeSubs.forEach((f) => f()); }

export function RobotWakeSwitch({ robot, sim, why }: { robot: string; sim: boolean; why?: (text: string) => void }) {
  const [, bump] = useReducer((x: number) => x + 1, 0), [busy, setBusy] = useState(false);
  useEffect(() => { wakeSubs.add(bump); return () => { wakeSubs.delete(bump); }; }, []);
  useEffect(() => {
    if (sim) return undefined;
    const ctl = new AbortController();
    const read = () => {
      const at = wrote.get(robot) ?? 0;
      api.robotWake(robot, ctl.signal).then((v) => { if ((wrote.get(robot) ?? 0) === at) setWake(robot, v); },
        () => { if (!ctl.signal.aborted && (wrote.get(robot) ?? 0) === at) setWake(robot, null); });
    };
    read();
    const t = window.setInterval(read, 3000);
    return () => { ctl.abort(); clearInterval(t); };
  }, [robot, sim]);
  const w = sim ? null : wakes.get(robot) ?? null;
  const can = !sim && !!w?.available, on = !sim && !!w?.enabled, reason = sim ? WAKE_SIM : can ? undefined : WAKE_OFFLINE;
  const flip = () => {
    if (!can) { if (reason) why?.(reason); return; }
    if (busy) return;
    setBusy(true);
    wrote.set(robot, (wrote.get(robot) ?? 0) + 1);
    api.setRobotWake(robot, !on).then((v) => { wrote.set(robot, (wrote.get(robot) ?? 0) + 1); setWake(robot, v); }, () => undefined).finally(() => setBusy(false));
  };
  return <div className="g dk btn micsw" role="switch" tabIndex={0} aria-checked={on} aria-disabled={!can || undefined} aria-busy={busy || undefined}
    aria-label="로봇 마이크 「헤이 풋홀드」 듣기" data-robot-wake={on ? 'on' : 'off'} title={reason}
    onClick={flip} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); flip(); } }}>
    <span>{guide.wake.ko}</span><i className={`sw${on ? ' on' : ''}`} aria-hidden="true" /></div>;
}

/** 음성 명령 보기 창: 앱의 다른 창(혼잡 시간 추가 · 걷기 모드 바꾸기)과 같은 꼴(가림막 + 밝은 유리 .g.modal · 아래 .mbtn).
 *  설정 > 조작(가림막 .scrim)과 로봇 탭 말하기 옆(가림막 .veil · FIX-LIST 9 · R101)이 같은 창을 쓴다. 닫기 = 단추 · Esc · 가림막 */
export function VoiceModal({ close, veil = 'scrim', robot }: { close: () => void; veil?: 'scrim' | 'veil'; robot?: { id: string; sim: boolean } }) {
  return <>
    <div className={`${veil} u9-voice-scrim`} onClick={close} />
    <div className="g modal u9-voice-modal" style={{ width: '1840px' }} role="dialog" aria-modal="true" aria-label="음성 명령"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }} data-u9-voice-modal>
      {/* 창이 조종 화면 스위치를 가리므로 창 머리 줄에도 같은 스위치 (Codex 0dd5 막음 4) */}
      <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">음성 명령</span>
        {robot && <RobotWakeSwitch robot={robot.id} sim={robot.sim} />}</div>
      <div style={{ marginTop: '10px' }}><VoiceGuide /></div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
        <button type="button" className="mbtn sec" style={{ width: 'calc(50% - 5px)' }} autoFocus data-close-voice-guide onClick={close}>닫기</button></div>
    </div>
  </>;
}
