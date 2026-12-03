# 본체 스피커 말소리 묶음 (FOOTHOLD_VOICE_REPLIES)

- 분류: 에이전트 음성 · 소리 파일
- 작성: Claude 세션 (mai 11/30 22:45 · 23:32 지시, 주인 app-lx), 2026-12-01
- 근거: runner.py `CUES` · `REPLY` · `say(<한 일>-<명령>, <한 일>)`, actor.py 결과 이름 · `OUTCOME_KO`. 출처 · 라이선스 `~/data/models/melo-src/LICENSES/SOURCES.md`
- 요지: MeloTTS 한국어 한 목소리로 49 개 (문장 39 · 숫자 10). faster-whisper small 대조 49/49 맞음
- 상태: 파일 · 부르는 코드 (12/01 voice-wire). Jetson 복사 · 실기 스피커 청취 안 함

## 바뀐 것 (12/01)

11/30 판 (MMS-TTS) 은 모델이 CC-BY-NC 4.0 (비상업) 이고 숫자를 내지 못해 묶음 전체를 MeloTTS 로 다시 만들었다. ready.wav 도 새 목소리다 (1.38 s → 2.00 s).

## 만든 길

- TTS: MeloTTS (코드 MIT, `myshell-ai/MeloTTS`) · 가중치 `myshell-ai/MeloTTS-Korean` (MIT) · 한국어 BERT `kykim/bert-kor-base` (아래 주의). 이 기기 CPU, 돈 · 외부 API 없음.
- 형식: 44.1 kHz 출력 → 16 kHz mono s16 · 앞뒤 조용한 곳 잘라 냄 · -12 LUFS (BS.1770) · true peak -1 dBTP 아래 (make.py `level`: 넘치는 봉우리만 미리 보기 3 ms · 풀림 80 ms 제한기, 가장 많이 누른 곳 5 dB · 평균 1.9 dB).
- 크기 (12/03 05:25 팀장 「순정 "I'm Here" 보다 5 배 작다」): 11/30 ~ 12/03 판은 최대 진폭 0.2 (-14 dBFS) 로 묶여 -23 ~ -30 LUFS 였다. 소리는 audiohub megaphone 으로 순정과 같은 스피커 · 같은 본체 음량을 지나고 에이전트는 음량을 바꾸지 않으므로 파일 크기가 원인. 76 개 모두 `make.py --level` 로 같은 목소리 그대로 +12 ~ +16 dB (약 4 ~ 6 배) 키웠다. 크기만 바꾼 소리 21 개를 다시 받아써 보니 16 개 1.00, gait-classic 은 1.00 → 0.74 (「준비와 이어」) 였는데 제한기 없이 이득만 준 판도 같게 적어 받아쓰기 모델의 크기 버릇으로 본다 (사람 귀 미확인).
- 고르기: 말마다 (적기 × 빠르기 1.0 · 0.85 × 씨앗 1~4, 약한 것은 1~8) 후보를 만들고, stt.py 가 앞뒤 0.5 s 조용함을 붙여 받아써 처음 맞는 후보를 고른다.

```
HF_HOME=~/data/models/hf-melo ~/data/venvs/melo-ko/bin/python make.py <후보 폴더> [씨앗 a-b] [이름 …]
~/data/venvs/foothold-voice/bin/python stt.py <후보 폴더> <결과 폴더> [이름 …]
```

## 라이선스 주의

`kykim/bert-kor-base` 는 모델 카드에 라이선스가 없고, 원 저장소 LMkor 는 Apache-2.0 이라 적으면서 README 에 「모델의 상업적 사용의 경우 MOU 를 통해 무료로 사용」 이라고도 적는다. 합성할 때만 이 기기에서 쓰고 Jetson 에는 wav 만 간다. 그래도 납품 전에 확인이 필요하다.

## 대조 결과

[STT.md](STT.md). 49/49 맞음.

