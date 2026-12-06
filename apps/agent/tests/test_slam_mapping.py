"""Synthetic data, fake DDS/HTTP only; never imports the actual SDK."""
import asyncio
import base64
import json
import os
from pathlib import Path
import struct
import shutil
import subprocess
import sys
import threading
import time
import math
from types import SimpleNamespace as NS
from uuid import uuid4

import numpy as np
import pytest

from foothold_agent.link.client import Settings
from foothold_agent.mapping.grid import OccGrid
from foothold_agent.mapping.world import WorldAccumulator
from foothold_agent.mapping.onboard import OnboardRuntime
from foothold_agent.slam_source import Source
FRONTEND,CLOUD,MAP='rt/aft_mapped_to_init','rt/cloud_registered','rt/glim/final_cloud'
FINAL_POSE='rt/glim/final_odom'


FIXTURES = Path(__file__).parent / 'fixtures'


def command(op='start', previous=None):
    return dict(t='slam', op=op, source='point_lio', session_id=(previous or {}).get('session_id', str(uuid4())),
                pipeline='point_lio+glim',final_source='glim',
                floor_id=(previous or {}).get('floor_id', str(uuid4())), command_id=str(uuid4()),
                revision=1, requested_at='2026-11-25T00:00:00Z')


def cloud(points=((1,0,.3),), stamp=1, frame='map'):
    data = np.asarray(points, dtype='<f4').tobytes()
    return NS(data=data, width=len(points), height=1, point_step=12, row_step=len(data), is_bigendian=False,
              fields=[NS(name=k, offset=i*4, datatype=7, count=1) for i,k in enumerate('xyz')],
              header=NS(frame_id=frame, stamp=NS(sec=stamp, nanosec=0)))


def pose(stamp=1, frame='map'):
    return NS(header=NS(frame_id=frame, stamp=NS(sec=stamp, nanosec=0)), child_frame_id='base_link',
              pose=NS(pose=NS(position=NS(x=0.,y=0.,z=.3), orientation=NS(w=1.,x=0.,y=0.,z=0.))))


def service_fake(run):
    """Always-on Point-LIO plus a stateful GLIM for lifecycle-only tests."""
    active=set()
    def call(action,name):
        result=run(action,name)
        if action=='show':return 'InvocationID='+'1'*32+'\n'
        if action=='is-active' and result==3:
            return 0 if name=='foothold-pointlio' or name in active else 3
        if result==0 and action=='start':active.add(name)
        if result==0 and action=='stop':active.discard(name)
        return result
    return call


def runtime(tmp_path, **kwargs):
    real_health=kwargs.pop('real_health',False)
    if 'service_run' in kwargs and not real_health:
        kwargs['service_run']=service_fake(kwargs['service_run'])
    env=kwargs.pop('env',{'FH_MAPPING_POINT_LIO_FRAME':'map','FH_MAPPING_GLIM_FRAME':'map',
        'FH_MAPPING_GLIM_CLOUD_TOPIC':'/glim/final_cloud','FH_MAPPING_GLIM_ODOM_TOPIC':'/glim/final_odom'})
    env['FH_MAPPING_CACHE_DIR']=str(tmp_path)
    env.setdefault('FH_MAPPING_POINTLIO_RESTART','false')  # 스캔마다 다시 켜기는 test_pointlio_restart_* 에서
    # 바닥 +Z 맞춤은 처음 장들을 모았다가 쌓는다 (test_mapping_level.py). 여기 생애 시험은 한 장마다 쌓이는 것을 본다.
    env.setdefault('FH_MAPPING_LEVEL','false')
    rt=OnboardRuntime(NS(connected=True, link_lost=False, reconnect_required=False), NS(),
        Settings('wss://example.invalid/api/v1/agent/ws', 'fake'), str(uuid4()),
        env, request=lambda *args: {'accepted':True}, **kwargs)
    if not real_health:
        rt.services.fresh=lambda:True  # lifecycle tests inject continuously healthy input
    return rt


def configure_dump(rt,tmp_path):
    rt.env['FH_MAPPING_GLIM_DUMP_ROOT']=str(tmp_path/'dumps')


def own_services(rt):
    rt.services_requested=True
    rt.services.ready_at=rt.now()
    rt.services.status='STARTED'
    rt.services.owned={rt.services.glim}
    rt.services.pointlio_active=True


def finish_dump(rt,points, *, z=.3, translation=(0,0,0), confirm_stopped=True, xy=(0,0)):
    from foothold_agent.mapping.glim_dump import write_json
    path=rt.dump.path
    dump=path/'dump';dump.mkdir()
    (dump/'config').mkdir();(dump/'config'/'config.json').write_text('{}')
    (dump/'graph.txt').write_text('num_submaps: 1\nnum_all_frames: 1\nnum_matching_cost_factors: 0\n')
    for name in ('graph.bin','values.bin'):(dump/name).write_bytes(b'fake serialized graph')
    for name in ('traj_imu.txt','traj_lidar.txt','odom_imu.txt','odom_lidar.txt'):
        (dump/name).write_text(f'4.000000000 {xy[0]} {xy[1]} {z} 0 0 0 1\n')
    sub=dump/'000000';sub.mkdir()
    x,y,tz=translation
    identity='1 0 0 0\n0 1 0 0\n0 0 1 0\n0 0 0 1\n'
    (sub/'data.txt').write_text(f'id: 0\nT_world_origin: \n1 0 0 {x}\n0 1 0 {y}\n0 0 1 {tz}\n0 0 0 1\n'
        +'T_origin_endpoint_L:\n'+identity+'T_origin_endpoint_R:\n'+identity+'T_lidar_imu:\n'+identity
        +'imu_bias: 0 0 0 0 0 0\nframe_id: 0\nnum_frames: 1\nframe_0\nid: 0\nstamp: 4.000000000\n'
        +'T_odom_lidar:\n'+identity+'T_world_lidar:\n'+identity+'v_world_imu: 0 0 0\n')
    (sub/'points_compact.bin').write_bytes(np.asarray(points,dtype='<f4').tobytes())
    for name in ('started.json','completed.json'):write_json(path/name,rt.dump.binding)
    if confirm_stopped:
        rt.services.owned.clear();rt.services.status='STOPPED'
        assert not rt.dump.ready(stopped=True)
        rt.dump.stable_since=rt.now()-2


def test_reference_fixture_matches_web_and_projection_never_clears():
    fixture = json.loads((FIXTURES/'slam_room.json').read_text())
    grid = OccGrid(fixture['size'], mode='scan')
    projection = OccGrid(fixture['size'])
    for frame in fixture['frames']:
        grid.add(frame['points'], frame['pose'], budget_ms=float('inf'))
        projection.add(frame['points'], frame['pose'], budget_ms=float('inf'))
    assert grid.L.min() < -10 and grid.L.max() == 40
    assert projection.L.min() == 0 and projection.L.max() == 40
    if shutil.which('node'):   # 웹에서 지운 occgrid.ts 를 옮겨 둔 fixture(RB-SLAM-WEB3)
        actual = json.loads(subprocess.check_output(['node', str(FIXTURES/'occgrid_reference.cjs'),
            str(FIXTURES/'slam_room.json')]))
        assert actual['c0'] == grid.c0 and actual['r0'] == grid.r0
        assert base64.b64decode(actual['L']) == grid.L.tobytes()
    else:
        # Golden generated from the same reference fixture; used when node is not installed.
        golden = json.loads((FIXTURES/'slam_room_golden.json').read_text())
        import hashlib
        assert hashlib.sha256(grid.L.tobytes()).hexdigest() == golden['sha256']


def test_world_cells_delta_rebuild_negative_and_no_pose_transform():
    core = WorldAccumulator(frame='map',budget_ms=100)
    assert core.command({k:v for k,v in command().items() if k in ('t','op','session_id','floor_id')})
    core.add_world([[-.01,0,.3],[-.02,0,.3],[1.01,0,.3]], [0,0,.3], [1,0,0,0], stamp=1, frame='map')
    assert set(core.cells) == {(-1,0,6),(20,0,6)}
    core.add_world([[1.01,0,.3]], [1,0,.3], [0,0,0,1], stamp=2, frame='map', replace=True)
    assert set(core.cells) == {(20,0,6)} and core.removed == {(-1,0,6)}
    assert core.grid.mode == 'projection' and not (core.grid.L < 0).any()
    with pytest.raises(ValueError):
        core.add_world([[1,0,0]], [0,0,0], [1,0,0,0], stamp=2, frame='odom')


