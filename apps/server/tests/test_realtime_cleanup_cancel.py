"""Realtime cleanup keeps the host task's own cancellation while children unwind.

Each test forces one interleaving with Events: the host's cleanup is waiting for a
cancelled child, an enclosing anyio cancel scope (TestClient, any anyio host) cancels
the host, then the child finishes. The CancelledError must stay the scope's own, so
the scope absorbs it (cancelled_caught). asyncio.gather replaced it with an anonymous
one that escaped the scope. The socket handlers are also cancelled once with
Task.cancel(), as a plain asyncio host does: suppress(CancelledError) swallowed that
cancellation and the handler returned as if nothing had asked it to stop.
"""
import asyncio
import json
from types import SimpleNamespace

import anyio
import pytest

from apps.server.fh_server.realtime import Realtime
from .test_realtime import app_token, hello, rt  # noqa: F401  (rt is a fixture)
from .test_realtime_review import run


def slow_child(unwinding, release):
    async def child(*_, **__):
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            unwinding.set()
            await release.wait()
            raise
    return child


async def cancelled_during_cleanup(cleanup, unwinding, release, mode='scope'):
    """Cancel the task running cleanup() once a child unwinds; True if that cancellation held.

    'scope': an anyio cancel scope around cleanup() must catch its own cancellation.
    'task': one Task.cancel() on the host must end the host as cancelled.
    """
    async with asyncio.timeout(10):
        return await cancel_once(cleanup, unwinding, release, mode)


async def cancel_once(cleanup, unwinding, release, mode):
    if mode == 'task':
        host = asyncio.create_task(cleanup())
        await unwinding.wait()
        host.cancel()
        await asyncio.sleep(0)
        release.set()
        try:
            await host
        except asyncio.CancelledError:
            return True
        return False
    with anyio.CancelScope() as scope:
        async def cancel_during_cleanup():
            await unwinding.wait()
            scope.cancel()
            await asyncio.sleep(0)
            release.set()
        helper = asyncio.create_task(cancel_during_cleanup())
        await cleanup()
    await helper
    return scope.cancelled_caught


def test_hub_close_cancelled_while_tasks_unwind_stays_a_scope_cancellation():
    async def scenario():
        unwinding, release = asyncio.Event(), asyncio.Event()
        # gather reports a cancellation through the last child it was given. When that
        # child unwound at once from close()'s plain cancel, the error has no mark.
        slow = asyncio.create_task(slow_child(unwinding, release)())
        quick = asyncio.create_task(asyncio.Event().wait())
        await asyncio.sleep(0)
        async def inventory_close():
            pass
        hub = SimpleNamespace(starts=1, incidents=None, inventory=SimpleNamespace(close=inventory_close),
                              tasks=[slow, quick], archive_closers=set(), deferred_alerts=set())
        try:
            return await asyncio.wait_for(
                cancel_once(lambda: Realtime.close(hub), unwinding, release, 'scope'), timeout=10,
            )
        finally:
            # asyncio.run also cancels pending children if close fails before cancelling them.
            release.set()
    assert asyncio.run(scenario()) is True


def test_policy_wait_cancelled_while_lane_waits_unwind_stays_a_scope_cancellation():
    async def scenario():
        unwinding, release = asyncio.Event(), asyncio.Event()
        async def failing_next(after):
            raise ValueError('lane read failed')
        slow_next = slow_child(unwinding, release)
        lane = lambda nxt: SimpleNamespace(task=asyncio.get_running_loop().create_future(),
                                           latest=None, stamp=float('-inf'), next=nxt)
        # The control lane (the last wait) fails first; the view lane is still unwinding.
        hub = SimpleNamespace(policy_peers={}, policy_members={}, policy_controls=set(),
                              policy_loads={}, policy_cache={}, clock=lambda: 0.0,
                              auth_executor=None, control_executor=None,
                              policy_pipelines={'view': lane(slow_next), 'control': lane(failing_next)})
        peer = SimpleNamespace(actor=SimpleNamespace(session='fake-session', connection='fake-connection'))
        return await cancelled_during_cleanup(lambda: Realtime.refresh_policy(hub, peer), unwinding, release)
    assert asyncio.run(scenario()) is True


class Socket:
    """A socket that disconnects once the patched child has started."""
    def __init__(self, headers, frames, started):
        self.headers, self.cookies, self.frames, self.started = headers, {}, list(frames), started
    async def accept(self):
        pass
    async def receive(self):
        if self.frames:
            return {'type': 'websocket.receive', 'text': json.dumps(self.frames.pop(0))}
        await self.started.wait()
        return {'type': 'websocket.disconnect', 'code': 1000}
    async def send_json(self, body):
        pass
    async def send_text(self, body):
        pass
    async def close(self, code=1000, reason=None):
        pass


def started_slow_child(unwinding, release, started):
    child = slow_child(unwinding, release)
    async def watch(*args):
        started.set()
        await child(*args)
    return watch


@pytest.mark.parametrize('mode', ['scope', 'task'])
def test_screen_socket_cancelled_while_children_unwind_stays_its_own(client, rt, monkeypatch, mode):
    async def scenario():
        unwinding, release, started = asyncio.Event(), asyncio.Event(), asyncio.Event()
        monkeypatch.setattr(rt, 'screen_watch', started_slow_child(unwinding, release, started))
        socket = Socket(headers, [], started)
        caught = await cancelled_during_cleanup(lambda: rt.screen_ws(socket), unwinding, release, mode)
        # Cleanup after the children still ran: the screen and its policy are gone.
        return caught, dict(rt.screens), dict(rt.policy_peers)
    headers = app_token(client)
    assert run(client, scenario) == (True, {}, {})


@pytest.mark.parametrize('mode', ['scope', 'task'])
def test_agent_socket_cancelled_while_children_unwind_stays_its_own(client, seeded, rt, monkeypatch, mode):
    rid = str(seeded['robots']['mine'])
    async def scenario():
        unwinding, release, started = asyncio.Event(), asyncio.Event(), asyncio.Event()
        monkeypatch.setattr(rt, 'agent_watch', started_slow_child(unwinding, release, started))
        socket = Socket({'authorization': 'Bearer fake-test-' + rid}, [hello()], started)
        caught = await cancelled_during_cleanup(lambda: rt.agent_ws(socket), unwinding, release, mode)
        return caught, rid in rt.agents
    assert run(client, scenario) == (True, False)
