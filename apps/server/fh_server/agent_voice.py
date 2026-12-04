"""A24 로봇 이름 부르기 (11/29). 둘 다 A6 voice.py 의 read_audio · Transcriber · parse · result 를 그대로 쓴다.

- POST /api/v1/robots/{id}/voice/wake (앱 마이크, 팀장 18:15 결정): 앱이 소리 크기로 끊은 말 한 토막 →
  받아쓰기 → 「헤이 <로봇 이름>」 판정. 아니면 woke false 만 (들린 글을 돌려주지 않는다). 이름 뒤 명령이 한숨에
  붙어 있으면 /voice 와 같은 결과 (정지는 같은 STOP 길). 깨기만 했으면 앱이 대답하고 다음 한 마디는 /voice 로.
  인증 · CSRF · 권한은 /voice 와 같다 (ROBOT_STOP). 소리는 이 서버 밖으로 나가지 않는다.
- POST /api/v1/agent/voice (로봇 마이크 예비 · Go2 본체 설계): 에이전트 토큰. 서버는 로봇에 아무것도 보내지 않고
  로봇 안 Hub 가 폰과 같은 조종권 규칙으로 한다 (apps/agent/foothold_agent/voice/actor.py).
- POST /api/v1/agent/voice/command (실기 설치 길 · 11/30): 에이전트가 들은 몸 명령 하나를 그 로봇의 조종권 (USER lease)
  을 지금 쥔 화면 연결 하나에만 ScreenVoiceCommand 로 보낸다. 몸은 화면이 기존 길로 움직인다 (시뮬 /voice 와 같은 꼴).
  서버는 로봇에 보내지 않고 lease 를 만들지 않는다. 쥔 화면이 없으면 no_lease (VOICE-ONB-WEB-NOTE.md).
이름 판정은 에이전트와 같은 함수 (apps/agent/foothold_agent/voice/wake.py, 표준 라이브러리만) 를 쓴다.
"""
import asyncio
import os
from types import SimpleNamespace
from uuid import UUID, uuid4

from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import select

from apps.contracts import models as C
from .voice import PROMPT, Unavailable, parse, read_audio, result


async def transcribe(realtime, audio, api_error, prompt=None):
    try:
        return await (realtime.voice(audio) if prompt is None else realtime.voice(audio, prompt=prompt))
    except BlockingIOError:
        raise api_error(503, 'VOICE_BUSY', '앞선 말을 알아듣는 중입니다. 잠시 뒤 다시 말해 주세요.')
    except Unavailable:
        raise api_error(503, 'VOICE_UNAVAILABLE', '이 서버에 음성 인식 모델이 없습니다.')
    except ValueError:
        raise api_error(400, 'VOICE_AUDIO_INVALID', '녹음을 읽지 못했습니다. 10 초 안으로 다시 말해 주세요.')


def names(realtime, robot_id):
    """부를 이름: 로봇 이름 (DB) + 서버 설정 FH_VOICE_WAKE_NAMES (쉼표, 모든 로봇 공통 별명)."""
    from .models import Robot
    with realtime.factory() as db:
        name = db.scalar(select(Robot.name).where(Robot.id == robot_id))
    extra = [n.strip() for n in os.environ.get('FH_VOICE_WAKE_NAMES', '').split(',') if n.strip()]
    return [n for n in [name, *extra] if n]