def test_point_cap_and_time_budget_are_bounded():
    tick = NS(t=0.)
    def now():
        tick.t += .001
        return tick.t
    core = WorldAccumulator(frame='map',cap=100,now=now,budget_ms=10)
    core.add_world(np.tile([[1.,0.,.3]], (1000000,1)), [0,0,.3], [1,0,0,0], stamp=1, frame='map')
    assert len(core.cells) <= 100 and core.truncated








def test_runtime_synchronized_frontend_only_bad_frame_stamp_and_no_replay(tmp_path):
    rt=runtime(tmp_path)
    rt.online=True
    start=command();rt.command(start);rt.step()
    assert rt.phase=='UNKNOWN' and rt.services.status=='DISABLED'
    for msg in (pose(frame='odom'),pose()):
        rt.receive(FRONTEND,msg);rt.step()
    rt.receive(CLOUD,cloud(frame='odom'));rt.step()
    assert not rt.core.cells
    rt.receive(CLOUD,cloud());rt.step()
    assert rt.core.cells
    version=rt.core.version
    rt.receive(CLOUD,cloud());rt.step()
    assert rt.core.version==version
    rt.suspend();rt.online=True
    rt.command(start);rt.step()
    assert rt.core.version==version and len(rt.seen)==1
    second=command();rt.command(second);rt.step()
    rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
    assert rt.core.session_id==second['session_id'] and rt.core.version==1 and rt.core.cells
    rt.io.shutdown(wait=True)




def test_save_freezes_one_pair_and_retries_same_bytes(tmp_path):
    tick=NS(t=0.)
    rt=runtime(tmp_path,now=lambda:tick.t)
    calls=[]
    def request(session,suffix,data):
        if suffix=='bundle':
            assert not rt.changes and not rt.tiles.pending
            calls.append(data)
            if len(calls)==1: raise OSError('fake timeout')
            return {'session_id':session,'status':'RECEIVED_ONLY'}
        return {'accepted':True}
    rt.request=request
    rt.online=True
    start=command();rt.command(start);rt.step()
    rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
    rt.command(command('save',start));rt.step()
    tick.t=11.;rt.step()
    deadline=time.monotonic()+10
    while rt.save_future is None and time.monotonic()<deadline:
        tick.t+=.3;rt.step();time.sleep(.01)
    assert rt.save_future is not None
    while not rt.save_future.done() and time.monotonic()<deadline: time.sleep(.01)
    rt.step()
    assert rt.save_failed
    assert (tmp_path/(start['session_id']+'.bundle.json')).read_bytes()==calls[0]
    assert rt.report_body()[0]['error_code']=='MAPPING_SAVE_FAILED'
    rt.command(command('save',start));rt.step()
    deadline=time.monotonic()+10
    while rt.save_future is None and time.monotonic()<deadline:
        tick.t+=.3;rt.step();time.sleep(.01)
    assert rt.save_future is not None
    while not rt.save_future.done() and time.monotonic()<deadline: time.sleep(.01)
    rt.step()
    assert rt.core.status=='SAVED' and calls[0]==calls[1]
    body=json.loads(calls[0])
    assert body['grid']['resolution']==.05 and body['slam_save']=='UNKNOWN'
    assert not (tmp_path/(start['session_id']+'.bundle.json')).exists()
    rt.io.shutdown(wait=True)


def test_hung_observation_init_and_http_do_not_block_stop(tmp_path):
    from foothold_agent.go2_direct.server import DriveSession
    release=threading.Event()
    rt=runtime(tmp_path)
    rt.online=True
    rt.request=lambda *args:release.wait(5)
    rt.command(command());rt.step()
    assert rt.report_future is not None
    rt.channel=NS(cloud_bus=NS(subscribe=lambda *a,**k:release.wait(5)))
    worker=threading.Thread(target=rt.acquire,daemon=True);worker.start()
    feedback=NS(telemetry=lambda:{},sample=lambda:None,posture_snapshot=lambda:dict(state='UNKNOWN',mode=None))
    session=DriveSession(feedback);session.connect()
    started=time.monotonic();effects=session.receive({'t':'stop','stop_ref':1})
    assert time.monotonic()-started < .1
    assert session.core.latch and any(c.kind=='stop' for c in effects.motion)
    assert not rt.report_future.done()
    release.set();worker.join(1)
    rt.io.shutdown(wait=True)


def test_tiles_negative_origin_coalescing_ack_and_oldest_first():
    from foothold_agent.mapping.tiles import Tiles
    grid=OccGrid(128)
    tiles=Tiles()
    grid.add([[-1,0,.3],[1,0,.3]], [0,0,.3], budget_ms=100)
    tiles.changed(grid)
    batch=tiles.take(grid,limit=1)
    assert batch[0]['tx']==-1 and len(batch[0]['cells'])==4096
    assert 2 in batch[0]['cells']
    key=(batch[0]['tx'],batch[0]['ty'])
    # Force an updated tile while its old version is in flight.
    grid.dirty.add(grid.at(-1,0));tiles.changed(grid)
    tiles.acknowledge(batch)
    assert key in tiles.pending and next(iter(tiles.pending))==key
    latest=tiles.take(grid,limit=1);tiles.acknowledge(latest)
    assert key not in tiles.pending and tiles.pending




def test_large_cloud_and_bundle_encoding_leave_control_loop_runnable(tmp_path):
    from foothold_agent.mapping.onboard import encode
    from foothold_agent.go2_direct.server import DriveSession
    rt=runtime(tmp_path)
    rt.online=True
    start=command();rt.command(start);rt.step()
    rt.receive(FRONTEND,pose());rt.step()
    sample=cloud(np.tile([[1.,0.,.3]],(1000000,1)))
    ready=threading.Event()
    def heavy():
        ready.set()
        rt.consume_samples({CLOUD:(rt.now(),sample)})
        encode({'cells':[0]*4000000})
    worker=threading.Thread(target=heavy,daemon=True);worker.start();ready.wait(1)
    feedback=NS(telemetry=lambda:{},sample=lambda:None,posture_snapshot=lambda:dict(state='UNKNOWN',mode=None))
    session=DriveSession(feedback);session.connect()
    latency=[]
    while worker.is_alive():
        started=time.monotonic();effects=session.receive({'t':'stop','stop_ref':1})
        latency.append(time.monotonic()-started)
        assert any(c.kind=='stop' for c in effects.motion)
        time.sleep(.001)
    assert latency and max(latency)<.2
    worker.join(1);rt.io.shutdown(wait=True)


def test_progress_and_bundle_validate_against_server_contract(tmp_path):
    from apps.contracts import models as contracts
    draft=os.environ.get('FH_SLAM_CONTRACT_MODULE')
    if draft:
        import importlib.util
        registry=Path(draft).with_name('mapping_sources.py')
        if registry.exists():
            registry_spec=importlib.util.spec_from_file_location('apps.contracts.mapping_sources',registry)
            registry_module=importlib.util.module_from_spec(registry_spec)
            sys.modules[registry_spec.name]=registry_module
            registry_spec.loader.exec_module(registry_module)
        spec=importlib.util.spec_from_file_location('apps.contracts._slam_draft',draft)
        contracts=importlib.util.module_from_spec(spec)
        sys.modules[spec.name]=contracts
        spec.loader.exec_module(contracts)
    if not hasattr(contracts,'MappingBundle'):
        pytest.skip('server contract PR #476 is not yet integrated')
    rt=runtime(tmp_path)
    rt.online=True
    rt.command(command());rt.step()
    rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
    body,_,_=rt.report_body()
    contracts.AgentMappingUpdate.model_validate(body)
    assert body['odom']['stamp']=={'sec':1,'nanosec':0} and body['tiles']
    from apps.contracts.mapping_sources import ADAPTERS
    assert rt.source.source in ADAPTERS
    assert ADAPTERS[rt.source.source].accepts_odom(body['odom']['source'])
    contracts.MappingBundle.model_validate(dict(session_id=rt.core.session_id,revision=rt.revision,
        frame_id=rt.frame,resolution=.05,voxels=list(rt.core.cells),grid=rt.grid_body(),source=rt.source.source,slam_save='UNKNOWN'))
    rt.io.shutdown(wait=True)


def test_progress_splits_byte_limit_and_acknowledges_only_sent_oldest_changes(tmp_path):
    tick=NS(t=0.);sent=[]
    rt=runtime(tmp_path,now=lambda:tick.t)
    rt.request=lambda session,suffix,data:sent.append(data) or {'accepted':True}
    rt.online=True;rt.command(command());rt.step()
    rt.report_future.result();rt.step()
    keys=[(i-5000,0,0) for i in range(10000)]
    rt.core.cells={key:(0,0,0) for key in keys}
    for key in keys:rt.changes[key]=(True,1)
    rt.core.grid.add([[1,0,.3]], [0,0,.3],budget_ms=100)
    rt.tiles.changed(rt.core.grid)
    for _ in range(12):
        tick.t+=1;rt.step()
        if rt.report_future is not None:
            rt.report_future.result();rt.step()
    assert all(len(data)<=65536 for data in sent)
    batches=[json.loads(data)['voxels']['added'] for data in sent]
    assert [tuple(key) for batch in batches for key in batch]==keys
    assert not rt.changes and not rt.tiles.pending
    rt.io.shutdown(wait=True)


