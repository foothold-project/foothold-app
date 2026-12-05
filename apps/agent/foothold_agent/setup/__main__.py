"""Start the local laptop connection program; actual invocation joins DDS domain 0."""
import argparse
import asyncio
import logging
import os
import sys
import threading
import time
from pathlib import Path
from dataclasses import replace
from functools import partial
from urllib.error import HTTPError, URLError

from .platform import inspect, install_stop_handlers
from foothold_agent.go2_direct.loader import INHERITED_LOADER_OVERRIDE
from foothold_agent.link.client import ReconnectForbidden
from foothold_agent.go2_readonly.sdk import Subscriptions
from .discovery import candidates, select
from .pairing import (Pairing, WifiSwitchFailed, front_camera_frame, nmcli_runner, origin, take_install_ticket,
                      read_offer_qr_from_front_camera, server_online, setup_with_qr, ws_origin)
from .runtime import Inputs, SerialUnavailable, run
from .storage import credential_path, default_path, load, save
from .view import Status, make_server, qr_svg
from .identity import confirm_zero_identity, IdentityUnavailable
from foothold_agent.depth.source import Source as DepthSource, Publisher as DepthPublisher
from types import SimpleNamespace


PAIR_FAILED_WAIT_S = 8.0  # 등록 실패 말 (약 3 s) + 본체 스피커 늦음 여유
QR_CUE_GAP_S = 12.0  # 위치 안내 말 (qr-none 등, 4 초마다) 의 같은 말 쉼 (팀장 19:13 「같은 말 반복은 줄여」)
QR_PROMPT_S = 60.0  # --wait-qr: 「QR 을 보여 주세요」 간격 (팀장 12/04 16:24 「1 분마다」)


def wait_for_setup_qr(read_qr, say, stop, *, every=QR_PROMPT_S, tick=None, chunk=3.0):
    """--wait-qr (12/04): 아직 등록 안 된 로봇은 켜져 있는 동안 앞 카메라로 설치 QR 을 계속 기다린다 (30 초 한 번이 아님).
    every 초마다 「QR 을 보여 주세요」 한 번. 멈춤 (stop) 이면 None. 읽은 글은 setup_with_qr 가 확인한다.
    tick 이 있으면 chunk 초마다 부른다 (음성 6 자리 번호 · SpokenCode, 번호로 등록되면 CodePaired 를 올린다)."""
    while not stop.is_set():
        say('qr-show')
        left = every
        while left > 0 and not stop.is_set():
            step = min(left, chunk) if tick is not None else left
            text = read_qr(timeout=step)
            if text:
                return text
            left -= step
            if tick is not None:
                tick()
    return None


TICKET_CHECK_S = 3.0  # QR 기다리는 동안 등록 표가 생겼는지 보는 간격 (현민 실기 19:35)


def ticket_places(config):
    """등록 표 자리: --config 옆과 설치 스크립트가 두는 ~/.config/foothold/ (묶음 launch.py 는 ~/foothold-robot/private/)."""
    return (credential_path(config).with_name('enroll-ticket'), Path.home()/'.config'/'foothold'/'enroll-ticket')


def take_ticket(config):
    ticket = None
    for place in ticket_places(config):
        ticket = take_install_ticket(place) or ticket  # 읽은 표는 모두 지운다
    return ticket


class TicketClaimed(Exception):
    """QR 기다리는 중 생긴 등록 표로 claim 했다: 이 pairing 으로 poll 하러 간다."""
    def __init__(self, pairing):
        super().__init__('claimed by install ticket')
        self.pairing = pairing


class TicketWatch:
    """현민 실기 19:35: 설치 스크립트가 install.sh (자동 시작 켬) 뒤에 표를 써서, 먼저 뜬 에이전트가 표 없이 QR 기다림에
    들어갔다. QR 을 기다리는 동안 every 초마다 표를 보고, 생기면 바로 claim 해 TicketClaimed 를 올린다."""

    def __init__(self, config, factory, server, serial, *, clock=time.monotonic, every=None):
        self.config, self.factory, self.server, self.serial, self.clock = config, factory, server, serial, clock
        self.every = TICKET_CHECK_S if every is None else every
        self.last = None

    def __call__(self):
        now = self.clock()
        if self.last is not None and now - self.last < self.every:
            return
        self.last = now
        ticket = take_ticket(self.config)
        if ticket is None:
            return
        attempt = self.factory(self.server)
        try:
            attempt.claim_install(ticket, self.serial)
        except (OSError, ValueError, KeyError) as error:
            logging.getLogger(__name__).warning('설치 등록 표를 쓰지 못함 (%s): QR 등록을 계속 기다립니다',
                                                getattr(error, 'code', None) or type(error).__name__)
            return
        logging.getLogger(__name__).warning('QR 기다리는 중 설치 등록 표로 서버에 등록했습니다')
        raise TicketClaimed(attempt)


