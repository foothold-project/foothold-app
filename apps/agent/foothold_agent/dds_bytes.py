"""Decode DDS ``sequence<uint8>`` as ``bytes`` instead of one Python int per octet.

cyclonedds 0.10.2 turns every octet sequence (PointCloud2 data, videohub
Response binary, AudioData) into ``list(struct.unpack(...))`` inside the DDS
receive thread, holding the GIL for milliseconds on large frames. The wire
layout (uint32 length + octets) is unchanged; only the decoded Python value
becomes ``bytes``. Serialization, type matching and every other sequence or
array type stay as the library ships them.

The patch is applied only to the exact version it was verified against.
``FH_DDS_BYTES=0`` turns it off.

``fixed()`` does the same for structs whose wire layout is fixed (LowState_ at
500 Hz, SportModeState_ at ~300 Hz): the library spends one Python call per
field (~250 for LowState_, 0.52 ms on the Jetson); here one ``struct`` call
reads every field and the same dataclasses are rebuilt. ``FH_DDS_FIXED=0``
turns it off.
"""

import inspect
import logging
import os
import struct
from collections import namedtuple
from operator import itemgetter

VERIFIED_VERSION = '0.10.2'
_MARK = '_foothold_bytes_original'
_LOG = logging.getLogger(__name__)


def _installed_version():
    from importlib.metadata import version
    return version('cyclonedds')


def _machine():
    from cyclonedds.idl import _machinery
    return _machinery.PlainCdrV2SequenceOfPrimitiveMachine


def install(*, env=os.environ, version=_installed_version, machine=_machine, log=_LOG):
    """Return True when octet sequences now decode as bytes."""
    if env.get('FH_DDS_BYTES') == '0':
        log.warning('DDS_BYTES skipped reason=disabled')
        return False
    try:
        found = version()
        cls = machine()
    except Exception as error:  # SDK absent: nothing to patch
        log.warning('DDS_BYTES skipped reason=unavailable error=%s', type(error).__name__)
        return False
    if found != VERIFIED_VERSION:
        log.warning('DDS_BYTES skipped reason=version found=%s verified=%s', found, VERIFIED_VERSION)
        return False
    original = cls.__dict__.get('deserialize')
    if getattr(original, _MARK, None) is not None:
        return True
    if not getattr(original, '__qualname__', '').endswith('PlainCdrV2SequenceOfPrimitiveMachine.deserialize'):
        log.warning('DDS_BYTES skipped reason=shape')
        return False

    def deserialize(self, buffer):
        if self.code != 'B':
            return original(self, buffer)
        buffer.align(4)
        length = buffer.read('I', 4)
        if not length:
            return b''
        buffer.align(self.alignment)
        # One struct call, same bounds error as the library on a short buffer.
        return buffer.read_multi(f'{length}s', length)[0]

    setattr(deserialize, _MARK, original)
    cls.deserialize = deserialize
    log.info('DDS_BYTES applied version=%s', found)
    return True


_Plan = namedtuple('_Plan', 'unpack size headers build')


class _Variable(Exception):
    """The machine tree has a member whose wire size is not fixed."""


class _Layout:
    """Struct codes for one fixed wire layout, built from the library's own machines."""

    def __init__(self, align_max, M):
        self.align_max, self.M = align_max, M
        self.codes, self.count, self.headers = [], 0, []
        self.positional = {}

    def take(self, code, values):
        self.codes.append(code)
        self.count += values
        return self.count - values

    def pad(self, pos, alignment):
        gap = -pos % min(alignment, self.align_max)  # Buffer.align
        if gap:
            self.codes.append(f'{gap}x')
        return pos + gap

    def add(self, machine, pos):
        """Lay out ``machine`` from relative offset ``pos``; return (end, build)."""
        M, kind = self.M, type(machine)
        if kind is M.PrimitiveMachine:
            pos = self.pad(pos, machine.alignment)
            return pos + machine.size, itemgetter(self.take(machine.code, 1))
        if kind is M.PlainCdrV2ArrayOfPrimitiveMachine:  # library returns a list
            pos = self.pad(pos, machine.alignment)
            first = self.take(machine.code, machine.length)
            last = first + machine.length
            return pos + machine.size, lambda values: list(values[first:last])
        if kind is M.ByteArrayMachine:  # library returns bytes, no alignment
            return pos + machine.size, itemgetter(self.take(f'{machine.size}s', 1))
        if kind is M.ArrayMachine:
            header = None
            if machine.add_size_header:
                pos = self.pad(pos, 4)
                header, pos = self.take('I', 1), pos + 4
            start, items = pos, []
            for _ in range(machine.size):
                pos, build = self.add(machine.submachine, pos)
                items.append(build)
            if header is not None:
                self.headers.append((header, pos - start))
            return pos, lambda values: [build(values) for build in items]
        if kind is M.InstanceMachine:
            idl = machine.type.__idl__
            idl.populate()
            return self.add(idl.v2_machine if machine.use_version_2 else idl.v0_machine, pos)
        if kind is M.StructMachine:  # final structs only; appendable/mutable differ
            fields = []
            for name, member in machine.members_machines.items():
                pos, build = self.add(member, pos)
                fields.append((name, build))
            cls = machine.type
            # Generated IDL dataclasses take positional fields in wire order.
            # Inspect once per layout to avoid allocating a dict per decoded
            # struct (including each motor), retaining keyword-only layouts.
            if cls not in self.positional:
                try:
                    params = tuple(inspect.signature(cls).parameters.values())
                except (ValueError, TypeError):
                    params = ()
                self.positional[cls] = (tuple(p.name for p in params) == tuple(name for name, _ in fields)
                    and all(p.kind == inspect.Parameter.POSITIONAL_OR_KEYWORD for p in params))
            if self.positional[cls]:
                builds = tuple(build for _, build in fields)
                return pos, lambda values: cls(*[build(values) for build in builds])
            return pos, lambda values: cls(**{name: build(values) for name, build in fields})
        raise _Variable(kind.__name__)


