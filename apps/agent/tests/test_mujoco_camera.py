"""Sim front camera: the operator-view map model rendered in headless Chrome (render_camera.py)."""
import hashlib
from io import BytesIO
import json
import shutil
import struct

import pytest

from foothold_agent.mujoco_bridge import render_camera
from foothold_agent.mujoco_bridge.render_camera import RENDERER, SIZE, RenderCamera

JPEG = b'\xff\xd8' + b'\0' * 100 + b'\xff\xd9'


def box_glb():
    """A 4 m red cube standing on z = 0 at map (5, 0) (glTF y up: map (x, y, z) = gltf (x, z, -y))."""
    corners = [(x, y, z) for x in (3., 7.) for y in (0., 4.) for z in (-2., 2.)]
    faces = [(0, 1, 3), (0, 3, 2), (4, 6, 7), (4, 7, 5), (0, 4, 5), (0, 5, 1),
             (2, 3, 7), (2, 7, 6), (0, 2, 6), (0, 6, 4), (1, 5, 7), (1, 7, 3)]
    positions = b''.join(struct.pack('<3f', *c) for c in corners)
    indices = b''.join(struct.pack('<3H', *f) for f in faces)
    binary = positions + indices
    doc = dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0)],
               meshes=[dict(primitives=[dict(attributes=dict(POSITION=0), indices=1, material=0)])],
               materials=[dict(pbrMetallicRoughness=dict(baseColorFactor=[.8, .1, .1, 1], metallicFactor=0))],
               buffers=[dict(byteLength=len(binary))],
               bufferViews=[dict(buffer=0, byteOffset=0, byteLength=len(positions)),
                            dict(buffer=0, byteOffset=len(positions), byteLength=len(indices))],
               accessors=[dict(bufferView=0, componentType=5126, count=8, type='VEC3', min=[3, 0, -2], max=[7, 4, 2]),
                          dict(bufferView=1, componentType=5123, count=36, type='SCALAR')])
    text = json.dumps(doc).encode()
    text += b' ' * (-len(text) % 4)
    binary += b'\0' * (-len(binary) % 4)
    body = struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(binary), 0x004E4942) + binary
    return struct.pack('<III', 0x46546C67, 2, 12 + len(body)) + body


class FakeBrowser:
    made = []

    def __init__(self, chrome):
        self.calls, self.closed = [], False
        FakeBrowser.made.append(self)

    def evaluate(self, expression):
        self.calls.append(expression[:40])
        if expression.startswith('SimCamera.shot'):
            import base64
            return base64.b64encode(JPEG).decode()
        return 0

    def close(self):
        self.closed = True


def camera(tmp_path, pose, scene, **kw):
    renderer = tmp_path / 'render.js'
    renderer.write_text('var SimCamera = {}')
    return RenderCamera(pose, scene, chrome='/bin/true', renderer=renderer, browser=FakeBrowser, **kw)


def test_unavailable_without_renderer_chrome_or_pose(tmp_path):
    glb = box_glb()
    scene = lambda: (hashlib.sha256(glb).hexdigest(), glb, None, 'map-model')
    assert not RenderCamera(lambda: (0, 1., 2., 0., 0.), scene, chrome='/bin/true', renderer=tmp_path / 'none.js').available
    assert not RenderCamera(lambda: (0, 1., 2., 0., 0.), scene, chrome='', renderer=tmp_path).available
    pose = {'p': None}
    cam = camera(tmp_path, lambda: pose['p'], scene)
    assert not cam.available
    with pytest.raises(ValueError):
        cam.request()
    pose['p'] = (0, 1., 2., 0., 0.)
    assert cam.available
    cam.close()


def test_scene_loads_once_shots_use_the_latest_pose_and_bad_hash_restarts(tmp_path):
    glb, fetched = box_glb(), []
    def scene():
        fetched.append(1)
        return hashlib.sha256(glb).hexdigest(), glb, 1.5, 'map-model'
    pose = {'p': (0, 1., 2., .5, 0.)}
    FakeBrowser.made.clear()
    cam = camera(tmp_path, lambda: pose['p'], scene)
    jpeg, captured = cam.request().result(timeout=5)
    assert jpeg == JPEG and captured.endswith('+00:00')
    pose['p'] = (0, 9., 8., -1., 0.)
    cam.request().result(timeout=5)
    browser = FakeBrowser.made[0]
    assert len(fetched) == 1 and len(FakeBrowser.made) == 1
    assert sum(c.startswith('SimCamera.load') for c in browser.calls) == 1
    assert browser.calls[-1].startswith('SimCamera.shot(9.0, 8.0, -1.0, 640')
    cam.close()
    bad = camera(tmp_path, lambda: pose['p'], lambda: ('0' * 64, glb, None, 'map-model'))
    with pytest.raises(ValueError, match='hash'):
        bad.request().result(timeout=5)
    assert FakeBrowser.made[-1].closed  # a failed scene never stays half-loaded
    bad.close()
    refused = camera(tmp_path, lambda: pose['p'], lambda: (_ for _ in ()).throw(OSError('HTTP 403')))
    refused.warm()
    refused.pool.submit(lambda: None).result(timeout=5)
    assert FakeBrowser.made[-1].closed and refused.browser is None  # warm-up failure leaves no idle Chrome
    refused.close()


