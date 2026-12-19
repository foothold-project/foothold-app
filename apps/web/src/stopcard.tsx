// 정지 알림 카드(W59 · 팀장 12:01 「알림 자리로 둘 거면 이상하게 줄 바꾸지 말고 예쁘게 레이아웃」).
// 아이콘 + 제목 한 줄 + 설명(모두 span · 띠 span · 안내 p 안에도 놓임). 줄은 뜻 마디(문장 · 마디 묶음) 사이에서만 바뀐다: 마디는 inline-block nowrap, 문장은 한 줄씩.
// 문장 사이 공백 한 칸(섬 안은 문장이 inline 이라 「않습니다.멈출」 로 붙어 보였음 · 조정 12/03 16:36). 글은 rt GATE_STOP_TEXT · 폰 · 머리 띠 정지 줄과 같은 글을 마디로 나눈 것(시험이 이어 붙인 글 = 원래 글인지 본다).
import { Fragment, type HTMLAttributes } from 'react';
import './stopcard.css';

export { GATE_STOP_PARTS, GATE_STOP_TITLE, UNSURE_STOP_PARTS, UNSURE_STOP_TEXT, UNSURE_STOP_TITLE, joinParts, unsureStopLine, type Parts } from './stopcopy';
import { UNSURE_STOP_PARTS, UNSURE_STOP_TEXT, UNSURE_STOP_TITLE, type Parts } from './stopcopy';

type Tone = 'warn' | 'bad';
export function StopCard({ title, parts, tone = 'warn', name, ...rest }: { title: string; parts: Parts; tone?: Tone; name?: string } & HTMLAttributes<HTMLSpanElement>) {
  return <span role="status" {...rest} className={`stopcard${rest.className ? ` ${rest.className}` : ''}`} data-stop-card data-tone={tone}>
    <svg className="stopcard-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h8l6 6v8l-6 6H8l-6-6V8z" /><path d="M12 7v6" /><path d="M12 16.5v.5" /></svg>
    <span className="stopcard-b">
      <b className="stopcard-t" data-stop-card-title>{name && <><span translate="no">{name}</span>{' '}</>}{title}</b>
      <span className="stopcard-d" data-stop-card-text>{parts.map((s, i) => <Fragment key={i}>{i > 0 && ' '}<span className="stopcard-s">{s.map((seg, j) => <Fragment key={j}>{j > 0 && ' '}<span className="stopcard-seg">{seg}</span></Fragment>)}</span></Fragment>)}</span>
    </span>
  </span>;
}

/** 정지 띠 · 시뮬 정지 줄: 「잠겼지만 멈춤 확인 안 됨」 줄이면 카드, 아니면 글 그대로. 글은 children(알림 칸 textOf 가 같은 글로 묶음 · 알림 sig) */
export function StopNote({ children: text }: { children: string }) {
  const m = text.startsWith('▲ ') && text.endsWith(` ${UNSURE_STOP_TITLE} · ${UNSURE_STOP_TEXT}`) ? text.slice(2, -(UNSURE_STOP_TITLE.length + UNSURE_STOP_TEXT.length + 3)) : null;
  return m == null ? <>{text}</> : <StopCard title={UNSURE_STOP_TITLE} parts={UNSURE_STOP_PARTS} name={m.trim() || undefined} role={undefined} />;
}
