"""후보 (cand/<이름>~<씨앗>.wav) 를 faster-whisper small (이 기기 모델, CPU int8) 로 받아쓰고
말마다 가장 닮은 씨앗을 골라 <결과 폴더>/<이름>.wav 로 복사, 대조표 STT.md 를 쓴다.
비교: 공백 · 문장 부호 빼고 difflib 비율. 숫자는 받아쓰기가 아라비아 숫자로 적어도 맞음으로 본다.
초기 문장 (initial_prompt) 은 주지 않는다 (듣는 쪽이 문장을 미리 알지 않게).

쓰기: python stt.py <후보 폴더> <결과 폴더> [이름 …]   (faster_whisper 가 있는 환경, 예 ~/data/venvs/foothold-voice)
"""
import difflib
import glob
import os
import re
import shutil
import sys
import wave

import numpy as np
from faster_whisper import WhisperModel

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'make.py'), encoding='utf-8').read()
SAY = eval(src[src.index('SAY = {') + 6: src.index('\n}\n', src.index('SAY = {')) + 2])
DIGIT = {'0': '영', '1': '일', '2': '이', '3': '삼', '4': '사', '5': '오', '6': '육', '7': '칠', '8': '팔', '9': '구'}
ZERO = ('공', '영', '0')


def norm(s):
    return re.sub(r'[\s.,!?~·]', '', s)


# 「풋홀드」 의 표준 발음은 [푸톨드] (ㅅ 받침 → ㄷ, 뒤 ㅎ 과 만나 ㅌ). 받아쓰기가 소리대로 「푸톨드」 로 적으면 맞음.
BRAND = ('풋홀드', '푸톨드')


def score(name, want, got):
    g = re.sub(r'AME-?2', '에이엠이투', norm(got).replace(*reversed(BRAND)), flags=re.I)  # 「AME2」 로 적어도 같은 말
    if name.startswith('digit-'):
        d = name[-1]
        ok = g in (DIGIT[d], d) or (d == '0' and g in ZERO)
        return 1.0 if ok else difflib.SequenceMatcher(None, norm(want), g).ratio()
    return difflib.SequenceMatcher(None, norm(want), g).ratio()


def main(cand, out, only=()):
    m = WhisperModel('/home/jay/data/models/faster-whisper-small', device='cpu', compute_type='int8', cpu_threads=8)
    os.makedirs(out, exist_ok=True)
    rows = []
    for name, want in SAY.items():
        if only and name not in only:
            continue
        best = None
        for path in sorted(glob.glob(f'{cand}/{name}~*.wav')):
            with wave.open(path) as w:
                a = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
                dur = w.getnframes() / w.getframerate()
            a = np.concatenate([np.zeros(8000, np.float32), a, np.zeros(8000, np.float32)])  # 앞뒤 0.5 s 조용함 (짧은 말 받아쓰기 헛소리 줄임, 파일은 그대로)
            segs, _ = m.transcribe(a, language='ko', beam_size=5, condition_on_previous_text=False, vad_filter=False)
            got = ''.join(s.text for s in segs).strip()
            r = (score(name, want, got), path, got, dur)
            if best is None or r[0] > best[0]:
                best = r
            if r[0] >= 1.0:
                break
        sc, path, got, dur = best
        shutil.copyfile(path, f'{out}/{name}.wav')
        rows.append((name, want, got, sc, os.path.basename(path).split('~')[1][:-4], dur))
        print(name, want, '→', got, round(sc, 2), flush=True)
    with open(f'{out}/STT.md', 'w', encoding='utf-8') as f:
        f.write('| 이름 | 말 | 받아쓰기 (faster-whisper small) | 닮음 | 후보 | 길이 s |\n|---|---|---|---|---|---|\n')
        for name, want, got, sc, seed, dur in rows:
            f.write(f'| {name} | {want} | {got} | {sc:.2f} | {seed} | {dur:.2f} |\n')
    print('match', sum(r[3] >= 1.0 for r in rows), '/', len(rows))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
