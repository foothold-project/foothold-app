#include "foothold/depth_receiver.hpp"

#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <system_error>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

using namespace foothold;
using namespace std::chrono_literals;

namespace {
void require(bool pass, const char* message) {
    if (pass) return;
    std::cerr << message << '\n';
    std::exit(1);
}

struct Packet {
    std::int64_t stamp;
    Depth depth;
};
}

namespace {
void write(const std::filesystem::path& path, const char* text) {
    std::filesystem::create_directories(path.parent_path());
    std::ofstream(path) << text << '\n';
}

void usb_link() {
    auto root = std::filesystem::temp_directory_path() / "foothold-usb-XXXXXX";
    auto name = root.string();
    require(mkdtemp(name.data()), "create fake sysfs");
    root = name;
    require(read_depth_link(root) == DepthLink::none, "no device: none");
    write(root / "2-1.1/idVendor", "0b95");   // the ax88179 Ethernet adapter on the same bus
    write(root / "2-1.1/idProduct", "1790");
    write(root / "2-1.1/speed", "5000");
    require(read_depth_link(root) == DepthLink::none, "other USB3 devices are not the camera");
    write(root / "1-2.4/idVendor", "8086");
    write(root / "1-2.4/idProduct", "0b3a");
    write(root / "1-2.4/speed", "480");
    require(read_depth_link(root) == DepthLink::usb2, "D435i at 480 Mbps: usb2");
    write(root / "1-2.4/speed", "5000");
    require(read_depth_link(root) == DepthLink::usb3, "D435i at 5000 Mbps: usb3");
    require(read_depth_link(root / "missing") == DepthLink::none, "unreadable sysfs: none");
    std::filesystem::remove_all(root);
}
}

int main() {
    usb_link();
    auto temporary = std::filesystem::temp_directory_path() / "foothold-depth-XXXXXX";
    auto directory_name = temporary.string();
    require(mkdtemp(directory_name.data()), "create private socket directory");
    const auto path = std::filesystem::path(directory_name) / "depth.sock";
    {
        DepthReceiver receiver(path);
        const int fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0);
        require(fd >= 0, "create sender socket");
        sockaddr_un address{};
        address.sun_family = AF_UNIX;
        require(path.native().size() < sizeof(address.sun_path), "test path too long");
        std::memcpy(address.sun_path, path.c_str(), path.native().size() + 1);
        const auto now = std::chrono::steady_clock::now();
        auto send = [&](Tick stamp, float value, std::size_t size = sizeof(Packet)) {
            Packet packet{};
            packet.stamp = std::chrono::duration_cast<std::chrono::nanoseconds>(stamp.time_since_epoch()).count();
            packet.depth.fill(value);
            require(sendto(fd, &packet, size, 0, reinterpret_cast<const sockaddr*>(&address),
                           sizeof(address)) == static_cast<ssize_t>(size), "send test depth");
        };

        require(!receiver.latest(now), "empty depth slot");
        send(now - 1s, .5f);
        require(!receiver.latest(now), "stale first frame was accepted");
        send(now - 1ms, .5f, sizeof(Packet) - 1);
        require(!receiver.latest(now), "truncated frame was accepted");
        send(now - 1ms, 1.1f);
        require(!receiver.latest(now), "out of range frame was accepted");
        send(now - 1ms, .25f);
        require(receiver.latest(now) && receiver.latest(now)->front() == .25f, "valid frame missing");
        send(now - 2ms, .75f);
        require(receiver.latest(now)->front() == .25f, "older frame replaced recent frame");
        require(!receiver.latest(now + 250ms), "expired frame was reused");
        close(fd);
    }
    require(!std::filesystem::exists(path), "socket was not removed");
    {
        // A crashed run leaves its socket file: the next start reclaims it (Go2 X 12/03 EADDRINUSE loop).
        const int dead = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0);
        sockaddr_un address{};
        address.sun_family = AF_UNIX;
        std::memcpy(address.sun_path, path.c_str(), path.native().size() + 1);
        require(bind(dead, reinterpret_cast<const sockaddr*>(&address), sizeof(address)) == 0, "bind dead socket");
        close(dead);
        require(std::filesystem::exists(path), "dead socket file left behind");
        DepthReceiver receiver(path);
        // A live receiver on the same path is never taken over.
        bool refused = false;
        try { DepthReceiver second(path); } catch (const std::system_error&) { refused = true; }
        require(refused, "a live receiver's socket was taken over");
    }
    require(!std::filesystem::exists(path), "reclaimed socket was not removed");
    std::filesystem::remove(directory_name);
}
