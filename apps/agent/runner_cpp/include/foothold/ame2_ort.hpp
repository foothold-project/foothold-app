#pragma once

#include "foothold/ame2.hpp"

#include <filesystem>
#include <memory>

namespace foothold::ame2 {

// ame2-m20000.onnx and ame2-m20000_mapper.onnx from one folder, both checked against the contract
// SHA-256 and tensor names, shapes and types before use. CPU, two intra-op threads (as START).
class Model final : public Networks {
public:
    explicit Model(const std::filesystem::path& folder);
    ~Model() override;
    void policy(const NeuralMap&, const PropHist&, const Cmds&, Joints& actions) override;
    void mapper(const Grid& grid, Grid& elevation, Grid& logvar) override;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}
