#include "foothold/policy_worker.hpp"
#include "foothold/thread_schedule.hpp"

#include <atomic>
#include <functional>
#include <cerrno>
#include <semaphore.h>
#include <stdexcept>
#include <system_error>
#include <thread>

namespace foothold {
namespace {
enum class Task { idle, submitted, result, error };

class Wakeup {
public:
    Wakeup() {
        if (sem_init(&sem_, 0, 0) != 0)
            throw std::system_error(errno, std::generic_category(), "sem_init");
    }
    ~Wakeup() { sem_destroy(&sem_); }
    void post() { sem_post(&sem_); }
    bool wait() {
        int result;
        do { result = sem_wait(&sem_); } while (result < 0 && errno == EINTR);
        return result == 0;
    }
private:
    sem_t sem_{};
};

// One sensing thread that runs one job at a time (submit -> poll), for START and AME-2.
template<class In, class Out>
struct WorkerCore {
    std::function<void(const In&, Out&)> run_job;
    Wakeup request, started;
    std::atomic<Task> task{Task::idle};
    std::atomic<bool> stop{false};
    bool fifo = false;
    In inputs;
    Out outputs;
    std::thread worker;

    WorkerCore(std::function<void(const In&, Out&)> job, int priority)
        : run_job(std::move(job)), worker([this, priority] { run(priority); }) {
        started.wait();
    }
    ~WorkerCore() {
        stop.store(true, std::memory_order_release);
        request.post();
        worker.join();
    }

    void run(int priority) noexcept {
        name_thread("fh-sensing");
        fifo = set_fifo(priority);
        started.post();
        while (request.wait() && !stop.load(std::memory_order_acquire)) {
            if (task.load(std::memory_order_acquire) != Task::submitted) continue;
            try {
                run_job(inputs, outputs);
                task.store(Task::result, std::memory_order_release);
            } catch (...) {
                task.store(Task::error, std::memory_order_release);
            }
        }
    }

    void submit(const In& in) {
        if (task.load(std::memory_order_acquire) != Task::idle)
            throw std::logic_error("inference already pending");
        inputs = in;
        task.store(Task::submitted, std::memory_order_release);
        request.post();
    }

    Inference poll(Out& out) {
        const auto state = task.load(std::memory_order_acquire);
        if (state != Task::result && state != Task::error) return Inference::pending;
        if (state == Task::result) out = outputs;
        task.store(Task::idle, std::memory_order_release);
        return state == Task::result ? Inference::ready : Inference::failed;
    }
};
}

struct PolicyWorker::Impl : WorkerCore<Inputs, Outputs> {
    Impl(Policy& policy, int priority)
        : WorkerCore([&policy](const Inputs& in, Outputs& out) { policy.infer(in, out); }, priority) {}
};

struct Ame2Worker::Impl : WorkerCore<ame2::Job, Joints> {
    Impl(ame2::Pipeline& pipeline, int priority)
        : WorkerCore([&pipeline](const ame2::Job& job, Joints& out) { pipeline.infer(job, out); }, priority) {}
};

Ame2Worker::Ame2Worker(ame2::Pipeline& pipeline, int priority)
    : impl_(std::make_unique<Impl>(pipeline, priority)) {}
Ame2Worker::~Ame2Worker() = default;
bool Ame2Worker::realtime() const { return impl_->fifo; }
pthread_t Ame2Worker::thread() const { return impl_->worker.native_handle(); }
void Ame2Worker::submit(const ame2::Job& job) { impl_->submit(job); }
Inference Ame2Worker::poll(Joints& actions) { return impl_->poll(actions); }

PolicyWorker::PolicyWorker(Policy& policy, int priority)
    : impl_(std::make_unique<Impl>(policy, priority)) {}
PolicyWorker::~PolicyWorker() = default;
bool PolicyWorker::realtime() const { return impl_->fifo; }
pthread_t PolicyWorker::thread() const { return impl_->worker.native_handle(); }

void PolicyWorker::submit(const Inputs& inputs) { impl_->submit(inputs); }
Inference PolicyWorker::poll(Outputs& outputs) { return impl_->poll(outputs); }

}
