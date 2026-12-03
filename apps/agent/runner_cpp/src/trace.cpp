#include "foothold/trace.hpp"
#include "foothold/thread_schedule.hpp"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string_view>
#include <stdexcept>
#include <thread>

using namespace std::chrono_literals;

namespace foothold {
namespace {
constexpr std::uint64_t file_limit = 50'000'000;
constexpr std::uint64_t total_limit = 4'000'000'000;  // 11/25 팀장: 4 GB · 2 GB 에서 ai-lx01 자동 백업 (trace_backup.py)
constexpr auto active_flag = "/tmp/foothold-start-active";
using Wall = std::chrono::system_clock;
using Ms = std::chrono::duration<double, std::milli>;

enum class Kind { event, sample, status, map };
struct Row {
    Kind kind;
    Tick time;
    Wall::time_point wall;
    Event event;
    EventInfo info;
    LowState state;
    Vec3 grav, goal, command;
    Wanted want;
    Mark shape;
    Joints target;
    std::optional<Estimate> estimate;
    Phase phase;
    std::uint64_t commands, writes, n_policy, n_control, late_policy, late_control, resyncs;
    double p99_policy, max_policy, recent_p99, recent_max, p99_control, max_control;
    MapStatus map;
    std::optional<ClipCount> clips;
    std::optional<MapMode> used_map;
    const char* why = nullptr;     // static string (Sample::why)
    const char* model = nullptr;   // Trace::Impl::model_on/off, alive as long as the trace
};

template<class Range>
void array(std::ostream& out, const Range& values) {
    out << '[';
    bool first = true;
    for (const auto value : values) {
        if (!first) out << ',';
        first = false;
        if (std::isfinite(value)) out << value;
        else out << "null";
    }
    out << ']';
}

template<class Number>
void ranged(std::ostream& out, Number value, double lo, double hi) {
    if (lo <= value && value <= hi) out << value;
    else out << "null";
}

std::string battery_json(const std::optional<Battery>& battery) {
    if (!battery) return "null";
    std::ostringstream out;
    out << std::fixed << std::setprecision(2) << "{\"soc\": ";
    ranged(out, battery->soc, 0, 100);
    out << ",\"v\":";
    ranged(out, battery->voltage, .01, 100);
    out << ",\"a\":";
    ranged(out, battery->current, -200, 200);
    const auto temperatures = [&](const char* name, const std::array<int, 2>& values) {
        out << ",\"" << name << "\":[";
        ranged(out, values[0], -40, 150);
        out << ',';
        ranged(out, values[1], -40, 150);
        out << ']';
    };
    temperatures("bq_c", battery->bq_ntc);
    temperatures("mcu_c", battery->mcu_ntc);
    out << '}';
    return out.str();
}

std::optional<double> jetson_temperature() {
    std::optional<double> best;
    std::error_code error;
    for (std::filesystem::directory_iterator it("/sys/devices/virtual/thermal", error), end;
         !error && it != end; it.increment(error)) {
        if (it->path().filename().string().rfind("thermal_zone", 0) != 0) continue;
        std::ifstream input(it->path() / "temp");
        int millidegrees;
        if (!(input >> millidegrees) || millidegrees <= -40000 || millidegrees >= 150000) continue;
        const auto temp = millidegrees / 1000.;
        best = best ? std::max(*best, temp) : temp;
    }
    if (best) return std::round(*best * 10) / 10;
    return std::nullopt;
}

// Go2 foot positions projected along the measured up vector.
std::optional<double> body_height(const Joints& q, const Vec3& gravity) {
    constexpr double leg = .213, foot_radius = .022, bias = .013;
    constexpr std::array<double, 4> hip_x{.1934, .1934, -.1934, -.1934};
    constexpr std::array<double, 4> hip_y{.0465, -.0465, .0465, -.0465};
    constexpr std::array<double, 4> thigh_y{.0955, -.0955, .0955, -.0955};
    const auto length = std::hypot(double(gravity[0]), double(gravity[1]), double(gravity[2]));
    if (!std::isfinite(length) || length < .5) return std::nullopt;
    std::array<double, 4> heights{};
    for (std::size_t i = 0; i < heights.size(); ++i) {
        const double h = q[i], t = q[4 + i], c = q[8 + i];
        const auto x = -leg * (std::sin(t) + std::sin(t + c));
        const auto z = -leg * (std::cos(t) + std::cos(t + c));
        const auto y = thigh_y[i] * std::cos(h) - z * std::sin(h);
        const auto zz = thigh_y[i] * std::sin(h) + z * std::cos(h);
        heights[i] = ((hip_x[i] + x) * gravity[0] + (hip_y[i] + y) * gravity[1] +
                      zz * gravity[2]) / length + foot_radius;
        if (!std::isfinite(heights[i])) return std::nullopt;
    }
    std::sort(heights.begin(), heights.end());
    return (heights[1] + heights[2] + heights[3]) / 3 - bias;
}

// Mode change fields (gait change, its result, firmware takeover), written to the trace and to stdout so the
// connector sees which mode, who started it and the check result (app-lx 11/30 23:56).
void mode_fields(std::ostream& out, const Row& row) {
    const std::string_view text = row.info.text ? row.info.text : "";
    if (row.event == Event::gait_change) {
        const auto space = text.find(' ');
        out << ",\"gait\":\"" << text.substr(0, space) << "\",\"by\":\""
            << (space == std::string_view::npos ? "" : text.substr(space + 1)) << '"';
    }
    if (row.event == Event::factory_gait || row.event == Event::factory_gait_failed)
        out << ",\"gait\":\"" << text << "\",\"attempts\":" << row.info.value;
    if (row.event == Event::firmware_took_over)
        out << ",\"phase\":\"" << text << '"';
    if (row.event == Event::mode_watch_failed)
        out << ",\"failures\":" << row.info.value;
}

void keys(std::ostream& out, std::uint16_t value) {
    constexpr std::pair<int, const char*> sorted[]{
        {8,"A"}, {9,"B"}, {6,"F1"}, {7,"F2"}, {1,"L1"}, {5,"L2"}, {0,"R1"}, {4,"R2"},
        {10,"X"}, {11,"Y"}, {14,"down"}, {15,"left"}, {13,"right"}, {3,"select"},
        {2,"start"}, {12,"up"},
    };
    out << '[';
    bool first = true;
    for (const auto& [bit, name] : sorted) {
        if ((value & (1u << bit)) == 0) continue;
        if (!first) out << ',';
        first = false;
        out << '"' << name << '"';
    }
    out << ']';
}

std::string line(const Row& row) {
    using Seconds = std::chrono::duration<double>;
    std::ostringstream out;
    out << std::fixed << std::setprecision(4)
        << "{\"t\":" << Seconds(row.time.time_since_epoch()).count()
        << ",\"wall\":" << std::setprecision(3) << Seconds(row.wall.time_since_epoch()).count();
    if (row.kind == Kind::event) {
        out << ",\"event\":\"" << event_name(row.event) << '"';
        if (row.event == Event::damping)
            out << ",\"reason\":\"" << row.info.text << '"';
        if (row.event == Event::policy_start)
            out << ",\"mode\":\"" << row.info.text << '"';
        if (row.event == Event::mode_rpc)
            out << ",\"operation\":\"" << row.info.text << "\",\"duration_ms\":" << row.info.value;
        if (row.event == Event::stand_fold)
            out << ",\"sec\":" << row.info.value;
        if (row.event == Event::stand_refused)
            out << ",\"reason\":\"" << row.info.text << "\",\"tilt_deg\":"
                << std::round(row.info.value * 10) / 10;

        if (row.event == Event::liveness_lost)
            out << ",\"seconds\":" << row.info.value;
        if (row.event == Event::robot_fall)
            out << ",\"grav_z\":" << row.info.value;
        if (row.event == Event::factory_handover)
            out << ",\"gait\":\"" << row.info.text << "\",\"holding\":false";
        if (row.event == Event::app_key)
            out << ",\"key\":\"" << row.info.text << "\",\"started\":" << (row.info.value ? "true" : "false");
        if (row.event == Event::handover_refused || row.event == Event::ame2_unavailable ||
            (row.event == Event::depth_lost && row.info.text))
            out << ",\"reason\":\"" << row.info.text << '"';
        if (row.event == Event::app_drop)
            out << ",\"reason\":\"" << row.info.text << "\",\"dropped\":" << row.info.value;
        // map on: seconds of depth fed to map_off before the switch · map off: seconds without depth
        if (row.event == Event::map_switch)
            out << ",\"map\":\"" << row.info.text << "\",\"seconds\":" << row.info.value;
        mode_fields(out, row);
        out << "}\n";
        return out.str();
    }
    const auto& s = row.state;
    const bool policy = row.phase == Phase::policy;
    out << std::setprecision(4) << ",\"phase\":\"" << phase_name(row.phase)
        << "\",\"stick\":";
    array(out, Vec3{s.remote.lx, s.remote.ly, s.remote.rx});
    out << ",\"keys\":";
    keys(out, s.remote.keys);
    if (policy) {
        out << ",\"want\":";
        array(out, row.want);
        out << ",\"shape\":\"" << mark_name(row.shape) << "\",\"goal\":";
        array(out, row.goal);
        out << ",\"cmd\":";
        array(out, row.command);
        if (row.used_map) out << ",\"map\":\"" << (*row.used_map == MapMode::reconstruction ? "on" : "off") << '"';
        if (row.model) out << ",\"model\":\"" << row.model << '"';
        if (row.why) out << ",\"why\":\"" << row.why << '"';
    } else {
        out << ",\"want\":null,\"shape\":null,\"goal\":null,\"cmd\":null";
    }
    out << ",\"target\":";
    array(out, row.target);
    out << ",\"q\":";
    const auto q = to_policy(s.q);
    array(out, q);
    out << ",\"dq\":";
    array(out, to_policy(s.dq));
    out << ",\"tau\":";
    array(out, to_policy(s.tau));
    out << ",\"temp\":";
    array(out, to_policy(s.temperature));
    out << ",\"foot\":";
    array(out, s.foot);
    out << ",\"gyro\":";
    array(out, s.gyro);
    out << ",\"grav\":";
    array(out, row.grav);
    out << ",\"est_vx\":";
    if (!policy) out << "null";
    else if (row.estimate) array(out, std::array<float, 2>{row.estimate->raw_vx, row.estimate->velocity[0]});
    else out << "[null,null]";
    out << ",\"est_v\":";
    if (policy && row.estimate) array(out, row.estimate->velocity);
    else out << "null";
    out << ",\"h_kin\":";
    if (const auto height = body_height(q, row.grav)) out << *height;
    else out << "null";
    out << ",\"bat\":" << battery_json(s.battery) << "}\n";
    return out.str();
}
}

void PeriodStats::mark(Tick::duration elapsed) {
    const auto bin = std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() / 100;
    ++histogram_[std::clamp<std::int64_t>(bin, 0, histogram_.size() - 1)];
    recent_[count % recent_.size()] = Ms(elapsed).count();
    ++count;
    if (elapsed > 30ms) ++over_30_ms;
    max_ = std::max(max_, elapsed);
}

double PeriodStats::p99_ms() const {
    if (count == 0) return 0;
    const auto rank = count - count / 100;
    std::uint64_t seen = 0;
    for (std::size_t i = 0; i < histogram_.size(); ++i) {
        seen += histogram_[i];
        if (seen >= rank)
            return i == histogram_.size() - 1 ? max_ms() : std::min(max_ms(), (i + 1) / 10.);
    }
    return max_ms();
}
double PeriodStats::max_ms() const { return Ms(max_).count(); }

std::pair<double, double> PeriodStats::recent_ms() const {
    const auto size = std::min<std::uint64_t>(count, recent_.size());
    if (!size) return {0, 0};
    auto recent = recent_;
    const auto end = recent.begin() + size;
    const auto p99 = recent.begin() + std::min(size - 1, size * 99 / 100);
    const auto max = *std::max_element(recent.begin(), end);
    std::nth_element(recent.begin(), p99, end);
    return {std::round(*p99 * 10) / 10, std::round(max * 10) / 10};
}

struct Trace::Impl {
    static constexpr std::size_t capacity = 1024;
    std::array<Row, capacity> ring{};
    std::atomic<std::size_t> head{0}, tail{0};
    std::atomic<unsigned int> marker{0};
    std::atomic<std::uint64_t> drops{0};
    std::atomic<bool> done{false}, error{false};
    const std::filesystem::path folder, status_log;
    const bool live;
    std::filesystem::path stem;
    std::string model_on, model_off;   // "file@sha12", set once before the runner starts
    std::uint64_t total = 0, size = 0, index = 0, rows = 0;
    bool full = false;
    std::ofstream file;
    std::thread writer;

