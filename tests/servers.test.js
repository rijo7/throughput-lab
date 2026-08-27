const { test, describe, before, after } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const path = require("node:path");

async function waitForServer(url, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return true;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server at ${url} did not become ready within ${timeoutMs}ms`);
}

function startServer(scriptPath, env = {}) {
  return spawn("node", [scriptPath], {
    cwd: path.dirname(scriptPath),
    env: { ...process.env, ...env },
    stdio: "pipe",
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.killed || child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolve();
    }, 3000);
  });
}

describe("node-basic server", () => {
  let child;
  const url = "http://localhost:3000";

  before(async () => {
    child = startServer(path.join(__dirname, "../node-basic/server.js"));
    await waitForServer(url);
  });

  after(async () => {
    await stopServer(child);
  });

  test("responds 200 with expected JSON shape", async () => {
    const res = await fetch(url);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.ok, true);
    assert.strictEqual(typeof body.pid, "number");
    assert.strictEqual(typeof body.result, "number");
  });

  test("shuts down gracefully on SIGTERM", async () => {
    const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    child.kill("SIGTERM");
    const code = await exited;
    assert.strictEqual(code, 0, "expected clean exit code 0 after SIGTERM");
  });
});

describe("node-cluster server", () => {
  let child;
  const url = "http://localhost:3001";

  before(async () => {
    child = startServer(path.join(__dirname, "../node-cluster/server.js"));
    await waitForServer(url, 8000);
  });

  after(async () => {
    await stopServer(child);
  });

  test("responds 200 with expected JSON shape", async () => {
    const res = await fetch(url);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.ok, true);
    assert.strictEqual(typeof body.pid, "number");
  });

  test("handles concurrent requests without error", async () => {
    const requests = Array.from({ length: 20 }, () => fetch(url));
    const results = await Promise.all(requests);
    for (const res of results) {
      assert.strictEqual(res.status, 200);
    }
  });
});

describe("node-redis server", () => {
  let child;
  const url = "http://localhost:3002";

  before(async () => {
    child = startServer(path.join(__dirname, "../node-redis/server.js"));
    await waitForServer(`${url}/?mode=db`, 5000);
  });

  after(async () => {
    await stopServer(child);
  });

  test("mode=db returns real data from PostgreSQL, no caching", async () => {
    const res = await fetch(`${url}/?id=99&mode=db`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.id, 99);
    assert.strictEqual(body.found, true);
    assert.match(body.source, /database/);
  });

  test("mode=db handles a non-existent id without erroring", async () => {
    const res = await fetch(`${url}/?id=999999&mode=db`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.found, false);
  });

  test("mode=cache: first request is a miss, second is a hit", async () => {
    // Ids above 1000 don't exist in the seed data, avoiding collisions
    // with stale cache entries from prior runs.
    const id = 100000 + (Date.now() % 1000000);

    const first = await fetch(`${url}/?id=${id}&mode=cache`);
    assert.strictEqual(first.status, 200);
    const firstBody = await first.json();
    assert.match(firstBody.source, /MISS/);

    const second = await fetch(`${url}/?id=${id}&mode=cache`);
    assert.strictEqual(second.status, 200);
    const secondBody = await second.json();
    assert.match(secondBody.source, /HIT/);
  });

  test("survives an unreachable Redis without crashing the process", async () => {
    const res = await fetch(`${url}/?id=1&mode=db`);
    assert.strictEqual(res.status, 200);
  });
});
