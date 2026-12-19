"""에이전트 본체 스피커 말소리 묶음 (FOOTHOLD_VOICE_REPLIES 폴더에 넣는 <이름>.wav).

만든 길 (12/03 05:48 팀장 「FOOTHOLD 남자 음성, 전에 음성으로」): 11/30 판과 같은 facebook/mms-tts-kor (VITS 남자 목소리,
transformers, 이 기기 캐시만) · speaking_rate 1.3 · 앞뒤 자르기 앞 800 · 뒤 1600 표본 · ready 는 씨앗 7 (Jetson 에 깔려 있던
11/30 ready.wav 와 바이트까지 같게 다시 만들어짐을 확인). 주의: 이 모델 가중치는 CC-BY-NC 4.0 (비상업). 11/30 23:32 mai 가
그 까닭으로 MeloTTS (여자 목소리) 로 바꿨던 것을 팀장 지시로 되돌림. 납품 전 라이선스 결정 필요.
MeloTTS 길 (main_melo) 은 남겨 둔다.
형식: 44.1 kHz 출력 → 16 kHz mono s16 · 앞뒤 조용한 곳 잘라 냄 · -12 LUFS · true peak -1 dBTP 아래 (12/03 05:25 크기 고침, 아래 level)
· 앞 200 ms · 뒤 300 ms 무음 (12/03 06:53 판, 아래 pad. 끝이 덜 떨어진 말은 끝 20 ms 를 줄여 닫음).
후보: 말마다 (씨앗 × 빠르기 × 적기) 를 만들고 (cand/<이름>~<표시>.wav), 고르기는 stt.py (faster-whisper small) 가 한다.

쓰기: ~/data/venvs/tts-ko/bin/python make.py <후보 폴더> [씨앗 a-b] [이름 …]   (MMS 남자 목소리, 기본)
     MeloTTS: HF_HOME=~/data/models/hf-melo ~/data/venvs/melo-ko/bin/python make.py --melo <후보 폴더> [씨앗 a-b] [이름 …]
     크기만 다시: ~/data/venvs/melo-ko/bin/python make.py --level <wav …>
"""
import os
import sys
import tempfile
import wave

import numpy as np
import torch

