// --mode auto map switch (lead-lx 11/29 05:58 · 06:05): off after 1 s without depth, on after 3 s of
// gap-free depth fed to map_off, USB3 and slow; never while a narrow-terrain hold is set.
#include "foothold/runner.hpp"

#include <cstdlib>
#include <iostream>
#include <string_view>

using namespace foothold;
using namespace std::chrono_literals;

namespace {
void require(bool pass, const char* message) {
    if (pass) return;
    std::cerr << "FAIL " << message << '\n';
    std::exit(1);
}

struct Clock {
    MapSwitch sw;
    Tick now{};
    int switches = 0;
    // Advance in 5 ms ticks; a frame every 33 ms while streaming.
    void run(std::chrono::milliseconds span, bool stream, DepthLink link = DepthLink::usb3, bool slow = true,
             bool hold = false) {
        for (auto end = now + span; now < end;) {
            now += 5ms;
            if (stream && (now - last) >= 33ms) last = now;
            if (sw.update(now, last == Tick{} ? std::nullopt : std::optional<Tick>(last), link, slow, hold)) ++switches;
        }
    }
    Tick last{};
};
}

int main() {
    {
        Clock c;
        c.sw.restart(c.now);
        require(c.sw.mode() == MapMode::off, "policy session starts in off");
        c.run(2900ms, true);
        require(c.sw.mode() == MapMode::off, "on before 3 s of fill");
        c.run(200ms, true);
        require(c.sw.mode() == MapMode::reconstruction && c.switches == 1, "on after 3 s clean usb3 slow fill");
        c.run(900ms, false);
        require(c.sw.mode() == MapMode::reconstruction, "a gap under 1 s keeps map_on (held depth)");
        c.run(200ms, false);
        require(c.sw.mode() == MapMode::off && c.switches == 2, "off after 1 s without depth");
        require(c.sw.gap_s(c.now).value() > 1., "gap reported");
        c.run(5s, true, DepthLink::none);
        require(c.sw.mode() == MapMode::off, "no depth link keeps off even with frames");
        c.run(5s, true, DepthLink::usb3, false);
        require(c.sw.mode() == MapMode::off, "no switch back while fast");
        c.run(100ms, true, DepthLink::usb3, true);
        require(c.sw.mode() == MapMode::reconstruction, "back on once slow (fill already 3 s)");
    }
    {
        // USB2 (팀장 12/04 02:42): on after the fill, off when depth stops, on again when it returns.
        Clock c;
        c.sw.restart(c.now);
        c.run(2900ms, true, DepthLink::usb2);
        require(c.sw.mode() == MapMode::off, "usb2: on not before 3 s of fill");
        c.run(200ms, true, DepthLink::usb2);
        require(c.sw.mode() == MapMode::reconstruction && c.sw.reason() == std::string_view("depth_filled_usb2"),
                "usb2: on after 3 s clean slow fill, reason names usb2");
        c.run(1100ms, false, DepthLink::usb2);
        require(c.sw.mode() == MapMode::off && c.sw.reason() == std::string_view("depth_lost"),
                "usb2: off after 1 s without depth");
        c.run(3100ms, true, DepthLink::usb2);
        require(c.sw.mode() == MapMode::reconstruction && c.switches == 3, "usb2: on again when depth returns");
        c.run(1100ms, false, DepthLink::usb3);
        c.run(3100ms, true, DepthLink::usb3);
        require(c.sw.reason() == std::string_view("depth_filled"), "usb3 on keeps the plain reason");
    }
    {
        Clock c;
        c.run(10s, true);   // stream clean long before the policy session
        c.sw.restart(c.now);
        c.run(2900ms, true);
        require(c.sw.mode() == MapMode::off, "fill counts from the policy session, not the stream");
        c.run(200ms, true);
        require(c.sw.mode() == MapMode::reconstruction, "on after the session fill");
    }
    {
        Clock c;
        c.sw.restart(c.now);
        c.run(2s, true);
        c.run(300ms, false);   // a 0.3 s gap restarts the clean window
        c.run(2900ms, true);
        require(c.sw.mode() == MapMode::off, "gap over 0.2 s restarts the 3 s window");
        c.run(200ms, true);
        require(c.sw.mode() == MapMode::reconstruction, "on 3 s after the gap");
    }
    {
        Clock c;
        c.sw.restart(c.now);
        c.run(5s, true, DepthLink::usb3, true, true);
        require(c.sw.mode() == MapMode::off && c.switches == 0, "narrow hold blocks off -> on");
        c.run(100ms, true);
        require(c.sw.mode() == MapMode::reconstruction, "released hold switches on");
        c.run(3s, false, DepthLink::none, true, true);
        require(c.sw.mode() == MapMode::reconstruction, "narrow hold blocks on -> off");
        c.run(10ms, false, DepthLink::none);
        require(c.sw.mode() == MapMode::off, "released hold switches off");
    }
    std::cout << "PASS map switch\n";
}
