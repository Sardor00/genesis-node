import assert from "node:assert/strict";

// Bounded in-memory retry scheduler. Jobs are deduplicated by caller-supplied key.
// A task may throw; set error.retryable=false for permanent failures.
export class GenesisBoundedRetryQueue {
  constructor({
    maxQueue = 10_000,
    maxRetries = 6,
    baseDelayMs = 500,
    maxDelayMs = 30_000,
    jitterRatio = 0.2,
    concurrency = 4,
    now = () => Date.now(),
    random = Math.random,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    autoStart = true,
    onError = () => {},
    onDrop = () => {}
  } = {}) {
    for (const [name, value] of Object.entries({ maxQueue, maxRetries, baseDelayMs, maxDelayMs, concurrency })) {
      assert(Number.isSafeInteger(value) && value >= (name === "maxRetries" ? 0 : 1), `Invalid ${name}`);
    }
    assert(Number.isFinite(jitterRatio) && jitterRatio >= 0 && jitterRatio <= 1);
    assert.equal(typeof now, "function");
    assert.equal(typeof random, "function");
    assert.equal(typeof setTimer, "function");
    assert.equal(typeof clearTimer, "function");
    assert.equal(typeof onError, "function");
    assert.equal(typeof onDrop, "function");

    this.options = { maxQueue, maxRetries, baseDelayMs, maxDelayMs, jitterRatio, concurrency };
    this.now = now;
    this.random = random;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.autoStart = autoStart;
    this.onError = onError;
    this.onDrop = onDrop;
    this.jobs = new Map();
    this.running = 0;
    this.drainWaiters = new Set();
    this.timer = null;
    this.timerDueAt = null;
    this.closed = false;
  }

  enqueue(key, task, metadata = {}) {
    assert(typeof key === "string" && key.length > 0 && key.length <= 512);
    assert.equal(typeof task, "function");
    if (this.closed) return { queued: false, reason: "CLOSED" };
    if (this.jobs.has(key)) return { queued: false, reason: "DUPLICATE" };
    if (this.jobs.size >= this.options.maxQueue) {
      try { this.onDrop({ key, reason: "QUEUE_FULL", metadata }); } catch {}
      return { queued: false, reason: "QUEUE_FULL" };
    }
    this.jobs.set(key, { key, task, metadata, attempts: 0, dueAt: this.now() });
    this.#schedule();
    return { queued: true, reason: "QUEUED" };
  }

  #delayFor(retryNumber) {
    const raw = Math.min(this.options.maxDelayMs,
      this.options.baseDelayMs * (2 ** Math.min(retryNumber - 1, 30)));
    const factor = 1 + ((this.random() * 2) - 1) * this.options.jitterRatio;
    return Math.max(1, Math.min(this.options.maxDelayMs, Math.round(raw * factor)));
  }

  #schedule() {
    if (!this.autoStart || this.closed) return;

    if (this.running >= this.options.concurrency) {
      if (this.timer !== null) {
        this.clearTimer(this.timer);
        this.timer = null;
        this.timerDueAt = null;
      }
      return;
    }

    let earliest = Infinity;

    for (const job of this.jobs.values()) {
      if (!job.running) {
        earliest = Math.min(earliest, job.dueAt);
      }
    }

    if (!Number.isFinite(earliest)) {
      if (this.timer !== null) {
        this.clearTimer(this.timer);
        this.timer = null;
        this.timerDueAt = null;
      }
      return;
    }

    if (this.timer !== null) {
      if (this.timerDueAt === earliest) return;

      this.clearTimer(this.timer);
      this.timer = null;
      this.timerDueAt = null;
    }

    this.timerDueAt = earliest;

    this.timer = this.setTimer(() => {
      this.timer = null;
      this.timerDueAt = null;

      this.processDue().catch(error => {
        try {
          this.onError({
            error: error.message || "Retry scheduler failed"
          });
        } catch {}
      });
    }, Math.min(
      2147483647,
      Math.max(0, earliest - this.now())
    ));

    this.timer?.unref?.();
  }

  async processDue() {
    if (this.closed) return { started: 0 };
    let started = 0;
    const available = this.options.concurrency - this.running;
    if (available <= 0) return { started };
    const due = [...this.jobs.values()]
      .filter(job => !job.running && job.dueAt <= this.now())
      .sort((a, b) => a.dueAt - b.dueAt || a.key.localeCompare(b.key))
      .slice(0, available);

    for (const job of due) {
      job.running = true;
      this.running++;
      started++;
      Promise.resolve().then(() => job.task({ attempt: job.attempts + 1, metadata: job.metadata }))
        .then(() => {
          if (!this.closed) this.jobs.delete(job.key);
        })
        .catch(error => {
          if (this.closed) return;
          const retryable = error?.retryable !== false;
          if (retryable && job.attempts < this.options.maxRetries) {
            job.attempts++;
            job.running = false;
            job.dueAt = this.now() + this.#delayFor(job.attempts);
            try { this.onError({ key: job.key, attempt: job.attempts, retrying: true, error: error?.message || "Retryable task failure", metadata: job.metadata }); } catch {}
          } else {
            this.jobs.delete(job.key);
            try { this.onDrop({ key: job.key, reason: retryable ? "RETRY_LIMIT" : "PERMANENT_FAILURE", attempts: job.attempts + 1, error: error?.message || "Task failed", metadata: job.metadata }); } catch {}
          }
        })
        .finally(() => {
          this.running--;

          if (this.running === 0) {
            for (const resolve of this.drainWaiters) {
              resolve();
            }
            this.drainWaiters.clear();
          }

          this.#schedule();
        });
    }
    this.#schedule();
    return { started };
  }

  getStatus() {
    let retrying = 0;
    for (const job of this.jobs.values()) if (job.attempts > 0) retrying++;
    return { queued: this.jobs.size, running: this.running, retrying, maxQueue: this.options.maxQueue, closed: this.closed };
  }

  drain() {
    assert(this.closed, "Close retry queue before draining");

    if (this.running === 0) {
      return Promise.resolve();
    }

    return new Promise(resolve => {
      this.drainWaiters.add(resolve);
    });
  }

  close() {
    this.closed = true;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.timerDueAt = null;
    this.jobs.clear();
  }
}
