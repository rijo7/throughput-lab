const http = require("http");

// Simulated CPU work per request. Tuned to ~1-3ms so a single core
// actually becomes the bottleneck under load — see DESIGN.md.
function doSomeWork() {
  let sum = 0;
  for (let i = 0; i < 20_000; i++) sum += Math.sqrt(i);
  return sum;
}

const server = http.createServer((req, res) => {
  try {
    const result = doSomeWork();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, pid: process.pid, result }));
  } catch (err) {
    console.error("Request handler error:", err);
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "internal_error" }));
  }
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use.`);
    process.exit(1);
  }
  throw err;
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`[basic] single-threaded server running on port ${PORT}, pid=${process.pid}`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    console.log("Closed all connections. Exiting.");
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
