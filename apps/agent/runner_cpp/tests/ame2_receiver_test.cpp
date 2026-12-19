// Ame2Receiver: pose and frame datagrams from ame2_bridge.py (sizes, magic, stamps, values, drain).
#include "foothold/ame2_receiver.hpp"

#include <cstdlib>
#include <cstring>
#include <iostream>
#include <vector>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

using namespace foothold;
using namespace std::chrono_literals;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (ok) return;
    std::cerr << "FAIL: " << what << '\n';
    ++failures;
}

struct Header {
    std::uint32_t magic, zero;
    std::int64_t ns;
    float x, y, z, yaw;
};

std::int64_t ns(Tick t) { return std::chrono::duration_cast<std::chrono::nanoseconds>(t.time_since_epoch()).count(); }
}

int main() {
    auto temporary = std::filesystem::temp_directory_path() / "foothold-ame2-XXXXXX";
    auto directory = temporary.string();
    if (!mkdtemp(directory.data())) return 1;
    const auto path = std::filesystem::path(directory) / "ame2.sock";
    {
        Ame2Receiver receiver(path);
        const int fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0);
        sockaddr_un address{};
        address.sun_family = AF_UNIX;
        std::memcpy(address.sun_path, path.c_str(), path.native().size() + 1);
        const auto put = [&](const void* data, std::size_t size) {
            check(sendto(fd, data, size, 0, reinterpret_cast<const sockaddr*>(&address), sizeof(address)) ==
                      ssize_t(size), "send datagram");
        };
        const auto pose = [&](Tick stamp, float x, std::uint32_t magic = ame2_pose_magic) {
            const Header h{magic, 0, ns(stamp), x, 2.f, .3f, .5f};
            put(&h, sizeof(h));
        };
        const auto frame = [&](Tick stamp, float cell, std::size_t trim = 0) {
            std::vector<unsigned char> bytes(sizeof(Header) + sizeof(ame2::Grid));
            const Header h{ame2_frame_magic, 0, ns(stamp), 1.f, 2.f, .3f, .5f};
            std::memcpy(bytes.data(), &h, sizeof(h));
            ame2::Grid grid;
            grid.fill(ame2::empty_cell);
            grid[5] = cell;
            std::memcpy(bytes.data() + sizeof(h), grid.data(), sizeof(grid));
            put(bytes.data(), bytes.size() - trim);
        };

        const auto now = std::chrono::steady_clock::now();
        const auto* in = receiver.latest(now);
        check(in && in->pose_stamp == Tick{} && !in->frame, "nothing yet: zero stamps, no frame (runner: pose_stale)");

        pose(now - 10ms, 1.f);
        frame(now - 20ms, -.27f);
        in = receiver.latest(now);
        check(in->pose_stamp == now - 10ms && in->pose.x == 1.f && in->pose.yaw == .5f, "pose accepted");
        check(in->frame && in->frame_stamp == now - 20ms && in->frame->seq == 1 && in->frame->grid[5] == -.27f &&
                  in->frame->grid[6] == ame2::empty_cell && in->frame->pose.z == .3f,
              "frame accepted with its pose");

        pose(now - 30ms, 9.f);                        // older than the accepted pose
        pose(now + 1ms, 9.f);                         // future stamp
        pose(now - 5ms, 9.f, ame2_frame_magic);       // pose size with the frame magic
        frame(now - 5ms, 2.f);                        // cell above 1 m
        frame(now - 5ms, std::nanf(""));              // not finite
        frame(now - 5ms, ame2::empty_cell);           // no terrain
        frame(now - 5ms, -.1f, 4);                    // short datagram
        frame(now - 30ms, -.1f);                      // older than the accepted frame
        put("", 0);                                   // no header to inspect
        in = receiver.latest(now);
        check(in->pose.x == 1.f && in->pose_stamp == now - 10ms, "bad poses rejected");
        check(in->frame->seq == 1 && in->frame->grid[5] == -.27f, "bad frames rejected");
        check(receiver.rejected() == 9, "nine datagrams rejected");

        // Several queued poses in one tick: the newest wins (bounded drain).
        for (int k = 1; k <= 5; ++k) pose(now + k * 1ms, float(10 + k));
        frame(now + 3ms, -.5f);
        in = receiver.latest(now + 10ms);
        check(in->pose.x == 15.f && in->pose_stamp == now + 5ms, "drained to the newest pose");
        check(in->frame->seq == 2 && in->frame->grid[5] == -.5f, "a new frame bumps seq");
        close(fd);
    }
    check(!std::filesystem::exists(path), "socket removed on close");
    bool refused = false;
    try {
        Ame2Receiver relative("relative/ame2.sock");
    } catch (const std::invalid_argument&) {
        refused = true;
    }
    check(refused, "relative socket path refused");
    std::filesystem::remove_all(directory);
    if (failures) {
        std::cerr << failures << " failures\n";
        return 1;
    }
    std::cout << "ame2 receiver: all checks passed\n";
}
