"""YOLOE-26s open-vocabulary detector, run by FH_DETECT_PYTHON (torch, CUDA, ultralytics); never imported by the server.

stdin  : [u32 n][json {width, height, depth, low, high, source}] [u32 n][front JPEG] ([u32 n][D435i TURBO JPEG])
stdout : [u32 n][json {ok, ms, boxes:[{label, score, x0, y0, x1, y1, m}]}]   (first message: {ready, device, load_ms})
Labels are the Korean names of VOCAB (detect.py passes the table on the command line as JSON). The model only sees
the English prompts. m: median D435i metres inside the box, mapped from the front camera by the two fields of view
(no extrinsic exists: both look forward from the head, so the bearing is shared and the offset is ignored).
"""
import argparse
import json
import math
import struct
import sys
import time

U32 = struct.Struct('!I')
# Fields of view in degrees (horizontal, vertical). D435i: Intel datasheet. go2_front: Go2 front camera, not measured
# on our robot (detect-2216 REPORT 미확인), used only when the front picture is the Go2 camera.
MAX_AREA = .6
FOV = {'d435i_rgb': (69.0, 42.0), 'go2_front': (120.0, 90.0), 'depth': (87.0, 58.0)}


def send(out, meta):
    raw = json.dumps(meta).encode()
    out.write(U32.pack(len(raw)) + raw)
    out.flush()


def receive(stream):
    head = stream.read(4)
    if len(head) != 4:
        return None
    size, = U32.unpack(head)
    if size > 4*1024*1024:
        raise ValueError('message too large')
    data = stream.read(size)
    return data if len(data) == size else None


def to_depth(u, v, source):
    """0..1 point on the front picture → 0..1 point on the D435i depth picture (shared bearing)."""
    fh, fv = FOV.get(source, FOV['d435i_rgb'])
    dh, dv = FOV['depth']
    du = .5 + (u - .5) * math.tan(math.radians(fh / 2)) / math.tan(math.radians(dh / 2))
    dv_ = .5 + (v - .5) * math.tan(math.radians(fv / 2)) / math.tan(math.radians(dv / 2))
    return du, dv_


def box_metres(cv2, np, depth_bgr, table, box, source, low, high):
    """Median metres of the middle half of the box on the TURBO depth picture; None when mostly invalid."""
    x0, y0, x1, y1 = box
    cx, cy, hw, hh = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 4, (y1 - y0) / 4
    a, b = to_depth(cx - hw, cy - hh, source), to_depth(cx + hw, cy + hh, source)
    height, width = depth_bgr.shape[:2]
    c0, c1 = sorted((int(np.clip(a[0], 0, 1) * width), int(np.clip(b[0], 0, 1) * width)))
    r0, r1 = sorted((int(np.clip(a[1], 0, 1) * height), int(np.clip(b[1], 0, 1) * height)))
    patch = depth_bgr[r0:max(r1, r0 + 1), c0:max(c1, c0 + 1)].reshape(-1, 3).astype(np.int32)
    if len(patch) == 0:
        return None
    if len(patch) > 400:
        patch = patch[np.linspace(0, len(patch) - 1, 400).astype(int)]
    index = ((patch[:, None, :] - table[None, :, :]) ** 2).sum(-1).argmin(1)
    valid = (patch.max(1) > 24) & (index > 0)   # agent paints invalid black; index 0 is at or beyond high
    if valid.sum() * 3 < len(patch):
        return None
    return round(float(high - np.median(index[valid]) / 255 * (high - low)), 2)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--weights', required=True)
    parser.add_argument('--vocab', required=True, help='JSON [[korean, english], ...]')
    parser.add_argument('--conf', type=float, default=.4)   # detect-2216: .3 kept whole-picture desk · computer boxes
    parser.add_argument('--fake', action='store_true', help='tests: one fixed box, no torch')
    args = parser.parse_args()
    vocab = json.loads(args.vocab)
    stdin, out = sys.stdin.buffer, sys.stdout.buffer
    sys.stdout = sys.stderr   # library prints must not corrupt the frame stream
    started = time.perf_counter()
    if args.fake:
        send(out, dict(ready=True, device='fake', load_ms=0))
        while (meta := receive(stdin)) is not None:
            meta = json.loads(meta)
            receive(stdin)
            if meta['depth']:
                receive(stdin)
            send(out, dict(ok=True, ms=0., boxes=[dict(label=vocab[0][0], score=.9, x0=.4, y0=.4, x1=.6, y1=.8,
                                                      m=1.5 if meta['depth'] else None)]))
        return 0
    try:
        import cv2
        import numpy as np
        import torch
        from ultralytics import YOLOE
        if not torch.cuda.is_available():
            raise RuntimeError('CUDA unavailable')
        model = YOLOE(args.weights)
        prompts = [english for _, english in vocab]
        model.set_classes(prompts, model.get_text_pe(prompts))
        model.predict(np.zeros((360, 640, 3), np.uint8), imgsz=640, half=True, verbose=False, device=0)
        table = cv2.applyColorMap(np.arange(256, dtype=np.uint8).reshape(256, 1), cv2.COLORMAP_TURBO).reshape(256, 3).astype(np.int32)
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
            height, width = image.shape[:2]
            result = model.predict(image, imgsz=640, half=True, verbose=False, device=0, conf=args.conf, max_det=32)[0]
            coloured = cv2.imdecode(np.frombuffer(depth, np.uint8), cv2.IMREAD_COLOR) if depth else None
            boxes = []
            for cls, score, (x0, y0, x1, y1) in zip(result.boxes.cls.tolist(), result.boxes.conf.tolist(),
                                                    result.boxes.xyxy.tolist()):
                box = (min(max(x0 / width, 0.), 1.), min(max(y0 / height, 0.), 1.),
                       min(max(x1 / width, 0.), 1.), min(max(y1 / height, 0.), 1.))
                if (box[2] - box[0]) * (box[3] - box[1]) > MAX_AREA:
                    continue   # a box over most of the picture was a wall · floor · blur in the Go2 X recording
                metres = (box_metres(cv2, np, coloured, table, box, meta.get('source'), meta['low'], meta['high'])
                          if coloured is not None else None)
                boxes.append(dict(label=vocab[int(cls)][0], score=round(float(score), 3),
                                  **{k: round(v, 4) for k, v in zip(('x0', 'y0', 'x1', 'y1'), box)},
                                  m=metres if metres and metres > 0 else None))
            send(out, dict(ok=True, ms=round((time.perf_counter()-begin)*1000, 1), boxes=boxes))
        except Exception as exc:
            send(out, dict(ok=False, error=type(exc).__name__))
    return 0


if __name__ == '__main__':
    sys.exit(main())
