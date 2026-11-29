"""Go2 기기 AES-128 키 파일 받기 · 확인 (A25). 키 값은 화면 · 기록 어디에도 내지 않는다.

팀장 계정 (Unitree Go 앱 계정) 으로 Unitree 클라우드 device/bind/list 의 dev.key 를 받아 파일 (600) 로만 둔다.
공개 도구 unitree_webrtc_connect 2.3.0 (PyPI, github.com/legion1581/unitree_webrtc_connect, MIT) 의
unitree_cloud.py 를 그대로 쓴다. 그 도구의 unitree-fetch-aes-key 는 키를 화면에 찍으므로 쓰지 않는다.
이 파일은 foothold_agent 없이 혼자 돌 수 있다 (Jetson 에 복사해서 python3 go2_key.py ...).

  python3 go2_key.py list --email <계정 메일>                       # SN · 별명 · 키 있음/없음 (키 값 없음)
  python3 go2_key.py save --email <계정 메일> --sn <SN> --out <파일>  # 키를 파일로 (600)
  python3 go2_key.py check <파일>                                   # 권한 · 꼴만 확인
  save · check 에 --env <foothold.env> 를 주면 그 파일의 GO2_WEBRTC_AES_KEY 줄에도 쓰고 · 본다 (600 · 백업 .bak-YYYYmmdd-HHMMSS).
  python3 go2_key.py sync --env <foothold.env> --jetson nvidia@192.168.50.2   # foothold.env ↔ Jetson 키 파일 맞추기
비밀번호는 묻는 칸에 친다 (명령 줄 · 셸 기록에 남지 않게). 키는 ssh 의 표준 입력으로만 건넌다 (명령 줄에 안 씀).
"""
import argparse
import getpass
import hashlib
import importlib.util
import os
import re
import shlex
import stat
import subprocess
import sys
import time

HEX32 = re.compile(r'[0-9a-fA-F]{32}')
ENV_KEY = 'GO2_WEBRTC_AES_KEY'
SHOW = ('series', 'model', 'packageVersion', 'hardwareVersion')  # list 가 값을 보이는 칸 (판 · 꼴만)
JETSON_KEY = '/home/nvidia/foothold-robot/private/go2_aes.key'


def load_cloud():
    """unitree_webrtc_connect 패키지 __init__ (aiortc 등) 을 거치지 않고 unitree_cloud.py 만 읽는다."""
    spec = importlib.util.find_spec('unitree_webrtc_connect')
    if spec is None or not spec.submodule_search_locations:
        raise SystemExit('unitree_webrtc_connect 가 없습니다: pip install --no-deps unitree_webrtc_connect==2.3.0 curl_cffi')
    path = os.path.join(list(spec.submodule_search_locations)[0], 'unitree_cloud.py')
    module_spec = importlib.util.spec_from_file_location('fh_unitree_cloud', path)
    module = importlib.util.module_from_spec(module_spec)
    sys.modules[module_spec.name] = module  # dataclass 가 모듈을 찾는다
    module_spec.loader.exec_module(module)
    return module


def check_file(path):
    """키 파일이 쓸 만한지: (ok, 까닭). 값은 돌려주지 않는다."""
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return False, 'missing'
    except OSError:
        return False, 'unreadable'
    if not stat.S_ISREG(st.st_mode):
        return False, 'not_file'
    if st.st_mode & 0o077:
        return False, 'too_open'  # 다른 사람이 읽을 수 있으면 쓰지 않는다 (chmod 600)
    try:
        with open(path, encoding='ascii') as f:
            text = f.read(128).strip()
    except (OSError, UnicodeDecodeError):
        return False, 'unreadable'
    if not HEX32.fullmatch(text):
        return False, 'bad_format'
    return True, 'ok'


