const http = require("http");
const cluster = require("cluster");
const os = require("os");

function doSomeWork() {
  let sum = 0;
  for (let i = 0; i < 20_000; i++) sum += Math.sqrt(i);
  return sum;
}

const PORT = process.env.PORT || 3001;
const numCPUs = os.cpus().length;

if (cluster.isPrimary) {
  console.log(`[cluster] Primary ${process.pid} starting ${numCPUs} worker(s)...`);

  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }

  cluster.on("exit", (worker) => {
    console.log(`Worker ${worker.process.pid} died, restarting...`);
    cluster.fork();
  });
} else {
  const server = http.createServer((req, res) => {
    try {
      const result = doSomeWork();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, pid: process.pid, result }));
    } catch (err) {
      console.error(`Worker ${process.pid} handler error:`, err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "internal_error" }));
    }
  });

  server.listen(PORT, () => {
    console.log(`[cluster] Worker ${process.pid} listening on port ${PORT}`);
  });

  function shutdown(signal) {
    console.log(`Worker ${process.pid} received ${signal}, shutting down.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