CODE_AFTER_S = 30.0  # QR 을 이만큼 못 읽으면 6 자리 음성 번호 (팀장 12/04 19:13)
CODE_REPEAT_S = 30.0  # 번호 두 번 말하기를 되풀이하는 간격


class CodePaired(Exception):
    """음성 6 자리 번호로 등록이 끝났다: QR 기다림을 끝내고 이 자격으로 간다."""
    def __init__(self, credentials):
        super().__init__('paired by spoken code')
        self.credentials = credentials


class CodeResult:
    """번호 길에서 이미 받은 자격을 등록 마무리 (저장 · 등록 말) 길에 한 번 넘긴다."""
    def __init__(self, server, credentials):
        self.server, self._credentials, self.expires_at, self.code = server, credentials, float('inf'), None

    def poll(self, serial):
        credentials, self._credentials = self._credentials, None
        if credentials is None:
            raise PermissionError('spoken-code pairing already used')
        return credentials

    def clear(self):
        self._credentials = None


class SpokenCode:
    """팀장 12/04 19:13: 등록 대기 중 QR 을 CODE_AFTER_S 동안 못 읽으면 서버 /pairing/start 로 1 회용 6 자리 번호
    (10 분 · 시도 횟수 제한은 서버) 를 받아 본체 스피커로 천천히 두 번, CODE_REPEAT_S 마다 되풀이한다. 사람이 폰 «로봇이 말한
    번호 입력» 에 넣고 확인하면 poll 이 토큰을 주고 CodePaired 로 QR 기다림을 끝낸다. QR 은 그동안에도 계속 읽는다.
    번호 값은 기록에 남기지 않는다."""

    def __init__(self, factory, server, serial, announce, *, clock=time.monotonic, wall=time.time,
                 after=None, every=None, env=os.environ):
        self.factory, self.server, self.serial, self.announce = factory, server, serial, announce
        self.after = CODE_AFTER_S if after is None else after
        self.every = CODE_REPEAT_S if every is None else every
        self.clock, self.wall, self.env = clock, wall, env
        self.since, self.pairing, self.spoke, self.voice = clock(), None, None, None

    def __call__(self):
        now = self.clock()
        if now - self.since < self.after:
            return
        try:
            if self.pairing is None or self.wall() >= self.pairing.expires_at:
                pairing = self.factory(self.server)
                pairing.start(self.serial)
                self.pairing, self.spoke = pairing, None
                logging.getLogger(__name__).warning('QR 을 %d 초 못 읽어 6 자리 음성 등록 번호를 냅니다', int(self.after))
            credentials = self.pairing.poll(self.serial)
        except PermissionError:
            self.pairing = None  # 지났거나 거절: 다음 차례에 새 번호
            return
        except (OSError, ValueError, KeyError):
            if self.pairing is None:
                self.since = now  # 번호를 못 받음 (서버 · 시도 제한): 한 차례 쉬고 다시
            return
        if credentials is not None:
            raise CodePaired(credentials)
        if (self.spoke is None or now - self.spoke >= self.every) and (self.voice is None or not self.voice.is_alive()):
            self.spoke = now
            self.voice = threading.Thread(target=self._say, args=(self.pairing.code,), daemon=True)
            self.voice.start()

    def _say(self, code):
        for _ in range(2):
            try:
                thread = self.announce(self.env, code)
                if thread is None:
                    return
                thread.join(20)
            except Exception:
                return
            time.sleep(1.5)


QR_READ_MAX_S = 900.0  # 서버 t='qr.read' 의 seconds 상한


