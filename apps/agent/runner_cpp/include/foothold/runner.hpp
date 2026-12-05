#pragma once

#include "foothold/ame2.hpp"
#include "foothold/core.hpp"

#include <chrono>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace foothold {

using Tick = std::chrono::steady_clock::time_point;
enum class Phase { high, acquiring, folding, standing, policy, sitting, dog_sitting, moving, damping, returning, recovering };
// Factory moves replayed inside START (same keys as the factory remote).
enum class Move { dog_sit, dog_rise, stretch, shake_hands, love, greet };
enum class RobotMode { low, factory, unknown };
enum class Gait { none, free_walk, classic };
enum class Event {
    mode_low, stand_fold, stand_refused, policy_start, sit_down, damping, liveness_lost, depth_lost, robot_fall,
    robot_fall_recovery_stand, factory_handover, mode_high, mode_high_retry,
    mode_high_failed, mode_low_failed, factory_gait, exit_sit_down,
    inference_failed, ame2_unavailable, runner_ready, mode_rpc, dog_sit, dog_rise, factory_move, move_fall,
    app_key, app_drop, handover_refused, gait_cancelled, app_start_cancelled, map_switch, factory_gait_failed,
    firmware_took_over, mode_watch_failed, gait_change
};
const char* event_name(Event event);
const char* phase_name(Phase phase);

struct Battery {
    float soc, voltage, current;
    std::array<int, 2> bq_ntc, mcu_ntc;
};

// A goal point the app picked on the map (app_input.hpp goal packet): odometry frame, m and rad.
// No yaw: the heading is the bearing from the body to the goal when it arrives (scenario.js pathYaw).
struct AppGoal {
    double x = 0, y = 0;
    std::optional<double> yaw;
};

struct LowState {
    Tick stamp{};
    Quat orientation{1, 0, 0, 0};
    Vec3 gyro{};
    Joints q{}, dq{}, tau{}, temperature{};
    std::array<float, 4> foot{};
    Remote remote;
    std::optional<Battery> battery;
    // App velocity from the local channel (app_input.hpp). Used in place of the stick only
    // while the physical remote is neutral; expires like a deadman.
    std::optional<Wanted> app_want;
    // App STOP (app_input.hpp): app motion 0 until the app release. A deflected physical stick still drives
    // (팀장 11/30 23:15); with the remote neutral want is 0.
    bool app_stop = false;
    // An app STOP was accepted this tick, even if a release in the same batch already lifted app_stop.
    // It cancels an app-started stand-up (Codex e3daa4d7 P1).
    bool app_stop_pressed = false;
    // The app requested entering or re-standing in a policy on this tick.
    bool app_start = false;
    bool app_restand = false;
    // This tick's keys include one the app sent (app_input.hpp), not only the physical remote.
    bool app_key = false;
    // A goal accepted this tick (one tick only). Used during the AME-2 policy only.
    std::optional<AppGoal> app_goal;
};
struct Estimate {
    float raw_vx;
    Vec3 velocity;
};

struct Outputs {
    Joints action{};
    std::array<float, 128> h_prop{}, h_terr{};
    HeightMap recon{};
    std::optional<Estimate> estimate;
};

class Robot {
public:
    virtual ~Robot() = default;
    virtual RobotMode check_mode() = 0;
    virtual void release_mode() = 0;
    virtual bool select_mode() = 0;
    virtual void recovery_stand() = 0;
    // Sends the gait RPC only. A 0 reply does not mean the firmware walks that gait (gait_confirmed).
    virtual bool select_gait(Gait) = 0;
    // Newest SportModeState error_code (firmware 1.1.15: 2010 = Classic, 100 = free walk; mode and
    // gait_type stay 0). nullopt: none received recently, or not live.
    virtual std::optional<std::uint32_t> sport_error_code() { return std::nullopt; }
    // CheckMode name: empty while START holds low level, 'mcf' in the factory sport mode.
    // nullopt when the call fails or times out. A non-empty name means the firmware holds the body:
    // implementations stop LowCmd at once (double control guard, mai 11/30 23:45).
    virtual std::optional<std::string> mode_name() { return std::nullopt; }
    virtual void send(const Joints& q_sdk, float kp, float kd) = 0;
    // Position + velocity targets with a torque feed-forward (factory move replay).
    // hip_kp applies to the four hip joints (SDK indices 0, 3, 6, 9).
    virtual void send_ff(const Joints& q_sdk, const Joints& dq_sdk, const Joints& tau_sdk, float kp, float kd,
                         float hip_kp) {
        (void)dq_sdk;
        (void)tau_sdk;
        (void)hip_kp;
        send(q_sdk, kp, kd);
    }
};
enum class ModeCall { check_acquire, release_factory, select_factory, confirm_factory, recovery_stand, select_gait,
                      confirm_gait, watch_low };

