"""Rehearsal acceptance with a real MuJoCo child and local server replies."""
import asyncio
from concurrent.futures import Future
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest

from foothold_agent.mujoco_bridge.__main__ import Pose, build_hub, child_command
from foothold_agent.mujoco_bridge.node import MujocoNode
from foothold_agent.mujoco_bridge.route import Grid, gray_png_rows
from test_execution_steps import Uploads
from foothold_agent.camera.stream import jpeg_size

ROOT = Path(__file__).resolve().parents[3]
WORLD = 'sim-empty'


@pytest.mark.skipif(not (os.environ.get('FH_SIM_SRC') and os.environ.get('FH_SIM_ORT_NODE')),
                    reason='MuJoCo and START assets required')
def test_real_mujoco_rehearsal_moves_aligns_waits_and_stores_camera_photo(tmp_path, monkeypatch):
    monkeypatch.delenv('FH_SIM_SPAWN', raising=False)
    monkeypatch.setenv('FH_SIM_MAP', WORLD)
    # The photo is the view model rendered at the body pose (render_camera.py); a local cube stands in for the server.
    from test_mujoco_camera import box_glb
    from foothold_agent.mujoco_bridge import render_camera
    if not render_camera.RENDERER.is_file():
        pytest.skip('needs the web build (apps/web/dist/simcam-renderer)')
    glb = box_glb()
    monkeypatch.setattr(render_camera, 'view_model_fetcher', lambda *_: lambda: (sha256(glb).hexdigest(), glb, None, 'map-model'))
    assets = ROOT / 'apps/simmgr/worlds/sim_empty/maps'
    image = (assets / 'f1.png').read_bytes()
    digest = sha256(image).hexdigest()
    cells = gray_png_rows(image)
    robot, org, floor, version, scenario, run, lease, user, mission, screen, assignment = (
        str(uuid4()) for _ in range(11))
    proof = dict(floor_id=floor, map_version_id=version, image_sha256=digest,
                 source_pgm_sha256='a' * 64, origin=[-10.1, -10.1, 0.], resolution=.1,
                 width=len(cells[0]), height=len(cells), source='SIMULATION', world_id=WORLD, ros_floor_id='f1')

    async def exercise():
        pose = Pose(time.monotonic)
        bridge = MujocoNode(child_command(os.environ), cwd=str(ROOT / 'apps/simagent'))
        hub = observer = local = journal = verifier = None
        reports = {}
        next_ping = 0.
        uploads = Uploads()

        def state(raw):
            pose.update(raw)
            if hub is not None:
                hub.on_robot_state(raw)

        def collect(effects):
            for report in effects.messages:
                seq = report.get('report_seq')
                if seq is not None:
                    reports[seq] = report
                    journal.ack(report['agent_instance_id'], seq)

        async def until(predicate, seconds):
            nonlocal next_ping
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                if time.monotonic() >= next_ping:
                    collect(observer.receive({'t': 'ping', 'ping_id': 'rehearsal'}))
                    next_ping = time.monotonic() + .4
                local.spin()
                hub.tick()
                collect(observer.tick())
                if uploads.jobs and not uploads.jobs[-1].done():
                    uploads.jobs[-1].set_result(uploads.receipt())
                if predicate():
                    return
                await asyncio.sleep(.02)
            pytest.fail(f'Condition timed out: {hub.runs.snapshot()}, {local.log[-3:]}, pose={pose()}')

        try:
            sink = await bridge.start(state)
            cfg = dict(robot=robot, org=org, bindings=[{**proof, 'sha256': digest}],
                       origin='https://example.invalid', outbox=str(tmp_path / 'run-outbox.sqlite'), spawn_floor='f1')
            hub, observer, local, journal, verifier = build_hub(
                cfg, sink, SimpleNamespace(token='test-only'), pose, time.monotonic, bridge=bridge)
            hub.runs.support.uploader.close()
            hub.runs.support.uploader = uploads
            hub.runs.confirmation_client.close()
            def respond(run_id, request_id):
                assert run_id == run
                pending = Future()
                paired = any(m.get('code') == 'RUN_CONFIRMATION_REQUESTED' and m['data']['request_id'] == request_id
                             for m in reports.values())
                pending.set_result(True if paired else None)
                return pending
            hub.runs.support.operator_poll = respond
            local.grids[digest] = Grid.from_image(cells, .1, proof['origin'])
            caps = observer.connect().messages[0]['execution_capabilities']
            assert any(a['key'] == 'photo.rgb' and a['state'] == 'SUPPORTED' for a in caps['actions'])
            collect(observer.receive(dict(t='lease', lease_id=lease, holder_type='USER')))
            await until(lambda: bool(hub.session.core.st and hub.session.core.st['sim_t'] >= 2.), 10.)
            collect(observer.receive(dict(t='unlock', lease_id=lease, stop_gen=hub.session._generation(), user_id=user)))
            await until(lambda: not hub.session.core.latch, 5.)
            _, x0, y0, heading, _ = pose()
            objectives = [(x0 + .85, y0, .5), (x0 + 1.7, y0, 0.)]
            common = dict(floor_id=floor, map_version_id=version, mission_id=mission, mission_version=1,
                          mission_name='MuJoCo 예행')
            points = [
                dict(common, x=x, y=y, yaw=yaw, waypoint_ref=f'p{i}',
                     mission_steps=[dict(action='WAIT', params={'seconds': 1}),
                                    dict(action='PHOTO', params={'camera': 'rgb'})] if i == 0 else [
                                        dict(action='SENSOR_LOG', params={'device': 'battery', 'seconds': 2}),
                                        dict(action='OPERATOR_CONFIRM', params={'prompt': '현장 확인?'})],
                     required_capabilities=['photo.rgb', 'wait'] if i == 0 else [
                         'operator_confirm', 'sensor_log.battery'])
                for i, (x, y, yaw) in enumerate(objectives)
            ]
            plan = dict(id=scenario, number=1, map_proofs=[proof], waypoints=points, finish={'mode': 'STAY'},
                        run_contract='scenario/2', execution_capability_revision=caps['revision'])

            def fetch(_request):
                future = Future()
                future.set_result(plan)
                return future

            # The fake cloud supplies this immutable plan. Its ACKs are applied
            # to the real journal only after the observer emits each report.
            hub.runs.source = SimpleNamespace(fetch=fetch)
            started = time.monotonic()
            collect(observer.receive(dict(t='run.start', request_id='rehearsal-start', lease_id=lease, user_id=user,
                run_id=run, screen_id=screen, assignment_id=assignment, scenario_id=scenario, scenario_version=1,
                floor_id=floor, map_version_id=version)))
            assert observer.run_result['status'] == 'SUCCEEDED', observer.run_result
            await until(lambda: hub.runs.snapshot()['status'] in ('COMPLETED', 'FAILED', 'PAUSED'), 30.)
            elapsed = time.monotonic() - started
            snapshot = hub.runs.snapshot()
            assert snapshot['status'] == 'COMPLETED', (snapshot, local.log)
            assert snapshot['progress'] == {'done': 2, 'total': 2}
            arrivals = [m['data'] for m in reports.values() if m.get('code') == 'RUN_WAYPOINT_ARRIVED']
            recorded = [m['data'] for m in reports.values() if m.get('code') == 'RUN_WAYPOINT_RECORDED']
            assert [m['idx'] for m in arrivals] == [0, 1]
            assert [m['idx'] for m in recorded] == [0, 1]
            evidence = []
            for (x, y, yaw), arrival, result in zip(objectives, arrivals, recorded, strict=True):
                at = arrival['pose']
                assert math.hypot(at['x'] - x, at['y'] - y) <= .25
                assert abs(math.remainder(at['yaw'] - yaw, math.tau)) <= .15
                evidence.append(dict(goal=[x, y, yaw], arrival=[at['x'], at['y'], at['yaw']],
                                     arrived_s=arrival['monotonic_s'] - started,
                                     recorded_s=result['monotonic_s'] - started, steps=result['results']['steps']))
            assert evidence[0]['recorded_s'] - evidence[0]['arrived_s'] >= 1.
            assert [r['status'] for r in evidence[0]['steps']] == ['SUCCEEDED', 'SUCCEEDED']
            assert len(uploads.calls) == 1
            meta, payload = uploads.calls[0]
            assert jpeg_size(payload) == (640, 360)
            from io import BytesIO
            from PIL import Image
            with Image.open(BytesIO(payload)) as camera:
                assert len(set(camera.getdata())) > 10
            assert evidence[0]['steps'][1]['photo']['sha256'] == sha256(payload).hexdigest() == meta['sha256']
            logs = [m['data'] for m in reports.values() if m.get('code') == 'RUN_SENSOR_LOG_RECORDED']
            prompts = [m['data'] for m in reports.values() if m.get('code') == 'RUN_CONFIRMATION_REQUESTED']
            assert [s['status'] for s in evidence[1]['steps']] == ['SUCCEEDED', 'SUCCEEDED']
            assert len(logs) == len(prompts) == 1
            assert len(logs[0]['samples']) == 2
            assert all(0 < sample['soc'] <= 100 for sample in logs[0]['samples'])
            assert evidence[1]['steps'][0]['sensor_log_id'] == logs[0]['log_id']
            assert evidence[1]['steps'][1]['confirmation_id'] == prompts[0]['request_id']
            assert prompts[0]['prompt'] == '현장 확인?'
            output = os.environ.get('FH_REHEARSAL_PHOTO')
            if output:
                Path(output).write_bytes(payload)
            assert math.hypot(arrivals[-1]['pose']['x'] - x0, arrivals[-1]['pose']['y'] - y0) > 1.
            print(json.dumps(dict(world=WORLD, spawn=[x0, y0, heading], elapsed_s=elapsed, waypoints=evidence, battery_samples=logs[0]['samples'])))
        finally:
            if hub is not None:
                hub.close()
                local.close()
                journal.close()
                verifier.close()
            bridge.close()

    asyncio.run(exercise())