# 이름 → 말 (stt.py 가 맞춰 보는 글). 이름은 runner.py 의 CUES · REPLY · say(<한 일>-<명령>, <한 일>) 와 actor.py 의 결과 이름에서 셈.
SAY = {
    # 12/03 12:48 팀장 (12:45 「앞으로 가 라고 하면 대답 멘트가 안 들린다」): 삑 · 소리 없음으로 남았던 대답을 07:25 말투로.
    # 글귀는 voice-list-0732.md 2 절 「07:25 말투 안」. 같은 MMS 남자 목소리.
    # 알림 말 (runner.CUES)
    'ready': '풋홀드 준비됐습니다',  # 12/03 14:20 스피커 길 흉내로 다시 고름 (11/30 씨앗 7 판은 본체 녹음에서 「도쿄올림픽」)
    'cue-policy': '정책을 실행하겠습니다.',
    'cue-stop': '제자리에 섰습니다.',  # 12/07 15:18 대안 판: 로봇 말에 정지 낱말을 넣지 않음 (자기 소리를 STOP 으로 다시 듣는 되먹임 · 팀장 승인 대기)
    'cue-mission': '임무를 시작하겠습니다.',
    # 깨움 대답
    'wake': '네, 말씀하세요.',
    # 알아들음 (팀장 12/04 01:20 「네, 알겠습니다」 · Go2 X 12/06 다시 만듦) (runner.handle: 서버가 명령을 알아들은 순간, 실행을 기다리지 않고 따로 실에서). 자세 셋은 「알아들었습니다.」
    # 만 (뒤따르는 동작 말 act-sit 등이 말함).
    'ack': '네, 알겠습니다.',
    'ack-forward': '네, 알겠습니다. 앞으로 가겠습니다.',
    'ack-back': '네, 알겠습니다. 뒤로 가겠습니다.',
    'ack-left': '네, 알겠습니다. 왼쪽으로 가겠습니다.',
    'ack-right': '네, 알겠습니다. 오른쪽으로 가겠습니다.',
    'ack-turn_left': '네, 알겠습니다. 왼쪽으로 돌겠습니다.',
    'ack-turn_right': '네, 알겠습니다. 오른쪽으로 돌겠습니다.',
    'ack-turn_around': '네, 알겠습니다. 뒤로 돌겠습니다.',
    'ack-resume': '네, 알겠습니다. 다시 시작하겠습니다.',
    'ack-return': '네, 알겠습니다. 복귀하겠습니다.',
    # 명령 결과 (actor 결과 이름 = 파일 이름)
    'done': '명령을 수행하였습니다.',
    'done-forward': '앞으로 이동하였습니다.',
    'done-back': '뒤로 이동하였습니다.',
    'done-left': '왼쪽으로 이동하였습니다.',
    'done-right': '오른쪽으로 이동하였습니다.',
    'done-turn_left': '왼쪽으로 회전하였습니다.',
    'done-turn_right': '오른쪽으로 회전하였습니다.',
    'done-turn_around': '뒤로 돌았습니다.',
    'done-sit': '앉았습니다.',
    'done-stand': '일어났습니다.',  # 「일어섰습니다」 는 「이루어섰습니다」 로 들림 (MeloTTS 12/01)
    'done-lie_down': '엎드렸습니다.',
    'stopped': '제자리에 섰습니다.',
    'interrupted': '동작을 중단했습니다.',
    'unknown': '명령을 이해하지 못했습니다. 다시 말씀해 주세요.',
    'stale': '다시 말씀해 주세요.',
    'held': '다른 사용자가 조종 중입니다. 지금은 명령을 수행할 수 없습니다.',
    'run_active': '임무 수행 중입니다. 지금은 명령을 수행할 수 없습니다.',
    'latched': '잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.',  # 팀장 07:25 예문에서 「정지」 만 뺌 (12/07 대안 판)
    'gate_closed': '현장 승인이 없습니다. 앱에서 현장 확인을 진행해 주세요.',
    'unsupported': '이 명령은 앱에서 진행해 주세요.',
    'refused': '지금은 명령을 수행할 수 없습니다.',
    'server_error': '서버에 연결할 수 없습니다.',
    'error': '오류가 발생했습니다.',
    'sent': '화면으로 명령을 보냈습니다.',
    'no_lease': '조종 중인 화면이 없습니다. 앱에서 조종을 시작해 주세요.',
    # 상태 알려줘 (actor.OUTCOME_KO status_*)
    'status_ready': '조종할 수 있습니다.',
    'status_latched': '잠금 중입니다. 앱에서 잠금을 풀어 주세요.',
    'status_gate_closed': '현장 승인이 없습니다. 앱에서 현장 확인을 진행해 주세요.',
    'status_run_active': '임무 수행 중입니다.',
    'status_held': '다른 사용자가 조종 중입니다.',
    'status_waiting': '로봇 상태를 아직 받지 못했습니다.',
    'mission-active': '풋홀드, 임무 수행 중입니다.',
    'registered': '로봇이 풋홀드에 등록되었습니다.',
    'pair-code': '등록 코드를 불러 드리겠습니다.',
    # 12/03 13:30 팀장 「QR · Wi-Fi 등록 등 설계 논의한 멘트도」: voice-list-0732.md 3 절 (코드도 파일도 없던 상황) 을 같은 말투로.
    # 12/04 팀장 16:24: 아직 등록 안 된 로봇이 앞 카메라로 등록 QR 을 기다리는 동안 1 분마다 (setup connect --wait-qr).
    'qr-show': 'QR 코드를 보여 주세요.',  # 「QR 을」 은 MMS 가 「뷰를 · 그을」 로 냄 (받아쓰기 24 후보), 「큐알 코드를」 씨앗 5 가 「QR 코드를 보여주세요」
    'qr-seen': '등록을 시작하겠습니다. 잠시 기다려 주세요.',
    # 12/04 18:45 팀장: 등록 전 QR 기다림 · 읽음 (조선대 Go2 EDU). 같은 MMS 남자 목소리 · runner.SETUP_FALLBACK 가 먼저 부름
    'qr-wait': 'QR 등록 대기 중입니다. 카메라에 QR 을 보여 주세요.',
    'qr-read': 'QR 을 읽었습니다. 등록 중입니다.',
    # 12/04 19:08 팀장: QR 읽기 형편을 소리로 (setup.pairing 의 15 초 진단, 같은 말 30 초 안 반복 안 함)
    # 19:13 팀장: 위치 안내 (3~5 초마다 상태별) · 왼쪽 · 오른쪽은 로봇을 마주 본 사람 쪽
    'qr-none': 'QR 이 보이지 않습니다. 로봇 얼굴 앞 카메라에 화면을 대 주세요.',
    'qr-closer': '조금 더 가까이 대 주세요.',
    'qr-farther': '조금 떨어뜨려 주세요.',
    'qr-up': '조금 위로 올려 주세요.',
    'qr-down': '조금 아래로 내려 주세요.',
    'qr-left': '조금 왼쪽으로 옮겨 주세요.',
    'qr-right': '조금 오른쪽으로 옮겨 주세요.',
    'qr-blur': '화면 밝기를 올리고 흔들리지 않게 들어 주세요.',
    'qr-unread': 'QR 이 보이는데 읽지 못했습니다.',
    'qr-other': '다른 QR 입니다.',
    'camera-retry': '카메라 연결을 다시 잡는 중입니다.',
    'qr-failed': '등록을 실패했습니다. QR 코드를 다시 보여 주세요.',
    'wifi-connecting': '무선 네트워크에 연결하고 있습니다.',
    'wifi-ok': '무선 네트워크에 연결되었습니다.',
    'wifi-failed': '무선 네트워크 연결을 실패했습니다. 설정을 확인해 주세요.',
    # 12/03 14:20: 로봇 쪽에서 알 수 있는 등록 실패 (setup connect 의 페어링 거절 · 만료 · 이미 쓰임, runner.announce_pair_failed).
    # QR 은 폰이 읽고 Go2 앞 카메라 읽기는 없어 qr-failed 「QR 코드를 다시 보여 주세요」 는 맞지 않음.
    'pair-failed': '등록을 실패했습니다. 다시 시도해 주세요.',
    'server-ok': '서버에 연결되었습니다.',
    'server-lost': '서버 연결이 끊어졌습니다. 다시 연결하겠습니다.',
    'battery-low': '배터리가 부족합니다. 충전이 필요합니다.',
    'battery-critical': '배터리가 매우 부족합니다. 바로 충전해 주세요.',
    'mission-done': '임무를 완료했습니다.',
    'mission-stopped': '임무를 중단했습니다.',
    'return-start': '충전 위치로 복귀하겠습니다.',
    'unlatched': '잠금을 풀었습니다.',
    'control-start': '조종을 시작하겠습니다.',
    'control-end': '조종을 종료하겠습니다.',
    # 12/03 19:55 팀장: 스캔 시작 (에이전트가 Classic 으로 바꾸고 2010 을 본 뒤) · 스캔 마침 (저장) · 임무 재개 · 다음 임무.
    'scan-start': '클래식 모드, 준비 완료했습니다. 지도 스캔을 시작하세요.',
    'scan-done': '지도 스캔을 완료했습니다. 후처리를 통해서 지도를 보정하여 업데이트 하겠습니다.',
    'scan-go': '지도 스캔을 시작하세요.',
    # Codex 12/06 17:0x 막음 2 · 과제 17:08: 스캔 시작 실패는 까닭 한 문장 뒤 스캔 전 모드로 (gait-restore 를 이어 냄, runner JOINED)
    'scan-fail-move': '로봇이 움직여 지도 스캔을 시작하지 못했습니다.',
    'scan-fail-data': '위치 자료를 받지 못해 지도 스캔을 시작하지 못했습니다.',  # 바로 앞 8 초 안에 gait-classic 을 이미 말했을 때 scan-start 대신 (같은 말 되풀이 없음)
    # 12/05 22:00 팀장: 저장 때 스캔 전 모드로 되돌리면 「완료 · 기존 보행 정책으로」 를 먼저, 이어서 후처리 말 (runner 가 둘을 잇는다).
    # 취소 · 실패로 끝나며 되돌릴 때는 되돌림 말 하나. 22:04: 서버 후처리가 끝나 앱에 등록되면 스캔한 로봇이 등록 말.
    'scan-done-policy': '지도 스캔을 완료했습니다. 기존 보행 정책으로 변경하겠습니다.',
    'scan-post': '후처리를 통해서 지도를 보정하여 업데이트 하겠습니다.',
    'gait-restore': '기존 보행 정책으로 변경하겠습니다.',
    'map-registered': '지도 보정을 마치고 앱에 등록했습니다.',
    'mission-resume': '임무를 재개하겠습니다.',
    'mission-next': '다음 임무를 시작하겠습니다.',
    # 걸음 모드 알림 (runner.CUES gait-*). 글귀는 팀장 12/03 07:25 (OWNER-0725 8 항) 「~ 모드, 준비 완료했습니다.」
    'gait-classic': '클래식 모드, 준비 완료했습니다.',
    'gait-sport': '스포츠 모드, 준비 완료했습니다.',
    'gait-start': '스타트 모드, 준비 완료했습니다.',
    'gait-ame2': '에이엠이 투 모드, 준비 완료했습니다.',
    'gait-failed': '모드 전환을 실패했습니다. 현재 모드를 유지합니다.',
    # 앱 동작 단추 일곱 (runner.ACT · WHY): 시작 말 · 못 함 말 (act-no 하나) · 까닭 한 마디 (못 함 말 뒤에 이어 붙임)
    # 시작 말: 동작을 받아 시작한 때 (펌웨어가 끝을 알려 주지 않아 같은 자리). 글귀 팀장 12/03 07:25.
    'act-sit': '앉아서 대기하겠습니다.', 'act-stand': '다시 한번 시작하겠습니다.', 'act-lie': '엎드려 잠시 대기하겠습니다.',
    'act-stretch': '하아아아암', 'act-shake': '만나서 반갑습니다.', 'act-heart': '사랑합니다. 제 하트를 받아주세요.',  # 악수: 「반가워요」 가 「안도해요」 로 들림 (팀장 07:48)
    'act-greet': '놀라지 마세요. 반가움의 표현이에요.',
    # 기지개 멘트 (팀장 12/03 12:42 「잠시 몸을 풀고 다시 준비하겠습니다.」 하나로). 기지개 소리는 하품 (act-stretch, 있으면) 뒤에 이 말.
    'act-stretch-say': '잠시 몸을 풀고 다시 준비하겠습니다.',
    # 동작 불가는 동작마다 따로 하지 않고 하나로 (팀장 12/03 07:25)
    'act-no': '지금은 동작을 할 수 없습니다.',
    # 음성 목표 이동 (「N미터 전진」) 을 못 갈 때 (12/05 21:16 조정): 길 없음 · 막힘은 goal-blocked, 그 밖의 실패는 goal-failed
    'goal-blocked': '앞이 막혀 갈 수 없습니다.', 'goal-failed': '지금은 갈 수 없습니다.',
    # 「헤이 풋홀드, 따라와」 (팀장 12/06 04:32): 알아들음 · 사람을 FOLLOW_LOST_S 넘게 못 찾아 멈춤
    'ack-follow': '네, 알겠습니다. 따라가겠습니다.', 'follow-lost': '사람을 놓쳐서 제자리에 섰습니다.',
    # 따라와 때 사람이 둘 넘게 보여 거절 (Codex 06:26 막음 3)
    'many_people': '여러 사람이 보여서 따라갈 수 없습니다.',
    'why-held': '현재 조종권이 없습니다. 조종권 요청을 진행하세요.', 'why-moving': '현재 움직이는 중입니다.',
    'why-remote': '리모컨을 사용하여 조종 중입니다.', 'why-busy': '다른 동작을 수행하고 있습니다.',
    'why-posture': '지금 자세에서는 할 수 없습니다.', 'why-latched': '잠금 모드가 활성화되어 있습니다.',
    'why-mode': '현재 모드에서는 진행할 수 없습니다.', 'why-robot': '로봇이 수신할 수 없습니다.',
    # 숫자 0~9 (등록 코드 읽기용) · 아직 코드가 부르지 않음 · 받아쓰기는 아라비아 숫자도 맞음
    'digit-0': '영', 'digit-1': '일', 'digit-2': '이', 'digit-3': '삼', 'digit-4': '사',
    'digit-5': '오', 'digit-6': '육', 'digit-7': '칠', 'digit-8': '팔', 'digit-9': '구',
}
# 소리 내는 적기 (말과 다르게 읽혀야 할 때만). 고르기는 받아쓰기로.
SPELL = {
    'qr-show': ['큐알을 보여 주세요.', '큐알 코드를 보여 주세요.'],  # MMS 는 라틴 글자를 읽지 않음
    'qr-wait': ['큐알 등록 대기 중입니다. 카메라에 큐알을 보여 주세요.', '큐알 등록 대기 중입니다. 카메라에 큐알 코드를 보여 주세요.'],
    'qr-read': ['큐알을 읽었습니다. 등록 중입니다.', '큐알 코드를 읽었습니다. 등록 중입니다.'],
    'qr-none': ['큐알이 보이지 않습니다. 로봇 얼굴 앞 카메라에 화면을 대 주세요.', '큐알 코드가 보이지 않습니다. 로봇 얼굴 앞 카메라에 화면을 대 주세요.'],
    'qr-unread': ['큐알이 보이는데 읽지 못했습니다.', '큐알 코드가 보이는데 읽지 못했습니다.'],
    'qr-other': ['다른 큐알입니다.', '다른 큐알 코드입니다.'],
    # 받아쓰기로 고른 적기 (11/30 23:50 시험): 「팔」 은 이 모델이 「타」 로 내서 「빨」, 「육」 은 「유」 로 끝이 사라져 「유크」.
    'digit-8': ['빨'], 'digit-6': ['유크', '육'],
    'digit-1': ['일', '일.'], 'digit-7': ['칠', '칠.'], 'digit-2': ['이', '이.'], 'digit-3': ['삼', '삼.'],
    'cue-mission': ['임 무를 시작하겠습니다.'],  # 붙여 쓰면 「인물을」 로 들림 (MeloTTS 12/01, MMS 는 되읽기로)
    'gait-ame2': ['에이 엠 이 투 모드, 준비 완료했습니다.', '에이, 엠, 이, 투. 모드, 준비 완료했습니다.',
                  '에이 엠 이 투 모오드 준비 완료했습니다.'],  # 마지막: 12/03 음성 2 차 흉내로 고름
    # 「하아아아암」 (하품): 글자만 늘이면 MMS 가 모음을 줄여 0.5 s 안팎. 띄어 늘이고 이 말만 느리게 (MMS_RATE) 2.57 s (12/03 06:53, 씨앗 2)
    # 12/03 07:25 팀장 「사람 하품처럼」: 깐 것은 「하아아아암, 으음」 (k3) 씨앗 1. 06:53 판은 k1 씨앗 2. CC0 효과음 후보는 따로 (README)
    'act-stretch': ['하아 아아 아아 아아 아아 아아 아아암', '하아아암', '하아아아암, 으음', '하아 아암'],
    # 12/03 13:00 ~ 14:10 본체 스피커 길 흉내 (아래 README 「고르기」) 로 고른 적기. 쉼표 · 마침표는 MMS 가 버려 띄어쓰기만 듣는다.
    # 「앉아서 대기하겠습니다」 는 깔린 판 (k0 씨앗 1) 이 본체 마이크 녹음에서 「반좌선 일기야겠습니다」 로 읽혔다 (팀장 「테이크케어」).
    'act-sit': ['앉아서 대기 하겠습니다.'],
    'ack-turn_right': ['네, 알겠습니다. 오른쪽으로 돌 겠습니다.'], 'control-start': ['조종을 시작 하겠습니다.'],
    'done-sit': ['안잤습니다.'], 'done-turn_around': ['뒤로 도랐습니다.'], 'done-turn_left': ['왼쪽으로 회전 하였습니다.'],
    'mission-done': ['임 무를 완료했습니다.'], 'refused': ['지금은 명녕을 수행할 수 없습니다.'],
    'sent': ['화면으로 명녕을 보냈습니다.'], 'status_ready': ['조종 할 수 있습니다.'], 'wake': ['네. 말씀 하세요.'],
    'server-ok': ['서버에 연결 되었습니다.'],
    # 12/03 19:55 판: 앞 말은 gait-classic 에 고른 적기, 「임무」 는 cue-mission · mission-done 처럼 띄운 적기도 후보로.
    'scan-start': ['클래식 모드 준비 완료 했습니다. 지도 스캔을 시작 하세요.'],
    'scan-done': ['지도 스캔을 완료 했습니다. 후처리를 통해서 지도를 보정하여 업데이트 하겠습니다.'],
    'scan-go': ['지도 스캔을 시작 하세요.'],
    'scan-fail-move': ['로봇이, 움직여서 지도 스캔을 시작 하지 못했습니다.', '로 봇이 움직여 지도 스캔을 시작 하지 못했습니다.'],
    'scan-fail-data': ['위치 자료를 받지 못해, 지도 스캔을 시작 하지 못했습니다.'],
    # 12/05 22:00 판: 말 그대로는 small 이 「변경하렸습니다」 (0.93) 로 적어 띄운 적기도 후보로
    'gait-restore': ['기존 보행 정책으로 변경 하겠습니다.', '기존 보행, 정책으로 변경하겠습니다.'],
    # 복귀: 12/03 14:20 판은 코드가 부르지 않았고 large-v3 가 「충전 밑으로」 로 적어 19:55 판에서 다시 고름
    'return-start': ['충전 위치로 복귀 하겠습니다.', '충전 위치로, 복귀하겠습니다.'],
    'mission-resume': ['임 무를 재개 하겠습니다.', '임무를 재개 하겠습니다.'],
    'mission-next': ['다음 임 무를 시작 하겠습니다.', '다음 임무를 시작 하겠습니다.'],
    # 12/03 14:20 음성 2 차: 12:22 녹음 · 흉내에서 틀리게 읽힌 것을 act-sit 와 같은 방법 (흉내 SNR 9.2 · 5 dB × 잡음 자리 셋 = 6 번
    # large-v3 받아쓰기) 으로 다시 고름. 씨앗 · 결과는 STT.md 「음성 2 차」 표.
    'act-lie': ['엎드려 잠시 대기 하겠습니다.'], 'act-shake': ['만나서 반갑 습니다.'],
    'gait-classic': ['클래식 모드 준비 완료 했습니다.'], 'gait-sport': ['스포츠, 모오드, 준비 완료했습니다.'],
    'gait-failed': ['모드 전환을 실패했습니다, 현재 모드를 유지합니다.', '모드 저놘을 실패했습니다. 현재 모드를 유지합니다.'],
}
SPEEDS = (1.0, 0.85)
# 말마다 다른 합성 값 (기본: SPEEDS · noise_scale 0.6). 「빨」 은 느리게 · 흔들림 크게 해야 「8」 로 들림 (23:58 시험 4 중 3).
PARAMS = {'digit-8': {'speeds': (0.75,), 'noise_scale': 1.0}}
SEEDS = range(1, 5)


