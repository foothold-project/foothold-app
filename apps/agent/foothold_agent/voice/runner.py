"""흐름: 마이크 → 말 끊기 → 깨우기 판정 (로봇 안) → 대답 → 한 마디 → 서버 → 실행 → 대답 · 사건.

마이크를 읽는 스레드 하나가 이 흐름을 돌리고, Hub 를 만지는 일은 Hub 의 이벤트 루프로 넘긴다.
켜기: FOOTHOLD_VOICE_NAME (부를 이름, 쉼표로 여럿) 이 있을 때만 (attach). 없으면 아무것도 하지 않는다.
"""
import asyncio
import hashlib
import logging
import os
import queue
import re
import threading
import time
from collections import deque

from foothold_agent.safety.core import BOOT_LOCK_CAUSES

from .. import cores
from . import GOAL_FAILS, sound
from .actor import Actor
from .relay import Relay, RelayError, origin_from_ws
from .wake import FRAME, RATE as WAKE_RATE, SOUND_ALIKE_EXACT, STOP_FULL_MAX_S, STOP_WORDS, Flow, Segmenter, flat, match, prompt_echo, stop_said, voiced_s

log = logging.getLogger('foothold.voice')
# 잠금 · 정지 관련 대답 소리 (say) 의 글 (voice-replies/make.py 와 같은 글). 메아리 창 (Flow.own_echo) 에 알린다.
# 로봇 말에는 정지 낱말 (정지 · 멈춰 · 스톱 …) 을 넣지 않는다 (12/07 15:18 대안 판 · 팀장 승인 대기): Go2 X 12/07 13:58 ~ 14:02 정지 대답
# 「정지하였습니다」 를 2 ~ 3 초마다 다시 들어 stop_gen 3 → 55 (9-live.log). 시각 창으로 메아리를 거르면 그 경계의 사람 STOP 을 놓친다
# (Codex 0965 막음). 자기 소리에 정지 낱말이 없으면 늦게 닿아도 STOP 이 아니고, 사람 STOP 판정은 기준판 그대로
HEARD_LOG_CHARS = 24  # 깨움 판정 줄에 남기는 받아쓴 글 하나의 길이 상한 (Runner._trace)
HEARD_LOG_TEXTS = 4
SAID = {'stopped': '제자리에 섰습니다.', 'cue-stop': '제자리에 섰습니다.', 'interrupted': '동작을 중단했습니다.',
        'latched': '잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.', 'status_latched': '잠금 중입니다. 앱에서 잠금을 풀어 주세요.',
        'unlatched': '잠금을 풀었습니다.', 'why-latched': '잠금 모드가 활성화되어 있습니다.',
        'unknown': '명령을 이해하지 못했습니다. 다시 말씀해 주세요.'}
REPLY = {'stopped': 'stopped', 'done': 'done', 'unknown': 'unknown', 'unsupported': 'refused',
         'held': 'refused', 'remote_active': 'refused', 'run_active': 'refused', 'latched': 'refused', 'interrupted': 'stopped',
         'refused': 'refused', 'stale': 'refused', 'gate_closed': 'refused',
         'qr_wait': 'refused', 'server_error': 'error',  # qr_wait: 대기만 켬, QR 은 앱 로봇 추가 화면에서 읽기 (reviewer U4 · 6e0fd39c)
         'sent': 'sent', 'no_lease': 'no_lease',  # sent.wav 「네, 화면으로 보냈어요」 · no_lease.wav (없으면 묶음 소리)
         'many_people': 'refused',  # 따라와: 사람이 둘 넘게 보임 (many_people.wav 「여러 사람이 보여…」 가 먼저 · Codex 06:26)
         'not_seen': 'goal-failed', 'no_depth': 'goal-failed',  # go_to (detect-2216): not_seen.wav · no_depth.wav 가 먼저 (say 차례), 없으면 「지금은 갈 수 없습니다」
         # 상태 알려줘: status_<무엇>.wav (없으면 status.wav · 그것도 없으면 묶음 소리). 「했습니다」 로 대신하지 않는다.
         **{'status_' + k: 'status' for k in ('ready', 'latched', 'gate_closed', 'run_active', 'held', 'waiting')}}
# 앱으로 보내는 대답 (go2_direct · voice_reply_output == app): 계약 VoiceReplyCue 의 값.
APP_CUES = ('wake', 'done', 'stopped', 'unknown', 'refused', 'error', 'many_people')
APP_CUE = {'sent': 'done', 'no_lease': 'refused', 'status': 'done'}
# 알림 말 (팀장 11/30 00:26): 이름 → (글, 소리 파일 이름 차례). 파일은 FOOTHOLD_VOICE_REPLIES 폴더의 <이름>.wav (16 kHz mono).
# 앞에서부터 처음 있는 파일을 낸다. 하나도 없으면 소리 없이 기록만 (삑 소리로 대신하지 않음).
# 켜짐 인사는 로봇 상태가 처음 신선해진 뒤 이만큼 기다린다. 본체 부팅 끝을 알리는 읽을 수 있는 신호가 없다
# (12/03 12:12 찬 부팅: 마이크 12:12:44 흐름 · 일어섬 (motion_state 1002 → 100) 은 그 뒤 십여 초, 그 사이 본체 부팅 · 일어섬 소리).
# 그때 낸 인사는 실패 줄 없이 안 들렸다. 일어섬 끝 + 여유로 30 s. 에이전트만 다시 켤 때도 30 s 늦게 인사한다.
READY_BOOT_DELAY_S = 30.0
READY_RETRY_S = 3.0  # 「준비됐습니다」 를 스피커가 거절했을 때 다시 해 보는 간격

CUES = {
    'ready': ('풋홀드, 준비됐습니다', ('ready',)),     # 에이전트가 뜨고 로봇 상태가 처음 신선할 때 한 번 (프로세스마다)
    'policy': ('정책을 켰습니다', ('cue-policy',)),     # policy_running 꺼짐 → 켜짐
    'stop': ('제자리에 섰습니다.', ('cue-stop', 'stopped')),
    'remote': ('리모컨을 사용하여 조종 중입니다.', ('why-remote',)),  # 켜진 뒤 처음 리모컨을 만졌을 때 딱 한 번 (팀장 12/03 21:19 · 12/04 12:05 · 12/05 14:54)  # 사람 STOP (latch_cause user_stop) 으로 새로 잠김. 말로 한 정지는 그 대답만
    'mission': ('임무를 시작합니다', ('cue-mission',)),  # 임무 (runs.active) 시작
    # 음성 목표 이동 실패 (12/05 21:16): 길 없음 · 막힘 · 그 밖. 소리는 make.py 같은 MMS 남자 목소리
    'goal-blocked': ('앞이 막혀 갈 수 없습니다.', ('goal-blocked',)),
    'goal-failed': ('지금은 갈 수 없습니다.', ('goal-failed',)),
    'follow-lost': ('사람을 놓쳐서 제자리에 섰습니다.', ('follow-lost',)),   # 「따라와」 (12/06): 서버가 PERSON_LOST 로 끝냄
    # 주기 알림 (팀장 11/30 22:40): 쉬는 중 · 임무 중에 주기마다. 주기는 마지막으로 실제로 낸 주기 말 (켜질 때 인사 포함) 부터
    'idle': ('풋홀드, 준비됐습니다', ('ready',)),
    'running': ('풋홀드, 임무 중입니다', ('mission-active',)),
    'registered': ('로봇이 풋홀드에 등록되었습니다', ('registered',)),  # 등록 (QR · 코드 페어링) 을 마친 프로세스에서 한 번
    # 일어섬 (팀장 12/03 17:50): 리모컨 L2+A (순정 · 저수준) 또는 앱 일어서기 단추. 켜짐 인사와 같은 소리 (ready.wav).
    # 한 번 일어설 때 한 번: 낸 뒤에는 선 것을 보고 다시 STAND_REARM_S 넘게 엎드려야 다음 일어섬 말 (_stand_track · _stand_cue).
    'stand': ('풋홀드 준비됐습니다', ('ready',)),
    # 걸음 모드 (팀장 12/03 04:23): 명령을 받은 때가 아니라 걸음 칩 (앱 칩과 같은 실측 값) 이 새 모드로 GAIT_SETTLE_S 머문 때.
    # 요청이 거절 · 실패하고 칩이 그대로면 실패 말. 실기 스피커만 (actor.gait_cues: 시뮬 · 데모는 두 칸이 비어 말 없음).
    'gait-classic': ('클래식 모드, 준비 완료했습니다.', ('gait-classic',)),
    'gait-sport': ('스포츠 모드, 준비 완료했습니다.', ('gait-sport',)),
    'gait-start': ('스타트 모드, 준비 완료했습니다.', ('gait-start',)),
    'gait-ame2': ('에이엠이 투 모드, 준비 완료했습니다.', ('gait-ame2',)),
    'gait-failed': ('모드 전환을 실패했습니다. 현재 모드를 유지합니다.', ('gait-failed',)),
    # 상태 알림 말 (팀장 12/03 13:30 「QR · Wi-Fi 등록 등 설계 논의한 멘트도」, voice-list-0732.md 3 절). 실기 설치 길
    # (SessionActor.cues 의 lease · server · battery) 만. 시뮬 · 데모 Hub 는 칸이 없어 말 없음.
    'mission-done': ('임무를 완료했습니다.', ('mission-done',)),        # 임무 끝 (잠김 없이)
    'mission-stopped': ('임무를 중단했습니다.', ('mission-stopped',)),  # 임무 끝 + 정지 잠김
    'unlatched': ('잠금을 풀었습니다.', ('unlatched',)),
    'control-start': ('조종을 시작하겠습니다.', ('control-start',)),    # 앱이 조종권을 쥠
    'control-end': ('조종을 종료하겠습니다.', ('control-end',)),        # 앱 조종권이 풀림
    'server-lost': ('서버 연결이 끊어졌습니다. 다시 연결하겠습니다.', ('server-lost',)),
    'server-ok': ('서버에 연결되었습니다.', ('server-ok',)),            # 끊김을 말한 뒤 다시 붙음
    'battery-low': ('배터리가 부족합니다. 충전이 필요합니다.', ('battery-low',)),
    'battery-critical': ('배터리가 매우 부족합니다. 바로 충전해 주세요.', ('battery-critical',)),
    # 팀장 12/03 19:55: 임무 재개 · 다음 임무 · 복귀 · 스캔 시작 · 마침 (실기 설치 길 칸 run_status · run_step · run_ending · scan).
    'mission-resume': ('임무를 재개하겠습니다.', ('mission-resume',)),          # 멈춘 (PAUSED) 실행이 다시 감
    'mission-next': ('다음 임무를 시작하겠습니다.', ('mission-next',)),        # 웨이포인트 하나를 마치고 다음으로
    'return-start': ('충전 위치로 복귀하겠습니다.', ('return-start',)),        # 끝 자리로 감 (마지막 뒤 · 화면 복귀)
    # 스캔 시작: 에이전트가 Classic 으로 바꾸고 2010 을 본 뒤 지도 길이 start 를 받은 때. 그 Classic 의 걸음 말은 이 말이 대신한다.
    'scan-start': ('클래식 모드, 준비 완료했습니다. 지도 스캔을 시작하세요.', ('scan-start',)),
    'scan-go': ('지도 스캔을 시작하세요.', ('scan-go',)),  # 바로 앞 SCAN_CLASSIC_S 안에 gait-classic 을 이미 말함
    'scan-done': ('지도 스캔을 완료했습니다. 후처리를 통해서 지도를 보정하여 업데이트 하겠습니다.', ('scan-done',)),  # 저장 요청
    # 팀장 12/05 22:00: 저장하며 스캔 전 모드로 되돌릴 때 (scan_back) 는 되돌림 말을 먼저, 이어서 후처리 말.
    # 취소 · 실패로 끝나며 되돌릴 때는 되돌림 말 하나 (끝 말은 지금처럼 없음).
    'scan-done-restore': ('지도 스캔을 완료했습니다. 기존 보행 정책으로 변경하겠습니다. 후처리를 통해서 지도를 보정하여 업데이트 하겠습니다.',
                          ('scan-done-policy', 'scan-post')),
    'scan-restore': ('기존 보행 정책으로 변경하겠습니다.', ('gait-restore',)),
    # Codex 12/06 17:0x 막음 2: 스캔 시작 실패 (위치 맞추기 · 서비스 준비) 는 까닭 한 문장, 되돌릴 모드가 있으면 이어서 되돌림 말
    'scan-fail-move': ('로봇이 움직여 지도 스캔을 시작하지 못했습니다.', ('scan-fail-move',)),
    'scan-fail-data': ('위치 자료를 받지 못해 지도 스캔을 시작하지 못했습니다.', ('scan-fail-data',)),
    'scan-fail-move-restore': ('로봇이 움직여 지도 스캔을 시작하지 못했습니다. 기존 보행 정책으로 변경하겠습니다.', ('scan-fail-move', 'gait-restore')),
    'scan-fail-data-restore': ('위치 자료를 받지 못해 지도 스캔을 시작하지 못했습니다. 기존 보행 정책으로 변경하겠습니다.', ('scan-fail-data', 'gait-restore')),
    # 팀장 12/05 22:04: 서버 후처리가 끝나 지도가 앱에 등록됨 (서버 map.registered 프레임 · 저장 성공만). 실패는 말 없음
    'map-registered': ('지도 보정을 마치고 앱에 등록했습니다.', ('map-registered',)),
}
# 소리 이름을 차례대로 이어 내는 알림 말 (다른 CUES 의 소리 이름 줄은 앞에서부터 있는 것 하나)
JOINED = frozenset({'scan-done-restore', 'scan-fail-move-restore', 'scan-fail-data-restore'})
BATTERY_LOW, BATTERY_CRITICAL, BATTERY_REARM = 20.0, 10.0, 5.0  # %, 다시 알리려면 문턱 + 5 % 위로 올라오거나
# 충전 시작 (팀장 12/03 19:55 「충전 시작 뒤 다시 내려가면 다시」): Go2 X 는 충전 중 표시가 없어 (켠 채 충전 안 됨 · 배터리 교체)
# 마지막 알림 뒤 가장 낮았던 값보다 이만큼 오르면 충전으로 보고 다시 연다. 1 % 흔들림으로는 열리지 않게 2 %.
BATTERY_CHARGE_RISE = 2.0
# 스캔 시작 말과 걸음 말 (gait-classic) 은 이 안에서 하나만 (8 초 겹침, STAND_GAP_S 와 같은 값)
SCAN_CLASSIC_S = 8.0
CUE_GAP_S = 10.0  # 같은 알림 말은 이만큼 안에 다시 내지 않는다 (정책 깜빡임)
# 걸음 모드 말 묶기: 칩이 이만큼 그대로여야 말한다. 잇따라 바꾸면 마지막에 머문 모드 하나만, 실패 뒤 곧 성공하면 성공 말만.
GAIT_SETTLE_S = 0.5  # 팀장 12/03 15:54: 1.5 → 0.5 초
# 일어섬 한 번 = 말 한 번 (Codex 18:27 반려: 5 초 틈은 늦게 선 같은 일어섬을 두 번, 빠른 두 일어섬을 한 번 냈다).
# 말을 내면 잠그고, 그 뒤 '위' 를 본 다음 '아래' 가 STAND_REARM_S 머물러야 다시 연다. 서지 못하고 (취소 · 거절) STAND_WAIT_UP_S
# 가 지나면 '아래' 머묾만으로 연다. 그리고 어느 길이든 마지막 ready 소리 (켜짐 인사 · 일어섬) 뒤 STAND_GAP_S 안에는 다시 말하지 않는다 (조정 19:21).
# 잇단 '아래' 표본만 센다: 표본 없음 · 사이 단계 (None) 가 끼면 처음부터 (Codex 19:06: 표본 없는 2 초가 두 0.1 s 아래 사이에 들어가 열림).
STAND_REARM_S = 0.4  # 1001 <-> 1002 흔들림 (0.1 s) 의 네 배 · 실측 0.6 s 아래 뒤 일어섬도 셈 (Codex 19:06: 1.0 s 면 빠짐)
STAND_WAIT_UP_S = 20.0
STAND_GAP_S = 8.0
READY_SOUND = ('ready', 'stand', 'idle')  # 같은 음원 (ready.wav): 켜짐 인사 · 일어섬 · 쉬는 중 주기 안내는 8 초 제한 하나 (조정 19:26)
STAND_HANDOVER_S = 20.0  # 실행기가 순정으로 넘긴 뒤 (go2_direct.gait.DEADLINE_S 와 같음) 순정이 다시 세우는 것은 일어섬 말이 아님
TICK_S = 0.2  # 알림 실이 로봇 상태를 보는 간격 (마이크 조각이 없을 때의 CUE_TICK 과 같음)
_UNSEEN = object()
# 앱 동작 단추 일곱 (팀장 12/03 04:28): 로봇이 받아 시작한 때 한 마디, 못 하면 못 함 말 하나 (act-no) + 까닭 한 마디.
# 글귀는 팀장 12/03 07:25 (동작 끝은 펌웨어가 알려 주지 않아 받아 시작한 같은 자리). 못 함 말은 동작마다 따로 하지 않고 하나.
# 동작 · 자세 이름 → 시작 말. 소리 파일은 act-<이름>.wav · 못 함은 act-no.wav.
# 일어서기 (stand) 시작 말은 팀장 12/03 17:50 「앱 해당 단추도 준비됐습니다」: 리모컨 일어섬과 같은 'stand' 알림 말로 낸다 (_act_track).
ACT = {'sit': '앉아서 대기하겠습니다.', 'stand': CUES['stand'][0], 'lie': '엎드려 잠시 대기하겠습니다.',
       'stretch': '(하품) 잠시 몸을 풀고 다시 준비하겠습니다.', 'shake': '만나서 반갑습니다.',
       'heart': '사랑합니다. 제 하트를 받아주세요.', 'greet': '놀라지 마세요. 반가움의 표현이에요.'}
# 동작 말 소리 차례 (있는 파일만 잇는다). 기지개: 하품 (act-stretch, 팀장 판단 전 후보) 뒤 멘트 (팀장 12/03 12:42 「잠시 몸을 풀고
# 다시 준비하겠습니다.」). 하품을 빼려면 Jetson 의 act-stretch.wav 만 지운다.
ACT_PARTS = {'stretch': ('act-stretch', 'act-stretch-say')}
ACT_NO = '지금은 동작을 할 수 없습니다.'
ACT_OF = {'Sit': 'sit', 'StandUp': 'stand', 'RiseSit': 'stand', 'stand_up': 'stand', 'StandDown': 'lie', 'stand_down': 'lie',
          'Stretch': 'stretch', 'Hello': 'shake', 'Heart': 'heart', 'Greet': 'greet'}
# 받아 시작함 (동작 끝 확인은 펌웨어가 알려 주지 않음): 동작은 순정 SDK 접수 · 실행기가 그 키로 상태를 바꿈 (일감을 줄에 넣은
# RUNNING STARTED 는 아직 아님). 자세는 자세 일감 시작 (SDK 접수를 따로 적지 않음) · 실행기 키 · 앉음에서 RiseSit 접수.
ACT_STARTED = {'action_result': {'SDK_ACCEPTED', 'RUNNER_STARTED'},
               'posture_result': {'STARTED', 'SDK_ACCEPTED', 'RUNNER_STARTED'}}
# 회신이 3104 로 늦은 몸짓 (go2_direct.actions 늦은 길) 의 시작: RUNNING BODY_MOVED. 그 요청의 몸짓 일감에만 붙는다 (보낸 뒤 CONFIRM_S 안 ·
# 보내기 전 값에서 몸짓 상태값으로 바뀜). 12/09 18:10 실기 Sports: 악수 · 하트 회신이 늘 3104 라 시작 말이 없었다 (voice-act-1815).
# 몸 코드는 따로 읽지 않는다: 요청 번호마다 결과가 처음 시작 코드로 보일 때 한 번 (Codex 18:26 · 읽는 순서 경쟁 없음).
ACT_MOVED = {'action_result': {'BODY_MOVED'}, 'posture_result': set()}
# 까닭 한 마디 (why-<이름>.wav). 동작 · 자세 · 걷기 거절 코드 → 이름. 표에 없는 것은 'robot'.
WHY = {'held': '현재 조종권이 없습니다. 조종권 요청을 진행하세요.', 'moving': '현재 움직이는 중입니다.',
       'remote': '리모컨을 사용하여 조종 중입니다.', 'busy': '다른 동작을 수행하고 있습니다.',
       'posture': '지금 자세에서는 할 수 없습니다.', 'latched': '잠금 모드가 활성화되어 있습니다.',
       'mode': '현재 모드에서는 진행할 수 없습니다.', 'robot': '로봇이 수신할 수 없습니다.'}
WHY_OF = {**dict.fromkeys(('NOT_AUTHORIZED', 'AUTHORITY_LOST', 'LEASE_CHANGED', 'DISCONNECTED'), 'held'),
          **dict.fromkeys(('MOVING', 'STALE_STATE'), 'moving'), 'REMOTE_ACTIVE': 'remote',
          **dict.fromkeys(('BUSY', 'DUPLICATE', 'SDK_BUSY'), 'busy'),
          **dict.fromkeys(('STANDING_REQUIRED', 'POSTURE_CHANGED', 'WRONG_POSTURE', 'RUNNER_IGNORED_PHASE', 'RUNNER_IGNORED_NOT_STOPPED'), 'posture'),
          **dict.fromkeys(('LATCHED', 'RUNNER_IGNORED_STOPPED'), 'latched'),
          **dict.fromkeys(('START_ACTIVE', 'LOWLEVEL_UNSUPPORTED', 'FACTORY_UNSUPPORTED', 'UNSUPPORTED', 'RUNNER_NOT_CONNECTED',
                           'MODE_READ_ONLY'), 'mode'),
          'RUNNER_IGNORED_REMOTE': 'remote', 'RUNNER_IGNORED_BUSY': 'busy'}
