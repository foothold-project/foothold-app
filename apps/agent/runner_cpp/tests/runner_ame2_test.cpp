// START+DOWN -> AME-2 policy in the runner: refusals, the session reset, the job each step, the
// joystick / app goal command, map loss, STOP, factory moves, START <-> AME-2 switch and the app ack.
#include "foothold/app_input.hpp"
#include "foothold/runner.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

using namespace foothold;
using namespace std::chrono_literals;

namespace {
constexpr int start_up = (1 << 12) | (1 << 2), start_down = (1 << 14) | (1 << 2);
constexpr int emergency = (1 << 5) | (1 << 9), dog = (1 << 0) | (1 << 9);

int failures = 0;
void check(bool ok, const std::string& what) {
    if (!ok) {
        std::cerr << "FAIL: " << what << '\n';
        ++failures;
    }
}
bool near(double a, double b, double tol = 1e-6) { return std::abs(a - b) <= tol; }

struct FakeRobot final : Robot {
    bool factory = true, nonfinite = false;
    int writes = 0;
    Joints last{};
    RobotMode check_mode() override { return factory ? RobotMode::factory : RobotMode::low; }
    void release_mode() override { factory = false; }
    bool select_mode() override { factory = true; return true; }
    void recovery_stand() override {}
    bool select_gait(Gait) override { return true; }
    std::optional<std::string> mode_name() override { return factory ? std::optional<std::string>("mcf") : std::string(); }
    void send(const Joints& q, float, float) override {
        if (factory) { std::cerr << "LowCmd while factory\n"; std::exit(1); }
        ++writes;
        last = q;
        nonfinite |= !std::all_of(q.begin(), q.end(), [](float v) { return std::isfinite(v); });
    }
};

struct FakeModes final : ModeExecutor {
    explicit FakeModes(FakeRobot& r) : robot(r) {}
    FakeRobot& robot;
    std::optional<ModeRequest> pending;
    bool hold = false;   // a mode call in flight (the real ModeWorker answers later)
    void submit(ModeRequest request) override { pending = request; }
    std::optional<ModeResult> poll() override {
        if (!pending || hold) return std::nullopt;
        const auto request = *pending;
        pending.reset();
        return execute_mode(robot, request);
    }
};

struct FakeStart final : PolicyExecutor {
    int calls = 0;
    Outputs out;
    void submit(const Inputs&) override { ++calls; out.action.fill(0); }
    Inference poll(Outputs& o) override { o = out; return Inference::ready; }
};

struct FakeAme2 final : Ame2Executor {
    std::vector<ame2::Job> jobs;
    float action = .4f;
    bool fail = false;
    void submit(const ame2::Job& job) override { jobs.push_back(job); }
    Inference poll(Joints& a) override {
        a.fill(action);
        return fail ? Inference::failed : Inference::ready;
    }
};

struct Events final : Observer {
    std::vector<Event> seen;
    std::vector<std::string> texts;
    void event(Tick, Event e, EventInfo info) override {
        seen.push_back(e);
        texts.emplace_back(info.text ? info.text : "");
    }
    std::string last_text(Event e) const {
        for (std::size_t i = seen.size(); i-- > 0;) if (seen[i] == e) return texts[i];
        return "<none>";
    }
    int count(Event e) const { return int(std::count(seen.begin(), seen.end(), e)); }
};

struct Rig {
    FakeRobot robot;
    FakeModes modes{robot};
    FakeStart start;
    FakeAme2 ame2;
    Events events;
    Runner runner;
    LowState state;
    Ame2Input input;
    ame2::Frame frame;
    Tick time{};
    bool feed = true, fresh_map = true, fresh_pose = true;

