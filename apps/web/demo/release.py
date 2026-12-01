#!/usr/bin/env python3
"""Stage a verified web dist or atomically select an already staged release."""
import argparse
import fcntl
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import tempfile


def verify(dist, manifest):
    files = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  \./([A-Za-z0-9._/-]+)", line)
        if not match:
            raise ValueError("Invalid SHA-256 manifest line")
        digest, name = match.groups()
        if name != PurePosixPath(name).as_posix() or name in files or any(part.startswith(".") or not part for part in name.split("/")):
            raise ValueError("Invalid release path")
        files[name] = digest
    if "index.html" not in files or dist.is_symlink() or not dist.is_dir():
        raise ValueError("Missing release index")
    actual = set()
    for path in dist.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError("Non-regular release file")
        if path.is_file():
            actual.add(path.relative_to(dist).as_posix())
    if actual != set(files):
        raise ValueError("Release file list differs from manifest")
    for name, digest in files.items():
        with (dist / name).open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                raise ValueError("Release digest mismatch: " + name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("sha")
    actions = parser.add_subparsers(dest="action", required=True)
    stage = actions.add_parser("stage")
    stage.add_argument("dist", type=Path)
    stage.add_argument("manifest", type=Path)
    actions.add_parser("select")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.sha):
        parser.error("SHA must be a full Git commit ID")
    root = args.root.resolve()
    releases = root / "releases"
    releases.mkdir(parents=True, exist_ok=True)
    if releases.is_symlink():
        raise ValueError("Release directory must not be a symlink")
    release = releases / args.sha
    with (root / ".release.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == "stage":
            if release.exists() or release.is_symlink():
                raise ValueError("Release identifier is already staged")
            verify(args.dist, args.manifest)
            with tempfile.TemporaryDirectory(prefix=".stage-", dir=releases) as temporary:
                prepared = Path(temporary) / "release"
                prepared.mkdir()
                shutil.copytree(args.dist, prepared / "dist")
                shutil.copyfile(args.manifest, prepared / "dist.sha256")
                verify(prepared / "dist", prepared / "dist.sha256")
                for path in prepared.rglob("*"):
                    path.chmod(0o755 if path.is_dir() else 0o444)
                prepared.rename(release)
            print("Staged", args.sha)
        else:
            if release.is_symlink():
                raise ValueError("Release must not be a symlink")
            verify(release / "dist", release / "dist.sha256")
            current = root / "current"
            if current.exists() and not current.is_symlink():
                raise ValueError("Current release pointer must be a symlink")
            previous = os.readlink(current) if current.is_symlink() else None
            with tempfile.TemporaryDirectory(prefix=".select-", dir=root) as temporary:
                pointer = Path(temporary) / "current"
                pointer.symlink_to(Path("releases") / args.sha)
                os.replace(pointer, current)
            print("Selected", args.sha, "Previous", previous or "none")


if __name__ == "__main__":
    main()
