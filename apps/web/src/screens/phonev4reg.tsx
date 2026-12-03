/** 폰 흐름 4 판 로봇 등록 틀(시안 phone-flow-v4 reg1~reg4 · v4-src/screens.html regHd · steps 값 그대로).
 *  한 면: 머리줄(‹ 로봇 등록 · 단계 막대 · n / 3) · 왼쪽 내용 · 오른쪽 「순서」 네 줄. 배경 그림 위 카드 없음.
 *  내용(QR 발급 · Wi-Fi · 이름 · 완료)은 부르는 쪽(phone-offer · phonepair)이 기존 요청 · 상태 그대로 넣는다. 새 API 없음 */
import type { ReactNode } from 'react';
import { useTheme } from '../theme';
import { P4Head, P4I, P4Icon } from './phonev4';

const RAIL: [string, string][] = [['현장 Wi-Fi 넣기', 'QR 에 실을 망'], ['QR 을 로봇에 보여 주기', '로봇 얼굴 카메라'], ['로봇 확인 · 이름', '기체번호 맞추기'], ['끝', '내 로봇에 추가']];
/** 시안 steps(n): 앞 단계 = 채운 원 · 지금 = 테두리 원 · 뒤 = 흐림 */
function Rail({ at }: { at: number }) {
  return <ol className="p4-rail" aria-label="순서" data-p4-rail={at}>
    <li className="p4-lbl" aria-hidden="true">순서</li>
    {RAIL.map(([a, b], i) => <li key={a} className={i < at ? 'd' : i === at ? 'c' : undefined} aria-current={i === at ? 'step' : undefined}>
      <span className="p4-rn">{i < at ? <P4Icon s={13}>{P4I.check}</P4Icon> : i + 1}</span>
      <div><b>{a}</b><small>{b}</small></div></li>)}
  </ol>;
}

const BARS = [1, 1, 2, 3, 3];
/** at = 순서 줄 지금 자리(0 Wi-Fi · 1 QR · 2 확인 · 4 끝). 막대는 시안처럼 1 · 1 · 2 · 3 */
/** two = 승인 모바일 판(sian-1202/wifi-phone index-v4 · 팀장 12/02 14:52 확인 · 12/03 13:30 5 · 7번): 순서 줄 없이 왼쪽 · 오른쪽 두 유리 판(.p5-pane 둘을 children 으로) */
export function RegFrame({ at, back, label, pair, attrs, children, two }: { at: number; back: () => void; label: string; pair: string; attrs?: Record<string, string | undefined>; children: ReactNode; two?: boolean }) {
  const light = useTheme()[1], n = BARS[at] ?? 1;
  return <section className={`p4 p4-reg${light ? ' L' : ' D'}`} aria-label={label} data-pair={pair} {...attrs}>
    <P4Head back={back} label="닫기" title={<><h1>로봇 등록</h1>
      <span className="p4-rbars" role="img" aria-label={`3 단계 중 ${n} 단계`} data-pair-steps>{[1, 2, 3].map((i) => <i key={i} className={i <= n ? 'on' : undefined} data-on={i <= n || undefined} />)}</span>
      <span className="p4-mu p4-small b">{n} / 3</span></>} />
    {two ? <div className="p5-two" data-p5-two>{children}</div> : <div className="p4-body p4-regb"><div className="p4-regc">{children}</div><Rail at={at} /></div>}
  </section>;
}

/** 막힘 한 면(시안 pre 꼴): 왼쪽 빨간 ! · 제목 · 설명 · 단추 · 오른쪽 점검 줄. 등록 중 서버 무응답 · 폰 오프라인이 같이 쓴다 */
export function RegBlocked({ head, sub, rows, action, children }: { head: string; sub: string; rows: { key: string; name: string; state: 'ok' | 'bad' | 'wait'; note?: string }[]; action: ReactNode; children?: ReactNode }) {
  return <div className="p4-rblk">
    <div className="p4-pl">
      <span className="p4-pico bad"><P4Icon s={20}>{P4I.alert}</P4Icon></span>
      <b className="p4-ph" role="alert">{head}</b>
      <span className="p4-mu p4-pt">{sub}</span>
      {children}
      <span className="p4-grow" />
      {action}
    </div>
    <div className="p4-vl" />
    <div className="p4-pr" data-chk>
      {rows.map((r) => <div key={r.key} className={`p4-ck ${r.state === 'bad' ? 'blocked' : r.state === 'wait' ? 'none' : 'ok'}`} data-chk-row={r.key} data-state={r.state}>
        <span className="p4-ckm"><P4Icon s={12}>{r.state === 'ok' ? P4I.check : r.state === 'bad' ? P4I.x : P4I.wait}</P4Icon></span>{r.name}<span className="p4-sp" /><span className="p4-ckv">{r.note ?? ''}</span></div>)}
    </div>
  </div>;
}