class QrReadWindow:
    """등록된 로봇의 「QR 읽기 켜기」 (12/04 16:31 팀장, 서버 t='qr.read'). 켜진 동안 따로 실에서 1 분마다 「QR 코드를
    보여 주세요」 를 말하며 앞 카메라로 QR 을 기다리고, 읽으면 setup_with_qr (저장된 연결이 있으니 wifi_only QR 만 받음) 로
    Wi-Fi 만 옮긴다. 시간이 지나거나 on=false 면 끈다. 몸 · 조종권 · 연결 토큰은 건드리지 않는다."""

    def __init__(self, setup, read_qr, say, *, clock=time.monotonic, thread=threading.Thread):
        self.setup, self.read_qr, self.say, self.clock, self.thread = setup, read_qr, say, clock, thread
        self.lock, self.until, self.cancel, self.worker = threading.Lock(), 0.0, threading.Event(), None

    def __call__(self, frame):
        seconds = frame.get('seconds')
        on = frame.get('on') is True and type(seconds) in (int, float) and seconds > 0
        with self.lock:
            if not on:
                self.until = 0.0
                self.cancel.set()
                return
            self.until = self.clock() + min(float(seconds), QR_READ_MAX_S)
            if self.worker is None or not self.worker.is_alive():
                self.cancel = threading.Event()
                self.worker = self.thread(target=self.loop, args=(self.cancel,), name='qr-read', daemon=True)
                self.worker.start()

    def loop(self, cancel):
        def read(timeout):
            left = self.until - self.clock()
            if left <= 0:
                cancel.set()
                return None
            return self.read_qr(timeout=min(timeout, left))
        log = logging.getLogger(__name__)
        while not cancel.is_set():
            text = wait_for_setup_qr(read, self.say, cancel, every=QR_PROMPT_S)
            if text is None:
                return
            try:
                self.setup(lambda: text, say=self.say)
                log.warning('QR 읽기: Wi-Fi 를 옮겼습니다')
                return
            except WifiSwitchFailed as error:
                log.warning('QR 읽기 실패 (%s)', error.reason)
                if not error.returned:
                    return
            except Exception as error:  # 이 실이 죽어도 에이전트 본 실은 그대로
                log.warning('QR 읽기 오류: %s', type(error).__name__)
                return


class SetupVoice:
    """설치 QR 순간의 말을 차례로 (앞 말이 끝나거나 PAIR_FAILED_WAIT_S 뒤 다음 말). 소리가 안 돼도 설치는 그대로."""

    def __init__(self, announce, env=os.environ):
        self.announce, self.env, self.last = announce, env, None

    def wait(self):
        if self.last is not None:
            self.last.join(PAIR_FAILED_WAIT_S)

    def __call__(self, cue):
        try:
            self.wait()
            self.last = self.announce(self.env, cue)
        except Exception:
            self.last = None


async def connect(args, status, stop, **kwargs):
    """재설치 (팀장 · 현민 12/04 20:10): 「설치 명령 복사」 로 다시 깔면 등록 표가 또 생긴다. 저장된 등록 (private/agent.json) 이
    있으면 먼저 그것으로 붙고, 서버가 그 등록을 거절할 때 (4401 · 4403) 만 표로 새로 등록한다. 그렇지 않으면 MAC 대체
    serial 때문에 같은 기체가 새 로봇 (Go2-8585-xxxx) 으로 하나 더 생긴다. 표 파일은 어느 쪽이든 여기서 읽고 지운다.
    저장된 등록이 다른 서버 것이면 쓸 수 없으니 표로 바로 등록한다 (전과 같음)."""
    if INHERITED_LOADER_OVERRIDE or not getattr(args, 'server', None) or not hasattr(args, 'config'):
        return await connect_once(args, status, stop, **kwargs)
    saved = load(args.config)
    spare = None
    if saved is not None and args.server and any(p.exists() for p in ticket_places(args.config)):
        spare = take_ticket(args.config)
        if spare is not None and origin(args.server) != ws_origin(saved.agent_ws_url):
            logging.getLogger(__name__).warning('저장된 등록이 다른 서버 것이라 설치 등록 표로 등록합니다')
            return await connect_once(args, status, stop, ticket=spare, saved_rejected=True, **kwargs)
        if spare is not None:
            logging.getLogger(__name__).warning('저장된 등록으로 먼저 붙습니다 (설치 등록 표는 서버가 거절할 때만 씁니다)')
    try:
        return await connect_once(args, status, stop, **kwargs)
    except ReconnectForbidden:
        if spare is None:
            if getattr(args, 'onboard', False) and getattr(args, 'wait_qr', False):
                # register-1205 D: 로봇 컴퓨터 (--onboard --wait-qr) 는 서버가 저장 등록을 거절하면 (지운 로봇 · 토큰 바뀜) 멈추지 않고
                # 새 로봇처럼 등록 QR · 6 자리를 기다린다. 저장 파일은 새 등록이 끝날 때 save 가 덮는다.
                logging.getLogger(__name__).warning('서버가 저장된 등록을 거절해 등록 QR 을 기다립니다')
                return await connect_once(args, status, stop, saved_rejected=True, **kwargs)
            raise
        logging.getLogger(__name__).warning('서버가 저장된 등록을 거절해 설치 등록 표로 새로 등록합니다')
        return await connect_once(args, status, stop, ticket=spare, saved_rejected=True, **kwargs)


