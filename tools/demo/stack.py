#!/usr/bin/env python3
"""채용 데모 스택: 올리기 · 내리기 · 처음 상태로 되돌리기 · 처음 상태 묶기 · 시뮬 로봇 채우기.

이 PC 의 127.0.0.1 에서만 돈다. tools/local_up.py --no-docker --sim mujoco 를 데모 값으로 부른다.
  python3 tools/demo/stack.py up [--plain]   # --plain: 데모 모드 없이 (샘플 자료 만들 때만)
  python3 tools/demo/stack.py down
  python3 tools/demo/stack.py reset          # 내림 → 데이터 폴더를 처음 상태 묶음으로 바꿔 끼움 → 올림 (게이트웨이가 30 분마다 부름)
  python3 tools/demo/stack.py snapshot       # 지금 데이터 폴더를 처음 상태 묶음으로 (내렸다 올림)
  python3 tools/demo/stack.py ensure         # 시뮬 로봇 FH_SIM_SLOTS 대가 다 떠 있게
  python3 tools/demo/stack.py settle         # 방문자가 처음 보는 상태로 (준비하며 생긴 사건 비움)
  python3 tools/demo/stack.py status
경로 · 값은 셸 환경이나 FH_DEMO_ENV_FILE (기본 /home/jay/data/foothold-demo/stack.env, KEY=VALUE · 경로만) 에서 읽는다.
비밀번호 · 키 값은 계정 파일 (600) 에만 있고 이 도구는 출력하지 않는다.
"""
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from contextlib import contextmanager, nullcontext
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
HOME = Path.home()


def settings():
    env_file = Path(os.environ.get('FH_DEMO_ENV_FILE', '/home/jay/data/foothold-demo/stack.env'))
    file = {}
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                key, value = line.split('=', 1)
                file[key.strip()] = value.strip()
    get = lambda key, default=None: os.environ.get(key) or file.get(key) or default
    root = Path(get('FH_DEMO_ROOT', '/home/jay/data/foothold-demo'))
    return {
        'root': root, 'data': root / 'live', 'pristine': root / 'pristine', 'logs': root / 'logs',
        'secrets': Path(get('FH_DEMO_SECRETS', str(HOME / '.config/foothold-demo/accounts.env'))),
        'python': get('FH_DEMO_PYTHON', sys.executable),
        'api': int(get('FH_DEMO_API_PORT', '18950')),
        'slots': get('FH_SIM_SLOTS', '3'),
        'world': get('FH_SIM_WORLD', 'factory_site/f1'),   # 「공장 터」. 층까지 적어야 서버가 승인 지도를 묶어 보내고 키 · 스틱으로 걷는다 (simulation.py bindings)
        'period': get('FH_DEMO_PERIOD_SECONDS', '1800'),
        'unit': get('FH_DEMO_UNIT', 'fh-demo-api'),   # 두 번째 스택 (운영 사본) 은 다른 이름 · 포트로 띄운다
        'gateway': get('FH_DEMO_GATEWAY_PORT', '18960'),
        # 운영 사본 스택: 띄울 로봇을 이름으로 (쉼표). 비우면 시뮬 슬롯 차례대로. 이름으로 띄우면 슬롯 밖 로봇도 띄우므로 동적 칸을 연다
        'seed': get('FH_DEMO_SEED', '1'),   # 운영 사본은 0: 사본 자료를 그대로 쓰고 저장소 시드 (계정 · 월드 지도) 를 섞지 않는다
        'robots': [name.strip() for name in get('FH_DEMO_ROBOTS', '').split(',') if name.strip()],
        'sim': {key: get(key) for key in ('FH_SIM_SRC', 'FH_SIM_ORT_NODE', 'FH_SIM_POLICY_DIR') if get(key)},
    }


S = settings()
UNIT = S['unit']
# .env 에 꼭 있어야 하는 값 (local_up 은 .env 를 셸보다 앞세운다). 실명 · 실기 이름을 넣지 않는다.
GATEWAY = S['gateway']
# FH_WS_ORIGIN: 브라우저 WS 출처 = 이 PC 의 게이트웨이 주소와 공개 주소 (정확히 같을 때만 열린다)
PUBLIC = 'https://demo.foothold-project.dev'
ENV_VALUES = {'FH_API_PORT': str(S['api']), 'FH_WS_ORIGIN': f'http://127.0.0.1:{GATEWAY},{PUBLIC}',
              'FH_ORG_NAME': "'데모 조직'", 'FH_BOOTSTRAP_DISPLAY_NAME': "'데모 총괄'",
              'FH_SEED': S['seed'], 'FH_ROBOT_INSTALLER_ENABLED': '0'}
