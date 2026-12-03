"""Go2 X 실기 넘어짐 · 뒤집힘 기록을 앱 기록 탭 사건으로 넣는다 (팀장 12/03 15:54 「실제 관절 기록으로 임무 중 사건」).

입력 = 묶음 폴더 (Jetson 기록에서 만든 out/<key>/bundle.json · clip.mp4 · poster.jpg) 와 현장 배정 표 (assign.json).
- 관절 · 몸 자세 · 관절 온도 · 시각은 Jetson 기록 그대로 (bundle 의 frames · at). 사건 시각 = 실기 기록의 사건 시각.
- 현장 (지도 층 · 시나리오 · 지점) 만 배정한 것. data.real_trace.site_assigned 와 data.scene.assigned 에 그렇게 적는다.
- 사건 행: 넘어짐 = ROBOT_FALL_OBSERVED (ERROR, 실시간 넘어짐과 같은 코드) · 걷기 모드 전환 = MODE_CHANGED
  (INFO · 클립 없음 · 그때 값과 장면 그림 한 장, 실시간 로봇 쪽 전환과 같은 모양). 알림은 보내지 않는다 (지난 일).
- 매체: incident-records/<org>/<robot>/<event>/ 에 clip.mp4 (joint_replay) · joints.json · poster.jpg · scene.json
  (실시간 사건 클립과 같은 자리 · 같은 읽기 길 · 보관 30 일 규칙 같음).
- 같은 묶음을 두 번 넣지 않는다: data.real_trace.key 가 같은 사건이 있으면 건너뜀.

  python -m apps.server.tools.go2x_real_incidents --bundles <dir> --assign assign.json --robot <uuid> [--apply]
  FH_DATABASE_URL (앱 역할) · FH_FILES_ROOT 를 쓴다. --apply 없으면 무엇을 넣을지 보이기만 한다.
"""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
from shutil import copyfile
import sys
from uuid import UUID, uuid5

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server.event_messages import render
from apps.server.fh_server.models import Event, Robot
from apps.server.fh_server.record_files import retain_joints, retain_video, retained_clip, retained_dir

NS = UUID('0b2f6a8e-3c1d-4f57-9e26-7d4a1c5b8e90')
SOURCE = 'go2x-jetson-trace/1'
NOTE = '현장 배정만 정함 · 관절 · 몸 자세 · 시각은 Go2 X 실기 Jetson 기록 그대로'
JOINT_NAMES = [leg + part for leg in ('FR', 'FL', 'RR', 'RL') for part in ('_hip_joint', '_thigh_joint', '_calf_joint')]


def at_of(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc)


def plan(bundle, site):
    """사건 행 data · scene.json · 관절 기록 (event_id 는 넣을 때 채움)."""
    at, start = at_of(bundle['at']), at_of(bundle['start_at'])
    trace = dict(source=SOURCE, key=bundle['key'], evidence=bundle['evidence'], files=bundle['sources'],
                 window=dict(start_at=start.isoformat(), end_at=at_of(bundle['end_at']).isoformat()),
                 phase_at=bundle['phase_at'], note=NOTE,
                 site_assigned=dict(floor_id=site['floor_id'], scenario_id=site['scenario_id'],
                                    scenario_name=site['scenario_name'], waypoint_idx=site['waypoint_idx'],
                                    mission_id=site['mission_id'], mission_name=site['mission_name']))
    fall = C.RecordFallFacts(floor_name=site['floor_name'], position_m=(site['x'], site['y']),
                             peak_tilt_deg=bundle['peak_tilt_deg'], prior_speed_mps=bundle['prior_speed_mps'],
                             notification_recipients=[]).model_dump(mode='json')
    data = dict(incident=str(uuid5(NS, bundle['key'])), clip=True, fall=fall, real_trace=trace,
                mission_name=site['mission_name'], scenario_name=site['scenario_name'])
    scene = dict(gait=bundle['gait'], position_m=[site['x'], site['y']], floor_id=site['floor_id'],
                 floor_name=site['floor_name'], prior_speed_mps=bundle['prior_speed_mps'], measured=True,
                 notified_users=0, assigned=True, note=NOTE)
    return at, start, data, scene


def joint_log(bundle, event, start, site):
    frames = [C.JointLogFrame(t=f['t'], q=f['q'], gait=bundle['gait'], temps=f.get('temps'),
                              base=C.JointLogBase(xyz=[site['x'] + f['base']['xyz'][0], site['y'] + f['base']['xyz'][1],
                                                       f['base']['xyz'][2]], wxyz=f['base']['wxyz']))
              for f in bundle['frames']]
    return C.JointLogReplay(event_id=str(event.id), robot_id=event.robot_id, start_at=start, joint_names=JOINT_NAMES,
                            rate_hz=round(1 / (bundle['frames'][1]['t'] - bundle['frames'][0]['t'])), frames=frames)


