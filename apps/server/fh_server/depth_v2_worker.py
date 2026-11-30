"""Depth Anything V2 Small worker, run by FH_DEPTH_V2_PYTHON (torch, CUDA, OpenCV); never imported by the server.

stdin  : [u32 n][json {width, height, depth, low, high}] [u32 n][front JPEG] ([u32 n][D435i colour JPEG])
stdout : [u32 n][json {ok, ms, centre_m}] [u32 n][Spectral_r JPEG]   (first message: {ready, device, load_ms})
The D435i JPEG is the agent's TURBO colour of metres between low and high (agent depth/convert.py
colour_jpeg); its centre patch is read back to metres through the same colour table.
"""
import argparse
import json
import struct
import sys
import time

U32 = struct.Struct('!I')


def send(out, meta, blob=None):
    raw = json.dumps(meta).encode()
    out.write(U32.pack(len(raw)) + raw)
    if blob is not None:
        out.write(U32.pack(len(blob)) + blob)
    out.flush()


def receive(stream):
    head = stream.read(4)
    if len(head) != 4:
        return None
    size, = U32.unpack(head)
    if size > 4*1024*1024:
        raise ValueError('message too large')
    data = stream.read(size)
    if len(data) != size:
        return None
    return data


def turbo_metres(cv2, np, jpeg, low, high):
    """Median metres of the centre patch of an agent TURBO depth JPEG; None if mostly invalid or out of range."""
    image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None
    height, width = image.shape[:2]
    half = max(2, min(width, height) // 24)
    patch = image[height//2-half:height//2+half+1, width//2-half:width//2+half+1].reshape(-1, 3).astype(np.int32)
    table = cv2.applyColorMap(np.arange(256, dtype=np.uint8).reshape(256, 1), cv2.COLORMAP_TURBO).reshape(256, 3).astype(np.int32)
    distance = ((patch[:, None, :] - table[None, :, :]) ** 2).sum(-1)
    index = distance.argmin(1)
    valid = (patch.max(1) > 24) & (index > 0)   # agent paints invalid black; index 0 is at or beyond high
    if valid.sum() * 2 < len(patch):
        return None
    return float(high - np.median(index[valid]) / 255 * (high - low))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', required=True)
    parser.add_argument('--ckpt', required=True)
    parser.add_argument('--size', type=int, default=308)
    parser.add_argument('--fake', action='store_true', help='tests: echo the front JPEG, no torch')
    args = parser.parse_args()
    stdin, out = sys.stdin.buffer, sys.stdout.buffer
    sys.stdout = sys.stderr   # library prints must not corrupt the frame stream
    started = time.perf_counter()
    if args.fake:
        send(out, dict(ready=True, device='fake', load_ms=0))
        while (meta := receive(stdin)) is not None:
            meta = json.loads(meta)
            rgb = receive(stdin)
            depth = receive(stdin) if meta['depth'] else None
            send(out, dict(ok=True, ms=0., centre_m=1.5 if depth else None), rgb)
        return
    try:
        import cv2
        import numpy as np
        import torch
        if not torch.cuda.is_available():
            raise RuntimeError('CUDA unavailable')
        sys.path.insert(0, args.repo)
        from depth_anything_v2.dpt import DepthAnythingV2
        model = DepthAnythingV2(encoder='vits', features=64, out_channels=[48, 96, 192, 384])
        model.load_state_dict(torch.load(args.ckpt, map_location='cpu', weights_only=True))
        model = model.to('cuda').eval()
        try:
            import matplotlib
            lut = (matplotlib.colormaps['Spectral_r'](np.linspace(0, 1, 256))[:, :3] * 255).astype(np.uint8)[:, ::-1]
        except Exception:
            lut = cv2.applyColorMap(np.arange(256, dtype=np.uint8).reshape(256, 1), cv2.COLORMAP_TURBO).reshape(256, 3)
        with torch.inference_mode():
            model.infer_image(np.zeros((360, 640, 3), np.uint8), args.size)
        torch.cuda.synchronize()
    except Exception as exc:
        send(out, dict(ready=False, error=type(exc).__name__ + ': ' + str(exc)[:200]))
        return 3
    send(out, dict(ready=True, device=torch.cuda.get_device_name(), load_ms=round((time.perf_counter()-started)*1000)))
    while (meta := receive(stdin)) is not None:
        meta = json.loads(meta)
        rgb = receive(stdin)
        depth = receive(stdin) if meta['depth'] else None
        try:
            begin = time.perf_counter()
            image = cv2.imdecode(np.frombuffer(rgb, np.uint8), cv2.IMREAD_COLOR)
            if image is None:
                raise ValueError('front JPEG decode failed')
            with torch.inference_mode():
                relative = model.infer_image(image, args.size)
            span = float(relative.max() - relative.min())
            index = ((relative - relative.min()) / (span or 1.) * 255).astype(np.uint8)
            coloured = lut[index]
            for quality in (80, 65, 50, 35, 20):
                ok, encoded = cv2.imencode('.jpg', coloured, [cv2.IMWRITE_JPEG_QUALITY, quality])
                if ok and len(encoded) <= 65536:
                    break
            else:
                raise ValueError('depth_v2 JPEG exceeds bounds')
            centre = turbo_metres(cv2, np, depth, meta['low'], meta['high']) if depth else None
            send(out, dict(ok=True, ms=round((time.perf_counter()-begin)*1000, 1), centre_m=centre), encoded.tobytes())
        except Exception as exc:
            send(out, dict(ok=False, error=type(exc).__name__), b'')
    return 0


if __name__ == '__main__':
    sys.exit(main())
