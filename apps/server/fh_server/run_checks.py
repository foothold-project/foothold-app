"""끝난 실행의 모의 실행 점검 값 (C.RunChecks · u6_7 겹침 · 충돌 · 중복 · 물리 점검).

팀장 12/03 18:28: 실행이 끝났는데 「서버에 값 없음」 이면 계산이 안 붙은 것. 이미 저장된 것만 읽어 계산한다:
runs.path_actual (에이전트가 보낸 시각 붙은 자세), 같은 지도 판의 다른 실행 자취, 승인 지도 PNG 막힌 칸,
그 로봇의 넘어짐 사건 (realtime.watch_fall), 중복 기준 (OrgSettings.dup_inspect_min · runs.recent_inspection 과 같은 뜻).
"""
from bisect import bisect_left
from datetime import datetime, timedelta
import math
from pathlib import Path

from sqlalchemy import or_, select

from apps.contracts import models as C
from .map_files import cell_free, gray_pixels
from .models import Event, MapVersion, Organization, Robot, Run, ScenarioVersion, Upload

OVERLAP_M = .85   # tools/sim_daily_history.CONFLICT_LIMIT: 같은 순간 이 거리 안이면 SIM_ROUTE_CONFLICT
CONTACT_M = .5    # 몸 중심 사이가 이보다 가까우면 Go2 (0.70 x 0.31 m) 몸이 닿은 것
ALIGN_S = 1.      # 자취 표본은 약 1 Hz: 같은 순간 = 두 표본 시각 차이 1 초 안
PEERS_MAX = 50
_GRIDS: dict = {}  # map_version_id -> (width, height, pixels, negate, free_thresh, origin, resolution) | None


def samples(path):
    out = []
    for p in path or []:
        try:
            t = datetime.fromisoformat(p['at']).timestamp()
            out.append((t, float(p['x']), float(p['y']), str(p.get('map_version_id') or '')))
        except (KeyError, TypeError, ValueError):
            continue
    return sorted(out)


def nearest(track, times, t):
    k = bisect_left(times, t)
    best = None
    for j in (k - 1, k):
        if 0 <= j < len(track) and abs(track[j][0] - t) <= ALIGN_S and (best is None or abs(track[j][0] - t) < abs(best[0] - t)):
            best = track[j]
    return best


def grid(db, org_id, version_id, files_root):
    if version_id in _GRIDS:
        return _GRIDS[version_id]
    value = None
    try:
        version = db.scalar(select(MapVersion).where(MapVersion.org_id == org_id, MapVersion.id == version_id))
        upload = db.get(Upload, version.upload_id) if version is not None else None
        meta = upload.metadata_json if upload is not None and upload.org_id == org_id else None
        width, height, pixels = gray_pixels((Path(files_root) / version.image_path).read_bytes())
        if (width, height) == (version.width, version.height):
            value = (width, height, pixels, meta['negate'], meta['free_thresh'],
                     (version.origin_x, version.origin_y, version.origin_yaw), version.resolution)
    except (AttributeError, OSError, ValueError, KeyError, TypeError):
        value = None
    if len(_GRIDS) >= 8:
        _GRIDS.pop(next(iter(_GRIDS)))
    _GRIDS[version_id] = value
    return value


def blocked(g, x, y):
    width, height, pixels, negate, free_thresh, origin, resolution = g
    c, s = math.cos(origin[2]), math.sin(origin[2])
    px, py = c * (x - origin[0]) + s * (y - origin[1]), -s * (x - origin[0]) + c * (y - origin[1])
    col, row = math.floor(px / resolution), math.floor(py / resolution)
    if not (0 <= col < width and 0 <= row < height):
        return True
    return not cell_free(pixels, width, height, col, row, negate, free_thresh)




def walk_len(mine):
    """걸은 거리 = 같은 지도 판 자취 점 사이 거리 합 · 점 2 개 미만 None"""
    return sum(math.dist(a[1:3], b[1:3]) for a, b in zip(mine, mine[1:]) if a[3] == b[3]) if len(mine) >= 2 else None


