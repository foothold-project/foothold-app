// 정지 알림 카드 글(W59 · 팀장 12:01): 제목 · 뜻 마디. 그림은 stopcard.tsx, 글만 여기(phone.ts · drive.tsx 도 씀)
/** 문장들 · 문장마다 마디들(마디 안에서는 줄을 바꾸지 않음) */
export type Parts = readonly (readonly string[])[];
export const joinParts = (p: Parts) => p.map((s) => s.join(' ')).join(' ');

/** 관문 닫힘: 앱 정지가 로봇에 닿지 않음(rt stopLine · fleet FIELD_GATE_CLOSED 와 같은 글) */
export const GATE_STOP_TITLE = '정지 잠김';
/** 관문이 닫힌 까닭 묶음(서버 field_gate_reason · 팀장 12/03 15:54). 첫 마디만 까닭마다 다르고 뒤는 같다.
 *  승인 꺼짐일 때만 「현장 승인이 꺼져 있어」. 까닭을 보내지 않는 옛 에이전트 · 모르는 까닭(OTHER)은 중립 문구 */
export type GateReason = 'BODY_LINK' | 'IDENTITY' | 'APPROVAL_OFF' | 'APPROVAL_EXPIRED' | 'APPROVAL_PENDING' | 'PREFLIGHT' | 'NIC' | 'SESSION' | 'OTHER';
const GATE_HEAD: Partial<Record<GateReason, string>> = {
  BODY_LINK: '로봇 본체와 연결이 끊겨', IDENTITY: '기체 확인이 되지 않아', APPROVAL_OFF: '현장 승인이 꺼져 있어',
  APPROVAL_EXPIRED: '현장 승인이 만료되어', APPROVAL_PENDING: '현장 승인 뒤 준비 중이라', PREFLIGHT: '로봇 사전 점검이 끝나지 않아',
  NIC: '로봇 네트워크 카드가 맞지 않아', SESSION: '로봇 컴퓨터 연결이 바뀌어',
};
export const GATE_NEUTRAL_HEAD = '현장 관문이 닫혀 있어';
const GATE_TAIL = '앱 정지가 로봇에 닿지 않습니다.', GATE_REMOTE = '멈출 때는 리모컨을 쓰세요.';
export const gateStopParts = (reason?: string | null): Parts => [[GATE_HEAD[reason as GateReason] ?? GATE_NEUTRAL_HEAD, GATE_TAIL], [GATE_REMOTE]];
export const gateStopText = (reason?: string | null) => joinParts(gateStopParts(reason));
/** 관문 닫힘 글 모두(까닭마다 하나 · 중립 하나) → 그 글의 마디. 다른 글이면 null (섬 · 띠가 글로 카드를 고를 때) */
const GATE_TEXTS = new Map<string, Parts>([...Object.keys(GATE_HEAD), null].map((k) => [gateStopText(k), gateStopParts(k)]));
export const gatePartsOf = (text: string | null | undefined): Parts | null => (text ? GATE_TEXTS.get(text) ?? null : null);
export const isGateStopText = (text: string | null | undefined) => !!gatePartsOf(text);
/** 옛 이름(승인 꺼짐 글) · 시험 · 다른 가지 호환 */
export const GATE_STOP_PARTS: Parts = gateStopParts('APPROVAL_OFF');
/** 잠겼지만 멈춤 출력 보고 없음: 현장 승인이 꺼졌을 «수도» 있음(drive · phone 정지 줄 · 뜻이 달라 제목도 다름) */
export const UNSURE_STOP_TITLE = '멈춤 확인 안 됨';
export const UNSURE_STOP_PARTS: Parts = [['정지는 잠겼지만', '로봇이 멈춤 출력을 알리지 않았습니다.'], ['현장 승인이 꺼져 있을 수 있으니', '리모컨이나 현장에서 멈추세요.']];
export const UNSURE_STOP_TEXT = joinParts(UNSURE_STOP_PARTS);
/** 정지 띠 한 줄 꼴(▲ 이름 제목 · 설명) · 띠 쪽은 이 글을 카드로 다시 그린다 */
export const unsureStopLine = (name?: string) => `▲ ${name ? `${name} ` : ''}${UNSURE_STOP_TITLE} · ${UNSURE_STOP_TEXT}`;
/** 정지 잠금 한 줄(mai 12/01 01:39 · W123): 자세 · 동작 LATCHED 거절 · 목표점 LATCHED · 섬 잠금 줄이 같이 쓰는 글 하나. 풀 길은 「조종 시작」 하나 */
export const LATCH_LINE = '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.';   // 팀장 12/03 07:25 6 항: 알림은 문장으로
/** 정지 잠금 머리말(W181) · 섬에 「조종 시작」 단추가 바로 옆에 있으면 이 말만(단추와 같은 말을 되풀이하지 않음) */
export const LATCH_HEAD = '정지 잠금 중입니다.';
/** 「조종 시작」 으로 풀기를 보낸 뒤 서버 답(잠금 풀림)을 기다리는 동안 */
export const UNLOCK_WAIT_LINE = '잠금을 푸는 중입니다. 로봇 확인을 기다리고 있습니다.';
/** 풀기를 보냈는데 정한 시간 안에 서버가 잠금을 풀지 않았고 거절 까닭도 없음 */
export const UNLOCK_KEPT_LINE = '로봇이 잠금 풀림을 알려 오지 않았으니 다시 눌러 주세요.';   // 팀장 12/06 15:35 326: 까닭과 할 일을 한 문장으로(옛 「잠금이 풀리지 않았습니다. 현장에서 로봇을 확인해 주세요.」)
/** 내 조종인데 로봇이 잠긴 때 섬 단추 이름(팀장 12/06 15:35 326: 아래가 「조종 끝내기」 인데 섬에 「조종 시작」 이 함께 보임). 낱말은 설정 › 사용자 「잠금 풀기」 와 같음 */
export const UNLOCK_BTN = '잠금 풀기';
/** 잠김 보고는 왔고 로봇이 아직 움직이는 중(속도 · 출력 0 아님): 단추는 그대로 · 멈춤 확인이 서면 풀기(팀장 12/03 22:19 「무조건 가져가게」) */
export const LATCH_MOVING = '로봇이 멈추기를 기다리는 중입니다.';
/** 엎드린 채 잠김 */
export const LATCH_LYING = '엎드린 뒤 다리 힘을 뺐습니다.';
/** 정지 잠금 한 줄 하나(W181 · 로봇 탭 섬 · 관제 타일 · 폰 띠가 같은 함수 · 같은 서버 값).
 *  why = 서버 거절 까닭(serverdrive refusedText(state.unlock_refused)) · phase = 이 화면에서 누른 풀기의 진행(기다림 · 시간 넘김)
 *  · lying = 서버 자세 LYING · btn = 바로 옆에 「조종 시작」 단추가 있음 */
