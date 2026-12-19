// AME-2 ONNX parity in C++: the PR #955 policy and mapper on the lead-lx Orin test vectors
// (/home/jay/data/foothold/ame2-orin-vectors-1130/vectors, not in the repository). Pass: action max
// |C++ - answer| <= 1e-4, elevation <= 1 mm, rejection (logvar >= ln 15) flips 0. Exit 77 = skipped.
#include "foothold/ame2_ort.hpp"
#include "npz.hpp"

#include <algorithm>
#include <cmath>
#include <iostream>

using namespace foothold::ame2;
using foothold::Joints;

int main(int argc, char** argv) {
    if (argc != 2) {
        std::cerr << "usage: ame2_vectors VECTOR_DIR\n";
        return 2;
    }
    const std::filesystem::path dir = argv[1];
    if (!std::filesystem::exists(dir / "policy_stairs.npz")) {
        std::cout << "SKIP: no AME-2 vectors in " << dir << '\n';
        return 77;
    }
    try {
        Model model(dir);
        const float reject = static_cast<float>(std::log(15.0));
        bool ok = true;
        for (const char* tag : {"flat_standin_rough4", "stairs"}) {
            auto p = read_npz(dir / (std::string("policy_") + tag + ".npz"));
            auto m = read_npz(dir / (std::string("mapper_") + tag + ".npz"));
            const auto steps = p.at("actions").shape.at(0), frames = m.at("grid").shape.at(0);
            if (p.at("neural_map").data.size() != steps * map_nx * map_ny * 4 || p.at("prop_hist").data.size() != steps * 840 ||
                p.at("cmds").data.size() != steps * 4 || m.at("elevation").data.size() != frames * grid_nx * grid_ny)
                throw std::runtime_error("unexpected vector shapes");
            double da = 0, de = 0, dl = 0;
            int flips = 0;
            for (std::size_t s = 0; s < steps; ++s) {
                NeuralMap map;
                PropHist hist;
                Cmds cmds;
                Joints actions;
                std::copy_n(p["neural_map"].data.begin() + s * map.size(), map.size(), map.begin());
                std::copy_n(p["prop_hist"].data.begin() + s * hist.size(), hist.size(), hist.begin());
                std::copy_n(p["cmds"].data.begin() + s * 4, 4, cmds.begin());
                model.policy(map, hist, cmds, actions);
                for (int i = 0; i < 12; ++i) {
                    const double d = std::abs(double(actions[i]) - p["actions"].data[s * 12 + i]);
                    da = std::isfinite(d) ? std::max(da, d) : INFINITY;
                }
            }
            for (std::size_t k = 0; k < frames; ++k) {
                Grid grid, elevation, logvar;
                std::copy_n(m["grid"].data.begin() + k * grid.size(), grid.size(), grid.begin());
                model.mapper(grid, elevation, logvar);
                for (std::size_t c = 0; c < grid.size(); ++c) {
                    const float e = m["elevation"].data[k * grid.size() + c], l = m["logvar"].data[k * grid.size() + c];
                    const double d1 = std::abs(double(elevation[c]) - e), d2 = std::abs(double(logvar[c]) - l);
                    de = std::isfinite(d1) ? std::max(de, d1) : INFINITY;
                    dl = std::isfinite(d2) ? std::max(dl, d2) : INFINITY;
                    flips += (logvar[c] >= reject) != (l >= reject);
                }
            }
            const bool good = da <= 1e-4 && de <= 1e-3 && std::isfinite(dl) && flips == 0;
            ok = ok && good;
            std::cout << tag << ": steps " << steps << " frames " << frames << " action_max_abs " << da
                      << " elevation_max_abs_mm " << de * 1e3 << " logvar_max_abs " << dl << " rejection_flips "
                      << flips << (good ? " PASS" : " FAIL") << '\n';
        }
        return ok ? 0 : 1;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
