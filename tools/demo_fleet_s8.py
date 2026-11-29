"""Prepare the eight-robot demo inputs for app-lx's hold_fleet.py."""

import argparse
import json
import shlex
from pathlib import Path
from uuid import UUID


HELD = ('K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07', 'K-08')
MISSIONS = ('K-02', 'K-03', 'K-05', 'K-08')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='directory containing the current runs/ manifests')
    parser.add_argument('output', type=Path, help='new directory that will receive the demo manifests')
    args = parser.parse_args()

    with (args.source / 'runs/fleet8.json').open() as stream:
        fleet = {row['name']: row for row in json.load(stream)}
    with (args.source / 'runs/hold_missions.json').open() as stream:
        missions = json.load(stream)
    selected = [fleet[name] for name in HELD]
    if any(row['demo'] != (row['name'] != 'K-08') for row in selected):
        parser.error('K-02 through K-07 must be demos and K-08 must be a simulator')
    ids = {row['name']: str(UUID(row['robot_id'])) for row in selected}
    if len(set(ids.values())) != len(HELD):
        parser.error('each demo role must use a separate robot')
    selected_missions = {name: missions[name] for name in MISSIONS}

    args.output.mkdir(mode=0o700)
    runs = args.output / 'runs'
    runs.mkdir()
    (runs / 'fleet8.json').write_text(json.dumps(selected, ensure_ascii=False, indent=2) + '\n')
    (runs / 'hold_missions.json').write_text(json.dumps(selected_missions, ensure_ascii=False, indent=2) + '\n')
    vitals = shlex.quote(f"{ids['K-03']}:warn,{ids['K-05']}:caution")
    (args.output / 'incidents.env').write_text(
        f'export FH_SIM_WEAK_JOINTS={vitals}\n'
        f'export FH_SIM_DEMO_PERSON_ROBOT={shlex.quote(ids["K-02"])}\n')
    print('hold_fleet.py ' + ' '.join(HELD))


if __name__ == '__main__':
    main()