// The firmware walks this gait: Classic reports error_code 2010; free walk reports another code
// while CheckMode names 'mcf' (mai 11/30 23:45). mode_name is only read for free walk.
bool gait_confirmed(Gait, std::optional<std::uint32_t> error_code, const std::optional<std::string>& mode_name);

struct ModeRequest {
    ModeCall call;
    Gait gait = Gait::none;
};

struct ModeResult {
    RobotMode mode = RobotMode::unknown;
    bool succeeded = false;
    double duration_ms = 0;
};

ModeResult execute_mode(Robot&, ModeRequest);

class ModeExecutor {
public:
    virtual ~ModeExecutor() = default;
    virtual void submit(ModeRequest) = 0;
    virtual std::optional<ModeResult> poll() = 0;
};

class Policy {
public:
    virtual ~Policy() = default;
    virtual void infer(const Inputs&, Outputs&) = 0;
};

enum class Inference { pending, ready, failed };

// Which policy a START session walks with: START+UP = start, START+DOWN = ame2.
enum class PolicyKind { start, ame2 };

// AME-2 policy steps on the sensing thread (ame2::Pipeline: mapper, fusion, policy).
class Ame2Executor {
public:
    virtual ~Ame2Executor() = default;
    virtual void submit(const ame2::Job&) = 0;
    virtual Inference poll(Joints& actions) = 0;
};

// AME-2 perception read before each tick: the base pose in the odometry frame and the newest
// 66 x 48 map frame (built from L2 + D435i points at frame->pose). Owned by the caller.
struct Ame2Input {
    Tick pose_stamp{};
    ame2::Pose pose;
    const ame2::Frame* frame = nullptr;
    Tick frame_stamp{};
};
// Freshness the AME-2 policy needs. The map comes at 10 Hz; the pose with the state.
inline constexpr auto ame2_pose_freshness = std::chrono::milliseconds(100);
inline constexpr auto ame2_frame_freshness = std::chrono::milliseconds(300);

class PolicyExecutor {
public:
    virtual ~PolicyExecutor() = default;
    virtual void submit(const Inputs&) = 0;
    virtual Inference poll(Outputs&) = 0;
};

struct Sample {
    Tick time;
    const LowState& state;
    Vec3 gravity;
    Wanted want;
    Vec3 goal, command;
    Mark shape;
    const Joints& target;
    Phase phase = Phase::policy;
    std::optional<Estimate> estimate = std::nullopt;
    // 이 판에서 추론에 넣은 지도 세션 (map_on = reconstruction · map_off). 기록으로 「복원 지도로 걸었다」 를 증명 (12/04 02:2x)
    std::optional<MapMode> map = std::nullopt;
    // 이 판에서 지도 세션이 바뀐 까닭 (정적 문자열 · 바뀌지 않은 판은 nullptr). map_change_reason 참고.
    const char* why = nullptr;
};

struct EventInfo {
    const char* text = nullptr;
    double value = 0;
};

class Observer {
public:
    virtual ~Observer() = default;
    virtual void event(Tick, Event, EventInfo = {}) {}
    virtual void sample(const Sample&) {}
};

// D435i USB link as enumerated (sysfs speed): 5000+ Mbps usb3, below usb2, absent none.
enum class DepthLink { none, usb2, usb3 };
const char* depth_link_name(DepthLink);

// --mode auto: map_on while depth streams, map_off (proprioception) when it drops (lead-lx 11/29 05:58).
//  on -> off: no new depth frame for more than off_after.
//  off -> on: frames without a gap longer than gap for more than on_after, USB3 or USB2, slow, and the
//             map_off ONNX has been fed those frames (depth_tick true) for on_after in this policy session.
//  hold (narrow terrain marker): no switch in either direction.
// History, h_prop, h_terr and the step counter carry across a switch; first_after_reset stays false.
struct MapSwitchLimits {
    Tick::duration off_after = std::chrono::milliseconds(1000), on_after = std::chrono::milliseconds(3000),
                   gap = std::chrono::milliseconds(200);
    double slow_speed = .2, slow_turn = .3;   // |vx,vy| m/s · |wz| rad/s (command and measured yaw rate)
};