def test_full_map_rebuild_is_chunked_complete_and_replaces_old_revision(tmp_path):
    rt=runtime(tmp_path);rt.online=True
    configure_dump(rt,tmp_path)
    rt.command(command());rt.step()
    own_services(rt)
    rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud([[-1,0,.3]]));rt.step()
    old_revision=rt.revision
    points=np.column_stack((np.arange(10000)*.051,np.zeros(10000),np.full(10000,.3)))
    rt.command(command('save',dict(session_id=rt.core.session_id,floor_id=rt.core.floor_id)));rt.step()
    finish_dump(rt,points);rt.step()
    assert rt.rebuild is not None and rt.revision==old_revision
    for _ in range(30):
        if rt.rebuild is None: break
        rt.step()
    assert rt.rebuild is None and rt.revision==old_revision+1
    assert len(rt.core.cells)==10000 and (-20,0,6) not in rt.core.cells
    assert rt.core.truncated  # 3D spans 510 m; the bounded 2D window is 100 m
    assert rt.core.grid.mode=='projection' and not (rt.core.grid.L < 0).any()
    assert rt.reset and len(rt.changes)==10000
    assert rt.source.source=='glim' and rt.frame=='map'
    assert rt.last_odom['provider']=='glim' and rt.last_odom['frame_id']=='map'
    revision=rt.revision
    rt.receive(FRONTEND,pose(stamp=2));rt.receive(CLOUD,cloud(stamp=2));rt.step()
    assert rt.revision==revision and rt.source.source=='glim' and len(rt.core.cells)==10000
    late_pose=pose(stamp=3,frame='corrected_world');late_pose.pose.pose.position.x=1.
    rt.receive(FINAL_POSE,late_pose)
    rt.receive(MAP,cloud(stamp=3,frame='corrected_world'));rt.step()
    assert rt.rebuild is None and rt.revision==revision and len(rt.core.cells)==10000
    assert rt.last_odom['x']==0.
    rt.io.shutdown(wait=True)


def wait_for(check,timeout=3):
    deadline=time.monotonic()+timeout
    while not check() and time.monotonic()<deadline:time.sleep(.005)
    assert check()


def test_service_switch_default_off_and_names_allowlist():
    from foothold_agent.mapping.services import Services
    calls=[]
    services=Services({},lambda:True,run=lambda *args:calls.append(args))
    assert not services.start() and calls==[] and services.thread is None
    with pytest.raises(ValueError):Services({'FH_MAPPING_POINT_LIO_SERVICE':'ssh'},lambda:True)
    services.close()


@pytest.mark.parametrize('existing',['foothold-glim'])
def test_preexisting_service_prevents_readiness_and_only_our_units_are_stopped(existing):
    from foothold_agent.mapping.services import Services
    calls=[];active={existing}
    def run(action,name):
        calls.append((action,name))
        if action=='is-active':return 0 if name in active else 3
        if action=='start':active.add(name)
        if action=='stop':active.discard(name)
        return 0
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=service_fake(run),fresh=lambda:True)
    assert services.start()
    wait_for(lambda:services.status=='STOPPED')
    assert services.ready_at is None
    assert '기존 지도 서비스가 이미 실행 중' in services.start_error
    services.stop();wait_for(lambda:not services.owned)
    assert active=={existing}
    assert ('stop',existing) not in calls
    services.close();services.thread.join(1)


@pytest.mark.parametrize('unavailable', ['foothold-pointlio', 'foothold-glim'])
@pytest.mark.parametrize('returncode', [1, 2, 4, 5])
def test_service_state_query_error_never_starts_or_owns_unavailable_unit(unavailable, returncode, caplog):
    from foothold_agent.mapping.services import Services
    calls=[];active=set()
    def run(action,name):
        calls.append((action,name))
        if action=='is-active':return returncode if name==unavailable else 3
        if action=='start':active.add(name)
        if action=='stop':active.discard(name)
        return 0
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=service_fake(run),fresh=lambda:True)
    try:
        assert services.start()
        wait_for(lambda:services.status=='STOPPED' and not services.starting)
        assert services.ready_at is None and not services.owned and not active
        assert ('start',unavailable) not in calls and ('stop',unavailable) not in calls
        assert f'mapping service state query failed: {returncode}' in caplog.text
    finally:
        services.close()
        if services.thread:services.thread.join(1)


def test_existing_service_start_failure_is_visible_in_progress(tmp_path):
    calls=[]
    def run(action,name):
        calls.append((action,name))
        return 0
    rt=runtime(tmp_path,service_run=run)
    rt.env['FH_MAPPING_SERVICE_CONTROL_ENABLED']='true'
    rt.online=True
    try:
        rt.command(command());rt.step()
        wait_for(lambda:rt.services.status=='STOPPED' and not rt.services.starting)
        rt.step()
        body=rt.report_body()[0]
        assert body['error_code']=='MAPPING_SERVICES_FAILED'
        assert '기존 지도 서비스가 이미 실행 중' in body['reason']
        assert not rt.services.owned and not any(action in ('start','stop') for action,_ in calls)
    finally:
        rt.close()
        if rt.services.thread:rt.services.thread.join(1)
        rt.io.shutdown(wait=True)


def test_hung_service_start_never_holds_stop_and_cancel_cleans_owned_units():
    from foothold_agent.mapping.services import Services
    from foothold_agent.go2_direct.server import DriveSession
    entered,release=threading.Event(),threading.Event();calls=[]
    def run(action,name):
        calls.append((action,name))
        if action=='is-active':return 3
        if action=='start':entered.set();release.wait(3)
        return 0
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=service_fake(run),fresh=lambda:True)
    assert services.start() and entered.wait(1)
    feedback=NS(telemetry=lambda:{},sample=lambda:None,posture_snapshot=lambda:dict(state='UNKNOWN',mode=None))
    session=DriveSession(feedback);session.connect()
    before=time.monotonic();effects=session.receive({'t':'stop','stop_ref':1})
    assert time.monotonic()-before<.1 and any(c.kind=='stop' for c in effects.motion)
    services.stop();release.set();wait_for(lambda:services.status=='STOPPED')
    assert not services.owned and ('stop','foothold-glim') in calls
    services.close();services.thread.join(1)


def test_disconnect_closes_readers_then_stops_owned_services_without_restart(tmp_path):
    clock=NS(t=0.);enabled=NS(value=True);calls=[];closed=[]
    def run(action,name):
        calls.append((action,name));return 3 if action=='is-active' else 0
    rt=runtime(tmp_path,now=lambda:clock.t,enabled=lambda:enabled.value,service_run=run)
    rt.env['FH_MAPPING_SERVICE_CONTROL_ENABLED']='true'
    rt.channel=NS(cloud_bus=NS(subscribe=lambda topic,*a,**k:NS(Close=lambda:closed.append(topic))))
    rt.online=True
    thread=threading.Thread(target=rt.worker,daemon=True);thread.start()
    start=command();rt.command(start)
    wait_for(lambda:rt.services.status=='STARTED')
    enabled.value=False
    time.sleep(.05);clock.t=6   # 몸 확인 유예 (LOCAL_DISABLE_GRACE_S 5 초) 가 지난 뒤에 끝낸다
    wait_for(lambda:bool(closed))
    clock.t=17
    wait_for(lambda:not rt.services.owned)
    enabled.value=True;rt.online=True;rt.command(start)
    time.sleep(.08)
    assert len([c for c in calls if c[0]=='start'])==1
    assert all('/uslam/' not in topic for topic in closed)
    rt.close();thread.join(1);rt.io.shutdown(wait=True)


def test_missing_frame_and_unapproved_glim_final_are_visible_reasons(tmp_path):
    rt=runtime(tmp_path,env={});rt.online=True
    start=command();rt.command(start);rt.step()
    assert rt.report_body()[0]['error_code']=='MAPPING_FRAME_REQUIRED'
    assert rt.services.thread is None
    rt.command(command('save',start));rt.step()
    assert rt.report_body()[0]['error_code']=='GLIM_FINAL_CONFIGURATION_REQUIRED'
    rejected={**command(),'source':'unitree_uslam'}
    rt.command(rejected)
    assert not rt.commands
    rt.close();rt.io.shutdown(wait=True)