# 알아들음 말을 내는 명령 (ack-<명령>.wav → ack.wav). 정지는 정지 길이 바로 대답, 상태는 그 답이 곧 대답.
# 자세 명령: 알아들음 말은 서버 · 실행 결과를 안 뒤에 (거절이면 거절 까닭 하나만 · 12/07 16:53 실기 「네 알겠습니다. 잠금 중입니다」)
POSTURE = frozenset({'sit', 'stand', 'lie_down'})
ACK = ('forward', 'back', 'left', 'right', 'turn_left', 'turn_right', 'turn_around', 'resume', 'return', 'sit', 'stand',
       'lie_down')
GOAL_BLOCKED = {'NO_PATH', 'BLOCKED', 'HIPAN_STALL', 'HIPAN_OBS'}  # 「앞이 막혀 갈 수 없습니다」, 그 밖의 실패는 goal-failed
# 일어서기 · 엎드리기 못 함 말: 몸이 이미 그 쪽 (_stand_track 의 'up' · 'down') 이면 내지 않는다. 결과가 거절 · 시간 초과라도
# 몸이 원한 자세면 사용자에게는 된 것 (12/06 19:51 실기: 엎드림 성공 · 일어섬 성공에도 act-lie-no · act-stand-no).
# 몸이 따라오는지 이만큼 본 뒤에 말한다.
POSE_TARGET = {'act-stand-no': 'up', 'act-lie-no': 'down'}
POSE_NO_WAIT_S = 2.5
# 몸 동작 (악수 · 하트 · 인사 · 기지개) 의 시간 초과 (SDK 3104 · 0.1 초 시한) 는 거절이 아닐 수 있다: 바쁜 Jetson 에서 회신만 늦고
# 몸은 동작한다 (12/07 21:03 ~ 21:05 실기: 악수 · 하트 · 인사 모두 몸은 함 · 「로봇이 수신할 수 없습니다」 세 번).
# POSE_NO_WAIT_S 동안 순정 동작 코드 (go2_direct.gait 머리 표 1006 · 1008 · 1013) 가 보이면 못 함 말을 내지 않는다.
GESTURE = frozenset({'shake', 'heart', 'greet', 'stretch'})
ACTING_CODES = frozenset({1006, 1008, 1013})
# Whisper 를 따로 실에 넘긴 뒤 마이크 실이 기다리는 최대 시간: 그 안에 끝나면 차례 그대로, 넘으면 마이크는 다음 말로 (Codex 15:47)
WHISPER_WAIT_S = 0.05
# 표 깨움 뒤 Whisper 정지 확인은 이보다 긴 말에만 (s · Segmenter 가 끊은 말 길이). 19:05 잼: 「헤이 풋홀드」 만 말한 말은 A24 녹음 ·
# MMS · Melo × 깨끗함 · 본체 잡음 × 위상 20 에서 최대 1.14 s (별칭 「헤이 포톨트」 1.20 s), 「헤이 풋홀드 멈춰」 는 최소 1.29 s
ALIKE_STOP_MIN_S = 1.25
ACT_QUIET = {'STOPPED', 'MOVED_UNFINISHED'}  # 정지로 끊김: 「정지했습니다」 가 말한다 · 몸짓 시한 닫기: 성공도 실패도 말하지 않음
ACT_GAP_S = 3.0  # 같은 동작 말을 이만큼 안에 다시 내지 않는다 (같은 단추 잇따라 누름)
# 같은 단추의 같은 까닭 거절 (못 함 말 + 같은 까닭) 은 이만큼 안에 다시 말하지 않는다 (팀장 12/06 19:57 · 12/08 13:52 실기
# act-greet-no · act-heart-no · act-sit-no 잇따름 · demo-fix-1405). 까닭이 바뀌면 바로 말한다.
ACT_NO_REPEAT_S = 10.0
# 주기 알림 설정: 서버 로봇 설정 (voice.settings 프레임 · Session.voice_settings). 없거나 틀리면 이 값.
PERIODIC_DEFAULT = {'periodic_enabled': True, 'periodic_min': 60, 'quiet_hours': None}
PERIODIC_MIN_RANGE = (5, 720)
QUIET_RE = re.compile(r'([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-3]):([0-5][0-9])')


# 동작 · 자세 요청이 스스로 거는 정지 묶음 (core.stop 'action requested' · 'posture requested'). 사람 잠금이 아니라 그 풀림은
# 「정지 잠금을 해제했습니다」 · 「조종을 시작하겠습니다」 가 아니다 (12/06 19:50 실기: 동작 하나마다 두 말이 한 번씩, 7 분에 12 번).
INTERNAL_HOLD = frozenset({'action_requested', 'posture_requested'})


def _held(cue):
    """사람 · 시스템 잠금으로 잠겨 있음 (동작 앞 정지 묶음은 빼고)."""
    return bool(cue['latch']) and cue.get('cause') not in INTERNAL_HOLD

# 조종권이 다른 사람 · 화면으로 넘어간 까닭 (서버 leases.begin): 조종은 이어지므로 「조종을 종료하겠습니다」 를 말하지 않는다
LEASE_HANDOFF = frozenset({'lease_transfer', 'same_user_handover', 'admin_takeover', 'lease_take', 'run_takeover'})


def quiet_span(spec):
    """'HH:MM-HH:MM' (로봇 쪽 지역 시각, 자정을 넘을 수 있음) → (시작 분, 끝 분). 틀리거나 시작 = 끝이면 None."""
    m = QUIET_RE.fullmatch(spec) if isinstance(spec, str) else None
    if m is None:
        return None
    start, end = int(m[1]) * 60 + int(m[2]), int(m[3]) * 60 + int(m[4])
    return None if start == end else (start, end)


def in_quiet_hours(spec, minute):
    span = quiet_span(spec)
    if span is None:
        return False
    start, end = span
    return start <= minute < end if start < end else (minute >= start or minute < end)


def periodic_settings(raw):
    """서버 값 → 쓸 값. 칸마다 형식 · 범위를 보고, 틀린 칸은 기본값."""
    raw = raw if isinstance(raw, dict) else {}
    out = dict(PERIODIC_DEFAULT)
    if type(raw.get('periodic_enabled')) is bool:
        out['periodic_enabled'] = raw['periodic_enabled']
    period = raw.get('periodic_min')
    if type(period) is int and PERIODIC_MIN_RANGE[0] <= period <= PERIODIC_MIN_RANGE[1]:
        out['periodic_min'] = period
    if quiet_span(raw.get('quiet_hours')) is not None:
        out['quiet_hours'] = raw['quiet_hours']
    return out


def local_minute():
    t = time.localtime()
    return t.tm_hour * 60 + t.tm_min


# 받아쓰기 창 (Mel 프레임 · 10 ms). faster-whisper 는 한 마디를 늘 30 초 (3000) 로 채워 인코더에 넣어, 1 초 말도 30 초 몫을 계산한다
# (Go2 X 12/03 「헤이 풋홀드」 받아쓰기 13.4 ~ 16.2 s · 코어 하나 nice +10, owner-0124/wake-1203/REPORT.md).
# 판정은 기본 30 초 창 그대로 (정지가 속도보다 먼저). 짧은 창 A/B (ai-lx01 small int8 스레드 1, Codex WAV 21 + DDS 반례 6 + A24 10 을
# 기본 · DDS 분절 · Runner 와 같은 normalize, wake-1203/REPORT-FIX.md):
# - 말 구간 창 (말 + 0 · 1 · 3 s): 되풀이 · 안내 글 되읽기 · 「멈춰」 를 「만」 으로 적어 정지 넷 놓침, 되풀이 온도 재시도로 「헤이 풋홀드」 가 더 느림
# - 20 초 창: 정지 셋 놓침. doubtful 이면 30 초로 다시 받아쓰면 정지 놓침 0 이나 헛깨움 녹음 (false-ack) 둘에서 깨움이 됨
# 그래서 20 초 창은 FOOTHOLD_VOICE_DECIDE_FRAMES=2000 으로만 켠다 (팀장 판단 · 기본 끔).
DECIDE_FRAMES = 3000
NEAR = 0.5   # 이 점수 넘게 「헤이 <이름>」 비슷하면 (깨움 문턱 아래) 30 초 창으로 다시
WAKE_MAX_TOKENS = 64   # 6 초 말에 넉넉함. 창이 짧아 같은 말을 되풀이할 때 끝없이 이어 쓰지 않게 (온도 재시도는 그대로)


WINDOW = [3000]   # 지금 창. Local 이 run_lock 안에서 decide_frames 로 바꾸고 끝나면 3000 으로 되돌린다


def doubtful(text, names, threshold=0.75):
    """짧은 창 글을 믿지 않을 때 (30 초 창으로 다시): 되풀이 · 안내 글 되읽기 · 정지 낱말이 있는데 정지로 안 봄 · 빈 글 ·
    깨움 문턱 아래 이름 비슷함 · 이름 뒤 한 글자."""
    f = flat(text)
    if prompt_echo(text) or re.search(r'(.{2,})\1', f):
        return True
    if stop_said(text, names, threshold):
        return False
    if any(w in f for w in STOP_WORDS):
        return True   # 정지가 속도보다 먼저 (Codex DDS 반례: 짧은 창이 이름을 틀려 정지가 무시로)
    hit = match(text, names, threshold, greeting=True)
    if hit is None:
        return not f or match(text, names, NEAR, greeting=True) is not None   # 빈 글 (DDS 반례 「헤이 풋홀드, 멈춰」 → '')
    return 0 < len(flat(hit[1])) < 2   # 이름 뒤 한 글자 (「헤이 풋홀드먼」 = 「멈춰」 를 잘라 적음)


def short_window():
    """faster-whisper 의 인코더 채우기 (pad_or_trim, 3000 고정) 를 WINDOW 까지로. 이 프로세스의 받아쓰기는 Local 하나뿐이다.
    모르는 판 (함수가 없음) · 이미 감쌈이면 그대로 둔다 (그때는 30 초 창)."""
    import faster_whisper.transcribe as fwt
    from faster_whisper.audio import pad_or_trim
    if getattr(fwt, 'pad_or_trim', None) is not pad_or_trim:
        log.warning('voice short window off: unknown faster-whisper')
        return False

    def pad(array, length=3000, *, axis=-1):
        return pad_or_trim(array, min(length, WINDOW[0]), axis=axis)
    fwt.pad_or_trim = pad
    return True


# 말 도중 이만큼 조용하면 빠른 받아쓰기로 깨움을 미리 본다 (말 끊김 quiet_s 0.45 s 를 기다리지 않음 · 팀장 12/07 03:34 「1 초 안」).
# 「헤이, 풋홀드」 사이 쉼보다 길게 (쉼에서 미리 보면 「헤이」 만 들려 깨움 아님 → 끝까지 들음, 놓치지는 않음).
PEEK_S = 0.21
# 말 도중 정지 확인 (_roll_stop): 1 s 넘은 말은 0.5 s 마다 끝 2 s 를 빠른 받아쓰기로 본다
ROLL_MIN_S, ROLL_S, ROLL_WINDOW_S = 1.0, 0.5, 2.0
TAIL_STOP_S = 1.2   # 창 안 말의 끝만 따로 받아쓰는 길이 (_tail_stop)
ROLL_KEEP_S = 0.4   # 메아리로 버린 조각 뒤 남기는 끝 (그 끝에 걸친 사람 말 첫 소리)
FRAME_S = FRAME / WAKE_RATE
# 메아리 STOP 거르기 (팀장 실기 12/07 21:07:57 「정 지배하기.」 · 21:11:17 「정지근, 시행하겠습니다.」: 로봇 자기 안내 말을
# 마이크가 정지로 받아써 잠금. 팀장 규칙 「에이전트가 스스로 거는 STOP 없음」 · 조정 21:30). 로봇이 말하는 동안 또는 말이 끝난 뒤
# ECHO_GUARD_S 안에 **녹음된** 소리 (판정 시각이 아니라 녹음 시각: 받아쓰기가 10 초 밀려도 맞게) 는 받아쓴 글이 정지 낱말로
# **끝날** 때만 정지 (뒤에는 해 · 요 · 주세요 · 다시 정지 낱말 · 문장 부호만, stop_ends). 「…완료했습니다 멈춰」 · 「제발 지금 즉시 멈춰」
# 는 정지, 「정 지배하기」 · 「정지근, 시행하겠습니다」 는 아님 (Codex VERIFY-2101). 창 밖은 지금처럼 (r3).
# 재생 구간은 Speaker 실이 재생 시작 · 끝에 직접 적는다 (마이크 실이 앞 받아쓰기에 막혀도 구간이 남게 · Codex VERIFY-2101).
ECHO_GUARD_S = 3.0
STOP_TAIL = ('주세요', '해', '요')  # 정지 낱말 뒤에 붙어도 되는 부탁 끝말
SPOKE_KEEP = 32  # 기억하는 재생 구간 수


def stop_ends(text):
    """받아쓴 글이 정지 낱말 (wake.STOP_ANY) 로 끝나는가. 문장 부호 · 띄어쓰기는 빼고, 끝의 해 · 요 · 주세요 는 떼고 본다."""
    from .wake import STOP_ANY
    f = re.sub(r'[^0-9a-z가-힣]', '', (text or '').lower())
    while f:
        if any(f.endswith(word) for word in STOP_ANY):
            return True
        tail = next((t for t in STOP_TAIL if f.endswith(t)), None)
        if tail is None:
            return False
        f = f[:-len(tail)]
    return False


STT_NICE = '0'   # 받아쓰기 실 기본 nice (FOOTHOLD_VOICE_STT_NICE). +5 는 앱 STOP 이득이 흔들림 크기뿐이고 깨움을 1~2 s 늦춰 0 (go2x-sense-1203 REPORT-FIX 6 · 7 절)


class SttThread:
    """받아쓰기 전용 실 (팀장 19:3x · REPORT.md 3-1: 바쁜 코어 1 · nice +10 에서 돌 수 있을 때 61 % 만 CPU 를 받았다).
    attach 가 (nice 0 인) Hub 루프 실에서 만든다: 마이크 실 (nice +10) 에서 생긴 실은 nice 를 낮출 수 없다 (RLIMIT_NICE).
    모델 · ctranslate2 일꾼도 이 실 안에서 생겨 같은 코어를 물려받는다."""

    def __init__(self, cpus=None, nice=None):
        self.q = queue.Queue()
        threading.Thread(target=self._run, args=(cpus, nice), name='fh-voice-stt', daemon=True).start()

    def _run(self, cpus, nice):
        pin(cpus, nice)
        while True:
            fn, box, done = self.q.get()
            try:
                box['v'] = fn()
            except BaseException as error:  # 부른 실에서 다시 낸다
                box['e'] = error
            done.set()

    def call(self, fn):
        box, done = {}, threading.Event()
        self.q.put((fn, box, done))
        done.wait()
        if 'e' in box:
            raise box['e']
        return box['v']


class Local:
    """로봇 안 받아쓰기 (깨우기 판정용, faster-whisper CPU int8). 모델은 내려받지 않는다."""

    def __init__(self, model_dir, names, threads=2, thread=None, decide_frames=DECIDE_FRAMES):
        import importlib.util
        if importlib.util.find_spec('faster_whisper') is None:
            raise ImportError('faster_whisper')
        if not os.path.isfile(os.path.join(model_dir, 'model.bin')):
            raise FileNotFoundError('voice wake model missing')
        # 모델은 처음 받아쓸 때 올린다 (thread 가 있으면 그 실 안에서: 코어 · nice 를 묶은 실에서 ctranslate2 일꾼이 생기게).
        self.model_dir, self.threads, self.model, self.names = model_dir, threads, None, list(names)
        self.thread = thread
        self.decide_frames = max(1000, min(3000, int(decide_frames)))
        self.lock = threading.Lock()
        self.run_lock = threading.Lock()   # 창 (WINDOW) 을 바꿔 받아쓰는 동안 다른 받아쓰기가 끼지 않게
        # 정지 · 이동 낱말을 미리 알려 준다: 없으면 small 모델이 「멈춰」 를 「멍쳐」, 「정지」 를 「정신」 으로 적었음 (A24 녹음, Codex P1)
        self.prompt = '헤이 ' + names[0] + ', 멈춰, 정지, 전진, 앞으로 가, 뒤로 가.'

    def __call__(self, pcm):
        if self.thread is not None:
            return self.thread.call(lambda: self._call(pcm))
        return self._call(pcm)

    def load(self):
        """모델만 미리 올린다 (받아쓰기 없음 · 켤 때 fh-voice-warm 실이 부름). 첫 Whisper 판독의 로딩 몫을 첫 말에서 뺀다
        (18:07 잡음 혼합 첫 회 2.17 s · 다음 회 중앙값 1.41 s, WAKE-LATENCY.md). thread 가 있으면 그 실 안에서 (코어 · nice 묶음)."""
        if self.thread is not None:
            return self.thread.call(self._load)
        return self._load()

    def _load(self):
        with self.lock:
            if self.model is None:
                from faster_whisper import WhisperModel
                self.short = short_window()
                self.model = WhisperModel(self.model_dir, device='cpu', compute_type='int8', cpu_threads=self.threads)

    def _call(self, pcm):
        import numpy as np
        self._load()
        samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768
        with self.run_lock:
            WINDOW[0] = self.decide_frames if self.short else 3000
            try:
                text = self._transcribe(samples)
                if WINDOW[0] < 3000 and doubtful(text, self.names):
                    WINDOW[0] = 3000
                    text = self._transcribe(samples)
                return text
            finally:
                WINDOW[0] = 3000

    def _transcribe(self, samples):
        # 시각 토큰 없이 (깨움 · 명령 판정은 글만 본다), 짧은 창에서 되풀이가 길어지지 않게 토큰 상한
        segments, _ = self.model.transcribe(samples, language='ko', beam_size=1, initial_prompt=self.prompt,
                                            condition_on_previous_text=False, vad_filter=False,
                                            without_timestamps=True, max_new_tokens=WAKE_MAX_TOKENS)
        return ''.join(s.text for s in segments if s.no_speech_prob < 0.6).strip()


WHISPER_MODEL = '/home/jay/data/models/faster-whisper-small'
SENSE_VOICE_MODEL = '/home/jay/data/models/sherpa/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
# SenseVoice 는 「풋홀드」 를 「프톨드 · 푸톨드 · 풋톨드」 로 적는다 (12/05 bench: TTS 12 · 예전 녹음 18). 깨움 이름에 이 꼴을 더한다.
# 프톨린: 사람 녹음 A24 「헤이 풋홀드」 7 번 모두 「데이프톨린!」 (12/06 sense-rec · 12/07 03:4x bench, 깨움 아닌 말 13 개에서 헛깨움 0)
# 깨움 판정에만 쓰는 별칭 (포톨트) 은 wake.WAKE_ALIASES (정지 · 서버 이름에는 넣지 않음 · Codex 3ede 막음 3)
SENSE_ALIASES = {'풋홀드': ('프톨드', '푸톨드', '풋톨드', '프톨린')}


# SenseVoice 가 짧은 명령을 다르게 적는 꼴 (사람 녹음 A24 · 12/06 sense-rec · 12/07 bench): 말 전체가 이 꼴 (+ 끝말 세 자까지) 일 때만 고친다.
# 정지 쪽 (멍쳐 · 정시) 은 고치면 정지가 늘어나는 쪽이고, 아으로 는 깨운 창 안 명령으로만 쓰인다.
SENSE_FIXES = (('멍쳐', '멈춰'), ('멍춰', '멈춰'), ('정시', '정지'), ('아으로', '앞으로'))


def sense_fix(text):
    from .wake import flat
    f = flat(text)
    for wrong, right in SENSE_FIXES:
        if f.startswith(wrong) and len(f) - len(wrong) <= 3:
            return right + f[len(wrong):]
    return text


CUT_KEEP_S = 0.3  # 앞을 잘라도 이만큼은 남아야 자른다 (짧은 말을 통째로 버리지 않게)


def cut_front(pcm, seconds):
    """소리 (s16le) 앞 seconds 초를 뗀 것. 남는 것이 CUT_KEEP_S 보다 짧으면 그대로 (handle 의 서버 다시 받아쓰기)."""
    n = int(max(0.0, seconds) * WAKE_RATE) * 2
    return pcm[n:] if n and len(pcm) - n >= int(CUT_KEEP_S * WAKE_RATE) * 2 else pcm


def sense_names(names):
    out = list(names)
    for name in names:
        out += [a for a in SENSE_ALIASES.get(name, ()) if a not in out]
    return out