# 크기 (팀장 12/03 05:25 「순정 "I'm Here" 보다 5 배 작다」): 11/30 ~ 12/03 판은 최고 진폭 0.2 (-14 dBFS) 로 묶어
# 76 개가 -23 ~ -30 LUFS 였다. 순정과 같은 스피커 길 (audiohub megaphone, 우리는 음량을 건드리지 않음) 이라 파일 크기가 원인.
# 이제 말마다 LUFS_TARGET 로 맞추고, 넘치는 봉우리는 부드러운 제한기로 눌러 true peak 를 PEAK_DBTP 아래로 (찢어짐 없음).
LUFS_TARGET = -12.0
PEAK_DBTP = -1.0


def lufs(x, fs=16000):
    """BS.1770-4 통합 loudness (K 가중 · 400 ms 창 · 절대 -70 · 상대 -10 문). 997 Hz -20 dBFS 사인 → -23.0."""
    from scipy import signal
    A, w0 = 10 ** (4.0 / 40), 2 * np.pi * 1500.0 / fs
    al, c = np.sin(w0) * np.sqrt(0.5), np.cos(w0)
    y = signal.lfilter([A * ((A + 1) + (A - 1) * c + 2 * np.sqrt(A) * al), -2 * A * ((A - 1) + (A + 1) * c),
                        A * ((A + 1) + (A - 1) * c - 2 * np.sqrt(A) * al)],
                       [(A + 1) - (A - 1) * c + 2 * np.sqrt(A) * al, 2 * ((A - 1) - (A + 1) * c),
                        (A + 1) - (A - 1) * c - 2 * np.sqrt(A) * al], x)
    w0 = 2 * np.pi * 38.0 / fs
    al, c = np.sin(w0), np.cos(w0)
    y = signal.lfilter([(1 + c) / 2, -(1 + c), (1 + c) / 2], [1 + al, -2 * c, 1 - al], y)
    n, hop = int(0.4 * fs), int(0.1 * fs)
    y = np.pad(y, (0, max(0, n - len(y))))
    z = np.array([np.mean(y[i:i + n] ** 2) for i in range(0, len(y) - n + 1, hop)])
    z = z[-0.691 + 10 * np.log10(z + 1e-12) > -70]
    z = z[-0.691 + 10 * np.log10(z + 1e-12) > -0.691 + 10 * np.log10(z.mean()) - 10]
    return -0.691 + 10 * np.log10(z.mean())


