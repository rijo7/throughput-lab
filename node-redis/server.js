const http = require("http");
const { createClient } = require("redis");
const { Pool } = require("pg");

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
const redis = createClient({ url: REDIS_URL });
redis.on("error", (err) => console.error("Redis client error:", err.message));

// Pooled to avoid a fresh TCP + auth handshake per request.
const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/minirps",
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});
pool.on("error", (err) => console.error("Unexpected Postgres pool error:", err.message));

async function databaseLookup(id) {
  const result = await pool.query(
    "SELECT id, name, email FROM users WHERE id = $1",
    [id]
  );
  if (result.rows.length === 0) {
    return { id, name: null, email: null, found: false, source: "database (postgresql)" };
  }
  return { ...result.rows[0], found: true, source: "database (postgresql)" };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const id = url.searchParams.get("id") || "1";
    const mode = url.searchParams.get("mode") || "db";

    let data;

    if (mode === "cache") {
      const cached = await redis.get(`user:${id}`);
      if (cached) {
        data = JSON.parse(cached);
        data.source = "redis (memory, cache HIT)";
      } else {
        data = await databaseLookup(id);
        await redis.set(`user:${id}`, JSON.stringify(data), { EX: 60 });
        data.source = "database (postgresql, cache MISS - now cached)";
      }
    } else {
      data = await databaseLookup(id);
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  } catch (err) {
    console.error("Request error:", err.message);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "internal_error" }));
  }
});

const PORT = process.env.PORT || 3002;

(async () => {
  try {
    await redis.connect();
  } catch (err) {
    console.error("Could not connect to Redis at startup:", err.message);
  }
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    console.error("Could not reach PostgreSQL at startup:", err.message);
  }
  server.listen(PORT, () => {
    console.log(`[redis-demo] server on port ${PORT}`);
  });
})();

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    try { await redis.quit(); } catch (_) {}
    try { await pool.end(); } catch (_) {}
    console.log("Closed all connections. Exiting.");
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