async def connect_once(args, status, stop, *, ticket=None, saved_rejected=False, discover=candidates, subscriptions_factory=Subscriptions,
                  preflight=inspect, pairing_factory=Pairing, runtime=run, depth_factory=DepthSource,
                  announce_code=None, announce_failed=None, announce_setup=None,
                  setup_qr_reader=None, wifi_runner=nmcli_runner, online_for=server_online):
    # No inherited motion setting, token, legacy config file or DDS loader can
    # silently select a different entrypoint/channel in this process.
    if INHERITED_LOADER_OVERRIDE:
        raise PermissionError('DDS loader overrides require review')
    report = await asyncio.to_thread(preflight, args.wheel_dir)
    status.update(preflight={'installation_ready': report['installation_ready'], 'issues': report['issues']})
    saved_credentials = credentials = load(args.config)
    if saved_rejected:
        credentials = None  # 서버가 거절한 (또는 다른 서버의) 저장 등록: connect 가 넘긴 표로 새로 등록한다
    server = origin(args.server) if args.server else ws_origin(credentials.agent_ws_url) if credentials else None
    # --wait-qr 는 저장된 연결 (private/agent.json) 이 없을 때만 설치 QR 기다림이 된다. 등록된 기체는 그대로 (Go2 X).
    wait_qr = getattr(args, 'wait_qr', False) and credentials is None
    setup_qr = getattr(args, 'setup_qr', False) or wait_qr
    if server is None and not setup_qr:
        raise ValueError('first connection requires --server HTTPS origin')
    if credentials is not None and server != ws_origin(credentials.agent_ws_url):
        raise PermissionError('saved connection belongs to another server')
    if getattr(args, 'onboard', False) and discover is candidates:
        discover = partial(candidates, onboard=True)  # .18 is this computer's own address
    nic = select(await asyncio.to_thread(discover), args.nic)
    inputs = Inputs()
    if os.name == 'nt' and subscriptions_factory is Subscriptions:
        subscriptions = subscriptions_factory(inputs, nic.name, dds_name=nic.dds_name)
    else:
        subscriptions = subscriptions_factory(inputs, nic.name)
    pairing = None
    depth = media_task = None
    try:
        subscriptions.start()  # only two readonly subscriptions; no motion factory
        depth = depth_factory(env=os.environ, status=status)
        depth.start()  # metadata and selected depth reader on an independent daemon
        deadline = time.monotonic()+10
        while not stop.is_set():
            try:
                serial = inputs.identity()
                break
            except SerialUnavailable:
                identity = await confirm_zero_identity(inputs, nic, status, stop, credentials,
                                                       windows=os.name == 'nt', onboard=getattr(args, 'onboard', False))
                if identity is None:
                    return
                serial = inputs.identity()
                break
            except PermissionError:
                if inputs.conflict or time.monotonic() >= deadline:
                    raise PermissionError('one fresh nonzero DDS identity required') from None
                await asyncio.sleep(.02)
        else:
            return
        status.update(serial=serial if inputs.mac_identity is None else None,
                      identity_source='mac' if inputs.mac_identity else 'serial')
        if credentials is not None and credentials.robot_serial != serial:
            raise PermissionError('saved serial differs from current DDS identity')
        if credentials is not None and ((credentials.identity_source == 'mac') !=
                                        (inputs.mac_identity is not None)):
            raise PermissionError('saved identity source differs')
        repair = getattr(args, 'repair', False)
        by_ticket = False
        if credentials is None and server is not None:
            # 설치 = 등록 (팀장 12/04 19:10): 「설치 명령 복사」 로 받은 설치가 남긴 1 회용 표가 있으면 QR 없이 바로 등록.
            # 표가 없거나 거절 · 실패면 지금처럼 QR 을 기다린다 (뒤로 물림).
            # 설치 스크립트 (서버 8d2f3970a) 는 ~/.config/foothold/ 에 둔다. 묶음 launch.py 의 --config 는
            # ~/foothold-robot/private/ 라 둘 다 본다 (먼저 찾은 것을 쓰고, 읽은 표는 모두 지운다).
            ticket = take_ticket(args.config) or ticket
            if ticket is not None:
                attempt = pairing_factory(server)
                try:
                    await asyncio.to_thread(attempt.claim_install, ticket, serial)
                    pairing, setup_qr, by_ticket = attempt, False, True
                    status.update(mode='설치 명령으로 등록 중')
                    logging.getLogger(__name__).warning('설치 등록 표로 서버에 등록했습니다 (QR 없이)')
                except (OSError, ValueError, KeyError) as error:
                    logging.getLogger(__name__).warning('설치 등록 표를 쓰지 못함 (%s): QR 등록을 기다립니다',
                                                        getattr(error, 'code', None) or type(error).__name__)
        if setup_qr:
            # wifiqr-1202 N3: one QR moves the robot to the field Wi-Fi, then claims (or, already paired, only moves).
            status.update(mode='폰 앱의 설치 QR 을 로봇 앞 카메라에 보여 주세요')
            if setup_qr_reader is None:
                wait_mode = 'QR 등록 대기 중 · 폰 등록 QR 을 로봇 앞 카메라에 보여 주세요'

                def qr_report(line):  # 12/04: 왜 안 읽히는지 기록 (~/foothold-robot-run.log) 과 상태 화면에 한 줄
                    logging.getLogger(__name__).warning('%s', line)
                    status.update(mode=wait_mode + ' · ' + line)
                spoken = {}

                def qr_cue(name):  # 12/04 19:08 팀장: 같은 까닭을 소리로도 · 같은 말은 QR_CUE_GAP_S 안에 다시 하지 않음
                    now = time.monotonic()
                    if name and not stop.is_set() and now - spoken.get(name, -QR_CUE_GAP_S) >= QR_CUE_GAP_S:
                        spoken[name] = now
                        # 읽는 실이 앞 말 끝을 기다리며 멈추지 않게 따로 실에서
                        threading.Thread(target=say, args=(name,), name='qr-cue', daemon=True).start()
                setup_qr_reader = partial(read_offer_qr_from_front_camera, report=qr_report, cue=qr_cue,
                                          frame_source=partial(front_camera_frame, subscriptions),
                                          # 등록 전만: 확인용 마지막 프레임 (~/foothold-robot/qr-debug.jpg, 15 초마다 덮어씀)
                                          debug_path=(str(Path(args.config).resolve().parent.parent/'qr-debug.jpg')
                                                      if wait_qr else None))
            if announce_setup is None:
                from foothold_agent.voice.runner import announce_setup
            say = SetupVoice(announce_setup)
            tick = None
            if wait_qr and server is not None:
                if announce_code is None:
                    from foothold_agent.voice.runner import announce_pair_code as announce_code
                ticks = (TicketWatch(args.config, pairing_factory, server, serial),
                         SpokenCode(pairing_factory, server, serial, announce_code))

                def tick():
                    for each in ticks:
                        each()
            reader = (partial(wait_for_setup_qr, setup_qr_reader, say, stop, every=QR_PROMPT_S, tick=tick)
                      if wait_qr else setup_qr_reader)
            while True:
                try:
                    pairing = await asyncio.to_thread(
                        setup_with_qr, reader, serial=serial, runner=wifi_runner, online_for=online_for,
                        pairing_factory=pairing_factory, credentials=None if repair else credentials, server=server,
                        say=lambda cue: None if stop.is_set() else say(cue))  # 끌 때 「실패」 말 없이
                    break
                except WifiSwitchFailed as error:
                    # 실패 말 (qr-failed · wifi-failed · pair-failed) 이 끝나도록 잠깐 기다린다.
                    await asyncio.to_thread(say.wait)
                    if stop.is_set():
                        return
                    # --wait-qr: 맞지 않는 QR · 와이파이 실패 · 등록 거절은 원래 와이파이로 돌아온 뒤 다시 기다린다.
                    # register-1205 C: 옛 와이파이가 돌아오지 않았어도 과정을 끝내지 않고 기다린다 (끝나면 재시작까지 QR · 6 자리 모두 멈춤).
                    if not wait_qr:
                        raise
                except TicketClaimed as claimed:
                    pairing, by_ticket = claimed.pairing, True
                    status.update(mode='설치 명령으로 등록 중')
                    break
                except CodePaired as by_code:
                    pairing = CodeResult(server, by_code.credentials)
                    logging.getLogger(__name__).warning('음성 등록 번호로 등록이 확정됐습니다')
                    break
                except Exception:
                    await asyncio.to_thread(say.wait)
                    raise
            server = server or (pairing.server if pairing is not None else None)
        if credentials is None or repair:
            if pairing is None:
                pairing = pairing_factory(server)
                await asyncio.to_thread(pairing.start, serial)
                status.update(code=pairing.code, expires_at=pairing.expires_at, qr=qr_svg(pairing.code),
                              mode='웹에서 '+('로봇 컴퓨터' if getattr(args, 'onboard', False) else '노트북')+' 화면의 코드를 넣고 이름을 입력하세요')
                # 화면 없는 Jetson: 음성이 켜져 있으면 본체 스피커로 코드를 한 자씩 한 번 (실패해도 페어링은 그대로)
                if announce_code is None:
                    from foothold_agent.voice.runner import announce_pair_code as announce_code
                try:
                    announce_code(os.environ, pairing.code)
                except Exception:
                    pass
            # 설치 QR 로 현장 Wi-Fi 에 옮긴 뒤 등록이 끝나지 않으면 (poll 거절 · 만료 · 저장 오류 · 중단) 원래 Wi-Fi 로 (Codex 15:28 반려 4).
            undo_wifi, paired = getattr(pairing, 'wifi_undo', None), False
            try:
              try:
                while not stop.is_set():
                    if inputs.mac_identity is not None:
                        await inputs.mac_identity.refresh()
                    if inputs.identity() != serial:
                        raise PermissionError('DDS identity changed during pairing')
                    try:
                        credentials = await asyncio.to_thread(pairing.poll, serial)
                    except HTTPError:
                        raise PermissionError('pairing request rejected') from None
                    except (ConnectionError, TimeoutError, URLError):
                        if time.time() >= pairing.expires_at:
                            raise PermissionError('pairing expired') from None
                        await asyncio.sleep(2)
                        continue
                    if credentials is not None:
                        if inputs.mac_identity is not None:
                            await inputs.mac_identity.refresh()
                            credentials = replace(credentials, identity_source='mac',
                                                  robot_mac=inputs.mac_identity.mac,
                                                  mounted_binding=inputs.mac_identity.binding)
                        if saved_credentials is not None and saved_credentials.robot_id == credentials.robot_id:
                            credentials = replace(credentials, last_field_approval_expires_at=
                                                  saved_credentials.last_field_approval_expires_at)
                        save(credentials, args.config)
                        paired = True
                        if (setup_qr or by_ticket) and not os.environ.get('FOOTHOLD_VOICE_NAME', '').strip():
                            # 음성 Runner 가 없으면 (EDU 묶음) Runner.registered() 대신 여기서 한 번 (12/04 18:45 팀장)
                            if by_ticket:
                                if announce_setup is None:
                                    from foothold_agent.voice.runner import announce_setup
                                say = SetupVoice(announce_setup)
                            say('registered')
                        logging.getLogger(__name__).warning('로봇이 풋홀드에 등록되었습니다')
                        break
                    await asyncio.sleep(2)
                else:
                    return
              except PermissionError:
                # 등록 실패 (서버 거절 · 만료 · 이미 쓰임 · 몸 바뀜): 화면 없는 Jetson 은 본체 스피커로 한 번 알리고 끝낸다.
                # 소리가 다 나오도록 잠깐 (최대 PAIR_FAILED_WAIT_S) 기다린다. 소리가 안 돼도 실패는 그대로 올린다.
                if announce_failed is None:
                    from foothold_agent.voice.runner import announce_pair_failed as announce_failed
                try:
                    thread = announce_failed(os.environ)
                    if thread is not None:
                        await asyncio.to_thread(thread.join, PAIR_FAILED_WAIT_S)
                except Exception:
                    pass
                raise
            finally:
                if undo_wifi is not None and not paired:
                    back = await asyncio.to_thread(undo_wifi)
                    logging.getLogger(__name__).warning('setup QR registration did not finish; previous Wi-Fi %s',
                                                        'restored' if back else 'did not come back')
        if (getattr(args, 'onboard', False) and inputs.mac_identity is not None
                and credentials.mounted_binding != inputs.mac_identity.binding):
            credentials = replace(credentials, mounted_binding=inputs.mac_identity.binding)
            save(credentials, args.config)
        status.update(code=None, qr=None, expires_at=None, mode='읽기 전용 · 서버 연결 중')
        def check_nic():
            if os.name == 'nt' and discover is candidates:
                from .windows_nic import matches
                return matches(nic)
            try:
                return select(discover(), nic.name) == nic
            except (ValueError, PermissionError):
                return False
        def remember(expiry):
            nonlocal credentials
            credentials = replace(credentials, last_field_approval_expires_at=expiry)
            save(credentials, args.config)
        media_config = SimpleNamespace(robot=credentials.robot_id, link=credentials.link)
        depth.bind(media_config)
        media_args = {}
        if os.environ.get('FH_GO2_MEDIA_WS') == '1':
            from foothold_agent.media.uplink import Uplink
            uplink = Uplink(media_config)
            uplink.attach(('depth',), depth)
            media_task = asyncio.create_task(uplink.run())
            media_args['media_uplink'] = uplink
        else:
            media_task = asyncio.create_task(DepthPublisher(media_config, source=depth).run())
        if runtime is run:
            config = Path(args.config or default_path())
            media_args['run_journal_path'] = config.with_name('run-' + credentials.robot_id + '.sqlite3')
        if announce_setup is None:
            from foothold_agent.voice.runner import announce_setup
        # 등록된 로봇의 「QR 읽기 켜기」 (서버 t='qr.read'): 저장된 연결로 wifi_only QR 만 받는다.
        media_args['qr_read'] = QrReadWindow(
            partial(setup_with_qr, serial=serial, runner=wifi_runner, online_for=online_for,
                    pairing_factory=pairing_factory, credentials=credentials, server=None),
            setup_qr_reader or partial(read_offer_qr_from_front_camera,
                                       frame_source=partial(front_camera_frame, subscriptions)),
            SetupVoice(announce_setup))
        await runtime(credentials, nic, inputs, subscriptions, remember=remember, ready=report['installation_ready'],
                      check_nic=check_nic, status=status, stop=stop, depth_source=depth,
                      registered=pairing is not None, **media_args)
    finally:
        if depth is not None:
            depth.close()
        if media_task is not None:
            media_task.cancel()
            await asyncio.gather(media_task, return_exceptions=True)
        if pairing is not None:
            pairing.clear()
        status.update(code=None, qr=None, expires_at=None, connected=False)
        subscriptions.close()