def test_mapping_command_is_received_without_movement_approval():
    from foothold_agent.setup.runtime import GatedSession
    from foothold_agent.go2_direct.feedback import Feedback
    gate=NS(inputs=object(),allowed=lambda:False)
    session=GatedSession(Feedback('1234-5678'),gate)
    received=[];session.mapping=NS(command=received.append)
    effects=session.receive(command())
    # 12/06 08:10 켜짐은 잠그지 않음: 승인 없는 매핑 명령도 움직임 0 (잠금 아님)
    assert len(received)==1 and effects.motion==() and not session.core.latch and session.core.out==(0.,0.,0.)


def test_cancel_stops_owned_services_and_duplicate_start_never_restarts(tmp_path):
    calls=[]
    def run(action,name):
        calls.append((action,name));return 3 if action=='is-active' else 0
    rt=runtime(tmp_path,service_run=run);rt.env['FH_MAPPING_SERVICE_CONTROL_ENABLED']='true';rt.online=True
    start=command();rt.command(start);rt.step()
    wait_for(lambda:rt.services.status=='STARTED')
    rt.command(command('cancel',start));rt.step()
    wait_for(lambda:not rt.services.owned)
    rt.command(start);rt.step()
    assert len([c for c in calls if c[0]=='start'])==1 and rt.core.status=='CANCELLED'
    rt.close();rt.io.shutdown(wait=True)


def test_cancel_before_service_worker_takes_job_performs_no_start():
    from foothold_agent.mapping.services import Services
    calls=[]
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=lambda *a:calls.append(a))
    services.launch=lambda:None
    assert services.start() and services.pending
    services.stop();services.close();services.worker()
    assert not services.pending and calls==[] and services.status=='STOPPED'


def test_samples_received_before_service_start_completion_are_not_accumulated(tmp_path):
    clock=NS(t=10.)
    rt=runtime(tmp_path,now=lambda:clock.t);rt.online=True
    rt.command(command());rt.step()
    own_services(rt);rt.services.ready_at=10.1;clock.t=10.2
    rt.consume_samples({FRONTEND:(10.,pose()),CLOUD:(10.,cloud())})
    assert not rt.core.cells
    rt.receive(FRONTEND,pose(stamp=2));rt.receive(CLOUD,cloud(stamp=2));rt.step()
    assert rt.core.cells and rt.core.status=='RUNNING'
    rt.close();rt.io.shutdown(wait=True)


def test_new_service_job_resets_previously_owned_graph_before_start():
    from foothold_agent.mapping.services import Services
    calls=[];active=set()
    def run(action,name):
        calls.append((action,name))
        if action=='is-active':return 0 if name in active else 3
        if action=='start':active.add(name)
        if action=='stop':active.discard(name)
        return 0
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=service_fake(run),fresh=lambda:True)
    services.start();wait_for(lambda:services.status=='STARTED')
    boundary=len(calls)
    services.start();wait_for(lambda:services.status=='STARTED' and len(calls)>boundary)
    following=calls[boundary:]
    assert following[0]==('stop','foothold-glim')
    assert len([c for c in following if c[0]=='start'])==1
    services.close();services.thread.join(1)


def test_failed_stop_keeps_live_processing_and_replacement_responsive_then_recovers(tmp_path):
    entered,release=threading.Event(),threading.Event();calls=[]
    failing=NS(value=True)
    def run(action,name):
        calls.append((action,name))
        if action=='is-active':return 3
        if action=='stop' and failing.value:
            entered.set();release.wait(3);return 1
        return 0
    rt=runtime(tmp_path,service_run=run);rt.online=True
    rt.env['FH_MAPPING_SERVICE_CONTROL_ENABLED']='true'
    try:
        start=command();rt.command(start);rt.step()
        wait_for(lambda:rt.services.status=='STARTED')
        rt.services.stop();assert entered.wait(1)
        # The service lane is blocked in fake stop while the observation lane
        # still accepts synchronized Point-LIO input and a replacement command.
        rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud())
        before=time.monotonic();rt.step()
        assert time.monotonic()-before<.5 and rt.core.cells
        replacement=command();rt.command(replacement)
        before=time.monotonic();rt.step()
        assert time.monotonic()-before<.5 and rt.core.session_id==replacement['session_id']
        assert not rt.core.cells
        release.set()
        wait_for(lambda:rt.services.status=='UNKNOWN' and not rt.services.pending)
        rt.step()
        assert rt.core.error_code=='MAPPING_SERVICES_FAILED'
        assert len([c for c in calls if c[0]=='start'])==1  # never reuse an unclean graph
        failing.value=False;rt.services.wake.set()
        wait_for(lambda:rt.services.status=='STOPPED')
        recovered=command();rt.command(recovered);rt.step()
        wait_for(lambda:rt.services.status=='STARTED')
        rt.receive(FRONTEND,pose(stamp=2));rt.receive(CLOUD,cloud(stamp=2));rt.step()
        assert rt.core.session_id==recovered['session_id'] and rt.core.status=='RUNNING'
        assert rt.core.cells and len([c for c in calls if c[0]=='start'])==2
    finally:
        failing.value=False;release.set();rt.close()
        if rt.services.thread:rt.services.thread.join(3)
        rt.io.shutdown(wait=True)


@pytest.mark.parametrize('configured',[False,True],ids=['default-10s','dump-configured'])
@pytest.mark.parametrize('seed_stale_cells',[False,True],ids=['input-fence','upload-fence'])
def test_failed_replacement_start_cannot_collect_or_upload_previous_graph(tmp_path,configured,seed_stale_cells):
    clock=NS(t=0.);sent=[]
    def run(action,name):
        return 1 if action=='stop' else 3 if action=='is-active' else 0
    rt=runtime(tmp_path,now=lambda:clock.t,service_run=run);rt.online=True
    rt.env['FH_MAPPING_SERVICE_CONTROL_ENABLED']='true'
    if configured:configure_dump(rt,tmp_path)
    def request(sid,suffix,data):
        if suffix=='bundle':
            sent.append((sid,json.loads(data)))
            return {'session_id':sid,'status':'RECEIVED_ONLY'}
        return {'accepted':True}
    rt.request=request
    def step():
        rt.step()
        for future in (rt.report_future,rt.save_future):
            if future is not None:future.result(timeout=3)
    try:
        first=command();rt.command(first);step()
        wait_for(lambda:rt.services.status=='STARTED')
        rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());step()
        assert rt.core.cells and rt.last_odom is not None
        rt.services.stop();wait_for(lambda:rt.services.status=='UNKNOWN')
        clock.t=1.
        second=command();rt.command(second);step()
        wait_for(lambda:rt.services.status=='UNKNOWN' and not rt.services.pending)
        step()
        assert rt.core.error_code=='MAPPING_SERVICES_FAILED' and rt.services.ready_at is None
        rt.receive(FRONTEND,pose(stamp=2));rt.receive(FINAL_POSE,pose(stamp=2))
        rt.receive(CLOUD,cloud(stamp=2));step()
        assert not rt.core.cells and rt.last_odom is None
        assert all(not history for history in rt.pose_histories.values())
        assert rt.core.error_code=='MAPPING_SERVICES_FAILED'
        if seed_stale_cells:
            # Exercise the second guard independently of the input guard.
            rt.core.add_world([[1,0,.3]],[0,0,.3],[1,0,0,0],stamp=2,frame='map')
        rt.command(command('save',second));step()
        for second_elapsed in range(1,31):
            clock.t=1.+second_elapsed
            rt.receive(FRONTEND,pose(stamp=second_elapsed+2))
            rt.receive(CLOUD,cloud(stamp=second_elapsed+2));step()
        assert sent==[] and rt.frozen is None and rt.save_future is None
        assert rt.core.status!='SAVED' and not list(tmp_path.glob('*.bundle.json'))
        if not seed_stale_cells:assert not rt.core.cells
    finally:
        rt.close()
        if rt.services.thread:rt.services.thread.join(3)
        rt.io.shutdown(wait=True)