def true_peak(x):
    from scipy import signal
    return float(np.abs(signal.resample_poly(x, 4, 1)).max())


def level(x, fs=16000, target=LUFS_TARGET, peak_dbtp=PEAK_DBTP):
    """말 하나를 target LUFS 로 키우고, 천장을 넘는 봉우리만 미리 보기 3 ms · 풀림 80 ms 제한기로 누른다."""
    from scipy import ndimage
    y = x * 10 ** ((target - lufs(x, fs)) / 20)
    ceil = 10 ** ((peak_dbtp - 0.5) / 20)  # 표본 천장은 0.5 dB 낮게 (표본 사이 봉우리 몫)
    need = np.minimum(1.0, ceil / np.maximum(np.abs(y), 1e-9))
    ahead = int(0.003 * fs)
    need = ndimage.minimum_filter1d(need, 2 * ahead + 1)  # 봉우리 앞뒤 3 ms 부터 미리 줄임
    g, rel, out = 1.0, np.exp(-1 / (0.08 * fs)), np.empty_like(need)
    for i, v in enumerate(need):
        g = v if v < g else v + (g - v) * rel
        out[i] = g
    y = y * out
    tp = true_peak(y)
    if tp > 10 ** (peak_dbtp / 20):  # 마지막 안전: 그래도 넘으면 전체를 낮춤
        y = y * 10 ** (peak_dbtp / 20) / tp
    return y


