#include "foothold/app_input.hpp"
#include "foothold/moves_dog_sit.hpp"
#include "foothold/runner.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <string_view>
#include <vector>

using namespace foothold;
using namespace std::chrono_literals;

namespace {
constexpr auto start = (1 << 12) | (1 << 2);
constexpr auto lie = (1 << 5) | (1 << 8);
constexpr auto emergency = (1 << 5) | (1 << 9);
constexpr auto classic = (1 << 13) | (1 << 2);
constexpr auto free_walk = (1 << 15) | (1 << 2);  // START+LEFT
const std::string token = "0123456789abcdef0123456789abcdef";
constexpr auto dog = (1 << 0) | (1 << 9);  // R1+B, as the factory Sit Down
constexpr auto stretch = (1 << 4) | (1 << 8);  // R2+A
constexpr auto love = (1 << 4) | (1 << 11);    // R2+Y

float distance(const Joints& a, const Joints& b) {
    float gap = 0;
    for (std::size_t i = 0; i < a.size(); ++i) gap = std::max(gap, std::abs(a[i] - b[i]));
    return gap;
}

void require(bool valid, std::string_view message) {
    if (!valid) {
        std::cerr << message << '\n';
        std::exit(1);
    }
}

struct FakeRobot final : Robot {
    bool factory = true, attach_on_select = true, acknowledge_select = true;
    int writes = 0, calls = 0, recovery = 0, gaits = 0;
    float position_gain = 0, velocity_gain = 0;
    Joints last_target{};

    RobotMode check_mode() override {
        ++calls;
        return factory ? RobotMode::factory : RobotMode::low;
    }
    void release_mode() override { ++calls; factory = false; }
    bool select_mode() override {
        ++calls;
        if (attach_on_select) factory = true;
        return acknowledge_select;
    }
    void recovery_stand() override { ++calls; ++recovery; }
    // Firmware gait state (SportModeState error_code). gait_takes: the firmware applies the gait the RPC
    // acknowledged (1.1.15: Classic 2010, free walk 100).
    bool gait_takes = true;
    std::optional<std::uint32_t> sport_code;
    bool select_gait(Gait gait) override {
        ++calls;
        ++gaits;
        if (gait_takes) sport_code = gait == Gait::classic ? 2010u : 100u;
        return true;
    }
    std::optional<std::uint32_t> sport_error_code() override { return sport_code; }
    // CheckMode name: 'mcf' in factory, empty in low level. firmware_name: the phone app (or anything
    // outside) selected a sport mode while START holds low level. name_fails: CheckMode error or timeout.
    std::optional<std::string> firmware_name;
    bool name_fails = false;
    int name_calls = 0;
    std::optional<std::string> mode_name() override {
        ++name_calls;
        if (name_fails) return std::nullopt;
        if (firmware_name) return firmware_name;
        return factory ? std::optional<std::string>("mcf") : std::string();
    }
    void send(const Joints& q, float p, float d) override {
        require(!factory, "LowCmd and factory control overlapped");
        ++writes;
        last_target = q;
        position_gain = p;
        velocity_gain = d;
        last_tau = Joints{};
        hip_gain = p;
    }
    void send_ff(const Joints& q, const Joints&, const Joints& tau, float p, float d, float hip) override {
        send(q, p, d);
        last_tau = tau;
        hip_gain = hip;
    }
    Joints last_tau{};
    float hip_gain = 0;
};

struct FakeModes final : ModeExecutor {
    explicit FakeModes(FakeRobot& robot) : robot(robot) {}
    FakeRobot& robot;
    std::optional<ModeRequest> pending;
    bool delayed = false;
    std::optional<ModeCall> delayed_call;
    void submit(ModeRequest request) override {
        require(!pending, "overlapping mode RPCs");
        pending = request;
    }
    std::optional<ModeResult> poll() override {
        if (!pending || delayed || pending->call == delayed_call) return std::nullopt;
        const auto request = *pending;
        pending.reset();
        return execute_mode(robot, request);
    }
};

struct Fed {
    bool map_off, first, tick;
    float h_prop, depth;
};

struct FakePolicy final : PolicyExecutor {
    float next_action = 1;
    int calls = 0;
    bool delayed = false;
    Outputs result;
    std::vector<Fed> fed;
    void submit(const Inputs& in) override {
        require(in.obs[33] == (calls == 0 || in.first_after_reset ? 0 : 1),
                "previous action missing from observation");
        ++calls;
        fed.push_back({in.map_off, in.first_after_reset, in.depth_tick, in.h_prop[0], in.depth2[0]});
        result.action.fill(next_action);
        result.h_prop.fill(float(calls));   // GRU state the runner must feed back
    }
    Inference poll(Outputs& out) override {
        if (delayed) return Inference::pending;
        out = result;
        return Inference::ready;
    }
};

struct Events final : Observer {
    std::vector<Event> seen;
    std::vector<Tick> samples;
    Wanted last_want{};
    Vec3 last_command{};
    std::optional<MapMode> last_map;
    std::vector<std::string> whys;   // Sample::why of each sample that carried one
    void sample(const Sample& sample) override {
        samples.push_back(sample.time);
        last_map = sample.map;
        if (sample.why) whys.emplace_back(sample.why);
        last_want = sample.want;
        last_command = sample.command;
    }
    std::vector<std::string> texts;   // EventInfo text per event ("" when none)
    void event(Tick, Event event, EventInfo info) override {
        seen.push_back(event);
        texts.emplace_back(info.text ? info.text : "");
    }
    std::vector<std::string> texts_of(Event event) const {
        std::vector<std::string> out;
        for (std::size_t i = 0; i < seen.size(); ++i) if (seen[i] == event) out.push_back(texts[i]);
        return out;
    }
    bool ordered(std::initializer_list<Event> sequence) const {
        auto cursor = seen.begin();
        for (const auto event : sequence) {
            cursor = std::find(cursor, seen.end(), event);
            if (cursor == seen.end()) return false;
            ++cursor;
        }
        return true;
    }
};

struct Rig {
    FakeRobot robot;
    FakeModes modes{robot};
    FakePolicy policy;
    Events events;
    Runner runner;
    LowState state;
    Tick time{};
    const Depth* depth = nullptr;

    explicit Rig(bool live, MapMode mode = MapMode::off) : runner(robot, policy, events, {live, mode}, &modes) {
        state.q = to_sdk(sit_pose);
    }
    explicit Rig(Options options) : runner(robot, policy, events, options, &modes) {
        state.q = to_sdk(sit_pose);
    }
    void tick(int keys = 0, bool fresh = true, bool shutdown = false) {
        time += 5ms;
        if (fresh) state.stamp = time;
        state.remote.keys = keys;
        runner.tick(time, state, depth, shutdown);
    }
    void wait(std::chrono::milliseconds duration, int keys = 0, bool fresh = true) {
        for (int i = 0; i < duration / 5ms; ++i) tick(keys, fresh);
    }
    void enter() {
        tick(start);
        wait(3500ms);
        require(runner.phase() == Phase::policy, "stand and blend did not enter policy");
    }
    // One control tick with the app channel, in the same order as main.cpp.
    std::vector<AppAck> app_tick(AppInput& app, std::vector<std::string> packets = {}, int keys = 0, float ly = 0,
                                 bool fresh = true) {
        time += 5ms;
        if (fresh) state.stamp = time;
        state.remote.keys = keys;
        state.remote.ly = ly;
        for (const auto& packet : packets) app.receive(time, packet, 40000);
        app.apply(time, state);
        const auto phase = runner.phase();
        const auto move = runner.move();
        runner.tick(time, state, depth);
        return app.settle(time, phase, move, runner.phase(), runner.move(), runner.refusal());
    }
    std::int64_t seq(std::chrono::nanoseconds back = {}) const {
        return std::chrono::duration_cast<std::chrono::nanoseconds>((time + 5ms - back).time_since_epoch()).count();
    }
    std::string key(const char* name, const char* action, const char* id, std::chrono::nanoseconds back = {}) const {
        return "{\"seq\":" + std::to_string(seq(back)) + ",\"token\":\"" + token + "\",\"key\":\"" + name + "\",\"action\":\"" + action +
               "\",\"request_id\":\"" + id + "\"}";
    }
    std::string stop(bool on, std::int64_t id = 1, const std::string& with = token,
                     std::chrono::nanoseconds back = {}) const {
        return "{\"seq\":" + std::to_string(seq(back)) + ",\"token\":\"" + with + "\",\"stop\":" + (on ? "1" : "0") +
               ",\"id\":" + std::to_string(id) + "}";
    }
    // The runner starts with the app STOP held (SF-02): release it the way the connector's unlock does.
    void open(AppInput& app) { app_tick(app, {stop(false)}); }
    std::string velocity(double vx, double vy = 0, double wz = 0) const {
        return "{\"seq\":" + std::to_string(seq()) + ",\"token\":\"" + token + "\",\"vx\":" + std::to_string(vx) + ",\"vy\":" +
               std::to_string(vy) + ",\"wz\":" + std::to_string(wz) + "}";
    }
};

bool acked(const std::vector<AppAck>& acks, const char* result, const char* reason = nullptr) {
    return acks.size() == 1 && std::string_view(acks[0].result) == result &&
           (reason ? acks[0].reason && std::string_view(acks[0].reason) == reason : !acks[0].reason);
}
}