def install(app, realtime, api_error, stop_records):
    from apps.agent.foothold_agent.voice.wake import match, stop_phrase

    @app.post('/api/v1/robots/{robot_id}/voice/wake')
    async def voice_wake(robot_id: UUID, request: Request):
        if realtime.owner_connection is None:
            raise api_error(503, 'SERVER_BUSY', '실시간 중재기 연결을 확인하세요.')
        await realtime.stop_actor(request.headers, request.cookies, robot_id)
        audio = await read_audio(request, api_error)
        called = names(realtime, robot_id)
        # 받아쓰기에 이름을 미리 알려 준다 (A6 낱말 앞에): 「에이프톨드」 가 아니라 「헤이 풋홀드」 로 적게.
        transcript = await transcribe(realtime, audio, api_error, prompt=' '.join('헤이 ' + n + '.' for n in called) + ' ' + PROMPT)
        # 정지 말은 이름 없이도, 이름 비교보다 먼저 (정지 우선 · mai 11/29 20:19). 다른 명령은 이름이 있어야
        hit = (None, transcript) if stop_phrase(transcript) else match(transcript, called)
        if hit is None:
            return C.VoiceWake(woke=False).model_dump(mode='json')
        if len(hit[1]) < 2:
            return C.VoiceWake(woke=True).model_dump(mode='json')
        command = parse(hit[1])  # 이름은 빼고 (로봇 이름에 명령 낱말이 들어 있어도 움직이지 않게)
        delivered = None
        if command == 'stop':
            actor, epoch = await realtime.stop_actor(request.headers, request.cookies, robot_id)
            records, reservations, delivered = stop_records(robot_id, actor, epoch)
            if reservations is not None:
                for reservation in reservations:
                    realtime.audit.commit(reservation)
            else:
                realtime.apply(records)
        return C.VoiceWake(woke=True, result=result(transcript, command, delivered)).model_dump(mode='json')

    @app.post('/api/v1/agent/voice')
    async def agent_voice(request: Request):
        realtime.agent_identity(request.headers)  # 401 · 403 · 503 (끊은 로봇) 은 여기서
        audio = await read_audio(request, api_error)
        transcript = await transcribe(realtime, audio, api_error)
        return result(transcript, parse(transcript)).model_dump(mode='json')

    @app.post('/api/v1/agent/voice/command')
    async def agent_voice_command(request: Request):
        robot_id = realtime.agent_identity(request.headers)
        raw = await request.body()
        if len(raw) > COMMAND_BYTES:
            raise api_error(413, 'VOICE_COMMAND_INVALID', '음성 명령이 너무 깁니다.')
        try:
            msg = C.AgentVoiceCommand.model_validate_json(raw)
        except ValidationError:
            raise api_error(400, 'VOICE_COMMAND_INVALID', '알 수 없는 음성 명령입니다.')
        return (await obey(realtime, robot_id, msg)).model_dump(mode='json')


COMMAND_BYTES = 2048


def forward(realtime, robot_id, msg):
    """그 로봇의 USER lease 를 지금 쥔 화면 연결 하나에만. 보낼 때 (send_body · notice_allowed) 그 연결이 아직 그 lease 를
    쥐었는지 다시 본다: 그 사이 반납 · 회수되면 보내지 않는다."""
    r = realtime.arbiter.robots.get(str(robot_id))
    holder = r.holder if r else None
    actor = holder.actor if holder is not None and holder.holder_type == 'USER' else None
    peer = realtime.screens.get(actor.connection) if actor is not None else None
    if peer is None or peer.closing or peer.actor != actor or not holder.lease_id:
        return C.AgentVoiceCommandResult(delivered=False, reason='no_lease')
    body = C.ScreenVoiceCommand(robot=UUID(str(robot_id)), lease_id=str(holder.lease_id),
                                result=result(msg.transcript, msg.command)).model_dump(mode='json')
    delivered = realtime.put(peer, {'_notice': body, '_lease': str(holder.lease_id)})
    return C.AgentVoiceCommandResult(delivered=delivered, reason=None if delivered else 'no_lease')