# 로봇마다 다른 시작 자리 (x, y, yaw): 「공정 순찰」 임무 경로 위의 지점. 없으면 셋이 월드 기본 자리에 겹쳐 선다
STARTS = {'factory_site/f1': [(350.0, -284.5, 0.0), (475.0, -209.0, 0.0), (310.0, -130.0, 1.57)]}
DEMO_USER, DEMO_NAME = 'local-demo-operator-3', '데모 방문자'


def log(*args):
    print(time.strftime('%H:%M:%S'), *args, flush=True)


def check_env_file():
    path = REPO / '.env'
    if not path.exists():
        sys.exit(f'{path} 가 없습니다. .env.example 을 복사해 포트 (API {S["api"]} · DB · SIM · WEB) 를 빈 값으로 채우세요.')
    lines, seen = path.read_text().splitlines(), set()
    for i, line in enumerate(lines):
        key = line.split('=', 1)[0]
        if key in ENV_VALUES:
            lines[i], seen = f'{key}={ENV_VALUES[key]}', seen | {key}
    lines += [f'{key}={value}' for key, value in ENV_VALUES.items() if key not in seen]
    path.write_text('\n'.join(lines) + '\n')
    os.chmod(path, 0o600)


def scope_pids(unit=UNIT):
    procs = Path(f'/sys/fs/cgroup/user.slice/user-{os.getuid()}.slice/user@{os.getuid()}.service/bg.slice/{unit}.scope/cgroup.procs')
    return [int(x) for x in procs.read_text().split()] if procs.exists() else []


def api(path, method='GET', body=None, opener=None, headers=None, timeout=10):
    request = urllib.request.Request(f'http://127.0.0.1:{S["api"]}/api/v1{path}', method=method,
                                     data=None if body is None else json.dumps(body).encode(),
                                     headers={'content-type': 'application/json', **(headers or {})})
    try:
        with (opener or urllib.request.build_opener()).open(request, timeout=timeout) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        return error.code, None
    except OSError:
        return 0, None


def wait_up(limit=120):
    start = time.monotonic()
    while time.monotonic() - start < limit:
        if api('/auth/session')[0] == 401:
            return round(time.monotonic() - start, 1)
        time.sleep(0.5)
    raise SystemExit('API 가 응답하지 않습니다 (기록: logs/api.log)')


def psql(sql):
    values = dict(line.split('=', 1) for line in (REPO / '.env').read_text().splitlines() if '=' in line and not line.startswith('#'))
    secret = next(line.split('=', 1)[1].strip() for line in S['secrets'].read_text().splitlines() if line.startswith('FH_DB_PASSWORD='))
    binary = Path(S['python']).parent.parent / 'lib'
    psql_bin = next(binary.glob('python3*/site-packages/pgserver/pginstall/bin/psql'))
    out = subprocess.run([str(psql_bin), '-h', '127.0.0.1', '-p', values['FH_DB_PORT'], '-U', values['FH_DB_USER'].strip("'"),
                          '-d', values['FH_DB_NAME'].strip("'"), '-At', '-c', sql],
                         env={**os.environ, 'PGPASSWORD': secret}, capture_output=True, text=True, timeout=30)
    if out.returncode:
        raise SystemExit('psql 실패: ' + out.stderr.strip()[:200])
    return out.stdout.strip()


