"""fh-phone/1 input validation, mirrored by apps/contracts phone models.

The robot runtime intentionally doesn't depend on Pydantic. Unknown fields,
nonfinite numbers, duplicate JSON keys and noncanonical UUIDs are rejected.
"""

import math
from decimal import Decimal

from foothold_agent.safety.core import MAX_TURN_RATE, Z, quantize_phone
from foothold_agent.policy_ranges import velocity_input
from .tickets import json_object, uuid

PROTO = 'fh-phone/1'
MAX_SEQ = 2**53 - 1
FIELDS = {
    'hello': {'ticket', 'device'}, 'cmd': {'lease_id', 'seq', 'vx', 'vy', 'wz'},
    'unlock': {'lease_id', 'stop_gen'}, 'ping': {'client_time_ms'},
    'stop': set(), 'lease.take': set(), 'lease.request': set(),
    'lease.release': set(), 'lease.cancel': set(), 'view': set(),
    'lease.respond': {'request_id', 'accept'},
    'run.start': {'lease_id', 'run_id', 'screen_id', 'scenario_id', 'scenario_version', 'floor_id', 'map_version_id'},
    'run.control': {'run_id', 'op'},
    'run.confirm': {'lease_id', 'run_id', 'kind', 'data'},
}


def sequence(value):
    return type(value) is int and 0 <= value <= MAX_SEQ


def frame(raw, robot):
    if not isinstance(raw, str):
        raise ValueError('BINARY_UNSUPPORTED')
    if len(raw.encode('utf-8')) > 4096:
        raise ValueError('FRAME_TOO_LARGE')
    value = json_object(raw)
    kind = value.get('t')
    if not isinstance(kind, str) or kind not in FIELDS:
        raise ValueError('VALIDATION')
    required = {'t', 'id', 'robot'} | FIELDS[kind]
    optional = {'proto'}
    if kind == 'stop':
        optional.add('request_id')
    if kind == 'hello':
        optional.add('display_name')  # display only (11/28)
    if kind == 'run.start':
        optional |= {'assignment_id', 'start_from', 'start_reason', 'unattended'}
    if kind == 'run.control':
        optional |= {'lease_id', 'screen_id', 'resume_token', 'resume_from'}
    if not required <= value.keys() or value.keys() - required - optional:
        raise ValueError('VALIDATION')
    if not isinstance(value['id'], str) or not 1 <= len(value['id']) <= 128 or '\x00' in value['id']:
        raise ValueError('VALIDATION')
    if value['robot'] != uuid(value['robot']) or value['robot'] != robot:
        raise ValueError('ROBOT_MISMATCH')
    if ('proto' in value and value['proto'] != PROTO) or kind == 'hello' and value.get('proto') != PROTO:
        raise ValueError('PROTOCOL_MISMATCH')
    if kind == 'hello' and (not isinstance(value['ticket'], str) or not 1 <= len(value['ticket']) <= 2048):
        raise ValueError('VALIDATION')
    if kind == 'hello' and 'display_name' in value and (
            not isinstance(value['display_name'], str) or not 1 <= len(value['display_name']) <= 64):
        raise ValueError('VALIDATION')
    for key in ('device', 'request_id', 'run_id', 'screen_id', 'scenario_id', 'floor_id', 'map_version_id', 'assignment_id', 'lease_id'):
        if key in value and value[key] != uuid(value[key]):
            raise ValueError('VALIDATION')
    if kind == 'lease.respond' and type(value['accept']) is not bool:
        raise ValueError('VALIDATION')
    if kind == 'run.start' and (type(value['scenario_version']) is not int or value['scenario_version'] < 1):
        raise ValueError('VALIDATION')
    if kind == 'run.start' and 'start_from' in value and (type(value['start_from']) is not int
                                                          or not 0 <= value['start_from'] <= 200):
        raise ValueError('VALIDATION')
    if kind == 'run.start' and 'unattended' in value and value['unattended'] is not True:
        raise ValueError('VALIDATION')
    if kind == 'run.start' and 'start_reason' in value and (
            value['start_reason'] != 'ROUTE_RECOVERY' or 'start_from' not in value):
        raise ValueError('VALIDATION')
    if kind == 'run.control':
        if value['op'] not in ('pause', 'resume', 'abort', 'return', 'finish'):  # finish: 서버 예약기만 (ScenarioRun)
            raise ValueError('VALIDATION')
        if value['op'] in ('pause', 'resume', 'return', 'finish') and not {'lease_id', 'screen_id'} <= value.keys():
            raise ValueError('VALIDATION')
        if 'resume_token' in value and (not isinstance(value['resume_token'], str) or not value['resume_token']):
            raise ValueError('VALIDATION')
        if value['op'] == 'resume' and 'resume_token' not in value:
            raise ValueError('VALIDATION')
        if 'resume_from' in value and (value['op'] != 'resume' or type(value['resume_from']) is not int
                                       or not 0 <= value['resume_from'] <= 200):
            raise ValueError('VALIDATION')
    if kind == 'run.confirm' and (value['kind'] not in ('FLOOR', 'OPERATOR') or not isinstance(value['data'], dict)):
        raise ValueError('VALIDATION')
    for key in ('seq', 'stop_gen', 'client_time_ms'):
        if key in value and not sequence(value[key]):
            raise ValueError('VALIDATION')
    if kind == 'cmd' and not all(type(value[k]) in (int, float) and -1e100 < value[k] < 1e100
                               and math.isfinite(value[k]) for k in ('vx', 'vy', 'wz')):
        raise ValueError('VALIDATION')
    return value


