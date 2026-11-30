#include "foothold/ame2.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace foothold::ame2 {
namespace {
constexpr double pi = 3.14159265358979323846;
const float reject_logvar = static_cast<float>(std::log(15.0));   // fusion_v2 REJECT_LOGVAR as float32
const float fused_half = .5f * (fused_n - 1) * grid_res;           // fusion.py half
// torch.round: half to even, as the default floating-point rounding mode.
long nearest(float v) { return std::lrint(v); }
}

float yaw_of(const Quat& q) {
    const float w = q[0], x = q[1], y = q[2], z = q[3];
    return std::atan2(2.f * (w * z + x * y), 1.f - 2.f * (y * y + z * z));
}

const PropHist& History::push(const Vec3& gyro, const Vec3& gravity, const Joints& q, const Joints& dq,
                              const Joints& last_action) {
    std::array<float, prop_size> row{};
    for (int i = 0; i < 3; ++i) {
        row[i] = gyro[i];
        row[3 + i] = gravity[i];
    }
    for (int i = 0; i < 12; ++i) {
        row[6 + i] = q[i] - default_pose[i];
        row[18 + i] = dq[i];
        row[30 + i] = std::clamp(last_action[i], -last_action_clip, last_action_clip);
    }
    if (!filled_) {
        for (int r = 0; r < hist_rows; ++r) std::copy(row.begin(), row.end(), values_.begin() + r * prop_size);
        filled_ = true;
    } else {
        std::copy(values_.begin() + prop_size, values_.end(), values_.begin());
        std::copy(row.begin(), row.end(), values_.end() - prop_size);
    }
    return values_;
}

Joints action_targets(const Joints& action) {
    Joints out{};
    for (int i = 0; i < 12; ++i) out[i] = default_pose[i] + action_scale * action[i];
    return out;
}

Joystick joystick(std::optional<double> previous_heading, double yaw, const Axes& axes, double dt) {
    const double forward = std::clamp(axes[0], -1., 1.), lateral = std::clamp(axes[1], -1., 1.),
                 turn = std::clamp(axes[2], -1., 1.);
    if (!forward && !lateral && !turn) return {std::nullopt, {0, 0, 0, 1}};
    double heading = previous_heading.value_or(yaw) + turn * dt;
    const double error = std::clamp(std::atan2(std::sin(heading - yaw), std::cos(heading - yaw)), -pi / 3, pi / 3);
    heading = yaw + error;
    const double n = std::max(1., std::hypot(forward, lateral));
    return {heading, {forward / n, lateral / n, std::sin(error), std::cos(error)}};
}

std::array<double, 4> world_goal(double x, double y, double yaw, double goal_x, double goal_y, double heading) {
    const double dx = goal_x - x, dy = goal_y - y;
    double bx = std::cos(yaw) * dx + std::sin(yaw) * dy;
    double by = -std::sin(yaw) * dx + std::cos(yaw) * dy;
    const double distance = std::hypot(bx, by);
    if (distance > goal_limit) {
        // One rounding margin below the strict > 2 m observation threshold (ame2-adapter.js).
        const double scale = (goal_limit - 2.220446049250313e-16 * 2) / distance;
        bx *= scale;
        by *= scale;
    }
    const double error = heading - yaw;
    return {bx, by, std::sin(error), std::cos(error)};
}

std::array<double, 4> goal_observation(const std::array<double, 4>& command, double uniform01) {
    const double distance = std::hypot(command[0], command[1]);
    if (distance <= goal_limit) return command;
    const double yaw = uniform01 * 2 * pi - pi;
    return {command[0] * goal_limit / distance, command[1] * goal_limit / distance, std::sin(yaw), std::cos(yaw)};
}

Axes axes_from_want(const Wanted& want) {
    return {std::clamp(want[0] / (want[0] >= 0 ? 1.5 : 1.3), -1., 1.), std::clamp(want[1] / .8, -1., 1.),
            std::clamp(want[2] / 1.5, -1., 1.)};
}

void clear(Grid& grid) { grid.fill(empty_cell); }

void project(Grid& grid, const Point* points, std::size_t count, const Pose& base) {
    const float c = std::cos(base.yaw), s = std::sin(base.yaw);
    for (std::size_t k = 0; k < count; ++k) {
        const auto& p = points[k];
        if (!std::isfinite(p.x) || !std::isfinite(p.y) || !std::isfinite(p.z)) continue;
        const float dx = p.x - base.x, dy = p.y - base.y;
        const float lx = c * dx + s * dy, ly = -s * dx + c * dy, lz = p.z - base.z;
        const long i = nearest((lx - grid_x0) / grid_res), j = nearest((ly - grid_y0) / grid_res);
        if (i < 0 || i >= grid_nx || j < 0 || j >= grid_ny) continue;
        auto& cell = grid[i * grid_ny + j];
        const float z = std::clamp(lz, grid_z_min, grid_z_max);
        // An empty cell (-3) is below every clamped z, so the max replaces it.
        cell = std::max(cell, z);
    }
}