    explicit Rig(bool with_ame2 = true)
        : runner(robot, start, events, Options{true}, &modes, with_ame2 ? &ame2 : nullptr) {
        state.q = to_sdk(sit_pose);
        frame.grid.fill(-.27f);
        frame.seq = 1;
        input.pose = {1.f, 2.f, .27f, 0.f};
        input.frame = &frame;
    }
    void tick(int keys = 0) {
        time += 5ms;
        state.stamp = time;
        state.remote.keys = keys;
        if (fresh_pose) input.pose_stamp = time;
        if (fresh_map) input.frame_stamp = time;
        // A new mapper frame every 100 ms (10 Hz).
        if (fresh_map && (time.time_since_epoch() / 5ms) % 20 == 0) ++frame.seq;
        runner.ame2_input(feed ? &input : nullptr);
        runner.tick(time, state);
        state.app_goal.reset();
    }
    void wait(std::chrono::milliseconds d, int keys = 0) {
        for (int i = 0; i < d / 5ms; ++i) tick(keys);
    }
    void enter_ame2() {
        tick(start_down);
        wait(3600ms);
    }
};

void refusals() {
    Rig none(false);
    none.tick(start_down);
    check(none.runner.phase() == Phase::high && none.events.last_text(Event::ame2_unavailable) == "not_loaded",
          "no model: refused not_loaded");
    Rig nosource;
    nosource.feed = false;
    nosource.tick(start_down);
    check(nosource.runner.phase() == Phase::high &&
              nosource.events.last_text(Event::ame2_unavailable) == "no_map_source" &&
              std::string(nosource.runner.refusal()) == "no_map_source",
          "no map source: refused");
    Rig stale;
    stale.input.frame = nullptr;
    stale.tick(start_down);
    check(stale.runner.phase() == Phase::high && stale.events.last_text(Event::ame2_unavailable) == "map_stale",
          "no map frame: refused map_stale");
    check(stale.events.count(Event::ame2_unavailable) == 1, "one event per press");
    stale.tick(start_down);
    check(stale.events.count(Event::ame2_unavailable) == 1, "held press does not repeat");
}

void session() {
    Rig r;
    check(r.runner.policy_name() == nullptr, "no policy name outside policy");
    r.enter_ame2();
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2, "START+DOWN walks AME-2");
    check(std::string(r.runner.policy_name()) == "ame2", "policy name ame2");
    check(r.events.last_text(Event::policy_start) == "ame2", "POLICY_START ame2");
    check(r.start.calls == 0, "START policy not run");
    check(r.ame2.jobs.size() >= 3, "AME-2 jobs at 50 Hz");
    const auto& first = r.ame2.jobs.front();
    check(first.reset && first.frame.has_value(), "first job resets the map with a frame");
    check(near(first.pose.x, 1.f) && near(first.pose.z, .27f), "job pose from the input");
    bool same_rows = true;
    for (int row = 1; row < ame2::hist_rows; ++row)
        for (int c = 0; c < ame2::prop_size; ++c)
            same_rows &= first.hist[row * ame2::prop_size + c] == first.hist[c];
    check(same_rows, "first prop_hist: 20 copies of the first row");
    check(first.hist[30] == 0.f, "first last action 0");
    check(first.cmds == (ame2::Cmds{0, 0, 0, 1}), "neutral command [0, 0, 0, 1]");
    const auto& second = r.ame2.jobs[1];
    check(!second.reset, "later jobs keep the map");
    check(second.hist[19 * ame2::prop_size + 30] == .4f, "adopted action is the next last action");
    int frames = 0;
    for (const auto& j : r.ame2.jobs) frames += j.frame.has_value();
    check(frames >= 1 && frames <= 1 + int(r.ame2.jobs.size()) / 4, "a frame only when a new one came (10 Hz)");
    const auto target = to_policy(r.robot.last);
    check(near(target[0], .1 + .25 * .4) && near(target[8], -1.5 + .25 * .4), "target = default + 0.25 a");
    // Stick forward: a 1 m goal ahead, heading on the body yaw.
    r.state.remote.ly = 1.f;
    r.wait(40ms);
    const auto& cmd = r.ame2.jobs.back().cmds;
    check(near(cmd[0], 1) && near(cmd[1], 0) && near(cmd[3], 1), "stick forward -> [1, 0, 0, 1]");
    r.state.remote.ly = 0.f;
    r.wait(40ms);
    check(r.ame2.jobs.back().cmds == (ame2::Cmds{0, 0, 0, 1}), "stick released -> neutral");
    // App goal: world (4, 2) from (1, 2) yaw 0 is 3 m ahead -> shortened below 2 m, heading = bearing 0.
    AppGoal goal{4, 2, std::nullopt};
    r.state.app_goal = goal;
    r.tick();
    r.wait(40ms);
    const auto& g = r.ame2.jobs.back().cmds;
    check(r.runner.ame2_goal_active() && near(g[0], 2, 1e-5) && near(g[1], 0) && near(g[3], 1), "app goal -> world goal");
    r.state.app_goal = AppGoal{1, 3, 1.0};   // 1 m left, heading 1 rad
    r.tick();
    r.wait(40ms);
    const auto& h = r.ame2.jobs.back().cmds;
    check(near(h[0], 0, 1e-6) && near(h[1], 1, 1e-6) && near(h[2], std::sin(1.)) && near(h[3], std::cos(1.)),
          "goal with yaw");
    r.state.remote.lx = -1.f;   // stick right: the goal is dropped
    r.wait(40ms);
    check(!r.runner.ame2_goal_active(), "stick clears the goal");
    r.state.remote.lx = 0;
    r.state.app_goal = goal;
    r.state.app_stop = true;
    r.tick();
    check(!r.runner.ame2_goal_active(), "app STOP refuses a goal");
    r.wait(40ms);
    check(r.ame2.jobs.back().cmds == (ame2::Cmds{0, 0, 0, 1}), "app STOP: neutral");
    r.state.app_stop = false;
    // Map loss: sit and return to factory.
    r.fresh_map = false;
    r.wait(400ms);
    check(r.events.last_text(Event::depth_lost) == "map_stale", "map loss recorded");
    r.wait(3s);
    check(r.runner.phase() == Phase::high, "map loss sits and returns to factory");
}