async def serve(args, status, *, stop=None):
    stop = stop if stop is not None else asyncio.Event()
    restore = install_stop_handlers(stop)
    try:
        try:
            await connect(args, status, stop)
            return True
        except ReconnectForbidden:
            status.update(mode='이 노트북의 연결이 해제되었습니다. 다시 연결하기를 누른 뒤 웹의 새 로봇 추가에서 노트북 화면의 새 코드를 넣으세요',
                          connected=False, code=None, qr=None, expires_at=None)
            if getattr(args, 'onboard', False):
                status.update(mode='로봇 컴퓨터의 연결이 해제되었습니다. 담당자에게 새 등록을 요청하세요.')
                print('로봇 컴퓨터의 연결이 해제되었습니다. 담당자에게 새 등록을 요청하세요. 코드: reconnect_forbidden', file=sys.stderr)
            else:
                print('이 노트북의 연결이 해제되었습니다. 노트북 화면의 다시 연결하기를 누르고 웹의 새 로봇 추가에서 새 코드를 넣으세요.', file=sys.stderr)
            if not getattr(args, 'headless', False):
                await stop.wait()
            return False
        except IdentityUnavailable as error:
            print('기체 확인 실패 · 랜선을 확인하세요. 코드: identity_unavailable', file=sys.stderr)
            status.update(mode=str(error),
                          connected=False, code=None, qr=None, expires_at=None)
            if not getattr(args, 'headless', False):
                await stop.wait()
            return False
        except Exception as error:
            # Exception messages/tracebacks can embed addresses and credentials.
            # Emit only a reviewed type label and a fixed reason on one line.
            names = {'PermissionError', 'ValueError', 'TypeError', 'AttributeError',
                     'KeyError', 'RuntimeError', 'OSError', 'TimeoutError',
                     'ConnectionError', 'ImportError', 'ModuleNotFoundError',
                     'FileNotFoundError', 'OutputError', 'LocalPortError'}
            name = type(error).__name__
            name = name if name in names else 'Exception'
            message = error.args[0] if len(error.args) == 1 and type(error.args[0]) is str else ''
            reason = {'motion output failed': 'motion_output_failed',
                      'motion sink failed': 'motion_sink_failed',
                      'emergency SDK output failed': 'emergency_sdk_output_failed',
                      'normal SDK output failed': 'normal_sdk_output_failed',
                      'SDK worker did not stop': 'sdk_worker_shutdown_failed'}.get(message, 'connection_failed')
            # Follow explicit causes to the first fault; stop on malformed cycles.
            cause, seen = error.__cause__, {id(error)}
            root = None
            output_failed = name == 'OutputError' or reason != 'connection_failed'
            while cause is not None and id(cause) not in seen:
                seen.add(id(cause))
                root = cause
                output_failed |= type(cause).__name__ == 'OutputError'
                cause = cause.__cause__
            cause_type = type(root).__name__ if root is not None else 'None'
            if cause_type not in names and cause_type != 'None':
                cause_type = 'Exception'
            mode = ('연결 거부 · 로봇 정지 명령을 보내지 못했습니다. '
                    '랜선과 로봇 제어 상태를 확인한 뒤 프로그램을 다시 실행하세요.' if output_failed else
                    '연결 거부 · 랜선·자동 점검·서버 연결을 확인한 뒤 프로그램을 다시 실행하세요')
            status.update(mode=mode, connected=False, code=None, qr=None, expires_at=None)
            print(f'SETUP_FAILURE type={name} reason={reason} cause_type={cause_type}', file=sys.stderr)
            if getattr(args, 'headless', False):
                print(f'연결을 거부했습니다. 랜선·로봇 상태·서버 연결을 확인하세요. 코드: {reason}', file=sys.stderr)
            else:
                print('연결을 거부했습니다. 노트북 화면을 확인하고 종료하려면 Ctrl+C를 누르세요.', file=sys.stderr)
                await stop.wait()
            return False
    finally:
        restore()