# ---------------------------------------------------------------- 음성 우선 (팀장 12/04 01:20 · 01:22, 범위 (B))
# 리모컨 > 사람이 누른 STOP > 음성 > 앱 단추 · 임무 · 정책. 자세 명령 (일어나 · 앉아 · 엎드려) 은 서버 음성 주인 (화면 없는
# USER actor) 이 조종권을 잠깐 쥐고, 시스템 잠금 (BOOT · 끊김 · 서버 회수) 이면 풀고, 자세 틀 하나를 보낸 뒤 원래 주인에게
# 돌려준다 (없었으면 비움). 걷기 · 돌기는 지금 길 (조종권 쥔 화면) 그대로, 시스템 잠금이면 그 화면 lease 로 먼저 풀기만.
# 사람 STOP 잠금 · 리모컨 사용 중에는 아무것도 바꾸지 않고 까닭만 돌려준다 (에이전트가 말함). 정지는 이 길이 아님 (늘 먹음).
# 전체 VOICE 주인 (계약 holder_type VOICE · 걷기도 서버가) 은 납품 뒤 일.
VOICE_USER_ID = 'b3346b00-d070-5bcc-9973-d1e3700825b0'  # uuid5(NAMESPACE_URL, 'fh-robot-voice')
VOICE_POSTURE = {'stand': 'stand_up', 'sit': 'stand_down', 'lie_down': 'stand_down'}
GRANT_WAIT_S = 3.0     # 넘김 (0 확인) · tick 의 잠긴 로봇 넘김 (2 s) 을 기다리는 한도
UNLOCK_WAIT_S = 2.0    # 풀기 뒤 에이전트가 latched False 를 알리기까지
POSTURE_WAIT_S = 12.0  # 자세 끝 (SUCCEEDED · REJECTED · FAILED) 을 기다린 뒤 조종권을 돌려준다 (심장 박동 만료 15 s 전)
POLL_S = 0.05


def voice_actor(rid):
    from .leases import Actor
    # 사람 id 칸 (stop by_user_id · 감사) 이 UUID. 에이전트가 이 id 의 unlock 은 사람 STOP 위에서 거절한다
    # (link/session.py VOICE_USER_ID 와 같은 값 · Codex 02:00 반려 1)
    return Actor(user=VOICE_USER_ID, session=f'voice:{rid}', connection=f'voice:{rid}', display_name='음성', role='OPERATOR')


def human_stop(realtime, rid):
    """사람이 누른 STOP 잠금 (시스템 잠금과 가름): 서버가 받은 사람 STOP 뒤 아직 안 풀림, 또는 에이전트 잠금 원인 이름."""
    peer = realtime.agents.get(rid)
    return bool(realtime.arbiter.robot(rid).user_stop or (peer is not None and peer.state.get('latch_cause') == 'user_stop'))


async def wait_for(test, limit):
    loop = asyncio.get_running_loop()
    end = loop.time() + limit
    while not test():
        if loop.time() >= end:
            return False
        await asyncio.sleep(POLL_S)
    return True


async def obey(realtime, robot_id, msg):
    rid = str(robot_id)
    peer = realtime.agents.get(rid)
    if peer is None or peer.closing:
        return forward(realtime, robot_id, msg)
    if remote_active(peer):
        return C.AgentVoiceCommandResult(delivered=False, reason='remote_active')
    latched = peer.state.get('latched') is not False
    if human_stop(realtime, rid):  # 잠금 보고가 오기 전이어도 서버가 받은 사람 STOP 이면 (음성 넘김은 출력 0 만 보고 받으므로)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched')
    r = realtime.arbiter.robot(rid)
    holder = r.holder if r.holder and r.holder.actor and r.holder.holder_type == 'USER' else None
    # 돌려줄 사람과 그 사람이 받은 권한 (승인 granted · 기간 A4) 그대로 (Codex 02:00 반려 2)
    previous = (holder.actor, holder.granted, (holder.duration, holder.until) if holder.duration else None) if holder else None
    if legacy_agent(peer) and not latched:
        # 옛 에이전트 (stop_seen 없음, Codex 12/04 4 차 반려 3 · Jetson 41073e3a1): 잠기지 않은 로봇의 넘김 STOP 을 확인하지
        # 못해 음성 주인이 조종권을 받지 못하고 화면 조종권까지 비운다. 서버만 먼저 올려도 지금처럼: 쥔 화면에 전달.
        return forward(realtime, robot_id, msg)
    if rid in realtime.__dict__.get('voice_gestures', {}):
        # 음성 동작 (인사 · 악수 · 하트 · 기지개) 이 몸에서 끝나기 전의 새 음성 명령은 거절만 (BUSY · Codex 12/04 음성 인사
        # 반려 3): 지금 lease · 돌려줄 사람 (previous) · 끝 대기를 건드리지 않는다. 정지는 이 길이 아님 (늘 먹음).
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    if msg.command in VOICE_POSTURE:
        # 자세 (일어나 · 엎드려) 는 화면 조종권과 상관없이 서버 음성 주인이 명령 동안만 쥐고 실행한다 (팀장 02:38 ·
        # Codex 합친 판 반려 2: 화면이 쥔 잠기지 않은 로봇에 넘기면 웹에 voice_command 처리기가 없어 서지 않음)
        return await posture(realtime, rid, peer, msg, previous)
    if msg.command in DRIVES:  # 이동 (팀장 12/04 01:59 「앞으로 가 · 돌아 도 반드시」): 그 명령 동안만 음성 주인
        return await drive(realtime, rid, peer, msg, previous)
    if msg.command in C.VOICE_ACTIONS:
        # 인사 · 악수 · 하트 · 기지개 (팀장 12/04 11:57 「인사해 했는데 안 하잖아」): 웹에 voice_command 처리기가 없어
        # 화면에 넘기면 몸이 안 움직인다. 자세와 같은 음성 주인 길 (쥐기 → 시스템 잠금 풀기 → 동작 → 돌려주기).
        return await gesture(realtime, rid, peer, msg, previous)
    if latched and holder is not None and not r.transfer:
        # 걷기 · 돌기: 조종권 쥔 화면이 움직이므로 시스템 잠금만 그 lease 로 먼저 푼다 (다음 명령이 막히지 않게)
        try:
            realtime.apply(realtime.arbiter.unlock(rid, holder.actor, holder.lease_id, r.stop_gen))
        except Exception:
            pass
    return forward(realtime, robot_id, msg)


