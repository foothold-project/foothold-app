#pragma once
// AME-2 perception datagrams from ame2_bridge.py (Point-LIO pose, L2 + D435i grid) on a local Unix
// socket, the same shape as the START depth socket (depth_receiver.hpp): a private 0700 directory owned
// by the runner's user, one datagram per message, CLOCK_MONOTONIC nanosecond stamps.
//
//   pose  (32 B):     u32 'A2PS' · u32 0 · i64 ns · f32 x, y, z, yaw          (base in the odometry frame)
//   frame (12704 B):  u32 'A2FR' · u32 0 · i64 ns · f32 x, y, z, yaw · f32 grid[66 * 48] (x outer)
//
// All little-endian. A frame's pose is the pose the grid was built at; its stamp is the older of the two
// sensor receipts. Grid cells are -3 (empty) or within [-1.5, 1] (ame2::project).

#include "foothold/runner.hpp"

#include <cstdint>
#include <filesystem>

namespace foothold {

inline constexpr std::uint32_t ame2_pose_magic = 0x53503241;   // "A2PS"
inline constexpr std::uint32_t ame2_frame_magic = 0x52463241;  // "A2FR"

class Ame2Receiver {
public:
    explicit Ame2Receiver(std::filesystem::path socket_path);
    ~Ame2Receiver();
    Ame2Receiver(const Ame2Receiver&) = delete;
    Ame2Receiver& operator=(const Ame2Receiver&) = delete;
    // Drains the queued datagrams (bounded) and returns the newest accepted pose and frame. Never null:
    // with nothing accepted yet the stamps are zero and the runner refuses (pose_stale / map_stale).
    // A datagram is accepted when its size and magic match, its stamp is newer than the last accepted
    // one of its kind and not in the future, and every value is finite (grid cells -3 or in [-1.5, 1]).
    const Ame2Input* latest(Tick now);
    std::uint64_t rejected() const { return rejected_; }

private:
    std::filesystem::path path_;
    std::uint64_t inode_ = 0;  // before fd_: bind_private_datagram fills it while fd_ is set
    int fd_;
    Ame2Input input_;
    ame2::Frame frame_;
    std::uint64_t rejected_ = 0;
};

}
