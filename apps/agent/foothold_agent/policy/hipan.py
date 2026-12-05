"""HiPAN (상위 항법) 쓰는 경계와 추론기 (팀장 12/05 19:46).

- 정본: 대조 (ctrl) m3200 · model_3200.pt sha256 앞 12 d6c96853195e (foothold-lab#555 12/04 확정본 권고 · 세 시드 0.540).
  하위 걸음은 START 정본 (3a5f4670d03a). 학습 코드: foothold-lab hipan-ac-1203 (32626e5ee) foothold_s2/nav.
- 쓰는 곳: 목표가 있을 때만. 우클릭 목표점 (source='goal') · 임무 지점 이동 (source='mission').
- 쓰지 않는 곳: 조이스틱 · 키보드 · 앱 직접 조종 · 리모컨 · 음성 몸 명령. 이 길은 사람이 낸 속도를 그대로 걸음에 넘긴다.

묶음 (FH_HIPAN_MODEL 폴더): hipan-ctrl-m3200.onnx (torch 판과 같은 입력에 최대 차 1.6e-6, export-check.json) 와
같은 가중치의 hipan-ctrl-m3200-weights.npz. onnxruntime 이 있으면 ONNX, 없으면 (시뮬 에이전트 환경) numpy 로 같은 망을 돈다.

관측 2,401 칸 (teacher_obs.TeacherObsLayout 순서 그대로):
  o_p 45      하위 START 관측 앞 45 칸 [몸 각속도 3 · 중력 3 · 명령 3 · 관절각-기본 12 · 관절속도 12 · 직전 행동 12] (배율 없음)
  c_prev 3    직전 틱에 실제 넣은 명령 (vx vy wz, 자른 뒤)
  x_m 6       몸 틀 선속도 3 · 각속도 3
  subgoal 2   부목표의 몸 틀 위치 (x 앞 · y 왼쪽, m, 나눔 없음)
  occ 1694    3D 점유 14x11x11 (0.1 m, 몸 yaw 정렬, 몸 셀 (3,5,3)), 지도 밖은 점유
  elev 651    2.5D 고도 31x21 (0.1 m, 몸 셀 (10,10)), 칸의 가장 높은 윗면 (몸 위 0.7 m 까지) - 몸 높이
출력 3 칸 = 평균 행동 (vx vy wz). 학습과 같이 E1F 명령 상자 [-1.3,1.0] x [-0.8,0.8] x [-1.5,1.5] 로 자르고,
노름 0.05 아래는 0. 한 틱 0.1 s (하위 5 걸음) 동안 같은 명령을 둔다.

지도: 승인 층 지도 (map.json 점유판) 를 바닥 0 · 장애물 2.0 m 높이 기둥으로 읽는다. 위치 · 방향은 시뮬은 MuJoCo 몸,
실기는 Point-LIO 지도 틀 자세. 실기 o_p 는 실행기 (runner) 관측에서 와야 하는데 아직 넘겨받는 길이 없다: 그동안은
'hipan_obs_missing' 으로 격자 A* 로 간다. 실패 (관측 없음 · 진척 없음 · 넘어짐 걱정) 면 격자 A* 로 돌아가고 기록에 nav=grid 와 까닭.
"""
import hashlib
import logging
import math
import os
from pathlib import Path

CANON = 'hipan-ctrl-m3200'
CANON_SHA12 = 'd6c96853195e'
ONNX_NAME, ONNX_SHA = 'hipan-ctrl-m3200.onnx', 'dd89c0f9038c6b2a27e650562a1e0c77a56fa6926261d96eadbd51ebefa44d1c'
NPZ_NAME = 'hipan-ctrl-m3200-weights.npz'
GOAL_SOURCES = frozenset(('goal', 'mission', 'voice_goal'))   # voice_goal: 음성 거리 명령이 만든 목표 (fix/voice-fast-1205 c369a7bba)
DIRECT_SOURCES = frozenset(('joystick', 'keyboard', 'app', 'remote', 'voice'))