RESTING = ('SITTING', 'LYING', 'TRANSITIONING')


def resting(peer):
    posture = peer.state.get('posture')
    return isinstance(posture, dict) and posture.get('state') in RESTING


async def take_voice(realtime, rid, peer, previous, standing=False):
    """음성 주인에게 조종권 (평소 넘김) · 시스템 잠금이면 풀기. lease_id 또는 거절 결과.
    standing: 서서 하는 동작. 넘김 뒤 잠금 풀기 직전에 자세를 다시 보고 쉬는 자세 (엎드림 · 앉음 · 바뀌는 중) 면 풀지 않고
    돌려준다 (Codex 12/04 음성 인사 반려 5: 넘김 도중 엎드리면 순정 동작 계획이 stand_up 을 앞에 붙임)."""
    from .leases import LeaseError
    arbiter, voice = realtime.arbiter, voice_actor(rid)
    r = arbiter.robot(rid)
    if r.transfer or (r.holder and r.holder.holder_type == 'RUN'):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')  # 넘김 중 · 임무 몫은 이번 범위 밖
    if not (r.holder and r.holder.actor == voice):
        realtime.apply(arbiter.begin(rid, voice, cause='lease_transfer', notice='voice_takeover' if previous else None))
        realtime.__dict__.setdefault('voice_returns', {}).pop(rid, None)
        r.voice_for = (voice, previous)
    if not await wait_for(lambda: r.holder is not None and r.holder.actor == voice, GRANT_WAIT_S):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    lease_id = r.holder.lease_id
    try:
        if standing and resting(peer):
            raise LeaseError('WRONG_POSTURE', '')
        if peer.state.get('latched') is not False:
            if human_stop(realtime, rid):  # 그새 사람이 STOP
                raise LeaseError('LATCHED', '')
            realtime.apply(arbiter.unlock(rid, voice, lease_id, r.stop_gen))
            if not await wait_for(lambda: peer.state.get('latched') is False, UNLOCK_WAIT_S):
                raise LeaseError('UNLOCK_TIMEOUT', '')
    except LeaseError:
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if human_stop(realtime, rid) else 'refused')
    return lease_id


def background(realtime, coroutine):
    realtime.voice_tasks = getattr(realtime, 'voice_tasks', set())
    task = asyncio.get_running_loop().create_task(coroutine)
    realtime.voice_tasks.add(task)
    task.add_done_callback(realtime.voice_tasks.discard)


