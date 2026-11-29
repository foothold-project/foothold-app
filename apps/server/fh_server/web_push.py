"""Send short-lived Web Push messages for the durable user inbox."""
import asyncio
import base64
from datetime import timedelta
import json
import logging
from pathlib import Path
import re

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import case, delete, func, select
from sqlalchemy.dialects.postgresql import insert

from apps.contracts import models as C
from .models import Notification, PushDelivery, PushSubscription, Session, User, now

log = logging.getLogger(__name__)
PUSH_TTL = timedelta(minutes=5)
MAX_SUBSCRIPTIONS = 8
PROVIDER_ENDPOINT = re.compile(
    r'https://(?:fcm\.googleapis\.com/fcm/send/|updates\.push\.services\.mozilla\.com/w?push/v[12]/'
    r'|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.push\.apple\.com/)[A-Za-z0-9._~:-]+\Z', re.ASCII)


def b64url(data):
    return base64.urlsafe_b64encode(data).decode('ascii').rstrip('=')


class Sender:
    def __init__(self, private, subject):
        from py_vapid import Vapid

        if not isinstance(private, ec.EllipticCurvePrivateKey) or not isinstance(private.curve, ec.SECP256R1):
            raise ValueError('Web Push requires a P-256 VAPID private key')
        self.vapid = Vapid()
        self.vapid.private_key = private
        self.public_key = b64url(private.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint))
        self.subject = subject

    def send(self, subscription, payload, ttl):
        from pywebpush import WebPushException, webpush
        from requests import RequestException, Response, Session as HttpSession

        class ProviderSession(HttpSession):
            def post(self, url, **kwargs):
                # Only provider status is needed. Do not follow redirects or
                # download/log arbitrary response bodies and headers.
                with super().post(url, allow_redirects=False, stream=True, **kwargs) as upstream:
                    response = Response()
                    response.status_code = upstream.status_code
                    response._content = b''
                    return response

        if not PROVIDER_ENDPOINT.fullmatch(subscription.endpoint):
            return 400
        with ProviderSession() as http:
            http.trust_env = False
            try:
                result = webpush({'endpoint': subscription.endpoint, 'keys': subscription.keys},
                    data=json.dumps(payload, ensure_ascii=False), vapid_private_key=self.vapid,
                    vapid_claims={'sub': self.subject}, ttl=ttl, timeout=3, requests_session=http)
                return result.status_code
            except WebPushException as exc:
                return exc.status_code or 503
            except RequestException:
                return 503


def load_sender(key_file, subject, public=None, private=None):
    if not (key_file or public or private):
        return None
    if not subject or not re.fullmatch(r'(?:mailto:|https://)\S+', subject):
        raise ValueError('Web Push requires a mailto: or https:// contact')
    if key_file and (public or private):
        raise ValueError('Configure one Web Push VAPID key source')
    try:
        if key_file:
            key = serialization.load_pem_private_key(Path(key_file).read_bytes(), password=None)
        else:
            if not public or not private or not re.fullmatch(r'[A-Za-z0-9_-]{43}', private):
                raise ValueError
            raw = base64.urlsafe_b64decode(private + '=')
            if b64url(raw) != private:
                raise ValueError
            key = ec.derive_private_key(int.from_bytes(raw, 'big'), ec.SECP256R1())
    except (OSError, TypeError, ValueError):
        raise ValueError('Cannot load the configured Web Push VAPID key') from None
    sender = Sender(key, subject)
    if public and public != sender.public_key:
        raise ValueError('Web Push VAPID keys do not match')
    return sender


def active_sessions(at):
    expiry = case((Session.client == 'app', Session.refresh_expires_at), else_=Session.expires_at)
    return select(Session.id).where(Session.org_id == PushSubscription.org_id,
        Session.user_id == PushSubscription.user_id, Session.id == PushSubscription.session_id,
        Session.revoked_at.is_(None), expiry > at).exists()


def enqueue(db, notes):
    if not notes:
        return
    at = now()
    subscribed = list(db.execute(select(PushSubscription.id, PushSubscription.user_id)
        .where(PushSubscription.org_id == notes[0].org_id,
               PushSubscription.user_id.in_({note.user_id for note in notes}), active_sessions(at))))
    if not subscribed:
        return
    db.flush()
    by_user = {note.user_id: note for note in notes}
    for sub_id, user_id in subscribed:
        note = by_user[user_id]
        db.add(PushDelivery(org_id=note.org_id, subscription_id=sub_id, notification_id=note.id,
                            expires_at=at + PUSH_TTL, next_attempt_at=at))


