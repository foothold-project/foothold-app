"""Front camera detector, run by FH_DETECT_PYTHON (torch, CUDA, rfdetr · ultralytics, transformers for OWLv2); never
imported by the server.

--backend rfdetr: RF-DETR-S (COCO 80, CUDA graph, FP16). --backend yoloe: YOLOE-26s with the English prompts.
--owl <folder>: OWLv2-B/16 ensemble, run only for a picture whose meta carries query [korean, english] (voice go_to).
stdin  : [u32 n][json {width, height, depth, low, high, source, query, track_key, track_at, track_depth}]
         [u32 n][front JPEG] ([u32 n][D435i TURBO JPEG])
stdout : [u32 n][json {ok, ms, boxes:[{label, score, x0, y0, x1, y1, m}]}]   (first message: {ready, device, load_ms})
Labels are the Korean names of the vocab table (detect.py passes it on the command line as JSON). The models only
see the English names. m: median D435i metres inside the box, mapped from the front camera by the two fields of view
(no extrinsic exists: both look forward from the head, so the bearing is shared and the offset is ignored).
"""
import argparse
from dataclasses import dataclass
import json
import math
import struct
import sys
import time
from uuid import uuid4

U32 = struct.Struct('!I')
# Fields of view in degrees (horizontal, vertical). D435i: Intel datasheet. go2_front: Go2 front camera, not measured
# on our robot (detect-2216 REPORT 미확인), used only when the front picture is the Go2 camera.
MAX_AREA = .6
OWL_MAX = 5   # OWLv2 boxes per picture after NMS (one name, so a few at most)
# RF-DETR class_id is the original COCO category id (1..90 with gaps), checked on f03570: suitcase = 33.
COCO_IDS = (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27, 28, 31, 32, 33,
            34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61,
            62, 63, 64, 65, 67, 70, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 84, 85, 86, 87, 88, 89, 90)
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


def torso_bounds(shape, box):
    height, width = shape[:2]
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    return (int(width * (x0 + .27 * w)), int(height * (y0 + .28 * h)),
            int(width * (x0 + .73 * w)), int(height * (y0 + .58 * h)))


def person_appearance(cv2, np, image, box):
    """Coarse clothing colors from the inner torso, downweighted by excluding its edges."""
    x0, y0, x1, y1 = torso_bounds(image.shape, box)
    return color_histogram(cv2, np, image[y0:y1, x0:x1])


