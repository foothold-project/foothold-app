"""Observation-only onboard mapping worker; transport callbacks only retain samples.

All decoding, DDS subscription, service lifecycle, grid work and HTTP occur off the
control event loop. No SportClient or output sink is constructed here.
"""
from foothold_agent import USER_AGENT
import asyncio
from collections import deque, OrderedDict
from datetime import datetime, timezone
import json
import logging
import math
import os
import threading
import tempfile
from itertools import islice
import time
from uuid import UUID
from urllib.error import HTTPError

from foothold_agent.slam_source import Source, SOURCES
from .poses import timestamp
from .runtime import MappingRuntime,TransferError
from .services import Services
from .health import PointLioHealth, FRESH_SECONDS, MAX_POSITION_JUMP_M
from .live import GlimLive
from .glim_preview import GlimPreviewProcess
from .background import Background
from .raw_recording import RawRecorder
from .world import WorldAccumulator
from .tiles import Tiles
from .glim_dump import DumpSession
from .reloc import Relocalizer

LOG = logging.getLogger(__name__)
DISCONNECT_GRACE_SECONDS = 5 * 60
LOCAL_DISABLE_GRACE_S = 5.
POINTLIO_WAIT_SECONDS = 30


def utc():
    return datetime.now(timezone.utc).isoformat()


def encode(body):
    # iterencode avoids the monolithic C encoder holding the GIL for an entire
    # multi-million-cell bundle while the independent safety loop is runnable.
    pieces, payload, checkpoint = [], bytearray(), time.monotonic()
    for chunk in json.JSONEncoder(allow_nan=False, separators=(',', ':')).iterencode(body):
        pieces.append(chunk)
        if len(pieces) >= 1024:
            payload.extend(''.join(pieces).encode())
            pieces.clear()
        if time.monotonic()-checkpoint > .002:
            time.sleep(0)
            checkpoint = time.monotonic()
    payload.extend(''.join(pieces).encode())
    return bytes(payload)


STILL_M=.05
# 스캔 시작 「1 초 정지」 (still_for) 는 더 좁게: 1 초에 3 cm · 0.03 rad 안 (Codex 12/06 막음 4: 0.04 m/s 로 움직이는 몸도
# 5 cm 기준으론 정지로 셈). 서서 멈춘 Go2 순정 자세 흔들림 (vx 약 0.01 m/s) 은 통과.
SETTLE_M=.03
SETTLE_RAD=.03
# 1 초 정지 구간의 순정 속도 한도 (서서 멈춘 Go2 vx 흔들림 약 0.01 m/s). 넘는 표본 뒤부터 다시 센다 (Codex 12/06 17:17 막음 2)
SETTLE_SPEED=.05
SETTLE_YAW_RATE=.05
# 칸 하나 못 쌓고 끝난 시작 실패: 스캔 끝으로 본다 (scanning)
START_FAILED=frozenset(('MAPPING_SERVICES_FAILED','MAPPING_SERVICES_TIMEOUT','SLAM_DATA_UNAVAILABLE'))
STILL_RAD=.05


def still_poses(recent,limit_m=STILL_M,limit_rad=STILL_RAD):
    _,p0,q0=recent[0]
    for _,p,q in recent[1:]:
        dot=min(1.,abs(sum(a*b for a,b in zip(q0,q))))
        if math.dist(p0,p)>limit_m or 2*math.acos(dot)>limit_rad:
            return False
    return True


