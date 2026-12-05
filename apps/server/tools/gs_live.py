"""지도 없는 실기의 조종 「지도」 칸 배경 = 카메라 RGB-D + 오돔으로 키우는 3DGS 작업자 (팀장 12/05 22:40).

    python gs_live.py <frames_dir> <files_root> <org_id> <robot_id> [--realtime] [--every 5] [--iters 60]

frames_dir = frames.json + rgb/NNNNNN.jpg + depth/NNNNNN.npy (컬러에 맞춘 미터 깊이). 녹화 (rosbag) 에서 뽑는 길은
/home/jay/data/foothold/owner-0124/gs3d-2205/tools/extract.py (기술 시험 REPORT.md 2 절). 살아 있는 로봇에서 키프레임을 받는 길은 다음 단계.

키프레임마다 (기본 10 fps 중 5 장마다 = 2 Hz):
  1. 지금 지도에 대고 포즈를 맞춘다 (색 + 깊이 오차 · 오돔 표류 보정을 다음 키프레임으로 넘김)
  2. 지도가 비어 보이는 픽셀에만 깊이로 새 가우시안을 넣는다
  3. 이번 + 최근 30 키프레임에서 뽑아 짧게 최적화하고 거의 투명한 것을 버린다
그리고 PUBLISH_S 마다 <files_root>/live-splat/<org>/<robot>/live.splat (32 B 가우시안) + live.json 을 새 파일 → 이름 바꾸기로 갈아 끼운다.
내보내는 좌표는 「지금 표류 보정의 역」 을 곱한 로봇 오돔 틀 = 웹이 그리는 로봇 자리 (media.points frame 'odom') 와 로봇 둘레가 맞는다.

잰 값 (11/19 녹화 141 초, RTX 5080 한 장): 키프레임 갱신 중앙 221 ms · p95 245 ms, 가우시안 9 만, GPU 360 MiB, 보류 프레임 PSNR 21.4.
카메라 → 몸 외부값은 실측 전 (바닥 평면 맞춤 36° 아래 · 앞 0.30 m · 위 0.05 m). 실측하면 FH_GS_CAM 으로 바꾼다.
필요: torch · gsplat (서버 GPU 환경). 웹 서버 프로세스에서 부르지 않는다 (따로 띄우는 작업자).
"""
import argparse
import json
import math
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image

try:  # GPU 작업자 환경에만 있음. to_splat · publish 는 numpy 만으로 (서버 시험)
    import torch
    import torch.nn.functional as Fn
except ImportError:
    torch = Fn = None

LIVE_DIR = 'live-splat'   # fh_server/live_splat.py 와 같은 자리
PUBLISH_S = 1.0


def qR(x, y, z, w):
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def body_to_camera():
    """몸 (base_link) → 카메라 광학 틀 (z 앞 · x 오른쪽 · y 아래). FH_GS_CAM = "pitch_deg,x,z" (기본 36,0.30,0.05)."""
    pitch, x, z = (float(v) for v in os.environ.get('FH_GS_CAM', '36,0.30,0.05').split(','))
    p = math.radians(pitch)
    R_body_opt = np.array([[0, 0, 1], [-1, 0, 0], [0, -1, 0]], float)
    Ry = np.array([[math.cos(p), 0, math.sin(p)], [0, 1, 0], [-math.sin(p), 0, math.cos(p)]])
    T = np.eye(4)
    T[:3, :3], T[:3, 3] = Ry @ R_body_opt, [x, 0, z]
    return T


def to_splat(means, log_scales, quats, opac_logit, rgb_logit):
    """antimatter15 .splat: xyz f32 · scale f32 ×3 · rgba u8 · rot u8 ×4 (w x y z, (q·128)+128). 불투명한 것부터."""
    m = means.astype(np.float32)
    s = np.exp(log_scales).astype(np.float32)
    a = 1 / (1 + np.exp(-opac_logit[:, 0]))
    c = 1 / (1 + np.exp(-rgb_logit))
    q = quats / np.linalg.norm(quats, axis=1, keepdims=True)
    order = np.argsort(-a * np.prod(s, axis=1) ** (1 / 3))
    rec = np.zeros(len(m), dtype=[('p', '<f4', 3), ('s', '<f4', 3), ('c', 'u1', 4), ('r', 'u1', 4)])
    rec['p'], rec['s'] = m[order], s[order]
    rec['c'] = np.clip(np.concatenate([c, a[:, None]], 1)[order] * 255 + .5, 0, 255).astype(np.uint8)
    rec['r'] = np.clip(q[order] * 128 + 128, 0, 255).astype(np.uint8)
    return rec.tobytes()


def publish(out: Path, data: bytes, gaussians: int):
    out.mkdir(parents=True, exist_ok=True)
    tmp = out / f'.live.splat.{os.getpid()}'
    tmp.write_bytes(data)
    os.replace(tmp, out / 'live.splat')
    meta = out / f'.live.json.{os.getpid()}'
    meta.write_text(json.dumps(dict(frame='odom', gaussians=gaussians, updated_at=datetime.now(timezone.utc).isoformat())))
    os.replace(meta, out / 'live.json')