export function latchLine(o: { why?: string; phase?: 'wait' | 'kept' | null; lying?: boolean; btn?: boolean } = {}) {
  const why = o.why && o.why !== LATCH_LINE ? o.why : '';
  const tail = why || (o.phase === 'wait' ? UNLOCK_WAIT_LINE : o.phase === 'kept' ? UNLOCK_KEPT_LINE : o.lying ? LATCH_LYING : '');
  return tail ? latchWith(tail) : o.btn ? LATCH_HEAD : LATCH_LINE;
}
/** 정지 잠금 알림(W184 · 서버 알림 message_code STOP_LATCHED): 제목 「{로봇} 정지 잠금」 · 본문 「{누른 사람} 정지 · 조종 시작으로 풀기」(누른 사람 모르면 풀 길만). 영어는 evmsg STOP_LATCHED */
export const latchNoteTitle = (robot: string) => `${robot} 정지 잠금`;
export const latchNoteBody = (actor?: string | null) => (actor ? `${actor}의 정지로 잠겼습니다. ${LATCH_GO}` : LATCH_GO);

/** 풀 길 문장(LATCH_LINE 뒷말 · 정지 잠금 알림 본문) */
export const LATCH_GO = '조종 시작을 눌러 조종을 시작해 주세요.';
/** 문장 끝(마침표 · 물음표)이 없으면 마침표를 붙임 */
export const sentence = (s: string) => (/[.?!]$/.test(s) ? s : `${s}.`);
/** 정지 잠금 + 까닭 · 할 일 한 문장(팀장 12/03 07:25 6 항 · 옛 「정지 잠금 · 까닭」) */
export const latchWith = (tail: string) => `${LATCH_HEAD} ${sentence(tail)}`;
/** 리모컨이 조종 중(로봇 탭 섬 · 조종 줄) */
export const REMOTE_LINE = '리모컨으로 조종 중입니다.';
/** 정지 확인 빈칸(robotu4 heldGap 글) → 문장: 「출력 확인 못 함 · 조종 시작으로 잠금 풀기」 → 「출력을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.」 */
const GAP_SENT: Record<string, string> = {
  '조종 시작으로 잠금 풀기': '조종 시작을 눌러 잠금을 풀어 주세요.', '출력 확인 못 함': '출력을 확인하지 못했습니다.',
  '속도 확인 못 함': '속도를 확인하지 못했습니다.', '정지 적용 확인 못 함': '정지 적용을 확인하지 못했습니다.',
};
export function gapSentence(gap: string) {
  let s = gap;
  for (const [k, v] of Object.entries(GAP_SENT)) s = s.split(k).join(`\u0000${v}\u0000`);
  return s.split(/\u0000| · /).map((x) => x.trim()).filter(Boolean).map(sentence).join(' ');
}
/** 에이전트가 스스로 건 잠금(켜짐 · 연결 · 출력 멈춤 · 승인 바뀜, 서버 STOP 없음)의 한 줄(팀장 12/03 18:06 승인 · VOICE-MODE-1745 3 절).
 *  사람 · 서버 STOP 이 안 먹힌 것처럼 읽히던 「정지 적용을 확인하지 못했습니다 · 현장 폰」 대신 */
export const SELF_LOCK_LINE = '안전을 위해 잠가 두었습니다. 조종 시작을 누르면 바로 움직일 수 있습니다.';
/** 정지 잠금 빈칸 한 줄(로봇 탭 섬) */
/** mine = 내 조종권: 화면의 풀기 단추는 「조종 시작」 이 아니라 섬 「잠금 풀기」(UNLOCK_BTN) → 할 일 문장도 그 단추 이름(Codex 12/06 16:47 · 띠 글과 단추가 화면과 같게) */
export const MINE_UNLOCK_SENT = '잠금 풀기를 눌러 주세요.';
export const latchGapLine = (gap: string, mine = false) => {
  if (gap === SELF_LOCK_LINE) return gap;
  const s = gapSentence(gap);
  return `${LATCH_HEAD} ${mine ? s.split(GAP_SENT['조종 시작으로 잠금 풀기']).join(MINE_UNLOCK_SENT) : s}`;
};