# 서버 음성 이동 (Codex 12/04 2 차 반려 1): 에이전트 서버 조종 허용표 (go2_direct/sink.py SERVER_ALLOWED) 안 값만.
# 화면의 음성 결과 (voice.DRIVES · 시뮬 SI) 와 따로 둔다. 에이전트가 목표값까지 기울기 (앞뒤 0.75 m/s² · 옆 0.5 ·
# 돌기 1.25 rad/s²) 로 올리고 0 에서 0.3 s 안에 멈추므로 시간은 그 기울기로 거리 · 각을 맞춘 값 (어림).
DRIVES = {
    'forward': ([1.5, 0.0, 0.0], 1.5),      # 약 1 m (0.84 + 제동 0.13)
    'back': ([-1.5, 0.0, 0.0], 1.2),        # 약 0.6 m
    'left': ([0.0, 1.0, 0.0], 1.45),        # 옆걸음 약 0.6 m
    'right': ([0.0, -1.0, 0.0], 1.45),
    'turn_left': ([0.0, 0.0, 0.5], 3.3),    # 약 90 도 (0.5 rad/s 까지 0.4 s)
    'turn_right': ([0.0, 0.0, -0.5], 3.3),
    'turn_around': ([0.0, 0.0, 0.5], 6.45),  # 약 180 도
}


def legacy_agent(peer):
    """넘김 STOP 을 받은 것을 stop_seen 으로 알리지 않는 옛 에이전트 (상태를 받았는데 그 칸이 없음)."""
    return 'latched' in peer.state and peer.state.get('stop_seen') is None


def remote_active(peer):
    """리모컨이 이긴다 (팀장 위계 리모컨 > 사람 STOP > 음성): 화면 · 폰 길 remote_held, 설치 go2 는 막대를 움직이는 중
    remote_stick (잡기만 한 것은 아님, 리모컨 안내와 같은 기준)."""
    return peer.state.get('remote_held') is True or peer.state.get('remote_stick') is True


async def drive(realtime, rid, peer, msg, previous):
    """음성 이동 (DRIVES 축 · 시간) 을 음성 주인 lease 로: 0 틀 하나 (새 lease · 풀림 뒤 에이전트가 먼저 0 을 기다림) 뒤 20 Hz cmd.
    매 틀 보내기 직전에 음성 주인 · 같은 lease · 풀림 · 연결 · STOP (stop_ref · 사람 STOP) · 리모컨을 다시 보고, 서버가
    STOP 을 내보내면 (Realtime.apply) 그 자리에서 고리를 깨워 끊는다. 에이전트 잠금 보고가 늦어도 STOP 뒤 0 아닌 틀은 없다.
    이동 중에 새 음성 이동이 오면 (Codex 12/04 3 차 반려 2 · 팀장 「새 음성 명령은 늘 따른다」) 같은 고리가 그 명령을
    이어받아 처음부터 끝까지 간다 (같은 lease · 순번, 돌려줄 사람은 처음 명령의 것). 끝에 0 한 번, 그 뒤 돌려준다."""
    job = realtime.__dict__.setdefault('voice_jobs', {}).get(rid)
    r = realtime.arbiter.robot(rid)
    if (job is not None and not job['done'] and r.holder is not None and r.holder.actor == job['voice']
            and r.holder.lease_id == job['lease_id']):
        axes, duration = DRIVES[msg.command]
        job.update(axes=list(axes), end=asyncio.get_running_loop().time() + duration)
        job['kick'].set()   # 끝 정지 대기 (DRIVE_SETTLE_S) 중이면 바로 깨워 새 명령을 그 시간 끝까지 (Codex 4 차 반려 1)
        return C.AgentVoiceCommandResult(delivered=True, reason='voice')
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    axes, duration = DRIVES[msg.command]
    job = dict(voice=voice_actor(rid), lease_id=lease_id, previous=previous, axes=list(axes),
               end=asyncio.get_running_loop().time() + duration, done=False, kick=asyncio.Event())
    realtime.voice_jobs[rid] = job
    background(realtime, drive_loop(realtime, rid, peer, job))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


