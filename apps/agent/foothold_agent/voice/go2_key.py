"""Go2 기기 AES-128 키 파일 받기 · 확인 (A25). 키 값은 화면 · 기록 어디에도 내지 않는다.

팀장 계정 (Unitree Go 앱 계정) 으로 Unitree 클라우드 device/bind/list 의 dev.key 를 받아 파일 (600) 로만 둔다.
공개 도구 unitree_webrtc_connect 2.3.0 (PyPI, github.com/legion1581/unitree_webrtc_connect, MIT) 의
unitree_cloud.py 를 그대로 쓴다. 그 도구의 unitree-fetch-aes-key 는 키를 화면에 찍으므로 쓰지 않는다.
이 파일은 foothold_agent 없이 혼자 돌 수 있다 (Jetson 에 복사해서 python3 go2_key.py ...).

  python3 go2_key.py list --email <계정 메일>                       # SN · 별명 · 키 있음/없음 (키 값 없음)
  python3 go2_key.py save --email <계정 메일> --sn <SN> --out <파일>  # 키를 파일로 (600)
  python3 go2_key.py check <파일>                                   # 권한 · 꼴만 확인
비밀번호는 묻는 칸에 친다 (명령 줄 · 셸 기록에 남지 않게).
"""
import argparse
import getpass
import importlib.util
import os
import re
import stat
import sys

HEX32 = re.compile(r'[0-9a-fA-F]{32}')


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


def write_key(path, key):
    """같은 폴더에 600 으로 쓰고 바꿔 넣는다. 이미 있는 파일은 덮어쓴다."""
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, mode=0o700, exist_ok=True)
    tmp = path + '.new'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, (key + '\n').encode('ascii'))
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, path)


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
        if name == 'save':
            s.add_argument('--sn', required=True)
            s.add_argument('--out', required=True)
    c = sub.add_parser('check')
    c.add_argument('path')
    args = p.parse_args(argv)

    if args.cmd == 'check':
        ok, why = check_file(args.path)
        print(('키 파일 쓸 수 있음 (32 hex · 600)' if ok else '키 파일 못 씀: ' + why) + ' · ' + args.path)
        return 0 if ok else 1

    _, devices = login(args)
    if args.cmd == 'list':
        print(f'이 계정에 묶인 로봇 {len(devices)} 대 (키 값은 보이지 않음)')
        for d in devices:
            online = '?' if d.online is None else ('켜짐' if d.online else '꺼짐')
            print(f'  SN {d.sn} · 별명 {d.alias or "-"} · {d.series or "-"} {d.model or ""} · {online} · '
                  f'키 {"있음" if d.key else "없음 (펌웨어 1.1.15 아래면 필요 없음)"}')
        return 0
    for d in devices:
        if d.sn == args.sn:
            if not d.key or not HEX32.fullmatch(d.key.strip()):
                print('이 로봇은 계정에 있지만 키가 비어 있습니다 (펌웨어 1.1.15 아래면 키 없이 붙음)')
                return 1
            write_key(args.out, d.key.strip())
            ok, why = check_file(args.out)
            print(('저장함 (32 hex · 600): ' if ok else f'저장했지만 확인 실패 ({why}): ') + args.out)
            return 0 if ok else 1
    print(f'SN {args.sn} 이 이 계정 ({args.region}) 에 없습니다. list 로 SN 을 다시 보세요')
    return 1


if __name__ == '__main__':
    sys.exit(main())
