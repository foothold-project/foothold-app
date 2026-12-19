"""A4 Codex P1 (11/29 20:34): lease.respond 은 요청 때 고른 approver 접속인지만 보지 않고, 답하는 그 순간의
역할을 다시 본다. ADMIN 길은 지금도 총괄, OWNER 길은 지금도 그 로봇 담당자여야 한다. 아니면 LEASE_NOT_APPROVER
(403) 이고 요청은 그대로, 넘김은 시작되지 않는다."""
import time

import pytest
from sqlalchemy import create_engine, text

from apps.server.fh_server.leases import Actor, Arbiter, LeaseError
from .test_leases import Clock
from .test_realtime import agent, app_token, receive, reply, rt, screen, send  # noqa: F401


@pytest.mark.parametrize('route', ['ADMIN', 'OWNER'])
def test_respond_rechecks_role_at_answer_time(route):
    a = Arbiter(Clock())
    approver = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    asker = Actor('two', 's2', 'c2', 'two', 'OPERATOR')
    a.request('r', asker, approvers=[approver.connection], route=route)
    req = a.robot('r').request
    with pytest.raises(LeaseError) as error:
        a.respond('r', approver, req.id, True, eligible=lambda r: False)
    assert (error.value.code, error.value.status) == ('LEASE_NOT_APPROVER', 403)
    assert a.robot('r').request is req and a.robot('r').transfer is None
    seen = []
    a.respond('r', approver, req.id, True, eligible=lambda r: seen.append(r) or True)
    assert seen == [route] and a.robot('r').transfer.actor == asker


def test_wire_admin_demoted_after_request_cannot_accept(client, seeded, rt):
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    with engine.begin() as conn:  # 총괄이 담당자라 강등 뒤에도 O_OWN 은 남는다 (관문만으로는 못 막는 경우)
        conn.execute(text('UPDATE robots SET owner_user_id = :u WHERE id = :r'),
                     {'u': seeded['users']['admin'], 'r': rid})
    try:
        with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
                screen(client, app_token(client, 'admin')) as boss:
            assert reply(two, send(two, 'lease.request', rid))['ok']
            asked = receive(boss, 'lease.requested')
            assert asked['route'] == 'ADMIN'
            with engine.begin() as conn:
                conn.execute(text("UPDATE users SET role = 'OPERATOR' WHERE id = :u"),
                             {'u': seeded['users']['admin']})
            # 화면 권한 스냅샷은 늘 새로 읽힌다 (움직임은 0.5 s 이내 스냅샷만). 강등이 스냅샷에 닿은 뒤 답한다.
            boss_peer = next(p for p in rt.screens.values() if p.actor.user == str(seeded['users']['admin']))
            deadline = time.monotonic() + 3
            while 'A' in boss_peer.policy.rights.get(str(rid), ()) and time.monotonic() < deadline:
                time.sleep(0.05)
            assert 'A' not in boss_peer.policy.rights.get(str(rid), ())
            assert 'O_OWN' in boss_peer.policy.rights.get(str(rid), ())  # 담당자라 관문은 지난다
            while True:
                got = reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
                if (got.get('error') or {}).get('code') != 'POLICY_STALE' or time.monotonic() > deadline:
                    break
                time.sleep(0.1)
            assert got['ok'] is False and got['error']['code'] == 'LEASE_NOT_APPROVER', got
            assert rt.arbiter.robot(str(rid)).transfer is None
    finally:
        with engine.begin() as conn:
            conn.execute(text("UPDATE users SET role = 'ORG_ADMIN' WHERE id = :u"), {'u': seeded['users']['admin']})
        engine.dispose()