def main(argv=None):
    parser = argparse.ArgumentParser(description='FOOTHOLD 노트북 연결 프로그램 (유선 DDS 읽기 → 폰 등록 → 현장 승인)')
    parser.add_argument('--server', help='first run: HTTPS server origin; later recovered from private saved connection')
    parser.add_argument('--repair', action='store_true',
                        help='explicitly pair again; replace the saved token only after phone confirmation succeeds')
    parser.add_argument('--setup-qr', action='store_true',
                        help='read the phone setup QR (field Wi-Fi + server); a paired robot only moves its Wi-Fi')
    parser.add_argument('--wait-qr', action='store_true',
                        help='no saved connection: keep waiting for the setup QR on the front camera (say every minute)')
    parser.add_argument('--onboard', action='store_true', help='fixed robot computer installation; bind directly observed body without operator confirmation')
    parser.add_argument('--nic', help='choose one detected dedicated wired NIC when there are multiple')
    parser.add_argument('--port', type=int, default=9611)
    parser.add_argument('--config', type=Path, default=default_path(),
                        help='private absolute agent.json path (legacy go2-agent.env is never read)')
    parser.add_argument('--wheel-dir', default='runs/go2-x86-artifacts')
    parser.add_argument('--no-browser', '--headless', dest='no_browser', action='store_true',
                        help='run without a local GUI; keep the loopback status/confirmation page')
    args = parser.parse_args(argv)
    # Desktop's own --no-browser still keeps its GUI status service alive.
    # Only this standalone setup entrypoint opts into process exit on failure.
    args.headless = args.no_browser
    status = Status(onboard=args.onboard)
    server = worker = None
    try:
        # Listener validation/bind happens before any DDS import/initialization.
        server = make_server(status, args.port)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        url = f'http://127.0.0.1:{server.server_port}'
        print('로봇 연결 화면: '+url, flush=True)
        if not args.no_browser:
            from foothold_agent.desktop.browser import open_window
            open_window(url)
        return 0 if asyncio.run(serve(args, status)) else 2
    except (Exception, KeyboardInterrupt):
        # Exception text and tracebacks may contain request/credential values.
        status.update(mode='연결 거부 또는 종료 · 랜선·자동 점검·서버 연결을 확인하세요', connected=False,
                      code=None, qr=None, expires_at=None)
        print('로봇 연결이 종료되었습니다. 랜선·자동 점검·서버 연결을 확인하세요.', file=sys.stderr)
        return 2
    finally:
        if worker is not None:
            server.shutdown()
            worker.join(timeout=3)
        if server is not None:
            server.server_close()


if __name__ == '__main__':
    raise SystemExit(main())
