#pragma once

#include "foothold/runner.hpp"

#include <string>
#include <utility>
#include <string_view>
#include <vector>

namespace foothold {

// App input from the connector on the same machine (APP-MOVES.md). One datagram = one flat JSON object.
// Every packet carries "token": the session token the runner writes to app_token_path at start (0600).
//   key packet:      {"seq": ns, "token": t, "key": "R1+B", "action": "Sit", "request_id": "..."}
//   velocity packet: {"seq": ns, "token": t, "vx": m/s, "vy": m/s, "wz": rad/s}
//   stop packet:     {"seq": ns, "token": t, "stop": 1, "id": n}   app STOP: app motion is 0 and ignored until
//                    {"seq": ns, "token": t, "stop": 0, "id": n}   the app release of that STOP. The held physical
//                    stick still drives over it (팀장 11/30 23:15); letting go stands still, the lock stays.
//                    A release whose id is older than the newest STOP id is ignored ("stale").
//                    The runner starts stopped (SF-02): only an app release unlocks it. Keys are unchanged.
//   goal packet:     {"seq": ns, "token": t, "t": "goal", "x": m, "y": m, "yaw": rad | null}   AME-2 picked point
//                    in the odometry frame. Used only while AME-2 walks (ack ACCEPTED, else IGNORED not_ame2);
//                    dropped under the physical remote or the app STOP; any stick movement clears it.
//   obs packet:      {"seq": ns, "token": t, "t": "obs"}   HiPAN (agent policy/hipan.py) asks for the START
//                    observation: the ack carries "obs45" (the first 45 policy inputs of the newest START step,
//                    unscaled, as the policy saw them) or null (not walking START, or older than 100 ms). Never moves.
// seq is the sender's CLOCK_MONOTONIC in nanoseconds (the same clock as steady_clock on Linux).
inline constexpr auto app_token_path = "/tmp/foothold-start-app.token";
inline constexpr std::size_t app_packet_max = 512;
inline constexpr auto app_packet_freshness = std::chrono::milliseconds(500);
inline constexpr auto app_packet_future = std::chrono::milliseconds(20);
inline constexpr auto app_velocity_timeout = std::chrono::milliseconds(300);

struct AppPacket {
    std::int64_t seq = 0;
    std::uint16_t keys = 0;      // nonzero for a key packet
    const char* key = nullptr;   // static key name, for the trace
    std::string request_id;
    std::optional<Wanted> velocity;
    std::optional<bool> stop;    // set for a stop packet
    std::int64_t stop_id = 0;    // the STOP this stop packet sets or releases
    bool restand = false;        // stand up in the selected policy, without switching it
    std::optional<AppGoal> goal; // set for a goal packet
    bool obs = false;            // an obs packet (HiPAN observation request)
    std::string token;
};

// Syntax and field check only. Returns the packet or sets `reason` (a static string).
std::optional<AppPacket> parse_app_packet(std::string_view text, const char*& reason);

struct AppAck {
    std::uint16_t peer = 0;
    std::int64_t seq = 0;
    std::string request_id;
    const char* result = "IGNORED";  // STARTED · IGNORED (keys) · ACCEPTED · IGNORED (velocity)
    const char* reason = nullptr;
    const char* phase = "unknown";
    bool remote = false;
    bool stopped = false;  // the app STOP lock after this tick (the connector checks its release with it)
    // The low-level policy running in the policy phase ("start" or "ame2"), else null (no field).
    // The connector's gait chip shows exactly this name; a missing field reads as unknown (lead 12/01 00:30).
    const char* policy = nullptr;
    bool obs_request = false;   // ack of an obs packet: ack_json writes "obs45" (array, or null when empty)
    std::vector<float> obs45{};
};
std::string ack_json(const AppAck&);

// Turns accepted packets into the same inputs the physical remote gives the runner.
// The physical remote wins: while any physical stick or key is non-neutral, app keys and
// velocity are dropped, except the app L2+B (damp), which is always passed through, and the
// app STOP, which is always accepted. The STOP locks app motion at zero until the app release;
// the held physical stick still drives over it (팀장 11/30 23:15).
class AppInput {
public:
    AppInput(Observer& observer, std::string token, double fwd_max = 1.5)
        : observer_(observer), fwd_max_(fwd_max), token_(std::move(token)) {}
    // Returns nullptr when accepted, otherwise the drop reason (no ack for dropped packets).
    const char* receive(Tick now, std::string_view datagram, std::uint16_t peer);
    void drop(Tick now, const char* reason);
    // Before Runner::tick: OR one app key into this tick's keys, set the app velocity.
    void apply(Tick now, LowState& state);
    // After Runner::tick: results for every packet received since the last settle.
    // `refusal` is Runner::refusal() (e.g. not_stopped for a factory handover while moving).
    // Policy names before and after the tick distinguish in-place switches from ignored keys.
    std::vector<AppAck> settle(Tick now, Phase before, Move before_move, Phase after, Move after_move,
                               const char* refusal = nullptr, const char* policy = nullptr,
                               const char* policy_before = nullptr);
    std::uint64_t dropped() const { return dropped_; }

private:
    struct Pending {
        AppPacket packet;
        std::uint16_t peer;
        const char* ignored = nullptr;  // set by apply when the packet was not used
        bool applied = false;
    };
    Observer& observer_;
    double fwd_max_;
    std::int64_t last_seq_ = 0;
    std::vector<Pending> pending_;
    std::optional<Wanted> velocity_;
    Tick velocity_stamp_{};
    std::string token_;
    bool remote_ = false;
    bool stop_ = true;           // locked from start until an app release (SF-02)
    std::int64_t stop_id_ = 0;
    std::uint64_t dropped_ = 0;
    std::optional<Tick> last_drop_event_;
};

}
