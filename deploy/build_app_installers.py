#!/usr/bin/env python3
"""설정 > 시스템의 앱 설치 파일 둘 (mobile APK · PC 앱) 을 만들고, 원하면 서버가 내려 주는 자리에 놓는다.

서버는 <files_root>/apps/<mobile|pc>/ 의 manifest.json {"version", "filename"} 이 가리키는 파일을 내려 준다
(apps/server/fh_server/system_info.py). 이 스크립트는 그 꼴 그대로 만든다.

- mobile: mobile/ 의 Capacitor 앱을 `npm run apk:dev` 로 빌드 (시작 화면 자체 시험 · 네이티브 단위 시험 포함).
  서명은 Android 디버그 키 (mobile/README 의 기존 사용자 설치용 개발 빌드와 같음, 스토어 아님). 키 값은 다루지 않는다.
  저장소에 넣지 않는 시뮬 자산은 --sim-assets (기본 /home/jay/data/foothold-sim-assets) 에서 sync-web 이 읽는 꼴로 잇는다.
- pc: Windows 10 · 11 용 ZIP. install.cmd 를 누르면 바탕화면 · 시작 메뉴에 「FOOTHOLD 관제」 아이콘이 생기고
  Edge (없으면 Chrome) 앱 창으로 --origin 서버를 연다 (deploy/pc-app). 관리자 권한 · 서명 · 외부 내려받기 없음.

산출물은 --out 아래에만 쓴다. --place <files_root> 를 주면 apps/<kind>/ 에 파일과 manifest.json 을 새로 놓는다
(옛 파일은 지우지 않는다. manifest 를 마지막에 바꿔 받는 쪽이 반쯤 쓴 파일을 보지 않게 한다).

예) python3 deploy/build_app_installers.py --out /home/jay/data/foothold/app-installers/1203 \\
        --origin https://app.foothold-project.dev [--only pc] [--place /var/lib/foothold/files]
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from urllib.parse import urlsplit
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MOBILE = ROOT / 'mobile'
PC = ROOT / 'deploy' / 'pc-app'
ICON = MOBILE / 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'
APK = MOBILE / 'android/app/build/outputs/apk/dev/app-dev.apk'
PC_FILES = ('install.cmd', 'install.ps1', 'uninstall.cmd', 'uninstall.ps1')


def commit():
    head = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', '--short=8', 'HEAD'], check=True,
                          capture_output=True, text=True).stdout.strip()
    dirty = subprocess.run(['git', '-C', str(ROOT), 'status', '--porcelain', '--untracked-files=no'], check=True,
                           capture_output=True, text=True).stdout.strip()
    return head + ('-dirty' if dirty else '')


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def server_origin(value):
    """https://host[:port] only: the PC app opens exactly this server."""
    parts = urlsplit(value)
    if (parts.scheme != 'https' or not parts.hostname or parts.username or parts.password
            or parts.path not in ('', '/') or parts.query or parts.fragment or re.search(r"[\s'\"`$]", value)):
        raise SystemExit('--origin 은 https://주소[:포트] 꼴이어야 합니다')
    parts.port  # ValueError on a bad port
    return f'https://{parts.netloc}'


def sim_source(assets, stage):
    """sync-web 이 찾는 FH_SIM_SRC 꼴 (node_modules/@mujoco/mujoco/ · vendor/ · assets/unitree_go2/) 을 링크로 만든다."""
    links = {'node_modules/@mujoco/mujoco': assets / 'mujoco', 'vendor': assets / 'vendor',
             'assets/unitree_go2': assets / 'assets/unitree_go2'}
    links.update({p.name: p for p in assets.iterdir() if p.is_file() and p.suffix in ('.f32', '.onnx', '.json')})
    shutil.rmtree(stage, ignore_errors=True)
    for rel, target in links.items():
        if not target.exists():
            raise SystemExit(f'시뮬 자산에 {target.name} 없음: {assets}')
        (stage / rel).parent.mkdir(parents=True, exist_ok=True)
        (stage / rel).symlink_to(target)
    return stage


def mobile_version():
    gradle = (MOBILE / 'android/app/build.gradle').read_text()
    name = re.search(r'versionName "([^"]+)"', gradle).group(1)
    suffix = re.search(r'versionNameSuffix "([^"]+)"', gradle)
    return name + (suffix.group(1) if suffix else '')


