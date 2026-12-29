<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/foothold-project/foothold-brand/main/assets/logo/v1/foothold-lockup-primary-dark.svg">
    <img src="https://raw.githubusercontent.com/foothold-project/foothold-brand/main/assets/logo/v1/foothold-lockup-primary-light.svg" width="300" alt="FOOTHOLD">
  </picture>
</p>

<h2 align="center">FOOTHOLD App · a control platform for assigning missions to quadruped robots and watching them run</h2>

<p align="center">Web fleet console, control server and Jetson on-robot agent for the FOOTHOLD Go2 project. One app drives the real Go2 X and simulated robots with the same policy files.</p>

<p align="center"><a href="README.md">한국어</a> · <b>English</b></p>

<p align="center">
  <b>Hiring demo</b> (no account needed · simulated robots) ·
  <a href="https://demo.foothold-project.dev"><b>Try it</b></a> ·
  <a href="https://foothold-project.vercel.app/hiring-demo#/video"><b>Watch the recordings</b></a> (Korean)
</p>

<p align="center">
  <a href="https://app.foothold-project.dev"><img src="https://img.shields.io/badge/operations%20app-login%20required-4a5566" alt="Operations app (login required)"></a>
  <a href="https://foothold-project.vercel.app/assets/final-deck-1210/deck.html"><img src="https://img.shields.io/badge/final%20deck-2026--12--10-161c26" alt="Final deck"></a>
  <a href="https://foothold-project.vercel.app"><img src="https://img.shields.io/badge/research%20log-foothold--project.vercel.app-161c26" alt="Research log"></a>
  <img src="https://img.shields.io/badge/release-demo--1210-4a5566" alt="Release">
</p>

<p align="center">
  <a href="#what-the-screens-do">Screens</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#how-the-real-robot-and-the-simulation-connect">Real and sim</a> ·
  <a href="#key-decisions">Key decisions</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="#not-finished">Not finished</a>
</p>

<p align="center">
  <img src="docs/media/control-drive.gif" width="760" alt="Fleet view showing 16 robots at once; picking one opens the robot view and then the drive view">
</p>
<p align="center"><sub>Fleet control: one screen for many robots; double-click a robot to open its robot view and drive view (from the 2026-12-10 demo).</sub></p>

&nbsp;

