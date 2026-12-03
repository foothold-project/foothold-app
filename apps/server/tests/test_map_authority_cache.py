"""Agent batch reuses approved map authority for at most MAP_AUTHORITY_TTL (py-spy 8830 12/03 15:10)."""
from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4

from apps.server.fh_server import realtime as R


def test_map_authority_read_once_per_ttl(monkeypatch):
    rid = str(uuid4())
    robot = SimpleNamespace(id=rid, simulation=True, sim_generation=3, sim_world_id=R.FACTORY_WORLD)
    reads = {'bindings': 0, 'yards': 0}

    def bindings(db, org, world):
        reads['bindings'] += 1
        return [world]

    grid = SimpleNamespace(floor_id='g', id='gv')
    field = SimpleNamespace(floor_id='f', id='fv')

    def yards(db, org):
        reads['yards'] += 1
        return field, grid

    monkeypatch.setattr(R, 'approved_bindings', bindings)
    monkeypatch.setattr(R, 'registered_yards', yards)

    @contextmanager
    def factory():
        yield SimpleNamespace(execute=lambda *_: [robot])

    now = [100.0]
    rt = SimpleNamespace(agents={rid: object()}, agent_factory=factory, settings=SimpleNamespace(org_id=uuid4()),
                         clock=lambda: now[0], verify_agents=lambda peers, robots: R.AgentBatch())
    first = R.Realtime.load_agent_batch(rt)
    now[0] += R.MAP_AUTHORITY_TTL / 2
    second = R.Realtime.load_agent_batch(rt)
    assert reads == {'bindings': 3, 'yards': 1}
    assert second.floor_authority == first.floor_authority == {rid: (3, ['v5_building', 'plant_a', 'warehouse'])}
    assert second.yard_projection == {rid: (('g', 'gv'), ('f', 'fv'))}
    now[0] += R.MAP_AUTHORITY_TTL
    R.Realtime.load_agent_batch(rt)
    assert reads == {'bindings': 6, 'yards': 2}
