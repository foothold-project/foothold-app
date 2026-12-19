"""다시 붙음 (relink) 유지 조건 하나하나 (reviewer RL2 · RL3b · RL4 · RL5 · RL6 · RL7 · RL10).

각 시험은 한 조건만 어긋나게 하고 나머지는 유지 조건을 채운다. 그 조건을 지우면 그 시험만 실패해야 한다.
"""
from contextlib import ExitStack
from types import SimpleNamespace
from uuid import UUID

from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import pairing
from apps.server.fh_server.leases import Actor, Arbiter, Holder, Transfer
from apps.server.fh_server.models import Robot
from apps.server.fh_server.realtime import Realtime
from apps.server.fh_server.security import digest
from .test_agent_relink_keep import HEADERS, _sync, driving, rehello, spy_resets
from .test_pairing import P, trial  # noqa: F401  (fixture)
from .test_server_drive import trial as approved_trial  # noqa: F401  (fixture)
from .test_realtime import app_token, receive, screen


def reconnect_not_kept(trial, realtime, rid, lease, resets):
    resets.clear()
    with trial.websocket_connect(P + '/agent/ws', headers=HEADERS(rid)) as new:
        new.send_json(rehello(latched=False, lease_id=lease))
        assert receive(new, 'lease')['lease_id'] is None
        assert resets == [rid]
        assert realtime.arbiter.robot(rid).holder is None


def gap(trial, seeded, monkeypatch, during_gap):
    """끊고, 끊긴 동안 during_gap 을 루프에서 부른 뒤, 같은 lease 로 다시 붙는다: 유지되지 않아야 한다."""
    realtime = trial.app.state.realtime
    resets = spy_resets(realtime, monkeypatch)
    with ExitStack() as old_connection, screen(trial, app_token(trial)) as ws:
        rid, lease = driving(trial, seeded, ws, old_connection)
        old_connection.close()
        assert realtime.agent_link_kept.get(rid) is not None   # 끊길 때는 유지 후보였다
        trial.portal.call(lambda: _sync(lambda: during_gap(realtime, rid)))
        reconnect_not_kept(trial, realtime, rid, lease, resets)


def test_rl2_transfer_during_gap_is_not_kept(trial, seeded, monkeypatch):
    def transfer(realtime, rid):
        realtime.arbiter.robot(rid).transfer = Transfer(None, realtime.clock() + 100, 0)
    gap(trial, seeded, monkeypatch, transfer)


def test_rl3b_closing_screen_is_not_kept(trial, seeded, monkeypatch):
    def closing(realtime, rid):
        for s in realtime.screens.values():
            s.closing = True
    gap(trial, seeded, monkeypatch, closing)


def test_rl4_real_agent_without_field_approval_is_not_kept(trial, seeded, monkeypatch):
    gap(trial, seeded, monkeypatch, lambda realtime, rid: realtime.field_approvals.pop(rid))


ACTOR = Actor('00000000-0000-0000-0000-0000000000aa', 'session', 'conn')


def keeper(*, transfer=None, auth_checked=1.0, holder_type='USER', actor=ACTOR):
    arbiter = Arbiter(lambda: 0.)
    record = arbiter.robot('r')
    record.holder = Holder(actor, 'lease', 0, 0, holder_type=holder_type)
    record.transfer = transfer
    rt = SimpleNamespace(arbiter=arbiter, agent_link_kept={})
    rt.agent_link_kept['r'] = ('stale',)
    kept = Realtime.keep_link_holder(rt, 'r', SimpleNamespace(auth_checked=auth_checked))
    return kept, rt.agent_link_kept


def test_keep_link_holder_baseline_keeps_user_holder():
    kept, table = keeper()
    assert kept is True and table == {'r': (ACTOR, 'lease')}


def test_rl5_keep_link_holder_refuses_during_transfer():
    kept, table = keeper(transfer=Transfer(None, 100., 0))
    assert kept is False and table == {}


def test_rl6_keep_link_holder_refuses_retired_agent():
    kept, table = keeper(auth_checked=float('-inf'))
    assert kept is False and table == {}


def test_rl10_link_kept_is_user_only():
    assert keeper(holder_type='RUN')[0] is False
    assert keeper(holder_type='RUN', actor=None)[0] is False
    assert keeper(actor=None)[0] is False


def test_rl7_pairing_keep_leaves_field_approval_and_only_keep_does(trial, seeded):
    realtime = trial.app.state.realtime
    rid = str(seeded['robots']['mine'])
    token = digest(HEADERS(rid)['authorization'][7:])
    engine = trial.app.state.engine
    def approve():
        with DBSession(engine) as db:
            db.get(Robot, UUID(rid)).field_approval_expires_at = __import__('datetime').datetime(2099, 1, 1)
            db.commit()
    def approved():
        with DBSession(engine) as db:
            return db.get(Robot, UUID(rid)).field_approval_expires_at is not None
    approve()
    assert pairing.revoke_on_agent_connect(realtime.inventory.factory, realtime.settings.org_id, rid, token, keep=True)
    assert approved()
    assert pairing.revoke_on_agent_connect(realtime.inventory.factory, realtime.settings.org_id, rid, token, keep=False)
    assert not approved()
