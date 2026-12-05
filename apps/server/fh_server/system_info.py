"""설정 탭 B5 (12/02): 기록과 클립의 서버 저장 공간, 시스템의 판 · 앱 설치 파일 · 실기 로봇 펌웨어.

- GET /org/clip-storage: 지금 기록에 보이는 클립 (시뮬 이력 영상 + 보관한 실제 사건 클립, 보관 기간이 지나 숨긴 것은 뺌) 의 수 · 크기 · 가장 오래된 때,
  서버 파일 자리의 남은 공간, 다음 정리 때 숨길 수. 파일은 clip_retention 이 지우지 않는다 (DELETE_FILES 꺼 둠).
- GET /system/info: 서버 판 (소스의 COMMIT, 없으면 git HEAD), 앱 설치 파일 둘 (mobile · pc), 실기 로봇 판 (이 서버가 켜진 뒤 받은 hello).
- 앱 설치 파일은 <files_root>/apps/<kind>/ 의 가장 새 파일 하나. manifest.json {"version", "filename"} 이 있으면 그 파일과 판.
  GET /system/apps/<kind> = 로그인한 사용자 내려받기. POST /system/apps/<kind>/link = 10 분짜리 링크 (폰 QR 용, 로그인 없이 받음).
- agent (12/04) = Jetson 로봇 에이전트 묶음 .tar.gz. 같은 폴더의 SHA256SUMS 로 sha256, INSTALL-KO.md 는 GET /system/apps/agent/guide.
  agent 는 로그인 없는 링크를 주지 않는다 (NO_LINK).
- agent 설치 한 줄 (12/04 16:24 팀장): POST /system/apps/agent/install = 로그인한 사람에게 10 분 · 한 번용 열쇠가 든 주소.
  웹이 `curl -fsSL '<원점><주소>' | bash -s -- '<원점>'` 한 줄로 복사한다. GET .../i/<열쇠> = 설치 스크립트 (열쇠는 아직 살아 있음),
  GET .../i/<열쇠>/bundle = 묶음 (이때 열쇠를 씀). 열쇠 없이 · 지난 열쇠 · 쓴 열쇠는 401. 열쇠는 이 서버 프로세스 안에만 (재시작이면 무효).
"""
import hashlib
import hmac
import json
import os
import secrets
import shutil
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import get_args

from fastapi import Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import func, select

from apps.contracts import models as C
from . import clip_retention as R
from .models import Event, Robot, Run, now
from .record_files import retained_dir
from .robot_installer import SHA, SOURCE_ROOT, commit_at
from .runs import TERMINAL
from .sim_history import HISTORY_DEVICE, HISTORY_DIR

KINDS = get_args(C.AppKind)
SUFFIX = {'mobile': ('.apk',), 'pc': ('.exe', '.msi', '.AppImage', '.deb', '.dmg', '.zip'), 'agent': ('.gz', '.tgz')}
NO_LINK = {'agent'}
GUIDE = 'INSTALL-KO.md'
MEDIA = {'.apk': 'application/vnd.android.package-archive'}
LINK_S = 600
_KEY = os.urandom(32)  # link signatures last until the server restarts


def visible_clips(org_id):
    video = Event.data['joint_log']['video']['id'].as_string()
    runs = select(Run.id).where(Run.org_id == org_id, Run.simulation.is_(True), Run.device_id == HISTORY_DEVICE,
                                Run.status.in_(TERMINAL))
    return (Event.org_id == org_id, Event.run_id.in_(runs) | R.scene_mark(), video.is_not(None),
            ~R.marked(org_id), ~R.marked(org_id, R.REFUSED))


def clip_storage(db, root, org_id, at=None):
    where = visible_clips(org_id)
    count, oldest = db.execute(select(func.count(Event.id), func.min(Event.at)).where(*where)).one()
    size = 0
    root = Path(root)
    for log in db.scalars(select(Event.data['joint_log']['path'].as_string()).where(*where)):
        try:
            size += (root / log).with_suffix('.mp4').stat().st_size
        except (OSError, TypeError, ValueError):
            pass
    try:
        free = shutil.disk_usage(root).free
    except OSError:
        free = None
    days = R.retention_days(db, org_id)
    cutoff = (at or now()) - timedelta(days=days)
    due = db.scalar(select(func.count(Event.id)).where(*where, Event.at < cutoff)) or 0
    count = count or 0
    # 기록 탭에서 재생되는 실제 보관 클립 (incident-records) 도 센다 (운영 전수 판정 S59 · H24 12/05: 「클립 0 개」)
    for row in R.due_kept(db, root.resolve(), org_id, datetime.max.replace(tzinfo=timezone.utc), None):
        count += 1
        oldest = row.at if oldest is None else min(oldest, row.at)
        due += row.at < cutoff
        try:
            size += (retained_dir(root, row) / 'clip.mp4').stat().st_size
        except OSError:
            pass
    last = R.last_sweep_at
    return C.ClipStorage(clips=count, bytes=size, oldest_at=oldest, free_bytes=free, retention_days=days,
                         due=due, next_sweep_at=last + timedelta(seconds=R.SWEEP_INTERVAL_S) if last else None)