def _private_write(path, data):
    """같은 폴더에 새로 만든 600 임시 파일 (O_EXCL) 에 쓰고 바꿔 넣는다. 실패하면 임시 파일을 지운다 (Codex 6 차 P2)."""
    import tempfile
    # 이름은 <파일>.tmp-XXXX<확장자>: 「foothold.env.*」 · 「*.key」 무시 규칙에 들고, 쓰기 전에 git 검사도 한다 (Codex 16 차 P3 · 18 차 P2)
    base = os.path.basename(path)
    fd, tmp = tempfile.mkstemp(prefix=base + '.tmp-', suffix=os.path.splitext(base)[1],
                               dir=os.path.dirname(os.path.abspath(path)))
    try:
        if git_exposed(tmp):
            os.close(fd)
            fd = None
            raise RepoPath(f'git 저장소 안이고 .gitignore 에 없는 임시 파일이라 키를 쓰지 않음: {tmp}')
        try:
            os.fchmod(fd, 0o600)
            view = memoryview(data)
            while view:  # 짧게 써지면 나머지도 (Codex 7 차 P2)
                view = view[os.write(fd, view):]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def write_key(path, key):
    """같은 폴더에 600 으로 쓰고 바꿔 넣는다. 이미 있는 파일은 덮어쓴다."""
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, mode=0o700, exist_ok=True)
    _private_write(path, (key + '\n').encode('ascii'))


class DuplicateKey(ValueError):
    """키 줄을 하나로 정할 수 없음 (둘 이상 · export · 들여쓰기). 메시지에 값은 없다."""


def _loose(name):
    return re.compile(r'^\s*(?:export\s+)?' + re.escape(name) + r'\s*=')


def env_get(path, name=ENV_KEY):
    """이름=값 파일에서 name 의 값 (없으면 None). 값은 돌려주기만 하고 찍지 않는다.
    같은 이름 줄이 둘 이상이면 DuplicateKey (셸은 마지막 줄을 쓰므로 어느 쪽인지 정하지 않고 멈춘다).
    export · 들여쓴 줄도 셸에서는 값이 되므로, 우리가 고칠 수 없는 꼴이면 멈춘다 (Codex 4 차 P2)."""
    try:
        with open(path, encoding='utf-8') as f:
            lines = f.readlines()
    except FileNotFoundError:
        return None
    loose = _loose(name)
    if any(loose.match(line) and not line.startswith(name + '=') for line in lines):
        raise DuplicateKey(f'{name} 줄이 「{name}=」 로 시작하지 않음 (export · 들여쓰기 · 띄어쓰기를 빼 주세요)')
    found = [line[len(name) + 1:].strip() for line in lines if line.startswith(name + '=')]
    if len(found) > 1:
        raise DuplicateKey(f'{name} 줄이 둘 이상 (하나만 남기세요)')
    return (found[0] or None) if found else None


class RepoPath(ValueError):
    """키를 쓸 파일이 git 저장소 안에 있고 무시 목록에 없음."""


def git_exposed(path, run=subprocess.run):
    """path 가 git 작업 사본 안에 있고 .gitignore 에 걸리지 않으면 True (커밋될 수 있음 · Codex 4 차 P2)."""
    real = os.path.realpath(path)  # 이어 붙인 폴더 · 파일 (symlink) 이면 실제 자리로 본다 (Codex 10 차 P2)
    folder = os.path.dirname(real)
    if not os.path.isdir(folder):
        return False
    try:
        r = run(['git', '-C', folder, 'check-ignore', '-q', real], capture_output=True, timeout=10,
                env={**{n: v for n, v in os.environ.items() if not n.startswith('GIT_')}, 'LC_ALL': 'C', 'LANGUAGE': 'C'})
        # 「not a git repository」 를 영어로 받고, 남은 GIT_DIR 같은 덮어쓰기는 지운다 (Codex 32 차 P2)
    except FileNotFoundError:
        # git 이 없음: 위 폴더에 .git 이 있으면 모르는 것이므로 쓰지 않는다 (다른 곳에서 커밋될 수 있음 · Codex 19 차 P2)
        d = folder
        while True:
            if os.path.lexists(os.path.join(d, '.git')):
                return True
            up = os.path.dirname(d)
            if up == d:
                return False
            d = up
    except (OSError, subprocess.SubprocessError):
        return True  # 시간 넘김 · 실행 실패: 모르면 쓰지 않는다 (Codex 14 차 P2)
    if r.returncode == 128:  # 저장소 아님만 안전. 소유자 거절 (dubious ownership) 등은 모름 → 쓰지 않음
        return b'not a git repository' not in (r.stderr or b'').lower()
    return r.returncode != 0  # 0 무시됨 · 1 저장소 안인데 안 무시됨