def build_mobile(out, assets, tag):
    for name in ('JAVA_HOME', 'ANDROID_HOME'):
        if not os.environ.get(name):
            raise SystemExit(f'{name} 가 필요합니다 (예: source ~/Android/env.sh)')
    local = MOBILE / 'android/local.properties'  # git 제외 파일
    if not local.exists():
        local.write_text(f"sdk.dir={os.environ['ANDROID_HOME']}\n")
    env = {**os.environ, 'FH_SIM_SRC': str(sim_source(Path(assets).resolve(), out / 'sim-src'))}
    if not (MOBILE / 'node_modules').is_dir():
        subprocess.run(['npm', 'ci', '--no-audit', '--no-fund'], cwd=MOBILE, check=True, env=env)
    APK.unlink(missing_ok=True)
    subprocess.run(['npm', 'run', 'apk:dev'], cwd=MOBILE, check=True, env=env)
    version = f'{mobile_version()} · {tag}'
    target = out / 'mobile' / f'foothold-{mobile_version()}-{tag}.apk'
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(APK, target)
    return target, version


def windows_text(path):
    """PowerShell 5.1 reads BOM-less scripts as the ANSI code page: UTF-8 BOM + CRLF."""
    text = path.read_text(encoding='utf-8').replace('\r\n', '\n').replace('\n', '\r\n')
    return ('﻿' + text if path.suffix == '.ps1' else text).encode('utf-8')


def build_pc(out, origin, tag):
    from PIL import Image  # 이미 깔린 Pillow 로 아이콘 한 장 (16~256 px)
    target = out / 'pc' / f'FOOTHOLD-PC-{tag}.zip'
    target.parent.mkdir(parents=True, exist_ok=True)
    icon = out / 'pc' / 'foothold.ico'
    Image.open(ICON).convert('RGBA').save(icon, sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
    readme = ('FOOTHOLD 관제 PC 앱 (Windows 10 · 11)\r\n\r\n'
              '1. 압축을 풉니다.\r\n2. install.cmd 를 두 번 누릅니다. 관리자 권한은 필요 없습니다.\r\n'
              '3. 바탕화면의 「FOOTHOLD 관제」 아이콘으로 엽니다.\r\n\r\n'
              f'서버: {origin}\r\n판: {tag}\r\n지우기: %LOCALAPPDATA%\\FOOTHOLD\\pc-app\\uninstall.cmd\r\n')
    with zipfile.ZipFile(target.with_suffix('.part'), 'w', zipfile.ZIP_DEFLATED) as archive:
        for name in PC_FILES:
            data = windows_text(PC / name)
            if name == 'install.ps1':
                data = data.replace(b'__FH_ORIGIN__', origin.encode())
            archive.writestr(f'FOOTHOLD-PC/{name}', data)
        archive.write(icon, 'FOOTHOLD-PC/foothold.ico')
        archive.writestr('FOOTHOLD-PC/README.txt', ('﻿' + readme).encode('utf-8'))
    target.with_suffix('.part').replace(target)
    return target, f'pc · {tag}'


def place(files_root, kind, path, version):
    folder = Path(files_root) / 'apps' / kind
    folder.mkdir(parents=True, exist_ok=True)
    if folder.is_symlink():
        raise SystemExit(f'{folder} 가 링크입니다 (서버가 읽지 않음)')
    part = folder / (path.name + '.part')
    shutil.copyfile(path, part)
    part.replace(folder / path.name)
    manifest = folder / 'manifest.json.part'
    manifest.write_text(json.dumps({'version': version, 'filename': path.name}, ensure_ascii=False) + '\n')
    manifest.replace(folder / 'manifest.json')
    return folder / path.name


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--out', required=True, type=Path, help='산출물 자리 (/home/jay/data 아래)')
    ap.add_argument('--origin', help='PC 앱이 열 서버 https 주소 (pc 빌드에 필요)')
    ap.add_argument('--only', choices=('mobile', 'pc'))
    ap.add_argument('--sim-assets', default='/home/jay/data/foothold-sim-assets')
    ap.add_argument('--place', metavar='FILES_ROOT', help='서버 files_root: apps/<kind>/ 에 놓기')
    args = ap.parse_args(argv)
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    tag = commit()
    built = {}
    if args.only in (None, 'pc'):
        if not args.origin:
            raise SystemExit('--origin 이 필요합니다')
        built['pc'] = build_pc(out, server_origin(args.origin), tag)
    if args.only in (None, 'mobile'):
        built['mobile'] = build_mobile(out, args.sim_assets, tag)
    record = {}
    for kind, (path, version) in built.items():
        record[kind] = {'filename': path.name, 'version': version, 'bytes': path.stat().st_size,
                        'sha256': sha256(path), 'commit': tag}
        if args.place:
            record[kind]['placed'] = str(place(args.place, kind, path, version))
    (out / 'build.json').write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n')
    json.dump(record, sys.stdout, ensure_ascii=False, indent=2)
    print()


if __name__ == '__main__':
    main()