def test_unaccepted_start_cannot_inherit_previous_pending_start_readiness(tmp_path):
    clock=NS(t=0.);sent=[]
    rt=runtime(tmp_path,now=lambda:clock.t);rt.online=True
    rt.env['FH_MAPPING_SERVICE_CONTROL_ENABLED']='true'
    rt.services.launch=lambda:None
    configure_dump(rt,tmp_path)
    def request(sid,suffix,data):
        if suffix=='bundle':sent.append(json.loads(data))
        return {'session_id':sid,'status':'RECEIVED_ONLY'} if suffix=='bundle' else {'accepted':True}
    rt.request=request
    try:
        rt.command(command());rt.step()
        assert rt.services.pending
        clock.t=1.;second=command();rt.command(second);rt.step()
        assert not rt.services_requested
        # Completion of A's pending job must not grant B input/upload rights.
        rt.services.status='STARTED';rt.services.ready_at=clock.t
        rt.services.owned={rt.services.glim}
        rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
        assert not rt.core.cells and rt.last_odom is None and not rt.session_services_ready()
        rt.command(command('save',second));rt.step()
        assert not rt.dump_eligible
        finish_dump(rt,[[1,0,.3]])
        clock.t=12.
        for _ in range(8):
            rt.step()
            if rt.report_future:rt.report_future.result(timeout=3)
        assert not rt.final_received and not rt.core.cells and not sent and rt.frozen is None
    finally:
        rt.close();rt.io.shutdown(wait=True)


@pytest.mark.parametrize('failure',['returncode','exception'])
def test_repeated_stop_failure_warnings_are_throttled_without_delaying_recovery(caplog,failure):
    from foothold_agent.mapping.services import Services
    clock=NS(t=0.);recover=NS(value=False);calls=[]
    def run(action,name):
        calls.append((action,name))
        if recover.value:return 0
        if failure=='exception':raise OSError('fake unavailable user bus')
        return 1
    services=Services({},lambda:True,run=run,now=lambda:clock.t)
    services.owned={services.glim}
    services.stop()
    for second in range(31):
        clock.t=float(second);services.cleanup()
    warnings=[record for record in caplog.records if 'event=stop_failed' in record.message]
    cleanups=[record for record in caplog.records if 'event=cleanup' in record.message]
    assert len(warnings)==2 and len(cleanups)==2 and len(calls)==31
    recover.value=True;clock.t=31.;services.cleanup()
    assert not services.owned and services.status=='STOPPED' and not services.stop_failures


def test_cancel_while_service_state_query_hangs_never_starts_unit():
    from foothold_agent.mapping.services import Services
    entered,release=threading.Event(),threading.Event();calls=[]
    def run(action,name):
        calls.append((action,name))
        if action=='is-active':entered.set();release.wait(2);return 3
        return 0
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=service_fake(run),fresh=lambda:True)
    services.start();assert entered.wait(1)
    services.stop();release.set();wait_for(lambda:services.status=='STOPPED')
    assert all(action!='start' for action,_ in calls)
    services.close();services.thread.join(1)


def test_attaching_observer_and_empty_status_never_imports_numpy_on_control_loop(tmp_path,monkeypatch):
    import builtins
    original=builtins.__import__
    def guarded(name,*args,**kwargs):
        assert name!='numpy','numpy must initialize on the calculation worker'
        return original(name,*args,**kwargs)
    monkeypatch.setattr(builtins,'__import__',guarded)
    rt=runtime(tmp_path,env={})
    assert rt.core.grid._L is None
    rt.command(command());rt.step()
    assert rt.report_body()[0]['error_code']=='MAPPING_FRAME_REQUIRED'
    assert rt.core.grid._L is None
    rt.close();rt.io.shutdown(wait=True)


def test_time_cut_keeps_points_spread_across_the_entire_scan():
    clock=NS(t=0.)
    def now():clock.t+=.001;return clock.t
    core=WorldAccumulator(frame='world',cap=256,budget_ms=6,now=now)
    points=np.column_stack((np.linspace(-8,8,256),np.zeros(256),np.full(256,.3)))
    core.add_world(points,[0,0,.3],[1,0,0,0],stamp=1,frame='world')
    assert core.truncated and min(k[0] for k in core.cells)<-150 and max(k[0] for k in core.cells)>150


def test_world_bounds_match_the_contract_tile_coordinate_range():
    core=WorldAccumulator(frame='world')
    with pytest.raises(ValueError):
        core.add_world([[10000,0,.3]],[0,0,.3],[1,0,0,0],stamp=1,frame='world')
    core.add_world([[-10000,0,.3]],[-10000,0,.3],[1,0,0,0],stamp=2,frame='world')
    assert set(core.cells)=={(-200000,0,6)}


def test_router_keeps_old_four_key_pcd_and_new_pipeline_commands_separate():
    from foothold_agent.mapping.runtime import MappingRouter
    from foothold_agent.mapping.core import Accumulator
    async def scenario():
        router=MappingRouter(NS(connected=True,link_lost=False,reconnect_required=False),NS(),
            Settings('wss://example.invalid/api/v1/agent/ws','fake'),str(uuid4()),{},
            enabled=lambda:True,command_allowed=lambda:True)
        for mapper in (router.legacy,router.onboard):
            mapper.online=True;mapper.request=lambda *args:{'accepted':True}
        old={k:v for k,v in command().items() if k in ('t','op','session_id','floor_id')}
        router.command(old);router.legacy.step()
        assert type(router.legacy.core) is Accumulator and router.legacy.core.session_id==old['session_id']
        router.legacy.core.add([[1,0,.3]],[0,0,.3],[1,0,0,0],stamp=1,frame='odom')
        assert b'DATA binary\n' in router.legacy.core.pcd()
        new=command();router.command(new);router.onboard.step()
        assert router.onboard.core.session_id==new['session_id'] and router.legacy.core.session_id==old['session_id']
        assert router.onboard.services.thread is None
        router.close();router.legacy_task.cancel()
        await asyncio.gather(router.legacy_task,return_exceptions=True)
        router.legacy.io.shutdown(wait=True);router.onboard.io.shutdown(wait=True)
    asyncio.run(scenario())


def test_runtime_uses_source_adapter_topics_and_world_frame(tmp_path):
    from foothold_agent.slam_source import Source
    source=Source({'FH_MAPPING_POINT_LIO_FRAME':'synthetic_world'})
    source.cloud_topic,source.map_topic,source.odom_topic='synthetic/cloud','synthetic/full','synthetic/pose'
    rt=runtime(tmp_path,source=source);rt.online=True
    rt.command(command());rt.step()
    rt.receive(source.odom_topic,pose(frame='synthetic_world'))
    rt.receive(source.cloud_topic,cloud(frame='synthetic_world'))
    rt.step()
    assert rt.core.cells and rt.core.frame=='synthetic_world'
    assert rt.last_odom['frame_id']=='synthetic_world'
    assert rt.report_body()[0]['voxels']['frame_id']=='synthetic_world'
    rt.io.shutdown(wait=True)


def test_floor_z_stays_fixed_with_moving_pose_and_resets_for_each_revision(tmp_path):
    rt=runtime(tmp_path);rt.online=True
    configure_dump(rt,tmp_path)
    start=command();rt.command(start);rt.step()
    own_services(rt)
    try:
        for stamp,z in ((1,.4),(2,.401),(3,.2)):
            sample=pose(stamp=stamp);sample.pose.pose.position.z=z
            rt.receive(FRONTEND,sample);rt.receive(CLOUD,cloud([[stamp,0,.4]],stamp=stamp));rt.step()
            body,_,_=rt.report_body()
            assert rt.core.last_pose[2]==z
            assert body['grid']['floor_z']==.4-.3
            assert body['tiles'] and all(t['floor_z']==.4-.3 for t in body['tiles'])
        rt.command(command('save',start));rt.step()
        finish_dump(rt,[[1,0,.8]],z=.8)
        rt.step();rt.step()
        assert rt.revision==2
        assert rt.grid_body()['floor_z']==.8-.3
        assert all(t['floor_z']==.8-.3 for t in rt.report_body()[0]['tiles'])
        rt.command(command());rt.step()
        assert rt.core.floor_z is None
        rt.receive(FRONTEND,pose());rt.receive(CLOUD,cloud());rt.step()
        assert rt.grid_body()['floor_z']==0.
    finally:
        rt.close();rt.io.shutdown(wait=True)


@pytest.mark.parametrize('status',['SAVED','RECEIVED_ONLY'])
def test_bundle_confirmed_receipt_removes_only_its_session_file(tmp_path,status):
    rt=runtime(tmp_path);sid=str(uuid4())
    other=tmp_path/(str(uuid4())+'.bundle.json');other.write_bytes(b'keep')
    rt.request=lambda *args:{'session_id':sid,'status':status}
    try:
        assert rt.store_bundle(b'{}',sid,threading.Event())['status']==status
        assert not (tmp_path/(sid+'.bundle.json')).exists()
        assert other.read_bytes()==b'keep'
    finally:
        rt.close();rt.io.shutdown(wait=True)


@pytest.mark.parametrize('response',[{'accepted':True},{'status':'SAVING'},
    {'status':'SAVED','session_id':str(uuid4())}])
