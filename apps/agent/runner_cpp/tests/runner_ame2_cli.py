"""Dry-run START+DOWN with the AME-2 model on synthetic flat ground: AME-2 policy at 50 Hz, no LowCmd."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def check(executable, bundle, ame2):
    if not (Path(ame2) / "ame2-m20000.onnx").exists():
        print(f"SKIP: no AME-2 model in {ame2}")
        sys.exit(77)
    with tempfile.TemporaryDirectory(prefix="foothold-ame2-") as tmp:
        result = subprocess.run([executable, "--folder", bundle, "--benchmark", "--ame2", ame2, "--ame2-benchmark",
                                 "--seconds", "8", "--cpu-range", "0-1023", "--status", "2", "--trace-dir", tmp],
                                capture_output=True, text=True, check=True, timeout=30)
        messages = [json.loads(line) for line in result.stdout.splitlines()]
        statuses = [m for m in messages if "status" in m]
        if not statuses or any(s["lowcmd_writes"] != 0 or s["sent"] != 0 for s in statuses):
            raise ValueError(f"dry-run wrote LowCmd: {statuses}")
        final = statuses[-1]
        if final["status"] != "high" or final["trace_drops"] != 0:
            raise ValueError(f"invalid completion: {final}")
        if final["dt_n"] < 150 or not 15 <= final["policy_period_p99_ms"] <= 30:
            raise ValueError(f"invalid AME-2 cadence: {final}")
        records = [json.loads(line) for trace in Path(tmp).glob("*.jsonl") for line in trace.read_text().splitlines()]
        starts = [row for row in records if row.get("event") == "POLICY_START"]
        if [row.get("mode") for row in starts] != ["ame2"]:
            raise ValueError(f"not an AME-2 session: {starts}")
        samples = [row for row in records if row.get("phase") == "policy"]
        if len(samples) < 150 or any(len(row["target"]) != 12 for row in samples):
            raise ValueError("incomplete AME-2 policy trace")
        print(f"ame2 dry-run: policy steps {final['dt_n']} p99 {final['policy_period_p99_ms']} ms, lowcmd_writes 0")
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
