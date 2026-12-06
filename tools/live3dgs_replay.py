#!/usr/bin/env python3
"""격리 스택 전용: Go2 X 녹화 키프레임을 실제 에이전트 미디어 API (HTTP POST /api/v1/agent/drive-media/{rgb,lidar}) 로 올린다.
실시간 3DGS 길 (drive_media.gs_inbox → tools/gs_live.py --live → /live-splat → 웹 지도 칸) 을 실기 없이 끝까지 돌려 보는 재생기 (팀장 12/06 15:27).

  python3 tools/live3dgs_replay.py <frames_dir> <server> <robot_id> <token_file> [--loop] [--rate 10]

frames_dir = gs_live.py 녹화 꼴 (frames.json · rgb/NNNNNN.jpg · depth/NNNNNN.npy, 11/19 Go2 X D435i 컬러 · 컬러에 맞춘 깊이 · 오돔).
보내는 것: rgb = D435i 컬러 (640×480 → 480×360 · 계약 상한 640×360). 서버 업링크는 rgb 출처로 go2_front 만 받아 그 이름표로 보낸다
(작업자는 FH_GS_K 에 D435i 내부값 604.28,603.53,326.51,249.52,640,480 을 주고 띄움 · 실기 go2_front 내부값은 따로 재야 함), lidar = frame 'odom' 점 + 자세 {x,y,z,yaw}.
주의: 녹화 L2 판 대신 같은 장의 D435i 깊이를 오돔 틀 점 POINTS 개로 줄여 lidar 로 보낸다 (실기 라이다보다 고르고 촘촘할 수 있음).
토큰은 파일에서만 읽고 출력하지 않는다. 8830 · 공개 서버에 대지 않는다 (127.0.0.1 만 받음).
"""
import argparse
import base64
import io
import json
import math
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps' / 'server' / 'tools'))
from gs_live import body_to_camera, qR  # noqa: E402

POINTS = 4000
SIZE = (480, 360)


def post(server, channel, token, header, points):
    req = urllib.request.Request(f'{server}/api/v1/agent/drive-media/{channel}', method='POST',
                                 data=json.dumps({'header': header, 'points': points}).encode(),
                                 headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=2) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def odom_points(depth, K, Tb, T_bc, rng, n=POINTS):
    v, u = np.nonzero((depth > .2) & (depth < 4.))
    if not len(v):
        return np.zeros((0, 3), '<f4')
    pick = rng.choice(len(v), min(n, len(v)), replace=False)
    v, u = v[pick], u[pick]
    z = depth[v, u]
    Pc = np.stack([(u - K[0, 2]) / K[0, 0] * z, (v - K[1, 2]) / K[1, 1] * z, z, np.ones_like(z)], 1)
    return (Pc @ (Tb @ T_bc).T)[:, :3].astype('<f4')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('frames')
    ap.add_argument('server')
    ap.add_argument('robot')
    ap.add_argument('token_file')
    ap.add_argument('--loop', action='store_true')
    ap.add_argument('--rate', type=float, default=10.)
    a = ap.parse_args()
    if not a.server.startswith(('http://127.0.0.1:', 'http://localhost:')):
        sys.exit('격리 스택 (127.0.0.1) 에만 보냅니다')
    token = Path(a.token_file).read_text().strip()
    root = Path(a.frames)
    J = json.loads((root / 'frames.json').read_text())
    K = np.array(J['Kc'], float)
    T_bc = body_to_camera()
    frames = [f for f in J['frames'] if f.get('depth')]
    rng = np.random.default_rng(0)
    epoch, seq, step = int(time.time()) % 1_000_000, 0, 1 / a.rate   # 재생마다 새 epoch (서버는 같은 epoch 의 seq 되돌림을 409 로 막음)
    while True:
        counts = {}
        t0 = time.time()
        for n, f in enumerate(frames):
            wait = t0 + n * step - time.time()
            if wait > 0:
                time.sleep(wait)
            now = datetime.now(timezone.utc).isoformat()
            seq += 1
            x, y, z, w = f['quat_xyzw']
            yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
            Tb = np.eye(4)
            Tb[:3, :3], Tb[:3, 3] = qR(x, y, z, w), f['pos']
            P = odom_points(np.load(root / 'depth' / f"{f['i']:06d}.npy"), K, Tb, T_bc, rng)
            base = dict(version='media/1', robot=a.robot, epoch=epoch, episode_id=None, seq=seq, captured_at=now)
            lid = dict(base, t='media.points', channel='lidar', source='l1', frame='odom', map_version_id=None,
                       pose=dict(x=float(f['pos'][0]), y=float(f['pos'][1]), z=float(f['pos'][2]), yaw=float(yaw)),
                       count=len(P), truncated=False, encoding='xyz_f32le', byte_length=len(P) * 12)
            c = post(a.server, 'lidar', token, lid, base64.b64encode(P.tobytes()).decode())
            counts[f'lidar {c}'] = counts.get(f'lidar {c}', 0) + 1
            buf = io.BytesIO()
            Image.open(root / 'rgb' / f"{f['i']:06d}.jpg").convert('RGB').resize(SIZE, Image.BILINEAR).save(buf, 'JPEG', quality=80)
            rgb = dict(base, t='media.video', channel='rgb', source='go2_front', frame='go2_front_camera', mime='image/jpeg',
                       width=SIZE[0], height=SIZE[1], jpeg=base64.b64encode(buf.getvalue()).decode())
            c = post(a.server, 'rgb', token, rgb, None)
            counts[f'rgb {c}'] = counts.get(f'rgb {c}', 0) + 1
            if n % 50 == 0:
                print(json.dumps(dict(frame=f['i'], epoch=epoch, points=len(P), **counts)), flush=True)
        if not a.loop:
            break
        epoch += 1   # 처음부터 다시 = 새 오돔 출처 (작업자가 지도를 비우고 새로 쌓는지 봄)


if __name__ == '__main__':
    main()
