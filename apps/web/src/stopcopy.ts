// 정지 알림 카드 글(W59 · 팀장 12:01): 제목 · 뜻 마디. 그림은 stopcard.tsx, 글만 여기(phone.ts · drive.tsx 도 씀)
/** 문장들 · 문장마다 마디들(마디 안에서는 줄을 바꾸지 않음) */
export type Parts = readonly (readonly string[])[];
export const joinParts = (p: Parts) => p.map((s) => s.join(' ')).join(' ');

/** 관문 닫힘: 앱 정지가 로봇에 닿지 않음(rt GATE_STOP_TEXT · fleet FIELD_GATE_CLOSED 와 같은 글) */
export const GATE_STOP_TITLE = '정지 잠김';
export const GATE_STOP_PARTS: Parts = [['현장 승인이 꺼져 있어', '앱 정지가 로봇에 닿지 않습니다.'], ['멈출 때는 리모컨을 쓰세요.']];
/** 잠겼지만 멈춤 출력 보고 없음: 현장 승인이 꺼졌을 «수도» 있음(drive · phone 정지 줄 · 뜻이 달라 제목도 다름) */
export const UNSURE_STOP_TITLE = '멈춤 확인 안 됨';
export const UNSURE_STOP_PARTS: Parts = [['정지는 잠겼지만', '로봇이 멈춤 출력을 알리지 않았습니다.'], ['현장 승인이 꺼져 있을 수 있으니', '리모컨이나 현장에서 멈추세요.']];
export const UNSURE_STOP_TEXT = joinParts(UNSURE_STOP_PARTS);
/** 정지 띠 한 줄 꼴(▲ 이름 제목 · 설명) · 띠 쪽은 이 글을 카드로 다시 그린다 */
export const unsureStopLine = (name?: string) => `▲ ${name ? `${name} ` : ''}${UNSURE_STOP_TITLE} · ${UNSURE_STOP_TEXT}`;
/** 정지 잠금 한 줄(mai 12/01 01:39 · W123): 자세 · 동작 LATCHED 거절 · 목표점 LATCHED · 섬 잠금 줄이 같이 쓰는 글 하나. 풀 길은 「조종 시작」 하나 */
export const LATCH_LINE = '정지 잠금 · 조종 시작으로 풀기';
/** 정지 잠금 머리말(W181) · 섬에 「조종 시작」 단추가 바로 옆에 있으면 이 말만(단추와 같은 말을 되풀이하지 않음) */
export const LATCH_HEAD = '정지 잠금';
/** 「조종 시작」 으로 풀기를 보낸 뒤 서버 답(잠금 풀림)을 기다리는 동안 */
export const UNLOCK_WAIT_LINE = '푸는 중 · 로봇 확인 기다림';
/** 풀기를 보냈는데 정한 시간 안에 서버가 잠금을 풀지 않았고 거절 까닭도 없음 */
export const UNLOCK_KEPT_LINE = '풀리지 않음 · 현장에서 로봇 확인';
/** 엎드린 채 잠김 */
export const LATCH_LYING = '엎드린 뒤 다리 힘을 뺐습니다';
/** 정지 잠금 한 줄 하나(W181 · 로봇 탭 섬 · 관제 타일 · 폰 띠가 같은 함수 · 같은 서버 값).
 *  why = 서버 거절 까닭(serverdrive refusedText(state.unlock_refused)) · phase = 이 화면에서 누른 풀기의 진행(기다림 · 시간 넘김)
 *  · lying = 서버 자세 LYING · btn = 바로 옆에 「조종 시작」 단추가 있음 */
export function latchLine(o: { why?: string; phase?: 'wait' | 'kept' | null; lying?: boolean; btn?: boolean } = {}) {
  const why = o.why && o.why !== LATCH_LINE ? o.why : '';
  const tail = why || (o.phase === 'wait' ? UNLOCK_WAIT_LINE : o.phase === 'kept' ? UNLOCK_KEPT_LINE : o.lying ? LATCH_LYING : '');
  return tail ? `${LATCH_HEAD} · ${tail}` : o.btn ? LATCH_HEAD : LATCH_LINE;
}
/** 정지 잠금 알림(W184 · 서버 알림 message_code STOP_LATCHED): 제목 「{로봇} 정지 잠금」 · 본문 「{누른 사람} 정지 · 조종 시작으로 풀기」(누른 사람 모르면 풀 길만). 영어는 evmsg STOP_LATCHED */
export const latchNoteTitle = (robot: string) => `${robot} 정지 잠금`;
export const latchNoteBody = (actor?: string | null) => (actor ? `${actor} 정지 · 조종 시작으로 풀기` : '조종 시작으로 풀기');