def env_set(path, value, name=ENV_KEY):
    """name 줄을 바꾸거나 끝에 더한다. 같은 폴더에 .bak-YYYYmmdd-HHMMSS 백업 · 600 · 바꿔 넣기.
    git 저장소 안의 무시되지 않은 파일이면 쓰지 않는다 (RepoPath)."""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup, n = f'{path}.bak-{stamp}', 1
    while os.path.lexists(backup):  # 같은 초 · 같은 시각의 다른 날에도 백업마다 제 이름 (Codex 15 차 P2)
        n += 1
        backup = f'{path}.bak-{stamp}-{n}'
    for target in (path, backup):
        if os.path.islink(target):  # 바꿔 넣기는 이어 붙인 자리 (symlink) 를 보통 파일로 덮으므로 쓰지 않는다 (Codex 11 차 P2)
            raise RepoPath(f'이어 붙인 파일 (symlink) 에는 키를 쓰지 않음: {target}')
    for target in (path, backup) if os.path.exists(path) else (path,):  # 백업에도 옛 키가 들어가므로 같은 검사 (Codex 5 차 P2)
        if git_exposed(target):
            raise RepoPath(f'git 저장소 안이고 .gitignore 에 없는 파일이라 키를 쓰지 않음: {target}')
    env_get(path, name)  # 고칠 수 없는 꼴이면 여기서 멈춘다
    try:
        with open(path, encoding='utf-8') as f:
            lines = f.readlines()
        write_text(backup, ''.join(lines))
    except FileNotFoundError:
        lines = []
    out, done = [], False
    for line in lines:
        if line.startswith(name + '='):
            if not done:
                out.append(f'{name}={value}\n')
            done = True
        else:
            out.append(line)
    if not done:
        if out and not out[-1].endswith('\n'):
            out[-1] += '\n'
        out.append(f'{name}={value}\n')
    write_text(path, ''.join(out))


def write_text(path, text):
    _private_write(path, text.encode('utf-8'))


def digest(key):
    return hashlib.sha256(key.strip().lower().encode('ascii')).hexdigest()


def ssh(host, command, data=None, run=subprocess.run):
    return run(['ssh', '-o', 'BatchMode=yes', host, command], input=data, capture_output=True, timeout=30)


