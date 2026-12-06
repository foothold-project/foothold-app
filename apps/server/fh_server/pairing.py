"""One-use pairing: public code carries no credential; poll secret never persists."""
import asyncio
import hmac
import secrets
from contextlib import suppress
from datetime import timedelta
from uuid import UUID, uuid4

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import Request, Response
from starlette.websockets import WebSocketDisconnect
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert

from apps.contracts import models as C
from . import phone_pass
from .models import Event, Floor, Pairing, PairingOffer, PairingRate, Robot, User, now
from .event_messages import render
from .robots import robot_object
from .scenario_targets import site_purposes
from .security import digest, token
from .wifi_scan import nearby_wifi

TTL = timedelta(minutes=10)
OFFER_TTL = timedelta(minutes=5)
OPEN_OFFER = ('WAITING', 'READ')
MAX_PENDING = 100
REVOKE_CONFIRM_WAIT = 5.0  # 시뮬 끊기: 폰 통행 취소 확인을 기다리는 최대 초


class NoStorePairing:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or not scope['path'].startswith('/api/v1/pairing/'):
            return await self.app(scope, receive, send)
        async def no_store(message):
            if message['type'] == 'http.response.start':
                message = {**message, 'headers': [(k, v) for k, v in message['headers']
                    if k.lower() != b'cache-control'] + [(b'cache-control', b'no-store')]}
            await send(message)
        await self.app(scope, receive, no_store)


def revoke_on_agent_connect(factory, org_id, rid, token_hash, *, keep=False):
    """Persist before publishing a new authenticated real-agent connection."""
    from .api import lock_organization
    with factory.begin() as db:
        lock_organization(db, org_id)
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id,
            Robot.id == UUID(rid), Robot.archived_at.is_(None)).with_for_update())
        if robot is None or not hmac.compare_digest(robot.agent_token_hash, token_hash):
            return False
        if not keep and not robot.simulation and robot.field_approval_expires_at is not None:
            robot.field_approval_expires_at = None
            db.add(render(db, Event(org_id=org_id, robot_id=robot.id, category='SAFETY',
                code='FIELD_APPROVAL_REVOKED', severity='INFO', data={'reason': 'AGENT_RECONNECTED'})))
    return True


async def confirm_revocations(rt, org_id, rid, wait=None):
    """선을 닫기 전에, 붙은 에이전트가 이 로봇의 폰 통행 취소를 받아 확인했는지 기다린다.

    시뮬은 끊어도 몸이 살아 있고, 폰이 몸에 바로 붙을 수 있다. 취소가 닿기 전에 하나뿐인 전달 선을 닫으면
    옛 폰 출입증이 만료까지 통한다 (Codex f3b7e8c4 P1, 05-API-SPEC 폰 출입증 회수). 참이면 다 확인됐다."""
    import logging
    loop = asyncio.get_running_loop()
    deadline = loop.time() + (REVOKE_CONFIRM_WAIT if wait is None else wait)
    clock = rt.phone_pass_clock
    while True:
        peer = rt.agents.get(rid)
        if peer is None or peer.closing:
            break  # 선이 이미 없다: 남은 취소는 다음 연결의 첫 전달로 간다
        try:
            # 읽기 하나도 남은 기한 안에서만 기다린다. 풀 · 문장 timeout 이 기한을 넘기지 않게 (Codex cfd18455 P2).
            left = await asyncio.wait_for(asyncio.to_thread(phone_pass.unconfirmed, rt.factory, org_id, rid, clock),
                                          max(0.0, deadline - loop.time()))
        except Exception:
            # 한 번 못 센 것은 일시 장애일 수 있다. 선이 붙어 있는 동안 전달은 계속되므로 기한 안에서 다시 센다.
            # 기한까지 못 세면 「확인 못 함」 으로 보고 선은 그래도 닫는다 (Codex b383132e · f2cb2c9d P2).
            left = None
        if left == 0:
            return True
        if loop.time() >= deadline:
            break
        await asyncio.sleep(.05)
    logging.getLogger(__name__).warning('Phone revocations unconfirmed before managed disconnect robot=%s', rid)
    return False