    Impl(std::filesystem::path path, bool live, std::filesystem::path log)
        : folder(std::move(path)), status_log(std::move(log)), live(live) {
        if (!folder.empty()) {
            std::filesystem::create_directories(folder);
            for (const auto& entry : std::filesystem::directory_iterator(folder))
                if (entry.is_regular_file() && entry.path().extension() == ".jsonl") total += entry.file_size();
            const auto timestamp = Wall::to_time_t(Wall::now());
            std::tm local{};
            if (!localtime_r(&timestamp, &local)) throw std::runtime_error("trace timestamp failed");
            std::ostringstream name;
            name << "start-" << std::put_time(&local, "%Y%m%d-%H%M%S");
            stem = folder / name.str();
        }
        writer = std::thread([this] {
            name_thread("fh-record");
            drain();
        });
    }

    void push(const Row& row) {
        const auto current = head.load(std::memory_order_relaxed);
        const auto next = (current + 1) % capacity;
        if (next == tail.load(std::memory_order_acquire)) {
            drops.fetch_add(1, std::memory_order_relaxed);
            return;
        }
        ring[current] = row;
        head.store(next, std::memory_order_release);
    }

    static void map_json(std::ostream& out, const MapStatus& map) {
        out << "\"policy_map\":\"" << (map.map == MapMode::reconstruction ? "on" : "off") << "\",\"depth_link\":\""
            << depth_link_name(map.link) << "\",\"depth_gap_s\":";
        if (map.gap_s && std::isfinite(*map.gap_s)) out << std::fixed << std::setprecision(3) << *map.gap_s;
        else out << "null";
        out << std::defaultfloat << ",\"map_filled_s\":" << std::fixed << std::setprecision(2) << map.filled_s
            << std::defaultfloat << ",\"map_hold\":" << (map.hold ? "true" : "false");
    }