class MapSwitch {
public:
    explicit MapSwitch(MapSwitchLimits limits = {}) : limits_(limits) {}
    // A new policy session starts in off; filling counts from here.
    void restart(Tick now);
    // newest: stamp of the newest received frame. Returns true when the map changed.
    bool update(Tick now, std::optional<Tick> newest, DepthLink link, bool slow, bool hold);
    MapMode mode() const { return mode_; }
    // Why the last update() changed the map (static string): on -> off "depth_lost" (no new frame for
    // off_after); off -> on "depth_filled" (gap-free USB3 depth while slow, for on_after) or
    // "depth_filled_usb2" (the same over a USB2 link).
    const char* reason() const { return reason_; }
    std::optional<double> gap_s(Tick now) const;
    // Seconds of gap-free depth fed in this session (0 when none).
    double filled_s(Tick now) const;
    const MapSwitchLimits& limits() const { return limits_; }

private:
    MapSwitchLimits limits_;
    MapMode mode_ = MapMode::off;
    const char* reason_ = nullptr;
    std::optional<Tick> newest_, clean_since_;
    Tick session_{};
};

// AME-2 joint targets cut by the runner's ±1.6 rad envelope around the default pose (joint_targets).
// The contract has no such clip (targetClip 100 in the sim and the vector tests); the live runner keeps
// START's envelope (mai 12/01 00:56) and counts each adopted step's clipped joints, in the trace "target"
// joint order: `total` since the runner started, `last_second` over the last 50 adopted AME-2 steps
// (1 s at 50 Hz; cleared when an AME-2 session starts).
struct ClipCount {
    std::array<std::uint64_t, 12> total{};
    std::array<std::uint32_t, 12> last_second{};
};
// The joints whose bounded target differs from the unbounded one, as a 12-bit mask (bit i = joint i).
std::uint16_t clipped_joints(const Joints& action);

struct MapStatus {
    bool automatic = false;
    MapMode map = MapMode::off;
    DepthLink link = DepthLink::none;
    std::optional<double> gap_s;
    double filled_s = 0;
    bool hold = false;
};

struct Options {
    bool live = false;
    MapMode map = MapMode::off;
    bool auto_map = false;
    double fwd_max = 1.5;
    double lateral_min = foothold::lateral_min;   // --lateral-min, 0-0.15 (core.hpp)
    bool stand_only = false;
};

// One caller owns the state machine and every command. No holder can race a mode change.
class Runner {
public:
    Runner(Robot&, PolicyExecutor&, Observer&, Options = {}, ModeExecutor* = nullptr, Ame2Executor* = nullptr);
    void tick(Tick, const LowState&, const Depth* = nullptr, bool shutdown = false,
              std::optional<Tick> scheduled = std::nullopt);
    Phase phase() const { return phase_; }
    Move move() const { return move_; }
    // Why the last tick refused a key (static string) or nullptr. Read right after tick().
    const char* refusal() const { return refusal_; }
    bool stopped() const { return stopped_; }
    std::uint64_t commands() const { return commands_; }
    std::uint64_t policy_steps() const { return policy_steps_; }
    // --mode auto inputs, read before each tick (newest depth stamp, USB link, narrow-terrain hold).
    void depth_status(std::optional<Tick> newest, DepthLink link, bool hold);
    MapStatus map_status(Tick now) const;
    // AME-2 perception for the next tick (nullptr: none, START+DOWN is refused with no_map_source).
    void ame2_input(const Ame2Input* input) { ame2_input_ = input; }
    // The policy walking now ("start" or "ame2"), or nullptr outside the policy phase (app ack "policy").
    const char* policy_name() const;
    PolicyKind policy_kind() const { return kind_; }
    // HiPAN: the 45 observations of the newest START policy step, or empty when not walking START or
    // when that step is older than 100 ms (app obs packet, agent policy/hipan.py).
    std::vector<float> hipan_obs(Tick now) const;
    // The AME-2 command [x, y, sin e, cos e] of the last step and whether it came from an app goal.
    const ame2::Cmds& ame2_command() const { return ame2_cmds_; }
    bool ame2_goal_active() const { return goal_.has_value(); }
    const ClipCount& ame2_clips() const { return ame2_clips_; }

private:
    const char* ame2_unready(Tick now) const;
    void infer_ame2(Tick, Tick, const LowState&, const Vec3&, const Joints&);
    bool switch_policy(Tick, Tick scheduled, PolicyKind);
    void send(const Joints&, float position_gain, float velocity_gain);
    void damp(Tick, const char* reason);
    void start(Tick, const Joints&, const Vec3& gravity);
    void sit(Tick, const Joints&, bool blind);
    void acquire(Tick, const Joints&, bool interrupted = false);
    std::optional<ModeResult> mode_step(Tick, ModeCall, Gait = Gait::none);
    bool watch_firmware(Tick);
    void return_to_factory(Tick);
    void advance_return(Tick);
    void complete_return(Tick);
    void recover_gait(Tick);
    void collect(Tick);
    void infer(Tick, Tick, const LowState&, const Vec3&, const Joints&, const Depth*);
    void send_transition(Tick, const LowState&, const Vec3& gravity, const Joints&, float kp, float kd);
    void fold(Tick, const LowState&, const Vec3& gravity);
    void interpolate(Tick, Tick, const LowState&, const Vec3& gravity, bool standing);
    void enter_policy(Tick, Tick scheduled);
    void run_move(Tick, Tick, const LowState&, const Vec3& gravity);
    void begin_move(Tick, Move, const Joints&);

