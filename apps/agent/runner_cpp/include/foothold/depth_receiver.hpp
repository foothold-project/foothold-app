#pragma once

#include "foothold/runner.hpp"

#include <cstdint>
#include <filesystem>

namespace foothold {

inline constexpr auto depth_freshness = std::chrono::milliseconds(250);

// A non-blocking Unix datagram socket bound at `path` (absolute, in a 0700 directory owned by this user).
// `inode` (if given) gets the socket file's inode, for release_private_datagram.
int bind_private_datagram(const std::filesystem::path& path, std::uint64_t* inode = nullptr);
// Close `fd` and remove `path` only while it is still the socket file this receiver bound (`inode`).
// The name goes before the socket closes, so a run starting meanwhile binds a fresh file that stays.
void release_private_datagram(const std::filesystem::path& path, int fd, std::uint64_t inode);

// One datagram: CLOCK_MONOTONIC nanoseconds (u64), followed by 3600 float32s.
// The socket directory is private to the runner's Unix user.
// RealSense (Intel 8086: D435i 0b3a · D435 0b07 · D455 0b5c) link speed from sysfs. No device: none.
DepthLink read_depth_link(const std::filesystem::path& usb_devices = "/sys/bus/usb/devices");

class DepthReceiver {
public:
    explicit DepthReceiver(std::filesystem::path socket_path);
    ~DepthReceiver();
    DepthReceiver(const DepthReceiver&) = delete;
    DepthReceiver& operator=(const DepthReceiver&) = delete;
    const Depth* latest(Tick now, Tick* stamp = nullptr);

private:
    std::filesystem::path path_;
    std::uint64_t inode_ = 0;  // before fd_: bind_private_datagram fills it while fd_ is set
    int fd_;
    Tick last_{};
    Depth values_{};
};

}