def test_unconfirmed_bundle_receipt_retains_retry_file(tmp_path,response):
    from foothold_agent.mapping.runtime import TransferError
    rt=runtime(tmp_path);sid=str(uuid4())
    rt.request=lambda *args:response
    try:
        with pytest.raises(TransferError,match='수신 확인'):
            rt.store_bundle(b'{}',sid,threading.Event())
        assert (tmp_path/(sid+'.bundle.json')).read_bytes()==b'{}'
    finally:
        rt.close();rt.io.shutdown(wait=True)


@pytest.mark.parametrize('stage',['cached','writing','uploading'])
def test_cancel_removes_only_its_bundle_even_during_store(tmp_path,monkeypatch,stage):
    rt=runtime(tmp_path);rt.online=True
    start=command();rt.command(start);rt.step()
    sid=start['session_id'];path=tmp_path/(sid+'.bundle.json')
    other=tmp_path/(str(uuid4())+'.bundle.json');other.write_bytes(b'keep')
    cancelled=rt.bundle_cancelled
    entered,release=threading.Event(),threading.Event()
    def request(*args):
        entered.set();assert release.wait(3)
        raise OSError('cancelled upload')
    future=None
    try:
        if stage=='cached':
            path.write_bytes(b'{}')
        else:
            rt.request=request
            if stage=='writing':
                replace=os.replace
                def delayed_replace(*args):
                    entered.set();assert release.wait(3)
                    return replace(*args)
                monkeypatch.setattr(os,'replace',delayed_replace)
            future=rt.io.submit(rt.store_bundle,b'{}',sid,cancelled)
            assert entered.wait(1)
        rt.command(command('cancel',start));rt.step()
        assert rt.core.status=='CANCELLED' and cancelled.is_set()
        assert not path.exists()
        # Replacing the current session must not lose the old upload's cancel flag.
        rt.command(command());rt.step()
        assert not rt.bundle_cancelled.is_set()
        release.set()
        if future is not None:
            if stage=='uploading':
                with pytest.raises(OSError):future.result(timeout=3)
            else:
                future.result(timeout=3)
        assert not path.exists() and other.read_bytes()==b'keep'
    finally:
        release.set();rt.close();rt.io.shutdown(wait=True)


@pytest.mark.parametrize('key',['FH_MAPPING_POINT_LIO_SERVICE','FH_MAPPING_GLIM_SERVICE'])
@pytest.mark.parametrize('name',['foothold-robot','foothold-policy-cpp','foothold-depth'])
@pytest.mark.parametrize('suffix',['','.service','.service.service'])
def test_mapping_services_reject_control_units_before_any_operation(key,name,suffix,caplog):
    from foothold_agent.mapping.services import Services
    calls=[]
    with pytest.raises(ValueError,match='allowlist'):
        Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true',key:name+suffix},
            lambda:True,run=lambda *args:calls.append(args))
    assert calls==[]
    assert 'invalid_mapping_service_allowlist' in caplog.text


@pytest.mark.parametrize('truncated',[False,True])
def test_verified_glim_progress_and_bundle_agree_when_truncated(tmp_path,truncated):
    rt=runtime(tmp_path);rt.online=True
    configure_dump(rt,tmp_path)
    start=command();rt.command(start);rt.step()
    own_services(rt)
    try:
        rt.command(command('save',start));rt.step()
        points=[[1,0,.3],[200,0,.3]] if truncated else [[1,0,.3]]
        finish_dump(rt,points);rt.step();rt.step()
        assert rt.final_received and rt.core.truncated==truncated
        body=rt.report_body()[0]
        assert body['phase']==('UNKNOWN' if truncated else 'SLAM_SAVED')
        assert body['status']==('UNKNOWN' if truncated else 'FINALIZING')
        assert json.loads(rt.frozen)['slam_save']==('UNKNOWN' if truncated else 'SLAM_SAVED')
    finally:
        rt.close();rt.io.shutdown(wait=True)


def test_server_glim_mode_needs_only_point_lio_and_never_touches_the_glim_unit(tmp_path):
    """FH_MAPPING_ONBOARD_GLIM=false (A1): Point-LIO live on the robot, GLIM on the server from the raw bag."""
    calls=[]
    def run(action,name):
        calls.append((action,name));return 3 if action=='is-active' else 0
    rt=runtime(tmp_path,service_run=run);rt.online=True
    rt.env.update(FH_MAPPING_SERVICE_CONTROL_ENABLED='true',FH_MAPPING_ONBOARD_GLIM='false')
    start=command();rt.command(start);rt.step()
    wait_for(lambda:rt.services.status=='STARTED')
    assert not rt.services.owned and rt.services.receiving_ready() and rt.services.recording_ready()
    rt.receive(FRONTEND,pose(stamp=2));rt.receive(CLOUD,cloud(stamp=2));rt.step()
    assert rt.core.cells and rt.core.status=='RUNNING'
    rt.services.monitor()
    assert rt.services.status=='STARTED'
    rt.command(command('save',start));rt.step()
    assert rt.core.error_code=='GLIM_SERVER_POST'
    assert not [c for c in calls if c[1]=='foothold-glim']
    rt.close();rt.io.shutdown(wait=True)


def test_server_glim_save_reads_as_scan_saving_for_the_voice(tmp_path):
    """Codex 12/03 20:27 반려 1: 서버 GLIM 후처리 길 (FH_MAPPING_ONBOARD_GLIM=false) 은 저장 처리에서 상태가 UNKNOWN
    (GLIM_SERVER_POST) 이 된다. 음성 칸 scan 은 그래도 'on' → 'saving' 으로 바뀌어 「지도 스캔을 완료했습니다…」 를 한 번 낸다."""
    from types import SimpleNamespace
    from foothold_agent.voice.actor import scan_phase
    rt=runtime(tmp_path,service_run=lambda action,name:3 if action=='is-active' else 0);rt.online=True
    rt.env.update(FH_MAPPING_SERVICE_CONTROL_ENABLED='true',FH_MAPPING_ONBOARD_GLIM='false')
    session=SimpleNamespace(scan_start=None,mapping=SimpleNamespace(onboard=rt))
    try:
        assert scan_phase(session) is None
        start=command();rt.command(start);rt.step()
        wait_for(lambda:rt.services.status=='STARTED')
        assert scan_phase(session)=='prep'   # 첫 칸 전 (위치 맞추는 중) 에는 「시작하세요」 를 내지 않음 (12/06)
        rt.receive(FRONTEND,pose(stamp=2));rt.receive(CLOUD,cloud(stamp=2));rt.step()
        assert rt.core.status=='RUNNING' and scan_phase(session)=='on'
        rt.command(command('save',start));rt.step()
        assert rt.core.error_code=='GLIM_SERVER_POST' and rt.core.status=='UNKNOWN'
        assert scan_phase(session)=='saving'
    finally:
        rt.close();rt.io.shutdown(wait=True)


def test_cancelled_scan_does_not_read_as_saving(tmp_path):
    from types import SimpleNamespace
    from foothold_agent.voice.actor import scan_phase
    rt=runtime(tmp_path);rt.online=True
    session=SimpleNamespace(scan_start=None,mapping=SimpleNamespace(onboard=rt))
    try:
        start=command();rt.command(start);rt.step()
        rt.command(command('cancel',start));rt.step()
        assert scan_phase(session) is None
    finally:
        rt.close();rt.io.shutdown(wait=True)


def test_onboard_glim_stays_required_by_default(tmp_path):
    from foothold_agent.mapping.services import Services
    services=Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED':'true'},lambda:True,run=lambda *a:0,fresh=lambda:True)
    services.status,services.pointlio_active='STARTED',True
    assert services.onboard_glim and not services.receiving_ready() and not services.recording_ready()
    services.owned={services.glim}
    assert services.receiving_ready()
    services.close()


# ---------------------------------------------------------------- 스캔마다 Point-LIO 원점 새로 (팀장 12/04 위치 밀림 · LIST 08)

def restart_services(*, still=lambda: True, init_after=.05, env=None):
    """다시 켠 뒤 init_after 초가 지나야 새 위치 · 점 짝이 온다 (None 이면 끝내 안 옴)."""
    from foothold_agent.mapping.services import Services
    calls, restarted = [], []
    def run(action, name):
        calls.append((action, name))
        if action == 'restart':
            restarted.append(time.monotonic())
        if action == 'is-active':
            return 3   # service_fake: Point-LIO 늘 켜짐 · GLIM 은 start/stop 따라
        return 0
    def fresh_since(at):
        return init_after is not None and bool(restarted) and time.monotonic() - restarted[-1] >= init_after
    # 다시 켜기 시험은 옛 길 (FH_MAPPING_POINTLIO_RESTART=true) 을 켜서 본다. 기본은 꺼짐 (팀장 12/06 스캔 20 초 안)
    services = Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED': 'true', 'FH_MAPPING_POINTLIO_RESTART': 'true', **(env or {})}, lambda: True, run=service_fake(run),
                        fresh=lambda: True, fresh_since=fresh_since, still=still)
    return services, calls