void stop_and_moves() {
    Rig r;
    r.enter_ame2();
    r.tick(dog);
    check(r.runner.phase() == Phase::dog_sitting, "R1+B dog sit from AME-2");
    r.wait(6s);
    r.tick();
    r.tick(dog);
    r.wait(8s);
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2, "rise returns to AME-2");
    check(r.events.count(Event::policy_start) == 2 && r.events.last_text(Event::policy_start) == "ame2",
          "new AME-2 session after the move");
    r.tick();
    r.tick((1 << 4) | (1 << 8));   // R2+A stretch (app Stretch)
    check(r.runner.phase() == Phase::moving, "R2+A stretch from AME-2");
    r.wait(12s);
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2, "stretch returns to AME-2");
    r.tick((1 << 5) | (1 << 8));   // L2+A (app StandDown)
    check(r.runner.phase() == Phase::sitting, "L2+A sits from AME-2");
    r.wait(2100ms);
    check(r.runner.phase() == Phase::damping, "sat down");
    r.tick();
    r.tick((1 << 5) | (1 << 8));   // L2+A again stands up into the same policy kind
    r.wait(3600ms);
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2, "L2+A restand keeps AME-2");
    r.tick(emergency);
    check(r.runner.phase() == Phase::damping, "L2+B damps");
    check(r.runner.policy_name() == nullptr, "no policy name while damping");
    Rig f;
    f.enter_ame2();
    f.ame2.fail = true;
    f.wait(40ms);
    check(f.runner.phase() == Phase::damping && f.events.count(Event::inference_failed) == 1, "failed inference damps");
}

void switching() {
    Rig r;
    r.tick(start_up);
    r.wait(3600ms);
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::start, "START+UP walks START");
    r.wait(1200ms);
    r.tick(start_down);
    check(r.runner.policy_kind() == PolicyKind::ame2 && r.runner.phase() == Phase::policy, "START -> AME-2 when stopped");
    r.tick();
    r.state.remote.ly = 1.f;
    r.wait(200ms);
    r.state.remote.ly = 0.f;
    r.tick(start_up);
    check(r.runner.policy_kind() == PolicyKind::ame2 && std::string(r.runner.refusal()) == "not_stopped",
          "AME-2 -> START refused while moving");
    r.tick();
    r.wait(1200ms);
    r.tick(start_up);
    check(r.runner.policy_kind() == PolicyKind::start && std::string(r.runner.policy_name()) == "start",
          "AME-2 -> START when stopped");

    Rig no_model(false);
    no_model.tick(start_up);
    no_model.wait(3600ms);
    const auto steps = no_model.runner.policy_steps();
    no_model.wait(200ms, start_down);
    check(no_model.runner.policy_kind() == PolicyKind::start && no_model.runner.policy_steps() > steps,
          "holding a refused AME-2 key does not pause START inference");
}