The web control app, the control server and the Jetson agent inside the robot live in one repository. The same screens handle the real Go2 X and simulated robots, and both walk on policy files trained in [foothold-lab](https://github.com/foothold-project/foothold-lab) and packaged by [foothold-go2](https://github.com/foothold-project/foothold-go2). At the final presentation on 2026-12-10 this app drove the real Go2 X on stage, Before that, from 12/03 06:21 to 12/08 09:52 (about 120 hours of wall-clock time), 16 simulated robots took 2,237 missions from this server's schedule and completed 1,525. The server restarted during that time, so it was not one unbroken run.

| | |
|---|---|
| Program | AI Academy cohort 7, demonstration team 02, FOOTHOLD. Excellence Award (President of NIPA) at the final presentation on 2026-12-10 |
| Timeline | 2026-08-07 repository start · 08-20 kickoff · 09-30 MVP review · 12-01 deliverables · 12-10 final presentation |
| Hiring demo | [demo.foothold-project.dev](https://demo.foothold-project.dev) (no account needed · simulated robots) · [recordings](https://foothold-project.vercel.app/hiring-demo#/video) (Korean) |
| Operations app | [app.foothold-project.dev](https://app.foothold-project.dev) (login required) |
| Presentation | [Final deck (12/10)](https://foothold-project.vercel.app/assets/final-deck-1210/deck.html) · [overview page](https://foothold-project.vercel.app/deliverable-final-presentation.html) (Korean) |
| Demo build | Tags `demo-1210-agent` · `demo-1210-server` · `demo-1210-web` ([below](#demo-build-tags)) |

## What the screens do

<table>
  <tr>
    <td width="25%" valign="top"><img src="docs/media/screens/app-1-control.gif" alt="Fleet view"><br><b>Fleet</b><br><sub>Position, state and alerts for every robot on one screen</sub></td>
    <td width="25%" valign="top"><img src="docs/media/screens/app-2-robot.gif" alt="Robot view"><br><b>Robot</b><br><sub>What the robot sees and how its joints actually move, in 3D</sub></td>
    <td width="25%" valign="top"><img src="docs/media/screens/app-3-mission3d.gif" alt="Mission steps in 3D"><br><b>Missions</b><br><sub>Patrol and inspection missions built as steps on the map, checked in 3D</sub></td>
    <td width="25%" valign="top"><img src="docs/media/screens/app-4-day24.gif" alt="24-hour schedule"><br><b>24-hour schedule</b><br><sub>A day's work split across robots</sub></td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/media/screens/app-5-rehearsal.gif" alt="Rehearsal run"><br><b>Rehearsal</b><br><sub>Run the day ahead of time on simulated robots with the same policy</sub></td>
    <td valign="top"><img src="docs/media/screens/app-6-report.gif" alt="Report comparison"><br><b>Report</b><br><sub>Points out where the real run differed from the rehearsal</sub></td>
    <td valign="top"><img src="docs/media/screens/app-7-record.gif" alt="Record playback"><br><b>Records</b><br><sub>Replay a fall from video and 3D joint logs</sub></td>
    <td valign="top"><img src="docs/media/screens/app-8-scan.gif" alt="Map scan"><br><b>Map scan</b><br><sub>Site drawings and robot-measured maps in one place</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/media/mission-report.gif" width="760" alt="Adding missions to the schedule, running the next day in simulation first and receiving a rehearsal report">
</p>
<p align="center"><sub>Missions and rehearsal: scheduled work runs in simulation first and comes back as a rehearsal report. Screen text is Korean.</sub></p>

## Architecture

<p align="center">
  <img src="docs/media/app-arch.en.png" width="840" alt="The web app sends commands through the control server (port 8830) to the Jetson agent; the agent's ONNX runner sends LowCmd to the 12 joints of the Go2 X. The control server also runs MuJoCo simulated robots on the same policy files">
</p>

| Part | Folder | What it does | Built with |
|---|---|---|---|
| Web app | `apps/web` | Fleet · drive · missions · rehearsal · reports · records · maps · voice | React 18 · TypeScript · Vite 5 · three.js · onnxruntime-web (browser sim) |
| Control server | `apps/server` | Accounts · robots · real-time WS · missions · records · speech-to-text | Python 3.12 · FastAPI · SQLAlchemy · Alembic · PostgreSQL 16 |
| Sim robots | `apps/simmgr` · `apps/simagent` | Launch server-side sim robots and attach them with the same protocol as the agent | MuJoCo (wasm) · Node 22 |
| Jetson agent | `apps/agent` | Mode manager · safety core · drive lease · wake word · depth · recording | Python · ROS-free server link (websockets) · sherpa-onnx SenseVoice · faster-whisper |
| Low-level runner | `apps/agent/runner_cpp` | Runs the policy ONNX at 50 Hz and sends LowCmd to the Go2 | C++ · onnxruntime · Unitree SDK2 |
| Phone app | `mobile` | The same web app wrapped for Android and iOS | Capacitor 8 |

| Mode | What walks the robot | Policy |
|---|---|---|
| Classic | Unitree stock controller | none |
| Sports | Unitree stock controller (fast gait) | none |
| START | Our RL policy · follows velocity commands | START m20900 (Gamp3s2 m250 raw · 20,900 cumulative PPO iterations) · map on and map off. Walking verified on the real Go2 X |
| AME-2 | Our RL policy · sees the terrain and climbs over it | teacher m30001 is simulation-only and drives the server sim robots (the browser sim uses the earlier m14999). The student m20000 distilled from it and the mapper were installed on the real Jetson with depth processing running (12/03). The switch from START to AME-2 and a real walking test were not done. AME-2 was switched off for the 12/09 demo |

## How the real robot and the simulation connect

<p align="center">
  <img src="docs/media/app-policy-path.en.png" width="840" alt="A training checkpoint becomes an ONNX bundle (contract.json · SHA256SUMS · test vectors), and the browser sim, the server sim robots and the Jetson runner all read that one bundle as the same file">
</p>

- **One path for commands.** Web buttons, joystick, voice and missions all go through the control server into the agent's mode manager. Real and simulated agents attach to the server with the same protocol (`fh-agent/2`), so the drive and mission screens do not care which one they are talking to.
- **One bundle for policies.** Policies come in only as foothold-go2 ONNX bundles (`contract.json` · `SHA256SUMS` · test vectors). The sha256 of the two START release ONNX files (map_on `b1437db3f03f…` · map_off `d2b1c4ed775d…`) is pinned in the Jetson runner (`runner_cpp/src/ort_policy.cpp`) and in the agent (`foothold_agent/policy/start.py`); any other file is refused.
- **Gait inference stays on the robot.** The server and web exchange only commands and state; the real policy runs only on the Jetson. Rehearsals run on simulated robots that use the same policy files.

## Key decisions

### 1. One command owner, STOP always first

- Problem: the app, a joystick, voice and missions could all command the same robot at once.
- Decision: every command, wherever it comes from, goes to the agent's single mode manager, and only one device holds the drive lease. STOP is handled before anything else.
- Result: every input takes the same path, and different inputs never fight over one robot.
- Meaning: more input paths do not mean more places where safety is decided.

### 2. Keep going through short dropouts instead of locking

- Problem: on the real robot a body-state message once arrived 231 ms late, and the agent revoked the drive lease and locked. The operator had to take control again from scratch.
- Decision: when a signal is briefly late or lost, only the output at that moment is withdrawn; the lease and approvals stay. When confirmation returns, driving resumes without a human step (decided 12/09). Evidence of a different robot, expired approvals and server revocation still revoke as before.
- Result: short dropouts no longer turn into a stopped session. Stopping the robot is the operator's call, through STOP.
- Meaning: a person decides when to stop; the agent resumes when the signal returns. Lock rules by cause are in [docs/LOCK-CAUSES.md](docs/LOCK-CAUSES.md) (Korean).

### 3. Fast SenseVoice for speech, Whisper as fallback

- Problem: the robot had to wake on "hey FOOTHOLD" and understand short commands like "stand up" within a second (requirement of 12/06). Transcription runs on the Jetson CPU inside the robot.
- Decision: transcribe with sherpa-onnx SenseVoice (int8) and fall back to faster-whisper small where it cannot run. The ways SenseVoice misspells "풋홀드" (FOOTHOLD) were collected from recordings and added as wake-word aliases.
- Result: after adding the aliases, 0 false wakes over 13 non-wake phrases (test on 12/07).
- Meaning: the model misspells an out-of-vocabulary word the same few ways each time, so recording those spellings is enough to fix it.

### 4. The same policy file in the browser, the server sim and the Jetson

- Problem: if the simulated robots and the real one walk on different policy builds, a rehearsal says nothing about the real run.
- Decision: policies come in only as ONNX bundles, and the real-robot side pins the sha256 in code.
- Result: on 11/29 the 20-step test vectors of the START release were replayed through the app runner (Node · onnxruntime-web 1.31.1 WASM) with zero difference in the reassembled inputs ([docs/POLICY-PROVENANCE.md](docs/POLICY-PROVENANCE.md), Korean), and the same day the Jetson was confirmed to load both ONNX files by sha. The browser and Worker builds were not compared at that time.
- Meaning: the gait seen in the app and the gait on the robot come from the same file.

## Run it

The commands below were re-run from a fresh clone of main on 2026-12-21 while writing this page (Ubuntu 24.04 · Node 24.22.2 · Python 3.12). Results are listed under each command.

### Web app

```bash
git clone https://github.com/foothold-project/foothold-app
cd foothold-app/apps/web
npm ci
npm test          # vitest
npm run build
npm run dev       # http://127.0.0.1:5180 · /api is proxied to the control server at 127.0.0.1:8810 (override with FH_API)
```

Result: `npm ci` 2.4 s · build passed in 41 s · dev server up within 1 s. `npm test`: 5,917 of 5,935 tests in 473 files passed, 12 skipped, 5 ~ 6 failed, 82 s. The five consistent failures (English dictionary keys · hard-coded colors on the light theme · 3D map batches · two mission-list tests) are test expectations that no longer match the screen code on main, which merges the two demo branches (agent and public web); the sixth (map creation) failed in one of two runs. No code was changed for this page.

### Control server

Requires Python 3.12 and PostgreSQL 16. Database roles and environment variables follow [apps/server/README.md](apps/server/README.md) (Korean).

```bash
python3 -m venv apps/server/.venv && . apps/server/.venv/bin/activate
pip install -r apps/server/requirements-test.txt
uvicorn apps.server.fh_server.main:app --host 127.0.0.1 --port 8810 --ws-max-size 4096 --workers 1
```

The default port in the repository is 8810; the demo build ran the same server on 8830. Deployment (Caddy · systemd) is described in [deploy/README.md](deploy/README.md). Result: install took 9.8 s. Starting the server needs PostgreSQL and the database roles, so it was not started for this page.

### Agent tests

Agent tests also import server modules plus numpy, Pillow and OpenCV, so install the agent on top of the server test dependencies.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r apps/server/requirements-test.txt
pip install -e './apps/agent[test,link,setup,slam]' pillow opencv-python-headless
python -m pytest apps/agent -q
```

Result: 7,619 passed · 33 failed · 21 errors · 55 skipped, 11 min 13 s. The 21 errors are voice tests that cannot import `sherpa_onnx` (they also need `pip install -e './apps/agent[voice]'` and sherpa-onnx). Most of the 33 failures are expectations in the lock-cause and install-pairing tests (`test_lock_causes.py` 7 · `test_setup_pairing.py` 6 · `test_setup_identity_transient.py` 5 and others); they look like the demo build, which changed the lock rules on 12/09, drifting from its tests. The cause was not confirmed for this page.

### Sim agent tests

```bash
cd apps/simagent && npm test
```

Result: 69 of 155 passed, 0 failed, 86 skipped, 32 s. The skipped tests need the MuJoCo wasm, policy and Go2 asset folder (`FH_SIM_SRC`), which lives outside the repository.

### Real-robot setup (not re-done for this page)

Jetson install steps are in [apps/agent/installer/INSTALL-KO.md](apps/agent/installer/INSTALL-KO.md) and the bundle is described in [JETSON-README.md](apps/agent/installer/JETSON-README.md) (Korean). After install the agent attaches to the server, or waits for a registration QR code on the front camera if it is not registered yet. The low-level policy runner is described in [apps/agent/POLICY-RUNTIME.md](apps/agent/POLICY-RUNTIME.md). The safety gate before sending commands to the real robot is section 5a of [foothold-go2 AGENTS.md](https://github.com/foothold-project/foothold-go2/blob/main/AGENTS.md).

### Demo build tags

The builds that ran at the 2026-12-10 final presentation. All three are ancestors of main: main is the `release/demo-1210` branch plus documentation.

| Tag | Commit | What |
|---|---|---|
| `demo-1210-agent` | `80327b23d` | Agent installed on the Jetson for the demo |
| `demo-1210-server` | `645d474aa` | Control server at the demo |
| `demo-1210-web` | `a3e4b4fa5` | Public web app at the demo |

### Default paths in the code

Default paths from the development PC remain in the code (`<work folder>` below is that PC's home folder). Elsewhere, override them with environment variables or arguments.

| Default in code | Override | What |
|---|---|---|
| `<work folder>/data/models/faster-whisper-small` | `FH_VOICE_MODEL` (server) · `FOOTHOLD_VOICE_WAKE_MODEL` (agent) | Whisper small speech model |
| `<work folder>/data/models/sherpa/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17` | `FOOTHOLD_VOICE_SENSE_MODEL` | SenseVoice speech model |
| `<work folder>/data/foothold/hipan-e5750-onnx` | `FH_HIPAN_MODEL` | HiPAN navigation policy (sim) |
| `<work folder>/data/foothold/owner-0124/renders-2330/web` | `FH_MAP_RENDERS` | Rendered images for the map tab |
| `<work folder>/data/foothold/sim_worlds/...` | `--out` argument · `FH_SIM_MAPS_DIR` | Sim terrains outside the repository |
| `<work folder>/data/foothold-sim-assets` | `deploy/build_app_installers.py --sim-assets` | Sim assets bundled into installers |
| `<work folder>/data/foothold/app_freeze_F_1126/start-F-Gamp3s2-m250-app` | `FH_START_F_SRC` (tests) · `FH_SIM_POLICY_DIR` (sim) | START policy bundle |
| `~/foothold-policy/ame2/ame2-student.onnx` | `FH_AME2_MODEL` | AME-2 policy (sim) |

Other `<work folder>/...` paths are test-data locations or evidence notes in comments and are not used at run time. Tests skip when their data is missing.

## Not finished

| Not finished | Next |
|---|---|
| The mode switch from START to AME-2 and a real AME-2 walking test. Student and mapper went onto the Jetson on 12/03, but the AME-2 bridge kept 60 % of the Jetson's cores busy, so AME-2 was switched off for the 12/09 demo | Wire the switch in the mode manager, share cores with START, then start with a suspended-robot test |
| Comparing the START release test vectors in the browser and in a Worker (only the Node WASM build was run on 11/29) | Add the browser comparison to the tests |
| Five web tests and 33 agent tests fail on main (cause not confirmed; they look out of step with the demo build) | Confirm the cause, then align test expectations with demo-build behavior |
| HiPAN goal navigation has only run on simulated robots; no real-robot test on record | Test HiPAN goal navigation on the real robot |

## Repositories · team · deliverables

| Repository | Purpose |
|---|---|
| [foothold-go2](https://github.com/foothold-project/foothold-go2) | Real-robot transfer contract and policy bundles (start here) |
| [foothold-lab](https://github.com/foothold-project/foothold-lab) | Training · experiments · research records |
| **foothold-app** (here) | Control web app · control server · Jetson agent |
| [foothold-site](https://github.com/foothold-project/foothold-site) | Public research log site |

| Name | Position | Role |
|---|---|---|
| Oh Heungjae (오흥재), team lead | Physical AI Robotics Lead | Team lead · START gait policy training · real Go2 X integration · control app (web, server, robot connection) reimplementation and integration |
| Lim Seokheon (임석헌) | Robot Learning Engineer | AME-2 port to the quadruped · rough-terrain policy training |
| Oh Hyeonmin (오현민) | Robot Operations Engineer | Robot control · connectivity · app and simulation integration |
| Lee Minwoo (이민우) | Autonomous Navigation Engineer | LiDAR-based autonomy (Point-LIO · SLAM · Nav2 · A*) |

Roles follow the [team document](https://github.com/foothold-project/foothold-lab/blob/main/deliverables/final/team-roles.md) (Korean); the control app reimplementation and integration are in this repository's commit history.

- Final presentation (12/10): [deck](https://foothold-project.vercel.app/assets/final-deck-1210/deck.html) · [overview page](https://foothold-project.vercel.app/deliverable-final-presentation.html) · [final report (RL experiment report, PDF)](https://foothold-project.vercel.app/assets/deliverables/final-07-rl-experiment-report.pdf) · [all deliverables](https://foothold-project.vercel.app/deliverables.html) (Korean)
- App design documents: [docs/spec/](docs/spec/) (architecture · API · database · policy adapter, Korean)
- The previous README (development notes) is in the git history. Figure sources are in [docs/media/src/](docs/media/src/).

## Acknowledgments

- [Unitree Robotics](https://github.com/unitreerobotics): Go2 and SDK
- [MuJoCo](https://github.com/google-deepmind/mujoco) · [onnxruntime](https://github.com/microsoft/onnxruntime): simulation and policy inference
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (SenseVoice) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper): speech recognition
- The AI Academy cohort 7 staff and mentors
