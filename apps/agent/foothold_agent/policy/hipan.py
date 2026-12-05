"""HiPAN (상위 항법) 쓰는 경계 (팀장 12/05 19:46).

- 정본: 대조 (ctrl) m3200 · model_3200.pt sha256 앞 12 d6c96853195e (foothold-lab#555 12/04 확정본 권고 · 세 시드 0.540).
  하위 걸음은 START 정본 (3a5f4670d03a).
- 쓰는 곳: 목표가 있을 때만. 우클릭 목표점 (source='goal') · 임무 지점 이동 (source='mission').
- 쓰지 않는 곳: 조이스틱 · 키보드 · 앱 직접 조종 · 리모컨 · 음성 몸 명령. 이 길은 사람이 낸 속도를 그대로 걸음에 넘긴다.

12/05 19:5x 잰 것: 앱 · 시뮬 · 에이전트 코드 어디에도 HiPAN 추론은 없다 (docs/spec/11-POLICY-ADAPTER.md 「미구현」).
목표 길은 지금 격자 A* (route.OccupancyMap · GoalFollower) 를 쓴다. HiPAN 묶음 (FH_HIPAN_MODEL 폴더, 위 sha) 이 실제로
올라오기 전에는 navigator() 가 'grid' 를 돌려 기록에 「HiPAN 이 아님」 을 남긴다. 지어낸 HiPAN 사용 기록을 남기지 않는다.
"""
import hashlib
import logging
import os
from pathlib import Path

CANON = 'hipan-ctrl-m3200'
CANON_SHA12 = 'd6c96853195e'
GOAL_SOURCES = frozenset(('goal', 'mission'))
DIRECT_SOURCES = frozenset(('joystick', 'keyboard', 'app', 'remote', 'voice'))

_loaded = None   # 한 번만 잰다: (참 · 거짓, 까닭)


def loaded(env=None):
    """HiPAN 정본 묶음이 이 기체에 있고 sha 가 맞는가. (bool, 까닭). 추론기가 붙기 전까지는 묶음만 확인한다."""
    global _loaded
    if env is None and _loaded is not None:
        return _loaded
    folder = (env if env is not None else os.environ).get('FH_HIPAN_MODEL', '').strip()
    result = (False, 'hipan_not_installed')
    if folder:
        model = Path(folder) / 'model_3200.pt'
        try:
            digest = hashlib.sha256(model.read_bytes()).hexdigest()[:12]
            result = (digest == CANON_SHA12, 'ok' if digest == CANON_SHA12 else 'hipan_sha_mismatch')
        except OSError:
            result = (False, 'hipan_not_installed')
        # 묶음이 있어도 추론기가 아직 이 에이전트에 없다 (12/05 잰 것). 붙기 전까지는 쓰지 않는다
        if result[0]:
            result = (False, 'hipan_runner_missing')
    if env is None:
        _loaded = result
    return result


def navigator(source, env=None):
    """목표 길이면 'hipan' (올라와 있을 때) · 'grid' (아직 없음), 직접 조종이면 None (HiPAN 안 씀)."""
    if source not in GOAL_SOURCES:
        return None
    ok, _ = loaded(env)
    return 'hipan' if ok else 'grid'


def note(source, ident, env=None):
    """목표 하나가 어떤 항법으로 가는지 한 줄로 남긴다 (navigator 값 · 까닭 · 정본 이름)."""
    nav = navigator(source, env)
    why = loaded(env)[1] if nav is not None else 'direct_control'
    logging.getLogger(__name__).info('NAV_SELECT source=%s id=%s nav=%s why=%s canon=%s@%s',
                                     source, str(ident)[:64], nav, why, CANON, CANON_SHA12)
    return nav
