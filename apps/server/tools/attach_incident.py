"""Attach a preserved MP4 to an existing event in the configured organization."""
import argparse
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server.api import Settings
from apps.server.fh_server.incident_capture import RECOVERY_CODES
from apps.server.fh_server.models import Event, Robot
from apps.server.fh_server.record_files import FALL_CODES, retain_joints, retain_video, verify_joints
from apps.contracts.models import JointLogReplay, UTCDateTime
from pydantic import TypeAdapter


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('event', type=int)
    cli.add_argument('video', type=Path, nargs='?')
    cli.add_argument('--source', choices=['go2_front', 'simulation_camera'])
    timestamp = TypeAdapter(UTCDateTime).validate_python
    cli.add_argument('--start', type=timestamp)
    cli.add_argument('--end', type=timestamp)
    cli.add_argument('--recovery-event', type=int)
    cli.add_argument('--joints', type=Path)
    args = cli.parse_args()
    if args.video and not (args.source and args.start and args.end):
        cli.error('영상에는 원천과 시작·끝 시각이 필요합니다.')
    if not args.video and (not args.joints or args.source or args.start or args.end or args.recovery_event):
        cli.error('영상을 연결하거나 --joints로 기존 영상에 관절 파일을 연결하세요.')
    settings = Settings.from_env()
    engine = create_engine(settings.database_url)
    try:
        with Session(engine) as db:
            event = db.scalar(select(Event).where(Event.org_id == settings.org_id, Event.id == args.event))
            if event is None or event.robot_id is None:
                cli.error('사건 또는 로봇을 찾을 수 없습니다.')
            robot = db.get(Robot, event.robot_id)
            recovered = None
            if args.recovery_event is not None:
                recovered = db.scalar(select(Event).where(Event.id == args.recovery_event,
                    Event.code.in_(RECOVERY_CODES), Event.robot_id == robot.id, Event.org_id == robot.org_id,
                    Event.at > event.at, Event.at <= args.end))
                if recovered is None or db.scalar(select(Event.id).where(Event.org_id == robot.org_id,
                        Event.robot_id == robot.id, Event.code.in_(FALL_CODES), Event.at > event.at,
                        Event.at <= recovered.at).limit(1)):
                    cli.error('같은 넘어짐의 일어섬 사건을 찾을 수 없습니다.')
            joint_log = None
            if args.joints:
                joint_log = verify_joints(event, JointLogReplay.model_validate_json(args.joints.read_bytes()))
            if args.video:
                retain_video(settings.files_root, robot, event, args.video, args.source,
                             args.start, args.end, recovered.at if recovered is not None else None)
            if joint_log is not None:
                retain_joints(settings.files_root, event, joint_log)
    except Exception as exc:
        cli.error(f'보존 파일을 연결하지 못했습니다 ({type(exc).__name__}).')
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