def sync(env_path, host, remote=JETSON_KEY, run=subprocess.run):
    """foothold.env 에 키가 있으면 Jetson 파일로, 없고 Jetson 파일이 쓸 만하면 foothold.env 로. 끝에 sha256 이 같은지만 말한다."""
    try:
        local = env_get(env_path)
    except DuplicateKey as error:
        return 1, str(error)
    if local is not None and not HEX32.fullmatch(local):
        return 1, f'{ENV_KEY} 꼴이 틀림 (32 hex 아님)'
    q = shlex.quote(remote)
    folder = shlex.quote(os.path.dirname(remote) or '.')  # 「go2.key」 처럼 폴더 없는 이름도 (Codex 26 차 P3)
    # 임시 파일은 <파일>.tmp-XXXXXX<확장자>: 「*.key」 무시 규칙에 들게 (로컬과 같은 꼴 · Codex 24 차 P2)
    root, ext = os.path.splitext(remote)
    qbase, ext = shlex.quote(remote if not ext else root), shlex.quote(ext or '.tmp')
    if local:
        # Jetson 쪽도 git 저장소 안이면 키 파일과 임시 파일이 둘 다 무시될 때만 쓴다 (Codex 20 차 P2). 아니면 종료 3.
        # 모르면 쓰지 않는다 (git 없음 + 위에 .git · 소유자 거절 등 · Codex 21 차 P2)
        # git -C 는 상대 경로를 그 폴더에서 다시 풀므로 받는 파일 · 임시 파일을 절대 경로로 넘긴다 (Codex 25 차 P2)
        guard = (f'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_CEILING_DIRECTORIES; k={q}; case "$k" in /*) ;; *) k="$PWD/$k";; esac; tk="$t"; case "$tk" in /*) ;; *) tk="$PWD/$tk";; esac; '
                 f'if command -v git >/dev/null 2>&1; then '
                 f'o=$(LC_ALL=C git -C {folder} rev-parse --is-inside-work-tree 2>&1); '
                 f'if [ "$o" = true ]; then git -C {folder} check-ignore -q "$k" && git -C {folder} check-ignore -q "$tk" || exit 3; '
                 f'else case "$o" in *"not a git repository"*) ;; *) exit 3;; esac; fi; '
                 f'else d=$(cd {folder} && pwd -P) || exit 3; while [ "$d" != / ]; do [ -e "$d/.git" ] && exit 3; d=$(dirname "$d"); done; fi')
        # (git 없을 때 · 상대 경로도 절대 경로로 풀어 위로 올라가며 본다 · Codex 23 차 P2)
        # 빈 임시 파일을 먼저 만들고 그 실제 이름을 검사한 뒤 키를 넣는다. 실패하면 지운다 (Codex 22 차 P2).
        r = ssh(host, f'umask 077 && mkdir -p {folder} && t=$(mktemp --suffix={ext} {qbase}.tmp-XXXXXX) && trap \'rm -f "$t"\' EXIT && {{ {guard}; }} '
                      f'&& {{ [ ! -d {q} ] || exit 4; }} && cat > "$t" && chmod 600 "$t" && mv -T "$t" {q}',
                (local.lower() + '\n').encode('ascii'), run)
        if r.returncode == 4:  # 받는 자리가 폴더 (또는 폴더로 가는 링크): 그 안에 두지 않음 (Codex 27 차 P2)
            return 1, 'Jetson 쪽 키 경로가 폴더라서 쓰지 않음'
        if r.returncode == 3:
            return 1, 'Jetson 쪽 키 경로가 git 저장소 안이고 무시되지 않아 쓰지 않음'
        if r.returncode:
            return 1, 'Jetson 에 쓰지 못함 (ssh 종료 ' + str(r.returncode) + ')'
        moved = 'foothold.env → Jetson'
    else:
        r = ssh(host, f'test "$(stat -c %a {q})" = 600 && head -c 64 {q}', None, run)
        remote_key = r.stdout.decode('ascii', 'replace').strip() if r.returncode == 0 else ''
        if not HEX32.fullmatch(remote_key):
            return 1, '양쪽 다 키 없음 (foothold.env 줄 없음 · Jetson 파일 없음 또는 600 아님)'
        raw = r.stdout  # Jetson 파일은 받은 바이트 그대로 견준다 (대소문자 · 끝 줄바꿈 유무)
        if not remote_same(host, q, raw, run):  # 읽은 사이 바뀌었으면 foothold.env 는 그대로 둔다
            return 1, 'Jetson → foothold.env 안 함 · 읽는 사이 Jetson 파일이 바뀜 (다시 해 보세요)'
        try:
            env_set(env_path, remote_key.lower())
        except (RepoPath, DuplicateKey) as error:
            return 1, str(error)
        return 0, 'Jetson → foothold.env · 양쪽 같음 (32 hex · 값은 찍지 않음)'
    same = remote_same(host, q, (local.lower() + '\n').encode('ascii'), run)
    return (0 if same else 1), f'{moved} · 양쪽 {"같음" if same else "다름"} (32 hex · 값은 찍지 않음)'


def remote_same(host, q, expected, run):
    r = ssh(host, f'sha256sum < {q}', None, run)
    return r.returncode == 0 and r.stdout.split()[:1] == [hashlib.sha256(expected).hexdigest().encode()]


def login(args):
    cloud_mod = load_cloud()
    cloud = cloud_mod.UnitreeCloud(region=args.region, device_type='Go2', impersonate=args.impersonate)
    password = getpass.getpass(f'Unitree 계정 비밀번호 ({args.email}): ')
    try:
        cloud.login_email(args.email, password)
        return cloud, cloud.list_devices()
    except cloud_mod.UnitreeCloudError as error:
        # 도구의 오류 글에는 키가 없다 (로그인 · WAF · 망). 그래도 앞 200 자만.
        raise SystemExit('Unitree 클라우드 오류: ' + str(error)[:200]) from None