def up(demo=True):
    if scope_pids():
        log('이미 떠 있음'); return
    check_env_file()
    stale = S['data'] / 'pg/postmaster.pid'   # 강제로 꺼졌으면 남는다. 그대로면 local_up 이 DB 가 떠 있다고 본다
    if stale.exists() and not Path('/proc/' + stale.read_text().split('\n', 1)[0].strip()).exists():
        stale.unlink()
    S['logs'].mkdir(parents=True, exist_ok=True)
    api_log = S['logs'] / 'api.log'   # 늘 켜 두므로 한없이 자라지 않게: 50 MB 를 넘으면 앞 것 하나만 남긴다
    if api_log.exists() and api_log.stat().st_size > 50_000_000:
        api_log.replace(api_log.with_suffix('.log.1'))
    subprocess.run(['systemctl', '--user', 'reset-failed', f'{UNIT}.scope'], capture_output=True)   # 죽은 scope 이름이 남아 있으면 못 띄운다
    env = {**os.environ, **S['sim'], 'FH_LOCAL_DATA': str(S['data']), 'FH_LOCAL_SECRETS': str(S['secrets']),
           'FH_SIM_SLOTS': S['slots'], 'FH_SIM_WORLD': S['world'], 'FH_SIM_MAX_PER_OWNER': S['slots'], 'FH_SIM_RUNTIME_SECONDS': '86400',
           **({'FH_SIM_MAX_ROBOTS': str(len(S['robots'])), 'FH_SIM_MAX_PER_OWNER': str(len(S['robots']))} if S['robots'] else {}),
           'ORT_DISABLE_TELEMETRY': '1',
           'PATH': str(Path(__file__).resolve().parent / 'bin') + os.pathsep + os.environ.get('PATH', os.defpath)}   # 시뮬 카메라 Chrome 의 바깥 연결 막기
    if demo:
        env.update({'FH_DEMO_MODE': '1', 'FH_DEMO_PERIOD_SECONDS': S['period'], 'FH_DEMO_USERNAME': DEMO_USER,
                    'FH_DEMO_STATE_FILE': str(S['data'] / 'demo-state.json')})
    else:
        env.pop('FH_DEMO_MODE', None)
    started = time.monotonic()
    with open(api_log, 'ab') as out:
        subprocess.Popen(['systemd-run', '--user', '--slice=bg.slice', '--scope', f'--unit={UNIT}', '--quiet', '--',
                          S['python'], str(REPO / 'tools/local_up.py'), '--no-docker', '--sim', 'mujoco'],
                         cwd=REPO, env=env, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
    waited = wait_up()
    psql(f"UPDATE users SET display_name = '{DEMO_NAME}' WHERE username = '{DEMO_USER}' AND display_name <> '{DEMO_NAME}'")
    log(f'API 응답까지 {waited} 초 (데모 모드 {"켬" if demo else "끔"})')
    if demo:
        ensure()
        settle(wait=True)
    log(f'올림 끝 {round(time.monotonic() - started, 1)} 초')


def down():
    pids = scope_pids()
    for pid in pids:
        try:
            if 'uvicorn' in Path(f'/proc/{pid}/cmdline').read_text():
                os.kill(pid, 15)
        except OSError:
            pass
    time.sleep(1.5)
    subprocess.run([S['python'], str(REPO / 'tools/local_up.py'), '--stop'], cwd=REPO,
                   env={**os.environ, 'FH_LOCAL_DATA': str(S['data'])}, capture_output=True)
    for _ in range(20):
        if not scope_pids():
            break
        time.sleep(0.5)
    if scope_pids():
        subprocess.run(['systemctl', '--user', 'stop', f'{UNIT}.scope'], capture_output=True)
    log('내림', 'scope 남은 프로세스', len(scope_pids()))


def swap_in(src, dst):
    assert dst.parent == S['root'] and dst.name in ('live', 'pristine'), dst   # 데모 폴더 밖은 지우지 않는다
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst, symlinks=True)


def reset():
    if not S['pristine'].exists():
        raise SystemExit('처음 상태 묶음이 없습니다 (snapshot 먼저)')
    started = time.monotonic()
    down()
    swap_in(S['pristine'], S['data'])
    up(demo=True)
    log(f'되돌리기 끝 {round(time.monotonic() - started, 1)} 초')


def snapshot(demo_after=True):
    down()
    swap_in(S['data'], S['pristine'])
    (S['pristine'] / 'demo-state.json').unlink(missing_ok=True)
    log('처음 상태 묶음', S['pristine'])
    up(demo=demo_after)


def demo_cookie():
    """시스템 데모 세션 (방문으로 세지 않음). 쿠키는 Secure 라 http 127.0.0.1 에서 직접 싣는다."""
    request = urllib.request.Request(f'http://127.0.0.1:{S["api"]}/api/v1/demo/session?system=1', method='POST')
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            body = json.loads(response.read())
            cookie = next(v.split(';', 1)[0] for k, v in response.getheaders() if k.lower() == 'set-cookie' and v.startswith('fh_s='))
            return {'cookie': cookie, 'x-fh-csrf': body['csrf_token']}
    except (OSError, StopIteration, ValueError, KeyError):
        return None


