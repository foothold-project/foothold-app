"""Capture and compare the fixed AME-2 vectors on two ORT CPU installations."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
from time import perf_counter_ns

import numpy as np


MODELS = {
    "ame2-m20000.onnx": "9349fd6c7af1afbf430f9a0a89678432b5dd6497ac2d5178868d3eb2b904fdb0",
    "ame2-m20000_mapper.onnx": "8d726de016460f5c4911204116ff4828105c84e80e2bb4d8d71f58f0bb3274d8",
}
TAGS = ("flat_standin_rough4", "stairs")
VERSIONS = ("1.18.1", "1.23.2")
REJECT = np.float32(np.log(15.0))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def compare_values(actual, expected):
    if any(a.shape != b.shape for a, b in zip(actual, expected)):
        raise ValueError("output shapes differ")
    if any(not np.isfinite(a).all() for a in (*actual, *expected)):
        raise ValueError("nonfinite output")
    diffs = [float(np.max(np.abs(a.astype(np.float64) - b))) for a, b in zip(actual, expected)]
    flips = int(np.count_nonzero((actual[2] >= REJECT) != (expected[2] >= REJECT)))
    return dict(action=diffs[0], elevation_mm=diffs[1] * 1000, logvar=diffs[2], rejection_flips=flips)


def vector_pass(row):
    return row["action"] <= 1e-4 and row["elevation_mm"] <= 1 and row["rejection_flips"] == 0


def timings(policy, mapper, runs, count):
    elapsed = np.empty((count, 3))
    for i in range(-20, count):
        policy_feed, mapper_feed = runs[i % len(runs)]
        start = perf_counter_ns()
        mapper.run(["elevation", "logvar"], mapper_feed)
        middle = perf_counter_ns()
        policy.run(["actions", "attn_out", "global_feat"], policy_feed)
        end = perf_counter_ns()
        if i >= 0:
            elapsed[i] = (end - middle, middle - start, end - start)
    return {
        name: dict(p50_ms=float(np.percentile(v, 50)), p99_ms=float(np.percentile(v, 99)),
                   max_ms=float(v.max()))
        for name, v in zip(("policy", "mapper", "combined"), elapsed.T / 1e6)
    }


def capture(args):
    import onnxruntime as ort

    if ort.__version__ != args.runtime:
        raise ValueError(f"expected ORT {args.runtime}, loaded {ort.__version__}")
    reference = json.loads((args.vectors / "result.json").read_text())
    expected = {**reference["files"], **MODELS}
    if any(sha(args.vectors / name) != digest for name, digest in expected.items()):
        raise ValueError("fixed model or vector SHA-256 changed")
    so = ort.SessionOptions()
    so.intra_op_num_threads, so.inter_op_num_threads = 2, 1
    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    paths = [str(args.vectors / name) for name in MODELS]
    policy, mapper = [ort.InferenceSession(p, so, providers=["CPUExecutionProvider"]) for p in paths]
    arrays, rows, timing_inputs = {}, {}, []
    for tag in TAGS:
        with np.load(args.vectors / f"policy_{tag}.npz") as p, np.load(args.vectors / f"mapper_{tag}.npz") as m:
            feeds_p = [dict(zip(("neural_map", "prop_hist", "cmds"), (a[None] for a in step)))
                       for step in zip(p["neural_map"], p["prop_hist"], p["cmds"])]
            feeds_m = [{"grid": grid[None, None]} for grid in m["grid"]]
            actions = np.concatenate([policy.run(["actions"], feed)[0] for feed in feeds_p])
            elevation, logvar = (np.concatenate(v)[:, 0] for v in zip(
                *(mapper.run(["elevation", "logvar"], feed) for feed in feeds_m)))
            actual = (actions, elevation, logvar)
            rows[tag] = compare_values(actual, (p["actions"], m["elevation"], m["logvar"]))
            arrays.update({f"{tag}_{key}": value for key, value in zip(("action", "elevation", "logvar"), actual)})
            timing_inputs.extend(zip(feeds_p[::5], feeds_m, strict=True))
    result = dict(runtime=ort.__version__, machine=platform.machine(), numpy=np.__version__,
                  affinity=sorted(os.sched_getaffinity(0)), iterations=args.iterations,
                  files=expected, vectors=rows, latency=timings(policy, mapper, timing_inputs, args.iterations))
    args.output.mkdir()
    (args.output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    np.savez(args.output / "outputs.npz", **arrays)
    print(json.dumps(result, indent=2))
    latency = result["latency"]
    ok = (all(map(vector_pass, rows.values())) and latency["policy"]["p99_ms"] < 20
          and latency["mapper"]["p99_ms"] < 100 and latency["combined"]["p99_ms"] < 20)
    print("AME2_CAPTURE_PASS" if ok else "AME2_CAPTURE_FAIL")
    return 0 if ok else 3


def compare(args):
    base, candidate = [json.loads((d / "result.json").read_text()) for d in (args.base, args.candidate)]
    if (base["runtime"], candidate["runtime"]) != VERSIONS:
        raise ValueError(f"expected captures in order {VERSIONS}")
    for key in ("machine", "numpy", "affinity", "iterations", "files"):
        if base[key] != candidate[key]:
            raise ValueError(f"capture conditions differ: {key}")
    result = {}
    with np.load(args.base / "outputs.npz") as b, np.load(args.candidate / "outputs.npz") as c:
        for tag in TAGS:
            keys = [f"{tag}_{key}" for key in ("action", "elevation", "logvar")]
            result[tag] = compare_values([c[k] for k in keys], [b[k] for k in keys])
    delta = {
        name: {metric: candidate["latency"][name][metric] - value
               for metric, value in base["latency"][name].items()}
        for name in base["latency"]
    }
    print(json.dumps(dict(cross_version=result, latency_delta_ms=delta), indent=2))
    ok = all(map(vector_pass, result.values()))
    print("AME2_COMPARE_PASS" if ok else "AME2_COMPARE_FAIL")
    return 0 if ok else 3


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    run = sub.add_parser("capture")
    run.add_argument("vectors", type=Path)
    run.add_argument("output", type=Path)
    run.add_argument("--runtime", choices=VERSIONS, required=True)
    run.add_argument("--iterations", type=int, default=1000)
    diff = sub.add_parser("compare")
    diff.add_argument("base", type=Path)
    diff.add_argument("candidate", type=Path)
    args = parser.parse_args()
    if args.mode == "capture" and args.iterations < 1:
        parser.error("--iterations must be positive")
    return capture(args) if args.mode == "capture" else compare(args)


if __name__ == "__main__":
    raise SystemExit(main())