class SenseVoice:
    """로봇 안 빠른 받아쓰기 (12/05 팀장 19:46 「더 좋은 기술」): SenseVoice-Small int8 (sherpa-onnx · CPU · 모델은 내려받지 않음).
    같은 코어에서 Whisper small 의 30 배 넘게 빠르고 (3 초 말 0.12 ~ 0.24 s, 이 PC 한 코어) 숫자를 아라비아 숫자로 적는다.
    빠르므로 이 글을 서버에 함께 보내 서버가 다시 받아쓰지 않게 한다 (trusted)."""
    trusted = True
    fast_only = True   # Whisper 없이 이것 하나로 들을 때 (wake.Flow 의 FAST_ONLY_WAKE 규칙)

    def __init__(self, model_dir, threads=1, thread=None):
        import importlib.util
        if importlib.util.find_spec('sherpa_onnx') is None:
            raise ImportError('sherpa_onnx')
        if not os.path.isfile(os.path.join(model_dir, 'model.int8.onnx')):
            raise FileNotFoundError('sense voice model missing')
        self.model_dir, self.threads, self.thread, self.model = model_dir, threads, thread, None
        self.lock = threading.Lock()

    def __call__(self, pcm):
        if self.thread is not None:
            return self.thread.call(lambda: self._call(pcm))
        return self._call(pcm)

    def _call(self, pcm):
        import numpy as np
        with self.lock:
            if self.model is None:
                import sherpa_onnx
                d = self.model_dir
                self.model = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                    model=os.path.join(d, 'model.int8.onnx'), tokens=os.path.join(d, 'tokens.txt'),
                    num_threads=self.threads, language='ko', use_itn=True)
            stream = self.model.create_stream()
            stream.accept_waveform(16000, np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768)
            self.model.decode_stream(stream)
            return sense_fix(stream.result.text.strip())

    def again(self, pcm):
        """같은 말을 시작 위치만 SHIFTS_MS 만큼 미뤄 다시 받아쓴 글들 (한 번에 묶어 계산). 빠른 글로 판정이 안 설 때만 (Flow).
        SenseVoice 는 10 ms 프레임 6 개를 묶어 (60 ms) 보므로, 말이 조각 경계 어디서 시작했는지에 따라 같은 「헤이 풋홀드」 를
        「에이프플」 로 적는 일이 있다 (12/07 격리 17 번 중 6 번 · 위상 40 가지 재현 10 %). 앞에 20 · 40 ms 조용함을 붙이면
        묶음 위치가 바뀌어 맞게 적는다 (재현: 사람 녹음 640 번 모두 깨움 · 깨움 말 없는 녹음 400 번 헛깨움 0)."""
        if self.thread is not None:
            return self.thread.call(lambda: self._again(pcm))
        return self._again(pcm)

    def _again(self, pcm):
        import numpy as np
        if self.model is None:
            self._call(b'\0\0' * 1600)   # 모델 올리기 (보통은 켤 때 이미 올라 있음)
        samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768
        with self.lock:
            streams = []
            for ms in SHIFTS_MS:
                stream = self.model.create_stream()
                stream.accept_waveform(16000, np.concatenate([np.zeros(16 * ms, dtype=np.float32), samples]))
                streams.append(stream)
            self.model.decode_streams(streams)
            return [sense_fix(stream.result.text.strip()) for stream in streams]


# SenseVoice 다시 받아쓰기의 앞 조용함 (ms). 60 ms 묶음의 다른 두 위치 (SenseVoice.again).
SHIFTS_MS = (20, 40)


# SenseVoice int8 모델 sha256 (installer/jetson-wheels.lock.json 과 같음). 켤 때 대조해 다르면 Whisper 만 쓴다.
SENSE_MODEL_SHA256 = 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'


def sense_model_ok(model_dir):
    """모델 파일 sha256 이 묶음 lock 과 같은가 (켤 때 한 번 · 데우기 실에서)."""
    import hashlib
    digest = hashlib.sha256()
    try:
        with open(os.path.join(model_dir, 'model.int8.onnx'), 'rb') as f:
            while block := f.read(1 << 20):
                digest.update(block)
    except OSError:
        return False
    return digest.hexdigest() == SENSE_MODEL_SHA256


class Dual:
    """빠른 받아쓰기 (SenseVoice) 먼저, 판정이 안 서면 정확한 받아쓰기 (Whisper · 예전 길) 로 한 번 더 (Flow.step · stop_heard).
    깨움 · 정지는 빠른 글로 서면 바로 (팀장 12/07 03:34 「1 초 안」), 빠른 글이 틀린 말은 예전처럼 Whisper 가 잡는다.
    빠른 글은 서버에 함께 보내고 (trusted), 서버가 명령을 못 고르면 Runner.handle 이 소리로 한 번 더 묻는다.
    빠른 받아쓰기가 한 번이라도 실패하거나 (sherpa · 모델) off() 되면 그 뒤로는 Whisper 만 (기록 한 줄)."""

    def __init__(self, fast, full):
        self.fast, self.full = fast, full

    @property
    def trusted(self):
        return self.fast is not None

    def off(self, why):
        if self.fast is not None:
            self.fast = None
            log.error('voice stt sensevoice off (%s): whisper only', why)

    def __call__(self, pcm):
        fast = self.fast
        if fast is not None:
            try:
                return fast(pcm)
            except Exception as error:
                self.off(type(error).__name__)
        return self.full(pcm)

    def quick(self, pcm):
        """빠른 받아쓰기만. 꺼졌거나 실패하면 빈 글 (Whisper 로 넘기지 않음: 정지 판정이 Whisper 줄 뒤에 서지 않게 ·
        Codex 12/08 15:15 막음 2. 그때 정지는 Runner._late_stop 의 Whisper 가 늦게 잡는다)."""
        fast = self.fast
        if fast is None:
            return ''
        try:
            return fast(pcm)
        except Exception as error:
            self.off(type(error).__name__)
            return ''

    def again(self, pcm):
        """빠른 받아쓰기 다시 (SenseVoice.again). 빠른 것이 꺼졌으면 빈 목록 (그때는 __call__ 이 이미 Whisper)."""
        again = getattr(self.fast, 'again', None)
        if again is None:
            return []
        try:
            return again(pcm)
        except Exception as error:
            self.off(type(error).__name__)
            return []


def pin(cpus=None, nice=None):
    """이 스레드 (와 여기서 생기는 스레드) 를 코어 · nice 에 묶는다 (JETSON-CORES-1129: 음성 모델은 코어 1 · nice +10).
    리눅스만 · 실패해도 음성은 그대로 돈다."""
    tid = threading.get_native_id()
    try:
        if cpus:
            os.sched_setaffinity(tid, {int(c) for c in str(cpus).split(',') if c.strip()})
        if nice:
            os.setpriority(os.PRIO_PROCESS, tid, int(nice))
    except (AttributeError, OSError, ValueError) as error:
        log.warning('voice pin failed: %s', type(error).__name__)


def stt_cpus(env):
    """받아쓰기 실 코어. 기본은 cores.STT (에이전트 I/O 0-1). FOOTHOLD_VOICE_STT_CPUS 가 실시간 코어 (cores.REALTIME: C++ 제어 4 ·
    감지 5-7 · 깊이 5 · 6 · Point-LIO 2-3) 와 겹치면 쓰지 않고 기본으로 (12/08 Go2 X: Jetson 덧붙임 설정 5,6 에서 받아쓰기가
    실시간 일과 코어를 다퉈 깨움 대답 3 초 · stt 42 s). 빈 값은 예전처럼 묶지 않음."""
    value = env.get('FOOTHOLD_VOICE_STT_CPUS')
    default = cores.cpu_list(cores.STT)
    if value is None:
        return default
    try:
        wanted = {int(c) for c in str(value).split(',') if c.strip()}
    except ValueError:
        log.warning('voice stt cpus %r unreadable: using %s', value, default)
        return default
    clash = sorted(name for name, cpus in cores.REALTIME.items() if wanted & cpus)
    if clash:
        log.warning('voice stt cpus %s overlap real-time %s: using %s', value, ','.join(clash), default)
        return default
    return value


class Speaker:
    """본체 스피커 전용 실 (팀장 12/03 12:45 「음성 때문에 동작이 늦어질 이유가 없다」 · Codex 12:39 반려 1).
    put 은 줄에 넣고 곧 돌아온다: 마이크 · 정지 · 명령 실은 소리가 끝나기를 기다리지 않는다 (Hub.play 는 소리 길이 + 0.8 s 막음).
    한 번에 한 소리, 넣은 차례대로. 끝나면 end(worker) 와 done(ok) 를 부른다 (이 실에서)."""

    def __init__(self, play, end, interrupt=None, now=time.monotonic, play_once=None):
        self.play, self.end, self.interrupt, self.now = play, end, interrupt, now
        self.play_once = play_once or play   # 몸짓 말 (once): 스피커가 3104 · 실패여도 다시 하지 않는 길 (없으면 보통 길)
        self.once_retry = play_once is not None   # once 가 함수면 play_once(pcm, once) 로 그 값이 참인 동안만 다시
        self.q = queue.Queue()
        self.lock = threading.Lock()
        self.spans = []  # 끝난 재생 구간 (시작, 끝) · 이 실이 직접 적는다 (메아리 STOP 거르기 · Codex VERIFY-2101)
        self.started = None  # 지금 내는 소리의 시작 (쉬면 None)
        self.pending = 0  # 줄에 있거나 내는 중인 소리 수 (꺼내고 내기 시작하기 전 틈에도 바쁨으로 보이게)
        self.playing = None  # 지금 내는 소리: None (쉼) · True (사람 STOP, urgent 말이 끊지 않음) · False (그 밖)
        self.playing_worker = False  # 지금 내는 소리가 명령 대답 (worker) 인가
        threading.Thread(target=self._run, name='fh-voice-say', daemon=True).start()

    def played_spans(self):
        """끝난 재생 구간과 지금 내는 소리 (끝 = inf)."""
        with self.lock:
            return list(self.spans) + ([(self.started, float('inf'))] if self.started is not None else [])

    def put(self, pcm, worker, done, urgent=False, keep=False, start=None, once=False, notice=None):
        """once: 몸짓 말 (act-*) · 한 번만, 3104 · 실패여도 다시 내지 않는다.
        notice: 모드 · 상태 안내 이름 (control-start 등). 버리지 않고 반드시 한 번은 낸다 (팀장 12/09 23:16). 대신 줄에 같은 안내나
        뒤집히는 안내 (NOTICE_GROUP 같은 묶음) 가 있으면 앞 것을 지우고 최신 것만, 3104 는 그 자리에서 다시 하지 않고 줄 뒤로 (스피커가
        빌 때 다시 · NOTICE_TRIES 번까지) 돌려 뒤 말을 밀지 않는다."""
        self._put(pcm, worker, done, urgent, keep, start, once, notice)

    def _drop_notices(self, notice):
        """줄에서 같은 묶음 (같은 안내 · 뒤집는 안내) 의 앞 안내를 지운다. 지운 것은 done(False)."""
        group = NOTICE_GROUP.get(notice, notice)
        with self.q.mutex:
            gone = [item for item in self.q.queue
                    if item is not None and item[6] is not None and NOTICE_GROUP.get(item[6], item[6]) == group]
            for item in gone:
                self.q.queue.remove(item)
        for item in gone:
            log.warning('voice cue %s merged into %s', item[6], notice)
            with self.lock:
                self.pending -= 1
            if item[2] is not None:
                item[2](False)

    def _put(self, pcm, worker, done, urgent, keep, start, once, notice, tries=0):
        """urgent (동작 시작 말 · 앱 STOP): 줄에 선 말을 버리고, 지금 내는 소리의 끝 기다림을 끊어 곧바로 낸다.
        keep (사람 STOP 말): 뒤에 온 urgent 말이 버리거나 끊지 못한다. STOP 은 그 앞에 그대로 남는다 (Codex 18:27 반려 STOP 우선순위).
        끊기는 줄에 넣는 것과 같은 잠금 안에서, 그때 내던 (이 말보다 앞선) 소리에만 건다. 실이 이 말을 꺼내 내기 시작하려면 같은 잠금을
        거쳐야 하므로 끊기가 새 말 자신 (특히 STOP) 에 닿지 않는다 (Codex 19:06 P1: 쉬던 실이 새 STOP 을 집은 뒤 그 STOP 이 끊김)."""
        if urgent:
            # 몸짓 말 · 일어섬 (urgent) 은 줄 선 안내 · 명령 대답을 지우지 않는다 · 사람 STOP 은 지금처럼 다 지움
            self.clear(notices=keep, workers=keep)
        if notice is not None:
            self._drop_notices(notice)
        with self.lock:
            self.pending += 1
            self.q.put((pcm, worker, done, keep, start, once, notice, tries))
            # 지금 나오는 명령 대답 (「네, 알겠습니다」) 은 사람 STOP 만 끊는다 (12/09 23:49 실기: 일어섬 안내가 「네 알겠」 에서 자름)
            if urgent and self.playing is False and (keep or not self.playing_worker) and self.interrupt is not None:
                try:
                    self.interrupt()
                except Exception as error:
                    log.warning('voice interrupt failed: %s', type(error).__name__)

    def busy(self):
        return self.pending > 0

    def clear(self, notices=True, workers=True):
        """아직 내지 않은 소리를 버린다 (정지: 그 전에 줄 선 말이 정지 뒤에 나오지 않게). 버린 것은 done(False).
        keep 표시 (사람 STOP) 는 버리지 않고 차례 그대로 되돌려 놓는다."""
        kept, closed = [], False
        while True:
            try:
                item = self.q.get_nowait()
            except queue.Empty:
                break
            if item is None:  # 닫기 표시는 되돌려 놓는다
                closed = True
                break
            if item[3] or (not notices and item[6] is not None) or (not workers and item[1]):
                kept.append(item)
                continue
            with self.lock:
                self.pending -= 1
            if item[2] is not None:
                item[2](False)
        for item in kept:
            self.q.put(item)
        if closed:
            self.q.put(None)

    def drop_worker(self):
        """아직 내지 않은 명령 스레드 소리 (알아들음 · 대답, worker) 만 버린다. 버린 것은 done(False)."""
        kept = []
        while True:
            try:
                item = self.q.get_nowait()
            except queue.Empty:
                break
            if item is not None and item[1]:
                with self.lock:
                    self.pending -= 1
                if item[2] is not None:
                    item[2](False)
                continue
            kept.append(item)
        for item in kept:
            self.q.put(item)

    def close(self):
        self.q.put(None)

    def _run(self):
        while True:
            item = self.q.get()
            if item is None:
                return
            pcm, worker, done, keep, start, once, notice, tries = item
            with self.lock:
                self.playing = keep
                self.playing_worker = worker
            ok = True
            try:
                if start is not None:  # 꺼내 내기 시작하는 순간 (메아리 창은 여기서 잰다)
                    start()
                with self.lock:
                    self.started = self.now()
                if callable(once) and self.once_retry:
                    self.play_once(pcm, once)
                else:
                    (self.play_once if once or notice is not None else self.play)(pcm)
            except Exception as error:  # 스피커가 안 돼도 명령 흐름은 이어 간다
                ok = False
                log.warning('voice reply failed: %s %s', type(error).__name__, str(error)[:80])
            finally:
                with self.lock:
                    self.playing = None  # 다 낸 소리에는 더 끊기를 걸지 않는다
                    if self.started is not None:
                        self.spans = (self.spans + [(self.started, self.now())])[-SPOKE_KEEP:]
                        self.started = None
                self.end(worker, ok)
            if not ok and notice is not None and tries + 1 < NOTICE_TRIES:
                # 안내는 버리지 않는다: 줄 뒤로 돌려 스피커가 빌 때 다시 (그 사이 새 같은 · 뒤집는 안내가 오면 그것이 이긴다)
                with self.lock:
                    self.pending -= 1
                with self.q.mutex:
                    newer = any(i is not None and i[6] is not None
                                and NOTICE_GROUP.get(i[6], i[6]) == NOTICE_GROUP.get(notice, notice) for i in self.q.queue)
                if not newer:
                    log.warning('voice cue %s again later (try %d)', notice, tries + 2)
                    self._put(pcm, worker, done, False, keep, None, False, notice, tries + 1)
                elif done is not None:
                    done(False)
                continue
            if done is not None:
                try:
                    done(ok)
                except Exception:
                    log.exception('voice reply callback failed')
            with self.lock:
                self.pending -= 1


# 말 먼저 → 동작 (악수 · 하트 · 팀장 12/09 21:52 · go2_direct.actions SAY_FIRST): 말이 시작된 뒤 이만큼 더 지나면 끝난 것으로 본다
# (소리 길이 + 본체 늦음 · go2_dds.Hub.MARGIN_S 실측 최대 435 ms). 스피커 실의 끝 알림 (done) 이 먼저 오면 그것으로.
AHEAD_PAD_S = 0.45
# 몸짓 말이 3104 (앞 안내가 아직 나옴) 면 동작을 보내기 전 · 맡긴 뒤 이 시간 안에서만 다시 (go2_direct.actions SAY_START_S 와 같음)
SAY_RETRY_S = 3.0
# 먼저 말을 맡긴 뒤 이만큼 동안 본체 스피커는 3104 (바쁨) 를 다시 하지 않고 그 소리를 버린다 (몸짓 동안 audiohub 가 바쁨 ·
# 12/09 23:0x 실기: 재시도로 「하아암 · 다시 시작…」 이 한참 뒤에 나옴). 몸짓 1006 → 1013 → 100 을 덮는 길이 (실측 아님).
AHEAD_QUIET_S = 10.0
# 모드 · 상태 안내 (done 없는 보통 알림): 3104 · 실패면 줄 뒤로 돌려 이 횟수까지 낸다 (버리지 않음 · 팀장 12/09 23:16)
NOTICE_TRIES = 3
POSE_CUES = frozenset({'act-sit', 'act-lie', 'act-stand'})   # 자세 시작 말: 몸짓 말과 달리 버리지 않는다
# 서로 뒤집는 안내 묶음: 줄에 앞 것이 남아 있으면 지우고 최신 것만 (같은 이름도 하나로)
NOTICE_GROUP = {'ready': 'ready', 'stand': 'ready', 'idle': 'ready', 'control-start': 'control', 'control-end': 'control', 'server-lost': 'server', 'server-ok': 'server',
                'gait-classic': 'gait', 'gait-sport': 'gait', 'gait-start': 'gait', 'gait-ame2': 'gait', 'gait-failed': 'gait'}


class Ahead:
    """말 하나의 시작 · 끝 (알림 실 · 스피커 실이 적고 go2_direct.actions 가 sink 실에서 읽는다)."""

    def __init__(self, now):
        self.now, self.began, self.length, self.finished = now, None, 0.0, False
        self.at, self.sent = now(), False   # 맡긴 때 · 동작을 보냈음 (go2_direct.actions 가 기다림을 끝낼 때 참)

    def may_retry(self):
        """동작을 보내기 전 · 맡긴 뒤 SAY_RETRY_S 안이면 3104 말을 다시 해도 된다 (동작 뒤 다시 내면 두 번 나옴)."""
        return not self.sent and not self.finished and self.now() - self.at < SAY_RETRY_S

    def started(self):
        return self.began is not None

    def done(self):
        return self.finished or self.began is not None and self.now() - self.began >= self.length + AHEAD_PAD_S

    def lead(self):
        """말이 실제로 나기 시작한 뒤 지난 초 · 아직이면 None."""
        return None if self.began is None else self.now() - self.began