// The ±1.6 rad envelope count (mai 12/01 00:56): per joint, cumulative and over the last 50 adopted steps.
void clip_count() {
    std::array<float, 12> a{};
    a[0] = 6.5f;     // 0.25 * 6.5 = 1.625 > 1.6: clipped
    a[1] = -6.4f;    // exactly 1.6: not clipped
    a[11] = -20.f;   // also past the ±17 action clamp: clipped
    Joints action;
    std::copy(a.begin(), a.end(), action.begin());
    check(clipped_joints(action) == ((1u << 0) | (1u << 11)), "clipped joints mask");
    Joints zero{};
    check(clipped_joints(zero) == 0, "no clip at the default pose");

    Rig r;
    r.ame2.action = 7.f;   // every joint past the envelope
    r.enter_ame2();
    r.wait(1200ms);
    const auto& c = r.runner.ame2_clips();
    const auto steps = r.ame2.jobs.size();
    check(steps >= 60, "enough AME-2 steps");
    // The last job may still be pending; adopted steps are steps or steps - 1.
    check(c.total[0] + 1 >= steps && c.total[0] <= steps && c.total[0] == c.total[11], "every adopted step counted");
    check(c.last_second[5] == 50, "last second holds 50 steps: " + std::to_string(c.last_second[5]));
    const auto before = c.total[3];
    r.ame2.action = .4f;   // inside the envelope
    r.wait(400ms);
    check(c.total[3] == before, "no new clips inside the envelope");
    check(c.last_second[3] <= 31 && c.last_second[3] >= 29, "window drops old clips: " + std::to_string(c.last_second[3]));
    r.wait(1200ms);
    check(c.last_second[3] == 0 && c.total[3] >= 50, "window empties, total stays");
    // A new AME-2 session clears the window, not the total.
    r.ame2.action = 7.f;
    r.wait(100ms);
    check(c.last_second[0] > 0, "clipping again");
    r.tick(emergency);
    r.wait(100ms);
    r.ame2.action = .4f;
    r.tick(start_down);
    r.wait(3600ms);
    check(r.runner.phase() == Phase::policy && c.last_second[0] == 0 && c.total[0] >= 50,
          "new session clears the window only");
}

