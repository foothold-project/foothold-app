"""Run the shipped phone transform in Node, then exercise the real Hub/Session."""
import json
from pathlib import Path
import re
import subprocess

import pytest

from apps.contracts import teleop
from apps.contracts.models import PhoneLimits
from test_phone import h, physical_h
from foothold_agent.safety.core import Z


@pytest.fixture(scope='module')
def phone_transform():
    apps = Path(__file__).resolve().parents[2]
    source = (apps / 'web/src/phone.ts').read_text()
    # phone.ts imports stickVelocity from contracts/teleop.ts. Prepend the real teleop.ts from the same
    # tree, with only its TS types removed by Node's own stripper: that is the shipped formula, not a stub.
    shared = subprocess.check_output(['node', '--no-warnings', '-e',
        "process.stdout.write(require('node:module').stripTypeScriptTypes("
        "require('node:fs').readFileSync(process.argv[1], 'utf8')))", str(apps / 'contracts/teleop.ts')], text=True)
    shared = re.sub(r'^import [^;]+;\n', '', shared, flags=re.MULTILINE).replace('export ', '')
    # The one no-op: rt.ts bumpInputs only counts inputs for the screen; no value checked here reads it.
    shared += '\nfunction bumpInputs() {}\n'
    constants = '\n'.join(re.findall(
        r'export const (?:DEAD|AXIS_LOCK|TURN_ON|NUDGE) = [^;]+;', source))
    # Include velocity's tuning dependencies; keep the shipped default state and
    # validation instead of stubbing tuned() or copying the velocity formula.
    functions = source[source.index('const TUNE ='):source.index('/** 50 ms')]
    functions = re.sub(r'^export type Axes = [^;]+;\n', '', functions, flags=re.MULTILINE)
    # Remove only TS annotations/assertions from the extracted source.
    for annotation in (': Partial<Record<keyof typeof TUNE, number>>',
                       ': Partial<OrgSettings> | null', ': typeof tune', ': unknown',
                       ': Axes', ': PhoneWelcome | null', ": PhoneWelcome['limits']", ': PhoneWelcome',
                       ': TeleopCaps', ': number',
                       ' as const', ' as (keyof typeof TUNE)[]',
                       ' as keyof typeof REAL_CAPS', ' as Record<keyof typeof REAL_CAPS, number>',
                       '<() => void>'):
        functions = functions.replace(annotation, '')
    script = shared + (constants + '\n' + functions).replace('export ', '')

    def transform(welcome, axes, settings=None):
        program = script + '\nsimTune(' + json.dumps(settings) + ');'
        program += '\nconsole.log(JSON.stringify(velocity(' + json.dumps(axes)
        program += ', ' + json.dumps(welcome) + ')));'
        return json.loads(subprocess.check_output(['node', '-e', program], text=True))
    return transform


def contract_full_press(settings, limits):
    """11/29 single formula: full forward + full turn through contracts/teleop.py, then the robot limits.
    A missing or invalid field falls back to that field's ceiling (per field), values above it are clipped."""
    s = settings or {}
    vx, vy, wz = teleop.stick_velocity([1, 0, 1], teleop.teleop_caps(s, simulation=True), teleop.deadzone(s))
    clip = lambda v, lo, hi: max(min(0, lo), min(max(0, hi), v)) + 0
    return dict(vx=clip(vx, limits['vx_min'], limits['vx_max']), vy=clip(vy, limits['vy_min'], limits['vy_max']),
                wz=clip(wz, limits['wz_min'], limits['wz_max']))


def test_actual_phone_transform_uses_validated_sim_tuning(h, phone_transform):
    welcome = h.connect()[2]
    axes = [1, 1, 0]
    # Expected values come from the Python contract so the test and contracts/teleop.py cannot drift
    # (11/29 single formula: no settings -> ceiling wz 1.2; bad sim_max_vx -> ceiling 1.5, sim_max_wz 1 kept).
    for settings in (None, dict(sim_max_vx=.4, sim_max_wz=.2), dict(sim_max_vx=-1, sim_max_wz=1), None):
        assert phone_transform(welcome, axes, settings) == contract_full_press(settings, welcome['limits'])
    assert contract_full_press(None, welcome['limits']) == dict(vx=1.5, vy=0, wz=1.2)
    assert contract_full_press(dict(sim_max_vx=-1, sim_max_wz=1), welcome['limits']) == dict(vx=1.5, vy=0, wz=1)


@pytest.mark.parametrize('axes,expected', [([0, 0, 0], dict(vx=0, vy=0, wz=0)),
    ([1, 1, 1], dict(vx=1.5, vy=0, wz=2.5)),
    ([-1, -1, -1], dict(vx=0, vy=0, wz=0)),
    ([.5, -1, 1], dict(vx=.75, vy=0, wz=-2.5))])