def test_a_fetched_plan_warms_a_camera_refused_at_startup(tmp_path):
    """8830 12/03 07:08 · 07:12: K-04 · K-06 warm-up got 403 at 06:21 (no plan on the map yet), so the first PHOTO
    started Chrome inside the 3 s capture deadline and failed CAPTURE_TIMEOUT. A fetched plan warms it again."""
    from concurrent.futures import Future
    from foothold_agent.mujoco_bridge.route import GridSource
    glb, allowed = box_glb(), {'ok': False}
    def scene():
        if not allowed['ok']:
            raise OSError('HTTP 403')
        return hashlib.sha256(glb).hexdigest(), glb, None, 'map-model'
    FakeBrowser.made.clear()
    cam = camera(tmp_path, lambda: (0, 1., 2., 0., 0.), scene)
    cam.warm()
    cam.pool.submit(lambda: None).result(timeout=5)
    assert cam.loaded is None
    class Plans:
        origin, token, support = 'http://127.0.0.1:1', 't', None
        def fetch(self, request):
            allowed['ok'] = True  # the server records AgentPlanMap with the plan
            done = Future()
            done.set_result({'map_proofs': []})
            return done
    source = GridSource(Plans(), {})
    source.on_plan = cam.warm
    assert source.fetch({}).result(timeout=5) == {'map_proofs': []}
    cam.pool.submit(lambda: None).result(timeout=5)
    assert cam.loaded == hashlib.sha256(glb).hexdigest() and cam.browser is not None
    cam.warm()  # an already-warm camera stays as it is (no second Chrome, no reload)
    cam.pool.submit(lambda: None).result(timeout=5)
    assert sum(c.startswith('SimCamera.load') for b in FakeBrowser.made for c in b.calls) == 1
    cam.close()
    source.pool.shutdown()


@pytest.mark.skipif(not (RENDERER.is_file() and (shutil.which('google-chrome') or shutil.which('chromium'))),
                    reason='needs the web build (apps/web/dist/simcam-renderer) and Chrome')
def test_real_chrome_renders_the_model_at_the_robot_pose():
    from PIL import Image
    glb = box_glb()
    pose = {'p': (0, 0., 0., 0., 0.)}  # facing +x: the red cube fills the middle of the frame
    cam = RenderCamera(lambda: pose['p'], lambda: (hashlib.sha256(glb).hexdigest(), glb, None, 'map-model'))
    try:
        jpeg, _ = cam.request().result(timeout=30)
        assert len(jpeg) <= render_camera.MAX_JPEG
        with Image.open(BytesIO(jpeg)) as image:
            assert image.format == 'JPEG' and image.size == SIZE
            r, g, b = image.convert('RGB').getpixel((SIZE[0] // 2, SIZE[1] // 2))
            assert r > 2 * g and r > 2 * b, (r, g, b)
        pose['p'] = (0, 0., 0., 3.14159, 0.)  # turned around: no cube
        jpeg, _ = cam.request().result(timeout=30)
        with Image.open(BytesIO(jpeg)) as image:
            r, g, b = image.convert('RGB').getpixel((SIZE[0] // 2, SIZE[1] // 4))
            assert not r > 2 * g, (r, g, b)
    finally:
        cam.close()


SITE = __import__('os').environ.get('FH_ASSET_DIR', '') + '/assets/maps_v2/factory_kr/factory_kr.glb'


@pytest.mark.skipif(not (RENDERER.is_file() and shutil.which('google-chrome') and __import__('os').path.isfile(SITE)),
                    reason='needs the web build, Chrome and the factory texture board (FH_ASSET_DIR)')
def test_factory_site_photo_is_coloured():
    """K-08 waypoint 10 (maintenance block east, facing north): the dressed texture board in daylight gives
    colour (the yellow and blue pipe rack, the green tank), not a grey or dark frame."""
    from PIL import Image
    glb = open(SITE, 'rb').read()
    cam = RenderCamera(lambda: (0, 598.601, -211.55, 1.7195, 0.),
                       lambda: (hashlib.sha256(glb).hexdigest(), glb, None, 'factory-site'))
    try:
        jpeg, _ = cam.request().result(timeout=60)
        with Image.open(BytesIO(jpeg)) as image:
            pixels = list(image.convert('RGB').resize((64, 36)).getdata())
            coloured = sum(max(p) - min(p) >= 40 for p in pixels) / len(pixels)
            brightness = sum(map(sum, pixels)) / len(pixels) / 3
            assert image.size == SIZE and coloured >= .015 and brightness >= 90, (coloured, brightness)
    finally:
        cam.close()