class Runner:
    def __init__(self, io, flow, relay, actor, loop, *, replies=None, now=time.monotonic, timeout_s=20.0,
                 local_minute=local_minute, ready_delay_s=0.0, speaker_thread=False, app_reply=None, wake_default=True):
        self.io, self.flow, self.relay, self.actor, self.loop = io, flow, relay, actor, loop
        flow.backlog = self._backlog_s   # 밀렸을 때만 긴 말의 시작 위치 바꾼 받아쓰기를 건너뜀 (wake.STOP_AGAIN_BACKLOG_S)
        # 깨움 듣기 (서버 voice.wake · 팀장 12/07 13:07): 서버가 아직 안 알렸을 때의 값. attach (실기) 도 True: 깨움 기능이 없는 서버 (8830 7f6f58dca) 에서도 「헤이 풋홀드」 가 되게 (12/07 16:31). 서버가 enabled=false 를 보내면 꺼짐
        self.wake_default = wake_default
        self.cmd_wake_key = None  # 지금 명령 스레드의 말을 받아쓰기 전 _wake_key (handle 이 봄)
        self.wake_key = None  # 마지막으로 본 (깨움 듣기, 바뀐 횟수). 바뀌면 깨운 창을 닫고 그 전 말의 결과는 버린다 (Codex 12/07 f53d 막음 2)
        self.replies = replies or sound.Replies()
        self.app_reply = app_reply
        self.now, self.timeout_s = now, timeout_s
        # 본체 DDS 마이크는 소음 큰 쪽 기준. 빠른 받아쓰기가 있으면 말 도중 PEEK_S 조용함에 깨움을 미리 본다 (팀장 12/07 03:34)
        self.peek = bool(getattr(flow.local, 'trusted', False))
        self.segmenter = Segmenter(**getattr(io, 'segmenter_opts', {}), peek_s=PEEK_S if self.peek else None)
        self.acking = False  # 깨움 대답 「네, 말씀하세요」 를 내는 중 (그동안 끝난 말도 명령으로 듣는다)
        self.ack_echo_until = 0.0
        self.mute_until = 0.0
        self.closed = False
        self.worker = None  # 서버 · 움직임 스레드 (한 번에 하나)
        self.ack_s = self.cmd_ack_s = 0.0  # 마지막 깨움 대답 「네, 말씀하세요」 길이 (s · handle 이 서버 다시 받아쓰기 때 앞을 자름)
        self.reopen_until = None  # 「다시 말씀해 주세요」 뒤 다시 연 창의 끝 (_reopen · 그 창 안 말은 대답 직후여도 명령으로)
        self.voice_lease = False  # 지금 조종권은 음성 명령이 도는 동안 생긴 것 (서버 음성 주인 · control-end 말 없음)
        self.busy_until = 0.0  # 명령 스레드가 대답을 낸 뒤 잠깐 (그 소리 · 그 사이 말은 정지만 본다)
        self.cur_mark = None  # 지금 듣고 있는 말의 조종권 · 정지 세대 (조각마다 본다)
        self.seg_busy = False  # 지금 말이 명령 스레드가 도는 동안 시작됨 (정지만 받음)
        self.roll_at = 0  # 말 도중 정지 확인을 마지막으로 본 프레임 수 (_roll_stop)
        self.stop_tail = False  # 세대가 말 도중에 바뀜: 다음에 끝나는 말 (그 꼬리) 은 정지만
        self.full_job = None  # 표 밖 말의 Whisper 판정 (_start_full)
        self.stop_gen = 0     # 정지 세대 (_stop_now 마다 하나)
        self.late = []  # 정지 덤 (Whisper 늦은 확인) 실들 · _late_stop
        self.stop_only_backlog = 0  # 아직 안 나온 경계 표시 수. 0 이 될 때까지 (마지막 경계까지) 쌓인 소리는 정지만 (Codex 7 · 8 차 P1)
        self.echo_until = 0.0  # 마이크 스레드 대답 직후: 그 메아리는 정지만 보고 깨운 창은 쓰지 않음 (Codex 8 차 P2)
        self.log = []  # (할 일, 결과) 시험 · 기록용. 글은 깨운 뒤 것만.
        self.cue_prev = None  # 알림 말: 앞 조각에서 본 로봇 상태 (Actor.cues)
        self.ready_next = 0.0  # 인사를 스피커가 안 받았으면 이 시각 뒤 다시 (READY_RETRY_S · 22:35 실기)
        self.play_failed = False  # 마지막 say 가 스피커 오류였나
        self.ready_said = False  # 「풋홀드, 준비됐습니다」 는 이 Runner (= 에이전트 프로세스) 에서 한 번만
        self.remote_said = False  # 「리모컨을 사용하여 조종 중입니다」 도 이 프로세스 (= 켜진 뒤) 에서 한 번만 (팀장 12/05 14:54)
        self.cue_at = {}
        self.cue_log = []  # 낸 알림 말 이름 (시험 · 기록용, 파일이 없어 소리를 못 낸 것도)
        self.local_minute = local_minute
        self.periodic_at = None  # 마지막으로 낸 주기 말 (켜질 때 인사 포함) 시각. 스피커가 거절한 것은 세지 않음
        self.periodic_next = 0.0  # 스피커가 거절했으면 이 시각 뒤 다시
        self.registered_pending = False  # 「로봇이 풋홀드에 등록되었습니다」 를 낼 차례 (registered())
        self.registered_next = 0.0
        self.missing = set()  # 파일이 없다고 이미 적은 알림 말 (한 번만 적음)
        self.gait_mode = None  # 마지막으로 머문 걸음 모드 (처음 머문 값은 말 없이 기준으로만)
        self.gait_cand, self.gait_since = None, 0.0  # 지금 칩 값과 그 값이 된 시각
        self.gait_res = _UNSEEN  # 마지막으로 본 걷기 요청 결과 (처음 본 것은 기준, 앞 프로세스 · 앞 연결 결과를 다시 말하지 않음)
        self.gait_fail_at = None  # 아직 말하지 않은 거절 · 실패를 본 시각
        self.act_seen = {'action_result': _UNSEEN, 'posture_result': _UNSEEN}  # 마지막으로 본 동작 · 자세 결과
        self.ready_seen_at = None  # 로봇 상태가 처음 신선해진 때
        self.ready_delay_s = ready_delay_s
        self.ready_waiting = False  # 켜짐 인사가 본체 스피커를 기다림 (기록 한 줄만)
        self.act_no_at = float('-inf')  # 마지막 못 함 결과를 본 때 (자세 못 함 말 기다림)
        self.act_next = None  # 낼 동작 말 (이름, 글, 소리 이름들). 여럿이 잇따르면 마지막 하나만
        self.act_no_last = None  # 마지막으로 말한 못 함 말 (이름, 소리 이름들) · ACT_NO_REPEAT_S
        self.spoke = []  # 끝난 재생 구간 (시작, 끝) · 메아리 STOP 거르기
        self.speak_from = None  # 지금 재생이 시작된 때 (재생 중이 아니면 None)
        self.heard_end = None  # 방금 끝난 말 조각의 녹음 끝 시각 (now - 마이크 줄에 쌓인 소리)
        self.act_timeout = False  # act_next 가 몸 동작의 시간 초과 못 함 (몸을 보고 낸다)
        self.acting_req = None  # 마지막 동작 시작 (순정 동작 코드 밖 -> 안) 때 마지막으로 본 사용자 동작 요청 (번호, 동작)
        self.motion_last = None  # 마지막으로 본 순정 motion_state (바뀜만 셈)
        self.act_last = None     # 마지막으로 본 사용자 동작 결과의 (요청 번호, 동작)
        self.ahead_q = deque()  # say_first 가 맡긴 말 (행동, Ahead) · 알림 실 (tick) 이 낸다
        self.ahead_playing = None  # 스피커 실이 지금 내는 먼저 말 (본체 소리 손님의 시작 알림을 받을 것)
        self.act_spoken = deque(maxlen=16)  # 시작 말을 정한 (슬롯, 요청 번호): 한 요청에 한 번 · 그 뒤 같은 요청의 실패는 조용히
        self.act_timeout_req = None  # 시간 초과로 끝난 몸 동작 요청의 (요청 번호, 동작)
        self.ready_inflight = self.registered_inflight = self.periodic_inflight = False  # 줄에 넣고 아직 끝나지 않음
        self.stop_retry_at = None  # 사람 STOP 말을 스피커가 거절함: 이때부터 잠긴 동안 다시 (Codex 15:28 반려 1)
        self.server_lost_said = False
        self.battery_said = set()
        self.battery_min = None  # 마지막 배터리 알림 뒤 가장 낮았던 % (충전 시작을 가름)
        self.battery_peak = None  # 충전 중 가장 높았던 % (충전 중이 아니면 None)
        self.scan_started_at = None  # 마지막 스캔 시작 말 때 (그 Classic 걸음 말은 내지 않음)
        self.scan_prep_at = None  # 스캔 준비 (wait · prep) 가 시작된 때 · 시작 말을 내면 지움
        # 실기 (attach): 소리는 따로 실. 시험의 기본은 같은 실 (소리 차례를 바로 본다).
        self.speaker = Speaker(io.play, self._played, getattr(io, 'interrupt', None), now=lambda: self.now(),
                                                play_once=getattr(io, 'play_once', None)) if speaker_thread else None
        # 알림 말은 받아쓰기를 기다리지 않는다 (Go2 X 12/03 14:45: 로봇 안 받아쓰기 13.4 s 동안 마이크 실이 막혀 Sport 말이
        # 나오지 않다가 다음 Classic 때 밀려 나옴). feed 와 tick 은 이 잠금으로 번갈아 돌고, 받아쓰기 동안만 잠금을 푼다.
        self.lock = threading.RLock()  # _wake_done 이 정지 (잠금 쥔 마이크 실) 의 줄 비움에서 다시 잠근다
        if speaker_thread:
            threading.Thread(target=self._tick_loop, name='fh-voice-cue', daemon=True).start()
        self.act_start = None  # 낼 동작 시작 말 (이름, 글, 소리 이름들). 동작과 같은 순간에 줄 앞으로 (urgent)
        self.ready_at = None  # 켜짐 인사를 낸 시각. 그 전에 나타난 걸음 모드만 말 없이 기준으로 삼는다 (_gait_track)
        self.sitting = False  # 마지막 표본이 앉음 (엎드리기 못 함 말은 앉은 채면 냄)
        self.stand_up_at = float('-inf')  # 마지막으로 'down' → 'up' 을 본 때 (일어선 직후 걸음 말 없음 · _gait_due)
        self.stand_side = None  # 마지막으로 본 자세 쪽 'down' · 'up' (Gait.stand_side, 사이 단계는 앞 값을 둠)
        self.stand_quiet_until = float('-inf')  # 실행기 순정 넘김 뒤 이때까지는 다시 섬을 일어섬 말로 치지 않음
        self.stand_start = False  # 낼 일어섬 말 (리모컨 L2+A · 앱 일어서기 단추)
        self.stand_app = False  # 그 말이 앱 일어서기 결과에서 옴 (_stand_cue app)
        self.stand_req = None  # 일어섬 말을 낸 마지막 앱 요청 번호
        self.stand_armed = False  # 다음 일어섬 말을 낼 수 있음 ('아래' 가 STAND_REARM_S 머묾)
        self.stand_down_at = None  # 지금 '아래' 가 시작된 때 (아니면 None)
        self.stand_cued_at = None  # 마지막 일어섬 말 때
        self.stand_up_seen = True  # 마지막 일어섬 말 뒤 '위' 를 봄 (말이 없었으면 True)

    def registered(self):
        """등록 (QR · 코드 페어링) 을 이 프로세스에서 막 마침: 로봇 상태가 신선해지면 한 번 알린다 (조용한 시간에도)."""
        self.registered_pending = True

    def _to_app(self, name):
        """대답을 앱으로 (go2_direct · 설정 voice_reply_output == app). 앱이 받으면 True (본체 스피커로 내지 않음).
        앱 cue 는 계약 VoiceReplyCue 값만: 그 밖의 소리 이름은 가까운 뜻으로 (알아들음 ack 는 본체로)."""
        cue = APP_CUE.get(name, name)
        if self.app_reply is None or cue not in APP_CUES:
            return False
        try:
            return bool(self.app_reply(cue))
        except Exception as error:
            log.warning('voice app reply failed: %s', type(error).__name__)
            return False

    def say(self, *names, worker=False, chime=True, done=None):
        app_cue = next((name for name in names if APP_CUE.get(name, name) in APP_CUES), None)
        if app_cue is not None and self._to_app(app_cue):
            self._played(worker, True)
            if done is not None:
                done(True)
            return True
        pcm = self.replies.pcm(*names, chime=chime)
        folder = getattr(self.replies, 'folder', None)
        name = next((n for n in names if folder and os.path.exists(f'{folder}/{n}.wav')), None)
        start, done = self._echo(SAID.get(name), pcm, done)
        if pcm is None and done is not None:
            done(False)
        return self._play(pcm, worker, done=done, start=start)

    def _echo(self, text, pcm, done):
        """낼 말의 글을 Flow 에 알린다 (그 메아리는 글이 같거나 · 정지 낱말 말이면 비슷할 때 버림 · Flow.own_echo).
        스피커 실이면 창은 꺼내 낼 때부터 (robot_playing). (start, done) 을 돌려준다."""
        said = getattr(self.flow, 'robot_said', None)
        if not (pcm and text and said is not None):
            return None, done
        entry = said(text, voiced_s(pcm), queued=self.speaker is not None)
        if self.speaker is None or entry is None:
            return None, done
        after = done

        def finished(ok):
            if not ok:
                self.flow.robot_dropped(entry)
            if after is not None:
                after(ok)
        return (lambda: self.flow.robot_playing(entry)), finished

    def _play(self, pcm, worker=False, done=None, urgent=False, keep=False, start=None, once=False, notice=None):
        """소리 하나. 없으면 False. 따로 실이면 줄에 넣고 곧 True (끝 처리 _played · done 은 그 실에서)."""
        if pcm is None:
            return False
        if self.speaker is not None:
            if once or notice is not None:
                self.speaker.put(pcm, worker, done, urgent, keep, start, once=once, notice=notice)
            else:
                self.speaker.put(pcm, worker, done, urgent, keep, start)
            return True
        ok = True
        began = self.now()
        try:
            self.io.play(pcm)
        except Exception as error:  # 스피커가 안 돼도 명령 흐름은 이어 간다
            ok = False
            log.warning('voice reply failed: %s %s', type(error).__name__, str(error)[:80])
        self.spoke = (self.spoke + [(began, self.now())])[-SPOKE_KEEP:]  # 같은 실 재생 구간 (메아리 거르기)
        self._played(worker, ok)
        if done is not None:
            done(ok)
        return True

    def _speaking(self):
        return self.speaker is not None and self.speaker.busy()

    def _note_speaking(self):
        """재생 구간을 적는다 (조각 · 알림 틱마다). 녹음 시각 기준 메아리 판정 (_echo_stop) 이 쓴다."""
        t = self.now()
        if self._speaking():
            if self.speak_from is None:
                self.speak_from = t
        elif self.speak_from is not None:
            self.spoke = (self.spoke + [(self.speak_from, t)])[-SPOKE_KEEP:]
            self.speak_from = None

    def _backlog_s(self):
        """마이크 줄에 남은 소리 (초, io.backlog_s, 없거나 못 읽으면 0)."""
        backlog = getattr(self.io, 'backlog_s', None)
        try:
            return max(0.0, float(backlog())) if callable(backlog) else 0.0
        except Exception:
            return 0.0

    def _recorded_end(self):
        """지금 받은 조각의 녹음 끝 시각: 지금 - 마이크 줄에 남은 소리 (io.backlog_s, 없으면 0)."""
        return self.now() - self._backlog_s()

    def _guarded(self, seconds):
        """녹음 구간 [끝 - seconds, 끝] 이 재생 구간 (+ ECHO_GUARD_S) 과 겹치는가."""
        end = self.heard_end if self.heard_end is not None else self._recorded_end()
        start = end - max(0.0, seconds)
        spans = list(self.spoke) + ([(self.speak_from, float('inf'))] if self.speak_from is not None else [])
        if self.speaker is not None:
            spans += self.speaker.played_spans()
        return any(start <= b + ECHO_GUARD_S and end >= a for a, b in spans)

    def _tail_stop(self, utterance):
        """로봇 말 동안 · 뒤 창에 녹음된 말이 정지로 판정되지 않았을 때, 말 끝 TAIL_STOP_S 만 따로 받아써 정지 낱말로 끝나면 그 글.
        안내 말끝에 겹친 사람 「정지」 는 안내 글 전체를 받아쓰면 묻힌다 (Codex VERIFY-2101-R2 막음 1 · 기존 시험 caltail stop2).
        창 밖 · 짧은 말은 보지 않는다 (받아쓰기 한 번 더는 창 안의 긴 말에만)."""
        seconds = len(utterance) / 2 / WAKE_RATE
        if seconds < TAIL_STOP_S + 0.3 or not self._guarded(seconds):
            return None
        tail = utterance[-int(TAIL_STOP_S * WAKE_RATE) * 2:]
        if not self.flow.trusted() and self.flow.whisper() is not None:
            # 빠른 받아쓰기 없음: 꼬리는 Whisper 로 따로 실에서 (마이크 판정은 막히지 않음 · Codex 15:47 막음 2)
            self.late = [t for t in self.late if t.is_alive()]
            thread = threading.Thread(target=self._tail_stop_run, args=(tail, self.now(), getattr(self, 'stop_gen', 0)), name='fh-voice-tail', daemon=True)
            self.late.append(thread)
            thread.start()
            self._unlocked(thread.join, WHISPER_WAIT_S)
            return None
        heard = self._unlocked(self.flow._quick, tail)  # 빠른 글만 (Whisper 를 기다리지 않음 · Codex 15:25)
        return heard if stop_said(heard, self.flow.names, self.flow.threshold) and stop_ends(heard) else None

    def _tail_stop_run(self, tail, t0, gen):
        try:
            heard = self.flow.whisper()(tail)
        except Exception:
            log.exception('voice tail stop check failed')
            return
        if stop_said(heard, self.flow.names, self.flow.threshold) and stop_ends(heard):
            with self.lock:
                if getattr(self, 'stop_gen', 0) != gen:
                    return   # 같은 말을 본 다른 Whisper (_late_stop) 가 이미 정지함: 두 번 내지 않는다 (Codex 15:53)
                self.flow.until = None
                self._trace('stop', t0, ('tail', 'late'))
                self._stop_now(heard)

    def _echo_stop(self, heard, seconds):
        """이 정지 글을 메아리로 버릴까: 녹음 구간 [끝 - seconds, 끝] 이 재생 구간 (+ ECHO_GUARD_S) 과 겹치고 정지 낱말로 끝나지 않으면."""
        if self._guarded(seconds) and not stop_ends(heard):
            log.warning('voice stop echo ignored (recorded during / %.0f s after robot speech)', ECHO_GUARD_S)
            return True
        return False

    def _played(self, worker, ok):
        """소리 하나가 끝남 (같은 실 또는 스피커 실)."""
        self.play_failed = not ok
        if worker:
            # 명령 스레드의 대답: 마이크 스레드가 듣던 말 (정지일 수 있음) 은 버리지 않는다 (Codex 5 차 P1).
            # 대신 대답 소리와 그 직후 말은 정지만 본다 (busy).
            self.busy_until = self.now() + 0.6
            return
        # 내 소리를 내가 듣지 않게: 대답 뒤 0.6 s 안에 끝나는 말 (메아리) 은 깨움 · 명령으로 쓰지 않는다.
        # 버리지는 않는다: 대답 동안 한 「멈춰」 는 그대로 정지 (Codex 8 차 P2).
        self.echo_until = self.now() + 0.6

    def say_first(self, act, request_id):
        """go2_direct.actions 가 악수 · 하트를 보내기 전에 부른다 (sink 실 · sink 잠금 안): 곧 돌아오고 말은 알림 실이 낸다.
        이 요청의 시작 말은 이것으로 낸 것으로 친다 (동작 뒤 _act_track 이 다시 내지 않음)."""
        if self.speaker is None or self.closed or act not in ACT:
            return None
        ahead = Ahead(self.now)
        self.act_spoken.append(('action_result', request_id.split('~')[0]))
        self.ahead_q.append((act, ahead))
        return ahead

    def _ahead(self, act, ahead):
        hub = getattr(self.io, 'hub', None)
        if hub is not None and hasattr(hub, 'no_retry_until'):
            hub.no_retry_until = time.monotonic() + AHEAD_QUIET_S
        parts = ACT_PARTS.get(act, (f'act-{act}',))
        pcm = b''.join(p for p in (self.replies.pcm(f, chime=False) for f in parts) if p is not None)
        ahead.length = len(pcm) / (2 * WAKE_RATE)

        def began():  # 스피커 실이 꺼내 내기 시작함. 본체 소리 손님이 올리기 성공을 알리면 그때를 시작으로
            hub = getattr(self.io, 'hub', None)
            self.ahead_playing = ahead
            if hub is not None and hasattr(hub, 'on_sound'):
                hub.on_sound = self._ahead_sound
            else:
                ahead.began = self.now()

        def done(ok):
            self.ahead_playing = None
            ahead.finished = True
        self._cue(f'act-{act}', parts, ACT[act], done=done, urgent=True, began=began, once=ahead.may_retry)

    def _ahead_sound(self):
        ahead = self.ahead_playing
        if ahead is not None and ahead.began is None:
            ahead.began = self.now()

    def _cue(self, name, parts=None, text=None, done=None, urgent=False, began=None, once=None):
        """알림 말 하나. parts: 이어 붙일 소리 이름 차례 (있는 것만 잇는다, 하나도 없으면 말하지 않음).
        done(ok): 끝난 뒤 (스피커가 거절하면 False). 파일이 없으면 곧 done(True) (낸 것으로 친다)."""
        if parts is None and name in JOINED:
            text, parts = CUES[name]
        if parts is None:
            text, files = CUES[name]
            pcm = self.replies.pcm(*files, chime=False)
        else:
            files = parts
            pcm = b''.join(p for p in (self.replies.pcm(f, chime=False) for f in parts) if p is not None) or None
        self.cue_at[name] = self.now()
        self.cue_log.append(name)
        # 이 말의 메아리는 글이 똑같을 때만 버린다 (Flow.own_echo · Codex 12/07 10:06). 창은 스피커가 실제로 꺼내 낼 때부터
        # (줄에서 기다리는 동안은 닫지 않음 · Codex 12/07 b02e). 로봇 말에는 정지 낱말이 없다 (SAID · 12/07 대안 판)
        start, done = self._echo(text, pcm, done)
        if began is not None:
            start = (lambda echo=start: (echo is not None and echo(), began())) if start is not None else began
        log.warning('voice cue %s queued', name)  # 낸 말도 한 줄 (결과는 go2_dds 「voice play ok · failed · busy」 줄, 조정 12/03 18:28)
        # 몸짓 말 (act-*) 은 한 번만 (3104 · 실패여도 다시 내지 않음). done 없는 보통 안내 (모드 · 상태) 는 버리지 않고 한 번은 내되
        # 같은 · 뒤집는 안내는 최신 하나로, 3104 는 줄 뒤로 (Speaker.put notice). 사람 STOP · 급한 말 · done 이 있는 말 (켜짐 인사 ·
        # 주기 · 등록 · 리모컨) 은 그대로 (12/09 23:01 실기 · 팀장 23:16).
        # 「풋홀드 준비됐습니다」 (READY_SOUND) 도 그 자리 재시도 없이: 3104 로 답하고도 소리는 나 재시도가 두 번 냄 (23:31 실기)
        # 자세 안내 (준비됐습니다 · 앉음 · 엎드림 · 일어섬) 는 버리지 않는 안내 길 (중복만 합침 · 3104 면 줄 뒤로 · 팀장 23:49).
        pose = name in READY_SOUND or name in POSE_CUES
        once = once or (name.startswith('act-') and not pose)
        notice = name if pose else None if (urgent or once or done is not None) else name
        if not self._play(pcm, done=done, urgent=urgent, keep=name == 'stop', start=start, once=once, notice=notice):
            if name not in self.missing:  # 주기 알림이 같은 줄을 되풀이하지 않게 이름마다 한 번
                self.missing.add(name)
                log.info('voice cue %s (%s): no sound file %s.wav', name, text, files[0])
            if done is not None:
                done(True)

    def _watch(self, speak=True):
        """로봇 상태가 바뀐 것을 알림 말로 (마이크 스레드 · 조각마다). 움직이지 않는다: 읽기만."""
        try:
            now = self.actor.cues()
        except Exception:
            return
        prev, self.cue_prev = self.cue_prev, now
        if now.get('lease') is True and (prev or {}).get('lease') is not True:
            # 음성 명령 (서버 · 실행) 이 도는 동안 생긴 조종권 = 서버 음성 주인 lease (agent_voice.take_voice). 그 놓기는 사람 조종의 끝이
            # 아니다 (12/07 16:50 실기: 「일어나」 뒤 「조종을 종료하겠습니다」)
            self.voice_lease = self._busy()
        self._gait_track(now)
        self._act_track(now)
        self._stand_track(now)
        if not speak:
            self.act_start = None
            self.stand_start = self.stand_app = False
            return
        # 사람 STOP 과 동작 시작 말은 다른 무엇 (명령 처리 · 등록 · 켜짐 인사 · 앞 소리) 도 기다리지 않는다 (Codex 14:33 반려 1 · 2).
        # 사람 STOP: 새로 잠김 (원인 user_stop) 또는 이미 잠긴 채 (부팅 잠금 등, 원인이 startup 으로 남음) 사람 STOP 이 들어옴.
        # 첫 관측 전에 들어온 앱 STOP 도 (prev 없음 · operator_stop 이 이미 켜짐) 사람 STOP 으로 본다 (Codex 15:28 반려 1).
        stop = now['latch'] and (
            (prev is not None and not prev['latch'] and now['cause'] == 'user_stop')
            or (bool(now.get('operator_stop')) and not (prev or {}).get('operator_stop')))
        if not now['latch']:
            self.stop_retry_at = None  # 풀린 뒤에는 늦은 정지 말을 내지 않는다
        retry = (not stop and self.stop_retry_at is not None and self.now() >= self.stop_retry_at
                 and (now['cause'] == 'user_stop' or bool(now.get('operator_stop'))))
        if stop or retry:
            self.act_start = self.act_next = None  # 정지 전에 시작한 동작 말은 정지 뒤에 내지 않는다
            self.stand_start = self.stand_app = False
            if retry or self.now() - self.cue_at.get('stop', float('-inf')) >= CUE_GAP_S:
                self.stop_retry_at = None
                self._cue('stop', urgent=True, done=self._stop_done)
        if self.act_start is not None:
            name, text, parts = self.act_start
            self.act_start = None
            if self.now() - self.cue_at.get(name, float('-inf')) >= ACT_GAP_S:
                self._cue(name, parts, text, urgent=True)
        if self.stand_start:
            app, self.stand_start, self.stand_app = self.stand_app, False, False
            self._stand_cue(app)
        if self._busy():  # 명령 스레드가 도는 중: 그 대답이 말함 (바뀜은 흘려보냄)
            return
        if self.registered_pending:  # 등록 알림이 먼저 (낼 때까지 다른 알림 말은 기다림)
            if now['ready'] and self.now() >= self.registered_next and not self.registered_inflight:
                self.registered_inflight = True
                self._cue('registered', done=self._registered_done)
            return
        if not self.ready_said:
            if not now['ready']:
                return  # 로봇 상태 전의 바뀜은 알리지 않음
            if self._ready_step():
                return
        # 켜짐 인사를 기다리는 (부팅 30 s · 스피커) 동안에도 사람 STOP · 임무 · 정책 · 동작 말은 낸다 (Codex 12:39 반려 3).
        if prev is None:
            return
        said = False
        real = 'lease' in now and 'lease' in prev  # 상태 알림 말은 실기 설치 길 (SessionActor) 만
        for name, changed in (*self._mission_edges(now, prev, real),
                              *self._scan_edges(now, prev, real),
                              ('unlatched', real and _held(prev) and not now['latch'] and prev['ready']),
                              # 조종 시작 (팀장 12/03 21:19): 조종권을 쥔 채 잠금이 풀린 때만. 잠긴 채 조종권만 받은 때
                              # (「조종 시작」 → 「풀고 조종 시작」 팝업 전) 는 말하지 않는다
                              ('control-start', now.get('lease') is True and not now['latch']
                               and not (prev.get('lease') is True and not _held(prev))),
                              # 손 리모컨 조종 (팀장 12/03 21:19 「딱 처음만」 · 12/05 14:54 「최초 리모컨 조작시 딱 한 번」):
                              # 켜진 뒤 처음 리모컨을 만진 때 한 번. 놓았다 다시 잡아도 · 시간이 지나도 다시 말하지 않는다
                              # 「준비됐습니다」 전 (켜는 중 · 서버 연결 전) 리모컨 조작은 세지 않는다: 12/08 13:22 재부팅 직후 리모컨으로
                              # 엎드린 조작이 이 한 번을 써 버려 14:0x 팀장의 첫 리모컨 조종에 말이 없었다 (demo-fix-1405)
                              ('remote', now.get('remote') is True and not self.remote_said and self.ready_said),
                              # 다른 사람 · 화면이 이어 받은 넘김 · 회수는 조종이 끝난 것이 아니다 (팀장 12/06 19:39 「엎드려 있는데 조종을 종료하겠습니다」)
                              ('control-end', now.get('lease') is False and prev.get('lease') is True
                               and now.get('lease_end') not in LEASE_HANDOFF and not self.voice_lease),
                              # 정책: 상태가 신선한 채로 꺼짐 → 켜짐만 (상태가 끊겼다 이어진 것은 켬이 아님)
                              # 순정 걸음 바뀜 (1002 → 2010 · 100) 도 policy_running (walkable) 을 켠다: 그때는 걸음 말 하나만.
                              # 실기 Go2 는 우리 저수준 실행기가 쥘 때만 (lowlevel False = 순정). 시뮬 · 데모는 칸이 없어 (None) 옛대로
                              ('policy', now['policy'] and not prev['policy'] and prev['ready'] and now.get('lowlevel') is not False),
                              *self._link_battery(now, prev)):
            # 같은 조각에 바뀐 것은 모두 차례대로 (다음 조각에서는 바뀜이 안 보여 놓친다)
            if changed and self.now() - self.cue_at.get(name, float('-inf')) >= CUE_GAP_S:
                if name == 'remote':
                    self.remote_said = True
                    self._cue(name, done=self._remote_played)
                else:
                    self._cue(name)
                said = True
        if said:
            return
        if GOAL_FAILS:
            why = GOAL_FAILS.popleft()
            self._cue('follow-lost' if why == 'PERSON_LOST' else 'goal-blocked' if why in GOAL_BLOCKED else 'goal-failed')
            return
        if self.act_next is not None:
            name, text, parts = self.act_next
            target = POSE_TARGET.get(name)
            if target is not None and self.stand_side == target and not (name == 'act-lie-no' and self.sitting):
                self.act_next = None  # 몸이 이미 그 자세 (거절 · 확인 시간 초과여도 사용자가 원한 자세): 못 함 말 없음
                return
            if target is not None and self.now() - self.act_no_at < POSE_NO_WAIT_S:
                return  # 자세 못 함 말은 몸이 따라오는지 잠깐 본 뒤 (12/06 19:50:43 실기: 못 함 말 뒤 바로 일어섬)
            if self.act_timeout:
                # 마지막 동작 시작이 이 요청 (번호 · 동작이 같음) 의 것일 때만 몸이 이 요청을 한 것으로 본다. 시작은 회신 전이어도
                # 된다 (21:03 실기: 1006 뒤 TIMEOUT). 앞 요청 · 뒤 다른 요청의 움직임은 아님 (Codex 2101 · R2 막음 2)
                if self.act_timeout_req is not None and self.acting_req == self.act_timeout_req:
                    self.act_next, self.act_timeout = None, False  # 몸이 동작했다: 회신만 늦음 · 못 함 말 없음
                    return
                if self.now() - self.act_no_at < POSE_NO_WAIT_S:
                    return
            self.act_next = None
            since = self.now() - self.cue_at.get(name, float('-inf'))
            if name.endswith('-no') and self.act_no_last == (name, parts) and since < ACT_NO_REPEAT_S:
                return   # 같은 단추 · 같은 까닭 거절을 되풀이 말하지 않는다
            if since >= ACT_GAP_S:
                if name.endswith('-no'):
                    self.act_no_last = (name, parts)
                self._cue(name, parts, text)
                return
        name = self._gait_due()
        if name is not None:
            self._cue(name)
            return
        if self.ready_said:  # 주기는 켜짐 인사부터 센다
            self._periodic(now)

    def _remote_played(self, ok):
        """리모컨 말이 끝남. 줄에서 버려졌거나 (사람 STOP 줄 비움) 스피커가 거절했으면 그 한 번을 돌려놓는다:
        못 들은 말은 낸 것이 아니다 (e93fbe149 3 번 · 다시 내는 간격은 CUE_GAP_S)."""
        if not ok:
            self.remote_said = False

    @staticmethod
    def _mission_edges(now, prev, real):
        """임무 알림 (이름, 낼까). 실행 상태 칸 (run_status) 이 있는 실기 설치 길은 재개 · 다음 · 복귀 · 완료 · 중단을 상태로 가른다
        (멈춤 PAUSED 도 run 이 꺼져 옛 규칙은 잠김 없는 멈춤을 「완료」 로 말했다). 칸이 없으면 옛 규칙 그대로."""
        started, ended = now['run'] and not prev['run'], prev['run'] and not now['run']
        st, pst = now.get('run_status'), prev.get('run_status')
        if not real or (st is None and pst is None):
            return (('mission', started), ('mission-stopped', real and ended and now['latch']),
                    ('mission-done', real and ended and not now['latch']))
        going_home = bool(now['run'] and now.get('run_ending') and not prev.get('run_ending'))
        resumed = started and pst == 'PAUSED' and not going_home  # 멈춘 채 복귀를 누름: 복귀 말 하나
        step, pstep = now.get('run_step'), prev.get('run_step')
        nxt = (now['run'] and prev['run'] and isinstance(step, int) and isinstance(pstep, int) and step > pstep
               and not now.get('run_ending'))
        return (('mission', started and pst != 'PAUSED' and not going_home), ('mission-resume', resumed),
                ('mission-next', nxt), ('return-start', going_home),
                ('mission-done', ended and st == 'COMPLETED'), ('mission-stopped', ended and st != 'COMPLETED'))

    def _scan_edges(self, now, prev, real):
        """스캔 시작 · 마침 (이름, 낼까). 시작은 Classic 확인 뒤 지도 길이 start 를 받은 때 ('wait' → 'on'), 마침은 저장 요청."""
        if not real:
            return ()
        start = now.get('scan') == 'on' and prev.get('scan') != 'on'
        if now.get('scan') in ('wait', 'prep') and prev.get('scan') not in ('wait', 'prep'):
            self.scan_prep_at = self.now()   # 이 스캔의 준비 (Classic 바꾸기 · 위치 맞추기) 가 시작된 때
        said = self.cue_at.get('gait-classic', float('-inf'))
        # Classic 말을 이 스캔 준비 중에 이미 했으면 (준비가 8 초를 넘어도) 「지도 스캔을 시작하세요.」 만
        recent = self.now() - said < SCAN_CLASSIC_S or (self.scan_prep_at is not None and said >= self.scan_prep_at)
        if start:
            self.scan_started_at = self.now()
            self.scan_prep_at = None
        done = prev.get('scan') == 'on' and now.get('scan') == 'saving'
        # 되돌릴 모드는 스캔 중 (앞 조각) 에 본 값: 되돌리기가 빨리 끝나 지금 조각에서 지워졌어도 말이 바뀐 몸과 맞음.
        # 다만 끝난 조각에서 되돌리기가 없고 (scan_back 거짓) 스캔 전이면 (wait · prep: 시작 전 거절 · 취소) 되돌리지 않으니 말하지 않는다
        # (팀장 12/08 19:06: 시작하지 못한 스캔은 되돌리지 않음 · 가만히 있는데 다른 말 금지 · Codex 19:25 시작 전 취소)
        back = bool(prev.get('scan_back')) and (prev.get('scan') == 'on' or bool(now.get('scan_back')))
        # 끝난 조각에서 되돌리기를 그만두면 (엎드림 · 앉음 · STOP · 리모컨, Codex 12/08 19:46) 복귀 예고를 하지 않는다
        back = back and not now.get('scan_keep')
        ended = prev.get('scan') in ('wait', 'prep', 'on') and now.get('scan') is None  # 취소 · 실패 (저장 아님)
        fail = now.get('scan_fail')   # 시작 실패의 까닭 ('move' · 'data' · None = 취소 등)
        return (('scan-start', start and not recent), ('scan-go', start and recent),
                ('scan-done', done and not back), ('scan-done-restore', done and back),
                ('scan-restore', ended and back and not fail),
                ('scan-fail-move', ended and fail == 'move' and not back), ('scan-fail-data', ended and fail == 'data' and not back),
                ('scan-fail-move-restore', ended and fail == 'move' and back), ('scan-fail-data-restore', ended and fail == 'data' and back),
                # 서버가 후처리 끝 (저장 성공) 을 알림: 받은 수가 늘어난 때 한 번. 실패는 서버가 보내지 않음
                ('map-registered', now.get('map_registered', 0) > prev.get('map_registered', 0)))

    def _link_battery(self, now, prev):
        """서버 연결 · 배터리 알림 (이름, 낼까). 서버 붙음은 끊김을 말한 뒤에만, 배터리는 문턱을 내려갈 때 한 번."""
        lost = now.get('server') is False and prev.get('server') is True
        if lost:
            self.server_lost_said = True
        back = now.get('server') is True and prev.get('server') is False and self.server_lost_said
        if back:
            self.server_lost_said = False
        soc, out = now.get('battery'), []
        if isinstance(soc, (int, float)) and not self._battery_charging(soc):
            for name, edge in (('battery-critical', BATTERY_CRITICAL), ('battery-low', BATTERY_LOW)):
                if soc >= edge + BATTERY_REARM:
                    self.battery_said.discard(name)
            name = ('battery-critical' if soc < BATTERY_CRITICAL else 'battery-low' if soc < BATTERY_LOW else None)
            if name is not None and name not in self.battery_said:
                self.battery_said.update({name, 'battery-low'})  # 매우 부족을 말했으면 부족은 다시 말하지 않음
                out.append((name, True))
        return [('server-lost', lost), ('server-ok', back), *out]

    def _battery_charging(self, soc):
        """충전 중이면 True (그동안 배터리 말 없음). 알림 뒤 가장 낮은 값보다 BATTERY_CHARGE_RISE 오르면 충전 시작: 알린 것을
        지우고, 충전 중 가장 높은 값보다 1 % 내려가면 충전 끝으로 보고 그때 문턱 아래면 다시 알린다."""
        if self.battery_peak is not None:
            if soc > self.battery_peak - 1.0:
                self.battery_peak = max(self.battery_peak, soc)
                return True
            self.battery_peak = self.battery_min = None  # 다시 내려감
            return False
        if not self.battery_said:
            self.battery_min = None
        else:
            self.battery_min = soc if self.battery_min is None else min(self.battery_min, soc)
            if soc >= self.battery_min + BATTERY_CHARGE_RISE:
                self.battery_said.clear()
                self.battery_peak, self.battery_min = soc, None
                return True
        return False

    def _ready_step(self):
        """켜짐 인사 (로봇 상태가 신선할 때만 부름). 이번 조각에 인사를 줄에 넣었으면 True."""
        if self.ready_seen_at is None:
            self.ready_seen_at = self.now()
        if self.now() - self.ready_seen_at < self.ready_delay_s:
            return False  # 본체 부팅 · 일어섬이 끝날 때까지 (위 READY_BOOT_DELAY_S)
        # 본체 스피커가 다 떴을 때만 (io 가 알려 줄 수 있으면). 찬 부팅 직후 보내 조용히 버려지지 않게 기다렸다 한 번.
        speaker = getattr(self.io, 'speaker_ready', None)
        if speaker is not None and not speaker():
            if not self.ready_waiting:
                self.ready_waiting = True
                log.warning('voice ready cue waits for the body speaker')
            return False
        if self.ready_inflight or self.now() < self.ready_next:
            return False
        self.ready_inflight = True
        self._cue('ready', done=self._ready_done)
        return True

    def _ready_done(self, ok):
        self.ready_inflight = False
        if not ok:  # 켜질 때 audiohub 가 아직 안 받음: 몇 초 뒤 다시 (내지 못한 인사를 했다고 치지 않음)
            self.ready_next = self.now() + READY_RETRY_S
            return
        # 켜짐 인사를 낸 것도 남긴다 (12/03 12:12 켜짐에 안 들렸는데 기록에 실패 · 성공 어느 줄도 없어 가를 수 없었음)
        log.warning('voice ready cue %s', 'played' if 'ready' not in self.missing else 'no sound file')
        self.ready_said = True
        self.ready_at = self.now()
        self.periodic_at = self.now()  # 주기는 켜질 때 인사부터 센다

    def _stop_done(self, ok):
        if not ok:  # 스피커 거절 (부팅 중 audiohub 3104 등) · 뒤 말에 밀려 버려짐: 잠긴 동안 몇 초 뒤 다시
            self.stop_retry_at = self.now() + READY_RETRY_S

    def _registered_done(self, ok):
        self.registered_inflight = False
        if ok:
            self.registered_pending = False
        else:
            self.registered_next = self.now() + READY_RETRY_S

    def _act_track(self, now):
        """앱 동작 단추 일곱의 결과를 따라간다. 사용자 요청 번호만 (이어 하기 앞 단계 <번호>~<n> 은 말하지 않음)."""
        for slot in ('action_result', 'posture_result'):
            res, seen = now.get(slot), self.act_seen[slot]
            if res == seen:
                continue
            self.act_seen[slot] = res
            if seen is _UNSEEN or res is None:
                continue  # 처음 본 결과는 기준 (앞 연결 · 앞 프로세스 결과를 다시 말하지 않음)
            request_id, action, status, code = res
            act = ACT_OF.get(action)
            if act is None or '~' in request_id:
                continue
            if slot == 'action_result':
                self.act_last = (request_id, action)
            if status in ('REJECTED', 'FAILED') and (slot, request_id) in self.act_spoken:
                continue  # 시작 말을 낸 요청의 뒤 실패 (조종권 회수 등) 에 못 함 말을 덧붙이지 않는다 (Codex 18:20 막음 2)
            if status in ('REJECTED', 'FAILED') and code not in ACT_QUIET:
                self.act_no_at = self.now()
                self.act_timeout = act in GESTURE and code == 'TIMEOUT'
                self.act_timeout_req = (request_id, action) if self.act_timeout else None
                why = WHY_OF.get(code, 'robot')
                # 이름 (기록 · 3 초 묶음) 은 동작마다, 소리는 못 함 말 하나 (act-no) + 까닭
                if why == 'remote' and self.remote_said:  # 리모컨 까닭은 켜진 뒤 한 번만 (팀장 12/05 14:54): 그 뒤는 못 함 말만
                    self.act_next = (f'act-{act}-no', ACT_NO, ('act-no',))
                else:
                    self.remote_said = self.remote_said or why == 'remote'
                    self.act_next = (f'act-{act}-no', f'{ACT_NO} {WHY[why]}', ('act-no', f'why-{why}'))
            elif act == 'stand':  # 앱 일어서기: 리모컨 일어섬과 같은 말 하나 (겹치면 _stand_cue 가 묶음)
                # SDK 성공 응답 (SDK_ACCEPTED) 이나 성공 (SUCCEEDED) 뒤에만 (Codex 19:12: STARTED 에 말한 뒤 SDK_REJECTED). 한 요청에 한 번.
                # 저수준 실행기 (RUNNER_*) 는 쥐기 시도일 뿐: 실제로 서기 시작하면 (standing_up) _stand_track 이 말한다
                if ((code == 'SDK_ACCEPTED' or status == 'SUCCEEDED') and not str(code).startswith('RUNNER')
                        and request_id != self.stand_req):
                    self.stand_req = request_id
                    self.stand_start = self.stand_app = True
            elif ((code in ACT_STARTED[slot] or code in ACT_MOVED[slot]) and status in ('RUNNING', 'SUCCEEDED')
                    and (slot, request_id) not in self.act_spoken):  # 한 요청에 한 번 (STARTED → SDK_ACCEPTED 를 두 번 말하지 않음)
                self.act_spoken.append((slot, request_id))
                self.act_start = (f'act-{act}', ACT[act], ACT_PARTS.get(act, (f'act-{act}',)))
        # 결과 다음에 몸: 같은 조각에 온 새 요청 결과와 동작 시작은 그 새 요청의 것
        motion = now.get('motion')
        if motion in ACTING_CODES and self.motion_last not in ACTING_CODES:
            # 동작 시작만 센다 (동작 코드 밖 -> 안). 앞 동작이 이어 가는 1006 -> 1013 은 새 동작이 아니다 (Codex VERIFY-2101-R2 막음 2)
            self.acting_req = self.act_last
        self.motion_last = motion

    def _stand_track(self, now):
        """리모컨 일어섬: 자세 쪽이 'down' (엎드림 · 앉음 · 저수준 감쇠) 에서 'up' 으로 바뀐 조각. 처음 본 값은 기준만.
        실행기가 순정으로 넘기는 중 ('handover') 과 그 뒤 STAND_HANDOVER_S 안 (또는 처음 'up' 까지) 의 다시 섬은 넘김의 일부라 말 없음.
        잠금 풀기 (stand_armed): 머리 STAND_REARM_S 설명."""
        side, t = now.get('stand'), self.now()
        self.sitting = now.get('sitting') is True   # 앉음 ('down' 이지만 엎드림 아님)
        if side == 'handover':
            self.stand_quiet_until = t + STAND_HANDOVER_S
            self.stand_down_at = None  # 넘김 앞뒤의 아래 표본을 잇지 않는다 (Codex 19:12)
            self.stand_armed = False  # 넘김 전에 열린 아래 판정도 닫고 새로 (Codex 19:17)
            return
        if side not in ('down', 'up'):
            self.stand_down_at = None  # 앞 쪽 (stand_side) 은 그대로 두되 '아래' 머묾은 끊김
            return  # 사이 단계 · 모름: 앞 쪽을 그대로 둔다 (1001 → 1006 → 1007 같은 흔들림)
        prev, self.stand_side = self.stand_side, side
        if prev == 'down' and side == 'up':
            self.stand_up_at = t
        if prev == 'down' and side == 'up' and t >= self.stand_quiet_until:
            self.stand_start = True
        if side == 'up':
            self.stand_quiet_until = float('-inf')
            self.stand_down_at = None
            self.stand_up_seen = True
            if not self.stand_start:
                self.stand_armed = False  # 말 없이 선 것 (넘김 · 이미 섬) 뒤에는 다시 엎드려야 연다
            return
        if self.stand_down_at is None:
            self.stand_down_at = t
        if (not self.stand_armed and t - self.stand_down_at >= STAND_REARM_S
                and (self.stand_up_seen or t - self.stand_cued_at >= STAND_WAIT_UP_S)):
            self.stand_armed = True

    def _stand_cue(self, app=False):
        """일어섬 말 하나. 켜짐 인사 전이면 이 말이 켜짐 인사를 대신한다 (같은 소리).
        규칙 (조정 19:21): 어느 길 (리모컨 자세 변화 · 앱 요청 성공) 이든 마지막 ready 소리 뒤 STAND_GAP_S 안에는 말하지 않는다.
        app (앱 일어서기 성공 · 한 요청에 한 번, _act_track): 아래 표본이 없어도 말한다. 자세 변화 길은 아래 판정이 열려 있을 때만."""
        t = self.now()
        quiet = any(t - self.cue_at.get(n, float('-inf')) < STAND_GAP_S for n in READY_SOUND)
        if not (app or self.stand_side is None) and not self.stand_armed:
            return
        self.stand_armed, self.stand_cued_at, self.stand_up_seen = False, t, False
        if quiet:
            # 같은 일어섬 (앱 확정 · 자세 변화가 겹침) 은 판정만 닫는다. 자세 변화로 왔으면 '위' 를 본 것으로 둬 다음 엎드림 → 일어섬이
            # 새 사건으로 열리게 (Codex 19:26: 생략 뒤 10.1 초의 다른 일어섬이 무음)
            self.stand_up_seen = not app
            return
        if not self.ready_said:
            if self.ready_inflight:
                return  # 줄에 선 켜짐 인사가 같은 말을 한다
            self.ready_inflight = True
            self._cue('stand', urgent=True, done=self._ready_done)
            return
        self._cue('stand', urgent=True)

    def _gait_track(self, now):
        """걸음 칩 · 걷기 결과를 조각마다 따라간다 (말하지 않는 조각에서도: 바쁜 동안 바뀐 것도 놓치지 않게)."""
        t = self.now()
        res = now.get('gait_result')
        if res != self.gait_res:
            if self.gait_res is not _UNSEEN and res is not None and res[1] in ('REJECTED', 'FAILED'):
                self.gait_fail_at = t
            self.gait_res = res
        mode = now.get('gait')
        if mode != self.gait_cand:
            self.gait_cand, self.gait_since = mode, t
        if (self.gait_mode is None and self.gait_cand is not None and t - self.gait_since >= GAIT_SETTLE_S
                and (self.ready_at is None or self.gait_since <= self.ready_at)):
            # 켜질 때 보인 모드는 「준비됐습니다」 가 대신한다 (인사 전에 나타난 값만 말 없이 기준). 인사 뒤 모름 → 모드는 말한다
            # (VOICE-MODE-1745 2 절: 엎드린 채 켜져 인사한 뒤 처음 잡힌 Sports 가 조용히 지나감)
            self.gait_mode = self.gait_cand

    def _gait_due(self):
        """낼 걸음 모드 말 이름 또는 None. 칩이 GAIT_SETTLE_S 머문 뒤에만 (바뀌는 도중에는 아무 말도 하지 않음)."""
        t = self.now()
        if self.gait_cand is None or t - self.gait_since < GAIT_SETTLE_S:
            return None
        if self.gait_cand != self.gait_mode:
            self.gait_mode, self.gait_fail_at = self.gait_cand, None  # 바뀐 모드를 말하면 그 사이 실패는 묻는다
            if (self.gait_cand == 'classic' and self.scan_started_at is not None
                    and t - self.scan_started_at < SCAN_CLASSIC_S):
                return None  # 스캔 시작 말이 「클래식 모드, 준비 완료했습니다.」 까지 이미 말함
            if t - self.stand_up_at < STAND_GAP_S:
                return None  # 일어선 직후의 걸음 모드 (1002 → Sport) 는 일어섬 말이 대신한다 (12/07 16:50 실기 「스포츠 모드…」)
            name = 'gait-' + self.gait_cand
            return name if name in CUES else None  # 실행기가 모르는 정책 이름을 말함: 짐작해 읽지 않는다
        if self.gait_fail_at is not None and t - self.gait_fail_at >= GAIT_SETTLE_S:
            self.gait_fail_at = None
            if t - self.cue_at.get('gait-failed', float('-inf')) >= CUE_GAP_S:  # 거절이 잇따르면 한 번만
                return 'gait-failed'
        return None

    def _periodic(self, now):
        """주기 알림: 쉬는 중 「풋홀드, 준비됐습니다」 · 임무 중 「풋홀드, 임무 중입니다」. 누가 조종 중 · 정지 잠김 ·
        경고 · 상태 끊김 · 조용한 시간이면 이번 차례를 건너뛰고, 풀린 뒤 처음 조각에서 낸다 (주기는 그때부터 다시)."""
        try:
            settings = periodic_settings(getattr(self.actor, 'voice_settings', lambda: None)())
        except Exception:
            settings = periodic_settings(None)
        if not settings['periodic_enabled'] or in_quiet_hours(settings['quiet_hours'], self.local_minute()):
            return
        # A startup/connection latch is normal while the robot waits for its first lease.
        if (not now['ready'] or now.get('held') or now.get('warn')
                or (now['latch'] and now['cause'] not in BOOT_LOCK_CAUSES)):
            return
        t = self.now()
        if self.periodic_inflight or t < self.periodic_next or (
                self.periodic_at is not None and t - self.periodic_at < settings['periodic_min'] * 60):
            return
        if not now['run'] and any(t - self.cue_at.get(n, float('-inf')) < STAND_GAP_S for n in READY_SOUND):
            self.periodic_at = t  # 방금 같은 말 (켜짐 인사 · 일어섬) 을 냄: 이번 주기는 그것으로 친다 (조정 19:26)
            return
        self.periodic_inflight = True

        def done(ok):
            self.periodic_inflight = False
            if ok:  # 냈거나 파일이 없음 (한 번 적고 다음 주기까지 쉼)
                self.periodic_at = self.now()
            else:  # 스피커가 거절: 말한 것으로 치지 않고 몇 초 뒤 다시 (8 초 제한에도 세지 않는다)
                self.periodic_next = t + READY_RETRY_S
                self.cue_at.pop(name, None)
        name = 'running' if now['run'] else 'idle'
        self._cue(name, done=done)

    def _on_loop(self, coroutine_or_fn):
        if asyncio.iscoroutine(coroutine_or_fn):
            return asyncio.run_coroutine_threadsafe(coroutine_or_fn, self.loop).result(self.timeout_s)
        done = threading.Event()
        box = {}

        def call():
            try:
                box['v'] = coroutine_or_fn()
            finally:
                done.set()
        self.loop.call_soon_threadsafe(call)
        done.wait(self.timeout_s)
        return box.get('v')

    def handle(self, utterance, mark=None, heard=None, ack_s=None):
        """mark: 이 말이 끝났을 때의 조종권 · 정지 세대 (Actor.mark). 받아쓰는 동안 바뀌면 정지 말고는 버린다.
        heard: 이 말을 로봇 안에서 받아쓴 글. 서버 실패 때 이것만 본다 (그새 들은 다른 말 flow.last 가 아니라 · Codex 4 차 P2).
        cmd_wake_key: 이 말을 받아쓰기 전의 깨움 듣기 (_wake_key, _feed 가 스레드 전에 둠). 서버를 기다리는 동안 앱에서 끄면 (바뀌면) 정지 말고는
        실행 · 알아들음 · 대답 없이 버린다 (Codex 12/07 f53d 막음 2: 끈 뒤 「앞으로」 가 안내음 2 회 · 전진).
        ack_s (없으면 cmd_ack_s, _feed 가 스레드 전에 둠): 빠른 글 앞에서 깨움 대답 메아리를 떼어 냄 (Flow.last ack). 서버 다시 받아쓰기에는 소리 앞을 이만큼 잘라 보낸다
        (12/07 16:51 실기: 늦은 「네 말씀하세요」 + 「엎드려」 한 덩어리를 서버 Whisper 가 「네 말씀 하세요.」 로만 적어 명령을 버림)."""
        t0, wake_key = self.now(), self.cmd_wake_key
        ack_s = self.cmd_ack_s if ack_s is None else ack_s
        try:
            # 로봇 안 받아쓰기가 빠르고 믿을 만하면 (SenseVoice) 그 글을 함께 보내 서버가 다시 받아쓰지 않게 (12/05)
            trusted = heard is not None and getattr(self.flow.local, 'trusted', False)
            result = self.relay(sound.to_wav(utterance), heard=heard) if trusted else self.relay(sound.to_wav(utterance))
            if trusted and result.get('command') is None:
                # 빠른 글로는 명령을 못 고름 (「아으로」 · 「멍쳐」 등): 서버 받아쓰기 (큰 모델) 로 한 번 더 (팀장 12/07 「무조건 행동」)
                result = self.relay(sound.to_wav(cut_front(utterance, ack_s)))
        except RelayError as error:
            # 서버에 못 닿음: 로봇 안 받아쓰기로 정지만 본다 (움직임은 하지 않는다).
            heard = heard or self.flow.local(utterance)  # 이미 받아쓴 글이 있으면 그것
            if any(w in re.sub(r'\s+', '', heard) for w in STOP_WORDS):
                outcome = self._on_loop(self.actor.execute({'transcript': heard, 'command': 'stop'}))
            elif self._wake_moved(wake_key):
                return self._wake_dropped()
            else:
                outcome = 'server_error'
                self._on_loop(lambda: self.actor.audit({'transcript': heard, 'command': None}, outcome,
                                                       error_code=error.code))
            self.log.append(('command', outcome))
            self.say(outcome, REPLY.get(outcome, 'error'), worker=True)
            return outcome
        command = result.get('command')
        if command != 'stop' and self._wake_moved(wake_key):
            return self._wake_dropped()
        # 알아들음 (팀장 12/03 12:45 「알아들었습니다, 앞으로 가겠습니다」): 명령을 받은 순간 줄에 넣고, 실행은 기다리지 않고 바로.
        # 소리는 따로 실 (attach) 이라 실행을 늦추지 않는다. 파일이 없으면 소리 없음 (삑으로 대신하지 않음).
        acked = command in ACK and command not in POSTURE and self.say(f'ack-{command}', 'ack', worker=True, chime=False)
        server_ms = round((self.now() - t0) * 1000)

        async def execute():
            # Hub 루프에서 다시 본다: voice.wake 프레임도 이 루프에서 바뀌므로 알아들음 말 뒤에 끈 것도 여기서 막힌다
            if command != 'stop' and self._wake_moved(wake_key):
                return None
            return await self.actor.execute(result, mark=mark, server_ms=server_ms)
        outcome = self._on_loop(execute())
        if outcome is None:
            if acked and self.speaker is not None:
                self.speaker.drop_worker()  # 끄기 직전 줄에 넣은 알아들음 말도 내지 않는다 (Codex 12/07 0dd5 막음 3)
            return self._wake_dropped()
        if command != 'stop' and self._wake_moved(wake_key):  # 실행 뒤에 끔: 끝 대답은 내지 않는다
            self.log.append(('command', outcome))
            return outcome
        self.log.append(('command', outcome))
        if command in POSTURE and outcome in ('sent', 'done'):  # 자세: 결과를 안 뒤에 알아들음 말 (동작 말은 시작될 때 따로)
            acked = self.say(f'ack-{command}', 'ack', worker=True, chime=False)
        if acked and outcome == 'sent':  # 화면으로 보냄: 알아들음 말이 이미 했다 (동작 말은 그 동작이 시작될 때 따로)
            return outcome
        # 대답 소리: <한 일>-<명령>.wav → <한 일>.wav → 묶음 소리 (sound.Replies)
        # 「다시 말씀해 주세요」 뒤에는 깨운 창을 다시 연다: 다시 한 말이 명령 (12/07 16:52 실기: 창이 닫혀 다시 한 「엎드려」 가
        # 보통 말로 판정 · Whisper 「멈추려」 → 음성 정지 잠금)
        again = self._reopen if outcome == 'unknown' else None
        self.say(f'{outcome}-{command}', outcome, REPLY.get(outcome, 'error'), worker=True, done=again)
        return outcome

    def _reopen(self, ok):
        """「이해하지 못했습니다, 다시 말씀해 주세요」 가 끝남: 들었으면 깨운 창을 listen_s 만큼 연다."""
        if not ok:
            return
        with self.lock:
            self.flow.until = self.reopen_until = self.now() + self.flow.listen_s
            self.flow.retry_said = SAID['unknown']  # 이 창 안에서는 그 말의 메아리 (뒤 조각만 들려도) 를 뗀다
            log.warning('voice window reopened after unknown window=%s', self._window())

    def _busy(self):
        return (self.worker is not None and self.worker.is_alive()) or self.now() < self.busy_until

    def _mark_now(self):
        try:
            return self.actor.mark()  # 수 몇 개 읽기 (Hub 루프를 기다리지 않음)
        except Exception:
            return ('unavailable',)

    def tick(self):
        """알림 말만 한 번 본다 (알림 실 · 0.2 s 마다). 마이크 실이 받아쓰기 중이어도 돈다."""
        with self.lock:
            if not self.closed:
                while self.ahead_q:
                    self._ahead(*self.ahead_q.popleft())
                self._watch()

    def _tick_loop(self):
        while not self.closed:
            time.sleep(TICK_S)
            try:
                self.tick()
            except Exception:
                log.exception('voice cue tick failed')

    def _unlocked(self, stt, utterance):
        """받아쓰기 (로봇 안 모델 · 몇 초) 동안 잠금을 풀어 알림 실이 돌게 한다. feed 가 잠금을 쥔 채 부른다."""
        self.lock.release()
        try:
            return stt(utterance)
        finally:
            self.lock.acquire()

    def feed(self, chunk):
        with self.lock:
            return self._feed(chunk)

    def _feed(self, chunk):
        self._note_speaking()
        if chunk is sound.CUE_TICK:  # 마이크 조각이 없어도 본체 스피커 알림은 확인한다
            self._watch()
            self._note_speaking()
            return
        if chunk is None:  # io 의 경계 표시: 여기부터는 세대가 바뀐 뒤 소리
            self.stop_only_backlog = max(0, self.stop_only_backlog - 1)
            return
        if chunk is sound.MIC_DROP:  # 마이크 줄이 넘쳐 옛 소리를 버림: 듣던 말만 버린다 (앞뒤를 한 말로 잇지 않게).
            # 깨운 창은 닫지 않는다 (Go2 X 12/03 19:00: 받아쓰기 14 s 동안 넘친 줄이 막 연 창을 닫아 「네」 뒤 명령을 버림, wake-1203)
            log.warning('voice mic dropped old audio (queue full) window=%s', self._window())
            self.segmenter.reset()
            self.stop_tail = False
            return
        if not chunk:  # 소리 길이 끊겼다 이어짐 (Go2Dds): 듣던 말 · 깨운 창을 버린다 (끊긴 앞뒤를 한 말로 잇지 않게 · Codex 6 차 P2)
            self.segmenter.reset()
            self.flow.until = None
            self.stop_tail = False
            return
        busy = self._busy()
        mark = self._mark_now()
        if mark != self.cur_mark:
            self.full_job = None   # 정지 · 조종권 바뀜: 진행 중 Whisper 판정 결과로 명령을 내지 않는다
            # 정지 · 풀기 · 반납 · 남이 쥠: 그 전에 듣던 말 조각과 io 에 쌓인 소리는 버린다 (Codex 5 차 P1, 다시 풀어도 옛 말로 안 움직임).
            # 명령 스레드가 도는 동안의 바뀜 (우리 명령이 쥐고 놓음) 은 버리지 않는다: 그동안 말은 정지만 받으므로.
            if self.cur_mark is not None and not busy:
                # 듣던 말 · 쌓인 소리는 버리지 않고 「정지만」 으로 (그 말이 멈춰 일 수 있음 · Codex 6 차 P1).
                # 움직임 말로는 쓰지 않는다 (풀린 뒤 옛 말로 안 움직임 · Codex 5 차 P1).
                self.stop_tail = self.segmenter.speaking
                boundary = getattr(self.io, 'boundary', None)  # io 에 쌓인 소리 끝에 표시 (그 앞은 바뀌기 전 소리)
                if boundary is not None:
                    self.stop_only_backlog += 1
                    boundary()
                self.flow.until = None  # 깨운 창도 닫는다 (다시 「헤이 <이름>」 부터)
            self.cur_mark = mark
        key = self._wake_key()
        if key != self.wake_key:
            if self.wake_key is not None:
                self.flow.until = None  # 깨운 창도 닫는다 (켜고 끄면 다시 「헤이 <이름>」 부터)
                self.full_job = None
            self.wake_key = key
        self._watch()
        if self.now() < self.mute_until:
            return
        if busy:
            self.seg_busy = True
        elif not self.segmenter.speaking:
            self.seg_busy = False
        if self.flow.expired():
            self.log.append(('timeout', None))
        utterances = self.segmenter.feed(chunk)
        self.heard_end = self._recorded_end()
        if (self.peek and getattr(self.flow.local, 'trusted', False) and not utterances and self.segmenter.speaking
                and self.flow.until is None):
            peek = self.segmenter.take_peek()
            if peek is not None and not self._why(False):
                t0 = self.now()
                key = self._wake_key()
                kind, _ = self._unlocked(lambda u: self.flow.step(u, peek=True), sound.normalize(peek))
                if kind == 'wake' and self._wake_moved(key):  # 받아쓰는 동안 앱에서 끔: 대답하지 않는다
                    self.flow.until = None
                    self._trace('wake_changed', t0, ('wake_off',))
                    kind = None
                if kind == 'wake':
                    self.segmenter.reset()  # 이 말은 다 들었다 (끝 조용함을 더 기다리지 않음)
                    self._wake(t0, peek=True)
                    return
        if not utterances and self._roll_stop():
            return
        tail = self.stop_tail and bool(utterances)
        if self.stop_tail and (utterances or not self.segmenter.speaking):
            self.stop_tail = False
        return self._utterances(map(sound.normalize, utterances), busy, mark, tail)  # 작은 말은 키워서 받아쓰기 · 서버로

    def _utterances(self, utterances, busy, mark, tail):
        """끝난 말 (normalize 뒤) 들을 차례로 판정한다. 잠금을 쥔 채 부른다 (마이크 실 · 회색 확인 실)."""
        utterances = list(utterances)
        for i, utterance in enumerate(utterances):
            if self.full_job is not None:
                # 앞 말의 Whisper 판정 중: 정지는 빠른 글로 바로 (Whisper 를 기다리지 않음 · Codex 15:40 막음 1), 다른 말은 판정 뒤
                t0 = self.now()
                said, heard = self._unlocked(lambda u: self.flow.stop_heard(u, full=False), utterance)
                said = said and not self._echo_stop(heard, len(utterance) / 2 / WAKE_RATE)
                if said:
                    self._trace('stop', t0, ('whisper_pending',))
                    self._stop_now(heard)
                    return
                if self.full_job is not None:
                    self.full_job['held'].append(utterance)
                    continue
            why = self._why(tail and i == 0)
            self.seg_busy = busy
            # 깨움 대답 「네, 말씀하세요」 를 내는 동안 · 직후 (메아리) 에 끝난 말도 깨운 창 안이면 명령으로 듣는다
            # (팀장 12/07 03:34 「다음 명령에 무조건 행동」). 대답 메아리는 Flow.step 이 떼어 낸다 (strip_ack).
            ack_only = (why and set(why) <= {'echo', 'speaking'} and self.flow.until is not None
                        and (self.acking or self.now() < self.ack_echo_until))
            # 다시 연 창 (_reopen): 재안내 직후 (명령 스레드 대답 뒤 0.6 s · 그 사이 시작한 말) 의 말도 명령으로 듣는다
            # (Codex 3ede 막음 1: 재안내 끝 0.12 s 뒤 「엎드려」 가 정지만 판정으로 버려짐). 명령 스레드가 도는 중이면 아님.
            retry_ok = (why and set(why) <= {'echo', 'speaking', 'busy', 'seg_busy'} and self.flow.until is not None
                        and self.flow.until == self.reopen_until and not (self.worker is not None and self.worker.is_alive()))
            if why and not ack_only and not retry_ok:
                # 앞 명령이 서버를 기다리거나 움직이는 중: 마이크는 정지 말만 듣는다 (SF-02 · Codex P1). 다른 말은 버림.
                t0 = self.now()
                # 정지 판정은 빠른 글로 바로, Whisper 는 덤으로 따로 늦게 (기다리지 않음 · Codex 12/08 15:15 막음 2)
                said, heard = self._unlocked(lambda u: self.flow.stop_heard(u, full=False), utterance)
                said = said and not self._echo_stop(heard, len(utterance) / 2 / WAKE_RATE)
                if not said:
                    tail_heard = self._tail_stop(utterance)
                    said, heard = (True, tail_heard) if tail_heard is not None else (said, heard)
                self._trace('stop' if said else 'stop_only_ignored', t0, why)
                if said:
                    self._stop_now(heard)
                    return
                self._late_stop(utterance, t0, why)
                continue
            t0 = self.now()
            # 이 말을 듣는 동안의 세대 (받아쓰기 전). execute 에서 다르면 정지 말고는 버린다.
            key = self._wake_key()
            if not self.flow.trusted():
                # 빠른 받아쓰기가 없음 (Whisper 하나 · SenseVoice 꺼진 Dual): 판정 전체를 따로 실에서 (마이크는 막히지 않음 · Codex 15:47 막음 2)
                self._start_full(None, utterance, t0, key, mark)
                continue   # 같은 묶음의 다음 말도 위 정지 검사 · 쥐기를 거친다
            kind, audio = self._unlocked(lambda u: self.flow.step(u, defer=True), utterance)
            self.wake_ms = round((self.now() - t0) * 1000)  # 로봇 안 받아쓰기 시간 (기록용)
            if kind == 'defer':   # 표 밖 못 알아들은 말: Whisper 는 따로 실에서, 마이크는 계속 (빠른 글 정지는 바로)
                self._start_full(audio, utterance, t0, key, mark)
                continue
            if kind == 'whisper':   # 빠른 받아쓰기가 판독 도중 실패해 꺼짐: 그 말 전체를 따로 실에서 (Codex 15:53 막음 1)
                self._start_full(None, utterance, t0, key, mark)
                continue   # 같은 묶음의 다음 말도 빠른 정지 검사를 거친다 (Codex 15:47 막음 1)
            if self._act(kind, audio, utterance, t0, key, mark):
                return

    def _act(self, kind, audio, utterance, t0, key, mark):
        """판정 (Flow.step · apply) 을 행동으로. True 면 이 조각의 나머지 말은 버린다."""
        if kind in ('wake', 'command') and self._wake_moved(key):
            # 받아쓰는 동안 앱에서 깨움 듣기를 바꿈: 깨움 대답 · 명령을 내지 않는다 (정지 말은 Flow 가 'stop' 으로 먼저 가름)
            self.flow.until = None
            self._trace('wake_changed', t0, ('wake_off',))
            return False
        if kind in ('echo', 'ignore'):
            tail_heard = self._tail_stop(utterance)
            if tail_heard is not None:
                self._trace('stop', t0, ('tail',))
                self._stop_now(tail_heard)
                return True
        if kind != 'wake':
            self._trace(kind, t0, ())
        if kind == 'echo':
            return False
        if kind == 'wake':
            self._wake(t0)
            if ((self.flow.last or {}).get('alike') in SOUND_ALIKE_EXACT
                    and len(utterance) / 2 / WAKE_RATE > ALIKE_STOP_MIN_S):
                # 새 소리 비슷함 항목 (SOUND_ALIKE_EXACT) 으로 Whisper 없이 깬 말: 빠른 글이 놓친 정지를 Whisper 로 한 번 더 본다.
                # 18:37 Codex 주입: 빠른 글 「데이프폴」 · Whisper 「헤이 풋홀드 멈춰 주세요」 에서 기준판은 잠그고 표 판은 깨움만 했다.
                # 원래 표 항목 · 「헤이 풋홀드」 로 깬 말 · 「헤이 풋홀드」 하나 길이의 말은 보지 않는다 (Codex 18:51 막음 2: 일반 깨움마다
                # Whisper · Jetson 부하). 그 길이 안 「멈춰」 는 못 잡음을 받아들인다 (조정 19:08 · 시연 STOP 은 따로 말한 「멈춰」 가 주 경로)
                self._alike_stop(utterance, t0, key, mark)
            return True  # 같은 조각에서 끝난 나머지는 버림
        if kind == 'command':  # 서버 · 움직임은 다른 스레드에서: 그동안에도 마이크는 정지 말을 듣는다
            heard = (self.flow.last or {}).get('heard')
            self.cmd_ack_s = self.ack_s if (self.flow.last or {}).get('ack') else 0.0
            self.cmd_wake_key = key  # 명령 스레드는 한 번에 하나: handle 이 이 값을 본다
            self.worker = threading.Thread(target=self.handle, args=(audio, mark, heard), name='fh-voice-cmd', daemon=True)
            self.worker.start()
            return True
        if kind == 'stop':  # 정지 말: 서버에 묻지 않고 바로
            heard = (self.flow.last or {}).get('heard', '')
            if self._echo_stop(heard, len(utterance) / 2 / WAKE_RATE):
                return False
            self._stop_now(heard)
            return True
        return False

    def _start_full(self, pending, utterance, t0, key, mark):
        """표 밖 말의 Whisper 판정을 따로 실에서. 그동안 끝난 말은 빠른 글 정지만 바로 보고 나머지는 쥔다 (_utterances).
        돌아온 결과의 깨움 · 이동 · 동작은 그새 정지 (stop_gen) · 조종권 · 깨움 설정이 바뀌었으면 버린다 (Codex 15:40 막음 1)."""
        job = {'pending': pending, 'utterance': utterance, 't0': t0, 'key': key, 'mark': mark,
               'stop_gen': self.stop_gen, 'held': []}
        self.full_job = job
        thread = threading.Thread(target=self._full_run, args=(job,), name='fh-voice-full', daemon=True)
        thread.start()
        self._unlocked(thread.join, WHISPER_WAIT_S)   # 짧은 판정은 여기서 끝남 (차례 그대로) · 긴 Whisper 는 마이크를 막지 않음

    def _full_run(self, job):
        try:
            if job['pending'] is None:
                # 빠른 받아쓰기 없음: 받아쓰기만 여기서 (Flow 상태는 건드리지 않음). 판정 (Flow.step) 은 _full_done 이 잠금 안에서
                # 이 일이 아직 유효할 때만 (취소된 일의 늦은 깨움이 창을 다시 열지 않게 · Codex 15:53 막음 2)
                job['heard'] = heard = self.flow.hear(job['utterance'])
                kind = 'stop' if self.flow.stop_in(heard, job['utterance']) else 'command'   # 잠정: 쥔 말 Whisper 정지 검사용
                last, again = {'heard': heard, 'score': None}, None
            else:
                kind, last, again = self.flow.finish(job['pending'])
        except Exception:
            log.exception('voice whisper check failed')
            kind, last, again = 'ignore', None, None
        # 깨움 · 명령을 내기 전에 그동안 쥔 말이 정지인지 Whisper 로 끝까지 본다 (빠른 글이 「멈춰」 를 「먼저」 로 · Codex 15:47 막음 1).
        # 잠금 밖에서 보므로 마이크는 계속 듣고 (빠른 글 정지는 바로) 새 말은 쥔다. 다 본 뒤 잠금 안에서 쥔 말이 늘지 않았을 때만 낸다
        checked, stop = 0, None
        while True:
            with self.lock:
                todo = job['held'][checked:] if self.full_job is job and kind in ('wake', 'command') else []
                if not todo or stop is not None:
                    if stop is not None:
                        if self.full_job is job:
                            self.full_job = None
                        self.flow.until = None
                        self._trace('stop', job['t0'], ('held_whisper',))
                        self._stop_now(stop)
                        return
                    self._full_done(job, kind, last, again, checked)
                    return
            for utterance in todo:
                said, heard = self.flow.stop_full(utterance)
                checked += 1
                if said:
                    with self.lock:
                        if not self._echo_stop(heard, len(utterance) / 2 / WAKE_RATE):
                            stop = heard
                    if stop is not None:
                        break

    def _full_done(self, job, kind, last, again, checked=0):
        current = self.full_job is job
        if current:
            self.full_job = None
        held = job['held']
        if kind == 'stop':   # 정지는 늦게 와도 · 일이 버려졌어도 버리지 않는다 (메아리 판정만 보통 길과 같게)
            heard = (last or {}).get('heard', '')
            if not self._echo_stop(heard, len(job['utterance']) / 2 / WAKE_RATE):
                self.flow.until = None
                self._trace('stop', job['t0'], ('whisper',))
                self._stop_now(heard)
                return
            kind = 'ignore'
        if not current:
            return   # 조종권 · 깨움 설정이 바뀌어 버린 일: 깨움 · 명령 · 쥔 말 모두 버림
        whole = job['pending'] is None
        if (kind in ('wake', 'command') or whole) and (self.stop_gen != job['stop_gen'] or self._mark_now() != job['mark']):
            # 그새 정지 (빠른 글) · 조종권 바뀜: Whisper 가 늦게 낸 깨움 · 이동 · 동작은 버린다 (Flow 에 쓰기 전에)
            self.flow.until = None
            self._trace('whisper_dropped', job['t0'], ('stopped',) if self.stop_gen != job['stop_gen'] else ('mark',))
            kind, whole = 'ignore', False
            audio = None
        elif whole:   # 아직 유효한 일만 Flow 에 쓴다 (받아쓴 글로 · 받아쓰기를 다시 부르지 않음)
            kind, audio = self.flow.step(job['utterance'], heard=job.get('heard'))
        else:
            kind, audio = self.flow.apply(job['pending'], kind, last if kind != 'ignore' else None, again)
        done = self._act(kind, audio, job['utterance'], job['t0'], job['key'], job['mark'])
        if held and not (done and kind == 'command'):
            self._utterances(held, self._busy(), self._mark_now(), False)
        elif held:   # 한 호흡 명령이 돎: 쥔 말은 정지만 (빠른 글 · Whisper 모두 이미 봄, 남은 것만 덤)
            for utterance in held[checked:]:
                self._late_stop(utterance, job['t0'], ('held',))

    def _alike_stop(self, utterance, t0, key, mark):
        """표로 깬 말의 Whisper 정지 확인을 따로 실에서. 판독이 끝날 때까지 다음 말은 빠른 글 정지만 바로 보고 나머지는 쥔다
        (full_job 과 같은 길 · _utterances). STOP 이면 잠그고 쥔 말은 버리고, 아니면 쥔 말을 그때 차례로 판정한다
        (Codex 18:51 막음 1: 판독 1.4 s 동안 「앞으로 가」 가 먼저 나가 951 ms 전진 뒤 잠김)."""
        job = {'pending': None, 'utterance': utterance, 't0': t0, 'key': key, 'mark': mark,
               'stop_gen': self.stop_gen, 'held': [], 'alike': True}
        self.full_job = job
        thread = threading.Thread(target=self._alike_stop_run, args=(job,), name='fh-voice-stop2', daemon=True)
        self.late = [t for t in self.late if t.is_alive()] + [thread]
        thread.start()
        self._unlocked(thread.join, WHISPER_WAIT_S)

    def _alike_stop_run(self, job):
        try:
            said, heard = self.flow.stop_full(job['utterance']) if self.flow.whisper() is not None else (False, '')
        except Exception:
            log.exception('voice late stop check failed')
            said, heard = False, ''
        with self.lock:
            current = self.full_job is job
            if current:
                self.full_job = None
            if said and self.stop_gen == job['stop_gen'] and not self._echo_stop(heard, len(job['utterance']) / 2 / WAKE_RATE):
                self.flow.until = None
                self._trace('stop', job['t0'], ('alike', 'late'))
                self._stop_now(heard)
                return   # 쥔 말 (다음 명령) 은 버린다
            if current and job['held']:   # 조종권 · 깨움 설정이 바뀌어 버린 일이면 쥔 말도 버림 (_full_done 과 같게)
                self._utterances(job['held'], self._busy(), self._mark_now(), False)

    def _late_stop(self, utterance, t0, why, short_only=True):
        """정지 덤: 빠른 글이 놓친 「멈춰」 를 Whisper 로 따로 실에서 한 번 더 보고, 맞으면 그때 정지 (판정을 기다리는 길은 없음 ·
        Codex 12/08 15:15 막음 2). 정지만 낸다 (명령 · 깨움은 내지 않음). 빠른 받아쓰기가 꺼졌으면 긴 말도 본다 (그때는 이것뿐)."""
        if self.flow.whisper() is None:
            return
        if short_only and self.flow.trusted() and len(utterance) / 2 / WAKE_RATE > STOP_FULL_MAX_S:
            return
        self.late = [t for t in self.late if t.is_alive()]
        thread = threading.Thread(target=self._late_stop_run, args=(utterance, t0, tuple(why), getattr(self, 'stop_gen', 0)), name='fh-voice-stop2', daemon=True)
        self.late.append(thread)
        thread.start()
        self._unlocked(thread.join, WHISPER_WAIT_S)   # 짧으면 차례 그대로 · 긴 Whisper 는 기다리지 않음

    def _late_stop_run(self, utterance, t0, why, gen):
        try:
            said, heard = self.flow.stop_full(utterance)
        except Exception:
            log.exception('voice late stop check failed')
            return
        if not said:
            return
        with self.lock:
            if getattr(self, 'stop_gen', 0) != gen:
                return   # 이 말 뒤로 이미 정지함 (꼬리 Whisper 등): 두 번 내지 않는다 (Codex 15:53)
            if self._echo_stop(heard, len(utterance) / 2 / WAKE_RATE):
                return
            self.flow.until = None
            self._trace('stop', t0, (*why, 'late'))
            self._stop_now(heard)

    def _roll_stop(self):
        """말 도중 ROLL_S 마다 끝 ROLL_WINDOW_S 를 빠른 받아쓰기로 보고 정지 낱말이면 말 끝을 기다리지 않고 바로 정지
        (Codex 12/07 10:06: 긴 말 끝 「멈춰」 가 말 끝 · 받아쓰기 끝을 기다려 23 ~ 28 s 늦게 잠김). 로봇이 지금 내는 말 안의 글이면 아님."""
        seg = self.segmenter
        if not (self.peek and seg.speaking and getattr(self.flow.local, 'trusted', False)):
            self.roll_at = 0
            return False
        n = len(seg.frames)
        if n < self.roll_at:
            self.roll_at = 0
        if n * FRAME_S < ROLL_MIN_S or (n - self.roll_at) * FRAME_S < ROLL_S:
            return False
        self.roll_at = n
        t0 = self.now()
        heard = self._unlocked(self.flow._quick, sound.normalize(seg.tail(ROLL_WINDOW_S)))   # 빠른 것만 (실패해도 Whisper 로 안 넘어감)
        if not (stop_said(heard, self.flow.names, self.flow.threshold) and not self.flow.own_echo(heard, partial=True)):
            return False
        if self._echo_stop(heard, ROLL_WINDOW_S):
            # 메아리로 버린 조각은 듣던 말에서 뗀다: 안내 말끝에 겹친 사람 「정지」 가 안내 글 전체에 묻혀 정지 낱말로 끝나지
            # 않게 되는 것 (r3 는 메아리를 정지로 받으며 비워 우연히 따로 들었다 · Codex VERIFY-2101-R2 막음 1)
            seg.drop_heard(ROLL_KEEP_S)
            self.roll_at = len(seg.frames)
            return False
        seg.reset()
        self.roll_at = 0
        self.flow.until = None
        self._trace('stop_early', t0, self._why(False))
        self._stop_now(heard)
        return True

    def _wake_on(self):
        get = getattr(self.actor, 'voice_wake', None)
        on = get() if get is not None else None
        return self.wake_default if on is None else on

    def _wake_key(self):
        """(깨움 듣기, 바뀐 횟수). 끄고 곧 다시 켜도 횟수가 달라 그 전 말은 버린다."""
        gen = getattr(self.actor, 'voice_wake_gen', None)
        return self._wake_on(), gen() if gen is not None else 0

    def _wake_moved(self, key):
        return key is not None and self._wake_key() != key

    def _wake_dropped(self):
        """깨움 듣기가 이 말을 처리하는 동안 바뀜: 대답 · 안내음 · 움직임 없이 버린다."""
        log.warning('voice utterance dropped: robot wake changed while it was being handled')
        self.log.append(('command', 'wake_changed'))
        return 'wake_changed'

    def _why(self, tail):
        """이 말을 정지만 볼 까닭들 (빈 목록이면 보통 판정). wake_off: 앱에서 깨움 듣기를 끔 (정지 말만 듣고 대답 · 안내음 없음)."""
        return [name for name, on in (
            ('wake_off', not self._wake_on()),
            ('echo', self.now() < self.echo_until), ('speaking', self._speaking()), ('seg_busy', self.seg_busy),
            ('busy', self._busy()), ('backlog', self.stop_only_backlog > 0), ('tail', tail)) if on]

    def _wake(self, t0, peek=False):
        """깨움: 미리 만든 「네, 말씀하세요」 (앞 조용함 뗌) 를 줄 맨 앞에 (urgent · 사람 STOP 말은 끊지 않음).
        깨운 창은 지금 열고 (대답 길이 + listen_s), 대답 동안 끝난 말도 명령으로 듣는다 (팀장 12/07 03:34 「1 초 안 · 무조건 행동」)."""
        self.wake_ms = round((self.now() - t0) * 1000)
        log.warning('voice wake heard (%d ms%s)', self.wake_ms, ' early' if peek else '')  # 실기 확인용 (받아쓴 글은 아래 _trace 줄)
        self.log.append(('wake', self.flow.last))
        self._trace('wake', t0, ())
        if self._to_app('wake'):
            self._played(False, True)
            self._wake_done(True)
            return
        pcm = self.replies.pcm('wake', chime=True)
        pcm = sound.trim_lead(pcm) if pcm else pcm
        self.ack_s = len(pcm or b'') / 2 / sound.RATE
        self.flow.until = self.now() + self.ack_s + self.flow.listen_s
        self.acking = True
        if not self._play(pcm, done=self._wake_done, urgent=True):
            self.acking = False

    def _wake_done(self, ok):
        """「네」 가 끝남 (_played 뒤 · 스피커 실일 수 있음). 그새 창이 닫혔으면 (정지 · 조종권 바뀜 · 이미 명령을 들음) 열지 않는다.
        내지 못했으면 (스피커 거절 · 정지가 줄을 비움) 사람은 「네」 를 못 들었으니 창을 닫는다."""
        with self.lock:
            self.acking = False
            self.ack_echo_until = self.now() + 0.6
            if self.flow.until is not None:
                self.flow.until = max(self.flow.until, self.now() + self.flow.listen_s) if ok else None
            log.warning('voice wake ack played=%s window=%s', ok, self._window())

    def _window(self):
        until = self.flow.until
        return 'closed' if until is None else 'ack' if until == float('inf') else f'{max(0., until - self.now()):.1f}s'

    def _trace(self, kind, t0, why):
        """말 하나마다 한 줄: 받아쓰기 시간 · 쌓인 마이크 소리 · 정지만 까닭 · 깨운 창.
        Go2 X 12/03 21:19 팀장: 깨움 대답이 3 초 · 5~7 초 · 무반응으로 섞이는데 기록에 깨움 줄만 있어 까닭을 잴 수 없었다.
        깨움 판정 (Flow.step) 줄에는 그 판정에 쓴 받아쓴 글을 짧게 붙인다 (_heard_note · 12/07 16:49 · 예전 mai 22:36 「글 안 남김」 을 이 줄만 바꿈)."""
        backlog = getattr(self.io, 'backlog_s', None)
        try:
            lag = f'{backlog():.1f}' if callable(backlog) else '-'
        except Exception:
            lag = '-'
        log.warning('voice utterance kind=%s stt_ms=%d backlog_s=%s stop_only=%s window=%s%s',
                    kind, round((self.now() - t0) * 1000), lag, ','.join(why) or '-', self._window(), self._heard_note())

    def _heard_note(self):
        """깨움 판정에 쓴 받아쓴 글 (Flow.heard_log) 을 한 번만 붙일 꼬리. 글마다 HEARD_LOG_CHARS 자 · HEARD_LOG_TEXTS 개까지.
        실기에서 SenseVoice 가 「헤이 풋홀드」 를 어떻게 적는지 보고 별칭 (SENSE_ALIASES) 을 더하려고 (팀장 12/07 16:49)."""
        texts = getattr(self.flow, 'heard_log', None)
        if not texts:
            return ''
        self.flow.heard_log = None
        fast, full = texts

        def cut(text):
            return re.sub(r'\s+', ' ', str(text or ''))[:HEARD_LOG_CHARS]
        note = ' fast=' + '|'.join(cut(t) for t in list(fast)[:HEARD_LOG_TEXTS])
        return note + ('' if full is None else ' whisper=' + cut(full))

    def _latched(self):
        try:
            return bool(self.actor.cues().get('latch'))
        except Exception:
            return False

    def _stop_now(self, heard):
        # 이미 정지 잠금이면 잠금만 지키고 정지 대답을 다시 내지 않는다: 대답의 메아리가 또 정지를 부르는 고리를 끊는다
        # (Go2 X 12/07 13:58 ~ 14:02 stop_gen 3 → 57 · mai 14:33). 사람 STOP 은 그대로 정지 (execute) 를 한다.
        self.stop_gen = getattr(self, "stop_gen", 0) + 1   # 이 정지 앞에 시작한 Whisper 판정의 깨움 · 이동 · 동작은 버린다 (_full_done)
        again = self._latched()
        outcome = self._on_loop(self.actor.execute({'transcript': heard, 'command': 'stop'}))  # 정지가 먼저, 소리는 그 뒤
        self.log.append(('command', outcome))
        if again and outcome == 'stopped':
            log.warning('voice stop while already latched: no reply')
            if self.speaker is not None:
                self.speaker.clear()
            self._watch(speak=False)
            return
        if self.speaker is not None:
            self.speaker.clear()  # 정지 전에 줄 선 말 (동작 말 · 알아들음 등) 은 정지 뒤에 내지 않는다
        self.say(outcome, REPLY.get(outcome, 'error'))
        self._watch(speak=False)  # 이 정지는 방금 대답함: 알림 말 「정지했습니다」 를 겹쳐 내지 않는다

    def run(self):
        try:
            for chunk in self.io.chunks():
                if self.closed:
                    break
                self.feed(chunk)
        except Exception:
            log.exception('voice input stopped')
        finally:
            if self.worker is not None:
                self.worker.join(self.timeout_s + 5)
            if self.speaker is not None:
                self.speaker.close()
            self.io.close()

    def close(self):
        self.closed = True