def test_actual_phone_physical_velocity_ignores_sim_tuning(physical_h, phone_transform, axes, expected):
    welcome = physical_h.connect()[2]
    settings = dict(sim_max_vx=.2, sim_min_vx=.1, sim_max_vy=0, sim_max_wz=0,
                    sim_key_vx=.1, stick_deadzone=.5)
    assert phone_transform(welcome, axes) == expected
    assert phone_transform(welcome, axes, settings) == expected


@pytest.mark.parametrize('pressed', [[.05, 0, 0], [0, .1, 0], [0, 0, .05],
                                    [-.05, 0, 0], [0, -.1, 0], [0, 0, -.05]])
def test_actual_phone_pressed_input_cannot_clear_unlock_neutral(h, phone_transform, pressed):
    owner, _, welcome = h.connect()
    assert h.take(owner)['ok']
    h.unlock(owner)
    h.cmd(owner, **phone_transform(welcome, [0, 0, 0]))
    assert h.cmd(owner, **phone_transform(welcome, [.5, 0, 0]))['applied'][0] > 0
    h.clock.t = .30001
    h.hub.tick()
    # 12/06 NOLATCH4: 입력 공백으로 섰으면 중립 한 번 뒤에만
    assert h.outputs[-1].velocity == Z and h.hub.session.core.need_neutral
    assert h.cmd(owner, **phone_transform(welcome, [.5, 0, 0]))['applied'][0] == 0
    h.cmd(owner, **phone_transform(welcome, [0, 0, 0]))
    assert h.cmd(owner, **phone_transform(welcome, [.5, 0, 0]))['applied'][0] > 0
    # The neutral boundary that remains: STOP then unlock needs a real release.
    h.send(owner, 'stop')
    h.unlock(owner)
    assert h.hub.session.core.need_neutral

    velocity = phone_transform(welcome, pressed)
    ack = h.cmd(owner, **velocity)
    assert h.hub.session.core.need_neutral  # catch the bypass in the actual Core
    assert ack['applied'] == list(Z) and ack['reason'] and not ack['clipped']
    assert tuple(velocity.values()) != Z  # pressed survives the phone boundary
    assert h.cmd(owner, **phone_transform(welcome, [.5, 0, 0]))['applied'] == list(Z)
    assert h.hub.session.core.need_neutral

    # Only a real release permits a later forward command.
    assert phone_transform(welcome, [0, 0, 0]) == dict(vx=0, vy=0, wz=0)
    h.cmd(owner, **phone_transform(welcome, [0, 0, 0]))
    assert not h.hub.session.core.need_neutral
    assert h.cmd(owner, **phone_transform(welcome, [.5, 0, 0]))['applied'][0] > 0


def test_legacy_input_envelope_and_additive_policy_range(h):
    limits = h.connect()[2]['limits']
    legacy = dict(vx_mode='continuous', vx_min_moving=.2, vx_min=-.3, vx_max=1.,
                  vy_min=-.3, vy_max=.3, wz_min=-.5, wz_max=.5, commands=[],
                  experimental=['reverse', 'lateral', 'turn_in_place'])
    # 11/28 envelope opened to the org-settings ceiling (apps/contracts/teleop.py SIM_CEILING)
    assert {key: limits[key] for key in legacy} == {**legacy, 'vx_min': -1.5, 'vx_max': 1.5,
        'vy_min': -.5, 'vy_max': .5, 'wz_min': -1.2, 'wz_max': 1.2}
    parsed = PhoneLimits.model_validate(limits)
    assert parsed.policy_velocity_range is None  # no claim that experiments were trained
    assert parsed.requires_forward_motion is False
    assert parsed.policy_adapter_id == 'simulation-experimental-si/1'
    # Older payloads still parse; new facts are optional.
    assert PhoneLimits.model_validate(legacy).policy_velocity_range is None


@pytest.mark.parametrize('settings', [dict(sim_max_vx=1.5, sim_key_vx=1.5, sim_max_vy=.5, sim_max_wz=1.2),
    dict(sim_max_vx=.2, sim_key_vx=.1, sim_max_vy=0, sim_max_wz=0, stick_deadzone=.5)])
def test_browser_caps_leave_physical_phone_hub_and_limits_unchanged(physical_h, phone_transform, settings):
    owner, _, welcome = physical_h.connect()
    limits = welcome['limits']
    assert (limits['vx_min'], limits['vx_max'], limits['vy_min'], limits['vy_max'],
            limits['wz_min'], limits['wz_max']) == (0, 1.5, 0, 0, -2.5, 2.5)
    assert physical_h.take(owner)['ok']
    physical_h.unlock(owner)
    assert physical_h.cmd(owner, 0)['applied'] == [0, 0, 0]
    for axes, expected in [([1, 1, 1], [1.5, 0, 2.5]), ([1, -1, -1], [1.5, 0, -2.5]),
                            ([-1, 1, 1], [0, 0, 0])]:
        command = phone_transform(welcome, axes, settings)
        assert list(command.values()) == expected
        assert physical_h.cmd(owner, **command)['applied'] == expected