class OnboardRuntime(MappingRuntime):
    def __init__(self,*args,command_allowed=lambda:False,source=None,service_run=None,local_enabled=None,**kwargs):
        super().__init__(*args,**kwargs)
        self.local_enabled=local_enabled or self.enabled
        self.live=source or Source(self.env,'point_lio')
        self.final=Source(self.env,'glim')
        self.source=self.live
        self.frame=self.live.frame or 'unconfigured'
        self.mode=self.live.input_mode
        self.legtilt=self.make_legtilt()
        self.core=WorldAccumulator(mode=self.mode,frame=self.frame,max_points=500000,now=self.now,level=self.level_enabled(),
            legtilt=self.legtilt)
        self.pending_samples={}
        self.pose_histories={key:deque(maxlen=64) for key in SOURCES}
        self.input_stamps={}
        self.handles=[]
        self.pointlio=PointLioHealth(self.live,self.now,self.env)
        self.glim_live=GlimLive(self.final,self.now)
        self.glim_preview=GlimPreviewProcess(self.env,self.now)
        self.legacy_report_sessions=set()
        self.sample_receipts={topic:deque(maxlen=4096) for topic in (self.live.odom_topic,self.live.cloud_topic)}
        self.next_glim_report=float('-inf')
        self.services=Services(self.env,self.observation_allowed,run=service_run,
            now=self.now,fresh=self.pointlio.fresh,fresh_since=self.pointlio.fresh_since,still=self.body_still,
            settled_for=self.still_for)
        self.services_fault=None
        self.services_requested=False
        self.raw=RawRecorder(self.env,self.observation_allowed,self.services,uploader=(self.upload_raw
            if self.env.get('FH_MAPPING_RAW_UPLOAD_ENABLED','').lower()=='true' else None))
        self.background=Background(self.env)  # 스캔 동안 배경 기록 쉼 (팀장 12/04 17:54)
        self.seen=set()
        self.phase='UNKNOWN'
        self.command_id=None
        self.revision=1
        self.update_seq=self.voxel_seq=0
        self.sent_cells=set()
        self.changes=OrderedDict()
        self.change_seq=0
        self.reset=True
        self.tiles=Tiles()
        self.times={}
        self.last_odom=None
        self.live_sample=None  # (received, x, y, yaw): Point-LIO pose for state.pose, no session needed
        self.reloc=Relocalizer(self.now)  # odom -> approved map version (server t='map.align')
        self.reloc_fetch=None  # url -> PNG bytes; None: agent HTTP (tests inject)
        self.reloc_future=None
        self.reloc_raster=None  # (image_sha256, MapRaster) of the aligned map version
        self.reloc_retry_at=self.reloc_next=float('-inf')
        self.live_z=None
        self.live_cloud=None  # (received, message): latest Point-LIO cloud, decoded only when refining
        self.final_received=False
        self.save_requested=None
        self.frozen=self.rebuild=None
        self.bundle_cancelled=threading.Event()
        self.save_failed=False
        self.confirmed_report=None
        self.remote_terminal=False
        self.paused=False
        self.was_enabled=False
        self.disconnected_since=None
        self.disabled_since=None
        self.services_disconnected=False
        self.input_wait_since=None
        self.not_before=float('-inf')
        self.dump=None
        self.dump_eligible=False
        self.dump_failed=False
        self.dump_timeout=180.

    def close(self):
        self.glim_preview.close()
        self.raw.close()
        self.services.close()
        super().close()

    def command(self, frame, refuse=None):
        """refuse=(code, reason): start 를 받되 녹화 · Point-LIO 없이 FAILED 로 보고만 한다 (DriveSession 의 SCAN_LATCHED)."""
        if self.stopping.is_set() or not self.enabled():
            return
        if frame.get('source') not in SOURCES:
            return
        try:
            frame = dict(frame)
            for name in ('command_id', 'session_id', 'floor_id'):
                frame[name] = str(UUID(frame[name]))
            requested = datetime.fromisoformat(frame['requested_at'].replace('Z', '+00:00'))
            if requested.tzinfo is None or frame['op'] not in ('start', 'save', 'cancel', 'pause', 'resume'):
                return
            if frame['op']=='start' and frame['source']!='point_lio':
                return
            if frame.get('pipeline','point_lio+glim')!='point_lio+glim' or frame.get('final_source','glim')!='glim':
                return
            if type(frame['revision']) is not int or not 1 <= frame['revision'] < 2**53:
                return
        except (KeyError, TypeError, ValueError, AttributeError):
            return
        frame['_received_monotonic'],frame['_received_utc']=self.now(),utc()
        frame['_refuse']=refuse if frame['op']=='start' else None   # 서버 프레임의 같은 이름 칸은 덮어쓴다
        if (frame['op']=='cancel' and frame['session_id']==self.core.session_id
                and frame['floor_id']==self.core.floor_id):
            self.services.stop()
            self.raw.stop('cancelled')
        if (frame['op']=='save' and frame['session_id']==self.core.session_id
                and frame['floor_id']==self.core.floor_id):
            self.raw.stop('save_requested')
        super().command(frame)

    def receive(self, topic, message):
        # GLIM clouds must never be deserialized/decoded on the agent's DDS
        # participant, including when misrouted by an in-process caller.
        if topic == self.final.cloud_topic:
            return
        if (self.stopping.is_set() or not self.local_enabled()
                or self.core.status in ('SAVED','CANCELLED') and not self.services.control_enabled()):
            return
        # Retain one reference per topic, never copy/parse a cloud on DDS lane.
        try:
            if topic==self.live.cloud_topic and len(message.data)>16_000_000:
                self.dropped(topic, 'input_bytes')
                return
            with self.lock:
                at=self.now()
                if topic in self.sample_receipts:
                    self.sample_receipts[topic].append(at)
                self.pending_samples[topic] = at, message
        except (AttributeError, TypeError):
            self.dropped(topic, 'malformed_sample')

    def dropped(self, topic, reason):
        LOG.warning('SLAM dropped topic=%s reason=%s monotonic=%.6f utc=%s', topic, reason, self.now(), utc())

    def suspend(self):
        # A transport loss does not revoke local observation permission.
        if self.disconnected_since is None:
            self.disconnected_since=self.now()
        self.online=False
        self.next_report=float('-inf')

    taking=()   # step 이 대기열에서 꺼냈지만 아직 handle_command 를 마치지 않은 프레임 (self.lock 으로 읽고 씀)

    def _start_queued_locked(self):
        # 부르는 쪽이 self.lock 을 쥔다. 대기열에 있거나 step 이 꺼내 처리 중인 (거절 아닌) start
        return any(frame.get('op')=='start' and frame.get('_refuse') is None for frame in (*self.commands, *self.taking))

    def start_queued(self):
        """넘겨받았지만 새 세션을 아직 열지 않은 (거절 아닌) start 가 있다. 그동안 core 는 앞 세션 것이다.
        대기열에서 꺼낸 순간부터 handle_command 가 끝날 때까지도 참이다 (Codex 12/06 17:46 막음 1: 꺼낸 직후 Sport 로 되돌아감)."""
        with self.lock:
            return self._start_queued_locked()

    def _scanning_session(self):
        return (self.core.session_id is not None and not self.remote_terminal and self.save_requested is None
                and self.frozen is None and self.core.status not in ('SAVED', 'CANCELLED')
                and self.core.error_code not in ('SCAN_LATCHED', 'SCAN_GAIT_FAILED')
                and not (self.core.error_code in START_FAILED and not self.core.cells))

    def scan_view(self):
        """(스캔 중, 새 점 있음) 을 한 번의 잠금 안에서 읽는다 (음성 단계용 · Codex 12/06 17:46 막음 2). 새 start 가 대기열 ·
        처리 중이면 (참, 거짓): core 의 점은 앞 스캔 것이다. start 를 처리하는 동안 taking 이 참이라 그 사이 core 를 읽지 않는다."""
        with self.lock:
            if self._start_queued_locked():
                return True, False
            return self._scanning_session(), bool(self.core.cells)

    def scanning(self):
        """스캔 중: start 를 받은 세션이 아직 save · cancel 전이다 (잠시 멈춤 포함). 이 동안 걸음 바꾸기는 무시한다.
        넘겨받았지만 step 이 아직 꺼내지 않은 start 도 스캔 중이다 (Codex 12/06 17:0x 막음 1: 그 틈에 스캔 전 모드로 되돌아감).
        시작 실패 (칸 하나 못 쌓고 위치 · 서비스 준비 실패) 는 스캔 끝이다: 사람이 취소할 때까지 Classic 에 묶지 않고 바로
        스캔 전 모드로 되돌린다 (막음 2)."""
        return self.scan_view()[0]

    def level_enabled(self):
        # 바닥 +Z 맞춤 (팀장 12/04 18:02). FH_MAPPING_LEVEL=false 로 끈다.
        return getattr(self,'env',{}).get('FH_MAPPING_LEVEL','true').strip().lower()!='false'

    def make_legtilt(self):
        # 다리 odom 기울기 덧씌우기 (팀장 12/05 22:27, legtilt.py). FH_MAPPING_LEGTILT=false 로 끈다.
        env=getattr(self,'env',{})
        if env.get('FH_MAPPING_LEGTILT','true').strip().lower()=='false':
            return None
        from .legtilt import LegTilt,parse_r_lb
        text=env.get('FH_MAPPING_LEGTILT_R_LB','').strip()
        r_lb=parse_r_lb(text) if text else None
        if text and r_lb is None:
            LOG.warning('SLAM_LEGTILT FH_MAPPING_LEGTILT_R_LB 가 회전 행렬이 아님: 기본 장착값으로 시작')
        return LegTilt(r_lb=r_lb)

    def scan_recording(self):
        """배경 기록을 쉬는 동안: 스캔 중이고 스스로 멈추지 않았다 (실패 · 관측 끊김이면 다시 켠다)."""
        return self.scanning() and self.core.status!='FAILED' and not self.services_disconnected

    def local_recording_allowed(self):
        return (not self.stopping.is_set() and self.local_enabled()
            and (self.online or self.core.session_id is not None
                and self.disconnected_since is not None and not self.services_disconnected
                and self.now()-self.disconnected_since<DISCONNECT_GRACE_SECONDS))

    def observation_allowed(self):
        """원본 녹화 · SLAM 서비스가 보는 허용: 몸 확인이 잠깐 늦어도 LOCAL_DISABLE_GRACE_S 동안은 이어 간다.
        worker 의 5 초 유예 (8a57a03bc) 가 녹화기 · 서비스 쪽엔 없어서, .25 s 마다 보는 녹화기가
        한 번의 늦음으로 observation_unavailable 로 끝나고 서비스도 멈췄다 (Go2 X 12/04 20:29~20:31, 16 · 16 · 42 초).
        끝내는 일은 유예가 지난 뒤 worker 의 stop_observation 이 한다."""
        if self.local_enabled():
            self.observation_seen=self.now()
            body=True
        else:
            body=(not self.services_disconnected
                and self.now()-getattr(self,'observation_seen',float('-inf'))<LOCAL_DISABLE_GRACE_S)
        return (not self.stopping.is_set() and body
            and (self.online or self.core.session_id is not None
                and self.disconnected_since is not None and not self.services_disconnected
                and self.now()-self.disconnected_since<DISCONNECT_GRACE_SECONDS))

    def stop_observation(self):
        self.raw.stop('observation_unavailable')
        self.services_disconnected=True
        self.services.stop()
        with self.lock:
            self.commands.clear()
            self.pending_samples.clear()
        for history in self.pose_histories.values():
            history.clear()
        self.rebuild=None
        self.live_sample=None
        self.reloc.clear('OBSERVATION_STOPPED')
        if self.core.session_id and self.core.status not in ('SAVED','CANCELLED'):
            self.phase,self.core.status='UNKNOWN','UNKNOWN'

    def acquire(self):
        from functools import partial
        try:
            for source in (self.live,self.final):
                if not source.configured:
                    continue
                topics=[(source.odom_topic,True)]
                if source is self.live:
                    topics.append((source.cloud_topic,False))
                for topic,is_pose in topics:
                    handle=self.channel.cloud_bus.subscribe(topic,partial(self.receive,topic),
                        **({'pose_type':source.pose_type} if is_pose else {}))
                    self.handles.append(handle)
        except Exception:
            self.dropped('readers','reader_unavailable')
            self.release_readers()
        if self.legtilt is not None and hasattr(self.channel,'odometry'):  # 다리 odom 자세 (legtilt.py)
            try:
                self.handles.append(self.channel.odometry(self.legtilt.odom_message))
            except Exception:
                self.dropped('rt/utlidar/robot_odom','reader_unavailable')
        if hasattr(self.channel,'add_sport_listener'):  # 몸 멈춤 판정 (Point-LIO 다시 켜기 · LIST 08)
            self.channel.remove_sport_listener(self.sport)
            self.channel.add_sport_listener(self.sport)
        if self.final.configured:
            nic=getattr(self.channel,'dds_name',None) or getattr(self.channel,'nic',None)
            nic=nic or getattr(getattr(self.channel,'approval',None),'nic',None)
            try:
                self.glim_preview.start(nic)
            except Exception:
                self.glim_preview.reason='GLIM 미리보기 작업자를 시작하지 못했습니다.'

    def body_still(self):
        """최근 1 초 몸이 5 cm · 0.05 rad 안에서 멈춤. 순정 상태 (SportModeState) 가 신선하면 그것, 아니면 (START 등)
        Point-LIO 위치 · 방향. 신선한 표본 (최근 0.3 초 안 · 1 초에 둘 넘게) 이 없으면 None: 멈춤도 움직임도 확인하지 못한 것
        (Codex 22:37 08 · 멈춤 확인으로는 쓰지 않는다). Point-LIO 를 다시 켜는 중에는 다시 켠 뒤 받은 표본만 본다: 그 사이
        공백 (Codex 23:34 재검증) 과 옛 원점 · 새 원점이 섞인 점프를 움직임으로 보지 않는다."""
        at=self.now()
        since=getattr(getattr(self,'services',None),'restart_at',None)
        with self.poses.lock:
            sport=[(p[0],p[2],p[3]) for p in self.poses.sports if 0<=at-p[0]<=1.]
        point=[p for p in tuple(self.pointlio.motion) if 0<=at-p[0]<=1. and (since is None or p[0]>since)]
        for recent in (sport,point):
            if len(recent)>=2 and at-recent[-1][0]<=.3:
                return still_poses(recent)
        return None

    def still_for(self,since):
        """since 뒤 받은 표본 (순정이 신선하면 순정, 아니면 Point-LIO) 에서 마지막 표본부터 거슬러 0.3 초 넘는 공백 없이 ·
        마지막 자세에서 5 cm · 0.05 rad 안으로 이어진 정지 구간의 길이 (첫 표본 ~ 마지막 표본, 실제 표본 시각). 공백 ·
        움직임이 끼면 그 뒤부터 다시 센다 (Codex 00:21 재검증). 마지막 표본 뒤 흐른 시간은 세지 않는다 (Codex 00:42 재검증:
        0.78 초 표본으로 1 초를 채움). 마지막 표본이 0.3 초보다 오래됐거나 표본이 둘 안 되면 None."""
        at=self.now()
        with self.poses.lock:
            sport=[(p[0],p[2],p[3]) for p in self.poses.sports if p[0]>since and p[0]<=at]
            fast=[t for t,v,w in getattr(self.poses,'sport_speeds',()) if since<t<=at and (v>SETTLE_SPEED or w>SETTLE_YAW_RATE)]
        point=[p for p in tuple(self.pointlio.motion) if p[0]>since and p[0]<=at]
        for samples,floor in ((sport,max(fast,default=None)),(point,None)):
            if len(samples)<2 or at-samples[-1][0]>.3:
                continue
            # 구간 전체의 폭 (축마다 최소 ~ 최대) 이 SETTLE_M 안이고 방향은 마지막 자세에서 SETTLE_RAD/2 안 (두 표본 사이 SETTLE_RAD 안).
            # 마지막 자세와의 거리만 보면 가운데서 잡힌 왕복 (±2.4 cm) 이 정지로 셈 (Codex 12/06 17:17 막음 2)
            last=samples[-1]
            lo,hi=list(last[1]),list(last[1])
            start=last[0]
            for earlier,later in zip(reversed(samples[:-1]),reversed(samples[1:])):
                if later[0]-earlier[0]>.3 or (floor is not None and earlier[0]<=floor):
                    break
                for i,v in enumerate(earlier[1]):
                    lo[i],hi[i]=min(lo[i],v),max(hi[i],v)
                if math.dist(lo,hi)>SETTLE_M or not still_poses([last,earlier],float('inf'),SETTLE_RAD/2):
                    break
                start=earlier[0]
            return last[0]-start if start<last[0] else None
        return None

    def release_readers(self):
        if hasattr(self.channel,'remove_sport_listener'):
            self.channel.remove_sport_listener(self.sport)
        self.glim_preview.close()
        for handle in self.handles:
            try: handle.Close()
            except Exception: pass
        self.handles.clear()

    def handle_command(self,frame):
        op,sid=frame['op'],frame['session_id']
        if frame['command_id'] in self.seen or len(self.seen)>=4096:
            return
        if op!='start' and (sid!=self.core.session_id or frame['floor_id']!=self.core.floor_id):
            return
        if op!='start' and self.remote_terminal:
            return
        self.seen.add(frame['command_id'])
        LOG.warning('SLAM command_received op=%s monotonic=%.6f utc=%s',op,frame['_received_monotonic'],frame['_received_utc'])
        if op=='start':
            if self.core.session_id==sid:
                return
            self.raw.stop('session_replaced')
            self.core.status='CANCELLED'
            self.source=self.live
            self.frame=self.live.frame or 'unconfigured'
            self.core=WorldAccumulator(mode=self.live.input_mode,frame=self.frame,max_points=500000,now=self.now,level=self.level_enabled(),
                legtilt=self.legtilt)
            self.not_before=frame['_received_monotonic']
            self.pointlio.reset_session()
            with self.lock:
                for receipts in self.sample_receipts.values():
                    receipts.clear()
            self.input_stamps.clear()
            for history in self.pose_histories.values():
                history.clear()
            if not self.core.command({k:frame[k] for k in ('t','op','session_id','floor_id')}):
                return
            self.revision,self.update_seq,self.voxel_seq=frame['revision'],0,0
            self.sent_cells,self.reset,self.final_received=set(),True,False
            self.changes.clear()
            self.tiles=Tiles()
            self.times,self.last_odom={},None
            self.frozen=self.save_requested=self.rebuild=None
            self.bundle_cancelled=threading.Event()
            self.save_failed=False
            self.confirmed_report=None
            self.remote_terminal=False
            self.dump=None
            self.dump_eligible=self.dump_failed=False
            self.services_requested=False
            self.services_disconnected=False
            self.services_fault=None
            self.glim_live=GlimLive(self.final,self.now)
            self.next_glim_report=float('-inf')
            self.input_wait_since=None
            self.paused=False
            self.phase,self.core.status='START_REQUESTED','STARTING'
            if frame.get('_refuse'):
                self.phase,self.core.status='FAILED','FAILED'
                self.core.error_code,self.core.reason=frame['_refuse']
                LOG.warning('SLAM start_refused session_id=%s code=%s',sid,frame['_refuse'][0])
            elif not self.live.configured:
                self.problem('MAPPING_FRAME_REQUIRED','Point-LIO 토픽과 지도 좌표 설정을 확인해 주세요.')
            else:
                root=self.env.get('FH_MAPPING_GLIM_DUMP_ROOT','')
                if root and self.final.configured:
                    try:
                        self.dump_timeout=float(self.env.get('FH_MAPPING_GLIM_DUMP_TIMEOUT_S','180'))
                        if not math.isfinite(self.dump_timeout) or not 10<=self.dump_timeout<=600:
                            raise ValueError('invalid dump timeout')
                        self.dump=DumpSession(root,sid,self.revision+1,self.final.frame,now=self.now)
                        self.dump.prepare()
                    except (OSError,ValueError):
                        self.dump=None
                        self.dropped('dump','session_prepare_failed')
                services_requested = self.services.start()
                self.services_requested=services_requested
                if not services_requested:
                    if self.services.control_enabled():
                        self.problem('MAPPING_SERVICES_FAILED','지도 서비스를 시작하지 못했습니다. 설치 설정과 관측 연결을 확인해 주세요.')
                    else:
                        self.problem('MAPPING_SERVICES_DISABLED','지도 서비스 실행 설정이 꺼져 있습니다. 설치 설정을 확인해 주세요.')
                self.raw.start(sid, services_requested=services_requested)
        elif op in ('pause','resume'):
            # Poses keep flowing (jump checks stay valid); clouds are not added while paused.
            # The raw recording keeps running so the server GLIM sees one continuous bag.
            self.paused=op=='pause' and self.save_requested is None
            self.next_report=float('-inf')
            return  # reports keep the session's start/save command_id
        elif op=='cancel':
            self.raw.stop('cancelled')
            self.core.status='CANCELLED'
            self.bundle_cancelled.set()
            self.remove_bundle(sid)
            self.phase='UNKNOWN'
            self.rebuild=None
            self.services.stop()
            return
        elif self.frozen is not None:
            self.raw.stop('save_requested')
            self.save_failed=False
            self.phase,self.core.status='SAVE_REQUESTED','SAVING'
        else:
            self.raw.stop('save_requested')
            self.save_requested=frame['_received_monotonic']
            self.final_received=False
            self.dump_eligible=bool(self.dump and not self.services_disconnected and not self.services_fault
                and self.session_services_ready() and self.services.status=='STARTED'
                and self.services.glim in self.services.owned)
            self.services.stop()
            self.phase,self.core.status='SAVE_REQUESTED','SAVING'
            if not self.dump_eligible and not self.services.onboard_glim:
                self.problem('GLIM_SERVER_POST','실시간 지도를 먼저 저장합니다. GLIM 은 서버에서 원본 녹화로 다듬습니다.')
            elif not self.dump_eligible:
                self.problem('GLIM_FINAL_CONFIGURATION_REQUIRED','GLIM 최종 지도 규격과 좌표 설정 확인이 필요합니다. 받은 범위만 저장할 수 있습니다.')
        self.command_id=frame['command_id']
        self.times['agent_received_at']=frame['_received_utc']
        self.next_report=float('-inf')

    def note_live_pose(self,samples):
        # Robot page location, independent of mapping sessions. Same frame/range
        # checks as session input; a rejected sample only drops the display pose.
        item=samples.get(self.live.odom_topic)
        if item is None:
            return
        received,message=item
        try:
            _,_,body=self.live.decode_pose(message)
        except (ValueError,AttributeError,TypeError,OverflowError):
            self.live_sample=None
            self.reloc.clear('ODOM_REJECTED')
            return
        x,y,yaw=self.scan_pose(body)
        self.live_sample=received,x,y,yaw
        self.live_z=body['z']
        self.reloc.observe(*self.live_sample)

    def scan_pose(self,body):
        """위치 자료 한 장 → 스캔 지도와 같은 자리 (x, y, yaw): 다리 기울기 · 바닥 맞춤 · 스캔 첫 자세 원점.
        실시간 위치 (live_sample) 와 진행 보고 odom 이 같은 변환을 쓴다 (Codex VERIFY-MAPTAB2 막음 1)"""
        x,y,yaw=body['x'],body['y'],body['yaw']
        z=body['z']
        if self.core.session_id is None:
            return x,y,yaw
        if self.final_received:   # GLIM 최종 판은 바닥 맞춤 · 다리 기울기 없이 원점만 (rebuild_step 누적기, Codex VERIFY-MAPTAB3)
            return self.core.anchor_pose(x,y,yaw) if hasattr(self.core,'anchor_pose') else (x,y,yaw)
        legtilt=getattr(self.core,'legtilt',None)
        if legtilt is not None:
            x,y,z=legtilt.position((x,y,z))   # 다리 odom 기울기로 바로잡은 지도와 같은 자리 (legtilt.py)
        leveler=getattr(self.core,'leveler',None)
        if leveler is not None and leveler.r is not None:
            x,y,yaw=leveler.apply_pose(x,y,z,yaw)   # 스캔 지도와 같은 바닥 좌표 (level.py)
        if hasattr(self.core,'anchor_pose'):
            x,y,yaw=self.core.anchor_pose(x,y,yaw)   # 스캔 첫 자세 원점 (world.py)
        return x,y,yaw

    def scan_odom(self,body):
        """진행 보고 · 저장 묶음의 odom: 지도 점 · 2D 격자와 같은 자리 (웹 slammap 화살표가 이 값으로 그림)"""
        if not isinstance(body,dict) or not {'x','y','z','yaw'}<=body.keys():
            return body
        x,y,yaw=self.scan_pose(body)
        return {**body,'x':x,'y':y,'yaw':yaw}

    def refine_alignment(self,samples):
        """Scan refinement (reloc_scan): at most every REFINE_SECONDS while aligned with a raster.
        PNG fetch and decode run on the mapping-http pool; the bounded search runs here."""
        from .reloc_scan import REFINE_SECONDS,compose,refine,scan_points
        from foothold_agent.mapping.pointcloud import decode
        if self.live.cloud_topic in samples:
            self.live_cloud=samples[self.live.cloud_topic]
        active=self.reloc.active
        meta=active.raster if active is not None else None
        if meta is None:
            return
        if self.reloc_future is not None:
            if not self.reloc_future.done():
                return
            future,self.reloc_future=self.reloc_future,None
            try:
                self.reloc_raster=future.result()
            except Exception as error:
                LOG.warning('지도 위치 다듬기: 지도 격자를 받지 못함 (%s)',type(error).__name__)
                self.reloc_retry_at=self.now()+30
        if self.reloc_raster is None or self.reloc_raster[0]!=(active.map_version_id,meta['image_sha256']):
            if self.now()>=self.reloc_retry_at:
                self.reloc_future=self.io.submit(self.load_raster,active.map_version_id,meta)
            return
        sample,cloud=self.live_sample,self.live_cloud
        if (self.now()<self.reloc_next or sample is None or cloud is None or self.live_z is None
                or not 0<=self.now()-cloud[0]<=self.pointlio.cloud_fresh_seconds):
            return
        self.reloc_next=self.now()+REFINE_SECONDS
        try:
            _,payload=decode(cloud[1],max_points=3000)
        except (ValueError,AttributeError,TypeError,OverflowError):
            return
        import numpy as np
        xyz=np.frombuffer(payload,'<f4').astype(np.float64).reshape(-1,3)
        points,pivot=scan_points(xyz,active.transform,(sample[1],sample[2],self.live_z))
        result=refine(self.reloc_raster[1],points,pivot)
        self.reloc.correct(active,compose(active.transform,pivot,result.dx,result.dy,result.dyaw),result.confidence)

    def load_raster(self,map_version_id,meta):
        import hashlib
        from .reloc_scan import MAX_IMAGE_BYTES,MapRaster,decode_gray_png
        from urllib.parse import urlsplit,urlunsplit
        base=urlsplit(self.settings.url)
        url=urlunsplit(('https' if base.scheme=='wss' else 'http',base.netloc,
            base.path.rsplit('/agent/ws',1)[0]+'/agent/map-alignment/image','map_version_id='+map_version_id,''))
        data=(self.reloc_fetch or self.fetch_raster)(url)
        if len(data)>MAX_IMAGE_BYTES or hashlib.sha256(data).hexdigest()!=meta['image_sha256']:
            raise ValueError('MAP_VERSION_MISMATCH')
        return ((map_version_id,meta['image_sha256']),
                MapRaster(decode_gray_png(data),meta['resolution'],meta['origin_x'],meta['origin_y'],meta['origin_yaw']))

    def fetch_raster(self,url):
        from urllib.request import ProxyHandler,Request,build_opener
        from .reloc_scan import MAX_IMAGE_BYTES
        request=Request(url,headers={'User-Agent': USER_AGENT, 'Authorization':'Bearer '+self.settings.token})
        with build_opener(ProxyHandler({})).open(request,timeout=5) as response:
            return response.read(MAX_IMAGE_BYTES+1)

    def align(self,frame):
        """Server t='map.align' (WS loop): anchor odom to the placed map pose. None or a refusal code."""
        return self.reloc.align(frame,self.live_sample)

    def live_pose(self):
        """Fresh Point-LIO pose for state.pose, else None (read from the WS loop). Map-aligned x/y/yaw with
        floor_id/map_version_id after t='map.align'; otherwise its own odom frame with null ids."""
        sample=self.live_sample
        if sample is None or not 0<=self.now()-sample[0]<=FRESH_SECONDS:
            return None
        return self.reloc.pose(sample)

    def problem(self,code,reason):
        self.phase,self.core.status='UNKNOWN','UNKNOWN'
        self.core.error_code,self.core.reason=code,reason

    def consume_samples(self,samples):
        if not self.session_receiving_ready():
            return
        import numpy as np
        for source in (self.live,self.final):
            history=self.pose_histories[source.source]
            ready_at=self.services.ready_at
            if source.odom_topic in samples:
                received,message=samples[source.odom_topic]
                try:
                    if (not 0<=self.now()-received<=.5 or self.services.status=='STARTING'
                            or ready_at is not None and received<ready_at):
                        raise ValueError('stale_pose')
                    stamp=timestamp(message.header.stamp)
                    position,quaternion,body=source.decode_pose(message)
                    if history and stamp<=history[-1][1]:
                        raise ValueError('non_increasing_stamp')
                    history.append((received,stamp,position,quaternion,body))
                    if self.source.source==source.source and not (source is self.final and self.final_received):
                        self.last_odom=body
                except (ValueError,AttributeError,TypeError,OverflowError):
                    self.dropped(source.odom_topic,'invalid_frame_stamp_pose')
                    self.core.error_code,self.core.reason='SLAM_INPUT_REJECTED','지도 위치 자료의 시각과 좌표 설정을 확인해 주세요.'
            topic=source.cloud_topic
            if (topic not in samples or not self.core.session_id or self.core.status in ('SAVED','CANCELLED')
                    or self.frozen or source is self.live and self.source is self.final
                    or source is self.final or self.save_requested is not None or self.paused):
                continue
            received,message=samples[topic]
            try:
                if received<self.not_before:
                    continue
                if (not source.configured or message.header.frame_id!=source.frame
                        or not 0<=self.now()-received<=self.pointlio.cloud_fresh_seconds):
                    raise ValueError('frame_or_age')
                if self.services.status=='STARTING' or ready_at is not None and received<ready_at:
                    continue
                stamp=timestamp(message.header.stamp)
                if stamp<=self.input_stamps.get(topic,0):
                    raise ValueError('non_increasing_stamp')
                poses=[pose for pose in history if 0<=self.now()-pose[0]<=self.pointlio.cloud_fresh_seconds+FRESH_SECONDS
                       and abs(pose[1]-stamp)<=250000000
                       and (ready_at is None or pose[0]>=ready_at)]
                if not poses:
                    raise ValueError('missing_synchronized_pose')
                pose=min(poses,key=lambda pose:abs(pose[1]-stamp))
                header,payload=source.decode_cloud(message,max_points=self.core.cap)
                result=self.core.add_world(np.frombuffer(payload,dtype='<f4').reshape(-1,3),pose[2],pose[3],
                    stamp=stamp,frame=source.frame)
                self.core.truncated|=header['truncated']
                if self.core.error_code in ('SLAM_INPUT_REJECTED','SLAM_DATA_UNAVAILABLE'):
                    self.core.error_code=self.core.reason=None
                self.input_stamps[topic]=stamp
                self.tiles.changed(self.core.grid)
                self.change_seq+=1
                for key in self.core.added: self.changes[key]=True,self.change_seq
                at=utc()
                self.times.setdefault('first_data_at',at)
                self.times['last_data_at']=at
                LOG.warning('SLAM data source=%s stamp=%d points=%d bytes=%d elapsed_ms=%.3f received_monotonic=%.6f monotonic=%.6f utc=%s',
                    source.source,stamp,header['count'],len(payload),result['elapsed_ms'],received,self.now(),at)
            except (ValueError,AttributeError,TypeError,OverflowError):
                self.dropped(topic,'invalid_frame_stamp_or_pose')
                self.core.error_code,self.core.reason='SLAM_INPUT_REJECTED','지도 점과 위치의 시각·좌표 설정을 확인해 주세요.'

    def dump_step(self):
        if (self.save_requested is None or not self.dump_eligible or self.dump_failed
                or self.final_received or self.rebuild is not None or self.frozen is not None
                or self.core.status in ('SAVED','CANCELLED','FAILED')):
            return
        try:
            if self.dump.ready(stopped=self.services.status=='STOPPED' and not self.services.owned):
                self.rebuild=dict(chunks=iter(self.dump.chunks(self.final)),
                    core=WorldAccumulator(mode='projection',frame=self.final.frame,
                        max_points=500000,cap=512,budget_ms=100,now=self.now),offset=0)
        except (OSError,ValueError,KeyError,TypeError):
            self.dump_failed=True
            self.problem('GLIM_DUMP_UNCONFIRMED','GLIM 저장 파일의 세션과 완료를 확인하지 못했습니다. 받은 범위만 저장합니다.')

    def rebuild_step(self):
        """Read the verified dump offscreen; switch only after the final check."""
        pending = self.rebuild
        if pending is None:
            return
        core=pending['core']
        try:
            try:
                points,pose=next(pending['chunks'])
            except StopIteration:
                points=None
            if points is not None:
                pending['pose']=pose
                pending['offset']+=1
                core.add_world(points,pose[0],pose[1],stamp=pending['offset'],
                    frame=self.final.frame,complete_chunk=True)
                return
            if not core.cells:
                raise ValueError('empty final map')
            pose=pending['pose']
            self.core.cells, self.core.grid = core.cells, core.grid
            self.source=self.final
            self.frame=self.source.frame
            self.core.frame=self.frame
            self.last_odom=pose[2]
            self.core.last_pose, self.core.robot = core.last_pose, core.robot
            self.core.anchor = core.anchor   # 최종 판 점 · 로봇과 같은 원점으로 위치 보고 (world.py anchor)
            self.core.floor_z = core.floor_z
            self.core.last_cloud_stamp = pose[3]
            self.core.truncated = core.truncated
            self.core.error_code=self.core.reason=None
            self.core.version += 1
            self.revision = self.dump.binding['revision']
            self.reset, self.sent_cells = True, set()
            self.tiles = Tiles()
            self.tiles.changed(core.grid)
            self.change_seq += 1
            self.changes = OrderedDict((key,(True,self.change_seq)) for key in core.cells)
            self.final_received = True
            at = utc()
            self.times.setdefault('first_data_at',at)
            self.times['last_data_at'] = at
            self.times['slam_ack_at']=utc()
            LOG.warning('SLAM dump_completed revision=%d truncated=%s monotonic=%.6f utc=%s',
                self.revision,self.core.truncated,self.now(),at)
        except (OSError,ValueError,AttributeError,TypeError,OverflowError,KeyError,StopIteration):
            self.dump_failed=True
            self.dropped(self.final.map_topic,'invalid_full_map')
            self.problem('GLIM_REBUILD_FAILED','GLIM 최종 지도를 읽지 못했습니다. 마지막 실시간 지도를 유지합니다.')
        self.rebuild=None

    def save_timed_out(self):
        timeout=self.dump_timeout if self.dump_eligible else 10
        return self.save_requested is not None and self.now()-self.save_requested>=timeout

    def services_stopped(self):
        return not self.services.owned and not self.services.pending and self.services.status!='STARTING'

    def session_services_ready(self):
        # ready_at survives stop failure for this session's bounded fallback,
        # but an unaccepted/replaced start must never inherit an older graph.
        return (not self.services.control_enabled() or self.services_requested
            and self.services.ready_at is not None and self.services.ready_at>=self.not_before)

    def session_receiving_ready(self):
        # Historical readiness authorizes saving retained data, not new input
        # after owned services stop or disconnect cleanup invalidates the run.
        return (not self.remote_terminal and (not self.services.control_enabled() or self.session_services_ready()
            and not self.services_disconnected and not self.services_fault
            and self.services.receiving_ready()))

    def check_services_health(self):
        if (self.services.control_enabled() and self.session_services_ready()
                and self.save_requested is None and not self.services_disconnected
                and not self.services_fault
                and self.core.session_id and self.core.status not in ('SAVED','CANCELLED','FAILED')):
            if (not self.services.onboard_glim and self.services.status=='STARTED'
                    and (self.services.pointlio_restarted or not self.services.pointlio_active)):
                # Server GLIM: Point-LIO is the live view only. Its crash or restart
                # freezes live accumulation but never ends the raw bag.
                if self.input_wait_since is None:
                    self.input_wait_since=self.now()
                self.problem('POINTLIO_RESTARTING','위치 추정 재시작 중 · 원본 녹화는 계속')
            elif self.services.pointlio_restarted:
                self.services_fault='위치 계산이 다시 시작되어 기준을 확인할 수 없습니다. 받은 자료를 저장하거나 새로 시작해 주세요.'
            elif (self.pointlio.error and self.services.onboard_glim or self.services.status!='STARTED'
                    or not self.services.glim_ready()):
                self.services_fault=self.services_fault or self.pointlio.error or self.services.start_error or (
                    '지도 기록이 꺼졌습니다. 받은 자료를 저장하거나 새로 시작해 주세요.')
            elif not self.services.receiving_ready():
                if self.input_wait_since is None:
                    self.input_wait_since=min(self.now(),self.pointlio.expires_at())
                self.problem('MAPPING_INPUT_WAITING','위치 자료를 기다리는 중')
            elif self.input_wait_since is not None:
                pose=self.pointlio.state[0]
                if (pose is not None and self.core.last_pose is not None
                        and math.dist(pose[2],self.core.last_pose)>MAX_POSITION_JUMP_M):
                    if not self.services.onboard_glim:
                        # Live frame changed; keep the raw bag, keep live accumulation frozen.
                        self.problem('POINTLIO_RESTARTING','위치 기준이 바뀌었습니다 · 원본 녹화는 계속')
                        return
                    self.services_fault='위치 기준이 바뀌었습니다. 받은 자료를 저장하거나 새로 시작해 주세요.'
                else:
                    self.input_wait_since=None
                    self.core.error_code=self.core.reason=None
                    self.phase,self.core.status=('STARTED','RUNNING') if self.core.cells else ('START_REQUESTED','STARTING')
            if (self.services.onboard_glim and self.input_wait_since is not None
                    and self.now()-self.input_wait_since>=POINTLIO_WAIT_SECONDS):
                self.services_fault=self.services_fault or '위치 자료를 30초 동안 받지 못했습니다. 받은 자료를 저장하거나 새로 시작해 주세요.'
        if self.services_fault and self.save_requested is None and self.core.status not in ('SAVED','CANCELLED','FAILED'):
            if self.core.error_code!='MAPPING_SERVICES_UNAVAILABLE':
                self.raw.stop('pointlio_or_glim_unavailable')
                self.services.stop()
            self.problem('MAPPING_SERVICES_UNAVAILABLE',self.services_fault)

    def grid_body(self, *, crop=False, max_cells=None):
        import numpy as np
        grid = self.core.grid
        states = np.where(grid.L < -10, 1, np.where(grid.L > 15, 2, 0)).astype('uint8').reshape(grid.size, grid.size)
        c, r, w, h = 0, 0, grid.size, grid.size
        if crop:
            rows, cols = np.nonzero(states)
            if rows.size:
                c, r = int(cols.min()), int(rows.min())
                w, h = int(cols.max())-c+1, int(rows.max())-r+1
            else:
                w = h = 1
        if max_cells is not None and w * h > max_cells:
            return None
        return dict(revision=self.revision, resolution=.05, frame_id=self.frame,
            origin=[(grid.c0+c)*.05, (grid.r0+r)*.05, 0], floor_z=self.core.floor_z if self.core.floor_z is not None else 0,
            width=w, height=h, cells=states[r:r+h,c:c+w].ravel().tolist())

    def report_body(self):
        self.update_seq += 1
        pending = list(islice(self.changes.items(), 2000))
        added = [key for key, (present, _) in pending if present]
        removed = [key for key, (present, _) in pending if not present]
        self.voxel_seq += 1
        body = dict(t='slam.update', source=self.source.source, session_id=self.core.session_id, floor_id=self.core.floor_id,
            pipeline='point_lio+glim',final_source='glim',
            status=self.core.status, phase=self.phase, command_id=self.command_id, revision=self.revision,
            update_seq=self.update_seq, point_count=len(self.core.cells), elapsed_s=max(0,self.now()-self.core.started),
            times=dict(self.times), odom=self.scan_odom(self.last_odom), sources=self.sources_body(),
            error_code=self.core.error_code,reason=self.core.reason,
            voxels=dict(revision=self.revision, seq=self.voxel_seq, reset=self.reset, resolution=.05,
                        frame_id=self.frame, added=added, removed=removed))
        if self.glim_live.preview is not None and self.now()>=self.next_glim_report:
            body['glim_preview']=self.glim_live.preview
        if self.core.session_id in self.legacy_report_sessions:
            body.pop('sources',None)
            body.pop('glim_preview',None)
        grid = self.grid_body(crop=True,max_cells=4000) if self.core.grid.ready and self.core.status!='FAILED' else None
        if grid is not None:
            body['grid'] = grid
        if self.core.truncated and not self.core.error_code:
            body.update(error_code='MAPPING_PARTIAL', reason='계산 한도 안에서 받은 자료입니다. 최종 지도와 좌표 보정은 실기 확인이 필요합니다.')
        body['tiles'] = [dict(revision=self.revision, tile_seq=t['version'], x=t['tx'], y=t['ty'],
            frame_id=self.frame, floor_z=self.core.floor_z if self.core.floor_z is not None else 0,
            resolution=.05, size=64, cells=t['cells']) for t in (self.tiles.take(self.core.grid) if self.core.status!='FAILED' else [])]
        raw_reason = self.raw.reason(self.core.session_id)
        if raw_reason:
            reason = body.get('reason') or ''
            body['reason'] = (reason[:max(0, 197-len(raw_reason))] + ' · ' + raw_reason).lstrip(' ·')
        return body, added, removed

    def sources_body(self):
        at=self.now()
        with self.lock:
            rates={topic:sum(0<=at-received<1 for received in receipts)
                   for topic,receipts in self.sample_receipts.items()}
        # Service active is unknown when queries are disabled; DDS traffic is
        # independent evidence and must not be presented as an is-active result.
        active=self.services.pointlio_active if self.services.control_enabled() and self.services.pointlio_checked else None
        glim=self.glim_live.snapshot(self.services,
                saving=self.save_requested is not None and self.core.status not in ('SAVED','CANCELLED','FAILED'),
                processed_chunks=self.rebuild['offset'] if self.rebuild is not None else None)
        if self.glim_preview.reason:
            glim['reason']=self.glim_preview.reason
            if glim['stage']=='RECEIVING':
                glim['stage']='UNKNOWN'
        return dict(point_lio=self.pointlio.snapshot(active,rates[self.live.odom_topic],rates[self.live.cloud_topic]),glim=glim)

    def report_progress(self, session, data):
        body=json.loads(data)
        if session in self.legacy_report_sessions:
            body.pop('sources',None)
            body.pop('glim_preview',None)
            data=encode(body)
        try:
            return self.request(session,'progress',data)
        except (TransferError,HTTPError) as error:
            status=error.code if isinstance(error,HTTPError) else error.status
            if status!=422 or not any(key in body for key in ('sources','glim_preview')):
                raise
            # Commit the downgrade only after the retry succeeds. Preserve seq/delta/tiles so
            # only successful retries acknowledge progress and unblock saving.
            LOG.warning('SLAM progress rejected status=422 session=%s; retry without sources/glim_preview',session)
            body.pop('sources',None)
            body.pop('glim_preview',None)
            result=self.request(session,'progress',encode(body))
            self.legacy_report_sessions.add(session)
            return result

    def upload_raw(self, session, folder):
        # Same agent token and server as the bundle upload; the server queues GLIM post-processing.
        from .raw_upload import Client, upload
        return upload(Client(self.base + session + '/raw', self.settings.token), folder,
                      log=lambda line: None)

    def remove_bundle(self, session):
        try:
            (self.folder / (session + '.bundle.json')).unlink(missing_ok=True)
        except OSError:
            self.dropped('bundle', 'cache_cleanup_failed')

    def store_bundle(self, data, session, cancelled):
        if cancelled.is_set():
            return
        self.folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = self.folder / (session + '.bundle.json')
        fd, temporary = tempfile.mkstemp(prefix=session+'.', suffix='.tmp', dir=self.folder)
        try:
            with os.fdopen(fd, 'wb') as target:
                target.write(data)
                target.flush()
                os.fsync(target.fileno())
            os.replace(temporary, path)
        finally:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass
        try:
            if cancelled.is_set():
                return
            response = self.request(session,'bundle',data)
            if (not isinstance(response, dict) or response.get('session_id') != session
                    or response.get('status') not in ('SAVED', 'RECEIVED_ONLY')):
                raise TransferError('MAPPING_SAVE_UNCONFIRMED','지도 묶음 수신 확인이 안 되어 다시 저장해야 합니다.')
            self.remove_bundle(session)
            return response
        finally:
            # Cancel may run before the atomic file replacement or during HTTP.
            if cancelled.is_set():
                self.remove_bundle(session)
            if self.core.session_id==session:
                self.raw.stop('session_ended')
                self.services.stop()

    def finish_remote_report(self,response,session):
        if (session!=self.core.session_id or self.remote_terminal or not isinstance(response,dict)
                or response.get('status') not in ('CANCELLED','SAVED','RECEIVED_ONLY')):
            return
        self.remote_terminal=True
        self.raw.stop('cancelled' if response['status']=='CANCELLED' else 'session_ended')
        self.services.stop()
        self.bundle_cancelled.set()
        self.remove_bundle(session)
        self.core.status='SAVED' if response['status']=='RECEIVED_ONLY' else response['status']
        self.phase='UNKNOWN'
        self.save_requested=self.frozen=self.rebuild=None
        self.save_failed=True
        self.confirmed_report=None

    def step(self):
        if self.stopping.is_set() or not self.local_enabled():
            return
        with self.lock:
            commands, self.commands = self.commands, deque(maxlen=8)
            self.taking = tuple(commands)
            samples, self.pending_samples = self.pending_samples, {}
        try:
            self._step_taken(commands, samples)
        finally:
            with self.lock:
                self.taking = ()

    def _step_taken(self, commands, samples):
        if self.report_future is not None and self.report_future.done():
            try:
                self.finish_remote_report(self.report_future.result(),self.report_changes[3])
            except Exception:
                pass  # A failed request leaves the report pending for retry.
        if self.services.control_enabled():
            self.check_services_health()
        self.pointlio.update(samples)
        self.note_live_pose(samples)
        self.refine_alignment(samples)
        for frame in commands:
            self.handle_command(frame)
        with self.lock:
            self.taking = ()   # 새 세션이 열렸다 (또는 start 를 거절함): 이제 scanning 은 core 로 판정
        self.check_services_health()
        if (self.core.session_id and self.core.status not in ('SAVED','CANCELLED','FAILED')
                and not self.remote_terminal and self.save_requested is None
                and self.services.status=='STARTED' and self.services.glim in self.services.owned
                and not self.services_disconnected and self.services.ready_at is not None):
            self.glim_live.update(samples,max(self.not_before,self.services.ready_at))
            self.glim_preview.poll(self.glim_live,max(self.not_before,self.services.ready_at))
        else:
            # Still drain/monitor the child while idle or saving, but never
            # attach those previews to a session that is not receiving.
            self.glim_preview.poll(self.glim_live,float('inf'))
        if (self.services_disconnected and self.save_requested is None
                and self.core.status not in ('SAVED','CANCELLED','FAILED')):
            self.problem('MAPPING_SERVICES_DISCONNECTED','연결이 끊겨 지도 서비스 정지를 요청했습니다. 받은 자료를 저장하거나 새 세션으로 다시 시작해 주세요.')
        if samples:
            self.consume_samples(samples)
        self.dump_step()
        self.rebuild_step()
        if self.phase=='START_REQUESTED' and self.services.status in ('UNKNOWN','STOPPED'):
            self.problem('MAPPING_SERVICES_FAILED',self.services.start_error or '지도 서비스를 시작하지 못했습니다. 설치 설정을 확인해 주세요.')
        if self.phase=='START_REQUESTED' and self.now()-self.core.started>self.services.start_budget():
            if self.services.status=='STARTED':
                self.problem('SLAM_DATA_UNAVAILABLE','지도 서비스는 시작됐지만 지도 점과 대응 위치를 받지 못했습니다.')
            else:
                self.problem('MAPPING_SERVICES_TIMEOUT','지도 서비스 시작을 확인하지 못했습니다. 설치 설정을 확인해 주세요.')
                self.services.stop()
        if (self.save_requested is None and self.core.cells and self.session_receiving_ready() and self.services.status=='STARTED'
                and self.core.status not in ('SAVED','CANCELLED','FAILED')):
            self.phase,self.core.status='STARTED','RUNNING'
        elif self.save_requested is not None and self.core.status not in ('SAVED','CANCELLED','FAILED'):
            if self.final_received and not self.core.truncated:
                self.phase,self.core.status='SLAM_SAVED','FINALIZING'
            elif self.final_received and self.core.truncated:
                self.problem('MAPPING_PARTIAL','계산 한도로 잘린 최종 지도입니다. 받은 범위만 저장합니다.')
            elif self.save_timed_out() and self.rebuild is None:
                self.dump_failed=True
                reason=('지도 서비스 정지를 확인하지 못했습니다. GLIM 최종 저장은 미확인으로 두고 받은 범위만 저장합니다.'
                    if not self.services_stopped() else 'GLIM 최종 저장 확인이 안 되어 받은 범위만 저장합니다.')
                self.problem('GLIM_FINAL_UNCONFIRMED',reason)
        if self.save_future is not None and self.save_future.done():
            future, self.save_future = self.save_future, None
            try:
                future.result()
                if self.core.session_id == self.save_session and self.core.status != 'CANCELLED' and not self.remote_terminal:
                    self.core.status = 'SAVED'
                    self.services.stop()
                    self.times['saved_at'] = utc()
                    LOG.warning('SLAM saved monotonic=%.6f utc=%s', self.now(), self.times['saved_at'])
            except Exception as error:
                if self.core.session_id == self.save_session and self.core.status != 'CANCELLED' and not self.remote_terminal:
                    self.save_failed = True
                    self.core.fail(error.code,error.reason) if isinstance(error,TransferError) else self.core.fail(
                        'MAPPING_SAVE_FAILED','지도 묶음을 저장하지 못했습니다. 같은 자료로 다시 저장해 주세요.')
                    self.phase='FAILED'
                    self.services.stop()
                    self.dropped('bundle','upload_failed')
        if (self.save_requested is not None and self.save_future is None and not self.save_failed
                and self.session_services_ready()
                and self.rebuild is None
                and self.source.map_topic not in self.pending_samples
                and self.core.status not in ('SAVED','CANCELLED') and self.core.cells
                # Stop confirmation gates verified dump reads, not the bounded
                # UNKNOWN fallback: a broken user bus must not strand the save.
                and (self.final_received or self.save_timed_out())):
            if self.frozen is None:
                body = dict(session_id=self.core.session_id, revision=self.revision, frame_id=self.frame,
                    resolution=.05, voxels=list(self.core.cells), grid=self.grid_body(),
                    source=self.source.source,odom=self.scan_odom(self.last_odom),slam_save=('SLAM_SAVED' if self.final_received
                                and not self.core.truncated else 'UNKNOWN'), times=dict(self.times))
                self.frozen = encode(body)
                if len(self.frozen) > 50 * 1024 * 1024:
                    self.core.status, self.phase, self.save_failed = 'FAILED', 'FAILED', True
                    return
            # Publish every final tile/change before the server owns SAVED and
            # stops accepting live progress; reconnect must see the whole pair.
            if (not self.changes and not self.tiles.pending
                    and self.confirmed_report == (self.core.session_id,self.revision,self.command_id)):
                self.save_session = self.core.session_id
                self.save_future = self.io.submit(self.store_bundle, self.frozen, self.save_session, self.bundle_cancelled)
        if self.report_future is not None and self.report_future.done():
            future, self.report_future = self.report_future, None
            try:
                response=future.result()
                added, removed, revision, session, tiles, changes, command_id = self.report_changes
                self.finish_remote_report(response,session)
                if (not self.remote_terminal and revision == self.revision
                        and session == self.core.session_id and command_id == self.command_id):
                    self.confirmed_report = session,revision,command_id
                    self.sent_cells.update(added)
                    self.sent_cells.difference_update(removed)
                    self.reset = False
                    self.tiles.acknowledge(tiles)
                    for key, version in changes:
                        if self.changes.get(key) == version:
                            self.changes.pop(key)
            except Exception:
                pass  # regenerate from last acknowledged set
        if (self.online and self.core.session_id and self.core.status not in ('SAVED','CANCELLED')
                and not self.remote_terminal
                and self.now()>=self.next_report and self.report_future is None):
            body, added, removed = self.report_body()
            data = encode(body)
            # Keep the oldest tiles; defer later tiles before shrinking changes.
            while len(data) > 65536 and body['tiles']:
                body['tiles'].pop()
                data = encode(body)
            while len(data) > 65536 and (added or removed):
                if len(added) >= len(removed):
                    del added[len(added)//2:]
                else:
                    del removed[len(removed)//2:]
                body['voxels'].update(added=added, removed=removed)
                data = encode(body)
            if len(data) <= 65536:
                tiles = [dict(tx=t['x'], ty=t['y'], version=t['tile_seq']) for t in body['tiles']]
                changes = [(key, self.changes[key]) for key in (*added, *removed)]
                self.report_changes = added, removed, self.revision, self.core.session_id, tiles, changes, self.command_id
                self.report_future = self.io.submit(self.report_progress, self.core.session_id, data)
                if body.get('glim_preview') is not None:
                    self.next_glim_report=self.now()+1
            self.next_report = self.now()+.25

    def cleanup_disconnected(self):
        if (self.disconnected_since is not None
                and self.now()-self.disconnected_since>=DISCONNECT_GRACE_SECONDS
                and not self.services_disconnected):
            self.raw.stop('observation_unavailable')
            self.services_disconnected=True
            self.services.stop()
            with self.lock:
                self.pending_samples.clear()
            for history in self.pose_histories.values():
                history.clear()
            self.rebuild=None

    def connection(self, connected):
        if not connected:
            self.suspend()
            self.cleanup_disconnected()
        else:
            # Check the old deadline before forgetting it, even if no worker
            # tick ran at the deadline itself.
            self.cleanup_disconnected()
            if not self.online:
                self.next_report=float('-inf')
            self.disconnected_since=None
            self.online=True

    def worker(self):
        try:
            while not self.stopping.wait(.02):
                enabled = self.local_enabled()
                self.background.update(enabled and self.scan_recording())
                if not enabled:
                    # 몸 확인 (.20 s 신선도) 이 부하로 한 번 늦은 것만으로 녹화를 끝내지 않는다 (조선대 12/04 17:21:32,
                    # body_check_stale 231 ms 로 760 MB 녹화 STOPPED). LOCAL_DISABLE_GRACE_S 동안 이어서 꺼져 있을 때만 끝낸다.
                    # 그동안 새 표본은 받지 않는다 (step 을 건너뜀). 몸 명령 · 조종 관문과는 무관한 관측 길이다.
                    if self.disabled_since is None:
                        self.disabled_since = self.now()
                    if self.was_enabled and self.now()-self.disabled_since >= LOCAL_DISABLE_GRACE_S:
                        self.stop_observation()
                        self.release_readers()
                        self.was_enabled = False
                    continue
                self.disabled_since = None
                self.cleanup_disconnected()
                if not self.online and not self.local_recording_allowed():
                    continue
                if not self.was_enabled or not self.handles and self.now() >= getattr(self, 'next_acquire', 0):
                    self.acquire()
                    self.next_acquire = self.now()+1
                    self.was_enabled = True
                try:
                    self.step()
                except Exception:
                    self.raw.stop('mapping_failed')
                    self.phase, self.core.status = 'FAILED', 'FAILED'
                    self.core.error_code,self.core.reason='MAPPING_FAILED','지도 계산 구성요소와 입력 자료를 확인해 주세요.'
                    self.save_failed=True
                    self.services.stop()
                    self.dropped('worker', 'mapping_failed')
        finally:
            self.raw.close()
            self.background.close()
            self.release_readers()
            self.services.close()

    async def run(self):
        self.thread = threading.Thread(target=self.worker, name='slam-observe', daemon=True)
        self.thread.start()
        try:
            while True:
                connected = bool(self.enabled() and self.observer.connected and not self.observer.link_lost
                                 and not self.observer.reconnect_required)
                self.connection(connected)
                await asyncio.sleep(.02)
        finally:
            self.close()
            if self.raw.thread is not None:
                # Give SIGINT/rosbag metadata flush a bounded shutdown window;
                # joining in a helper thread leaves the control loop runnable.
                await asyncio.to_thread(self.raw.thread.join, 10)
            self.io.shutdown(wait=False, cancel_futures=True)