    void output(const Row& row) {
        if (row.kind == Kind::map) {
            if (!live) return;
            std::ostringstream text;
            text << "{\"wall\":" << std::fixed << std::setprecision(3)
                 << std::chrono::duration<double>(row.wall.time_since_epoch()).count() << std::defaultfloat << ',';
            map_json(text, row.map);
            text << "}\n";
            const std::filesystem::path target(map_status_path), temporary(std::string(map_status_path) + ".tmp");
            {
                std::ofstream out(temporary, std::ios::trunc);
                out << text.str();
                if (!out) throw std::runtime_error("map status write failed");
            }
            std::filesystem::rename(temporary, target);
            return;
        }
        if (row.kind == Kind::status) {
            std::ostringstream status;
            status << "{\"status\":\"" << phase_name(row.phase) << "\",\"commands\":" << row.commands
                      << ",\"sent\":" << row.writes << ",\"lowcmd_writes\":" << row.writes << ",\"policy_period_count\":" << row.n_policy
                      << ",\"policy_period_p99_ms\":" << row.p99_policy
                      << ",\"policy_period_max_ms\":" << row.max_policy
                      << ",\"policy_period_over_30_ms\":" << row.late_policy
                      << ",\"control_period_count\":" << row.n_control
                      << ",\"control_period_p99_ms\":" << row.p99_control
                      << ",\"control_period_max_ms\":" << row.max_control
                      << ",\"control_period_over_30_ms\":" << row.late_control
                      << ",\"dt_p99\":" << row.recent_p99 << ",\"dt_max\":" << row.recent_max
                      << ",\"dt_over30\":" << row.late_policy << ",\"dt_n\":" << row.n_policy
                      << ",\"resync\":" << row.resyncs << ",\"trace_drops\":" << drops.load()
                      << ",\"trace_error\":" << (error.load() ? "true" : "false")
                      << ",\"bat\":" << battery_json(row.state.battery) << ",\"jetson_c\":";
            if (const auto temp = jetson_temperature()) status << *temp;
            else status << "null";
            if (row.map.automatic) {
                status << ',';
                map_json(status, row.map);
            }
            if (row.clips) {
                // AME-2 targets cut by the ±1.6 rad envelope, per joint (trace "target" order).
                status << ",\"ame2_clip_count\":";
                array(status, row.clips->total);
                status << ",\"ame2_clip_1s\":";
                array(status, row.clips->last_second);
            }
            status << "}\n";
            const auto message = status.str();
            std::cout << message << std::flush;
            if (!status_log.empty()) {
                std::ofstream log(status_log, std::ios::app);
                log << message;
                log.close();
                if (!log) log_failure("status log write failed");
            }
            return;
        }
        if (row.kind == Kind::event) {
            std::ostringstream fields;
            mode_fields(fields, row);
            std::cout << "{\"code\":\"" << event_name(row.event) << '"' << fields.str() << "}\n" << std::flush;
        }
        if (folder.empty() || full || error.load()) return;
        const auto jsonl = line(row);
        if (total + jsonl.size() > total_limit) {
            full = true;
            file.close();
            std::cout << "{\"code\":\"TRACE_FULL\"}\n" << std::flush;
            return;
        }
        while (!file.is_open() || size + jsonl.size() > file_limit) {
            if (file.is_open()) file.close();
            std::ostringstream suffix;
            suffix << '-' << std::setw(3) << std::setfill('0') << index++ << ".jsonl";
            file.open(stem.string() + suffix.str(), std::ios::binary | std::ios::app);
            if (!file) return log_failure("trace open failed");
            const auto end = file.tellp();
            if (end < 0) return log_failure("trace size unavailable");
            size = static_cast<std::uint64_t>(end);
        }
        file << jsonl;
        size += jsonl.size();
        total += jsonl.size();
        if (++rows % 50 == 0 || row.kind == Kind::event) file.flush();
        if (!file) log_failure("trace write failed");
    }

