"""지도 없는 실기의 조종 「지도」 칸 배경 = 카메라로 만드는 3DGS (팀장 12/05 22:40).

GPU 작업자 (apps/server/tools/gs_live/stream_gs.py) 가 로봇마다
    <files_root>/live-splat/<org_id>/<robot_id>/live.splat  (가우시안 하나 = 32 B, 지도 판 splat 과 같은 꼴)
    <files_root>/live-splat/<org_id>/<robot_id>/live.json   ({"frame": "odom", "gaussians": n, "updated_at": ...})
를 새 파일로 쓰고 이름을 바꿔 (rename) 갈아 끼운다. 좌표는 로봇 오돔 (media.points frame 'odom' 의 pose 와 같은 틀).

웹은 meta 를 몇 초마다 묻고, 판 (version = 파일 mtime_ns · 크기) 이 바뀔 때만 본문을 받는다. 이 모듈은 읽기만 한다.

같은 자리에 가벼운 TSDF 메시 선틀 (팀장 12/06 02:47 · 작업자 apps/server/tools/mesh_live.py):
    live.mesh       'FHM1' · 꼭짓점 수 u32 · 선 수 u32 · 끝의 바닥 선 수 u32 · 꼭짓점 f32 ×3 · 선 (꼭짓점 번호 u32 ×2), 리틀 엔디언, 같은 오돔 틀
    live-mesh.json  ({"frame": "odom", "faces": n, "updated_at": ...})
3DGS 가 없어도 메시만 있으면 웹은 선틀 + Go2 를 그린다.
"""
import json
import time
from pathlib import Path
from uuid import UUID

from fastapi.responses import FileResponse

from .models import Robot

LIVE_DIR = 'live-splat'
SPLAT_BYTES = 32
MAX_BYTES = 64 * 1024 * 1024   # 웹 splatview 와 같은 상한


def live_dir(files_root, org_id, robot_id) -> Path:
    return Path(files_root) / LIVE_DIR / str(org_id) / str(robot_id)


def live_state(files_root, org_id, robot_id):
    """(splat 경로, meta dict) 또는 None. 꼴이 맞지 않는 파일 (32 B 배수 아님 · 상한 넘음 · 비어 있음) 은 없는 것으로 친다."""
    d = live_dir(files_root, org_id, robot_id)
    path = d / 'live.splat'
    try:
        st = path.stat()
    except OSError:
        return None
    if not st.st_size or st.st_size % SPLAT_BYTES or st.st_size > MAX_BYTES:
        return None
    try:
        meta = json.loads((d / 'live.json').read_text())
    except (OSError, ValueError):
        meta = {}
    if not isinstance(meta, dict):
        meta = {}
    frame = meta.get('frame') if meta.get('frame') in ('odom',) else 'odom'
    return path, {'version': f'{st.st_mtime_ns:x}-{st.st_size:x}', 'gaussians': st.st_size // SPLAT_BYTES, 'frame': frame,
                  'updated_at': meta.get('updated_at') if isinstance(meta.get('updated_at'), str) else None}


MESH_MAGIC = b'FHM1'
MESH_HEAD = 16
MESH_MAX_BYTES = 8 * 1024 * 1024   # 면 수 제한 (기본 3000 면 ≈ 60 KB) 의 넉넉한 상한
MESH_STALE_S = 10.   # 작업자가 live-mesh.json 을 이만큼 건드리지 않으면 (멈춤 · 입력 끊김) 없는 것으로 (Codex 12/06 막음 3)


def mesh_counts(head: bytes):
    """머리 16 B → (꼭짓점 수, 선 수) 또는 None"""
    if len(head) < MESH_HEAD or head[:4] != MESH_MAGIC:
        return None
    nv, ne = int.from_bytes(head[4:8], 'little'), int.from_bytes(head[8:12], 'little')
    return nv, ne


