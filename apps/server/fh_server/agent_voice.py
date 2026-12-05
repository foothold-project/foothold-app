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


def agent_prompt(called):
    """로봇 마이크 받아쓰기 안내 글: 부를 이름 + 낱말표 (/voice/wake 와 같은 꼴)."""
    return ' '.join('헤이 ' + n + '.' for n in called) + ' ' + PROMPT


def agent_result(transcript, called):
    """「헤이 <이름> 앞으로 가」 한숨: 이름을 뺀 뒤 명령을 고른다 (이름에 명령 낱말이 있어도 · Codex 7 차 P2)."""
    from apps.agent.foothold_agent.voice.wake import match
    hit = match(transcript, called)
    return result(transcript, parse(hit[1] if hit is not None else transcript))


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
        robot_id = realtime.agent_identity(request.headers)  # 401 · 403 · 503 (끊은 로봇) 은 여기서
        audio = await read_audio(request, api_error)
        called = names(realtime, UUID(robot_id))
        from urllib.parse import unquote
        sent = [n.strip()[:32] for n in unquote(request.headers.get('x-fh-voice-names', '')).split(',') if n.strip()][:8]
        called += [n for n in sent if n not in called]  # 로봇이 깨움에 쓰는 이름도 (Codex 8 차 P2)
        # 로봇 마이크 (A25): 깨움 판정도 이 글로 하므로 이름을 미리 알려 준다 (/voice/wake 와 같은 안내).
        transcript = await transcribe(realtime, audio, api_error, prompt=agent_prompt(called))
        return agent_result(transcript, called).model_dump(mode='json')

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
VOICE_POSTURE = {'stand': 'stand_up', 'lie_down': 'stand_down'}
# 앉아 는 엎드려 (stand_down) 와 다른 자세 (팀장 12/04 21:46 · LIST 06): 화면 「앉기」 단추 (robotact Sit · R1+B) 와 같은
# 동작 길. 앉은 뒤 「일어나」 는 화면 standCmd 처럼 RiseSit (서버가 본 앉음 = 측정 SITTING 또는 마지막 자세 동작 Sit).
VOICE_SIT = 'Sit'
VOICE_POSTURES = ('sit', *VOICE_POSTURE)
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
    if peer.state.get('remote_held') is True:
        return C.AgentVoiceCommandResult(delivered=False, reason='remote_active')
    latched = peer.state.get('latched') is not False
    if human_stop(realtime, rid):  # 잠금 보고가 오기 전이어도 서버가 받은 사람 STOP 이면 (음성 넘김은 출력 0 만 보고 받으므로)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched')
    r = realtime.arbiter.robot(rid)
    holder = r.holder if r.holder and r.holder.actor and r.holder.holder_type == 'USER' else None
    # 돌려줄 사람과 그 사람이 받은 권한 (승인 granted · 기간 A4) 그대로 (Codex 02:00 반려 2)
    previous = (holder.actor, holder.granted, (holder.duration, holder.until) if holder.duration else None) if holder else None
    if holder is not None and holder.actor == voice_actor(rid):
        # 음성이 쥔 채 겹쳐 온 요청: 돌려줄 사람은 음성이 아니라 처음 빌려 온 화면 (팀장 12/04 · Codex 23:34 재검증 (3))
        previous = realtime.__dict__.get('voice_previous', {}).get(rid)
    if msg.command in VOICE_POSTURES:  # 자세도 이동처럼 그 명령 동안만 음성 주인 (쥔 화면에 넘기면 앉아 가 엎드려로 감)
        return await posture(realtime, rid, peer, msg, previous)
    if msg.command in DRIVES:  # 이동 (팀장 12/04 01:59 「앞으로 가 · 돌아 도 반드시」): 그 명령 동안만 음성 주인
        return await drive(realtime, rid, peer, msg, previous)
    if latched and holder is not None and not r.transfer:
        # 걷기 · 돌기: 조종권 쥔 화면이 움직이므로 시스템 잠금만 그 lease 로 먼저 푼다 (다음 명령이 막히지 않게)
        try:
            realtime.apply(realtime.arbiter.unlock(rid, holder.actor, holder.lease_id, r.stop_gen))
        except Exception:
            pass
    return forward(realtime, robot_id, msg)


