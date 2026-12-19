// 로봇 종류 아이콘 셋(팀장 11-29 05:24 · 05:31 D3): 실기 = 기체 옆모습(몸통 · 앞 센서 · 뒤로 꺾인 무릎 다리 둘), 시뮬 = 같은 기체 + 격자 바닥, 데모 = 같은 기체 + 재생 표시.
// 옛 «4 족 강아지» 그림을 대신한다. 셋 다 viewBox 24 · 같은 선 굵기(.ic) · 같은 크기로 그린다(직접 그린 SVG, ui/public/brand 는 건드리지 않음)
export type Kind = 'real' | 'sim' | 'demo';
const body = (y: number) => <><rect x="3" y={y} width="14.5" height="5.2" rx="2" /><path d={`M17.5 ${y + 1}h2.3a1.2 1.2 0 0 1 1.2 1.2v1.6h-3.5`} /></>;
const LEGS = <><path d="M15.5 11.7l2 3.6-2 3.9" /><path d="M6.5 11.7l2 3.6-2 3.9" /></>;
export const KIND_PATH: Record<Kind, JSX.Element> = {
  real: <>{body(6.5)}{LEGS}</>,
  sim: <>{body(4.5)}<path d="M15.5 9.7l1.8 3.2-1.8 3.4" /><path d="M6.5 9.7l1.8 3.2-1.8 3.4" /><path d="M2.5 18.5h19" />
    <path d="M5 21.5l1.2-3M10 21.5l.6-3M14 21.5l-.6-3M19 21.5l-1.2-3M3.5 21.5h17" strokeWidth="1.2" opacity=".8" /></>,
  demo: <>{body(6.5)}{LEGS}<circle cx="19.2" cy="4" r="3" strokeWidth="1.3" /><path d="M18.4 2.7v2.6l2.1-1.3z" fill="currentColor" strokeWidth=".8" /></>,
};
export const KindIcon = ({ kind, size = 19 }: { kind: Kind; size?: number }) =>
  <svg className="ic" viewBox="0 0 24 24" style={{ width: `${size}px`, height: `${size}px` }} data-kind={kind} aria-hidden="true">{KIND_PATH[kind]}</svg>;
