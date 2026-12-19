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
/** 웹 화면 음성 이동(voice.tsx 말 이동이 조종 틱으로 나가는 cmd)의 장치. 팀장 결정 대기 · app-lx 12:14 권고로 우선 keyboard · 바꿀 때 여기 한 곳 */
export const VOICE_CMD_SOURCE: CmdSource = 'keyboard';
/** PC 웹 화면 손잡이 · 이동 단추 · 측정 단추(마우스 · 터치 포인터)의 장치. 서버 장치는 셋뿐이라 PC 화면 입력은 키보드에 묶음(팀장 결정 대기 · W57) · 바꿀 때 여기 한 곳 */
export const SCREEN_CMD_SOURCE: CmdSource = 'keyboard';
/** 움직임 cmd 를 낸 장치 하나(source 없는 웹 움직임 cmd 가 남지 않게 · app-lx 12:14).
 *  조이스틱 키(Pad*)가 하나라도 있으면 joystick → 화면 손잡이 · 단추(pointer)면 pointerSrc(폰 = mobile · PC = SCREEN_CMD_SOURCE) → 자판 키면 keyboard.
 *  섞이면 앞 차례가 이김(서버 source 는 하나뿐 · 운영 스위치이지 보안 경계가 아님 · 검토 12:13). 아무 입력도 없으면 undefined(0 cmd · 말 이동은 부르는 쪽이 VOICE_CMD_SOURCE) */
export function inputSource(codes: Iterable<string>, pointer: boolean, pointerSrc: CmdSource = SCREEN_CMD_SOURCE): CmdSource | undefined {
  let kb = false;
  for (const c of codes) { if (c in PAD_ALIAS) return 'joystick'; kb = true; }
  return pointer ? pointerSrc : kb ? 'keyboard' : undefined;
}