async def take_voice(realtime, rid, peer, previous):
    """음성 주인에게 조종권 (평소 넘김) · 시스템 잠금이면 풀기. lease_id 또는 거절 결과."""
    from .leases import LeaseError
    arbiter, voice = realtime.arbiter, voice_actor(rid)
    r = arbiter.robot(rid)
    if r.transfer or (r.holder and r.holder.holder_type == 'RUN'):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')  # 넘김 중 · 임무 몫은 이번 범위 밖
    if not (r.holder and r.holder.actor == voice):
        realtime.apply(arbiter.begin(rid, voice, cause='lease_transfer', notice='voice_takeover' if previous else None))
        realtime.__dict__.setdefault('voice_returns', {}).pop(rid, None)
        # 넘김 자신의 STOP 뒤 세대를 이 음성 lease 의 기준으로 한 번만 잡는다. 이 뒤로 stop_ref 가 바뀌면 사람 STOP
        # (늦게 온 latched False 가 user_stop 을 지워도 · Codex 22:37 06). 이미 음성이 쥔 채 겹쳐 온 후속 요청은 기준을
        # 새로 잡지 않고 이어받는다. 덮어쓰면 그 사이 앱 STOP 이 지워져 Sit 이 다시 나간다 (Codex 22:59 재검증 06).
        realtime.__dict__.setdefault('voice_stop_refs', {})[rid] = r.stop_ref
        realtime.__dict__.setdefault('voice_previous', {})[rid] = previous
    elif rid not in realtime.__dict__.get('voice_stop_refs', {}):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')   # 기준 없는 음성 lease 로는 보내지 않는다
    if not await wait_for(lambda: r.holder is not None and r.holder.actor == voice, GRANT_WAIT_S):
        return C.AgentVoiceCommandResult(delivered=False, reason='refused')
    lease_id = r.holder.lease_id
    try:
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


async def drive(realtime, rid, peer, msg, previous):
    """음성 이동 (DRIVES 축 · 시간) 을 음성 주인 lease 로: 0 틀 하나 (새 lease · 풀림 뒤 에이전트가 먼저 0 을 기다림) 뒤 20 Hz cmd.
    매 틀 보내기 직전에 음성 주인 · 같은 lease · 풀림 · 연결 · STOP (stop_ref · 사람 STOP) 을 다시 보고, 서버가 STOP 을
    내보내면 (Realtime.apply) 그 자리에서 고리를 깨워 끊는다. 에이전트 잠금 보고가 늦어도 STOP 뒤 0 아닌 틀은 없다.
    끝에 0 한 번, 그 뒤 돌려준다."""
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    background(realtime, drive_loop(realtime, rid, peer, voice_actor(rid), previous, lease_id, *DRIVES[msg.command]))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


DRIVE_TICK_S = 0.05


async def drive_loop(realtime, rid, peer, voice, previous, lease_id, axes, duration):
    arbiter = realtime.arbiter
    r = arbiter.robot(rid)
    stopped = asyncio.Event()
    stops = realtime.__dict__.setdefault('voice_stops', {})
    stops[rid] = stopped
    stop_ref = realtime.__dict__.get('voice_stop_refs', {}).get(rid, r.stop_ref)   # 넘겨받은 때의 세대 (그 사이 STOP 도 끊음)
    token = object()
    active(realtime, rid).add(token)

    def mine():
        return (not stopped.is_set() and r.stop_ref == stop_ref and not r.user_stop
                and r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id
                and not r.transfer and not peer.closing and peer.state.get('latched') is False
                and peer.state.get('remote_held') is not True and realtime.agents.get(rid) is peer)

    async def tick():
        try:
            await asyncio.wait_for(stopped.wait(), DRIVE_TICK_S)
        except asyncio.TimeoutError:
            pass
    loop = asyncio.get_running_loop()
    seq = r.holder.seq + 1 if r.holder else 0
    try:
        if mine():
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))  # 첫 0 (에이전트 need_neutral)
            seq += 1
            await tick()
        end = loop.time() + duration
        while loop.time() < end and mine():
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, list(axes)))
            seq += 1
            await tick()
        if r.holder is not None and r.holder.actor == voice and r.holder.lease_id == lease_id:
            realtime.apply(arbiter.cmd(rid, voice, lease_id, seq, [0, 0, 0]))
    except Exception:
        pass
    finally:
        if stops.get(rid) is stopped:
            del stops[rid]
    try:
        await asyncio.sleep(0.3)
    finally:
        active(realtime, rid).discard(token)
    give_back(realtime, rid, voice, previous)


