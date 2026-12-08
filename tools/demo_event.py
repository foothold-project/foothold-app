"""운영자 지정 시뮬 사건 넣기 (발표 영상 12/07 03:24 · fh_server/sim_events.py 「운영자 지정」).

쓰기:
  FH_API=http://127.0.0.1:18324 FH_USER=<총괄 아이디> FH_PASS_FILE=<비밀번호 파일> \
    python3 tools/demo_event.py K-03 OVERHEAT [--at 04:10] [--watch 300]

- 로봇은 이름 (K-03) 이나 id. 종류: BATTERY_DRAIN · OVERHEAT · LINK_DROP · FALL · PUSH.
- --at HH:MM (현장 시각 KST) 를 주면 그 뒤 로봇이 임무를 걷는 첫 틱에 넣는다. 없으면 지금 걷는 로봇에 바로.
- --watch 초: 넣은 뒤 모든 로봇의 사건 (events) 을 그만큼 따라가며 코드 한 줄씩 찍는다 (몸 반응 → 대신 맡기 → 경보 → 클립).
- 비밀번호 · 토큰 값은 출력하지 않는다. 표준 라이브러리만 쓴다.
"""
import argparse
from datetime import datetime, timedelta
import json
import os
import sys
import time
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

KST = ZoneInfo('Asia/Seoul')
KINDS = ('BATTERY_DRAIN', 'OVERHEAT', 'LINK_DROP', 'FALL', 'PUSH')


def call(base, path, token=None, body=None):
    req = Request(base + path, data=None if body is None else json.dumps(body).encode(),
                  method='GET' if body is None else 'POST',
                  headers={'content-type': 'application/json', **({'authorization': 'Bearer ' + token} if token else {})})
    try:
        with urlopen(req, timeout=20) as r:
            return r.status, json.load(r)
    except HTTPError as e:
        return e.code, json.loads(e.read() or b'{}')


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('robot')
    ap.add_argument('kind', choices=KINDS)
    ap.add_argument('--at', help='HH:MM 현장 시각 (KST)')
    ap.add_argument('--watch', type=int, default=0)
    a = ap.parse_args(argv)
    base = os.environ['FH_API'].rstrip('/')
    with open(os.environ['FH_PASS_FILE']) as f:
        password = f.read().strip()
    status, login = call(base, '/api/v1/auth/login', body=dict(username=os.environ['FH_USER'], password=password, client='app'))
    if status != 200:
        sys.exit(f'login {status}')
    token = login['access_token']
    robots = call(base, '/api/v1/robots', token)[1].get('items', [])
    hit = [r for r in robots if a.robot in (r['id'], r.get('name'))]
    if len(hit) != 1:
        sys.exit(f'robot {a.robot}: {len(hit)} found')
    rid = hit[0]['id']
    body = {'kind': a.kind}
    if a.at:
        now = datetime.now(KST)
        hh, mm = map(int, a.at.split(':'))
        when = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if when < now - timedelta(minutes=1):
            when += timedelta(days=1)
        body['at'] = when.isoformat()
    status, out = call(base, f'/api/v1/simulation/robots/{rid}/event', token, body)
    print(status, json.dumps(out, ensure_ascii=False))
    if status != 202 or not a.watch:
        return 0 if status == 202 else 1
    since, seen = datetime.now(ZoneInfo('UTC')) - timedelta(seconds=5), set()
    stamp = since.strftime('%Y-%m-%dT%H:%M:%SZ')
    end = time.time() + a.watch
    while time.time() < end:
        q = f'/api/v1/events?from={quote(stamp)}&limit=50'  # 로봇 거르지 않음: 대신 맡은 로봇 사건도 보이게
        for e in reversed(call(base, q, token)[1].get('items', [])):
            if e['id'] not in seen:
                seen.add(e['id'])
                print(e.get('at', '')[11:19], e.get('code'), '·', e.get('message', ''), flush=True)
        time.sleep(3)
    return 0


if __name__ == '__main__':
    sys.exit(main())