def color_histogram(cv2, np, patch):
    if min(patch.shape[:2]) < 6:
        return None
    hue, saturation, value = cv2.split(cv2.cvtColor(patch, cv2.COLOR_BGR2HSV))
    colorful = (saturation >= 48) & (value >= 32)
    # OpenCV hue wraps at 180. Center a bin on red so small shifts across that seam stay in it.
    hue_bin = ((hue.astype(np.int16) + 11) % 180) * 8 // 180
    bins = np.where(colorful, hue_bin, 8 + value.astype(np.int16) // 64)
    return (np.bincount(bins.ravel(), minlength=12) / bins.size).round(4).tolist()


TRACK_MAX_GAP_S = .5
# 따라와 12 차: 깊이로 잰 자리는 이만큼까지 오래돼도 RGB 광류로 이어 간다 (확인은 여전히 새 깊이 + 외형이 있어야
# 하고, 자리 비교 여유는 TRACK_MAX_GAP_S 몫으로 묶는다). 에이전트는 인계 표식 뒤 0.5 s 넘어서야 깊이를 내주므로
# 0.5 s 로는 첫 사람 ID 를 잃어 not_seen 이었다. 14 차: 첫 자리는 인계 전에 잰 것이라 인계 지연 (250 ms) 만큼 더 늙는다.
# 따라와 탐지 대기 FOLLOW_WAIT_S (2.0 s) 에 인계 몫 1.0 s 를 더한다.
TRACK_DEPTH_GAP_S = 3.
TRACK_MIN_POINTS = 8
TRACK_POSITION_NOISE_M = .08
TRACK_MAX_RELATIVE_M_S = 2.5  # walking subject plus forward motion of the camera
TRACK_LAYOUT_BLOCKS = 4
TRACK_LAYOUT_BLOCK_SIZE = 6
TRACK_LAYOUT_MAX_DISTANCE = .065
TRACK_LAYOUT_MAX_BLOCK_DISTANCE = .16
TRACK_LAYOUT_MAX_DIRECTION_CHANGE = .25
PALETTE_QUANTIZATION_LAB = 4.5
TORSO_COLOR_MAX_DIFFERENCE = 10.
UPPER_MAX_BOX_DRIFT_PX = 8.  # flow-carried crop may differ from the detector box by box jitter only
BACKGROUND_ROWS, BACKGROUND_COLUMNS = 24, 32
BACKGROUND_MIN_TILES = 128


@dataclass
class PersonTrack:
    id: str
    points: object
    center: tuple
    position: tuple | None  # (capture time, depth, lateral position) from most recent valid depth
    upper: object
    torso: object
    confirmations: int = 2
    upper_center: tuple | None = None  # pixel centre of the upper crop, carried by measured body motion


@dataclass
class TrackFrame:
    at: float
    gray: object
    tracks: list
    background: tuple
    anchor: tuple


def upper_layout(cv2, np, patch):
    if min(patch.shape[:2]) < 12:
        return None
    # Keep fine spatial detail as well as the overall colour arrangement.
    size = TRACK_LAYOUT_BLOCKS * TRACK_LAYOUT_BLOCK_SIZE
    cells = cv2.resize(cv2.cvtColor(patch, cv2.COLOR_BGR2LAB), (size, size), interpolation=cv2.INTER_AREA)
    cells = cells.astype(np.float32) / 255.
    return cells if np.ptp(cells, axis=(0, 1)).mean() >= .04 else None


def background_tiles(cv2, np, image, people):
    """Sample only tiles that do not touch any detected person."""
    rows, columns = BACKGROUND_ROWS, BACKGROUND_COLUMNS
    pixels = cv2.resize(image.astype(np.float32), (columns, rows), interpolation=cv2.INTER_AREA)
    valid = np.all((pixels >= 16) & (pixels <= 239), axis=2)
    for box in people:
        # Include a tile of margin for box jitter and JPEG chroma at clothing edges.
        x0 = max(0, math.floor(box['x0'] * columns) - 1)
        y0 = max(0, math.floor(box['y0'] * rows) - 1)
        x1 = min(columns, math.ceil(box['x1'] * columns) + 1)
        y1 = min(rows, math.ceil(box['y1'] * rows) + 1)
        valid[y0:y1, x0:x1] = False
    return pixels, valid


def background_curve(np, reference, current):
    old, old_valid = reference
    new, new_valid = current
    common = old_valid & new_valid
    if np.count_nonzero(common) < BACKGROUND_MIN_TILES:
        return None
    before, after = old[common], new[common]
    linear_gain = np.median(before / after, axis=0)
    linear_error = np.abs(before - after * linear_gain)
    gain, exponent, error = linear_gain, 1., linear_error
    # A curved exposure response requires background spread across multiple
    # light levels. A uniformly lit wall can establish channel gains only.
    light = after.mean(axis=1)
    dark, bright = np.quantile(light, (.20, .80))
    median_error = np.median(linear_error)
    if bright - dark >= 40 and median_error > .5:
        dark_tiles, bright_tiles = light <= dark, light >= bright
        log_before, log_after = np.log(before / 255), np.log(after / 255)
        dark_x, bright_x = np.median(log_after[dark_tiles], axis=0), np.median(log_after[bright_tiles], axis=0)
        dark_y, bright_y = np.median(log_before[dark_tiles], axis=0), np.median(log_before[bright_tiles], axis=0)
        span = bright_x - dark_x
        distinct = span > .20
        if np.count_nonzero(distinct) >= 2:
            power = np.median((bright_y - dark_y)[distinct] / span[distinct])
            if .7 <= power <= 1.4:
                curved = 255 * (after / 255) ** power
                scale = np.median(before / curved, axis=0)
                residual = np.abs(before - curved * scale)
                if np.median(residual) + .5 < median_error:
                    gain, exponent, error = scale, power, residual
    # The same transform must explain most visible background tiles.
    stable = np.all(error <= 2. + .035 * before, axis=1)
    if np.any((gain < .6) | (gain > 1.65)) or np.count_nonzero(stable) < BACKGROUND_MIN_TILES or stable.mean() < .70:
        return None
    levels = np.arange(256, dtype=np.float32)[:, None] / 255
    return np.clip(np.rint(255 * levels ** exponent * gain), 0, 255).astype(np.uint8)


def layout_directions(np, cells):
    # Ignore crop edges, which may include a different amount of background.
    interior = cells[2:-2, 2:-2]
    vertical = np.abs(np.diff(interior, axis=0)).mean(axis=(0, 1))
    horizontal = np.abs(np.diff(interior, axis=1)).mean(axis=(0, 1))
    return (vertical - horizontal) / (vertical + horizontal + .015)


def palette_and_phase_agree(np, reference, current):
    """Compare colours separately on stable pixels of the reference's two dominant modes."""
    original = reference[2:-2, 5:-5].reshape(-1, 3) * 255.
    observed = current[2:-2, 5:-5].reshape(-1, 3) * 255.
    _, axes = np.linalg.eigh(np.cov(original.T))
    old_projection, new_projection = original @ axes[:, -1], observed @ axes[:, -1]
    low, high = np.quantile(old_projection, (.25, .75))
    if low == high:
        low, high = np.quantile(old_projection, (.10, .90))
    if low == high:
        return False
    stable = (old_projection <= low, old_projection >= high)
    # Align only by the person's box. Shifting the colour regions to make them
    # fit would turn a different pattern phase into evidence of continuity.
    split = sum(np.quantile(new_projection, (.25, .75))) / 2
    old_side = old_projection > (low + high) / 2
    changed = (old_side != (new_projection > split))[stable[0] | stable[1]]
    if changed.mean() > .125:
        return False
    for mask in stable:
        before = np.median(original[mask], axis=0)
        after = np.median(observed[mask], axis=0)
        if np.linalg.norm(after - before) > PALETTE_QUANTIZATION_LAB:
            return False
    return True


def upper_rect(shape, box):
    h, w = shape[:2]
    x0, y0, x1, y1 = (box[k] for k in ('x0', 'y0', 'x1', 'y1'))
    width, height = x1 - x0, y1 - y0
    return (int(w * (x0 + .35 * width)), int(h * (y0 + .04 * height)),
            int(w * (x0 + .65 * width)), int(h * (y0 + .24 * height)))


def moved_upper(image, box, center):
    """The current box's upper crop size, placed where measured torso motion carried the reference.

    Detector boxes jitter by a few pixels on the same person. The pattern check must
    compare the same part of the body, so the crop follows optical flow of the torso
    (an independent region), never a search for the best-fitting pattern offset."""
    x0, y0, x1, y1 = upper_rect(image.shape, box)
    box_center = (x0 + x1) / 2, (y0 + y1) / 2
    h, w = image.shape[:2]
    if center is not None and math.dist(box_center, center) <= UPPER_MAX_BOX_DRIFT_PX:
        left, top = int(round(center[0] - (x1 - x0) / 2)), int(round(center[1] - (y1 - y0) / 2))
        if left >= 0 and top >= 0 and left + (x1 - x0) <= w and top + (y1 - y0) <= h:
            return image[top:top + y1 - y0, left:left + x1 - x0], center
    # No motion estimate, or it left the box: fall back to the box itself (the earlier rule).
    return image[y0:y1, x0:x1], box_center


def person_observation(image, box, source, now, *, depth_fresh=True):
    x0, y0, x1, y1 = (box[k] for k in ('x0', 'y0', 'x1', 'y1'))
    u, v = (x0 + x1) / 2, (y0 + y1) / 2
    ux0, uy0, ux1, uy1 = upper_rect(image.shape, box)
    upper = image[uy0:uy1, ux0:ux1]
    depth = box.get('m')
    position = None
    if depth_fresh and depth is not None and math.isfinite(depth) and depth > 0:
        fov = FOV.get(source, FOV['d435i_rgb'])[0]
        position = now, depth, depth * (2 * u - 1) * math.tan(math.radians(fov / 2))
    return (u, v), position, upper


def continues_position(track, observation, now, elapsed):
    center, position, _ = observation
    if math.dist(track.center, center) > .035 + .45 * elapsed:
        return False
    if position is not None and track.position is not None:
        seconds = min(now - track.position[0], TRACK_MAX_GAP_S)
        if math.dist(track.position[1:], position[1:]) > TRACK_POSITION_NOISE_M + seconds * TRACK_MAX_RELATIVE_M_S:
            return False
    return True


def confirms_appearance(np, track, upper, torso):
    # An identical shirt can pass optical flow. Require independent spatial
    # appearance from the upper region, compared to the original observation.
    if upper is None or np.max(np.abs(track.torso - torso)) > TORSO_COLOR_MAX_DIFFERENCE:
        return False
    original = track.upper
    distance = np.abs(original - upper)
    blocks, side = TRACK_LAYOUT_BLOCKS, TRACK_LAYOUT_BLOCK_SIZE
    block_distances = distance.reshape(blocks, side, blocks, side, 3).mean(axis=(1, 3, 4))
    if distance.mean() > TRACK_LAYOUT_MAX_DISTANCE or block_distances.max() > TRACK_LAYOUT_MAX_BLOCK_DISTANCE:
        return False
    directions = layout_directions(np, upper) - layout_directions(np, original)
    return (np.abs(directions).mean() <= TRACK_LAYOUT_MAX_DIRECTION_CHANGE
            and palette_and_phase_agree(np, original, upper))


class PersonTracks:
    """Short-lived motion continuity for the follow command in one camera stream."""

    def __init__(self, cv2, np):
        self.cv2, self.np = cv2, np
        self.streams = {}

    def features(self, gray, bounds):
        x0, y0, x1, y1 = bounds
        if min(x1 - x0, y1 - y0) < 12:
            return None
        points = self.cv2.goodFeaturesToTrack(gray[y0:y1, x0:x1], 32, .03, 4., blockSize=5)
        if points is not None and len(points) >= TRACK_MIN_POINTS:
            return points + self.np.array((x0, y0), dtype=self.np.float32)
        return None

    def project(self, previous, gray, tracks):
        """Project all active torsos using one pair of image pyramids."""
        if not tracks:
            return
        cv2, np = self.cv2, self.np
        points = np.concatenate([track.points for track in tracks])
        moved, forward, error = cv2.calcOpticalFlowPyrLK(previous, gray, points, None)
        if moved is None:
            return
        back, backward, _ = cv2.calcOpticalFlowPyrLK(gray, previous, moved, None)
        if back is None:
            return
        valid = (forward[:, 0].astype(bool) & backward[:, 0].astype(bool) & (error[:, 0] <= 14.)
                 & (np.linalg.norm((back - points)[:, 0], axis=1) <= 1.5))
        offset = 0
        for track in tracks:
            original = track.points
            end = offset + len(original)
            good = valid[offset:end]
            projected = moved[offset:end, 0][good]
            offset = end
            minimum = max(TRACK_MIN_POINTS, .6 * len(original))
            if len(projected) < minimum:
                continue
            delta = projected - original[good, 0]
            near = np.linalg.norm(delta - np.median(delta, axis=0), axis=1) <= 4.
            coherent = projected[near]
            if len(coherent) >= minimum:
                yield track, coherent, tuple(float(d) for d in np.median(delta[near], axis=0))

    def update(self, key, now, image, boxes, *, depth_fresh=True):
        # A frame gap, missing person box or ambiguous crossing expires continuity.
        self.streams = {k: v for k, v in self.streams.items() if now - v.at <= TRACK_MAX_GAP_S}
        previous = self.streams.pop(key, None)
        people = [b for b in boxes if b['label'] == '사람']
        if not people:
            return
        cv2, np = self.cv2, self.np
        background = background_tiles(cv2, np, image, people)
        anchor = previous.anchor if previous else background
        # Each change needs evidence in the two adjacent frames. Measure the
        # anchor again for the actual correction to avoid accumulating error.
        adjacent = background_curve(np, previous.background, background) if previous else None
        curve = background_curve(np, anchor, background) if previous is None or adjacent is not None else None
        if curve is not None:
            image = cv2.LUT(image, curve[:, None, :])
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        bounds = [torso_bounds(gray.shape, tuple(b[k] for k in ('x0', 'y0', 'x1', 'y1'))) for b in people]
        observations = [person_observation(image, box, key[1], now, depth_fresh=depth_fresh)
                        for box in people]
        patches = [image[y0:y1, x0:x1] for x0, y0, x1, y1 in bounds]
        colors = [np.median(patch.reshape(-1, 3), axis=0) if patch.size else None for patch in patches]
        layouts = [upper_layout(cv2, np, observation[2]) for observation in observations]
        matches = [[] for _ in people]
        upper_centers = [None for _ in people]
        if previous and previous.at < now and previous.gray.shape == gray.shape:
            for track, projected, shift in self.project(previous.gray, gray, previous.tracks):
                x, y = projected.T
                coverage = [((x >= x0) & (x < x1) & (y >= y0) & (y < y1)).mean()
                            for x0, y0, x1, y1 in bounds]
                candidates = [i for i, fraction in enumerate(coverage) if fraction >= .25]
                if len(candidates) != 1 or now - track.position[0] > TRACK_DEPTH_GAP_S:
                    continue
                index = candidates[0]
                if coverage[index] < .7:
                    continue
                observation = observations[index]
                carried = None
                if track.upper_center is not None:
                    carried = (track.upper_center[0] + shift[0], track.upper_center[1] + shift[1])
                patch, upper_centers[index] = moved_upper(image, people[index], carried)
                upper = upper_layout(cv2, np, patch)
                agrees = (curve is not None and colors[index] is not None
                          and continues_position(track, observation, now, now - previous.at)
                          and confirms_appearance(np, track, upper, colors[index]))
                matches[index].append((track, agrees and observation[1] is not None, agrees))
        tracks = []
        for box, area, observation, patch, color, upper, candidates, carried in zip(
                people, bounds, observations, patches, colors, layouts, matches, upper_centers):
            points = self.features(gray, area)
            if points is None:
                continue
            center, position, _ = observation
            if len(candidates) == 1:
                previous_track, confirmed, agrees = candidates[0]
                # 따라와 14 · 15 차: 깊이 없는 RGB (RGB 20 Hz · 깊이 5 Hz 사이) 는 확인도 부정도 아니다. 외형 · 자리가 맞으면
                # 새 깊이로 얻은 확인 하나 (streak 1) 만 들고 가고, 그 그림으로 목표를 내지 않는다 (track_held: 따라가는 중이면
                # 목표를 끊지 않음). 인계 뒤 첫 출발은 서버가 같은 인계 표식의 서로 다른 새 깊이 두 장에서 track_confirmed 를
                # 본 뒤에만 받는다 (detect.Detect.fence_confirms).
                if confirmed:
                    streak = min(2, previous_track.confirmations + 1)
                    box['track_confirmed'] = True
                elif agrees and observation[1] is None:
                    streak = 1 if previous_track.confirmations == 1 else 0
                    box['track_held'] = True
                else:
                    streak = 0
                if streak < 2:
                    # Keep the original evidence for a brief recheck. A provisional
                    # optical match must never be exposed as a movement target.
                    box['recheck_track'] = previous_track.id
                    center, position = previous_track.center, previous_track.position
                else:
                    box['track'] = previous_track.id
                    box['appearance'] = color_histogram(cv2, np, patch)
                tracks.append(PersonTrack(previous_track.id, points, center, position, previous_track.upper,
                                          previous_track.torso, streak, carried))
            else:
                if curve is None or upper is None or color is None or position is None:
                    continue
                track_id = box['track'] = uuid4().hex
                box['appearance'] = color_histogram(cv2, np, patch)
                ux0, uy0, ux1, uy1 = upper_rect(image.shape, box)
                tracks.append(PersonTrack(track_id, points, center, position, upper, color,
                                          upper_center=((ux0 + ux1) / 2, (uy0 + uy1) / 2)))
        if tracks:
            self.streams[key] = TrackFrame(now, gray, tracks, background, anchor)


def yoloe_detector(weights, vocab, conf):
    """BGR picture → [(korean, score, (x0, y0, x1, y1) pixels)]. YOLOE-26s with the English prompts (detect-2216)."""
    from ultralytics import YOLOE
    model = YOLOE(weights)
    prompts = [english for _, english in vocab]
    model.set_classes(prompts, model.get_text_pe(prompts))

    def detect(image):
        result = model.predict(image, imgsz=640, half=True, verbose=False, device=0, conf=conf, max_det=32)[0]
        return [(vocab[int(c)][0], s, b) for c, s, b in zip(result.boxes.cls.tolist(), result.boxes.conf.tolist(),
                                                             result.boxes.xyxy.tolist())]
    return detect


def rfdetr_detector(weights, vocab, conf):
    """RF-DETR-S, CUDA graph FP16 (BENCH-1206: p50 5 ms on the RTX 5080). weights: rf-detr-small.pth (a path, so
    rfdetr does not look in its cache folder; it downloads only when the file is missing or its MD5 differs)."""
    import torch
    import rfdetr
    if len(vocab) != len(COCO_IDS):
        raise ValueError('rfdetr vocab must be the 80 COCO classes')
    korean = dict(zip(COCO_IDS, (k for k, _ in vocab)))
    predictor = rfdetr.RFDETRSmall(pretrain_weights=weights).inference(compile=True, dtype=torch.float16)

    def detect(image):
        found = predictor.predict(image[:, :, ::-1], threshold=conf)   # rfdetr takes RGB
        return [(korean[int(c)], float(s), b) for c, s, b in zip(found.class_id.tolist(), found.confidence.tolist(),
                                                                  found.xyxy.tolist()) if int(c) in korean]
    return detect


def owl_detector(folder, conf):
    """OWLv2-B/16 ensemble, FP16, one English name per call (BENCH-1206: p50 29 ms with ten names)."""
    import numpy as np
    import torch
    import torchvision
    from transformers import Owlv2ForObjectDetection, Owlv2Processor
    processor = Owlv2Processor.from_pretrained(folder, local_files_only=True)
    model = Owlv2ForObjectDetection.from_pretrained(folder, local_files_only=True, torch_dtype=torch.float16).to('cuda').eval()

    @torch.inference_mode()
    def detect(image, english):
        rgb = np.ascontiguousarray(image[:, :, ::-1])
        inputs = processor(text=[['a photo of a ' + english]], images=rgb, return_tensors='pt').to('cuda')
        inputs['pixel_values'] = inputs['pixel_values'].half()
        side = max(rgb.shape[:2])   # OWLv2 pads to a square on the long side
        result = processor.post_process_grounded_object_detection(
            model(**inputs), threshold=conf, target_sizes=torch.tensor([[side, side]], device='cuda'))[0]
        boxes, scores = result['boxes'].float(), result['scores'].float()
        keep = torchvision.ops.nms(boxes, scores, .5)[:OWL_MAX]
        return list(zip(scores[keep].tolist(), boxes[keep].tolist()))
    return detect


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--backend', choices=('rfdetr', 'yoloe'), default='rfdetr')
    parser.add_argument('--weights', required=True)
    parser.add_argument('--vocab', required=True, help='JSON [[korean, english], ...] (rfdetr: the 80 COCO classes in order)')
    parser.add_argument('--owl', help='OWLv2 folder (HF snapshot of google/owlv2-base-patch16-ensemble)')
    # YOLOE .4 (detect-2216: .3 kept whole-picture desk · computer boxes), RF-DETR .5 and OWLv2 .2 (BENCH-1206 1 절)
    parser.add_argument('--conf', type=float)
    parser.add_argument('--owl-conf', type=float, default=.2)
    parser.add_argument('--fake', action='store_true', help='tests: fixed boxes (first and last vocab name, query name), no torch')
    args = parser.parse_args()
    vocab = json.loads(args.vocab)
    conf = args.conf if args.conf is not None else (.5 if args.backend == 'rfdetr' else .4)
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
            boxes = [dict(label=vocab[0][0], score=.9, x0=.4, y0=.4, x1=.6, y1=.8, m=1.5 if meta['depth'] else None),
                     dict(label=vocab[-1][0], score=.6, x0=.7, y0=.1, x1=.8, y1=.2, m=None)]
            if meta.get('query') and args.owl:
                boxes.append(dict(label=meta['query'][0], score=.3, x0=.1, y0=.5, x1=.3, y1=.9,
                                  m=2.0 if meta['depth'] else None))
            send(out, dict(ok=True, ms=0., boxes=boxes))
        return 0
    try:
        import cv2
        import numpy as np
        import torch
        if not torch.cuda.is_available():
            raise RuntimeError('CUDA unavailable')
        detect = (rfdetr_detector if args.backend == 'rfdetr' else yoloe_detector)(args.weights, vocab, conf)
        owl = owl_detector(args.owl, args.owl_conf) if args.owl else None
        warm = np.zeros((360, 640, 3), np.uint8)
        detect(warm)
        if owl is not None:
            owl(warm, 'chair')
        table = cv2.applyColorMap(np.arange(256, dtype=np.uint8).reshape(256, 1), cv2.COLORMAP_TURBO).reshape(256, 3).astype(np.int32)
    except Exception as exc:
        send(out, dict(ready=False, error=type(exc).__name__ + ': ' + str(exc)[:200]))
        return 3
    send(out, dict(ready=True, device=torch.cuda.get_device_name(), load_ms=round((time.perf_counter()-started)*1000)))
    tracks = PersonTracks(cv2, np)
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
            found = []
            if meta.get('query') and owl is not None:   # first, so the server's 32-box cap never drops them
                korean, english = meta['query']
                found = [(korean, score, xyxy) for score, xyxy in owl(image, english)]
            found += detect(image)
            coloured = cv2.imdecode(np.frombuffer(depth, np.uint8), cv2.IMREAD_COLOR) if depth else None
            boxes = []
            for label, score, (x0, y0, x1, y1) in found:
                box = (min(max(x0 / width, 0.), 1.), min(max(y0 / height, 0.), 1.),
                       min(max(x1 / width, 0.), 1.), min(max(y1 / height, 0.), 1.))
                if (box[2] - box[0]) * (box[3] - box[1]) > MAX_AREA:
                    continue   # a box over most of the picture was a wall · floor · blur in the Go2 X recording
                metres = (box_metres(cv2, np, coloured, table, box, meta.get('source'), meta['low'], meta['high'])
                          if coloured is not None else None)
                detection = dict(label=label, score=round(float(score), 3),
                                 **{k: round(v, 4) for k, v in zip(('x0', 'y0', 'x1', 'y1'), box)},
                                 m=metres if metres and metres > 0 else None)
                if label == '사람' and meta.get('track_key'):
                    detection['appearance'] = person_appearance(cv2, np, image, box)
                boxes.append(detection)
            if meta.get('track_key'):
                tracks.update(tuple(meta['track_key']), meta['track_at'], image, boxes, depth_fresh=meta['track_depth'])
            send(out, dict(ok=True, ms=round((time.perf_counter()-begin)*1000, 1), boxes=boxes))
        except Exception as exc:
            send(out, dict(ok=False, error=type(exc).__name__))
    return 0


if __name__ == '__main__':
    sys.exit(main())