def end_soc(path, end):
    """끝 배터리 = 끝난 시각의 값 또는 가장 가까운 뒤 값 (서버가 끝 보고를 받은 순간 적은 끝 표본 · runs.apply_report).
    끝 앞 위치 표본의 soc 는 59 초 전이라도 끝 값이 아님 = 없으면 None (Codex 재검증 31)"""
    for p in sorted((p for p in path or [] if isinstance(p, dict) and isinstance(p.get('soc'), (int, float))),
                    key=lambda p: str(p.get('at'))):
        try:
            after = datetime.fromisoformat(p['at']) >= end
        except (TypeError, ValueError):
            after = False
        if after:
            return float(p['soc'])
    return None


def run_checks(db, run, files_root):
    """C.RunChecks of a finished run, or None while it runs."""
    if run.ended_at is None:
        return None
    mine = samples(run.path_actual)
    start, end = run.started_at, run.ended_at
    others = db.execute(select(Run.id, Run.path_actual, Robot.name).join(Robot, (Robot.org_id == Run.org_id) & (Robot.id == Run.robot_id))
        .where(Run.org_id == run.org_id, Run.id != run.id, Run.robot_id != run.robot_id,
               Run.started_at < end, or_(Run.ended_at.is_(None), Run.ended_at > start))
        .order_by(Run.started_at.desc()).limit(PEERS_MAX)).all()
    closest = None
    overlaps = contacts = peers = 0
    for other in others:
        track = samples(other.path_actual)
        if not track:
            continue
        peers += 1
        times = [p[0] for p in track]
        hit_overlap = hit_contact = False
        for t, x, y, mv in mine:
            q = nearest(track, times, t)
            if q is None or q[3] != mv:
                continue
            d = math.dist((x, y), (q[1], q[2]))
            if closest is None or d < closest[0]:
                closest = (d, other.name, t)
            hit_overlap |= d <= OVERLAP_M
            hit_contact |= d <= CONTACT_M
        overlaps += hit_overlap
        contacts += hit_contact
    wall = 0
    for t, x, y, mv in mine:
        g = grid(db, run.org_id, mv, files_root) if mv else None
        if g is None:
            wall = None
            break
        wall += blocked(g, x, y)
    settings = C.OrgSettings.from_stored(db.get(Organization, run.org_id).settings or {})
    minutes = settings.dup_inspect_min
    last = None
    if run.scenario_version_id is not None:
        scenario = db.scalar(select(ScenarioVersion.scenario_id).where(ScenarioVersion.org_id == run.org_id,
            ScenarioVersion.id == run.scenario_version_id))
        last = db.scalar(select(Run.ended_at).join(ScenarioVersion, (ScenarioVersion.org_id == Run.org_id)
            & (ScenarioVersion.id == Run.scenario_version_id)).where(
            Run.org_id == run.org_id, Run.id != run.id, Run.status == 'COMPLETED', Run.simulation.is_(bool(run.simulation)),
            ScenarioVersion.scenario_id == scenario, Run.ended_at <= start,
            Run.ended_at > start - timedelta(minutes=minutes)).order_by(Run.ended_at.desc()).limit(1))
    falls = len(db.scalars(select(Event.id).where(Event.org_id == run.org_id, Event.robot_id == run.robot_id,
        Event.code == 'ROBOT_FALL_OBSERVED', Event.at >= start, Event.at <= end + timedelta(seconds=5))).all())
    if run.fail_code == 'ROBOT_FALLEN' and not falls:
        falls = 1
    walk, soc = walk_len(mine), end_soc(run.path_actual, end)
    return C.RunChecks(walk_m=round(walk, 1) if walk is not None else None, end_battery_pct=round(soc, 1) if soc is not None else None,
        path_samples=len(mine), peers_checked=peers, overlap_m=OVERLAP_M, contact_m=CONTACT_M,
        closest_m=round(closest[0], 2) if closest else None, closest_robot=closest[1] if closest else None,
        closest_at=datetime.fromtimestamp(closest[2], start.tzinfo) if closest else None,
        overlaps=overlaps, contacts=contacts, wall_hits=wall, dup_inspect_min=minutes, dup_last_ended_at=last, falls=falls)