def to16k(w, sr):
    nz = np.flatnonzero(abs(w) > 0.02 * abs(w).max())
    w = w[max(0, nz[0] - int(0.05 * sr)):nz[-1] + int(0.1 * sr)]
    import librosa
    x = librosa.resample(w.astype(np.float32), orig_sr=sr, target_sr=16000).astype(np.float64)
    return np.round(level(x) * 32767).astype(np.int16)


def relevel(paths):
    """이미 고른 소리 (<이름>.wav, 16 kHz mono s16) 를 같은 목소리 그대로 크기만 다시 맞춘다 (제자리 덮어쓰기)."""
    for path in paths:
        with wave.open(path) as f:
            x = np.frombuffer(f.readframes(f.getnframes()), np.int16).astype(np.float64) / 32768
        y = np.round(level(x) * 32767).astype(np.int16)
        with wave.open(path, 'wb') as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(y.tobytes())
        print(f'{os.path.basename(path)} {lufs(x):.1f} -> {lufs(y / 32768):.1f} LUFS, tp {20 * np.log10(true_peak(y / 32768)):.1f} dBTP')


def main_melo(out, seeds=SEEDS, only=()):
    import librosa
    from melo.api import TTS
    os.makedirs(out, exist_ok=True)
    m = TTS(language='KR', device='cpu')
    sid = m.hps.data.spk2id['KR']
    tmp = tempfile.mktemp(suffix='.wav')
    for name, text in SAY.items():
        if only and name not in only:
            continue
        for k, spell in enumerate(SPELL.get(name, [text])):
            opt = PARAMS.get(name, {})
            for speed in opt.get('speeds', SPEEDS):
                for seed in seeds:
                    torch.manual_seed(seed)
                    m.tts_to_file(spell, sid, tmp, speed=speed, noise_scale=opt.get('noise_scale', 0.6), quiet=True)
                    w, sr = librosa.load(tmp, sr=None)
                    a = to16k(w, sr)
                    with wave.open(f'{out}/{name}~k{k}v{speed}s{seed}.wav', 'wb') as f:
                        f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(a.tobytes())
        print(name, text, flush=True)