def test_pointlio_restart_each_scan_start_waits_for_init_then_starts_glim():
    services, calls = restart_services()
    try:
        assert services.start_budget() == 40.
        assert services.start()
        wait_for(lambda: services.status == 'STARTED')
        names = [c for c in calls if c[0] != 'show']
        assert names.index(('restart', 'foothold-pointlio')) < names.index(('start', 'foothold-glim'))
        # 두 번째 스캔도 다시 켠다
        services.stop(); wait_for(lambda: services.status == 'STOPPED')
        assert services.start()
        wait_for(lambda: services.status == 'STARTED')
        assert calls.count(('restart', 'foothold-pointlio')) == 2
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_waits_for_a_still_body_and_never_restarts_a_moving_one(monkeypatch):
    from foothold_agent.mapping import services as S
    monkeypatch.setattr(S, 'STILL_WAIT_S', .3)
    services, calls = restart_services(still=lambda: False)
    try:
        assert services.start()
        wait_for(lambda: services.status == 'STOPPED' and not services.starting)
        assert ('restart', 'foothold-pointlio') not in calls and ('start', 'foothold-glim') not in calls
        assert '멈춘 것을 확인하지' in services.start_error
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_without_new_data_fails_and_moving_during_init_fails(monkeypatch):
    from foothold_agent.mapping import services as S
    monkeypatch.setattr(S, 'INIT_WAIT_S', .3)
    services, calls = restart_services(init_after=None)
    try:
        assert services.start()
        wait_for(lambda: services.status == 'STOPPED' and not services.starting)
        assert ('start', 'foothold-glim') not in calls and '오지 않습니다' in services.start_error
    finally:
        services.close(); services.thread.join(2)
    moves = iter([True] + [False] * 1000)   # 다시 켜기 전에는 멈춤, 초기화 중 움직임
    services, calls = restart_services(still=lambda: next(moves), init_after=.2)
    try:
        assert services.start()
        wait_for(lambda: services.status == 'STOPPED' and not services.starting)
        assert ('restart', 'foothold-pointlio') in calls and ('start', 'foothold-glim') not in calls
        assert '움직였습니다' in services.start_error
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_off_keeps_the_old_start():
    services, calls = restart_services(env={'FH_MAPPING_POINTLIO_RESTART': 'false'})
    try:
        assert services.start_budget() == 10.
        assert services.start()
        wait_for(lambda: services.status == 'STARTED')
        assert ('restart', 'foothold-pointlio') not in calls
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_is_off_by_default_so_scan_start_does_not_wait():
    from foothold_agent.mapping.services import Services
    services = Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED': 'true'}, lambda: True, run=lambda *a: 0,
                        fresh=lambda: True, fresh_since=lambda at: True)
    assert not services.restart_on_start()
    assert services.start_budget() == 10.


def test_scan_cloud_is_anchored_at_the_first_pose_without_a_pointlio_restart():
    import math
    from foothold_agent.mapping.core import Accumulator
    acc = Accumulator()
    sid, fid = '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'
    assert acc.command({'t': 'slam', 'op': 'start', 'session_id': sid, 'floor_id': fid})
    half = math.pi / 4   # 90 도 돈 채 (10, 5) 에 선 몸: 상시 Point-LIO 기준
    q = (math.cos(half), 0., 0., math.sin(half))
    acc.add([[1., 0., 0.]], (10., 5., 0.), q, stamp=1, frame='lidar_link')
    assert acc.robot[0] == 0 and acc.robot[1] == 0 and abs(acc.robot[2]) < 1e-9
    (x, y, z), = acc.cells.values()
    assert abs(x - 1) < 1e-9 and abs(y) < 1e-9   # 몸 앞 1 m 점이 스캔 원점 앞 +x 1 m
    acc.add([[1., 0., 0.]], (10., 6., 0.), q, stamp=2, frame='lidar_link')
    assert abs(acc.robot[0] - 1) < 1e-9 and abs(acc.robot[1]) < 1e-9   # 몸 기준 앞으로 1 m


def test_fresh_since_needs_a_pair_received_after_the_restart(tmp_path):
    rt = runtime(tmp_path, real_health=True)
    try:
        pose, cloud = (5., 1, (0, 0, 0)), (5.2, 2, True)
        rt.pointlio.state = pose, cloud, None
        assert rt.pointlio.fresh_since(4.9, at=5.3)
        assert not rt.pointlio.fresh_since(5.1, at=5.3)   # 위치가 다시 켜기 전 것
        # 몸 멈춤 (Codex 22:37): 신선한 표본이 없으면 멈춤 아님 · 5 cm · 0.05 rad 넘게 움직이면 아님 · 순정이 없으면 Point-LIO
        assert not rt.body_still()
        now = rt.now()
        q0, turned = (1., 0., 0., 0.), (math.cos(.1), 0., 0., math.sin(.1))   # 제자리 0.2 rad 회전
        with rt.poses.lock:
            rt.poses.sports.extend([(now - .5, 1, (0., 0., 0.), q0), (now, 2, (0., 0., 0.), q0)])
        assert rt.body_still()
        with rt.poses.lock:
            rt.poses.sports.append((now, 3, (0., 0., 0.), turned))
        assert not rt.body_still()
        with rt.poses.lock:
            rt.poses.sports.clear()
        rt.pointlio.motion.extend([(now - .5, (0., 0., 0.), q0), (now, (.01, 0., 0.), q0)])
        assert rt.body_still()
        rt.pointlio.motion.append((now, (.2, 0., 0.), q0))
        assert not rt.body_still()
    finally:
        rt.close()


def test_pointlio_restart_never_runs_after_cancel_during_still_wait():
    # Codex 22:37 08: 멈춤을 기다린 사이 취소되면 restart 를 부르지 않는다
    box = {}
    def still():
        box['s'].stop()
        return True
    services, calls = restart_services(still=still)
    box['s'] = services
    try:
        assert services.start()
        wait_for(lambda: not services.starting and services.status != 'STARTING')
        time.sleep(.2)
        assert ('restart', 'foothold-pointlio') not in calls and ('start', 'foothold-glim') not in calls
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_failure_starts_pointlio_again():
    from foothold_agent.mapping.services import Services
    calls = []
    def run(action, name):
        calls.append((action, name))
        return 1 if action == 'restart' else 3 if action == 'is-active' else 0
    services = Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED': 'true', 'FH_MAPPING_POINTLIO_RESTART': 'true'}, lambda: True, run=service_fake(run),
                        fresh=lambda: True, fresh_since=lambda at: True, still=lambda: True)
    try:
        assert services.start()
        wait_for(lambda: not services.starting and services.status != 'STARTING')
        assert ('start', 'foothold-pointlio') in calls and '다시 켜지 못했습니다' in services.start_error
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_never_runs_after_cancel_right_after_the_check(monkeypatch):
    # Codex 22:59 재검증 08: lock 안 취소 확인 바로 뒤 (restart 로그 자리) 에 취소가 끼면 restart 가 취소 뒤에 나갔다.
    # 확인과 restart 띄우기가 한 lock 안이면 stop() 은 restart 를 띄운 뒤에야 끝나고, 끝난 stop() 뒤 restart 는 없다.
    from foothold_agent.mapping import services as S
    order, box = [], {}
    services, calls = restart_services()
    original_run = services.run
    def run(action, name):
        if action == 'restart':
            order.append('restart')
        return original_run(action, name)
    services.run = run
    real_warning = S.LOG.warning
    def warning(message, *args):
        if 'pointlio_restart' in message and 'cancel' not in box:
            def cancel():
                services.stop()
                order.append('canceled')
            box['cancel'] = threading.Thread(target=cancel)
            box['cancel'].start()
            box['cancel'].join(.3)   # lock 이 비어 있으면 (고치기 전) 여기서 취소가 끝난다
        return real_warning(message, *args)
    monkeypatch.setattr(S.LOG, 'warning', warning)
    try:
        assert services.start()
        wait_for(lambda: 'cancel' in box)
        box['cancel'].join(2)
        wait_for(lambda: not services.starting and services.status != 'STARTING')
        assert 'canceled' in order
        assert 'restart' not in order[order.index('canceled'):]
        assert ('start', 'foothold-glim') not in calls
    finally:
        services.close(); services.thread.join(2)


