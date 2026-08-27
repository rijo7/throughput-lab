#include <drogon/drogon.h>
#include <cmath>
#include <unistd.h>

using namespace drogon;

// Same simulated workload as the other servers, for a fair comparison.
double doSomeWork() {
    double sum = 0;
    for (int i = 0; i < 20000; i++) sum += std::sqrt((double)i);
    return sum;
}

int main() {
    app().registerHandler(
        "/",
        [](const HttpRequestPtr &req,
           std::function<void(const HttpResponsePtr &)> &&callback) {
            double result = doSomeWork();

            Json::Value json;
            json["ok"] = true;
            json["pid"] = static_cast<int>(getpid());
            json["result"] = result;
            json["engine"] = "drogon";

            auto resp = HttpResponse::newHttpJsonResponse(json);
            callback(resp);
        },
        {Get});

    app().registerHandler(
        "/health",
        [](const HttpRequestPtr &req,
           std::function<void(const HttpResponsePtr &)> &&callback) {
            auto resp = HttpResponse::newHttpResponse();
            resp->setBody("ok");
            callback(resp);
        },
        {Get});

    const char *portEnv = std::getenv("PORT");
    int port = portEnv ? std::stoi(portEnv) : 8080;

    LOG_INFO << "Drogon server starting on port " << port;

    app().addListener("0.0.0.0", port);
    app().setThreadNum(std::thread::hardware_concurrency());
    app().run();

    return 0;
}