def deliver_one(factory, org_id, sender):
    at = now()
    expired_subscription = None
    with factory.begin() as db:
        row = db.execute(select(PushDelivery, PushSubscription, Notification, User, active_sessions(at))
            .join(PushSubscription, PushSubscription.id == PushDelivery.subscription_id)
            .join(Notification, Notification.id == PushDelivery.notification_id)
            .join(User, User.id == PushSubscription.user_id)
            .where(PushDelivery.org_id == org_id, PushSubscription.org_id == org_id,
                   User.org_id == org_id, Notification.org_id == org_id,
                   Notification.user_id == PushSubscription.user_id, PushDelivery.next_attempt_at <= at)
            .order_by(PushDelivery.next_attempt_at, PushDelivery.notification_id).limit(1)
            .with_for_update(of=PushDelivery, skip_locked=True)).first()
        if row is None:
            return False
        queued, sub, note, user, session_active = row
        critical = note.kind.startswith('STOP_REQUEST')
        if (at >= queued.expires_at or not session_active or user.locked or user.archived_at
                or (not critical and user.notify_prefs.get(note.kind, True) is False)):
            db.delete(queued)
        else:
            # The lock-screen alert and provider get no account or robot data.
            # The authenticated inbox remains the source of the event and link.
            payload = {'title': 'FOOTHOLD', 'body': '정지 요청을 확인하세요.' if note.kind == 'STOP_REQUESTED'
                       else '새 알림을 확인하세요.', 'tag': f'fh-{note.id}', 'url': '#/history'}
            ttl = max(1, int((queued.expires_at - at).total_seconds()))
            status = sender.send(sub, payload, ttl)
            if status == 429 or status >= 500 or status in (401, 403):
                queued.next_attempt_at = min(queued.expires_at, now() + timedelta(seconds=30))
                log.warning('Web Push deferred (provider status %s)', status)
            else:
                db.delete(queued)
                if status in (404, 410):
                    expired_subscription = (sub.id, sub.session_id, sub.keys)
                elif not 200 <= status < 300:
                    log.warning('Web Push rejected (provider status %s)', status)
    if expired_subscription is not None:
        sub_id, session_id, keys = expired_subscription
        # Start a new transaction so an unsubscribe never deadlocks with the
        # delivery-row lock. Preserve a subscription renewed in the meantime.
        with factory.begin() as db:
            db.execute(delete(PushSubscription).where(PushSubscription.id == sub_id,
                PushSubscription.session_id == session_id, PushSubscription.keys == keys))
    return True


def prune(factory, org_id):
    at = now()
    with factory.begin() as db:
        db.execute(delete(PushSubscription).where(PushSubscription.org_id == org_id, ~active_sessions(at)))
        db.execute(delete(PushDelivery).where(PushDelivery.org_id == org_id, PushDelivery.expires_at <= at))


async def watch(factory, org_id, sender, stopped):
    next_prune = 0
    while not stopped.is_set():
        delay = 2 if sender else 60
        try:
            tick = asyncio.get_running_loop().time()
            if tick >= next_prune:
                await asyncio.to_thread(prune, factory, org_id)
                next_prune = tick + 60
            if sender and await asyncio.to_thread(deliver_one, factory, org_id, sender):
                continue
        except Exception:
            log.warning('Web Push worker deferred; delivery queue retained')
        try:
            await asyncio.wait_for(stopped.wait(), timeout=delay)
        except TimeoutError:
            pass


def install(app, DB, Identity, fail, sender):
    def own(user):
        return (PushSubscription.org_id == user.org_id, PushSubscription.user_id == user.id)

    @app.get('/api/v1/push/config', response_model=C.PushConfig)
    def config(auth: Identity, db: DB):
        if sender is None:
            return C.PushConfig(public_key=None)
        user, session = auth
        registered = db.scalar(select(PushSubscription.id).where(*own(user),
            PushSubscription.session_id == session.id).limit(1)) is not None
        return C.PushConfig(public_key=sender.public_key, registered=registered)

    @app.post('/api/v1/push/subscribe', status_code=204)
    def subscribe(body: C.PushSubscribe, auth: Identity, db: DB):
        if not PROVIDER_ENDPOINT.fullmatch(body.endpoint):
            fail(400, 'VALIDATION', '지원하는 브라우저 푸시 주소인지 확인하세요.')
        try:
            auth_bytes = base64.urlsafe_b64decode(body.keys.auth + '==')
            point = base64.urlsafe_b64decode(body.keys.p256dh + '=')
            if b64url(auth_bytes) != body.keys.auth or b64url(point) != body.keys.p256dh or point[0] != 4:
                raise ValueError
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
        except ValueError:
            fail(400, 'VALIDATION', '기기의 푸시 구독 형식을 확인하세요.')
        if sender is None:
            fail(503, 'PUSH_UNAVAILABLE', '이 서버에서 기기 푸시를 사용할 수 없습니다.')
        user, session = auth
        db.execute(delete(PushSubscription).where(*own(user), ~active_sessions(now())))
        existing = db.scalar(select(PushSubscription.id).where(*own(user), PushSubscription.endpoint == body.endpoint))
        if existing is None and db.scalar(select(func.count()).select_from(PushSubscription).where(*own(user))) >= MAX_SUBSCRIPTIONS:
            fail(409, 'PUSH_SUBSCRIPTION_LIMIT', '더 등록하려면 이전 기기에서 푸시를 해제하세요.')
        statement = insert(PushSubscription).values(org_id=user.org_id, user_id=user.id, session_id=session.id,
            endpoint=body.endpoint, keys=body.keys.model_dump())
        org_scope, user_scope = own(user)
        result = db.scalar(statement.on_conflict_do_update(index_elements=[PushSubscription.endpoint],
            set_={'session_id': statement.excluded.session_id, 'keys': statement.excluded['keys']},
            where=org_scope & user_scope).returning(PushSubscription.id))
        if result is None:
            fail(409, 'PUSH_SUBSCRIPTION_IN_USE', '기기에서 푸시를 해제한 뒤 다시 등록하세요.')

    @app.delete('/api/v1/push/subscribe', status_code=204)
    def unsubscribe(body: C.PushUnsubscribe, auth: Identity, db: DB):
        db.execute(delete(PushSubscription).where(*own(auth[0]), PushSubscription.endpoint == body.endpoint))
