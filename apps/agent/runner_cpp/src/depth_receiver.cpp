#include "foothold/depth_receiver.hpp"

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstring>
#include <fstream>
#include <string>
#include <stdexcept>
#include <system_error>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

using namespace std::chrono_literals;

namespace foothold {
namespace {
struct Packet {
    std::int64_t nanoseconds;
    Depth depths;
};
static_assert(sizeof(Packet) == 8 + 3600 * sizeof(float));
}

int bind_private_datagram(const std::filesystem::path& path, std::uint64_t* inode) {
    const auto parent = path.parent_path();
    struct stat info{};
    if (!path.is_absolute() || lstat(parent.c_str(), &info) != 0 ||
        !S_ISDIR(info.st_mode) || info.st_uid != geteuid() || (info.st_mode & 077) != 0)
        throw std::invalid_argument("datagram socket needs an absolute path in a private, owned directory");
    sockaddr_un local{};
    local.sun_family = AF_UNIX;
    if (path.native().size() >= sizeof(local.sun_path))
        throw std::invalid_argument("datagram socket path is too long");
    std::memcpy(local.sun_path, path.c_str(), path.native().size() + 1);
    const int fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd == -1) throw std::system_error(errno, std::generic_category(), "datagram socket");
    // A run that died without its destructor (power cut, SIGKILL) leaves the socket file behind; in a
    // persistent folder (--ame2-socket under $HOME) every later start then failed with EADDRINUSE
    // (Go2 X 12/03 12:12 boot: 135 restarts, START unreachable). Remove it only when it is our own
    // socket file and nobody receives on it; a live receiver keeps it and bind still fails.
    // Two starts at once must not both judge it stale and remove each other's new socket (Codex 15:28):
    // the check, removal and bind run under an exclusive lock on the private folder itself (no lock file left).
    const int lock = open(parent.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
    if (lock == -1 || flock(lock, LOCK_EX) != 0) {
        const int error = errno;
        if (lock != -1) close(lock);
        close(fd);
        throw std::system_error(error, std::generic_category(), "lock datagram socket path");
    }
    struct stat old{};
    if (lstat(path.c_str(), &old) == 0 && S_ISSOCK(old.st_mode) && old.st_uid == geteuid()) {
        const int probe = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0);
        if (probe != -1) {
            const bool stale = ::connect(probe, reinterpret_cast<const sockaddr*>(&local), sizeof(local)) != 0 &&
                               errno == ECONNREFUSED;
            close(probe);
            if (stale) unlink(path.c_str());
        }
    }
    const bool bound = ::bind(fd, reinterpret_cast<const sockaddr*>(&local), sizeof(local)) == 0;
    const int error = errno;
    struct stat mine{};
    if (bound && inode) *inode = lstat(path.c_str(), &mine) == 0 ? mine.st_ino : 0;
    close(lock);
    if (!bound) {
        close(fd);
        throw std::system_error(error, std::generic_category(), "bind datagram socket");
    }
    return fd;
}

void release_private_datagram(const std::filesystem::path& path, int fd, std::uint64_t inode) {
    struct stat now{};
    if (inode != 0 && lstat(path.c_str(), &now) == 0 && S_ISSOCK(now.st_mode) && now.st_ino == inode)
        unlink(path.c_str());
    close(fd);
}

namespace {
std::string first_line(const std::filesystem::path& path) {
    std::ifstream file(path);
    std::string line;
    std::getline(file, line);
    return line;
}
}

DepthLink read_depth_link(const std::filesystem::path& usb_devices) {
    std::error_code error;
    for (const auto& entry : std::filesystem::directory_iterator(usb_devices, error)) {
        const auto& device = entry.path();
        if (first_line(device / "idVendor") != "8086") continue;
        const auto product = first_line(device / "idProduct");
        if (product != "0b3a" && product != "0b07" && product != "0b5c") continue;
        try {
            return std::stod(first_line(device / "speed")) >= 5000 ? DepthLink::usb3 : DepthLink::usb2;
        } catch (const std::exception&) {
            return DepthLink::none;
        }
    }
    return DepthLink::none;
}

DepthReceiver::DepthReceiver(std::filesystem::path path)
    : path_(std::move(path)), fd_(bind_private_datagram(path_, &inode_)) {}
DepthReceiver::~DepthReceiver() { release_private_datagram(path_, fd_, inode_); }

const Depth* DepthReceiver::latest(Tick now, Tick* frame_stamp) {
    Packet packet;
    const auto size = recv(fd_, &packet, sizeof(packet), MSG_TRUNC);
    if (size == sizeof(packet) && packet.nanoseconds > 0) {
        const Tick stamp{std::chrono::nanoseconds(packet.nanoseconds)};
        if (stamp > last_ && stamp <= now && now - stamp <= depth_freshness &&
            std::all_of(packet.depths.begin(), packet.depths.end(),
                        [](float value) { return std::isfinite(value) && value >= 0 && value <= 1; })) {
            last_ = stamp;
            values_ = packet.depths;
        }
    }
    if (last_ == Tick{} || now - last_ > depth_freshness) return nullptr;
    if (frame_stamp) *frame_stamp = last_;
    return &values_;
}

}