// The agent's gait 'ame2' (Ame2Policy = START+DOWN) through the app socket: STARTED, then policy "ame2".
void app_key_ame2() {
    Rig r;
    AppInput app(r.events, "tok");
    std::uint64_t seq = 1000;
    const auto send = [&](const std::string& body) {
        seq = std::max<std::uint64_t>(seq + 1, r.time.time_since_epoch().count());   // seq = sender clock (ns)
        const auto text = "{\"seq\":" + std::to_string(seq) + ",\"token\":\"tok\"," + body + "}";
        check(!app.receive(r.time, text, 1), "app packet accepted: " + text);
    };
    const auto step = [&] {
        r.time += 5ms;
        r.state.stamp = r.time;
        r.state.remote = {};
        r.input.pose_stamp = r.input.frame_stamp = r.time;
        app.apply(r.time, r.state);
        r.runner.ame2_input(&r.input);
        const auto phase = r.runner.phase();
        const auto move = r.runner.move();
        const auto* policy = r.runner.policy_name();
        r.runner.tick(r.time, r.state);
        return app.settle(r.time, phase, move, r.runner.phase(), r.runner.move(), r.runner.refusal(),
                          r.runner.policy_name(), policy);
    };
    send("\"stop\":0,\"id\":1");   // a new runner starts locked: release first
    step();
    send("\"key\":\"START+DOWN\",\"action\":\"Ame2Policy\",\"request_id\":\"g-1\"");
    auto acks = step();
    check(acks.size() == 1 && acks[0].result && std::string(acks[0].result) == "STARTED", "Ame2Policy STARTED");
    for (int i = 0; i < 720; ++i) step();
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2, "app key walks AME-2");
    send("\"vx\":0,\"vy\":0,\"wz\":0");
    acks = step();
    check(acks.size() == 1 && ack_json(acks[0]).find("\"policy\":\"ame2\"") != std::string::npos,
          "ack policy ame2: " + (acks.empty() ? std::string() : ack_json(acks[0])));
    for (int i = 0; i < 240; ++i) step();
    send("\"key\":\"START+UP\",\"action\":\"StartPolicy\",\"request_id\":\"switch-start\"");
    acks = step();
    check(acks.size() == 1 && std::string(acks[0].result) == "STARTED" && std::string(r.runner.policy_name()) == "start",
          "in-place switch to START is acknowledged");
    for (int i = 0; i < 240; ++i) step();
    send("\"key\":\"START+DOWN\",\"action\":\"Ame2Policy\",\"request_id\":\"switch-ame2\"");
    acks = step();
    check(acks.size() == 1 && std::string(acks[0].result) == "STARTED" && std::string(r.runner.policy_name()) == "ame2",
          "in-place switch to AME-2 is acknowledged");
    send("\"vx\":0.4,\"vy\":0,\"wz\":0");
    step();
    for (int i = 0; i < 40; ++i) step();
    check(!r.ame2.jobs.empty() && r.ame2.jobs.back().cmds[0] > 0, "AME-2 consumes app velocity");
    for (int i = 0; i < 25; ++i) step();
    check(!r.ame2.jobs.empty() && r.ame2.jobs.back().cmds[0] == 0 && !r.state.app_stop,
          "300 ms without app velocity gives zero without a STOP lock");
    send("\"vx\":0.4,\"vy\":0,\"wz\":0");
    for (int i = 0; i < 5; ++i) step();
    check(!r.ame2.jobs.empty() && r.ame2.jobs.back().cmds[0] > 0, "fresh app velocity resumes without release");
    // 12/02 jbundle-ame2-1202: the agent maps this refusal to GAIT_MOVING and keeps the AME-2 chip.
    send("\"key\":\"START+UP\",\"action\":\"StartPolicy\",\"request_id\":\"moving-start\"");
    acks = step();
    check(acks.size() == 1 && std::string(acks[0].result) == "IGNORED" &&
              ack_json(acks[0]).find("\"reason\":\"not_stopped\"") != std::string::npos &&
              ack_json(acks[0]).find("\"policy\":\"ame2\"") != std::string::npos &&
              r.runner.policy_kind() == PolicyKind::ame2,
          "app START key while AME-2 moves: IGNORED not_stopped, policy ame2: " +
              (acks.empty() ? std::string() : ack_json(acks[0])));
    send("\"key\":\"START+UP\",\"action\":\"StandUp\",\"request_id\":\"already-standing\"");
    acks = step();
    check(acks.size() == 1 && std::string(acks[0].result) == "IGNORED" && r.runner.policy_kind() == PolicyKind::ame2,
          "StandUp while upright does not change the selected policy");
    send("\"key\":\"L2+B\",\"action\":\"Damp\",\"request_id\":\"damp\"");
    step();
    check(r.runner.phase() == Phase::damping, "Damp before the re-stand");
    send("\"key\":\"START+UP\",\"action\":\"StandUp\",\"request_id\":\"restand-ame2\"");
    acks = step();
    check(acks.size() == 1 && std::string(acks[0].result) == "STARTED", "AME-2 StandUp acknowledged");
    for (int i = 0; i < 820; ++i) step();
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2,
          "StandUp from damp keeps AME-2");
    // Without a map source the same key is refused with the reason.
    Rig none;
    none.feed = false;
    AppInput app2(none.events, "tok");
    check(!app2.receive(none.time, "{\"seq\":5,\"token\":\"tok\",\"stop\":0,\"id\":1}", 1), "release");
    check(!app2.receive(none.time, "{\"seq\":6,\"token\":\"tok\",\"key\":\"START+DOWN\",\"action\":\"Ame2Policy\","
                                   "\"request_id\":\"g-2\"}", 1), "key");
    none.time += 5ms;
    none.state.stamp = none.time;
    app2.apply(none.time, none.state);
    none.runner.ame2_input(nullptr);
    none.runner.tick(none.time, none.state);
    acks = app2.settle(none.time, Phase::high, Move::dog_sit, none.runner.phase(), none.runner.move(),
                       none.runner.refusal(), none.runner.policy_name());
    check(acks.size() == 2 && ack_json(acks[1]).find("\"reason\":\"no_map_source\"") != std::string::npos,
          "no source: IGNORED no_map_source: " + (acks.size() < 2 ? std::string() : ack_json(acks[1])));
    // App STOP wins over Ame2Policy like StartPolicy.
    Rig locked;
    AppInput app3(locked.events, "tok");
    check(!app3.receive(locked.time, "{\"seq\":5,\"token\":\"tok\",\"stop\":1,\"id\":1}", 1), "stop");
    check(!app3.receive(locked.time, "{\"seq\":6,\"token\":\"tok\",\"key\":\"START+DOWN\",\"action\":\"Ame2Policy\","
                                     "\"request_id\":\"g-3\"}", 1), "key under stop");
    locked.time += 5ms;
    locked.state.stamp = locked.time;
    app3.apply(locked.time, locked.state);
    locked.runner.ame2_input(&locked.input);
    locked.runner.tick(locked.time, locked.state);
    check(locked.runner.phase() == Phase::high, "app STOP: Ame2Policy does not stand up");
}

