// Reads command cases on stdin and prints the C++ result per line (driven by ame2_js_parity.mjs).
//   J prev|nan yaw forward lateral turn dt -> heading|nan c0 c1 c2 c3   (ame2Joystick)
//   W x y yaw goal_x goal_y heading        -> c0 c1 c2 c3              (ame2WorldGoal)
//   O c0 c1 c2 c3 u                        -> c0 c1 c2 c3              (ame2GoalObservation, Math.random = u)
//   Y w x y z                              -> yaw                      (yawOf, float32 in C++)
//   G x y z yaw n p1x p1y p1z ...          -> 66 * 48 cells (x outer)  (project, ame2_bridge.py parity)
#include "foothold/ame2.hpp"

#include <cmath>
#include <cstdio>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace foothold::ame2;

int main() {
    std::string line;
    const auto print = [](const std::array<double, 4>& c) {
        std::printf(" %.17g %.17g %.17g %.17g\n", c[0], c[1], c[2], c[3]);
    };
    while (std::getline(std::cin, line)) {
        std::istringstream in(line);
        char kind;
        in >> kind;
        if (kind == 'J') {
            std::string prev;
            double yaw, f, l, t, dt;
            in >> prev >> yaw >> f >> l >> t >> dt;
            std::optional<double> heading;
            if (prev != "nan") heading = std::stod(prev);
            const auto out = joystick(heading, yaw, {f, l, t}, dt);
            if (out.heading) std::printf("%.17g", *out.heading);
            else std::printf("nan");
            print(out.command);
        } else if (kind == 'W') {
            double x, y, yaw, gx, gy, heading;
            in >> x >> y >> yaw >> gx >> gy >> heading;
            std::printf("W");
            print(world_goal(x, y, yaw, gx, gy, heading));
        } else if (kind == 'O') {
            std::array<double, 4> c;
            double u;
            in >> c[0] >> c[1] >> c[2] >> c[3] >> u;
            std::printf("O");
            print(goal_observation(c, u));
        } else if (kind == 'Y') {
            foothold::Quat q;
            in >> q[0] >> q[1] >> q[2] >> q[3];
            std::printf("%.9g\n", double(yaw_of(q)));
        } else if (kind == 'G') {
            Pose base;
            std::size_t n;
            in >> base.x >> base.y >> base.z >> base.yaw >> n;
            std::vector<Point> points(n);
            for (auto& p : points) in >> p.x >> p.y >> p.z;
            Grid grid;
            clear(grid);
            project(grid, points.data(), points.size(), base);
            for (std::size_t k = 0; k < grid.size(); ++k) std::printf(k ? " %.9g" : "%.9g", double(grid[k]));
            std::printf("\n");
        } else {
            return 2;
        }
    }
    return 0;
}
