"""잠금 화면 푸시는 네 갈래만 (P7 06:18 승인): 경로 막힘 · 온도 · 정지 · 연결 끊김."""
from types import SimpleNamespace

from apps.server.fh_server import web_push
from apps.server.fh_server.notifications import KINDS


def test_lock_screen_kinds_are_the_four_groups_only():
    kinds = {kind for kind, _ in KINDS.values()}
    assert web_push.LOCK_SCREEN_KINDS <= kinds
    for bell_only in ('RUN_COMPLETED', 'BATTERY_LOW', 'RUN_FAILED', 'APPROVAL_REQUESTED', 'LEASE_REQUESTED'):
        assert bell_only not in web_push.LOCK_SCREEN_KINDS


def test_bell_only_notes_never_touch_the_push_queue():
    # db 가 None 이어도 끝나야 한다: 네 갈래 밖 알림은 구독 조회 전에 걸러진다.
    web_push.enqueue(None, [SimpleNamespace(kind='RUN_COMPLETED'), SimpleNamespace(kind='BATTERY_LOW')])