DRIVE_TICK_S = 0.05
DRIVE_SETTLE_S = 0.3
DRIVE_REARM_S = 0.5     # 비영을 보내는 동안 applied 0 이 이만큼 이어지면 중립을 다시 (자동 잠금이 풀린 뒤 에이전트 need_neutral)


async def drive_loop(realtime, rid, peer, job):
    arbiter = realtime.arbiter
    r = arbiter.robot(rid)
    voice, lease_id = job['voice'], job['lease_id']
    stopped = asyncio.Event()
    stops = realtime.__dict__.setdefault('voice_stops', {})
    stops[rid] = stopped
    stop_ref = r.stop_ref

    def mine():
        return (not stopped.is_set() and r.stop_ref == stop_ref and not r.user_stop
                and r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id
                and not r.transfer and not peer.closing and peer.state.get('latched') is False
                and not remote_active(peer) and realtime.agents.get(rid) is peer)

    async def tick(seconds=DRIVE_TICK_S):
        # STOP (stopped) 은 늘, 새 음성 명령 (kick) 은 끝 정지 대기에서 바로 깨운다
        kick = job['kick']
        kick.clear()
        waits = [asyncio.ensure_future(stopped.wait()), asyncio.ensure_future(kick.wait())]
        try:
            await asyncio.wait(waits, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for w in waits:
                w.cancel()
    loop = asyncio.get_running_loop()
    seq = r.holder.seq + 1 if r.holder else 0
    zero_since = None

    def unapplied():
        # 자동 잠금 가지 (Codex 4 차 합치기): 내부 정지 동안 latched=false 로 보고하고, 풀린 뒤에는 새 중립 전까지
        # 비영을 버린다. 비영을 보내는 동안 applied 0 이 DRIVE_REARM_S 이어지면 중립을 한 번 더 보낸다 (0 은 늘 안전).
        # 못 간 시간은 돌려주지 않는다: 음성 이동은 명령 시간을 넘지 않는다 (Codex 합친 판 반려 1)
        nonlocal zero_since
        applied = peer.state.get('applied')
        if applied is None or any(applied):
            zero_since = None
            return False
        now = realtime.clock()
        # 송신 주기 사이에 받은 비영 보고 (accept_state 가 적은 때) 도 연속 시간을 처음부터 (Codex 합친 판 2 차 반려 2)
        zero_since = max(now if zero_since is None else zero_since, peer.applied_moved_at)
        return now - zero_since >= DRIVE_REARM_S
    try:
        if mine():
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))  # 첫 0 (에이전트 need_neutral)
            seq += 1
            await tick()
        while mine():
            if loop.time() < job['end']:
                if any(job['axes']) and unapplied():
                    realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))
                    seq += 1
                    zero_since = None
                    await tick()
                    continue
                realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, list(job['axes'])))
                seq += 1
                await tick()
                continue
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))
            seq += 1
            zero_since = None
            await tick(DRIVE_SETTLE_S)
            if loop.time() >= job['end']:
                break   # 쉬는 동안 새 명령이 이어받지 않았다
        if r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id:
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))
    except Exception:
        pass
    finally:
        job['done'] = True   # 이 뒤로 await 없이 돌려준다: 새 명령은 새 고리 (take_voice) 로
        if stops.get(rid) is stopped:
            del stops[rid]
        if realtime.voice_jobs.get(rid) is job:
            del realtime.voice_jobs[rid]
        give_back(realtime, rid, voice, job['previous'])


async def posture(realtime, rid, peer, msg, previous):
    from .leases import LeaseError
    voice = voice_actor(rid)
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    try:
        request_id = 'voice-' + uuid4().hex
        realtime.send_posture(rid, voice, SimpleNamespace(id=request_id, lease_id=lease_id, action=VOICE_POSTURE[msg.command]))
    except LeaseError:
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if human_stop(realtime, rid) else 'refused')
    background(realtime, finish(realtime, rid, peer, voice, previous, request_id))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


