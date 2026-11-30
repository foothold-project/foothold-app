// 조이스틱 전용 키 이름(gamepad.ts 가 보냄) ↔ 같은 뜻의 자판 키. 조종 길(serverdrive · drive · simdrive · screens/sim)이 키 표를 볼 때 쓴다(가져오는 것 없음 · 순환 없음)
import type { Tok } from './serverdrive';

/** 손잡이 낱말 → 조이스틱 전용 키 이름 */
export const PAD_CODE: Record<Tok, string> = { up: 'PadUp', down: 'PadDown', left: 'PadLeft', right: 'PadRight', rotl: 'PadRotL', rotr: 'PadRotR' };
/** 조이스틱 키 → 같은 뜻의 자판 키(세 조종 길 키 표 그대로: ↑ 전진 · ↓ 후진 · ← → 옆걸음 · A D 회전) */
export const PAD_ALIAS: Record<string, string> = { PadUp: 'ArrowUp', PadDown: 'ArrowDown', PadLeft: 'ArrowLeft', PadRight: 'ArrowRight', PadRotL: 'KeyA', PadRotR: 'KeyD' };
/** 키 표를 볼 때 쓰는 이름(조이스틱 키는 자판 키로) */
export const keyCode = (code: string) => PAD_ALIAS[code] ?? code;

/** 조종 cmd 의 입력 장치(서버 ScreenCmd.source · 입력 장치별 끄기 · 팀장 11/30 11:42 · INPUT-SWITCH-NOTE). 계약 생성물에 칸이 들어오기 전까지 여기 한 곳 */
export type CmdSource = 'keyboard' | 'joystick' | 'mobile';
/** 지금 누른 키 이름들(조이스틱 키는 Pad*) + 화면 손잡이 · 단추(포인터)를 누름 → 그 cmd 를 낸 장치 하나.
 *  장치가 하나일 때만 그 이름 · 섞였거나 PC 화면 손잡이(pointer 에 이름 없음)면 undefined = 서버가 키보드 · 조이스틱 둘 다 켜져야 통과(안전 쪽) */
export function inputSource(codes: Iterable<string>, pointer: boolean, pointerSrc?: CmdSource): CmdSource | undefined {
  const kinds = new Set<string>();
  for (const c of codes) kinds.add(c in PAD_ALIAS ? 'joystick' : 'keyboard');
  if (pointer) kinds.add(pointerSrc ?? 'pointer');
  const [only] = kinds;
  return kinds.size === 1 && only !== 'pointer' ? (only as CmdSource) : undefined;
}