MMS_CACHE = '/home/jay/data/models/hf'
MMS_SEEDS = range(1, 9)
MMS_RATE = {'act-stretch': 0.35,  # 말마다 speaking_rate (기본 1.3). 아래 1.15 는 12/03 스피커 길 흉내로 고름
            **dict.fromkeys(('ack-back', 'interrupted', 'mission-active', 'registered', 'run_active', 'server_error', 'wake',
                             'act-shake', 'why-remote', 'ready', 'gait-classic', 'gait-sport'), 1.15)}
# 계산 스레드 수 (torch) 에 따라 표본이 몇 LSB 달라진다 (더하는 차례). 깔린 판을 만든 값: 대부분 2, 아래 셋은 32 (이 PC 기본).
# 이 값으로 06:53 판 28 개를 다시 만들면 Jetson 파일과 바이트까지 같았다 (12/03 07:27 확인, 글귀를 바꾸기 전).
MMS_THREADS = {'act-stretch': 32}  # ready 는 12/03 14:20 부터 2 (다시 고름)

# 본체 스피커 (audiohub) 는 올리기를 마친 뒤 실제 소리가 나기까지 71 ~ 435 ms 늦다 (12/03 06:53 본체 마이크 실측).
# 앞뒤에 무음을 붙여 첫 소리 · 끝 소리가 나오기 (4002) 전에 들어가게 한다 (재생기 쪽 여유는 go2_dds.Hub.margin_s).
PAD_HEAD, PAD_TAIL = 3200, 4800  # 200 ms · 300 ms (16 kHz)
FADE, TAIL_CHECK, TAIL_DB = 320, 800, -57.0  # 끝 50 ms 가 -57 dBFS 보다 크면 (말이 덜 끝남) 끝 20 ms 를 1 → 0 으로 줄여 닫음


