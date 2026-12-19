#pragma once
// AME-2 student policy (ame2-m20000) inputs, map and command, without ONNX Runtime.
// Contract: ame2-m20000 CONTRACT.md (§3.4 prop_hist, §3.5 cmds, §3.6 map) and the training code
// mapping/grid.py · fusion.py (md5 95783d70) · fusion_v2.py. Joystick and world goal: the app's
// mobile/sim/ame2-adapter.js (ame2Joystick · ame2WorldGoal · ame2GoalObservation).

#include "foothold/core.hpp"

#include <array>
#include <cstdint>
#include <optional>
#include <random>
#include <vector>

namespace foothold::ame2 {

constexpr int hist_rows = 20, prop_size = 42;
constexpr int map_nx = 29, map_ny = 13;
constexpr float map_res = .06f, map_x0 = -.42f, map_y0 = -.36f;
constexpr int grid_nx = 66, grid_ny = 48;
constexpr float grid_res = .04f, grid_x0 = -.70f, grid_y0 = -.94f;
constexpr float empty_cell = -3.f, grid_z_min = -1.5f, grid_z_max = 1.f;
constexpr float h0 = .27f;                 // nominal standing height (prior and policy z offset)
constexpr int fused_n = 120;               // round(4.8 / 0.04)
constexpr float init_var = 10.f, tau_min = .5f, sure_var = .04f, recenter_dist = .12f;
constexpr float action_scale = .25f, last_action_clip = 50.f;
constexpr double goal_limit = 2.;          // observations.py: a goal farther than this is shortened

using PropHist = std::array<float, hist_rows * prop_size>;
using Cmds = std::array<float, 4>;
using NeuralMap = std::array<float, map_nx * map_ny * 4>;
using Grid = std::array<float, grid_nx * grid_ny>;
using Axes = std::array<double, 3>;        // forward, lateral (left +), turn (left +), each -1..1

// Absolute pose of the base in the odometry frame: x, y, z in m, yaw in rad.
struct Pose {
    float x = 0, y = 0, z = 0, yaw = 0;
};
struct Point {
    float x, y, z;
};

// yaw of a w, x, y, z quaternion (runtime.py yaw_of, ame2-adapter.js yawOf).
float yaw_of(const Quat&);

// prop_hist [20, 42]: oldest row first. One row = gyro 3 · gravity 3 · q - default 12 · dq 12 ·
// clip(last adopted raw action, ±50) 12, joints in the policy (Isaac) order. The first row after a
// reset fills all 20 rows.
class History {
public:
    void reset() { filled_ = false; }
    const PropHist& push(const Vec3& gyro, const Vec3& gravity, const Joints& q, const Joints& dq,
                         const Joints& last_action);
    const PropHist& values() const { return values_; }

private:
    bool filled_ = false;
    PropHist values_{};
};

// Joint targets of a raw action: default + 0.25 a (policy order).
Joints action_targets(const Joints& action);

// ame2Joystick: a fresh body-frame goal up to 1 m each tick; the heading integrates the turn axis
// and stays within ±π/3 of the body yaw. All-neutral axes: no heading, command [0, 0, 0, 1].
struct Joystick {
    std::optional<double> heading;
    std::array<double, 4> command;
};
Joystick joystick(std::optional<double> previous_heading, double yaw, const Axes& axes, double dt = .02);

// ame2WorldGoal: a world goal in the body-yaw frame, shortened just below 2 m.
std::array<double, 4> world_goal(double x, double y, double yaw, double goal_x, double goal_y, double heading);

// ame2GoalObservation (observations.py:296-340): beyond 2 m (strict) the goal is shortened to 2 m
// and the yaw error is a fresh uniform draw in [-π, π]. `uniform01` is a draw in [0, 1).
std::array<double, 4> goal_observation(const std::array<double, 4>& command, double uniform01);

// Remote / app velocity (core.cpp remote_want scale) as joystick axes: forward 1.5 m/s (backward 1.3),
// lateral 0.8 m/s and turn 1.5 rad/s are full deflection. --fwd-max therefore still caps forward.
Axes axes_from_want(const Wanted&);

// grid.py project_points: points in the odometry frame -> body-yaw frame max-z grid (66 x 48, 4 cm),
// z = point z - base z clamped to [-1.5, 1], empty cells -3. Adds into `grid` (cellwise max), so two
// sensors build one grid by calling it twice on one cleared grid.
void clear(Grid&);
void project(Grid&, const Point* points, std::size_t count, const Pose& base);

// fusion.py GlobalMap with fusion_v2 absolute rejection (logvar >= ln 15), one robot.
class FusedMap {
public:
    void reset(const Pose&);
    // Fuse one mapper output (heights relative to the base, in the base-yaw frame at `pose`).
    // rng draws the win test (float in [0, 1)); deterministic: take when the win probability is >= 0.5.
    void update(const Grid& elevation, const Grid& logvar, const Pose& pose, std::mt19937& rng);
    void update_deterministic(const Grid& elevation, const Grid& logvar, const Pose& pose);
    // neural_map [29, 13, 4] (x outer): x, y, clip(height - base z + 0.27, ±1.5), 0.5 ln(clip(var, .01, 2)) + .5.
    void read(const Pose&, NeuralMap&) const;
    bool ready() const { return ready_; }
    float mean(int i, int j) const { return mean_[i * fused_n + j]; }
    float var(int i, int j) const { return var_[i * fused_n + j]; }
    float origin_x() const { return origin_[0]; }
    float origin_y() const { return origin_[1]; }

private:
    void recenter(const Pose&);
    template<class Take> void fuse(const Grid& elevation, const Grid& logvar, const Pose& pose, Take take);
    bool ready_ = false;
    std::array<float, 2> origin_{};
    float prior_ = 0;
    std::vector<float> mean_ = std::vector<float>(fused_n * fused_n), var_ = std::vector<float>(fused_n * fused_n);
};

// The two networks. Ame2Model (ame2_ort.hpp) runs them with ONNX Runtime; tests use fakes.
class Networks {
public:
    virtual ~Networks() = default;
    virtual void policy(const NeuralMap&, const PropHist&, const Cmds&, Joints& actions) = 0;
    virtual void mapper(const Grid& grid, Grid& elevation, Grid& logvar) = 0;
};

// A new map frame: the 66 x 48 grid built at `pose`.
struct Frame {
    std::uint64_t seq = 0;
    Grid grid{};
    Pose pose;
};

// One policy step for the worker thread.
struct Job {
    PropHist hist{};
    Cmds cmds{};
    Pose pose;
    bool reset = false;            // new policy session: rebuild the fused map at `pose` first
    std::optional<Frame> frame;    // fuse this frame (mapper) before reading the policy map
};

// Fused map state and the step order of CONTRACT §5a: [reset] -> [mapper + fuse] -> read -> policy.
class Pipeline {
public:
    explicit Pipeline(Networks& nets, std::uint32_t seed = 0x5eed) : nets_(nets), rng_(seed) {}
    void infer(const Job&, Joints& actions);
    const FusedMap& map() const { return map_; }
    const NeuralMap& neural_map() const { return neural_; }

private:
    Networks& nets_;
    FusedMap map_;
    std::mt19937 rng_;
    NeuralMap neural_{};
    Grid elevation_{}, logvar_{};
};

}