# 관측 배치 (teacher_obs · teacher_maps 의 값 그대로)
RES = 0.1
OCC_SHAPE, OCC_CENTER = (14, 11, 11), (3, 5, 3)
ELEV_SHAPE, ELEV_CENTER = (31, 21), (10, 10)
Z_MIN, Z_MAX, Z_CAP = -1.2, 2.0, 0.7
NZ = int(round((Z_MAX - Z_MIN) / RES))
WALL_H = 1.2          # room_generator.WALL_H (crop 은 몸 위 0.7 m 까지라 이 값 위는 같다)
BOX_LO, BOX_HI = (-1.3, -0.8, -1.5), (1.0, 0.8, 1.5)   # command_space E1F clip 상자 (vx 상한 1.0)
STAND_EPS = 0.05
TICK_S = 0.1            # 상위 1 틱 = 하위 5 걸음 x 0.02 s
FOOT_R = 0.022          # 몸 높이 = base_height (몸 - 발 중심) + 발 반지름 (바닥 0 기준)

# 부목표: 격자 A* 길 위 SUB_D m 간격 (PGCL 수준 3 과 같은 간격), 닿음 SUB_REACH (학습 reach_m 0.3)
SUB_D, SUB_REACH, GOAL_REACH = 3.0, 0.3, 0.3
STALL_S, STALL_GAIN = 8.0, 0.2

_loaded = None   # 한 번만 잰다: (참 · 거짓, 까닭)


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def loaded(env=None):
    """HiPAN 정본 묶음이 이 기체에 있고 sha 가 맞는가. (bool, 까닭)."""
    global _loaded
    if env is None and _loaded is not None:
        return _loaded
    folder = (env if env is not None else os.environ).get('FH_HIPAN_MODEL', '').strip()
    result = (False, 'hipan_not_installed')
    if folder:
        try:
            ok = _sha(Path(folder) / ONNX_NAME) == ONNX_SHA and (Path(folder) / NPZ_NAME).is_file()
            result = (True, 'ok') if ok else (False, 'hipan_sha_mismatch')
        except OSError:
            result = (False, 'hipan_not_installed')
    if env is None:
        _loaded = result
    return result


def navigator(source, env=None):
    """목표 길이면 'hipan' (올라와 있을 때) · 'grid' (아직 없음), 직접 조종이면 None (HiPAN 안 씀)."""
    if source not in GOAL_SOURCES:
        return None
    ok, _ = loaded(env)
    return 'hipan' if ok else 'grid'


def select(source, ident, env=None, why=None, nav=None):
    """목표 하나가 어떤 항법으로 가는지 한 줄로 남기고 (nav, why) 를 돌려준다 (navigator 값 · 까닭 · 정본 이름).
    nav · why 를 주면 그 값 (되돌아감). why 는 goal.state 의 nav_why 로 화면에도 간다 (모델 없음 · 못 읽음 등)."""
    if nav is None:
        nav = navigator(source, env)
    if why is None:
        why = loaded(env)[1] if nav is not None else 'direct_control'
    logging.getLogger(__name__).info('NAV_SELECT source=%s id=%s nav=%s why=%s canon=%s@%s',
                                     source, str(ident)[:64], nav, why, CANON, CANON_SHA12)
    return nav, why


def note(source, ident, env=None, why=None, nav=None):
    """select 와 같고 nav 만 돌려준다."""
    return select(source, ident, env, why, nav)[0]


def goal_nav(nav, why):
    """goal.state 에 싣는 칸 (서버가 ping features 'goal_nav' 를 알린 연결에서만 나간다). 목표 길이 아니면 빈 dict."""
    if nav not in ('hipan', 'grid'):
        return {}
    return {'nav': nav, 'nav_why': str(why)[:48] if why else None}


