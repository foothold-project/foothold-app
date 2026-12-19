"""Test Point-LIO systemd startup without starting ROS or using a real NIC."""
import os
from pathlib import Path
import shlex
import subprocess

import pytest

DROPIN = (Path(__file__).resolve().parents[1] / 'installer' / 'policy-runner'
          / 'foothold-pointlio.service.d' / '98-crash-diagnostics.conf')


@pytest.mark.parametrize('interface_appears', [True, False])
def test_wait_for_wired_interface_and_bound_failed_boot(tmp_path, interface_appears):
    contents = DROPIN.read_text()
    assert '[Service]' in contents and 'LimitCORE=infinity' in contents
    command = next(line.split('=', 1)[1] for line in contents.splitlines() if line.startswith('ExecStartPre='))
    calls = tmp_path / 'calls'
    ip = tmp_path / 'ip'
    ip.write_text('#!/bin/sh\n'
                  '[ "$*" = "link show dev enP8p1s0" ] || exit 2\n'
                  'echo probe >> "$CALLS"\n'
                  '[ "$APPEARS" = yes ] && [ "$(wc -l < "$CALLS")" -ge 3 ]\n')
    (tmp_path / 'sleep').write_text('#!/bin/sh\nexit 0\n')
    ip.chmod(0o755)
    (tmp_path / 'sleep').chmod(0o755)
    env = dict(os.environ, PATH=f'{tmp_path}:/usr/bin:/bin', CALLS=str(calls),
               APPEARS='yes' if interface_appears else 'no')
    result = subprocess.run(shlex.split(command), env=env, capture_output=True, timeout=5)
    assert result.returncode == (0 if interface_appears else 1)
    assert len(calls.read_text().splitlines()) == (3 if interface_appears else 30)