async def posture(realtime, rid, peer, msg, previous):
    from .leases import LeaseError
    voice = voice_actor(rid)
    lease_id = await take_voice(realtime, rid, peer, previous)
    if not isinstance(lease_id, str):
        return lease_id
    r = realtime.arbiter.robot(rid)
    # 앱 STOP 이 음성보다 이긴다 (MEMORY 11/30 23:15 · Codex 22:37 06): 넘겨받은 뒤 보내기 직전에 사람 STOP · 같은 lease ·
    # 잠금 풀림을 다시 본다. 에이전트가 STOP 전 latched False 를 아직 보고해도 서버가 받은 사람 STOP 이면 보내지 않는다.
    stopped = human_stop(realtime, rid) or r.stop_ref != realtime.__dict__.get('voice_stop_refs', {}).get(rid, r.stop_ref)
    if (stopped or not (r.holder and r.holder.actor == voice and r.holder.lease_id == lease_id)
            or r.transfer or peer.state.get('latched') is not False):
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if stopped else 'refused')
    try:
        request_id = 'voice-' + uuid4().hex
        kind, name = body_move(realtime, rid, peer, msg.command)
        if kind == 'action':
            realtime.send_action(rid, voice, SimpleNamespace(id=request_id, lease_id=lease_id, action=name,
                                                             params=C.Go2ActionParams(), confirmed=False))
        else:
            realtime.send_posture(rid, voice, SimpleNamespace(id=request_id, lease_id=lease_id, action=name))
    except LeaseError:
        give_back(realtime, rid, voice, previous)
        return C.AgentVoiceCommandResult(delivered=False, reason='latched' if human_stop(realtime, rid) else 'refused')
    active(realtime, rid).add(request_id)
    background(realtime, finish(realtime, rid, peer, voice, previous, request_id))
    return C.AgentVoiceCommandResult(delivered=True, reason='voice')


def active(realtime, rid):
    """이 로봇에서 보내져 아직 끝 보고를 기다리는 음성 동작 (요청 id · 이동 고리). 남아 있으면 반납하지 않는다."""
    return realtime.__dict__.setdefault('voice_active', {}).setdefault(rid, set())


def sat(realtime, rid, peer):
    """마지막 자세 동작이 Sit 이고 에이전트가 그 요청을 SUCCEEDED 로 알렸고, 측정 자세가 서 있음 · 엎드림이 아님 (Codex 22:37 06:
    거절 · STOP 으로 앉지 않았는데 RiseSit 을 고르지 않게)."""
    last = realtime.__dict__.get('rest_pose', {}).get(rid)
    result = peer.state.get('action_result') or {}
    posture = (peer.state.get('posture') or {}).get('state')
    return (last is not None and last[0] == VOICE_SIT and result.get('request_id') == last[1]
            and result.get('status') == 'SUCCEEDED' and posture not in ('STANDING', 'LYING'))


def body_move(realtime, rid, peer, command):
    """('action' | 'posture', 이름): 화면 자세 단추와 같은 길 (앉기 Sit · 앉은 뒤 일어서기 RiseSit · 엎드리기 · 일어서기)."""
    if command == 'sit':
        return 'action', VOICE_SIT
    if command == 'stand' and (realtime.sitting(peer) or sat(realtime, rid, peer)):
        return 'action', 'RiseSit'
    return 'posture', VOICE_POSTURE[command]


async def finish(realtime, rid, peer, voice, previous, request_id):
    def done():
        return any((peer.state.get(key) or {}).get('request_id') == request_id
                   and (peer.state.get(key) or {}).get('status') != 'RUNNING' for key in ('posture_result', 'action_result'))
    try:
        await wait_for(done, POSTURE_WAIT_S)
    finally:
        active(realtime, rid).discard(request_id)
    give_back(realtime, rid, voice, previous)


def give_back(realtime, rid, voice, previous):
    """음성 주인이 아직 쥐었을 때만: 원래 화면이 아직 붙어 있으면 그 사람에게 (평소 넘김 · 잠그지 않음), 아니면 비운다."""
    arbiter = realtime.arbiter
    r = arbiter.robot(rid)
    if not (r.holder and r.holder.actor == voice) or r.transfer:
        return
    if active(realtime, rid):
        # 겹쳐 온 요청이 거절 (BUSY 등) 돼도 먼저 보낸 동작은 그대로 둔다: lease 를 비우면 에이전트가 그 동작을
        # LEASE_CHANGED 로 끊는다 (Codex 23:56 재검증 (2)). 마지막 동작이 끝날 때 그쪽이 돌려준다.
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