def test_pointlio_restart_systemctl_is_spawned_inside_the_lock_and_awaited_outside(monkeypatch):
    from foothold_agent.mapping import services as S
    seen = {}
    class Process:
        def __init__(self, argv, **kwargs):
            seen['argv'], seen['locked'] = argv, services.lock._is_owned()
        def wait(self, timeout=None):
            seen['wait_locked'] = services.lock._is_owned()
            return 0
    monkeypatch.setattr(S.subprocess, 'Popen', Process)
    services = S.Services({'FH_MAPPING_SERVICE_CONTROL_ENABLED': 'true', 'FH_MAPPING_POINTLIO_RESTART': 'true'}, lambda: True)
    with services.lock:
        finish = services.begin_restart()
    assert finish() == 0
    assert seen == {'argv': ['systemctl', '--user', 'restart', '--quiet', 'foothold-pointlio'], 'locked': True, 'wait_locked': False}


def test_pointlio_restart_sample_gap_is_expected_and_scan_starts():
    # Codex 23:34 재검증: 순정 표본 없이 Point-LIO 만으로 멈춤을 보는 몸에서 다시 켜는 동안 0.4 초 표본 공백 (still() None)
    # 을 움직임으로 보고 스캔 시작이 MAPPING_SERVICES_FAILED 로 끝났다. 공백은 예상된 것이라 그대로 기다려 시작한다.
    box = {}
    def still():   # 다시 켠 뒤 0.4 초 공백 (None), 그 뒤 새 표본이 정지
        if ('restart', 'foothold-pointlio') not in box['calls']:
            return True
        box.setdefault('at', time.monotonic())
        return None if time.monotonic() - box['at'] < .4 else True
    services, calls = restart_services(still=still, init_after=.4)
    box['calls'] = calls
    try:
        assert services.start()
        wait_for(lambda: services.status == 'STARTED')
        assert ('start', 'foothold-glim') in calls and services.start_error is None
    finally:
        services.close(); services.thread.join(2)


def test_body_still_during_restart_sees_only_new_run_samples(tmp_path):
    # 다시 켠 뒤에는 옛 실행 표본 (옛 원점) 을 빼고 본다: 공백이면 None (모름), 새 원점 표본끼리 멈춰 있으면 멈춤
    from types import SimpleNamespace
    rt = runtime(tmp_path, real_health=True)
    try:
        q0 = (1., 0., 0., 0.)
        now = rt.now()
        rt.pointlio.motion.extend([(now - .6, (3., 2., 0.), q0), (now - .5, (3., 2., 0.), q0)])
        real = rt.services
        rt.services = SimpleNamespace(restart_at=now - .45)
        assert rt.body_still() is None   # 다시 켠 뒤 표본 없음 = 공백
        rt.pointlio.motion.extend([(now - .1, (0., 0., 0.), q0), (now, (.01, 0., 0.), q0)])
        assert rt.body_still() is True   # 옛 원점 (3, 2) 과 새 원점 (0, 0) 을 섞지 않음
        rt.services = real
        assert rt.body_still() is False   # 다시 켜는 중이 아니면 1 초 안 표본을 모두 본다
    finally:
        rt.close()


def test_pointlio_restart_one_new_pose_without_confirmed_stillness_does_not_start(monkeypatch):
    # Codex 23:56 재검증 (3): 다시 켠 뒤 새 위치 한 건 (정지 판정 None) 과 점만으로 GLIM 이 켜졌다. 새 표본이 SETTLE_S 동안
    # 이어서 정지여야 시작한다.
    from foothold_agent.mapping import services as S
    monkeypatch.setattr(S, 'INIT_WAIT_S', 1.5)
    box = {}
    def still():
        return True if ('restart', 'foothold-pointlio') not in box['calls'] else None
    services, calls = restart_services(still=still, init_after=.1)
    box['calls'] = calls
    try:
        assert services.start()
        wait_for(lambda: services.status == 'STOPPED' and not services.starting)
        assert ('start', 'foothold-glim') not in calls
        assert '멈춘 것을 확인하지' in services.start_error
    finally:
        services.close(); services.thread.join(2)




def test_still_for_restarts_the_count_after_a_sample_gap(tmp_path):
    # Codex 00:21 재검증: 두 0.1 초 검사 사이 0.34 초 공백을 못 보고 1 초를 계속 셌다. 실제 표본 시각으로 공백 · 움직임 뒤부터
    # 다시 재고, 길이는 첫 ~ 마지막 표본 (마지막 표본 뒤 시간은 넣지 않음)
    rt = runtime(tmp_path, real_health=True)
    try:
        q0 = (1., 0., 0., 0.)
        now = rt.now()
        since = now - 2.
        before = [(now - 1.6 + i * .1, (0., 0., 0.), q0) for i in range(6)]    # -1.6 ~ -1.1
        after = [(now - .65 + i * .05, (0., 0., 0.), q0) for i in range(14)]  # 0.45 초 공백 뒤 -0.65 ~ 0
        rt.pointlio.motion.extend(before + after)
        assert rt.still_for(since) == pytest.approx(after[-1][0] - after[0][0])
        rt.pointlio.motion.clear()
        rt.pointlio.motion.extend(before[:1] + [(now - .5, (.2, 0., 0.), q0)] + after[4:])   # 움직임 뒤부터 다시
        assert rt.still_for(since) == pytest.approx(after[-1][0] - after[4][0])
        rt.pointlio.motion.clear()
        rt.pointlio.motion.extend([(now, (0., 0., 0.), q0)])   # 한 건
        assert rt.still_for(since) is None
    finally:
        rt.close()


@pytest.mark.parametrize('hz', [290, 500])
def test_still_for_counts_a_full_second_of_fast_sport_samples(tmp_path, hz):
    # 실기 Go2 X 12/06 16:10 · 16:12: 순정 SportModeState (약 290 Hz) 를 64 칸에만 담아 0.22 초 넘게 셀 수 없었다. 서서 멈춘
    # 몸인데도 1 초 정지를 못 채워 스캔 시작이 20 초 뒤 실패 (Point-LIO init timeout · still not confirmed).
    rt = runtime(tmp_path, real_health=True)
    try:
        q0 = (1., 0., 0., 0.)
        now = rt.now()
        n = int(hz * 1.5)
        for i in range(n):
            at = now - 1.5 + (i + 1) / hz
            rt.poses.sports.append((at, i + 1, (0., 0., 0.), q0))
        assert rt.still_for(now - 1.6) >= 1.
        assert rt.body_still() is True
    finally:
        rt.close()


@pytest.mark.parametrize('last_sample_s, starts', [(.78, False), (.9, False), (1.3, True)])
def test_scan_start_needs_a_full_second_of_real_still_samples(tmp_path, monkeypatch, last_sample_s, starts):
    # Codex 00:42 재검증: 다시 켠 뒤 정지 표본이 0.78 초에서 끊겼는데 벽시계가 1.05 초에 이르자 GLIM 을 켰다. 실제 스캔
    # 시작 진입점 (OnboardRuntime.services) 에 표본을 넣어, 정지 표본이 실제로 1 초 이상 이어졌을 때만 켜는지 본다.
    import threading
    from foothold_agent.mapping import services as S
    monkeypatch.setattr(S, 'INIT_WAIT_S', 2.5)
    calls, restarted = [], []
    def run(action, name):
        calls.append((action, name))
        if action == 'restart':
            restarted.append(time.monotonic())
        return 3 if action == 'is-active' else 0
    rt = runtime(tmp_path, real_health=True, service_run=service_fake(run),
                 env={'FH_MAPPING_SERVICE_CONTROL_ENABLED': 'true', 'FH_MAPPING_POINTLIO_RESTART': 'true',
                      'FH_MAPPING_POINT_LIO_FRAME': 'map'})
    rt.services.fresh_since = lambda at: bool(restarted)
    rt.services.allowed = lambda: True   # 연결 · 녹화 허락은 이 시험 밖
    rt.services.fresh = lambda: True   # 위치 · 점 신선도는 이 시험 밖 (정지 표본만 본다)
    q0, done = (1., 0., 0., 0.), threading.Event()
    def feed():   # 50 ms 마다 정지 표본 · 다시 켠 뒤 last_sample_s 에서 끊음
        while not done.is_set():
            if not restarted or rt.now() - restarted[-1] < last_sample_s:
                rt.pointlio.motion.append((rt.now(), (0., 0., 0.), q0))
            time.sleep(.05)
    feeder = threading.Thread(target=feed, daemon=True)
    feeder.start()
    try:
        assert rt.services.start()
        wait_for(lambda: not rt.services.starting and rt.services.status in ('STARTED', 'STOPPED'), timeout=6)
        assert (('start', 'foothold-glim') in calls) is starts
        if not starts:
            assert '멈춘 것을 확인하지' in rt.services.start_error
    finally:
        done.set(); feeder.join(1)
        rt.services.close(); rt.close()
