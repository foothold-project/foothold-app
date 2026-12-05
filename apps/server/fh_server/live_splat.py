"""지도 없는 실기의 조종 「지도」 칸 배경 = 카메라로 만드는 3DGS (팀장 12/05 22:40).

GPU 작업자 (apps/server/tools/gs_live/stream_gs.py) 가 로봇마다
    <files_root>/live-splat/<org_id>/<robot_id>/live.splat  (가우시안 하나 = 32 B, 지도 판 splat 과 같은 꼴)
    <files_root>/live-splat/<org_id>/<robot_id>/live.json   ({"frame": "odom", "gaussians": n, "updated_at": ...})
를 새 파일로 쓰고 이름을 바꿔 (rename) 갈아 끼운다. 좌표는 로봇 오돔 (media.points frame 'odom' 의 pose 와 같은 틀).

웹은 meta 를 몇 초마다 묻고, 판 (version = 파일 mtime_ns · 크기) 이 바뀔 때만 본문을 받는다. 이 모듈은 읽기만 한다.
"""
import json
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
