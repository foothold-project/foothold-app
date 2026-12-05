#include "foothold/ame2_receiver.hpp"

#include "foothold/depth_receiver.hpp"

#include <cmath>
#include <cstring>
#include <sys/socket.h>
#include <unistd.h>

namespace foothold {
namespace {
struct Header {
    std::uint32_t magic, zero;
    std::int64_t nanoseconds;
    float x, y, z, yaw;
};
struct FramePacket {
    Header header;
    ame2::Grid grid;
};
static_assert(sizeof(Header) == 32);
static_assert(sizeof(FramePacket) == 32 + ame2::grid_nx * ame2::grid_ny * sizeof(float));

// Bounded drain: the bridge sends a pose per odometry message and a frame at 10 Hz.
constexpr int max_datagrams_per_tick = 32;

bool valid_pose(const Header& h) {
    return std::isfinite(h.x) && std::isfinite(h.y) && std::isfinite(h.z) && std::isfinite(h.yaw) && h.zero == 0;
}

bool valid_grid(const ame2::Grid& grid) {
    bool has_terrain = false;
    for (float v : grid) {
        if (v == ame2::empty_cell) continue;
        if (!std::isfinite(v) || v < ame2::grid_z_min || v > ame2::grid_z_max) return false;
        has_terrain = true;
    }
    return has_terrain;
}
}

Ame2Receiver::Ame2Receiver(std::filesystem::path path)
    : path_(std::move(path)), fd_(bind_private_datagram(path_, &inode_)) {}

Ame2Receiver::~Ame2Receiver() { release_private_datagram(path_, fd_, inode_); }

const Ame2Input* Ame2Receiver::latest(Tick now) {
    FramePacket packet;
    for (int n = 0; n < max_datagrams_per_tick; ++n) {
        const auto size = recv(fd_, &packet, sizeof(packet), MSG_TRUNC);
        if (size < 0) break;   // EAGAIN: drained
        if (size != sizeof(Header) && size != sizeof(FramePacket)) {
            ++rejected_;
            continue;
        }
        const auto& h = packet.header;
        const Tick stamp{std::chrono::nanoseconds(h.nanoseconds)};
        const bool timely = h.nanoseconds > 0 && stamp <= now;
        if (size == sizeof(Header) && h.magic == ame2_pose_magic && timely && stamp > input_.pose_stamp &&
            valid_pose(h)) {
            input_.pose = {h.x, h.y, h.z, h.yaw};
            input_.pose_stamp = stamp;
        } else if (size == sizeof(FramePacket) && h.magic == ame2_frame_magic && timely &&
                   stamp > input_.frame_stamp && valid_pose(h) && valid_grid(packet.grid)) {
            frame_.grid = packet.grid;
            frame_.pose = {h.x, h.y, h.z, h.yaw};
            ++frame_.seq;
            input_.frame = &frame_;
            input_.frame_stamp = stamp;
        } else {
            ++rejected_;
        }
    }
    return &input_;
}

}
