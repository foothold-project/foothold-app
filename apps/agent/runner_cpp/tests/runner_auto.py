"""Dry-run --mode auto: policy starts in map_off, switches to map_on after the 3 s fill, status carries the map fields."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def check(executable, bundle):
    with tempfile.TemporaryDirectory(prefix="foothold-auto-") as tmp:
        hold = Path(tmp) / "hold"
        run = lambda link, *extra: subprocess.run(
            [executable, "--folder", bundle, "--benchmark", "--mode", "auto", "--assume-depth-link", link,
             "--map-hold-file", str(hold), "--seconds", "9", "--cpu-range", "0-1023", "--status", "2",
             "--trace-dir", str(Path(tmp) / link), "--stop-mode", "sit", *extra],
            capture_output=True, text=True, check=True, timeout=30)
        for link, wanted in (("usb3", ["on"]), ("usb2", ["on"]), ("none", [])):
            result = run(link)
            status = [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{"status"')]
            if not status or status[-1]["lowcmd_writes"] != 0 or status[-1]["depth_link"] != link:
                raise ValueError(f"{link}: invalid status {status[-1:]}")
            if any(s["policy_map"] not in ("on", "off") or s["map_hold"] for s in status):
                raise ValueError(f"{link}: invalid map fields")
            rows = [json.loads(line) for path in (Path(tmp) / link).glob("*.jsonl") for line in path.read_text().splitlines()]
            starts = [r for r in rows if r.get("event") == "POLICY_START"]
            switches = [r["map"] for r in rows if r.get("event") == "MAP_SWITCH"]
            if [r.get("mode") for r in starts] != ["auto"] or switches != wanted:
                raise ValueError(f"{link}: start {starts} switches {switches}, wanted {wanted}")
        hold.touch()
        result = run("usb3")
        rows = [json.loads(line) for path in (Path(tmp) / "usb3").glob("*.jsonl") for line in path.read_text().splitlines()]
        last = [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{"status"')][-1]
        if not last["map_hold"] or len([r for r in rows if r.get("event") == "MAP_SWITCH"]) != 1:
            raise ValueError("narrow hold must keep map_off (only the earlier run switched)")
    print("auto map dry-run: usb3 and usb2 on after fill, no link stays off, hold blocks")


if __name__ == "__main__":
    check(*sys.argv[1:])
