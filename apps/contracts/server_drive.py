"""Explicit server-drive hardware trial SI alphabet; never a phone policy."""
# Full-stick remote turns measured ±2.47 rad/s (peak one-second mean).
MAX_TURN_RATE = 2.5
ALLOWED = frozenset({(0., 0., 0.), (1.5, 0., 0.), (-1.5, 0., 0.),
                     (0., 1., 0.), (0., -1., 0.)}
                    | {(vx, 0., wz) for vx in (0., 1.5)
                       for wz in (-MAX_TURN_RATE, -.5, .5, MAX_TURN_RATE)}
                    # 팀장 12/05 19:46 「실기와 앱을 붙였을 때 되게」: 대각선 (앞 · 뒤 + 옆걸음) 을 시뮬처럼 두 축 함께.
                    # 값은 이 표의 앞뒤 1.5 · 옆 1 그대로 (새 속도 없음). 조직 real_* 상한 · 빠른 조종 끔은 within_caps 가 그대로 좁힌다
                    | {(vx, vy, 0.) for vx in (1.5, -1.5) for vy in (1., -1.)})
# mai 18:37: measurement fixed lateral speeds, m/s. Chief (ORG_ADMIN right 'A') only; the server
# rejects them from anyone else exactly like an outside-table frame. Kept apart from ALLOWED.
MEASURE_VY = (.10, .15)
MEASURE = frozenset((0., sign * vy, 0.) for vy in MEASURE_VY for sign in (1., -1.))


def allowed(axes, *, chief):
    axes = tuple(axes)
    return axes in ALLOWED or (chief and axes in MEASURE)


def within_caps(axes, settings):
    """SI axes already constrained to ALLOWED: organization may only narrow it."""
    vx, vy, wz = axes
    return (-settings.real_max_vx_back <= vx <= settings.real_max_vx
            and abs(vy) <= settings.real_max_vy
            and abs(wz) <= settings.real_max_wz
            and not (settings.real_no_fast_server_drive and (vx or vy)))
