"""조 시뮬을 큰 공장 1 층 월드 (factory_site/f1) 로 다시 띄움 · 시뮬만 (일정 · 배정은 건드리지 않음).

분류 · 운영 API 도구 (mai 가 배포 때 돌림, duty_factory1f.py 다음)
작성 · 2026-12-06 21:5x fix/duty8-factory1f-2058 작업자 (Claude)
근거 · Codex VERIFY-DUTY1F-CODEX.md: sites_apply.py --revert 는 원장의 일정 · 배정 DELETE 까지 보내 1 층 일정 8 · 배정 1 을 더 지웠다
요지 · 조 로봇 (shift_crew 있음) 가운데 월드가 factory_site 가 아닌 시뮬만, 그 담당 계정으로 DELETE → IDLE 확인 → POST → RUNNING · 월드 확인
상태 · 격리 MuJoCo 에서 확인 (DUTY-1F-2058.md 7 절)

  python3 -m apps.server.tools.duty_factory1f_sims --api http://127.0.0.1:8830 --accounts <accounts.env>           # dry-run
  python3 -m apps.server.tools.duty_factory1f_sims ... --apply --log <파일.json>
  python3 -m apps.server.tools.duty_factory1f_sims ... --revert <파일.json> --apply     # 원래 월드로 (같은 확인)
accounts.env 는 KEY=VALUE 줄 (<ROLE>_USER · <ROLE>_PASS). 담당 계정을 차례로 로그인해 담당자 id 와 맞춘다. 값은 출력하지 않는다.
POST 가 실패하면 3 번까지 다시, 그래도 안 되면 원래 월드로 되살리고 실패로 끝낸다 (종료 코드 1). 표준 라이브러리만 쓴다.
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request

FIELD = 'factory_site/f1'


class Api:
    def __init__(self, base, token=None):
        self.base, self.token, self.me = base, token, None

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {'content-type': 'application/json'} if data is not None else {}
        if self.token:
            headers['authorization'] = 'Bearer ' + self.token
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                text = r.read()
                return r.status, (json.loads(text) if text else None)
        except urllib.error.HTTPError as e:
            text = e.read()
            try:
                return e.code, json.loads(text)
            except ValueError:
                return e.code, None


def accounts(path):
    out = {}
    for line in open(path, encoding='utf-8').read().splitlines():
        if '=' in line and not line.startswith('#'):
            k, v = line.split('=', 1)
            out[k.strip()] = v.strip()
    return out


class Owners:
    def __init__(self, base, acc):
        self.base, self.acc, self.by = base, acc, {}
        self.roles = [k[:-5] for k in acc if k.endswith('_USER') and k[:-5] + '_PASS' in acc]

    def get(self, owner_id):
        if owner_id in self.by:
            return self.by[owner_id]
        while self.roles:
            role = self.roles.pop(0)
            a = Api(self.base)
            st, got = a.call('POST', '/api/v1/auth/login', {'username': self.acc[role + '_USER'],
                                                            'password': self.acc[role + '_PASS'], 'client': 'app'})
            if st != 200:
                print(f'로그인 실패 {role} {st}')
                continue
            a.token, a.me = got['access_token'], str(got.get('id') or (got.get('user') or {}).get('id'))
            self.by[a.me] = a
            if a.me == owner_id:
                return a
        return None


def sims(a):
    st, got = a.call('GET', '/api/v1/simulation/robots')
    if st != 200:
        sys.exit(f'시뮬 목록 {st}')
    return {x['robot_id']: x for x in got['items']}


def wait(a, rid, want, limit):
    t = time.monotonic()
    while time.monotonic() - t < limit:
        s = sims(a).get(rid, {})
        if s.get('state') in want:
            return s
        time.sleep(3)
    return sims(a).get(rid, {})


def move(a, owners, row, world):
    """한 대: 담당 계정으로 내림 → IDLE → 띄움 (3 번) → RUNNING · 월드. 실패면 원래 월드로 되살림."""
    who = owners.get(row['owner'])
    if who is None:
        return dict(row, ok=False, why='담당 계정 없음')
    st, _ = who.call('DELETE', f'/api/v1/simulation/robots/{row["id"]}')
    if st not in (200, 202, 204):
        return dict(row, ok=False, why=f'DELETE {st}')
    s = wait(a, row['id'], ('IDLE', None), 90)
    if s.get('state') not in ('IDLE', None):
        return dict(row, ok=False, why=f'IDLE 안 됨 {s.get("state")}')
    for n in range(3):
        st, got = who.call('POST', '/api/v1/simulation/robots', {'robot_id': row['id'], 'world_id': world, 'demo': row['demo']})
        if st in (200, 201):
            s = wait(a, row['id'], ('RUNNING',), 150)
            if s.get('state') == 'RUNNING' and (s.get('world_id') or '').split('/')[0] == world.split('/')[0]:
                return dict(row, ok=True, state='RUNNING', world=s.get('world_id'))
        print(f'  {row["name"]} 띄움 {n + 1} 번째 {st} {(got or {}).get("error", {}).get("code") if isinstance(got, dict) else ""}')
        time.sleep(5)
    st, _ = who.call('POST', '/api/v1/simulation/robots', {'robot_id': row['id'], 'world_id': row['old'], 'demo': row['demo']})
    s = wait(a, row['id'], ('RUNNING',), 150)
    return dict(row, ok=False, why=f'{world} 실패 · 원래 월드 되살림 {st} {s.get("state")} {s.get("world_id")}')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--api', required=True)
    ap.add_argument('--accounts', required=True)
    ap.add_argument('--admin-role', default='ADMIN')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--log', help='--apply 때 결과 (되돌리기용, 있는 파일은 덮지 않음)')
    ap.add_argument('--revert', help='결과 파일의 로봇을 원래 월드로')
    a = ap.parse_args(argv)
    acc = accounts(a.accounts)
    owners = Owners(a.api, acc)
    admin = Api(a.api)
    st, got = admin.call('POST', '/api/v1/auth/login', {'username': acc[a.admin_role + '_USER'],
                                                        'password': acc[a.admin_role + '_PASS'], 'client': 'app'})
    if st != 200:
        sys.exit(f'관리자 로그인 {st}')
    admin.token = got['access_token']
    st, robots = admin.call('GET', '/api/v1/robots')
    robots = {r['id']: r for r in robots['items']}
    live = sims(admin)
    if a.revert:
        done = json.load(open(a.revert, encoding='utf-8'))
        todo = [dict(r, old=r['world'] or FIELD) for r in done if r.get('ok')]
        targets = {r['id']: r['from'] for r in todo}
    else:
        todo = []
        for rid, s in live.items():
            r = robots.get(rid) or {}
            world = s.get('world_id') or ''
            if r.get('shift_crew') and s.get('state') == 'RUNNING' and world.split('/')[0] != FIELD.split('/')[0]:
                todo.append(dict(id=rid, name=r.get('name'), owner=str(s.get('owner_id') or r.get('owner_user_id')),
                                 demo=bool(r.get('demo', True)), old=world, **{'from': world}))
        targets = {r['id']: FIELD for r in todo}
    for r in todo:
        print(f'{r["name"]:6} {r["old"]} → {targets[r["id"]]}')
    print(f'합계 {len(todo)} 대')
    if not a.apply:
        print('dry-run: --apply 로 실행')
        return
    if a.log:
        open(a.log, 'x').close()
    out = []
    for r in todo:
        res = move(admin, owners, r, targets[r['id']])
        print(f'{r["name"]:6} {"RUNNING " + str(res.get("world")) if res["ok"] else "실패 · " + res["why"]}')
        out.append(res)
        if a.log:
            json.dump(out, open(a.log, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    bad = [r['name'] for r in out if not r['ok']]
    print(f'RUNNING {len(out) - len(bad)} / {len(out)}' + (f' · 실패 {", ".join(bad)}' if bad else ''))
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