- 「풋홀드」: 받아쓰기는 「푸톨드」 로 적는다. 표준 발음 (ㅅ 받침 → ㄷ, 뒤 ㅎ 과 만나 ㅌ) 그대로이므로 맞음으로 셈 (stt.py `BRAND`). 「풋 홀드」 · 「풋. 홀드」 로 띄우면 「푸트홀트」 로 더 멀어져서 붙여 쓴다.
- 적기를 바꾼 것 (make.py `SPELL` · `PARAMS`): 숫자 8 은 「팔」 이 「타」 로 나서 「빨」 을 느리게 (0.75 · noise 1.0), 숫자 6 은 「육」 끝이 사라져 「유크」, `cue-mission` 은 「임 무를 시작합니다」 (붙이면 「인물을」).
- 말을 바꾼 것: `done-stand` 「일어섰습니다」 → 「일어났습니다」 (「이루어섰습니다」 로 들림), `run_active` 「임무 중이라 못 해요」 → 「지금은 임무 중이라 못 해요」 (「인무중」 으로 들림), `pair-code` 는 「등록 코드」 로 되돌림.
- 숫자는 한 개씩 따로 받아쓴 것이다. 이어 붙여 읽는 소리 (등록 코드 읽기) 는 재지 않았다.

## 이름 (코드가 부르는 것 · 아직 안 부르는 것)

- 코드가 부름: `ready` · `cue-policy` · `cue-stop` · `cue-mission` · `wake` · 결과 이름 (`done` · `stopped` · `interrupted` · `unknown` · `stale` · `held` · `run_active` · `latched` · `gate_closed` · `unsupported` · `refused` · `server_error` · `error` · `sent` · `no_lease`) · `done-<명령>` (forward · back · left · right · turn_left · turn_right · turn_around · sit · stand · lie_down) · `status_<무엇>` 여섯.
- 주기 알림은 대기 중 `ready.wav`, 임무 중 `mission-active.wav`를 쓴다. 켤 때 인사는 `ready.wav`를 한 번 낸다.
- 12/01 더함: `registered` (이 실행에서 페어링을 마친 뒤 로봇 상태가 처음 신선할 때 한 번, `ready` 보다 먼저) · `pair-code` + `digit-0` ~ `digit-9` (setup connect 가 페어링 코드를 받으면 음성이 켜져 있을 때 한 번, 「등록 코드」 뒤 한 자씩).
- 12/03 19:55 팀장 더함 (같은 MMS 남자 목소리 · make.py · stt.py 로 고름, 받아쓰기 small · large-v3 둘 다 글귀 그대로): `scan-start` (Classic 강제 전환 · 2010 확인 뒤 지도 길이 start 를 받음, 그 Classic 걸음 말은 내지 않음) · `scan-go` (바로 앞 8 초 안에 `gait-classic` 을 이미 말했을 때) · `scan-done` (저장 요청) · `mission-resume` · `mission-next` (웨이포인트 하나 마치고 다음) · `return-start` (끝 자리로 감, 다시 고름). 배터리 말은 충전 시작 (알림 뒤 가장 낮은 값보다 2 % 오름) 뒤 다시 내려가면 다시 한 번.
- 만들지 않음: `status.wav` (status_ 여섯이 다 있어 쓰일 일 없음) · `done-resume` · `done-return` (「했습니다」 로 대신 됨).

## R103 행동 명령 대답 (12/04)

- `ack.wav` 「네, 알겠습니다.」 하나로 모든 행동 명령에 대답한다 (k0 씨앗 1, faster-whisper small 되읽기 1.00). 명령마다 있던 `ack-<명령>.wav` 아홉은 지웠고, runner 도 그 이름을 부르지 않는다 (Jetson 에 남은 옛 파일이 끼지 않게).
- `held.wav` 는 R107 조종권 글귀 「현재 조종권이 없습니다. 조종권 요청을 진행하세요.」 (k0 씨앗 3, 되읽기 1.00).
- 영어 「Yes, Sir」 는 만들지 않았다. 이 MMS 모델은 한국어 전용이라, 영어를 내려면 다른 모델 (다른 목소리) 이 필요하다. 목소리를 바꾸지 않는다는 결정 (R106) 과 부딪혀 팀장 결정이 필요하다.