// Review 01:19 C4: an app STOP held from an earlier tick (not pressed in the same batch) still wins over the
// app's START+DOWN: the key is IGNORED "stopped" and the robot never stands. After the release the same key walks.
void app_stop_holds_ame2_key() {
    Rig r;
    AppInput app(r.events, "tok");
    std::uint64_t seq = 1000;
    const auto send = [&](const std::string& body) {
        seq = std::max<std::uint64_t>(seq + 1, r.time.time_since_epoch().count());
        const auto text = "{\"seq\":" + std::to_string(seq) + ",\"token\":\"tok\"," + body + "}";
        check(!app.receive(r.time, text, 1), "app packet accepted: " + text);
    };
    const auto step = [&] {
        r.time += 5ms;
        r.state.stamp = r.time;
        r.state.remote = {};
        r.input.pose_stamp = r.input.frame_stamp = r.time;
        app.apply(r.time, r.state);
        r.runner.ame2_input(&r.input);
        const auto phase = r.runner.phase();
        const auto move = r.runner.move();
        r.runner.tick(r.time, r.state);
        return app.settle(r.time, phase, move, r.runner.phase(), r.runner.move(), r.runner.refusal(),
                          r.runner.policy_name());
    };
    send("\"stop\":1,\"id\":1");
    step();
    step();   // the STOP is now held, not pressed this tick
    send("\"key\":\"START+DOWN\",\"action\":\"Ame2Policy\",\"request_id\":\"c4-1\"");
    auto acks = step();
    check(acks.size() == 1 && acks[0].result && std::string(acks[0].result) == "IGNORED" && acks[0].reason &&
              std::string(acks[0].reason) == "stopped" && acks[0].stopped,
          "held STOP: Ame2Policy IGNORED stopped: " + (acks.empty() ? std::string() : ack_json(acks[0])));
    for (int i = 0; i < 720; ++i) step();
    check(r.runner.phase() == Phase::high && r.robot.factory && r.robot.writes == 0 && r.ame2.jobs.empty(),
          "held STOP: Ame2Policy does not stand up");
    send("\"stop\":0,\"id\":1");
    step();
    send("\"key\":\"START+DOWN\",\"action\":\"Ame2Policy\",\"request_id\":\"c4-2\"");
    acks = step();
    check(acks.size() == 1 && acks[0].result && std::string(acks[0].result) == "STARTED", "after release: STARTED");
    for (int i = 0; i < 720; ++i) step();
    check(r.runner.phase() == Phase::policy && r.runner.policy_kind() == PolicyKind::ame2, "after release: walks AME-2");
}