PAIR_GAP_S, DIGIT_GAP_S = 0.8, 0.8  # 「등록 코드」 뒤 · 숫자 사이 쉼 (12/04 19:5x 실기: 폰 입력 5 번 모두 틀림 · 0.25 가 너무 빠른 것으로 추정 · 팀장 「천천히」)


def pair_code_pcm(replies, code):
    """「등록 코드」 + 숫자 한 자씩 (digit-N.wav) 을 이은 PCM. 코드가 숫자만이 아니거나 파일이 하나라도 없으면 None."""
    if not isinstance(code, str) or not re.fullmatch(r'[0-9]{1,12}', code):
        return None
    parts = [replies.pcm('pair-code', chime=False)] + [replies.pcm(f'digit-{d}', chime=False) for d in code]
    if any(p is None for p in parts):
        return None
    gap, digit_gap = sound.tones((0, PAIR_GAP_S)), sound.tones((0, DIGIT_GAP_S))
    return parts[0] + gap + digit_gap.join(parts[1:])


def speaker(env):
    """페어링 중 (음성 Runner 가 아직 없음) 소리만 낼 길. 본체는 audiohub 손님만 (마이크 구독 · 몸 요청 없음)."""
    kind = env.get('FOOTHOLD_VOICE_IO', 'go2')
    if kind == 'go2':
        from .go2_dds import Hub, sdk_open
        return Hub(sdk_open(env.get('FOOTHOLD_VOICE_NIC', 'enP8p1s0'))[0])
    if kind == 'alsa':
        return sound.Alsa(env.get('FOOTHOLD_VOICE_CAPTURE', 'default'), env.get('FOOTHOLD_VOICE_PLAYBACK', 'default'))
    if kind == 'spool':
        return sound.Spool(env['FOOTHOLD_VOICE_SPOOL'])
    raise ValueError('pair-code speaker: unsupported FOOTHOLD_VOICE_IO')


