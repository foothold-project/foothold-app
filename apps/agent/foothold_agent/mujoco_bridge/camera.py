"""One bounded, on-demand RGB capture from the local MuJoCo child."""
import base64
from concurrent.futures import Future
from io import BytesIO
from threading import Lock

try:
    from PIL import Image
except ImportError:
    Image = None

SIZE = (64, 48)


class SimCamera:
    def __init__(self, send):
        self.send = send
        self.available = False
        self.seq = 0
        self.pending = None
        self.lock = Lock()

    def request(self):
        with self.lock:
            if not self.available:
                raise ValueError('MuJoCo RGB camera unavailable')
            if self.pending is not None:
                self.pending.cancel()
            self.seq += 1
            seq = self.seq
            future = self.pending = Future()
        self.send({'t': 'photo.capture', 'seq': seq})
        return future

    def receive(self, frame):
        with self.lock:
            if frame.get('seq') != self.seq or self.pending is None:
                return
            future, self.pending = self.pending, None
        if not future.set_running_or_notify_cancel():
            return
        try:
            captured = frame['captured_at']
            rgb = base64.b64decode(frame['rgb'], validate=True)
            if len(rgb) != SIZE[0] * SIZE[1] * 3 or not isinstance(captured, str):
                raise ValueError('invalid MuJoCo RGB frame')
            stream = BytesIO()
            Image.frombytes('RGB', SIZE, rgb).save(stream, format='JPEG', quality=85)
            future.set_result((stream.getvalue(), captured))
        except (KeyError, TypeError, ValueError, OSError):
            future.set_exception(ValueError('invalid MuJoCo RGB frame'))
