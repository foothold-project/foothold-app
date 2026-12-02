"""에이전트 본체 스피커 말소리 묶음 (FOOTHOLD_VOICE_REPLIES 폴더에 넣는 <이름>.wav).

만든 길: MeloTTS 한국어 (코드 MIT · myshell-ai/MeloTTS-Korean 가중치 MIT · BERT kykim/bert-kor-base), 이 기기 CPU.
11/30 23:32 mai: MMS-TTS (CC-BY-NC) 는 납품에 못 써서 묶음 전체를 이 목소리로 다시 만듦.
형식: 44.1 kHz 출력 → 16 kHz mono s16 · 앞뒤 조용한 곳 잘라 냄 · 최대 진폭 0.2 (11/30 22:35 본체에서 들은 ready.wav 와 같은 크기).
후보: 말마다 (씨앗 × 빠르기 × 적기) 를 만들고 (cand/<이름>~<표시>.wav), 고르기는 stt.py (faster-whisper small) 가 한다.

쓰기: HF_HOME=~/data/models/hf-melo ~/data/venvs/melo-ko/bin/python make.py <후보 폴더> [씨앗 a-b] [이름 …]
"""
import os
import sys
import tempfile
import wave

import librosa
import numpy as np
import torch

# 이름 → 말 (stt.py 가 맞춰 보는 글). 이름은 runner.py 의 CUES · REPLY · say(<한 일>-<명령>, <한 일>) 와 actor.py 의 결과 이름에서 셈.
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
    'done-stand': '일어났습니다',  # 「일어섰습니다」 는 「이루어섰습니다」 로 들림
    'done-lie_down': '엎드렸습니다',
    'stopped': '정지합니다',
    'interrupted': '멈췄습니다',
    'unknown': '잘 못 알아들었어요',
    'stale': '다시 말해 주세요',
    'held': '다른 사람이 조종 중이라 못 해요',
    'run_active': '지금은 임무 중이라 못 해요',  # 앞에 「지금은」 이 없으면 「인무중」 으로 들림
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
    'pair-code': '등록 코드',
    # 걸음 모드 알림 (runner.CUES gait-*, 팀장 12/03 04:23)
    'gait-classic': '클래식 모드 준비 완료',
    'gait-sport': '스포츠 모드 준비 완료',
    'gait-start': '스타트 모드 준비 완료',
    'gait-ame2': '에이엠이 투 모드 준비 완료',
    'gait-failed': '모드 전환 실패, 지금 모드 유지',
    # 앱 동작 단추 일곱 (runner.ACT · WHY, 팀장 12/03 04:28): 시작 말 · 못 함 말 · 까닭 한 마디 (못 함 말 뒤에 이어 붙임)
    'act-sit': '앉을게요', 'act-stand': '일어날게요', 'act-lie': '엎드릴게요', 'act-stretch': '기지개를 켤게요',
    'act-shake': '악수할게요', 'act-heart': '하트를 그릴게요', 'act-greet': '인사할게요',
    'act-sit-no': '지금은 앉을 수 없습니다', 'act-stand-no': '지금은 일어설 수 없습니다', 'act-lie-no': '지금은 엎드릴 수 없습니다',
    'act-stretch-no': '지금은 기지개를 켤 수 없습니다', 'act-shake-no': '지금은 악수할 수 없습니다',
    'act-heart-no': '지금은 하트를 그릴 수 없습니다', 'act-greet-no': '지금은 인사할 수 없습니다',
    'why-held': '조종권 없음', 'why-moving': '움직이는 중', 'why-remote': '리모컨 사용 중', 'why-busy': '다른 동작 중',
    'why-posture': '지금 자세에서 안 됨', 'why-latched': '정지 잠김', 'why-mode': '이 모드에서 안 됨', 'why-robot': '로봇이 받지 않음',
    # 숫자 0~9 (등록 코드 읽기용) · 아직 코드가 부르지 않음 · 받아쓰기는 아라비아 숫자도 맞음
    'digit-0': '영', 'digit-1': '일', 'digit-2': '이', 'digit-3': '삼', 'digit-4': '사',
    'digit-5': '오', 'digit-6': '육', 'digit-7': '칠', 'digit-8': '팔', 'digit-9': '구',
}
# 소리 내는 적기 (말과 다르게 읽혀야 할 때만). 고르기는 받아쓰기로.
SPELL = {
    # 받아쓰기로 고른 적기 (11/30 23:50 시험): 「팔」 은 이 모델이 「타」 로 내서 「빨」, 「육」 은 「유」 로 끝이 사라져 「유크」.
    'digit-8': ['빨'], 'digit-6': ['유크', '육'],
    'digit-1': ['일', '일.'], 'digit-7': ['칠', '칠.'], 'digit-2': ['이', '이.'], 'digit-3': ['삼', '삼.'],
    'cue-mission': ['임 무를 시작합니다'],  # 붙여 쓰면 「인물을」 로 들림
    'gait-ame2': ['에이엠이 투 모드 준비 완료', '에이 엠 이 투, 모드 준비 완료', '에이, 엠, 이, 투. 모드 준비 완료'],
    'gait-failed': ['모드 전환 실패, 지금 모드 유지', '모드 전환 실패. 지금 모드 유지.', '모오드 전환 실패, 지금 모오드 유지'],
}
SPEEDS = (1.0, 0.85)
# 말마다 다른 합성 값 (기본: SPEEDS · noise_scale 0.6). 「빨」 은 느리게 · 흔들림 크게 해야 「8」 로 들림 (23:58 시험 4 중 3).
PARAMS = {'digit-8': {'speeds': (0.75,), 'noise_scale': 1.0}}
SEEDS = range(1, 5)


def to16k(w, sr):
    nz = np.flatnonzero(abs(w) > 0.02 * abs(w).max())
    w = w[max(0, nz[0] - int(0.05 * sr)):nz[-1] + int(0.1 * sr)]
    x = librosa.resample(w.astype(np.float32), orig_sr=sr, target_sr=16000)
    x = x / max(1e-6, abs(x).max()) * 0.2
    return (x * 32767).astype(np.int16)


def main(out, seeds=SEEDS, only=()):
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


if __name__ == '__main__':
    a, b = (sys.argv[2].split('-') if len(sys.argv) > 2 else (1, 4))
    main(sys.argv[1], range(int(a), int(b) + 1), sys.argv[3:])