def _announce(env, pcm, what, speaker_factory):
    """페어링 중 (음성 Runner 가 아직 없음) 본체 스피커로 한 번. 음성이 꺼짐 (FOOTHOLD_VOICE_NAME 없음) · 파일 없음이면
    None. 스피커가 안 되면 한 줄만 남기고 부르는 쪽은 그대로. 소리를 내는 스레드를 돌려준다."""
    if pcm is None:
        log.info('voice %s: no sound file or bad value; not spoken', what)
        return None

    def run():
        try:
            speaker_factory(env).play(pcm)
        except Exception as error:
            log.warning('voice %s failed: %s', what, type(error).__name__)
    thread = threading.Thread(target=run, name='fh-voice-pair', daemon=True)
    thread.start()
    return thread


def _voice_on(env):
    return bool([n for n in env.get('FOOTHOLD_VOICE_NAME', '').split(',') if n.strip()])


def announce_pair_code(env, code, *, speaker_factory=speaker):
    """setup connect 가 페어링 코드를 받으면 본체 스피커로 「등록 코드, 3, 0, 5 …」 한 번 (화면 없는 Jetson).
    파일이 없거나 스피커가 안 되면 한 줄만 남기고 페어링은 그대로. 코드 값은 기록에 남기지 않는다."""
    if not setup_voice_on(env):
        return None
    pcm = pair_code_pcm(sound.Replies(env.get('FOOTHOLD_VOICE_REPLIES')), code)
    return _announce(env, pcm, 'pair-code', speaker_factory)