# ---------------------------------------------------------------- 망
class Actor:
    """obs (n, 2401) float32 -> 평균 행동 (n, 3). onnxruntime 이 있으면 ONNX, 없으면 numpy (같은 가중치)."""

    def __init__(self, folder, prefer_onnx=True):
        import numpy as np
        self.np = np
        folder = Path(folder)
        self.kind, self.sess = 'numpy', None
        if prefer_onnx:
            try:
                import onnxruntime as ort
                self.sess = ort.InferenceSession(str(folder / ONNX_NAME), providers=['CPUExecutionProvider'])
                self.kind = 'onnx'
            except ImportError:
                pass
        if self.sess is None:
            with np.load(folder / NPZ_NAME) as z:
                self.w = {k: z[k].astype(np.float64) for k in z.files}

    def __call__(self, obs):
        np = self.np
        obs = np.asarray(obs, np.float32)
        if self.sess is not None:
            return self.sess.run(None, {'obs': obs})[0]
        return self._numpy(obs.astype(np.float64)).astype(np.float32)

    # numpy 판: hl_ppo_cfg.build_encoder 와 같은 층 (Conv 3 stride 2 pad 1 · ELU · 평균 풀 · MLP)
    def _conv(self, x, w, b):
        np = self.np
        nd = w.ndim - 2
        x = np.pad(x, [(0, 0), (0, 0)] + [(1, 1)] * nd)
        win = np.lib.stride_tricks.sliding_window_view(x, (3,) * nd, axis=tuple(range(2, 2 + nd)))
        win = win[(slice(None), slice(None)) + (slice(None, None, 2),) * nd]
        letters = 'xyz'[:nd]
        k = 'ijk'[:nd]
        out = np.einsum('nc%s%s,oc%s->no%s' % (letters, k, k, letters), win, w)
        return out + b.reshape((1, -1) + (1,) * nd)

    @staticmethod
    def _elu(x):
        import numpy as np
        return np.where(x > 0, x, np.expm1(np.minimum(x, 0)))

    def _numpy(self, obs):
        np, w, n = self.np, self.w, len(obs)
        occ = obs[:, 56:1750].reshape(n, 1, *OCC_SHAPE)     # 앞 56 = o_p 45 · c_prev 3 · x_m 6 · subgoal 2
        elev = obs[:, 1750:].reshape(n, 1, *ELEV_SHAPE)
        h = self._elu(self._conv(occ, w['0.occ.0.weight'], w['0.occ.0.bias']))
        h = self._elu(self._conv(h, w['0.occ.2.weight'], w['0.occ.2.bias'])).mean(axis=(2, 3, 4))
        e = self._elu(self._conv(elev, w['0.elev.0.weight'], w['0.elev.0.bias']))
        e = self._elu(self._conv(e, w['0.elev.2.weight'], w['0.elev.2.bias'])).mean(axis=(2, 3))
        z = np.concatenate([obs[:, :56], h, e], axis=1)
        z = self._elu(z @ w['0.mix.0.weight'].T + w['0.mix.0.bias'])
        z = self._elu(z @ w['0.mix.2.weight'].T + w['0.mix.2.bias'])
        z = self._elu(z @ w['1.weight'].T + w['1.bias'])
        return z @ w['3.weight'].T + w['3.bias']


# ---------------------------------------------------------------- 지도 · 관측
class HeightGrid:
    """층 지도 (route.OccupancyMap) -> 0.1 m 칸 높이 (바닥 0 · 장애물 WALL_H). [ix, iy] = x · y 방향."""

    def __init__(self, occupancy):
        import numpy as np
        self.np = np
        m = occupancy
        raw = np.frombuffer(m.raw(), np.uint8).reshape(m.h, m.w)[::-1].T     # [col(x), row-from-bottom(y)]
        self.ox, self.oy = m.origin
        nx, ny = int(math.ceil(m.w * m.res / RES)), int(math.ceil(m.h * m.res / RES))
        cx = ((np.arange(nx) + .5) * RES / m.res).astype(int).clip(0, m.w - 1)
        cy = ((np.arange(ny) + .5) * RES / m.res).astype(int).clip(0, m.h - 1)
        self.height = np.where(raw[np.ix_(cx, cy)] > 0, WALL_H, 0.0)
        zc = Z_MIN + (np.arange(NZ) + .5) * RES
        self.occ = zc[None, None, :] < self.height[:, :, None]                # teacher_maps.RoomVoxels 와 같은 꼴
        self.nx, self.ny = nx, ny

    def _cells(self, x, y, yaw, fx, fy):
        np = self.np
        c, s = math.cos(yaw), math.sin(yaw)
        wx = x - self.ox + c * fx - s * fy
        wy = y - self.oy + s * fx + c * fy
        return np.floor(wx / RES).astype(np.int64), np.floor(wy / RES).astype(np.int64)

    def crop(self, x, y, z, yaw):
        """(occ (14,11,11) bool, elev (31,21) float32). teacher_maps.crop_occupancy · crop_elevation 과 같은 식."""
        np = self.np
        nx, ny, nz = OCC_SHAPE
        gx, gy = np.meshgrid((np.arange(nx) - OCC_CENTER[0]) * RES, (np.arange(ny) - OCC_CENTER[1]) * RES, indexing='ij')
        ix, iy = self._cells(x, y, yaw, gx, gy)
        inside = (ix >= 0) & (ix < self.nx) & (iy >= 0) & (iy < self.ny)
        ixc, iyc = ix.clip(0, self.nx - 1), iy.clip(0, self.ny - 1)
        occ = np.empty((nx, ny, nz), bool)
        for k in range(nz):
            iz = int(math.floor((z + (k - OCC_CENTER[2]) * RES - Z_MIN) / RES))
            cell = np.where(inside, self.occ[ixc, iyc, min(max(iz, 0), NZ - 1)], True)
            if iz >= NZ:
                cell = np.where(inside, False, cell)
            occ[..., k] = True if iz < 0 else cell
        ex, ey = ELEV_SHAPE
        gx, gy = np.meshgrid((np.arange(ex) - ELEV_CENTER[0]) * RES, (np.arange(ey) - ELEV_CENTER[1]) * RES, indexing='ij')
        ix, iy = self._cells(x, y, yaw, gx, gy)
        inside = (ix >= 0) & (ix < self.nx) & (iy >= 0) & (iy < self.ny)
        col = self.occ[ix.clip(0, self.nx - 1), iy.clip(0, self.ny - 1)]
        zc = Z_MIN + (np.arange(NZ) + .5) * RES
        hit = col & (zc <= z + Z_CAP)[None, None, :]
        top_idx = np.where(hit.any(-1), NZ - 1 - np.argmax(hit[..., ::-1], axis=-1), -1)
        top = np.where(top_idx >= 0, Z_MIN + (top_idx + 1) * RES, Z_MIN)
        top = np.where(inside, top, min(WALL_H, z + Z_CAP))
        return occ, (top - z).astype(np.float32)


