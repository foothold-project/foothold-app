"""Deterministic independent JPEG/optical-flow identity experiment."""
import json
import sys
from pathlib import Path
import cv2
import numpy as np
from apps.server.fh_server.detect import matching_person
from apps.server.fh_server.detect_worker import PersonTracks, person_appearance

cv2.setNumThreads(1)

def params(seed):
    rng = np.random.default_rng(seed)
    # Both subjects wear identical textured outerwear. Only the inset upper marking changes.
    texture = rng.integers(23, 235, (155, 112, 3), dtype=np.uint8)
    base = np.array([45, 105, 175]) + rng.integers(-20, 21, 3)
    stripe = np.array([171, 65, 39]) + rng.integers(-20, 21, 3)
    delta = rng.integers(15, 46)
    return texture, base, stripe, delta, int(rng.integers(4, 11)), int(rng.integers(81, 98)), int(rng.integers(3, 8))

def picture(spec, center, depth, change):
    texture, base, stripe, delta, period, quality, _ = spec
    pic = np.full((360, 640, 3), 31, dtype=np.uint8)
    pic[102:257, center-56:center+56] = texture
    yy, xx = np.indices((57, 34))
    mask = yy // period % 2 == 0
    if change == 'direction':
        mask = xx // period % 2 == 0
    elif change == 'phase':
        mask = (yy + period // 2) // period % 2 == 0
    elif change == 'color':
        stripe = np.clip(stripe + np.array([delta, 0, -delta]), 0, 255)
    elif change == 'color_strong':
        stripe = np.array([40, 155, 48])
    pic[52:109, center-17:center+17] = np.where(mask[...,None], base, stripe)
    ok, jpg = cv2.imencode('.jpg', pic, [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    image = cv2.imdecode(jpg, cv2.IMREAD_COLOR)
    bounds = ((center-56)/640, 40/360, (center+56)/640, 330/360)
    box = dict(zip(('x0','y0','x1','y1'), bounds), m=depth, label='사람', score=.99)
    box['appearance'] = person_appearance(cv2, np, image, bounds)
    return image, box, jpg

def trial(seed, change):
    spec = params(seed)
    tracker = PersonTracks(cv2, np)
    key = ('synthetic', 'go2_front', 1)
    a, original, raw_a = picture(spec, 320, 3.1, 'same')
    b, replacement, raw_b = picture(spec, 320+spec[-1], 3.2, change)
    tracker.update(key, 1., a, [original])
    assert original.get('track')
    tracker.update(key, 1.08, b, [replacement])
    matched = matching_person([replacement], original) is replacement
    return matched, raw_a, raw_b

if __name__ == '__main__':
    out = Path(sys.argv[1])
    results = {}
    for change in ('same', 'direction', 'phase', 'color', 'color_strong'):
        matches = [seed for seed in range(73060, 73156) if trial(seed, change)[0]]
        results[change] = dict(trials=96, matches=len(matches), sample=matches[:10])
        if change != 'same' and matches:
            _, a, b = trial(matches[0], change)
            (out / f'{change}-before.jpg').write_bytes(a.tobytes())
            (out / f'{change}-after.jpg').write_bytes(b.tobytes())
    print(json.dumps(results, indent=2))