def announce_pair_failed(env, *, speaker_factory=speaker):
    """setup connect 의 페어링이 실패 (서버 거절 · 만료 · 이미 쓰임) 한 순간 「등록을 실패했습니다. 다시 시도해 주세요.」 한 번.
    등록 성공은 이 길이 아니라 페어링을 마친 프로세스의 Runner.registered() 가 로봇 상태가 신선해지면 낸다."""
    return announce_setup(env, 'pair-failed', speaker_factory=speaker_factory)


# 설치 QR (폰 화면 → 앞 카메라) 순간의 말. 등록 마침 (registered) 은 Runner.registered() 가 낸다.
# qr-show.wav 가 없는 옛 소리 묶음은 qr-failed 「… QR 코드를 다시 보여 주세요」 로 (새 목소리를 만들지 않음).
# 12/04 18:45 팀장: 등록 전 기다림은 「QR 등록 대기 중입니다. 카메라에 QR 을 보여 주세요.」 (qr-wait), 읽음은 「QR 을 읽었습니다.
# 등록 중입니다.」 (qr-read), 끝은 「로봇이 풋홀드에 등록되었습니다」 (registered). 새 파일이 없는 옛 묶음은 앞 말로.
SETUP_FALLBACK = {'qr-show': ('qr-wait', 'qr-show', 'qr-failed'), 'qr-seen': ('qr-read', 'qr-seen')}
SETUP_CUES = ('qr-show', 'qr-seen', 'qr-failed', 'wifi-connecting', 'wifi-ok', 'wifi-failed', 'pair-failed', 'registered',
              # 12/04 19:08 팀장: 앞 카메라 QR 읽기 형편 (setup.pairing._qr_diag). 파일이 없으면 말 없이 기록만
              'qr-none', 'qr-closer', 'qr-unread', 'qr-other', 'camera-retry',
              # 19:13 팀장: 위치 안내 (setup.pairing.qr_hint)
              'qr-farther', 'qr-up', 'qr-down', 'qr-left', 'qr-right', 'qr-blur')