def pad(a):
    """16 kHz s16 말 하나 → (끝 닫음) + 앞 200 ms · 뒤 300 ms 무음. 06:53 Jetson 판 28 개와 바이트까지 같음."""
    a = np.asarray(a, np.int16)
    tail = a[-TAIL_CHECK:].astype(np.float64) / 32768
    if 20 * np.log10(np.sqrt(np.mean(tail ** 2)) + 1e-12) > TAIL_DB:
        x = a.astype(np.float64)
        x[-FADE:] *= np.linspace(1, 0, FADE)
        a = np.round(x).astype(np.int16)
    return np.concatenate([np.zeros(PAD_HEAD, np.int16), a, np.zeros(PAD_TAIL, np.int16)])


def main(out, seeds=MMS_SEEDS, only=()):
    """11/30 판과 같은 MMS 남자 목소리. 후보 <이름>~k<적기>s<씨앗>.wav."""
    from transformers import AutoTokenizer, VitsModel
    os.makedirs(out, exist_ok=True)
    m = VitsModel.from_pretrained('facebook/mms-tts-kor', cache_dir=MMS_CACHE, local_files_only=True)
    t = AutoTokenizer.from_pretrained('facebook/mms-tts-kor', cache_dir=MMS_CACHE, local_files_only=True)
    sr = m.config.sampling_rate
    for name, text in SAY.items():
        if only and name not in only:
            continue
        for k, spell in enumerate(dict.fromkeys([text] + SPELL.get(name, []))):  # 말 그대로 + MeloTTS 때 고른 적기
            for seed in seeds:
                m.speaking_rate = MMS_RATE.get(name, 1.3)
                torch.set_num_threads(MMS_THREADS.get(name, 2))
                torch.manual_seed(seed)
                with torch.no_grad():
                    w = m(**t(spell, return_tensors='pt')).waveform[0].numpy().astype(np.float64)
                nz = np.flatnonzero(abs(w) > 0.02 * abs(w).max())
                w = w[max(0, nz[0] - 800):nz[-1] + 1600]
                w = w / max(1e-6, abs(w).max()) * 0.2  # 11/30 과 같은 값 (16 bit 로 한 번 맞춘 뒤 level)
                x = np.interp(np.arange(0, len(w) * 16000 / sr) * sr / 16000, np.arange(len(w)), w)
                x = (x * 32767).astype(np.int16).astype(np.float64) / 32768
                a = pad(np.round(level(x) * 32767).astype(np.int16))
                with wave.open(f'{out}/{name}~k{k}s{seed}.wav', 'wb') as f:
                    f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(a.tobytes())
        print(name, text, flush=True)


if __name__ == '__main__':
    if sys.argv[1] == '--melo':
        a, b = (sys.argv[3].split('-') if len(sys.argv) > 3 else (1, 4))
        main_melo(sys.argv[2], range(int(a), int(b) + 1), sys.argv[4:])
        sys.exit()
    if sys.argv[1] == '--level':  # make.py --level <wav …>
        relevel(sys.argv[2:])
        sys.exit()
    a, b = (sys.argv[2].split('-') if len(sys.argv) > 2 else (1, 8))
    main(sys.argv[1], range(int(a), int(b) + 1), sys.argv[3:])