def server_version(source=SOURCE_ROOT):
    """This server's source commit: the COMMIT file of a built bundle, else the git checkout it runs from.

    운영 8830 은 git 작업 사본에서 돌아 COMMIT 파일이 없다. 그때 시스템 화면 「서버」 가 「받기 전」 이었다 (S29 12/05).
    """
    found = commit_at(source)
    if found is None and source not in _git_commit:
        try:
            out = subprocess.run(['git', '-C', str(source), 'rev-parse', 'HEAD'], capture_output=True, text=True,
                                 timeout=5, check=False).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            out = ''
        _git_commit[source] = out if SHA.fullmatch(out) else None
    return found or _git_commit.get(source)


_git_commit = {}  # source -> HEAD at the first ask (the running code does not change under a server)


def app_file(root, kind):
    """(path, version, built_at) of the newest installer of this kind, or None."""
    folder = Path(root) / 'apps' / kind
    try:
        if not folder.is_dir() or folder.is_symlink():
            return None
        manifest = {}
        try:
            manifest = json.loads((folder / 'manifest.json').read_text())
        except (OSError, ValueError):
            pass
        name = manifest.get('filename') if isinstance(manifest, dict) else None
        files = [p for p in folder.iterdir() if p.is_file() and not p.is_symlink() and p.suffix in SUFFIX[kind]]
        pick = next((p for p in files if p.name == name), None) if isinstance(name, str) else None
        pick = pick or max(files, key=lambda p: p.stat().st_mtime, default=None)
        if pick is None or not pick.resolve().is_relative_to(folder.resolve()):
            return None
        version = manifest.get('version') if pick.name == name and isinstance(manifest.get('version'), str) else None
        built = datetime.fromtimestamp(pick.stat().st_mtime, timezone.utc)
        return pick, (version or pick.stem)[:64], built
    except OSError:
        return None


def sha256_of(path):
    """The sha256 written for this file in SHA256SUMS next to it (sha256sum format), or None. Never hashes the file."""
    try:
        for line in (path.parent / 'SHA256SUMS').read_text().splitlines():
            digest, _, name = line.strip().partition(' ')
            if name.strip().lstrip('*') == path.name and len(digest) == 64 and all(c in '0123456789abcdef' for c in digest):
                return digest
    except (OSError, UnicodeDecodeError):
        pass
    return None


def guide_file(root, kind):
    path = Path(root) / 'apps' / kind / GUIDE
    try:
        return path if path.is_file() and not path.is_symlink() else None
    except OSError:
        return None


def app_info(root, kind):
    found = app_file(root, kind)
    if found is None:
        return C.AppDownload(kind=kind, available=False, version=None, built_at=None, size=None, filename=None)
    path, version, built = found
    return C.AppDownload(kind=kind, available=True, version=version, built_at=built, size=path.stat().st_size,
                         filename=path.name, sha256=sha256_of(path), guide=guide_file(root, kind) is not None)


INSTALL_S = 600
TICKET_S = 1800  # 등록 표: 설치 (C 빌드 몇 분) 뒤 첫 연결까지
_install_keys = {}  # sha256(key) -> {exp, used, org, user, ticketed}
_enroll_tickets = {}  # sha256(ticket) -> {exp, org, user}


def new_install_key(at=None, *, org_id=None, user_id=None):
    at = time.time() if at is None else at
    for k in [k for k, row in _install_keys.items() if row['used'] or row['exp'] < at]:
        _install_keys.pop(k, None)
    key = secrets.token_urlsafe(24)
    _install_keys[hashlib.sha256(key.encode()).hexdigest()] = {
        'exp': at + INSTALL_S, 'used': False, 'org': org_id, 'user': user_id, 'ticketed': False}
    return key, at + INSTALL_S


def install_key_ok(key, *, use=False):
    row = _install_keys.get(hashlib.sha256(key.encode()).hexdigest())
    if row is None or row['used'] or row['exp'] < time.time():
        return False
    row['used'] = row['used'] or use
    return True


