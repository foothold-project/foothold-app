// FH_SIM_START_MAP=auto: 깊이가 흐르면 map_on, 끊기면 map_off. 실기 실행기 runner_cpp MapSwitch (--mode auto,
// lead-lx 11/29 05:58 · 06:05 · 06:40) 와 같은 규칙 · 같은 숫자. 시뮬에는 USB 연결 · 좁은 지형 표시가 없어 link=usb3 · hold=없음.
//  on -> off: 새 깊이 프레임이 offAfter 넘게 없음
//  off -> on: 이 정책 세션에서 map_off 가 끝낸 깊이 갱신으로 onAfter 넘게 깨끗한 깊이 · 느림 · 지금 깊이가 흐름 (countMax 안)
//  gapHold 보다 짧은 틈은 셈을 멈추고, 그 이상이면 0 으로. 상태 (hist · h_prop · h_terr) 는 전환을 넘어 이어진다.
// 시간 단위는 limits 와 같으면 된다 (world 는 시뮬 초).
export const MAP_SWITCH_LIMITS_S = { offAfter: 1, onAfter: 3, gapHold: .5, countMax: .1, slowSpeed: .2, slowTurn: .3 };

export class MapSwitch {
  constructor(limits = MAP_SWITCH_LIMITS_S) { this.limits = limits; this.mode = 'off'; this.newest = null; this.session = 0; this.filled = 0; this.processed = 0; }
  /** 새 정책 세션: off 에서 시작, 채움은 여기부터 */
  restart(now) { this.mode = 'off'; this.session = now; this.filled = this.processed = 0; }
  /** map_off 가 새 프레임으로 깊이 갱신 하나를 끝냄 */
  fed() { if (this.filled > 0) this.processed += this.limits.countMax; }
  /** newest: 가장 새 프레임 시각 (없으면 null). 지도가 바뀌면 true */
  update(now, newest, slow) {
    const L = this.limits;
    if (newest !== null && (this.newest === null || newest > this.newest)) {
      if (this.newest !== null) {
        const step = newest - this.newest;
        if (step >= L.gapHold) this.filled = this.processed = 0;
        else if (step <= L.countMax && newest > this.session) this.filled += newest - Math.max(this.newest, this.session);
      }
      this.newest = newest;
    }
    if (this.newest === null || now - this.newest >= L.gapHold) this.filled = this.processed = 0;
    if (this.mode === 'reconstruction') {
      if (this.newest !== null && now - this.newest <= L.offAfter) return false;
      this.mode = 'off'; return true;
    }
    if (!slow || this.filled <= L.onAfter || this.processed <= L.onAfter) return false;
    if (now - this.newest > L.countMax) return false;
    this.mode = 'reconstruction'; return true;
  }
  gapS(now) { return this.newest === null ? null : now - this.newest; }
  filledS() { return Math.min(this.filled, this.processed); }
}