def main(argv=None):
    p = argparse.ArgumentParser(prog='go2_key.py', description='Go2 기기 키 파일 받기 · 확인 (키 값은 출력하지 않음)')
    sub = p.add_subparsers(dest='cmd', required=True)
    for name in ('list', 'save'):
        s = sub.add_parser(name)
        s.add_argument('--email', required=True)
        s.add_argument('--region', choices=['global', 'cn'], default='global')
        s.add_argument('--impersonate', default=None, help='WAF 에 막히면 chrome120')
        if name == 'list':
            s.add_argument('--fields', action='store_true', help='클라우드 칸 이름 · 비었는지 (값 없음)')
        if name == 'save':
            s.add_argument('--sn', required=True)
            s.add_argument('--out')
            s.add_argument('--env', help='foothold.env: GO2_WEBRTC_AES_KEY 줄에도 씀')
    c = sub.add_parser('check')
    c.add_argument('path', nargs='?')
    c.add_argument('--env')
    y = sub.add_parser('sync')
    y.add_argument('--env', required=True)
    y.add_argument('--jetson', required=True, help='ssh 이름 (예: nvidia@192.168.50.2)')
    y.add_argument('--remote', default=JETSON_KEY)
    args = p.parse_args(argv)

    if args.cmd == 'check':
        if not (args.path or args.env):
            p.error('check 에는 키 파일 경로나 --env 가 하나는 있어야 합니다')
        code = 0
        if args.path:
            ok, why = check_file(args.path)
            print(('키 파일 쓸 수 있음 (32 hex · 600)' if ok else '키 파일 못 씀: ' + why) + ' · ' + args.path)
            code |= not ok
        if args.env:
            try:
                value = env_get(args.env)
            except DuplicateKey as error:
                print(f'{error} · ' + args.env)
                return 1
            try:
                st = os.stat(args.env)
                private = stat.S_ISREG(st.st_mode) and not st.st_mode & 0o077
            except OSError:
                private = False
            if not private:
                print('foothold.env 못 씀: 600 인 보통 파일이 아님 (chmod 600) · ' + args.env)
            ok = private and value is not None and bool(HEX32.fullmatch(value))
            print(f'{ENV_KEY}: ' + (f'있음 (길이 {len(value)})' if value else '없음') + ('' if ok or not value else ' · 꼴 틀림') +
                  ' · ' + args.env)
            code |= not ok
        return int(code)
    if args.cmd == 'sync':
        code, said = sync(args.env, args.jetson, args.remote)
        print(said)
        return code
    if args.cmd == 'save' and not (args.out or args.env):
        p.error('save 에는 --out 이나 --env 가 하나는 있어야 합니다')

    _, devices = login(args)
    if args.cmd == 'list':
        print(f'이 계정에 묶인 로봇 {len(devices)} 대 (키 값은 보이지 않음)')
        for d in devices:
            online = '?' if d.online is None else ('켜짐' if d.online else '꺼짐')
            print(f'  SN {d.sn} · 별명 {d.alias or "-"} · {d.series or "-"} {d.model or ""} · {online} · '
                  f'키 {"있음" if d.key else "없음 (펌웨어 1.1.15 아래면 필요 없음)"}')
            raw = getattr(d, 'raw', None) or {}
            shown = {k: raw.get(k) for k in SHOW if raw.get(k) not in (None, '')}  # 판 · 꼴 (키 · 비밀 아님)
            if shown:
                print('    ' + ' · '.join(f'{k} {str(v)[:40]}' for k, v in shown.items()))
            if args.fields:  # 클라우드가 돌려준 칸 이름과 비었는지만 (값은 찍지 않음): 키가 다른 이름 칸에 오는지 보려고
                raw = getattr(d, 'raw', None) or {}
                print('    칸: ' + ' · '.join(f'{k}({"값" if raw[k] not in (None, "", [], {}) else "빔"})' for k in sorted(raw)))
        return 0
    for d in devices:
        if d.sn == args.sn:
            if not d.key or not HEX32.fullmatch(d.key.strip()):
                print('이 로봇은 계정에 있지만 키가 비어 있습니다 (펌웨어 1.1.15 아래면 키 없이 붙음)')
                return 1
            ok = True
            if args.out:
                write_key(args.out, d.key.strip())
                ok, why = check_file(args.out)
                print(('저장함 (32 hex · 600): ' if ok else f'저장했지만 확인 실패 ({why}): ') + args.out)
            if args.env:
                try:
                    env_set(args.env, d.key.strip().lower())
                except (RepoPath, DuplicateKey) as error:
                    print(f'{ENV_KEY} 줄 안 씀: {error}')
                    return 1
                print(f'저장함 ({ENV_KEY} 줄 · 600): ' + args.env)
            return 0 if ok else 1
    print(f'SN {args.sn} 이 이 계정 ({args.region}) 에 없습니다. list 로 SN 을 다시 보세요')
    return 1


if __name__ == '__main__':
    sys.exit(main())
