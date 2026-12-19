#pragma once
// Minimal reader for uncompressed .npz files (np.savez) holding little-endian float32 arrays.
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

struct NpyArray {
    std::vector<std::size_t> shape;
    std::vector<float> data;
};

inline std::map<std::string, NpyArray> read_npz(const std::filesystem::path& path) {
    std::ifstream file(path, std::ios::binary);
    if (!file) throw std::runtime_error("cannot open " + path.string());
    const std::string bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
    const auto u16 = [&](std::size_t at) { return std::uint16_t(std::uint8_t(bytes[at]) | std::uint8_t(bytes[at + 1]) << 8); };
    const auto u32 = [&](std::size_t at) { return std::uint32_t(u16(at)) | std::uint32_t(u16(at + 2)) << 16; };
    std::map<std::string, NpyArray> out;
    std::size_t at = 0;
    while (at + 30 <= bytes.size() && u32(at) == 0x04034b50) {
        const auto method = u16(at + 8), name_len = u16(at + 26), extra_len = u16(at + 28);
        std::size_t size = u32(at + 18);
        const std::string name = bytes.substr(at + 30, name_len);
        std::size_t data = at + 30 + name_len + extra_len;
        if (size == 0xffffffff) {   // zip64 extra field: uncompressed then compressed size
            std::size_t e = at + 30 + name_len;
            while (e < data && u16(e) != 1) e += 4 + u16(e + 2);
            if (e >= data) throw std::runtime_error("zip64 size missing");
            std::uint64_t value;
            std::memcpy(&value, bytes.data() + e + 12, 8);
            size = value;
        }
        if (method != 0) throw std::runtime_error("compressed npz entry: " + name);
        const auto npy = bytes.substr(data, size);
        if (npy.compare(1, 5, "NUMPY") != 0) throw std::runtime_error("not npy: " + name);
        const std::size_t header_len = npy[6] == 1 ? u16(data + 8) : u32(data + 8);
        const std::size_t header_at = npy[6] == 1 ? 10 : 12;
        const auto header = npy.substr(header_at, header_len);
        NpyArray array;
        if (header.find("'<f4'") != std::string::npos && header.find("'fortran_order': False") != std::string::npos) {
            const auto open = header.find('(', header.find("'shape'")), close = header.find(')', open);
            std::size_t count = 1;
            for (std::size_t p = open + 1; p < close;) {
                const auto comma = std::min(header.find(',', p), close);
                const auto token = header.substr(p, comma - p);
                if (token.find_first_of("0123456789") != std::string::npos) {
                    array.shape.push_back(std::stoul(token));
                    count *= array.shape.back();
                }
                p = comma + 1;
            }
            const auto body = header_at + header_len;
            if (npy.size() - body != count * 4) throw std::runtime_error("npy size mismatch: " + name);
            array.data.resize(count);
            std::memcpy(array.data.data(), npy.data() + body, count * 4);
            out[name.substr(0, name.size() - 4)] = std::move(array);
        }
        at = data + size;
    }
    return out;
}