void FusedMap::reset(const Pose& pose) {
    prior_ = pose.z - h0;
    std::fill(mean_.begin(), mean_.end(), prior_);
    std::fill(var_.begin(), var_.end(), init_var);
    origin_[0] = std::nearbyint((pose.x - fused_half) / grid_res) * grid_res;
    origin_[1] = std::nearbyint((pose.y - fused_half) / grid_res) * grid_res;
    ready_ = true;
}

void FusedMap::recenter(const Pose& pose) {
    const float cx = origin_[0] + fused_half, cy = origin_[1] + fused_half;
    if (!(std::abs(pose.x - cx) > recenter_dist || std::abs(pose.y - cy) > recenter_dist)) return;
    const long sx = nearest((pose.x - cx) / grid_res), sy = nearest((pose.y - cy) / grid_res);
    prior_ = pose.z - h0;
    std::vector<float> mean(fused_n * fused_n), var(fused_n * fused_n);
    for (int i = 0; i < fused_n; ++i) {
        for (int j = 0; j < fused_n; ++j) {
            const long si = i + sx, sj = j + sy;
            const bool ok = si >= 0 && si < fused_n && sj >= 0 && sj < fused_n;
            mean[i * fused_n + j] = ok ? mean_[si * fused_n + sj] : prior_;
            var[i * fused_n + j] = ok ? var_[si * fused_n + sj] : init_var;
        }
    }
    mean_.swap(mean);
    var_.swap(var);
    origin_[0] += sx * grid_res;
    origin_[1] += sy * grid_res;
}

template<class Take>
void FusedMap::fuse(const Grid& elevation, const Grid& logvar, const Pose& pose, Take take) {
    recenter(pose);
    const float c = std::cos(pose.yaw), s = std::sin(pose.yaw);
    for (int i = 0; i < fused_n; ++i) {
        const float dx = origin_[0] + i * grid_res - pose.x;
        for (int j = 0; j < fused_n; ++j) {
            const float dy = origin_[1] + j * grid_res - pose.y;
            const long li = nearest((c * dx + s * dy - grid_x0) / grid_res);
            const long lj = nearest((-s * dx + c * dy - grid_y0) / grid_res);
            const auto at = i * fused_n + j;
            if (li < 0 || li >= grid_nx || lj < 0 || lj >= grid_ny) {
                take(false, 0.f);   // keeps the draw sequence aligned with one draw per world cell
                continue;
            }
            const float meas = elevation[li * grid_ny + lj] + pose.z;
            const float lv = logvar[li * grid_ny + lj];
            const float p_old = var_[at];
            const float r_eff = std::max(std::exp(lv), tau_min * p_old);
            const bool rejected = !(lv < reject_logvar);   // NaN counts as rejected
            const bool allowed = !rejected && std::isfinite(meas) &&
                                 (r_eff < (1.f + tau_min) * p_old || r_eff < sure_var);
            if (take(allowed, p_old / (p_old + r_eff))) {
                mean_[at] = meas;
                var_[at] = r_eff;
            }
        }
    }
}

void FusedMap::update(const Grid& elevation, const Grid& logvar, const Pose& pose, std::mt19937& rng) {
    std::uniform_real_distribution<float> draw(0.f, 1.f);
    fuse(elevation, logvar, pose, [&](bool allowed, float p) { return draw(rng) < p && allowed; });
}

void FusedMap::update_deterministic(const Grid& elevation, const Grid& logvar, const Pose& pose) {
    fuse(elevation, logvar, pose, [](bool allowed, float p) { return allowed && p >= .5f; });
}

void FusedMap::read(const Pose& pose, NeuralMap& out) const {
    const float c = std::cos(pose.yaw), s = std::sin(pose.yaw);
    for (int i = 0; i < map_nx; ++i) {
        const float px = map_x0 + map_res * i;
        for (int j = 0; j < map_ny; ++j) {
            const float py = map_y0 + map_res * j;
            const float u = (pose.x + c * px - s * py - origin_[0]) / grid_res;
            const float v = (pose.y + s * px + c * py - origin_[1]) / grid_res;
            const long ni = nearest(u), nj = nearest(v);
            const bool inside = ni >= 0 && ni < fused_n && nj >= 0 && nj < fused_n;
            const float mean = (inside ? mean_[ni * fused_n + nj] : prior_) - pose.z;
            const float var = inside ? var_[ni * fused_n + nj] : init_var;
            float* cell = &out[(i * map_ny + j) * 4];
            cell[0] = px;
            cell[1] = py;
            cell[2] = std::clamp(mean + h0, -1.5f, 1.5f);
            cell[3] = .5f * std::log(std::clamp(var, .01f, 2.f)) + .5f;
        }
    }
}

void Pipeline::infer(const Job& job, Joints& actions) {
    if (job.reset) map_.reset(job.pose);
    if (!map_.ready()) throw std::logic_error("AME-2 map used before a reset");
    if (job.frame) {
        nets_.mapper(job.frame->grid, elevation_, logvar_);
        map_.update(elevation_, logvar_, job.frame->pose, rng_);
    }
    map_.read(job.pose, neural_);
    nets_.policy(neural_, job.hist, job.cmds, actions);
}

}