def new_enroll_ticket(key):
    """설치 = 등록: 살아 있는 설치 열쇠 하나에 등록 표 하나 (두 번째 요청은 None). 표 원문은 저장하지 않는다."""
    at = time.time()
    for k in [k for k, row in _enroll_tickets.items() if row['exp'] < at]:
        _enroll_tickets.pop(k, None)
    row = _install_keys.get(hashlib.sha256(key.encode()).hexdigest())
    if row is None or row['used'] or row['exp'] < at or row['ticketed'] or row['user'] is None:
        return None
    row['ticketed'] = True
    ticket = secrets.token_urlsafe(24)
    _enroll_tickets[hashlib.sha256(ticket.encode()).hexdigest()] = {
        'exp': at + TICKET_S, 'org': row['org'], 'user': row['user']}
    return ticket


def take_enroll_ticket(ticket):
    """한 번 쓰면 끝: 맞든 틀리든 꺼내면 지운다. 살아 있으면 (org_id, user_id)."""
    row = _enroll_tickets.pop(hashlib.sha256(ticket.encode()).hexdigest(), None)
    if row is None or row['exp'] < time.time():
        return None
    return row['org'], row['user']


INSTALL_SCRIPT = r'''#!/bin/bash
# FOOTHOLD 로봇 에이전트 한 줄 설치 (설정 > 시스템 > 로봇 에이전트 · Jetson 「설치 명령 복사」). 이 주소는 10 분 · 한 번만.
# 받기 → sha256 확인 → 풀기 → 설치 → 자동 시작 켜기. 설치 = 등록: 이 열쇠로 받은 1 회용 등록 표로 첫 연결 때
# 바로 등록한다 (표가 없거나 실패하면 앞 카메라로 등록 QR 을 기다린다). 표는 화면 · 로그에 찍지 않는다.
set -euo pipefail
ORIGIN="${1:?서버 주소가 없습니다}"
URL="$ORIGIN/api/v1/system/apps/agent/i/__KEY__/bundle"
NAME='__NAME__'
SHA='__SHA__'
NIC="${FH_NIC:-enP8p1s0}"
PORT="${FH_PORT:-9539}"
HOME_DIR="${FH_HOME:-$HOME}"
DL="$HOME_DIR/Downloads"
UNPACK="$HOME_DIR/foothold-jetson-unpack"
mkdir -p "$DL"
TICKET="$(curl -fsS -X POST "$ORIGIN/api/v1/system/apps/agent/i/__KEY__/ticket" 2>/dev/null || true)"
echo "[1/5] 묶음 받기"
curl -fsSL "$URL" -o "$DL/$NAME"
echo "[2/5] sha256 확인"
echo "$SHA  $DL/$NAME" | sha256sum -c -
echo "[3/5] 풀기"
rm -rf "$UNPACK" && mkdir -p "$UNPACK" && tar -xzf "$DL/$NAME" -C "$UNPACK"
if [ "$(uname -m)" != aarch64 ]; then
  echo "이 컴퓨터는 Jetson (aarch64) 이 아닙니다. 받기 · 확인 · 풀기까지만 했습니다: $UNPACK" >&2
  exit 3
fi
echo "[4/5] 설치 (C 빌드로 몇 분 걸림)"
cd "$UNPACK/foothold-jetson"
sh ./install.sh --server "$ORIGIN" --nic "$NIC" --port "$PORT" --install
echo "[5/5] 자동 시작 켜기 · 등록"
if [ -n "$TICKET" ]; then
  (umask 077 && mkdir -p "$HOME_DIR/.config/foothold" && printf '%s' "$TICKET" > "$HOME_DIR/.config/foothold/enroll-ticket")
fi
sh "$HOME_DIR/foothold-robot/enable-autostart.sh"
if [ -n "$TICKET" ]; then
  echo "끝. 로봇이 곧 풋홀드에 등록됩니다 (웹 로봇 목록 · 알림). 안 되면 QR 을 기다립니다."
else
  echo "끝. 로봇이 「QR 코드를 보여 주세요」 라고 하면 앱 «실기 로봇 추가» 의 QR 을 앞 카메라에 비춥니다."
fi
'''


def sign(kind, exp):
    return hmac.new(_KEY, f'{kind}:{exp}'.encode(), hashlib.sha256).hexdigest()


