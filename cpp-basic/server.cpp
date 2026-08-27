#include <arpa/inet.h>
#include <cmath>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <sys/socket.h>
#include <unistd.h>

double doSomeWork() {
    double sum = 0;
    for (int i = 0; i < 20000; i++) sum += std::sqrt((double)i);
    return sum;
}

int main() {
    int server_fd = socket(AF_INET, SOCK_STREAM, 0);
    int opt = 1;
    setsockopt(server_fd, SOL_SOCKET, SO_REUSEADDR | SO_REUSEPORT, &opt, sizeof(opt));

    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = INADDR_ANY;
    address.sin_port = htons(3003);

    bind(server_fd, (sockaddr*)&address, sizeof(address));
    listen(server_fd, 1024);

    std::cout << "[cpp] raw socket server on port 3003, pid=" << getpid() << std::endl;

    char buffer[2048];
    while (true) {
        int client_fd = accept(server_fd, nullptr, nullptr);
        if (client_fd < 0) continue;

        read(client_fd, buffer, sizeof(buffer) - 1);

        double result = doSomeWork();

        std::ostringstream body;
        body << "{\"ok\":true,\"pid\":" << getpid() << ",\"result\":" << result << "}";

        std::ostringstream response;
        response << "HTTP/1.1 200 OK\r\n"
                 << "Content-Type: application/json\r\n"
                 << "Content-Length: " << body.str().size() << "\r\n"
                 << "Connection: close\r\n\r\n"
                 << body.str();

        std::string resp_str = response.str();
        write(client_fd, resp_str.c_str(), resp_str.size());
        close(client_fd);
    }
    return 0;
}
