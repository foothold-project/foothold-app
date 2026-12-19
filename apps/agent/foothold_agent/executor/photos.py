"""Bounded JPEG REST work off the Hub loop; receipts are the only success proof."""
from foothold_agent import USER_AGENT
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime
import json
from urllib.request import Request, build_opener, HTTPRedirectHandler
from uuid import UUID


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('redirect refused')


def validate_receipt(receipt, metadata):
    if (not isinstance(receipt, dict)
            or set(receipt) != set(metadata) | {'photo_id', 'stored_at'}
            or any(receipt[k] != v for k, v in metadata.items() if k != 'captured_at')):
        raise ValueError('photo receipt does not match request')
    if str(UUID(receipt['photo_id'])) != receipt['photo_id']:
        raise ValueError('invalid photo identity')
    captured = datetime.fromisoformat(receipt['captured_at'].replace('Z', '+00:00'))
    requested = datetime.fromisoformat(metadata['captured_at'].replace('Z', '+00:00'))
    if captured != requested:
        raise ValueError('photo capture time differs from request')
    stored = datetime.fromisoformat(receipt['stored_at'].replace('Z', '+00:00'))
    if captured.utcoffset() is None or stored.utcoffset() is None or stored < captured:
        raise ValueError('invalid receipt time')
    return deepcopy(receipt)


def validate_log_receipt(receipt, metadata):
    """SensorLogUploadReceipt: the request metadata echoed back plus log_id and stored_at."""
    if (not isinstance(receipt, dict)
            or set(receipt) != set(metadata) | {'log_id', 'stored_at'}
            or any(receipt[k] != v for k, v in metadata.items() if k != 'started_at')):
        raise ValueError('sensor log receipt does not match request')
    if str(UUID(receipt['log_id'])) != receipt['log_id']:
        raise ValueError('invalid sensor log identity')
    started = datetime.fromisoformat(receipt['started_at'].replace('Z', '+00:00'))
    if started != datetime.fromisoformat(metadata['started_at'].replace('Z', '+00:00')):
        raise ValueError('sensor log start differs from request')
    stored = datetime.fromisoformat(receipt['stored_at'].replace('Z', '+00:00'))
    if started.utcoffset() is None or stored.utcoffset() is None or stored < started:
        raise ValueError('invalid receipt time')
    return deepcopy(receipt)


class PhotoClient:
    PATH, MIME, HEADER, LIMIT, TIMEOUT = '/api/v1/agent/photos', 'image/jpeg', 'X-Photo-Metadata', 8192, 3
    validate = staticmethod(validate_receipt)

    def __init__(self, origin, token):
        # Reuse the scenario origin validator, without starting another worker.
        from .scenario import validate_origin
        self.origin = validate_origin(origin)
        self.token = token
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='photo-upload')
        self.pending = None

    def upload(self, metadata, payload):
        if self.pending is not None and not self.pending.done():
            raise RuntimeError('photo upload worker busy')
        metadata, payload = deepcopy(metadata), bytes(payload)
        def send():
            request = Request(self.origin + self.PATH, data=payload, method='POST',
                headers={'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.token, 'Content-Type': self.MIME,
                         self.HEADER: json.dumps(metadata, separators=(',', ':'))})
            with build_opener(NoRedirect).open(request, timeout=self.TIMEOUT) as reply:
                if reply.status != 200:
                    raise ValueError('missing commit receipt')
                raw = reply.read(self.LIMIT + 1)
            if len(raw) > self.LIMIT:
                raise ValueError('receipt too large')
            from foothold_agent.phone.tickets import json_object
            return self.validate(json_object(raw), metadata)
        self.pending = self.pool.submit(send)
        return self.pending

    def close(self):
        self.pool.shutdown(wait=False, cancel_futures=True)


class SensorLogClient(PhotoClient):
    """SENSOR_LOG lidar/rgb file upload; same single bounded worker and receipt-only success as photos."""
    PATH, MIME, HEADER = '/api/v1/agent/sensor-logs', 'application/json', 'X-Sensor-Log-Metadata'
    validate = staticmethod(validate_log_receipt)