def install(app, DB, Identity, fail, authorize, settings):
    root = settings.files_root

    @app.get('/api/v1/org/clip-storage', response_model=C.ClipStorage)
    def get_clip_storage(response: Response, auth: Identity, db: DB):
        authorize(auth[0], 'O')
        response.headers['Cache-Control'] = 'private, no-store'
        return clip_storage(db, root, auth[0].org_id)

    @app.get('/api/v1/system/info', response_model=C.SystemInfo)
    def system_info(response: Response, auth: Identity, db: DB):
        user = auth[0]
        authorize(user, 'O')
        response.headers['Cache-Control'] = 'private, no-store'
        seen = getattr(app.state.realtime, 'agent_versions', {})
        robots = db.scalars(select(Robot).where(Robot.org_id == user.org_id, Robot.archived_at.is_(None),
                                                Robot.simulation.is_(False)).order_by(Robot.name)).all()
        return C.SystemInfo(server_version=server_version(), apps=[app_info(root, k) for k in KINDS],
            robots=[C.RobotVersion(robot_id=r.id, name=r.name, **seen.get(str(r.id), seen.get(r.id, {
                'robot_model': None, 'firmware': None, 'agent_version': None, 'seen_at': None}))) for r in robots])

    def send(kind):
        found = app_file(root, kind) if kind in KINDS else None
        if found is None:
            fail(404, 'NOT_FOUND', '설치 파일이 서버에 없습니다.')
        path = found[0]
        return FileResponse(path, media_type=MEDIA.get(path.suffix, 'application/octet-stream'), filename=path.name,
                            headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})

    @app.get('/api/v1/system/apps/{kind}')
    def download_app(kind: str, auth: Identity):
        authorize(auth[0], 'O')
        return send(kind)

    @app.get('/api/v1/system/apps/{kind}/guide')
    def download_guide(kind: str, auth: Identity):
        authorize(auth[0], 'O')
        path = guide_file(root, kind) if kind in KINDS else None
        if path is None:
            fail(404, 'NOT_FOUND', '설치 안내가 서버에 없습니다.')
        return FileResponse(path, media_type='text/markdown; charset=utf-8', filename=path.name,
                            headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})

    @app.post('/api/v1/system/apps/agent/install', response_model=C.AppLink)
    def agent_install(request: Request, response: Response, auth: Identity):
        authorize(auth[0], 'O')
        if app_file(root, 'agent') is None:
            fail(404, 'NOT_FOUND', '설치 파일이 서버에 없습니다.')
        response.headers['Cache-Control'] = 'private, no-store'
        key, exp = new_install_key(org_id=auth[0].org_id, user_id=auth[0].id)
        return C.AppLink(url=f'/api/v1/system/apps/agent/i/{key}', expires_at=datetime.fromtimestamp(exp, timezone.utc))

    def install_key(key, use=False):
        if not install_key_ok(key, use=use):
            fail(401, 'AUTH_REQUIRED', '설치 열쇠가 지났거나 이미 쓰였습니다. 설정에서 「설치 명령 복사」 를 다시 누르세요.')

    @app.get('/api/v1/system/apps/agent/i')
    @app.get('/api/v1/system/apps/agent/i/')
    def agent_install_no_key():
        install_key('')

    @app.get('/api/v1/system/apps/agent/i/{key}')
    def agent_install_script(key: str):
        install_key(key)
        found = app_file(root, 'agent')
        digest = sha256_of(found[0]) if found else None
        if digest is None:
            fail(404, 'NOT_FOUND', '설치 파일 또는 SHA256SUMS 가 서버에 없습니다.')
        text = (INSTALL_SCRIPT.replace('__KEY__', key).replace('__NAME__', found[0].name)
                .replace('__SHA__', digest))
        return Response(text, media_type='text/x-shellscript; charset=utf-8',
                        headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})

    @app.post('/api/v1/system/apps/agent/i/{key}/ticket')
    def agent_install_ticket(key: str):
        ticket = new_enroll_ticket(key)
        if ticket is None:
            fail(401, 'AUTH_REQUIRED', '설치 열쇠가 지났거나 등록 표를 이미 받았습니다.')
        return Response(ticket, media_type='text/plain; charset=utf-8',
                        headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})

    @app.get('/api/v1/system/apps/agent/i/{key}/bundle')
    def agent_install_bundle(key: str):
        install_key(key, use=True)
        return send('agent')

    @app.post('/api/v1/system/apps/{kind}/link', response_model=C.AppLink)
    def app_link(kind: str, request: Request, auth: Identity):
        authorize(auth[0], 'O')
        if kind not in KINDS or kind in NO_LINK or app_file(root, kind) is None:
            fail(404, 'NOT_FOUND', '설치 파일이 서버에 없습니다.')
        exp = int(time.time()) + LINK_S
        return C.AppLink(url=f'/api/v1/system/apps/{kind}/t/{exp}/{sign(kind, exp)}',
                         expires_at=datetime.fromtimestamp(exp, timezone.utc))

    @app.get('/api/v1/system/apps/{kind}/t/{exp}/{sig}')
    def download_app_link(kind: str, exp: int, sig: str):
        if kind not in KINDS or kind in NO_LINK or exp < time.time() or not hmac.compare_digest(sig, sign(kind, exp)):
            fail(404, 'NOT_FOUND', '링크가 지났거나 맞지 않습니다.')
        return send(kind)
