"""Decode DDS ``sequence<uint8>`` as ``bytes`` instead of one Python int per octet.

cyclonedds 0.10.2 turns every octet sequence (PointCloud2 data, videohub
Response binary, AudioData) into ``list(struct.unpack(...))`` inside the DDS
receive thread, holding the GIL for milliseconds on large frames. The wire
layout (uint32 length + octets) is unchanged; only the decoded Python value
becomes ``bytes``. Serialization, type matching and every other sequence or
array type stay as the library ships them.

The patch is applied only to the exact version it was verified against.
``FH_DDS_BYTES=0`` turns it off.
"""

import logging
import os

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
