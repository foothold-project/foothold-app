#pragma once

#include "foothold/runner.hpp"

#include <filesystem>
#include <memory>
#include <string>

namespace foothold {

class OrtPolicy final : public Policy {
public:
    // both: load map_on and map_off; Inputs::map_off picks one per step (--mode auto).
    OrtPolicy(const std::filesystem::path& bundle, MapMode mode,
              const std::filesystem::path& debug_est = {}, bool both = false);
    ~OrtPolicy() override;
    void infer(const Inputs&, Outputs&) override;
    // "file@sha256[:12]" of the loaded model per map session ("" when that session is not loaded).
    const std::string& model(MapMode mode) const { return mode == MapMode::off ? off_label_ : on_label_; }

private:
    struct Impl;
    std::string on_label_, off_label_;   // declared before impl_/off_: the constructors fill them
    std::unique_ptr<Impl> impl_, off_;
};

MapMode parse_map_mode(std::string_view value);
// Lowercase hex SHA-256 of a file (model contract check).
std::string sha256(const std::filesystem::path& path);

}
