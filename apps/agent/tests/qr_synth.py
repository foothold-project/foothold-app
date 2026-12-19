"""합성 폰 QR 프레임 (1920x1080 JPEG): QR 변 = 높이의 10~25 %, 기울기 · 원근 · 모아레 · 밝기 · 흐림 · JPEG."""
import numpy as np, cv2, qrcode, base64, json, random

def qr_img(text, box=4):
    q = qrcode.QRCode(box_size=box, border=2, error_correction=qrcode.constants.ERROR_CORRECT_M)
    q.add_data(text); q.make(fit=True)
    return np.array(q.make_image().convert('L'))

def texts(rng):
    code = ''.join(rng.choice('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-') for _ in range(24))
    offer = 'foothold-offer:' + code
    body = json.dumps({'v': 1, 'server': 'https://foothold.example.kr:8830', 'code': code, 'ssid': 'chosun-lab-5G', 'psk': 'abcd1234efgh'})
    setup = 'foothold-setup:' + base64.urlsafe_b64encode(body.encode()).decode().rstrip('=')
    return offer, setup

def frame(text, rng, frac):
    H, W = 1080, 1920
    bg = np.clip(rng.normal(105, 25, (H // 8, W // 8)), 0, 255).astype(np.uint8)
    img = cv2.resize(bg, (W, H), interpolation=cv2.INTER_CUBIC).astype(np.float32)
    q = qr_img(text).astype(np.float32)
    side = int(H * frac)
    q = cv2.resize(q, (side, side), interpolation=cv2.INTER_NEAREST)
    # 폰 화면: QR 주위 흰 여백 + 검은 테
    pad = side // 6
    scr = np.full((side + 2 * pad, side + 2 * pad), 245, np.float32); scr[pad:pad + side, pad:pad + side] = q * (235 / 255) + 10
    ph = cv2.copyMakeBorder(scr, pad // 2, pad * 3, pad // 3, pad // 3, cv2.BORDER_CONSTANT, value=20)
    h, w = ph.shape
    # 화면 밝기 (폰 밝기 · 노출)
    gain = rng.uniform(.55, 1.15); ph = ph * gain + rng.uniform(-20, 30)
    # 모아레
    yy, xx = np.mgrid[0:h, 0:w]
    f = rng.uniform(.25, .45); ang = rng.uniform(0, np.pi)
    ph = ph * (1 + rng.uniform(.04, .12) * np.sin(f * (xx * np.cos(ang) + yy * np.sin(ang))))
    # 원근 · 기울기
    cx, cy = rng.uniform(.3, .7) * W, rng.uniform(.3, .7) * H
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    rot = np.deg2rad(rng.uniform(-25, 25)); sk = rng.uniform(-.15, .15)
    pts = np.float32([[-w / 2, -h / 2], [w / 2, -h / 2 * (1 + sk)], [w / 2, h / 2 * (1 + sk)], [-w / 2, h / 2]])
    R = np.array([[np.cos(rot), -np.sin(rot)], [np.sin(rot), np.cos(rot)]])
    dst = (pts @ R.T + [cx, cy]).astype(np.float32)
    M = cv2.getPerspectiveTransform(src, dst)
    mask = cv2.warpPerspective(np.ones_like(ph), M, (W, H))
    warped = cv2.warpPerspective(ph, M, (W, H))
    img = img * (1 - mask) + warped * mask
    img = cv2.GaussianBlur(img, (0, 0), rng.uniform(.6, 2.0))
    img = img + rng.normal(0, rng.uniform(2, 7), img.shape)
    img = cv2.cvtColor(np.clip(img, 0, 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)
    ok, data = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, int(rng.uniform(60, 90))])
    return data.tobytes()

def make(n=60, seed=1, with_frac=False, frac=(.10, .25)):
    rng = random.Random(seed); nrng = np.random.default_rng(seed)
    class R:  # numpy+random 섞기
        def uniform(self, a, b): return rng.uniform(a, b)
        def normal(self, m, s, size): return nrng.normal(m, s, size)
        def choice(self, s): return rng.choice(s)
    r = R(); out = []
    for i in range(n):
        offer, setup = texts(r)
        text = offer if i % 2 == 0 else setup
        frac_v = r.uniform(*frac)
        out.append((text, frame(text, r, frac_v), frac_v) if with_frac else (text, frame(text, r, frac_v)))
    return out
