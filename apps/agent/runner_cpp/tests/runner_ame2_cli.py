"""Dry-run START+DOWN with the AME-2 model on synthetic flat ground: AME-2 policy at 50 Hz, no LowCmd.
Then the same through --ame2-socket with pose / frame datagrams in the ame2_bridge.py layout."""
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

HEADER = struct.Struct("<IIqffff")
POSE_MAGIC, FRAME_MAGIC = 0x53503241, 0x52463241
FLAT = struct.pack("<3168f", *([-0.27] * 3168))   # flat ground 0.27 m below the base


def feed(path, stop):
    """ame2_bridge.py packets: a pose every 5 ms, a frame every 100 ms (CLOCK_MONOTONIC stamps)."""
    sender = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    next_frame = 0
    while not stop.is_set():
        now = time.monotonic_ns()
        try:
            sender.sendto(HEADER.pack(POSE_MAGIC, 0, now, 0., 0., .27, 0.), path)
            if now >= next_frame:
                sender.sendto(HEADER.pack(FRAME_MAGIC, 0, now, 0., 0., .27, 0.) + FLAT, path)
                next_frame = now + 100_000_000
        except (FileNotFoundError, ConnectionRefusedError, BlockingIOError):
            pass
        time.sleep(.005)
    sender.close()


def run_checked(command, tmp):
    result = subprocess.run(command, capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise ValueError(f"runner failed: {result.stderr[-2000:]}")
    messages = [json.loads(line) for line in result.stdout.splitlines()]
    statuses = [m for m in messages if "status" in m]
    if not statuses or any(s["lowcmd_writes"] != 0 or s["sent"] != 0 for s in statuses):
        raise ValueError(f"dry-run wrote LowCmd: {statuses}")
    final = statuses[-1]
    if final["status"] != "high" or final["trace_drops"] != 0:
        raise ValueError(f"invalid completion: {final}")
    if final["dt_n"] < 150 or not 15 <= final["policy_period_p99_ms"] <= 30:
        raise ValueError(f"invalid AME-2 cadence: {final}")
    if len(final.get("ame2_clip_count", [])) != 12 or len(final.get("ame2_clip_1s", [])) != 12:
        raise ValueError(f"no AME-2 clip count in the status line: {final}")
    records = [json.loads(line) for trace in Path(tmp).glob("*.jsonl") for line in trace.read_text().splitlines()]
    starts = [row for row in records if row.get("event") == "POLICY_START"]
    if [row.get("mode") for row in starts] != ["ame2"]:
        raise ValueError(f"not an AME-2 session: {starts}")
    samples = [row for row in records if row.get("phase") == "policy"]
    if len(samples) < 150 or any(len(row["target"]) != 12 for row in samples):
        raise ValueError("incomplete AME-2 policy trace")
    return final


def check(executable, bundle, ame2):
    if not (Path(ame2) / "ame2-m20000.onnx").exists():
        print(f"SKIP: no AME-2 model in {ame2}")
        sys.exit(77)
    with tempfile.TemporaryDirectory(prefix="foothold-ame2-") as tmp:
        final = run_checked([executable, "--folder", bundle, "--benchmark", "--ame2", ame2, "--ame2-benchmark",
                             "--seconds", "8", "--cpu-range", "0-1023", "--status", "2", "--trace-dir", tmp], tmp)
        print(f"ame2 dry-run: policy steps {final['dt_n']} p99 {final['policy_period_p99_ms']} ms, lowcmd_writes 0, "
              f"clip total {sum(final['ame2_clip_count'])}")
    # The bridge path: Ame2Receiver on a private socket, fed in the ame2_bridge.py layout.
    with tempfile.TemporaryDirectory(prefix="foothold-ame2-sock-") as tmp:
        private = Path(tmp) / "sock"
        private.mkdir(mode=0o700)
        os.chmod(private, 0o700)
        path = str(private / "ame2.sock")
        stop = threading.Event()
        sender = threading.Thread(target=feed, args=(path, stop))
        sender.start()
        try:
            final = run_checked([executable, "--folder", bundle, "--benchmark", "--ame2", ame2, "--ame2-benchmark",
                                 "--ame2-socket", path, "--seconds", "8", "--cpu-range", "0-1023", "--status", "2",
                                 "--trace-dir", tmp], tmp)
        finally:
            stop.set()
            sender.join()
        print(f"ame2 socket dry-run: policy steps {final['dt_n']} p99 {final['policy_period_p99_ms']} ms, lowcmd_writes 0")
        refused = subprocess.run([executable, "--folder", bundle, "--benchmark", "--ame2-socket", path, "--seconds", "1",
                                  "--cpu-range", "0-1023"], capture_output=True, text=True, timeout=10)
        if refused.returncode == 0 or "--ame2-socket requires --ame2" not in refused.stderr:
            raise ValueError("--ame2-socket without --ame2 was accepted")
    with tempfile.TemporaryDirectory(prefix="foothold-ame2-") as tmp:
        corrupt = Path(tmp) / "bad"
        corrupt.mkdir()
        (corrupt / "ame2-m20000.onnx").write_bytes(b"not the model")
        (corrupt / "ame2-m20000_mapper.onnx").write_bytes(b"not the model")
        rejected = subprocess.run([executable, "--folder", bundle, "--benchmark", "--ame2", str(corrupt), "--seconds", "1",
                                   "--cpu-range", "0-1023"], capture_output=True, text=True, timeout=10)
        if rejected.returncode == 0 or "AME-2 model SHA-256 differs" not in rejected.stderr:
            raise ValueError("corrupt AME-2 model was accepted")


if __name__ == "__main__":
    check(*sys.argv[1:])
