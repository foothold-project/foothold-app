"""A cmd dropped for stale agent auth or an uncertain owner leaves a bounded CMD_DROPPED record (still dropped)."""
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.leases import Effect
from apps.server.fh_server.models import Event
from .test_realtime import agent, app_token, drain_audit, rt, screen, take
from .test_realtime_review import run


@pytest.mark.parametrize('cause,reason', [('stale_auth', 'AUTH_STALE'), ('owner_uncertain', 'OWNER_UNCERTAIN')])
def test_dropped_cmd_records_one_event_and_is_not_forwarded(client, seeded, rt, monkeypatch, cause, reason):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        queued = []
        original = rt.queue_audit
        def spy(effect):
            queued.append(effect)
            return original(effect)
        monkeypatch.setattr(rt, 'queue_audit', spy)

        async def drop():
            peer = rt.agents[rid]
            if cause == 'stale_auth':
                peer.auth_checked = rt.clock() - 1
            else:
                rt.owner_uncertain = True
            try:
                for seq in range(1, 21):   # 20 frames in the same second
                    rt.apply([Effect('agent', rid, {'t': 'cmd', 'lease_id': lease, 'seq': seq, 'axes': [0.1, 0, 0]})])
                items = [peer.queue.get_nowait() for _ in range(peer.queue.qsize())]
                for item in items:
                    peer.queue.put_nowait(item)
                return items
            finally:
                rt.owner_uncertain = False
        items = run(client, drop)
        assert not any(item.get('t') == 'cmd' for item in items)
        drops = [e for e in queued if e.body.get('op') == 'CMD_DROPPED']
        assert len(drops) == 1
        assert drops[0].robot == rid and drops[0].body['data']['reason'] == reason
    drain_audit(client, rt)
    with DBSession(client.app.state.engine) as db:
        rows = db.scalars(select(Event).where(Event.code == 'CMD_DROPPED')).all()
    first = [row for row in rows if 'count' not in row.data]   # a later 1 s summary row carries data.count
    assert len(first) == 1 and first[0].data['reason'] == reason and first[0].message
    assert all(row.data['reason'] == reason for row in rows) and len(rows) <= 2
