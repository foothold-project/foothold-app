"""PC 실기 로봇 추가와 폰 앱을 묶는 짝 맺기 세션 (wifilink-1202 · 조정 14:57 · 시안 4차).

PC 가 세션을 만들고 앱 열기 QR (합류 코드 + URL 조각의 일회용 키) 을 띄운다. 같은 사람의 폰이 그 QR 로 합류하면
두 화면이 1 초마다 같은 상태를 읽는다: 폰이 찾은 망 (SSID · 신호 · 잠금 여부만), 고른 망과 고른 쪽, 단계, 봉한 덩어리.

- 세션은 이 프로세스 메모리에만 있다 (실시간 연결 표와 같은 수명). DB 에 쓰지 않고 로그에 본문을 남기지 않는다.
- 키는 URL 조각에만 있어 서버는 모른다. 봉한 덩어리 (PairingSealed) 는 풀 수 없는 그대로 5 분 들고 있다가 버린다.
- 만든 PC 세션과 합류한 폰 세션만 읽고 쓴다. 다른 사람 · 모르는 세션은 404 (있는지도 알려 주지 않음).
"""
import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from threading import Lock
from uuid import UUID, uuid4

from fastapi import Request, Response

from apps.contracts import models as C
from .models import now
from .security import digest

LINK_TTL = timedelta(minutes=30)
SEALED_TTL = timedelta(minutes=5)
MAX_LINKS = 200


@dataclass
class Link:
    id: UUID
    user: UUID
    pc_session: UUID
    code_hash: bytes
    expires_at: datetime
    phone_session: UUID | None = None
    phone: C.PairingLinkPhone | None = None
    networks: list[C.NearbyWifiNetwork] | None = None
    ssid: str | None = None
    ssid_by: str | None = None
    hotspot: bool = False
    step: str = 'PICK'
    offer_id: UUID | None = None
    sealed: C.PairingSealed | None = None
    sealed_expires_at: datetime | None = None
    robot_id: UUID | None = None
    rev: int = 0
    lock: Lock = field(default_factory=Lock, repr=False)

    def view(self) -> dict:
        if self.sealed is not None and self.sealed_expires_at <= now():
            self.drop_sealed()
        return dict(link_id=self.id, expires_at=self.expires_at, phone=self.phone, networks=self.networks,
                    ssid=self.ssid, ssid_by=self.ssid_by, hotspot=self.hotspot, step=self.step,
                    offer_id=self.offer_id, sealed=self.sealed, sealed_expires_at=self.sealed_expires_at,
                    robot_id=self.robot_id, rev=self.rev)

    def drop_sealed(self):
        self.sealed = self.sealed_expires_at = self.offer_id = None
        self.step = 'PICK'


class Links:
    def __init__(self):
        self.rows: dict[UUID, Link] = {}
        self.lock = Lock()

    def prune(self):
        at = now()
        for key in [k for k, row in self.rows.items() if row.expires_at <= at]:
            del self.rows[key]

    def create(self, user: UUID, session: UUID) -> tuple[Link, str]:
        code = secrets.token_urlsafe(18)
        with self.lock:
            self.prune()
            # 새 세션은 같은 사람의 앞 세션을 닫는다 (새 offer 가 앞 offer 를 닫는 것과 같은 규칙).
            for key in [k for k, row in self.rows.items() if row.user == user]:
                del self.rows[key]
            if len(self.rows) >= MAX_LINKS:
                oldest = min(self.rows.values(), key=lambda row: row.expires_at)
                del self.rows[oldest.id]
            row = Link(id=uuid4(), user=user, pc_session=session, code_hash=digest(code), expires_at=now() + LINK_TTL)
            self.rows[row.id] = row
        return row, code

    def by_code(self, user: UUID, code: str) -> Link | None:
        hashed = digest(code)
        with self.lock:
            self.prune()
            return next((row for row in self.rows.values()
                         if row.user == user and secrets.compare_digest(row.code_hash, hashed)), None)

    def get(self, link_id: UUID) -> Link | None:
        with self.lock:
            self.prune()
            return self.rows.get(link_id)

    def drop(self, link_id: UUID):
        with self.lock:
            self.rows.pop(link_id, None)


