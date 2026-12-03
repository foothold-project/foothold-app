"""Jetson Orin NX (MAXN, 8 cores) core table: which work may run where. One place for the code and the installer.

Sources: JETSON-CPU-MAP-1130 (app-lx 11/30), jetson-ame2-install report (12/03 Go2 X deployed ExecStart, step5b.log:
C++ executor control 4 · sensing 7 · I/O 0-1; Point-LIO · level_out 2 · 3; START depth bridge 6; realsense 5),
jetson-install-2000 REPORT (20:16 Cpus_allowed_list), wake-1203 REPORT (19:3x 5 s per-core sample: cpu0 73 % ·
cpu1 67 % · cpu4 6 % · cpu5 4 % · cpu6 11 % · cpu7 5 %), go2x-sense-1203 REPORT 1-3 and REVIEW-CODEX 1.

| work | cores | set by |
|---|---|---|
| agent (DDS reading · server link · stop path) | 0-1 | Jetson unit CPUAffinity (drop-in, outside this repo) |
| microphone thread (speech cutting, nice 10) | 1 | FOOTHOLD_VOICE_CPUS (Jetson env) |
| speech-to-text thread (nice 0) | 0-1 | voice/runner.py FOOTHOLD_VOICE_STT_CPUS · FOOTHOLD_VOICE_STT_NICE defaults |
| front camera conversion | 2-3 | media/camera_process.py |
| Point-LIO · level_out | 2-3 | Go2 X deployment record (repo drop-in sets no mask; unmeasured) |
| background (link-health · factory record · depth health · raw recording) | 0-3 | their pin_cpus / taskset |
| C++ executor control loop | 4 | runner_cpp/systemd/foothold-policy-cpp.service --control-cpus |
| C++ executor sensing | 5-7 (service default) · 7 (Go2 X deployed) | same service --sensing-cpus |
| C++ executor I/O | 0-3 (service default) · 0-1 (Go2 X deployed) | same service --io-cpus |
| Python executor process (policy.run) | 4-7 | policy/run.py |
| D435i ROS node (realsense2_camera) | 5 | installer/policy-runner/depth.sh `taskset -c 5` |
| START depth bridge | 6 | Go2 X deployment record (unit only on the Jetson) |

Speech-to-text holds a core for seconds per utterance. Every core in 4-7 belongs to real-time control or
sensing (control 4, sensing 5-7 in the service default, depth bridge 6, realsense 5), and 2-3 hold Point-LIO and
level_out. So it stays with the agent's own I/O cores 0-1: busy (73 % · 67 % at 19:3x) but not real-time, and it
may use either of the two at nice 0: +5 cut the app STOP maximum only by the run-to-run noise and delayed wake
replies by 1-2 s (go2x-sense-1203 REPORT-FIX sections 6 · 7), so FOOTHOLD_VOICE_STT_NICE stays the knob.
It had already shared core 1 with the microphone thread before 12/03 20:16.
"""

AGENT = frozenset({0, 1})
MIC = frozenset({1})
STT = frozenset({0, 1})
CAMERA = frozenset({2, 3})
POINT_LIO = frozenset({2, 3})
BACKGROUND = frozenset({0, 1, 2, 3})
CPP_CONTROL = frozenset({4})
CPP_SENSING = frozenset({5, 6, 7})          # foothold-policy-cpp.service default; Go2 X deployed {7}
CPP_IO = frozenset({0, 1, 2, 3})            # same default; Go2 X deployed {0, 1}
EXECUTOR = frozenset({4, 5, 6, 7})          # Python executor mask (policy/run.py)
DEPTH_CAMERA = frozenset({5})
DEPTH_BRIDGE = frozenset({6})

# Real-time control and sensing: speech-to-text must share none of these cores.
REALTIME = {'cpp_control': CPP_CONTROL, 'cpp_sensing': CPP_SENSING, 'python_executor': EXECUTOR,
            'depth_camera': DEPTH_CAMERA, 'depth_bridge': DEPTH_BRIDGE, 'point_lio': POINT_LIO}


def cpu_list(cores):
    """'6' or '0,1' for taskset / FOOTHOLD_* env values."""
    return ','.join(str(core) for core in sorted(cores))
