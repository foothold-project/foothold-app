#include "foothold/ame2_ort.hpp"
#include "foothold/ort_policy.hpp"

#include <onnxruntime_cxx_api.h>

#include <algorithm>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace foothold::ame2 {
namespace {
// PR #955 bundle (CONTRACT.md §0a).
constexpr auto policy_file = "ame2-m20000.onnx", mapper_file = "ame2-m20000_mapper.onnx";
constexpr auto policy_sha = "9349fd6c7af1afbf430f9a0a89678432b5dd6497ac2d5178868d3eb2b904fdb0";
constexpr auto mapper_sha = "8d726de016460f5c4911204116ff4828105c84e80e2bb4d8d71f58f0bb3274d8";

struct Spec {
    const char* name;
    std::vector<int64_t> shape;
};
const std::vector<Spec> policy_in{{"neural_map", {1, map_nx, map_ny, 4}}, {"prop_hist", {1, hist_rows, prop_size}},
                                  {"cmds", {1, 4}}};
const std::vector<Spec> policy_out{{"actions", {1, 12}}, {"attn_out", {1, 96}}, {"global_feat", {1, 64}}};
const std::vector<Spec> mapper_in{{"grid", {1, 1, grid_nx, grid_ny}}};
const std::vector<Spec> mapper_out{{"elevation", {1, 1, grid_nx, grid_ny}}, {"logvar", {1, 1, grid_nx, grid_ny}}};

std::filesystem::path verified(const std::filesystem::path& folder, const char* file, const char* want) {
    const auto path = folder / file;
    if (sha256(path) != want) throw std::runtime_error(std::string("AME-2 model SHA-256 differs from contract: ") + file);
    return path;
}

Ort::SessionOptions options() {
    Ort::SessionOptions result;
    result.SetIntraOpNumThreads(2);
    result.SetInterOpNumThreads(1);
    result.SetExecutionMode(ORT_SEQUENTIAL);
    return result;
}

void check(Ort::Session& session, const std::vector<Spec>& in, const std::vector<Spec>& out) {
    Ort::AllocatorWithDefaultOptions alloc;
    if (session.GetInputCount() != in.size() || session.GetOutputCount() != out.size())
        throw std::runtime_error("AME-2 model tensor count differs from contract");
    for (int input = 0; input < 2; ++input) {
        const auto& specs = input ? in : out;
        for (std::size_t i = 0; i < specs.size(); ++i) {
            const auto name = input ? session.GetInputNameAllocated(i, alloc) : session.GetOutputNameAllocated(i, alloc);
            const auto type = input ? session.GetInputTypeInfo(i) : session.GetOutputTypeInfo(i);
            const auto info = type.GetTensorTypeAndShapeInfo();   // a view into `type`
            if (std::string_view(name.get()) != specs[i].name || info.GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT ||
                info.GetShape() != specs[i].shape)
                throw std::runtime_error(std::string("AME-2 model tensor differs from contract: ") + specs[i].name);
        }
    }
}

template<class T>
Ort::Value tensor(const Ort::MemoryInfo& memory, const Spec& spec, T& data) {
    return Ort::Value::CreateTensor<float>(memory, data.data(), data.size(), spec.shape.data(), spec.shape.size());
}
}

struct Model::Impl {
    Ort::Env env{ORT_LOGGING_LEVEL_WARNING, "foothold-ame2"};
    Ort::Session policy, mapper;
    Ort::MemoryInfo cpu = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    Ort::RunOptions run;
    NeuralMap map{};
    PropHist hist{};
    Cmds cmds{};
    Joints actions{};
    std::array<float, 96> attn{};
    std::array<float, 64> global{};
    Grid grid{}, elevation{}, logvar{};
    std::array<Ort::Value, 3> policy_inputs, policy_outputs;
    std::array<Ort::Value, 1> mapper_inputs;
    std::array<Ort::Value, 2> mapper_outputs;

    explicit Impl(const std::filesystem::path& folder)
        : policy(env, verified(folder, policy_file, policy_sha).c_str(), options()),
          mapper(env, verified(folder, mapper_file, mapper_sha).c_str(), options()),
          policy_inputs{tensor(cpu, policy_in[0], map), tensor(cpu, policy_in[1], hist), tensor(cpu, policy_in[2], cmds)},
          policy_outputs{tensor(cpu, policy_out[0], actions), tensor(cpu, policy_out[1], attn), tensor(cpu, policy_out[2], global)},
          mapper_inputs{tensor(cpu, mapper_in[0], grid)},
          mapper_outputs{tensor(cpu, mapper_out[0], elevation), tensor(cpu, mapper_out[1], logvar)} {
        check(policy, policy_in, policy_out);
        check(mapper, mapper_in, mapper_out);
    }
};

Model::Model(const std::filesystem::path& folder) : impl_(std::make_unique<Impl>(folder)) {}
Model::~Model() = default;

void Model::policy(const NeuralMap& map, const PropHist& hist, const Cmds& cmds, Joints& actions) {
    static constexpr const char* in[]{"neural_map", "prop_hist", "cmds"};
    static constexpr const char* out[]{"actions", "attn_out", "global_feat"};
    auto& m = *impl_;
    m.map = map;
    m.hist = hist;
    m.cmds = cmds;
    m.policy.Run(m.run, in, m.policy_inputs.data(), 3, out, m.policy_outputs.data(), 3);
    actions = m.actions;
}

void Model::mapper(const Grid& grid, Grid& elevation, Grid& logvar) {
    static constexpr const char* in[]{"grid"};
    static constexpr const char* out[]{"elevation", "logvar"};
    auto& m = *impl_;
    m.grid = grid;
    m.mapper.Run(m.run, in, m.mapper_inputs.data(), 1, out, m.mapper_outputs.data(), 2);
    elevation = m.elevation;
    logvar = m.logvar;
}

}