async def gesture(realtime, rid, peer, msg, previous):
    """앱 동작 단추와 같은 send_action (Greet 는 순정이면 에이전트가 Scrape 로). 엎드림 · 앉음 · 바뀌는 중이면 잠금을
    풀지 않고 거절 (엎드린 로봇을 음성으로 풀지 않음). 동작 관문 (멈춤 · 저수준 · 승인) 은 send_action 그대로."""
    from .leases import LeaseError
    if resting(peer):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    voice = voice_actor(rid)
    r = realtime.arbiter.robot(rid)
    if r.holder is not None and r.holder.actor == voice:
        # 다른 음성 명령 (이동 · 자세) 이 아직 음성 주인으로 쥐고 있다: 돌려줄 사람을 잃지 않게 거절만 (반려 3)
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    gestures = realtime.__dict__.setdefault('voice_gestures', {})
    if rid in gestures:
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    request_id = 'voice-' + uuid4().hex
    gestures[rid] = request_id   # 넘김 대기 중 들어온 두 번째 음성 명령도 거절 (await 전에 자리 잡음)
    try:
        lease_id = await take_voice(realtime, rid, peer, previous, standing=True)
    except BaseException:
        gestures.pop(rid, None)
        raise
    if not isinstance(lease_id, str):
        gestures.pop(rid, None)
        return lease_id
    try:
        if resting(peer):   # 풀림 대기 사이에 자세가 바뀜 (반려 5): 동작을 보내지 않고 돌려준다
            raise LeaseError('WRONG_POSTURE', '')
        realtime.send_action(rid, voice, SimpleNamespace(id=request_id, lease_id=lease_id, action=msg.command,
                                                         params=C.Go2ActionParams(), confirmed=False))
    except BaseException as error:
        gestures.pop(rid, None)
        if not isinstance(error, LeaseError):
            raise
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if human_stop(realtime, rid) else 'refused')
    background(realtime, finish(realtime, rid, peer, voice, previous, request_id, key='action_result'))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


async def finish(realtime, rid, peer, voice, previous, request_id, key='posture_result'):
    # 동작 (action_result) 은 에이전트가 SDK 수락 뒤 몸 추적이 끝날 때까지 RUNNING 으로 둔다 (Codex 12/04 음성 인사 반려 2):
    # 그 끝을 받은 뒤에만 돌려준다. 상한을 넘기면 돌려주고, 에이전트는 조종권이 바뀐 동작을 끊고 정지한다.
    def done():
        result = peer.state.get(key) or {}
        return result.get('request_id') == request_id and result.get('status') != 'RUNNING'
    try:
        await wait_for(done, POSTURE_WAIT_S)
    finally:
        gestures = realtime.__dict__.get('voice_gestures', {})
        if gestures.get(rid) == request_id:
            del gestures[rid]
        give_back(realtime, rid, voice, previous)


def give_back(realtime, rid, voice, previous):
    """음성 주인이 아직 쥐었을 때만: 원래 화면이 아직 붙어 있으면 그 사람에게 (평소 넘김 · 잠그지 않음), 아니면 비운다."""
    arbiter = realtime.arbiter
    r = arbiter.robot(rid)
    if r.voice_for and r.voice_for[0] == voice and not (r.transfer and r.transfer.actor == voice):
        r.voice_for = None   # 음성이 더는 쥐지 않음 (돌려줌 · 사람이 인수함)
    if not (r.holder and r.holder.actor == voice) or r.transfer:
        return
    back = previous if previous is not None and realtime.can_receive(previous[0], rid, previous[1]) else None
    if back is not None:
        actor, granted, period = back
        realtime.apply(arbiter.begin(rid, actor, cause='lease_transfer', granted=granted))
        if r.transfer is not None and r.transfer.actor == actor:
            r.transfer.period = period
            # 넘김 확인 (accept_state) 의 O_OWN 검사 대신 can_receive (빌린 조종권도 돌려받음)
            realtime.__dict__.setdefault('voice_returns', {})[rid] = (actor, granted)
    else:
        realtime.apply(arbiter.revoke(rid, voice, cause='lease_release'))