def simulation_velocity(vx, vy, wz):
    """Simulation SI commands: preserve accepted values; reject without clipping.

    Only exact ZERO confirms neutral. Rejected commands retain a reason.
    """
    value = velocity_input((vx, vy, wz), local=True)
    if value is None:
        return Z, 'INVALID_VELOCITY'
    if not all(SIMULATION_LIMITS[axis + '_min'] <= v <= SIMULATION_LIMITS[axis + '_max']
               for axis, v in zip(('vx', 'vy', 'wz'), value)):
        return Z, 'UNSUPPORTED_VELOCITY'
    return value, ''


def project_velocity(vx, vy, wz, *, simulation=False):
    """SI input -> Core axes. Physical steering is proportional above the forward gate."""
    if simulation is True:
        limited, _ = simulation_velocity(vx, vy, wz)
        # Keep rejected SI intent for Core's reason and fresh-neutral gate.
        return (vx, vy, wz), limited != (vx, vy, wz)
    # The shipped phone sends vx = 1.5 * stick. Decimal avoids converting
    # exact SI boundaries such as 0.3 / 1.5 to an axis just below 0.2.
    x = float(max(Decimal('-1'), min(Decimal('1'), Decimal(str(vx)) / Decimal('1.5'))))
    axes = (x, 0.0, wz / MAX_TURN_RATE)
    if abs(wz) > MAX_TURN_RATE:
        # Session rejects the out-of-range axis and invalidates prior intent.
        return axes, True
    limited, _ = quantize_phone(*axes)
    if not any(limited) and any((vx, vy, wz)):
        # Valid, nonneutral Core inputs that quantize to ZERO with a reason.
        # They neither create a neutral nor erase a previously confirmed one.
        axes = ((-1.0, 0.0, 0.0) if vx < 0 else
                (0.0, 1.0 if vy > 0 else -1.0, 0.0) if vy else
                (.1, 0.0, .2) if vx else (0.0, 0.0, 1.0 if wz > 0 else -1.0))
    return axes, (limited[:2] != (vx, vy) or not math.isclose(limited[2], wz, rel_tol=1e-15))


LIMITS = {'vx_min': 0.0, 'vx_max': 1.5, 'vy_min': 0.0, 'vy_max': 0.0,
          'wz_min': -MAX_TURN_RATE, 'wz_max': MAX_TURN_RATE,
          # Discrete forward presets. Steering between the yaw endpoints is proportional.
          'commands': [[0.0, 0.0, 0.0]] + [[step / 10, 0.0, wz]
              for step in range(3, 16) for wz in (0., -.5, .5, -MAX_TURN_RATE, MAX_TURN_RATE)]}

# Explicit simulation input envelope = organization setting ceilings (apps/contracts/teleop.py
# SIM_CEILING: back -sim_max_vx, side ±sim_max_vy, turn ±sim_max_wz; test_teleop_sim checks it).
# 팀장 11/28 23:08: reverse/side/turn are open; a policy that never learned a direction is the
# policy's limit, not the app's. 'experimental' is a display mark only and gates nothing here.
SIMULATION_LIMITS = {**LIMITS, 'vx_mode': 'continuous', 'vx_min_moving': .2,
                     'vx_min': -1.5, 'vx_max': 1.5, 'vy_min': -.5, 'vy_max': .5,
                     'wz_min': -1.2, 'wz_max': 1.2, 'commands': [], 'experimental': ['reverse', 'lateral', 'turn_in_place'],
                     'policy_adapter_id': 'simulation-experimental-si/1',
                     'requires_forward_motion': False}
