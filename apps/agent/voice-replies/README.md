# 본체 스피커 말소리 묶음 (FOOTHOLD_VOICE_REPLIES)

- 분류: 에이전트 음성 · 소리 파일
- 작성: Claude 세션 (mai 11/30 22:45 지시, 주인 app-lx), 2026-11-30
- 근거: runner.py `CUES` · `REPLY` · `say(<한 일>-<명령>, <한 일>)`, actor.py 결과 이름 · `OUTCOME_KO`. ready.wav 를 만든 스크립트 `~/data/foothold-app-final/voice-a25/audiohub/make_ready.py`
- 요지: ready.wav 와 같은 로컬 TTS · 같은 설정으로 39 개 문장을 만들고 faster-whisper small 로 다시 받아써 대조. 숫자 0~9 는 이 TTS 로 알아들을 수 없어 넣지 않음
- 상태: 파일만. Jetson 복사 · 실기 스피커 청취 안 함

## 만든 길

- TTS: `facebook/mms-tts-kor` (VITS, `~/data/models/hf` 캐시만 · 내려받지 않음 · 돈 들지 않음). ready.wav 를 만든 그 모델이다.
- 설정 (ready.wav 와 같음): `speaking_rate 1.3` · 앞뒤 조용한 곳 잘라 냄 · 최대 진폭 0.2 · 16 kHz mono s16.
- 확인: make.py 로 ready 를 씨앗 7 로 다시 만들면 Jetson 의 ready.wav 와 SHA256 이 같다 (`c3218d8c…`). 이 폴더의 ready.wav 는 그 파일 그대로다.
- 고르기: 말마다 씨앗 1~8 (약한 것은 9~20 까지) 후보를 만들고, stt.py 가 받아써 가장 닮은 씨앗을 고른다.
- 모델 사용 조건: MMS-TTS 는 CC-BY-NC 4.0 (비상업). 납품 · 판매 전에 확인할 것.

```
~/data/venvs/tts-ko/bin/python make.py <후보 폴더> [씨앗 a-b] [이름 …]
~/data/venvs/foothold-voice/bin/python stt.py <후보 폴더> <결과 폴더> [이름 …]
```

## 대조 결과

[STT.md](STT.md). 39 개 중 맞음 27 · 비슷 (받침 · 띄어쓰기 하나) 9 · 약함 3.

- 약함: `ready` · `mission-active` 는 「풋홀드」 가 「포톨드」 로 들린다 (팀장이 22:35 본체에서 들은 ready.wav 와 같은 발음). `cue-mission` 은 「임무를」 이 「인물을」 로 들린다 (씨앗 1~20 중 가장 나은 것).
- 숫자 0~9: 한 글자 (0.2~0.4 s) 는 따로 들어도, 이어 붙여 들어도 받아쓰기가 거의 못 맞혔다 (「삼」 → 「한」, 「오」 · 「이」 · 「구」 → 빈칸). 「공」 · 「사암」 같은 다른 적기와 느린 말 (rate 1.0 · 0.8) 도 같았다. 그래서 이 폴더 · Jetson 복사 폴더에 넣지 않았다.

## 이름 (코드가 부르는 것 · 아직 안 부르는 것)

- 코드가 부름: `ready` · `cue-policy` · `cue-stop` · `cue-mission` · `wake` · 결과 이름 (`done` · `stopped` · `interrupted` · `unknown` · `stale` · `held` · `run_active` · `latched` · `gate_closed` · `unsupported` · `refused` · `server_error` · `error` · `sent` · `no_lease`) · `done-<명령>` (forward · back · left · right · turn_left · turn_right · turn_around · sit · stand · lie_down) · `status_<무엇>` 여섯.
- 아직 코드가 부르지 않음: `mission-active` (풋홀드 임무 중입니다) · `registered` (로봇이 풋홀드에 등록되었습니다) · `pair-code` (등록 코드입니다; 「등록 코드」 두 낱말만이면 「등록 곧」 으로 들려 「입니다」 를 붙임).
- 만들지 않음: `status.wav` (status_ 여섯이 다 있어 쓰일 일 없음) · `done-resume` · `done-return` (「했습니다」 로 대신 됨).
