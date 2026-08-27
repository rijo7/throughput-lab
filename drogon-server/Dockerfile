# ---- Stage 1: build ----
FROM ubuntu:24.04 AS builder

RUN apt-get update && apt-get install -y \
    g++ cmake libdrogon-dev libjsoncpp-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY main.cc .

RUN g++ -std=c++17 -O2 -I/usr/include/jsoncpp main.cc -o server \
    -ldrogon -ltrantor -ljsoncpp -lssl -lcrypto -pthread

# ---- Stage 2: run (much smaller image, no compiler needed) ----
FROM ubuntu:24.04

RUN apt-get update && apt-get install -y \
    libdrogon1t64 libjsoncpp25 libssl3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /app/server .

# Most free hosting platforms inject a PORT env var and route traffic to it.
# Our server already reads $PORT (falls back to 8080 if unset).
EXPOSE 8080
CMD ["./server"]
