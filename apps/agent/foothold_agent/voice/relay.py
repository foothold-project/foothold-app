"""깨운 뒤 한 마디 → 서버 POST /api/v1/agent/voice (에이전트 토큰). 서버가 A6 과 같은 받아쓰기 · 낱말표로 VoiceResult 를 준다."""
from foothold_agent import USER_AGENT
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
    def __init__(self, origin, token, *, timeout=15.0, opener=None, names=()):
        self.origin, self.token, self.timeout = validate_origin(origin), token, timeout
        # 깨움 이름 (FOOTHOLD_VOICE_NAME): 서버가 같은 이름으로 이름을 빼고 명령을 고르게 (Codex 8 차 P2)
        from urllib.parse import quote
        self.names = quote(','.join(n for n in names if n)[:200])
        if opener is None:
            from foothold_agent.executor.photos import NoRedirect
            opener = build_opener(NoRedirect)
        self.opener = opener

    def __call__(self, wav, heard=None):
        # heard: 로봇 안 빠른 받아쓰기 (SenseVoice · 12/05) 글. 있으면 서버는 다시 받아쓰지 않고 이 글로 명령을 고른다
        from urllib.parse import quote
        request = Request(self.origin + '/api/v1/agent/voice', data=wav, method='POST',
                          headers={'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.token, 'Content-Type': 'audio/wav',
                                   **({'X-FH-Voice-Names': self.names} if self.names else {}),
                                   **({'X-FH-Heard': quote(str(heard)[:200])} if heard is not None else {})})
        body = self._send(request, self.timeout)
        if not isinstance(body, dict) or not isinstance(body.get('transcript'), str):
            raise RelayError('BAD_REPLY')
        return body

    def command(self, command, transcript, distance_m=None, angle_deg=None, target=None):
        """설치 길 몸 명령 (contracts AgentVoiceCommand): 서버가 조종권 쥔 화면에만 보낸다. {'delivered', 'reason'}.
        distance_m · angle_deg: 숫자 명령 (12/05 「2m 전진해」), 있을 때만 싣는다."""
        amount = {k: v for k, v in (('distance_m', distance_m), ('angle_deg', angle_deg), ('target', target)) if v}  # target: go_to 물체 이름
        request = Request(self.origin + '/api/v1/agent/voice/command', method='POST',
                          data=json.dumps({'command': command, 'transcript': str(transcript)[:200], **amount}).encode(),
                          headers={'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'})
        body = self._send(request, min(self.timeout, 5.0))
        if not isinstance(body, dict) or not isinstance(body.get('delivered'), bool):
            raise RelayError('BAD_REPLY')
        return body

    def _send(self, request, timeout):
        try:
            with self.opener.open(request, timeout=timeout) as reply:
                return json.loads(reply.read(65537))
        except HTTPError as error:
            try:
                detail = json.loads(error.read(8193))
                code = (detail.get('error') or detail).get('code')
            except (ValueError, AttributeError, TypeError):
                code = None
            raise RelayError(code if isinstance(code, str) else f'HTTP_{error.code}') from None
        except (URLError, OSError, ValueError):
            raise RelayError('SERVER_UNREACHABLE') from None
