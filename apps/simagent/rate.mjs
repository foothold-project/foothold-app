// 실제로 돈 걸음의 주기 (Hz). D6 policy_hz: 자식이 잰 값만 내보내고, 모르면 null (0 을 지어내지 않는다).
// 최근 WINDOW_S 안 걸음 시각으로 (n-1)/(마지막-처음). 두 걸음 전이거나 마지막 걸음이 STALE_S 보다 오래면 null.
export const WINDOW_S = 2, STALE_S = 1;

export function createRate() {
  const at = [];
  return {
    add(t) { at.push(t); if (at.length > 4096) at.shift(); },
    hz(now) {
      while (at.length && now - at[0] > WINDOW_S) at.shift();
      const n = at.length;
      if (n < 2 || now - at[n - 1] > STALE_S || at[n - 1] <= at[0]) return null;
      return Math.round((n - 1) / (at[n - 1] - at[0]) * 10) / 10;
    },
  };
}