def _plan(machine, offset, align_max, endian, M):
    layout = _Layout(align_max, M)
    end, build = layout.add(machine, offset)
    unpack = struct.Struct(endian + ''.join(layout.codes)).unpack_from
    return _Plan(unpack, end - offset, tuple(layout.headers), build)


def _attach(machine, M, log):
    original = machine.deserialize
    plans, name = {}, machine.type.__name__

    def deserialize(buffer):
        start = buffer._pos
        key = ((start - buffer._align_offset) & 7, buffer._align_max, buffer._endian)
        plan = plans.get(key, False)
        if plan is False:
            # First sample in this encoding: decode both ways, keep the fast
            # path only when the result is identical (repr keeps NaN, bytes).
            plan = _plan(machine, key[0], key[1], key[2], M)
            expected = original(buffer)
            end, buffer._pos = buffer._pos, start
            try:
                got = _run(plan, buffer, original)
            except Exception:
                got = None
            if buffer._pos != end or type(got) is not type(expected) or repr(got) != repr(expected):
                log.warning('DDS_FIXED mismatch type=%s fallback=library', name)
                plan = None
            plans[key] = plan
            buffer._pos = end
            return expected
        if plan is None:
            return original(buffer)
        return _run(plan, buffer, original)

    _plan(machine, 0, 8, '<', M)  # raises _Variable before anything is replaced
    setattr(deserialize, _MARK, original)
    machine.deserialize = deserialize


def _run(plan, buffer, original):
    values = plan.unpack(buffer._bytes, buffer._pos)
    for index, size in plan.headers:
        if values[index] != size:
            return original(buffer)  # the library raises on a disagreeing DHEADER
    buffer._pos += plan.size
    return plan.build(values)


def fixed(*types, env=os.environ, version=_installed_version, log=_LOG):
    """Return the names of the types now decoded with one struct call."""
    if env.get('FH_DDS_FIXED') == '0':
        log.warning('DDS_FIXED skipped reason=disabled')
        return ()
    try:
        found = version()
        from cyclonedds.idl import _machinery as M
    except Exception as error:  # SDK absent: nothing to patch
        log.warning('DDS_FIXED skipped reason=unavailable error=%s', type(error).__name__)
        return ()
    if found != VERIFIED_VERSION:
        log.warning('DDS_FIXED skipped reason=version found=%s verified=%s', found, VERIFIED_VERSION)
        return ()
    done = []
    for cls in types:
        idl = getattr(cls, '__idl__', None)
        if idl is None:
            log.warning('DDS_FIXED skipped type=%s reason=not_idl', cls.__name__)
            continue
        idl.populate()
        machines = [m for m in (idl.v0_machine, idl.v2_machine) if m is not None]
        try:
            for machine in machines:
                if getattr(machine.__dict__.get('deserialize'), _MARK, None) is None:
                    _attach(machine, M, log)
        except _Variable:
            log.warning('DDS_FIXED skipped type=%s reason=shape', cls.__name__)
            for machine in machines:  # never leave one of the two versions patched
                machine.__dict__.pop('deserialize', None)
            continue
        done.append(cls.__name__)
    if done:
        log.info('DDS_FIXED applied types=%s', ','.join(done))
    return tuple(done)