def plan_mode(bundle, site):
    at = at_of(bundle['at'])
    _, _, data, scene = plan({**bundle, 'peak_tilt_deg': None}, site)
    data = dict(action=bundle['to'], **{'from': bundle['from'], 'to': bundle['to']}, source='robot', clip=False,
                real_trace=data['real_trace'], mission_name=site['mission_name'], scenario_name=site['scenario_name'])
    return at, data, scene


def apply_mode(factory, root, robot, folder, bundle, site, write, db):
    at, data, scene = plan_mode(bundle, site)
    if not write:
        return dict(key=bundle['key'], status='DRY', at=at.isoformat(), floor=site['floor_name'],
                    change=f"{bundle['from']} -> {bundle['to']}")
    ev = Event(org_id=robot.org_id, robot_id=robot.id, at=at, category='RUN', code='MODE_CHANGED', severity='INFO', data=data)
    render(db, ev)
    db.add(ev)
    db.commit()
    directory = retained_dir(root, ev)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'scene.json').write_text(json.dumps(scene, ensure_ascii=False))
    if (folder / 'poster.jpg').is_file():
        copyfile(folder / 'poster.jpg', directory / 'poster.jpg')
    return dict(key=bundle['key'], status='WRITTEN', event_id=ev.id, at=at.isoformat())


def apply_one(factory, root, robot_id, folder, site, write):
    bundle = json.loads((folder / 'bundle.json').read_text())
    if bundle.get('kind') == 'mode':
        with factory() as db:
            robot = db.get(Robot, robot_id)
            if robot is None or robot.simulation:
                raise SystemExit('Go2 X 실기 로봇이 아님')
            done = db.scalar(select(Event.id).where(Event.robot_id == robot.id, Event.code == 'MODE_CHANGED',
                                                    Event.data['real_trace']['key'].as_string() == bundle['key']))
            if done is not None:
                return dict(key=bundle['key'], status='EXISTS', event_id=done)
            return apply_mode(factory, root, robot, folder, bundle, site, write, db)
    at, start, data, scene = plan(bundle, site)
    with factory() as db:
        robot = db.get(Robot, robot_id)
        if robot is None or robot.simulation:
            raise SystemExit('Go2 X 실기 로봇이 아님')
        done = db.scalar(select(Event.id).where(Event.robot_id == robot.id, Event.code == 'ROBOT_FALL_OBSERVED',
                                                Event.data['real_trace']['key'].as_string() == bundle['key']))
        if done is not None:
            return dict(key=bundle['key'], status='EXISTS', event_id=done)
        if not write:
            return dict(key=bundle['key'], status='DRY', at=at.isoformat(), floor=site['floor_name'], gait=bundle['gait'],
                        frames=len(bundle['frames']))
        ev = Event(org_id=robot.org_id, robot_id=robot.id, at=at, category='SAFETY', code='ROBOT_FALL_OBSERVED',
                   severity='ERROR', data=data)
        render(db, ev)
        db.add(ev)
        db.commit()
        end = at_of(bundle['end_at'])
        retain_video(root, robot, ev, folder / 'clip.mp4', 'joint_replay', start, end + timedelta(seconds=1 / 30))
        retain_joints(root, ev, joint_log(bundle, ev, start, site))
        directory = retained_dir(root, ev)
        if (folder / 'poster.jpg').is_file():
            copyfile(folder / 'poster.jpg', directory / 'poster.jpg')
        (directory / 'scene.json').write_text(json.dumps(scene, ensure_ascii=False))
        assert retained_clip(root, ev) is not None
        return dict(key=bundle['key'], status='WRITTEN', event_id=ev.id, at=at.isoformat())


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument('--bundles', required=True, type=Path)
    p.add_argument('--assign', required=True, type=Path)
    p.add_argument('--robot', required=True, type=UUID)
    p.add_argument('--apply', action='store_true')
    a = p.parse_args(argv)
    assign = json.loads(a.assign.read_text())
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine, expire_on_commit=False)
    root = Path(os.environ['FH_FILES_ROOT'])
    for key, site in assign.items():
        folder = a.bundles / key
        if not (folder / 'bundle.json').is_file():
            print(json.dumps(dict(key=key, status='NO_BUNDLE')), flush=True)
            continue
        print(json.dumps(apply_one(factory, root, a.robot, folder, site, a.apply), ensure_ascii=False), flush=True)
    engine.dispose()


if __name__ == '__main__':
    sys.exit(main())