def install(app, DB, Identity, fail, operator, rate, prefix):
    links = app.state.pairing_links = Links()

    def missing():
        fail(404, 'PAIRING_NOT_FOUND', '연결 코드를 확인하거나 새로 발급하세요.')

    def side(row: Link | None, user, session) -> str:
        """이 요청이 PC 인지 폰인지. 만든 사람이 아니거나 세션이 둘 다 아니면 404."""
        if row is None or row.user != user.id:
            missing()
        if session.id == row.pc_session:
            return 'PC'
        if row.phone_session is not None and session.id == row.phone_session:
            return 'PHONE'
        missing()

    @app.post(prefix + '/pairing/link', response_model=C.PairingLinkCreated, response_model_exclude_none=True)
    def link_create(auth: Identity):
        # 합류 코드는 24 자 무작위라 맞혀 볼 수 없다. 세션 수는 MAX_LINKS 로 묶는다.
        user, session = operator(auth), auth[1]
        row, code = links.create(user.id, session.id)
        with row.lock:
            return C.PairingLinkCreated(code=code, **row.view())

    @app.post(prefix + '/pairing/link/join', response_model=C.PairingLink, response_model_exclude_none=True)
    def link_join(body: C.PairingLinkJoin, request: Request, auth: Identity, db: DB):
        user, session = operator(auth), auth[1]
        rate(db, request, 'link-join', user)
        row = links.by_code(user.id, body.code)
        if row is None or session.id == row.pc_session:
            missing()
        with row.lock:
            # 마지막에 합류한 폰 하나만 (다른 폰으로 다시 읽으면 그 폰으로 바뀐다).
            if row.phone_session != session.id:
                row.phone_session = session.id
                row.phone = C.PairingLinkPhone(label=(session.device_label or '폰')[:128], joined_at=now())
                row.networks = None
                if row.hotspot:
                    row.hotspot, row.ssid, row.ssid_by = False, None, None
                row.rev += 1
            return C.PairingLink(**row.view())

    @app.get(prefix + '/pairing/link/{link_id}', response_model=C.PairingLink, response_model_exclude_none=True)
    def link_get(link_id: UUID, auth: Identity):
        user = operator(auth)
        row = links.get(link_id)
        side(row, user, auth[1])
        with row.lock:
            return C.PairingLink(**row.view())

    @app.patch(prefix + '/pairing/link/{link_id}', response_model=C.PairingLink, response_model_exclude_none=True)
    def link_update(link_id: UUID, body: C.PairingLinkUpdate, auth: Identity):
        user = operator(auth)
        row = links.get(link_id)
        by = side(row, user, auth[1])
        with row.lock:
            row.view()
            if body.networks is not None:
                if by != 'PHONE':
                    fail(403, 'FORBIDDEN', '주변 망 목록은 폰만 올립니다.')
                strongest: dict[str, C.NearbyWifiNetwork] = {}
                for item in body.networks:
                    C.PairingNetwork(ssid=item.ssid)
                    if item.ssid not in strongest or strongest[item.ssid].signal < item.signal:
                        strongest[item.ssid] = item
                row.networks = sorted(strongest.values(), key=lambda item: (-item.signal, item.ssid))
            if body.hotspot is not None and body.hotspot != row.hotspot:
                if body.hotspot and by != 'PHONE':
                    fail(403, 'FORBIDDEN', '핫스팟은 폰에서 고릅니다.')
                row.hotspot = body.hotspot
            if body.ssid is not None and (body.ssid != row.ssid or by != row.ssid_by):
                if body.ssid != row.ssid:
                    row.drop_sealed()
                row.ssid, row.ssid_by = body.ssid, by
            if body.clear:
                row.drop_sealed()
            if body.sealed is not None:
                if row.ssid is None:
                    fail(409, 'CONFLICT', '망을 먼저 고르세요.')
                if body.sealed.by != by:
                    fail(400, 'VALIDATION', '봉한 쪽이 요청한 쪽과 다릅니다.')
                row.sealed, row.offer_id, row.step = body.sealed, body.offer_id, 'QR'
                row.sealed_expires_at = now() + SEALED_TTL
            if body.robot_id is not None:
                row.robot_id = body.robot_id
                row.drop_sealed()  # 등록이 끝나면 봉한 덩어리는 더 쓸 데가 없다
            row.rev += 1
            return C.PairingLink(**row.view())

    @app.delete(prefix + '/pairing/link/{link_id}', status_code=204)
    def link_close(link_id: UUID, auth: Identity):
        user = operator(auth)
        row = links.get(link_id)
        if side(row, user, auth[1]) != 'PC':
            missing()
        links.drop(link_id)
        return Response(status_code=204)

    return links
