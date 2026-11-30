// AME-2 inputs without ONNX Runtime: joint order, prop_hist, action targets, local grid, fused map,
// policy map read, and the pipeline order. Values follow CONTRACT.md §0b · §3.3-3.6 and the training
// code grid.py · fusion.py · fusion_v2.py.
#include "foothold/ame2.hpp"

#include <cmath>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

using namespace foothold;
using namespace foothold::ame2;

namespace {
int failures = 0;
void check(bool ok, const std::string& what) {
    if (!ok) {
        std::cerr << "FAIL: " << what << '\n';
        ++failures;
    }
}
bool near(double a, double b, double tol = 1e-6) { return std::abs(a - b) <= tol; }

void joint_order() {
    // Unitree SDK motor order (FR, FL, RR, RL; hip thigh calf) -> Isaac order (hips, thighs, calves; FL FR RL RR).
    const char* sdk[12]{"FR_hip", "FR_thigh", "FR_calf", "FL_hip", "FL_thigh", "FL_calf",
                        "RR_hip", "RR_thigh", "RR_calf", "RL_hip", "RL_thigh", "RL_calf"};
    const char* isaac[12]{"FL_hip", "FR_hip", "RL_hip", "RR_hip", "FL_thigh", "FR_thigh",
                          "RL_thigh", "RR_thigh", "FL_calf", "FR_calf", "RL_calf", "RR_calf"};
    Joints index{};
    for (int i = 0; i < 12; ++i) index[i] = float(i);
    const auto policy = to_policy(index);
    for (int i = 0; i < 12; ++i)
        check(std::string(sdk[int(policy[i])]) == isaac[i], std::string("Isaac slot ") + isaac[i]);
    const auto back = to_sdk(policy);
    for (int i = 0; i < 12; ++i) check(back[i] == index[i], "to_sdk inverts to_policy");
    // CONTRACT §0a default pose in the Isaac order is the runner's default_pose.
    const Joints contract{.1f, -.1f, .1f, -.1f, .8f, .8f, 1, 1, -1.5f, -1.5f, -1.5f, -1.5f};
    check(contract == default_pose, "default pose");
}

void history() {
    History h;
    const Vec3 gyro{.1f, .2f, .3f}, grav{0, 0, -1};
    Joints q = default_pose, dq{}, last{};
    q[0] += .05f;
    dq[11] = 2.f;
    last[3] = 60.f;
    last[4] = -70.f;
    last[5] = 1.25f;
    const auto& first = h.push(gyro, grav, q, dq, last);
    for (int r = 0; r < hist_rows; ++r) {
        const float* row = &first[r * prop_size];
        check(row[0] == .1f && row[2] == .3f && row[5] == -1.f, "gyro and gravity columns");
        check(near(row[6], .05) && row[7] == 0.f, "q - default columns");
        check(row[29] == 2.f, "dq column");
        check(row[33] == 50.f && row[34] == -50.f && row[35] == 1.25f, "last action clipped to ±50");
    }
    Joints zero{};
    const auto& second = h.push(gyro, grav, default_pose, dq, zero);
    check(second[19 * prop_size + 33] == 0.f, "newest row last");
    check(second[18 * prop_size + 33] == 50.f && second[0 * prop_size + 33] == 50.f, "older rows shift forward");
    for (int k = 0; k < 19; ++k) h.push(gyro, grav, default_pose, dq, zero);
    check(h.values()[0 * prop_size + 33] == 0.f, "the first row leaves after 20 pushes");
    h.reset();
    const auto& again = h.push(gyro, grav, q, dq, last);
    check(again[0 * prop_size + 33] == 50.f, "reset refills all 20 rows");
}

void targets() {
    Joints a{};
    a[0] = 2.f;
    a[8] = -4.f;
    const auto t = action_targets(a);
    check(near(t[0], .6) && near(t[8], -2.5) && t[1] == default_pose[1], "target = default + 0.25 a");
}

void axes() {
    const auto full = axes_from_want({1.5, .8, 1.5});
    check(full[0] == 1 && full[1] == 1 && full[2] == 1, "full stick = full axes");
    const auto back = axes_from_want({-1.3, -.8, -1.5});
    check(back[0] == -1 && back[1] == -1 && back[2] == -1, "full back");
    check(axes_from_want({.75, 0, 0})[0] == .5, "fwd_max cap kept (0.75 m/s = half axis)");
    check(axes_from_want({0, 0, 0}) == Axes{0, 0, 0}, "neutral want = neutral axes");
}

void grid() {
    Grid g;
    clear(g);
    for (float v : g) check(v == empty_cell, "cleared grid is empty");
    const Pose base{10.f, -2.f, .3f, 0.f};
    // cell i: round((x + 0.70) / 0.04); (0, 0) is x -0.70, y -0.94.
    std::vector<Point> pts{
        {10.f - .70f, -2.f - .94f, .3f - .27f},     // cell (0, 0), z -0.27
        {10.f - .70f, -2.f - .94f, .3f - .10f},     // same cell, higher wins
        {10.f + .02f, -2.f, .3f + 5.f},             // x 0.02 -> i 18, clamped to 1.0
        {10.f + 1.95f, -2.f, .3f},                  // i = round(66.25) = 66: out of range
        {10.f, -2.f, NAN},                          // invalid
        {10.f + .10f, -2.f + .30f, .3f - 9.f},      // clamped to -1.5
    };
    project(g, pts.data(), pts.size(), base);
    check(near(g[0], -.10), "max z per cell");
    const int y0 = int(std::lrint((0.f - grid_y0) / grid_res));   // 23.5 -> 24 (half to even)
    check(y0 == 24, "half to even cell index");
    check(g[18 * grid_ny + y0] == 1.f, "z clamped to 1");
    check(near(g[20 * grid_ny + int(std::lrint((.30f - grid_y0) / grid_res))], -1.5), "z clamped to -1.5");
    int filled = 0;
    for (float v : g) filled += v != empty_cell;
    check(filled == 3, "invalid and out-of-range points dropped");
    // Yaw: a base facing world +y has its left (+y) along world -x, so world (-0.10, 1.02) is
    // local (1.02, 0.10) -> cell (43, 26).
    Grid r;
    clear(r);
    const Point ahead{-.10f, 1.02f, 0.f};
    project(r, &ahead, 1, Pose{0, 0, 0, float(M_PI / 2)});
    check(r[43 * grid_ny + 26] == 0.f, "base-yaw frame");
}

void fused() {
    FusedMap map;
    const Pose pose{1.f, 2.f, .30f, .4f};
    map.reset(pose);
    NeuralMap nm;
    map.read(pose, nm);
    for (int i = 0; i < map_nx; ++i) {
        for (int j = 0; j < map_ny; ++j) {
            const float* c = &nm[(i * map_ny + j) * 4];
            check(near(c[0], map_x0 + map_res * i) && near(c[1], map_y0 + map_res * j), "x outer, y inner channels");
            check(near(c[2], 0.), "prior reads z = 0 at the reset height");
            check(near(c[3], .5 * std::log(2.) + .5), "prior u = 0.8466");
        }
    }
    // Flat ground 0.30 below the base with logvar ln(0.01): every covered cell takes it at once.
    Grid elevation, logvar;
    elevation.fill(-.30f);
    logvar.fill(std::log(.01f));
    map.update_deterministic(elevation, logvar, pose);
    map.read(pose, nm);
    for (int k = 0; k < map_nx * map_ny; ++k) {
        check(near(nm[k * 4 + 2], -.03, 1e-5), "fused flat ground: z = -0.30 + 0.27");
        // R_eff = max(0.01, 0.5 * 10) = 5 (tau_min), u clipped at variance 2.
        check(near(nm[k * 4 + 3], .5 * std::log(2.) + .5, 1e-6), "first write variance 5");
    }
    // Each further write halves the variance (R_eff = 0.5 P): 10 / 2^9 after nine writes.
    for (int k = 0; k < 8; ++k) map.update_deterministic(elevation, logvar, pose);
    map.read(pose, nm);
    check(near(nm[3], .5 * std::log(10. / 512.) + .5, 1e-5), "variance halves per write");
    // Rejection (fusion_v2): logvar >= ln 15 never writes, NaN neither.
    FusedMap fresh;
    fresh.reset(pose);
    Grid high, reject;
    high.fill(.5f);
    reject.fill(std::log(15.f));
    fresh.update_deterministic(high, reject, pose);
    reject.fill(NAN);
    fresh.update_deterministic(high, reject, pose);
    fresh.read(pose, nm);
    check(near(nm[2], 0.), "logvar >= ln 15 or NaN is not written");
    // Recenter: a box written 0.5 m ahead keeps its world height after the base walks onto it.
    FusedMap move;
    move.reset(Pose{0, 0, .3f, 0});
    Grid box;
    box.fill(-.30f);
    for (int i = 28; i <= 32; ++i)
        for (int j = 0; j < grid_ny; ++j) box[i * grid_ny + j] = -.10f;   // x 0.42-0.58: 20 cm up
    move.update_deterministic(box, logvar, Pose{0, 0, .3f, 0});
    Grid none;
    none.fill(std::log(20.f));   // rejected: only recenters
    const Pose there{.5f, 0, .3f, 0};
    move.update_deterministic(box, none, there);
    // The reset origin is -2.40 (lattice of 4 cm), so the centre is -0.02 and the shift round(0.52 / 0.04) = 13.
    check(near(move.origin_x(), -2.4f + 13 * .04f, 1e-5), "recentered by whole cells");
    move.read(there, nm);
    const int bi = 7, bj = 6;   // policy cell (0, 0) under the base
    check(near(nm[(bi * map_ny + bj) * 4 + 2], .2 - .3 + .27, 1e-5), "box height kept across recenter");
    check(near(nm[(0 * map_ny + bj) * 4 + 2], -.03, 1e-5), "ground behind kept across recenter");
    // A cell that entered the map at the recenter holds the prior (current height - 0.27).
    check(near(move.mean(fused_n - 1, 60), .3f - h0, 1e-6) && move.var(fused_n - 1, 60) == init_var, "new cells hold the prior");
}

// Pipeline order (CONTRACT §5a): reset -> mapper -> fuse -> read -> policy.
struct Fake final : Networks {
    std::vector<std::string> calls;
    NeuralMap seen{};
    void policy(const NeuralMap& map, const PropHist&, const Cmds& cmds, Joints& actions) override {
        calls.push_back("policy");
        seen = map;
        actions.fill(cmds[0]);
    }
    void mapper(const Grid& grid, Grid& elevation, Grid& logvar) override {
        calls.push_back("mapper");
        elevation = grid;
        logvar.fill(std::log(.01f));
    }
};

void pipeline() {
    Fake nets;
    Pipeline p(nets);
    Job job;
    job.cmds = {.5f, 0, 0, 1};
    job.pose = {0, 0, .3f, 0};
    Joints a{};
    bool threw = false;
    try { p.infer(job, a); } catch (const std::logic_error&) { threw = true; }
    check(threw && nets.calls.empty(), "no policy before a map reset");
    job.reset = true;
    job.frame = Frame{1, {}, job.pose};
    job.frame->grid.fill(-.30f);
    p.infer(job, a);
    check((nets.calls == std::vector<std::string>{"mapper", "policy"}), "mapper before policy");
    check(a[0] == .5f, "policy output returned");
    // Fused with the random win test: p = 10 / 15 per cell, so most cells hold the ground now.
    int ground = 0;
    for (int k = 0; k < map_nx * map_ny; ++k) ground += near(nets.seen[k * 4 + 2], -.03, 1e-5);
    check(ground > map_nx * map_ny / 2 && ground < map_nx * map_ny, "random winner rule (about 2/3 taken)");
}
}

int main() {
    joint_order();
    history();
    targets();
    axes();
    grid();
    fused();
    pipeline();
    if (failures) {
        std::cerr << failures << " failures\n";
        return 1;
    }
    std::cout << "ame2 inputs: all checks passed\n";
}
