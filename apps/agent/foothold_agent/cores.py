"""Jetson Orin NX (MAXN, 8 cores) core table: which work may run where. One place for the code and the installer.

Sources: JETSON-CPU-MAP-1130 (app-lx 11/30), jetson-install-2000 REPORT (20:16 Cpus_allowed_list), 19:3x per-core
sample (cpu4 6 % · cpu5 4 % · cpu6 11 %), go2x-sense-1203 REPORT 1-3. Not yet measured with speech-to-text on 6.

| work | cores | set by |
|---|---|---|
| agent (DDS reading · server link · stop path) | 0-1 | Jetson unit CPUAffinity (drop-in, outside this repo) |
| microphone thread (speech cutting, nice 10) | 1 | FOOTHOLD_VOICE_CPUS (Jetson env) |
| front camera conversion | 2-3 | media/camera_process.py |
| background (link-health · factory record · depth health · raw recording) | 0-3 | their pin_cpus / taskset |
| executor process (policy.run) | 4-7 | policy/run.py; control loop on 4, sensing (depth.sock · ame2.sock) on 7 |
| D435i ROS node (realsense2_camera) | 5 | installer/policy-runner/depth.sh `taskset -c 5` |
| speech-to-text thread (nice 0) | 6 | voice/runner.py FOOTHOLD_VOICE_STT_CPUS default |
| Point-LIO · GLIM | unknown | not pinned here (unmeasured) |

Speech-to-text holds a whole core for seconds per utterance. On 5 it shared the D435i node, which `taskset -c 5`
cannot move away (go2x-sense-1203 REPORT 1-3). 6 has no pinned work: only executor threads not tied to 4 or 7
float there, and the scheduler can move those to 5 · 4 · 7 while speech runs.
"""

AGENT = frozenset({0, 1})
MIC = frozenset({1})
CAMERA = frozenset({2, 3})
BACKGROUND = frozenset({0, 1, 2, 3})
EXECUTOR = frozenset({4, 5, 6, 7})
EXECUTOR_CONTROL = frozenset({4})
EXECUTOR_SENSE = frozenset({7})
DEPTH_CAMERA = frozenset({5})
STT = frozenset({6})

# Work that is pinned to its cores and cannot move off them while speech-to-text runs.
PINNED = {'agent': AGENT, 'mic': MIC, 'camera': CAMERA, 'executor_control': EXECUTOR_CONTROL,
          'executor_sense': EXECUTOR_SENSE, 'depth_camera': DEPTH_CAMERA}


def cpu_list(cores):
    """'6' or '2,3' for taskset / FOOTHOLD_* env values."""
    return ','.join(str(core) for core in sorted(cores))
