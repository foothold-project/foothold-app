"""채용 데모 모드 (FH_DEMO_MODE=1 일 때만 create_app 이 install 한다).

꺼져 있으면 이 파일의 어떤 경로 · 미들웨어도 앱에 붙지 않는다 (GET /api/v1/demo 404).
- GET  /api/v1/demo          인증 없음. 데모 서버인지, 다음 초기화 시각 (첫 「데모 시작」 + 주기)
- POST /api/v1/demo/session  비밀번호 없이 공용 데모 계정 (FH_DEMO_USERNAME, OPERATOR) 의 웹 세션
- 막음: 기체 등록 · 연결 · 파일 쓰기 · 계정 변경 · 비밀번호 로그인 (설계안 4 절) 은 403 DEMO_BLOCKED
초기화 자체는 이 서버 밖 (tools/demo) 이 데이터 폴더를 바꿔 끼워 한다. 여기서는 첫 시작 시각만 파일에 남긴다.
"""
import json
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select

from apps.contracts import models as C

PREFIX = '/api/v1'
ANY = None
# (메서드 묶음 또는 ANY, /api/v1 뒤 경로 정규식). 버튼 숨김에 기대지 않고 서버가 거절한다.
BLOCKED = (
    ({'POST'}, r'/auth/(login|refresh)'),
    ({'POST'}, r'/robots'),
    ({'DELETE'}, r'/robots/[^/]+'),
    ({'POST', 'DELETE'}, r'/robots/[^/]+/connection'),
    ({'POST'}, r'/robots/[^/]+/(agent-token|restore|phone-pass|phone-state|records/mark-now)'),
    ({'POST'}, r'/robots/[^/]+/external-camera/[^/]+'),
    ({'POST'}, r'/robots/[^/]+/slam(/.*)?'),
    (ANY, r'/pairing(/.*)?'),
    (ANY, r'/system/apps(/.*)?'),
    (ANY, r'/robot-installer(/.*)?'),
    ({'POST'}, r'/uploads'),
    ({'POST'}, r'/floors/[^/]+/(map-versions|voxel-maps)'),
    ({'POST', 'PUT', 'PATCH', 'DELETE'}, r'/map-versions/.+'),
    ({'PATCH'}, r'/me'),
    ({'POST'}, r'/me/password'),
    ({'POST', 'PUT', 'PATCH', 'DELETE'}, r'/users(/.*)?'),
    ({'PATCH'}, r'/org/settings'),
    ({'POST', 'DELETE'}, r'/push/subscribe'),
)
_COMPILED = tuple((methods, re.compile(PREFIX + pattern + r'/?')) for methods, pattern in BLOCKED)


def blocked(method, path):
    return any((methods is ANY or method in methods) and rule.fullmatch(path) for methods, rule in _COMPILED)


SYSTEM_SECONDS = 120


class StartWindow:
    """첫 「데모 시작」 시각. 파일에 두어 서버를 다시 띄워도 이어지고, 초기화가 데이터 폴더째 바꾸면 사라진다."""

    def __init__(self, path, period_s, clock=time.time):
        self.path, self.period_s, self.clock = Path(path) if path else None, period_s, clock
        self.lock = threading.Lock()
        self.memory = None

    def started(self):
        if self.path is None:
            return self.memory
        try:
            return float(json.loads(self.path.read_text())['first_start'])
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def mark(self):
        with self.lock:
            first = self.started()
            if first is not None:
                return first
            first = self.clock()
            if self.path is None:
                self.memory = first
            else:
                tmp = self.path.with_suffix('.tmp')
                tmp.write_text(json.dumps({'first_start': first}))
                tmp.replace(self.path)
            return first

    def reset_at(self):
        first = self.started()
        return None if first is None else datetime.fromtimestamp(first + self.period_s, timezone.utc)


class Limiter:
    """데모 세션 발급 한도 (서버 전체). 방문자별 IP 한도는 게이트웨이가 건다 (이 서버는 127.0.0.1 뒤)."""

    def __init__(self, per_minute, clock=time.monotonic):
        self.per_minute, self.clock, self.hits, self.lock = per_minute, clock, [], threading.Lock()

    def allow(self):
        with self.lock:
            now = self.clock()
            self.hits = [t for t in self.hits if now - t < 60]
            if len(self.hits) >= self.per_minute:
                return False
            self.hits.append(now)
            return True


def install(app, settings, DB, fail, event, user_object):
    from .models import Session, User, now
    from .security import digest, token, web_csrf

    window = StartWindow(settings.demo_state_file, settings.demo_period_seconds)
    limiter = Limiter(settings.demo_sessions_per_minute)
    app.state.demo_window = window

    @app.middleware('http')
    async def demo_block(request: Request, call_next):
        if blocked(request.method, request.url.path):
            return JSONResponse({'error': {'code': 'DEMO_BLOCKED', 'message': '채용 데모에서는 쓸 수 없는 기능입니다.', 'detail': {}}},
                                status_code=403, headers={'Cache-Control': 'no-store'})
        return await call_next(request)

    @app.get(PREFIX + '/demo', response_model=C.DemoInfo)
    def demo_info(response: Response):
        response.headers['Cache-Control'] = 'no-store'
        return C.DemoInfo(demo=True, reset_at=window.reset_at(), period_s=settings.demo_period_seconds)

    @app.post(PREFIX + '/demo/session', response_model=C.LoginResponse)
    def demo_session(request: Request, response: Response, db: DB, system: bool = False):
        # system=1: 이 PC 의 스택 도구가 로봇을 띄울 때 (127.0.0.1 직접 · 게이트웨이를 거치지 않음 = X-Forwarded-For 없음).
        # 방문으로 세지 않아 30 분 창을 열지 않는다. 게이트웨이를 거친 요청은 늘 방문이다.
        system = system and request.client is not None and request.client.host == '127.0.0.1' \
            and 'x-forwarded-for' not in request.headers
        if not limiter.allow():
            fail(429, 'RATE_LIMITED', '데모 시작 요청이 많습니다. 잠시 뒤 다시 시도하세요.')
        user = db.scalar(select(User).where(User.org_id == settings.org_id, User.username == settings.demo_username,
                                            User.archived_at.is_(None), User.locked.is_(False)))
        if user is None or user.role != 'OPERATOR':
            fail(503, 'DEMO_UNAVAILABLE', '데모 계정을 준비하지 못했습니다.')
        access = token()
        csrf = web_csrf(access)
        db.add(Session(org_id=user.org_id, user_id=user.id, client='web', token_hash=digest(access),
                       device_label='demo', expires_at=now() + timedelta(seconds=SYSTEM_SECONDS if system else settings.web_session_seconds),
                       csrf_hash=digest(csrf)))
        # 스택 도구의 system 세션은 방문이 아니다: 창을 열지 않고, 기록에 로그인 줄을 남기지 않고, 2 분 뒤 스스로 끝난다
        # (로그아웃을 부르면 그 줄이 기록 탭에 쌓인다)
        if not system:
            event(db, user.org_id, 'LOGIN', user.id, {'demo': True})
            window.mark()
        result = C.LoginResponse(**user_object(db, user).model_dump())
        result.csrf_token = csrf
        response.headers['Cache-Control'] = 'no-store'
        response.set_cookie('fh_s', access, max_age=settings.web_session_seconds,
                            httponly=True, secure=True, samesite='strict', path='/api/v1')
        return result
