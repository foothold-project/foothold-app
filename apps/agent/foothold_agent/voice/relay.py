"""깨운 뒤 한 마디 → 서버 POST /api/v1/agent/voice (에이전트 토큰). 서버가 A6 과 같은 받아쓰기 · 낱말표로 VoiceResult 를 준다."""
import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from foothold_agent.executor.scenario import validate_origin


class RelayError(RuntimeError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def origin_from_ws(url):
    """wss://host:port/... → https://host:port (ws 는 loopback 만, link Settings 와 같은 규칙)."""
    u = urlsplit(url)
    return validate_origin(('https' if u.scheme == 'wss' else 'http') + '://' + u.netloc)


class Relay:
    def __init__(self, origin, token, *, timeout=15.0, opener=None, names=(), threshold=None):
        self.origin, self.token, self.timeout = validate_origin(origin), token, timeout
        # 깨움 이름 (FOOTHOLD_VOICE_NAME): 서버가 같은 이름으로 이름을 빼고 명령을 고르게 (Codex 8 차 P2)
        from urllib.parse import quote
        self.names = quote(','.join(n for n in names if n))  # 받아들인 이름 (8 개 · 32 자) 을 모두 (Codex 30 차 P2)
        self.threshold = threshold  # 로봇의 깨움 문턱: 서버가 같은 문턱으로 이름을 뺀다 (Codex 22 차 P2)
        if opener is None:
            from foothold_agent.executor.photos import NoRedirect
            opener = build_opener(NoRedirect)
        self.opener = opener

    def __call__(self, wav, followup=None):
        """followup: True 깨운 뒤 따로 한 말 (서버가 이름을 빼지 않음) · False 한숨 말 · None 모름."""
        extra = {} if followup is None else {'X-FH-Voice-Followup': '1' if followup else '0'}
        if self.threshold is not None:
            extra['X-FH-Voice-Threshold'] = f'{float(self.threshold):.3f}'
        request = Request(self.origin + '/api/v1/agent/voice', data=wav, method='POST',
                          headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'audio/wav',
                                   **({'X-FH-Voice-Names': self.names} if self.names else {}), **extra})
        try:
            with self.opener.open(request, timeout=self.timeout) as reply:
                body = json.loads(reply.read(65537))
        except HTTPError as error:
            try:
                detail = json.loads(error.read(8193))
                code = (detail.get('error') or detail).get('code')
            except (ValueError, AttributeError, TypeError):
                code = None
            raise RelayError(code if isinstance(code, str) else f'HTTP_{error.code}') from None
        except (URLError, OSError, ValueError):
            raise RelayError('SERVER_UNREACHABLE') from None
        if not isinstance(body, dict) or not isinstance(body.get('transcript'), str):
            raise RelayError('BAD_REPLY')
        return body
