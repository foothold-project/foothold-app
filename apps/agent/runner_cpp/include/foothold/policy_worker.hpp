#pragma once

#include "foothold/runner.hpp"

#include <memory>
#include <pthread.h>

namespace foothold {

class PolicyWorker final : public PolicyExecutor {
public:
    PolicyWorker(Policy&, int rt_priority);
    ~PolicyWorker() override;
    void submit(const Inputs&) override;
    Inference poll(Outputs&) override;
    bool realtime() const;
    pthread_t thread() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

// The AME-2 pipeline (mapper, fusion, policy) on its own sensing thread, same contract as PolicyWorker.
class Ame2Worker final : public Ame2Executor {
public:
    Ame2Worker(ame2::Pipeline&, int rt_priority);
    ~Ame2Worker() override;
    void submit(const ame2::Job&) override;
    Inference poll(Joints&) override;
    bool realtime() const;
    pthread_t thread() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}