def observation(grid, nav, pose, c_prev, subgoal):
    """한 줄 관측 (1, 2401). nav = dict(obs45, lin_b, base_height), pose = (x, y, yaw)."""
    import numpy as np
    x, y, yaw = pose
    z = float(nav['base_height']) + FOOT_R
    o45 = np.asarray(nav['obs45'], np.float32)
    dx, dy = subgoal[0] - x, subgoal[1] - y
    c, s = math.cos(yaw), math.sin(yaw)
    occ, elev = grid.crop(x, y, z, yaw)
    parts = [o45, np.asarray(c_prev, np.float32), np.asarray(nav['lin_b'], np.float32), o45[:3],
             np.array([c * dx + s * dy, -s * dx + c * dy], np.float32), occ.reshape(-1).astype(np.float32), elev.reshape(-1)]
    out = np.concatenate(parts)[None]
    if out.shape != (1, 2401) or not np.isfinite(out).all():
        raise ValueError('hipan observation')
    return out


# 실기 출력 상자. REAL_BOX = HiPAN 목표 출력에만 따로 연 상자 (시뮬과 같게): 기본 켬 (팀장 12/05 21:18 「연다」, 조정 세션 전달).
# FH_HIPAN_REAL_BOX=0 이면 끔: HiPAN 값도 GRID_BOX = 지금 목표점 칸 (sink.goal_velocity, mai 01:31 (가)) 으로 자른다.
# 앱 STOP · 리모컨 우선 · 직접 조종 상자는 이것과 상관없다.
GRID_BOX = ((0., 1.5), (0., 0.), (-.5, .5))
REAL_BOX = ((-.5, 1.), (-.5, .5), (-1.2, 1.2))


def real_box_on(env=None):
    return (env if env is not None else os.environ).get('FH_HIPAN_REAL_BOX', '1').strip() != '0'


def box_clip(v, box):
    return [min(max(float(a), lo), hi) for a, (lo, hi) in zip(v, box)]


def clip_command(a):
    v = [min(max(float(a[i]), BOX_LO[i]), BOX_HI[i]) for i in range(3)]
    return [0., 0., 0.] if math.sqrt(sum(t * t for t in v)) < STAND_EPS else v


def nav_state(raw):
    """자식 상태 줄 -> HiPAN 재료 (없으면 None). 시뮬 child.mjs 의 hipan 칸 (START 걸음일 때만 실림)."""
    h = raw.get('hipan') if isinstance(raw, dict) else None
    try:
        o45, lin = [float(v) for v in h['obs45']], [float(v) for v in h['lin_b']]
        bh = float(raw['base_height'])
    except (KeyError, TypeError, ValueError):
        return None
    if len(o45) != 45 or len(lin) != 3 or not all(math.isfinite(v) for v in o45 + lin + [bh]):
        return None
    return dict(obs45=o45, lin_b=lin, base_height=bh)


