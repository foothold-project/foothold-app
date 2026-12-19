"""12/05 조정 16:38: 실기 안전 사건 영상이 관절 재현이 아니라 앞 카메라여야 한다 (Go2-8585 EDU 12 건 모두 joint_replay).

가짜 SDK 의 videohub 표본 (진짜 JPEG) → 에이전트 Source (설치 launch 기본 FH_GO2_MEDIA_WS=1 의 빠른 카메라 길)
→ 서버 Relay.accept_frame (JPEG · 계약 · 빈도 검사) → IncidentRecorder → WARN 사건 → 10 초 전 · 5 초 뒤 앞 카메라 프레임이
go2_front 영상으로 저장되는 것까지. 실제 시각으로 약 16 초 돈다 (captured_at 은 벽시계).
에이전트 소스는 FH_AGENT_SRC (기본 이 저장소 apps/agent)."""
import asyncio
from datetime import timedelta
import os
from pathlib import Path
import sys
import time
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from apps.server.fh_server.models import Event, Robot
from .test_maps import P, auth, maps  # noqa: F401

AGENT = Path(os.environ.get('FH_AGENT_SRC') or Path(__file__).resolve().parents[2] / 'agent')
if str(AGENT) not in sys.path:
    sys.path.insert(0, str(AGENT))
Image = pytest.importorskip('PIL.Image')
media = pytest.importorskip('foothold_agent.go2_direct.media')


def jpeg(index):
    """진짜 JPEG (640x360: 에이전트 빠른 길이 다시 담지 않고 그대로 보내는 크기 · 서버 venv 에 OpenCV 없음).
    프레임마다 밝기가 달라 같은 그림이 아님."""
    import io
    out = io.BytesIO()
    Image.new('RGB', (640, 360), (index % 250, 80, 40)).save(out, 'JPEG', quality=80)
    return out.getvalue()


def test_real_robot_event_keeps_front_camera_ten_seconds_before_and_five_after(maps, seeded, monkeypatch):  # noqa: F811
    from apps.server.fh_server import incident_capture as I
    from apps.server.fh_server.drive_media import Relay

    http, _, root = maps
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)
    with factory() as db:
        db.get(Robot, rid).simulation = False
        org = db.get(Robot, rid).org_id
        db.commit()
    kept = []

    def encode(ffmpeg, shots, directory):   # 이 PC 에 ffmpeg 이 없어도 영상 원료 (JPEG 줄) 를 본다
        kept.extend(shots)
        video = Path(directory) / 'camera.mp4'
        video.write_bytes(b'\x00\x00\x00\x18ftypisom' + bytes(32))
        return video, shots[-1][0] + I.FRAME_INTERVAL
    monkeypatch.setattr(I, 'encode_camera', encode)

    # 에이전트: 설치 launch 기본 (FH_GO2_MEDIA_WS=1) 의 Source. 가짜 SDK 는 videohub 표본 JPEG 만 준다.
    config = SimpleNamespace(robot=str(rid), approval=None)
    source = media.Source(config, {'FH_GO2_MEDIA_WS': '1', 'FH_RECORD': '0'}, None, factory=None,
                          recorder=SimpleNamespace(rgb=lambda data: None, close=lambda: None))
    assert source.fast_camera

    async def scenario():
        recorder = I.IncidentRecorder(str(root), org, '/nonexistent/ffmpeg', factory, None)
        relay = SimpleNamespace(publishers={}, publish=lambda *a: None,
                                rt=SimpleNamespace(incidents=recorder, agents={str(rid): SimpleNamespace(closing=False, simulation=False)}))
        accepted, event_id = 0, None
        try:
            recorder.attach()
            started = time.monotonic()
            index = 0
            while time.monotonic() - started < 16.5:
                index += 1
                frame = media.video(jpeg(index), fast=True)           # 에이전트 빠른 길 변환 (크기 확인 · 그대로)
                source.publish('rgb', source.now(), frame)
                received, header, payload = source.sample('rgb')
                Relay.accept_frame(relay, str(rid), 'rgb', dict(header), payload, binary=True)
                accepted += 1
                if event_id is None and time.monotonic() - started >= 10.5:
                    with factory() as db:
                        row = Event(org_id=org, robot_id=rid, at=I.now(), category='SAFETY', code='TEST_FRONT_CAMERA',
                                    severity='WARN', message='시험')
                        db.add(row)
                        db.commit()
                        event_id = row.id
                await asyncio.sleep(.2)                                 # 5 fps (서버가 남기는 빈도)
            for _ in range(60):
                await asyncio.sleep(.1)
                if not recorder.pending and not recorder.tasks:
                    break
            return event_id, accepted
        finally:
            recorder.close()
    event_id, accepted = asyncio.run(scenario())
    engine.dispose()
    assert accepted >= 70
    with factory() as db:
        at = db.get(Event, event_id).at
    assert kept, 'no front camera frames reached the clip'
    assert kept[0][0] <= at - timedelta(seconds=9.5)                  # 10 초 전부터
    assert kept[-1][0] >= at + timedelta(seconds=4)                   # 5 초 뒤까지
    assert all(b[0] - a[0] <= timedelta(seconds=1) for a, b in zip(kept, kept[1:]))
    assert all(data.startswith(b'\xff\xd8') for _, data in kept)
    clip, = http.get(f'{P}/robots/{rid}/records/clips', params={'event_id': str(event_id)},
                     headers=auth(http, 'one')).json()['items']
    assert (clip['status'], clip['source']) == ('READY', 'go2_front')