async def close_connection(rt, rid, retry=False):
    peer = rt.agents.get(rid)
    if peer is None:
        return
    # A token watcher may already be closing the old socket after commit.
    # In either case, try safe delivery before closing, never fail a durable
    # credential revocation just because the old transport has disappeared.
    with suppress(WebSocketDisconnect, RuntimeError, asyncio.TimeoutError):
        # 서버는 스스로 STOP 을 걸지 않는다: 연결 끊기 · 재등록은 lease null (· field_approval null) 만, 에이전트는 Move(0) 로
        # 제자리 (팀장 12/06 22:42 · Codex ROBOT3I 막음 1: 원인 없는 t=stop 이 재승인 뒤 operator_stop 잠금으로 남음).
        await rt.send_body(peer, {'t': 'lease', 'lease_id': None, 'holder_type': None})
    peer.closing = True
    with suppress(WebSocketDisconnect, RuntimeError, asyncio.TimeoutError):
        # retry: 시뮬 「연결 끊기」. 4403 은 에이전트가 영구 포기하므로 1013 으로 닫아 「다시 연결」 뒤 돌아오게 한다.
        if retry:
            await peer.socket.close(code=1013, reason='ROBOT_DISCONNECTED')
        else:
            await peer.socket.close(code=4403)


def install(app, DB, Identity, fail, authorize, settings, find_robot, robot_event, issuer, check_owner):
    from .api import lock_organization
    prefix = '/api/v1'
    app.add_middleware(NoStorePairing)

    def missing():
        fail(404, 'PAIRING_NOT_FOUND', '연결 코드를 확인하거나 새로 발급하세요.')

    def operator(auth):
        user = auth[0]
        # 운영 결정 2026-11-28: 총괄도 로봇을 붙이고 끊는다 (뒤의 ROBOT_WRITE 관문).
        if user.role not in ('OPERATOR', 'ORG_ADMIN'):
            fail(403, 'FORBIDDEN', '담당 운영자나 총괄만 로봇을 연결할 수 있습니다.')
        return user

    from . import pairing_link
    pairing_link.install(app, DB, Identity, fail, operator, lambda db, request, lane, user=None: rate(db, request, lane, user), prefix)

    @app.get(prefix + '/pairing/wifi-networks', response_model=C.NearbyWifiNetworks)
    def wifi_networks(auth: Identity):
        operator(auth)
        return C.NearbyWifiNetworks(items=nearby_wifi())

    def rate(db, request, lane, user=None):
        at = now()
        window = at.replace(minute=at.minute // 10 * 10, second=0, microsecond=0)
        keys = [(f'{lane}:ip:{request.client.host if request.client else "unknown"}',
                 10 if lane == 'start' else 20)]
        if user is not None:
            keys.append((f'{lane}:user:{user.id}', 10))
        blocked = False
        for key, limit in keys:
            stmt = insert(PairingRate).values(org_id=settings.org_id, key_hash=digest(key),
                window_start=window, count=1)
            count = db.scalar(stmt.on_conflict_do_update(
                index_elements=['org_id', 'key_hash', 'window_start'],
                set_={'count': PairingRate.count + 1}).returning(PairingRate.count))
            blocked |= count > limit
        db.execute(delete(PairingRate).where(PairingRate.org_id == settings.org_id,
            PairingRate.window_start < at - timedelta(days=1)))
        # Invalid codes and 429s must not roll back the attempt counters.
        db.commit()
        if blocked:
            fail(429, 'PAIRING_RATE_LIMIT', '연결 시도가 많습니다. 잠시 뒤 다시 시도하세요.')
        lock_organization(db, settings.org_id)

    def lookup(db, pairing_id):
        row = db.scalar(select(Pairing).where(Pairing.id == pairing_id,
            Pairing.org_id == settings.org_id).with_for_update())
        if row is None or row.expires_at <= now():
            missing()
        return row

    def linked_offer(db, row):
        # An offer-made pairing is confirmable only while its offer is still READ.
        offer = db.scalar(select(PairingOffer).where(PairingOffer.pairing_id == row.id,
            PairingOffer.org_id == settings.org_id).with_for_update())
        if offer is not None and (offer.state != 'READ' or offer.expires_at <= now()):
            missing()
        return offer

    def settle_offer(offer, robot_id):
        if offer is not None:
            offer.state, offer.robot_id = 'PAIRED', robot_id

    def fail_offer(db, row, offer):
        # Persist before the 409 so the phone sees FAILED and the robot stops polling.
        offer.state = 'FAILED'
        row.consumed, row.token_ciphertext = True, None
        db.commit()

    def offer_status(row):
        if row.state in OPEN_OFFER and row.expires_at <= now():
            row.state = 'EXPIRED'
        return C.PairingOfferStatus(offer_id=row.id, state=row.state, expires_at=row.expires_at,
            robot_serial=row.robot_serial, pairing_id=row.pairing_id, robot_id=row.robot_id,
            wifi_stage=row.wifi_stage, wifi_reason=row.wifi_reason, wifi_only=row.wifi_only)

    @app.post(prefix + '/pairing/offer', response_model=C.PairingOffered, response_model_exclude_none=True)
    def offer(request: Request, response: Response, auth: Identity, db: DB,
              body: C.PairingOfferRequest | None = None):
        """Phone side: a short single-use code for the QR. No secret, no key."""
        user = operator(auth)
        rate(db, request, 'offer', user)
        robot_id = None if body is None else body.robot_id
        if robot_id is not None:
            # Wi-Fi only for a registered robot: same org, and an OPERATOR only for the robot in their charge.
            robot = db.scalar(select(Robot).where(Robot.id == robot_id, Robot.org_id == user.org_id,
                Robot.archived_at.is_(None)))
            if robot is None or user.role == 'OPERATOR' and robot.owner_user_id != user.id:
                fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        mine = (PairingOffer.org_id == user.org_id, PairingOffer.created_by == user.id,
                PairingOffer.state.in_(OPEN_OFFER))
        # A new QR closes every earlier open code of this operator immediately.
        old = [p for p in db.scalars(select(PairingOffer.pairing_id).where(*mine)) if p is not None]
        if old:
            db.execute(update(Pairing).where(Pairing.id.in_(old), Pairing.robot_id.is_(None))
                .values(consumed=True, token_ciphertext=None))
        db.execute(update(PairingOffer).where(*mine).values(state='EXPIRED'))
        db.execute(delete(PairingOffer).where(PairingOffer.org_id == user.org_id,
            PairingOffer.expires_at < now() - timedelta(days=1)))
        code = secrets.token_urlsafe(18)
        row = PairingOffer(id=uuid4(), org_id=user.org_id, created_by=user.id, code_hash=digest(code),
            expires_at=now() + OFFER_TTL, state='WAITING', robot_id=robot_id, wifi_only=robot_id is not None)
        db.add(row)
        response.headers['Cache-Control'] = 'no-store'
        # wifiqr-1202: the SSID is only echoed, never stored. The phone adds its own origin and the
        # typed password to build the QR. A PC hands the password to its joined phone only sealed
        # with the link key (pairing_link · PairingSealed), so the plaintext never reaches this server.
        setup = None if body is None or body.network is None else C.PairingSetupQr(
            code=code, ssid=body.network.ssid, wifi_only=True if robot_id is not None else None)
        return C.PairingOffered(offer_id=row.id, code=code, expires_at=row.expires_at, setup=setup)

    @app.post(prefix + '/pairing/offer/claim', response_model=C.PairingOfferClaimed)
    def offer_claim(body: C.PairingOfferClaim, request: Request, response: Response, db: DB):
        """Robot side: code read from the phone QR plus serial. Only this reply carries the poll secret."""
        rate(db, request, 'offer-claim')
        row = db.scalar(select(PairingOffer).where(PairingOffer.org_id == settings.org_id,
            PairingOffer.code_hash == digest(body.code)).with_for_update())
        if row is not None and row.state == 'WAITING' and row.expires_at <= now():
            row.state, row.wifi_reason = 'EXPIRED', 'QR_EXPIRED'
            db.commit()
            missing()
        if row is not None and row.wifi_only:
            # Wi-Fi only: never a new pairing nor a token change; the robot keeps its saved credentials.
            missing()
        if row is not None and row.state in ('READ', 'PAIRED'):
            # The robot gets the same 404; only the offer's maker sees why (wifiqr-1202).
            row.wifi_reason = 'QR_REUSED'
            db.commit()
        if row is None or row.state != 'WAITING':
            missing()
        if db.scalar(select(func.count()).select_from(Pairing).where(
                Pairing.org_id == settings.org_id, Pairing.robot_id.is_(None),
                Pairing.expires_at > now())) >= MAX_PENDING:
            fail(429, 'PAIRING_CAPACITY', '연결 대기가 많습니다. 잠시 뒤 다시 시도하세요.')
        poll_secret, raw, identifier = token(), token(), uuid4()
        nonce = secrets.token_bytes(12)
        ciphertext = nonce + AESGCM(digest('pairing-token:' + poll_secret)).encrypt(nonce, raw.encode(), identifier.bytes)
        # The pairings code is random and never shown; only the offer code was public.
        db.add(Pairing(id=identifier, org_id=settings.org_id, code_hash=digest('offer:' + token()),
            poll_hash=digest(poll_secret), token_hash=digest(raw), token_ciphertext=ciphertext,
            robot_serial=body.robot_serial, expires_at=row.expires_at, consumed=False,
            claimed_by=row.created_by))
        db.flush()
        row.state, row.robot_serial, row.pairing_id = 'READ', body.robot_serial, identifier
        response.headers['Cache-Control'] = 'no-store'
        return C.PairingOfferClaimed(pairing_id=identifier, expires_at=row.expires_at, poll_secret=poll_secret)

    @app.post(prefix + '/pairing/offer/wifi', status_code=204)
    def offer_wifi(body: C.PairingOfferWifi, request: Request, db: DB):
        """Robot side (wifiqr-1202): field Wi-Fi progress for the app. Does not consume the code.
        Its own rate lane, so progress reports never eat the claim budget behind a shared NAT."""
        rate(db, request, 'offer-wifi')
        row = db.scalar(select(PairingOffer).where(PairingOffer.org_id == settings.org_id,
            PairingOffer.code_hash == digest(body.code)).with_for_update())
        if row is None or row.state not in OPEN_OFFER:
            missing()
        if row.expires_at <= now():
            row.state, row.wifi_reason = 'EXPIRED', 'QR_EXPIRED'
            db.commit()
            missing()
        if row.wifi_only:
            # Review W4: only the named robot, by its own agent token, may report a Wi-Fi-only move.
            # The token names the reporting robot; it must be the offer's robot.
            raw = request.headers.get('authorization', '')
            reporters = db.scalars(select(Robot.id).where(Robot.org_id == settings.org_id,
                Robot.archived_at.is_(None), Robot.agent_token_hash == digest(raw[7:])).limit(2)).all() \
                if raw.startswith('Bearer ') and raw[7:] else []
            if len(reporters) != 1 or reporters[0] != row.robot_id:
                fail(403, 'FORBIDDEN', '이 로봇의 Wi-Fi 옮기기 코드가 아닙니다.')
        keep = row.wifi_reason if row.wifi_reason in ('QR_EXPIRED', 'QR_REUSED') and body.stage == 'RETURNED' else None
        # Review W5: a RETURNED after a refused claim never hides the reason the server already wrote.
        row.wifi_stage, row.wifi_reason = body.stage, keep or body.reason
        if row.wifi_only and body.stage == 'JOINED':
            row.state = 'PAIRED'  # the move is the whole job; the code closes
        db.commit()
        return Response(status_code=204)

    @app.get(prefix + '/pairing/offer/{offer_id}', response_model=C.PairingOfferStatus)
    def offer_get(offer_id: UUID, response: Response, auth: Identity, db: DB):
        """Phone side: WAITING, READ, PAIRED, EXPIRED or FAILED. Never a secret."""
        user = operator(auth)
        row = db.scalar(select(PairingOffer).where(PairingOffer.id == offer_id,
            PairingOffer.org_id == user.org_id, PairingOffer.created_by == user.id).with_for_update())
        if row is None:
            missing()
        response.headers['Cache-Control'] = 'no-store'
        return offer_status(row)

    @app.post(prefix + '/pairing/offer/{offer_id}/send-to-phone', response_model=C.PairingOfferSent)
    async def offer_send(offer_id: UUID, body: C.PairingOfferSend, response: Response, auth: Identity, db: DB):
        """PC side (팀장 18:59 · OWNER-1859): hand this QR to the same person's other connections (the phone app).
        Only the maker's WAITING offer whose code hash matches; the sending session itself gets nothing."""
        user, session = auth[0], auth[1]
        def lookup_offer():
            row = db.scalar(select(PairingOffer).where(PairingOffer.id == offer_id,
                PairingOffer.org_id == user.org_id, PairingOffer.created_by == user.id))
            if (row is None or row.state != 'WAITING' or row.expires_at <= now()
                    or not secrets.compare_digest(row.code_hash, digest(body.code))):
                missing()
            db.commit()
            return row
        row = await asyncio.to_thread(lookup_offer)
        frame = C.ScreenPairingQr(offer_id=row.id, code=body.code, expires_at=row.expires_at).model_dump(mode='json')
        response.headers['Cache-Control'] = 'no-store'
        return C.PairingOfferSent(delivered=app.state.realtime.to_other_sessions(str(user.id), str(session.id), frame))

    @app.post(prefix + '/pairing/start', response_model=C.PairingStarted)
    def start(body: C.PairingStart, request: Request, response: Response, db: DB):
        rate(db, request, 'start')
        db.execute(delete(Pairing).where(Pairing.org_id == settings.org_id, Pairing.expires_at <= now()))
        if db.scalar(select(func.count()).select_from(Pairing).where(
                Pairing.org_id == settings.org_id, Pairing.robot_id.is_(None))) >= MAX_PENDING:
            fail(429, 'PAIRING_CAPACITY', '연결 대기가 많습니다. 잠시 뒤 다시 시도하세요.')
        poll_secret, raw, identifier = token(), token(), uuid4()
        for _ in range(20):
            code = f'{secrets.randbelow(1_000_000):06d}'
            if db.scalar(select(Pairing.id).where(Pairing.code_hash == digest(code))) is None:
                break
        else:
            fail(503, 'PAIRING_CAPACITY', '새 연결 코드를 준비하지 못했습니다.')
        nonce = secrets.token_bytes(12)
        # The poll secret is the encryption key; the server stores only its hash.
        # Confirm activates this pre-generated credential without exposing it.
        ciphertext = nonce + AESGCM(digest('pairing-token:' + poll_secret)).encrypt(nonce, raw.encode(), identifier.bytes)
        row = Pairing(id=identifier, org_id=settings.org_id, code_hash=digest(code),
            poll_hash=digest(poll_secret), token_hash=digest(raw), token_ciphertext=ciphertext,
            robot_serial=body.robot_serial, expires_at=now() + TTL, consumed=False)
        db.add(row)
        response.headers['Cache-Control'] = 'no-store'
        return C.PairingStarted(pairing_id=identifier, code=code, expires_at=row.expires_at,
                                poll_secret=poll_secret)

    @app.post(prefix + '/pairing/claim', response_model=C.PairingClaimed)
    def claim(body: C.PairingClaim, request: Request, response: Response, auth: Identity, db: DB):
        user = operator(auth)
        rate(db, request, 'claim', user)
        row = db.scalar(select(Pairing).where(Pairing.org_id == settings.org_id,
            Pairing.code_hash == digest(body.code)).with_for_update())
        if (row is None or row.expires_at <= now() or row.robot_id is not None
                or row.consumed or row.claimed_by not in (None, user.id)):
            missing()
        row.claimed_by = user.id
        response.headers['Cache-Control'] = 'no-store'
        return C.PairingClaimed(pairing_id=row.id, robot_serial=row.robot_serial, expires_at=row.expires_at)

    @app.post(prefix + '/pairing/{pairing_id}/confirm', response_model=C.RobotSummary)
    async def confirm(pairing_id: UUID, body: C.PairingConfirm, response: Response, auth: Identity, db: DB):
        user = operator(auth)
        row = await asyncio.to_thread(lookup, db, pairing_id)
        if row.claimed_by != user.id or row.robot_id is not None or row.consumed:
            missing()
        offer = await asyncio.to_thread(linked_offer, db, row)
        if not body.name.strip():
            fail(400, 'VALIDATION', '로봇 이름을 입력하세요.')
        return await settle(user, row, offer, body, response, db)

    async def settle(user, row, offer, body, response, db, via=None):
        """확인 (사람) 과 설치 = 등록 (via='INSTALL') 이 같이 쓰는 등록 · 재연결. 기록의 사람은 user."""
        tag = {'via': via} if via else {}
        def check_floor():
            # 층 없음은 404 FLOOR_NOT_FOUND (웹이 맨 404 를 「코드 만료」 로 읽어 따로 둔다). 장소 용도 (Site.purpose) 가 SIM 이면 실기를 두지 않는다.
            if body.floor_id is None:
                return
            if db.scalar(select(Floor.id).where(Floor.id == body.floor_id, Floor.org_id == user.org_id,
                    Floor.archived_at.is_(None))) is None:
                fail(404, 'FLOOR_NOT_FOUND', '층을 찾을 수 없습니다.')
            if 'SIM' in site_purposes(db, user.org_id, [body.floor_id]):
                fail(422, C.SIM_MAP_REQUIRES_SIM_ROBOT, '시뮬 장소의 층에는 실기 로봇을 둘 수 없습니다.')

        def owner_for(current):
            # 담당 규칙은 PATCH /robots/{id} 와 같다: 지금 (새 로봇은 확인한 사람) 과 다르면 총괄만, 대상은 check_owner.
            if body.owner_user_id is None or body.owner_user_id == current:
                return current
            if user.role != 'ORG_ADMIN':
                fail(403, 'FORBIDDEN', '담당 지정은 총괄 관리자만 할 수 있습니다.')
            check_owner(db, user, body.owner_user_id)
            return body.owner_user_id

        def place(robot):
            if body.floor_id is not None:
                robot.last_floor_id, robot.last_floor_source = body.floor_id, 'HUMAN'
            return {'floor_id': str(body.floor_id)} if body.floor_id is not None else {}

        def existing_robot():
            return db.scalar(select(Robot).where(Robot.serial == row.robot_serial,
                Robot.archived_at.is_(None)).with_for_update())
        # 0xFFFF0000..0xFFFFFFFF denotes a MAC-derived placeholder, not a
        # unique body identity. Reconnect those records only by saved token.
        mac_placeholder = 0xFFFF0000 <= int(row.robot_serial.split('-')[0]) <= 0xFFFFFFFF
        existing = None if mac_placeholder else await asyncio.to_thread(existing_robot)
        if existing is not None:
            if (existing.org_id != user.org_id or existing.simulation
                    or (user.role != 'ORG_ADMIN' and existing.owner_user_id != user.id)):
                if offer is not None:
                    await asyncio.to_thread(fail_offer, db, row, offer)
                fail(409, 'ROBOT_ALREADY_PAIRED', '담당 운영에게 넘겨받기 또는 삭제를 요청하세요.')
        await asyncio.to_thread(check_floor)
        if existing is not None:
            old_owner = existing.owner_user_id
            owner = await asyncio.to_thread(owner_for, old_owner)
            rt, rid = app.state.realtime, str(existing.id)
            rt.begin_robot_change(rid)
            try:
                rt.set_field_approval(rid, None)
                def reconnect():
                    if existing.field_approval_expires_at is not None:
                        robot_event(db, user, existing, 'FIELD_APPROVAL_REVOKED', {'reason': 'REPAIRED'})
                    existing.owner_user_id = owner
                    floor = place(existing)
                    existing.name = body.name.strip()
                    existing.agent_token_hash = row.token_hash
                    existing.field_approval_expires_at = None
                    phone_pass.revoke(db, user.org_id, robot_id=existing.id, clock=issuer.clock)
                    row.robot_id = existing.id
                    settle_offer(offer, existing.id)
                    moved = {'old_owner_user_id': str(old_owner) if old_owner else None} if owner != old_owner else {}
                    robot_event(db, user, existing, 'ROBOT_REPAIRED', {'name': existing.name, **moved, **floor, **tag})
                    db.commit()
                await asyncio.to_thread(reconnect)
                rt.set_field_approval(rid, None)
                if owner != old_owner:
                    rt.robot_changed(rid, old_owner=str(old_owner) if old_owner else None)
                await close_connection(rt, rid)
                response.headers['Cache-Control'] = 'no-store'
                return await asyncio.to_thread(robot_object, db, existing, user, rt)
            finally:
                rt.end_robot_change(rid)
        def free_name(name):
            # 등록은 이름 겹침으로 막히지 않는다 (팀장 12/05 18:11 · 12/04 조선대 EDU 409): 이 조직의 다른 활성 로봇과
            # 같으면 꼬리 -<pairing id 앞 4> 를 붙여 새 로봇으로 만든다 (설치 등록과 같은 규칙 · 등록 정보 칸에서 바꿈).
            taken = db.scalar(select(Robot.id).where(Robot.org_id == user.org_id, Robot.name == name,
                Robot.archived_at.is_(None))) is not None
            return name + '-' + row.id.hex[:4] if taken else name

        def create():
            robot = Robot(org_id=user.org_id, owner_user_id=owner_for(user.id), name=free_name(body.name.strip()),
                model='unitree_go2', simulation=False, serial=row.robot_serial, agent_token_hash=row.token_hash)
            floor = place(robot)
            db.add(robot)
            db.flush()
            row.robot_id = robot.id
            settle_offer(offer, robot.id)
            robot_event(db, user, robot, 'ROBOT_CREATED', {'name': robot.name, 'paired': True, **floor, **tag})
            return robot_object(db, robot, user, app.state.realtime)
        response.headers['Cache-Control'] = 'no-store'
        return await asyncio.to_thread(create)

    @app.post(prefix + '/pairing/install/claim', response_model=C.PairingOfferClaimed)
    async def install_claim(body: C.PairingInstallClaim, request: Request, response: Response, db: DB):
        """Robot side (설치 = 등록 · 팀장 12/04 19:10): 「설치 명령 복사」 를 누른 사람이 이미 권한 확인을 거쳤으므로
        그 열쇠가 넘긴 1 회용 표로 바로 등록한다. 이름은 Go2-<serial 끝 4> (재연결이면 지금 이름). 답만 poll_secret 을 담는다."""
        from .system_info import take_enroll_ticket
        await asyncio.to_thread(rate, db, request, 'install-claim')
        held = take_enroll_ticket(body.ticket)
        if held is None or held[0] != settings.org_id:
            missing()
        def prepare():
            user = db.scalar(select(User).where(User.id == held[1], User.org_id == settings.org_id,
                User.archived_at.is_(None), User.locked.is_(False)))
            if user is None or user.role not in ('OPERATOR', 'ORG_ADMIN'):
                missing()
            if db.scalar(select(func.count()).select_from(Pairing).where(
                    Pairing.org_id == settings.org_id, Pairing.robot_id.is_(None),
                    Pairing.expires_at > now())) >= MAX_PENDING:
                fail(429, 'PAIRING_CAPACITY', '연결 대기가 많습니다. 잠시 뒤 다시 시도하세요.')
            poll_secret, raw, identifier = token(), token(), uuid4()
            nonce = secrets.token_bytes(12)
            ciphertext = nonce + AESGCM(digest('pairing-token:' + poll_secret)).encrypt(nonce, raw.encode(), identifier.bytes)
            row = Pairing(id=identifier, org_id=settings.org_id, code_hash=digest('install:' + token()),
                poll_hash=digest(poll_secret), token_hash=digest(raw), token_ciphertext=ciphertext,
                robot_serial=body.robot_serial, expires_at=now() + TTL, consumed=False, claimed_by=user.id)
            db.add(row)
            db.flush()
            # MAC 대체값 serial (0xFFFF0000..) 은 몸을 가리지 않는다 (12/04 19:48 조선대 EDU 가 Go2 X 와 같은 값).
            # 그 serial 로 기존 로봇 이름을 가져오면 같은 이름이 겹쳐 robots_active_org_name 409 가 났다.
            mac_placeholder = 0xFFFF0000 <= int(body.robot_serial.split('-')[0]) <= 0xFFFFFFFF
            same = None if mac_placeholder else db.scalar(select(Robot.name).where(
                Robot.serial == body.robot_serial, Robot.org_id == settings.org_id, Robot.archived_at.is_(None)))
            name = same or 'Go2-' + body.robot_serial.replace('-', '')[-4:]
            if same is None and db.scalar(select(Robot.id).where(Robot.org_id == settings.org_id, Robot.name == name,
                    Robot.archived_at.is_(None))) is not None:
                name += '-' + identifier.hex[:4]  # 새 로봇 이름이 기존 로봇과 겹치지 않게 (나중에 웹에서 바꿈)
            return user, row, poll_secret, name
        user, row, poll_secret, name = await asyncio.to_thread(prepare)
        await settle(user, row, None, C.PairingConfirm(name=name), response, db, via='INSTALL')
        await asyncio.to_thread(db.commit)
        response.headers['Cache-Control'] = 'no-store'
        return C.PairingOfferClaimed(pairing_id=row.id, expires_at=row.expires_at, poll_secret=poll_secret)

    @app.post(prefix + '/pairing/{pairing_id}/poll', response_model=C.PairingWaiting | C.PairingPaired)
    def poll(pairing_id: UUID, body: C.PairingPoll, request: Request, response: Response, db: DB):
        row = db.scalar(select(Pairing).where(Pairing.id == pairing_id,
            Pairing.org_id == settings.org_id).with_for_update())
        valid = hmac.compare_digest(row.poll_hash if row else bytes(32), digest(body.poll_secret))
        if not valid or row is None or row.expires_at <= now():
            missing()
        response.headers['Cache-Control'] = 'no-store'
        if row.consumed:
            return C.PairingWaiting(state='consumed')
        if row.robot_id is None:
            return C.PairingWaiting(state='waiting')
        # A revoke/delete between confirm and poll must never release an old key.
        robot = db.scalar(select(Robot).where(Robot.id == row.robot_id,
            Robot.org_id == settings.org_id, Robot.archived_at.is_(None)))
        if robot is None or not hmac.compare_digest(robot.agent_token_hash, row.token_hash):
            missing()
        encrypted = row.token_ciphertext
        raw = AESGCM(digest('pairing-token:' + body.poll_secret)).decrypt(encrypted[:12], encrypted[12:], row.id.bytes).decode()
        row.consumed, row.token_ciphertext = True, None
        address = request.url.replace(scheme='wss' if request.url.scheme == 'https' else 'ws',
                                      path=prefix + '/agent/ws', query='')
        return C.PairingPaired(robot_id=row.robot_id, agent_token=raw, agent_ws_url=str(address))

    # Retired human confirmation API: keep a clear response for older clients.
    @app.post(prefix + '/robots/{robot_id}/field-approval', response_model=C.FieldApproval)
    async def approve(robot_id: UUID, body: C.FieldApprovalRequest, auth: Identity, db: DB):
        user = operator(auth)
        row = await asyncio.to_thread(find_robot, db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        fail(410, 'FIELD_APPROVAL_RETIRED', '현장 안전 확인 없이 담당·연결·서버 설정으로 조종 가능 여부를 확인합니다.')

    @app.delete(prefix + '/robots/{robot_id}/field-approval', status_code=204)
    async def revoke(robot_id: UUID, auth: Identity, db: DB):
        user = operator(auth)
        row = await asyncio.to_thread(find_robot, db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        fail(410, 'FIELD_APPROVAL_RETIRED', '현장 승인 해제는 사용하지 않습니다. 조종을 멈추려면 STOP을 누르세요.')

    @app.delete(prefix + '/robots/{robot_id}/connection', status_code=204)
    async def disconnect(robot_id: UUID, auth: Identity, db: DB):
        user = operator(auth)
        row = await asyncio.to_thread(find_robot, db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        rt, rid = app.state.realtime, str(robot_id)
        rt.begin_robot_change(rid)
        try:
            rt.set_field_approval(rid, None)
            def write():
                if row.simulation:
                    # 시뮬 · 데모: 연결 키는 시뮬 관리자 몫이라 바꾸지 않고, 다시 연결할 때까지 그 몸의 연결을 받지 않는다.
                    # 몸 (시뮬 관리자 슬롯) · 담당 · 세대는 그대로 둔다 (11/29 데모 = 실기).
                    row.disconnected_at = row.disconnected_at or now()
                else:
                    row.agent_token_hash = digest(token())
                if row.field_approval_expires_at is not None:
                    robot_event(db, user, row, 'FIELD_APPROVAL_REVOKED', {'reason': 'DISCONNECTED'})
                row.field_approval_expires_at = None
                phone_pass.revoke(db, user.org_id, robot_id=row.id, clock=issuer.clock)
                robot_event(db, user, row, 'ROBOT_DISCONNECTED', {'simulation': True} if row.simulation else {})
                db.commit()
            simulation = row.simulation is True
            await asyncio.to_thread(write)
            rt.set_field_approval(rid, None)
            if simulation:
                await confirm_revocations(rt, user.org_id, rid)
            await close_connection(rt, rid, retry=simulation)
        finally:
            rt.end_robot_change(rid)

    @app.post(prefix + '/robots/{robot_id}/connection', status_code=204)
    def reconnect(robot_id: UUID, auth: Identity, db: DB):
        # 「다시 연결」: 시뮬 · 데모는 끊기 표시만 지우면 그 몸의 에이전트가 같은 연결 키로 다시 붙는다.
        # 실기는 끊을 때 연결 키를 폐기했으므로 연결 코드 (pairing) 로만 다시 붙는다.
        user = operator(auth)
        row = find_robot(db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        if not row.simulation:
            fail(409, 'PAIRING_REQUIRED', '실기 로봇은 연결 코드로 다시 연결하세요.')
        if row.disconnected_at is None:
            return
        row.disconnected_at = None
        robot_event(db, user, row, 'ROBOT_RECONNECTED', {})
        db.commit()
