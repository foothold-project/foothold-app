"""Explicit test-only uvicorn target: reach the handover's second DB read (mission) and GET status
without a live agent socket (reviewer R2b on 3e306431).

POST /_ho/seed {robot_id, to_robot_id} makes rt.agents.get(robot_id) answer a peer that reports a
running run (iteration over rt.agents stays empty, so no realtime loop sees the stand-in), and stores a
PENDING handover record so GET /mission/handover/{id} goes on to its DB read.
"""
from types import SimpleNamespace
from uuid import UUID, uuid4

from apps.contracts import models as C
from apps.server.fh_server import handover
from apps.server.fh_server.main import app


class _Agents(dict):
    reported = {}

    def get(self, key, default=None):
        if key in self.reported and key not in self:
            return self.reported[key]
        return super().get(key, default)


@app.post('/_ho/seed')
async def seed(body: dict):
    rt = app.state.realtime
    if not isinstance(rt.agents, _Agents):
        rt.agents = _Agents(rt.agents)
    robot_id, to_robot_id = UUID(body['robot_id']), UUID(body['to_robot_id'])
    rt.agents.reported[str(robot_id)] = SimpleNamespace(state={'reported_run': {
        'run_id': str(uuid4()), 'status': 'MOVING', 'progress': {'done': 1, 'total': 3}}})
    handover_id = uuid4()
    info = C.MissionHandover(handover_id=handover_id, from_robot_id=robot_id, to_robot_id=to_robot_id,
        from_run_id=uuid4(), to_run_id=uuid4(), scenario_id=uuid4(), scenario_version=1, scenario_name='probe',
        start_idx=1, points=2)
    handover.records(rt, app.state.scheduler)[handover_id] = dict(
        info=info, state='PENDING', return_code=None, reason=None, ended_at=None)
    return {'handover_id': str(handover_id)}
