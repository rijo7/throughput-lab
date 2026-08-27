# Design Notes & Tradeoffs

This document is the "why," not the "how" — the README covers how to run
things. This covers the engineering judgment behind the choices, what I
deliberately left out, and what would actually change if this needed to
run in production at real scale.

## What this project is, and isn't

This is a **learning exercise turned into a controlled experiment**, not a
production system. Each variant (baseline → clustered → cached → C++) isolates
exactly one bottleneck at a time so the effect of removing it is measurable
and attributable. That's a deliberate choice: in a real system, you'd rarely
change four things at once and then try to explain which one mattered.

## Key tradeoffs, made explicit

### Clustering (Node.js `cluster` module) vs. a process manager (PM2) vs. container orchestration (Kubernetes)
I used Node's built-in `cluster` module because it needs zero extra
infrastructure and directly demonstrates the mechanism (fork one worker per
core, OS load-balances between them). In production I'd reach for PM2 or,
more likely, just let a container orchestrator run N single-threaded
replicas behind a load balancer — it gives you the same core-utilization
benefit *plus* independent health checks, rolling restarts, and per-instance
resource limits, which `cluster` doesn't give you for free. The tradeoff:
`cluster` is simpler to reason about for one machine; orchestration is what
actually scales past one machine.

**A real result that updated my thinking here:** on a genuine 16-thread
machine, the clustered variant was initially measurably *slower* than the
single-threaded baseline at the original, very cheap simulated workload
(1,000 `sqrt()` calls — sub-microsecond). The reason: Node's `cluster`
primary process accepts every connection and round-robins it to a worker
over IPC before that worker can respond. That hand-off has real cost. When
the actual per-request work is cheap enough that a single core was never
the bottleneck, clustering adds pure overhead with no parallelism benefit
to offset it — you're paying an IPC tax to distribute work that didn't
need distributing.

I increased the simulated work from 1,000 to 20,000 `sqrt()` calls
(roughly 1-3ms of real CPU time per request) to find the actual crossover
point, then benchmarked at two concurrency levels to separate "does
clustering help at all" from "how much of the 16 threads am I actually
using":

| Setup | Req/sec (avg) | Latency (avg) |
|---|---|---|
| Single-threaded baseline | 9,997 | 4.46 ms |
| 16-worker cluster, 50 concurrent connections | 19,133 | 2.08 ms |
| 16-worker cluster, 200 concurrent connections | 23,109 | 8.2 ms |

Clustering roughly doubled throughput at 50 connections, and pushing
concurrency to 200 extracted another ~21% — evidence that 50 connections
across 16 workers wasn't enough to keep every worker consistently busy,
so the higher-concurrency number is closer to (but still below) what the
full 16 threads can deliver. The gap between "roughly 2x" and a naive
expectation of "roughly 16x" is itself informative: real speedup depends
on how saturated each worker actually gets, not just how many exist, and
on this setup (WSL2, not bare-metal Linux) some of the ceiling is
virtualization overhead on the IPC path rather than a limit of clustering
itself.

The takeaway I'd defend is: **clustering isn't free, and "more
cores" isn't a universal win — it pays off specifically when per-request
CPU work is heavy enough to actually saturate one core.** For I/O-bound or
trivially-cheap handlers, a single event loop can already outperform a
multi-process setup, because it skips the IPC hand-off entirely.

### Redis for caching vs. an in-process cache (e.g. an LRU Map)
An in-memory JS object would be *faster* than Redis for a single instance
(no network hop at all). I used Redis anyway because the moment you run more
than one instance of the app (which you will, per the clustering point
above), an in-process cache is inconsistent across instances — worker A
caches something worker B doesn't know about. Redis centralizes the cache so
every instance sees the same state. This is the classic "premature
optimization vs. correct architecture" tradeoff: in-process is faster in the
single-node demo, but wrong for the multi-node reality it needs to fit into.

### Raw C++ sockets vs. Drogon
Deliberately included the raw-socket version even though it performs worse
(6,351 req/sec vs Drogon's 11,359, with catastrophic tail latency — over a
second average) — see the README benchmark table. The point isn't "C++ is
faster," it's that **raw language speed is irrelevant if the architecture
is synchronous and blocking**. Drogon wins because of its event loop and
thread pool, not because it's C++. This is worth stating plainly because
it's a common misconception, and getting it right signals understanding of
*why* systems are fast, not just pattern-matching "compiled language = fast."

### GitHub Actions for benchmarking vs. a real load-testing environment
CI runners are shared, variable-performance cloud VMs — the absolute
numbers here are **not comparable across runs** and definitely not
comparable to dedicated hardware. What's still valid is the *relative*
comparison between variants, since they all run on the same runner in the
same job. I call this out explicitly rather than presenting numbers as if
they were more authoritative than they are.

### PostgreSQL — real database, real connection pooling
The `node-redis` demo runs against a genuine PostgreSQL instance (seeded
with 1,000 rows), not a simulated delay — including real connection
pooling (`pg.Pool`, capped at 10 connections) rather than opening a fresh
connection per request, which would dominate the latency being measured.
The real numbers turned out *more* dramatic than an earlier simulated
version of this demo: 4,591 req/sec against Postgres directly vs. 17,620
req/sec through Redis — roughly 3.8x, not the ~2x a flat artificial delay
had suggested. That gap is itself worth noting: guessing at a dependency's
latency tends to undersell how much slower it actually is under
concurrent load (query planning, lock contention, connection overhead all
compound in ways a flat `setTimeout` doesn't capture).

## What would actually change at real production scale

- **Horizontal scaling across machines**, not just cores on one box — a
  load balancer distributing across many instances, each running the
  clustered/Drogon setup here.
- **Connection pooling at higher limits, and pooling for Redis too** — the
  Postgres side is already pooled (`pg.Pool`, capped at 10), which is
  enough to demonstrate the pattern but small for real concurrent load.
  Redis, by contrast, uses a single client connection here — fine at this
  scale since Redis is already fast and single-threaded per command, but
  a high-throughput production setup would typically pool or shard Redis
  connections too, especially against Redis Cluster (next point).
- **Redis Cluster mode** — a single Redis instance has a throughput
  ceiling; sharding across nodes removes it, at the cost of losing
  multi-key atomic operations across shards.
- **Backpressure and rate limiting** — none of these demo servers reject or
  queue load; under real adversarial or accidental traffic spikes, an
  unprotected server degrades badly instead of failing gracefully.
- **Observability** — structured logging, request tracing, and metrics
  (latency percentiles, error rates, saturation) are what make a system
  operable at scale, not just fast in a benchmark. This project logs to
  stdout and calls it done, which is fine for a demo and not fine for
  production.
- **Graceful degradation under dependency failure** — the `node-redis`
  server here does handle a down Redis without crashing (see
  `tests/servers.test.js`), but a real system needs circuit breakers and
  fallback behavior defined per-dependency, not just "don't crash."

## What I'd do differently with more time

- Add a proper load-testing job that runs on a fixed, dedicated instance
  type instead of shared CI runners, so absolute numbers become comparable
  run-to-run.
- Add basic rate limiting to at least one variant, to demonstrate handling
  overload rather than just handling scale.
- Add Postgres connection-pool exhaustion as an explicit failure mode to
  test for, the same way the current test suite already covers a down
  Redis — right now pooling is implemented but its limits aren't tested.
