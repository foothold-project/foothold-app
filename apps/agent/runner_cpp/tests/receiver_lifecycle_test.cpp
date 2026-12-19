// Codex 15:28 반려 3 재현 (verify-codex/test_receiver_lifecycle.cpp): an old runner's shutdown overlaps a new
// start. Delay return from only the receiver destructor's close, bind the replacement meanwhile, then let the
// old shutdown finish: the live replacement must keep its socket name. Link with -Wl,--wrap=close.
#include "foothold/depth_receiver.hpp"
#include "foothold/ame2_receiver.hpp"

#include <atomic>
#include <cassert>
#include <condition_variable>
#include <filesystem>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <mutex>
#include <thread>
#include <unistd.h>

extern "C" int __real_close(int fd);

namespace {
thread_local bool pause_close = false;
std::mutex mutex;
std::condition_variable changed;
bool old_fd_closed = false;
bool replacement_bound = false;
}

extern "C" int __wrap_close(int fd) {
    const int result = __real_close(fd);
    if (pause_close) {
        std::unique_lock lock(mutex);
        old_fd_closed = true;
        changed.notify_one();
        changed.wait(lock, [] { return replacement_bound; });
    }
    return result;
}

template <class Receiver>
void check_lifetime(const std::filesystem::path& directory, const char* name) {
    old_fd_closed = replacement_bound = false;
    const auto path = directory / name;
    auto old = std::make_unique<Receiver>(path);
    std::thread shutdown([&old] {
        pause_close = true;
        old.reset();
    });
    {
        std::unique_lock lock(mutex);
        changed.wait(lock, [] { return old_fd_closed; });
    }
    Receiver live(path);
    if (!std::filesystem::is_socket(path)) std::abort();
    {
        std::lock_guard lock(mutex);
        replacement_bound = true;
        changed.notify_one();
    }
    shutdown.join();
    const bool live_socket_still_named = std::filesystem::is_socket(path);
    std::cout << name << " replacement bound then old shutdown removed path="
              << std::boolalpha << !live_socket_still_named << '\n';
    if (!live_socket_still_named) std::abort();
}

int main() {
    char directory[] = "/tmp/fh-receiver-lifetime-XXXXXX";
    if (!mkdtemp(directory)) std::abort();
    check_lifetime<foothold::DepthReceiver>(directory, "depth.sock");
    check_lifetime<foothold::Ame2Receiver>(directory, "ame2.sock");
    std::filesystem::remove(directory);
}