class LiveSplat:
    def __init__(self, K, size=(320, 240), stride=2, iters=60, pose_iters=40, device='cuda'):
        from gsplat import rasterization
        self.raster, self.dev = rasterization, device
        self.W, self.H = size
        self.K = np.array(K, float)
        self.K[0] *= self.W / 640
        self.K[1] *= self.H / 480
        self.Kt = torch.tensor(self.K, dtype=torch.float32, device=device)[None]
        self.stride, self.iters, self.pose_iters = stride, iters, pose_iters
        self.T_bc = body_to_camera()
        self.p = {k: torch.empty(0, n, device=device) for k, n in [('means', 3), ('scales', 3), ('quats', 4), ('opac', 1), ('rgb', 3)]}
        self.corr = torch.eye(4, device=device)   # 세계 보정: c2w = corr @ c2w_odom
        self.kfs = []
        self.lr = dict(means=8e-4, scales=5e-3, quats=1e-3, opac=5e-2, rgb=1e-2)

    def render(self, vm):
        q = Fn.normalize(self.p['quats'], dim=-1)
        c, a, _ = self.raster(self.p['means'], q, torch.exp(self.p['scales']), torch.sigmoid(self.p['opac'][:, 0]),
                              torch.sigmoid(self.p['rgb']), vm[None], self.Kt, self.W, self.H, packed=False, render_mode='RGB+ED')
        return c[0, ..., :3], c[0, ..., 3], a[0, ..., 0]

    def se3(self, xi):
        w, t = xi[:3], xi[3:]
        th = w.norm() + 1e-9
        kx = torch.zeros(3, 3, device=self.dev)
        kx[0, 1], kx[0, 2], kx[1, 0], kx[1, 2], kx[2, 0], kx[2, 1] = -w[2], w[1], w[2], -w[0], -w[1], w[0]
        R = torch.eye(3, device=self.dev) + torch.sin(th) / th * kx + (1 - torch.cos(th)) / th ** 2 * kx @ kx
        return torch.cat([torch.cat([R, t[:, None]], 1), torch.tensor([[0., 0, 0, 1]], device=self.dev)], 0)

    def add(self, rgb_u8, depth_m, pos, quat_xyzw):
        """키프레임 하나. 돌려주는 것 = 걸린 초."""
        dev, W, H = self.dev, self.W, self.H
        t0 = time.time()
        img = torch.tensor(np.asarray(Image.fromarray(rgb_u8).resize((W, H), Image.BILINEAR)), dtype=torch.float32, device=dev) / 255
        k = max(1, round(depth_m.shape[1] / W))
        d = Fn.max_pool2d(torch.tensor(depth_m, dtype=torch.float32)[None, None], 2 * k, k)
        dep = Fn.interpolate(d, (H, W), mode='nearest')[0, 0].to(dev)   # 0 = 구멍 · 격자 구멍 메우기
        Tb = np.eye(4)
        Tb[:3, :3], Tb[:3, 3] = qR(*quat_xyzw), pos
        c2w_odom = torch.tensor(Tb @ self.T_bc, dtype=torch.float32, device=dev)
        vm = torch.linalg.inv(self.corr @ c2w_odom)
        if len(self.p['means']) and self.pose_iters:
            xi = torch.zeros(6, device=dev, requires_grad=True)
            op = torch.optim.Adam([xi], lr=2e-3)
            for _ in range(self.pose_iters):
                v = torch.linalg.inv(self.se3(xi) @ self.corr @ c2w_odom)
                c, z, a = self.render(v)
                m = (a > .9).float()
                loss = ((c - img).abs() * m[..., None]).mean() + .5 * ((z - dep).abs() * m * (dep > 0)).mean()
                op.zero_grad()
                loss.backward()
                op.step()
            with torch.no_grad():
                self.corr = self.se3(xi) @ self.corr
                vm = torch.linalg.inv(self.corr @ c2w_odom)
        with torch.no_grad():
            alpha = self.render(vm)[2] if len(self.p['means']) else torch.zeros(H, W, device=dev)
            vv, uu = torch.meshgrid(torch.arange(0, H, self.stride, device=dev), torch.arange(0, W, self.stride, device=dev), indexing='ij')
            z = dep[vv, uu]
            ok = (z > .1) & (z < 4.) & (alpha[vv, uu] < .6)
            vv, uu, z = vv[ok], uu[ok], z[ok]
            if len(z):
                K = self.K
                Pc = torch.stack([(uu - K[0, 2]) / K[0, 0] * z, (vv - K[1, 2]) / K[1, 1] * z, z, torch.ones_like(z)], 1)
                col = img[vv, uu].clamp(.02, .98)
                new = dict(means=(torch.linalg.inv(vm) @ Pc.T).T[:, :3], scales=torch.log(z * self.stride / K[0, 0] * .7)[:, None].repeat(1, 3),
                           quats=torch.tensor([1., 0, 0, 0], device=dev).repeat(len(z), 1), opac=torch.full((len(z), 1), 2., device=dev),
                           rgb=torch.log(col / (1 - col)))
                for key in self.p:
                    self.p[key] = torch.cat([self.p[key].detach(), new[key]])
        self.kfs.append((img, dep, vm))
        for key in self.p:
            self.p[key].requires_grad_(True)
        opt = torch.optim.Adam([{'params': [self.p[key]], 'lr': self.lr[key]} for key in self.p])
        rng = np.random.default_rng(len(self.kfs))
        for it in range(self.iters):
            j = len(self.kfs) - 1 if it % 2 == 0 else int(rng.integers(max(0, len(self.kfs) - 30), len(self.kfs)))
            gi, gd, gv = self.kfs[j]
            c, z, _ = self.render(gv)
            loss = (c - gi).abs().mean() + .2 * ((c - gi) ** 2).mean() + .3 * ((z - gd).abs() * (gd > 0)).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            keep = torch.sigmoid(self.p['opac'][:, 0]) > .02
            for key in self.p:
                self.p[key] = self.p[key][keep].detach()
        if len(self.kfs) > 60:
            self.kfs = self.kfs[-60:]
        torch.cuda.synchronize()
        return time.time() - t0

    def export(self):
        """지금 지도를 로봇 오돔 틀로 (보정의 역): 로봇 둘레가 웹의 로봇 자리와 맞는다."""
        with torch.no_grad():
            inv = torch.linalg.inv(self.corr)
            m = (inv[:3, :3] @ self.p['means'].T).T + inv[:3, 3]
            R = inv[:3, :3].cpu().numpy()
            q = Fn.normalize(self.p['quats'], dim=-1).cpu().numpy()
            # 회전 합치기: 가우시안 회전 앞에 보정 회전을 곱함
            w = math.sqrt(max(1e-12, 1 + R[0, 0] + R[1, 1] + R[2, 2])) / 2
            r = np.array([w, (R[2, 1] - R[1, 2]) / (4 * w), (R[0, 2] - R[2, 0]) / (4 * w), (R[1, 0] - R[0, 1]) / (4 * w)])
            qw = np.stack([r[0] * q[:, 0] - r[1] * q[:, 1] - r[2] * q[:, 2] - r[3] * q[:, 3],
                           r[0] * q[:, 1] + r[1] * q[:, 0] + r[2] * q[:, 3] - r[3] * q[:, 2],
                           r[0] * q[:, 2] - r[1] * q[:, 3] + r[2] * q[:, 0] + r[3] * q[:, 1],
                           r[0] * q[:, 3] + r[1] * q[:, 2] - r[2] * q[:, 1] + r[3] * q[:, 0]], 1)
            return to_splat(m.cpu().numpy(), self.p['scales'].cpu().numpy(), qw, self.p['opac'].cpu().numpy(), self.p['rgb'].cpu().numpy())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('frames')
    ap.add_argument('files_root')
    ap.add_argument('org_id')
    ap.add_argument('robot_id')
    ap.add_argument('--realtime', action='store_true', help='녹화를 실제 시간대로 흘림 (살아 있는 로봇 흉내)')
    ap.add_argument('--loop', action='store_true', help='--realtime 으로 끝까지 가면 처음부터 새 지도')
    ap.add_argument('--every', type=int, default=5)
    ap.add_argument('--iters', type=int, default=60)
    a = ap.parse_args()
    root = Path(a.frames)
    J = json.loads((root / 'frames.json').read_text())
    frames = [f for f in J['frames'] if f.get('depth')]
    out = Path(a.files_root) / LIVE_DIR / a.org_id / a.robot_id
    while True:
        gs = LiveSplat(J['Kc'], iters=a.iters)
        start, last_pub, t_first = time.time(), 0., frames[0]['t_cam']
        for n, f in enumerate(frames):
            if n % a.every:
                continue
            if a.realtime:
                wait = (f['t_cam'] - t_first) - (time.time() - start)
                if wait > 0:
                    time.sleep(wait)
            rgb = np.asarray(Image.open(root / 'rgb' / f"{f['i']:06d}.jpg").convert('RGB'))
            dep = np.load(root / 'depth' / f"{f['i']:06d}.npy")
            dt = gs.add(rgb, dep, f['pos'], f['quat_xyzw'])
            if time.time() - last_pub >= PUBLISH_S:
                data = gs.export()
                publish(out, data, len(data) // 32)
                last_pub = time.time()
                print(json.dumps(dict(frame=f['i'], update_ms=round(dt * 1000), gaussians=len(data) // 32, bytes=len(data))), flush=True)
        data = gs.export()
        publish(out, data, len(data) // 32)
        if not (a.realtime and a.loop):
            break


if __name__ == '__main__':
    main()