int main() {
    {
        // --mode auto inside the runner: start off with fill, on after 3 s, off after 1 s gap, carry state.
        Options options;
        options.auto_map = true;
        Rig dry(options);
        Depth frame{};
        frame.fill(.3f);
        dry.depth = &frame;
        const auto report = [&](bool fresh_frame, DepthLink link = DepthLink::usb3, bool hold = false) {
            static std::optional<Tick> newest;
            if (fresh_frame) newest = dry.time;
            dry.runner.depth_status(newest, link, hold);
        };
        dry.tick(start);
        for (int i = 0; i < 700; ++i) { report(true); dry.tick(); }
        require(dry.runner.phase() == Phase::policy, "auto map must arm without waiting for depth");
        dry.policy.fed.clear();
        for (int i = 0; i < 560; ++i) { report(true); dry.tick(); }   // 2.8 s of policy
        require(!dry.policy.fed.empty() && dry.policy.fed.front().map_off && dry.policy.fed.back().map_off,
                "first 3 s of a session run map_off");
        require(dry.events.whys == std::vector<std::string>{"session_start"},
                "the first frame of an auto session records why it runs map_off, once");
        bool filled = false;
        for (const auto& f : dry.policy.fed) filled = filled || (f.tick && f.depth == .3f);
        require(filled, "map_off is fed fresh depth on depth ticks while filling");
        for (int i = 0; i < 200; ++i) { report(true); dry.tick(); }
        require(!dry.policy.fed.back().map_off && dry.runner.map_status(dry.time).map == MapMode::reconstruction,
                "switch to map_on after 3 s fill");
        require(dry.events.ordered({Event::policy_start, Event::map_switch}), "map switch recorded");
        require(dry.events.last_map == MapMode::reconstruction,
                "each policy sample records the map session it fed (map_on after the switch)");
        require((dry.events.whys == std::vector<std::string>{"session_start", "depth_filled"}),
                "the switch frame records depth_filled, once");
        for (std::size_t i = 1; i < dry.policy.fed.size(); ++i) {
            require(!dry.policy.fed[i].first, "first_after_reset stays false across the switch");
            require(dry.policy.fed[i].h_prop == dry.policy.fed[i - 1].h_prop + 1,
                    "GRU state continues across the switch");
        }
        dry.depth = nullptr;
        for (int i = 0; i < 180; ++i) { report(false); dry.tick(); }
        require(!dry.policy.fed.back().map_off, "under 1 s without depth keeps map_on");
        for (int i = 0; i < 30; ++i) { report(false); dry.tick(); }
        require(dry.policy.fed.back().map_off && dry.runner.phase() == Phase::policy,
                "over 1 s without depth: map_off, policy keeps running (no sit)");
        require(dry.robot.calls == 0 && dry.robot.writes == 0, "auto map dry-run touched the robot");
        require((dry.events.whys == std::vector<std::string>{"session_start", "depth_filled", "depth_lost"}),
                "over 1 s without depth records depth_lost once");
        dry.depth = &frame;
        for (int i = 0; i < 1000; ++i) { report(true, DepthLink::usb2); dry.tick(); }
        require(!dry.policy.fed.back().map_off && dry.events.last_map == MapMode::reconstruction,
                "usb2 depth switches map_on (팀장 12/04 02:42)");
        dry.depth = nullptr;
        for (int i = 0; i < 210; ++i) { report(false, DepthLink::usb2); dry.tick(); }
        require(dry.policy.fed.back().map_off && dry.runner.phase() == Phase::policy, "usb2 stall drops to map_off");
        dry.depth = &frame;
        for (int i = 0; i < 1000; ++i) { report(true, DepthLink::usb2); dry.tick(); }
        require(!dry.policy.fed.back().map_off, "usb2 depth back: map_on again");
        require((dry.events.whys == std::vector<std::string>{"session_start", "depth_filled", "depth_lost",
                                                              "depth_filled_usb2", "depth_lost", "depth_filled_usb2"}),
                "usb2 switches are recorded as depth_filled_usb2");
        for (int i = 0; i < 1000; ++i) { report(false, DepthLink::usb3, true); dry.tick(); }
        require(!dry.policy.fed.back().map_off, "narrow hold keeps the current map (on, even without depth)");
        for (int i = 0; i < 1000; ++i) { report(true, DepthLink::usb3, true); dry.tick(); }
        const auto status = dry.runner.map_status(dry.time);
        require(status.automatic && status.hold && status.link == DepthLink::usb3 && status.filled_s > 3,
                "map status for the app");
    }
    {
        // Fixed --mode: the first frame of each policy session records "user"; later frames carry none.
        Rig dry(false, MapMode::reconstruction);
        Depth frame{};
        frame.fill(.3f);
        dry.depth = &frame;
        dry.tick(start);
        for (int i = 0; i < 900; ++i) dry.tick();
        require(dry.runner.phase() == Phase::policy && dry.events.samples.size() > 10, "fixed map reaches policy");
        require(dry.events.whys == std::vector<std::string>{"user"} && dry.events.last_map == MapMode::reconstruction,
                "fixed map records user once and map_on on every frame");
    }
    {
        Rig live(true);
        live.modes.delayed = true;
        live.tick(start);
        live.wait(150ms);
        require(live.runner.phase() == Phase::acquiring && live.robot.calls == 0 && live.robot.writes == 0,
                "pending acquire must leave the command loop responsive without writing");
        live.tick(emergency);
        live.modes.delayed = false;
        live.tick();
        require(live.runner.phase() == Phase::high && live.robot.factory && live.robot.calls == 1 &&
                    live.robot.writes == 0,
                "emergency during mode check must prevent release even after the button is released");
    }
    {
        Rig live(true);
        live.modes.delayed_call = ModeCall::release_factory;
        live.tick(start);
        live.wait(150ms);
        require(live.runner.phase() == Phase::acquiring && live.robot.writes == 0,
                "pending release must prevent pose writes");
        live.tick(emergency);
        live.modes.delayed_call.reset();
        live.tick();
        require(live.runner.phase() == Phase::returning && live.robot.position_gain == 0,
                "emergency during release must damp and restore factory mode");
        live.wait(1s);
        require(live.runner.phase() == Phase::high && live.robot.factory,
                "interrupted acquire did not restore factory mode");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(emergency);
        live.modes.delayed = true;
        const auto before = live.robot.writes;
        live.tick(0, true, true);
        live.wait(150ms);
        require(live.runner.phase() == Phase::returning && !live.runner.stopped() && live.robot.writes == before,
                "shutdown must wait without writing while factory selection is pending");
        live.modes.delayed = false;
        live.tick();
        live.wait(1s);
        require(live.runner.stopped() && live.robot.factory, "shutdown must confirm factory mode");
    }
    {
        Rig live(true);
        live.tick(start);
        live.wait(1s);
        const auto standing = to_policy(live.robot.last_target);
        require(standing[0] != sit_pose[0] && standing[4] == sit_pose[4],
                "stand must move the front hips before the thighs");
        require(live.events.samples.size() == 50, "stand must record at 50 Hz");
        for (std::size_t i = 1; i < live.events.samples.size(); ++i)
            require(live.events.samples[i] - live.events.samples[i - 1] == 20ms,
                    "stand record interval must be 20 ms");
        live.wait(2500ms);
        live.state.q = to_sdk(default_pose);
        live.tick(lie);
        live.events.samples.clear();
        live.wait(400ms);
        const auto sitting = to_policy(live.robot.last_target);
        require(sitting[0] == default_pose[0] && sitting[4] != default_pose[4],
                "sit must move the thighs before the front hips");
        require(live.robot.position_gain == 60 && live.robot.velocity_gain == 5,
                "sit gains must match Python");
        require(live.events.samples.size() == 20, "sit must record at 50 Hz");
        live.tick(emergency);
        require(live.robot.position_gain == 0 && live.robot.velocity_gain == 3,
                "emergency must override sit gains");
        live.wait(40ms);
        require(live.events.samples.size() == 20, "interrupted sit must stop recording transition targets");
    }
    {
        Rig dry(false);
        dry.tick(emergency);
        require(dry.runner.phase() == Phase::high, "emergency chord in factory belongs to firmware");
        dry.enter();
        dry.wait(100ms);
        require(dry.policy.calls == 5, "expected five policy ticks in 100 ms");
        dry.tick(lie);
        dry.wait(2s, lie);
        require(dry.runner.phase() == Phase::damping, "L2+A must latch while held");
        dry.tick();
        dry.tick(lie);
        dry.wait(4500ms);
        require(dry.runner.phase() == Phase::policy, "resting recovery did not return to policy");
        dry.tick(emergency);
        require(dry.runner.phase() == Phase::damping, "L2+B did not preempt inference");
        dry.tick(classic);
        require(dry.runner.phase() == Phase::high, "factory gait return failed");
        require(dry.robot.calls == 0 && dry.robot.writes == 0, "dry-run accessed a write path");
        require(dry.events.ordered({Event::mode_low, Event::policy_start, Event::sit_down,
                                    Event::damping, Event::policy_start, Event::damping,
                                    Event::factory_handover, Event::mode_high, Event::factory_gait}),
                "remote event order differs from Python");
    }
    {
        // 11/25 real robot: L2+A from a sitting pose must stand at once, and a second
        // L2+A while standing up must not sit it back down.
        Rig dry(false);
        dry.enter();
        dry.tick(lie);
        dry.wait(2s, lie);
        require(dry.runner.phase() == Phase::damping, "L2+A sit did not reach damping");
        dry.state.q = to_sdk(sit_pose);
        dry.tick();
        const auto folds = std::count(dry.events.seen.begin(), dry.events.seen.end(), Event::stand_fold);
        dry.tick(lie);
        dry.wait(100ms, lie);
        require(std::count(dry.events.seen.begin(), dry.events.seen.end(), Event::stand_fold) == folds, "sitting restand must skip the fold");
        dry.tick();
        dry.tick(lie);
        dry.wait(100ms, lie);
        require(dry.runner.phase() != Phase::sitting && dry.runner.phase() != Phase::damping,
                "L2+A while standing up must be ignored");
        dry.tick();
        dry.wait(4500ms);
        require(dry.runner.phase() == Phase::policy, "sitting restand did not reach policy");
    }
    {
        Rig dry(false);
        dry.enter();
        dry.tick(lie);
        dry.wait(2s, lie);
        auto flat = sit_pose;
        for (std::size_t i = 8; i < 12; ++i) flat[i] = -1.f;  // calves stretched: lying flat
        dry.state.q = to_sdk(flat);
        dry.tick();
        dry.tick(lie);
        dry.wait(100ms, lie);
        require(std::count(dry.events.seen.begin(), dry.events.seen.end(), Event::stand_fold) == 1,
                "restand from a flat pose must fold first");
    }
    {
        Rig live(true);
        live.enter();
        const int writes = live.robot.writes;
        live.wait(100ms);
        require(live.robot.writes - writes == 20, "expected twenty LowCmd writes in 100 ms");
        live.tick(emergency);
        require(live.robot.position_gain == 0 && live.robot.velocity_gain == 3,
                "emergency damping gains differ from Python");
        live.tick(classic);
        live.wait(4s);
        require(live.robot.factory && live.robot.recovery == 1 && live.robot.gaits == 1,
                "factory gait recovery and delayed gait RPC failed");
    }
    {
        Rig live(true);
        live.enter();
        live.wait(1055ms, start, false);
        require(live.runner.phase() == Phase::sitting, "stale LowState must start blind sit");
        live.wait(3s, 0, false);
        require(live.events.ordered({Event::liveness_lost, Event::sit_down, Event::damping,
                                     Event::mode_high}), "liveness return event order");
        require(live.robot.factory, "liveness loss must restore factory control");
    }
    {
        Rig live(true);
        live.enter();
        live.state.orientation = {0, 1, 0, 0};
        live.wait(540ms);
        live.wait(1s);
        require(live.events.ordered({Event::damping, Event::robot_fall, Event::mode_high,
                                     Event::robot_fall_recovery_stand}), "fall event order");
        require(live.robot.recovery == 1, "fall recovery RPC count");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(0, true, true);
        live.wait(3s);
        require(live.runner.stopped(), "shutdown must complete factory return");
        require(live.events.ordered({Event::exit_sit_down, Event::sit_down, Event::damping,
                                     Event::mode_high}), "shutdown event order");
    }
    {
        Rig dry(false);
        dry.tick(start);
        for (int i = 0; i < 900; ++i) {
            dry.time += 5ms;
            const auto now = dry.time + (i % 7 == 0 ? 500us : 50us);
            dry.state.stamp = now;
            dry.state.remote.keys = 0;
            dry.runner.tick(now, dry.state, nullptr, false, dry.time);
        }
        require(dry.runner.policy_steps() == 50, "policy cadence drifted with scheduler jitter");
    }
    {
        Rig live(true);
        live.enter();
        live.policy.delayed = true;
        const auto before = live.robot.writes;
        live.wait(100ms);
        require(live.robot.writes - before == 20, "slow inference interrupted the command loop");
        live.tick(emergency);
        const auto after_damp = live.robot.writes;
        live.policy.delayed = false;
        live.wait(20ms);
        require(live.runner.phase() == Phase::damping && live.robot.writes == after_damp,
                "policy result submitted before L2+B escaped damping");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(emergency);
        live.robot.acknowledge_select = false;
        const auto writes = live.robot.writes;
        live.tick(classic);
        live.wait(1s);
        require(live.robot.factory && live.runner.phase() == Phase::recovering,
                "CheckMode must confirm attachment even after a SelectMode timeout");
        require(live.robot.writes == writes, "LowCmd published after mode selection");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(emergency);
        live.robot.attach_on_select = false;
        live.robot.acknowledge_select = false;
        live.tick(classic);
        const auto writes = live.robot.writes;
        live.wait(5s);
        require(live.runner.phase() == Phase::damping &&
                    live.events.ordered({Event::mode_high_retry, Event::mode_high_failed}) &&
                    !live.events.ordered({Event::mode_high}),
                "unconfirmed factory selection emitted successful mode return");
        require(live.robot.writes == writes, "old target resumed after failed mode selection");
    }
    {
        Rig dry(false, MapMode::reconstruction);
        dry.tick(start);
        require(dry.runner.phase() == Phase::high, "reconstruction armed without depth");
        Depth frame{};
        dry.depth = &frame;
        dry.enter();
        dry.wait(40ms);
        dry.depth = nullptr;
        dry.tick();
        dry.wait(2s);
        require(dry.events.ordered({Event::depth_lost, Event::sit_down, Event::damping,
                                    Event::mode_high}), "depth loss must leave reconstruction safely");
        require(dry.robot.calls == 0 && dry.robot.writes == 0, "depth loss accessed robot in dry-run");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(lie);
        live.wait(2s, lie);
        live.tick();
        live.state.orientation = {0.8660254f, 0.5f, 0, 0};
        const auto before_refusal = live.robot.writes;
        live.tick(lie);
        require(live.runner.phase() == Phase::damping && live.events.seen.back() == Event::stand_refused,
                "60 degree tilt must refuse standing up");
        require(live.robot.writes == before_refusal, "tilt refusal sent a command");
        live.tick();
        live.state.orientation = {1, 0, 0, 0};
        live.state.q.fill(0);
        live.tick(lie);
        live.wait(1s);
        require(live.robot.last_target == to_sdk(sit_pose), "one-second fold must reach SIT_POSE");
        require(live.robot.position_gain == 60 && live.robot.velocity_gain == 5,
                "fold gains differ from Python");
        live.wait(3500ms);
        require(live.runner.phase() == Phase::policy, "fold did not continue through stand and gain blend");
    }
    {
        Rig live(true);
        live.tick(start, false);
        require(live.robot.calls == 0, "stale LowState armed the runner");
        live.enter();
        live.policy.next_action = NAN;
        live.wait(25ms);
        require(live.runner.phase() == Phase::damping, "nonfinite inference was used");
        require(live.robot.position_gain == 0, "nonfinite inference left position gain on");
    }

    {
        // R1+B dog sit: no jump on entry, reach and hold the recorded pose, rise back to policy.
        Rig live(true);
        live.enter();
        auto current = default_pose;
        current[4] += .03f;
        live.state.q = to_sdk(current);
        live.tick(dog);
        require(live.runner.phase() == Phase::dog_sitting && live.events.seen.back() == Event::dog_sit,
                "R1+B from policy must start the dog sit");
        require(distance(to_policy(live.robot.last_target), current) < .05f,
                "first dog sit command must start at the current pose");
        require(live.robot.position_gain == 60 && live.robot.velocity_gain == 5, "dog sit gains");
        // First diagonal tap: FL and RR lift (thigh up, calf folded), FR and RL stay planted.
        live.wait(65ms, dog);
        const auto tap = to_policy(live.robot.last_target);
        require(tap[4] > current[4] + .1f && tap[7] > current[7] + .1f && tap[8] < current[8] - .2f &&
                    tap[11] < current[11] - .2f, "FL and RR must lift in the first tap");
        require(std::abs(tap[5] - current[5]) < 1e-4f && std::abs(tap[6] - current[6]) < 1e-4f &&
                    std::abs(tap[9] - current[9]) < 1e-4f, "FR and RL must stay planted in the first tap");
        live.wait(160ms);
        const auto second = to_policy(live.robot.last_target);
        require(second[5] > dog_sit_down.front().q[5] + .1f && second[6] > dog_sit_down.front().q[6] + .1f &&
                    std::abs(second[4] - dog_sit_down.front().q[4]) < 1e-4f,
                "second tap lifts FR and RL after FL and RR landed on the factory stance");
        live.wait(1s, dog);
        live.wait(2s);
        require(live.runner.phase() == Phase::dog_sitting, "dog sit must hold");
        require(distance(to_policy(live.robot.last_target), dog_sit_down.back().q) < 1e-5f,
                "dog sit must hold the final recorded pose");
        require(live.robot.position_gain == 60 && live.robot.velocity_gain == 5, "dog sit hold gains");
        live.state.q = to_sdk(dog_sit_down.back().q);
        live.tick(dog);
        require(live.events.seen.back() == Event::dog_rise, "second R1+B must rise");
        require(distance(to_policy(live.robot.last_target), dog_sit_down.back().q) < .05f,
                "rise must start at the current pose");
        live.wait(2s);
        require(live.runner.phase() == Phase::dog_sitting, "rise must finish its gain blend before policy");
        live.wait(1500ms);
        require(live.runner.phase() == Phase::policy &&
                    live.events.ordered({Event::dog_sit, Event::dog_rise, Event::policy_start}),
                "rise must return to policy");
        require(live.robot.position_gain == kp && live.robot.velocity_gain == kd, "policy gains after rise");
    }
    {
        // Factory torque is fed forward during the dog sit, scaled and clamped.
        Rig live(true);
        live.enter();
        live.tick(dog);
        live.wait(700ms, dog);
        require(live.runner.phase() == Phase::dog_sitting, "dog sit running");
        float peak = 0;
        for (const auto x : live.robot.last_tau) peak = std::max(peak, std::abs(x));
        require(peak > .5f && peak <= 35.f, "dog sit must feed recorded torque forward within limits");
    }
    {
        // R2+A stretch: from policy only, replays the recording, returns to policy with no torque left.
        Rig live(true);
        live.enter();
        live.tick(stretch);
        require(live.runner.phase() == Phase::moving && live.events.seen.back() == Event::factory_move,
                "R2+A from policy must start the stretch");
        live.tick(emergency | stretch);
        require(live.runner.phase() == Phase::damping, "L2+B must damp during a factory move");
        live.tick();
        live.tick(start);
        live.wait(3500ms);
        require(live.runner.phase() == Phase::policy, "restand after damp");
        live.tick(stretch);
        live.wait(2s, stretch);
        require(live.runner.phase() == Phase::moving, "stretch keeps running while the key is held");
        live.wait(5s);
        require(live.runner.phase() == Phase::policy && live.events.ordered({Event::factory_move, Event::policy_start}),
                "stretch must return to policy");
        require(live.robot.position_gain == kp && live.robot.velocity_gain == kd, "policy gains after stretch");
        for (const auto x : live.robot.last_tau) require(x == 0, "no feed-forward torque after the move");
    }
    {
        // Shake hands: full recorded torque and Kp 100 on every joint (11/26 07:31 fell left, 07:43 leaned 8 to 11 deg).
        Rig live(true);
        live.enter();
        live.tick((1 << 4) | (1 << 9));
        live.wait(1500ms);
        require(live.runner.phase() == Phase::moving && live.robot.hip_gain == 100 &&
                    live.robot.position_gain == 100, "shake must hold the stance at Kp 100");
        live.wait(6s);
        require(live.runner.phase() == Phase::policy && live.robot.hip_gain == kp &&
                    live.robot.position_gain == kp, "shake must return to policy gains");
    }
    {
        // A sideways tip during a move damps and hands over to factory recovery.
        Rig live(true);
        live.enter();
        live.tick(love);
        live.wait(1s);
        live.state.orientation = {0.8660254f, 0.5f, 0, 0};
        live.wait(400ms);
        require(live.events.ordered({Event::factory_move, Event::move_fall, Event::robot_fall}),
                "tip during a factory move must report a fall");
        require(live.runner.phase() != Phase::moving && live.robot.position_gain == 0, "fall must damp");
    }
    {
        // R1+B outside policy is ignored: factory, damping, standing up.
        Rig live(true);
        live.tick(dog);
        require(live.runner.phase() == Phase::high, "R1+B in factory must be ignored");
        live.enter();
        live.tick(emergency);
        live.tick(dog);
        require(live.runner.phase() == Phase::damping, "R1+B while damping must be ignored");
        live.tick();
        live.tick(start);
        live.wait(200ms);
        live.tick(dog);
        live.wait(50ms);
        require(live.runner.phase() == Phase::standing, "R1+B while standing up must be ignored");
        require(std::count(live.events.seen.begin(), live.events.seen.end(), Event::dog_sit) == 0,
                "no dog sit outside policy");
    }
    {
        // L2+A and start+right are ignored while dog sitting. L2+B damps.
        Rig live(true);
        live.enter();
        live.tick(dog);
        live.wait(500ms);
        live.tick(lie);
        live.tick(classic);
        live.wait(50ms);
        require(live.runner.phase() == Phase::dog_sitting, "L2+A and start+right must be ignored while dog sitting");
        live.tick(emergency);
        require(live.runner.phase() == Phase::damping && live.robot.position_gain == 0 &&
                    live.robot.velocity_gain == 3, "L2+B during dog sit must damp");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(dog);
        live.wait(2s);
        live.wait(60ms, 0, false);
        require(live.runner.phase() == Phase::damping && live.robot.position_gain == 0,
                "stale LowState during dog sit must damp");
    }
    {
        Rig live(true);
        live.enter();
        live.tick(dog);
        live.wait(2s);
        live.tick(0, true, true);
        live.wait(3s);
        require(live.runner.stopped() && live.robot.factory, "shutdown during dog sit must return to factory");
        require(live.events.ordered({Event::dog_sit, Event::exit_sit_down, Event::sit_down, Event::damping,
                                     Event::mode_high}), "shutdown during dog sit must lie down first");
    }

    {
        // start+right from policy hands over only after the robot has been stopped for 1 s.
        Rig live(true);
        live.enter();
        live.tick(classic);
        require(live.runner.phase() == Phase::policy && live.runner.refusal() &&
                    std::string_view(live.runner.refusal()) == "not_stopped" &&
                    live.events.seen.back() == Event::handover_refused,
                "handover right after entering policy must be refused");
        live.wait(1500ms, classic);
        require(live.runner.phase() == Phase::policy, "a refused press held on must not hand over later");
        live.tick();
        // Walking (stick forward): command is not zero, so still refused even after a long wait.
        live.state.remote.ly = .5f;
        for (int i = 0; i < 300; ++i) { live.time += 5ms; live.state.stamp = live.time; live.runner.tick(live.time, live.state); }
        live.state.remote.keys = classic;
        live.time += 5ms; live.state.stamp = live.time; live.runner.tick(live.time, live.state);
        require(live.runner.phase() == Phase::policy, "handover while walking must be refused");
        live.state.remote.ly = 0;
        live.tick();
        // Release the stick: the command slews to zero (~0.3 s), then must stay still for 1 s.
        live.wait(1100ms);
        live.tick(classic);
        require(live.runner.phase() == Phase::policy, "handover before 1 s of stillness must be refused");
        live.tick();
        live.wait(500ms);
        live.tick(classic);
        require(live.runner.phase() == Phase::sitting && !live.runner.refusal(),
                "handover after 1 s stopped must lie down and return to factory");
        live.wait(4s);
        require(live.robot.factory, "handover must reach factory mode");
    }
    {
        // Codex pr550 H1: an app STOP during an app-pressed START+RIGHT handover cancels the gait. The robot sits
        // and returns to factory but must not stand up again (no RecoveryStand, no gait select).
        for (const bool stop : {false, true}) {
            Rig live(true);
            live.enter();
            live.wait(1500ms);
            live.state.app_key = true;   // the app sent the key (AppInput ORs it into remote.keys)
            live.tick(classic);
            live.state.app_key = false;
            require(live.runner.phase() == Phase::sitting, "handover must start");
            live.tick();
            live.state.app_stop = stop;
            live.wait(6s);
            require(live.robot.factory && live.runner.phase() == Phase::high, "handover must reach factory");
            if (!stop) require(live.robot.recovery == 1 && live.robot.gaits == 1, "handover without stop stands and selects");
            else require(live.robot.recovery == 0 && live.robot.gaits == 0 &&
                             live.events.ordered({Event::gait_cancelled}), "app stop during handover must not stand up");
        }
        // 팀장 15:29 실기: the agent's stop lock was already held while the person on the remote walked START
        // and pressed Classic. That standing STOP must not withdraw the gait (it came back as Sport). 12/03 18:56:
        // a fresh STOP accepted during a remote handover does not cancel it either (the held remote wins every lock).
        for (const bool fresh : {false, true}) {
            Rig held(true);
            held.enter();
            held.wait(1500ms);
            held.state.app_stop = true;
            held.tick();
            held.tick(classic);
            require(held.runner.phase() == Phase::sitting, "remote handover under a held stop must start");
            held.tick();
            if (fresh) {
                held.state.app_stop_pressed = true;
                held.tick();
                held.state.app_stop_pressed = false;
            }
            held.wait(6s);
            require(held.robot.factory && held.runner.phase() == Phase::high, "held-stop handover must reach factory");
            require(held.robot.recovery == 1 && held.robot.gaits == 1 && !held.events.ordered({Event::gait_cancelled}),
                    fresh ? "a fresh app stop must not cancel the remote gait" : "a stop held before the press must not cancel the remote gait");
        }
        // The STOP arrives while RecoveryStand is already in flight: that call cannot be withdrawn,
        // but the gait select after it is cancelled.
        Rig live(true);
        live.modes.delayed_call = ModeCall::recovery_stand;
        live.enter();
        live.wait(1500ms);
        live.state.app_key = true;   // app-pressed handover (a remote one is never cancelled, 12/03 18:56)
        live.tick(classic);
        live.state.app_key = false;
        live.tick();
        live.wait(5s);
        require(live.runner.phase() == Phase::recovering, "recovery stand held in flight");
        live.state.app_stop = true;
        live.tick();
        live.modes.delayed_call.reset();
        live.wait(5s);
        require(live.robot.recovery == 1 && live.robot.gaits == 0 && live.runner.phase() == Phase::high,
                "app stop during the in-flight recovery stand must cancel the gait select");
        // The STOP arrives in the 3 s wait between RecoveryStand and the gait select.
        Rig gap(true);
        gap.enter();
        gap.wait(1500ms);
        gap.state.app_key = true;
        gap.tick(classic);
        gap.state.app_key = false;
        for (int i = 0; i < 2000 && gap.robot.recovery == 0; ++i) gap.tick();
        require(gap.robot.recovery == 1 && gap.robot.gaits == 0 && gap.runner.phase() == Phase::recovering, "in the gap");
        gap.state.app_stop = true;
        gap.wait(5s);
        require(gap.robot.gaits == 0 && gap.runner.phase() == Phase::high, "app stop before the gait select cancels it");
        // 12/03 18:56: the same STOP in the same gap does not cancel a remote-pressed handover.
        Rig remote(true);
        remote.enter();
        remote.wait(1500ms);
        remote.tick(classic);
        for (int i = 0; i < 2000 && remote.robot.recovery == 0; ++i) remote.tick();
        remote.state.app_stop = true;
        remote.state.app_stop_pressed = true;
        remote.tick();
        remote.state.app_stop_pressed = false;
        remote.wait(5s);
        require(remote.robot.gaits == 1 && !remote.events.ordered({Event::gait_cancelled}),
                "an app stop must not cancel a remote-pressed gait select");
    }
    {
        // App START+RIGHT (ClassicWalk): same stillness gate, ack IGNORED not_stopped, then STARTED.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        require(acked(live.app_tick(app, {live.key("START+RIGHT", "ClassicWalk", "c1")}), "IGNORED", "not_stopped") &&
                    live.runner.phase() == Phase::policy,
                "app handover right after policy must be ignored with not_stopped");
        for (int i = 0; i < 100; ++i) live.app_tick(app, i % 4 == 0 ? std::vector<std::string>{live.velocity(.6)}
                                                                     : std::vector<std::string>{});
        require(acked(live.app_tick(app, {live.key("START+RIGHT", "ClassicWalk", "c2")}), "IGNORED", "not_stopped"),
                "app handover while the app drives must be ignored");
        for (int i = 0; i < 400; ++i) live.app_tick(app);
        require(acked(live.app_tick(app, {live.key("START+LEFT", "FreeWalk", "f")}), "STARTED") &&
                    live.runner.phase() == Phase::sitting,
                "app handover after the deadman stop and 1 s still must start");
    }

    {
        // A7 11/29: app StartPolicy (START+UP) from factory takes the remote's Up+START branch: same start()
        // and gates. App STOP held wins (IGNORED stopped), a remote in use wins (IGNORED remote).
        Rig live(true);
        AppInput app(live.events, token);
        require(acked(live.app_tick(app, {live.key("START+UP", "StartPolicy", "s0")}), "IGNORED", "stopped") &&
                    live.runner.phase() == Phase::high && live.robot.writes == 0,
                "app START while the app STOP is held must be ignored");
        live.open(app);
        require(acked(live.app_tick(app, {live.key("START+UP", "StartPolicy", "s1")}, dog), "IGNORED", "remote") &&
                    live.runner.phase() == Phase::high && live.robot.writes == 0,
                "app START while the remote is in use must be ignored");
        require(acked(live.app_tick(app, {live.key("START+UP", "StartPolicy", "s2")}), "STARTED") &&
                    live.runner.phase() != Phase::high,
                "app START from factory must start the policy like the remote Up+START");
        live.wait(3500ms);
        require(live.runner.phase() == Phase::policy, "app START must reach policy like the remote");
        Rig remote(true);
        remote.enter();
        require(remote.runner.phase() == live.runner.phase(), "app and remote START end in the same phase");
    }
    {
        // A7 Codex r3 P1: app STOP cancels an app-started START before policy. The stand-up sits down under
        // control and returns to factory; it never reaches policy. A START from the remote is not cancelled.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        require(acked(live.app_tick(app, {live.key("START+UP", "StartPolicy", "x1")}), "STARTED"), "app START");
        live.app_tick(app);
        const auto before = live.runner.phase();
        require(before == Phase::acquiring || before == Phase::standing || before == Phase::folding, "taking over");
        live.app_tick(app, {live.stop(true)});
        require(live.events.ordered({Event::app_start_cancelled}), "app STOP must cancel the app START");
        for (int i = 0; i < 1600; ++i) live.app_tick(app);
        require(live.runner.phase() == Phase::high && live.robot.factory &&
                    !live.events.ordered({Event::policy_start}),
                "a cancelled app START sits and returns to factory without entering policy");
        Rig remote(true);
        AppInput remote_app(remote.events, token);
        remote.app_tick(remote_app, {}, start);
        remote.app_tick(remote_app, {remote.stop(true)});
        for (int i = 0; i < 800; ++i) remote.app_tick(remote_app);
        require(remote.runner.phase() == Phase::policy && !remote.events.ordered({Event::app_start_cancelled}),
                "app STOP does not cancel a START from the physical remote (it zeroes the walk in policy)");
    }
    {
        // Codex r4 P1: app STOP while the START's mode call is in flight is recorded at once. A pending
        // check that returns factory submits no release; a later unlock cannot revive the request.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.modes.delayed_call = ModeCall::check_acquire;
        require(acked(live.app_tick(app, {live.key("START+UP", "StartPolicy", "p1")}), "STARTED"), "app START");
        live.app_tick(app, {live.stop(true, 2)});
        require(live.events.ordered({Event::app_start_cancelled}), "cancel recorded while the check is in flight");
        live.app_tick(app, {live.stop(false, 2)});   // the operator unlocks before the RPC returns
        live.modes.delayed_call.reset();
        for (int i = 0; i < 1600; ++i) live.app_tick(app);
        require(live.runner.phase() == Phase::high && live.robot.factory && live.robot.writes == 0 &&
                    !live.events.ordered({Event::policy_start}),
                "a cancelled START never releases factory or stands after the unlock");
        // A release already in flight that lands in low sits down under control and returns to factory.
        Rig rel(true);
        AppInput rapp(rel.events, token);
        rel.open(rapp);
        rel.modes.delayed_call = ModeCall::release_factory;
        rel.app_tick(rapp, {rel.key("START+UP", "StartPolicy", "p2")});
        for (int i = 0; i < 30; ++i) rel.app_tick(rapp);
        require(rel.runner.phase() == Phase::acquiring, "release in flight");
        rel.app_tick(rapp, {rel.stop(true, 2)});
        rel.modes.delayed_call.reset();
        rel.app_tick(rapp);
        require(rel.runner.phase() == Phase::sitting, "a release landing in low after app STOP sits down");
        for (int i = 0; i < 1600; ++i) rel.app_tick(rapp);
        require(rel.runner.phase() == Phase::high && rel.robot.factory && !rel.events.ordered({Event::policy_start}),
                "and returns to factory without policy");
    }
    {
        // Codex r4 P1: the physical L2+B on the same tick as app STOP during an app stand-up still damps.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.app_tick(app, {live.key("START+UP", "StartPolicy", "e1")});
        live.app_tick(app);
        require(live.runner.phase() == Phase::standing || live.runner.phase() == Phase::folding, "standing up");
        live.app_tick(app, {live.stop(true, 2)}, emergency);
        require(live.runner.phase() != Phase::sitting && live.robot.position_gain == 0,
                "remote L2+B wins over the app START cancel: damp at once");
        // Codex r5 P2: the damp ends the app's ownership. A physical L2+A restand under the still-held app
        // STOP is the remote's own START and is not cancelled as the app's.
        for (int i = 0; i < 20; ++i) live.app_tick(app);
        // Codex r6 P3: the restand must actually reach policy, not merely avoid a cancel.
        require(live.runner.phase() == Phase::damping, "the emergency leaves the runner damping");
        live.app_tick(app, {}, lie);
        for (int i = 0; i < 700; ++i) live.app_tick(app);
        require(live.runner.phase() == Phase::policy &&
                    std::count(live.events.seen.begin(), live.events.seen.end(), Event::app_start_cancelled) == 0,
                "a physical restand after the emergency reaches policy under the held app STOP");
    }
    {
        // Codex e3daa4d7 P1: STOP and its unlock drained in the same batch still cancel the app START,
        // both while taking over (acquiring) and while standing up. The unlock cannot resume it.
        for (const bool wait_stand : {false, true}) {
            Rig live(true);
            AppInput app(live.events, token);
            live.open(app);
            require(acked(live.app_tick(app, {live.key("START+UP", "StartPolicy", "b1")}), "STARTED"), "app START");
            for (int i = 0; wait_stand && i < 800 && live.runner.phase() != Phase::standing &&
                            live.runner.phase() != Phase::folding; ++i)
                live.app_tick(app);
            const auto at = live.runner.phase();
            require(!wait_stand || at == Phase::standing || at == Phase::folding, "standing up");
            live.app_tick(app, {live.stop(true, 2, token, 1us), live.stop(false, 2)});
            require(live.events.ordered({Event::app_start_cancelled}), "STOP + unlock in one batch must cancel");
            for (int i = 0; i < 1600; ++i) live.app_tick(app);
            require(live.runner.phase() == Phase::high && live.robot.factory &&
                        !live.events.ordered({Event::policy_start}),
                    "a START cancelled in the same batch as the unlock never enters policy");
        }
    }
    {
        // Codex r7 P1: a queued app START followed by STOP and its unlock, all before one control tick, must not
        // start a stand-up (SF-02: an unlock never resumes motion). P2: an app key in the same batch as a STOP
        // that cancels an app stand-up is ignored, not acknowledged as STARTED by the cancel's own transition.
        const auto ack_of = [](const std::vector<AppAck>& acks, const char* id) -> const AppAck* {
            for (const auto& a : acks) if (a.request_id == id) return &a;
            return nullptr;
        };
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        const auto acks = live.app_tick(app, {live.key("START+UP", "StartPolicy", "q1", 2us),
                                              live.stop(true, 2, token, 1us), live.stop(false, 2)});
        const auto* q1 = ack_of(acks, "q1");
        require(q1 && std::string_view(q1->result) == "IGNORED" && q1->reason && std::string_view(q1->reason) == "stopped",
                "a START queued before STOP + unlock in one batch is ignored as stopped");
        for (int i = 0; i < 100; ++i) live.app_tick(app);
        require(live.runner.phase() == Phase::high && live.robot.writes == 0 && live.robot.factory,
                "and nothing stands up");
        live.app_tick(app, {live.key("START+UP", "StartPolicy", "q2")});
        for (int i = 0; i < 800 && live.runner.phase() != Phase::standing && live.runner.phase() != Phase::folding; ++i)
            live.app_tick(app);
        require(live.runner.phase() == Phase::standing || live.runner.phase() == Phase::folding, "standing up");
        const auto mixed = live.app_tick(app, {live.stop(true, 3, token, 2us), live.stop(false, 3, token, 1us),
                                               live.key("R2+A", "Stretch", "q3")});
        const auto* q3 = ack_of(mixed, "q3");
        require(q3 && std::string_view(q3->result) == "IGNORED", "a key cancelled with the stand-up is not STARTED");
        require(live.events.ordered({Event::app_start_cancelled}), "the STOP still cancels the stand-up");
    }
    {
        // Codex r8 P2: the connector repeats the held STOP every output cycle. A repeat (same id, already
        // stopped) is not a new STOP: StandDown next to it still runs.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.tick(start);
        live.wait(3500ms);
        require(live.runner.phase() == Phase::policy, "policy");
        live.app_tick(app, {live.stop(true, 2)});
        const auto acks = live.app_tick(app, {live.stop(true, 2, token, 1us), live.key("L2+A", "StandDown", "sd")});
        bool started = false;
        for (const auto& a : acks) started = started || (a.request_id == "sd" && std::string_view(a.result) == "STARTED");
        require(started, "StandDown next to a repeated held STOP still runs");
    }
    {
        // Codex e3daa4d7 P1: LowState going stale on the same tick as app STOP during an app stand-up damps
        // (the stale guard), never a blind position-controlled sit on the last joint sample.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.app_tick(app, {live.key("START+UP", "StartPolicy", "s1")});
        for (int i = 0; i < 800 && live.runner.phase() != Phase::standing && live.runner.phase() != Phase::folding; ++i)
            live.app_tick(app);
        require(live.runner.phase() == Phase::standing || live.runner.phase() == Phase::folding, "standing up");
        for (int i = 0; i < 10; ++i) live.app_tick(app, {}, 0, 0, false);   // 50 ms: not yet stale
        live.app_tick(app, {live.stop(true, 2)}, 0, 0, false);              // 55 ms: stale on the STOP tick
        require(live.runner.phase() != Phase::sitting && live.robot.position_gain == 0,
                "app STOP with stale LowState damps instead of a blind sit");
        require(live.events.ordered({Event::app_start_cancelled}), "and still cancels the app START");
        for (int i = 0; i < 1600; ++i) live.app_tick(app);
        require(live.runner.phase() == Phase::high && live.robot.factory && !live.events.ordered({Event::policy_start}),
                "and returns to factory without policy");
    }
    {
        // A7 dry-run: the same app START reaches the start branch with zero LowCmd writes.
        Rig dry(false);
        AppInput app(dry.events, token);
        dry.open(app);
        const auto acks = dry.app_tick(app, {dry.key("START+UP", "StartPolicy", "d1")});
        dry.wait(3500ms);
        require(acks.size() == 1 && dry.robot.writes == 0, "dry-run app START must write no LowCmd");
        std::cout << "A7_DRY_RUN app_start ack=" << acks[0].result << " reason=" << (acks[0].reason ? acks[0].reason : "-")
                  << " phase=" << acks[0].phase << " final_phase=" << static_cast<int>(dry.runner.phase())
                  << " lowcmd_writes=" << dry.robot.writes << '\n';
    }
    // App input (APP-MOVES.md): the same handling as the physical remote.
    {
        // App key outside policy is ignored by the runner's own guard; from policy it starts the move.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        require(acked(live.app_tick(app, {live.key("R1+B", "Sit", "a")}), "IGNORED", "phase") &&
                    live.runner.phase() == Phase::high,
                "app R1+B in factory must be ignored");
        live.tick(start);
        live.wait(3500ms);
        require(live.runner.phase() == Phase::policy, "policy");
        const auto acks = live.app_tick(app, {live.key("R1+B", "Sit", "b")});
        require(acked(acks, "STARTED") && acks[0].request_id == "b" && std::string_view(acks[0].phase) == "dog_sitting",
                "app R1+B from policy must start the dog sit and ack STARTED");
        require(live.events.seen.back() == Event::app_key || live.events.ordered({Event::dog_sit, Event::app_key}),
                "app key must be traced");
        // The key is pressed for one tick only: a repeat during the move is dropped like a remote press.
        require(acked(live.app_tick(app, {live.key("R1+B", "RiseSit", "c")}), "IGNORED", "phase"),
                "app R1+B during the sit-down motion must be ignored");
        for (int i = 0; i < 400; ++i) live.app_tick(app);
        require(acked(live.app_tick(app, {live.key("R1+B", "RiseSit", "d")}), "STARTED") &&
                    live.runner.move() == Move::dog_rise,
                "app R1+B while holding the dog sit must rise");
    }
    {
        // --lateral-min (21:25): a slow side command of 0.10 leaves at 0.10, not the default 0.15 floor.
        for (const double lateral : {.10, .15}) {
            Options options;
            options.live = true;
            options.lateral_min = lateral;
            Rig live(options);
            AppInput app(live.events, token);
            live.open(app);
            live.enter();
            for (int i = 0; i < 100; ++i)
                live.app_tick(app, i % 4 == 0 ? std::vector<std::string>{live.velocity(0, .10)} : std::vector<std::string>{});
            require(std::abs(live.events.last_command[1] - float(std::max(lateral, .10))) < 1e-4f,
                    "side 0.10 leaves at max(0.10, lateral_min)");
        }
        for (const double bad : {-.01, .16, std::nan("")}) {
            Options options;
            options.lateral_min = bad;
            bool threw = false;
            try { Rig rig(options); } catch (const std::invalid_argument&) { threw = true; }
            require(threw, "lateral_min outside 0-0.15 is refused");
        }
    }
    {
        // App velocity reaches the policy command through the same shaping and slew as the stick,
        // and expires to zero 0.3 s after the last packet.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        for (int i = 0; i < 300; ++i) {
            const auto acks = live.app_tick(app, i % 4 == 0 ? std::vector<std::string>{live.velocity(.6)}
                                                            : std::vector<std::string>{});
            if (i % 4 == 0) require(acked(acks, "ACCEPTED") && std::string_view(acks[0].phase) == "policy",
                                    "velocity packet must be accepted in policy");
        }
        require(live.events.last_want[0] == .6 && std::abs(live.events.last_command[0] - .6f) < 1e-4f,
                "app velocity must reach the policy command");
        for (int i = 0; i < 56; ++i) live.app_tick(app);  // 0.295 s after the last packet (sent 15 ms before)
        require(live.events.last_want[0] == .6, "app velocity must hold inside the deadman window");
        for (int i = 0; i < 6; ++i) live.app_tick(app);
        require(live.events.last_want[0] == 0, "app velocity must expire to zero after 0.3 s");
        for (int i = 0; i < 200; ++i) live.app_tick(app);
        require(live.events.last_command[0] == 0, "policy command must slew to zero after expiry");
        // Out-of-range values are clamped to what the stick can ask for.
        for (int i = 0; i < 10; ++i) live.app_tick(app, {live.velocity(1.9, -1.0, 2.5)});
        require(live.events.last_want == Wanted{1.5, -.8, 1.5}, "app velocity must be clamped to the stick range");
    }
    {
        // Physical remote wins: a stick or any key drops app velocity and keys (ack IGNORED remote).
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        for (int i = 0; i < 20; ++i) live.app_tick(app, {live.velocity(.6)});
        const auto acks = live.app_tick(app, {live.velocity(.6)}, 0, .5f);
        require(acked(acks, "IGNORED", "remote") && acks[0].remote, "app velocity under a physical stick must be ignored");
        for (int i = 0; i < 4; ++i) live.app_tick(app, {}, 0, .5f);
        require(live.events.last_want[0] == .375, "physical stick must drive the policy, not the app");
        live.app_tick(app);
        live.app_tick(app);
        live.app_tick(app);
        live.app_tick(app);
        require(live.events.last_want[0] == 0, "app velocity cleared by the physical stick must not come back");
        constexpr int r2 = 1 << 4;
        require(acked(live.app_tick(app, {live.key("R2+A", "Stretch", "s")}, r2), "IGNORED", "remote") &&
                    live.runner.phase() == Phase::policy,
                "app key while a physical key is held must be ignored");
        require(acked(live.app_tick(app, {live.key("R2+A", "Stretch", "s2")}, 0, .5f), "IGNORED", "remote") &&
                    live.runner.phase() == Phase::policy,
                "app key while the physical stick is deflected must be ignored");
        // The app damp is the exception: it always passes.
        require(acked(live.app_tick(app, {live.key("L2+B", "Damp", "d")}, 0, .5f), "STARTED") &&
                    live.runner.phase() == Phase::damping,
                "app L2+B must damp even under a physical stick");
    }
    {
        // The held physical remote wins over the app STOP (팀장 11/30 23:15, replaces 11/28): under the lock the
        // stick drives, letting go stands still (want 0), and the lock itself stays until the app release.
        // App motion stays at zero and is ignored "stopped" for the whole lock.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        for (int i = 0; i < 20; ++i) live.app_tick(app, {}, 0, .5f);
        require(live.events.last_want[0] == .375, "physical stick must drive before the app stop");
        for (int i = 0; i < 20; ++i) live.app_tick(app);
        const auto acks = live.app_tick(app, {live.stop(true)});
        require(acked(acks, "ACCEPTED") && acks[0].stopped, "app stop must be accepted");
        // (a) App velocity under the lock: ignored "stopped", want stays 0.
        for (int i = 0; i < 20; ++i)
            require(acked(live.app_tick(app, {live.velocity(.6)}), "IGNORED", "stopped"), "app velocity under the lock is ignored");
        require(live.events.last_want[0] == 0 && live.runner.phase() == Phase::policy,
                "app velocity must not move the robot under the app stop");
        // (b) Physical stick under the lock: want follows the stick, the policy keeps walking.
        for (int i = 0; i < 20; ++i) live.app_tick(app, {}, 0, .5f);
        require(live.events.last_want[0] == .375 && live.runner.phase() == Phase::policy,
                "the held physical stick must drive under the app stop");
        const auto under = live.app_tick(app, {live.stop(true)}, 0, .5f);
        require(acked(under, "ACCEPTED") && under[0].remote && under[0].stopped,
                "ack under a deflected stick must report remote and stopped");
        // (c) Let go of the stick: want 0, the app lock is still held.
        for (int i = 0; i < 20; ++i) live.app_tick(app);
        require(live.events.last_want[0] == 0, "releasing the stick must stand still");
        const auto still = live.app_tick(app, {live.velocity(.6)});
        require(acked(still, "IGNORED", "stopped") && still[0].stopped, "the app stop must survive the stick");
        for (int i = 0; i < 20; ++i) live.app_tick(app, {live.velocity(.6)});
        require(live.events.last_want[0] == 0, "app velocity must not lift the app stop");
        require(acked(live.app_tick(app, {live.stop(false)}), "ACCEPTED"), "app release must be accepted");
        for (int i = 0; i < 4; ++i) live.app_tick(app, {live.velocity(.6)});
        require(live.events.last_want[0] > 0, "after the app release app velocity drives again");
        for (int i = 0; i < 20; ++i) live.app_tick(app, {}, 0, .5f);
        require(live.events.last_want[0] == .375, "after the app release the physical stick drives");
        // Remote L2+B still damps while the app stop holds.
        live.app_tick(app, {live.stop(true)});
        live.app_tick(app, {}, emergency);
        require(live.runner.phase() == Phase::damping, "physical L2+B must still damp during an app stop");
    }
    {
        // Codex pr550 H4: a (re)started runner holds the app STOP until the connector releases it (SF-02).
        // App velocity is ignored "stopped" and the ack says so. The held physical stick still drives
        // (팀장 11/30 23:15), and letting go of it leaves the lock in place.
        Rig live(true);
        AppInput app(live.events, token);
        live.enter();
        for (int i = 0; i < 20; ++i) live.app_tick(app, {}, 0, .5f);
        require(live.events.last_want[0] == .375, "the physical stick must drive a fresh runner's app stop");
        for (int i = 0; i < 20; ++i) live.app_tick(app);
        const auto acks = live.app_tick(app, {live.velocity(.6)});
        require(acked(acks, "IGNORED", "stopped") && acks[0].stopped, "velocity before the release must be ignored");
        for (int i = 0; i < 20; ++i) live.app_tick(app, {live.velocity(.6)});
        require(live.events.last_want[0] == 0, "a fresh runner must start with the app stop held");
        const auto released = live.app_tick(app, {live.stop(false, 7)}, 0, .5f);
        require(acked(released, "ACCEPTED") && !released[0].stopped, "the release ack must report unlocked");
        for (int i = 0; i < 20; ++i) live.app_tick(app, {}, 0, .5f);
        require(live.events.last_want[0] == .375, "after the release the stick drives");
    }
    {
        // Review F2 (M4 · M7): app velocity received before a STOP is dropped at the STOP, and a release
        // right after it (inside the 0.3 s velocity window) does not bring the old velocity back.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        for (int i = 0; i < 4; ++i) live.app_tick(app, {live.velocity(.6)});
        require(live.events.last_want[0] > 0, "app velocity drives");
        live.app_tick(app, {live.stop(true, 3)});
        require(acked(live.app_tick(app, {live.velocity(.6)}), "IGNORED", "stopped"), "velocity while stopped is ignored");
        live.app_tick(app, {live.stop(false, 3)});
        live.app_tick(app);
        require(live.events.last_want[0] == 0, "a release must not revive velocity received before the stop");
    }
    {
        // Codex pr550 H2: a release decided before a newer STOP (older id, later seq) must not lift it.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        live.app_tick(app, {live.stop(true, 9)});
        // The lock is probed with app velocity: the physical stick drives over it (팀장 11/30 23:15).
        require(acked(live.app_tick(app, {live.stop(false, 8)}), "IGNORED", "stale"), "stale release ignored");
        for (int i = 0; i < 20; ++i)
            require(acked(live.app_tick(app, {live.velocity(.6)}), "IGNORED", "stopped"), "velocity after a stale release");
        require(live.events.last_want[0] == 0, "a stale release must leave the newer stop held");
        require(acked(live.app_tick(app, {live.stop(false, 9)}), "ACCEPTED"), "release of the newest stop");
        for (int i = 0; i < 4; ++i) live.app_tick(app, {live.velocity(.6)});
        require(live.events.last_want[0] > 0, "the newest stop's release unlocks");
    }
    {
        // Codex pr550 H3: a same-host sender without the session token cannot release the STOP,
        // and its packets do not consume seq (the connector's next packet still counts).
        Rig live(true);
        AppInput app(live.events, token);
        live.enter();
        const auto real = live.stop(false);
        const std::string forged = live.stop(false, 99, "ffffffffffffffffffffffffffffffff");
        const std::string bare = "{\"seq\":" + std::to_string(live.seq()) + ",\"stop\":0,\"id\":99}";
        require(live.app_tick(app, {forged, bare}).empty() && app.dropped() == 2, "untokened packets dropped");
        // The lock is read from the state, not the stick: the physical stick drives over it (팀장 11/30 23:15),
        // and no packet is sent here so the connector's older release keeps its seq.
        for (int i = 0; i < 20; ++i) live.app_tick(app);
        require(live.state.app_stop && live.events.last_want[0] == 0, "a forged release must not unlock");
        AppInput empty(live.events, "");
        require(empty.receive(live.time, real, 40000) != nullptr, "a runner without a token accepts nothing");
        require(acked(live.app_tick(app, {real}), "ACCEPTED") && !live.state.app_stop, "the connector's release still counts");
    }
    {
        // Physical L2+B wins over any app key in the same tick; an app damp beats an app move in one batch.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        live.app_tick(app, {live.key("R2+A", "Stretch", "s")}, emergency);
        require(live.runner.phase() == Phase::damping, "physical L2+B must damp over an app key");
        Rig other(true);
        AppInput second(other.events, token);
        other.open(second);
        other.enter();
        const auto acks = other.app_tick(second, {other.key("R2+A", "Stretch", "s"), other.key("L2+B", "Damp", "d", -1ns)});
        require(other.runner.phase() == Phase::damping && acks.size() == 2 &&
                    std::string_view(acks[0].reason) == "busy" && std::string_view(acks[1].result) == "STARTED",
                "app damp must win over another app key in the same tick");
    }
    {
        // Malformed, stale, replayed and future packets are dropped without an ack and change nothing.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        live.enter();
        const auto fresh = live.key("R2+A", "Stretch", "x");
        std::vector<std::string> bad{
            live.key("R2+A", "Stretch", "old", 600ms), live.key("R2+A", "Stretch", "future", -50ms),
            live.key("R2+A", "Sit", "wrong-action"), live.key("L2+X", "Damp", "bad-key"),
            "{\"seq\":1,\"vx\":0.5}", "not json", "{\"seq\":-5,\"vx\":0,\"vy\":0,\"wz\":0}",
            "{\"seq\":" + std::to_string(live.seq()) + ",\"vx\":NaN,\"vy\":0,\"wz\":0}",
            std::string(600, ' '),
        };
        require(live.app_tick(app, bad).empty() && live.runner.phase() == Phase::policy && app.dropped() == bad.size(),
                "bad packets must be dropped");
        require(std::count(live.events.seen.begin(), live.events.seen.end(), Event::app_drop) == 1,
                "drop events are rate limited");
        const auto acks = live.app_tick(app, {fresh, fresh});
        require(acks.size() == 1 && acked(acks, "STARTED") && app.dropped() == bad.size() + 1,
                "fresh packet must start once and its replay must be dropped");
    }
    {
        // mai 11/30 23:45 A: a 0 gait RPC is not proof. Check the firmware state.
        require(gait_confirmed(Gait::classic, 2010u, std::nullopt) && !gait_confirmed(Gait::classic, 100u, std::nullopt) &&
                    !gait_confirmed(Gait::classic, std::nullopt, std::nullopt),
                "classic is error_code 2010");
        require(gait_confirmed(Gait::free_walk, 100u, std::string("mcf")) &&
                    !gait_confirmed(Gait::free_walk, 2010u, std::string("mcf")) &&
                    !gait_confirmed(Gait::free_walk, 100u, std::string()) &&
                    !gait_confirmed(Gait::free_walk, 100u, std::nullopt) &&
                    !gait_confirmed(Gait::free_walk, std::nullopt, std::string("mcf")),
                "free walk is not 2010 with mcf on");
        const auto count = [](const Events& events, Event event) {
            return std::count(events.seen.begin(), events.seen.end(), event);
        };
        // (a) Classic: the RPC answers 0 but 2010 never comes. Three attempts, then a failure event, no FACTORY_GAIT.
        Rig missed(true);
        missed.robot.gait_takes = false;
        missed.enter();
        missed.tick(emergency);
        missed.tick(classic);
        missed.wait(20s);
        require(missed.robot.gaits == 3 && count(missed.events, Event::factory_gait_failed) == 1 &&
                    count(missed.events, Event::factory_gait) == 0 && missed.runner.phase() == Phase::high,
                "classic without 2010 must fail after three attempts without FACTORY_GAIT");
        // (b) Classic: 2010 arrives. FACTORY_GAIT, no failure.
        Rig took(true);
        took.enter();
        took.tick(emergency);
        took.tick(classic);
        took.wait(6s);
        require(took.robot.gaits == 1 && took.robot.sport_code == 2010u && count(took.events, Event::factory_gait) == 1 &&
                    count(took.events, Event::factory_gait_failed) == 0 && took.runner.phase() == Phase::high,
                "classic with 2010 must succeed once");
        // 2010 arrives late, inside the 2 s window.
        Rig late(true);
        late.robot.gait_takes = false;
        late.enter();
        late.tick(emergency);
        late.tick(classic);
        for (int i = 0; i < 4000 && late.robot.gaits == 0; ++i) late.tick();
        late.wait(1s);
        late.robot.sport_code = 2010u;
        late.wait(1s);
        require(late.robot.gaits == 1 && count(late.events, Event::factory_gait) == 1, "late 2010 inside the window");
        // (c) Free walk: 100 with mcf on succeeds; the Classic code left over (2010) fails.
        Rig walk(true);
        walk.enter();
        walk.tick(emergency);
        walk.tick(free_walk);
        walk.wait(6s);
        require(walk.robot.gaits == 1 && count(walk.events, Event::factory_gait) == 1 &&
                    count(walk.events, Event::factory_gait_failed) == 0,
                "free walk with 100 and mcf must succeed");
        Rig stuck(true);
        stuck.robot.gait_takes = false;
        stuck.robot.sport_code = 2010u;
        stuck.enter();
        stuck.tick(emergency);
        stuck.tick(free_walk);
        stuck.wait(20s);
        require(stuck.robot.gaits == 3 && count(stuck.events, Event::factory_gait_failed) == 1 &&
                    count(stuck.events, Event::factory_gait) == 0,
                "free walk still in Classic (2010) must fail");
    }
    {
        // mai 11/30 23:45 B: double control guard. Policy reads CheckMode about once a second.
        const auto count = [](const Events& events, Event event) {
            return std::count(events.seen.begin(), events.seen.end(), event);
        };
        // (d) CheckMode names 'mcf' during policy: no LowCmd from the tick that reads it, one event, no damping.
        Rig taken(true);
        taken.enter();
        taken.wait(2500ms);
        require(taken.robot.name_calls >= 2 && taken.robot.name_calls <= 4, "policy must read CheckMode about once a second");
        taken.robot.firmware_name = "mcf";
        bool silent = false;
        for (int i = 0; i < 400 && count(taken.events, Event::firmware_took_over) == 0; ++i) {
            const auto before = taken.robot.writes;
            taken.tick();
            silent = taken.robot.writes == before;
        }
        const auto writes = taken.robot.writes;
        const auto damping = count(taken.events, Event::damping);
        taken.wait(3s);
        require(count(taken.events, Event::firmware_took_over) == 1 && silent && taken.robot.writes == writes &&
                    count(taken.events, Event::damping) == damping && taken.runner.phase() == Phase::high,
                "firmware takeover must stop LowCmd at once, once, without damping");
        // A takeover during a factory move replay (also LowCmd) is the same.
        Rig move(true);
        move.enter();
        move.tick(stretch);
        move.robot.firmware_name = "mcf";
        move.wait(1500ms);
        require(count(move.events, Event::firmware_took_over) == 1 && move.runner.phase() == Phase::high,
                "takeover during a move");
        // (e) CheckMode errors or timeouts never stop the policy; only a run of failures is recorded.
        Rig flaky(true);
        flaky.enter();
        flaky.robot.name_fails = true;
        const auto before = flaky.robot.writes;
        flaky.wait(5s);
        require(flaky.runner.phase() == Phase::policy && flaky.robot.writes - before == 1000 &&
                    count(flaky.events, Event::firmware_took_over) == 0 &&
                    count(flaky.events, Event::mode_watch_failed) == 1,
                "CheckMode failures must not stop LowCmd (one record per run of failures)");
        flaky.robot.name_fails = false;
        flaky.wait(2s);
        flaky.robot.name_fails = true;
        flaky.wait(4s);
        require(count(flaky.events, Event::mode_watch_failed) == 2 && flaky.runner.phase() == Phase::policy,
                "a new run of failures is recorded again");
        // A CheckMode still in flight never blocks a handover: the return waits for it, then proceeds.
        Rig busy(true);
        busy.enter();
        busy.modes.delayed_call = ModeCall::watch_low;
        busy.wait(1500ms);
        busy.tick(classic);
        require(busy.runner.phase() == Phase::sitting, "handover with a CheckMode in flight");
        busy.wait(2500ms);
        busy.modes.delayed_call.reset();
        busy.wait(8s);
        require(busy.robot.factory && busy.runner.phase() == Phase::high &&
                    count(busy.events, Event::factory_gait) == 1 && count(busy.events, Event::firmware_took_over) == 0,
                "handover after a CheckMode in flight");
    }
    {
        // app-lx 11/30 23:56: every factory gait change START begins reports target, who pressed it and result.
        using Texts = std::vector<std::string>;
        // Remote START+RIGHT from policy: one GAIT_CHANGE {classic remote}, keys during the sit change nothing,
        // then FACTORY_GAIT {classic}.
        Rig remote(true);
        remote.enter();
        remote.wait(1500ms);
        remote.tick(classic);
        require(remote.runner.phase() == Phase::sitting, "remote handover sits");
        remote.tick();
        remote.tick(free_walk);
        remote.wait(500ms, classic);
        remote.wait(8s);
        require(remote.events.texts_of(Event::gait_change) == Texts{"classic remote"} &&
                    remote.events.texts_of(Event::factory_gait) == Texts{"classic"} &&
                    remote.events.ordered({Event::gait_change, Event::sit_down, Event::factory_handover,
                                           Event::mode_high, Event::factory_gait}),
                "remote gait change reported once with its result; keys during the sit are ignored");
        // App START+LEFT: GAIT_CHANGE {free_walk app}; the firmware never shows it, FACTORY_GAIT_FAILED {free_walk}.
        Rig app_rig(true);
        app_rig.robot.gait_takes = false;
        AppInput app(app_rig.events, token);
        app_rig.open(app);
        app_rig.enter();
        for (int i = 0; i < 300; ++i) app_rig.app_tick(app);
        require(acked(app_rig.app_tick(app, {app_rig.key("START+LEFT", "FreeWalk", "g1")}), "STARTED"), "app free walk");
        for (int i = 0; i < 5000; ++i) app_rig.app_tick(app);
        require(app_rig.events.texts_of(Event::gait_change) == Texts{"free_walk app"} &&
                    app_rig.events.texts_of(Event::factory_gait_failed) == Texts{"free_walk"} &&
                    app_rig.events.texts_of(Event::factory_gait).empty(),
                "app gait change reported with source and failed result");
        // From damping (no sit): reported the same way.
        Rig damped(true);
        damped.enter();
        damped.tick(emergency);
        damped.tick(free_walk);
        damped.wait(6s);
        require(damped.events.texts_of(Event::gait_change) == Texts{"free_walk remote"} &&
                    damped.events.texts_of(Event::factory_gait) == Texts{"free_walk"},
                "gait change from damping");
    }
    {
        // The status reply names the running low-level policy (lead 12/01 00:30: the agent chip shows the runner's
        // own name, missing field = unknown). This runner has only START, so "start" in policy and no field outside.
        Rig live(true);
        AppInput app(live.events, token);
        live.open(app);
        auto acks = live.app_tick(app, {live.velocity(0)});
        require(acks.size() == 1, "one reply outside policy");
        require(std::string_view(acks[0].phase) != "policy" && !acks[0].policy &&
                    ack_json(acks[0]).find("\"policy\"") == std::string::npos,
                "no policy field outside the policy phase");
        live.enter();
        acks = live.app_tick(app, {live.velocity(0)});
        require(acked(acks, "ACCEPTED") && std::string_view(acks[0].phase) == "policy" && acks[0].policy &&
                    std::string_view(acks[0].policy) == "start" &&
                    ack_json(acks[0]).find(",\"policy\":\"start\"") != std::string::npos,
                "policy reply names the START policy");
        live.tick(emergency);
        acks = live.app_tick(app, {live.velocity(0)});
        require(std::string_view(acks[0].phase) == "damping" && !acks[0].policy, "no policy field after damping");
    }
}
