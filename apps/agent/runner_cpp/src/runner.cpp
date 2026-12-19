#include "foothold/runner.hpp"
#include "foothold/moves_dog_sit.hpp"

#include <string_view>
#include <algorithm>
#include <utility>
#include <cmath>
#include <stdexcept>

using namespace std::chrono_literals;

namespace foothold {
namespace {
constexpr int r1_button = 1 << 0;
constexpr int l1_button = 1 << 1;
constexpr int r2_button = 1 << 4;
constexpr int y_button = 1 << 11;
constexpr int start_button = 1 << 2;
constexpr int l2_button = 1 << 5;
constexpr int a_button = 1 << 8;
constexpr int b_button = 1 << 9;
constexpr int up_button = 1 << 12;
constexpr int right_button = 1 << 13;
constexpr int down_button = 1 << 14;
constexpr int left_button = 1 << 15;

bool pressed(std::uint16_t keys, int mask) { return (keys & mask) == mask; }
double seconds(Tick::duration span) { return std::chrono::duration<double>(span).count(); }

using Window = std::array<double, 2>;
using Windows = std::array<Window, 4>;

// Policy order: front hips, rear hips, thighs, calves.
constexpr Windows sit_windows{{{.5, 1.}, {.25, 1.}, {0., .97}, {0., .95}}};
constexpr Windows stand_windows{{{0., .95}, {.28, .92}, {.42, .98}, {.46, 1.}}};
constexpr Windows fold_windows{{{0., 1.}, {0., 1.}, {0., 1.}, {0., 1.}}};

Joints blend_pose(const Joints& from, const Joints& to, double fraction, const Windows& windows) {
    Joints pose{};
    for (std::size_t i = 0; i < pose.size(); ++i) {
        const auto& [lo, hi] = windows[i < 4 ? i / 2 : 1 + i / 4];
        if (fraction >= hi) {
            pose[i] = to[i];
        } else {
            const auto x = std::max(0., (fraction - lo) / (hi - lo));
            pose[i] = static_cast<float>(from[i] + (double(to[i]) - from[i]) * (x * x * (3 - 2 * x)));
        }
    }
    return pose;
}

// R1+B dog sit timing in seconds (same key as the factory Sit Down). Recorded segments play
// at their original speed. Before the sit, the feet step to the factory stance in two diagonal
// taps (FL+RR, then FR+RL), as the factory controller does (11/26 factory trace 06:27:27).
constexpr double dog_tap = .14;       // one diagonal pair: lift and place
constexpr double dog_tap_gap = .02;   // pause before the second pair
constexpr double dog_align = .46;     // taps done and settled -> first recorded sit row
constexpr double dog_tap_thigh = .23; // swing lift at mid tap (factory trace)
constexpr double dog_tap_calf = .42;
constexpr double dog_blend = .3;      // held sit pose -> first recorded rise row
// Recorded factory torque is fed forward at this fraction on top of Kp 60 / Kd 5 tracking of the
// recorded q and dq (11/26: position-only replay could not lift a loaded foot). Start at half.
constexpr double move_tau_scale = .5;
constexpr float tau_limit_hip_thigh = 20.f, tau_limit_calf = 35.f;  // Go2 motor peaks 23.7 / 45.4 Nm
constexpr auto move_fall_hold = std::chrono::milliseconds(300);
// start+left/right from policy hands over to factory only when the robot is stopped (팀장 11/26):
// policy command at zero, estimated speed and body rotation near zero, all held this long.
// Values to tune on the real robot.
constexpr auto handover_still_hold = std::chrono::seconds(1);
constexpr float handover_command_max = .02f;  // |slewed policy command| per axis (m/s, rad/s)
constexpr float handover_speed_max = .10f;    // |estimated body velocity| x, y (m/s) when --debug-est is loaded
constexpr float handover_gyro_max = .30f;     // |gyro| per axis (rad/s)
// Factory gait check after a 0 RPC reply (mai 11/30 23:45). Firmware 1.1.15 reports Classic as
// SportModeState error_code 2010 (measured 11/30). The window and poll step are not yet measured on the robot.
constexpr std::uint32_t classic_error_code = 2010;
constexpr auto gait_confirm_window = std::chrono::seconds(2);
constexpr auto gait_confirm_step = std::chrono::milliseconds(200);
constexpr int gait_attempts = 3;
// Double control guard (mai 11/30 23:45): while START walks, CheckMode is read about once a second on the
// mode worker (never on the 200 Hz control thread). One second matches the CheckMode RPC timeout (1 s in
// unitree_robot.cpp), so at most one call is in flight and a takeover is seen within about 2 s.
constexpr auto watch_period = std::chrono::seconds(1);
constexpr int watch_failures_logged = 3;   // a run this long records MODE_WATCH_FAILED once
constexpr double dog_settle = .5;     // last rise row -> default_pose
constexpr double dog_gain_ramp = 1.;  // transition gains -> policy gains, as at the end of stand-up

Joints lerp(const Joints& from, const Joints& to, double fraction);
double smoothstep(double x);

// Two diagonal taps from the current stance to the first recorded sit row. Policy joint order:
// hip, thigh, calf, each FL FR RL RR.
Joints tap_pose(const Joints& from, const Joints& to, double t) {
    Joints pose = from;
    for (std::size_t leg = 0; leg < 4; ++leg) {
        const double begin = (leg == 0 || leg == 3) ? 0. : dog_tap + dog_tap_gap;
        const double x = std::clamp((t - begin) / dog_tap, 0., 1.);
        const double lift = std::sin(3.14159265358979 * x);
        for (std::size_t j = leg; j < pose.size(); j += 4)
            pose[j] = static_cast<float>(from[j] + (double(to[j]) - from[j]) * smoothstep(x));
        pose[4 + leg] = static_cast<float>(pose[4 + leg] + dog_tap_thigh * lift);
        pose[8 + leg] = static_cast<float>(pose[8 + leg] - dog_tap_calf * lift);
    }
    return pose;
}

Joints lerp(const Joints& from, const Joints& to, double fraction) {
    Joints pose{};
    for (std::size_t i = 0; i < pose.size(); ++i)
        pose[i] = static_cast<float>(from[i] + (double(to[i]) - from[i]) * fraction);
    return pose;
}

double smoothstep(double x) {
    x = std::clamp(x, 0., 1.);
    return x * x * (3 - 2 * x);
}

struct Frame {
    Joints q, dq, tau;
};

// Linear interpolation of a 50 Hz recording at any time; holds the ends outside it.
Frame play(const MoveRow* first, std::size_t count, double t) {
    const auto* last = first + count - 1;
    if (t <= first->t) return {first->q, first->dq, first->tau};
    if (t >= last->t) return {last->q, Joints{}, last->tau};
    const auto* next = std::upper_bound(first, last, t, [](double v, const MoveRow& f) { return v < f.t; });
    const auto* prev = next - 1;
    const double x = (t - prev->t) / (next->t - prev->t);
    return {lerp(prev->q, next->q, x), lerp(prev->dq, next->dq, x), lerp(prev->tau, next->tau, x)};
}

struct MoveSpec {
    const char* name;
    const MoveRow* taps;  // factory tap torque for the lead-in (q is synthesized), or null for a blend
    std::size_t tap_count;
    const MoveRow* body;
    std::size_t count;
    bool hold;            // dog sit: hold the last row until the next press
    float fall_gz;        // gravity z above this for move_fall_hold = fall (recorded range + margin)
    double tau_scale;     // fraction of the recorded torque fed forward
    float hip_kp;         // hip position gain
    float leg_kp;         // thigh and calf position gain
};

template <std::size_t N, std::size_t M>
constexpr MoveSpec spec(const char* name, const std::array<MoveRow, N>* taps, const std::array<MoveRow, M>& body,
                        bool hold, float fall_gz, double tau_scale = move_tau_scale, float hip_kp = 60,
                        float leg_kp = 60) {
    return {name, taps ? taps->data() : nullptr, taps ? N : 0, body.data(), M, hold, fall_gz, tau_scale, hip_kp, leg_kp};
}

MoveSpec move_spec(Move move) {
    switch (move) {
    case Move::dog_sit: return spec("DOG_SIT", &dog_taps, dog_sit_down, true, -.35f);
    // 11/26 07:31: half torque let the FL hip sag under the 3-leg shake (fell left twice) and the
    // rise roll 0.21 while the front feet stepped. These two use full recorded torque and hip Kp 100.
    case Move::dog_rise: return spec<1>("DOG_RISE", nullptr, dog_rise, false, -.35f, 1., 100);
    case Move::stretch: return spec("STRETCH", &dog_taps, stretch_body, false, -.5f);
    // 11/26 07:43: with hip Kp 100 it stayed up but leaned 8 to 11 deg (factory 1.6): the loaded left
    // thigh and calf sagged 0.05 to 0.10 rad at Kp 60. The whole stance is held at Kp 100.
    case Move::shake_hands: return spec("SHAKE_HANDS", &dog_taps, shake_body, false, -.5f, 1., 100, 100);
    case Move::love: return spec("LOVE", &dog_taps, love_body, false, .55f);
    case Move::greet: return spec("GREET", &dog_taps, greet_body, false, .55f);
    }
    return spec("DOG_SIT", &dog_taps, dog_sit_down, true, -.35f);
}

Joints scaled_tau(const Joints& tau, double scale) {
    Joints out{};
    for (std::size_t i = 0; i < out.size(); ++i) {
        const float limit = i < 8 ? tau_limit_hip_thigh : tau_limit_calf;
        out[i] = std::clamp(static_cast<float>(tau[i] * scale), -limit, limit);
    }
    return out;
}

const char* mode_name(ModeCall call) {
    switch (call) {
    case ModeCall::check_acquire: return "check_acquire";
    case ModeCall::release_factory: return "release_factory";
    case ModeCall::select_factory: return "select_factory";
    case ModeCall::confirm_factory: return "confirm_factory";
    case ModeCall::recovery_stand: return "recovery_stand";
    case ModeCall::select_gait: return "select_gait";
    case ModeCall::confirm_gait: return "confirm_gait";
    case ModeCall::watch_low: return "watch_low";
    }
    return "unknown";
}

template<class Range>
bool finite(const Range& values) {
    return std::all_of(values.begin(), values.end(), [](float v) { return std::isfinite(v); });
}
}

const char* event_name(Event event) {
    switch (event) {
    case Event::mode_rpc: return "MODE_RPC";
    case Event::runner_ready: return "RUNNER_READY";
    case Event::mode_low: return "MODE_LOW";
    case Event::stand_fold: return "STAND_FOLD";
    case Event::stand_refused: return "STAND_REFUSED";
    case Event::policy_start: return "POLICY_START";
    case Event::sit_down: return "SIT_DOWN";
    case Event::damping: return "DAMPING";
    case Event::liveness_lost: return "LIVENESS_LOST";
    case Event::depth_lost: return "DEPTH_LOST";
    case Event::robot_fall: return "ROBOT_FALL";
    case Event::robot_fall_recovery_stand: return "ROBOT_FALL_RECOVERY_STAND";
    case Event::factory_handover: return "FACTORY_HANDOVER";
    case Event::mode_high: return "MODE_HIGH";
    case Event::mode_high_retry: return "MODE_HIGH_RETRY";
    case Event::mode_high_failed: return "MODE_HIGH_FAILED";
    case Event::mode_low_failed: return "MODE_LOW_FAILED";
    case Event::factory_gait: return "FACTORY_GAIT";
    case Event::exit_sit_down: return "EXIT_SIT_DOWN";
    case Event::inference_failed: return "INFERENCE_FAILED";
    case Event::ame2_unavailable: return "AME2_UNAVAILABLE";
    case Event::dog_sit: return "DOG_SIT";
    case Event::dog_rise: return "DOG_RISE";
    case Event::factory_move: return "FACTORY_MOVE";
    case Event::move_fall: return "MOVE_FALL";
    case Event::app_key: return "APP_KEY";
    case Event::app_drop: return "APP_DROP";
    case Event::handover_refused: return "HANDOVER_REFUSED";
    case Event::gait_cancelled: return "GAIT_CANCELLED";
    case Event::app_start_cancelled: return "APP_START_CANCELLED";
    case Event::map_switch: return "MAP_SWITCH";
    case Event::factory_gait_failed: return "FACTORY_GAIT_FAILED";
    case Event::firmware_took_over: return "FIRMWARE_TOOK_OVER";
    case Event::mode_watch_failed: return "MODE_WATCH_FAILED";
    case Event::gait_change: return "GAIT_CHANGE";
    }
    return "UNKNOWN";
}

const char* phase_name(Phase phase) {
    switch (phase) {
    case Phase::high: return "high";
    case Phase::acquiring: return "acquiring";
    case Phase::folding:
    case Phase::standing: return "standing_up";
    case Phase::policy: return "policy";
    case Phase::sitting: return "sitting";
    case Phase::dog_sitting: return "dog_sitting";
    case Phase::moving: return "moving";
    case Phase::damping: return "damping";
    case Phase::returning: return "returning";
    case Phase::recovering: return "recovering";
    }
    return "unknown";
}

bool gait_confirmed(Gait gait, std::optional<std::uint32_t> error_code, const std::optional<std::string>& mode_name) {
    if (!error_code) return false;
    if (gait == Gait::classic) return *error_code == classic_error_code;
    return gait == Gait::free_walk && *error_code != classic_error_code && mode_name == std::string("mcf");
}

ModeResult execute_mode(Robot& robot, ModeRequest request) {
    const auto started = std::chrono::steady_clock::now();
    ModeResult result;
    switch (request.call) {
    case ModeCall::check_acquire:
    case ModeCall::confirm_factory:
        result.mode = robot.check_mode();
        break;
    case ModeCall::release_factory:
        robot.release_mode();
        result.mode = robot.check_mode();
        break;
    case ModeCall::select_factory:
        result.succeeded = robot.select_mode();
        if (!result.succeeded) result.mode = robot.check_mode();
        break;
    case ModeCall::recovery_stand:
        robot.recovery_stand();
        result.succeeded = true;
        break;
    case ModeCall::select_gait:
        result.succeeded = robot.select_gait(request.gait);
        break;
    case ModeCall::confirm_gait:
        result.succeeded = gait_confirmed(request.gait, robot.sport_error_code(),
                                          request.gait == Gait::free_walk ? robot.mode_name() : std::nullopt);
        break;
    case ModeCall::watch_low: {
        const auto name = robot.mode_name();
        result.mode = !name ? RobotMode::unknown : name->empty() ? RobotMode::low : RobotMode::factory;
        break;
    }
    }
    result.duration_ms = std::chrono::duration<double, std::milli>(
        std::chrono::steady_clock::now() - started).count();
    return result;
}

Runner::Runner(Robot& robot, PolicyExecutor& policy, Observer& observer, Options options, ModeExecutor* modes,
               Ame2Executor* ame2)
    : robot_(robot), policy_(policy), ame2_(ame2), observer_(observer), options_(options), modes_(modes),
      memory_(options.map, options.auto_map) {
    if (options_.live && !modes_) throw std::invalid_argument("live runner requires a mode executor");
    if (!std::isfinite(options_.fwd_max)) throw std::invalid_argument("fwd_max must be finite");
    options_.fwd_max = std::clamp(options_.fwd_max, 0., 1.5);
    if (!(options_.lateral_min >= 0 && options_.lateral_min <= lateral_min))
        throw std::invalid_argument("lateral_min must be 0-0.15");
    if (options_.live && options_.map == MapMode::gt)
        throw std::invalid_argument("ground truth map mode is for replay");
    if (options_.auto_map && options_.map != MapMode::off)
        throw std::invalid_argument("auto map starts each policy session in off");
}

const char* depth_link_name(DepthLink link) {
    switch (link) {
    case DepthLink::usb3: return "usb3";
    case DepthLink::usb2: return "usb2";
    case DepthLink::none: return "none";
    }
    return "none";
}

void MapSwitch::restart(Tick now) {
    mode_ = MapMode::off;
    session_ = now;
}

bool MapSwitch::update(Tick now, std::optional<Tick> newest, DepthLink link, bool slow, bool hold) {
    if (newest && (!newest_ || *newest > *newest_)) {
        if (!newest_ || *newest - *newest_ > limits_.gap) clean_since_ = *newest;
        newest_ = newest;
    }
    if (!newest_ || now - *newest_ > limits_.gap) clean_since_.reset();
    if (hold) return false;
    if (mode_ == MapMode::reconstruction) {
        if (newest_ && now - *newest_ <= limits_.off_after) return false;
        mode_ = MapMode::off;
        reason_ = "depth_lost";
        return true;
    }
    // USB2 also switches on (팀장 12/04 02:42): 640x480 at 30 fps fits USB2 depth-only, and a USB2 stream that
    // stalls drops to map_off by the 1 s rule like USB3. Only an absent link (none) blocks.
    if (link == DepthLink::none || !slow || !clean_since_) return false;
    if (now - std::max(*clean_since_, session_) <= limits_.on_after) return false;
    mode_ = MapMode::reconstruction;
    reason_ = link == DepthLink::usb2 ? "depth_filled_usb2" : "depth_filled";
    return true;
}

std::optional<double> MapSwitch::gap_s(Tick now) const {
    if (!newest_) return std::nullopt;
    return std::chrono::duration<double>(now - *newest_).count();
}

double MapSwitch::filled_s(Tick now) const {
    if (!clean_since_) return 0;
    return std::max(0., std::chrono::duration<double>(now - std::max(*clean_since_, session_)).count());
}

void Runner::depth_status(std::optional<Tick> newest, DepthLink link, bool hold) {
    depth_newest_ = newest;
    depth_link_ = link;
    map_hold_ = hold;
}

MapStatus Runner::map_status(Tick now) const {
    std::optional<double> gap;
    if (depth_newest_) gap = std::chrono::duration<double>(now - *depth_newest_).count();
    return {options_.auto_map, options_.auto_map ? memory_.mode() : options_.map, depth_link_,
            gap, phase_ == Phase::policy ? map_switch_.filled_s(now) : 0., map_hold_};
}

void Runner::send(const Joints& q, float position_gain, float velocity_gain) {
    if (options_.live) robot_.send(to_sdk(q), position_gain, velocity_gain);
    ++commands_;
}

void Runner::damp(Tick now, const char* reason) {
    // Any damp ends an app START transition: a later physical restand is not the app's (Codex r5 P2).
    app_started_ = false;
    app_cancel_on_low_ = false;
    pending_sample_.reset();
    phase_ = Phase::damping;
    send(Joints{}, 0, 3);
    observer_.event(now, Event::damping, {reason});
}

void Runner::start(Tick now, const Joints& q, const Vec3& grav) {
    restand_ = phase_ == Phase::damping;
    if (restand_) {
        constexpr double degrees_per_radian = 57.29577951308232;
        const auto tilt = std::acos(std::clamp(-double(grav[2]), -1., 1.)) * degrees_per_radian;
        if (tilt > 25.) {
            observer_.event(now, Event::stand_refused, {"tilted", tilt});
            return;
        }
    }
    pending_sample_.reset();
    return_after_sit_ = false;
    phase_ = Phase::acquiring;
    abort_acquire_ = false;
    deadline_ = now + 10s;
    next_attempt_ = now;
    acquire(now, q);
}

std::optional<ModeResult> Runner::mode_step(Tick now, ModeCall call, Gait gait) {
    // A guard CheckMode in flight is drained only by watch_firmware: other calls wait for it.
    if (mode_pending_ == ModeCall::watch_low) return std::nullopt;
    if (!mode_pending_) {
        modes_->submit({call, gait});
        mode_pending_ = call;
    }
    if (*mode_pending_ != call) throw std::logic_error("unexpected pending mode operation");
    auto result = modes_->poll();
    if (result) {
        mode_pending_.reset();
        observer_.event(now, Event::mode_rpc, {mode_name(call), result->duration_ms});
    }
    return result;
}

// Double control guard (mai 11/30 23:45). If something outside (the phone app, a factory remote key) selects a
// sport mode while START drives the body, CheckMode names it. Stop LowCmd at once and leave the body to the
// firmware: no damping, no taking low level back. A failed or timed-out CheckMode proves nothing and only a run
// of failures is recorded. Returns true when the firmware took over on this tick.
bool Runner::watch_firmware(Tick now) {
    if (!options_.live) return false;
    if (mode_pending_ == ModeCall::watch_low) {
        const auto result = modes_->poll();
        if (!result) return false;
        mode_pending_.reset();
        if (result->mode == RobotMode::unknown) {
            if (++watch_failures_ == watch_failures_logged)
                observer_.event(now, Event::mode_watch_failed, {nullptr, double(watch_failures_)});
            return false;
        }
        watch_failures_ = 0;
        // Only phases where START commands the body. While acquiring, returning or recovering the runner
        // itself moves between modes and a late result says nothing new.
        const bool driving = phase_ == Phase::folding || phase_ == Phase::standing || phase_ == Phase::policy ||
                             phase_ == Phase::sitting || phase_ == Phase::dog_sitting || phase_ == Phase::moving ||
                             phase_ == Phase::damping;
        if (result->mode != RobotMode::factory || !driving) return false;
        observer_.event(now, Event::firmware_took_over, {phase_name(phase_)});
        pending_sample_.reset();
        app_started_ = false;
        app_cancel_on_low_ = false;
        return_after_sit_ = false;
        gait_ = Gait::none;
        fall_recovery_ = false;
        stale_since_.reset();
        fall_since_.reset();
        phase_ = Phase::high;
        return true;
    }
    const bool walking = phase_ == Phase::policy || phase_ == Phase::dog_sitting || phase_ == Phase::moving;
    if (mode_pending_ || !walking || now < next_watch_) return false;
    modes_->submit({ModeCall::watch_low});
    mode_pending_ = ModeCall::watch_low;
    next_watch_ = now + watch_period;
    return false;
}

void Runner::acquire(Tick now, const Joints& q, bool interrupted) {
    abort_acquire_ |= interrupted || now >= deadline_;
    if (!mode_pending_ && abort_acquire_) {
        observer_.event(now, Event::mode_low_failed);
        return_to_factory(now);
        return;
    }
    if (now < next_attempt_) return;
    const auto operation = mode_pending_.value_or(ModeCall::check_acquire);
    auto result = options_.live ? mode_step(now, operation)
                                : std::optional<ModeResult>{ModeResult{RobotMode::low}};
    if (result && result->mode == RobotMode::factory && !abort_acquire_ && !app_cancel_on_low_ &&
        operation == ModeCall::check_acquire)
        result = mode_step(now, ModeCall::release_factory);
    if (!result) return;
    if (result->mode == RobotMode::low) {
        observer_.event(now, Event::mode_low);
        if (abort_acquire_) {
            damp(now, "acquire interrupted");
            return_to_factory(now);
            return;
        }
        if (app_cancel_on_low_) {
            app_cancel_on_low_ = false;
            return_after_sit_ = true;
            sit(now, q, false);
            return;
        }
        from_ = q;
        started_ = now;
        // Already sitting (L2+A sit): stand straight up. Fold only from a flat damped pose.
        float sit_gap = 0.f;
        for (std::size_t i = 0; i < q.size(); ++i) sit_gap = std::max(sit_gap, std::abs(q[i] - sit_pose[i]));
        const bool fold = restand_ && sit_gap > .25f;
        phase_ = fold ? Phase::folding : Phase::standing;
        if (fold) observer_.event(now, Event::stand_fold, {nullptr, 1.});
    } else if (abort_acquire_ || app_cancel_on_low_) {
        app_cancel_on_low_ = false;
        observer_.event(now, Event::mode_low_failed);
        if (result->mode == RobotMode::factory) complete_return(now);
        else return_to_factory(now);
    } else {
        next_attempt_ = now + 500ms;
    }
}

void Runner::sit(Tick now, const Joints& q, bool blind) {
    pending_sample_.reset();
    phase_ = Phase::sitting;
    from_ = q;
    started_ = now;
    blind_sit_ = blind;
    observer_.event(now, Event::sit_down);
}

void Runner::send_transition(Tick now, const LowState& state, const Vec3& grav,
                             const Joints& pose, float position_gain, float velocity_gain) {
    send(pose, position_gain, velocity_gain);
    // Commands run at 200 Hz. Record every fourth successful transition command.
    if (++transition_ticks_ % 4 == 0)
        observer_.sample({now, state, grav, {}, {}, {}, Mark::none, pose, phase_});
}

void Runner::fold(Tick now, const LowState& state, const Vec3& grav) {
    const auto fraction = std::clamp(seconds(now - started_), 0., 1.);
    send_transition(now, state, grav, blend_pose(from_, sit_pose, fraction, fold_windows), 60, 5);
    if (fraction < 1.) return;
    from_ = sit_pose;
    started_ = now;
    phase_ = Phase::standing;
}

void Runner::interpolate(Tick now, Tick scheduled, const LowState& state, const Vec3& grav,
                         bool standing) {
    const auto elapsed = seconds(now - started_);
    const auto fraction = std::clamp(elapsed / (standing ? 2.5 : 2.0), 0., 1.);
    const auto& destination = standing ? default_pose : sit_pose;
    const auto pose = blend_pose(from_, destination, fraction, standing ? stand_windows : sit_windows);
    const auto blend = standing ? float(std::clamp(elapsed - 2.5, 0., 1.)) : 0.f;
    send_transition(now, state, grav, pose, 60 + (kp - 60) * blend, 5 + (kd - 5) * blend);
    if (standing && elapsed >= 3.5) {
        enter_policy(now, scheduled);
    } else if (!standing && elapsed >= 2.) {
        damp(now, "sat down");
        if (return_after_sit_) {
            if (gait_ != Gait::none) observer_.event(now, Event::factory_handover, {gait_ == Gait::free_walk ? "free_walk" : "classic"});
            return_to_factory(now);
        }
    }
}

void Runner::enter_policy(Tick now, Tick scheduled) {
    memory_.reset();
    last_action_.fill(0);
    command_.fill(0);
    target_ = default_pose;
    next_policy_ = scheduled + 20ms;
    fall_since_.reset();
    phase_ = Phase::policy;
    app_started_ = false;  // in policy app STOP zeroes the walk like any START (infer)
    if (kind_ == PolicyKind::ame2) {
        // New AME-2 session (CONTRACT §3.7): history refilled by the first row, last action 0, the fused
        // map rebuilt at the current pose by the first job, no heading or goal carried over.
        ame2_hist_.reset();
        ame2_last_.fill(0);
        ame2_heading_.reset();
        goal_.reset();
        ame2_cmds_ = {0, 0, 0, 1};
        ame2_neutral_ = true;
        ame2_reset_ = true;
        ame2_clip_ring_.fill(0);
        ame2_clips_.last_second.fill(0);
        observer_.event(now, Event::policy_start, {"ame2"});
        return;
    }
    if (options_.auto_map) {
        memory_.set_mode(MapMode::off);
        map_switch_.restart(now);
    }
    map_why_ = options_.auto_map ? "session_start" : "user";
    observer_.event(now, Event::policy_start,
                    {options_.auto_map ? "auto" : options_.map == MapMode::off ? "off" : "reconstruction"});
}

const char* Runner::policy_name() const {
    if (phase_ != Phase::policy) return nullptr;
    return kind_ == PolicyKind::ame2 ? "ame2" : "start";
}

std::uint16_t clipped_joints(const Joints& action) {
    const auto bounded = joint_targets(action), free = joint_targets(action, false);
    std::uint16_t mask = 0;
    for (int j = 0; j < 12; ++j)
        if (bounded[j] != free[j]) mask |= std::uint16_t(1u << j);
    return mask;
}

// Why AME-2 cannot walk now (static string), or nullptr. The policy never runs without a fresh map
// (CONTRACT §5a 5): no mapper frame means no START+DOWN, and losing it in policy sits down.
const char* Runner::ame2_unready(Tick now) const {
    if (!ame2_) return "not_loaded";
    if (!ame2_input_) return "no_map_source";
    const auto& in = *ame2_input_;
    const auto& p = in.pose;
    if (in.pose_stamp == Tick{} || now - in.pose_stamp > ame2_pose_freshness ||
        !std::isfinite(p.x) || !std::isfinite(p.y) || !std::isfinite(p.z) || !std::isfinite(p.yaw))
        return "pose_stale";
    if (!in.frame || in.frame_stamp == Tick{} || now - in.frame_stamp > ame2_frame_freshness) return "map_stale";
    return nullptr;
}

// START <-> AME-2 inside the policy phase, only when stopped (the handover rule). Returns true when switched.
bool Runner::switch_policy(Tick now, Tick scheduled, PolicyKind kind) {
    if (!still_since_ || now - *still_since_ < handover_still_hold) {
        observer_.event(now, Event::handover_refused, {"not_stopped"});
        refusal_ = "not_stopped";
        return false;
    }
    pending_sample_.reset();   // a result in flight belongs to the other policy and is drained unused
    kind_ = kind;
    enter_policy(now, scheduled);
    return true;
}

// Factory move replay (same keys as the factory remote). From policy: two diagonal taps to the
// recorded first row (q synthesized, factory tap torque fed forward), then the recorded q / dq with
// scaled recorded torque. Dog sit holds its last row; R1+B again plays the recorded rise. Every
// other move (and the rise) settles to default_pose, ramps to policy gains and resumes the policy.
void Runner::begin_move(Tick now, Move move, const Joints& q) {
    pending_sample_.reset();
    fall_since_.reset();
    move_ = move;
    phase_ = (move == Move::dog_sit || move == Move::dog_rise) ? Phase::dog_sitting : Phase::moving;
    from_ = q;
    started_ = now;
    const auto event = move == Move::dog_sit ? Event::dog_sit : move == Move::dog_rise ? Event::dog_rise
                                                                                        : Event::factory_move;
    observer_.event(now, event, {move_spec(move).name, move_tau_scale});
}

void Runner::run_move(Tick now, Tick scheduled, const LowState& state, const Vec3& grav) {
    const auto spec = move_spec(move_);
    const double lead = spec.taps ? dog_align : dog_blend;
    const double played = lead + spec.body[spec.count - 1].t;
    const auto t = seconds(now - started_);
    Frame frame{};
    double gain = 0;
    if (t < lead) {
        frame.q = spec.taps ? tap_pose(from_, spec.body[0].q, t) : lerp(from_, spec.body[0].q, smoothstep(t / dog_blend));
        if (spec.taps) frame.tau = play(spec.taps, spec.tap_count, t).tau;
    } else if (spec.hold || t < played) {
        frame = play(spec.body, spec.count, t - lead);
    } else {
        const auto settle = t - played;
        frame.q = lerp(spec.body[spec.count - 1].q, default_pose, smoothstep(settle / dog_settle));
        frame.tau = lerp(spec.body[spec.count - 1].tau, Joints{}, smoothstep(settle / dog_settle));
        gain = std::clamp((settle - dog_settle) / dog_gain_ramp, 0., 1.);
    }
    const auto tau = scaled_tau(frame.tau, spec.tau_scale * (1 - gain));
    const auto position_gain = float(spec.leg_kp + (kp - spec.leg_kp) * gain), velocity_gain = float(5 + (kd - 5) * gain);
    const auto hip_gain = float(spec.hip_kp + (kp - spec.hip_kp) * gain);
    if (options_.live)
        robot_.send_ff(to_sdk(frame.q), to_sdk(frame.dq), to_sdk(tau), position_gain, velocity_gain, hip_gain);
    ++commands_;
    if (++transition_ticks_ % 4 == 0)
        observer_.sample({now, state, grav, {}, {}, {}, Mark::none, frame.q, phase_});
    if (!spec.hold && t >= played + dog_settle + dog_gain_ramp) enter_policy(now, scheduled);
}

void Runner::return_to_factory(Tick now) {
    app_started_ = false;
    app_cancel_on_low_ = false;
    phase_ = Phase::returning;
    attempts_ = 0;
    confirm_return_ = false;
    next_attempt_ = now;
    advance_return(now);
}

void Runner::advance_return(Tick now) {
    if (now < next_attempt_) return;
    if (!options_.live) {
        complete_return(now);
        return;
    }
    if (confirm_return_) {
        const auto result = mode_step(now, ModeCall::confirm_factory);
        if (!result) return;
        if (result->mode == RobotMode::factory) {
            complete_return(now);
            return;
        }
        confirm_return_ = false;
        observer_.event(now, Event::mode_high_retry);
    }
    if (attempts_ >= 5) {
        observer_.event(now, Event::mode_high_failed);
        phase_ = Phase::damping;
        return_after_sit_ = false;
        gait_ = Gait::none;
        fall_recovery_ = false;
        if (shutdown_) stopped_ = true;
        return;
    }
    if (!mode_step(now, ModeCall::select_factory)) return;
    ++attempts_;
    confirm_return_ = true;
    next_attempt_ = now + 1s;
}

void Runner::complete_return(Tick now) {
    phase_ = Phase::high;
    return_after_sit_ = false;
    observer_.event(now, Event::mode_high);
    if (shutdown_) {
        stopped_ = true;
        return;
    }
    if (options_.live && (fall_recovery_ || gait_ != Gait::none)) {
        phase_ = Phase::recovering;
        recovery_stand_pending_ = true;
        gait_confirming_ = false;
        attempts_ = 0;
        next_attempt_ = now;
        recover_gait(now);
        return;
    }
    if (fall_recovery_) observer_.event(now, Event::robot_fall_recovery_stand);
    fall_recovery_ = false;
    if (gait_ != Gait::none) {
        observer_.event(now, Event::factory_gait, {gait_ == Gait::free_walk ? "free_walk" : "classic"});
        gait_ = Gait::none;
    }
}

void Runner::recover_gait(Tick now) {
    if (shutdown_) {
        if (mode_pending_ && !mode_step(now, *mode_pending_, gait_)) return;
        stopped_ = true;
        return;
    }
    if (gait_ == Gait::none && !fall_recovery_) {
        // Handover cancelled (app STOP): let an in-flight call return, then stay in factory.
        if (mode_pending_ && !mode_step(now, *mode_pending_, gait_)) return;
        recovery_stand_pending_ = false;
        gait_confirming_ = false;
        phase_ = Phase::high;
        return;
    }
    if (now < next_attempt_) return;
    if (recovery_stand_pending_) {
        const auto result = mode_step(now, ModeCall::recovery_stand);
        if (!result) return;
        recovery_stand_pending_ = false;
        if (fall_recovery_ && result->succeeded) observer_.event(now, Event::robot_fall_recovery_stand);
        fall_recovery_ = false;
        if (gait_ == Gait::none) phase_ = Phase::high;
        else next_attempt_ = now + 3s;
        return;
    }
    // A 0 RPC reply is not proof (mai 11/30 23:45): FACTORY_GAIT only once the firmware state shows the
    // gait; three attempts without it end in FACTORY_GAIT_FAILED (the robot stays in factory, gait unknown).
    if (gait_confirming_) {
        const auto result = mode_step(now, ModeCall::confirm_gait, gait_);
        if (!result) return;
        if (result->succeeded) {
            gait_confirming_ = false;
            phase_ = Phase::high;
            observer_.event(now, Event::factory_gait, {gait_ == Gait::free_walk ? "free_walk" : "classic", double(attempts_)});
            gait_ = Gait::none;
            return;
        }
        if (now < gait_deadline_) {
            next_attempt_ = now + gait_confirm_step;
            return;
        }
        gait_confirming_ = false;
    } else {
        const auto result = mode_step(now, ModeCall::select_gait, gait_);
        if (!result) return;
        ++attempts_;
        if (result->succeeded) {
            gait_confirming_ = true;
            gait_deadline_ = now + gait_confirm_window;
            next_attempt_ = now;
            return;
        }
    }
    if (attempts_ < gait_attempts) {
        next_attempt_ = now + 1s;
        return;
    }
    phase_ = Phase::high;
    observer_.event(now, Event::factory_gait_failed, {gait_ == Gait::free_walk ? "free_walk" : "classic", double(attempts_)});
    gait_ = Gait::none;
}

void Runner::collect(Tick now) {
    if (ame2_pending_) {
        Joints actions{};
        const auto result = ame2_->poll(actions);
        if (result != Inference::pending) {
            ame2_pending_ = false;
            if (pending_sample_) {
                const auto sample = *pending_sample_;
                pending_sample_.reset();
                if (result == Inference::failed || !finite(actions)) {
                    observer_.event(now, Event::inference_failed);
                    damp(now, "inference failed");
                    return;
                }
                // Adopted: this raw action is the next row's last action (CONTRACT §3.4). Targets use the
                // runner's ±1.6 rad envelope around the default pose (joint_targets), as START does.
                ame2_last_ = actions;
                target_ = joint_targets(actions);
                // Live clip count (mai 12/01 00:56): bits leaving the 1 s ring leave last_second.
                const auto mask = clipped_joints(actions), old = ame2_clip_ring_[ame2_clip_at_];
                ame2_clip_ring_[ame2_clip_at_] = mask;
                ame2_clip_at_ = (ame2_clip_at_ + 1) % ame2_clip_ring_.size();
                for (int j = 0; j < 12; ++j) {
                    ame2_clips_.total[j] += (mask >> j) & 1;
                    ame2_clips_.last_second[j] += ((mask >> j) & 1) - ((old >> j) & 1);
                }
                const Vec3 goal{ame2_cmds_[0], ame2_cmds_[1], std::atan2(ame2_cmds_[2], ame2_cmds_[3])};
                observer_.sample({sample.time, sample.state, sample.gravity, sample.want, goal, goal,
                                  Mark::none, target_, Phase::policy});
            }
        }
    }
    if (!inference_pending_) return;
    const auto result = policy_.poll(outputs_);
    if (result == Inference::pending) return;
    inference_pending_ = false;
    if (!pending_sample_) return;
    const auto sample = *pending_sample_;
    pending_sample_.reset();
    if (result == Inference::failed || !finite(outputs_.action) ||
        !finite(outputs_.h_prop) || !finite(outputs_.h_terr)) {
        observer_.event(now, Event::inference_failed);
        damp(now, "inference failed");
        return;
    }
    memory_.advance(outputs_.h_prop, outputs_.h_terr);
    last_action_ = outputs_.action;
    target_ = joint_targets(last_action_);
    observer_.sample({sample.time, sample.state, sample.gravity, sample.want,
                      sample.shaped.command, command_, sample.shaped.mark, target_,
                      Phase::policy, outputs_.estimate, submitted_map_, submitted_why_});
}

void Runner::infer(Tick now, Tick scheduled, const LowState& state, const Vec3& grav,
                   const Joints& q, const Depth* frame) {
    if (scheduled < next_policy_ || options_.stand_only) return;
    next_policy_ += 20ms;
    if (next_policy_ <= scheduled) next_policy_ = scheduled + 20ms;
    if (inference_pending_) return;
    // The held physical remote wins, even over the app STOP lock (팀장 11/30 23:15, replaces 11/28). The lock
    // zeroes app motion only; with the remote neutral it holds 0 until the app release.
    const auto want = remote_active(state.remote) ? remote_want(state.remote, options_.fwd_max)
                      : state.app_stop             ? Wanted{}
                      : state.app_want             ? *state.app_want
                                                   : remote_want(state.remote, options_.fwd_max);
    const auto shaped = shape_command(want, options_.fwd_max, options_.lateral_min);
    slew_command(command_, shaped.command, options_.lateral_min);
    const auto dq = to_policy(state.dq);
    const auto obs = observation(state.gyro, grav, command_, q, dq, last_action_);
    hipan_obs_ = obs;
    hipan_obs_at_ = now;
    try {
        if (!finite(obs) || (frame && !finite(*frame)))
            throw std::runtime_error("nonfinite policy input");
        submitted_map_ = memory_.mode();
        submitted_why_ = std::exchange(map_why_, nullptr);
        policy_.submit(memory_.prepare(obs, memory_.depth_needed() ? frame : nullptr));
    } catch (const std::exception&) {
        observer_.event(now, Event::inference_failed);
        damp(now, "inference failed");
        return;
    }
    ++policy_steps_;
    pending_sample_ = PendingSample{now, state, grav, want, shaped};
    inference_pending_ = true;
    collect(now);
}

void Runner::infer_ame2(Tick now, Tick scheduled, const LowState& state, const Vec3& grav, const Joints& q) {
    // Same priority as START (infer): the held physical remote, then the app STOP lock, then app velocity.
    const auto want = remote_active(state.remote) ? remote_want(state.remote, options_.fwd_max)
                      : state.app_stop             ? Wanted{}
                      : state.app_want             ? *state.app_want
                                                   : remote_want(state.remote, options_.fwd_max);
    const auto& in = *ame2_input_;   // fresh: checked this tick before the policy phase runs
    const auto axes = ame2::axes_from_want(want);
    const bool stick = axes[0] != 0 || axes[1] != 0 || axes[2] != 0;
    // A picked goal (app) drives until any stick (physical or app velocity) moves or the app STOP locks.
    if (state.app_goal && !stick && !state.app_stop && !remote_active(state.remote)) {
        const auto& g = *state.app_goal;
        const double heading = g.yaw ? *g.yaw : std::atan2(g.y - in.pose.y, g.x - in.pose.x);
        goal_ = Goal{g.x, g.y, heading};
    }
    if (stick || state.app_stop) goal_.reset();
    // The goal is taken on every tick above (a goal packet lasts one tick); the policy steps at 50 Hz.
    if (scheduled < next_policy_ || options_.stand_only) return;
    next_policy_ += 20ms;
    if (next_policy_ <= scheduled) next_policy_ = scheduled + 20ms;
    if (ame2_pending_) return;
    std::array<double, 4> command;
    if (goal_) {
        ame2_heading_.reset();
        command = ame2::world_goal(in.pose.x, in.pose.y, in.pose.yaw, goal_->x, goal_->y, goal_->heading);
    } else {
        const auto joy = ame2::joystick(ame2_heading_, ame2::yaw_of(state.orientation), axes);
        ame2_heading_ = joy.heading;
        command = joy.command;
    }
    ame2_neutral_ = !goal_ && !stick;
    std::uniform_real_distribution<double> draw(0., 1.);
    const auto observed = ame2::goal_observation(command, draw(ame2_rng_));
    for (int i = 0; i < 4; ++i) ame2_cmds_[i] = float(observed[i]);
    ame2::Job job;
    job.hist = ame2_hist_.push(state.gyro, grav, q, to_policy(state.dq), ame2_last_);
    job.cmds = ame2_cmds_;
    job.pose = in.pose;
    job.reset = ame2_reset_;
    if (in.frame && (ame2_reset_ || in.frame->seq != ame2_frame_seq_)) job.frame = *in.frame;
    try {
        if (!finite(job.hist) || !finite(job.cmds)) throw std::runtime_error("nonfinite policy input");
        ame2_->submit(job);
    } catch (const std::exception&) {
        observer_.event(now, Event::inference_failed);
        damp(now, "inference failed");
        return;
    }
    if (job.frame) ame2_frame_seq_ = job.frame->seq;
    ame2_reset_ = false;
    ++policy_steps_;
    pending_sample_ = PendingSample{now, state, grav, want, {}};
    ame2_pending_ = true;
    collect(now);
}

void Runner::tick(Tick now, const LowState& state, const Depth* frame, bool shutdown,
                  std::optional<Tick> scheduled_slot) {
    const auto scheduled = scheduled_slot.value_or(now);
    if (stopped_) return;
    shutdown_ = shutdown_ || shutdown;
    // App STOP cancels a factory handover in progress (Codex pr550 H1): finish the sit and the return to
    // factory, but never stand up again for it. A fall recovery stand is not a handover and is kept.
    // A STOP held since before the press (the agent's standing stop lock while the person on the remote
    // drives START) does not withdraw a remote gait change (팀장 15:29: Classic came back as Sport). A STOP
    // accepted during the handover still does.
    if (!state.app_stop) gait_under_stop_ = false;
    if ((state.app_stop_pressed || (state.app_stop && !gait_under_stop_)) && gait_ != Gait::none && !fall_recovery_ &&
        !gait_by_remote_) {
        gait_ = Gait::none;
        observer_.event(now, Event::gait_cancelled);
    }
    const auto keys = state.remote.keys;
    const bool emergency = pressed(keys, l2_button | b_button);
    const bool lie = pressed(keys, l2_button | a_button);
    // Factory remote keys. Each move key is exactly the factory combination (no other trigger held),
    // so L2+B (damp) and L2+A (lie down) never start a move.
    const auto only = [&](int mask) { return (keys & (mask | l2_button | l1_button | r1_button | r2_button)) == mask; };
    std::optional<Move> move_key;
    if (only(r1_button | b_button)) move_key = Move::dog_sit;
    else if (only(r2_button | a_button)) move_key = Move::stretch;
    else if (only(r2_button | b_button)) move_key = Move::shake_hands;
    else if (only(r2_button | y_button)) move_key = Move::love;
    else if (only(l1_button | a_button)) move_key = Move::greet;
    const bool standing_up = phase_ == Phase::folding || phase_ == Phase::standing;
    const bool moving = phase_ == Phase::dog_sitting || phase_ == Phase::moving;
    const bool active = standing_up || phase_ == Phase::policy || moving;
    const auto q = to_policy(state.q);
    const auto grav = gravity(state.orientation);
    const bool stale = state.stamp == Tick{} || now - state.stamp > 50ms;
    const bool invalid = !finite(q) || !finite(grav);
    if (!lie) lie_latched_ = false;
    if (!move_key) move_latched_ = false;
    const bool handover_key = pressed(keys, start_button | left_button) || pressed(keys, start_button | right_button);
    if (!handover_key) handover_latched_ = false;
    refusal_ = nullptr;
    // Stopped = command, estimated speed and rotation near zero, continuously (policy only).
    const auto small = [](const auto& values, std::size_t n, float limit) {
        for (std::size_t i = 0; i < n; ++i) if (!(std::abs(values[i]) <= limit)) return false;
        return true;
    };
    const bool still_now = phase_ == Phase::policy && small(command_, 3, handover_command_max) &&
                           (kind_ != PolicyKind::ame2 || ame2_neutral_) &&
                           small(remote_want(state.remote, options_.fwd_max), 3, handover_command_max) &&
                           (!state.app_want || small(*state.app_want, 3, handover_command_max)) &&
                           small(state.gyro, 3, handover_gyro_max) &&
                           (!outputs_.estimate || small(outputs_.estimate->velocity, 2, handover_speed_max));
    if (!still_now) still_since_.reset();
    else if (!still_since_) still_since_ = now;

    // The worker may finish after a safety transition. Drain that result without
    // applying it before submitting work from a new policy session.
    if (!pending_sample_) collect(now);
    if (watch_firmware(now)) return;

    if (phase_ == Phase::returning) {
        advance_return(now);
        return;
    }
    if (phase_ == Phase::recovering) {
        recover_gait(now);
        return;
    }
    // App STOP cancels an app-started START before policy (A7 Codex r3 P1, SF-02 · SF-04): acquisition
    // aborts back to factory; a stand-up sits down under control and returns to factory. A START from the
    // physical remote is not cancelled here (app STOP still zeroes its walk in policy).
    // The physical remote's L2+B (emergency) runs first: it damps below on the same tick (Codex r4 P1).
    if (app_started_ && (state.app_stop || state.app_stop_pressed) && !emergency) {
        if (phase_ == Phase::acquiring) {
            // Recorded at once (Codex r4 P1), even with a mode call in flight: no new mode call for this
            // START, and a later unlock cannot revive it. No call in flight: give up in factory. A call in
            // flight that lands in low sits down (acquire) instead of the damp an abort does from standing.
            observer_.event(now, Event::app_start_cancelled, {"acquiring"});
            app_started_ = false;
            if (mode_pending_) app_cancel_on_low_ = true;
            else abort_acquire_ = true;
        } else if (standing_up && !invalid) {
            observer_.event(now, Event::app_start_cancelled, {"standing_up"});
            app_started_ = false;
            return_after_sit_ = true;
            // Same freshness gate as the remote's stand-up (Codex e3daa4d7 P1): stale feedback damps
            // instead of a blind position-controlled sit on the last joint sample.
            if (stale) {
                damp(now, phase_ == Phase::folding ? "fold interrupted" : "stand-up interrupted");
                return_to_factory(now);
            } else {
                sit(now, q, false);
            }
            return;
        }
    }
    if (phase_ == Phase::acquiring) {
        acquire(now, q, shutdown_ || emergency || stale || invalid ||
                        (kind_ == PolicyKind::start && options_.map == MapMode::reconstruction && !frame) ||
                        (kind_ == PolicyKind::ame2 && ame2_unready(now)));
        return;
    }
    if (shutdown_ && phase_ == Phase::high) { stopped_ = true; return; }

    if ((active || phase_ == Phase::sitting) && (emergency || invalid)) {
        const auto* reason = phase_ == Phase::folding ? "fold interrupted" :
                             emergency ? "remote L2+B" : "invalid LowState";
        damp(now, reason);
        if (return_after_sit_ || shutdown_) return_to_factory(now);
        return;
    }
    if (phase_ == Phase::sitting) {
        if (stale && !blind_sit_) {
            damp(now, "sit interrupted by stale LowState");
            if (return_after_sit_ || shutdown_) return_to_factory(now);
        } else {
            if (shutdown_) return_after_sit_ = true;
            interpolate(now, scheduled, state, grav, false);
        }
        return;
    }
    if (shutdown_) {
        if (active) {
            observer_.event(now, Event::exit_sit_down);
            return_after_sit_ = true;
            sit(now, q, stale);
        } else if (phase_ == Phase::damping) {
            return_to_factory(now);
        }
        return;
    }
    if (emergency) return;

    // Fresh depth is required to arm reconstruction. Loss during policy uses
    // the same controlled sit and mode return as a lost LowState stream.
    if (options_.map == MapMode::reconstruction && !frame) {
        if (active && kind_ == PolicyKind::start) {
            observer_.event(now, Event::depth_lost);
            return_after_sit_ = true;
            sit(now, q, stale);
            return;
        }
        // START+DOWN (AME-2) does not need the START depth.
        const bool ame2_restand = phase_ == Phase::damping && kind_ == PolicyKind::ame2 && (lie || state.app_restand);
        if ((phase_ == Phase::high || phase_ == Phase::damping) && !ame2_restand &&
            !pressed(keys, start_button | down_button)) return;
    }
    // AME-2 map or pose lost while START drives with it: the same controlled sit and return as a lost depth.
    if (active && kind_ == PolicyKind::ame2) {
        if (const auto* why = ame2_unready(now)) {
            observer_.event(now, Event::depth_lost, {why});
            return_after_sit_ = true;
            sit(now, q, stale);
            return;
        }
    }

    if (moving && stale) {
        damp(now, "factory move interrupted by stale LowState");
        return;
    }
    if (standing_up && stale) {
        damp(now, phase_ == Phase::folding ? "fold interrupted" : "stand-up interrupted");
        return;
    }
    if (phase_ == Phase::policy && stale) {
        if (!stale_since_) stale_since_ = now;
        if (now - *stale_since_ >= 1s) {
            observer_.event(now, Event::liveness_lost, {nullptr, seconds(now - *stale_since_)});
            return_after_sit_ = true;
            sit(now, q, true);
        } else {
            send(target_, kp, kd);
        }
        return;
    }
    stale_since_.reset();
    if (stale || invalid) return;
    if (phase_ == Phase::policy && grav[2] > -.5f) {
        if (!fall_since_) fall_since_ = now;
        if (now - *fall_since_ >= 500ms) {
            damp(now, "fall");
            observer_.event(now, Event::robot_fall, {nullptr, grav[2]});
            fall_recovery_ = true;
            return_to_factory(now);
            return;
        }
    } else if (moving && (grav[2] > move_spec(move_).fall_gz || std::abs(grav[1]) > .7f)) {
        if (!fall_since_) fall_since_ = now;
        if (now - *fall_since_ >= move_fall_hold) {
            damp(now, "fall during factory move");
            observer_.event(now, Event::move_fall, {move_spec(move_).name, grav[2]});
            observer_.event(now, Event::robot_fall, {nullptr, grav[2]});
            fall_recovery_ = true;
            return_to_factory(now);
            return;
        }
    } else {
        fall_since_.reset();
    }

    if (phase_ == Phase::damping && (state.app_restand || (lie && !lie_latched_))) {
        lie_latched_ = lie;
        if (kind_ == PolicyKind::ame2 && (refusal_ = ame2_unready(now))) return;
        app_started_ = state.app_restand;
        start(now, q, grav);
        if (phase_ == Phase::damping) app_started_ = false;
        return;
    }
    if (lie && !lie_latched_) {
        lie_latched_ = true;
        // While standing up, L2+A is ignored (L2+B still damps). Sit only from policy.
        if (phase_ == Phase::policy) { sit(now, q, false); return; }
    }
    if (move_key && !move_latched_) {
        move_latched_ = true;
        // Moves start only from policy. R1+B rises from a held dog sit. Presses during motion are dropped.
        const bool holding = phase_ == Phase::dog_sitting && move_ == Move::dog_sit &&
                             seconds(now - started_) >= dog_align + dog_sit_down.back().t;
        if (phase_ == Phase::policy) begin_move(now, *move_key, q);
        else if (holding && *move_key == Move::dog_sit) begin_move(now, Move::dog_rise, q);
    }
    if (phase_ == Phase::dog_sitting || phase_ == Phase::moving) {
        run_move(now, scheduled, state, grav);
        return;
    }
    const bool up_key = pressed(keys, start_button | up_button);
    if ((phase_ == Phase::high || phase_ == Phase::damping) && up_key) {
        const auto from = phase_;
        kind_ = PolicyKind::start;
        app_started_ = state.app_start;
        start(now, q, grav);
        if (phase_ == from) app_started_ = false;  // refused (tilted): nothing started
        return;
    }
    // START+UP while AME-2 walks: back to START, only when stopped.
    if (phase_ == Phase::policy && kind_ == PolicyKind::ame2 && up_key && !up_latched_) {
        up_latched_ = true;
        if (options_.map == MapMode::reconstruction && !frame) refusal_ = "depth_stale";
        else if (switch_policy(now, scheduled, PolicyKind::start)) return;
    }
    if (!up_key) up_latched_ = false;
    // START+DOWN: AME-2. From high or damping it stands up like START+UP; while START walks it switches
    // when stopped. Refused (AME2_UNAVAILABLE with the reason) without the model or a fresh map and pose.
    const bool down_key = pressed(keys, start_button | down_button);
    if (down_key && !ame2_latched_) {
        const bool idle = phase_ == Phase::high || phase_ == Phase::damping;
        const bool walking_start = phase_ == Phase::policy && kind_ == PolicyKind::start;
        if (idle || walking_start) {
            if (const auto* why = ame2_unready(now)) {
                observer_.event(now, Event::ame2_unavailable, {why});
                refusal_ = why;
            } else if (idle) {
                const auto from = phase_;
                const auto before = kind_;
                kind_ = PolicyKind::ame2;
                app_started_ = state.app_start;
                start(now, q, grav);
                if (phase_ == from) {   // refused (tilted)
                    app_started_ = false;
                    kind_ = before;
                }
                ame2_latched_ = true;
                return;
            } else if (switch_policy(now, scheduled, PolicyKind::ame2)) {
                ame2_latched_ = true;
                return;
            }
        }
    }
    ame2_latched_ = down_key;
    if (phase_ == Phase::policy || phase_ == Phase::damping) {
        if (handover_key && phase_ == Phase::policy &&
            (handover_latched_ || !still_since_ || now - *still_since_ < handover_still_hold)) {
            // Not stopped: ignore this press (release and press again once stopped). Policy keeps running below.
            if (!handover_latched_) observer_.event(now, Event::handover_refused, {"not_stopped"});
            handover_latched_ = true;
            refusal_ = "not_stopped";
        } else if (handover_key) {
            gait_ = pressed(keys, left_button) ? Gait::free_walk : Gait::classic;
            gait_under_stop_ = state.app_stop && !state.app_stop_pressed;
            gait_by_remote_ = !state.app_key;
            // Every factory gait change START begins is reported with its target and who pressed it (app-lx
            // 11/30 23:56): the result follows as FACTORY_GAIT, FACTORY_GAIT_FAILED or GAIT_CANCELLED.
            const bool classic = gait_ == Gait::classic;
            observer_.event(now, Event::gait_change, {state.app_key ? (classic ? "classic app" : "free_walk app")
                                                                    : (classic ? "classic remote" : "free_walk remote")});
            if (phase_ == Phase::policy) {
                return_after_sit_ = true;
                sit(now, q, false);
            } else {
                observer_.event(now, Event::factory_handover, {gait_ == Gait::free_walk ? "free_walk" : "classic"});
                return_to_factory(now);
            }
            return;
        }
    }
    if (phase_ == Phase::folding) {
        fold(now, state, grav);
        return;
    }
    if (phase_ == Phase::standing) {
        interpolate(now, scheduled, state, grav, true);
        return;
    }
    if (phase_ == Phase::policy && kind_ == PolicyKind::ame2) {
        collect(now);
        if (phase_ == Phase::policy) infer_ame2(now, scheduled, state, grav, q);
        if (phase_ == Phase::policy) send(target_, kp, kd);
        return;
    }
    if (phase_ == Phase::policy) {
        collect(now);
        if (phase_ == Phase::policy && options_.auto_map) {
            const auto& limits = map_switch_.limits();
            const bool slow = std::hypot(command_[0], command_[1]) < limits.slow_speed &&
                              std::abs(command_[2]) < limits.slow_turn && std::abs(state.gyro[2]) < limits.slow_turn;
            const auto filled = map_switch_.filled_s(now);
            if (map_switch_.update(now, depth_newest_, depth_link_, slow, map_hold_)) {
                memory_.set_mode(map_switch_.mode());
                map_why_ = map_switch_.reason();
                const bool on = map_switch_.mode() == MapMode::reconstruction;
                observer_.event(now, Event::map_switch,
                                {on ? "on" : "off", on ? filled : map_switch_.gap_s(now).value_or(-1)});
            }
        }
        if (phase_ == Phase::policy) infer(now, scheduled, state, grav, q, frame);
        if (phase_ == Phase::policy) send(target_, kp, kd);
    }
}


std::vector<float> Runner::hipan_obs(Tick now) const {
    const char* name = policy_name();
    if (!hipan_obs_at_ || !name || std::string_view(name) != "start" || now - *hipan_obs_at_ > 100ms) return {};
    return std::vector<float>(hipan_obs_.begin(), hipan_obs_.end());
}

}
