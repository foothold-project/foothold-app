"""에이전트 본체 스피커 말소리 묶음 (FOOTHOLD_VOICE_REPLIES 폴더에 넣는 <이름>.wav).

만든 길: ready.wav 와 같은 로컬 TTS facebook/mms-tts-kor (VITS, 이 기기 캐시만 · 내려받지 않음 · 돈 들지 않음)
같은 설정: speaking_rate 1.3 · 앞뒤 조용한 곳 잘라 냄 (앞 800 · 뒤 1600 표본) · 최대 진폭 0.2 · 16 kHz mono s16.
씨앗 1~8 로 후보를 만들고 (cand/), 고르기는 stt.py (faster-whisper small) 가 한다.

쓰기: python make.py <후보 폴더> [씨앗 a-b] [이름 …]   (transformers · torch 가 있는 환경, 예 ~/data/venvs/tts-ko)
"""
import os
import sys
import wave

import numpy as np
import torch
from transformers import AutoTokenizer, VitsModel

# 이름 → 말. 이름은 runner.py 의 CUES · REPLY · say(<한 일>-<명령>, <한 일>) 와 actor.py 의 결과 이름에서 셈.
SAY = {
    # 알림 말 (runner.CUES)
    'ready': '풋홀드 준비됐습니다',
    'cue-policy': '정책을 켰습니다',
    'cue-stop': '정지했습니다',
    'cue-mission': '임무를 시작합니다',
    # 깨움 대답
    'wake': '네',
    # 명령 결과 (actor 결과 이름 = 파일 이름)
    'done': '했습니다',
    'done-forward': '앞으로 갔습니다',
    'done-back': '뒤로 갔습니다',
    'done-left': '왼쪽으로 갔습니다',
    'done-right': '오른쪽으로 갔습니다',
    'done-turn_left': '왼쪽으로 돌았습니다',
    'done-turn_right': '오른쪽으로 돌았습니다',
    'done-turn_around': '뒤로 돌았습니다',
    'done-sit': '앉았습니다',
    'done-stand': '일어섰습니다',
    'done-lie_down': '엎드렸습니다',
    'stopped': '정지합니다',
    'interrupted': '멈췄습니다',
    'unknown': '잘 못 알아들었어요',
    'stale': '다시 말해 주세요',
    'held': '다른 사람이 조종 중이라 못 해요',
    'run_active': '임무 중이라 못 해요',
    'latched': '정지 잠김이라 못 해요. 앱에서 풀어 주세요',
    'gate_closed': '현장 승인이 없어 못 해요. 앱에서 현장 확인을 해 주세요',
    'unsupported': '그건 앱에서 해 주세요',
    'refused': '지금은 못 해요',
    'server_error': '서버에 닿지 않아요',
    'error': '오류가 났어요',
    'sent': '네, 화면으로 보냈어요',
    'no_lease': '조종 중인 화면이 없어요. 앱에서 조종을 시작해 주세요',
    # 상태 알려줘 (actor.OUTCOME_KO status_*)
    'status_ready': '조종할 수 있습니다',
    'status_latched': '정지 잠김입니다. 앱에서 정지를 풀어 주세요',
    'status_gate_closed': '현장 승인이 없습니다. 앱에서 현장 확인을 해 주세요',
    'status_run_active': '임무 중입니다',
    'status_held': '다른 사람이 조종 중입니다',
    'status_waiting': '로봇 상태를 아직 받지 못했습니다',
    # 새 문장 (11/30 22:45 mai) · 아직 코드가 부르지 않음
    'mission-active': '풋홀드 임무 중입니다',
    'registered': '로봇이 풋홀드에 등록되었습니다',
    'pair-code': '등록 코드입니다',  # 「등록 코드」 두 낱말만이면 받아쓰기가 「등록 곧」 (씨앗 1~8)
    # 숫자 0~9 (등록 코드 읽기용) · 아직 코드가 부르지 않음
    'digit-0': '영', 'digit-1': '일', 'digit-2': '이', 'digit-3': '삼', 'digit-4': '사',
    'digit-5': '오', 'digit-6': '육', 'digit-7': '칠', 'digit-8': '팔', 'digit-9': '구',
}
SEEDS = range(1, 9)
CACHE = '/home/jay/data/models/hf'


def synth(m, t, text, seed):
    torch.manual_seed(seed)
    with torch.no_grad():
        w = m(**t(text, return_tensors='pt')).waveform[0].numpy()
    sr = m.config.sampling_rate
    nz = np.flatnonzero(abs(w) > 0.02 * abs(w).max())
    w = w[max(0, nz[0] - 800):nz[-1] + 1600]
    w = w / max(1e-6, abs(w).max()) * 0.2
    x = np.interp(np.arange(0, len(w) * 16000 / sr) * sr / 16000, np.arange(len(w)), w)
    return (x * 32767).astype(np.int16)


def main(out, seeds=SEEDS, only=()):
    os.makedirs(out, exist_ok=True)
    m = VitsModel.from_pretrained('facebook/mms-tts-kor', cache_dir=CACHE, local_files_only=True)
    t = AutoTokenizer.from_pretrained('facebook/mms-tts-kor', cache_dir=CACHE, local_files_only=True)
    m.speaking_rate = 1.3
    for name, text in SAY.items():
        if only and name not in only:
            continue
        for seed in ([7] if name == 'ready' else seeds):
            a = synth(m, t, text, seed)
            with wave.open(f'{out}/{name}~{seed}.wav', 'wb') as f:
                f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(a.tobytes())
        print(name, text, round(len(a) / 16000, 2), flush=True)


if __name__ == '__main__':
    # 덧붙여 만들기: python make.py <후보 폴더> 9-16 cue-mission stopped …
    a, b = (sys.argv[2].split('-') if len(sys.argv) > 2 else (1, 8))
    main(sys.argv[1], range(int(a), int(b) + 1), sys.argv[3:])
