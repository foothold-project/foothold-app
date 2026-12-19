#include <cstdio>
#include "foothold/app_input.hpp"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <utility>

namespace foothold {
namespace {
// Same bits as runner.cpp (Unitree wireless_remote key bits).
constexpr std::uint16_t r1 = 1 << 0, l1 = 1 << 1, r2 = 1 << 4, l2 = 1 << 5;
constexpr std::uint16_t a = 1 << 8, b = 1 << 9, y = 1 << 11, start = 1 << 2, up = 1 << 12, right = 1 << 13, down = 1 << 14, left = 1 << 15;
constexpr std::uint16_t damp_keys = l2 | b;

struct KeyName {
    const char* name;
    std::uint16_t keys;
};
constexpr KeyName key_table[]{
    {"R1+B", r1 | b}, {"L2+A", l2 | a}, {"R2+A", r2 | a}, {"R2+B", r2 | b},
    {"R2+Y", r2 | y}, {"L1+A", l1 | a}, {"L2+B", damp_keys},
    {"START+LEFT", start | left}, {"START+RIGHT", start | right},  // factory handover (only when stopped)
    {"START+UP", start | up},  // policy start from high/damping: the same press as the remote (A7 11/29)
    {"START+DOWN", start | down},  // AME-2: from high/damping like START+UP, from START when stopped (runner.cpp)
};
// Keys that stand the robot up into a policy: app STOP wins over them, and a STOP cancels their stand-up.
constexpr bool policy_start(std::uint16_t keys) { return keys == (start | up) || keys == (start | down); }
// App action -> key (apps/agent foothold_agent/go2_direct/actions.py LOWLEVEL).
constexpr std::pair<const char*, const char*> action_table[]{
    {"Sit", "R1+B"}, {"RiseSit", "R1+B"}, {"StandDown", "L2+A"}, {"Stretch", "R2+A"},
    {"Hello", "R2+B"}, {"Heart", "R2+Y"}, {"Damp", "L2+B"}, {"Greet", "L1+A"},
    {"FreeWalk", "START+LEFT"}, {"ClassicWalk", "START+RIGHT"}, {"StartPolicy", "START+UP"},
    {"Ame2Policy", "START+DOWN"}, {"StandUp", "START+UP"},
};

constexpr unsigned f_seq = 1, f_key = 2, f_action = 4, f_request = 8, f_vx = 16, f_vy = 32, f_wz = 64, f_stop = 128, f_token = 256, f_id = 512,
                   f_t = 1024, f_x = 2048, f_y = 4096, f_yaw = 8192;

struct Cursor {
    std::string_view text;
    std::size_t at = 0;
    void space() {
        while (at < text.size() && (text[at] == ' ' || text[at] == '\t' || text[at] == '\n' || text[at] == '\r')) ++at;
    }
    bool eat(char c) {
        space();
        if (at < text.size() && text[at] == c) { ++at; return true; }
        return false;
    }
    // Plain printable ASCII without escapes: the connector never needs them.
    bool string(std::string_view& out) {
        if (!eat('"')) return false;
        const auto begin = at;
        while (at < text.size() && text[at] != '"') {
            const auto c = static_cast<unsigned char>(text[at]);
            if (c < 0x20 || c > 0x7e || c == '\\') return false;
            ++at;
        }
        if (at == text.size() || at - begin > 128) return false;
        out = text.substr(begin, at - begin);
        ++at;
        return true;
    }
    bool null() {
        space();
        if (text.substr(at, 4) != "null") return false;
        at += 4;
        return true;
    }
    bool token(std::string_view& out) {
        space();
        const auto begin = at;
        while (at < text.size() && (std::isdigit(static_cast<unsigned char>(text[at])) || text[at] == '-' ||
                                    text[at] == '+' || text[at] == '.' || text[at] == 'e' || text[at] == 'E'))
            ++at;
        out = text.substr(begin, at - begin);
        return !out.empty();
    }
};

bool real(std::string_view token, double& out) {
    if (token.size() > 32) return false;
    char buffer[33];
    std::copy(token.begin(), token.end(), buffer);
    buffer[token.size()] = 0;
    char* end = nullptr;
    out = std::strtod(buffer, &end);
    return end == buffer + token.size() && std::isfinite(out);
}
}

std::optional<AppPacket> parse_app_packet(std::string_view text, const char*& reason) {
    reason = "malformed";
    if (text.size() > app_packet_max) { reason = "too_large"; return std::nullopt; }
    Cursor in{text};
    if (!in.eat('{')) return std::nullopt;
    unsigned seen = 0;
    AppPacket packet;
    std::string_view key, action, request, token, type;
    double v[3]{}, goal[3]{};
    bool yaw_null = false;
    do {
        std::string_view name;
        if (!in.string(name) || !in.eat(':')) return std::nullopt;
        const unsigned field = name == "seq" ? f_seq : name == "key" ? f_key : name == "action" ? f_action :
                               name == "request_id" ? f_request : name == "vx" ? f_vx : name == "vy" ? f_vy :
                               name == "wz" ? f_wz : name == "stop" ? f_stop : name == "token" ? f_token :
                               name == "id" ? f_id : name == "t" ? f_t : name == "x" ? f_x : name == "y" ? f_y :
                               name == "yaw" ? f_yaw : 0;
        if (!field || (seen & field)) return std::nullopt;
        seen |= field;
        std::string_view value;
        if (field == f_key || field == f_action || field == f_request || field == f_token || field == f_t) {
            if (!in.string(field == f_key ? key : field == f_action ? action : field == f_request ? request :
                           field == f_t ? type : token))
                return std::nullopt;
        } else if (field == f_yaw && in.null()) {
            yaw_null = true;
        } else if (!in.token(value)) {
            return std::nullopt;
        } else if (field == f_stop) {
            if (value != "0" && value != "1") return std::nullopt;
            packet.stop = value == "1";
        } else if (field == f_seq || field == f_id) {
            // Unsigned decimal integer only (no sign, fraction or exponent).
            if (!std::all_of(value.begin(), value.end(), [](char c) { return c >= '0' && c <= '9'; }))
                return std::nullopt;
            auto& out = field == f_seq ? packet.seq : packet.stop_id;
            const auto [end, error] = std::from_chars(value.data(), value.data() + value.size(), out);
            if (error != std::errc{} || end != value.data() + value.size() || out <= 0) return std::nullopt;
        } else if (field == f_x || field == f_y || field == f_yaw) {
            if (!real(value, goal[field == f_x ? 0 : field == f_y ? 1 : 2])) return std::nullopt;
        } else if (!real(value, v[field == f_vx ? 0 : field == f_vy ? 1 : 2])) {
            return std::nullopt;
        }
    } while (in.eat(','));
    if (!in.eat('}')) return std::nullopt;
    in.space();
    if (in.at != text.size() || !(seen & f_seq) || !(seen & f_token) || token.empty()) return std::nullopt;
    packet.token = std::string(token);
    seen &= ~(f_seq | f_token);

    const unsigned key_fields = f_key | f_action | f_request, velocity_fields = f_vx | f_vy | f_wz;
    if (seen == key_fields) {
        const auto* entry = std::find_if(std::begin(key_table), std::end(key_table),
                                         [&](const KeyName& k) { return key == k.name; });
        const auto* mapped = std::find_if(std::begin(action_table), std::end(action_table),
                                          [&](const auto& pair) { return action == pair.first; });
        if (entry == std::end(key_table) || mapped == std::end(action_table) || key != mapped->second) {
            reason = "key";
            return std::nullopt;
        }
        if (request.empty()) return std::nullopt;
        packet.keys = entry->keys;
        packet.key = entry->name;
        packet.restand = action == "StandUp";
        packet.request_id = std::string(request);
        return packet;
    }
    if (seen == (f_stop | f_id)) return packet;
    if (seen == f_t) {
        if (type != "obs") return std::nullopt;
        packet.obs = true;
        return packet;
    }
    // Goal packet (AME-2 picked point): {"t":"goal","x":m,"y":m,"yaw":rad|null}, odometry frame.
    if (seen == (f_t | f_x | f_y | f_yaw)) {
        if (type != "goal") return std::nullopt;
        if (std::abs(goal[0]) > 1000 || std::abs(goal[1]) > 1000 || (!yaw_null && std::abs(goal[2]) > 100)) {
            reason = "goal";
            return std::nullopt;
        }
        AppGoal g{goal[0], goal[1], std::nullopt};
        if (!yaw_null) g.yaw = goal[2];
        packet.goal = g;
        return packet;
    }
    if (seen == velocity_fields) {
        if (std::abs(v[0]) > 2 || std::abs(v[1]) > 2 || std::abs(v[2]) > 3) {
            reason = "velocity";
            return std::nullopt;
        }
        packet.velocity = Wanted{v[0], v[1], v[2]};
        return packet;
    }
    return std::nullopt;
}

std::string ack_json(const AppAck& ack) {
    std::string out = "{\"seq\":" + std::to_string(ack.seq) + ",\"result\":\"" + ack.result + '"';
    if (ack.reason) out += std::string(",\"reason\":\"") + ack.reason + '"';
    if (!ack.request_id.empty()) out += ",\"request_id\":\"" + ack.request_id + '"';
    out += std::string(",\"phase\":\"") + ack.phase + "\",\"remote\":" + (ack.remote ? "true" : "false") +
           ",\"stopped\":" + (ack.stopped ? "true" : "false");
    if (ack.policy) out += std::string(",\"policy\":\"") + ack.policy + '"';
    if (ack.obs_request) {
        if (ack.obs45.size() != 45) {
            out += ",\"obs45\":null";
        } else {
            out += ",\"obs45\":[";
            char number[32];
            for (std::size_t i = 0; i < ack.obs45.size(); ++i) {
                std::snprintf(number, sizeof(number), i ? ",%.5g" : "%.5g", static_cast<double>(ack.obs45[i]));
                out += number;
            }
            out += ']';
        }
    }
    out += '}';
    return out;
}

void AppInput::drop(Tick now, const char* reason) {
    ++dropped_;
    // A flood of bad packets must not flood the trace: one event per second at most.
    if (!last_drop_event_ || now - *last_drop_event_ >= std::chrono::seconds(1)) {
        last_drop_event_ = now;
        observer_.event(now, Event::app_drop, {reason, double(dropped_)});
    }
}

const char* AppInput::receive(Tick now, std::string_view datagram, std::uint16_t peer) {
    const char* reason = nullptr;
    auto packet = parse_app_packet(datagram, reason);
    if (packet) {
        // Same-host senders without the session token are dropped before they can touch seq (Codex pr550 H3).
        unsigned diff = packet->token.size() != token_.size() || token_.empty();
        for (std::size_t i = 0; i < std::min(packet->token.size(), token_.size()); ++i)
            diff |= static_cast<unsigned char>(packet->token[i] ^ token_[i]);
        const Tick stamp{std::chrono::nanoseconds(packet->seq)};
        reason = diff ? "token" :
                 stamp > now + app_packet_future ? "future" :
                 now - stamp > app_packet_freshness ? "stale" :
                 packet->seq <= last_seq_ ? "seq" : nullptr;
    }
    if (reason) {
        drop(now, reason);
        return reason;
    }
    last_seq_ = packet->seq;
    pending_.push_back({std::move(*packet), peer});
    return nullptr;
}

void AppInput::apply(Tick now, LowState& state) {
    remote_ = remote_active(state.remote);
    std::optional<std::size_t> key;
    std::optional<AppGoal> state_goal;
    bool stop_pressed = false;
    for (auto& entry : pending_) {
        // App STOP is accepted under the physical remote too. It locks app motion only: the held stick still
        // drives over it (팀장 11/30 23:15, Runner::infer), and the lock stays until the app release.
        if (!entry.packet.stop) continue;
        if (*entry.packet.stop) {
            // Only a new STOP counts as pressed: the connector repeats the held one every cycle (Codex r8 P2).
            if (!stop_ || entry.packet.stop_id > stop_id_) stop_pressed = true;
            stop_ = true;
            stop_id_ = std::max(stop_id_, entry.packet.stop_id);
            entry.applied = true;
        } else if (entry.packet.stop_id < stop_id_) {
            // A release decided before a newer STOP must not lift it (Codex pr550 H2).
            entry.ignored = "stale";
        } else {
            stop_ = false;
            entry.applied = true;
        }
    }
    for (std::size_t i = 0; i < pending_.size(); ++i) {
        auto& entry = pending_[i];
        if (entry.packet.stop) continue;
        if (entry.packet.obs) {   // read-only: answered in settle, never touches motion
            entry.applied = true;
            continue;
        }
        if (entry.packet.goal) {
            if (stop_) entry.ignored = "stopped";
            else if (remote_) entry.ignored = "remote";
            else {
                state_goal = entry.packet.goal;   // the newest goal of the batch wins
                entry.applied = true;
            }
            continue;
        }
        if (entry.packet.velocity) {
            if (stop_) {
                entry.ignored = "stopped";
                continue;
            }
            if (remote_) {
                entry.ignored = "remote";
                continue;
            }
            const auto& v = *entry.packet.velocity;
            // Same range the stick can ask for (core.cpp remote_want).
            velocity_ = Wanted{std::clamp(v[0], -1.3, fwd_max_), std::clamp(v[1], -.8, .8), std::clamp(v[2], -1.5, 1.5)};
            velocity_stamp_ = Tick{std::chrono::nanoseconds(entry.packet.seq)};
            entry.applied = true;
        } else if (!key || (entry.packet.keys == damp_keys && pending_[*key].packet.keys != damp_keys)) {
            // One key per tick. An app damp in the same batch wins over any other key.
            key = i;
        }
    }
    // The lock drops app velocity at once; the physical remote also clears it (it never comes back after the stick).
    if (stop_ || remote_ || (velocity_ && now - velocity_stamp_ > app_velocity_timeout)) velocity_.reset();
    state.app_want = velocity_;
    state.app_stop = stop_;
    state.app_stop_pressed = stop_pressed;
    state.app_goal = state_goal;
    state.app_start = false;
    state.app_restand = false;
    state.app_key = false;
    for (std::size_t i = 0; i < pending_.size(); ++i) {
        auto& entry = pending_[i];
        if (entry.packet.velocity || entry.packet.stop || entry.packet.goal || entry.packet.obs) continue;
        if (!key || i != *key) entry.ignored = "busy";
        else if (remote_ && entry.packet.keys != damp_keys) entry.ignored = "remote";
        else if (stop_ && policy_start(entry.packet.keys)) entry.ignored = "stopped";  // app STOP wins over app START
        // A STOP accepted this tick also drops the batch's other keys (Codex r7): a START queued before a STOP and
        // its unlock must not stand up (SF-02), and a key next to a STOP that cancels an app stand-up must not be
        // acked STARTED by the cancel's own transition. Damp still goes.
        else if (stop_pressed && entry.packet.keys != damp_keys) entry.ignored = "stopped";
        else {
            state.app_restand = entry.packet.restand;
            if (!state.app_restand) state.remote.keys |= entry.packet.keys;
            state.app_start = policy_start(entry.packet.keys);
            state.app_key = true;
            entry.applied = true;
        }
    }
}

std::vector<AppAck> AppInput::settle(Tick now, Phase before, Move before_move, Phase after, Move after_move,
                                     const char* refusal, const char* policy, const char* policy_before) {
    std::vector<AppAck> acks;
    acks.reserve(pending_.size());
    const bool changed = after != before || after_move != before_move ||
                         (policy_before && policy && std::string_view(policy_before) != policy);
    for (auto& entry : pending_) {
        AppAck ack{entry.peer, entry.packet.seq, std::move(entry.packet.request_id)};
        ack.phase = phase_name(after);
        ack.policy = after == Phase::policy ? (policy ? policy : "start") : nullptr;
        ack.remote = remote_;
        ack.stopped = stop_;
        if (entry.packet.obs) {
            ack.result = "ACCEPTED";
            ack.obs_request = true;   // main fills obs45 from Runner::hipan_obs
        } else if (entry.packet.goal) {
            // A goal steers only the AME-2 policy (Runner::infer_ame2).
            const bool used = entry.applied && ack.policy && std::string_view(ack.policy) == "ame2";
            ack.result = used ? "ACCEPTED" : "IGNORED";
            ack.reason = used ? nullptr : entry.applied ? "not_ame2" : entry.ignored;
        } else if (entry.packet.velocity || entry.packet.stop) {
            ack.result = entry.applied ? "ACCEPTED" : "IGNORED";
            ack.reason = entry.ignored;
        } else {
            const bool started = entry.applied && changed;
            ack.result = started ? "STARTED" : "IGNORED";
            ack.reason = started ? nullptr : entry.applied ? (refusal ? refusal : "phase") : entry.ignored;
            observer_.event(now, Event::app_key, {entry.packet.key, started ? 1. : 0.});
        }
        acks.push_back(std::move(ack));
    }
    pending_.clear();
    return acks;
}

}
