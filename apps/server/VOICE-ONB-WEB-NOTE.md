분류: 화면 작업 메모 (app-design 몫 · 웹은 이 커밋에서 고치지 않음)
작성: app-lx 하위 작업 (Claude, 오흥재 지시) · 2026-11-30
근거: apps/server/fh_server/agent_voice.py forward · contracts ScreenVoiceCommand · AgentVoiceCommand · AgentVoiceCommandResult · 시험 apps/server/tests/test_agent_voice.py
요지: 실기 로봇 마이크가 들은 몸 명령은 서버가 그 로봇의 조종권을 쥔 화면 연결 하나에만 `voice_command` 로 보낸다. 화면이 기존 조종 길로 실행해야 몸이 움직인다
상태: 서버 · 에이전트 쪽 완료 (커밋 voiceonb 가지) · 화면 미구현 · 실기 미확인

## 흐름
1. 로봇 (Jetson, 설치 길) 이 「헤이 풋홀드」 뒤 한 마디를 서버 /api/v1/agent/voice 로 받아쓴다 (지금과 같음).
2. 정지 말은 로봇 안에서 바로 STOP 으로 잠근다 (서버 · 화면을 기다리지 않음). 「상태 알려줘」 는 로봇이 말로만 알린다.
3. 몸 명령 (전진 · 후진 · 왼쪽 · 오른쪽 · 왼쪽 돌기 · 오른쪽 돌기 · 뒤로 돌기 · 재개 · 복귀 · 앉아 · 엎드려 · 일어나) 이면
   로봇은 움직이지 않고 POST /api/v1/agent/voice/command 로 올린다. 로봇이 정지 잠김 · 현장 승인 닫힘이면 올리지 않고 그 까닭을 말한다.
4. 서버는 그 로봇의 USER lease 를 지금 쥔 화면 연결 하나에만 아래 메시지를 보낸다. 쥔 화면이 없으면 로봇에 `no_lease` 를 돌려주고
   로봇은 「조종 중인 화면이 없어요」 를 말한다. 같은 사람의 다른 화면 연결 · 보는 화면에는 가지 않는다.
   보낼 때 그 연결이 아직 그 lease_id 를 쥐었는지 다시 본다 (반납 · 회수 뒤에는 안 감).

## 화면이 받는 메시지 (fh-rt/1, contracts `ScreenVoiceCommand`)
```json
{"t": "voice_command", "robot": "<robot uuid>", "lease_id": "<지금 쥔 lease>",
 "result": {"transcript": "앞으로 가", "command": "forward", "stop_delivered": null,
            "drive": {"axes": [0.5, 0.0, 0.0], "duration_s": 2.0}, "run_op": null, "posture": null}}
```
`result` 는 앱 마이크 /voice 의 `VoiceResult` 와 같은 꼴이다 (models.py VoiceCommand 주석).

## 화면이 할 일
- `lease_id` 가 지금 화면이 쥔 lease 와 다르면 버린다.
- drive: 지금 키보드 · 막대와 같은 cmd 흐름에 axes 를 duration_s 동안 넣고 0 으로 돌린다. STOP · 새 말 · 손 입력이 오면 남은 drive 를 버린다.
- posture: ScreenPosture (stand_down = 앉아 · 엎드려, stand_up = 일어나). run_op: ScreenRunControl (resume · return).
- action: 생성된 TS 계약의 `VOICE_ACTIONS`와 `VoiceAction`을 쓴다. `result.action`이 있으면 같은 이름의 동작 단추 경로로 보낸다.
- 실행 여부와 거절 까닭 (잠김 · 자세 중 · 관문) 은 지금 화면 단추가 보이는 그대로 보인다. 서버 구동 관문 · 현장 승인 · 잠김은 화면 길에서 그대로 걸린다.
- 로봇 쪽 사건 VOICE_COMMAND (outcome `sent`) 는 「보냈다」 뜻이다. 화면이 실행한 결과는 화면 조종 기록에 남는다.

## 입력원 스위치와 겹침 (inputsw-1130 · 830a41f2 의 input_*_enabled)
- 화면이 voice_command 로 보내는 cmd 에 `source='voice'` 를 붙이는 일은 그 단위가 dev 에 합쳐진 뒤에 한다.
  이번 커밋은 서버 cmd 계약의 source 칸을 지금 그대로 둔다 (화면 cmd 는 키보드와 같은 입력으로 보인다).
- 합친 뒤: 음성 입력이 꺼진 로봇이면 화면은 voice_command 를 실행하지 않고 「음성 입력 꺼짐」 을 보인다.
  서버는 그때 source='voice' cmd 를 input_voice_enabled 로 거른다 (그 단위의 규칙을 따름).