    void log_failure(const char* what) {
        if (!error.exchange(true)) std::cerr << what << '\n';
    }

    void drain() {
        unsigned int seen_marker = 0;
        while (true) {
            const auto want_marker = marker.load(std::memory_order_acquire);
            if (live && want_marker != seen_marker) {
                seen_marker = want_marker;
                try {
                    if (want_marker & 1) {
                        std::ofstream flag(active_flag);
                        if (!flag) throw std::runtime_error("cannot create START active flag");
                    } else {
                        std::filesystem::remove(active_flag);
                        std::error_code ignored;
                        std::filesystem::remove(map_status_path, ignored);
                    }
                } catch (const std::exception& err) {
                    log_failure(err.what());
                }
            }
            const auto current = tail.load(std::memory_order_relaxed);
            if (current != head.load(std::memory_order_acquire)) {
                try {
                    output(ring[current]);
                } catch (const std::exception& err) {
                    log_failure(err.what());
                }
                tail.store((current + 1) % capacity, std::memory_order_release);
            } else if (done.load(std::memory_order_acquire)) {
                if (marker.load(std::memory_order_acquire) == seen_marker) break;
            } else {
                std::this_thread::sleep_for(5ms);
            }
        }
        if (file.is_open()) {
            file.close();
            if (!file) log_failure("trace close failed");
        }
    }
};

Trace::Trace(std::filesystem::path directory, bool live, std::filesystem::path status_log)
    : impl_(std::make_unique<Impl>(std::move(directory), live, std::move(status_log))) {}
Trace::~Trace() { close(); }
void Trace::event(Tick now, Event event, EventInfo info) {
    if (impl_->live) {
        if (event == Event::mode_low) impl_->marker.store(1, std::memory_order_release);
        if (event == Event::mode_high) impl_->marker.store(2, std::memory_order_release);
    }
    Row row{};
    row.kind = Kind::event;
    row.time = now;
    row.wall = Wall::now();
    row.event = event;
    row.info = info;
    impl_->push(row);
}

void Trace::sample(const Sample& sample) {
    if (impl_->folder.empty()) return;
    Row row{};
    row.kind = Kind::sample;
    row.time = sample.time;
    row.wall = Wall::now();
    row.state = sample.state;
    row.grav = sample.gravity;
    row.want = sample.want;
    row.goal = sample.goal;
    row.command = sample.command;
    row.shape = sample.shape;
    row.target = sample.target;
    row.phase = sample.phase;
    row.estimate = sample.estimate;
    row.used_map = sample.map;
    row.why = sample.why;
    if (sample.map) {
        const auto& model = *sample.map == MapMode::reconstruction ? impl_->model_on : impl_->model_off;
        if (!model.empty()) row.model = model.c_str();
    }
    impl_->push(row);
}

void Trace::status(Tick now, Phase phase, std::uint64_t commands, std::uint64_t writes,
                   const PeriodStats& policy, const PeriodStats& control, std::uint64_t resyncs,
                   const std::optional<Battery>& battery, const MapStatus& map,
                   const std::optional<ClipCount>& ame2_clips) {
    Row row{};
    row.kind = Kind::status;
    row.map = map;
    row.clips = ame2_clips;
    row.time = now;
    row.phase = phase;
    row.state.battery = battery;
    row.commands = commands;
    row.writes = writes;
    row.n_policy = policy.count;
    row.p99_policy = policy.p99_ms();
    row.max_policy = policy.max_ms();
    const auto [recent_p99, recent_max] = policy.recent_ms();
    row.recent_p99 = recent_p99;
    row.recent_max = recent_max;
    row.late_policy = policy.over_30_ms;
    row.n_control = control.count;
    row.p99_control = control.p99_ms();
    row.max_control = control.max_ms();
    row.late_control = control.over_30_ms;
    row.resyncs = resyncs;
    impl_->push(row);
}

void Trace::map(Tick now, const MapStatus& map) {
    Row row{};
    row.kind = Kind::map;
    row.time = now;
    row.wall = Wall::now();
    row.map = map;
    impl_->push(row);
}

void Trace::models(std::string map_on, std::string map_off) {
    impl_->model_on = std::move(map_on);
    impl_->model_off = std::move(map_off);
}

pthread_t Trace::thread() const { return impl_->writer.native_handle(); }

void Trace::close() {
    impl_->done.store(true, std::memory_order_release);
    if (impl_->writer.joinable()) impl_->writer.join();
}
bool Trace::failed() const { return impl_->error.load(); }
std::uint64_t Trace::dropped() const { return impl_->drops.load(); }

}