// Review REVIEW-runnerame2-1201 C1 (R4 R5): the app STOP zeroes an app velocity and drops a picked goal.
void app_stop_clears() {
    Rig r;
    r.enter_ame2();
    r.state.app_want = Wanted{1., 0., 0.};
    r.wait(60ms);
    check(r.ame2.jobs.back().cmds[0] > .5f, "app velocity drives AME-2 (a goal ahead)");
    r.state.app_stop = true;   // the lock keeps the app velocity out
    r.wait(60ms);
    check(r.ame2.jobs.back().cmds == (ame2::Cmds{0, 0, 0, 1}), "app STOP zeroes the app velocity (R4)");
    r.state.app_stop = false;
    r.state.app_want.reset();
    r.state.app_goal = AppGoal{4, 2, std::nullopt};
    r.tick();
    r.wait(60ms);
    check(r.runner.ame2_goal_active() && near(r.ame2.jobs.back().cmds[0], 2, 1e-5), "walking to a picked goal");
    r.state.app_stop = true;   // STOP alone, no goal packet this tick
    r.wait(60ms);
    check(!r.runner.ame2_goal_active() && r.ame2.jobs.back().cmds == (ame2::Cmds{0, 0, 0, 1}),
          "app STOP drops the picked goal (R5)");
    r.state.app_stop = false;
    r.wait(60ms);
    check(!r.runner.ame2_goal_active() && r.ame2.jobs.back().cmds == (ame2::Cmds{0, 0, 0, 1}),
          "the goal stays dropped after the unlock");
}

// C2 (R14 R6): the held remote wins over the app velocity, the STOP lock and a picked goal.
void remote_first() {
    Rig r;
    r.enter_ame2();
    r.state.app_want = Wanted{-1., 0., 0.};   // app: backward
    r.state.remote.ly = 1.f;                   // remote: forward
    r.wait(60ms);
    check(r.ame2.jobs.back().cmds[0] > .5f, "remote forward beats the app velocity (R14)");
    r.state.app_stop = true;
    r.wait(60ms);
    check(r.ame2.jobs.back().cmds[0] > .5f, "remote drives through the app STOP lock (11/30 23:15)");
    r.state.app_stop = false;
    r.state.app_want.reset();
    r.state.remote.ly = 0.f;
    // A remote button held with the sticks centred is still the remote: no app goal (R6).
    r.state.app_goal = AppGoal{4, 2, std::nullopt};
    r.tick(1 << 6);   // F1 held (no runner action), sticks centred
    r.wait(60ms);
    check(!r.runner.ame2_goal_active() && r.ame2.jobs.back().cmds == (ame2::Cmds{0, 0, 0, 1}),
          "app goal refused while the remote is held (R6)");
}

// C3 (R10 R2 R8 R9): NaN output damps, a stale pose refuses and sits, map loss while acquiring, tilt refusal.
void faults() {
    Rig n;
    n.enter_ame2();
    n.ame2.action = std::nanf("");
    n.wait(40ms);
    check(n.runner.phase() == Phase::damping && n.events.count(Event::inference_failed) == 1,
          "NaN policy output damps (R10)");
    check(!n.robot.nonfinite, "NaN never reaches LowCmd (R10)");

    Rig p;
    p.fresh_pose = false;
    p.input.pose_stamp = Tick{};
    p.tick(start_down);
    check(p.runner.phase() == Phase::high && p.events.last_text(Event::ame2_unavailable) == "pose_stale",
          "no fresh pose: refused pose_stale (R2)");
    Rig q;
    q.input.pose.yaw = std::nanf("");
    q.tick(start_down);
    check(q.runner.phase() == Phase::high && q.events.last_text(Event::ame2_unavailable) == "pose_stale",
          "non-finite pose: refused");
    Rig w;
    w.enter_ame2();
    w.fresh_pose = false;
    w.wait(150ms);
    check(w.events.last_text(Event::depth_lost) == "pose_stale" && w.runner.phase() == Phase::sitting,
          "pose lost in policy: sits (R2)");

    Rig a;
    a.modes.hold = true;
    a.tick(start_down);
    a.tick();
    check(a.runner.phase() == Phase::acquiring, "taking over (mode call in flight)");
    a.input.frame = nullptr;   // map gone while taking over
    a.tick();
    a.modes.hold = false;
    bool walked = false, stood = false;
    std::vector<Phase> seen;
    for (int i = 0; i < 800; ++i) {
        a.tick();
        walked |= a.runner.phase() == Phase::policy;
        stood |= a.runner.phase() == Phase::standing || a.runner.phase() == Phase::folding;
        if (seen.empty() || seen.back() != a.runner.phase()) seen.push_back(a.runner.phase());
    }
    std::string path;
    for (auto ph : seen) path += std::string(phase_name(ph)) + " ";
    check(!walked && a.ame2.jobs.empty(), "map lost while standing up: never walks");
    check(!stood, "map lost while taking over: does not stand up (R8): " + path);

    Rig t;
    t.tick(start_up);
    t.wait(3600ms);
    t.tick(emergency);
    t.wait(100ms);
    check(t.runner.phase() == Phase::damping && t.runner.policy_kind() == PolicyKind::start, "damping after START");
    t.state.orientation = {std::cos(.4), std::sin(.4), 0, 0};   // 46 deg roll
    t.tick(start_down);
    check(t.runner.phase() == Phase::damping && t.events.count(Event::stand_refused) == 1, "tilted: refused");
    check(t.runner.policy_kind() == PolicyKind::start, "refused AME-2 start keeps the policy kind (R9)");
}

