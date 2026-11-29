"""Add a Web Push key pair to an explicitly selected dotenv file."""
import argparse
import base64
from datetime import datetime
import os
from pathlib import Path
import re
import stat
import tempfile

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec


def encode(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=')


def public_key(key):
    return encode(key.public_key().public_bytes(serialization.Encoding.X962,
                                                serialization.PublicFormat.UncompressedPoint))


def provision(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as source:
        original = os.fstat(source.fileno())
        if not stat.S_ISREG(original.st_mode) or original.st_uid != os.getuid():
            raise ValueError('Select a regular environment file that you own.')
        if original.st_mode & 0o077:
            raise ValueError('Restrict the environment file to its owner before adding push keys.')
        data = source.read()
    matches = re.findall(rb'(?m)^[ \t]*(?:export[ \t]+)?FH_VAPID_(PUBLIC|PRIVATE)[ \t]*=([^\r\n]*)', data)
    present = dict(matches)
    if matches:
        if len(matches) != 2 or any(not re.fullmatch(rb'[A-Za-z0-9_-]{%d}' % length, present.get(name, b''))
                                    for name, length in [(b'PUBLIC', 87), (b'PRIVATE', 43)]):
            raise ValueError('An incomplete or unexpected Web Push key entry already exists.')
        try:
            raw = base64.urlsafe_b64decode(present[b'PRIVATE'] + b'=')
            key = ec.derive_private_key(int.from_bytes(raw, 'big'), ec.SECP256R1())
            if encode(raw) != present[b'PRIVATE'] or public_key(key) != present[b'PUBLIC']:
                raise ValueError
        except ValueError:
            raise ValueError('The existing Web Push key pair is invalid.') from None
        return False

    key = ec.generate_private_key(ec.SECP256R1())
    public = public_key(key)
    private = encode(key.private_numbers().private_value.to_bytes(32, 'big'))
    backup = path.with_name(path.name + '.bak-' + datetime.now().strftime('%H%M'))
    with os.fdopen(os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.vapidenv-', delete=False) as output:
            temp = Path(output.name)
            output.write(data + (b'\n' if data and not data.endswith(b'\n') else b''))
            output.write(b'FH_VAPID_PUBLIC=' + public + b'\nFH_VAPID_PRIVATE=' + private + b'\n')
            output.flush()
            os.fsync(output.fileno())
        current = path.lstat()
        if (current.st_ino, current.st_mtime_ns, current.st_size) != (
                original.st_ino, original.st_mtime_ns, original.st_size):
            raise ValueError('The environment file changed during provisioning.')
        os.replace(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env', required=True, type=Path)
    args = parser.parse_args()
    try:
        created = provision(args.env)
    except (OSError, ValueError) as error:
        parser.exit(1, (str(error) if isinstance(error, ValueError) else 'Could not provision the selected file.') + '\n')
    print(f'FH_VAPID_PUBLIC present (87), FH_VAPID_PRIVATE present (43), {"created" if created else "existing"}')