def ensure():
    head = demo_cookie()
    if head is None:
        log('데모 세션 실패'); return
    _, worlds = api('/simulation/worlds', headers=head)
    _, running = api('/simulation/robots', headers=head)
    if not worlds:
        log('시뮬 월드 목록 실패'); return
    have = {item['robot_id'] for item in (running or {}).get('items', [])}
    world = worlds['worlds'][0]['id']
    slots, starts = worlds.get('slots', []), STARTS.get(world, [])
    if S['robots']:
        slots, starts = named_robots()
    for n, slot in enumerate(slots):
        if slot not in have:
            # 앞 슬롯은 demo=True: 그 월드의 현장이 지도 · 임무 탭에 보이는 데모 로봇 (maps.py site.demo).
            # 마지막 슬롯은 demo=False 시뮬 로봇: 「하루 모의 실행」 은 시뮬 로봇으로만 돈다 (missionsu6run rehearsalSims). 모두 simulation=True
            body = {'world_id': world, 'robot_id': slot, 'demo': n < len(slots) - 1}
            if n < len(starts) and starts[n] is not None:
                body['start'] = dict(zip(('x', 'y', 'yaw'), starts[n]))
            status, _ = api('/simulation/robots', 'POST', body, headers=head, timeout=120)
            log('시뮬 로봇 시작', slot[:8], status)
    # 로그아웃하지 않는다: system 세션은 2 분 뒤 끝나고, 로그아웃은 기록 탭에 줄을 남긴다


def named_robots():
    """FH_DEMO_ROBOTS 의 이름 차례대로 (로봇 id, 시작 자리). 시작 자리는 그 로봇의 충전 자리 (없으면 월드 기본 자리)."""
    names = S['robots']
    rows = psql("SELECT name, id, coalesce(charge_pose->>'x', ''), coalesce(charge_pose->>'y', ''), coalesce(charge_pose->>'yaw', '0') "
                "FROM robots WHERE simulation AND archived_at IS NULL AND name IN (" + ','.join("'" + n.replace("'", "''") + "'" for n in names) + ")")
    found = {name: rest for name, *rest in (line.split('|') for line in rows.splitlines())}
    missing = [n for n in names if n not in found]
    if missing:
        raise SystemExit(f'FH_DEMO_ROBOTS 에 적은 로봇이 없습니다: {missing}')
    pick = [found[n] for n in names]
    return [rid for rid, *_ in pick], [(float(x), float(y), float(yaw)) if x and y else None for _, x, y, yaw in pick]


def settle(wait=False):
    """방문자가 처음 보는 상태: 기록에는 지금 도는 임무의 줄과 예행 보고서만 남긴다.

    로봇을 띄우고 붙는 동안의 사건 · 조종권 줄과 알림을 지운다. 오늘 일정은 demo_mode.Tour 가 넣고 옮기는 임무 칸이라 건드리지 않는다.
    예행 보고서는 mission_reports 라 남는다. 방문이 없을 때 게이트웨이가 5 분마다 부른다.
    """
    limit = time.monotonic() + 30
    while wait and time.monotonic() < limit and int(psql("SELECT count(*) FROM robots WHERE sim_state = 'ACTIVE'")) < (len(S['robots']) or int(S['slots'])):
        time.sleep(0.5)
    psql("""BEGIN;
DELETE FROM notifications; DELETE FROM events WHERE category <> 'RUN'; DELETE FROM lease_log;
COMMIT""")
    log('처음 상태: 준비하며 생긴 사건 비움')


def status():
    _, info = api('/demo')
    print(json.dumps({'api_pids': len(scope_pids()), 'demo': info, 'resetting': (S['root'] / 'resetting').exists(),
                      'pristine': S['pristine'].exists()}, ensure_ascii=False))


@contextmanager
def busy():
    """올리고 되돌리는 동안의 표시. 게이트웨이는 이것이 있으면 기다리는 쪽을 보이고 스스로 되돌리지 않는다."""
    flag = S['root'] / 'resetting'
    flag.write_text(str(time.time()))
    try:
        yield
    finally:
        flag.unlink(missing_ok=True)


if __name__ == '__main__':
    command = sys.argv[1] if len(sys.argv) > 1 else 'status'
    with busy() if command in ('up', 'reset', 'snapshot') else nullcontext():
        {'up': lambda: up(demo='--plain' not in sys.argv), 'down': down, 'reset': reset, 'snapshot': snapshot,
         'ensure': ensure, 'settle': settle, 'status': status}[command]()
