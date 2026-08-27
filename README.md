# Throughput Lab — A Zero-Budget Study of High-Throughput HTTP Serving

[![Build & Benchmark](https://github.com/rijo7/throughput-lab/actions/workflows/benchmark.yml/badge.svg)](https://github.com/rijo7/throughput-lab/actions/workflows/benchmark.yml)


## Key finding

On a 16-thread machine, I benchmarked Node.js clustering against a
single-threaded baseline and initially got the *opposite* of the expected
result: clustering was slower. Digging into why — rather than assuming the
benchmark was wrong — led to the actual finding this project is built
around.

| Setup | Req/sec (avg) | Latency (avg) |
|---|---|---|
| Single-threaded baseline | 9,997 | 4.46 ms |
| 16-worker cluster, 50 concurrent connections | 19,133 | 2.08 ms |
| 16-worker cluster, 200 concurrent connections | 23,109 | 8.2 ms |

Node's `cluster` module doesn't let workers listen independently — one
primary process accepts every connection and hands it to a worker over
IPC before that worker can respond. That hand-off has real cost. My first
version of this benchmark used a per-request workload so cheap
(sub-microsecond) that a single core was never actually the bottleneck —
so clustering was pure IPC overhead with no parallelism benefit to offset
it, and it lost. Increasing the simulated work to ~1-3ms per request
crossed the threshold where the extra cores start paying for themselves,
and pushing concurrency higher extracted still more value from them.

**The takeaway is:** clustering pays off specifically when per-request 
CPU work is heavy enough to saturate one core. For cheap or I/O-bound 
handlers, a single event loop can outperform a multi-process setup, 
because it skips the coordination overhead entirely. 

**Two more results from the same machine, same session:**

| Comparison | Result |
|---|---|
| PostgreSQL (every request) vs. Redis cache (warm) | 6,940 vs. 19,622 req/sec — 2.83x from caching alone |
| Raw C++ sockets (blocking) vs. Drogon (async framework) | 6,706 vs. 25,784 req/sec — Drogon over 3.8x faster, with 1.37ms vs. 2,306ms average latency |

That last comparison is the sharpest result in the whole project: **the
"closer to the metal" C++ server was the single worst performer of any
variant tested, including every Node.js version** — because it handles one
connection at a time with no concurrency, so 16 idle cores bought it
nothing. Drogon, running the identical simulated workload through a proper
event loop, was the best performer. Language never explained the
difference; architecture did.

Full reasoning, plus the complete experiment set, in [DESIGN.md](./DESIGN.md).

---

**TL;DR:** Six isolated experiments, each removing exactly one performance
bottleneck — CPU cores, memory vs. disk, interpreted vs. compiled with a
proper async architecture — with real benchmarks, a real test suite, and
CI that verifies both on every push.

| | |
|---|---|
| **Tests** | `npm test` — 8 integration tests, all passing (`tests/servers.test.js`) |
| **CI** | Auto-builds + benchmarks on every push (`.github/workflows/benchmark.yml`) |
| **Design rationale** | [DESIGN.md](./DESIGN.md) |
| **License** | MIT |

Every variant here runs entirely on free infrastructure — no cloud spend.
The single-core numbers in the chart below are from a reference sandbox,
run in one consistent pass; the clustering table above is from real
16-thread hardware, which is why the two datasets are kept
separate rather than mixed.

---

## Results at a glance (single-core reference run)

![Benchmark results across six server variants](./assets/benchmark-results.png)

All six variants, same run, same hardware — see each section below for
what's actually driving the difference.

---

## Running the tests

```
npm install
redis-server --daemonize yes

# One-time Postgres setup (see the node-redis section below for full commands)
# then, with DATABASE_URL pointing at it:
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/minirps" npm test
```

8 integration tests across all three Node servers — each spins up the real
server as a subprocess, hits it over actual HTTP, and checks both the happy
path and failure handling (e.g. the server staying up and responding
correctly even when its Redis dependency is unreachable, a non-existent
database row being handled cleanly instead of erroring, and shutting down
cleanly on SIGTERM rather than being force-killed). See `tests/servers.test.js`.

CI (`.github/workflows/benchmark.yml`) runs this exact suite automatically
against a real Postgres service container on every push.

---

## The 6 experiments

### 1. `node-basic/` — the naive baseline
A plain Node.js HTTP server, single process, single thread.

```
node node-basic/server.js
npx autocannon -c 50 -d 10 http://localhost:3000
```

**Result on this machine: 8,996 req/sec (avg)**

Node.js handles concurrency with an event loop, not threads — while one
request is waiting on I/O, Node can work on another. But it's still limited
to one CPU core, no matter how many the machine has.

---

### 2. `node-cluster/` — using every CPU core
Same server, forked into one worker process per CPU core using Node's
built-in `cluster` module. The OS load-balances incoming connections across
all workers automatically.

```
node node-cluster/server.js
npx autocannon -c 50 -d 10 http://localhost:3001
```

**Result on this sandbox: 9,286 req/sec (avg) — essentially identical to baseline**

This particular sandbox has 1 CPU core, so clustering forked exactly 1
worker — nothing to parallelize. **See the "Key finding" section at the
top of this README for the real result on 16-thread hardware** — clustering
initially came back slower than the baseline there, for a specific,
measurable reason, before a corrected workload showed the actual crossover
point. Check your own core count before benchmarking:
```
node -e "console.log(require('os').cpus().length)"
```

---

### 3. `node-redis/` — memory beats disk
Hits a real, seeded **PostgreSQL** database vs. checking Redis first
(in-memory). Both use real connection pools — this isn't a simulated delay.

```
# One-time setup: real Postgres, seeded with 1,000 rows
sudo apt-get install -y postgresql
sudo service postgresql start
sudo -u postgres psql -c "ALTER USER postgres PASSWORD 'postgres';"
sudo -u postgres createdb minirps
sudo -u postgres psql -d minirps -c "
  CREATE TABLE users (id INT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL);
  INSERT INTO users SELECT i, 'user_' || i, 'user_' || i || '@example.com' FROM generate_series(1, 1000) AS i;
"

redis-server --daemonize yes
node node-redis/server.js
# First hit warms the cache:
curl "http://localhost:3002/?id=42&mode=cache"
# Compare:
npx autocannon -c 50 -d 10 "http://localhost:3002/?id=42&mode=db"     # real Postgres, every time
npx autocannon -c 50 -d 10 "http://localhost:3002/?id=42&mode=cache"  # Redis-cached
```

**Results on this machine:**
| Mode | Req/sec (avg) |
|---|---|
| PostgreSQL, every request | 4,591 |
| Redis cache (warm) | 17,620 |

**Roughly 3.8x throughput** from caching alone, against a real database —
real disk I/O, query planning, and connection overhead all compound in ways
a simulated delay wouldn't capture.

---

### 4. `cpp-basic/` — C++ isn't automatically faster
A raw C++ server using POSIX sockets directly — no framework.

```
g++ -O2 -o cpp-basic/server cpp-basic/server.cpp
./cpp-basic/server
npx autocannon -c 50 -d 10 http://localhost:3003
```

**Result on this machine: 6,351 req/sec (avg), latency averaging over 1.1
*seconds* — worse than every Node.js variant.**

This server handles one connection fully (accept → read → process → write
→ close) before starting the next — synchronous and blocking. Under 50
concurrent connections, 49 of them just queue. No amount of raw language
speed fixes an architecture that can't handle concurrency — which is
exactly the case `drogon-server/` makes below.

---

### 5. `drogon-server/` — the fair C++ comparison

A real async C++ framework (Drogon) — event loop plus a real thread pool,
so unlike `cpp-basic/` it handles concurrency properly.

```
sudo apt-get install -y libdrogon-dev libjsoncpp-dev libssl-dev
g++ -std=c++17 -O2 -I/usr/include/jsoncpp main.cc -o server \
    -ldrogon -ltrantor -ljsoncpp -lssl -lcrypto -pthread
./server
npx autocannon -c 50 -d 10 http://localhost:8080/
```

**Result on this machine: 11,359 req/sec (avg) — about 1.3x the Node.js
baseline (8,996), same simulated workload.** Same underlying pattern (event
loop + concurrency) as Node, but compiled, with no interpreter or garbage
collector in the way.

---

## The takeaway

Throughput comes from removing bottlenecks one at a time — CPU cores, disk
I/O, and blocking architecture — not from any single trick, and not every
lever pays off in every situation. Section 2 above is the sharpest example:
clustering only helps once per-request work is heavy enough to actually
saturate a core; on cheap workloads it can make things worse by adding pure
coordination overhead. See [DESIGN.md](./DESIGN.md) for the full reasoning
behind each tradeoff.

---

## Automated cloud verification — CI benchmarks, no hosting needed

`.github/workflows/benchmark.yml` runs automatically on every push:

1. Installs Drogon, builds every server, starts each one, and load-tests it
   with autocannon against a real Postgres service container.
2. Publishes a results table straight to the workflow run's summary page.
3. Uploads the raw JSON results as a downloadable artifact.

Trigger it manually anytime from the repo's **Actions** tab.

## One-click cloud dev environment

`.devcontainer/devcontainer.json` makes opening this repo in GitHub
Codespaces self-contained: it installs Drogon, Redis, and a seeded
PostgreSQL, and compiles the Drogon server automatically. Requests a
2-core machine by default so clustering shows a real effect — see
experiment 2 above.

## Files in this project

```
throughput-lab/
├── .devcontainer/devcontainer.json  # one-click Codespaces setup, port 8080 auto-public
├── .github/workflows/benchmark.yml  # tests + builds + benchmarks in the cloud on push
├── assets/benchmark-results.png     # chart generated from the real benchmark run
├── tests/servers.test.js      # integration test suite (node:test, no extra deps)
├── DESIGN.md                  # engineering tradeoffs & production-scale considerations
├── LICENSE                    # MIT
├── package.json                # root deps (autocannon, redis, pg) + `npm test`
├── node-basic/server.js       # single-threaded baseline
├── node-cluster/server.js     # multi-core clustering
├── node-redis/server.js       # PostgreSQL vs. Redis-cache comparison
├── cpp-basic/server.cpp       # raw C++ sockets (blocking, single-threaded)
├── drogon-server/
│   ├── main.cc                # real Drogon async C++ server
│   └── Dockerfile             # multi-stage build, ready to deploy
└── README.md                  # this file
```