def path_subgoals(start, points, d=SUB_D):
    """격자 A* 경유점 -> d 간격 부목표 (마지막 = 목표). pgcl.path_subgoals 의 path 갈래와 같은 식."""
    pts = [tuple(start[:2])] + [tuple(p[:2]) for p in points]
    seg = [math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:])]
    total = sum(seg)
    if total <= 0:
        return [pts[-1]]
    out, s = [], d
    while s < total - 1e-9:
        acc = 0.
        for (a, b), L in zip(zip(pts, pts[1:]), seg):
            if acc + L >= s:
                t = (s - acc) / L if L else 0.
                out.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
                break
            acc += L
        s += d
    return out + [pts[-1]]


class HipanFollower:
    """GoalFollower 와 같은 손잡이 (start · tick · remaining · points · index · last). tick 은 0.1 s 마다 HiPAN 을 한 번 돌린다.

    tick(pose, front, dt) -> ('velocity', [vx, vy, wz]) | ('done', 'ARRIVED' | 'HIPAN_STALL' | 'HIPAN_OBS')."""

    def __init__(self, actor, grid, nav, box=None):
        # box: 실제로 넣는 상자 (실기 GRID_BOX · REAL_BOX). c_prev 는 학습처럼 실제로 넣은 명령이므로 자른 값을 쓴다
        self.actor, self.grid, self.nav, self.box = actor, grid, nav, box
        self.points, self.index, self.active, self.last = [], 0, False, [0., 0., 0.]
        self.ticks, self.since = 0, TICK_S

    def start(self, points, origin):
        self.points = [tuple(p) for p in points]
        self.subs = path_subgoals(origin, self.points) if self.points else []
        self.sub = self.index = 0
        self._n = len(self.points)
        self.active = bool(self.subs)
        self.last, self.since, self.best, self.stall = [0., 0., 0.], TICK_S, math.inf, 0.
        return self.active

    def remaining(self, pose):
        if not self.active:
            return 0.
        total, a = 0., pose[:2]
        for p in self.subs[self.sub:]:
            total += math.hypot(p[0] - a[0], p[1] - a[1])
            a = p
        return total

    def tick(self, pose, front=math.inf, dt=0.):
        x, y, _ = pose
        if len(self.points) != self._n:    # goal.py _take_added 가 경유점을 이어 붙였다: 지금 자리에서 부목표를 다시 낸다
            self.subs, self.sub, self._n = path_subgoals((x, y), self.points[self.index:]), 0, len(self.points)
        while self.sub < len(self.subs) - 1 and math.hypot(self.subs[self.sub][0] - x, self.subs[self.sub][1] - y) <= SUB_REACH:
            self.sub += 1
        goal = self.subs[-1]
        if math.hypot(goal[0] - x, goal[1] - y) <= GOAL_REACH:
            self.index = len(self.points)
            return self._done('ARRIVED')
        self._sync_index(x, y)
        rem = self.remaining(pose)
        if rem < self.best - STALL_GAIN:
            self.best, self.stall = rem, 0.
        else:
            self.stall += dt
            if self.stall >= STALL_S:
                return self._done('HIPAN_STALL')
        self.since += dt
        if self.since + 1e-9 < TICK_S:
            return ('velocity', list(self.last))
        nav = self.nav()
        if nav is None:
            return self._done('HIPAN_OBS')
        self.since = 0.
        obs = observation(self.grid, nav, pose, self.last, self.subs[self.sub])
        self.last = clip_command(self.actor(obs)[0])
        if self.box is not None:
            self.last = box_clip(self.last, self.box)
        self.ticks += 1
        return ('velocity', list(self.last))

    def _sync_index(self, x, y):
        """찍은 점 번호 (goal.py 의 mark) 를 위해 지난 경유점 수를 센다: 지금 부목표보다 앞선 경유점."""
        while self.index < len(self.points) - 1 and math.hypot(self.points[self.index][0] - x, self.points[self.index][1] - y) <= 0.5:
            self.index += 1

    def _done(self, reason):
        self.active = False
        return ('done', reason)
