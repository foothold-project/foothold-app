"""worlds.json 이 가리키는 파일은 모두 git 에 있다 (.gitignore 「maps/」 에 걸린 생성 지도를 강제로 넣었는지).

git 사본이면 git ls-files 로, git archive 로 푼 사본 (.git 없음) 이면 파일이 있는지로 본다.
GLB 모형 (model) 은 커밋하지 않는 것이 규칙이라 뺀다 (sim_maps.load_model 이 없으면 2D 로 둠).
"""
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
WORLDS = ROOT / 'apps/simmgr/worlds'


def referenced():
    files = set()
    for entry in json.loads((WORLDS / 'worlds.json').read_text())['worlds'].values():
        for key in ('world', 'gt_map', 'map_metadata', 'scenarios', 'zones'):
            if entry.get(key):
                files.add(WORLDS / entry[key])
        yaml = WORLDS / entry['gt_map']
        image = next(line.split(':', 1)[1].strip() for line in yaml.read_text().splitlines() if line.startswith('image:'))
        files.add(yaml.parent / image)
    return sorted(str(p.relative_to(ROOT)) for p in files)


def test_every_world_file_is_in_git():
    files = referenced()
    assert any(f.startswith('apps/simmgr/worlds/sim_empty/maps/') for f in files)
    inside = subprocess.run(['git', 'rev-parse', '--show-toplevel'], cwd=ROOT, capture_output=True, text=True)
    if inside.returncode == 0 and Path(inside.stdout.strip()).resolve() == ROOT.resolve():
        tracked = set(subprocess.run(['git', 'ls-files', '--', *files], cwd=ROOT, capture_output=True,
                                     text=True, check=True).stdout.split())
        missing = [f for f in files if f not in tracked]
    else:
        missing = [f for f in files if not (ROOT / f).is_file()]
    assert missing == [], f'git 에 없는 세계 파일 (git add -f 필요): {missing}'