    Robot& robot_;
    PolicyExecutor& policy_;
    Ame2Executor* ame2_;
    const Ame2Input* ame2_input_ = nullptr;
    PolicyKind kind_ = PolicyKind::start;
    // AME-2 session state (CONTRACT §3.7: the caller holds history, last action and the map reset).
    ame2::History ame2_hist_;
    Joints ame2_last_{};
    std::optional<double> ame2_heading_;
    struct Goal {
        double x, y, heading;
    };
    std::optional<Goal> goal_;
    ame2::Cmds ame2_cmds_{0, 0, 0, 1};
    ClipCount ame2_clips_;
    std::array<std::uint16_t, 50> ame2_clip_ring_{};
    std::size_t ame2_clip_at_ = 0;
    bool ame2_pending_ = false, ame2_reset_ = false, ame2_neutral_ = true, up_latched_ = false;
    std::uint64_t ame2_frame_seq_ = 0;
    std::mt19937 ame2_rng_{0xa3e2};
    Observer& observer_;
    Options options_;
    ModeExecutor* modes_;
    std::optional<ModeCall> mode_pending_;
    Memory memory_;
    MapSwitch map_switch_;
    std::optional<Tick> depth_newest_;
    Obs hipan_obs_{};
    std::optional<Tick> hipan_obs_at_;
    DepthLink depth_link_ = DepthLink::none;
    bool map_hold_ = false;
    Phase phase_ = Phase::high;
    Gait gait_ = Gait::none;
    // The app STOP was already held when this handover began (팀장 15:29 실기): only a STOP that arrives
    // after the press, or a fresh STOP accepted this tick, cancels it.
    bool gait_under_stop_ = false;
    // The physical remote pressed this gait change: no app STOP (held or fresh) cancels it. The held remote wins
    // over every lock (팀장 11/30 23:15 · 12/03 18:56); app STOP only withdraws app-started changes.
    bool gait_by_remote_ = false;
    bool restand_ = false, fall_recovery_ = false, return_after_sit_ = false, blind_sit_ = false;
    // START begun by the app key: app STOP cancels its acquisition and stand-up (A7 Codex r3 P1).
    bool app_started_ = false;
    // App STOP seen while a mode call of that START was in flight (Codex r4 P1): no new mode call; a
    // release already in flight that lands in low sits down under control.
    bool app_cancel_on_low_ = false;
    bool lie_latched_ = false, ame2_latched_ = false, move_latched_ = false, handover_latched_ = false;
    const char* refusal_ = nullptr;
    std::optional<Tick> still_since_;
    Move move_ = Move::dog_sit;
    bool shutdown_ = false, stopped_ = false, confirm_return_ = false;
    bool abort_acquire_ = false, recovery_stand_pending_ = false;
    // The gait RPC answered 0: poll the firmware state until gait_deadline_ (gait_confirmed).
    bool gait_confirming_ = false;
    Tick gait_deadline_{};
    // Double control guard: next CheckMode during policy, and the current run of CheckMode failures.
    Tick next_watch_{};
    int watch_failures_ = 0;
    int attempts_ = 0;
    Tick started_{}, deadline_{}, next_attempt_{}, next_policy_{};
    std::optional<Tick> stale_since_, fall_since_;
    Joints from_{}, target_ = default_pose, last_action_{};
    Vec3 command_{};
    struct PendingSample {
        Tick time;
        LowState state;
        Vec3 gravity;
        Wanted want;
        Shaped shaped;
    };
    std::optional<PendingSample> pending_sample_;
    MapMode submitted_map_ = MapMode::off;
    // Map change reasons: map_why_ waits for the next submitted policy frame, submitted_why_ rides its sample.
    //  session_start (--mode auto: each policy session starts in off) · user (fixed --mode on/off)
    //  · depth_lost · depth_filled · depth_filled_usb2 (MapSwitch::reason).
    const char* map_why_ = nullptr;
    const char* submitted_why_ = nullptr;  // 마지막으로 policy_ 에 넣은 판의 지도 세션
    bool inference_pending_ = false;
    Outputs outputs_{};
    std::uint64_t commands_ = 0, policy_steps_ = 0;
    unsigned transition_ticks_ = 0;
};

}