void app_ack() {
    Events events;
    AppInput app(events, "tok");
    const Tick now{std::chrono::seconds(100)};
    const auto seq = std::to_string(now.time_since_epoch().count());
    const auto release = "{\"seq\":" + seq + ",\"token\":\"tok\",\"stop\":0,\"id\":1}";
    check(!app.receive(now, release, 1), "release accepted");
    const auto goal = "{\"seq\":" + std::to_string(now.time_since_epoch().count() + 1) +
                      ",\"token\":\"tok\",\"t\":\"goal\",\"x\":1.5,\"y\":-2,\"yaw\":null}";
    check(!app.receive(now, goal, 1), "goal packet accepted");
    LowState state;
    app.apply(now, state);
    check(state.app_goal && state.app_goal->x == 1.5 && state.app_goal->y == -2 && !state.app_goal->yaw, "goal parsed");
    auto acks = app.settle(now, Phase::policy, Move::dog_sit, Phase::policy, Move::dog_sit, nullptr, "ame2");
    check(acks.size() == 2 && ack_json(acks[1]).find("\"result\":\"ACCEPTED\"") != std::string::npos &&
              ack_json(acks[1]).find("\"policy\":\"ame2\"") != std::string::npos,
          "goal ack ACCEPTED with policy ame2: " + ack_json(acks.back()));
    const auto goal2 = "{\"seq\":" + std::to_string(now.time_since_epoch().count() + 2) +
                       ",\"token\":\"tok\",\"t\":\"goal\",\"x\":1,\"y\":0,\"yaw\":0.5}";
    check(!app.receive(now, goal2, 1), "goal with yaw accepted");
    app.apply(now, state);
    check(state.app_goal && state.app_goal->yaw && *state.app_goal->yaw == .5, "goal yaw parsed");
    acks = app.settle(now, Phase::policy, Move::dog_sit, Phase::policy, Move::dog_sit, nullptr, "start");
    check(ack_json(acks[0]).find("\"reason\":\"not_ame2\"") != std::string::npos &&
              ack_json(acks[0]).find("\"policy\":\"start\"") != std::string::npos,
          "goal under START is ignored: " + ack_json(acks[0]));
    const char* reason = nullptr;
    check(!parse_app_packet("{\"seq\":1,\"token\":\"t\",\"t\":\"go\",\"x\":1,\"y\":0,\"yaw\":0}", reason),
          "unknown t rejected");
    check(!parse_app_packet("{\"seq\":1,\"token\":\"t\",\"t\":\"goal\",\"x\":1,\"y\":0}", reason), "yaw field required");
}
}

int main() {
    refusals();
    session();
    stop_and_moves();
    switching();
    clip_count();
    app_stop_clears();
    remote_first();
    faults();
    app_key_ame2();
    app_stop_holds_ame2_key();
    app_ack();
    if (failures) {
        std::cerr << failures << " failures\n";
        return 1;
    }
    std::cout << "runner ame2: all checks passed\n";
}