def setup_voice_on(env):
    """설치 · 등록 말: 음성 (FOOTHOLD_VOICE_NAME) 이 켜졌거나, 묶음 launch.py 가 FOOTHOLD_SETUP_VOICE=1 을 준 때 (12/04:
    조선대 EDU 는 음성 덧붙임 설정 없이 깔려 등록 전 말을 하나도 내지 않았다). 본체 스피커 길은 DDS audiohub (키 · WebRTC 없음)."""
    return _voice_on(env) or env.get('FOOTHOLD_SETUP_VOICE') == '1'


def announce_setup(env, name, *, speaker_factory=speaker):
    """설치 · 등록 중 (음성 Runner 가 아직 없음) 정해진 말 하나를 본체 스피커로 한 번. 음성이 꺼져 있으면 None."""
    if name not in SETUP_CUES:
        raise ValueError('unknown setup cue')
    if not setup_voice_on(env):
        return None
    pcm = sound.Replies(env.get('FOOTHOLD_VOICE_REPLIES')).pcm(*SETUP_FALLBACK.get(name, (name,)), chime=False)
    return _announce(env, pcm, name, speaker_factory)


def make_io(env, report=lambda source, code: None):
    kind = env.get('FOOTHOLD_VOICE_IO', 'go2')
    if kind == 'go2':  # 본체 DDS (키 없음 · 11/29 실기 스피커 확인). WebRTC 길은 go2webrtc
        from .go2_dds import Go2Dds
        return Go2Dds(env.get('FOOTHOLD_VOICE_NIC', 'enP8p1s0'), report=report)
    if kind == 'go2webrtc':
        from .go2_webrtc import Go2Voice
        return Go2Voice(env.get('FOOTHOLD_VOICE_GO2_IP', '192.168.123.161'),
                        key_file=env.get('FOOTHOLD_GO2_AES_KEY_FILE'), report=report)
    if kind == 'alsa':
        return sound.Alsa(env.get('FOOTHOLD_VOICE_CAPTURE', 'default'), env.get('FOOTHOLD_VOICE_PLAYBACK', 'default'))
    if kind == 'spool':
        return sound.Spool(env['FOOTHOLD_VOICE_SPOOL'])
    raise ValueError('FOOTHOLD_VOICE_IO must be go2, go2webrtc, alsa or spool')


class ServerSTT:
    """로봇 안 받아쓰기 대신 서버 받아쓰기 (mai 11/29 21:55 · Jetson 에 faster-whisper 가 없을 때의 기본).
    한 말을 서버 /api/v1/agent/voice 로 한 번 보내 글을 받고 (깨움 · 정지 판정), 같은 말의 명령 처리 (Runner.handle)
    는 받아 둔 결과를 그대로 쓴다 (send). 서버에 못 닿으면 아무것도 못 들은 것으로 (움직이지 않음)."""

    def __init__(self, relay, keep=4):
        self.relay, self.keep = relay, keep
        self.cache = {}
        self.lock = threading.Lock()

    def __call__(self, pcm):
        try:
            return str(self.send(sound.to_wav(pcm), keep=True).get('transcript', ''))
        except RelayError:
            return ''

    def send(self, wav, keep=False):
        key = hashlib.sha256(wav).digest()
        with self.lock:
            hit = self.cache.pop(key, None)
        if hit is not None:
            return hit
        result = self.relay(wav)
        if keep:
            with self.lock:
                self.cache[key] = result
                while len(self.cache) > self.keep:
                    self.cache.pop(next(iter(self.cache)))
        return result


def _deaf(pcm):
    """알림 말만 (cue-only) Runner 의 받아쓰기: 아무것도 듣지 않는다 (소리를 어디에도 올리지 않음)."""
    return ''


def attach(hub, env, *, token, ws_url, loop=None, actor=None, app_reply=None):
    """FOOTHOLD_VOICE_NAME 이 있으면 음성 스레드를 띄우고 Runner 를 돌려준다.
    이름이 없거나 받아쓰기 모델이 없어도 설치 · 등록 말이 켜진 (setup_voice_on) 기체는 알림 말만 내는 Runner 를 띄운다
    (켜짐 인사 · 리모컨 · 정지 · 일어섬 말). 12/04 조선대: 묶음 업데이트가 ~/foothold-robot 을 통째로 옮기고 새 venv 를 묶음 바퀴로만
    만들어 faster-whisper 가 빠짐 (Go2 X) · EDU 는 이름 설정이 없음 → 둘 다 Runner 가 안 떠 「풋홀드 준비됐습니다」 가 사라짐.
    둘 다 아니면 None. actor: 설치 길 (setup runtime) 은 SessionActor (Hub 없음 · 서버가 조종권 주인). 없으면 Hub 의 Actor (서버로 올리는 명령은 Relay.command).
    app_reply(cue): go2_direct 길에서 대답을 앱으로 보낼지 (True 면 본체 스피커로 내지 않음)."""
    names = [n.strip() for n in env.get('FOOTHOLD_VOICE_NAME', '').split(',') if n.strip()]
    if not names and not setup_voice_on(env):
        return None
    loop = loop or asyncio.get_running_loop()
    origin = env.get('FOOTHOLD_VOICE_ORIGIN') or origin_from_ws(ws_url)
    relay = Relay(origin, token, names=names)
    commands = relay  # 서버로 올리는 명령 (ServerSTT 로 바꿔도 같은 Relay)
    mode = env.get('FOOTHOLD_VOICE_STT', 'auto')  # auto: 로봇 안 모델이 있으면 그것 (정지가 서버를 기다리지 않음 · Codex 7 차 P1)
    # 로봇 안 받아쓰기: SenseVoice (빠름 · sherpa-onnx) 와 Whisper small (정확 · 예전 길) 이 둘 다 있으면 Dual (빠른 것 먼저).
    # auto · local: 있는 것을 다 씀 (Go2 X zz-voice-a25.conf 는 local). sensevoice: SenseVoice 만. whisper: Whisper 만.
    local = fast = full = None
    stt_thread = None
    if names and mode in ('auto', 'local', 'sensevoice'):
        # 12/05: SenseVoice (sherpa-onnx) 가 깔려 있으면 먼저.
        try:
            fast = SenseVoice(env.get('FOOTHOLD_VOICE_SENSE_MODEL', SENSE_VOICE_MODEL),
                              threads=int(env.get('FOOTHOLD_VOICE_THREADS', '1')))
            stt_thread = fast.thread = SttThread(stt_cpus(env),
                                                 env.get('FOOTHOLD_VOICE_STT_NICE', STT_NICE))
            names = sense_names(names)
            relay = commands = Relay(origin, token, names=names)  # 서버도 같은 별칭으로 이름을 빼고 명령을 고른다
        except (ImportError, FileNotFoundError) as error:
            fast = None
            log.warning('voice sense model unavailable (%s): whisper only', type(error).__name__)
    if names and mode in ('auto', 'local', 'whisper'):
        try:
            full = Local(env.get('FOOTHOLD_VOICE_WAKE_MODEL', WHISPER_MODEL), names,
                         threads=int(env.get('FOOTHOLD_VOICE_THREADS', '2')),
                         decide_frames=env.get('FOOTHOLD_VOICE_DECIDE_FRAMES', DECIDE_FRAMES))
            # 받아쓰기는 따로 실 · 기본 nice 0 (STT_NICE: +5 는 깨움 대답을 늦춰 되돌림, 환경 변수로 조절)
            # · 코어는 foothold_agent/cores.py 표의 STT (에이전트 I/O 0-1). 4-7 은 실시간
            # 제어 · 감지 (C++ 감지 5-7 · 깊이 다리 6 · D435i 5), 2-3 은 Point-LIO 자리라 피한다 (Codex 12/03 22:07 반려).
            # 빈 값이면 묶지 않음. 마이크 실 (FOOTHOLD_VOICE_CPUS) 은 그대로. SenseVoice 와 같은 실 (차례로).
            # 12/08 (Codex 막음 5): Whisper 는 SenseVoice 와 다른 실. 회색 깨움 확인 (약 2.5 s) 동안에도 빠른 글의 정지 판정이
            # Whisper 뒤에 줄 서지 않게 (같은 코어 0-1 을 나눠 쓴다)
            full.thread = SttThread(stt_cpus(env), env.get('FOOTHOLD_VOICE_STT_NICE', STT_NICE))
        except (ImportError, FileNotFoundError) as error:
            # local 을 명시해도 (Go2 X zz-voice-a25.conf) 모델이 없으면 예외로 음성 전체를 끄지 않고 알림 말만 남긴다 (12/05:
            # 묶음 업데이트로 faster-whisper 가 빠져 「VOICE start_failed type=ImportError」 · 켜짐 인사도 사라짐)
            if mode in ('local', 'whisper') and fast is None:
                log.error('voice wake model unavailable with FOOTHOLD_VOICE_STT=%s: %s', mode, type(error).__name__)
    if fast is not None and full is not None:
        local = Dual(fast, full)
    else:
        local = fast or full

    def warm_full():
        # Whisper 도 켤 때 올린다 (18:07: 첫 재판독이 로딩까지 2.2 ~ 2.5 s). 실패해도 첫 말에서 예전처럼 다시 올린다.
        # 기본은 끔 (18:21 조정: 효과 2174 → 1735 ms 로 작고 Jetson 메모리 +480 MB (PC 잼) 를 재지 않음). FOOTHOLD_VOICE_WHISPER_PRELOAD=1 일 때만.
        if full is None or local is fast or env.get('FOOTHOLD_VOICE_WHISPER_PRELOAD', '0') != '1':
            return
        try:
            full.load()
        except Exception as error:
            log.error('voice wake model failed to preload: %s', type(error).__name__)

    if fast is None:
        threading.Thread(target=warm_full, name='fh-voice-warm', daemon=True).start()
    else:
        sense_dir = fast.model_dir

        def warm():
            # sha 가 묶음 lock 과 다르면 쓰지 않는다 (Whisper 가 있으면 그것만). 같으면 모델을 미리 올린다
            # (첫 말에서 올리면 그 말이 4 s 늦음 · 12/05 시뮬 첫 말 3.9 s)
            if not sense_model_ok(sense_dir):
                log.error('voice sense model sha256 differs from the bundle lock')
                if isinstance(local, Dual):
                    local.off('sha256')
                return
            try:
                fast(b'\0\0' * 1600)
            except Exception as error:
                log.error('voice sense model failed to load: %s', type(error).__name__)
                if isinstance(local, Dual):
                    local.off(type(error).__name__)
            finally:
                warm_full()   # SenseVoice 다음 차례로 (빠른 길 준비가 먼저)
        threading.Thread(target=warm, name='fh-voice-warm', daemon=True).start()
    if names:   # 켤 때 무엇으로 듣는지 한 줄 (앱 · 기록에서 바로 확인)
        log.warning('voice stt=%s', 'sensevoice+whisper' if isinstance(local, Dual) else
                    'sensevoice' if local is fast and fast is not None else 'whisper' if full is not None else
                    'server' if mode == 'server' else 'none')
    if not names or (local is None and mode != 'server'):
        # 이름이 없거나 로봇 안 모델이 없음: 깨우기 전 말을 서버로 올리지 않는다 (개인 정보 · 설정에서 server 를 명시했을 때만 · mai 22:17).
        # 알아듣기는 끄고 알림 말만 낸다 (켜짐 인사 등이 받아쓰기 모델에 묶여 사라지지 않게 · 12/05).
        if names:
            loop.call_soon_threadsafe((actor or Actor(hub, forward=relay.command)).source, 'app', 'no_model')
            log.warning('voice off: no wake model (set FOOTHOLD_VOICE_STT=server to upload speech); cues only')
        else:
            log.warning('voice names unset: cues only')
        local, names = _deaf, []
    elif local is None:  # server 명시: 서버 받아쓰기 (한 말에 서버 한 번)
        local = ServerSTT(relay)
        relay = local.send
    actor = actor or Actor(hub, forward=commands.command)

    def report(source, code):  # 소리 스레드 → Hub 루프 (본체 소리를 못 쓰면 앱에 까닭)
        loop.call_soon_threadsafe(actor.source, source, code)
    folder = env.get('FOOTHOLD_VOICE_REPLIES')
    if not folder or not os.path.isdir(folder):  # 말소리 묶음 폴더가 없음: 대답은 묶음 소리 · 알림 말은 기록만 (경로는 남기지 않음)
        log.warning('voice replies folder missing: chimes only (FOOTHOLD_VOICE_REPLIES)')
    runner = Runner(make_io(env, report), Flow(local, names, now=time.monotonic,
                                               threshold=float(env.get('FOOTHOLD_VOICE_THRESHOLD', '0.75'))),
                    relay, actor, loop, replies=sound.Replies(folder), ready_delay_s=READY_BOOT_DELAY_S,
                    speaker_thread=True, app_reply=app_reply, wake_default=True)
    cpus, nice = env.get('FOOTHOLD_VOICE_CPUS'), env.get('FOOTHOLD_VOICE_NICE')

    def run():
        pin(cpus, nice)  # 받아쓰기 · 말 자르기 스레드만 (명령 스레드는 여기서 생겨 같은 묶음을 물려받음)
        runner.run()
    threading.Thread(target=run, name='fh-voice', daemon=True).start()
    # 악수 · 하트는 말 먼저 → 동작 (go2_direct.actions SAY_FIRST). hub 와 상관없이 모듈 값으로: setup 길은 hub 가 None 이고
    # 연결마다 Go2Sink 를 새로 만든다 (12/09 22:10 실기)
    from foothold_agent.go2_direct import actions as go2_actions
    go2_actions.SAY_HOOK = runner.say_first
    log.warning('voice listening for %d name(s) via %s', len(names), env.get('FOOTHOLD_VOICE_IO', 'go2'))  # 켜짐 기록에 남게
    return runner