def live_mesh_state(files_root, org_id, robot_id):
    """(메시 경로, meta dict) 또는 None. 머리 · 길이 (16 + 12·꼭짓점 + 8·선) 가 맞지 않거나 비었으면 없는 것으로."""
    d = live_dir(files_root, org_id, robot_id)
    path = d / 'live.mesh'
    try:
        st = path.stat()
        if st.st_size > MESH_MAX_BYTES:
            return None
        with path.open('rb') as f:
            counts = mesh_counts(f.read(MESH_HEAD))
    except OSError:
        return None
    if counts is None or not counts[1] or st.st_size != MESH_HEAD + 12 * counts[0] + 8 * counts[1]:
        return None
    try:   # 살아 있음 = 작업자가 1 초마다 건드리는 live-mesh.json 의 시각. 묵은 선틀을 실시간 화면에 띄우지 않는다
        alive = (d / 'live-mesh.json').stat().st_mtime
    except OSError:
        alive = st.st_mtime
    if time.time() - max(alive, st.st_mtime) > MESH_STALE_S:
        return None
    try:
        meta = json.loads((d / 'live-mesh.json').read_text())
    except (OSError, ValueError):
        meta = {}
    if not isinstance(meta, dict):
        meta = {}
    faces = meta.get('faces') if isinstance(meta.get('faces'), int) else None
    ep = meta.get('epoch')   # 이 메시를 쌓은 라이다 epoch (웹이 지금 점 epoch 와 다르면 그리지 않음 · Codex 12/06 셋째 재검수)
    return path, {'version': f'{st.st_mtime_ns:x}-{st.st_size:x}', 'vertices': counts[0], 'lines': counts[1], 'faces': faces, 'frame': 'odom',
                  'updated_at': meta.get('updated_at') if isinstance(meta.get('updated_at'), str) else None,
                  'epoch': ep if isinstance(ep, int) and not isinstance(ep, bool) else None}


def install(app, DB, Identity, fail, authorize):
    def readable(db, user, robot_id):
        row = db.get(Robot, robot_id)
        if row is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        authorize(user, 'ROBOT_READ', row)
        return row

    def state(robot):
        got = live_state(app.state.realtime.settings.files_root, robot.org_id, robot.id)
        if got is None:
            fail(404, 'LIVE_SPLAT_NOT_FOUND', '이 로봇은 카메라 3D 배경이 아직 없습니다.')
        return got

    @app.get('/api/v1/robots/{robot_id}/live-splat/meta')
    def live_splat_meta(robot_id: UUID, auth: Identity, db: DB):
        """카메라 3DGS 배경의 지금 판 (version · gaussians · frame). 없으면 404 LIVE_SPLAT_NOT_FOUND."""
        return state(readable(db, auth[0], robot_id))[1]

    @app.get('/api/v1/robots/{robot_id}/live-splat', response_class=FileResponse)
    def live_splat(robot_id: UUID, auth: Identity, db: DB):
        """카메라 3DGS 배경 본문: 32 B 가우시안 (antimatter15 .splat 꼴)."""
        path, meta = state(readable(db, auth[0], robot_id))
        return FileResponse(path, media_type='application/octet-stream',
                            headers={'Cache-Control': 'private, no-store', 'ETag': '"' + meta['version'] + '"'})

    def mesh_state(robot):
        got = live_mesh_state(app.state.realtime.settings.files_root, robot.org_id, robot.id)
        if got is None:
            fail(404, 'LIVE_MESH_NOT_FOUND', '이 로봇은 실시간 메시가 아직 없습니다.')
        return got

    @app.get('/api/v1/robots/{robot_id}/live-mesh/meta')
    def live_mesh_meta(robot_id: UUID, auth: Identity, db: DB):
        """실시간 TSDF 메시 선틀의 지금 판 (version · vertices · lines · faces · frame). 없으면 404 LIVE_MESH_NOT_FOUND."""
        return mesh_state(readable(db, auth[0], robot_id))[1]

    @app.get('/api/v1/robots/{robot_id}/live-mesh', response_class=FileResponse)
    def live_mesh(robot_id: UUID, auth: Identity, db: DB):
        """실시간 메시 선틀 본문 ('FHM1' 머리 + 꼭짓점 f32 + 선 u32 쌍)."""
        path, meta = mesh_state(readable(db, auth[0], robot_id))
        return FileResponse(path, media_type='application/octet-stream',
                            headers={'Cache-Control': 'private, no-store', 'ETag': '"' + meta['version'] + '"'})
